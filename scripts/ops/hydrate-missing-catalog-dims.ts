/**
 * NON-DESTRUCTIVE backfill for phase catalog-dims-pills-ssot-and-mia-resolution.
 *
 * Hydrates:
 *   - Recording-note scrubbing on product_name / marketing_description
 *   - storefront_display_title seeding (operator-custom or factory title-case)
 *   - product_archetype / geometry_shape inference
 *   - Numeric build dims from FGC text + SKU token parsing
 *   - Freight ship-profile derivation (unit tare only — never 45)
 *   - Photoshoot audit → mia_resolution_items (ambiguous_finish_bind)
 *   - Price-sibling conflict detection → mia_resolution_items (price_mismatch)
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/hydrate-missing-catalog-dims.ts --dry-run
 *   npx dotenv -e .env.local -- tsx scripts/ops/hydrate-missing-catalog-dims.ts --apply
 *
 * Default is dry-run unless --apply is present.
 */
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import { eq, isNull } from "drizzle-orm";
import { closeDb, getDb } from "../../src/server/db/client";
import {
  ecommerce_listings,
  finished_goods_catalog,
  catalog_ship_profiles,
  mia_resolution_items,
  ecommerce_finish_assets,
  finish_intake,
  sku_mappings,
} from "../../src/server/db/schema";
import {
  scrubRecordingNotes,
  isLikelyOperatorCustomTitle,
  deriveCleanFamilyTitle,
  RECORDING_NOTE_RE,
} from "../../src/server/ecommerce/title-clean";
import {
  parseFgcTextDim,
  parseSkuDimTokens,
  deriveFreightFromBuildDims,
  inferProductArchetype,
  inferGeometryShape,
  formatFgcTextDim,
  unitPackagingTareLb,
} from "../../src/server/ecommerce/build-dims";

const DRY_RUN = !process.argv.includes("--apply");
const UPDATED_BY = "hydrate-missing-catalog-dims";

type Summary = {
  dryRun: boolean;
  titlesSeeded: number;
  titlesDerived: number;
  dimsHydrated: number;
  freightDerived: number;
  notesScrubbed: number;
  miaQueued: number;
  photoshootUnbound: number;
  hydratedSkuCount: number;
};

const summary: Summary = {
  dryRun: DRY_RUN,
  titlesSeeded: 0,
  titlesDerived: 0,
  dimsHydrated: 0,
  freightDerived: 0,
  notesScrubbed: 0,
  miaQueued: 0,
  photoshootUnbound: 0,
  hydratedSkuCount: 0,
};

/** Set of global_skus that were touched. */
const touchedSkus = new Set<string>();

function isLocked(lockedFields: string[], field: string): boolean {
  return lockedFields.includes(field);
}

function numOrNull(v: string | null | undefined): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function main(): Promise<void> {
  console.log(`\n🔧 hydrate-missing-catalog-dims (${DRY_RUN ? "DRY-RUN" : "APPLY"})\n`);
  const db = getDb();

  // ── Load all live listings ──────────────────────────────────────
  const listings = await db
    .select()
    .from(ecommerce_listings)
    .where(isNull(ecommerce_listings.archived_at));

  console.log(`📦 ${listings.length} live ecommerce_listings loaded\n`);

  // ── Load all FGC rows (keyed by global_sku) ─────────────────────
  const fgcRows = await db.select().from(finished_goods_catalog);
  const fgcMap = new Map(fgcRows.map((r) => [r.global_sku, r]));

  // ── Load all ship profiles (keyed by global_sku) ────────────────
  const shipRows = await db.select().from(catalog_ship_profiles);
  const shipMap = new Map(shipRows.map((r) => [r.global_sku, r]));

  // ── Load existing open MIA items for dedup ──────────────────────
  const existingMia = await db
    .select({
      sku_a: mia_resolution_items.sku_a,
      conflict_type: mia_resolution_items.conflict_type,
      status: mia_resolution_items.status,
    })
    .from(mia_resolution_items)
    .where(eq(mia_resolution_items.status, "open"));

  const miaDedup = new Set(
    existingMia.map((r) => `${r.sku_a}::${r.conflict_type}`),
  );

  // ══════════════════════════════════════════════════════════════════
  // PASS 1 — Per-listing hydration
  // ══════════════════════════════════════════════════════════════════
  for (const listing of listings) {
    const fgc = fgcMap.get(listing.global_sku);
    const listingLocked: string[] = (listing.operator_locked_fields as string[]) ?? [];
    const fgcLocked: string[] = (fgc?.operator_locked_fields as string[]) ?? [];
    const allLocked = [...listingLocked, ...fgcLocked];

    const listingUpdates: Record<string, unknown> = {};
    const fgcUpdates: Record<string, unknown> = {};

    // ── 3a: Scrub recording notes ───────────────────────────────
    // NEVER rewrite product_name (unique workbook key) — collisions are fatal.
    // Scrub into storefront_display_title + marketing_description only.
    const scrubbedName = scrubRecordingNotes(listing.product_name);
    const scrubbedDesc = scrubRecordingNotes(listing.marketing_description);
    const nameHadNotes = Boolean(
      scrubbedName && scrubbedName !== listing.product_name,
    );
    if (nameHadNotes) {
      summary.notesScrubbed++;
      if (
        !listing.storefront_display_title?.trim() &&
        !isLocked(allLocked, "storefront_display_title")
      ) {
        listingUpdates.storefront_display_title = scrubbedName;
      }
    }
    if (listing.marketing_description && scrubbedDesc !== listing.marketing_description) {
      listingUpdates.marketing_description = scrubbedDesc;
      summary.notesScrubbed++;
    }

    // Use scrubbed name for downstream title logic
    const cleanName = scrubbedName || listing.product_name;

    // ── 3b: Seed storefront_display_title from operator-custom name ─
    if (
      !listing.storefront_display_title?.trim() &&
      !isLocked(allLocked, "storefront_display_title") &&
      isLikelyOperatorCustomTitle(cleanName)
    ) {
      listingUpdates.storefront_display_title = cleanName;
      const newLockedFields = [...listingLocked];
      if (!newLockedFields.includes("storefront_display_title")) {
        newLockedFields.push("storefront_display_title");
      }
      listingUpdates.operator_locked_fields = newLockedFields;
      summary.titlesSeeded++;
    }

    // ── 3c: Derive clean title from ALL-CAPS factory name ───────
    if (
      !listing.storefront_display_title?.trim() &&
      !listingUpdates.storefront_display_title &&
      !isLocked(allLocked, "storefront_display_title")
    ) {
      const derived = deriveCleanFamilyTitle(cleanName);
      if (derived && derived !== cleanName) {
        listingUpdates.storefront_display_title = derived;
        summary.titlesDerived++;
      }
    }

    // ── 3d: Infer product_archetype / geometry_shape ────────────
    if (!listing.product_archetype && !isLocked(allLocked, "product_archetype")) {
      const archetype = inferProductArchetype({
        productName: cleanName,
        globalSku: listing.global_sku,
        collectionLabel: listing.collection_label,
      });
      listingUpdates.product_archetype = archetype;
    }

    if (!listing.geometry_shape && !isLocked(allLocked, "geometry_shape")) {
      const shape = inferGeometryShape({
        productName: cleanName,
        globalSku: listing.global_sku,
        diameterIn: fgc ? numOrNull(fgc.diameter_in) : null,
        widthIn: fgc ? numOrNull(fgc.overall_width_in) : null,
        depthIn: fgc ? numOrNull(fgc.overall_depth_in) : null,
      });
      listingUpdates.geometry_shape = shape;
    }

    // ── 3e: Parse FGC text dims → numeric build dims ────────────
    if (fgc) {
      // length → overall_width_in
      if (numOrNull(fgc.overall_width_in) == null && !isLocked(allLocked, "overall_width_in")) {
        const parsed = parseFgcTextDim(fgc.length);
        if (parsed != null) {
          fgcUpdates.overall_width_in = String(parsed);
          summary.dimsHydrated++;
        }
      }
      // depth → overall_depth_in
      if (numOrNull(fgc.overall_depth_in) == null && !isLocked(allLocked, "overall_depth_in")) {
        const parsed = parseFgcTextDim(fgc.depth);
        if (parsed != null) {
          fgcUpdates.overall_depth_in = String(parsed);
          summary.dimsHydrated++;
        }
      }
      // height → overall_height_in
      if (numOrNull(fgc.overall_height_in) == null && !isLocked(allLocked, "overall_height_in")) {
        const parsed = parseFgcTextDim(fgc.height);
        if (parsed != null) {
          fgcUpdates.overall_height_in = String(parsed);
          summary.dimsHydrated++;
        }
      }
      // sit_height → seat_height_in
      if (numOrNull(fgc.seat_height_in) == null && !isLocked(allLocked, "seat_height_in")) {
        const parsed = parseFgcTextDim(fgc.sit_height);
        if (parsed != null) {
          fgcUpdates.seat_height_in = String(parsed);
          summary.dimsHydrated++;
        }
      }
      // arm_height → arm_height_in
      if (numOrNull(fgc.arm_height_in) == null && !isLocked(allLocked, "arm_height_in")) {
        const parsed = parseFgcTextDim(fgc.arm_height);
        if (parsed != null) {
          fgcUpdates.arm_height_in = String(parsed);
          summary.dimsHydrated++;
        }
      }
      // weight → net_weight_lbs
      if (numOrNull(fgc.net_weight_lbs) == null && !isLocked(allLocked, "net_weight_lbs")) {
        const wText = fgc.weight?.replace(/\s*lbs?\s*/i, "").trim() ?? "";
        const parsed = parseFgcTextDim(wText);
        if (parsed != null) {
          fgcUpdates.net_weight_lbs = String(parsed);
          summary.dimsHydrated++;
        }
      }

      // ── 3f: Parse SKU tokens into empty numeric dims ──────────
      const skuSources = [listing.global_sku, listing.woo_sku, cleanName].filter(Boolean) as string[];
      for (const src of skuSources) {
        const tokens = parseSkuDimTokens(src);
        if (!tokens) continue;

        if (
          tokens.width != null &&
          numOrNull(fgcUpdates.overall_width_in as string | undefined ?? fgc.overall_width_in) == null &&
          !isLocked(allLocked, "overall_width_in")
        ) {
          fgcUpdates.overall_width_in = String(tokens.width);
          summary.dimsHydrated++;
        }
        if (
          tokens.depth != null &&
          numOrNull(fgcUpdates.overall_depth_in as string | undefined ?? fgc.overall_depth_in) == null &&
          !isLocked(allLocked, "overall_depth_in")
        ) {
          fgcUpdates.overall_depth_in = String(tokens.depth);
          summary.dimsHydrated++;
        }
        if (
          tokens.height != null &&
          numOrNull(fgcUpdates.overall_height_in as string | undefined ?? fgc.overall_height_in) == null &&
          !isLocked(allLocked, "overall_height_in")
        ) {
          fgcUpdates.overall_height_in = String(tokens.height);
          summary.dimsHydrated++;
        }
        if (
          tokens.diameter != null &&
          numOrNull(fgcUpdates.diameter_in as string | undefined ?? fgc.diameter_in) == null &&
          !isLocked(allLocked, "diameter_in")
        ) {
          fgcUpdates.diameter_in = String(tokens.diameter);
          summary.dimsHydrated++;
        }
        break; // first successful source wins
      }
    }

    // ── 3g: Freight ship profile derivation ─────────────────────
    const ship = shipMap.get(listing.global_sku);
    const resolvedFgc = fgc
      ? {
          overall_width_in: (fgcUpdates.overall_width_in as string | undefined) ?? fgc.overall_width_in,
          overall_depth_in: (fgcUpdates.overall_depth_in as string | undefined) ?? fgc.overall_depth_in,
          overall_height_in: (fgcUpdates.overall_height_in as string | undefined) ?? fgc.overall_height_in,
          diameter_in: (fgcUpdates.diameter_in as string | undefined) ?? fgc.diameter_in,
          net_weight_lbs: (fgcUpdates.net_weight_lbs as string | undefined) ?? fgc.net_weight_lbs,
        }
      : null;

    if (resolvedFgc) {
      const hasWidthOrDiam =
        numOrNull(resolvedFgc.overall_width_in) != null || numOrNull(resolvedFgc.diameter_in) != null;
      const shipMissing =
        !ship ||
        (numOrNull(ship.length_in) == null &&
          numOrNull(ship.width_in) == null &&
          numOrNull(ship.height_in) == null &&
          numOrNull(ship.weight_lb) == null);
      const freightNotLocked =
        !isLocked(allLocked, "freight_length_in") &&
        !isLocked(allLocked, "freight_width_in") &&
        !isLocked(allLocked, "freight_height_in") &&
        !isLocked(allLocked, "freight_weight_lb");

      if (shipMissing && hasWidthOrDiam && freightNotLocked) {
        const freight = deriveFreightFromBuildDims({
          overallWidthIn: numOrNull(resolvedFgc.overall_width_in),
          overallDepthIn: numOrNull(resolvedFgc.overall_depth_in),
          overallHeightIn: numOrNull(resolvedFgc.overall_height_in),
          diameterIn: numOrNull(resolvedFgc.diameter_in),
          netWeightLbs: numOrNull(resolvedFgc.net_weight_lbs),
        });

        if (freight.lengthIn > 0 || freight.widthIn > 0 || freight.heightIn > 0) {
          if (!DRY_RUN) {
            await db
              .insert(catalog_ship_profiles)
              .values({
                global_sku: listing.global_sku,
                length_in: String(freight.lengthIn),
                width_in: String(freight.widthIn),
                height_in: String(freight.heightIn),
                weight_lb: String(freight.weightLb),
                freight_auto_derived: true,
                updated_at: new Date(),
              })
              .onConflictDoUpdate({
                target: catalog_ship_profiles.global_sku,
                set: {
                  length_in: String(freight.lengthIn),
                  width_in: String(freight.widthIn),
                  height_in: String(freight.heightIn),
                  weight_lb: String(freight.weightLb),
                  freight_auto_derived: true,
                  updated_at: new Date(),
                },
              });
          }
          summary.freightDerived++;
          touchedSkus.add(listing.global_sku);
        }
      }
    }

    // ── Flush listing updates ───────────────────────────────────
    if (Object.keys(listingUpdates).length > 0) {
      listingUpdates.updated_at = new Date();
      if (!DRY_RUN) {
        await db
          .update(ecommerce_listings)
          .set(listingUpdates)
          .where(eq(ecommerce_listings.id, listing.id));
      }
      touchedSkus.add(listing.global_sku);
    }

    // ── Flush FGC updates ───────────────────────────────────────
    if (fgc && Object.keys(fgcUpdates).length > 0) {
      fgcUpdates.updated_at = new Date();
      fgcUpdates.updated_by = UPDATED_BY;
      if (!DRY_RUN) {
        await db
          .update(finished_goods_catalog)
          .set(fgcUpdates)
          .where(eq(finished_goods_catalog.global_sku, listing.global_sku));
      }
      touchedSkus.add(listing.global_sku);
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // PASS 2 — Photoshoot audit (WS4)
  // ══════════════════════════════════════════════════════════════════
  const certifiedIntake = await db
    .select()
    .from(finish_intake)
    .where(eq(finish_intake.status, "certified"));

  const finishAssets = await db.select().from(ecommerce_finish_assets);
  const assetMap = new Map(finishAssets.map((a) => [a.sku, a]));

  for (const intake of certifiedIntake) {
    if (!intake.canonical_sku) continue;

    const asset = assetMap.get(intake.canonical_sku);
    const miaKey = `${intake.canonical_sku}::ambiguous_finish_bind`;

    const needsMia =
      !asset ||
      asset.source_type === "synthetic_fallback" ||
      asset.quality_status !== "photoshoot_verified";

    if (needsMia && !miaDedup.has(miaKey)) {
      if (!DRY_RUN) {
        await db.insert(mia_resolution_items).values({
          conflict_type: "ambiguous_finish_bind",
          sku_a: intake.canonical_sku,
          finish_key: intake.source_key,
          title: `Finish bind needed: ${intake.canonical_sku}`,
          why: !asset
            ? "No ecommerce_finish_assets row for certified intake"
            : asset.source_type === "synthetic_fallback"
              ? "Asset is synthetic fallback, needs photoshoot binding"
              : "Asset quality_status is not photoshoot_verified",
          option_a: {
            intake_id: intake.id,
            source_key: intake.source_key,
            texture_2048_url: intake.texture_2048_url,
          },
          option_b: asset
            ? {
                asset_sku: asset.sku,
                source_type: asset.source_type,
                quality_status: asset.quality_status,
                texture_2k_url: asset.texture_2k_url,
              }
            : {},
          status: "open",
        });
      }
      miaDedup.add(miaKey);
      summary.miaQueued++;
      summary.photoshootUnbound++;
    }

    // If asset exists but texture is synthetic while intake has texture_2048_url
    if (
      asset &&
      asset.source_type === "synthetic_fallback" &&
      intake.texture_2048_url
    ) {
      const bindKey = `${intake.canonical_sku}::ambiguous_finish_bind`;
      if (!miaDedup.has(bindKey)) {
        // Already queued above in the needsMia branch
      }
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // PASS 3 — Price conflict detection (sibling -LS/-RS)
  // ══════════════════════════════════════════════════════════════════
  const priceGroups = new Map<string, Array<{ sku: string; wooSku: string | null; price: number }>>();

  for (const listing of listings) {
    if (listing.aluminum_msrp == null) continue;
    const price = Number(listing.aluminum_msrp);
    if (!Number.isFinite(price)) continue;

    // Strip -LS/-RS suffix for grouping
    const baseSku = (listing.global_sku ?? "").replace(/-[LR]S$/i, "");
    const baseWoo = (listing.woo_sku ?? "").replace(/-[LR]S$/i, "");
    const groupKey = baseSku || baseWoo;
    if (!groupKey) continue;

    if (!priceGroups.has(groupKey)) priceGroups.set(groupKey, []);
    priceGroups.get(groupKey)!.push({
      sku: listing.global_sku,
      wooSku: listing.woo_sku,
      price,
    });
  }

  for (const [groupKey, siblings] of Array.from(priceGroups.entries())) {
    if (siblings.length < 2) continue;

    const prices = siblings.map((s) => s.price);
    const minP = Math.min(...prices);
    const maxP = Math.max(...prices);

    if (maxP - minP > 1) {
      // Check each pair for existing MIA
      const skuA = siblings[0]!.sku;
      const skuB = siblings[1]!.sku;
      const miaKey = `${skuA}::price_mismatch`;

      if (!miaDedup.has(miaKey)) {
        if (!DRY_RUN) {
          await db.insert(mia_resolution_items).values({
            conflict_type: "price_mismatch",
            sku_a: skuA,
            sku_b: skuB,
            title: `Price mismatch: ${groupKey} siblings ($${minP} vs $${maxP})`,
            why: `Sibling SKUs (stripping -LS/-RS) have aluminum_msrp differing by >$1: $${minP} vs $${maxP}`,
            option_a: { sku: skuA, aluminum_msrp: siblings[0]!.price },
            option_b: { sku: skuB, aluminum_msrp: siblings[1]!.price },
            status: "open",
          });
        }
        miaDedup.add(miaKey);
        summary.miaQueued++;
      }
    }
  }

  // ── Final summary ───────────────────────────────────────────────
  summary.hydratedSkuCount = touchedSkus.size;
  console.log("\n" + JSON.stringify(summary, null, 2) + "\n");
}

main()
  .catch((err) => {
    console.error("❌ Fatal:", err);
    process.exit(1);
  })
  .finally(async () => {
    await closeDb();
  });
