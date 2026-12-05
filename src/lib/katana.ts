/**
 * Katana MRP outbound sync — materials, finished goods, BOM/recipes, sales orders.
 *
 * Auth: KATANA_PERSONAL_ACCESS_TOKEN (preferred) or legacy KATANA_API_KEY.
 * Materials → POST /materials (type "material")
 * Products  → POST /products  (type "product", is_material: false in ERP terms)
 * BOM       → POST /bom_rows/batch/create (PR-T2.3; /recipes fallback)
 * Ops       → POST /product_operation_rows (minutes stored locally → seconds)
 * Orders    → POST /sales_orders
 * MTO       → POST /manufacturing_order_make_to_order (create_subassemblies defaults false)
 * MTO swap  → PATCH /manufacturing_order_recipe_rows/{id} via applyMtoIngredientOverrides
 * Recipe/ops sync is owned by syncBOMToKatana / publishHubManufacturingToKatana
 * (single manufacturing writer — PR-T2.0). Respects CATALOG_PUBLISH_MODE (live)
 * or KATANA_E2E_MIRROR; falls back to ORDER_PIPELINE_MODE=live for backward
 * compatibility. Does not reintroduce transactional sales-order POSTs.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { wonStageIdsFromEnv } from "@/server/ghl/factory-stage";
import { asc, eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import {
  finished_goods_catalog,
  item_operations,
  product_bom,
  raw_materials_catalog,
  sku_mappings,
  type ItemType,
} from "@/server/db/schema";
import { coerceHubItemType } from "@/lib/raw-material-sku";
import type { WooOrderWebhook } from "@/server/woocommerce/ingress.schema";
import { extractWooLineSpecs, wooLineKey } from "@/server/woocommerce/line-specs";
import type { ResolvedWooLine } from "@/server/woocommerce/sku-resolver";
import {
  FRAME_POLICY_ALU10,
  WEB_ALUMINUM_ONLY_STAMP,
  classifyFramePolicy,
} from "@/server/ecommerce/alu10-pricing";
import { buildProvisionalFactoryBomNote } from "@/server/ecommerce/provisional-shell";
import { MET_ALUM_SKU } from "@/server/woocommerce/finish-keys";
import { isControlledCanaryFullWriteThrough } from "@/server/woocommerce/test-order-markers";
import { katanaOrderNo } from "@/server/sre/idempotency";
import {
  katanaIsSellableProduct,
  katanaProductSyncFlags,
} from "@/lib/katana-product-flags";
import { resolveKatanaIngredientNotes } from "@/lib/sketchup-cutlist/notes-codec";
import {
  normalizeKatanaResource,
  resolveKatanaOperationName,
} from "@/lib/factory-routing/resources";
import {
  chunkKatanaBomRows,
  isKatanaBomRowsEnabled,
  KATANA_BOM_ROWS_BATCH_PATH,
  KATANA_RECIPES_PATH,
  shouldFallbackKatanaBomRows,
  toKatanaBomRowBody,
} from "@/lib/katana-bom-rows";
import {
  collectChildMoIdsFromRecipeRows,
  collectNestedManufacturingOrderIds,
  findRecipeRowsByVariantId,
  isMoInParentTree,
  isNestedMoOrderNo,
  parseKatanaListPayload,
  parseMoRecipeRow,
  parseMoTreeNode,
  resolveCreateSubassemblies,
  type KatanaMoRecipeRow,
  type KatanaMoTreeNode,
} from "@/lib/katana-mto";
import {
  canMutateKatanaCatalog,
  catalogPublishModeLabel,
  getCatalogPublishMode,
} from "@/server/pipeline/catalog-mode";
import { resolveKatanaRetryWaitMs } from "@/lib/katana-rate-limit-wait";

const KATANA_API_BASE_DEFAULT = "https://api.katanamrp.com/v1";
const MAX_RATE_LIMIT_RETRIES = 3;
export const KATANA_RATE_LIMIT_CAPACITY = 60;
export const KATANA_RATE_LIMIT_REFILL_PER_MS = 1 / 1000;

/**
 * Dynamic wall-clock token bucket calculation:
 * `min(60, storedTokens + elapsedMs * refillPerMs)`.
 * Ensures idle buckets immediately report `60.00` after 60s (never stale `2.00`).
 */
export function computeKatanaEffectiveTokens(input: {
  storedTokens: number | null | undefined;
  updatedAt: Date | string | number | null | undefined;
  nowMs?: number;
  capacity?: number;
  refillPerMs?: number;
}): number {
  const capacity = input.capacity ?? KATANA_RATE_LIMIT_CAPACITY;
  const refillPerMs = input.refillPerMs ?? KATANA_RATE_LIMIT_REFILL_PER_MS;
  const nowMs = input.nowMs ?? Date.now();
  if (input.storedTokens == null || !Number.isFinite(Number(input.storedTokens))) {
    return capacity;
  }
  const base = Math.max(0, Number(input.storedTokens));
  if (input.updatedAt == null) {
    return Math.min(capacity, base);
  }
  const updatedMs =
    typeof input.updatedAt === "number"
      ? input.updatedAt
      : new Date(input.updatedAt).getTime();
  if (!Number.isFinite(updatedMs)) {
    return capacity;
  }
  const elapsedMs = Math.max(0, nowMs - updatedMs);
  return Math.min(capacity, base + elapsedMs * refillPerMs);
}

/** Live Katana, or a local E2E mirror when `KATANA_API_BASE` / `KATANA_E2E_MIRROR` is set. */
export function resolveKatanaApiBase(): string {
  const override = process.env.KATANA_API_BASE?.trim();
  if (override) return override.replace(/\/$/, "");
  if (process.env.KATANA_E2E_MIRROR === "true") {
    return "http://127.0.0.1:3000/api/qa/katana-mirror/v1";
  }
  return KATANA_API_BASE_DEFAULT;
}

/** Live Katana. Ignores KATANA_API_BASE and the E2E mirror. */
export function resolveLiveKatanaApiBase(): string {
  return KATANA_API_BASE_DEFAULT;
}

export function isKatanaE2eMirror(): boolean {
  return process.env.KATANA_E2E_MIRROR === "true";
}

export class KatanaApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: unknown;
  readonly rateLimitReset?: number;

  constructor(
    message: string,
    options: {
      status: number;
      code?: string;
      details?: unknown;
      rateLimitReset?: number;
    },
  ) {
    super(message);
    this.name = "KatanaApiError";
    this.status = options.status;
    this.code = options.code;
    this.details = options.details;
    this.rateLimitReset = options.rateLimitReset;
  }
}

export type KatanaVariantRecord = {
  id: number;
  sku: string;
  type: "product" | "material" | string;
  product_id: number | null;
  material_id: number | null;
  purchase_price: number | null;
  sales_price: number | null;
  /** Katana soft-delete stamp. Live lookups must ignore non-null values. */
  deleted_at: string | null;
};

/** True when the variant is usable for SO/MO binding (not soft-deleted). */
export function isLiveKatanaVariant(
  record: Pick<KatanaVariantRecord, "deleted_at"> | { deleted_at?: string | null },
): boolean {
  const deleted = record.deleted_at;
  return deleted == null || String(deleted).trim() === "";
}

/**
 * Pure soft-delete fallback: prefer a live hub-mapped variant; if that id is soft-deleted /
 * missing, fall back to a live SKU lookup; fail loud when neither exists.
 */
export function resolveLiveVariantId(opts: {
  sku: string;
  hubVariantId: number | null;
  byId: KatanaVariantRecord | null;
  bySku: KatanaVariantRecord | null;
}): number {
  const needle = opts.sku.trim().toUpperCase();
  if (opts.byId && isLiveKatanaVariant(opts.byId)) {
    return opts.byId.id;
  }
  if (opts.bySku && isLiveKatanaVariant(opts.bySku)) {
    return opts.bySku.id;
  }
  if (opts.hubVariantId != null) {
    throw new KatanaApiError(
      `Hub katana_variant_id ${opts.hubVariantId} is soft-deleted or missing and no live Katana variant exists for SKU ${needle}.`,
      { status: 422 },
    );
  }
  throw new KatanaApiError(
    `No Katana variant found for SKU ${needle}. Sync the product dictionary first.`,
    { status: 422 },
  );
}

export type KatanaSyncResult =
  | {
      ok: true;
      action: "created" | "updated" | "unchanged";
      sku: string;
      variantId: number;
      materialId?: number | null;
      productId?: number | null;
      message: string;
    }
  | { ok: false; error: string };

export type KatanaBomSyncResult =
  | {
      ok: true;
      finishedGoodSku: string;
      productVariantId: number;
      recipeRows: number;
      operationRows: number;
      nodesSynced: number;
      dryRun: boolean;
      message: string;
    }
  | { ok: false; error: string };

export type KatanaSalesOrderAddress = {
  entityType: "billing" | "shipping";
  firstName?: string | null;
  lastName?: string | null;
  company?: string | null;
  phone?: string | null;
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  country?: string | null;
};

export type KatanaSalesOrderCustomer = {
  name: string;
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  company?: string | null;
  phone?: string | null;
  currency?: string | null;
  referenceId?: string | null;
};

export type KatanaSalesOrderRowInput = {
  /** Global E2E SKU — resolved to Katana variant_id at POST time. */
  sku: string;
  quantity: number;
  pricePerUnit: number;
  /**
   * Posted variant_id. Set when the caller already matched this SKU to
   * logistics_profiles, because sku_mappings can still hold a retired id.
   */
  variantId?: number;
  /** When set, sent on the sales-order row so the line commits at this location. */
  locationId?: number;
  /** Extra row attributes (merged after the default `global_sku`). */
  attributes?: Array<{ key: string; value: string }>;
};

/** Sales-order row attribute that maps a Katana row back to its Woo line item. */
export const WOO_LINE_KEY_ATTRIBUTE = "woo_line_key";

export type KatanaSalesOrderPayload = {
  orderNo: string;
  customer: KatanaSalesOrderCustomer;
  salesOrderRows: KatanaSalesOrderRowInput[];
  currency?: string;
  additionalInfo?: string;
  customerRef?: string;
  ecommerceOrderType?: string;
  ecommerceStoreName?: string;
  ecommerceOrderId?: string;
  addresses?: KatanaSalesOrderAddress[];
  source?: "woocommerce" | "ghl";
  externalId?: string;
  /** CC Manufacturing is 98179. Omit to leave Katana's default location. */
  locationId?: number;
  idempotencyKey?: string;
};

export type KatanaSalesOrderCreateResult = {
  salesOrderId: number;
  orderNo: string;
  customerId: number;
  rowCount: number;
  /** Katana sales_order_rows[].id — required for Make-to-Order POSTs. */
  salesOrderRowIds: number[];
  salesOrderRows?: Array<{
    id: number;
    variant_id: number;
    sku?: string;
    /** Value of the `woo_line_key` row attribute, when present. */
    lineKey?: string | null;
  }>;
};

export type KatanaMakeToOrderResult = {
  salesOrderRowId: number;
  manufacturingOrderId: number;
  orderNo: string | null;
  /** Extra MO ids returned on the MTO payload when create_subassemblies is true. */
  relatedManufacturingOrderIds: number[];
};

export type MtoIngredientOverridePatch = {
  recipeRowId: number;
  manufacturingOrderId: number;
  fromVariantId: number;
  toVariantId: number;
};

export type MtoIngredientOverrideResult = {
  parentMoId: number;
  genericVariantId: number;
  specificVariantId: number;
  patched: MtoIngredientOverridePatch[];
  skipped: boolean;
  warning: string | null;
  inspectedMoIds: number[];
};

type KatanaFetchOptions = {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  retryCount?: number;
  /** Attached as `Idempotency-Key` on mutating catalog calls (MDM Phase 4). */
  idempotencyKey?: string;
  headers?: Record<string, string>;
  /** Read-only callers pass the live host so the QA mirror cannot blank a catalog. */
  baseUrl?: string;
};


export type KatanaRateLimitPolicy = "sleep" | "defer";
export const katanaRateLimitStore = new AsyncLocalStorage<KatanaRateLimitPolicy>();

/** Interactive (Place Hold / executive sync) vs bulk pagination crawls. */
export type KatanaThrottleLane = "bulk" | "priority";
export const katanaThrottleLaneStore = new AsyncLocalStorage<KatanaThrottleLane>();

/** Run Katana calls on the reserved priority token lane. */
export function runWithKatanaPriorityLane<T>(fn: () => Promise<T>): Promise<T> {
  return katanaThrottleLaneStore.run("priority", fn);
}

function resolveKatanaToken(): string {
  const token =
    process.env.KATANA_PERSONAL_ACCESS_TOKEN?.trim() ??
    process.env.KATANA_API_KEY?.trim();
  if (!token) {
    throw new KatanaApiError(
      "Missing KATANA_PERSONAL_ACCESS_TOKEN (or KATANA_API_KEY) in environment.",
      { status: 0 },
    );
  }
  return token;
}

function mapUomToKatana(uom: string): string {
  const normalized = uom.trim().toLowerCase();
  const table: Record<string, string> = {
    ea: "pcs",
    pc: "pcs",
    pcs: "pcs",
    in: "in",
    ft: "ft",
    yd: "yd",
    lbs: "lbs",
    lb: "lbs",
    sqft: "ft2",
    oz: "oz",
    gal: "gal",
  };
  return table[normalized] ?? normalized.slice(0, 7);
}

function parseJsonBody(text: string): unknown {
  if (!text.trim()) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { raw: text.slice(0, 2000) };
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readRateLimitReset(headers: Headers): number | undefined {
  const reset = headers.get("X-Ratelimit-Reset");
  if (!reset) {
    return undefined;
  }
  const parsed = Number(reset);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function katanaValidationDetails(body: unknown): unknown {
  const record = asRecord(body);
  if (!record) return body;
  if (record.details != null) return record.details;
  const nested = asRecord(record.error);
  if (nested?.details != null) return nested.details;
  return record;
}

function formatKatanaError(status: number, body: unknown): string {
  const record = asRecord(body);
  const message =
    typeof record?.message === "string" ? record.message : `HTTP ${status}`;
  const details = katanaValidationDetails(body);
  if (details == null || details === record) return message;
  return `${message} — ${JSON.stringify(details)}`;
}

let katanaRequestPacer: (() => Promise<void>) | null = null;

/**
 * Install a hook awaited before every Katana request.
 *
 * Bulk catalog scripts use this to stay under the 60-requests-per-60-seconds
 * limit. Pacing has to live here rather than in the caller's loop because the
 * recursive syncs fan out into many requests per item, so a delay between
 * top-level iterations would still burst through the limit. The order pipeline
 * leaves it unset, so interactive requests are never delayed.
 */
export function setKatanaRequestPacer(
  pacer: (() => Promise<void>) | null,
): void {
  katanaRequestPacer = pacer;
}

/** Serializes callers to at most one request per `intervalMs`. */
export function createIntervalPacer(intervalMs: number): () => Promise<void> {
  let tail = Promise.resolve();
  let last = 0;
  return () => {
    tail = tail.then(async () => {
      const wait = last + intervalMs - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      last = Date.now();
    });
    return tail;
  };
}

/**
 * Pacer used when nobody installed one. Three throttle layers exist and they are NOT
 * interchangeable: an in-process pacer (above) is per-serverless-instance only; the
 * Postgres token bucket (src/server/sre/katana-throttle.ts) is the cross-instance 1 req/s
 * guard; the Inngest concurrency key `katana-tenant` is the third layer for scheduled work.
 *
 * Default ON in the app runtime ONLY (Next route handlers, the Inngest serve route, server
 * actions). Next 16 inlines the literal `process.env.NEXT_RUNTIME` as "nodejs" / "edge" in
 * every server bundle (next/dist/build/define-env.js) and leaves it undefined in plain
 * Node, so tsx CLI scripts and Vitest get NO default pacer: the shared bucket's Postgres
 * client would otherwise keep their event loop alive forever. OFF as well with
 * KATANA_SHARED_BUCKET=off. A pacer installed through `setKatanaRequestPacer` (CLI scripts)
 * ALWAYS wins.
 *
 * NOTE: keep the literal `process.env.NEXT_RUNTIME` here. It is replaced at build time; a
 * lookup through an aliased/destructured env object would NOT be and would read undefined.
 */
async function resolveRequestPacer(): Promise<(() => Promise<void>) | null> {
  if (katanaRequestPacer) return katanaRequestPacer;
  if (!process.env.NEXT_RUNTIME) return null;
  if (process.env.VITEST || process.env.KATANA_SHARED_BUCKET?.trim().toLowerCase() === "off") {
    return null;
  }
  const throttle = await import("@/server/sre/katana-throttle");
  return throttle.isKatanaSharedBucketEnabled() ? throttle.getKatanaSharedBucketPacer() : null;
}

export async function katanaFetch<T = unknown>(
  pathname: string,
  options: KatanaFetchOptions = {},
): Promise<{ data: T; status: number; headers: Headers }> {
  const token = resolveKatanaToken();
  const retryCount = options.retryCount ?? 0;
  const url = `${(options.baseUrl ?? resolveKatanaApiBase()).replace(/\/$/, "")}${pathname}`;

  const pacer = await resolveRequestPacer();
  if (pacer) {
    await pacer();
  }

  const response = await fetch(url, {
    method: options.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.idempotencyKey
        ? { "Idempotency-Key": options.idempotencyKey }
        : {}),
      ...(options.headers ?? {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  if (response.status === 429) {
    const resetAt = readRateLimitReset(response.headers);
    const waitMs = resolveKatanaRetryWaitMs(resetAt);

    const policy = katanaRateLimitStore.getStore() ?? "sleep";

    console.error("[katana] rate limit (429)", {
      path: pathname,
      retry: retryCount + 1,
      resetAt,
      waitMs,
      policy,
    });

    if (policy === "defer") {
      throw new KatanaApiError("Katana API rate limit exceeded. Deferring to Inngest.", {
        status: 429,
        code: "RATE_LIMIT",
        rateLimitReset: resetAt,
      });
    }

    if (retryCount < MAX_RATE_LIMIT_RETRIES) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      return katanaFetch<T>(pathname, {
        ...options,
        retryCount: retryCount + 1,
      });
    }

    throw new KatanaApiError("Katana API rate limit exceeded. Try again shortly.", {
      status: 429,
      code: "RATE_LIMIT",
      rateLimitReset: resetAt,
    });
  }

  const text = await response.text();
  const parsed = parseJsonBody(text);

  if (!response.ok) {
    if (response.status === 422) {
      console.error(`[katana] payload rejected (422) ${pathname}`);
      console.error(JSON.stringify(katanaValidationDetails(parsed), null, 2));
    }

    const record = asRecord(parsed);
    const nested = asRecord(record?.error);
    throw new KatanaApiError(formatKatanaError(response.status, parsed), {
      status: response.status,
      code: (record?.code ?? nested?.code) as string | undefined,
      details: record?.details ?? nested?.details,
      rateLimitReset: readRateLimitReset(response.headers),
    });
  }

  return {
    data: parsed as T,
    status: response.status,
    headers: response.headers,
  };
}

function mapVariant(row: Record<string, unknown>): KatanaVariantRecord {
  const deletedRaw = row.deleted_at;
  return {
    id: Number(row.id),
    sku: String(row.sku ?? ""),
    type: String(row.type ?? ""),
    product_id:
      row.product_id == null ? null : Number(row.product_id),
    material_id:
      row.material_id == null ? null : Number(row.material_id),
    purchase_price:
      row.purchase_price == null ? null : Number(row.purchase_price),
    sales_price: row.sales_price == null ? null : Number(row.sales_price),
    deleted_at:
      deletedRaw == null || String(deletedRaw).trim() === ""
        ? null
        : String(deletedRaw),
  };
}

export async function findVariantBySku(
  sku: string,
): Promise<KatanaVariantRecord | null> {
  const needle = sku.trim();
  if (!needle) {
    return null;
  }

  const query = new URLSearchParams();
  query.append("sku", needle);
  query.set("limit", "5");

  const { data } = await katanaFetch<{ data?: unknown[] }>(
    `/variants?${query.toString()}`,
  );

  const rows = Array.isArray(data.data) ? data.data : [];
  for (const item of rows) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    const variant = mapVariant(record);
    if (!isLiveKatanaVariant(variant)) {
      continue;
    }
    if (variant.sku.toUpperCase() === needle.toUpperCase()) {
      return variant;
    }
  }

  return null;
}

export async function findVariantById(
  id: number,
): Promise<KatanaVariantRecord | null> {
  if (!Number.isFinite(id) || id <= 0) {
    return null;
  }

  try {
    const { data } = await katanaFetch<unknown>(`/variants/${id}`);
    const record = asRecord(data);
    const mapped = (() => {
      if (!record?.id) {
        const wrapped = asRecord(asRecord(data)?.data);
        if (!wrapped?.id) return null;
        return mapVariant(wrapped);
      }
      return mapVariant(record);
    })();
    if (!mapped || !isLiveKatanaVariant(mapped)) {
      return null;
    }
    return mapped;
  } catch {
    return null;
  }
}

function unwrapKatanaList<T>(payload: unknown): T[] {
  if (Array.isArray(payload)) return payload as T[];
  const record = asRecord(payload);
  const data = record?.data;
  if (Array.isArray(data)) return data as T[];
  return [];
}

type KatanaListedBomRow = {
  id: string | number;
  product_variant_id: number;
};

async function listKatanaBomRowsForVariant(
  productVariantId: number,
): Promise<KatanaListedBomRow[]> {
  const all: KatanaListedBomRow[] = [];
  const pageSize = 250;
  for (let page = 1; page <= 40; page += 1) {
    const { data } = await katanaFetch(
      `/bom_rows?product_variant_id=${productVariantId}&limit=${pageSize}&page=${page}`,
    );
    const rows = unwrapKatanaList<Record<string, unknown>>(data)
      .map((row) => ({
        id: (row.id as string | number) ?? "",
        product_variant_id: Number(row.product_variant_id),
      }))
      .filter(
        (row) =>
          row.id !== "" &&
          Number.isFinite(row.product_variant_id) &&
          row.product_variant_id === productVariantId,
      );
    all.push(...rows);
    if (rows.length < pageSize) break;
  }
  return all;
}

async function deleteKatanaBomRows(rows: KatanaListedBomRow[]): Promise<void> {
  for (const row of rows) {
    await katanaFetch(`/bom_rows/${row.id}`, { method: "DELETE" });
  }
}

async function postKatanaBomRowsBatch(
  bodies: Record<string, unknown>[],
  idempotencyKey?: string,
): Promise<void> {
  for (const chunk of chunkKatanaBomRows(bodies)) {
    try {
      await katanaFetch(KATANA_BOM_ROWS_BATCH_PATH, {
        method: "POST",
        idempotencyKey,
        body: { data: chunk },
      });
    } catch (error: unknown) {
      if (!(error instanceof KatanaApiError) || error.status !== 422) {
        throw error;
      }
      // OpenAPI lists required "rows" while documenting property "data".
      await katanaFetch(KATANA_BOM_ROWS_BATCH_PATH, {
        method: "POST",
        idempotencyKey,
        body: { rows: chunk },
      });
    }
  }
}

async function postKatanaRecipesReplace(
  rows: Array<{
    product_variant_id: number;
    ingredient_variant_id: number;
    quantity: number;
    notes?: string;
    product_sku?: string;
    ingredient_sku?: string;
  }>,
  idempotencyKey?: string,
): Promise<void> {
  await katanaFetch(KATANA_RECIPES_PATH, {
    method: "POST",
    idempotencyKey,
    body: {
      keep_current_rows: false,
      rows,
    },
  });
}

/**
 * PR-T2.3 — prefer /bom_rows/batch/create (replace = delete existing + create).
 * Fall back to deprecated POST /recipes when the flag is off or the new
 * contract is unsupported (404/405/410/422/501). Never fall back on 401/403.
 */
async function postKatanaManufacturingBom(
  recipeRows: Array<{
    product_variant_id: number;
    ingredient_variant_id: number;
    quantity: number;
    notes?: string;
    product_sku?: string;
    ingredient_sku?: string;
  }>,
  productVariantId: number,
  idempotencyKey?: string,
): Promise<"bom_rows" | "recipes"> {
  if (!isKatanaBomRowsEnabled()) {
    await postKatanaRecipesReplace(recipeRows, idempotencyKey);
    return "recipes";
  }

  try {
    const parentVariant = await findVariantById(productVariantId);
    const productItemId = parentVariant?.product_id ?? null;
    if (productItemId == null || productItemId <= 0) {
      throw new KatanaApiError(
        "Katana product_item_id is required for /bom_rows; falling back to /recipes.",
        { status: 422 },
      );
    }

    try {
      const existing = await listKatanaBomRowsForVariant(productVariantId);
      await deleteKatanaBomRows(existing);
    } catch (error: unknown) {
      if (error instanceof KatanaApiError && !shouldFallbackKatanaBomRows(error.status)) {
        throw error;
      }
      if (error instanceof KatanaApiError && error.status !== 404) {
        throw error;
      }
      // 404 on GET: treat as empty existing set and still attempt create.
    }

    const bodies = recipeRows.map((row) =>
      toKatanaBomRowBody({
        productItemId,
        productVariantId: row.product_variant_id,
        ingredientVariantId: row.ingredient_variant_id,
        quantity: row.quantity,
        notes: row.notes,
      }),
    );
    await postKatanaBomRowsBatch(bodies, idempotencyKey);
    return "bom_rows";
  } catch (error: unknown) {
    if (error instanceof KatanaApiError && !shouldFallbackKatanaBomRows(error.status)) {
      throw error;
    }
    console.warn("[katana] /bom_rows failed; falling back to /recipes", {
      status: error instanceof KatanaApiError ? error.status : undefined,
      message: error instanceof Error ? error.message : String(error),
    });
    await postKatanaRecipesReplace(recipeRows, idempotencyKey);
    return "recipes";
  }
}

/** Delete the variant's recipe rows and create the supplied set. */
export async function replaceKatanaVariantRecipe(
  productVariantId: number,
  rows: Array<{ ingredientVariantId: number; quantity: number; notes?: string }>,
  idempotencyKey?: string,
): Promise<"bom_rows" | "recipes"> {
  return postKatanaManufacturingBom(
    rows.map((row) => ({
      product_variant_id: productVariantId,
      ingredient_variant_id: row.ingredientVariantId,
      quantity: row.quantity,
      notes: row.notes,
    })),
    productVariantId,
    idempotencyKey,
  );
}

async function resolveIngredientVariant(
  childSku: string,
): Promise<KatanaVariantRecord | null> {
  const bySku = await findVariantBySku(childSku);
  if (bySku) {
    return bySku;
  }

  const ensured = await ensureKatanaVariantForSku(childSku);
  if (!ensured.ok) {
    return null;
  }

  const byId = await findVariantById(ensured.variantId);
  if (byId) {
    return byId;
  }

  return findVariantBySku(childSku);
}

function parseMoney(value: string | null | undefined): number | null {
  if (!value?.trim()) {
    return null;
  }
  const cleaned = value.replace(/[$,\s]/g, "");
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

async function upsertMaterialInKatana(input: {
  sku: string;
  name: string;
  category: string;
  unitOfMeasure: string;
  costPerUnit: string | null;
}): Promise<KatanaSyncResult> {
  const sku = input.sku.trim().toUpperCase();
  const existing = await findVariantBySku(sku);
  const purchasePrice = parseMoney(input.costPerUnit);
  const uom = mapUomToKatana(input.unitOfMeasure);

  if (existing?.material_id) {
    await katanaFetch(`/materials/${existing.material_id}`, {
      method: "PATCH",
      body: {
        name: input.name.trim() || sku,
        uom,
        category_name: input.category.trim() || undefined,
      },
    });

    if (purchasePrice !== null) {
      await katanaFetch(`/variants/${existing.id}`, {
        method: "PATCH",
        body: { purchase_price: purchasePrice },
      });
    }

    return {
      ok: true,
      action: "updated",
      sku,
      variantId: existing.id,
      materialId: existing.material_id,
      message: `Updated material ${sku} in Katana (variant #${existing.id}).`,
    };
  }

  if (existing?.product_id) {
    return {
      ok: false,
      error: `SKU ${sku} already exists in Katana as a product (variant #${existing.id}).`,
    };
  }

  const { data } = await katanaFetch<Record<string, unknown>>("/materials", {
    method: "POST",
    body: {
      name: input.name.trim() || sku,
      uom,
      category_name: input.category.trim() || undefined,
      is_sellable: false,
      variants: [
        {
          sku,
          ...(purchasePrice !== null ? { purchase_price: purchasePrice } : {}),
        },
      ],
    },
  });

  const materialId = Number(data.id);
  const variants = Array.isArray(data.variants) ? data.variants : [];
  const variantRecord = asRecord(variants[0]);
  const variantId = variantRecord ? Number(variantRecord.id) : NaN;

  if (!Number.isFinite(materialId) || !Number.isFinite(variantId)) {
    return {
      ok: false,
      error: `Katana created material ${sku} but returned an incomplete response.`,
    };
  }

  return {
    ok: true,
    action: "created",
    sku,
    variantId,
    materialId,
    message: `Created material ${sku} in Katana (variant #${variantId}).`,
  };
}

async function upsertProductInKatana(input: {
  sku: string;
  name: string;
  category: string;
  unitOfMeasure: string;
  salesPrice: string | null;
  description: string | null;
  itemType?: ItemType | null;
}): Promise<KatanaSyncResult> {
  const sku = input.sku.trim().toUpperCase();
  const existing = await findVariantBySku(sku);
  const salesPrice = parseMoney(input.salesPrice);
  const uom = mapUomToKatana(input.unitOfMeasure);
  const flags = katanaProductSyncFlags(input.itemType ?? "finished_good");
  const isSellable = katanaIsSellableProduct(
    input.itemType ?? "finished_good",
    sku,
  );

  if (existing?.product_id) {
    await katanaFetch(`/products/${existing.product_id}`, {
      method: "PATCH",
      body: {
        name: input.name.trim() || sku,
        uom,
        category_name: input.category.trim() || undefined,
        additional_info: input.description?.trim() || undefined,
        is_sellable: isSellable,
        is_producible: flags.is_producible,
        is_purchasable: flags.is_purchasable,
      },
    });

    if (salesPrice !== null) {
      await katanaFetch(`/variants/${existing.id}`, {
        method: "PATCH",
        body: { sales_price: salesPrice },
      });
    }

    return {
      ok: true,
      action: "updated",
      sku,
      variantId: existing.id,
      productId: existing.product_id,
      message: `Updated product ${sku} in Katana (variant #${existing.id}).`,
    };
  }

  if (existing?.material_id) {
    return {
      ok: false,
      error: `SKU ${sku} already exists in Katana as a material (variant #${existing.id}).`,
    };
  }

  const { data } = await katanaFetch<Record<string, unknown>>("/products", {
    method: "POST",
    body: {
      name: input.name.trim() || sku,
      uom,
      category_name: input.category.trim() || undefined,
      additional_info: input.description?.trim() || undefined,
      is_sellable: isSellable,
      is_producible: flags.is_producible,
      is_purchasable: flags.is_purchasable,
      variants: [
        {
          sku,
          ...(salesPrice !== null ? { sales_price: salesPrice } : {}),
        },
      ],
    },
  });

  const productId = Number(data.id);
  const variants = Array.isArray(data.variants) ? data.variants : [];
  const variantRecord = asRecord(variants[0]);
  const variantId = variantRecord ? Number(variantRecord.id) : NaN;

  if (!Number.isFinite(productId) || !Number.isFinite(variantId)) {
    return {
      ok: false,
      error: `Katana created product ${sku} but returned an incomplete response.`,
    };
  }

  return {
    ok: true,
    action: "created",
    sku,
    variantId,
    productId,
    message: `Created product ${sku} in Katana (variant #${variantId}).`,
  };
}

export async function syncRawMaterialToKatana(
  sku: string,
): Promise<KatanaSyncResult> {
  const needle = sku.trim().toUpperCase();
  if (!needle) {
    return { ok: false, error: "SKU is required" };
  }

  try {
    const db = getDb();
    const [row] = await db
      .select()
      .from(raw_materials_catalog)
      .where(eq(raw_materials_catalog.sku, needle))
      .limit(1);

    if (!row) {
      return { ok: false, error: `Raw material ${needle} not found in catalog.` };
    }

    const result = await upsertMaterialInKatana({
      sku: row.sku,
      name: row.name,
      category: row.category,
      unitOfMeasure: row.unit_of_measure,
      costPerUnit: row.cost_per_unit,
    });
    if (result.ok) {
      await db
        .update(sku_mappings)
        .set({
          katana_variant_id: result.variantId,
          katana_material_id: result.materialId ?? null,
        })
        .where(eq(sku_mappings.global_sku, needle));
    }
    return result;
  } catch (error: unknown) {
    if (error instanceof KatanaApiError) {
      return { ok: false, error: error.message };
    }
    const message =
      error instanceof Error ? error.message : "Failed to sync raw material";
    return { ok: false, error: message };
  }
}

export async function syncFinishedGoodToKatana(
  sku: string,
): Promise<KatanaSyncResult> {
  const needle = sku.trim().toUpperCase();
  if (!needle) {
    return { ok: false, error: "SKU is required" };
  }

  // Path A write fence (M1: zero ghost demand). Deliberately OUTSIDE the try/catch
  // below: a refusal must surface as a thrown PathAFenceError, never as `{ ok: false }` data.
  const { assertKatanaWriteAllowed } = await import("@/server/path-a/katana-fence");
  await assertKatanaWriteAllowed(needle);

  try {
    const db = getDb();
    const [row] = await db
      .select({
        mapping: sku_mappings,
        catalog: finished_goods_catalog,
      })
      .from(sku_mappings)
      .leftJoin(
        finished_goods_catalog,
        eq(sku_mappings.global_sku, finished_goods_catalog.global_sku),
      )
      .where(eq(sku_mappings.global_sku, needle))
      .limit(1);

    if (!row) {
      return { ok: false, error: `SKU ${needle} not found in sku_mappings.` };
    }

    const result = await upsertProductInKatana({
      sku: row.mapping.global_sku,
      name: row.mapping.original_name || row.mapping.global_sku,
      category: row.mapping.category,
      unitOfMeasure: row.mapping.uom_consume || "ea",
      salesPrice: row.catalog?.msrp ?? null,
      description: row.catalog?.description ?? null,
      itemType: row.mapping.item_type,
    });

    if (result.ok) {
      await db
        .update(sku_mappings)
        .set({ katana_variant_id: result.variantId })
        .where(eq(sku_mappings.global_sku, needle));
    }

    return result;
  } catch (error: unknown) {
    if (error instanceof KatanaApiError) {
      return { ok: false, error: error.message };
    }
    const message =
      error instanceof Error ? error.message : "Failed to sync finished good";
    return { ok: false, error: message };
  }
}

/**
 * Ensure a sku_mappings row has a Katana variant (product or material).
 * Sub-assemblies and finished goods sync as producible products.
 * Exported for ops bulk-approval scripts.
 */
export async function ensureKatanaVariantForSku(
  sku: string,
): Promise<KatanaSyncResult> {
  const needle = sku.trim().toUpperCase();
  const { assertKatanaWriteAllowed } = await import("@/server/path-a/katana-fence");
  await assertKatanaWriteAllowed(needle);
  const db = getDb();
  const [mapping] = await db
    .select()
    .from(sku_mappings)
    .where(eq(sku_mappings.global_sku, needle))
    .limit(1);

  if (!mapping) {
    return { ok: false, error: `SKU ${needle} not found in sku_mappings.` };
  }

  const effectiveType = coerceHubItemType(needle, mapping.item_type);
  if (effectiveType !== mapping.item_type) {
    await db
      .update(sku_mappings)
      .set({
        item_type: effectiveType,
        katana_variant_id: null,
        katana_material_id: null,
        updated_at: new Date(),
        version: mapping.version + 1,
      })
      .where(eq(sku_mappings.global_sku, needle));
    mapping.item_type = effectiveType;
    mapping.katana_variant_id = null;
    mapping.katana_material_id = null;
  }

  if (mapping.katana_variant_id != null) {
    const byId = await findVariantById(mapping.katana_variant_id);
    if (!byId) {
      // Soft-deleted or missing hub id: fall back to live SKU lookup before recreating.
      const bySku = await findVariantBySku(needle);
      if (!bySku) {
        return {
          ok: false,
          error: `Hub katana_variant_id ${mapping.katana_variant_id} is soft-deleted or missing and no live Katana variant exists for SKU ${needle}.`,
        };
      }
      await db
        .update(sku_mappings)
        .set({
          katana_variant_id: bySku.id,
          katana_material_id: bySku.material_id,
          updated_at: new Date(),
          version: mapping.version + 1,
        })
        .where(eq(sku_mappings.global_sku, needle));
      return {
        ok: true,
        action: "updated",
        sku: needle,
        variantId: bySku.id,
        materialId: bySku.material_id,
        message: `Hub katana_variant_id ${mapping.katana_variant_id} was soft-deleted; rebound ${needle} to live variant ${bySku.id}.`,
      };
    }

    let materialId = mapping.katana_material_id;
    if (effectiveType === "raw_material" && materialId == null) {
      const live = byId ?? (await findVariantBySku(needle));
      if (live?.material_id != null) {
        materialId = live.material_id;
        await db
          .update(sku_mappings)
          .set({
            katana_variant_id: live.id,
            katana_material_id: live.material_id,
          })
          .where(eq(sku_mappings.global_sku, needle));
        return {
          ok: true,
          action: "updated",
          sku: needle,
          variantId: live.id,
          materialId: live.material_id,
          message: `Backfilled katana_material_id for ${needle} from live variant.`,
        };
      }
      if (live?.product_id != null) {
        // Cannot convert Product → Material in place; clear Hub IDs and fall through.
        await db
          .update(sku_mappings)
          .set({
            katana_variant_id: null,
            katana_material_id: null,
            updated_at: new Date(),
            version: mapping.version + 1,
          })
          .where(eq(sku_mappings.global_sku, needle));
        mapping.katana_variant_id = null;
        mapping.katana_material_id = null;
      } else {
        return {
          ok: true,
          action: "unchanged",
          sku: needle,
          variantId: mapping.katana_variant_id,
          materialId,
          message: `Variant already mapped for ${needle}.`,
        };
      }
    } else {
      return {
        ok: true,
        action: "unchanged",
        sku: needle,
        variantId: mapping.katana_variant_id,
        materialId,
        message: `Variant already mapped for ${needle}.`,
      };
    }
  }

  if (effectiveType === "raw_material") {
    const materialSync = await syncRawMaterialToKatana(needle);
    if (materialSync.ok) return materialSync;

    // Fallback: sync from sku_mappings when not in raw_materials_catalog
    const result = await upsertMaterialInKatana({
      sku: mapping.global_sku,
      name: mapping.original_name || mapping.global_sku,
      category: mapping.category,
      unitOfMeasure: mapping.uom_purchase || mapping.uom_consume || "ea",
      costPerUnit: mapping.base_cost,
    });
    if (result.ok) {
      await db
        .update(sku_mappings)
        .set({
          katana_variant_id: result.variantId,
          katana_material_id: result.materialId ?? null,
        })
        .where(eq(sku_mappings.global_sku, needle));
    }
    return result;
  }

  // finished_good | sub_assembly | service → product
  return syncFinishedGoodToKatana(needle);
}

function minsToSeconds(raw: string | null | undefined): number | null {
  if (raw == null || !String(raw).trim()) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 60);
}

/**
 * Unified hub manufacturing writer (PR-T2.0 + PR-T2.3).
 * Bottom-up recursive BOM + routing sync from live hub tables.
 * 1. Walk children; sync sub_assembly recipes/ops first
 * 2. POST /bom_rows/batch/create (KATANA_USE_BOM_ROWS, default on) with
 *    quantity * scrap_factor; fall back to POST /recipes if unsupported
 * 3. POST /product_operation_rows (minutes → seconds)
 * Gated by options.catalogMode === "live" or CATALOG_PUBLISH_MODE === "live" (or KATANA_E2E_MIRROR).
 * Does not POST sales orders / MTO.
 */
export async function syncBOMToKatana(
  parentSku: string,
  options: {
    allowEmpty?: boolean;
    idempotencyKey?: string;
    fromAirlock?: boolean;
    catalogMode?: "log" | "live";
    db?: ReturnType<typeof getDb>;
    katanaFetch?: typeof katanaFetch;
  } = {},
): Promise<KatanaBomSyncResult> {
  const needle = parentSku.trim().toUpperCase();
  if (!needle) {
    return { ok: false, error: "Parent SKU is required" };
  }
  const { assertKatanaWriteAllowed } = await import("@/server/path-a/katana-fence");
  await assertKatanaWriteAllowed(needle, options.db ? () => options.db! : undefined);
  const db = options.db ?? getDb();

  const catalogMode = getCatalogPublishMode();
  const explicitMode = options.catalogMode;
  const allowMutate = explicitMode !== undefined ? explicitMode === "live" : canMutateKatanaCatalog(catalogMode);
  const allowEmpty = options.allowEmpty === true;

  try {
    const visited = new Set<string>();
    let totalRecipeRows = 0;
    let totalOperationRows = 0;
    let nodesSynced = 0;
    let rootVariantId = 0;

    async function syncNode(sku: string): Promise<{ ok: true } | { ok: false; error: string }> {
      if (visited.has(sku)) {
        return { ok: false, error: `BOM cycle detected at ${sku}` };
      }
      visited.add(sku);

      const [mapping] = await db
        .select()
        .from(sku_mappings)
        .where(eq(sku_mappings.global_sku, sku))
        .limit(1);

      if (!mapping) {
        return { ok: false, error: `SKU ${sku} not found.` };
      }

      const bomLines = await db
        .select()
        .from(product_bom)
        .where(eq(product_bom.parent_sku, sku))
        .orderBy(asc(product_bom.child_sku));

      for (const line of bomLines) {
        const childSku = line.child_sku.trim().toUpperCase();
        const [childMapping] = await db
          .select({ item_type: sku_mappings.item_type })
          .from(sku_mappings)
          .where(eq(sku_mappings.global_sku, childSku))
          .limit(1);

        const childType: ItemType = coerceHubItemType(
          childSku,
          childMapping?.item_type ?? "raw_material",
        );
        if (childType === "sub_assembly") {
          const nested = await syncNode(childSku);
          if (!nested.ok) return nested;
        } else if (allowMutate) {
          const ensured = await ensureKatanaVariantForSku(childSku);
          if (!ensured.ok) {
            return {
              ok: false,
              error: `Component ${childSku}: ${ensured.error}`,
            };
          }
        }
      }

      // Ensure this node exists as a Katana product before recipe/ops push
      let productVariantId = mapping.katana_variant_id;
      if (allowMutate) {
        if (productVariantId == null) {
          const productSync = await ensureKatanaVariantForSku(sku);
          if (!productSync.ok) {
            return { ok: false, error: productSync.error };
          }
          productVariantId = productSync.variantId;
        }
      } else {
        productVariantId = productVariantId ?? 0;
      }

      if (sku === needle) {
        rootVariantId = productVariantId ?? 0;
      }

      const recipeRows: Array<{
        product_variant_id: number;
        ingredient_variant_id: number;
        quantity: number;
        notes?: string;
        product_sku?: string;
        ingredient_sku?: string;
      }> = [];

      if (allowMutate && bomLines.length > 0 && productVariantId) {
        for (const line of bomLines) {
          const childSku = line.child_sku.trim().toUpperCase();
          const ingredientVariant = await resolveIngredientVariant(childSku);
          if (!ingredientVariant) {
            return {
              ok: false,
              error: `Component ${childSku} could not be resolved in Katana.`,
            };
          }

          const qty = Number(line.quantity);
          const scrap = Number(line.scrap_factor ?? "1");
          if (!Number.isFinite(qty) || qty < 0) {
            return {
              ok: false,
              error: `Invalid quantity for component ${childSku}.`,
            };
          }
          if (options.fromAirlock && (!Number.isFinite(scrap) || scrap <= 0)) {
            return { ok: false, error: `Invalid scrap factor for component ${childSku}.` };
          }
          const effectiveQty = qty * (Number.isFinite(scrap) && scrap > 0 ? scrap : 1);

          recipeRows.push({
            product_variant_id: productVariantId,
            ingredient_variant_id: ingredientVariant.id,
            quantity: effectiveQty,
            notes:
              resolveKatanaIngredientNotes({
                notes: line.notes,
                cutList: line.cut_list,
              }) || line.unit_of_measure,
            product_sku: sku,
            ingredient_sku: childSku,
          });
        }

        await postKatanaManufacturingBom(recipeRows, productVariantId, options.idempotencyKey);
      } else if (bomLines.length > 0) {
        // Dry-run: count planned recipe rows
        recipeRows.push(
          ...bomLines.map(() => ({
            product_variant_id: 0,
            ingredient_variant_id: 0,
            quantity: 0,
          })),
        );
      }

      totalRecipeRows += recipeRows.length;

      const ops = await db
        .select()
        .from(item_operations)
        .where(eq(item_operations.item_sku, sku))
        .orderBy(asc(item_operations.sequence));

      const operationPayload: Array<Record<string, unknown>> = [];
      for (const op of ops) {
        const resourceName = normalizeKatanaResource(op.work_center);
        const operationName = resolveKatanaOperationName(op.work_center);
        const setupSec = minsToSeconds(op.setup_time_mins);
        const runSec = minsToSeconds(op.run_time_mins);
        if (setupSec != null && setupSec > 0) {
          operationPayload.push({
            product_variant_id: productVariantId,
            operation_name: `${operationName} Setup`,
            resource_name: resourceName,
            type: "setup",
            planned_time_parameter: setupSec,
          });
        }
        if (runSec != null && runSec > 0) {
          operationPayload.push({
            product_variant_id: productVariantId,
            operation_name: operationName,
            resource_name: resourceName,
            type: "process",
            planned_time_parameter: runSec,
          });
        }
      }

      if (allowMutate && operationPayload.length > 0 && productVariantId) {
        // Katana public API: POST /product_operation_rows (product operations)
        await (options.katanaFetch ?? katanaFetch)("/product_operation_rows", {
          method: "POST",
          idempotencyKey: options.idempotencyKey,
          body: {
            keep_current_rows: false,
            rows: operationPayload,
          },
        });
      }

      totalOperationRows += operationPayload.length;
      nodesSynced += 1;
      return { ok: true };
    }

    const result = await syncNode(needle);
    if (!result.ok) {
      return result;
    }

    if (totalRecipeRows === 0 && totalOperationRows === 0) {
      if (allowEmpty) {
        return {
          ok: true,
          finishedGoodSku: needle,
          productVariantId: rootVariantId,
          recipeRows: 0,
          operationRows: 0,
          nodesSynced,
          dryRun: !allowMutate,
          message: allowMutate
            ? `No BOM lines or operations for ${needle}; foundation items only.`
            : `[${catalogPublishModeLabel(catalogMode)}] Dry-run: no BOM/ops for ${needle}.`,
        };
      }
      return {
        ok: false,
        error: `No BOM lines or operations defined for ${needle} (or its sub-assemblies).`,
      };
    }

    if (!allowMutate) {
      return {
        ok: true,
        finishedGoodSku: needle,
        productVariantId: rootVariantId,
        recipeRows: totalRecipeRows,
        operationRows: totalOperationRows,
        nodesSynced,
        dryRun: true,
        message: `[${catalogPublishModeLabel(catalogMode)}] Dry-run: would sync ${nodesSynced} node(s), ${totalRecipeRows} recipe row(s), ${totalOperationRows} operation row(s) for ${needle}. Set CATALOG_PUBLISH_MODE=live to push.`,
      };
    }

    return {
      ok: true,
      finishedGoodSku: needle,
      productVariantId: rootVariantId,
      recipeRows: totalRecipeRows,
      operationRows: totalOperationRows,
      nodesSynced,
      dryRun: false,
      message: `Synced ${nodesSynced} node(s): ${totalRecipeRows} BOM row(s), ${totalOperationRows} operation row(s) for ${needle} via ${isKatanaBomRowsEnabled() ? "/bom_rows (recipes fallback armed)" : "/recipes"}.`,
    };
  } catch (error: unknown) {
    if (error instanceof KatanaApiError) {
      return { ok: false, error: error.message };
    }
    const message =
      error instanceof Error ? error.message : "Failed to sync BOM to Katana";
    return { ok: false, error: message };
  }
}

/** Alias matching task naming. */
export const syncBomToKatana = syncBOMToKatana;

/**
 * Canonical name for the single manufacturing writer used by MDM Path A
 * and Factory Path B (PR-T2.0).
 */
export const publishHubManufacturingToKatana = syncBOMToKatana;

function parseUnitPrice(value: string | number | undefined | null): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const cleaned = value.replace(/[$,\s]/g, "");
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return 0;
}

function wooAddressToKatana(
  address:
    | {
        first_name?: string;
        last_name?: string;
        company?: string;
        phone?: string;
        address_1?: string;
        address_2?: string;
        city?: string;
        state?: string;
        postcode?: string;
        country?: string;
      }
    | undefined,
  entityType: "billing" | "shipping",
): KatanaSalesOrderAddress | null {
  if (!address) {
    return null;
  }

  const hasContent = [
    address.first_name,
    address.last_name,
    address.company,
    address.address_1,
    address.city,
    address.state,
    address.postcode,
    address.country,
  ].some((part) => Boolean(part?.trim()));

  if (!hasContent) {
    return null;
  }

  return {
    entityType,
    firstName: address.first_name ?? null,
    lastName: address.last_name ?? null,
    company: address.company ?? null,
    phone: address.phone ?? null,
    line1: address.address_1 ?? null,
    line2: address.address_2 ?? null,
    city: address.city ?? null,
    state: address.state ?? null,
    zip: address.postcode ?? null,
    country: address.country ?? null,
  };
}

/**
 * Detect a $0 Scottsdale / Solana Beach / local Showroom Pickup shipping line
 * on a WooCommerce order and return a crisp shop-floor Katana SO stamp.
 */
export function extractWooShowroomPickupNote(order: WooOrderWebhook): string | null {
  const shippingLines = Array.isArray(order.shipping_lines) ? order.shipping_lines : [];
  for (const rawLine of shippingLines) {
    if (!rawLine || typeof rawLine !== "object") continue;
    const line = rawLine as Record<string, unknown>;
    const methodId = String(line.method_id ?? "").trim();
    const methodTitle = String(line.method_title ?? "").trim();
    const rateId = String(line.id ?? line.instance_id ?? "").trim();
    const totalNum = Number(String(line.total ?? "0").replace(/[^0-9.-]+/g, ""));
    const isZeroRate = !Number.isFinite(totalNum) || Math.abs(totalNum) < 0.01;
    const metaList = Array.isArray(line.meta_data) ? line.meta_data : [];
    const rateSource = metaList
      .map((m) =>
        m && typeof m === "object" && String((m as Record<string, unknown>).key ?? "") === "_ccpatio_rate_source"
          ? String((m as Record<string, unknown>).value ?? "")
          : "",
      )
      .find(Boolean);
    const combined = `${methodId} ${methodTitle} ${rateId} ${rateSource ?? ""}`.toLowerCase();
    const isPickup =
      rateSource === "showroom_pickup" ||
      combined.includes("pickup") ||
      (isZeroRate && (combined.includes("scottsdale") || combined.includes("solana")));
    if (!isPickup) continue;

    if (combined.includes("scottsdale")) {
      return "SHOWROOM PICKUP — Scottsdale, AZ (15037 N Scottsdale Rd) [$0.00]";
    }
    if (combined.includes("solana")) {
      return "SHOWROOM PICKUP — Solana Beach, CA (312 S. Cedros Ave) [$0.00]";
    }
    return `SHOWROOM PICKUP — ${methodTitle || "Local Showroom Pickup"} [$0.00]`;
  }
  return null;
}

/**
 * Phase B1: WooCommerce order -> Katana sales order.
 *
 * Katana receives ONLY the physical manufacturing spec plus delivery data:
 *   - order_no is strictly `WOO-<id>` (operator decision; the Woo display `number` is ignored),
 *   - customer name, email and the SHIPPING address only (no phone, no company on the customer,
 *     no billing address),
 *   - `price_per_unit` is 0 on every row (the commercial ledger is QBO's, roadmap step 8),
 *   - every row carries `woo_line_key` and the chosen finishes as attributes.
 * The Woo `order_key` (an order-access token) is never sent; `customer_ref` is `woo:<id>`.
 *
 * `lines` are the resolved specs from `resolveWooOrder`. When omitted, plain specs are derived
 * from the payload (no finishes).
 */
export function mapWooOrderToKatanaSalesOrder(
  order: WooOrderWebhook,
  lines?: ResolvedWooLine[],
): KatanaSalesOrderPayload {
  const resolved: Array<
    Pick<ResolvedWooLine, "spec" | "finishes" | "addons" | "skipMo" | "provisionalShell">
  > =
    lines ??
    extractWooLineSpecs(order).specs.map((spec) => ({
      spec,
      finishes: [],
      addons: [],
      skipMo: false,
      provisionalShell: false,
    }));

  const billing = order.billing;
  const shipping = order.shipping;
  const nameOf = (a: typeof billing) =>
    [a?.first_name, a?.last_name].filter(Boolean).join(" ").trim();
  const customerName =
    nameOf(billing) || nameOf(shipping) || billing?.company?.trim() || "WooCommerce Customer";

  // Shipping address only. Fall back to the billing block (typed as shipping) when Woo sent no
  // shipping content. The phone number is not forwarded.
  const shippingAddress =
    wooAddressToKatana(shipping ? { ...shipping, phone: undefined } : undefined, "shipping") ??
    wooAddressToKatana(billing ? { ...billing, phone: undefined } : undefined, "shipping");
  const addresses = shippingAddress ? [shippingAddress] : [];

  // Caller expands mapped ACF add-ons into their own ResolvedWooLine entries (1 SO row each).
  const lineSummaries = resolved.map(({ spec, finishes, addons }, i) => {
    const parts = finishes.map((f) =>
      f.mode === "attribute_only" ? `${f.slot}=${f.sku} [attribute only]` : `${f.slot}=${f.sku}`,
    );
    const addonParts = (addons ?? []).map((a) =>
      a.mode === "attribute_only"
        ? `addon_${a.key}=${a.sku} x${a.quantity ?? 1} [attribute only]`
        : `addon_${a.key}=${a.sku}`,
    );
    return `L${i + 1} ${spec.sku} x${spec.quantity}${parts.length ? ` ${parts.join(" ")}` : ""}${addonParts.length ? ` ${addonParts.join(" ")}` : ""}`;
  });

  const provisionalNotes = resolved
    .filter((line) => line.provisionalShell)
    .map((line) =>
      buildProvisionalFactoryBomNote({
        sku: line.spec.sku,
        productName: line.spec.sku,
        lengthIn: null,
        depthIn: null,
        heightIn: null,
        fabricSku: line.finishes.find((f) => f.slot === "fabric")?.sku ?? null,
        powderSku: line.finishes.find((f) => f.slot === "powder_coat")?.sku ?? null,
        frameMetalSku:
          line.finishes.find((f) => f.slot === "frame")?.sku ?? MET_ALUM_SKU,
        addons: (line.addons ?? []).map((a) => ({ key: a.key, sku: a.sku })),
      }),
    );

  // Bind every metal-framed Woo Make line to Aluminum and stamp shop-floor notes.
  const needsAluminumWeldStamp = resolved.some((line) => {
    if (line.skipMo) return false;
    const frameSku = line.finishes.find((f) => f.slot === "frame")?.sku;
    if (frameSku === MET_ALUM_SKU) return true;
    const policy = classifyFramePolicy({
      globalSku: line.spec.sku,
      isThirdParty: line.skipMo,
    });
    return policy === FRAME_POLICY_ALU10;
  });

  const aluminumBoundRows = resolved.map(({ spec, finishes, addons }) => {
    const hasFrame = finishes.some((f) => f.slot === "frame");
    const policy = classifyFramePolicy({
      globalSku: spec.sku,
      isThirdParty: false,
    });
    const nextFinishes =
      policy === FRAME_POLICY_ALU10 && !hasFrame
        ? [...finishes, { slot: "frame" as const, sku: MET_ALUM_SKU }]
        : finishes.map((f) =>
            f.slot === "frame" ? { ...f, sku: MET_ALUM_SKU } : f,
          );
    // Only rewrite frame → MET-ALUM for aluminum-only Make lines.
    const attrsFinishes =
      policy === FRAME_POLICY_ALU10
        ? nextFinishes
        : finishes;
    const directiveAddonAttrs = (addons ?? [])
      .filter((a) => a.mode === "attribute_only")
      .map((a) => ({
        key: `addon_${a.key}`,
        value: a.label ? `${a.sku} (${a.label}) x${a.quantity ?? 1}` : a.sku,
      }));
    return {
      sku: spec.sku,
      quantity: spec.quantity,
      pricePerUnit: 0,
      attributes: [
        { key: WOO_LINE_KEY_ATTRIBUTE, value: wooLineKey(spec) },
        ...attrsFinishes.map((f) => ({
          key: `finish_${f.slot}`,
          value: f.sku,
        })),
        ...directiveAddonAttrs,
      ],
    };
  });

  const showroomPickupStamp = extractWooShowroomPickupNote(order);
  const canaryStamp = isControlledCanaryFullWriteThrough(order)
    ? "TEST DO NOT BUILD"
    : null;

  return {
    orderNo: katanaOrderNo("woo", order.id),
    source: "woocommerce",
    externalId: String(order.id),
    currency: order.currency ?? "USD",
    customer: {
      name: customerName,
      email: billing?.email?.trim() || null,
      firstName: billing?.first_name ?? null,
      lastName: billing?.last_name ?? null,
      currency: order.currency ?? "USD",
      referenceId: order.customer_id ? `woo-customer-${order.customer_id}` : null,
    },
    salesOrderRows: aluminumBoundRows,
    additionalInfo: [
      canaryStamp,
      `source=woocommerce | woo_order=${order.id}`,
      showroomPickupStamp,
      ...lineSummaries,
      ...provisionalNotes,
      needsAluminumWeldStamp ? WEB_ALUMINUM_ONLY_STAMP : null,
    ]
      .filter(Boolean)
      .join(" | "),
    customerRef: `woo:${order.id}`,
    ecommerceOrderType: "woocommerce",
    ecommerceOrderId: String(order.id),
    addresses,
  };
}

type GhlSalesOrderInput = {
  id: string;
  name?: string;
  status?: string;
  pipeline_stage_id?: string;
  monetary_value?: string | number;
  contact?: {
    email?: string;
    first_name?: string;
    last_name?: string;
    phone?: string;
    company?: string;
    address_1?: string;
    address_2?: string;
    city?: string;
    state?: string;
    postal_code?: string;
    country?: string;
  };
  line_items?: Array<{
    sku: string;
    quantity: number;
    price_per_unit?: string | number;
    name?: string;
  }>;
};

export const GHL_WON_STATUS = new Set(["won", "closed won", "closed_won"]);

export function isGhlWonOpportunity(
  status: string | undefined,
  pipelineStageId?: string | null,
): boolean {
  if (pipelineStageId) {
    const stageIds = wonStageIdsFromEnv();
    if (stageIds.includes(pipelineStageId.trim())) {
      return true;
    }
  }

  if (!status?.trim()) {
    return false;
  }
  const normalized = status.trim().toLowerCase();
  return GHL_WON_STATUS.has(normalized);
}

export function mapGhlOpportunityToKatanaSalesOrder(
  opportunity: GhlSalesOrderInput,
): KatanaSalesOrderPayload | null {
  if (!isGhlWonOpportunity(opportunity.status, opportunity.pipeline_stage_id)) {
    return null;
  }

  const lineItems = opportunity.line_items ?? [];
  if (lineItems.length === 0) {
    return null;
  }

  const contact = opportunity.contact;
  const customerName =
    [contact?.first_name, contact?.last_name].filter(Boolean).join(" ").trim() ||
    contact?.company?.trim() ||
    opportunity.name?.trim() ||
    `GHL Opportunity ${opportunity.id}`;

  const contactAddress = contact
    ? {
        first_name: contact.first_name,
        last_name: contact.last_name,
        company: contact.company,
        phone: contact.phone,
        address_1: contact.address_1,
        address_2: contact.address_2,
        city: contact.city,
        state: contact.state,
        postcode: contact.postal_code,
        country: contact.country,
      }
    : undefined;

  const addresses = [
    wooAddressToKatana(contactAddress, "billing"),
    wooAddressToKatana(contactAddress, "shipping"),
  ].filter((row): row is KatanaSalesOrderAddress => row !== null);

  const fallbackUnitPrice =
    opportunity.monetary_value != null && lineItems.length === 1
      ? parseUnitPrice(opportunity.monetary_value) / lineItems[0]!.quantity
      : 0;

  return {
    orderNo: `GHL-${opportunity.id}`,
    source: "ghl",
    externalId: opportunity.id,
    currency: "USD",
    customer: {
      name: customerName,
      email: contact?.email ?? null,
      firstName: contact?.first_name ?? null,
      lastName: contact?.last_name ?? null,
      company: contact?.company ?? null,
      phone: contact?.phone ?? null,
      currency: "USD",
      referenceId: `ghl-opportunity-${opportunity.id}`,
    },
    salesOrderRows: lineItems.map((item) => ({
      sku: item.sku.trim().toUpperCase(),
      quantity: item.quantity,
      pricePerUnit:
        item.price_per_unit != null
          ? parseUnitPrice(item.price_per_unit)
          : fallbackUnitPrice,
    })),
    additionalInfo: `source=ghl | ghl_opportunity=${opportunity.id}`,
    customerRef: opportunity.id,
    ecommerceOrderType: "ghl",
    ecommerceOrderId: opportunity.id,
    addresses,
  };
}

export async function resolveKatanaVariantId(sku: string): Promise<number> {
  return resolveVariantIdForSku(sku);
}

async function resolveVariantIdForSku(sku: string): Promise<number> {
  const needle = sku.trim().toUpperCase();
  if (!needle) {
    throw new KatanaApiError("Sales order row SKU is required.", { status: 422 });
  }

  const db = getDb();
  const [mapping] = await db
    .select({ variantId: sku_mappings.katana_variant_id })
    .from(sku_mappings)
    .where(eq(sku_mappings.global_sku, needle))
    .limit(1);

  const hubVariantId = mapping?.variantId ?? null;
  const byId = hubVariantId != null ? await findVariantById(hubVariantId) : null;
  const bySku = await findVariantBySku(needle);
  return resolveLiveVariantId({ sku: needle, hubVariantId, byId, bySku });
}

function katanaAddressPayload(
  address: KatanaSalesOrderAddress,
): Record<string, unknown> {
  return {
    entity_type: address.entityType,
    first_name: address.firstName ?? undefined,
    last_name: address.lastName ?? undefined,
    company: address.company ?? undefined,
    phone: address.phone ?? undefined,
    line_1: address.line1 ?? undefined,
    line_2: address.line2 ?? undefined,
    city: address.city ?? undefined,
    state: address.state ?? undefined,
    zip: address.zip ?? undefined,
    country: address.country ?? undefined,
  };
}

async function resolveKatanaCustomerId(
  customer: KatanaSalesOrderCustomer,
  addresses: KatanaSalesOrderAddress[],
): Promise<number> {
  const email = customer.email?.trim();
  if (email) {
    const query = new URLSearchParams();
    query.set("email", email);
    query.set("limit", "1");
    const { data } = await katanaFetch<{ data?: unknown[] }>(
      `/customers?${query.toString()}`,
    );
    const existing = asRecord(Array.isArray(data.data) ? data.data[0] : null);
    if (existing?.id != null) {
      return Number(existing.id);
    }
  }

  const customerAddresses = addresses.map((address) => ({
    ...katanaAddressPayload(address),
    default: address.entityType === "billing" || addresses.length === 1,
  }));

  const { data } = await katanaFetch<{ id: number }>("/customers", {
    method: "POST",
    body: {
      name: customer.name,
      first_name: customer.firstName ?? undefined,
      last_name: customer.lastName ?? undefined,
      company: customer.company ?? undefined,
      email: customer.email ?? undefined,
      phone: customer.phone ?? undefined,
      currency: customer.currency ?? undefined,
      reference_id: customer.referenceId ?? undefined,
      ...(customerAddresses.length > 0 ? { addresses: customerAddresses } : {}),
    },
  });

  if (!Number.isFinite(data.id)) {
    throw new KatanaApiError(
      "Katana customer creation succeeded without an id.",
      { status: 500 },
    );
  }

  return data.id;
}

/** Ledger flag: this hold committed stock with POST /sales_orders. */
export const KATANA_HOLD_SALES_ORDER = "sales_order";

/** Ledger flag: this hold committed stock with POST /stock_adjustments. */
export const KATANA_HOLD_STOCK_ADJUSTMENT = "stock_adjustment";

export type KatanaHoldDocumentKind =
  | typeof KATANA_HOLD_SALES_ORDER
  | typeof KATANA_HOLD_STOCK_ADJUSTMENT;

export type KatanaHoldStockAdjustmentResult = {
  stockAdjustmentId: number;
  adjustmentNumber: string;
  customerId: number;
};

/** Katana rejects string ids on sales orders and stock adjustments. */
function asKatanaInteger(value: unknown, label: string): number {
  const numeric = typeof value === "string" ? Number(value.trim()) : Number(value);
  if (!Number.isInteger(numeric) || numeric <= 0) {
    throw new KatanaApiError(`${label} must be a positive integer.`, { status: 422 });
  }
  return numeric;
}

function readStockAdjustmentNumber(data: Record<string, unknown>): string | null {
  for (const key of ["stock_adjustment_number", "adjustment_number", "number"]) {
    const value = data[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

/**
 * Material variants cannot sit on a sales order. A negative stock adjustment
 * removes the held quantity, and the reason names the customer who owns it.
 */
export async function createKatanaHoldStockAdjustment(input: {
  adjustmentNumber: string;
  locationId: number;
  variantId: number;
  quantity: number;
  customer: KatanaSalesOrderCustomer;
  customerName: string;
  notes: string;
  idempotencyKey?: string;
}): Promise<KatanaHoldStockAdjustmentResult> {
  if (!input.adjustmentNumber.trim()) {
    throw new KatanaApiError("Stock adjustment number is required.", { status: 422 });
  }
  if (!Number.isFinite(input.quantity) || input.quantity <= 0) {
    throw new KatanaApiError("Stock adjustment quantity must be greater than 0.", {
      status: 422,
    });
  }

  const variantId = asKatanaInteger(input.variantId, "variant_id");
  const locationId = asKatanaInteger(input.locationId, "location_id");
  const customerId = asKatanaInteger(
    await resolveKatanaCustomerId(input.customer, []),
    "customer_id",
  );
  const accountName = input.customer.name.trim();
  const customerName = input.customerName.trim() || accountName;
  const trace = [
    `customer_id=${customerId}`,
    `customer_name=${customerName}`,
    accountName && accountName !== customerName ? `katana_customer=${accountName}` : null,
  ]
    .filter((part): part is string => Boolean(part))
    .join(" ");

  const { data } = await katanaFetch<Record<string, unknown>>("/stock_adjustments", {
    method: "POST",
    idempotencyKey: input.idempotencyKey,
    body: {
      stock_adjustment_number: input.adjustmentNumber,
      location_id: locationId,
      stock_adjustment_date: new Date().toISOString().slice(0, 10),
      reason: trace,
      additional_info: `${trace}\n${input.notes}`,
      stock_adjustment_rows: [
        {
          variant_id: variantId,
          quantity: -input.quantity,
        },
      ],
    },
  });

  const stockAdjustmentId = asKatanaInteger(data.id, "stock_adjustment id");
  return {
    stockAdjustmentId,
    adjustmentNumber: readStockAdjustmentNumber(data) ?? input.adjustmentNumber,
    customerId,
  };
}

/** One DELETE against the endpoint recorded on the hold. */
export async function deleteKatanaHoldDocument(
  kind: KatanaHoldDocumentKind,
  documentId: number,
): Promise<void> {
  const id = asKatanaInteger(documentId, "document id");
  const pathname =
    kind === KATANA_HOLD_STOCK_ADJUSTMENT
      ? `/stock_adjustments/${id}`
      : `/sales_orders/${id}`;
  await katanaFetch(pathname, { method: "DELETE" });
}

/**
 * Creates a Katana sales order from a normalized middleware payload.
 * Resolves global SKUs → variant_id and finds or creates the customer.
 */
export async function createKatanaSalesOrder(
  orderPayload: KatanaSalesOrderPayload,
): Promise<KatanaSalesOrderCreateResult> {
  if (!orderPayload.orderNo.trim()) {
    throw new KatanaApiError("Sales order number is required.", { status: 422 });
  }

  if (orderPayload.salesOrderRows.length === 0) {
    throw new KatanaApiError(
      "Sales order must contain at least one line item.",
      { status: 422 },
    );
  }

  // Path A write fence (M1: zero ghost demand): a Sales Order carrying ANY custom SKU
  // that is not yet claimed for release must make zero Katana calls (customer POST included).
  const { assertKatanaWriteAllowedForSkus } = await import("@/server/path-a/katana-fence");
  await assertKatanaWriteAllowedForSkus(orderPayload.salesOrderRows.map((row) => row.sku));

  const resolvedRows: Array<{
    variant_id: number;
    quantity: number;
    price_per_unit: number;
    location_id?: number;
    attributes?: Array<{ key: string; value: string }>;
  }> = [];

  for (const row of orderPayload.salesOrderRows) {
    if (!Number.isFinite(row.quantity) || row.quantity <= 0) {
      throw new KatanaApiError(
        `Invalid quantity for SKU ${row.sku}.`,
        { status: 422 },
      );
    }

    const variantId =
      row.variantId != null && Number.isInteger(row.variantId) && row.variantId > 0
        ? row.variantId
        : await resolveVariantIdForSku(row.sku);
    resolvedRows.push({
      variant_id: variantId,
      quantity: row.quantity,
      price_per_unit: row.pricePerUnit,
      ...(row.locationId != null ? { location_id: row.locationId } : {}),
      attributes: [
        { key: "global_sku", value: row.sku.trim().toUpperCase() },
        ...(row.attributes ?? []),
      ],
    });
  }

  const customerId = asKatanaInteger(
    await resolveKatanaCustomerId(orderPayload.customer, orderPayload.addresses ?? []),
    "customer_id",
  );
  const salesOrderRows = resolvedRows.map((row) => ({
    ...row,
    variant_id: asKatanaInteger(row.variant_id, "variant_id"),
    ...(row.location_id != null
      ? { location_id: asKatanaInteger(row.location_id, "location_id") }
      : {}),
  }));

  const salesOrderBody: Record<string, unknown> = {
    order_no: orderPayload.orderNo,
    customer_id: customerId,
    sales_order_rows: salesOrderRows,
    currency: orderPayload.currency ?? "USD",
    additional_info: orderPayload.additionalInfo,
    customer_ref: orderPayload.customerRef,
    ecommerce_order_type: orderPayload.ecommerceOrderType,
    ecommerce_store_name: orderPayload.ecommerceStoreName,
    ecommerce_order_id: orderPayload.ecommerceOrderId,
  };

  if (orderPayload.addresses && orderPayload.addresses.length > 0) {
    salesOrderBody.addresses = orderPayload.addresses.map(katanaAddressPayload);
  }
  if (orderPayload.locationId != null) {
    salesOrderBody.location_id = asKatanaInteger(orderPayload.locationId, "location_id");
  }

  const { data } = await katanaFetch<Record<string, unknown>>("/sales_orders", {
    method: "POST",
    body: salesOrderBody,
    idempotencyKey: orderPayload.idempotencyKey,
  });

  const salesOrderId = Number(data.id);
  if (!Number.isFinite(salesOrderId)) {
    throw new KatanaApiError(
      "Katana sales order creation succeeded without an id.",
      { status: 500 },
    );
  }

  let salesOrderRowIds = extractSalesOrderRowIds(data);
  if (salesOrderRowIds.length === 0) {
    const fetched = await katanaFetch<Record<string, unknown>>(
      `/sales_orders/${salesOrderId}`,
    );
    salesOrderRowIds = extractSalesOrderRowIds(fetched.data);
  }

  const rawRows = Array.isArray(data.sales_order_rows) ? data.sales_order_rows : [];
  const returnedRows = rawRows.map((raw: unknown) => {
    const r = asRecord(raw) ?? {};
    return {
      id: Number(r.id),
      variant_id: Number(r.variant_id),
      sku: String(readRowAttribute(r, "global_sku") ?? r.sku ?? ""),
      lineKey: readRowAttribute(r, WOO_LINE_KEY_ATTRIBUTE),
    };
  });

  return {
    salesOrderId,
    orderNo: orderPayload.orderNo,
    customerId,
    rowCount: resolvedRows.length,
    salesOrderRowIds,
    salesOrderRows: returnedRows,
  };
}

/** Read a `{key,value}` attribute off a Katana sales-order row (null when absent). */
export function readRowAttribute(row: unknown, key: string): string | null {
  const attrs = asRecord(row)?.attributes;
  if (!Array.isArray(attrs)) return null;
  for (const attr of attrs) {
    const rec = asRecord(attr);
    if (rec?.key === key && rec.value != null && String(rec.value).trim()) {
      return String(rec.value).trim();
    }
  }
  return null;
}

function extractSalesOrderRowIds(data: Record<string, unknown>): number[] {
  const rows = data.sales_order_rows;
  if (!Array.isArray(rows)) {
    return [];
  }
  const ids: number[] = [];
  for (const row of rows) {
    const record = asRecord(row);
    const id = Number(record?.id);
    if (Number.isFinite(id)) {
      ids.push(id);
    }
  }
  return ids;
}

/**
 * Create Make-to-Order manufacturing orders for each sales order row.
 * POST /manufacturing_order_make_to_order { sales_order_row_id, create_subassemblies }
 *
 * `createSubassemblies` defaults to **false** (flat MOs). Callers opt in explicitly:
 *  - Woo order saga (Phase B1, `src/server/woocommerce/katana-deps.ts`) passes `true` so the
 *    saga can walk the MO tree and apply the strict finish placeholder swap.
 *  - GHL factory orders and Path A pass `false` / omit the flag (flat MOs).
 */
export async function createMakeToOrderManufacturingOrders(
  salesOrderRowIds: number[],
  options?: { createSubassemblies?: boolean },
): Promise<KatanaMakeToOrderResult[]> {
  const results: KatanaMakeToOrderResult[] = [];
  const createSubassemblies = resolveCreateSubassemblies(options);

  for (const salesOrderRowId of salesOrderRowIds) {
    if (!Number.isFinite(salesOrderRowId) || salesOrderRowId <= 0) {
      throw new KatanaApiError(
        `Invalid sales_order_row_id for MTO: ${salesOrderRowId}`,
        { status: 422 },
      );
    }
  }

  // Path A write fence (M1): MO creation is addressed by sales-order ROW id; resolve
  // each row to the custom item that owns it and refuse before any Katana call.
  const { assertKatanaWriteAllowedForSalesOrderRows } = await import(
    "@/server/path-a/katana-fence"
  );
  await assertKatanaWriteAllowedForSalesOrderRows(salesOrderRowIds);

  for (const salesOrderRowId of salesOrderRowIds) {
    const { data } = await katanaFetch<Record<string, unknown>>(
      "/manufacturing_order_make_to_order",
      {
        method: "POST",
        body: {
          sales_order_row_id: salesOrderRowId,
          create_subassemblies: createSubassemblies,
        },
      },
    );

    const manufacturingOrderId = Number(data.id);
    if (!Number.isFinite(manufacturingOrderId)) {
      throw new KatanaApiError(
        `MTO create succeeded without id for sales_order_row_id=${salesOrderRowId}`,
        { status: 500, details: data },
      );
    }

    results.push({
      salesOrderRowId,
      manufacturingOrderId,
      orderNo: typeof data.order_no === "string" ? data.order_no : null,
      relatedManufacturingOrderIds: collectNestedManufacturingOrderIds(data).filter(
        (id) => id !== manufacturingOrderId,
      ),
    });
  }

  return results;
}

async function listManufacturingOrderRecipeRows(
  manufacturingOrderId: number,
): Promise<KatanaMoRecipeRow[]> {
  const rows: KatanaMoRecipeRow[] = [];
  const limit = 50;

  for (let page = 1; page <= 5; page += 1) {
    const query = new URLSearchParams();
    query.set("manufacturing_order_id", String(manufacturingOrderId));
    query.set("limit", String(limit));
    query.set("page", String(page));

    const { data } = await katanaFetch<unknown>(
      `/manufacturing_order_recipe_rows?${query.toString()}`,
    );

    const pageRows = parseKatanaListPayload(data)
      .map(parseMoRecipeRow)
      .filter((row): row is KatanaMoRecipeRow => row !== null);

    rows.push(...pageRows);
    if (pageRows.length < limit) {
      break;
    }
  }

  return rows;
}

async function getManufacturingOrderTreeNode(
  manufacturingOrderId: number,
): Promise<{ node: KatanaMoTreeNode; nestedMoIds: number[] } | null> {
  try {
    const { data } = await katanaFetch<unknown>(
      `/manufacturing_orders/${manufacturingOrderId}`,
    );
    const record = parseKatanaListPayload(data)[0];
    const node = record ? parseMoTreeNode(record) : null;
    if (!node) {
      return null;
    }
    return {
      node,
      nestedMoIds: collectNestedManufacturingOrderIds(data).filter(
        (id) => id !== manufacturingOrderId,
      ),
    };
  } catch (error) {
    console.warn("[katana] failed to load manufacturing order for MTO override", {
      manufacturingOrderId,
      error: error instanceof Error ? error.message : error,
    });
    return null;
  }
}

async function listManufacturingOrdersForSalesOrder(
  salesOrderId: number,
): Promise<KatanaMoTreeNode[]> {
  const parseNodes = (data: unknown): KatanaMoTreeNode[] =>
    parseKatanaListPayload(data)
      .map(parseMoTreeNode)
      .filter((row): row is KatanaMoTreeNode => row !== null);

  const query = new URLSearchParams();
  query.set("sales_order_id", String(salesOrderId));
  query.set("limit", "50");

  try {
    const { data } = await katanaFetch<unknown>(
      `/manufacturing_orders?${query.toString()}`,
    );
    return parseNodes(data);
  } catch (error) {
    if (
      !(error instanceof KatanaApiError) ||
      (error.status !== 400 && error.status !== 422)
    ) {
      throw error;
    }
  }

  const fallback = await katanaFetch<unknown>(
    "/manufacturing_orders?is_linked_to_sales_order=true&limit=50",
  );
  return parseNodes(fallback.data);
}

/**
 * Swap RM-FAB-GENERIC (or any placeholder) on a parent MO and its
 * create_subassemblies children for a specific FAB-* variant.
 *
 * Looks up GET /manufacturing_order_recipe_rows?manufacturing_order_id= on
 * the parent and nested child MOs, then PATCH /manufacturing_order_recipe_rows/{id}.
 * Missing generic rows log a warning and skip — they never throw.
 */
export async function applyMtoIngredientOverrides(
  parentMoId: number,
  options: { genericVariantId: number; specificVariantId: number },
): Promise<MtoIngredientOverrideResult> {
  const genericVariantId = Number(options.genericVariantId);
  const specificVariantId = Number(options.specificVariantId);
  const empty: MtoIngredientOverrideResult = {
    parentMoId,
    genericVariantId,
    specificVariantId,
    patched: [],
    skipped: true,
    warning: null,
    inspectedMoIds: [],
  };

  if (!Number.isFinite(parentMoId) || parentMoId <= 0) {
    const warning = `applyMtoIngredientOverrides skipped: invalid parentMoId=${parentMoId}`;
    console.warn("[katana]", warning);
    return { ...empty, warning };
  }
  if (!Number.isFinite(genericVariantId) || genericVariantId <= 0) {
    const warning = `applyMtoIngredientOverrides skipped: invalid genericVariantId=${options.genericVariantId}`;
    console.warn("[katana]", warning);
    return { ...empty, warning };
  }
  if (!Number.isFinite(specificVariantId) || specificVariantId <= 0) {
    const warning = `applyMtoIngredientOverrides skipped: invalid specificVariantId=${options.specificVariantId}`;
    console.warn("[katana]", warning);
    return { ...empty, warning };
  }
  if (genericVariantId === specificVariantId) {
    const warning =
      "applyMtoIngredientOverrides skipped: genericVariantId and specificVariantId are identical";
    console.warn("[katana]", warning);
    return { ...empty, warning };
  }

  const parentLoaded = await getManufacturingOrderTreeNode(parentMoId);
  const parent = parentLoaded?.node ?? null;
  const queue: number[] = [parentMoId];
  const inspected = new Set<number>();
  const patched: MtoIngredientOverridePatch[] = [];
  let genericRowSeen = false;

  const enqueueTrusted = (ids: number[]) => {
    for (const id of ids) {
      if (!inspected.has(id) && Number.isFinite(id) && id > 0) {
        queue.push(id);
      }
    }
  };

  if (parentLoaded) {
    enqueueTrusted(parentLoaded.nestedMoIds);
  }

  let listedSiblings = false;

  while (queue.length > 0) {
    const moId = queue.shift();
    if (moId == null || inspected.has(moId)) {
      continue;
    }
    inspected.add(moId);

    let rows: KatanaMoRecipeRow[];
    try {
      rows = await listManufacturingOrderRecipeRows(moId);
    } catch (error) {
      console.warn("[katana] failed to list MO recipe rows; continuing", {
        manufacturingOrderId: moId,
        error: error instanceof Error ? error.message : error,
      });
      continue;
    }

    const matches = findRecipeRowsByVariantId(rows, genericVariantId);
    if (matches.length > 0) {
      genericRowSeen = true;
    }
    for (const row of matches) {
      try {
        await katanaFetch(`/manufacturing_order_recipe_rows/${row.id}`, {
          method: "PATCH",
          body: { variant_id: specificVariantId },
        });
        patched.push({
          recipeRowId: row.id,
          manufacturingOrderId: row.manufacturing_order_id,
          fromVariantId: genericVariantId,
          toVariantId: specificVariantId,
        });
      } catch (error) {
        console.warn("[katana] PATCH manufacturing_order_recipe_rows failed; skipping row", {
          recipeRowId: row.id,
          manufacturingOrderId: row.manufacturing_order_id,
          error: error instanceof Error ? error.message : error,
        });
      }
    }

    enqueueTrusted(collectChildMoIdsFromRecipeRows(rows));

    if (
      patched.length === 0 &&
      !listedSiblings &&
      parent?.sales_order_id != null &&
      queue.length === 0
    ) {
      listedSiblings = true;
      try {
        const siblings = await listManufacturingOrdersForSalesOrder(parent.sales_order_id);
        enqueueTrusted(
          siblings.filter((candidate) => isMoInParentTree(candidate, parent)).map((row) => row.id),
        );
      } catch (error) {
        console.warn("[katana] failed to list sibling MOs for MTO override", {
          parentMoId,
          salesOrderId: parent.sales_order_id,
          error: error instanceof Error ? error.message : error,
        });
      }
    }
  }

  if (patched.length === 0) {
    const warning = genericRowSeen
      ? `applyMtoIngredientOverrides: genericVariantId=${genericVariantId} found on MO tree ${parentMoId} but PATCH failed; override skipped`
      : `applyMtoIngredientOverrides: no recipe row with genericVariantId=${genericVariantId} ` +
        `on parent MO ${parentMoId} or its subassembly MOs; override skipped`;
    console.warn("[katana]", warning);
    return {
      ...empty,
      skipped: true,
      warning,
      inspectedMoIds: [...inspected],
    };
  }

  return {
    parentMoId,
    genericVariantId,
    specificVariantId,
    patched,
    skipped: false,
    warning: null,
    inspectedMoIds: [...inspected],
  };
}

export async function findKatanaSalesOrderByOrderNo(
  orderNo: string,
): Promise<Record<string, unknown> | null> {
  const needle = orderNo.trim();
  if (!needle) return null;
  const { data } = await katanaFetch<unknown>(
    `/sales_orders?order_no=${encodeURIComponent(needle)}&limit=5`,
  );
  const rows = parseKatanaListPayload(data);
  return rows.find((row) => String(row.order_no ?? "") === needle) ?? null;
}

async function manufacturingOrderHasVariant(
  parentMoId: number,
  variantId: number,
): Promise<boolean> {
  const seen = new Set<number>();
  const queue = [parentMoId];
  while (queue.length > 0) {
    const id = queue.shift();
    if (id == null || seen.has(id)) continue;
    seen.add(id);
    const rows = await listManufacturingOrderRecipeRows(id);
    if (rows.some((row) => row.variant_id === variantId)) return true;
    for (const childId of collectChildMoIdsFromRecipeRows(rows)) {
      queue.push(childId);
    }
  }
  return false;
}

/**
 * Point the MTO recipe at the staff-selected FAB-* variant.
 * Fails when neither the generic placeholder nor that fabric is on the MO.
 */
export async function bindMtoFabric(
  parentMoId: number,
  specificVariantId: number,
  genericVariantId: number,
): Promise<MtoIngredientOverrideResult> {
  const result = await applyMtoIngredientOverrides(parentMoId, {
    genericVariantId,
    specificVariantId,
  });
  if (!result.skipped && result.patched.length > 0) return result;
  if (await manufacturingOrderHasVariant(parentMoId, specificVariantId)) {
    return result;
  }
  throw new KatanaApiError(
    result.warning ??
      `Manufacturing order ${parentMoId} has no fabric recipe row for variant ${specificVariantId}.`,
    { status: 422 },
  );
}

// ---------------------------------------------------------------------------
// Phase B1: strict placeholder bind for WooCommerce MTO trees
// ---------------------------------------------------------------------------

const MO_LISTING_PAGE_SIZE = 50;
const MO_LISTING_MAX_PAGES = 10;

/**
 * Every manufacturing order hanging off a sales order (parents AND create_subassemblies
 * children), paged. Throws on any API error and when the listing is not exhausted within
 * `MO_LISTING_MAX_PAGES` pages: a silently truncated listing would hide an existing MO and
 * cause a duplicate MTO.
 */
export async function listKatanaManufacturingOrderNodesForSalesOrder(
  salesOrderId: number,
): Promise<KatanaMoTreeNode[]> {
  const nodes: KatanaMoTreeNode[] = [];
  for (let page = 1; page <= MO_LISTING_MAX_PAGES; page += 1) {
    const query = new URLSearchParams();
    query.set("sales_order_id", String(salesOrderId));
    // Katana API v1 ignores `sales_order_id` on GET /manufacturing_orders and returns
    // all unlinked shop-floor MOs unless `is_linked_to_sales_order=true` is passed.
    // Filter client-side to `sales_order_id === salesOrderId` so foreign SO MOs are never adopted.
    query.set("is_linked_to_sales_order", "true");
    query.set("limit", String(MO_LISTING_PAGE_SIZE));
    query.set("page", String(page));
    const { data } = await katanaFetch<unknown>(`/manufacturing_orders?${query.toString()}`);
    const records = parseKatanaListPayload(data);
    for (const record of records) {
      const node = parseMoTreeNode(record);
      if (node && node.sales_order_id === salesOrderId) nodes.push(node);
    }
    if (records.length < MO_LISTING_PAGE_SIZE) return nodes;
  }
  throw new KatanaApiError(
    `Sales order ${salesOrderId} has more than ${MO_LISTING_MAX_PAGES * MO_LISTING_PAGE_SIZE} manufacturing orders; the listing cannot be exhausted.`,
    { status: 422 },
  );
}

/**
 * Raw manufacturing-order records linked to a specific Katana sales order.
 * Uses `is_linked_to_sales_order=true` plus client-side `sales_order_id`
 * matching so >500 unlinked shop-floor MOs never trigger a 422 overflow.
 */
export async function listKatanaLinkedMoRecordsForSalesOrder(
  salesOrderId: number,
): Promise<Array<Record<string, unknown>>> {
  const matched: Array<Record<string, unknown>> = [];
  for (let page = 1; page <= MO_LISTING_MAX_PAGES; page += 1) {
    const query = new URLSearchParams();
    query.set("is_linked_to_sales_order", "true");
    query.set("sales_order_id", String(salesOrderId));
    query.set("limit", String(MO_LISTING_PAGE_SIZE));
    query.set("page", String(page));
    const { data } = await katanaFetch<unknown>(`/manufacturing_orders?${query.toString()}`);
    const records = parseKatanaListPayload(data);
    for (const record of records) {
      if (Number(record.sales_order_id) === salesOrderId) {
        matched.push(record);
      }
    }
    if (records.length < MO_LISTING_PAGE_SIZE) return matched;
  }
  throw new KatanaApiError(
    `Sales order ${salesOrderId} has more than ${MO_LISTING_MAX_PAGES * MO_LISTING_PAGE_SIZE} manufacturing orders; the listing cannot be exhausted.`,
    { status: 422 },
  );
}

/**
 * Pick the PARENT manufacturing order for a sales-order row. With `create_subassemblies`,
 * child MOs can carry the same `sales_order_row_id`; a child's order_no is `{parent} / n`, so the
 * root is the matching node that is not nested under another matching node. If order numbers do
 * not disambiguate, the lowest id wins (the parent is created before its children); the strict
 * bind then fails loudly if that guess is wrong.
 */
export function pickRootMoNodeForRow(
  nodes: KatanaMoTreeNode[],
  salesOrderRowId: number,
): number | null {
  const matched = nodes.filter((n) => n.sales_order_row_id === salesOrderRowId);
  if (matched.length === 0) return null;
  const roots = matched.filter(
    (n) =>
      !matched.some(
        (other) =>
          other.id !== n.id &&
          other.order_no !== null &&
          n.order_no !== null &&
          isNestedMoOrderNo(other.order_no, n.order_no),
      ),
  );
  const pool = roots.length > 0 ? roots : matched;
  return Math.min(...pool.map((n) => n.id));
}

async function loadManufacturingOrderTreeNodeStrict(
  manufacturingOrderId: number,
): Promise<{ node: KatanaMoTreeNode; nestedMoIds: number[] }> {
  const { data } = await katanaFetch<unknown>(`/manufacturing_orders/${manufacturingOrderId}`);
  const record = parseKatanaListPayload(data)[0];
  const node = record ? parseMoTreeNode(record) : null;
  if (!node) {
    throw new KatanaApiError(
      `Manufacturing order ${manufacturingOrderId} could not be parsed.`,
      { status: 502, details: data },
    );
  }
  return {
    node,
    nestedMoIds: collectNestedManufacturingOrderIds(data).filter((id) => id !== manufacturingOrderId),
  };
}

export type MtoPlaceholderBindResult = {
  parentMoId: number;
  genericVariantId: number;
  specificVariantId: number;
  patched: MtoIngredientOverridePatch[];
  /** True when nothing needed patching because the specific variant was already on the tree. */
  alreadyBound: boolean;
  inspectedMoIds: number[];
};

/**
 * Replace a generic placeholder recipe row (for example RM-FAB-GENERIC) with the customer's
 * specific variant on a parent MO and every nested sub-assembly MO.
 *
 * Unlike `applyMtoIngredientOverrides` this NEVER swallows an error: any failed read or PATCH
 * throws, and a tree that carries neither the placeholder nor the specific variant throws a 422.
 * Idempotent: a tree that already carries the specific variant and no placeholder is a success.
 */
export async function bindMtoPlaceholderStrict(
  parentMoId: number,
  options: { genericVariantId: number; specificVariantId: number; label: string },
): Promise<MtoPlaceholderBindResult> {
  const { genericVariantId, specificVariantId, label } = options;
  for (const [name, value] of [
    ["parentMoId", parentMoId],
    ["genericVariantId", genericVariantId],
    ["specificVariantId", specificVariantId],
  ] as const) {
    if (!Number.isInteger(value) || value <= 0) {
      throw new KatanaApiError(`bindMtoPlaceholderStrict: invalid ${name}=${value} (${label}).`, {
        status: 422,
      });
    }
  }
  if (genericVariantId === specificVariantId) {
    throw new KatanaApiError(
      `bindMtoPlaceholderStrict: generic and specific variant are identical (${label}).`,
      { status: 422 },
    );
  }

  const parentLoaded = await loadManufacturingOrderTreeNodeStrict(parentMoId);
  const parent = parentLoaded.node;
  const queue: number[] = [parentMoId];
  const inspected = new Set<number>();
  const patched: MtoIngredientOverridePatch[] = [];
  let alreadyBound = false;
  let listedSiblings = false;

  const enqueue = (ids: number[]) => {
    for (const id of ids) {
      if (Number.isInteger(id) && id > 0 && !inspected.has(id) && !queue.includes(id)) {
        queue.push(id);
      }
    }
  };
  enqueue(parentLoaded.nestedMoIds);

  for (;;) {
    while (queue.length > 0) {
      const moId = queue.shift();
      if (moId === undefined || inspected.has(moId)) continue;
      inspected.add(moId);

      const rows = await listManufacturingOrderRecipeRows(moId);
      for (const row of findRecipeRowsByVariantId(rows, genericVariantId)) {
        await katanaFetch(`/manufacturing_order_recipe_rows/${row.id}`, {
          method: "PATCH",
          body: { variant_id: specificVariantId },
        });
        patched.push({
          recipeRowId: row.id,
          manufacturingOrderId: row.manufacturing_order_id,
          fromVariantId: genericVariantId,
          toVariantId: specificVariantId,
        });
      }
      if (rows.some((row) => row.variant_id === specificVariantId)) alreadyBound = true;
      enqueue(collectChildMoIdsFromRecipeRows(rows));
    }

    if (patched.length > 0 || alreadyBound || listedSiblings || parent.sales_order_id === null) {
      break;
    }
    // Nothing found on the known tree: look for sub-assembly MOs that Katana did not link on
    // the recipe rows (children are named `{parent} / n`).
    listedSiblings = true;
    const siblings = await listKatanaManufacturingOrderNodesForSalesOrder(parent.sales_order_id);
    enqueue(siblings.filter((c) => isMoInParentTree(c, parent)).map((c) => c.id));
    if (queue.length === 0) break;
  }

  if (patched.length === 0 && !alreadyBound) {
    throw new KatanaApiError(
      `Manufacturing order tree ${parentMoId} has neither placeholder variant ${genericVariantId} nor ` +
        `${label} variant ${specificVariantId} (inspected MOs: ${[...inspected].join(", ")}).`,
      { status: 422 },
    );
  }

  return {
    parentMoId,
    genericVariantId,
    specificVariantId,
    patched,
    alreadyBound: patched.length === 0 && alreadyBound,
    inspectedMoIds: [...inspected],
  };
}
