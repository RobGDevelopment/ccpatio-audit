import postgres from "postgres";
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

const sql = postgres(process.env.POSTGRES_URL, {
  max: 1,
  prepare: false,
  connect_timeout: 15,
});

try {
  const elCols = await sql`
    SELECT column_name
    FROM information_schema.columns
    WHERE table_name = 'ecommerce_listings'
    ORDER BY ordinal_position
  `;
  const quoted = await sql`
    SELECT global_sku, length, depth, height
    FROM finished_goods_catalog
    WHERE length LIKE ${'%"%'} OR depth LIKE ${'%"%'} OR height LIKE ${'%"%'}
    ORDER BY global_sku
  `;
  const daybeds = await sql`
    SELECT global_sku, length, depth, height, overall_width_in, overall_depth_in, overall_height_in
    FROM finished_goods_catalog
    WHERE global_sku ILIKE 'FIN-BRV-DYB%'
    ORDER BY global_sku
  `;
  const listings = await sql`
    SELECT global_sku, launch_phase, archived_at, product_name, product_url, orientation_mode
    FROM ecommerce_listings
    WHERE global_sku IN (
      'FIN-BRV-DYB-84X72','FIN-BRV-DYB-84X78','FIN-BRV-DYB-84X84-RND','FIN-BRV-DYB-84X84',
      'FIN-TJM-MIS-LAYLO-4R','FIN-TJM-MIS-LAYLO-NR'
    )
    OR product_url LIKE '%27719%'
    OR product_url LIKE '%30749%'
    OR product_url LIKE '%28316%'
    ORDER BY global_sku
  `;
  console.log(
    JSON.stringify(
      {
        elCols: elCols.map((c) => c.column_name),
        quotedCount: quoted.length,
        quoted,
        daybeds,
        listings,
      },
      null,
      2,
    ),
  );
} finally {
  await sql.end({ timeout: 5 });
}
