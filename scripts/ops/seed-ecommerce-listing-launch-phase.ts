/**
 * Idempotent seed: set ecommerce_listings.launch_phase from Mia's Initial
 * Products Launch (23 families → all size / L-R / single-double variants).
 *
 * - Matching family listings → 'phase_1'
 * - All other live listings → 'later'
 * NEVER mutates prices, descriptions, add-ons, or mia_approved.
 * NEVER flips DOWNSTREAM_MUTATIONS / *_LEDGER_MODE.
 *
 * Prerequisites: additive migration 0077 applied.
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/seed-ecommerce-listing-launch-phase.ts --dry-run
 *   npx dotenv -e .env.local -- tsx scripts/ops/seed-ecommerce-listing-launch-phase.ts --apply
 */
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import { inArray, isNull, sql } from "drizzle-orm";
import { closeDb, getDb } from "../../src/server/db/client";
import { ecommerce_listings } from "../../src/server/db/schema";
import {
  classifyListingsByMiaPhase1Launch,
  MIA_PHASE1_LAUNCH_FAMILY_LABELS,
  MIA_PHASE1_WEBSITE_FAMILY_KEYS,
} from "../../src/server/ecommerce/launch-phase";

const APPLY = process.argv.includes("--apply");

async function main() {
  console.log(
    `=== seed Mia Initial Launch launch_phase (${APPLY ? "APPLY" : "DRY-RUN"}) ===`,
  );
  console.log(
    `Mia families (${MIA_PHASE1_LAUNCH_FAMILY_LABELS.length}): ${MIA_PHASE1_LAUNCH_FAMILY_LABELS.join(", ")}`,
  );
  console.log(
    `Website-family keys (${MIA_PHASE1_WEBSITE_FAMILY_KEYS.length}): includes Single/Double chaise + Round Daybed`,
  );

  const db = getDb();
  const live = await db
    .select({
      id: ecommerce_listings.id,
      globalSku: ecommerce_listings.global_sku,
      wooSku: ecommerce_listings.woo_sku,
      productName: ecommerce_listings.product_name,
      storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
      launchPhase: ecommerce_listings.launch_phase,
    })
    .from(ecommerce_listings)
    .where(isNull(ecommerce_listings.archived_at));

  const classified = classifyListingsByMiaPhase1Launch(live);
  console.log(`Live listings: ${live.length}`);
  console.log(`Phase 1 (Mia roster): ${classified.phase1.length}`);
  console.log(`Later: ${classified.later.length}`);
  console.log(`Matched family keys: ${classified.matchedFamilyKeys.length}`);
  if (classified.missingFamilyKeys.length > 0) {
    console.log(
      `Missing family keys (no live listing yet): ${classified.missingFamilyKeys.join(", ")}`,
    );
  }
  for (const fam of classified.byFamily) {
    console.log(
      `  • ${fam.familyKey} → ${fam.skus.length} SKU(s): ${fam.skus.slice(0, 8).join(", ")}${fam.skus.length > 8 ? "…" : ""}`,
    );
  }

  // Spot-check watch items for Mia/Yardi review
  const watch = [
    "bravada daybed",
    "bravada round daybed",
    "bravada single chaise lounge",
    "bravada double chaise lounge",
    "ocean single chaise lounge",
    "ocean double chaise lounge",
    "t table",
    "fly table",
    "lido umbrella",
    "cantilever umbrella with base",
  ];
  console.log("\nWatch list coverage:");
  for (const key of watch) {
    const hit = classified.byFamily.find((f) => f.familyKey === key);
    console.log(
      hit
        ? `  ✓ ${key} (${hit.skus.length}): ${hit.skus.join(", ")}`
        : `  ✗ ${key} — NO LIVE LISTINGS`,
    );
  }

  const toPhase1 = classified.phase1.filter((r) => r.launchPhase !== "phase_1");
  const toLater = classified.later.filter((r) => r.launchPhase !== "later");
  console.log(
    `\nWrites needed: →phase_1=${toPhase1.length}, →later=${toLater.length}`,
  );

  if (!APPLY) {
    console.log("Dry-run complete. Re-run with --apply to write launch_phase only.");
    await closeDb();
    return;
  }

  if (toLater.length > 0) {
    await db
      .update(ecommerce_listings)
      .set({
        launch_phase: "later",
        updated_at: sql`now()`,
      })
      .where(
        inArray(
          ecommerce_listings.id,
          toLater.map((r) => r.id),
        ),
      );
  }

  if (toPhase1.length > 0) {
    await db
      .update(ecommerce_listings)
      .set({
        launch_phase: "phase_1",
        updated_at: sql`now()`,
      })
      .where(
        inArray(
          ecommerce_listings.id,
          toPhase1.map((r) => r.id),
        ),
      );
  }

  console.log(
    `Updated launch_phase only: ${toPhase1.length} → phase_1, ${toLater.length} → later (prices/descriptions/mia_approved untouched).`,
  );
  await closeDb();
}

main().catch(async (err) => {
  console.error(err);
  try {
    await closeDb();
  } catch {
    /* ignore */
  }
  process.exit(1);
});
