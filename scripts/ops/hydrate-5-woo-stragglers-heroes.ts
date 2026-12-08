/**
 * Launch-day hydrate for 5 Woo catalog stragglers:
 *  - verified www.ccpatio.com heroes onto finished_goods_catalog.image_url
 *  - sku_mappings.woo_product_id → canonical bind targets
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/hydrate-5-woo-stragglers-heroes.ts
 *   npx dotenv -e .env.local -- tsx scripts/ops/hydrate-5-woo-stragglers-heroes.ts --apply
 */
import postgres from "postgres";

const APPLY = process.argv.includes("--apply");

const ROWS: Array<{
  sku: string;
  hero: string;
  wooProductId: string;
}> = [
  {
    sku: "FIN-WFT-FIR-TAB-56X36",
    hero:
      "https://www.ccpatio.com/wp-content/uploads/2026/05/waterfall-fire-pit-table-image-1.jpg",
    wooProductId: "28127",
  },
  {
    sku: "3P-TJM-CHA-MIBSTER",
    hero:
      "https://www.ccpatio.com/wp-content/uploads/2026/05/mibster-chair-with-cup-holders-image-2.jpg",
    wooProductId: "28333",
  },
  {
    sku: "FIN-ESY-MIS",
    hero:
      "https://www.ccpatio.com/wp-content/uploads/2026/05/flexy-twin-no-base-img-1-e1780693112141.jpg",
    wooProductId: "28302",
  },
  {
    sku: "FIN-FLE-ZEN-NO-BAS",
    hero:
      "https://www.ccpatio.com/wp-content/uploads/2026/05/flexy-zen-shade-system-image-2.jpg",
    wooProductId: "28305",
  },
  {
    sku: "FIN-BRK-SGL-CHS-38X79",
    hero:
      "https://www.ccpatio.com/wp-content/uploads/2023/09/brooklyn-chaise-lounge-image-2-scaled.jpg",
    wooProductId: "30439",
  },
];

async function main() {
  const pgUrl = process.env.POSTGRES_URL?.trim();
  if (!pgUrl) {
    throw new Error(
      "Missing POSTGRES_URL. Run with: npx dotenv -e .env.local -- tsx scripts/ops/hydrate-5-woo-stragglers-heroes.ts [--apply]",
    );
  }

  const sql = postgres(pgUrl, { max: 1, idle_timeout: 20, prepare: false });
  try {
    for (const row of ROWS) {
      const before = await sql`
        SELECT
          l.global_sku,
          c.image_url,
          m.woo_product_id
        FROM ecommerce_listings l
        LEFT JOIN finished_goods_catalog c ON c.global_sku = l.global_sku
        LEFT JOIN sku_mappings m ON m.global_sku = l.global_sku
        WHERE UPPER(l.global_sku) = ${row.sku}
        LIMIT 1
      `;
      const b = before[0];
      console.log(
        `${APPLY ? "APPLY" : "DRY"} ${row.sku}: hero ${b?.image_url ?? "(none)"} → ${row.hero}`,
      );
      console.log(
        `  woo_product_id ${b?.woo_product_id ?? "(none)"} → ${row.wooProductId}`,
      );

      if (!APPLY) continue;

      await sql.begin(async (tx) => {
        await tx`
          UPDATE finished_goods_catalog
          SET image_url = ${row.hero}
          WHERE UPPER(global_sku) = ${row.sku}
        `;
        await tx`
          UPDATE sku_mappings
          SET woo_product_id = ${row.wooProductId}
          WHERE UPPER(global_sku) = ${row.sku}
        `;
      });
    }
    console.log(APPLY ? "Committed." : "Dry-run only (pass --apply to write).");
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
