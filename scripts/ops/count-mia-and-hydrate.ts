/**
 * Report open Needs Mia Resolution count + hydrate summary snapshot.
 */
import { loadEnvConfig } from "@next/env";
import { sql } from "drizzle-orm";
import { closeDb, getDb } from "../../src/server/db/client";

loadEnvConfig(process.cwd());

async function main() {
  const db = getDb();
  const mia = await db.execute(sql`
    SELECT status, count(*)::int AS n
    FROM mia_resolution_items
    GROUP BY status
    ORDER BY status
  `);
  const titles = await db.execute(sql`
    SELECT
      count(*) FILTER (WHERE storefront_display_title IS NOT NULL AND length(trim(storefront_display_title)) > 0)::int AS titled,
      count(*) FILTER (WHERE operator_locked_fields ? 'storefront_display_title')::int AS title_locked,
      count(*) FILTER (WHERE product_archetype IS NOT NULL)::int AS archetyped,
      count(*)::int AS listings
    FROM ecommerce_listings
    WHERE archived_at IS NULL
  `);
  const dims = await db.execute(sql`
    SELECT
      count(*) FILTER (WHERE overall_width_in IS NOT NULL)::int AS width,
      count(*) FILTER (WHERE diameter_in IS NOT NULL)::int AS diameter,
      count(*) FILTER (WHERE seat_height_in IS NOT NULL)::int AS seat_h,
      count(*) FILTER (WHERE net_weight_lbs IS NOT NULL)::int AS net_wt,
      count(*)::int AS fgc_rows
    FROM finished_goods_catalog
  `);
  const freight = await db.execute(sql`
    SELECT
      count(*) FILTER (WHERE freight_auto_derived = true)::int AS auto_derived,
      count(*) FILTER (WHERE length_in IS NOT NULL AND width_in IS NOT NULL AND height_in IS NOT NULL AND weight_lb IS NOT NULL)::int AS complete,
      count(*)::int AS ship_rows
    FROM catalog_ship_profiles
  `);
  const photoshoot = await db.execute(sql`
    SELECT
      (SELECT count(*)::int FROM finish_intake) AS intake_rows,
      (SELECT count(*)::int FROM finish_intake WHERE status = 'certified') AS certified,
      (SELECT count(*)::int FROM ecommerce_finish_assets WHERE quality_status = 'photoshoot_verified') AS verified_assets,
      (SELECT count(*)::int FROM ecommerce_finish_assets WHERE source_type = 'studio_photo') AS studio_assets
  `);
  console.log(
    JSON.stringify(
      {
        mia_resolution: (mia as { rows?: unknown }).rows ?? mia,
        listings: (titles as { rows?: unknown }).rows ?? titles,
        build_dims: (dims as { rows?: unknown }).rows ?? dims,
        freight: (freight as { rows?: unknown }).rows ?? freight,
        photoshoot: (photoshoot as { rows?: unknown }).rows ?? photoshoot,
      },
      null,
      2,
    ),
  );
  await closeDb();
}

main().catch(async (e) => {
  console.error(e);
  await closeDb().catch(() => undefined);
  process.exit(1);
});
