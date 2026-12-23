/**
 * Phase 0c — READ-ONLY Hub catalog SEO / media / size truth reconciliation preview.
 *
 *   npx dotenv -e .env.local -- npx tsx scripts/ops/reconcile-hub-catalog-seo-truth.ts --dry-run
 *
 * Writes docs/audits/HUB_CATALOG_REPAIR_PREVIEW.md (gitignored) with:
 *   (a) FedEx LTL "+4 inch" dimension finding + safe split design
 *   (b) before/after for "..."-truncated Hub descriptions, blank Woo descriptions, duplicate body copy
 *   (c) [ ] sign-off tables: blank Hub Aluminum MSRPs, price mismatches, size mismatches
 *
 * Guarantees (dry-run is the default and the only mode implemented):
 *   - HTTP: GET only, exact host allowlist (www.ccpatio.com, ccpatio.com); anything else throws
 *     before a socket opens. No WordPress / Woo / GHL / Katana / QBO / FedEx write is possible.
 *   - Postgres: one connection (max: 1), every query inside BEGIN READ ONLY, verified on start.
 *   - Prints counts only; never prints credentials, tokens or customer data.
 *   - `--apply` is refused unless CONFIRM_HUB_SEO_REPAIR=1, and even then it is NOT implemented in
 *     Phase 0c: repairs go through the Hub portal's reviewed Apply flow + publish guard.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import postgres from "postgres";
import {
  buildWooImageAltText,
  generateCleanFriendlyProductName,
  generateCleanSeoMetadata,
  isGenuineHumanMediaText,
  isLegacyTruncatedSeoDescription,
  isThirdPartyBrandProduct,
  SEO_DESCRIPTION_MIN,
  SEO_DESCRIPTION_TARGET_MAX,
  stripHtmlToPlainText,
} from "@/server/ecommerce/three-way-catalog-truth";
import { readWooSeoMeta } from "@/server/ecommerce/woo-hub-comparison-fields-pure";
import {
  decryptWooCredentials,
  normalizeWooBaseUrl,
  WOO_CREDENTIALS_SERVICE_NAME,
} from "@/server/woocommerce/woo-credentials-store";

/* ------------------------------------------------------------------ mode + guards */

const args = new Set(process.argv.slice(2));
if (args.has("--apply")) {
  if (process.env.CONFIRM_HUB_SEO_REPAIR !== "1") {
    throw new Error("--apply refused: set CONFIRM_HUB_SEO_REPAIR=1 (and get sign-off on the preview first).");
  }
  throw new Error(
    "--apply is not implemented in Phase 0c. Apply approved rows through the Hub portal (reviewed Apply + publish guard).",
  );
}

const SITE = "https://www.ccpatio.com";
const ALLOWED_HOSTS = new Set(["www.ccpatio.com", "ccpatio.com"]);
const OUT = join(process.cwd(), "docs", "audits", "HUB_CATALOG_REPAIR_PREVIEW.md");

const realFetch = globalThis.fetch;
let getCount = 0;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const isReq = typeof input === "object" && "url" in input;
  const url = new URL(isReq ? (input as Request).url : String(input));
  const method = (init?.method ?? (isReq ? (input as Request).method : "GET")).toUpperCase();
  if (method !== "GET") throw new Error(`DRY-RUN GUARD: ${method} refused`);
  if (url.protocol !== "https:") throw new Error("DRY-RUN GUARD: https only");
  if (!ALLOWED_HOSTS.has(url.hostname)) throw new Error(`DRY-RUN GUARD: host ${url.hostname} refused`);
  getCount += 1;
  return realFetch(input, init);
}) as typeof fetch;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let sqlClient: ReturnType<typeof postgres> | null = null;
async function readOnly<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  sqlClient ??= postgres(process.env.POSTGRES_URL ?? "", {
    max: 1,
    prepare: false,
    connect_timeout: 15,
    ssl: "require",
    onnotice: () => {},
  });
  return (await sqlClient.begin("read only", fn as never)) as T;
}

async function selfTest(): Promise<void> {
  for (const m of ["POST", "PUT", "PATCH", "DELETE"]) {
    const err = await fetch(`${SITE}/wp-json/`, { method: m }).then(
      () => null,
      (e: unknown) => String((e as Error).message),
    );
    if (!err?.includes("DRY-RUN GUARD")) throw new Error(`GUARD FAILED: ${m} was allowed`);
  }
  const other = await fetch("https://example.com/").then(
    () => null,
    (e: unknown) => String((e as Error).message),
  );
  if (!other?.includes("DRY-RUN GUARD")) throw new Error("GUARD FAILED: other host was allowed");
  const [ro] = await readOnly((tx) => tx`show transaction_read_only`);
  if ((ro as { transaction_read_only?: string } | undefined)?.transaction_read_only !== "on") {
    throw new Error("GUARD FAILED: DB transaction is not read only");
  }
  console.log("guards: non-GET refused, foreign host refused, transaction_read_only = on");
}

/* ------------------------------------------------------------------ Woo (GET only) */

let wooAuth: string | null = null;
async function wooHeaders(): Promise<Record<string, string>> {
  if (!wooAuth) {
    const rows = await readOnly(
      (tx) => tx`select encrypted_token from vendor_credentials where service_name = ${WOO_CREDENTIALS_SERVICE_NAME} limit 1`,
    );
    const creds = decryptWooCredentials(String((rows[0] as { encrypted_token?: string } | undefined)?.encrypted_token ?? "").trim());
    if (!creds) throw new Error("Woo credentials missing or undecryptable");
    const host = new URL(normalizeWooBaseUrl(creds.baseUrl)).hostname;
    if (!ALLOWED_HOSTS.has(host)) throw new Error("Woo credentials do not point at www.ccpatio.com");
    wooAuth = "Basic " + Buffer.from(`${creds.consumerKey}:${creds.consumerSecret}`).toString("base64");
  }
  return { Authorization: wooAuth, Accept: "application/json" };
}

async function getAll<T>(base: string): Promise<T[]> {
  const rows: T[] = [];
  for (let page = 1; page < 50; page += 1) {
    const url = `${SITE}${base}${base.includes("?") ? "&" : "?"}per_page=100&page=${page}`;
    let res: Response | null = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      res = await fetch(url, { method: "GET", headers: await wooHeaders(), signal: AbortSignal.timeout(60_000) });
      if (![429, 502, 503, 504].includes(res.status)) break;
      await sleep(2000 * 2 ** attempt);
    }
    if (!res || res.status !== 200) throw new Error(`${base.split("?")[0]} HTTP ${res?.status}`);
    rows.push(...((await res.json()) as T[]));
    if (page >= Number(res.headers.get("x-wp-totalpages") ?? "1")) break;
    await sleep(250);
  }
  return rows;
}

type WooDims = { length?: string; width?: string; height?: string };
type WooImage = { id?: number; src?: string; name?: string; alt?: string };
type WooProduct = {
  id: number;
  name: string;
  slug: string;
  type: string;
  sku: string;
  permalink?: string;
  regular_price?: string;
  price?: string;
  description?: string;
  dimensions?: WooDims;
  images?: WooImage[];
  meta_data?: Array<{ key?: string; value?: unknown }>;
};
type WooVariation = { id: number; sku: string; regular_price?: string; price?: string; dimensions?: WooDims };

/* ------------------------------------------------------------------ helpers */

const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : Number(String(v ?? "").trim());
  return Number.isFinite(n) && n > 0 ? n : null;
};
const money = (n: number | null) => (n == null ? "none" : `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`);
const cell = (s: unknown) => String(s ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
const triple = (d: WooDims | undefined): number[] | null => {
  const t = [num(d?.length), num(d?.width), num(d?.height)];
  return t.every((x) => x != null) ? (t as number[]) : null;
};
const fmt = (t: number[] | null) => (t ? t.map((x) => (x % 1 === 0 ? x : x.toFixed(1))).join(" x ") : "none");
const sameDims = (a: number[], b: number[]) => {
  const x = [...a.slice(0, 2)].sort((p, q) => p - q);
  const y = [...b.slice(0, 2)].sort((p, q) => p - q);
  return Math.abs(x[0]! - y[0]!) < 0.51 && Math.abs(x[1]! - y[1]!) < 0.51 && Math.abs(a[2]! - b[2]!) < 0.51;
};
const skuNominal = (sku: string): number[] | null => {
  const m = /-(\d{2,3})X(\d{2,3})(?:-|$)/i.exec(sku);
  return m ? [Number(m[1]), Number(m[2])].sort((a, b) => b - a) : null;
};

/* ------------------------------------------------------------------ main */

type HubRow = {
  global_sku: string;
  woo_sku: string | null;
  product_name: string | null;
  storefront_display_title: string | null;
  slug: string | null;
  collection_label: string | null;
  drawing_section: string | null;
  product_archetype: string | null;
  marketing_description: string | null;
  seo_description: string | null;
  aluminum_msrp: string | number | null;
  operator_locked_fields: unknown;
  overall_width_in: string | number | null;
  overall_depth_in: string | number | null;
  overall_height_in: string | number | null;
  diameter_in: string | number | null;
  ship_length_in: string | number | null;
  ship_width_in: string | number | null;
  ship_height_in: string | number | null;
  freight_auto_derived: boolean | null;
};

function proposeSeo(row: HubRow | null, fallbackName: string, fallbackBody: string | null) {
  const name = generateCleanFriendlyProductName(row?.storefront_display_title ?? fallbackName, [
    row?.product_name ?? null,
    fallbackName,
  ]);
  const third = isThirdPartyBrandProduct({
    globalSku: row?.global_sku,
    productName: name.cleanTitle,
    collectionLabel: row?.collection_label,
  });
  return generateCleanSeoMetadata({
    cleanTitle: name.cleanTitle || fallbackName,
    collectionLabel: row?.collection_label,
    drawingSection: row?.drawing_section,
    productArchetype: row?.product_archetype,
    marketingDescription: row?.marketing_description || fallbackBody,
    isThirdParty: third.isThirdParty,
    globalSku: row?.global_sku,
    existingSlug: row?.slug,
  }).seoDescription;
}

async function main(): Promise<void> {
  console.log("mode: --dry-run (read-only; no writes of any kind)");
  await selfTest();

  const hub = (await readOnly(
    (tx) => tx`
      select l.global_sku, l.woo_sku, l.product_name, l.storefront_display_title, l.slug, l.collection_label,
        l.drawing_section, l.product_archetype, l.marketing_description, l.seo_description, l.aluminum_msrp,
        l.operator_locked_fields,
        f.overall_width_in, f.overall_depth_in, f.overall_height_in, f.diameter_in,
        s.length_in as ship_length_in, s.width_in as ship_width_in, s.height_in as ship_height_in, s.freight_auto_derived
      from ecommerce_listings l
      left join finished_goods_catalog f on f.global_sku = l.global_sku
      left join catalog_ship_profiles s on s.global_sku = l.global_sku
      where l.archived_at is null
      order by l.product_name, l.global_sku`,
  )) as unknown as HubRow[];
  const hubBySku = new Map<string, HubRow>();
  for (const r of hub) {
    for (const k of [r.global_sku, r.woo_sku]) {
      const key = String(k ?? "").trim().toUpperCase();
      if (key && !hubBySku.has(key)) hubBySku.set(key, r);
    }
  }
  console.log(`hub: ${hub.length} unarchived listings`);

  const products = await getAll<WooProduct>("/wp-json/wc/v3/products?status=publish");
  const sellable: Array<{ product: WooProduct; sku: string; price: number | null; dims: number[] | null }> = [];
  for (const p of products) {
    if (p.type === "variable") {
      const vars = await getAll<WooVariation>(`/wp-json/wc/v3/products/${p.id}/variations`);
      for (const v of vars) {
        sellable.push({ product: p, sku: String(v.sku ?? "").toUpperCase(), price: num(v.regular_price || v.price), dims: triple(v.dimensions) });
      }
      await sleep(250);
    } else {
      sellable.push({ product: p, sku: String(p.sku ?? "").toUpperCase(), price: num(p.regular_price || p.price), dims: triple(p.dimensions) });
    }
  }
  console.log(`woo: ${products.length} published products, ${sellable.length} sellable items (GET requests: ${getCount})`);

  /* (a) +4" crate-dimension pattern */
  const crate: Array<{ name: string; sku: string; site: number[]; hub: number[] | null; nominal: number[] | null; ship: number[] | null; basis: string }> = [];
  for (const s of sellable) {
    if (!s.dims) continue;
    const row = hubBySku.get(s.sku) ?? null;
    const nominal = skuNominal(s.sku);
    const w = num(row?.overall_width_in) ?? num(row?.diameter_in);
    const d = num(row?.overall_depth_in) ?? num(row?.diameter_in);
    const h = num(row?.overall_height_in);
    const hubDims = w && d && h ? [w, d, h] : null;
    const ship = row && num(row.ship_length_in) && num(row.ship_width_in) && num(row.ship_height_in)
      ? [num(row.ship_length_in)!, num(row.ship_width_in)!, num(row.ship_height_in)!]
      : null;
    const sitePlan = [...s.dims.slice(0, 2)].sort((a, b) => b - a);
    const bySku = nominal && Math.abs(sitePlan[0]! - nominal[0]! - 4) < 0.51 && Math.abs(sitePlan[1]! - nominal[1]! - 4) < 0.51;
    const byHub = hubDims && sameDims(s.dims, [hubDims[0]! + 4, hubDims[1]! + 4, hubDims[2]! + 4]);
    const byShip = ship && sameDims(s.dims, ship);
    if (bySku || byHub) {
      crate.push({
        name: s.product.name,
        sku: s.sku,
        site: s.dims,
        hub: hubDims,
        nominal,
        ship,
        basis: [bySku ? "SKU +4" : "", byHub ? "Hub build +4" : "", byShip ? "= ship profile" : ""].filter(Boolean).join(", "),
      });
    }
  }

  /* (b) descriptions */
  const truncatedHub = hub.filter((r) => isLegacyTruncatedSeoDescription(r.seo_description));
  const hubPreview = truncatedHub.map((r) => {
    const locked = Array.isArray(r.operator_locked_fields) && r.operator_locked_fields.map(String).includes("seo_description");
    const after = proposeSeo(r, r.product_name ?? r.global_sku, null);
    return { r, locked, after };
  });
  const hubAfterOk = hubPreview.filter(
    (x) => x.after.length >= SEO_DESCRIPTION_MIN && x.after.length <= SEO_DESCRIPTION_TARGET_MAX && !/(?:\.{3}|…)\s*$/.test(x.after),
  ).length;

  const firstHubRow = (p: WooProduct): HubRow | null =>
    hubBySku.get(String(p.sku ?? "").toUpperCase()) ??
    sellable.filter((s) => s.product.id === p.id).map((s) => hubBySku.get(s.sku)).find(Boolean) ??
    null;
  const wooSeo = products.map((p) => ({ p, seo: readWooSeoMeta(p.meta_data ?? []) }));
  const wooBlank = wooSeo.filter((x) => !x.seo.seoDescription);
  const wooTruncated = wooSeo.filter((x) => isLegacyTruncatedSeoDescription(x.seo.seoDescription));
  const bodyGroups = new Map<string, WooProduct[]>();
  for (const p of products) {
    const body = stripHtmlToPlainText(p.description ?? "").replace(/\s+/g, " ").trim().toLowerCase();
    if (body.length < 40) continue;
    bodyGroups.set(body, [...(bodyGroups.get(body) ?? []), p]);
  }
  const dupGroups = [...bodyGroups.values()].filter((g) => g.length > 1);

  /* (c) sign-off tables */
  const blankMsrp: typeof sellable = [];
  const priceDiff: Array<{ s: (typeof sellable)[number]; hubPrice: number }> = [];
  const sizeDiff: Array<{ s: (typeof sellable)[number]; hubDims: number[] }> = [];
  let matched = 0;
  for (const s of sellable) {
    const row = hubBySku.get(s.sku);
    if (!row) continue;
    matched += 1;
    const hubPrice = num(row.aluminum_msrp);
    if (hubPrice == null && s.price != null) blankMsrp.push(s);
    else if (hubPrice != null && s.price != null && Math.abs(hubPrice - s.price) >= 0.01) priceDiff.push({ s, hubPrice });
    const w = num(row.overall_width_in) ?? num(row.diameter_in);
    const d = num(row.overall_depth_in) ?? num(row.diameter_in);
    const h = num(row.overall_height_in);
    if (s.dims && w && d && h && !sameDims(s.dims, [w, d, h])) sizeDiff.push({ s, hubDims: [w, d, h] });
  }

  /* image alt coverage (no images dropped: every slot keeps its id, in order) */
  let imgTotal = 0;
  let imgHuman = 0;
  const imgRows = products.map((p) => {
    const imgs = p.images ?? [];
    const human = imgs.filter((i) => isGenuineHumanMediaText(i.alt)).length;
    imgTotal += imgs.length;
    imgHuman += human;
    const sample = imgs[1] ? buildWooImageAltText({ productName: p.name, index: 1 }) : buildWooImageAltText({ productName: p.name, index: 0 });
    return { p, count: imgs.length, human, sample };
  });

  /* ------------------------------------------------------------ markdown */
  const L: string[] = [];
  const now = new Date().toISOString();
  L.push("# Hub Catalog Repair Preview (Phase 0c, dry-run)", "");
  L.push(`**Generated:** ${now} by \`scripts/ops/reconcile-hub-catalog-seo-truth.ts --dry-run\`.`);
  L.push(`**Safety:** ${getCount} HTTP GETs to www.ccpatio.com only; non-GET and other hosts refused by guard; one Postgres connection, \`BEGIN READ ONLY\` (verified). **Nothing was written anywhere.** Every row below needs a person's sign-off before any change.`);
  L.push("", `**Data read:** ${hub.length} unarchived Hub listings; ${products.length} published Woo products; ${sellable.length} sellable Woo items, of which ${matched} match an active Hub SKU.`, "");

  L.push("## (a) FedEx LTL \"+4 inch\" dimension finding", "");
  L.push(`**${crate.length} sellable Woo items** show dimensions 4 inches larger than the SKU's nominal size or Hub's build size.`, "");
  L.push("**Cause, found in code (verified by reading, nothing changed):**", "");
  L.push("1. `src/server/ecommerce/build-dims.ts:158-160` (`deriveFreightFromBuildDims`) derives crated freight dims as build + 4 in on length, width and height. These are stored in `catalog_ship_profiles.length_in/width_in/height_in`.");
  L.push("2. `src/app/embed/admin/master-catalog/actions.ts:1208-1210` (`getEcommerceRoster`) uses `preferShipOverLegacyDim`, which lets those crate dims replace the product's build dims on the roster.");
  L.push("3. That roster feeds the Woo push (`buildHubParentForFamilyPush` → `woo-catalog-sync.ts` `dimensions`), so the website's product size and its size-option labels show **crate size**.");
  L.push("4. The live FedEx checkout quote does **not** read Woo `dimensions`. The WordPress plugin sends only SKU + quantity, and Hub reads `catalog_ship_profiles`. But `packaging-solver.ts` assumes those dims are net and pads them again (+4/+4/+7 skid, +6/+6/+8 stone crate). **LTL quotes are padded twice.** This is a second, separate cost bug.", "");
  L.push("**Safe split design (additive only, no DROP, no auto-apply):**", "");
  L.push("- Woo `dimensions` and size labels come only from build dims: `finished_goods_catalog.overall_*_in`, falling back to `diameter_in` or the SKU tokens. Keep `preferShipOverLegacyDim` for freight fields only.");
  L.push("- Add `catalog_ship_profiles.dims_basis text` (`'net' | 'crated'`, nullable), backfilled `'crated'` where `freight_auto_derived = true`. `packaging-solver` skips its padding when the basis is crated.");
  L.push("- Optionally write freight dims to Woo meta (`_ccpatio_freight_l/w/h`, `_ccpatio_freight_basis`) for reference only, never to `dimensions`.");
  L.push("- Block \"Use Woo\" backfill of `dimensions_summary` when the Woo dims equal build + 4, and stop hydrate scripts reading Woo dims as build input. Both can compound to +8.");
  L.push("- Roll out in `log` mode: preview the Woo `dimensions` diff for every row below, get factory confirmation, then push behind the existing publish guard.", "");
  L.push("| [ ] | Product | SKU | Site size | SKU nominal | Hub build | Ship profile | Pattern |", "|---|---|---|---|---|---|---|---|");
  for (const c of crate) L.push(`| [ ] | ${cell(c.name)} | \`${c.sku}\` | ${fmt(c.site)} | ${c.nominal ? c.nominal.join(" x ") : "n/a"} | ${fmt(c.hub)} | ${fmt(c.ship)} | ${c.basis} |`);
  L.push("");

  L.push("## (b) Meta descriptions", "");
  L.push(`### Hub descriptions cut off with "..." (${truncatedHub.length})`, "");
  L.push(`Proposed text is built from whole sentences, 120–155 characters, with no "...". **${hubAfterOk} of ${hubPreview.length}** proposals pass that check. Rows whose \`seo_description\` is operator-locked are marked and will not be changed. Copy that does not end in "..." is treated as hand-written and is never proposed for change.`, "");
  L.push("| [ ] | SKU | Locked | Before | After | Chars |", "|---|---|---|---|---|---|");
  for (const x of hubPreview) L.push(`| [ ] | \`${x.r.global_sku}\` | ${x.locked ? "**yes, skip**" : "no"} | ${cell(x.r.seo_description)} | ${cell(x.after)} | ${x.after.length} |`);
  L.push("");
  L.push(`### Woo products with no stored meta description (${wooBlank.length})`, "");
  L.push("| [ ] | Product | Slug | Proposed (Rank Math + `_ccpatio_seo_description`) | Chars |", "|---|---|---|---|---|");
  for (const x of wooBlank) {
    const after = proposeSeo(firstHubRow(x.p), x.p.name, stripHtmlToPlainText(x.p.description ?? ""));
    L.push(`| [ ] | ${cell(x.p.name)} | \`/product/${x.p.slug}/\` | ${cell(after)} | ${after.length} |`);
  }
  L.push("", `Stored Woo descriptions that still end in "..." (fixed by the Hub rows above once pushed): **${wooTruncated.length}**.`, "");
  L.push(`### Duplicate body copy (${dupGroups.length} group${dupGroups.length === 1 ? "" : "s"})`, "");
  L.push("These products share the same long description. The body copy needs a person to rewrite it; the proposed meta descriptions below already differ because they lead with each product's own name.", "");
  L.push("| [ ] | Group | Product | Proposed meta description |", "|---|---|---|---|");
  dupGroups.forEach((g, i) => {
    for (const p of g) L.push(`| [ ] | ${i + 1} | ${cell(p.name)} | ${cell(proposeSeo(firstHubRow(p), p.name, stripHtmlToPlainText(p.description ?? "")))} |`);
  });
  L.push("");

  L.push("## (c) Sign-off tables", "");
  L.push(`### Blank Hub Aluminum MSRP (${blankMsrp.length})`, "", "| [ ] | Product | SKU | Site price | Hub price | Decision |", "|---|---|---|---|---|---|");
  for (const s of blankMsrp) L.push(`| [ ] | ${cell(s.product.name)} | \`${s.sku}\` | ${money(s.price)} | none | |`);
  L.push("", `### Price mismatches (${priceDiff.length})`, "", "| [ ] | Product | SKU | Site price | Hub price | Gap | Decision |", "|---|---|---|---|---|---|---|");
  for (const { s, hubPrice } of priceDiff.sort((a, b) => Math.abs(b.hubPrice - (b.s.price ?? 0)) - Math.abs(a.hubPrice - (a.s.price ?? 0)))) {
    L.push(`| [ ] | ${cell(s.product.name)} | \`${s.sku}\` | ${money(s.price)} | ${money(hubPrice)} | ${money(Math.abs((s.price ?? 0) - hubPrice))} | |`);
  }
  L.push("", `### Size mismatches (${sizeDiff.length})`, "", "Sizes compared in any order for length and width. \"Crate +4\" marks rows that match the pattern in (a).", "", "| [ ] | Product | SKU | Site size | Hub build | Crate +4 | Decision |", "|---|---|---|---|---|---|---|");
  const crateSkus = new Set(crate.map((c) => c.sku));
  for (const { s, hubDims } of sizeDiff) L.push(`| [ ] | ${cell(s.product.name)} | \`${s.sku}\` | ${fmt(s.dims)} | ${fmt(hubDims)} | ${crateSkus.has(s.sku) ? "yes" : ""} | |`);
  L.push("");

  L.push("## Image alt text and titles (Phase 0c code, preview only)", "");
  L.push(`${imgTotal} gallery placements on ${products.length} products; **${imgHuman}** already carry genuine alt text, which is kept. A Hub push now sends every gallery slot, in order, as \`{ id|src, alt, name }\`. Images are never dropped or reordered by this change, and none are renamed in WordPress.`, "");
  L.push("| Product | Images | Human alt kept | Sample generated alt (slot 2) |", "|---|---|---|---|");
  for (const r of imgRows) L.push(`| ${cell(r.p.name)} | ${r.count} | ${r.human} | ${cell(r.sample)} |`);
  L.push("");

  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, L.join("\n"), "utf8");
  console.log(
    `preview: ${OUT}\n  crate +4: ${crate.length}; hub "...": ${truncatedHub.length} (${hubAfterOk} proposals in 120-155); woo blank: ${wooBlank.length}; ` +
      `duplicate body groups: ${dupGroups.length}; blank MSRP: ${blankMsrp.length}; price diffs: ${priceDiff.length}; size diffs: ${sizeDiff.length}; GETs: ${getCount}`,
  );
}

main()
  .catch((error: unknown) => {
    console.error(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await sqlClient?.end({ timeout: 5 }).catch(() => undefined);
  });
