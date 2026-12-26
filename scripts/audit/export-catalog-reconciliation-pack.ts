/**
 * Read-only Catalog Reconciliation Pack Exporter (§5.1.3 Sections A-I).
 *
 * Outputs CSV worklists to `_local_ops/qa/reconciliation/<yyyy-mm-dd>/` containing
 * SKUs, Woo IDs, prices, states, and empty `decision` / `note` columns (zero emails,
 * phones, or secrets). Runs inside a single `BEGIN READ ONLY` transaction with an
 * asserted `transaction_read_only = on` check (exits 2 otherwise).
 *
 * Usage:
 *   npx dotenv -e .env.local -- npx tsx scripts/audit/export-catalog-reconciliation-pack.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import {
  loadReviewQueue,
  type HubReviewRow,
  type LoadedReviewQueue,
} from "../../src/server/ecommerce/catalog-review-queue";
import {
  blockedSkusFromQueue,
  buildPublicCatalogView,
  type PublicCatalogRow,
} from "../../src/server/seo/public-catalog-feeds";

const ALLOWED_HOSTS = new Set<string>();
const realFetch = globalThis.fetch;
function installFetchGuard(): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const isReq = typeof input === "object" && input !== null && "url" in input;
    const rawUrl = isReq ? (input as Request).url : String(input);
    const url = new URL(rawUrl);
    const method = (init?.method ?? (isReq ? (input as Request).method : "GET")).toUpperCase();
    if (method !== "GET") {
      throw new Error(`AUDIT GUARD: ${method} refused`);
    }
    if (!ALLOWED_HOSTS.has(url.hostname)) {
      throw new Error(`AUDIT GUARD: host ${url.hostname} refused`);
    }
    void realFetch;
    throw new Error(`AUDIT GUARD: outbound HTTP disabled (${url.hostname})`);
  }) as typeof fetch;
}

const writeLine = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

async function selfTestFetchGuard(): Promise<void> {
  const refuse = async (name: string, fn: () => Promise<unknown>): Promise<void> => {
    try {
      await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/AUDIT GUARD/.test(msg)) return;
      throw err;
    }
    throw new Error(`GUARD FAILED: ${name} was allowed`);
  };
  await refuse("POST refused", () =>
    fetch("https://example.com/", { method: "POST", signal: AbortSignal.timeout(8000) }),
  );
  await refuse("GET unknown host refused", () =>
    fetch("https://example.com/", { method: "GET", signal: AbortSignal.timeout(8000) }),
  );
}

class ReadOnlyGuardError extends Error {}

function phoenixDateString(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Phoenix",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function csvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(raw)) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

function toCsv(headers: readonly string[], rows: ReadonlyArray<ReadonlyArray<unknown>>): string {
  const lines = [headers.map(csvCell).join(",")];
  for (const row of rows) {
    lines.push(row.map(csvCell).join(","));
  }
  return `${lines.join("\n")}\n`;
}

type SqlTx = postgres.TransactionSql;

const SECTION_C_WOO_IDS = ["27754", "27767", "27927", "28202", "28262", "28288", "29163"];
const SECTION_F_WOO_IDS = ["30749", "28227", "27945"];

export type SectionHSelection = {
  feedItemsTotal: number;
  missingShippingRows: Array<
    [
      string,
      string,
      string,
      string,
      boolean,
      number | string,
      number | string,
      number | string,
      number | string,
      boolean,
      string,
      string,
    ]
  >;
};

/**
 * Selects Section H feed rows missing crated shipping dims, matching production
 * `loadPublicCatalog` fail-closed semantics when `blockedSkusFromQueue` returns `null`.
 */
export function selectSectionHMissingShippingRows(
  publicRows: PublicCatalogRow[],
  loadedQueue: LoadedReviewQueue,
): SectionHSelection {
  const blockedSkus = blockedSkusFromQueue(loadedQueue);
  if (blockedSkus === null) {
    throw new Error(
      "Section H aborted: blockedSkusFromQueue returned null (review queue unreadable; production feed publishes 0 items).",
    );
  }
  const catalogView = buildPublicCatalogView(publicRows, blockedSkus);
  const publicRowByFeedSku = new Map<string, PublicCatalogRow>();
  for (const r of publicRows) {
    const key = (r.wooSku?.trim() || r.globalSku).trim().toUpperCase();
    if (!publicRowByFeedSku.has(key)) publicRowByFeedSku.set(key, r);
  }
  const missingShippingItems = catalogView.items.filter(
    (item) => item.crated == null || item.crated.weightLb == null,
  );
  return {
    feedItemsTotal: catalogView.items.length,
    missingShippingRows: missingShippingItems.map((item) => {
      const r = publicRowByFeedSku.get(item.sku.toUpperCase());
      return [
        r?.globalSku ?? item.sku,
        r?.wooSku ?? item.sku,
        r?.wooProductId ?? (item.wooProductId !== null ? String(item.wooProductId) : ""),
        r?.productName ?? item.title,
        r?.freightAutoDerived ?? false,
        r?.shipLengthIn ?? "",
        r?.shipWidthIn ?? "",
        r?.shipHeightIn ?? "",
        r?.shipWeightLb ?? "",
        false,
        "",
        "",
      ];
    }),
  };
}

async function runExport(tx: SqlTx, outDir: string): Promise<Record<string, number>> {
  const roRows = (await tx.unsafe("show transaction_read_only")) as Array<{
    transaction_read_only?: string;
  }>;
  if (roRows[0]?.transaction_read_only !== "on") {
    throw new ReadOnlyGuardError(
      `Expected transaction_read_only = on, got ${String(roRows[0]?.transaction_read_only ?? "unset")}`,
    );
  }

  const counts: Record<string, number> = {};

  // Section A: #27862 naming (FIN-OCN-SID-TAB-36X36 / -36X17)
  const rowsA = (await tx`
    select
      sm.global_sku,
      el.woo_sku,
      sm.woo_product_id,
      el.product_name,
      el.aluminum_msrp,
      el.launch_phase,
      el.mia_approval_status
    from sku_mappings sm
    left join ecommerce_listings el on el.global_sku = sm.global_sku
    where sm.woo_product_id = '27862'
       or sm.global_sku like 'FIN-OCN-SID-TAB-36X%'
       or el.woo_sku like '%36X%'
    order by sm.global_sku
    limit 200
  `) as Array<Record<string, unknown>>;
  writeFileSync(
    join(outDir, "section-a-27862-naming.csv"),
    toCsv(
      [
        "global_sku",
        "woo_sku",
        "woo_product_id",
        "product_name",
        "aluminum_msrp",
        "launch_phase",
        "mia_approval_status",
        "decision",
        "note",
      ],
      rowsA.map((r) => [
        r.global_sku,
        r.woo_sku,
        r.woo_product_id,
        r.product_name,
        r.aluminum_msrp,
        r.launch_phase,
        r.mia_approval_status,
        "",
        "",
      ]),
    ),
    "utf8",
  );
  counts.sectionA = rowsA.length;

  // Section B: Missing Hub prices (#28337, #28305 and active phase_1 missing prices)
  const rowsB = (await tx`
    select
      el.global_sku,
      el.woo_sku,
      sm.woo_product_id,
      el.product_name,
      el.aluminum_msrp,
      el.steel_msrp,
      fgc.msrp as fgc_msrp,
      el.launch_phase
    from ecommerce_listings el
    left join sku_mappings sm on sm.global_sku = el.global_sku
    left join finished_goods_catalog fgc on fgc.global_sku = el.global_sku
    where el.archived_at is null
      and (
        sm.woo_product_id = any(${["28337", "28305"]})
        or (
          el.launch_phase = 'phase_1'
          and el.is_active = true
          and el.aluminum_msrp is null
          and el.steel_msrp is null
          and nullif(trim(coalesce(fgc.msrp, '')), '') is null
        )
      )
    order by sm.woo_product_id nulls last, el.global_sku
    limit 500
  `) as Array<Record<string, unknown>>;
  writeFileSync(
    join(outDir, "section-b-missing-prices.csv"),
    toCsv(
      [
        "global_sku",
        "woo_sku",
        "woo_product_id",
        "product_name",
        "aluminum_msrp",
        "steel_msrp",
        "fgc_msrp",
        "launch_phase",
        "decision",
        "note",
      ],
      rowsB.map((r) => [
        r.global_sku,
        r.woo_sku,
        r.woo_product_id,
        r.product_name,
        r.aluminum_msrp,
        r.steel_msrp,
        r.fgc_msrp,
        r.launch_phase,
        "",
        "",
      ]),
    ),
    "utf8",
  );
  counts.sectionB = rowsB.length;

  // Section C: 7 divergent later products
  const rowsC = (await tx`
    select
      el.global_sku,
      el.woo_sku,
      sm.woo_product_id,
      el.product_name,
      el.launch_phase,
      el.aluminum_msrp,
      el.mia_approval_status,
      el.is_active,
      cs.status as sync_status
    from sku_mappings sm
    left join ecommerce_listings el on el.global_sku = sm.global_sku
    left join channel_sync cs on cs.global_sku = sm.global_sku and cs.channel = 'woocommerce'
    where sm.woo_product_id = any(${SECTION_C_WOO_IDS})
    order by sm.woo_product_id, el.global_sku
    limit 500
  `) as Array<Record<string, unknown>>;
  writeFileSync(
    join(outDir, "section-c-divergent-later.csv"),
    toCsv(
      [
        "global_sku",
        "woo_sku",
        "woo_product_id",
        "product_name",
        "launch_phase",
        "aluminum_msrp",
        "mia_approval_status",
        "is_active",
        "sync_status",
        "decision",
        "note",
      ],
      rowsC.map((r) => [
        r.global_sku,
        r.woo_sku,
        r.woo_product_id,
        r.product_name,
        r.launch_phase,
        r.aluminum_msrp,
        r.mia_approval_status,
        r.is_active,
        r.sync_status,
        "",
        "",
      ]),
    ),
    "utf8",
  );
  counts.sectionC = rowsC.length;

  // Section D: channel_sync woocommerce failures (no free-text error column; zero PII)
  const rowsD = (await tx`
    select
      cs.global_sku,
      el.woo_sku,
      sm.woo_product_id,
      el.product_name,
      el.aluminum_msrp,
      el.launch_phase,
      cs.status,
      cs.updated_at
    from channel_sync cs
    left join sku_mappings sm on sm.global_sku = cs.global_sku
    left join ecommerce_listings el on el.global_sku = cs.global_sku
    where cs.channel = 'woocommerce'
      and cs.status = 'failed'
    order by cs.updated_at desc, cs.global_sku
    limit 500
  `) as Array<Record<string, unknown>>;
  writeFileSync(
    join(outDir, "section-d-channel-sync-failures.csv"),
    toCsv(
      [
        "global_sku",
        "woo_sku",
        "woo_product_id",
        "product_name",
        "aluminum_msrp",
        "launch_phase",
        "status",
        "updated_at",
        "decision",
        "note",
      ],
      rowsD.map((r) => [
        r.global_sku,
        r.woo_sku,
        r.woo_product_id,
        r.product_name,
        r.aluminum_msrp,
        r.launch_phase,
        r.status,
        r.updated_at instanceof Date ? r.updated_at.toISOString() : r.updated_at,
        "",
        "",
      ]),
    ),
    "utf8",
  );
  counts.sectionD = rowsD.length;

  // Section E: #28199 (schema.ts has sku_mappings.woo_product_id; also check attributes/url/slug/SKU)
  const rowsE = (await tx`
    select
      coalesce(sm.global_sku, el.global_sku) as global_sku,
      el.woo_sku,
      sm.woo_product_id,
      sm.attributes->>'woo_variation_id' as woo_variation_id,
      el.product_name,
      el.slug,
      el.aluminum_msrp,
      el.launch_phase,
      el.mia_approval_status,
      el.is_active,
      (el.archived_at is not null) as is_archived,
      cs.status as sync_status
    from ecommerce_listings el
    full outer join sku_mappings sm on sm.global_sku = el.global_sku
    left join channel_sync cs
      on cs.global_sku = coalesce(sm.global_sku, el.global_sku)
     and cs.channel = 'woocommerce'
    where sm.woo_product_id = '28199'
       or sm.attributes->>'woo_variation_id' = '28199'
       or el.product_url ilike '%28199%'
       or coalesce(sm.global_sku, el.global_sku) = 'FIN-TAY-DIN-CHA-24X23'
       or el.slug ilike '%taylor-chair%'
    order by coalesce(sm.global_sku, el.global_sku)
    limit 100
  `) as Array<Record<string, unknown>>;
  writeFileSync(
    join(outDir, "section-e-28199.csv"),
    toCsv(
      [
        "global_sku",
        "woo_sku",
        "woo_product_id",
        "woo_variation_id",
        "product_name",
        "slug",
        "aluminum_msrp",
        "launch_phase",
        "mia_approval_status",
        "is_active",
        "is_archived",
        "sync_status",
        "decision",
        "note",
      ],
      rowsE.map((r) => [
        r.global_sku,
        r.woo_sku,
        r.woo_product_id,
        r.woo_variation_id,
        r.product_name,
        r.slug,
        r.aluminum_msrp,
        r.launch_phase,
        r.mia_approval_status,
        r.is_active,
        r.is_archived,
        r.sync_status,
        "",
        "",
      ]),
    ),
    "utf8",
  );
  counts.sectionE = rowsE.length;

  // Section F: #30749, #28227, #27945 plus orphan mappings
  const rowsF = (await tx`
    select
      sm.global_sku,
      el.woo_sku,
      sm.woo_product_id,
      el.product_name,
      el.launch_phase,
      el.mia_approval_status,
      el.is_active,
      (el.id is not null) as listing_present
    from sku_mappings sm
    left join ecommerce_listings el on el.global_sku = sm.global_sku
    where sm.woo_product_id = any(${SECTION_F_WOO_IDS})
       or (el.id is null and sm.woo_product_id is not null)
    order by sm.woo_product_id nulls last, sm.global_sku
    limit 500
  `) as Array<Record<string, unknown>>;
  writeFileSync(
    join(outDir, "section-f-orphans-and-30749-28227-27945.csv"),
    toCsv(
      [
        "global_sku",
        "woo_sku",
        "woo_product_id",
        "product_name",
        "launch_phase",
        "mia_approval_status",
        "is_active",
        "listing_present",
        "decision",
        "note",
      ],
      rowsF.map((r) => [
        r.global_sku,
        r.woo_sku,
        r.woo_product_id,
        r.product_name,
        r.launch_phase,
        r.mia_approval_status,
        r.is_active,
        r.listing_present,
        "",
        "",
      ]),
    ),
    "utf8",
  );
  counts.sectionF = rowsF.length;

  // Section G: FIN-BRV-SWG-72X12 photo
  const rowsG = (await tx`
    select
      el.global_sku,
      el.woo_sku,
      sm.woo_product_id,
      el.product_name,
      fgc.image_url as fgc_image_url,
      jsonb_array_length(coalesce(el.gallery_image_urls, '[]'::jsonb)) as gallery_count,
      el.launch_phase,
      el.mia_approval_status
    from ecommerce_listings el
    left join sku_mappings sm on sm.global_sku = el.global_sku
    left join finished_goods_catalog fgc on fgc.global_sku = el.global_sku
    where el.global_sku = 'FIN-BRV-SWG-72X12'
    limit 20
  `) as Array<Record<string, unknown>>;
  writeFileSync(
    join(outDir, "section-g-fin-brv-swg-72x12-photo.csv"),
    toCsv(
      [
        "global_sku",
        "woo_sku",
        "woo_product_id",
        "product_name",
        "fgc_image_url",
        "gallery_count",
        "launch_phase",
        "mia_approval_status",
        "decision",
        "note",
      ],
      rowsG.map((r) => [
        r.global_sku,
        r.woo_sku,
        r.woo_product_id,
        r.product_name,
        r.fgc_image_url,
        r.gallery_count,
        r.launch_phase,
        r.mia_approval_status,
        "",
        "",
      ]),
    ),
    "utf8",
  );
  counts.sectionG = rowsG.length;

  // Section H: Public catalog feed items (exact buildPublicCatalogView cohort) missing crated shipping_* dims
  const publicRows = (await tx`
    select
      el.global_sku as "globalSku",
      el.woo_sku as "wooSku",
      el.product_name as "productName",
      el.storefront_display_title as "storefrontDisplayTitle",
      el.slug as "slug",
      el.product_url as "productUrl",
      el.collection_label as "collectionLabel",
      el.aluminum_msrp as "aluminumMsrp",
      el.launch_phase as "launchPhase",
      el.marketing_description as "marketingDescription",
      el.seo_description as "seoDescription",
      el.gallery_image_urls as "galleryImageUrls",
      el.storefront_faqs_json as "faqs",
      el.product_video_url as "videoUrl",
      el.is_active as "isActive",
      el.archived_at as "archivedAt",
      sm.woo_product_id as "wooProductId",
      sm.product_origin as "productOrigin",
      el.mia_approval_status as "miaApprovalStatus",
      el.model_3d_glb_url as "model3dGlbUrl",
      cs.status as "wooSyncStatus",
      cs.updated_at as "wooSyncedAt",
      tps.vendor_name as "vendorName",
      fgc.image_url as "fgcImageUrl",
      fgc.length as "legacyLength",
      fgc.depth as "legacyDepth",
      fgc.height as "legacyHeight",
      fgc.weight as "legacyWeight",
      fgc.overall_width_in as "overallWidthIn",
      fgc.overall_depth_in as "overallDepthIn",
      fgc.overall_height_in as "overallHeightIn",
      fgc.diameter_in as "diameterIn",
      fgc.net_weight_lbs as "netWeightLbs",
      csp.length_in as "shipLengthIn",
      csp.width_in as "shipWidthIn",
      csp.height_in as "shipHeightIn",
      csp.weight_lb as "shipWeightLb",
      csp.freight_auto_derived as "freightAutoDerived"
    from ecommerce_listings el
    left join sku_mappings sm on sm.global_sku = el.global_sku
    left join channel_sync cs on cs.global_sku = el.global_sku and cs.channel = 'woocommerce'
    left join third_party_sources tps on tps.global_sku = el.global_sku
    left join finished_goods_catalog fgc on fgc.global_sku = el.global_sku
    left join catalog_ship_profiles csp on csp.global_sku = el.global_sku
    where el.archived_at is null
      and el.is_active = true
    order by el.product_name, el.global_sku
    limit 3000
  `) as PublicCatalogRow[];

  const hubReviewRowsRaw = (await tx`
    select
      el.id as "listingId",
      el.global_sku as "globalSku",
      el.woo_sku as "wooSku",
      el.product_name as "productName",
      el.storefront_display_title as "storefrontDisplayTitle",
      el.slug as "slug",
      el.collection_label as "collectionLabel",
      el.drawing_section as "drawingSection",
      el.product_archetype as "productArchetype",
      el.marketing_description as "marketingDescription",
      el.seo_description as "seoDescription",
      el.aluminum_msrp as "aluminumMsrp",
      el.is_active as "isActive",
      el.operator_locked_fields as "operatorLockedFields",
      fgc.overall_width_in as "overallWidthIn",
      fgc.overall_depth_in as "overallDepthIn",
      fgc.overall_height_in as "overallHeightIn",
      fgc.diameter_in as "diameterIn",
      fgc.length as "legacyLength",
      fgc.depth as "legacyDepth",
      fgc.height as "legacyHeight",
      csp.length_in as "shipLengthIn",
      csp.width_in as "shipWidthIn",
      csp.height_in as "shipHeightIn",
      csp.freight_auto_derived as "freightAutoDerived"
    from ecommerce_listings el
    left join finished_goods_catalog fgc on fgc.global_sku = el.global_sku
    left join catalog_ship_profiles csp on csp.global_sku = el.global_sku
    where el.archived_at is null
    order by el.product_name, el.global_sku
    limit 3000
  `) as Array<Omit<HubReviewRow, "operatorLockedFields"> & { operatorLockedFields: unknown }>;
  const hubReviewRows: HubReviewRow[] = hubReviewRowsRaw.map((r) => ({
    ...r,
    operatorLockedFields: Array.isArray(r.operatorLockedFields) ? r.operatorLockedFields.map(String) : [],
  }));

  const decidedRows = (await tx`
    select after_state -> 'review_card' as card
    from portal_audit_log
    where action_type = 'catalog_review_decision'
      and reverted_at is null
    order by created_at desc
    limit 5000
  `) as Array<{ card: unknown }>;
  const decidedKeys = new Set<string>();
  for (const row of decidedRows) {
    const card = row.card as { cardId?: unknown; casToken?: unknown } | null;
    if (card && typeof card.cardId === "string" && typeof card.casToken === "string") {
      decidedKeys.add(`${card.cardId}|${card.casToken}`);
    }
  }

  const loadedQueue = await loadReviewQueue({
    loadHubRows: async () => hubReviewRows,
    loadDecided: async () => decidedKeys,
  });
  const sectionH = selectSectionHMissingShippingRows(publicRows, loadedQueue);

  writeFileSync(
    join(outDir, "section-h-feed-missing-shipping.csv"),
    toCsv(
      [
        "global_sku",
        "woo_sku",
        "woo_product_id",
        "product_name",
        "freight_auto_derived",
        "ship_length_in",
        "ship_width_in",
        "ship_height_in",
        "ship_weight_lb",
        "has_shipping_dims",
        "decision",
        "note",
      ],
      sectionH.missingShippingRows,
    ),
    "utf8",
  );
  counts.feedItemsTotal = sectionH.feedItemsTotal;
  counts.sectionH = sectionH.missingShippingRows.length;

  // Section I: FAQ template for the top 20 parents
  const rowsIRaw = (await tx`
    select
      sm.woo_product_id,
      el.collection_label,
      coalesce(nullif(trim(el.storefront_display_title), ''), el.product_name) as product_name,
      jsonb_array_length(coalesce(el.storefront_faqs_json, '[]'::jsonb)) as existing_faq_count,
      el.sheet_order
    from ecommerce_listings el
    inner join sku_mappings sm on sm.global_sku = el.global_sku
    where el.archived_at is null
      and el.is_active = true
      and el.launch_phase = 'phase_1'
      and sm.woo_product_id is not null
    order by el.sheet_order asc, sm.woo_product_id asc
    limit 200
  `) as Array<Record<string, unknown>>;

  const seenParents = new Set<string>();
  const top20Parents: Array<Record<string, unknown>> = [];
  for (const r of rowsIRaw) {
    const pid = String(r.woo_product_id ?? "").trim();
    if (!pid || seenParents.has(pid)) continue;
    seenParents.add(pid);
    top20Parents.push(r);
    if (top20Parents.length >= 20) break;
  }

  writeFileSync(
    join(outDir, "section-i-top20-parents-faq-template.csv"),
    toCsv(
      [
        "woo_product_id",
        "collection_label",
        "product_name",
        "existing_faq_count",
        "question_1",
        "answer_1",
        "question_2",
        "answer_2",
        "question_3",
        "answer_3",
        "decision",
        "note",
      ],
      top20Parents.map((r) => [
        r.woo_product_id,
        r.collection_label,
        r.product_name,
        r.existing_faq_count,
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
      ]),
    ),
    "utf8",
  );
  counts.sectionI = top20Parents.length;

  const generatedAt = new Date().toISOString();
  writeFileSync(
    join(outDir, "reconciliation-summary.json"),
    JSON.stringify({ generatedAt, counts }, null, 2) + "\n",
    "utf8",
  );

  const readmeLines = [
    "# Catalog Reconciliation Pack",
    "",
    `Generated: \`${generatedAt}\` (read-only \`BEGIN READ ONLY\` snapshot; zero PII, zero free-text errors).`,
    "",
    "## Sections (A–I)",
    "",
    "| Section | File | Rows | Scope & Operator Instructions |",
    "| :--- | :--- | ---: | :--- |",
    `| A | \`section-a-27862-naming.csv\` | ${counts.sectionA} | #27862 / \`FIN-OCN-SID-TAB-36X*\` naming alignment. Fill \`decision\` and \`note\`. |`,
    `| B | \`section-b-missing-prices.csv\` | ${counts.sectionB} | #28337, #28305, and active \`phase_1\` SKUs missing Hub prices. Fill \`decision\` and \`note\`. |`,
    `| C | \`section-c-divergent-later.csv\` | ${counts.sectionC} | 7 divergent \`later\` products (#27754, #27767, #27927, #28202, #28262, #28288, #29163). Fill \`decision\` and \`note\`. |`,
    `| D | \`section-d-channel-sync-failures.csv\` | ${counts.sectionD} | Failed \`woocommerce\` rows in \`channel_sync\` (SKUs, Woo IDs, prices, states, \`updated_at\`; no free-text error logs). Fill \`decision\` and \`note\`. |`,
    `| E | \`section-e-28199.csv\` | ${counts.sectionE} | #28199 lookup across \`sku_mappings.woo_product_id\`, \`sku_mappings.attributes->>'woo_variation_id'\`, \`ecommerce_listings.product_url\`, and Taylor Chair SKU/slug (\`FIN-TAY-DIN-CHA-24X23\` / \`taylor-chair\`; note \`schema.ts\` stores \`woo_product_id\` on \`sku_mappings\` with no separate \`woo_variation_id\` column). Fill \`decision\` and \`note\`. |`,
    `| F | \`section-f-orphans-and-30749-28227-27945.csv\` | ${counts.sectionF} | #30749, #28227, #27945 plus \`sku_mappings\` rows without active \`ecommerce_listings\`. Fill \`decision\` and \`note\`. |`,
    `| G | \`section-g-fin-brv-swg-72x12-photo.csv\` | ${counts.sectionG} | \`FIN-BRV-SWG-72X12\` hero/gallery photo check. Fill \`decision\` and \`note\`. |`,
    `| H | \`section-h-feed-missing-shipping.csv\` | ${counts.sectionH} | Public catalog feed items (out of ${counts.feedItemsTotal} items selected by \`buildPublicCatalogView\` + \`loadReviewQueue\`; fail-closed: aborts if \`blockedSkusFromQueue\` returns \`null\`) missing crated \`shipping_*\` dims or \`ship_weight_lb\`. Fill \`decision\` and \`note\`. |`,
    `| I | \`section-i-top20-parents-faq-template.csv\` | ${counts.sectionI} | Top 20 active \`phase_1\` Woo parent products for FAQ authoring (\`question_1..3\`, \`answer_1..3\`, \`decision\`, \`note\`). |`,
    "",
  ];
  writeFileSync(join(outDir, "README.md"), readmeLines.join("\n"), "utf8");

  return counts;
}

async function main(): Promise<void> {
  installFetchGuard();
  await selfTestFetchGuard();
  const dbUrl = process.env.POSTGRES_URL?.trim() ?? "";
  if (!dbUrl) {
    throw new Error("POSTGRES_URL is not configured.");
  }

  const outDir = join(
    process.cwd(),
    "_local_ops",
    "qa",
    "reconciliation",
    phoenixDateString(),
  );
  mkdirSync(outDir, { recursive: true });

  const sql = postgres(dbUrl, {
    max: 1,
    prepare: false,
    idle_timeout: 5,
    connect_timeout: 8,
  });

  try {
    const counts = await sql.begin("read only", (tx) => runExport(tx, outDir));
    writeLine(`Exported catalog reconciliation pack to ${outDir}`);
    writeLine(JSON.stringify(counts));
  } finally {
    await sql.end({ timeout: 5 });
  }
}

const isCliEntrypoint =
  !process.env.VITEST &&
  Boolean(process.argv[1]) &&
  pathToFileURL(resolve(process.argv[1]!)).href.toLowerCase() === import.meta.url.toLowerCase();

if (isCliEntrypoint) {
  main().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`reconciliation export error: ${msg}\n`);
    process.exit(err instanceof ReadOnlyGuardError ? 2 : 1);
  });
}
