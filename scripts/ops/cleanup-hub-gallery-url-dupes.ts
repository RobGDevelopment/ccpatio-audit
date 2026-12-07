/**
 * One-time Hub Postgres cleanup: normalize staging gallery hosts to www.ccpatio.com,
 * path-dedupe gallery_image_urls, and exclude each row's finished_goods_catalog.image_url
 * hero from its gallery array.
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/cleanup-hub-gallery-url-dupes.ts
 *   npx dotenv -e .env.local -- tsx scripts/ops/cleanup-hub-gallery-url-dupes.ts --apply
 *
 * Default is dry-run. --apply runs BEGIN/COMMIT with before/after proof for the
 * Bravada chaise SKUs + Ocean Coffee Table family.
 */
import postgres from "postgres";
import {
  dedupeGalleryImageUrls,
  normalizeLiveMediaHost,
} from "../../src/server/ecommerce/three-way-catalog-truth";

const APPLY = process.argv.includes("--apply");

const FOCUS_SKUS = [
  "FIN-BRV-SGL-CHS-30X79",
  "FIN-BRV-DOU-CHS-58X79",
] as const;

const OCEAN_COFFEE_PREFIX = "FIN-OCN-COF-";

type Row = {
  global_sku: string;
  image_url: string | null;
  gallery_image_urls: unknown;
};

function asUrlArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((u) => String(u ?? "").trim()).filter(Boolean);
}

function cleanGallery(row: Row): string[] {
  return dedupeGalleryImageUrls(asUrlArray(row.gallery_image_urls), {
    excludeHeroUrl: normalizeLiveMediaHost(row.image_url) ?? row.image_url,
  });
}

function sameUrls(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((u, i) => u === b[i]);
}

function printFocus(label: string, rows: Row[]) {
  console.log(`\n=== ${label} ===`);
  for (const sku of FOCUS_SKUS) {
    const row = rows.find((r) => r.global_sku.toUpperCase() === sku);
    if (!row) {
      console.log(`${sku}: NOT FOUND`);
      continue;
    }
    console.log(`${sku} hero:`, row.image_url);
    console.log(`${sku} gallery (${asUrlArray(row.gallery_image_urls).length}):`, asUrlArray(row.gallery_image_urls));
  }
  const ocean = rows.filter((r) =>
    r.global_sku.toUpperCase().startsWith(OCEAN_COFFEE_PREFIX),
  );
  console.log(`Ocean Coffee Table rows: ${ocean.length}`);
  for (const row of ocean) {
    console.log(
      `${row.global_sku} hero:`,
      row.image_url,
      `| gallery (${asUrlArray(row.gallery_image_urls).length}):`,
      asUrlArray(row.gallery_image_urls),
    );
  }
}

async function main() {
  const pgUrl = process.env.POSTGRES_URL?.trim();
  if (!pgUrl) {
    throw new Error(
      "Missing POSTGRES_URL. Run with: npx dotenv -e .env.local -- tsx scripts/ops/cleanup-hub-gallery-url-dupes.ts [--apply]",
    );
  }

  const sql = postgres(pgUrl, { max: 1, idle_timeout: 20, prepare: false });

  try {
    const beforeRows = (await sql`
      SELECT
        l.global_sku,
        c.image_url,
        l.gallery_image_urls
      FROM ecommerce_listings l
      LEFT JOIN finished_goods_catalog c ON c.global_sku = l.global_sku
      WHERE l.archived_at IS NULL
        AND l.gallery_image_urls IS NOT NULL
        AND jsonb_typeof(l.gallery_image_urls) = 'array'
        AND jsonb_array_length(l.gallery_image_urls) > 0
      ORDER BY l.global_sku
    `) as Row[];

    printFocus("BEFORE", beforeRows);

    const planned: Array<{ sku: string; before: string[]; after: string[] }> = [];
    for (const row of beforeRows) {
      const before = asUrlArray(row.gallery_image_urls);
      const after = cleanGallery(row);
      if (!sameUrls(before, after)) {
        planned.push({ sku: row.global_sku, before, after });
      }
    }

    console.log(`\nRows needing cleanup: ${planned.length} of ${beforeRows.length}`);
    if (!APPLY) {
      console.log("Dry-run only. Re-run with --apply to COMMIT updates.");
      return;
    }

    let updated = 0;
    await sql.begin(async (tx) => {
      for (const p of planned) {
        await tx`
          UPDATE ecommerce_listings
          SET gallery_image_urls = ${tx.json(p.after)},
              updated_at = NOW()
          WHERE global_sku = ${p.sku}
            AND archived_at IS NULL
        `;
        updated += 1;
      }
    });

    const afterRows = (await sql`
      SELECT
        l.global_sku,
        c.image_url,
        l.gallery_image_urls
      FROM ecommerce_listings l
      LEFT JOIN finished_goods_catalog c ON c.global_sku = l.global_sku
      WHERE l.archived_at IS NULL
        AND (
          l.global_sku = ANY(${[...FOCUS_SKUS]})
          OR l.global_sku ILIKE ${OCEAN_COFFEE_PREFIX + "%"}
          OR (
            l.gallery_image_urls IS NOT NULL
            AND jsonb_typeof(l.gallery_image_urls) = 'array'
            AND jsonb_array_length(l.gallery_image_urls) > 0
          )
        )
      ORDER BY l.global_sku
    `) as Row[];

    printFocus("AFTER", afterRows);
    console.log(`\nCOMMITTED updates: ${updated}`);

    // Verify focus SKUs have no path duplicates and no hero-in-gallery.
    for (const sku of FOCUS_SKUS) {
      const row = afterRows.find((r) => r.global_sku.toUpperCase() === sku);
      if (!row) throw new Error(`Missing after-row for ${sku}`);
      const cleaned = cleanGallery(row);
      const current = asUrlArray(row.gallery_image_urls);
      if (!sameUrls(cleaned, current)) {
        throw new Error(`${sku} still needs cleanup after COMMIT`);
      }
    }
    const oceanAfter = afterRows.filter((r) =>
      r.global_sku.toUpperCase().startsWith(OCEAN_COFFEE_PREFIX),
    );
    for (const row of oceanAfter) {
      const cleaned = cleanGallery(row);
      const current = asUrlArray(row.gallery_image_urls);
      if (!sameUrls(cleaned, current)) {
        throw new Error(`${row.global_sku} still needs cleanup after COMMIT`);
      }
    }
    console.log("Focus SKU verification: PASS");
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
