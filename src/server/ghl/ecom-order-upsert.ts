/**
 * Packet ghl-ecom-2 — Path B Woo paid → GHL Contact match + E-Commerce Opportunity upsert.
 *
 * Invariants:
 *  - Never overwrite existing Contact assignedTo / source / showroom-trade tags.
 *  - Never mutate or delete open showroom Opportunities; note + tag only.
 *  - E-Commerce Opportunities live only in GHL_ECOM_PIPELINE_ID.
 *  - GHL failure must throw (Inngest retry). Never roll back a paid Woo / QBO leg.
 *  - GHL_ECOM_SYNC_MODE=log builds payload + mirror without mutating GHL.
 */

import { eq, sql } from "drizzle-orm";
import { logStructured } from "@/lib/log/structured";
import { getDb, type MiddlewareDb } from "@/server/db/client";
import {
  ecommerce_order_mirrors,
  type EcommerceOrderMirrorInsert,
  type EcomCrmContext,
  type EcomFulfillmentMode,
  type EcomLineSnapshot,
} from "@/server/db/schema";
import { resolveOrderFinishDisplayName } from "@/server/ecommerce/live-orders-cockpit";
import {
  canMutateGhlEcom,
  getGhlEcomSyncMode,
  type GhlEcomSyncMode,
} from "@/server/pipeline/ghl-ecom-sync-mode";
import {
  RATE_ID_FEDEX_LTL,
  RATE_ID_PICKUP_SCOTTSDALE,
  RATE_ID_PICKUP_SOLANA,
  RATE_ID_WILLCALL_FACTORY_PHOENIX,
} from "@/server/shipping/woo-checkout-quote";
import { extractWooLineSpecs } from "@/server/woocommerce/line-specs";
import type { WooOrderWebhook } from "@/server/woocommerce/ingress.schema";
import {
  buildEcomAttributionNote,
  extractWooOrderAttribution,
  planOmnichannelShowroomAssist,
  wooOrderAtMs,
  type OmnichannelShowroomAssist,
  type WooOrderAttribution,
} from "@/server/woocommerce/omnichannel-attribution";
import { text, records, personName } from "./parse";
import {
  asGhlRecord,
  ghlGet,
  ghlPost,
  ghlPut,
  readGhlConfig,
  type GhlResult,
} from "./private-api";

/* -------------------------------------------------------------------------- */
/* Pure helpers (unit-tested)                                                 */
/* -------------------------------------------------------------------------- */

export function normalizeGhlEmail(raw: string | null | undefined): string | null {
  const email = (raw ?? "").trim().toLowerCase();
  if (!email || !email.includes("@")) return null;
  return email;
}

/**
 * Normalize a US-centric phone to E.164 (`+1…`). Returns null when digits are insufficient.
 */
export function normalizeGhlPhoneE164(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("+")) {
    const digits = trimmed.slice(1).replace(/\D/g, "");
    if (digits.length >= 10 && digits.length <= 15) return `+${digits}`;
    return null;
  }
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  if (digits.length >= 10 && digits.length <= 15) return `+${digits}`;
  return null;
}

export const ECOM_TAG = "E-Commerce" as const;
export const REPEAT_BUYER_TAG = "Repeat Buyer" as const;
export const ONLINE_CHECKOUT_TAG = "Online Checkout Completed" as const;

/** Default custom-order fabrication lead time (6 weeks = 42 days). Override via ECOM_DEFAULT_LEAD_TIME_DAYS. */
export const ECOM_DEFAULT_LEAD_TIME_DAYS = 42;

export function resolveEcomDefaultLeadTimeDays(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = Number((env.ECOM_DEFAULT_LEAD_TIME_DAYS ?? "").trim());
  if (Number.isFinite(raw) && raw >= 1 && raw <= 365) {
    return Math.floor(raw);
  }
  return ECOM_DEFAULT_LEAD_TIME_DAYS;
}

export function computeDefaultPromisedBy(
  order: Pick<WooOrderWebhook, "date_paid" | "date_created">,
  env: Record<string, string | undefined> = process.env,
  now: () => Date = () => new Date(),
): Date {
  const leadDays = resolveEcomDefaultLeadTimeDays(env);
  const candidates = [order.date_paid, order.date_created];
  let base = now();
  for (const raw of candidates) {
    if (typeof raw === "string" && raw.trim()) {
      const parsed = new Date(raw.trim());
      if (!Number.isNaN(parsed.getTime())) {
        base = parsed;
        break;
      }
    }
  }
  return new Date(base.getTime() + leadDays * 24 * 60 * 60 * 1000);
}

export const FULFILLMENT_MODE_TAGS: Record<EcomFulfillmentMode, string> = {
  SCOTTSDALE_PICKUP: "Scottsdale Pickup",
  SOLANA_BEACH_PICKUP: "Solana Beach Pickup",
  FACTORY_WILL_CALL_PHOENIX: "Factory Will Call Phoenix",
  FEDEX_LTL: "FedEx LTL",
  FACTORY_DELIVERY_TEAM: "Factory Delivery",
};

const TRADE_TAG_RE = /\b(trade|designer|architect|interior\s*design)\b/i;
const SWATCH_TAG_RE = /\b(swatch|sample|fabric\s*sample)\b/i;
const VIP_TAG_RE = /\bvip\b/i;

export function isTradeOrDesignerTag(tag: string): boolean {
  return TRADE_TAG_RE.test(tag);
}

export function isSwatchOrSampleTag(tag: string): boolean {
  return SWATCH_TAG_RE.test(tag);
}

export function isVipTag(tag: string): boolean {
  return VIP_TAG_RE.test(tag);
}

export function detectFulfillmentModeFromWoo(order: {
  shipping_lines?: ReadonlyArray<unknown> | null;
  meta_data?: ReadonlyArray<{ key?: string; value?: unknown }> | null;
}): EcomFulfillmentMode {
  const lines = Array.isArray(order.shipping_lines) ? order.shipping_lines : [];
  for (const row of lines) {
    const rec = asGhlRecord(row) ?? (row as Record<string, unknown> | null);
    if (!rec) continue;
    const methodId = String(rec.method_id ?? rec.id ?? "").toLowerCase();
    const methodTitle = String(rec.method_title ?? rec.title ?? "").toLowerCase();
    const hay = `${methodId} ${methodTitle}`;
    if (hay.includes(RATE_ID_PICKUP_SOLANA) || hay.includes("solana")) {
      return "SOLANA_BEACH_PICKUP";
    }
    if (hay.includes(RATE_ID_PICKUP_SCOTTSDALE) || hay.includes("scottsdale")) {
      return "SCOTTSDALE_PICKUP";
    }
    // Must run before factory-delivery / FedEx heuristics — rate id contains "factory"
    // but must never silently classify as FEDEX_LTL or FACTORY_DELIVERY_TEAM.
    if (
      hay.includes(RATE_ID_WILLCALL_FACTORY_PHOENIX) ||
      hay.includes("willcall") ||
      hay.includes("will call") ||
      hay.includes("will_call")
    ) {
      return "FACTORY_WILL_CALL_PHOENIX";
    }
    if (
      hay.includes("factory delivery") ||
      hay.includes("factory_delivery") ||
      hay.includes("white glove")
    ) {
      return "FACTORY_DELIVERY_TEAM";
    }
    if (hay.includes(RATE_ID_FEDEX_LTL) || hay.includes("fedex") || hay.includes("ltl")) {
      return "FEDEX_LTL";
    }
  }

  const meta = Array.isArray(order.meta_data) ? order.meta_data : [];
  for (const entry of meta) {
    const key = String(entry.key ?? "").toLowerCase();
    const value = String(entry.value ?? "").toLowerCase();
    if (key.includes("fulfillment") || key.includes("shipping") || key.includes("pickup")) {
      if (value.includes("solana")) return "SOLANA_BEACH_PICKUP";
      if (value.includes("scottsdale")) return "SCOTTSDALE_PICKUP";
      if (
        value.includes("willcall") ||
        value.includes("will call") ||
        value.includes("will_call") ||
        value.includes("factory_phoenix")
      ) {
        return "FACTORY_WILL_CALL_PHOENIX";
      }
      if (value.includes("factory")) return "FACTORY_DELIVERY_TEAM";
    }
  }

  return "FEDEX_LTL";
}

/**
 * Append-only tag plan. Never removes existing showroom/trade tags.
 */
export function planContactTagsToAppend(input: {
  existingTags: readonly string[];
  fulfillmentMode: EcomFulfillmentMode;
  isRepeatBuyer: boolean;
}): string[] {
  const existingLower = new Set(input.existingTags.map((t) => t.trim().toLowerCase()).filter(Boolean));
  const candidates = [
    ECOM_TAG,
    FULFILLMENT_MODE_TAGS[input.fulfillmentMode],
    ...(input.isRepeatBuyer ? [REPEAT_BUYER_TAG] : []),
  ];
  return candidates.filter((tag) => !existingLower.has(tag.toLowerCase()));
}

export function buildConvertedCheckoutNote(input: {
  wooOrderId: string | number;
  total: string | number | null | undefined;
}): string {
  const totalRaw = input.total == null ? "" : String(input.total).trim();
  const totalNum = Number(totalRaw);
  const money =
    totalRaw && Number.isFinite(totalNum) ? `$${totalNum.toFixed(2)}` : totalRaw || "$0.00";
  return `Converted via Web Checkout WOO-#${input.wooOrderId} — ${money}`;
}

export function buildEcomOpportunityTitle(input: {
  wooOrderId: string | number;
  customerName: string;
  total: string | number | null | undefined;
}): string {
  const totalRaw = input.total == null ? "" : String(input.total).trim();
  const totalNum = Number(totalRaw);
  const money =
    totalRaw && Number.isFinite(totalNum) ? `$${totalNum.toFixed(2)}` : totalRaw || "$0.00";
  const name = input.customerName.trim() || "Customer";
  return `WOO-#${input.wooOrderId} — ${name} (${money})`;
}

export function buildEcomHubDeepLink(contactId: string): string {
  const id = contactId.trim();
  return `https://hub.ccpatio.com/embed/orders?contactId=${encodeURIComponent(id)}`;
}

export function detectCheckoutPhoneDiscrepancy(
  crmPhone: string | null | undefined,
  checkoutPhone: string | null | undefined,
): boolean {
  const crmNorm = normalizeGhlPhoneE164(crmPhone);
  const checkoutNorm = normalizeGhlPhoneE164(checkoutPhone);
  if (!crmNorm || !checkoutNorm) return false;
  return crmNorm.replace(/\D/g, "") !== checkoutNorm.replace(/\D/g, "");
}

export function buildCheckoutPhoneDiscrepancyNote(input: {
  wooOrderId: string | number;
  checkoutPhone: string;
  crmPhone: string;
}): string {
  return (
    `Checkout Phone Notice (WOO-#${input.wooOrderId}): ` +
    `Buyer entered callback phone ${input.checkoutPhone} at checkout, which differs from stored CRM phone ${input.crmPhone}. ` +
    `Existing CRM Contact phone was preserved; use checkout callback number for order updates.`
  );
}

export function detectCheckoutEmailDiscrepancy(
  crmEmail: string | null | undefined,
  checkoutEmail: string | null | undefined,
): boolean {
  const crmNorm = normalizeGhlEmail(crmEmail);
  const checkoutNorm = normalizeGhlEmail(checkoutEmail);
  if (!crmNorm || !checkoutNorm) return false;
  return crmNorm !== checkoutNorm;
}

export function buildCheckoutEmailDiscrepancyNote(input: {
  wooOrderId: string | number;
  checkoutEmail: string;
  crmEmail: string;
}): string {
  return (
    `Checkout Email Notice (WOO-#${input.wooOrderId}): ` +
    `Buyer entered checkout email ${input.checkoutEmail}, which differs from stored CRM email ${input.crmEmail} (matched by phone). ` +
    `Existing CRM Contact email was preserved; confirm preferred email before sending order updates.`
  );
}

export function buildCrmContextFromContact(input: {
  assignedTo?: string | null;
  assignedToName?: string | null;
  source?: string | null;
  tags: readonly string[];
  isRepeatBuyer: boolean;
  openShowroomOpportunityId?: string | null;
  customerName?: string | null;
  customerEmail?: string | null;
  customerPhone?: string | null;
  crmPhone?: string | null;
  checkoutPhoneDiffersFromCrm?: boolean;
  crmEmail?: string | null;
  checkoutEmailDiffersFromCrm?: boolean;
}): EcomCrmContext {
  const tags = [...input.tags];
  const swatchTags = tags.filter(isSwatchOrSampleTag);
  const phoneDiffers =
    input.checkoutPhoneDiffersFromCrm === true ||
    detectCheckoutPhoneDiscrepancy(input.crmPhone, input.customerPhone);
  const emailDiffers =
    input.checkoutEmailDiffersFromCrm === true ||
    detectCheckoutEmailDiscrepancy(input.crmEmail, input.customerEmail);
  return {
    assignedTo: input.assignedTo ?? null,
    assignedToName: input.assignedToName ?? null,
    source: input.source ?? null,
    tags,
    isRepeatBuyer: input.isRepeatBuyer,
    isTradeOrDesigner: tags.some(isTradeOrDesignerTag),
    isVip: tags.some(isVipTag),
    swatchTags,
    swatchNotes: [],
    openShowroomOpportunityId: input.openShowroomOpportunityId ?? null,
    customerName: input.customerName?.trim() || null,
    customerEmail: input.customerEmail?.trim().toLowerCase() || null,
    customerPhone: input.customerPhone?.trim() || null,
    ...(phoneDiffers
      ? {
          crmPhone: normalizeGhlPhoneE164(input.crmPhone) ?? input.crmPhone?.trim() ?? null,
          checkoutPhoneDiffersFromCrm: true,
        }
      : {}),
    ...(emailDiffers
      ? {
          crmEmail: normalizeGhlEmail(input.crmEmail) ?? input.crmEmail?.trim().toLowerCase() ?? null,
          checkoutEmailDiffersFromCrm: true,
        }
      : {}),
  };
}

/**
 * Ownership preservation: never overwrite assignedTo / source on an existing contact.
 * New contacts may receive assignedTo only when explicitly provided (normally leave unset).
 */
export function planContactWritePayload(input: {
  existing: {
    id: string;
    assignedTo?: string | null;
    source?: string | null;
    tags?: string[];
  } | null;
  email: string | null;
  phoneE164: string | null;
  firstName: string;
  lastName: string;
  name: string;
}): {
  action: "create" | "reuse";
  contactId: string | null;
  createPayload: Record<string, unknown> | null;
  preserveAssignedTo: string | null;
  preserveSource: string | null;
} {
  if (input.existing) {
    return {
      action: "reuse",
      contactId: input.existing.id,
      createPayload: null,
      preserveAssignedTo: input.existing.assignedTo?.trim() || null,
      preserveSource: input.existing.source?.trim() || null,
    };
  }
  const payload: Record<string, unknown> = {
    firstName: input.firstName || undefined,
    lastName: input.lastName || undefined,
    name: input.name || undefined,
  };
  if (input.email) payload.email = input.email;
  if (input.phoneE164) payload.phone = input.phoneE164;
  // Do not set assignedTo / source on create unless CRM policy adds them later.
  return {
    action: "create",
    contactId: null,
    createPayload: payload,
    preserveAssignedTo: null,
    preserveSource: null,
  };
}

/**
 * Fill only blank contact fields. Never touches assignedTo / source / tags.
 */
export function planContactBlankFieldPatch(input: {
  existing: {
    email?: string | null;
    phone?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    name?: string | null;
  };
  email: string | null;
  phoneE164: string | null;
  firstName: string;
  lastName: string;
  name: string;
}): Record<string, string> | null {
  const patch: Record<string, string> = {};
  if (!normalizeGhlEmail(input.existing.email) && input.email) {
    patch.email = input.email;
  }
  if (!normalizeGhlPhoneE164(input.existing.phone) && input.phoneE164) {
    patch.phone = input.phoneE164;
  }
  if (!(input.existing.firstName ?? "").trim() && input.firstName.trim()) {
    patch.firstName = input.firstName.trim();
  }
  if (!(input.existing.lastName ?? "").trim() && input.lastName.trim()) {
    patch.lastName = input.lastName.trim();
  }
  if (!(input.existing.name ?? "").trim() && input.name.trim()) {
    patch.name = input.name.trim();
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

export function buildHumanLineSnapshot(order: WooOrderWebhook): EcomLineSnapshot {
  const { specs } = extractWooLineSpecs(order);
  const lines = order.line_items.map((item, index) => {
    const spec = specs.find((s) => s.index === index);
    const finishes: Record<string, string | null> = {};
    if (spec?.finishes) {
      for (const [slot, sku] of Object.entries(spec.finishes)) {
        if (!sku) {
          finishes[slot] = null;
          continue;
        }
        finishes[slot] = resolveOrderFinishDisplayName(sku);
      }
    }
    return {
      name: item.name,
      sku: item.sku ?? null,
      qty: item.quantity ?? null,
      finishes: Object.keys(finishes).length > 0 ? finishes : null,
      rawMeta: item.meta_data ?? null,
    };
  });
  return { lines };
}

export function customerNameFromWoo(order: WooOrderWebhook): string {
  const billing = order.billing;
  const shipping = order.shipping;
  const fromParts = [billing?.first_name, billing?.last_name]
    .map((p) => (typeof p === "string" ? p.trim() : ""))
    .filter(Boolean)
    .join(" ");
  if (fromParts) return fromParts;
  const shipParts = [shipping?.first_name, shipping?.last_name]
    .map((p) => (typeof p === "string" ? p.trim() : ""))
    .filter(Boolean)
    .join(" ");
  return shipParts || "Customer";
}

/* -------------------------------------------------------------------------- */
/* GHL API helpers (typed; injectable)                                        */
/* -------------------------------------------------------------------------- */

export type GhlHttp = {
  get: typeof ghlGet;
  post: typeof ghlPost;
  put: typeof ghlPut;
};

export type GhlContactRecord = {
  id: string;
  email: string | null;
  phone: string | null;
  assignedTo: string | null;
  assignedToName: string | null;
  source: string | null;
  tags: string[];
  firstName: string;
  lastName: string;
  name: string;
};

function parseContact(row: Record<string, unknown>): GhlContactRecord | null {
  const id = text(row.id);
  if (!id) return null;
  const tagsRaw = row.tags;
  const tags = Array.isArray(tagsRaw)
    ? tagsRaw.map((t) => text(t)).filter(Boolean)
    : typeof tagsRaw === "string" && tagsRaw.trim()
      ? tagsRaw.split(",").map((t) => t.trim()).filter(Boolean)
      : [];
  return {
    id,
    email: normalizeGhlEmail(text(row.email)) ,
    phone: text(row.phone) || null,
    assignedTo: text(row.assignedTo) || text(row.assigned_to) || null,
    assignedToName: text(row.assignedToName) || text(row.assigned_to_name) || null,
    source: text(row.source) || null,
    tags,
    firstName: text(row.firstName) || text(row.first_name),
    lastName: text(row.lastName) || text(row.last_name),
    name: personName(row),
  };
}

function unwrapContact(body: unknown): GhlContactRecord | null {
  const root = asGhlRecord(body);
  const nested = asGhlRecord(root?.contact) ?? root;
  return nested ? parseContact(nested) : null;
}

export async function searchGhlContactByEmail(
  email: string,
  http: GhlHttp = { get: ghlGet, post: ghlPost, put: ghlPut },
): Promise<GhlContactRecord | null> {
  const normalized = normalizeGhlEmail(email);
  if (!normalized) return null;
  const config = readGhlConfig();
  if ("error" in config) throw new Error(config.error);
  const path = `/contacts/?locationId=${encodeURIComponent(config.locationId)}&query=${encodeURIComponent(normalized)}&limit=20`;
  const res = await http.get(path);
  if (!res.ok) throw new Error(res.error);
  const hits = records(res.body, "contacts")
    .map(parseContact)
    .filter((c): c is GhlContactRecord => c !== null);
  const exact = hits.find((c) => normalizeGhlEmail(c.email) === normalized);
  return exact ?? null;
}

export async function searchGhlContactByPhoneE164(
  phoneE164: string,
  http: GhlHttp = { get: ghlGet, post: ghlPost, put: ghlPut },
): Promise<GhlContactRecord | null> {
  const normalized = normalizeGhlPhoneE164(phoneE164);
  if (!normalized) return null;
  const config = readGhlConfig();
  if ("error" in config) throw new Error(config.error);
  const path = `/contacts/?locationId=${encodeURIComponent(config.locationId)}&query=${encodeURIComponent(normalized)}&limit=20`;
  const res = await http.get(path);
  if (!res.ok) throw new Error(res.error);
  const hits = records(res.body, "contacts")
    .map(parseContact)
    .filter((c): c is GhlContactRecord => c !== null);
  const digits = normalized.replace(/\D/g, "");
  const match = hits.find((c) => {
    const candidate = normalizeGhlPhoneE164(c.phone);
    return candidate && candidate.replace(/\D/g, "") === digits;
  });
  return match ?? null;
}

export async function createGhlContact(
  payload: Record<string, unknown>,
  http: GhlHttp = { get: ghlGet, post: ghlPost, put: ghlPut },
): Promise<GhlContactRecord> {
  const config = readGhlConfig();
  if ("error" in config) throw new Error(config.error);
  const res = await http.post("/contacts/", {
    ...payload,
    locationId: config.locationId,
  });
  if (!res.ok) throw new Error(res.error);
  const created = unwrapContact(res.body);
  if (!created) throw new Error("GoHighLevel contact create returned no contact id.");
  return created;
}

export async function appendGhlContactTags(
  contactId: string,
  tagsToAdd: readonly string[],
  http: GhlHttp = { get: ghlGet, post: ghlPost, put: ghlPut },
): Promise<void> {
  if (tagsToAdd.length === 0) return;
  const id = contactId.trim();
  if (!id) throw new Error("Contact id is required to append tags.");
  const res = await http.post(`/contacts/${encodeURIComponent(id)}/tags`, {
    tags: [...tagsToAdd],
  });
  if (!res.ok) throw new Error(res.error);
}

/**
 * PUT only blank-field patch. Must never include assignedTo / source.
 */
export async function updateGhlContactBlankFields(
  contactId: string,
  patch: Record<string, string>,
  http: GhlHttp = { get: ghlGet, post: ghlPost, put: ghlPut },
): Promise<void> {
  const id = contactId.trim();
  if (!id) throw new Error("Contact id is required to update blank fields.");
  if (Object.keys(patch).length === 0) return;
  if ("assignedTo" in patch || "source" in patch || "tags" in patch) {
    throw new Error("Blank-field patch must not include assignedTo, source, or tags.");
  }
  const res = await http.put(`/contacts/${encodeURIComponent(id)}`, patch);
  if (!res.ok) throw new Error(res.error);
}

export async function createGhlContactNote(
  contactId: string,
  body: string,
  http: GhlHttp = { get: ghlGet, post: ghlPost, put: ghlPut },
): Promise<void> {
  const id = contactId.trim();
  if (!id) throw new Error("Contact id is required to create a note.");
  const res = await http.post(`/contacts/${encodeURIComponent(id)}/notes`, { body });
  if (!res.ok) throw new Error(res.error);
}

export type GhlOpportunityCustomField = {
  id: string;
  value: string;
};

export type GhlOpportunityRecord = {
  id: string;
  name: string;
  status: string;
  pipelineId: string | null;
  pipelineStageId: string | null;
  contactId: string | null;
  assignedTo: string | null;
  /** Read-only inputs to the 90-day omnichannel showroom-assist tagger. */
  createdAt?: string | null;
  updatedAt?: string | null;
  /** Opportunity custom fields when GHL includes them on search / GET. */
  customFields?: GhlOpportunityCustomField[];
};

/** First of `fieldValue ?? fieldValueString ?? field_value ?? value` that is text (string or finite number). */
function readOpportunityCustomFieldText(rec: Record<string, unknown>): string {
  for (const key of ["fieldValue", "fieldValueString", "field_value", "value"] as const) {
    const v = rec[key];
    if (typeof v === "string" || (typeof v === "number" && Number.isFinite(v))) return text(v);
  }
  return "";
}

function parseOpportunityCustomFields(row: Record<string, unknown>): GhlOpportunityCustomField[] {
  const raw = row.customFields ?? row.custom_fields ?? row.customField;
  if (!Array.isArray(raw)) return [];
  const out: GhlOpportunityCustomField[] = [];
  for (const item of raw) {
    const rec = asGhlRecord(item);
    if (!rec) continue;
    const id = text(rec.id) || text(rec.fieldId) || text(rec.customFieldId);
    if (!id) continue;
    // Reads: GET /opportunities/{id} and /opportunities/search return `fieldValue`,
    // `fieldValueString`, `field_value` or `value`. Writes stay `field_value` (Version 2021-07-28).
    out.push({ id, value: readOpportunityCustomFieldText(rec) });
  }
  return out;
}

export function parseOpportunity(row: Record<string, unknown>): GhlOpportunityRecord | null {
  const id = text(row.id);
  if (!id) return null;
  const customFields = parseOpportunityCustomFields(row);
  return {
    id,
    name: text(row.name),
    status: text(row.status).toLowerCase(),
    pipelineId: text(row.pipelineId) || text(row.pipeline_id) || null,
    pipelineStageId: text(row.pipelineStageId) || text(row.pipeline_stage_id) || null,
    contactId: text(row.contactId) || text(row.contact_id) || null,
    assignedTo: text(row.assignedTo) || text(row.assigned_to) || null,
    createdAt: text(row.createdAt) || text(row.dateAdded) || text(row.date_added) || null,
    updatedAt:
      text(row.updatedAt) || text(row.dateUpdated) || text(row.lastStageChangeAt) || text(row.lastStatusChangeAt) || null,
    ...(customFields.length > 0 ? { customFields } : {}),
  };
}

/** Read one Opportunity custom-field value (trimmed). Null when the field is absent. */
export function readGhlOpportunityCustomFieldValue(
  opportunity:
    | Pick<GhlOpportunityRecord, "customFields">
    | Record<string, unknown>
    | null
    | undefined,
  fieldId: string,
): string | null {
  const id = fieldId.trim();
  if (!id || !opportunity) return null;
  const fields = Array.isArray((opportunity as GhlOpportunityRecord).customFields)
    ? ((opportunity as GhlOpportunityRecord).customFields ?? [])
    : parseOpportunityCustomFields(opportunity as Record<string, unknown>);
  const hit = fields.find((f) => f.id === id);
  return hit ? hit.value : null;
}

/** True when the Opportunity already stores this exact trimmed status text. */
export function opportunityStatusFieldUnchanged(
  current: string | null | undefined,
  incoming: string,
): boolean {
  const next = incoming.trim();
  if (!next || current == null) return false;
  return current.trim() === next;
}

export async function listOpenOpportunitiesForContact(
  contactId: string,
  http: GhlHttp = { get: ghlGet, post: ghlPost, put: ghlPut },
): Promise<GhlOpportunityRecord[]> {
  const config = readGhlConfig();
  if ("error" in config) throw new Error(config.error);
  const path = `/opportunities/search?location_id=${encodeURIComponent(config.locationId)}&contact_id=${encodeURIComponent(contactId)}&status=open&limit=50`;
  const res = await http.get(path);
  if (!res.ok) throw new Error(res.error);
  return records(res.body, "opportunities")
    .map(parseOpportunity)
    .filter((o): o is GhlOpportunityRecord => o !== null);
}

export function findOpenShowroomOpportunity(
  openOpps: readonly GhlOpportunityRecord[],
  ecomPipelineId: string,
): GhlOpportunityRecord | null {
  const ecom = ecomPipelineId.trim();
  return (
    openOpps.find(
      (o) => o.status === "open" && (!ecom || !o.pipelineId || o.pipelineId !== ecom),
    ) ?? null
  );
}

/**
 * Phase 1 F7: exact `WOO-#<id>` token match. A plain substring test let `WOO-#123` match an
 * Opportunity titled `WOO-#1234 — …`, so a replay of order 123 could update order 1234's deal.
 * The id must end at a non-alphanumeric boundary (end, space, em dash, `)` …).
 */
export function ecomOpportunityNameHasOrderToken(
  name: string,
  wooOrderId: string | number,
): boolean {
  const id = String(wooOrderId ?? "").trim();
  if (!id) return false;
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^A-Z0-9])WOO-#${escaped}(?![A-Z0-9])`, "i").test(name);
}

export function findExistingEcomOpportunity(
  openOpps: readonly GhlOpportunityRecord[],
  ecomPipelineId: string,
  wooOrderId: string | number,
): GhlOpportunityRecord | null {
  const ecom = ecomPipelineId.trim();
  return (
    openOpps.find(
      (o) =>
        (!ecom || o.pipelineId === ecom) &&
        ecomOpportunityNameHasOrderToken(o.name, wooOrderId),
    ) ?? null
  );
}

/* -------------------------------------------------------------------------- */
/* Phase 1 F7: rate-limit pause + gated Opportunity status message            */
/* -------------------------------------------------------------------------- */

/** Pause when GHL reports this many (or fewer) requests left in the window. */
export const GHL_RATE_LIMIT_PAUSE_THRESHOLD = 3;
export const GHL_RATE_LIMIT_PAUSE_MS = 10_000;

/**
 * Wrap GHL transport so a response with `X-RateLimit-Remaining <= 3` sleeps 10s before the
 * next call (GHL burst limit is per location: a 429 storm would also slow live checkout sync).
 */
export function withGhlRateLimitPause(
  http: GhlHttp,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): GhlHttp {
  const pace = async (res: GhlResult, method: string): Promise<GhlResult> => {
    const remaining = res.ok ? res.rateLimitRemaining : null;
    if (typeof remaining === "number" && remaining <= GHL_RATE_LIMIT_PAUSE_THRESHOLD) {
      logStructured("warn", "ghl-ecom-rate-limit-pause", {
        method,
        remaining,
        pauseMs: GHL_RATE_LIMIT_PAUSE_MS,
      });
      await sleep(GHL_RATE_LIMIT_PAUSE_MS);
    }
    return res;
  };
  return {
    get: async (path) => pace(await http.get(path), "GET"),
    post: async (path, body) => pace(await http.post(path, body), "POST"),
    put: async (path, body) => pace(await http.put(path, body), "PUT"),
  };
}

export type GhlEcomStatusRouting = "log" | "live";

/**
 * `GHL_ECOM_STATUS_ROUTING`: `live` only when explicitly set; anything else is `log`.
 * Read-only check (2026-12-23): `hzzyfjRFmLvuna74Smwe` "Ecom Status Message" is an
 * OPPORTUNITY custom field (`opportunity.ecom_status_message`), so the status text belongs in
 * the E-Commerce Opportunity's `customFields` (v2021-07-28 `field_value`), never on the Contact.
 */
export function getGhlEcomStatusRouting(
  env: Record<string, string | undefined> = process.env,
): GhlEcomStatusRouting {
  return env.GHL_ECOM_STATUS_ROUTING?.trim().toLowerCase() === "live" ? "live" : "log";
}

export function buildEcomOrderPaidStatusMessage(input: {
  wooOrderId: string;
  customerName?: string | null;
}): string {
  const name = input.customerName?.trim() || "there";
  return [
    `Hi ${name},`,
    `Thanks for your CC Patio order WOO-#${input.wooOrderId}.`,
    "Status: Order received",
    "We'll update you here as it moves into production.",
    "— CC Patio",
  ].join("\n");
}

/**
 * The Opportunity custom-field entry for the status message, or why it is withheld.
 * `log` (default) never writes; `live` writes only with the field id configured.
 */
export function planEcomStatusMessageField(input: {
  env: Record<string, string | undefined>;
  message: string | null | undefined;
}):
  | { write: true; field: { id: string; field_value: string } }
  | { write: false; reason: "routing_log" | "field_unset" | "no_message" } {
  const message = input.message?.trim();
  if (!message) return { write: false, reason: "no_message" };
  if (getGhlEcomStatusRouting(input.env) !== "live") return { write: false, reason: "routing_log" };
  const fieldId = input.env.GHL_ECOM_CF_STATUS_MESSAGE?.trim();
  if (!fieldId) return { write: false, reason: "field_unset" };
  return { write: true, field: { id: fieldId, field_value: message } };
}

function readEcomPipelineEnv(env: Record<string, string | undefined> = process.env): {
  pipelineId: string;
  stageOrderPaid: string;
  fieldLastOrder: string;
  fieldBuildStage: string;
  fieldShipWindow: string;
  fieldDeepLink: string;
  fieldAttribution: string;
  fieldCouponCodes: string;
  fieldAssistedByRep: string;
} {
  return {
    pipelineId: env.GHL_ECOM_PIPELINE_ID?.trim() ?? "",
    stageOrderPaid: env.GHL_ECOM_STAGE_ID_ORDER_PAID?.trim() ?? "",
    fieldLastOrder: env.GHL_ECOM_CF_LAST_ORDER_NUMBER?.trim() ?? "",
    fieldBuildStage: env.GHL_ECOM_CF_BUILD_STAGE?.trim() ?? "",
    fieldShipWindow: env.GHL_ECOM_CF_SHIP_WINDOW?.trim() ?? "",
    fieldDeepLink: env.GHL_ECOM_CF_HUB_DEEP_LINK?.trim() ?? "",
    fieldAttribution: env.GHL_ECOM_CF_ATTRIBUTION?.trim() ?? "",
    fieldCouponCodes: env.GHL_ECOM_CF_COUPON_CODES?.trim() ?? "",
    fieldAssistedByRep: env.GHL_ECOM_CF_ASSISTED_BY_REP?.trim() ?? "",
  };
}

/** PR #13.1 Day-1 stamps written onto the E-Commerce Opportunity (never a showroom one). */
export type EcomOpportunityAttribution = {
  summary: string | null;
  coupons: readonly string[];
  assistedByRepId: string | null;
};

export function buildCustomFields(input: {
  env: ReturnType<typeof readEcomPipelineEnv>;
  wooOrderId: string;
  buildStage: string | null;
  shipWindow: string | null;
  deepLink: string;
  attribution?: EcomOpportunityAttribution | null;
}): Array<{ id: string; field_value: string }> {
  const fields: Array<{ id: string; field_value: string }> = [];
  if (input.env.fieldLastOrder) {
    fields.push({ id: input.env.fieldLastOrder, field_value: input.wooOrderId });
  }
  if (input.env.fieldBuildStage && input.buildStage) {
    fields.push({ id: input.env.fieldBuildStage, field_value: input.buildStage });
  }
  if (input.env.fieldShipWindow && input.shipWindow) {
    fields.push({ id: input.env.fieldShipWindow, field_value: input.shipWindow });
  }
  if (input.env.fieldDeepLink) {
    fields.push({ id: input.env.fieldDeepLink, field_value: input.deepLink });
  }
  const attribution = input.attribution;
  if (input.env.fieldAttribution && attribution?.summary) {
    fields.push({ id: input.env.fieldAttribution, field_value: attribution.summary });
  }
  if (input.env.fieldCouponCodes && attribution && attribution.coupons.length > 0) {
    fields.push({ id: input.env.fieldCouponCodes, field_value: attribution.coupons.join(", ") });
  }
  if (input.env.fieldAssistedByRep && attribution?.assistedByRepId) {
    fields.push({ id: input.env.fieldAssistedByRep, field_value: attribution.assistedByRepId });
  }
  return fields;
}

export { readEcomPipelineEnv };

export async function upsertGhlEcommerceOpportunity(input: {
  existingOpportunityId?: string | null;
  /** Current stage ID on the existing opportunity — prevents replay regression to order_paid. */
  existingOpportunityStageId?: string | null;
  contactId: string;
  title: string;
  monetaryValue: number;
  assignedTo?: string | null;
  promisedByIso?: string | null;
  wooOrderId: string;
  attribution?: EcomOpportunityAttribution | null;
  /** Phase 1 F7: written only when GHL_ECOM_STATUS_ROUTING=live (see planEcomStatusMessageField). */
  statusMessage?: string | null;
  /** Current Opportunity status-field text, when the matched Opportunity was already loaded. */
  existingStatusFieldValue?: string | null;
  http?: GhlHttp;
  env?: Record<string, string | undefined>;
}): Promise<{ opportunityId: string; created: boolean; statusFieldSkipReason?: "unchanged" | null }> {
  const http = input.http ?? { get: ghlGet, post: ghlPost, put: ghlPut };
  const envCfg = readEcomPipelineEnv(input.env ?? process.env);
  if (!envCfg.pipelineId) throw new Error("GHL_ECOM_PIPELINE_ID is not configured.");
  if (!envCfg.stageOrderPaid) throw new Error("GHL_ECOM_STAGE_ID_ORDER_PAID is not configured.");

  const config = readGhlConfig();
  if ("error" in config) throw new Error(config.error);

  const existingStage = input.existingOpportunityStageId?.trim() || null;
  const alreadyProgressed =
    Boolean(input.existingOpportunityId?.trim()) &&
    Boolean(existingStage) &&
    existingStage !== envCfg.stageOrderPaid;

  const customFields = buildCustomFields({
    env: envCfg,
    wooOrderId: input.wooOrderId,
    buildStage: alreadyProgressed ? null : "order_paid",
    shipWindow: input.promisedByIso ?? null,
    deepLink: buildEcomHubDeepLink(input.contactId),
    attribution: input.attribution ?? null,
  });
  // Never overwrite a later stage's status text on a replay.
  const statusField = planEcomStatusMessageField({
    env: input.env ?? process.env,
    message: alreadyProgressed ? null : input.statusMessage,
  });
  let statusFieldSkipReason: "unchanged" | null = null;
  if (statusField.write) {
    if (opportunityStatusFieldUnchanged(input.existingStatusFieldValue, statusField.field.field_value)) {
      statusFieldSkipReason = "unchanged";
      logStructured("info", "ghl-ecom-status-field-unchanged", {
        wooOrderId: input.wooOrderId,
        model: "opportunity",
        reason: "unchanged",
      });
    } else {
      customFields.push(statusField.field);
    }
  } else if (statusField.reason === "routing_log" && !alreadyProgressed) {
    logStructured("info", "ghl-ecom-status-routing-dry-run", {
      wooOrderId: input.wooOrderId,
      model: "opportunity",
      routing: "log",
    });
  }

  const basePayload: Record<string, unknown> = {
    name: input.title,
    status: "open",
    pipelineId: envCfg.pipelineId,
    ...(alreadyProgressed ? {} : { pipelineStageId: envCfg.stageOrderPaid }),
    monetaryValue: Number(input.monetaryValue.toFixed(2)),
    contactId: input.contactId,
    locationId: config.locationId,
  };
  if (input.assignedTo?.trim()) basePayload.assignedTo = input.assignedTo.trim();
  if (customFields.length > 0) basePayload.customFields = customFields;

  if (input.existingOpportunityId?.trim()) {
    const id = input.existingOpportunityId.trim();
    const updated = await http.put(`/opportunities/${encodeURIComponent(id)}`, basePayload);
    if (!updated.ok) throw new Error(updated.error);
    return { opportunityId: id, created: false, statusFieldSkipReason };
  }

  const created = await http.post("/opportunities/", basePayload);
  if (!created.ok) throw new Error(created.error);
  const root = asGhlRecord(created.body);
  const opp = asGhlRecord(root?.opportunity) ?? root;
  const id = text(opp?.id);
  if (!id) throw new Error("GoHighLevel opportunity create returned no id.");
  return { opportunityId: id, created: true, statusFieldSkipReason };
}

/* -------------------------------------------------------------------------- */
/* Orchestration                                                              */
/* -------------------------------------------------------------------------- */

export type EcomUpsertDeps = {
  db?: MiddlewareDb;
  http?: GhlHttp;
  getMode?: () => GhlEcomSyncMode;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  /** Prior mirror / opportunity count override for repeat-buyer tests. */
  countPriorOrdersForContact?: (contactId: string) => Promise<number>;
  /** Phase 1 F7: injectable sleep for the X-RateLimit-Remaining <= 3 pause. */
  sleep?: (ms: number) => Promise<void>;
};

export type EcomUpsertResult = {
  ok: true;
  mode: GhlEcomSyncMode;
  dryRun: boolean;
  wooOrderId: string;
  fulfillmentMode: EcomFulfillmentMode;
  ghlContactId: string | null;
  ghlOpportunityId: string | null;
  contactAction: "create" | "reuse" | "planned_create" | "skipped";
  quoteNurture: {
    openShowroomOpportunityId: string | null;
    noteBody: string | null;
    tagApplied: boolean;
  };
  mirrorId: string | null;
  payload: {
    opportunityTitle: string;
    tagsToAppend: string[];
    crmContext: EcomCrmContextWithAttribution;
    lineSnapshot: EcomLineSnapshot;
    deepLink: string | null;
    attribution: WooOrderAttribution;
    omnichannelAssist: OmnichannelShowroomAssist;
    attributionNote: string | null;
  };
};

/** `crm_context` JSONB (zero-DDL) plus the PR #13.1 Day-1 attribution stamps. */
export type EcomCrmContextWithAttribution = EcomCrmContext & {
  attribution?: WooOrderAttribution;
  omnichannelAssist?: Extract<OmnichannelShowroomAssist, { assisted: true }> | null;
};

async function defaultPriorOrderCount(
  db: MiddlewareDb,
  contactId: string,
): Promise<number> {
  const rows = await db
    .select({ id: ecommerce_order_mirrors.id })
    .from(ecommerce_order_mirrors)
    .where(eq(ecommerce_order_mirrors.ghl_contact_id, contactId))
    .limit(2);
  return rows.length;
}

export async function upsertEcommerceOrderMirrorRow(
  db: MiddlewareDb,
  row: EcommerceOrderMirrorInsert,
): Promise<{ id: string }> {
  const [saved] = await db
    .insert(ecommerce_order_mirrors)
    .values({
      ...row,
      updated_at: new Date(),
    })
    .onConflictDoUpdate({
      target: ecommerce_order_mirrors.woo_order_id,
      set: {
        correlation_key: sql`excluded.correlation_key`,
        ghl_contact_id: sql`COALESCE(excluded.ghl_contact_id, ${ecommerce_order_mirrors.ghl_contact_id})`,
        ghl_opportunity_id: sql`COALESCE(excluded.ghl_opportunity_id, ${ecommerce_order_mirrors.ghl_opportunity_id})`,
        // Monotonic guard: replay of woo-ghl-ecom-upsert must never regress an advanced stage back to order_paid.
        ecommerce_stage: sql`CASE
          WHEN ${ecommerce_order_mirrors.ecommerce_stage} IN ('queued_factory', 'in_production', 'qc_ready', 'dispatched', 'delivered')
            AND excluded.ecommerce_stage = 'order_paid'
          THEN ${ecommerce_order_mirrors.ecommerce_stage}
          ELSE excluded.ecommerce_stage
        END`,
        katana_so_id: sql`COALESCE(excluded.katana_so_id, ${ecommerce_order_mirrors.katana_so_id})`,
        katana_mo_ids: sql`COALESCE(excluded.katana_mo_ids, ${ecommerce_order_mirrors.katana_mo_ids})`,
        promised_by: sql`COALESCE(excluded.promised_by, ${ecommerce_order_mirrors.promised_by})`,
        fulfillment_mode: sql`excluded.fulfillment_mode`,
        line_snapshot: sql`excluded.line_snapshot`,
        crm_context: sql`excluded.crm_context`,
        updated_at: sql`excluded.updated_at`,
      },
    })
    .returning({ id: ecommerce_order_mirrors.id });
  if (!saved) throw new Error("Failed to upsert ecommerce_order_mirrors row.");
  return saved;
}

/**
 * Race-safe Katana SO / MO linkage onto `ecommerce_order_mirrors` from `process-woocommerce-order`.
 * If `woo-ghl-ecom-upsert` already inserted the row, updates `katana_so_id` + merges `katana_mo_ids`.
 * If `woo-order` finished first, seeds the mirror row so `katanaMoDone` resolves immediately and
 * `upsertEcommerceOrderMirrorRow` preserves these Katana IDs when GHL upsert lands moments later.
 */
export async function linkKatanaIdsToEcommerceMirror(input: {
  wooOrderId: string;
  katanaSoId: number;
  katanaMoIds: readonly number[];
  fulfillmentMode: EcomFulfillmentMode;
  db?: MiddlewareDb;
}): Promise<void> {
  const db = input.db ?? getDb();
  const wooOrderId = input.wooOrderId.trim();
  if (!wooOrderId || !Number.isFinite(input.katanaSoId) || input.katanaSoId <= 0) return;

  const cleanMoIds = [...new Set(input.katanaMoIds.filter((n) => Number.isFinite(n) && n > 0))].sort(
    (a, b) => a - b,
  );
  const now = new Date();

  const existing = await db
    .select({
      id: ecommerce_order_mirrors.id,
      katana_mo_ids: ecommerce_order_mirrors.katana_mo_ids,
    })
    .from(ecommerce_order_mirrors)
    .where(eq(ecommerce_order_mirrors.woo_order_id, wooOrderId))
    .limit(1);

  if (existing[0]) {
    const merged = [
      ...new Set([
        ...(Array.isArray(existing[0].katana_mo_ids) ? existing[0].katana_mo_ids : []),
        ...cleanMoIds,
      ]),
    ].sort((a, b) => a - b);
    await db
      .update(ecommerce_order_mirrors)
      .set({
        katana_so_id: input.katanaSoId,
        katana_mo_ids: merged.length > 0 ? merged : null,
        updated_at: now,
      })
      .where(eq(ecommerce_order_mirrors.id, existing[0].id));
    return;
  }

  await db
    .insert(ecommerce_order_mirrors)
    .values({
      woo_order_id: wooOrderId,
      correlation_key: wooOrderId,
      ecommerce_stage: "order_paid",
      fulfillment_mode: input.fulfillmentMode,
      katana_so_id: input.katanaSoId,
      katana_mo_ids: cleanMoIds.length > 0 ? cleanMoIds : null,
      updated_at: now,
    })
    .onConflictDoUpdate({
      target: ecommerce_order_mirrors.woo_order_id,
      set: {
        katana_so_id: input.katanaSoId,
        katana_mo_ids:
          cleanMoIds.length > 0
            ? cleanMoIds
            : sql`${ecommerce_order_mirrors.katana_mo_ids}`,
        updated_at: now,
      },
    });
}

/**
 * Resolve Contact (email → E.164 phone → create), close showroom quote nurture
 * non-destructively, upsert E-Commerce Opportunity, persist mirror.
 */
export async function upsertWooPaidOrderToGhl(
  order: WooOrderWebhook,
  deps: EcomUpsertDeps = {},
): Promise<EcomUpsertResult> {
  const mode = (deps.getMode ?? getGhlEcomSyncMode)();
  const mutate = canMutateGhlEcom(mode);
  const http = withGhlRateLimitPause(
    deps.http ?? { get: ghlGet, post: ghlPost, put: ghlPut },
    deps.sleep,
  );
  const env = deps.env ?? process.env;
  const db = deps.db ?? getDb();
  const now = deps.now ?? (() => new Date());

  const wooOrderId = String(order.id);
  const fulfillmentMode = detectFulfillmentModeFromWoo(order);
  const lineSnapshot = buildHumanLineSnapshot(order);
  const customerName = customerNameFromWoo(order);
  const email = normalizeGhlEmail(order.billing?.email);
  const phoneE164 = normalizeGhlPhoneE164(order.billing?.phone);
  const totalRaw = order.total ?? "0";
  const monetaryValue = Number(totalRaw);
  const opportunityTitle = buildEcomOpportunityTitle({
    wooOrderId,
    customerName,
    total: totalRaw,
  });
  const noteBody = buildConvertedCheckoutNote({ wooOrderId, total: totalRaw });
  const attribution = extractWooOrderAttribution(order);
  let omnichannelAssist: OmnichannelShowroomAssist = { assisted: false, reason: "no_showroom_opportunity", tags: [] };
  let attributionNote: string | null = null;
  const envCfg = readEcomPipelineEnv(env);
  const promisedBy = computeDefaultPromisedBy(order, env, now);
  const promisedByIso = promisedBy.toISOString();

  let contact: GhlContactRecord | null = null;
  let contactAction: EcomUpsertResult["contactAction"] = "skipped";
  let openShowroom: GhlOpportunityRecord | null = null;
  let existingEcomOpp: GhlOpportunityRecord | null = null;
  let opportunityId: string | null = null;
  let tagsToAppend: string[] = [];
  let isRepeatBuyer = false;
  let quoteTagApplied = false;
  let checkoutPhoneDiffersFromCrm = false;
  let existingCrmPhone: string | null = null;
  let checkoutEmailDiffersFromCrm = false;
  let existingCrmEmail: string | null = null;

  const firstName = text(order.billing?.first_name);
  const lastName = text(order.billing?.last_name);

  if (mutate) {
    if (email) contact = await searchGhlContactByEmail(email, http);
    if (!contact && phoneE164) contact = await searchGhlContactByPhoneE164(phoneE164, http);

    const writePlan = planContactWritePayload({
      existing: contact,
      email,
      phoneE164,
      firstName,
      lastName,
      name: customerName,
    });

    if (writePlan.action === "create") {
      contact = await createGhlContact(writePlan.createPayload!, http);
      contactAction = "create";
    } else {
      contactAction = "reuse";
      const blankPatch = planContactBlankFieldPatch({
        existing: contact!,
        email,
        phoneE164,
        firstName,
        lastName,
        name: customerName,
      });
      if (blankPatch) {
        await updateGhlContactBlankFields(contact!.id, blankPatch, http);
        contact = {
          ...contact!,
          email: blankPatch.email ?? contact!.email,
          phone: blankPatch.phone ?? contact!.phone,
          firstName: blankPatch.firstName ?? contact!.firstName,
          lastName: blankPatch.lastName ?? contact!.lastName,
          name: blankPatch.name ?? contact!.name,
        };
      }
      existingCrmPhone = normalizeGhlPhoneE164(contact!.phone) ?? contact!.phone;
      checkoutPhoneDiffersFromCrm = detectCheckoutPhoneDiscrepancy(
        contact!.phone,
        phoneE164,
      );
      existingCrmEmail = normalizeGhlEmail(contact!.email) ?? contact!.email;
      checkoutEmailDiffersFromCrm = detectCheckoutEmailDiscrepancy(
        contact!.email,
        email,
      );
    }

    if (!contact) throw new Error("GHL contact resolution failed.");

    const priorCount = deps.countPriorOrdersForContact
      ? await deps.countPriorOrdersForContact(contact.id)
      : await defaultPriorOrderCount(db, contact.id);
    const openOpps = await listOpenOpportunitiesForContact(contact.id, http);
    let allOpps: GhlOpportunityRecord[] = [];
    existingEcomOpp = findExistingEcomOpportunity(openOpps, envCfg.pipelineId, wooOrderId);
    // Also search won/all for ecom opp idempotency when not in open list.
    if (!existingEcomOpp) {
      const cfg = readGhlConfig();
      if ("error" in cfg) throw new Error(cfg.error);
      const allPath = `/opportunities/search?location_id=${encodeURIComponent(
        cfg.locationId,
      )}&contact_id=${encodeURIComponent(contact.id)}&limit=50`;
      const allRes = await http.get(allPath);
      if (!allRes.ok) throw new Error(allRes.error);
      allOpps = records(allRes.body, "opportunities")
        .map(parseOpportunity)
        .filter((o): o is GhlOpportunityRecord => o !== null);
      existingEcomOpp = findExistingEcomOpportunity(allOpps, envCfg.pipelineId, wooOrderId);
      isRepeatBuyer =
        priorCount > 0 ||
        allOpps.some(
          (o) =>
            o.id !== existingEcomOpp?.id &&
            (o.pipelineId === envCfg.pipelineId ||
              o.name.toUpperCase().includes("WOO-#")),
        );
    } else {
      isRepeatBuyer = priorCount > 0 || openOpps.length > 1;
    }

    openShowroom = findOpenShowroomOpportunity(openOpps, envCfg.pipelineId);

    // PR #13.1 90-day omnichannel tagger: showroom Opportunities are READ here, never written.
    const seenOpps = new Map<string, GhlOpportunityRecord>();
    for (const o of [...openOpps, ...allOpps]) seenOpps.set(o.id, o);
    omnichannelAssist = planOmnichannelShowroomAssist({
      opportunities: [...seenOpps.values()].map((o) => ({
        id: o.id,
        pipelineId: o.pipelineId,
        assignedTo: o.assignedTo,
        createdAt: o.createdAt ?? null,
        updatedAt: o.updatedAt ?? null,
      })),
      ecomPipelineId: envCfg.pipelineId,
      orderAtMs: wooOrderAtMs(order as Record<string, unknown>),
    });

    const existingLower = contact.tags.map((x) => x.toLowerCase());
    tagsToAppend = [
      ...planContactTagsToAppend({
        existingTags: contact.tags,
        fulfillmentMode,
        isRepeatBuyer,
      }),
      ...omnichannelAssist.tags.filter((t) => !existingLower.includes(t.toLowerCase())),
    ];
    const nurtureTags = openShowroom
      ? [ONLINE_CHECKOUT_TAG].filter((t) => !existingLower.includes(t.toLowerCase()))
      : [];
    const allTags = [...new Set([...tagsToAppend, ...nurtureTags])];
    if (allTags.length > 0) {
      await appendGhlContactTags(contact.id, allTags, http);
      quoteTagApplied = nurtureTags.length > 0;
    }

    if (openShowroom) {
      await createGhlContactNote(contact.id, noteBody, http);
    }

    attributionNote = buildEcomAttributionNote({ wooOrderId, attribution, assist: omnichannelAssist });
    // Once per E-Commerce Opportunity: a replay that finds the existing opp adds no duplicate note.
    if (attributionNote && !existingEcomOpp) {
      await createGhlContactNote(contact.id, attributionNote, http);
    }

    if (checkoutPhoneDiffersFromCrm && phoneE164 && existingCrmPhone) {
      await createGhlContactNote(
        contact.id,
        buildCheckoutPhoneDiscrepancyNote({
          wooOrderId,
          checkoutPhone: phoneE164,
          crmPhone: existingCrmPhone,
        }),
        http,
      );
    }

    if (checkoutEmailDiffersFromCrm && email && existingCrmEmail) {
      await createGhlContactNote(
        contact.id,
        buildCheckoutEmailDiscrepancyNote({
          wooOrderId,
          checkoutEmail: email,
          crmEmail: existingCrmEmail,
        }),
        http,
      );
    }

    // Never overwrite assignedTo: inherit showroom rep onto the ecom opp only.
    const assignedTo = contact.assignedTo;
    const upserted = await upsertGhlEcommerceOpportunity({
      existingOpportunityId: existingEcomOpp?.id ?? null,
      existingOpportunityStageId: existingEcomOpp?.pipelineStageId ?? null,
      contactId: contact.id,
      title: opportunityTitle,
      monetaryValue: Number.isFinite(monetaryValue) ? monetaryValue : 0,
      assignedTo,
      promisedByIso,
      wooOrderId,
      attribution: {
        summary: attribution.summary,
        coupons: attribution.coupons,
        assistedByRepId: omnichannelAssist.assisted ? omnichannelAssist.repId : null,
      },
      statusMessage: buildEcomOrderPaidStatusMessage({ wooOrderId, customerName }),
      existingStatusFieldValue: existingEcomOpp
        ? readGhlOpportunityCustomFieldValue(
            existingEcomOpp,
            env.GHL_ECOM_CF_STATUS_MESSAGE?.trim() ?? "",
          )
        : null,
      http,
      env,
    });
    opportunityId = upserted.opportunityId;
  } else {
    // log mode: full payload plan, no mutating GHL calls.
    contactAction = "planned_create";
    tagsToAppend = planContactTagsToAppend({
      existingTags: [],
      fulfillmentMode,
      isRepeatBuyer: false,
    });
    logStructured("info", "ghl-ecom-upsert-dry-run", {
      wooOrderId,
      fulfillmentMode,
      opportunityTitle,
      tagsToAppend,
      emailPresent: Boolean(email),
      phonePresent: Boolean(phoneE164),
    });
  }

  const baseCrmContext = buildCrmContextFromContact({
    assignedTo: contact?.assignedTo ?? null,
    assignedToName: contact?.assignedToName ?? null,
    source: contact?.source ?? null,
    tags: [
      ...new Set([
        ...(contact?.tags ?? []),
        ...tagsToAppend,
        ...(quoteTagApplied ? [ONLINE_CHECKOUT_TAG] : []),
      ]),
    ],
    isRepeatBuyer,
    openShowroomOpportunityId: openShowroom?.id ?? null,
    customerName,
    customerEmail: email,
    customerPhone: phoneE164,
    crmPhone: existingCrmPhone,
    checkoutPhoneDiffersFromCrm,
    crmEmail: existingCrmEmail,
    checkoutEmailDiffersFromCrm,
  });
  const crmContext: EcomCrmContextWithAttribution = {
    ...baseCrmContext,
    attribution,
    omnichannelAssist: omnichannelAssist.assisted ? omnichannelAssist : null,
  };

  const deepLink = contact ? buildEcomHubDeepLink(contact.id) : null;
  const mirror = await upsertEcommerceOrderMirrorRow(db, {
    woo_order_id: wooOrderId,
    correlation_key: wooOrderId,
    ghl_contact_id: contact?.id ?? null,
    ghl_opportunity_id: opportunityId,
    ecommerce_stage: "order_paid",
    promised_by: promisedBy,
    fulfillment_mode: fulfillmentMode,
    line_snapshot: lineSnapshot,
    crm_context: crmContext,
    updated_at: now(),
  });

  return {
    ok: true,
    mode,
    dryRun: !mutate,
    wooOrderId,
    fulfillmentMode,
    ghlContactId: contact?.id ?? null,
    ghlOpportunityId: opportunityId,
    contactAction,
    quoteNurture: {
      openShowroomOpportunityId: openShowroom?.id ?? null,
      noteBody: openShowroom ? noteBody : null,
      tagApplied: quoteTagApplied,
    },
    mirrorId: mirror.id,
    payload: {
      opportunityTitle,
      tagsToAppend,
      crmContext,
      lineSnapshot,
      deepLink,
      attribution,
      omnichannelAssist,
      attributionNote,
    },
  };
}

/** Re-export GhlResult for callers that type against private-api. */
export type { GhlResult };
