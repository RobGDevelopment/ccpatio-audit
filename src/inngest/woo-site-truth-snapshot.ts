/**
 * Daily read-only WooCommerce storefront truth snapshot for the catalog review queue.
 *
 * Cron `30 12 * * *` UTC (05:30 MST), concurrency 1, gated behind
 * `WOO_SITE_TRUTH_SNAPSHOT_MODE=off|log|live` (default `off`). Issues bounded GETs
 * (max 200 published parents + variations for variable parents, 400ms spacing, 8s timeout)
 * and persists one append-only `portal_audit_log` row per live run.
 *
 * Every item is tagged with its Woo identity (`woo_id`, `parent_id`, `is_variation`) so the review
 * queue can measure SEO coverage per product page and raise at most one card per Woo parent. A
 * variation has no product page of its own: the Rank Math description shown for it is the parent's,
 * so a variation without its own description inherits the parent's from the parent record already
 * fetched (no extra request).
 */
import { inngest } from "@/inngest/client";
import { writePortalAuditEntry } from "@/server/ecommerce/portal-audit-log";
import {
  resolveWooRestConfig,
  WooRestError,
  type WooRestConfig,
} from "@/server/woocommerce/woo-rest-client";

export const WOO_SITE_TRUTH_SNAPSHOT_CRON = "30 12 * * *";
export const WOO_SITE_TRUTH_SNAPSHOT_ACTION_TYPE = "woo_site_truth_snapshot";
export const WOO_SITE_TRUTH_SNAPSHOT_ENTITY_TYPE = "woo_site_truth";
export const WOO_SITE_TRUTH_MAX_PARENTS = 200;
const WOO_SITE_TRUTH_PER_PAGE = 50;
const WOO_SITE_TRUTH_MAX_VARIATION_PAGES = 10;
export const WOO_SITE_TRUTH_REQUEST_DELAY_MS = 400;
const WOO_SITE_TRUTH_TIMEOUT_MS = 8000;

export type WooSiteTruthSnapshotMode = "off" | "log" | "live";

export type WooSiteTruthItem = {
  sku: string;
  regular_price: string | null;
  rank_math_description: string | null;
  /** Woo product id (parents) or variation id (variations); null when Woo sent no usable id. */
  woo_id: number | null;
  /** Woo parent product id for a variation; null for a parent product. */
  parent_id: number | null;
  is_variation: boolean;
};

type SnapshotItemIdentity =
  | { isVariation: false }
  | { isVariation: true; parentId: number; parentDescription: string | null };

export type WooSiteTruthSnapshotRunResult = {
  ok: true;
  mode: WooSiteTruthSnapshotMode;
  generatedAt: string | null;
  fetchedParents: number;
  fetchedVariations: number;
  itemCount: number;
  requestCount: number;
  persisted: boolean;
  auditId: string | null;
};

export type WooSiteTruthSnapshotDeps = {
  env?: Record<string, string | undefined>;
  config?: WooRestConfig | null;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  writeAudit?: typeof writePortalAuditEntry;
};

export function resolveWooSiteTruthSnapshotMode(
  env: Record<string, string | undefined> = process.env,
): WooSiteTruthSnapshotMode {
  const raw = env.WOO_SITE_TRUTH_SNAPSHOT_MODE?.trim().toLowerCase();
  if (raw === "live") return "live";
  if (raw === "log") return "log";
  return "off";
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function normalizePriceString(rawRegular: unknown, rawPrice: unknown): string | null {
  for (const candidate of [rawRegular, rawPrice]) {
    if (typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0) {
      return String(candidate);
    }
    if (typeof candidate === "string") {
      const trimmed = candidate.trim();
      if (trimmed) return trimmed;
    }
  }
  return null;
}

function extractRankMathDescription(metaData: unknown): string | null {
  if (!Array.isArray(metaData)) return null;
  for (const entry of metaData) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as { key?: unknown; value?: unknown };
    if (rec.key === "rank_math_description" && typeof rec.value === "string") {
      const trimmed = rec.value.trim();
      if (trimmed) return trimmed;
    }
  }
  return null;
}

function positiveIntegerOrNull(raw: unknown): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function toSnapshotItem(
  record: Record<string, unknown>,
  identity: SnapshotItemIdentity,
): WooSiteTruthItem | null {
  const sku = typeof record.sku === "string" ? record.sku.trim() : "";
  if (!sku) return null;
  const ownDescription = extractRankMathDescription(record.meta_data);
  return {
    sku,
    regular_price: normalizePriceString(record.regular_price, record.price),
    rank_math_description: identity.isVariation
      ? ownDescription ?? identity.parentDescription
      : ownDescription,
    woo_id: positiveIntegerOrNull(record.id),
    parent_id: identity.isVariation ? identity.parentId : null,
    is_variation: identity.isVariation,
  };
}

function asRecords(body: unknown): Array<Record<string, unknown>> {
  return (Array.isArray(body) ? body : []).filter(
    (entry): entry is Record<string, unknown> => entry !== null && typeof entry === "object",
  );
}

async function wooReadOnlyGet(
  config: WooRestConfig,
  pathAndQuery: string,
  fetchImpl: typeof fetch,
): Promise<Array<Record<string, unknown>>> {
  const auth =
    "Basic " + Buffer.from(`${config.consumerKey}:${config.consumerSecret}`).toString("base64");
  const response = await fetchImpl(`${config.baseUrl}/wp-json/wc/v3${pathAndQuery}`, {
    method: "GET",
    headers: {
      Authorization: auth,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(WOO_SITE_TRUTH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new WooRestError(
      `WooCommerce GET ${pathAndQuery.split("?")[0]} HTTP ${response.status}`,
      response.status,
    );
  }
  return asRecords(await response.json());
}

function mergeSnapshotItem(
  bySku: Map<string, WooSiteTruthItem>,
  candidate: WooSiteTruthItem | null,
): void {
  if (!candidate) return;
  const key = candidate.sku.toUpperCase();
  const prev = bySku.get(key);
  if (!prev) {
    bySku.set(key, candidate);
    return;
  }
  // Woo answers a variation without its own SKU with the parent's SKU; the first record seen
  // (the parent) keeps its identity tags.
  bySku.set(key, {
    ...prev,
    regular_price: prev.regular_price ?? candidate.regular_price,
    rank_math_description: prev.rank_math_description ?? candidate.rank_math_description,
  });
}

export async function runWooSiteTruthSnapshot(
  deps: WooSiteTruthSnapshotDeps = {},
): Promise<WooSiteTruthSnapshotRunResult> {
  const env = deps.env ?? process.env;
  const mode = resolveWooSiteTruthSnapshotMode(env);
  if (mode === "off") {
    return {
      ok: true,
      mode,
      generatedAt: null,
      fetchedParents: 0,
      fetchedVariations: 0,
      itemCount: 0,
      requestCount: 0,
      persisted: false,
      auditId: null,
    };
  }

  const config =
    deps.config === undefined ? await resolveWooRestConfig(env) : deps.config;
  if (!config) {
    throw new WooRestError("WooCommerce REST credentials are not configured.", 0);
  }

  const fetchImpl = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? (() => new Date());
  const writeAudit = deps.writeAudit ?? writePortalAuditEntry;

  const parents: Array<Record<string, unknown>> = [];
  let requestCount = 0;
  const maxPages = Math.ceil(WOO_SITE_TRUTH_MAX_PARENTS / WOO_SITE_TRUTH_PER_PAGE);

  const throttledGet = async (pathAndQuery: string) => {
    if (requestCount > 0) {
      await sleep(WOO_SITE_TRUTH_REQUEST_DELAY_MS);
    }
    requestCount += 1;
    return wooReadOnlyGet(config, pathAndQuery, fetchImpl);
  };

  for (let page = 1; page <= maxPages; page += 1) {
    const query = new URLSearchParams({
      per_page: String(WOO_SITE_TRUTH_PER_PAGE),
      page: String(page),
      status: "publish",
      _fields: "id,sku,regular_price,price,meta_data,type",
    });
    const batch = await throttledGet(`/products?${query.toString()}`);
    if (batch.length === 0) break;
    const remaining = WOO_SITE_TRUTH_MAX_PARENTS - parents.length;
    parents.push(...batch.slice(0, remaining));
    if (parents.length >= WOO_SITE_TRUTH_MAX_PARENTS || batch.length < WOO_SITE_TRUTH_PER_PAGE) {
      break;
    }
  }

  const bySku = new Map<string, WooSiteTruthItem>();
  let fetchedVariations = 0;

  for (const parent of parents) {
    mergeSnapshotItem(bySku, toSnapshotItem(parent, { isVariation: false }));
    const parentType = typeof parent.type === "string" ? parent.type.trim().toLowerCase() : "";
    const parentId = positiveIntegerOrNull(parent.id);
    if (parentType !== "variable" || parentId === null) {
      continue;
    }
    const parentDescription = extractRankMathDescription(parent.meta_data);
    for (let varPage = 1; varPage <= WOO_SITE_TRUTH_MAX_VARIATION_PAGES; varPage += 1) {
      const varQuery = new URLSearchParams({
        per_page: String(WOO_SITE_TRUTH_PER_PAGE),
        page: String(varPage),
        _fields: "id,sku,regular_price,price,meta_data",
      });
      const variations = await throttledGet(
        `/products/${encodeURIComponent(String(parentId))}/variations?${varQuery.toString()}`,
      );
      if (variations.length === 0) break;
      fetchedVariations += variations.length;
      for (const variation of variations) {
        mergeSnapshotItem(
          bySku,
          toSnapshotItem(variation, { isVariation: true, parentId, parentDescription }),
        );
      }
      if (variations.length < WOO_SITE_TRUTH_PER_PAGE) break;
    }
  }

  const generatedAt = now().toISOString();
  const items = [...bySku.values()];

  let persisted = false;
  let auditId: string | null = null;
  if (mode === "live") {
    const row = await writeAudit({
      actor: { email: null, label: "System" },
      actionType: WOO_SITE_TRUTH_SNAPSHOT_ACTION_TYPE,
      entityType: WOO_SITE_TRUTH_SNAPSHOT_ENTITY_TYPE,
      summary: `WooCommerce site truth snapshot (${items.length} items from ${parents.length} parents)`,
      beforeState: {},
      afterState: { generatedAt, items },
      undoable: false,
    });
    persisted = true;
    auditId = row.id;
  }

  return {
    ok: true,
    mode,
    generatedAt,
    fetchedParents: parents.length,
    fetchedVariations,
    itemCount: items.length,
    requestCount,
    persisted,
    auditId,
  };
}

export const wooSiteTruthSnapshot = inngest.createFunction(
  {
    id: "woo-site-truth-snapshot",
    name: "WooCommerce · Daily read-only site truth snapshot",
    triggers: [{ cron: WOO_SITE_TRUTH_SNAPSHOT_CRON }],
    singleton: { mode: "skip" },
    concurrency: { limit: 1, key: '"woo-site-truth-snapshot"' },
    priority: { run: "-50" },
    retries: 2,
  },
  async ({ step }) => step.run("snapshot-woo-site-truth", () => runWooSiteTruthSnapshot()),
);
