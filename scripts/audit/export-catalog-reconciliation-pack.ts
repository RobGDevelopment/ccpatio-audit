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
import { join } from "node:path";
import postgres from "postgres";
import { resolveShipProfileDimsBasis } from "../../src/server/ecommerce/build-dims";

function posDim(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

const ALLOWED_HOSTS = new Set<string>();
const realFetch = globalThis.fetch;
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

  // Section D: channel_sync woocommerce failures (incl. unpriced OCN/DAI SKUs)
  const rowsD = (await tx`
    select
      cs.global_sku,
      el.woo_sku,
      sm.woo_product_id,
      el.product_name,
      el.aluminum_msrp,
      el.launch_phase,
      cs.status,
      cs.last_error,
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
        "last_error",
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
        r.last_error,
        r.updated_at instanceof Date ? r.updated_at.toISOString() : r.updated_at,
        "",
        "",
      ]),
    ),
    "utf8",
  );
  counts.sectionD = rowsD.length;

  // Section E: #28199
  const rowsE = (await tx`
    select
      sm.global_sku,
      el.woo_sku,
      sm.woo_product_id,
      el.product_name,
      el.aluminum_msrp,
      el.launch_phase,
      el.mia_approval_status,
      el.is_active,
      cs.status as sync_status
    from sku_mappings sm
    left join ecommerce_listings el on el.global_sku = sm.global_sku
    left join channel_sync cs on cs.global_sku = sm.global_sku and cs.channel = 'woocommerce'
    where sm.woo_product_id = '28199'
    order by sm.global_sku
    limit 100
  `) as Array<Record<string, unknown>>;
  writeFileSync(
    join(outDir, "section-e-28199.csv"),
    toCsv(
      [
        "global_sku",
        "woo_sku",
        "woo_product_id",
        "product_name",
        "aluminum_msrp",
        "launch_phase",
        "mia_approval_status",
        "is_active",
        "sync_status",
        "decision",
        "note",
      ],
      rowsE.map((r) => [
        r.global_sku,
        r.woo_sku,
        r.woo_product_id,
        r.product_name,
        r.aluminum_msrp,
        r.launch_phase,
        r.mia_approval_status,
        r.is_active,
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

  // Section H: phase_1 feed items without crated shipping_* dims
  const rowsHRaw = (await tx`
    select
      el.global_sku,
      el.woo_sku,
      sm.woo_product_id,
      el.product_name,
      fgc.length as legacy_length,
      fgc.depth as legacy_depth,
      fgc.height as legacy_height,
      fgc.weight as legacy_weight,
      fgc.overall_width_in,
      fgc.overall_depth_in,
      fgc.overall_height_in,
      fgc.diameter_in,
      fgc.net_weight_lbs,
      csp.length_in as ship_length_in,
      csp.width_in as ship_width_in,
      csp.height_in as ship_height_in,
      csp.weight_lb as ship_weight_lb,
      csp.freight_auto_derived
    from ecommerce_listings el
    left join sku_mappings sm on sm.global_sku = el.global_sku
    left join finished_goods_catalog fgc on fgc.global_sku = el.global_sku
    left join catalog_ship_profiles csp on csp.global_sku = el.global_sku
    where el.archived_at is null
      and el.is_active = true
      and el.launch_phase = 'phase_1'
    order by el.global_sku
    limit 2000
  `) as Array<Record<string, unknown>>;

  const missingShippingRows = rowsHRaw.filter((r) => {
    const basis = resolveShipProfileDimsBasis({
      freightAutoDerived: Boolean(r.freight_auto_derived),
      shipLengthIn: r.ship_length_in,
      shipWidthIn: r.ship_width_in,
      shipHeightIn: r.ship_height_in,
      overallWidthIn: r.overall_width_in,
      overallDepthIn: r.overall_depth_in,
      overallHeightIn: r.overall_height_in,
      diameterIn: r.diameter_in,
      globalSku: String(r.global_sku ?? ""),
    });
    const shipL = posDim(r.ship_length_in);
    const shipW = posDim(r.ship_width_in);
    const shipH = posDim(r.ship_height_in);
    const shipWt = posDim(r.ship_weight_lb);
    const hasShipping = basis.basis === "crated" && shipL != null && shipW != null && shipH != null && shipWt != null;
    return !hasShipping;
  });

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
      missingShippingRows.map((r) => [
        r.global_sku,
        r.woo_sku,
        r.woo_product_id,
        r.product_name,
        r.freight_auto_derived,
        r.ship_length_in,
        r.ship_width_in,
        r.ship_height_in,
        r.ship_weight_lb,
        false,
        "",
        "",
      ]),
    ),
    "utf8",
  );
  counts.sectionH = missingShippingRows.length;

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

  writeFileSync(
    join(outDir, "reconciliation-summary.json"),
    JSON.stringify({ generatedAt: new Date().toISOString(), counts }, null, 2) + "\n",
    "utf8",
  );

  return counts;
}

async function main(): Promise<void> {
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

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`reconciliation export error: ${msg}\n`);
  process.exit(err instanceof ReadOnlyGuardError ? 2 : 1);
});
