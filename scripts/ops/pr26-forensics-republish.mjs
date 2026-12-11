/**
 * PR #26 — Read-only forensics for 18:28–18:40Z auto-republish of held parents.
 * ZERO Woo writes. Always sql.end().
 */
import postgres from "postgres";
import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });

const url = process.env.POSTGRES_URL || process.env.POSTGRES_URL_TX;
if (!url) {
  console.error("Missing POSTGRES_URL");
  process.exit(1);
}

const sql = postgres(url, { max: 1, idle_timeout: 5, connect_timeout: 20 });
const WOO_IDS = ["27930", "28141", "28164", "30367", "30491", "30795"];

async function main() {
  try {
    const listings = await sql`
      SELECT el.global_sku, el.product_name, el.storefront_display_title,
             el.launch_phase, el.is_active, el.mia_approval_status,
             el.updated_at, sm.woo_product_id, sm.sync_to_woo, sm.attributes AS map_attrs,
             sm.updated_at AS map_updated_at
      FROM ecommerce_listings el
      LEFT JOIN sku_mappings sm ON sm.global_sku = el.global_sku
      WHERE sm.woo_product_id = ANY(${WOO_IDS})
      ORDER BY sm.woo_product_id, el.global_sku
    `;
    console.log("=== LISTINGS_BY_WOO_ID ===", listings.length);
    for (const r of listings) {
      console.log(
        JSON.stringify({
          sku: r.global_sku,
          woo: r.woo_product_id,
          launch: r.launch_phase,
          active: r.is_active,
          mia: r.mia_approval_status,
          sync: r.sync_to_woo,
          updated: r.updated_at,
          mapUpdated: r.map_updated_at,
          mia_phase1_approved: r.map_attrs?.mia_phase1_approved ?? null,
          title: r.storefront_display_title || r.product_name,
        }),
      );
    }

    const windowStart = "2026-12-11 18:20:00+00";
    const windowEnd = "2026-12-11 18:50:00+00";

    const tables = await sql`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public'
        AND (
          table_name ILIKE '%audit%'
          OR table_name ILIKE '%sync_log%'
          OR table_name ILIKE '%dlq%'
          OR table_name ILIKE '%inngest%'
          OR table_name ILIKE '%portal%log%'
        )
      ORDER BY table_name
    `;
    console.log(
      "=== AUDIT_TABLES ===",
      tables.map((t) => t.table_name),
    );

    for (const t of tables) {
      const cols = await sql`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema='public' AND table_name=${t.table_name}
      `;
      const names = cols.map((c) => c.column_name);
      const timeCol = ["created_at", "updated_at", "occurred_at", "ts"].find((c) =>
        names.includes(c),
      );
      console.log(`--- ${t.table_name} cols ---`, names.join(", "));
      if (!timeCol) continue;
      try {
        const rows = await sql.unsafe(
          `SELECT * FROM ${t.table_name}
           WHERE ${timeCol} >= $1::timestamptz AND ${timeCol} <= $2::timestamptz
           ORDER BY ${timeCol} LIMIT 80`,
          [windowStart, windowEnd],
        );
        console.log(`=== ${t.table_name}_WINDOW ===`, rows.length);
        if (rows.length) console.log(JSON.stringify(rows.slice(0, 25), null, 2));
      } catch (e) {
        console.log(`skip ${t.table_name}:`, e.message);
      }
    }

    const mapUpdated = await sql`
      SELECT global_sku, woo_product_id, sync_to_woo, updated_at,
             attributes->>'mia_phase1_approved' AS mia_attr
      FROM sku_mappings
      WHERE updated_at >= ${windowStart}::timestamptz
        AND updated_at <= ${windowEnd}::timestamptz
      ORDER BY updated_at
      LIMIT 200
    `;
    console.log("=== SKU_MAPPINGS_UPDATED_IN_WINDOW ===", mapUpdated.length);
    console.log(JSON.stringify(mapUpdated, null, 2));

    const listingUpdated = await sql`
      SELECT el.global_sku, el.launch_phase, el.mia_approval_status, el.updated_at,
             sm.woo_product_id
      FROM ecommerce_listings el
      LEFT JOIN sku_mappings sm ON sm.global_sku = el.global_sku
      WHERE el.updated_at >= ${windowStart}::timestamptz
        AND el.updated_at <= ${windowEnd}::timestamptz
      ORDER BY el.updated_at
      LIMIT 200
    `;
    console.log("=== LISTINGS_UPDATED_IN_WINDOW ===", listingUpdated.length);
    console.log(JSON.stringify(listingUpdated, null, 2));

    const lay = await sql`
      SELECT el.global_sku, el.product_name, el.storefront_display_title,
             el.launch_phase, sm.woo_product_id
      FROM ecommerce_listings el
      LEFT JOIN sku_mappings sm ON sm.global_sku = el.global_sku
      WHERE el.product_name ILIKE '%Lay of Lounger%'
         OR el.storefront_display_title ILIKE '%Lay of Lounger%'
         OR el.product_name ILIKE '%Laylo%'
         OR el.storefront_display_title ILIKE '%Laylo%'
         OR sm.woo_product_id = '28316'
      ORDER BY el.global_sku
    `;
    console.log("=== LAYLO ===");
    console.log(JSON.stringify(lay, null, 2));

    const arm34 = await sql`
      SELECT el.global_sku, el.product_name, el.storefront_display_title,
             el.launch_phase, el.model_3d_glb_url, el.is_active, sm.woo_product_id
      FROM ecommerce_listings el
      LEFT JOIN sku_mappings sm ON sm.global_sku = el.global_sku
      WHERE upper(el.global_sku) = 'FIN-BRV-ARM-SOF-34X34'
         OR upper(el.global_sku) LIKE 'FIN-BRV-ARM-SOF-34X34%'
         OR upper(el.global_sku) LIKE 'FIN-BRV-SOF%34X34%'
         OR upper(el.global_sku) LIKE 'FIN-BRV%34X34%'
      ORDER BY el.global_sku
    `;
    console.log("=== ARM_SOF_34X34_FAMILY ===");
    console.log(JSON.stringify(arm34, null, 2));

    const clutter = await sql`
      SELECT
        COUNT(*) FILTER (WHERE upper(el.global_sku) LIKE '3P-%')::int AS p3,
        COUNT(*) FILTER (WHERE upper(el.global_sku) LIKE 'TEST-E2E-CANARY%')::int AS canary,
        COUNT(*) FILTER (WHERE upper(el.global_sku) ~ '-(FRAME|NOARMS)($|-)' OR upper(el.global_sku) LIKE '%-CHA-TRAY-%')::int AS subparts,
        COUNT(*) FILTER (WHERE el.launch_phase = 'later')::int AS later_n,
        COUNT(*) FILTER (WHERE el.launch_phase = 'phase_1')::int AS phase1_n
      FROM ecommerce_listings el
      WHERE el.archived_at IS NULL
    `;
    console.log("=== CLUTTER_COUNTS ===", JSON.stringify(clutter[0]));

    // Pillow addons on Bravada armless
    const pillows = await sql`
      SELECT el.global_sku, el.assigned_addons
      FROM ecommerce_listings el
      WHERE upper(el.global_sku) LIKE 'FIN-BRV-SOF-72X34-ARMLESS%'
         OR upper(el.global_sku) = 'FIN-BRV-SOF-72X34-ARMLESS'
    `;
    console.log("=== PILLOW_ADDONS_ARMLESS ===");
    console.log(JSON.stringify(pillows, null, 2));
  } finally {
    await sql.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
