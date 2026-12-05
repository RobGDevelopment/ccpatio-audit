/**
 * Packet ghl-ecom-4 — pure Live Orders embed lookup helpers (client-safe).
 *
 * Param parsing / filter / projection helpers are I/O-free for Vitest and
 * Client Components. DB reads live in `live-orders-query.ts` (server-only).
 */

import {
  ECOMMERCE_STAGES,
  type EcommerceStage,
  type EcomCrmContext,
  type EcomFulfillmentMode,
  type EcomMoProgressSnapshot,
  type EcomLineSnapshot,
  isEcommerceStage,
  isEcomFulfillmentMode,
} from "@/server/ecommerce/ecom-order-stage";

export const LIVE_ORDERS_DEFAULT_LIMIT = 50;
export const LIVE_ORDERS_MAX_LIMIT = 100;

export type LiveOrdersUrlFilters = {
  contactId: string | null;
  wooOrderId: string | null;
  opportunityId: string | null;
  q: string | null;
  limit: number;
};

export type LiveOrderListItem = {
  id: string;
  wooOrderId: string;
  ecommerceStage: EcommerceStage;
  stageLabel: string;
  fulfillmentMode: EcomFulfillmentMode;
  fulfillmentLabel: string;
  needsAttention: boolean;
  ghlContactId: string | null;
  ghlOpportunityId: string | null;
  katanaSoId: number | null;
  katanaMoIds: number[];
  /** CSR-safe display name (never raw option hashes). */
  customerName: string | null;
  /** Masked email for list pane (authorized embed only). */
  customerEmailMasked: string | null;
  /** Masked phone for list pane (authorized embed only). */
  customerPhoneMasked: string | null;
  promisedBy: string | null;
  updatedAt: string;
};

export type LiveOrderDetail = LiveOrderListItem & {
  trackingOrBol: string | null;
  moProgress: EcomMoProgressSnapshot | null;
  /** Human CPQ lines only — rawMeta stripped. */
  lines: Array<{
    name: string;
    sku: string | null;
    qty: number | null;
    finishes: Record<string, string | null> | null;
  }>;
  crmBadges: {
    isVip: boolean;
    isTradeOrDesigner: boolean;
    isRepeatBuyer: boolean;
    swatchTags: string[];
    assignedToName: string | null;
    checkoutPhoneDiffersFromCrm?: boolean;
    crmPhoneMasked?: string | null;
  };
};

const STAGE_LABELS: Record<EcommerceStage, string> = {
  order_paid: "Order Paid",
  queued_factory: "Queued Factory",
  in_production: "In Production",
  qc_ready: "QC Ready",
  dispatched: "Dispatched",
  delivered: "Delivered",
};

const FULFILLMENT_LABELS: Record<EcomFulfillmentMode, string> = {
  SCOTTSDALE_PICKUP: "Scottsdale Pickup",
  SOLANA_BEACH_PICKUP: "Solana Beach Pickup",
  FACTORY_WILL_CALL_PHOENIX: "Will Call — Factory Phoenix",
  FEDEX_LTL: "FedEx LTL",
  FACTORY_DELIVERY_TEAM: "Factory Delivery Team",
};

function firstParam(
  input: URLSearchParams | Record<string, string | string[] | undefined> | null | undefined,
  keys: readonly string[],
): string | null {
  if (!input) return null;
  const lowerKeys = keys.map((k) => k.toLowerCase());
  if (input instanceof URLSearchParams) {
    for (const key of keys) {
      const raw = input.get(key)?.trim() ?? "";
      if (!raw || /\{\{[^}]*\}\}/.test(raw)) continue;
      return raw;
    }
    for (const [k, v] of input.entries()) {
      if (!lowerKeys.includes(k.toLowerCase())) continue;
      const raw = v.trim();
      if (!raw || /\{\{[^}]*\}\}/.test(raw)) continue;
      return raw;
    }
    return null;
  }
  for (const key of keys) {
    const value = input[key];
    const raw = (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
    if (!raw || /\{\{[^}]*\}\}/.test(raw)) continue;
    return raw;
  }
  for (const [k, value] of Object.entries(input)) {
    if (!lowerKeys.includes(k.toLowerCase())) continue;
    const raw = (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
    if (!raw || /\{\{[^}]*\}\}/.test(raw)) continue;
    return raw;
  }
  return null;
}

function clampLimit(raw: string | null): number {
  if (!raw) return LIVE_ORDERS_DEFAULT_LIMIT;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return LIVE_ORDERS_DEFAULT_LIMIT;
  return Math.min(n, LIVE_ORDERS_MAX_LIMIT);
}

/** Parse embed menu / deep-link query params for Live Orders. */
export function parseLiveOrdersUrlFilters(
  input: URLSearchParams | Record<string, string | string[] | undefined> | null | undefined,
): LiveOrdersUrlFilters {
  return {
    contactId: firstParam(input, ["contactId", "contact_id"]),
    wooOrderId: firstParam(input, ["wooOrderId", "woo_order_id", "orderId", "order_id"]),
    opportunityId: firstParam(input, ["opportunityId", "opportunity_id"]),
    q: firstParam(input, ["q", "search", "query"]),
    limit: clampLimit(firstParam(input, ["limit"])),
  };
}

export function ecommerceStageLabel(stage: string | null | undefined): string {
  if (stage && isEcommerceStage(stage)) return STAGE_LABELS[stage];
  return "Unknown";
}

export function fulfillmentModeLabel(mode: string | null | undefined): string {
  if (mode && isEcomFulfillmentMode(mode)) return FULFILLMENT_LABELS[mode];
  return "Fulfillment";
}

/** Mask email for CSR list (keep domain). */
export function maskEmail(email: string | null | undefined): string | null {
  const raw = (email ?? "").trim().toLowerCase();
  if (!raw || !raw.includes("@")) return null;
  const [local, domain] = raw.split("@");
  if (!local || !domain) return null;
  if (local.length <= 2) return `${local[0] ?? "*"}***@${domain}`;
  return `${local.slice(0, 2)}***@${domain}`;
}

/** Mask phone keeping last 4 digits. */
export function maskPhone(phone: string | null | undefined): string | null {
  const raw = (phone ?? "").trim();
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 4) return "***";
  return `***-***-${digits.slice(-4)}`;
}

function normalizeSearchToken(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function digitsOnly(value: string): string {
  return value.replace(/\D/g, "");
}

/**
 * Build a lowercase haystack for instant search across Woo #, customer
 * name/email/phone, GHL ids, and Katana MO/SO refs.
 */
export function buildLiveOrderSearchHaystack(row: {
  woo_order_id: string;
  ghl_contact_id?: string | null;
  ghl_opportunity_id?: string | null;
  katana_so_id?: number | null;
  katana_mo_ids?: number[] | null;
  crm_context?: EcomCrmContext | null;
}): string {
  const crm = row.crm_context ?? null;
  const parts = [
    row.woo_order_id,
    `woo-${row.woo_order_id}`,
    row.ghl_contact_id ?? "",
    row.ghl_opportunity_id ?? "",
    row.katana_so_id != null ? String(row.katana_so_id) : "",
    row.katana_so_id != null ? `so-${row.katana_so_id}` : "",
    ...(row.katana_mo_ids ?? []).flatMap((id) => [String(id), `mo-${id}`]),
    crm?.customerName ?? "",
    crm?.customerEmail ?? "",
    crm?.customerPhone ?? "",
    digitsOnly(crm?.customerPhone ?? ""),
  ];
  return normalizeSearchToken(parts.filter(Boolean).join(" "));
}

export function liveOrderMatchesQuery(
  row: {
    woo_order_id: string;
    ghl_contact_id?: string | null;
    ghl_opportunity_id?: string | null;
    katana_so_id?: number | null;
    katana_mo_ids?: number[] | null;
    crm_context?: EcomCrmContext | null;
  },
  q: string | null | undefined,
): boolean {
  const term = normalizeSearchToken(q ?? "");
  if (!term) return true;
  const haystack = buildLiveOrderSearchHaystack(row);
  if (haystack.includes(term)) return true;
  const termDigits = digitsOnly(term);
  if (termDigits.length >= 4 && haystack.includes(termDigits)) return true;
  // Multi-token: all tokens must match.
  const tokens = term.split(" ").filter(Boolean);
  if (tokens.length > 1) return tokens.every((t) => haystack.includes(t));
  return false;
}

export function liveOrderMatchesFilters(
  row: {
    woo_order_id: string;
    ghl_contact_id?: string | null;
    ghl_opportunity_id?: string | null;
    katana_so_id?: number | null;
    katana_mo_ids?: number[] | null;
    crm_context?: EcomCrmContext | null;
  },
  filters: Pick<LiveOrdersUrlFilters, "contactId" | "wooOrderId" | "opportunityId" | "q">,
): boolean {
  if (filters.contactId && row.ghl_contact_id !== filters.contactId) return false;
  if (filters.wooOrderId && row.woo_order_id !== filters.wooOrderId) return false;
  if (filters.opportunityId && row.ghl_opportunity_id !== filters.opportunityId) return false;
  return liveOrderMatchesQuery(row, filters.q);
}

function asMoIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
}

/** Minimal mirror row shape for projection (avoids importing Drizzle schema on client). */
export type LiveOrderMirrorRowLike = {
  id: string;
  woo_order_id: string;
  ecommerce_stage: string;
  fulfillment_mode: string;
  needs_attention_at: Date | string | null;
  ghl_contact_id: string | null;
  ghl_opportunity_id: string | null;
  katana_so_id: number | null;
  katana_mo_ids: number[] | null;
  crm_context: EcomCrmContext | null;
  promised_by: Date | string | null;
  updated_at: Date | string;
  tracking_or_bol?: string | null;
  mo_progress?: EcomMoProgressSnapshot | null;
  line_snapshot?: EcomLineSnapshot | null;
};

function asIso(value: Date | string | null | undefined): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  const trimmed = String(value).trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function projectListItem(row: LiveOrderMirrorRowLike): LiveOrderListItem {
  const stage: EcommerceStage = isEcommerceStage(row.ecommerce_stage)
    ? row.ecommerce_stage
    : "order_paid";
  const mode: EcomFulfillmentMode = isEcomFulfillmentMode(row.fulfillment_mode)
    ? row.fulfillment_mode
    : "FEDEX_LTL";
  const crm = row.crm_context ?? null;
  return {
    id: row.id,
    wooOrderId: row.woo_order_id,
    ecommerceStage: stage,
    stageLabel: ecommerceStageLabel(stage),
    fulfillmentMode: mode,
    fulfillmentLabel: fulfillmentModeLabel(mode),
    needsAttention: row.needs_attention_at != null,
    ghlContactId: row.ghl_contact_id ?? null,
    ghlOpportunityId: row.ghl_opportunity_id ?? null,
    katanaSoId: row.katana_so_id ?? null,
    katanaMoIds: asMoIds(row.katana_mo_ids),
    customerName: crm?.customerName?.trim() || null,
    customerEmailMasked: maskEmail(crm?.customerEmail),
    customerPhoneMasked: maskPhone(crm?.customerPhone),
    promisedBy: asIso(row.promised_by),
    updatedAt: asIso(row.updated_at) ?? new Date(0).toISOString(),
  };
}

/** Strip rawMeta / internal hashes — human finishes only for CSR cockpit. */
export function projectHumanLines(snapshot: EcomLineSnapshot | null | undefined): LiveOrderDetail["lines"] {
  const lines = snapshot?.lines ?? [];
  return lines.map((line) => {
    const finishes: Record<string, string | null> = {};
    if (line.finishes) {
      for (const [slot, value] of Object.entries(line.finishes)) {
        const label = typeof value === "string" ? value.trim() : "";
        // Drop opaque internal option hashes (long hex / base64-ish blobs).
        if (!label) {
          finishes[slot] = null;
          continue;
        }
        if (/^[a-f0-9]{24,}$/i.test(label) || /^[A-Za-z0-9+/]{40,}={0,2}$/.test(label)) {
          finishes[slot] = null;
          continue;
        }
        finishes[slot] = label;
      }
    }
    return {
      name: line.name,
      sku: line.sku ?? null,
      qty: line.qty ?? null,
      finishes: Object.keys(finishes).length > 0 ? finishes : null,
    };
  });
}

export function projectLiveOrderDetail(row: LiveOrderMirrorRowLike): LiveOrderDetail {
  const base = projectListItem(row);
  const crm = row.crm_context ?? null;
  return {
    ...base,
    trackingOrBol: row.tracking_or_bol ?? null,
    moProgress: row.mo_progress ?? null,
    lines: projectHumanLines(row.line_snapshot ?? null),
    crmBadges: {
      isVip: crm?.isVip === true,
      isTradeOrDesigner: crm?.isTradeOrDesigner === true,
      isRepeatBuyer: crm?.isRepeatBuyer === true,
      swatchTags: [...(crm?.swatchTags ?? [])],
      assignedToName: crm?.assignedToName?.trim() || null,
      ...(crm?.checkoutPhoneDiffersFromCrm
        ? {
            checkoutPhoneDiffersFromCrm: true,
            crmPhoneMasked: maskPhone(crm.crmPhone),
          }
        : {}),
    },
  };
}

/** Stage order for UI pills (exported for tests). */
export function liveOrdersStageOrder(): readonly EcommerceStage[] {
  return ECOMMERCE_STAGES;
}
