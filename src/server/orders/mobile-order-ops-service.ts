/**
 * Phase 5 mobile order ops service (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §5.2–§5.6).
 *
 * Hard invariants:
 * - `ecommerce_order_mirrors` is strictly READ-ONLY from this module (zero INSERT/UPDATE/DELETE).
 * - Strictly isolated from fulfillment-recognition, ledger, checkout-quote, and internal brand
 *   config modules.
 * - Never writes to public `product-images`: delivery proofs are EXIF/XMP/IPTC/GPS-stripped via
 *   `processPhotoBytes` and stored in private `photo-intake/proofs/{wooOrderId}/{clientCaptureUuid}.jpg`.
 * - `MOBILE_DELIVERY_PILOT` defaults OFF; `MOBILE_ORDER_OPS_WRITE_MODE` defaults to `"log"`.
 * - Pre-0098/0099 databases degrade cleanly via cached `LIMIT 0` probe + `42P01`/`42703` fallback.
 */
import { and, desc, eq, inArray, isNotNull, lt, or } from "drizzle-orm";
import { createAssetSignedDownload } from "@/lib/supabase-storage";
import {
  PHOTO_INTAKE_BUCKET,
  PHOTO_STAGED_MISSING_MESSAGE,
  PhotoRejectedError,
  processPhotoBytes,
  stagingKeyFor,
  supabasePhotoStorage,
  type PhotoStorage,
} from "@/server/assets/photo-pipeline";
import { getDb } from "@/server/db/client";
import {
  catalog_ship_profiles,
  delivery_assembly_proofs,
  ecommerce_order_crate_audits,
  ecommerce_order_mirrors,
  ecommerce_order_ops_events,
  finished_goods_catalog,
  type DeliveryProofStage,
  type EcommerceOrderMirrorRow,
  type OrderQcChecks,
} from "@/server/db/schema";
import {
  parseWeightLb,
  resolveRosterNetDims,
  resolveShipProfileDimsBasis,
} from "@/server/ecommerce/build-dims";
import {
  ECOM_FULFILLMENT_MODES,
  isEcomFulfillmentMode,
  isEcommerceStage,
  type EcommerceStage,
  type EcomCrmContext,
  type EcomFulfillmentMode,
  type EcomLineSnapshot,
} from "@/server/ecommerce/ecom-order-stage";
import { ecommerceStageLabel, fulfillmentModeLabel } from "@/server/ecommerce/live-orders-lookup";
import { describeRosterLoadFailure } from "@/server/ecommerce/roster-load-error";
import {
  composeEcomStatusMessage,
  sendEcomStatusMessage,
  type ComposedStatusMessage,
  type SendEcomStatusMessageInput,
  type SendEcomStatusMessageResult,
  type StatusMessageChannel,
} from "@/server/ghl/ecom-status-message";
import {
  packHandlingUnits,
  type PackagingInputUnit,
  type PackagingResult,
} from "@/server/shipping/packaging-solver";
import type { HubStaffRole } from "@/server/staff/roles";
import { isUndefinedColumnError } from "@/server/staff/staff-access";

/* -------------------------------------------------------------------------- */
/* Constants & Flags                                                          */
/* -------------------------------------------------------------------------- */

export const MOBILE_ORDERS_MAX_LIMIT = 25;
export const DELIVERED_MASK_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const STATUS_MESSAGE_COOLDOWN_MS = 10 * 60 * 1000;
export const PROOF_SIGNED_URL_DEFAULT_SEC = 600;
export const PROOF_SIGNED_URL_MAX_SEC = 900;

export const DELIVERY_PROOF_STAGES = [
  "pre_release_qc",
  "dock_staged",
  "delivered_placed",
  "assembly_complete",
] as const satisfies readonly DeliveryProofStage[];

const PROOF_STAGE_SET: ReadonlySet<string> = new Set(DELIVERY_PROOF_STAGES);
const WOO_ORDER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SKU_MAX_LOOKUP = 50;

export type MobileOrderOpsWriteMode = "log" | "live";
export type OrderOpsSchemaState = "ready" | "pending_migration";

type EnvLike = Record<string, string | undefined>;
type OrderDb = ReturnType<typeof getDb>;

/** Default OFF; enabled only when `MOBILE_DELIVERY_PILOT` trimmed is `"1"` or case-insensitive `"on"`. */
export function mobileDeliveryPilotEnabled(env: EnvLike = process.env): boolean {
  const raw = String(env.MOBILE_DELIVERY_PILOT ?? "").trim().toLowerCase();
  return raw === "1" || raw === "on";
}

/** Default `"log"`; `"live"` only on exact trimmed `"live"`. */
export function mobileOrderOpsWriteMode(env: EnvLike = process.env): MobileOrderOpsWriteMode {
  return String(env.MOBILE_ORDER_OPS_WRITE_MODE ?? "").trim() === "live" ? "live" : "log";
}

/* -------------------------------------------------------------------------- */
/* Validation & Server-Derived Storage Keys                                   */
/* -------------------------------------------------------------------------- */

export function isValidWooOrderId(raw: unknown): raw is string {
  return typeof raw === "string" && WOO_ORDER_ID_RE.test(raw.trim());
}

export function isValidClientUuid(raw: unknown): raw is string {
  return typeof raw === "string" && UUID_RE.test(raw.trim());
}

export function isDeliveryProofStage(raw: unknown): raw is DeliveryProofStage {
  return typeof raw === "string" && PROOF_STAGE_SET.has(raw);
}

/** Private proof path inside `photo-intake` (outside `staging/` so the 24h sweeper keeps it). */
export function proofStoragePathFor(wooOrderId: string, clientCaptureUuid: string): string {
  const order = wooOrderId.trim();
  const uuid = clientCaptureUuid.trim().toLowerCase();
  if (!WOO_ORDER_ID_RE.test(order) || !UUID_RE.test(uuid)) {
    throw new Error("Invalid proof storage key input.");
  }
  return `proofs/${order}/${uuid}.jpg`;
}

export function clampProofSignedUrlTtl(seconds: number = PROOF_SIGNED_URL_DEFAULT_SEC): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return PROOF_SIGNED_URL_DEFAULT_SEC;
  return Math.min(Math.floor(seconds), PROOF_SIGNED_URL_MAX_SEC);
}

/* -------------------------------------------------------------------------- */
/* Pre-migration 42P01 / 42703 probe (reusing existing classifiers)            */
/* -------------------------------------------------------------------------- */

const PENDING_MIGRATION_TTL_MS = 60_000;
let schemaProbeCache = new WeakMap<object, { state: OrderOpsSchemaState; expiresAt: number }>();

export function resetOrderOpsSchemaCacheForTests(): void {
  schemaProbeCache = new WeakMap();
}

export function isOrderOpsSchemaDriftError(error: unknown): boolean {
  return isUndefinedColumnError(error) || describeRosterLoadFailure(error).code === "schema_drift";
}

export async function orderOpsSchemaState(
  db: OrderDb = getDb(),
  opts: { nowMs?: number } = {},
): Promise<OrderOpsSchemaState> {
  const nowMs = opts.nowMs ?? Date.now();
  const key = db as object;
  const cached = schemaProbeCache.get(key);
  if (cached && nowMs < cached.expiresAt) return cached.state;
  try {
    await db
      .select({ id: delivery_assembly_proofs.id })
      .from(delivery_assembly_proofs)
      .limit(0);
    await db
      .select({ id: ecommerce_order_ops_events.id })
      .from(ecommerce_order_ops_events)
      .limit(0);
    await db
      .select({ id: ecommerce_order_crate_audits.id })
      .from(ecommerce_order_crate_audits)
      .limit(0);
    schemaProbeCache.set(key, { state: "ready", expiresAt: Number.POSITIVE_INFINITY });
    return "ready";
  } catch (error) {
    if (isOrderOpsSchemaDriftError(error)) {
      schemaProbeCache.set(key, {
        state: "pending_migration",
        expiresAt: nowMs + PENDING_MIGRATION_TTL_MS,
      });
      return "pending_migration";
    }
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* §5.5 Address / PII masking                                                 */
/* -------------------------------------------------------------------------- */

type CrmContextWithOptionalAddress = EcomCrmContext & {
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  postalCode?: string | null;
  street?: string | null;
  streetAddress?: string | null;
  shippingCity?: string | null;
  shippingState?: string | null;
  shippingZip?: string | null;
};

export function shouldMaskDeliveredOrderPii(
  order: { ecommerceStage: string | null | undefined; updatedAt: Date | string | null | undefined },
  viewerRole: HubStaffRole,
  nowMs: number = Date.now(),
): boolean {
  if (viewerRole === "exec_admin") return false;
  if (order.ecommerceStage !== "delivered") return false;
  if (!order.updatedAt) return false;
  const updatedMs =
    order.updatedAt instanceof Date ? order.updatedAt.getTime() : Date.parse(String(order.updatedAt));
  if (!Number.isFinite(updatedMs)) return false;
  return nowMs - updatedMs > DELIVERED_MASK_AGE_MS;
}

function extractCityZip(crm: CrmContextWithOptionalAddress | null): string | null {
  if (!crm) return null;
  const city = (crm.city ?? crm.shippingCity ?? "").trim();
  const state = (crm.state ?? crm.shippingState ?? "").trim();
  const zip = (crm.zip ?? crm.postalCode ?? crm.shippingZip ?? "").trim();
  const head = [city, state].filter(Boolean).join(", ");
  const combined = [head, zip].filter(Boolean).join(" ");
  return combined.length > 0 ? combined : null;
}

export function maskOrderContactForViewer(
  row: Pick<EcommerceOrderMirrorRow, "ecommerce_stage" | "updated_at" | "crm_context">,
  viewerRole: HubStaffRole,
  nowMs: number = Date.now(),
): {
  piiMasked: boolean;
  customerName: string | null;
  customerPhone: string | null;
  streetAddress: string | null;
  cityZip: string | null;
} {
  const crm = (row.crm_context ?? null) as CrmContextWithOptionalAddress | null;
  const cityZip = extractCityZip(crm);
  const masked = shouldMaskDeliveredOrderPii(
    { ecommerceStage: row.ecommerce_stage, updatedAt: row.updated_at },
    viewerRole,
    nowMs,
  );
  if (masked) {
    return {
      piiMasked: true,
      customerName: null,
      customerPhone: null,
      streetAddress: null,
      cityZip,
    };
  }
  const street = (crm?.streetAddress ?? crm?.street ?? "").trim() || null;
  return {
    piiMasked: false,
    customerName: crm?.customerName?.trim() || null,
    customerPhone: crm?.customerPhone?.trim() || null,
    streetAddress: street,
    cityZip,
  };
}

/* -------------------------------------------------------------------------- */
/* Solver input builder & delta calculation (pure, no env reads)              */
/* -------------------------------------------------------------------------- */

export type ShipProfileLookupRow = {
  global_sku: string;
  length_in: string | number | null;
  width_in: string | number | null;
  height_in: string | number | null;
  weight_lb: string | number | null;
  ship_mode: "ltl" | "parcel" | "white_glove_only" | "not_shipped" | null;
  freight_auto_derived: boolean;
};

export type FgcDimLookupRow = {
  global_sku: string;
  length: string | null;
  depth: string | null;
  height: string | null;
  weight: string | null;
  overall_width_in: string | number | null;
  overall_depth_in: string | number | null;
  overall_height_in: string | number | null;
  diameter_in: string | number | null;
  net_weight_lbs: string | number | null;
};

function parseStrictPositiveNumber(raw: unknown): number {
  if (typeof raw === "number") return raw;
  if (typeof raw === "string" && raw.trim() !== "") return Number(raw);
  return Number.NaN;
}

function posNum(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function buildPackagingInputUnitsForOrder(
  lines: EcomLineSnapshot["lines"],
  shipBySku: ReadonlyMap<string, ShipProfileLookupRow>,
  fgcBySku: ReadonlyMap<string, FgcDimLookupRow>,
): PackagingInputUnit[] {
  const units: PackagingInputUnit[] = [];
  for (const line of lines) {
    const sku = (line.sku ?? "").trim().toUpperCase();
    if (!sku) continue;
    const ship = shipBySku.get(sku);
    if (!ship) continue;
    const fgc = fgcBySku.get(sku);
    const lengthIn = posNum(ship.length_in);
    const widthIn = posNum(ship.width_in);
    const heightIn = posNum(ship.height_in);
    const weightLb = posNum(ship.weight_lb);
    if (lengthIn == null || widthIn == null || heightIn == null || weightLb == null) continue;
    const { basis } = resolveShipProfileDimsBasis({
      freightAutoDerived: ship.freight_auto_derived,
      shipLengthIn: lengthIn,
      shipWidthIn: widthIn,
      shipHeightIn: heightIn,
      overallWidthIn: fgc?.overall_width_in,
      overallDepthIn: fgc?.overall_depth_in,
      overallHeightIn: fgc?.overall_height_in,
      diameterIn: fgc?.diameter_in,
      globalSku: sku,
    });
    const qtyRaw = typeof line.qty === "number" && Number.isFinite(line.qty) ? Math.floor(line.qty) : 1;
    const qty = Math.min(Math.max(qtyRaw, 1), 20);
    for (let i = 0; i < qty; i += 1) {
      units.push({
        sku,
        canonicalSku: sku,
        lengthIn,
        widthIn,
        heightIn,
        weightLb,
        shipMode: ship.ship_mode ?? "ltl",
        productName: line.name,
        dimsBasis: basis,
        weightBasis: ship.freight_auto_derived ? "derived_gross" : "net",
      });
    }
  }
  return units;
}

export type CrateSolverSummary = {
  unitCount: number;
  lengthIn: number;
  widthIn: number;
  heightIn: number;
  totalWeightLb: number;
};

export function summarizePackagingResult(result: PackagingResult): CrateSolverSummary {
  const units = result.handlingUnits;
  if (units.length === 0) {
    return { unitCount: 0, lengthIn: 0, widthIn: 0, heightIn: 0, totalWeightLb: 0 };
  }
  return {
    unitCount: units.length,
    lengthIn: Math.max(...units.map((u) => u.lengthIn)),
    widthIn: Math.max(...units.map((u) => u.widthIn)),
    heightIn: Math.max(...units.map((u) => u.heightIn)),
    totalWeightLb: Math.round(units.reduce((sum, u) => sum + u.totalWeightLb, 0) * 100) / 100,
  };
}

export type CrateAuditComparison = {
  solverLegacy: PackagingResult;
  solverAuto: PackagingResult;
  legacySummary: CrateSolverSummary;
  autoSummary: CrateSolverSummary;
  deltaFromLegacy: {
    lengthIn: number;
    widthIn: number;
    heightIn: number;
    weightLb: number;
  };
  deltaFromAuto: {
    lengthIn: number;
    widthIn: number;
    heightIn: number;
    weightLb: number;
  };
};

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Computes BOTH `legacy_double_pad` and `auto` solver snapshots side-by-side without reading
 * or mutating `process.env.FEDEX_SHIP_PROFILE_BASIS_MODE` (AC-5.4).
 */
export function compareCrateAuditSolvers(
  inputUnits: readonly PackagingInputUnit[],
  actual: { lengthIn: number; widthIn: number; heightIn: number; weightLbs: number },
): CrateAuditComparison {
  const solverLegacy = packHandlingUnits(inputUnits, "legacy_double_pad");
  const solverAuto = packHandlingUnits(inputUnits, "auto");
  const legacySummary = summarizePackagingResult(solverLegacy);
  const autoSummary = summarizePackagingResult(solverAuto);
  return {
    solverLegacy,
    solverAuto,
    legacySummary,
    autoSummary,
    deltaFromLegacy: {
      lengthIn: round2(actual.lengthIn - legacySummary.lengthIn),
      widthIn: round2(actual.widthIn - legacySummary.widthIn),
      heightIn: round2(actual.heightIn - legacySummary.heightIn),
      weightLb: round2(actual.weightLbs - legacySummary.totalWeightLb),
    },
    deltaFromAuto: {
      lengthIn: round2(actual.lengthIn - autoSummary.lengthIn),
      widthIn: round2(actual.widthIn - autoSummary.widthIn),
      heightIn: round2(actual.heightIn - autoSummary.heightIn),
      weightLb: round2(actual.weightLbs - autoSummary.totalWeightLb),
    },
  };
}

export function buildSkuSummary(lines: EcomLineSnapshot["lines"]): string {
  const tokens = lines
    .map((l) => {
      const sku = (l.sku ?? "").trim().toUpperCase();
      const qty = typeof l.qty === "number" && l.qty > 1 ? `x${Math.floor(l.qty)}` : "";
      return sku ? `${sku}${qty}` : "";
    })
    .filter(Boolean);
  return tokens.length > 0 ? tokens.join(", ").slice(0, 240) : "UNMAPPED_SKUS";
}

/* -------------------------------------------------------------------------- */
/* Read-only mirror loaders                                                   */
/* -------------------------------------------------------------------------- */

export type MobileOrderListItem = {
  id: string;
  wooOrderId: string;
  ecommerceStage: EcommerceStage;
  stageLabel: string;
  fulfillmentMode: EcomFulfillmentMode;
  fulfillmentLabel: string;
  needsAttention: boolean;
  promisedBy: string | null;
  updatedAt: string;
  lineCount: number;
  piiMasked: boolean;
  customerLabel: string | null;
  cityZip: string | null;
};

export type ListMobileOrdersResult =
  | {
      status: "ok";
      sidecarStatus: OrderOpsSchemaState;
      orders: MobileOrderListItem[];
      nextCursor: string | null;
    }
  | {
      status: "unavailable";
      sidecarStatus: "pending_migration";
      orders: [];
      nextCursor: null;
    };

function encodeCursor(updatedAt: Date, id: string): string {
  return `${updatedAt.toISOString()}|${id}`;
}

function decodeCursor(raw: string | null | undefined): { updatedAt: Date; id: string } | null {
  const clean = (raw ?? "").trim();
  if (!clean) return null;
  const sep = clean.indexOf("|");
  if (sep <= 0) return null;
  const ts = new Date(clean.slice(0, sep));
  const id = clean.slice(sep + 1).trim();
  if (Number.isNaN(ts.getTime()) || !UUID_RE.test(id)) return null;
  return { updatedAt: ts, id };
}

function asIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export async function listMobileOrders(
  input: {
    lane?: string | null;
    needsAttention?: boolean;
    cursor?: string | null;
    limit?: number;
    viewerRole: HubStaffRole;
    now?: Date;
  },
  deps: { db?: OrderDb; schemaState?: () => Promise<OrderOpsSchemaState> } = {},
): Promise<ListMobileOrdersResult> {
  const db = deps.db ?? getDb();
  const nowMs = (input.now ?? new Date()).getTime();
  const limit = Math.min(Math.max(Math.floor(input.limit ?? MOBILE_ORDERS_MAX_LIMIT), 1), MOBILE_ORDERS_MAX_LIMIT);

  let sidecarStatus: OrderOpsSchemaState = "pending_migration";
  try {
    sidecarStatus = await (deps.schemaState ?? (() => orderOpsSchemaState(db, { nowMs })))();
  } catch {
    sidecarStatus = "pending_migration";
  }

  const predicates = [];
  const laneRaw = (input.lane ?? "").trim();
  if (laneRaw && isEcomFulfillmentMode(laneRaw)) {
    predicates.push(eq(ecommerce_order_mirrors.fulfillment_mode, laneRaw));
  }
  if (input.needsAttention) {
    predicates.push(isNotNull(ecommerce_order_mirrors.needs_attention_at));
  }
  const cursor = decodeCursor(input.cursor);
  if (cursor) {
    predicates.push(
      or(
        lt(ecommerce_order_mirrors.updated_at, cursor.updatedAt),
        and(
          eq(ecommerce_order_mirrors.updated_at, cursor.updatedAt),
          lt(ecommerce_order_mirrors.id, cursor.id),
        ),
      ),
    );
  }

  try {
    const fetchLimit = limit + 1;
    const rows = (await db
      .select({
        id: ecommerce_order_mirrors.id,
        woo_order_id: ecommerce_order_mirrors.woo_order_id,
        ecommerce_stage: ecommerce_order_mirrors.ecommerce_stage,
        fulfillment_mode: ecommerce_order_mirrors.fulfillment_mode,
        promised_by: ecommerce_order_mirrors.promised_by,
        needs_attention_at: ecommerce_order_mirrors.needs_attention_at,
        line_snapshot: ecommerce_order_mirrors.line_snapshot,
        crm_context: ecommerce_order_mirrors.crm_context,
        updated_at: ecommerce_order_mirrors.updated_at,
      })
      .from(ecommerce_order_mirrors)
      .where(predicates.length > 0 ? and(...predicates) : undefined)
      .orderBy(desc(ecommerce_order_mirrors.updated_at), desc(ecommerce_order_mirrors.id))
      .limit(Math.min(fetchLimit, 50))) as Array<
      Pick<
        EcommerceOrderMirrorRow,
        | "id"
        | "woo_order_id"
        | "ecommerce_stage"
        | "fulfillment_mode"
        | "promised_by"
        | "needs_attention_at"
        | "line_snapshot"
        | "crm_context"
        | "updated_at"
      >
    >;

    const filtered = input.needsAttention
      ? rows.filter((r) => r.needs_attention_at != null)
      : rows;
    const hasMore = filtered.length > limit;
    const page = filtered.slice(0, limit);
    const last = hasMore ? page[page.length - 1] : undefined;

    return {
      status: "ok",
      sidecarStatus,
      orders: page.map((row) => {
        const contact = maskOrderContactForViewer(row, input.viewerRole, nowMs);
        const stage: EcommerceStage = isEcommerceStage(row.ecommerce_stage)
          ? row.ecommerce_stage
          : "order_paid";
        const mode: EcomFulfillmentMode = isEcomFulfillmentMode(row.fulfillment_mode)
          ? row.fulfillment_mode
          : "FEDEX_LTL";
        return {
          id: row.id,
          wooOrderId: row.woo_order_id,
          ecommerceStage: stage,
          stageLabel: ecommerceStageLabel(stage),
          fulfillmentMode: mode,
          fulfillmentLabel: fulfillmentModeLabel(mode),
          needsAttention: row.needs_attention_at != null,
          promisedBy: asIso(row.promised_by),
          updatedAt: asIso(row.updated_at) ?? new Date(0).toISOString(),
          lineCount: row.line_snapshot?.lines?.length ?? 0,
          piiMasked: contact.piiMasked,
          customerLabel: contact.piiMasked ? contact.cityZip : contact.customerName,
          cityZip: contact.cityZip,
        };
      }),
      nextCursor: last ? encodeCursor(new Date(last.updated_at), last.id) : null,
    };
  } catch {
    return {
      status: "unavailable",
      sidecarStatus: "pending_migration",
      orders: [],
      nextCursor: null,
    };
  }
}

export type MobileOrderLineView = {
  name: string;
  sku: string | null;
  qty: number | null;
  finishes: Array<{ slot: string; label: string }>;
  netDimsLabel: string | null;
};

export type MobileOrderProofView = {
  id: string;
  proofStage: DeliveryProofStage;
  pixelWidth: number;
  pixelHeight: number;
  capturedAt: string;
  signedUrl: string | null;
};

export type MobileOrderEventView = {
  id: string;
  eventType: string;
  qcChecks: OrderQcChecks | null;
  ghlOutcome: string | null;
  recordedAt: string;
};

export type MobileOrderCrateAuditView = {
  id: string;
  skuSummary: string;
  actualLengthIn: number;
  actualWidthIn: number;
  actualHeightIn: number;
  actualWeightLbs: number;
  legacySummary: CrateSolverSummary;
  autoSummary: CrateSolverSummary;
  measuredAt: string;
};

export type MobileOrderDetailView = {
  id: string;
  wooOrderId: string;
  ecommerceStage: EcommerceStage;
  stageLabel: string;
  fulfillmentMode: EcomFulfillmentMode;
  fulfillmentLabel: string;
  needsAttention: boolean;
  promisedBy: string | null;
  trackingOrBol: string | null;
  updatedAt: string;
  ghlContactId: string | null;
  ghlOpportunityId: string | null;
  piiMasked: boolean;
  customerName: string | null;
  customerPhone: string | null;
  streetAddress: string | null;
  cityZip: string | null;
  lines: MobileOrderLineView[];
  skuSummary: string;
  solverLegacySummary: CrateSolverSummary;
  solverAutoSummary: CrateSolverSummary;
  statusPreview: ComposedStatusMessage;
  proofs: MobileOrderProofView[];
  events: MobileOrderEventView[];
  crateAudits: MobileOrderCrateAuditView[];
};

export type LoadMobileOrderResult =
  | { status: "ok"; sidecarStatus: OrderOpsSchemaState; order: MobileOrderDetailView }
  | { status: "not_found" }
  | { status: "unavailable" };

function projectSafeFinishes(
  raw: Record<string, string | null | undefined> | null | undefined,
): Array<{ slot: string; label: string }> {
  if (!raw) return [];
  const out: Array<{ slot: string; label: string }> = [];
  for (const [slot, val] of Object.entries(raw)) {
    const label = typeof val === "string" ? val.trim() : "";
    if (!label) continue;
    if (/^[a-f0-9]{24,}$/i.test(label) || /^[A-Za-z0-9+/]{40,}={0,2}$/.test(label)) continue;
    out.push({ slot, label });
  }
  return out;
}

function formatNetDimsLabel(net: {
  length: string | null;
  depth: string | null;
  height: string | null;
  weight: string | null;
}): string | null {
  const parts = [net.length, net.depth, net.height].filter((v): v is string => Boolean(v?.trim()));
  if (parts.length === 0) return null;
  const dims = parts.join(" × ") + " in";
  const wt = net.weight ? parseWeightLb(net.weight) : null;
  return wt ? `${dims} · ${Math.round(wt)} lb` : dims;
}

async function readOrderMirrorByWooId(
  db: OrderDb,
  wooOrderId: string,
): Promise<EcommerceOrderMirrorRow | null> {
  const rows = (await db
    .select()
    .from(ecommerce_order_mirrors)
    .where(eq(ecommerce_order_mirrors.woo_order_id, wooOrderId))
    .limit(1)) as EcommerceOrderMirrorRow[];
  return rows[0] ?? null;
}

async function loadCatalogContextForLines(
  db: OrderDb,
  lines: EcomLineSnapshot["lines"],
): Promise<{
  shipBySku: Map<string, ShipProfileLookupRow>;
  fgcBySku: Map<string, FgcDimLookupRow>;
}> {
  const skus = [
    ...new Set(
      lines
        .map((l) => (l.sku ?? "").trim().toUpperCase())
        .filter((s) => s.length > 0),
    ),
  ].slice(0, SKU_MAX_LOOKUP);

  const shipBySku = new Map<string, ShipProfileLookupRow>();
  const fgcBySku = new Map<string, FgcDimLookupRow>();
  if (skus.length === 0) return { shipBySku, fgcBySku };

  const [shipRows, fgcRows] = await Promise.all([
    db
      .select({
        global_sku: catalog_ship_profiles.global_sku,
        length_in: catalog_ship_profiles.length_in,
        width_in: catalog_ship_profiles.width_in,
        height_in: catalog_ship_profiles.height_in,
        weight_lb: catalog_ship_profiles.weight_lb,
        ship_mode: catalog_ship_profiles.ship_mode,
        freight_auto_derived: catalog_ship_profiles.freight_auto_derived,
      })
      .from(catalog_ship_profiles)
      .where(inArray(catalog_ship_profiles.global_sku, skus))
      .limit(SKU_MAX_LOOKUP) as Promise<ShipProfileLookupRow[]>,
    db
      .select({
        global_sku: finished_goods_catalog.global_sku,
        length: finished_goods_catalog.length,
        depth: finished_goods_catalog.depth,
        height: finished_goods_catalog.height,
        weight: finished_goods_catalog.weight,
        overall_width_in: finished_goods_catalog.overall_width_in,
        overall_depth_in: finished_goods_catalog.overall_depth_in,
        overall_height_in: finished_goods_catalog.overall_height_in,
        diameter_in: finished_goods_catalog.diameter_in,
        net_weight_lbs: finished_goods_catalog.net_weight_lbs,
      })
      .from(finished_goods_catalog)
      .where(inArray(finished_goods_catalog.global_sku, skus))
      .limit(SKU_MAX_LOOKUP) as Promise<FgcDimLookupRow[]>,
  ]);

  for (const row of shipRows) shipBySku.set(row.global_sku.toUpperCase(), row);
  for (const row of fgcRows) fgcBySku.set(row.global_sku.toUpperCase(), row);
  return { shipBySku, fgcBySku };
}

async function defaultSignProofViewUrl(
  storagePath: string,
  expiresInSec: number,
  env: EnvLike = process.env,
): Promise<string | null> {
  if (env.QA_EGRESS_BLOCK === "1") return null;
  return createAssetSignedDownload(
    PHOTO_INTAKE_BUCKET,
    storagePath,
    clampProofSignedUrlTtl(expiresInSec),
  );
}

export async function loadMobileOrder(
  wooOrderId: string,
  input: { viewerRole: HubStaffRole; now?: Date },
  deps: {
    db?: OrderDb;
    schemaState?: () => Promise<OrderOpsSchemaState>;
    signViewUrl?: (path: string, ttlSec: number) => Promise<string | null>;
    env?: EnvLike;
  } = {},
): Promise<LoadMobileOrderResult> {
  const cleanId = wooOrderId.trim();
  if (!isValidWooOrderId(cleanId)) return { status: "not_found" };

  const db = deps.db ?? getDb();
  const nowMs = (input.now ?? new Date()).getTime();
  const env = deps.env ?? process.env;
  const signViewUrl =
    deps.signViewUrl ?? ((path: string, ttlSec: number) => defaultSignProofViewUrl(path, ttlSec, env));

  try {
    const mirror = await readOrderMirrorByWooId(db, cleanId);
    if (!mirror) return { status: "not_found" };

    const rawLines = mirror.line_snapshot?.lines ?? [];
    const { shipBySku, fgcBySku } = await loadCatalogContextForLines(db, rawLines).catch(() => ({
      shipBySku: new Map<string, ShipProfileLookupRow>(),
      fgcBySku: new Map<string, FgcDimLookupRow>(),
    }));

    const lines: MobileOrderLineView[] = rawLines.map((line) => {
      const sku = (line.sku ?? "").trim().toUpperCase() || null;
      const fgc = sku ? fgcBySku.get(sku) : undefined;
      const ship = sku ? shipBySku.get(sku) : undefined;
      const netDimsLabel =
        fgc || ship
          ? formatNetDimsLabel(
              resolveRosterNetDims({
                legacyLength: fgc?.length,
                legacyDepth: fgc?.depth,
                legacyHeight: fgc?.height,
                legacyWeight: fgc?.weight,
                overallWidthIn: fgc?.overall_width_in,
                overallDepthIn: fgc?.overall_depth_in,
                overallHeightIn: fgc?.overall_height_in,
                diameterIn: fgc?.diameter_in,
                netWeightLbs: fgc?.net_weight_lbs,
                shipLengthIn: ship?.length_in,
                shipWidthIn: ship?.width_in,
                shipHeightIn: ship?.height_in,
                shipWeightLb: ship?.weight_lb,
                freightAutoDerived: ship?.freight_auto_derived ?? false,
                globalSku: sku,
              }),
            )
          : null;
      return {
        name: line.name,
        sku,
        qty: line.qty ?? null,
        finishes: projectSafeFinishes(line.finishes),
        netDimsLabel,
      };
    });

    const solverUnits = buildPackagingInputUnitsForOrder(rawLines, shipBySku, fgcBySku);
    const solverLegacySummary = summarizePackagingResult(
      packHandlingUnits(solverUnits, "legacy_double_pad"),
    );
    const solverAutoSummary = summarizePackagingResult(packHandlingUnits(solverUnits, "auto"));

    const contact = maskOrderContactForViewer(mirror, input.viewerRole, nowMs);
    const stage: EcommerceStage = isEcommerceStage(mirror.ecommerce_stage)
      ? mirror.ecommerce_stage
      : "order_paid";
    const mode: EcomFulfillmentMode = isEcomFulfillmentMode(mirror.fulfillment_mode)
      ? mirror.fulfillment_mode
      : "FEDEX_LTL";
    const promisedBy = asIso(mirror.promised_by);

    const statusPreview = composeEcomStatusMessage({
      wooOrderId: mirror.woo_order_id,
      ecommerceStage: stage,
      fulfillmentMode: mode,
      trackingOrBol: mirror.tracking_or_bol,
      customerName: contact.piiMasked ? null : contact.customerName,
      promisedByIso: promisedBy,
    });

    let sidecarStatus: OrderOpsSchemaState = "pending_migration";
    try {
      sidecarStatus = await (deps.schemaState ?? (() => orderOpsSchemaState(db, { nowMs })))();
    } catch {
      sidecarStatus = "pending_migration";
    }

    let proofs: MobileOrderProofView[] = [];
    let events: MobileOrderEventView[] = [];
    let crateAudits: MobileOrderCrateAuditView[] = [];

    if (sidecarStatus === "ready") {
      try {
        const [proofRows, eventRows, crateRows] = await Promise.all([
          db
            .select({
              id: delivery_assembly_proofs.id,
              proof_stage: delivery_assembly_proofs.proof_stage,
              storage_path: delivery_assembly_proofs.storage_path,
              pixel_width: delivery_assembly_proofs.pixel_width,
              pixel_height: delivery_assembly_proofs.pixel_height,
              captured_at: delivery_assembly_proofs.captured_at,
            })
            .from(delivery_assembly_proofs)
            .where(eq(delivery_assembly_proofs.woo_order_id, cleanId))
            .orderBy(desc(delivery_assembly_proofs.captured_at))
            .limit(20) as Promise<
            Array<{
              id: string;
              proof_stage: DeliveryProofStage;
              storage_path: string;
              pixel_width: number;
              pixel_height: number;
              captured_at: Date;
            }>
          >,
          db
            .select({
              id: ecommerce_order_ops_events.id,
              event_type: ecommerce_order_ops_events.event_type,
              qc_checks: ecommerce_order_ops_events.qc_checks,
              ghl_outcome: ecommerce_order_ops_events.ghl_outcome,
              recorded_at: ecommerce_order_ops_events.recorded_at,
            })
            .from(ecommerce_order_ops_events)
            .where(eq(ecommerce_order_ops_events.woo_order_id, cleanId))
            .orderBy(desc(ecommerce_order_ops_events.recorded_at))
            .limit(20) as Promise<
            Array<{
              id: string;
              event_type: string;
              qc_checks: OrderQcChecks | null;
              ghl_outcome: string | null;
              recorded_at: Date;
            }>
          >,
          db
            .select({
              id: ecommerce_order_crate_audits.id,
              sku_summary: ecommerce_order_crate_audits.sku_summary,
              actual_length_in: ecommerce_order_crate_audits.actual_length_in,
              actual_width_in: ecommerce_order_crate_audits.actual_width_in,
              actual_height_in: ecommerce_order_crate_audits.actual_height_in,
              actual_weight_lbs: ecommerce_order_crate_audits.actual_weight_lbs,
              solver_legacy_json: ecommerce_order_crate_audits.solver_legacy_json,
              solver_auto_json: ecommerce_order_crate_audits.solver_auto_json,
              measured_at: ecommerce_order_crate_audits.measured_at,
            })
            .from(ecommerce_order_crate_audits)
            .where(eq(ecommerce_order_crate_audits.woo_order_id, cleanId))
            .orderBy(desc(ecommerce_order_crate_audits.measured_at))
            .limit(10) as unknown as Promise<
            Array<{
              id: string;
              sku_summary: string;
              actual_length_in: string;
              actual_width_in: string;
              actual_height_in: string;
              actual_weight_lbs: string;
              solver_legacy_json: PackagingResult;
              solver_auto_json: PackagingResult;
              measured_at: Date;
            }>
          >,
        ]);

        proofs = await Promise.all(
          proofRows.map(async (p) => ({
            id: p.id,
            proofStage: p.proof_stage,
            pixelWidth: p.pixel_width,
            pixelHeight: p.pixel_height,
            capturedAt: asIso(p.captured_at) ?? new Date(0).toISOString(),
            signedUrl: await signViewUrl(p.storage_path, PROOF_SIGNED_URL_DEFAULT_SEC).catch(() => null),
          })),
        );
        events = eventRows.map((e) => ({
          id: e.id,
          eventType: e.event_type,
          qcChecks: e.qc_checks ?? null,
          ghlOutcome: e.ghl_outcome ?? null,
          recordedAt: asIso(e.recorded_at) ?? new Date(0).toISOString(),
        }));
        crateAudits = crateRows.map((c) => ({
          id: c.id,
          skuSummary: c.sku_summary,
          actualLengthIn: Number(c.actual_length_in),
          actualWidthIn: Number(c.actual_width_in),
          actualHeightIn: Number(c.actual_height_in),
          actualWeightLbs: Number(c.actual_weight_lbs),
          legacySummary: summarizePackagingResult(c.solver_legacy_json),
          autoSummary: summarizePackagingResult(c.solver_auto_json),
          measuredAt: asIso(c.measured_at) ?? new Date(0).toISOString(),
        }));
      } catch (error) {
        if (isOrderOpsSchemaDriftError(error)) {
          sidecarStatus = "pending_migration";
          proofs = [];
          events = [];
          crateAudits = [];
        } else {
          throw error;
        }
      }
    }

    return {
      status: "ok",
      sidecarStatus,
      order: {
        id: mirror.id,
        wooOrderId: mirror.woo_order_id,
        ecommerceStage: stage,
        stageLabel: ecommerceStageLabel(stage),
        fulfillmentMode: mode,
        fulfillmentLabel: fulfillmentModeLabel(mode),
        needsAttention: mirror.needs_attention_at != null,
        promisedBy,
        trackingOrBol: mirror.tracking_or_bol ?? null,
        updatedAt: asIso(mirror.updated_at) ?? new Date(0).toISOString(),
        ghlContactId: mirror.ghl_contact_id ?? null,
        ghlOpportunityId: mirror.ghl_opportunity_id ?? null,
        piiMasked: contact.piiMasked,
        customerName: contact.customerName,
        customerPhone: contact.customerPhone,
        streetAddress: contact.streetAddress,
        cityZip: contact.cityZip,
        lines,
        skuSummary: buildSkuSummary(rawLines),
        solverLegacySummary,
        solverAutoSummary,
        statusPreview,
        proofs,
        events,
        crateAudits,
      },
    };
  } catch {
    return { status: "unavailable" };
  }
}

/* -------------------------------------------------------------------------- */
/* Sidecar mutations (strictly log-first; zero mirror writes)                 */
/* -------------------------------------------------------------------------- */

export type MobileOpsActor = {
  staffId: string;
  email: string;
  role: HubStaffRole;
};

export type MobileOpsErrorCode =
  | "invalid_request"
  | "order_not_found"
  | "pending_migration"
  | "storage_paused"
  | "staged_missing"
  | "photo_rejected"
  | "confirm_required"
  | "missing_contact"
  | "cooldown_active"
  | "storage_error";

export type MobileOpsFailure = {
  ok: false;
  status: 404 | 413 | 415 | 422 | 429 | 502 | 503;
  error: MobileOpsErrorCode;
  retryAfterSec?: number;
};

type CommonDeps = {
  db?: OrderDb;
  env?: EnvLike;
  now?: () => Date;
  schemaState?: () => Promise<OrderOpsSchemaState>;
};

export async function recordQcChecklist(
  input: {
    wooOrderId: string;
    clientKey: string;
    qcChecks: Record<string, unknown>;
  },
  actor: MobileOpsActor,
  deps: CommonDeps = {},
): Promise<
  | {
      ok: true;
      mode: MobileOrderOpsWriteMode;
      dryRun: boolean;
      deduplicated: boolean;
      qcChecks: OrderQcChecks;
    }
  | MobileOpsFailure
> {
  if (!isValidWooOrderId(input.wooOrderId) || !isValidClientUuid(input.clientKey)) {
    return { ok: false, status: 422, error: "invalid_request" };
  }
  const rawChecks = input.qcChecks ?? {};
  const qcChecks: OrderQcChecks = {
    weldFinishOk: rawChecks.weldFinishOk === true,
    cushionsOk: rawChecks.cushionsOk === true,
    stoneTopOk: rawChecks.stoneTopOk === true,
    hardwareCoversOk: rawChecks.hardwareCoversOk === true,
  };

  const db = deps.db ?? getDb();
  const env = deps.env ?? process.env;
  const mode = mobileOrderOpsWriteMode(env);
  const mirror = await readOrderMirrorByWooId(db, input.wooOrderId.trim());
  if (!mirror) return { ok: false, status: 404, error: "order_not_found" };

  if (mode !== "live") {
    return { ok: true, mode: "log", dryRun: true, deduplicated: false, qcChecks };
  }

  const schema = await (deps.schemaState ?? (() => orderOpsSchemaState(db)))();
  if (schema !== "ready") return { ok: false, status: 503, error: "pending_migration" };

  const fulfillmentMode: EcomFulfillmentMode = isEcomFulfillmentMode(mirror.fulfillment_mode)
    ? mirror.fulfillment_mode
    : "FEDEX_LTL";
  const now = (deps.now ?? (() => new Date()))();
  try {
    const inserted = (await db
      .insert(ecommerce_order_ops_events)
      .values({
        client_idempotency_key: input.clientKey.trim().toLowerCase(),
        woo_order_id: mirror.woo_order_id,
        fulfillment_mode: fulfillmentMode,
        event_type: "qc_checklist_completed",
        qc_checks: qcChecks,
        ecommerce_stage_at_event: mirror.ecommerce_stage,
        ghl_outcome: null,
        recorded_by_staff_id: actor.staffId,
        recorded_at: now,
      })
      .onConflictDoNothing({ target: ecommerce_order_ops_events.client_idempotency_key })
      .returning({ id: ecommerce_order_ops_events.id })) as Array<{ id: string }>;

    return {
      ok: true,
      mode: "live",
      dryRun: false,
      deduplicated: inserted.length === 0,
      qcChecks,
    };
  } catch (error) {
    if (isOrderOpsSchemaDriftError(error)) {
      return { ok: false, status: 503, error: "pending_migration" };
    }
    throw error;
  }
}

export async function recordDeliveryProof(
  input: {
    wooOrderId: string;
    clientCaptureUuid: string;
    proofStage: unknown;
  },
  actor: MobileOpsActor,
  deps: CommonDeps & {
    storage?: PhotoStorage;
    signViewUrl?: (path: string, ttlSec: number) => Promise<string | null>;
  } = {},
): Promise<
  | {
      ok: true;
      mode: MobileOrderOpsWriteMode;
      dryRun: boolean;
      deduplicated: boolean;
      storageBucket: "photo-intake";
      storagePath: string;
      proofStage: DeliveryProofStage;
      signedUrl: string | null;
      pixelWidth?: number;
      pixelHeight?: number;
    }
  | MobileOpsFailure
> {
  if (
    !isValidWooOrderId(input.wooOrderId) ||
    !isValidClientUuid(input.clientCaptureUuid) ||
    !isDeliveryProofStage(input.proofStage)
  ) {
    return { ok: false, status: 422, error: "invalid_request" };
  }

  const db = deps.db ?? getDb();
  const env = deps.env ?? process.env;
  const mode = mobileOrderOpsWriteMode(env);
  const mirror = await readOrderMirrorByWooId(db, input.wooOrderId.trim());
  if (!mirror) return { ok: false, status: 404, error: "order_not_found" };

  const uuid = input.clientCaptureUuid.trim().toLowerCase();
  const finalPath = proofStoragePathFor(mirror.woo_order_id, uuid);
  const stagingKey = stagingKeyFor(finalPath);
  const signViewUrl =
    deps.signViewUrl ?? ((path: string, ttlSec: number) => defaultSignProofViewUrl(path, ttlSec, env));

  if (mode !== "live") {
    return {
      ok: true,
      mode: "log",
      dryRun: true,
      deduplicated: false,
      storageBucket: "photo-intake",
      storagePath: finalPath,
      proofStage: input.proofStage,
      signedUrl: null,
    };
  }

  const schema = await (deps.schemaState ?? (() => orderOpsSchemaState(db)))();
  if (schema !== "ready") return { ok: false, status: 503, error: "pending_migration" };

  // Idempotent replay before touching Storage.
  try {
    const existing = (await db
      .select({
        id: delivery_assembly_proofs.id,
        woo_order_id: delivery_assembly_proofs.woo_order_id,
        storage_path: delivery_assembly_proofs.storage_path,
        pixel_width: delivery_assembly_proofs.pixel_width,
        pixel_height: delivery_assembly_proofs.pixel_height,
      })
      .from(delivery_assembly_proofs)
      .where(eq(delivery_assembly_proofs.client_capture_uuid, uuid))
      .limit(1)) as Array<{
      id: string;
      woo_order_id: string;
      storage_path: string;
      pixel_width: number;
      pixel_height: number;
    }>;
    if (existing[0]) {
      if (existing[0].woo_order_id !== mirror.woo_order_id) {
        return { ok: false, status: 422, error: "invalid_request" };
      }
      const signedUrl = await signViewUrl(existing[0].storage_path, PROOF_SIGNED_URL_DEFAULT_SEC).catch(
        () => null,
      );
      return {
        ok: true,
        mode: "live",
        dryRun: false,
        deduplicated: true,
        storageBucket: "photo-intake",
        storagePath: existing[0].storage_path,
        proofStage: input.proofStage,
        signedUrl,
        pixelWidth: existing[0].pixel_width,
        pixelHeight: existing[0].pixel_height,
      };
    }
  } catch (error) {
    if (isOrderOpsSchemaDriftError(error)) {
      return { ok: false, status: 503, error: "pending_migration" };
    }
    throw error;
  }

  if (env.QA_EGRESS_BLOCK === "1") {
    return { ok: false, status: 503, error: "storage_paused" };
  }

  const storage = deps.storage ?? supabasePhotoStorage();
  let staged: Uint8Array | null;
  try {
    staged = await storage.download(PHOTO_INTAKE_BUCKET, stagingKey);
  } catch {
    return { ok: false, status: 502, error: "storage_error" };
  }
  if (!staged) {
    void PHOTO_STAGED_MISSING_MESSAGE;
    return { ok: false, status: 404, error: "staged_missing" };
  }

  let processed;
  try {
    // Strip EXIF/XMP/IPTC/GPS and promote strictly to PRIVATE `photo-intake/proofs/...`.
    processed = await processPhotoBytes(staged, { masterExt: "jpg" });
    await storage.upload(
      PHOTO_INTAKE_BUCKET,
      finalPath,
      processed.master,
      processed.masterContentType,
    );
  } catch (error) {
    if (error instanceof PhotoRejectedError) {
      return { ok: false, status: error.status, error: "photo_rejected" };
    }
    return { ok: false, status: 502, error: "storage_error" };
  } finally {
    await storage.remove(PHOTO_INTAKE_BUCKET, [stagingKey]).catch(() => undefined);
  }

  const now = (deps.now ?? (() => new Date()))();
  try {
    const inserted = (await db
      .insert(delivery_assembly_proofs)
      .values({
        client_capture_uuid: uuid,
        woo_order_id: mirror.woo_order_id,
        proof_stage: input.proofStage,
        storage_bucket: "photo-intake",
        storage_path: finalPath,
        sha256: processed.sha256,
        pixel_width: processed.width,
        pixel_height: processed.height,
        captured_by_staff_id: actor.staffId,
        captured_at: now,
      })
      .onConflictDoNothing({ target: delivery_assembly_proofs.client_capture_uuid })
      .returning({ id: delivery_assembly_proofs.id })) as Array<{ id: string }>;

    const signedUrl = await signViewUrl(finalPath, PROOF_SIGNED_URL_DEFAULT_SEC).catch(() => null);
    return {
      ok: true,
      mode: "live",
      dryRun: false,
      deduplicated: inserted.length === 0,
      storageBucket: "photo-intake",
      storagePath: finalPath,
      proofStage: input.proofStage,
      signedUrl,
      pixelWidth: processed.width,
      pixelHeight: processed.height,
    };
  } catch (error) {
    if (isOrderOpsSchemaDriftError(error)) {
      return { ok: false, status: 503, error: "pending_migration" };
    }
    throw error;
  }
}

export async function sendOrderStatusUpdate(
  input: {
    wooOrderId: string;
    clientKey: string;
    channel?: unknown;
    confirmed?: unknown;
    // Ignored by design (AC-5.3): client-supplied identity fields are NEVER trusted.
    [extra: string]: unknown;
  },
  actor: MobileOpsActor,
  deps: CommonDeps & {
    sendStatusMessage?: (
      msg: SendEcomStatusMessageInput,
    ) => Promise<SendEcomStatusMessageResult | { ok: false; error: string }>;
  } = {},
): Promise<
  | {
      ok: true;
      mode: MobileOrderOpsWriteMode;
      dryRun: boolean;
      deduplicated: boolean;
      preview: ComposedStatusMessage;
      ghlOutcome: string;
    }
  | MobileOpsFailure
> {
  if (!isValidWooOrderId(input.wooOrderId) || !isValidClientUuid(input.clientKey)) {
    return { ok: false, status: 422, error: "invalid_request" };
  }
  if (input.confirmed !== true) {
    return { ok: false, status: 422, error: "confirm_required" };
  }
  const channel: StatusMessageChannel =
    input.channel === "sms" || input.channel === "email" ? input.channel : "auto";

  const db = deps.db ?? getDb();
  const env = deps.env ?? process.env;
  const mode = mobileOrderOpsWriteMode(env);
  const mirror = await readOrderMirrorByWooId(db, input.wooOrderId.trim());
  if (!mirror) return { ok: false, status: 404, error: "order_not_found" };

  const trustedContactId = mirror.ghl_contact_id?.trim() ?? "";
  if (!trustedContactId) {
    return { ok: false, status: 422, error: "missing_contact" };
  }

  const stage: EcommerceStage = isEcommerceStage(mirror.ecommerce_stage)
    ? mirror.ecommerce_stage
    : "order_paid";
  const fulfillmentMode: EcomFulfillmentMode = isEcomFulfillmentMode(mirror.fulfillment_mode)
    ? mirror.fulfillment_mode
    : "FEDEX_LTL";
  const promisedByIso = asIso(mirror.promised_by);
  const customerName = mirror.crm_context?.customerName?.trim() || null;

  // All identity fields are taken strictly from the trusted mirror row (AC-5.3).
  const trustedInput: SendEcomStatusMessageInput = {
    wooOrderId: mirror.woo_order_id,
    contactId: trustedContactId,
    opportunityId: mirror.ghl_opportunity_id?.trim() || null,
    opportunityLookupContactId: trustedContactId,
    channel,
    ecommerceStage: stage,
    fulfillmentMode,
    trackingOrBol: mirror.tracking_or_bol ?? null,
    customerName,
    promisedByIso,
    ghlUserEmail: actor.email,
    confirmed: true,
  };

  const preview = composeEcomStatusMessage({
    wooOrderId: trustedInput.wooOrderId,
    ecommerceStage: trustedInput.ecommerceStage,
    fulfillmentMode: trustedInput.fulfillmentMode,
    trackingOrBol: trustedInput.trackingOrBol,
    customerName: trustedInput.customerName,
    promisedByIso: trustedInput.promisedByIso,
  });

  if (mode !== "live") {
    return {
      ok: true,
      mode: "log",
      dryRun: true,
      deduplicated: false,
      preview,
      ghlOutcome: "log_only",
    };
  }

  const schema = await (deps.schemaState ?? (() => orderOpsSchemaState(db)))();
  if (schema !== "ready") return { ok: false, status: 503, error: "pending_migration" };

  const clientKey = input.clientKey.trim().toLowerCase();
  const now = (deps.now ?? (() => new Date()))();

  try {
    // 1. Idempotency check BEFORE cooldown or outbound send (AC-5.2).
    const existingByKey = (await db
      .select({
        id: ecommerce_order_ops_events.id,
        woo_order_id: ecommerce_order_ops_events.woo_order_id,
        ghl_outcome: ecommerce_order_ops_events.ghl_outcome,
      })
      .from(ecommerce_order_ops_events)
      .where(eq(ecommerce_order_ops_events.client_idempotency_key, clientKey))
      .limit(1)) as Array<{ id: string; woo_order_id: string; ghl_outcome: string | null }>;

    if (existingByKey[0]) {
      if (existingByKey[0].woo_order_id !== mirror.woo_order_id) {
        return { ok: false, status: 422, error: "invalid_request" };
      }
      return {
        ok: true,
        mode: "live",
        dryRun: false,
        deduplicated: true,
        preview,
        ghlOutcome: existingByKey[0].ghl_outcome ?? "deduplicated",
      };
    }

    // 2. 10-minute per-order cooldown across distinct keys.
    const recentSent = (await db
      .select({ recorded_at: ecommerce_order_ops_events.recorded_at })
      .from(ecommerce_order_ops_events)
      .where(
        and(
          eq(ecommerce_order_ops_events.woo_order_id, mirror.woo_order_id),
          eq(ecommerce_order_ops_events.event_type, "status_message_sent"),
        ),
      )
      .orderBy(desc(ecommerce_order_ops_events.recorded_at))
      .limit(1)) as Array<{ recorded_at: Date }>;

    if (recentSent[0]) {
      const elapsedMs = now.getTime() - new Date(recentSent[0].recorded_at).getTime();
      if (elapsedMs >= 0 && elapsedMs < STATUS_MESSAGE_COOLDOWN_MS) {
        return {
          ok: false,
          status: 429,
          error: "cooldown_active",
          retryAfterSec: Math.ceil((STATUS_MESSAGE_COOLDOWN_MS - elapsedMs) / 1000),
        };
      }
    }

    // 3. Atomic claim before invoking `sendEcomStatusMessage` so concurrent replays send at most once.
    const claimed = (await db
      .insert(ecommerce_order_ops_events)
      .values({
        client_idempotency_key: clientKey,
        woo_order_id: mirror.woo_order_id,
        fulfillment_mode: fulfillmentMode,
        event_type: "status_message_sent",
        qc_checks: null,
        ecommerce_stage_at_event: stage,
        ghl_outcome: "pending",
        recorded_by_staff_id: actor.staffId,
        recorded_at: now,
      })
      .onConflictDoNothing({ target: ecommerce_order_ops_events.client_idempotency_key })
      .returning({ id: ecommerce_order_ops_events.id })) as Array<{ id: string }>;

    if (claimed.length === 0) {
      return {
        ok: true,
        mode: "live",
        dryRun: false,
        deduplicated: true,
        preview,
        ghlOutcome: "deduplicated",
      };
    }

    const sender = deps.sendStatusMessage ?? ((msg: SendEcomStatusMessageInput) => sendEcomStatusMessage(msg));
    let sendRes: SendEcomStatusMessageResult | { ok: false; error: string };
    try {
      sendRes = await sender(trustedInput);
    } catch (sendError) {
      await db
        .update(ecommerce_order_ops_events)
        .set({ ghl_outcome: "failed" })
        .where(eq(ecommerce_order_ops_events.id, claimed[0]!.id))
        .catch(() => undefined);
      throw sendError;
    }
    const ghlOutcome = sendRes.ok
      ? sendRes.dryRun
        ? "log_only"
        : sendRes.route
      : "failed";

    await db
      .update(ecommerce_order_ops_events)
      .set({ ghl_outcome: ghlOutcome })
      .where(eq(ecommerce_order_ops_events.id, claimed[0]!.id));

    if (!sendRes.ok) {
      return { ok: false, status: 502, error: "storage_error" };
    }

    return {
      ok: true,
      mode: "live",
      dryRun: sendRes.dryRun,
      deduplicated: false,
      preview: sendRes.composed,
      ghlOutcome,
    };
  } catch (error) {
    if (isOrderOpsSchemaDriftError(error)) {
      return { ok: false, status: 503, error: "pending_migration" };
    }
    throw error;
  }
}

export async function recordCrateAudit(
  input: {
    wooOrderId: string;
    clientKey: string;
    actualLengthIn: unknown;
    actualWidthIn: unknown;
    actualHeightIn: unknown;
    actualWeightLbs: unknown;
  },
  actor: MobileOpsActor,
  deps: CommonDeps & {
    shipProfiles?: ShipProfileLookupRow[];
    fgcRows?: FgcDimLookupRow[];
  } = {},
): Promise<
  | ({
      ok: true;
      mode: MobileOrderOpsWriteMode;
      dryRun: boolean;
      deduplicated: boolean;
      skuSummary: string;
    } & CrateAuditComparison)
  | MobileOpsFailure
> {
  if (!isValidWooOrderId(input.wooOrderId) || !isValidClientUuid(input.clientKey)) {
    return { ok: false, status: 422, error: "invalid_request" };
  }
  const actualLengthIn = parseStrictPositiveNumber(input.actualLengthIn);
  const actualWidthIn = parseStrictPositiveNumber(input.actualWidthIn);
  const actualHeightIn = parseStrictPositiveNumber(input.actualHeightIn);
  const actualWeightLbs = parseStrictPositiveNumber(input.actualWeightLbs);
  if (
    !Number.isFinite(actualLengthIn) || actualLengthIn <= 0 || actualLengthIn > 300 ||
    !Number.isFinite(actualWidthIn) || actualWidthIn <= 0 || actualWidthIn > 150 ||
    !Number.isFinite(actualHeightIn) || actualHeightIn <= 0 || actualHeightIn > 150 ||
    !Number.isFinite(actualWeightLbs) || actualWeightLbs <= 0 || actualWeightLbs > 5000
  ) {
    return { ok: false, status: 422, error: "invalid_request" };
  }

  const db = deps.db ?? getDb();
  const env = deps.env ?? process.env;
  const mode = mobileOrderOpsWriteMode(env);
  const mirror = await readOrderMirrorByWooId(db, input.wooOrderId.trim());
  if (!mirror) return { ok: false, status: 404, error: "order_not_found" };

  const lines = mirror.line_snapshot?.lines ?? [];
  let shipBySku: Map<string, ShipProfileLookupRow>;
  let fgcBySku: Map<string, FgcDimLookupRow>;
  if (deps.shipProfiles) {
    shipBySku = new Map(deps.shipProfiles.map((r) => [r.global_sku.toUpperCase(), r]));
    fgcBySku = new Map((deps.fgcRows ?? []).map((r) => [r.global_sku.toUpperCase(), r]));
  } else {
    ({ shipBySku, fgcBySku } = await loadCatalogContextForLines(db, lines).catch(() => ({
      shipBySku: new Map<string, ShipProfileLookupRow>(),
      fgcBySku: new Map<string, FgcDimLookupRow>(),
    })));
  }

  const units = buildPackagingInputUnitsForOrder(lines, shipBySku, fgcBySku);
  const comparison = compareCrateAuditSolvers(units, {
    lengthIn: actualLengthIn,
    widthIn: actualWidthIn,
    heightIn: actualHeightIn,
    weightLbs: actualWeightLbs,
  });
  const skuSummary = buildSkuSummary(lines);

  if (mode !== "live") {
    return {
      ok: true,
      mode: "log",
      dryRun: true,
      deduplicated: false,
      skuSummary,
      ...comparison,
    };
  }

  const schema = await (deps.schemaState ?? (() => orderOpsSchemaState(db)))();
  if (schema !== "ready") return { ok: false, status: 503, error: "pending_migration" };

  const now = (deps.now ?? (() => new Date()))();
  try {
    const inserted = (await db
      .insert(ecommerce_order_crate_audits)
      .values({
        client_idempotency_key: input.clientKey.trim().toLowerCase(),
        woo_order_id: mirror.woo_order_id,
        sku_summary: skuSummary,
        actual_length_in: actualLengthIn.toFixed(2),
        actual_width_in: actualWidthIn.toFixed(2),
        actual_height_in: actualHeightIn.toFixed(2),
        actual_weight_lbs: actualWeightLbs.toFixed(2),
        solver_legacy_json: comparison.solverLegacy as unknown as Record<string, unknown>,
        solver_auto_json: comparison.solverAuto as unknown as Record<string, unknown>,
        measured_by_staff_id: actor.staffId,
        measured_at: now,
      })
      .onConflictDoNothing({ target: ecommerce_order_crate_audits.client_idempotency_key })
      .returning({ id: ecommerce_order_crate_audits.id })) as Array<{ id: string }>;

    return {
      ok: true,
      mode: "live",
      dryRun: false,
      deduplicated: inserted.length === 0,
      skuSummary,
      ...comparison,
    };
  } catch (error) {
    if (isOrderOpsSchemaDriftError(error)) {
      return { ok: false, status: 503, error: "pending_migration" };
    }
    throw error;
  }
}

export { ECOM_FULFILLMENT_MODES };
