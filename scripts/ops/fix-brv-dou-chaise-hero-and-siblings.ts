/**
 * Targeted Hub hero swap for Bravada Double/Single chaise mix-up (+ print-only
 * report of other clear SGL/DOU filename mismatches).
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/fix-brv-dou-chaise-hero-and-siblings.ts
 *   npx dotenv -e .env.local -- tsx scripts/ops/fix-brv-dou-chaise-hero-and-siblings.ts --apply
 *
 * Default is dry-run. --apply runs BEGIN/COMMIT and prints before/after for
 * every updated SKU.
 */
import postgres from "postgres";
import {
  applyHeroAndGalleryInvariant,
  normalizeLiveMediaHost,
} from "../../src/server/ecommerce/three-way-catalog-truth";

const APPLY = process.argv.includes("--apply");

const BRV_DOU = "FIN-BRV-DOU-CHS-58X79";
const BRV_SGL = "FIN-BRV-SGL-CHS-30X79";

/** Canonical lifestyle double (visually confirmed dual-backrest units). */
const BRV_DOU_HERO =
  "https://www.ccpatio.com/wp-content/uploads/2026/05/bravada-chaise-lounge-image-1.jpg";
/** Canonical studio single product render. */
const BRV_SGL_HERO =
  "https://www.ccpatio.com/wp-content/uploads/2026/05/8-BRAVADA-single-chaise-lounge-EDITED.png";

type Row = {
  global_sku: string;
  product_name: string | null;
  image_url: string | null;
  gallery_image_urls: unknown;
};

function asUrlArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((u) => String(u ?? "").trim()).filter(Boolean);
}

function printRow(label: string, row: Row | undefined) {
  if (!row) {
    console.log(`${label}: NOT FOUND`);
    return;
  }
  console.log(`${label} ${row.global_sku}`);
  console.log(`  title: ${row.product_name ?? ""}`);
  console.log(`  image_url: ${row.image_url}`);
  console.log(
    `  gallery (${asUrlArray(row.gallery_image_urls).length}):`,
    asUrlArray(row.gallery_image_urls),
  );
}

async function main() {
  const pgUrl = process.env.POSTGRES_URL?.trim();
  if (!pgUrl) {
    throw new Error(
      "Missing POSTGRES_URL. Run with: npx dotenv -e .env.local -- tsx scripts/ops/fix-brv-dou-chaise-hero-and-siblings.ts [--apply]",
    );
  }

  const sql = postgres(pgUrl, { max: 1, idle_timeout: 20, prepare: false });

  try {
    const before = (await sql`
      SELECT
        l.global_sku,
        l.product_name,
        c.image_url,
        l.gallery_image_urls
      FROM ecommerce_listings l
      LEFT JOIN finished_goods_catalog c ON c.global_sku = l.global_sku
      WHERE UPPER(l.global_sku) = ANY(${[BRV_DOU, BRV_SGL]})
      ORDER BY l.global_sku
    `) as Row[];

    console.log("=== BEFORE ===");
    printRow("BEFORE", before.find((r) => r.global_sku.toUpperCase() === BRV_DOU));
    printRow("BEFORE", before.find((r) => r.global_sku.toUpperCase() === BRV_SGL));

    const mismatches = (await sql`
      SELECT
        l.global_sku,
        l.product_name,
        c.image_url,
        l.gallery_image_urls
      FROM ecommerce_listings l
      LEFT JOIN finished_goods_catalog c ON c.global_sku = l.global_sku
      WHERE l.archived_at IS NULL
        AND l.global_sku ILIKE 'FIN-%'
        AND (
          (
            (l.global_sku ILIKE '%-DOU-%' OR COALESCE(l.product_name,'') ILIKE '%double%')
            AND COALESCE(c.image_url,'') ILIKE '%single%'
            AND COALESCE(c.image_url,'') NOT ILIKE '%double%'
          )
          OR
          (
            (l.global_sku ILIKE '%-SGL-%' OR COALESCE(l.product_name,'') ILIKE '%single%')
            AND COALESCE(c.image_url,'') ILIKE '%double%'
            AND COALESCE(c.image_url,'') NOT ILIKE '%single%'
          )
        )
      ORDER BY l.global_sku
    `) as Row[];

    console.log("\n=== CLEAR FILENAME MISMATCHES (active FIN-*) ===");
    for (const row of mismatches) {
      printRow("MISMATCH", row);
    }

    const plans: Array<{
      sku: string;
      nextHero: string;
      previousHero: string | null;
      nextGallery: string[];
    }> = [];

    for (const sku of [BRV_DOU, BRV_SGL]) {
      const row = before.find((r) => r.global_sku.toUpperCase() === sku);
      if (!row) continue;
      const nextHero = sku === BRV_DOU ? BRV_DOU_HERO : BRV_SGL_HERO;
      const applied = applyHeroAndGalleryInvariant({
        nextHeroUrl: nextHero,
        previousHeroUrl: row.image_url,
        galleryUrls: asUrlArray(row.gallery_image_urls),
      });
      if (!applied.heroImageUrl) continue;
      const sameHero =
        normalizeLiveMediaHost(row.image_url) === applied.heroImageUrl;
      const sameGallery =
        JSON.stringify(asUrlArray(row.gallery_image_urls)) ===
        JSON.stringify(applied.galleryUrls);
      if (sameHero && sameGallery) continue;
      plans.push({
        sku,
        nextHero: applied.heroImageUrl,
        previousHero: row.image_url,
        nextGallery: applied.galleryUrls,
      });
    }

    console.log("\n=== PLANNED UPDATES ===");
    console.log(JSON.stringify(plans, null, 2));

    if (!APPLY) {
      console.log("\nDry-run only. Re-run with --apply to COMMIT.");
      return;
    }

    await sql.begin(async (tx) => {
      for (const plan of plans) {
        await tx`
          INSERT INTO finished_goods_catalog (global_sku, image_url, updated_at)
          VALUES (${plan.sku}, ${plan.nextHero}, NOW())
          ON CONFLICT (global_sku) DO UPDATE
          SET image_url = EXCLUDED.image_url,
              updated_at = NOW()
        `;
        await tx`
          UPDATE ecommerce_listings
          SET
            gallery_image_urls = ${tx.json(plan.nextGallery)},
            model_3d_poster_url = ${plan.nextHero},
            model_3d_updated_at = NOW(),
            updated_at = NOW()
          WHERE UPPER(global_sku) = ${plan.sku}
            AND archived_at IS NULL
        `;
      }
    });

    const after = (await sql`
      SELECT
        l.global_sku,
        l.product_name,
        c.image_url,
        l.gallery_image_urls
      FROM ecommerce_listings l
      LEFT JOIN finished_goods_catalog c ON c.global_sku = l.global_sku
      WHERE UPPER(l.global_sku) = ANY(${[BRV_DOU, BRV_SGL]})
      ORDER BY l.global_sku
    `) as Row[];

    console.log("\n=== AFTER (COMMITTED) ===");
    for (const sku of [BRV_DOU, BRV_SGL]) {
      const b = before.find((r) => r.global_sku.toUpperCase() === sku);
      const a = after.find((r) => r.global_sku.toUpperCase() === sku);
      console.log(`\n--- ${sku} ---`);
      console.log("BEFORE image_url:", b?.image_url ?? null);
      console.log("AFTER  image_url:", a?.image_url ?? null);
      console.log("BEFORE gallery:", asUrlArray(b?.gallery_image_urls));
      console.log("AFTER  gallery:", asUrlArray(a?.gallery_image_urls));
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
