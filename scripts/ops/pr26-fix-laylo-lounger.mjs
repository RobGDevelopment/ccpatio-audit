/**
 * PR #26 — Hub-only Laylo Lounger title fix for #28316 siblings.
 * ZERO Woo writes. Always sql.end().
 *
 * Usage:
 *   node scripts/ops/pr26-fix-laylo-lounger.mjs
 *   node scripts/ops/pr26-fix-laylo-lounger.mjs --apply
 */
import postgres from "postgres";
import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });
const APPLY = process.argv.includes("--apply");
const sql = postgres(process.env.POSTGRES_URL || process.env.POSTGRES_URL_TX, {
  max: 1,
});

try {
  const before = await sql`
    SELECT el.global_sku, el.product_name, el.storefront_display_title, sm.woo_product_id
    FROM ecommerce_listings el
    LEFT JOIN sku_mappings sm ON sm.global_sku = el.global_sku
    WHERE el.product_name ILIKE '%Lay of Lounger%'
       OR el.storefront_display_title ILIKE '%Lay of Lounger%'
       OR sm.woo_product_id = '28316'
       OR upper(el.global_sku) LIKE 'FIN-TJM-MIS-LAYLO%'
    ORDER BY el.global_sku
  `;
  console.log("BEFORE", JSON.stringify(before, null, 2));

  if (APPLY) {
    const updated = await sql`
      UPDATE ecommerce_listings el
      SET
        storefront_display_title = 'Laylo Lounger',
        product_name = CASE
          WHEN el.product_name ILIKE '%Lay of Lounger%'
            THEN regexp_replace(el.product_name, 'Lay of Lounger', 'Laylo Lounger', 'gi')
          WHEN el.product_name ILIKE '%LAY OF LOUNGER%'
            THEN regexp_replace(el.product_name, 'LAY OF LOUNGER', 'LAYLO LOUNGER', 'gi')
          ELSE el.product_name
        END,
        updated_at = NOW()
      WHERE el.product_name ILIKE '%Lay of Lounger%'
         OR el.storefront_display_title ILIKE '%Lay of Lounger%'
         OR el.global_sku IN (
           SELECT el2.global_sku
           FROM ecommerce_listings el2
           JOIN sku_mappings sm2 ON sm2.global_sku = el2.global_sku
           WHERE sm2.woo_product_id = '28316'
         )
      RETURNING el.global_sku, el.product_name, el.storefront_display_title
    `;
    console.log("UPDATED", JSON.stringify(updated, null, 2));
  }

  const remaining = await sql`
    SELECT COUNT(*)::int AS n FROM ecommerce_listings
    WHERE product_name ILIKE '%Lay of Lounger%'
       OR storefront_display_title ILIKE '%Lay of Lounger%'
  `;
  console.log("REMAINING_LAY_OF", remaining[0].n);
} finally {
  await sql.end();
}
