/**
 * PR #23 — Clean Hub storefront_display_title / OCR-garbled product_name from live Woo GET.
 * GET /wp-json/wc/v3/products/{id} only. ZERO Woo writes. Always sql.end().
 *
 * Usage:
 *   node scripts/ops/pr23-clean-hub-titles-from-woo.mjs
 *   node scripts/ops/pr23-clean-hub-titles-from-woo.mjs --apply
 */
import postgres from "postgres";
import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });

const APPLY = process.argv.includes("--apply");
const pgUrl = process.env.POSTGRES_URL || process.env.POSTGRES_URL_TX;
if (!pgUrl) {
  console.error("Missing POSTGRES_URL");
  process.exit(1);
}

const wooBase = (process.env.WOOCOMMERCE_URL || "").replace(/\/$/, "");
const ck = (process.env.WOOCOMMERCE_CONSUMER_KEY || "").trim();
const cs = (process.env.WOOCOMMERCE_CONSUMER_SECRET || "").trim();
if (!wooBase || !ck || !cs) {
  console.error("Missing WOOCOMMERCE_URL / CONSUMER_KEY / CONSUMER_SECRET");
  process.exit(1);
}

const authHeader = `Basic ${Buffer.from(`${ck}:${cs}`).toString("base64")}`;

/** OCR / drift prefix fixes — preserve trailing size/dimension suffixes. */
const PREFIX_FIXES = [
  { re: /^Lay of Lounger\b/i, to: "Laylo Lounger" },
  { re: /^Lay['’]d Lounger\b/i, to: "Laylo Lounger" },
  { re: /^Freelo Chair Splash\b/i, to: "Freelo Chair" },
  { re: /^Freeks Chair Splash\b/i, to: "Freelo Chair" },
  { re: /^Freeks Chair\b/i, to: "Freelo Chair" },
  { re: /^Two Shays\b/i, to: "Two Shay" },
  { re: /^Two Woosah Chairs\b/i, to: "Two Woosah Chairs" }, // normalize casing only via replace below
  { re: /^Two Woosah Chair\b/i, to: "Two Woosah Chairs" },
];

function looksGarbled(title) {
  const t = String(title || "").trim();
  if (!t) return true;
  if (/Lay of Lounger|Freelo Chair Splash|Freeks|Two Shays|Two Woosah Chair(?!s\b)/i.test(t)) {
    return true;
  }
  // Heavy OCR junk markers
  if (/[|]{2,}|\bSplash\b/i.test(t) && /Freelo|Freeks|Chair Splash/i.test(t)) return true;
  return false;
}

function applyPrefixFixes(title) {
  let out = String(title || "").trim();
  for (const fix of PREFIX_FIXES) {
    if (fix.re.test(out)) {
      out = out.replace(fix.re, fix.to);
      break;
    }
  }
  return out.replace(/\s{2,}/g, " ").trim();
}

function titlesDiffer(a, b) {
  return (
    String(a || "")
      .trim()
      .toLowerCase() !==
    String(b || "")
      .trim()
      .toLowerCase()
  );
}

async function wooGetProduct(wooId) {
  const res = await fetch(`${wooBase}/wp-json/wc/v3/products/${wooId}`, {
    method: "GET",
    headers: {
      Authorization: authHeader,
      Accept: "application/json",
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    return { ok: false, status: res.status, error: text.slice(0, 200) };
  }
  const data = await res.json();
  return { ok: true, name: String(data?.name || "").trim(), id: data?.id };
}

const sql = postgres(pgUrl, {
  max: 1,
  prepare: false,
  connect_timeout: 20,
  idle_timeout: 20,
});

try {
  const families = await sql`
    SELECT DISTINCT ON (sm.woo_product_id)
      el.id,
      el.global_sku,
      sm.woo_product_id,
      el.product_name,
      el.storefront_display_title,
      el.launch_phase,
      el.is_active
    FROM ecommerce_listings el
    JOIN sku_mappings sm ON sm.global_sku = el.global_sku
    WHERE sm.woo_product_id IS NOT NULL
      AND trim(sm.woo_product_id::text) <> ''
      AND trim(sm.woo_product_id::text) <> '0'
      AND el.launch_phase = 'phase_1'
    ORDER BY sm.woo_product_id, el.is_active DESC, el.global_sku
  `;

  console.log(`Phase-1 family parents to probe: ${families.length}`);

  const diffs = [];
  const productNameFixes = [];

  for (const fam of families) {
    const wooId = String(fam.woo_product_id).trim();
    const live = await wooGetProduct(wooId);
    if (!live.ok) {
      console.warn(`GET failed woo #${wooId}: ${live.status} ${live.error || ""}`);
      continue;
    }
    const wooName = live.name;
    if (!wooName) continue;

    const hubTitle = String(fam.storefront_display_title || "").trim();
    if (!hubTitle || looksGarbled(hubTitle) || titlesDiffer(hubTitle, wooName)) {
      // Prefer live Woo parent name for storefront_display_title on the family.
      if (titlesDiffer(hubTitle, wooName)) {
        diffs.push({
          wooId,
          sku: fam.global_sku,
          before: hubTitle || null,
          after: wooName,
          field: "storefront_display_title",
        });
      }
    }
  }

  // OCR product_name fixes across all phase_1 rows (preserve size suffixes).
  const garbledRows = await sql`
    SELECT
      el.id,
      el.global_sku,
      sm.woo_product_id,
      el.product_name,
      el.storefront_display_title
    FROM ecommerce_listings el
    LEFT JOIN sku_mappings sm ON sm.global_sku = el.global_sku
    WHERE el.launch_phase = 'phase_1'
      AND (
        el.product_name ~* 'Lay of Lounger|Freelo Chair Splash|Freeks|Two Shays|Two Woosah Chair'
        OR el.storefront_display_title ~* 'Lay of Lounger|Freelo Chair Splash|Freeks|Two Shays|Two Woosah Chair'
      )
    ORDER BY el.global_sku
  `;

  for (const row of garbledRows) {
    const fixedName = applyPrefixFixes(row.product_name);
    if (fixedName && titlesDiffer(fixedName, row.product_name)) {
      productNameFixes.push({
        id: row.id,
        sku: row.global_sku,
        field: "product_name",
        before: row.product_name,
        after: fixedName,
      });
    }
    const fixedTitle = applyPrefixFixes(row.storefront_display_title);
    if (
      fixedTitle &&
      titlesDiffer(fixedTitle, row.storefront_display_title) &&
      !diffs.some((d) => d.sku === row.global_sku && d.field === "storefront_display_title")
    ) {
      diffs.push({
        wooId: String(row.woo_product_id || ""),
        sku: row.global_sku,
        before: row.storefront_display_title,
        after: fixedTitle,
        field: "storefront_display_title",
        id: row.id,
      });
    }
  }

  console.log("TITLE_DIFFS:", JSON.stringify(diffs, null, 2));
  console.log("PRODUCT_NAME_FIXES:", JSON.stringify(productNameFixes, null, 2));

  if (!APPLY) {
    console.log("DRY-RUN — pass --apply to write Hub Postgres.");
  } else {
    let titleUpdates = 0;
    let nameUpdates = 0;
    await sql.begin(async (tx) => {
      for (const d of diffs) {
        if (d.field !== "storefront_display_title") continue;
        if (d.id) {
          const res = await tx`
            UPDATE ecommerce_listings
            SET storefront_display_title = ${d.after}, updated_at = NOW()
            WHERE id = ${d.id}::uuid
            RETURNING id
          `;
          titleUpdates += res.length;
          continue;
        }
        // Family-level: update all Hub listings sharing sku_mappings.woo_product_id.
        const res = await tx`
          UPDATE ecommerce_listings el
          SET storefront_display_title = ${d.after}, updated_at = NOW()
          FROM sku_mappings sm
          WHERE sm.global_sku = el.global_sku
            AND sm.woo_product_id = ${d.wooId}
            AND el.launch_phase = 'phase_1'
            AND (
              el.storefront_display_title IS NULL
              OR trim(el.storefront_display_title) = ''
              OR lower(trim(el.storefront_display_title)) <> lower(trim(${d.after}))
            )
          RETURNING el.id
        `;
        titleUpdates += res.length;
      }
      for (const n of productNameFixes) {
        const res = await tx`
          UPDATE ecommerce_listings
          SET product_name = ${n.after}, updated_at = NOW()
          WHERE id = ${n.id}::uuid
            AND product_name IS DISTINCT FROM ${n.after}
          RETURNING id
        `;
        nameUpdates += res.length;
      }
    });
    console.log(`APPLIED: storefront_display_title rows=${titleUpdates}, product_name rows=${nameUpdates}`);
  }

  console.log(
    JSON.stringify(
      {
        mode: APPLY ? "apply" : "dry-run",
        wooWrites: 0,
        wooMethod: "GET",
        titleDiffCount: diffs.length,
        productNameFixCount: productNameFixes.length,
        diffs,
        productNameFixes,
      },
      null,
      2,
    ),
  );
} finally {
  await sql.end();
}
