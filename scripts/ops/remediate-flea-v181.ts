/**
 * v1.8.1 Hub SSOT remediation for flea fly-through P0/P1 feed defects.
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/remediate-flea-v181.ts
 *   npx dotenv -e .env.local -- tsx scripts/ops/remediate-flea-v181.ts --apply
 *
 * Default is dry-run. --apply runs a single BEGIN/COMMIT with full before/after diff.
 * ZERO DDL. Additive row updates only. Does not touch Clover/QBO ledger tables.
 */
import postgres from "postgres";
import {
  WOO_PULL_FEED_BIND_OVERRIDES,
  WOO_PULL_FEED_BROOKLYN_CORNER_SOFA_PARENT_KEY,
  WOO_PULL_FEED_HERO_OVERRIDES,
  isInternalJobSku,
  isKeepStorefrontThirdPartySku,
  isUncuratedSkuShellTitle,
  isVerifiedCcpatioHeroUrl,
} from "../../src/server/ecommerce/woo-pull-feed";
import { normalizeLiveMediaHost } from "../../src/server/ecommerce/three-way-catalog-truth";

const APPLY = process.argv.includes("--apply");

const KINDLE_HEATER_HERO =
  WOO_PULL_FEED_HERO_OVERRIDES["FIN-KIN-MIS-HEATER"]!;
const BRAVADA_BENCH_HERO =
  WOO_PULL_FEED_HERO_OVERRIDES["FIN-BRV-BCH-96X34"]!;

type ListingRow = {
  id: string;
  global_sku: string;
  product_name: string | null;
  launch_phase: string;
  slug: string | null;
  archived_at: string | null;
  sync_to_woo: boolean | null;
  woo_product_id: string | null;
  image_url: string | null;
  attributes: Record<string, unknown> | null;
};

type Plan = {
  archiveListingIds: string[];
  syncOffSkus: string[];
  launchLaterSkus: string[];
  heroPatches: Array<{ sku: string; hero: string; previous: string | null }>;
  bindPatches: Array<{ sku: string; wooProductId: string; previous: string | null }>;
  brooklynParentKeySkus: string[];
  mintBravadaBench: boolean;
  notes: string[];
};

function asAttrs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return { ...(raw as Record<string, unknown>) };
  }
  return {};
}

async function loadSnapshot(sql: postgres.Sql): Promise<ListingRow[]> {
  return (await sql`
    SELECT
      l.id::text AS id,
      l.global_sku,
      l.product_name,
      l.launch_phase,
      l.slug,
      l.archived_at,
      m.sync_to_woo,
      m.woo_product_id,
      c.image_url,
      m.attributes
    FROM ecommerce_listings l
    LEFT JOIN sku_mappings m ON m.global_sku = l.global_sku
    LEFT JOIN finished_goods_catalog c ON c.global_sku = l.global_sku
    WHERE TRUE
    ORDER BY l.global_sku
  `) as ListingRow[];
}

function buildPlan(rows: ListingRow[]): Plan {
  const plan: Plan = {
    archiveListingIds: [],
    syncOffSkus: [],
    launchLaterSkus: [],
    heroPatches: [],
    bindPatches: [],
    brooklynParentKeySkus: [],
    mintBravadaBench: false,
    notes: [],
  };
  const bySku = new Map(rows.map((r) => [r.global_sku.toUpperCase(), r]));
  const active = rows.filter((r) => !r.archived_at);

  for (const row of active) {
    const sku = row.global_sku.toUpperCase();
    const hero = normalizeLiveMediaHost(row.image_url) ?? row.image_url;
    const hasHero = isVerifiedCcpatioHeroUrl(hero);

    if (isInternalJobSku(sku)) {
      // Internal job/service codes: archive + sync off (never storefront).
      plan.archiveListingIds.push(row.id);
      plan.syncOffSkus.push(sku);
      plan.notes.push(`archive FIN-JOB ${sku}`);
      continue;
    }

    if (/^3P-/i.test(sku) && !isKeepStorefrontThirdPartySku(sku) && !hasHero) {
      // Hero-less vendor/component rows: withhold from sync (feed ringfence also drops them).
      if (row.sync_to_woo) plan.syncOffSkus.push(sku);
      plan.notes.push(`withhold hero-less 3P ${sku}`);
      continue;
    }

    if (!hasHero && isUncuratedSkuShellTitle(row.product_name, sku)) {
      if (row.sync_to_woo) plan.syncOffSkus.push(sku);
      plan.notes.push(`withhold uncurated shell ${sku}`);
      continue;
    }

    if (sku === "FIN-DAI-COF-TAB-56X42" && !hasHero) {
      if (row.sync_to_woo) plan.syncOffSkus.push(sku);
      plan.notes.push(`hold Daisy coffee shell ${sku} (no hero)`);
      continue;
    }

    if (sku === "FIN-KIN-MIS-HEATER" || sku === "FIN-KIN-MIS-KINDLELIVING") {
      if (row.launch_phase !== "later") plan.launchLaterSkus.push(sku);
      if (row.sync_to_woo) plan.syncOffSkus.push(sku);
    }

    if (sku === "FIN-KIN-MIS-KINDLELIVING") {
      // Redundant twin of Allison heater — withhold from storefront editor/feed.
      plan.archiveListingIds.push(row.id);
      plan.notes.push(`archive Kindle lamp twin listing ${sku}`);
    }

    if (sku === "FIN-KIN-MIS-HEATER") {
      const current = normalizeLiveMediaHost(row.image_url) ?? row.image_url;
      if (current !== KINDLE_HEATER_HERO) {
        plan.heroPatches.push({
          sku,
          hero: KINDLE_HEATER_HERO,
          previous: row.image_url,
        });
      }
    }

    if (/^FIN-BRK-COR-SOF-/i.test(sku)) {
      const attrs = asAttrs(row.attributes);
      if (attrs.woo_size_parent_key !== WOO_PULL_FEED_BROOKLYN_CORNER_SOFA_PARENT_KEY) {
        plan.brooklynParentKeySkus.push(sku);
      }
    }

    const bind = WOO_PULL_FEED_BIND_OVERRIDES[sku];
    if (bind && String(row.woo_product_id ?? "") !== String(bind)) {
      plan.bindPatches.push({
        sku,
        wooProductId: String(bind),
        previous: row.woo_product_id,
      });
    }
  }

  // Bravada Rounded Bench exists in Woo (#28202) + sku_mappings but has no listing.
  if (!bySku.has("FIN-BRV-BCH-96X34") && !bySku.has("FIN-BRV-BCH-96X34-ROUNDEDBACKED")) {
    plan.mintBravadaBench = true;
    plan.notes.push("mint ecommerce_listings for FIN-BRV-BCH-96X34 → Woo #28202");
    plan.bindPatches.push({
      sku: "FIN-BRV-BCH-96X34",
      wooProductId: "28202",
      previous: null,
    });
    plan.heroPatches.push({
      sku: "FIN-BRV-BCH-96X34",
      hero: BRAVADA_BENCH_HERO,
      previous: null,
    });
  } else {
    const bench =
      bySku.get("FIN-BRV-BCH-96X34") ?? bySku.get("FIN-BRV-BCH-96X34-ROUNDEDBACKED");
    if (bench && !bench.archived_at) {
      const bind = WOO_PULL_FEED_BIND_OVERRIDES[bench.global_sku.toUpperCase()];
      if (bind && String(bench.woo_product_id ?? "") !== String(bind)) {
        plan.bindPatches.push({
          sku: bench.global_sku.toUpperCase(),
          wooProductId: String(bind),
          previous: bench.woo_product_id,
        });
      }
    }
  }

  // Deduplicate arrays
  plan.archiveListingIds = [...new Set(plan.archiveListingIds)];
  plan.syncOffSkus = [...new Set(plan.syncOffSkus)];
  plan.launchLaterSkus = [...new Set(plan.launchLaterSkus)];
  plan.brooklynParentKeySkus = [...new Set(plan.brooklynParentKeySkus)];

  return plan;
}

async function main() {
  const pgUrl = process.env.POSTGRES_URL?.trim();
  if (!pgUrl) {
    throw new Error(
      "Missing POSTGRES_URL. Run with: npx dotenv -e .env.local -- tsx scripts/ops/remediate-flea-v181.ts [--apply]",
    );
  }

  // Preflight: columns exist (READ ONLY) — no DDL.
  const sql = postgres(pgUrl, { max: 1, idle_timeout: 20, prepare: false });
  try {
    const cols = await sql.begin("READ ONLY", async (tx) => {
      return tx`
        SELECT table_name, column_name
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name IN ('ecommerce_listings', 'sku_mappings', 'finished_goods_catalog')
          AND column_name IN (
            'sync_to_woo', 'archived_at', 'image_url', 'woo_product_id',
            'launch_phase', 'attributes', 'product_name', 'global_sku'
          )
        ORDER BY 1, 2
      `;
    });
    const needed = new Set([
      "ecommerce_listings.archived_at",
      "ecommerce_listings.launch_phase",
      "sku_mappings.sync_to_woo",
      "sku_mappings.woo_product_id",
      "sku_mappings.attributes",
      "finished_goods_catalog.image_url",
    ]);
    const have = new Set(cols.map((c) => `${c.table_name}.${c.column_name}`));
    for (const key of needed) {
      if (!have.has(key)) throw new Error(`Missing expected column ${key} — abort (no DDL).`);
    }

    const before = await loadSnapshot(sql);
    const plan = buildPlan(before);

    console.log("=== FLEA v1.8.1 REMEDIATION PLAN ===");
    console.log(JSON.stringify({
      mode: APPLY ? "apply" : "dry-run",
      archiveListings: plan.archiveListingIds.length,
      syncOffSkus: plan.syncOffSkus.length,
      launchLaterSkus: plan.launchLaterSkus.length,
      heroPatches: plan.heroPatches.length,
      bindPatches: plan.bindPatches.length,
      brooklynParentKeySkus: plan.brooklynParentKeySkus.length,
      mintBravadaBench: plan.mintBravadaBench,
      notes: plan.notes,
      draftPostIdsExpected: [31098, 28315, 28296, 28136, 30724],
      bindWinnersExpected: { woosah: 28334, kindle: 28311, lido: 28337, bravadaBench: 28202, brooklynCorner: 27767, daisyRound: 27959 },
    }, null, 2));

    if (!APPLY) {
      console.log("\nDry-run only. Re-run with --apply to COMMIT.");
      return;
    }

    await sql.begin(async (tx) => {
      for (const id of plan.archiveListingIds) {
        await tx`
          UPDATE ecommerce_listings
          SET archived_at = COALESCE(archived_at, NOW()), updated_at = NOW()
          WHERE id = ${id}::uuid
        `;
      }
      for (const sku of plan.syncOffSkus) {
        await tx`
          UPDATE sku_mappings
          SET sync_to_woo = false, updated_at = NOW()
          WHERE UPPER(global_sku) = ${sku}
        `;
      }
      for (const sku of plan.launchLaterSkus) {
        await tx`
          UPDATE ecommerce_listings
          SET launch_phase = 'later', updated_at = NOW()
          WHERE UPPER(global_sku) = ${sku} AND archived_at IS NULL
        `;
      }
      for (const patch of plan.heroPatches) {
        await tx`
          INSERT INTO finished_goods_catalog (global_sku, image_url, updated_at)
          VALUES (${patch.sku}, ${patch.hero}, NOW())
          ON CONFLICT (global_sku) DO UPDATE
          SET image_url = EXCLUDED.image_url, updated_at = NOW()
        `;
      }
      for (const patch of plan.bindPatches) {
        await tx`
          UPDATE sku_mappings
          SET woo_product_id = ${patch.wooProductId}, updated_at = NOW()
          WHERE UPPER(global_sku) = ${patch.sku}
        `;
      }
      for (const sku of plan.brooklynParentKeySkus) {
        const row = before.find((r) => r.global_sku.toUpperCase() === sku);
        const next = {
          ...asAttrs(row?.attributes),
          woo_size_parent_key: WOO_PULL_FEED_BROOKLYN_CORNER_SOFA_PARENT_KEY,
        };
        await tx`
          UPDATE sku_mappings
          SET attributes = ${tx.json(next)}, updated_at = NOW()
          WHERE UPPER(global_sku) = ${sku}
        `;
      }
      if (plan.mintBravadaBench) {
        // Ensure mapping row exists (it does in Hub today) then mint listing.
        await tx`
          UPDATE sku_mappings
          SET woo_product_id = '28202', sync_to_woo = false, updated_at = NOW()
          WHERE UPPER(global_sku) = 'FIN-BRV-BCH-96X34'
        `;
        await tx`
          INSERT INTO finished_goods_catalog (global_sku, image_url, updated_at)
          VALUES ('FIN-BRV-BCH-96X34', ${BRAVADA_BENCH_HERO}, NOW())
          ON CONFLICT (global_sku) DO UPDATE
          SET image_url = EXCLUDED.image_url, updated_at = NOW()
        `;
        await tx`
          INSERT INTO ecommerce_listings (
            global_sku, product_name, storefront_display_title, slug,
            launch_phase, drawing_section, collection_label, sheet_order,
            updated_at
          )
          SELECT
            'FIN-BRV-BCH-96X34',
            'Bravada Rounded Bench',
            'Bravada Rounded Bench',
            'bravada-rounded-bench',
            'later',
            'Bravada',
            'Bravada',
            9999,
            NOW()
          WHERE NOT EXISTS (
            SELECT 1 FROM ecommerce_listings
            WHERE UPPER(global_sku) = 'FIN-BRV-BCH-96X34' AND archived_at IS NULL
          )
        `;
      }
    });

    const after = await loadSnapshot(sql);
    const afterPlan = buildPlan(after);
    console.log("\n=== AFTER DIFF (remaining planned actions should be ~0) ===");
    console.log(JSON.stringify({
      archiveListings: afterPlan.archiveListingIds.length,
      syncOffSkus: afterPlan.syncOffSkus.length,
      launchLaterSkus: afterPlan.launchLaterSkus.length,
      heroPatches: afterPlan.heroPatches.length,
      bindPatches: afterPlan.bindPatches.length,
      brooklynParentKeySkus: afterPlan.brooklynParentKeySkus.length,
      mintBravadaBench: afterPlan.mintBravadaBench,
      notes: afterPlan.notes,
    }, null, 2));
    console.log("\nCOMMIT complete.");
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
