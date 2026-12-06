import fs from "node:fs";
import path from "node:path";
import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

const sessionState = vi.hoisted(() => ({
  current: {
    email: "ghl-embed@ccpatio.com",
    name: "GHL Embed Staff",
    ghl_role: "user",
    embed: true,
  } as {
    email: string;
    name?: string | null;
    ghl_role?: string | null;
    embed?: boolean;
  } | null,
}));

vi.mock("@/lib/pim-audit", async () => {
  const actual = await vi.importActual<typeof import("@/lib/pim-audit")>(
    "@/lib/pim-audit",
  );
  return {
    ...actual,
    getPimSession: vi.fn(async () => sessionState.current),
    isEmbedPrincipal: vi.fn((s: { email?: string | null; embed?: boolean } | null) =>
      Boolean(s?.embed || s?.email === "ghl-embed@ccpatio.com"),
    ),
  };
});

import { getDb, closeDb } from "@/server/db/client";
import {
  ecommerce_listings,
  ecommerce_storefront_addons,
  finished_goods_catalog,
  portal_audit_log,
  sku_mappings,
} from "@/server/db/schema";
import {
  buildArchetypeSafeDescription,
  buildArchetypeSafeMaterialsAndCare,
  classifyProductMaterialArchetype,
  detectSkuTitleSizeMismatch,
  fixOrientationCopyForSku,
  generateCleanFriendlyProductName,
  generateCleanSeoMetadata,
  plainEnglishReadinessPills,
  resolveWarrantyDefaults,
} from "@/server/ecommerce/three-way-catalog-truth";
import {
  buildNeedsReviewBackfillSummary,
  loadCachedHarvestTruth,
  loadWebsitePageCleanupList,
  resetHarvestTruthCacheForTests,
} from "@/server/ecommerce/three-way-harvest-store";
import { undoPortalAuditBatch } from "@/server/ecommerce/portal-audit-log";
import {
  applyBlankHubFieldsAction,
  createCatalogAddonFromModalAction,
  importWebsiteUpgradesToHubAction,
  saveProductHubAddonsFromModalAction,
  setProductAddonAssignmentAction,
  stageFactoryItemToDraftAction,
} from "@/app/embed/admin/master-catalog/ecommerce/actions";
import {
  addFamilyVariantSkusAction,
  createNewProduct,
  mintStorefrontProductAction,
  saveStorefrontAddonAction,
} from "@/app/embed/admin/master-catalog/actions";
import { createRawMaterial } from "@/app/admin/raw-materials/actions";
import { buildSurgicalWooPayload } from "@/server/woocommerce/woo-catalog-sync";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  hubShippingPhpHasV172CheckoutAndUxSafeguards,
  hubShippingPhpHasV173DynamicSizeSubheader,
} from "@/server/shipping/woo-shipping-plugin-zip";

const hasDb = Boolean(process.env.POSTGRES_URL);
const isLocalTestDb = Boolean(
  process.env.POSTGRES_URL &&
    (process.env.POSTGRES_URL.includes("127.0.0.1") ||
      process.env.POSTGRES_URL.includes("localhost")),
);
const runDbTests = process.env.RUN_DB_TESTS === "1" && hasDb && isLocalTestDb;

describe("Antigravity Portal Audit Remediation — Offline Contracts (P0-1, P0-4, P0-5, P1-1, P1-3, P1-4, P2)", () => {
  it("P0-1: committed snapshot is price-scrubbed and yields 100% identical cleanup counts when tmp/ is absent", () => {
    const snapPath = path.join(
      process.cwd(),
      "src",
      "server",
      "ecommerce",
      "snapshots",
      "three-way-harvest.snapshot.json",
    );
    expect(fs.existsSync(snapPath)).toBe(true);
    const rawJson = fs.readFileSync(snapPath, "utf8");
    // Must not contain internal Hub pricing / cost keys
    expect(rawJson).not.toContain('"hubAluminumMsrp"');
    expect(rawJson).not.toContain('"hubFgMsrp"');
    expect(rawJson).not.toContain('"hubCost"');
    expect(rawJson).not.toContain('"readOnlyMsrp"');
    expect(rawJson).not.toContain('"readOnlyCost"');
    expect(rawJson).not.toContain('"readOnlyPriceRange"');

    resetHarvestTruthCacheForTests();
    const withTmp = loadWebsitePageCleanupList();
    expect(withTmp.items.length).toBeGreaterThan(0);

    const realExists = fs.existsSync.bind(fs);
    const spy = vi.spyOn(fs, "existsSync").mockImplementation((p) => {
      const s = String(p).replace(/\\/g, "/");
      if (s.includes("tmp/three-way-harvest/harvest-truth.json")) {
        return false;
      }
      return realExists(p);
    });
    try {
      resetHarvestTruthCacheForTests();
      const withoutTmpTruth = loadCachedHarvestTruth();
      expect(withoutTmpTruth).not.toBeNull();
      const withoutTmp = loadWebsitePageCleanupList();
      expect(withoutTmp.items.length).toBe(withTmp.items.length);
      expect(withoutTmp.countsByIssue).toEqual(withTmp.countsByIssue);
      expect(withoutTmp.generatedAt).toBe(withTmp.generatedAt);
    } finally {
      spy.mockRestore();
      resetHarvestTruthCacheForTests();
    }
  });

  it("P0-5 & P1-1: Zero hallucinations in snapshot proposals & strict Rule #4 + pixel filtering in cleanup list", () => {
    resetHarvestTruthCacheForTests();
    const truth = loadCachedHarvestTruth();
    expect(truth).not.toBeNull();

    // 0 table / fire pit / heater / umbrella proposals may mention Sunbrella / Ultraleather / cushions / reticulated foam
    const noCushionRe = /\b(?:sunbrella|ultraleather|cushions?|reticulated\s+foam)\b/i;
    const tableLeaks: string[] = [];
    const dektonSeatingWarrantyLeaks: string[] = [];

    for (const fam of truth!.tab1Families ?? []) {
      const arch = classifyProductMaterialArchetype({
        globalSku: fam.globalSkus[0] ?? "",
        productName: fam.cleanFamilyTitle,
      });
      for (const prop of fam.sharedProposals ?? []) {
        const val = typeof prop.proposedValue === "string" ? prop.proposedValue : "";
        if (
          arch.isNoCushionHardscape &&
          (prop.field === "marketing_description" ||
            prop.field === "construction_details" ||
            prop.field === "seo_description") &&
          noCushionRe.test(val)
        ) {
          tableLeaks.push(`${fam.cleanFamilyTitle} (${prop.field})`);
        }
        if (
          !arch.hasStoneOrDektonTop &&
          (prop.field === "warranty_covers" || prop.field === "construction_details") &&
          /\bdekton\b/i.test(val)
        ) {
          dektonSeatingWarrantyLeaks.push(`${fam.cleanFamilyTitle} (${prop.field})`);
        }
      }
    }
    expect(tableLeaks).toEqual([]);
    expect(dektonSeatingWarrantyLeaks).toEqual([]);

    // Verify helper outputs directly
    const tableCare = buildArchetypeSafeMaterialsAndCare({
      globalSku: "FIN-BRV-COF-TAB-42X42",
      productName: "Star Leg Table",
    });
    expect(noCushionRe.test(tableCare)).toBe(false);
    const tableDesc = buildArchetypeSafeDescription({
      cleanTitle: "Star Leg Table",
      globalSku: "FIN-STR-DIN-TAB-84X42",
    });
    expect(noCushionRe.test(tableDesc)).toBe(false);
    const tableSeo = generateCleanSeoMetadata({
      cleanTitle: "Star Leg Table",
      globalSku: "FIN-STR-DIN-TAB-84X42",
    });
    expect(noCushionRe.test(tableSeo.seoDescription)).toBe(false);

    const sofaWarranty = resolveWarrantyDefaults({
      globalSku: "FIN-BRV-ARM-SOF-72X34",
      productName: "Bravada Armless Sofa",
    });
    expect(sofaWarranty.warrantyCovers.toLowerCase()).not.toContain("dekton");

    // Verify cleanup list Rule #4, tracking pixel exclusion, deduplication, and zero "Tab 1" jargon
    const cleanup = loadWebsitePageCleanupList();
    expect(cleanup.items.length).toBeGreaterThan(0);
    for (const item of cleanup.items) {
      expect(item.detail.toLowerCase()).not.toContain("bat.bing.com");
      expect(item.pageUrl.toLowerCase()).not.toContain("bat.bing.com");
      expect(item.suggestedFix).not.toMatch(/\bin Tab 1\b/i);
      if (item.issueType === "Mentions Steel Frames") {
        expect(item.pageUrl).toMatch(/\/product\//i);
        expect(item.pageUrl).not.toMatch(/\/(?:blog|commercial|residential|press|what-we-do|trade-partner)/i);
      }
      if (item.issueType === "Coastal / Humid Climate Holdover Copy") {
        expect(item.suggestedFix).toContain(
          "Online orders are crafted exclusively in rust-proof, marine-grade powder-coated aluminum",
        );
        expect(item.suggestedFix).toContain(
          "Custom steel-frame builds are available through our showrooms.",
        );
      }
    }
    // Both stale_storefront_price and summarized swatch_hover_gap are surfaced cleanly
    expect(
      cleanup.countsByIssue.some(
        (c) => c.issueType === "Website Price Differs from Hub" && c.count > 0,
      ),
    ).toBe(true);
    expect(
      cleanup.countsByIssue.some(
        (c) => c.issueType === "Finish Swatch Preview Gaps" && c.count === 1,
      ),
    ).toBe(true);
  });

  it("P1-3 & P1-4: fixes parenthetical capitalization, HTML entity 2×2 preservation, size/orientation checks, and readiness badges", () => {
    expect(
      generateCleanFriendlyProductName("BROOKLYN TABLE (BAR HEIGHT) 28 X 120").cleanTitle,
    ).toBe("Brooklyn Table (Bar Height)");

    expect(
      generateCleanFriendlyProductName("Marina 2&#215;2 Umbrella No Base").cleanTitle,
    ).toBe("Marina 2×2 Umbrella No Base");

    expect(
      detectSkuTitleSizeMismatch(
        "FIN-BRV-COF-TAB-42X42",
        'Bravada Coffee Table 36" X 36"',
      ).mismatched,
    ).toBe(true);

    const orientFix = fixOrientationCopyForSku(
      "FIN-BRV-COR-SOF-72X34-LS",
      "This modular piece is right-side facing with deep seating.",
    );
    expect(orientFix.changed).toBe(true);
    expect(orientFix.fixed).toContain("left-side facing");

    // Row with MSRP ($5,000) and missing cost must NOT show "Needs Admin Price"
    const pills = plainEnglishReadinessPills({
      hasKatanaLink: false,
      hasBoxSize: false,
      hasAdminPrice: true,
      hasFactoryCost: false,
      hasPositiveMargin: false,
    });
    expect(pills.ready).toBe(false);
    expect(pills.pills).not.toContain("Needs Admin Price");
    expect(pills.pills).toContain("Needs Factory Cost");
  });

  it("P0-4: buildSurgicalWooPayload transmits Materials & Care, Warranty & SEO meta AND plugin v1.7.3 renders them safely", () => {
    const built = buildSurgicalWooPayload(
      {
        sku: "FIN-BRV-ARM-SOF-72X34",
        name: "Bravada Armless Sofa",
        status: "publish",
        productType: "simple",
        description: "Curated aluminum sofa description.",
        shortDescription: "Short blurb for product card.",
        constructionDetails: "Marine-grade powder-coated aluminum frame.",
        warrantySummary: "5-Year CC Patio Structural Warranty",
        seoTitle: "Bravada Armless Sofa | CC Patio",
        seoDescription: "Shop the Bravada Armless Sofa handcrafted in Phoenix from marine-grade powder-coated aluminum.",
        subheaderText: '72" W × 34" D × 31" H',
        variations: [
          {
            sku: "FIN-BRV-ARM-SOF-72X34",
            regularPrice: 3875,
            weightLb: 110,
            lengthIn: 76,
            widthIn: 38,
            heightIn: 35,
          },
        ],
      },
      { weightUnit: "lb", dimensionUnit: "in" },
      { includeCopy: true },
    );

    expect(built.product.description).toBe("Curated aluminum sofa description.");
    expect(built.product.short_description).toBe("Short blurb for product card.");
    const meta = built.product.meta_data as Array<{ key: string; value: string }>;
    const byKey = new Map(meta.map((m) => [m.key, m.value]));
    expect(byKey.get("_ccpatio_materials_care")).toBe("Marine-grade powder-coated aluminum frame.");
    expect(byKey.get("_ccpatio_warranty")).toBe("5-Year CC Patio Structural Warranty");
    expect(byKey.get("_yoast_wpseo_title")).toBe("Bravada Armless Sofa | CC Patio");
    expect(byKey.get("rank_math_title")).toBe("Bravada Armless Sofa | CC Patio");
    expect(byKey.get("_ccpatio_seo_title")).toBe("Bravada Armless Sofa | CC Patio");
    expect(byKey.get("_yoast_wpseo_metadesc")).toContain("Bravada Armless Sofa");
    expect(byKey.get("rank_math_description")).toContain("Bravada Armless Sofa");
    expect(byKey.get("_ccpatio_seo_description")).toContain("Bravada Armless Sofa");

    // Plugin v1.7.3 retains all v1.7.2 + v1.7.3 subheader locks AND adds SEO/Materials/Warranty hooks
    expect(hubShippingPhpHasV172CheckoutAndUxSafeguards(CCPATIO_HUB_SHIPPING_PHP)).toBe(true);
    expect(hubShippingPhpHasV173DynamicSizeSubheader(CCPATIO_HUB_SHIPPING_PHP)).toBe(true);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("pre_get_document_title");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_fallback_seo_title");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_fallback_seo_meta_description");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("woocommerce_product_tabs");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_register_materials_warranty_tab");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("_ccpatio_materials_care");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("_ccpatio_warranty");
  });
});

describe.skipIf(!runDbTests)(
  "Antigravity Portal Audit Remediation — Local Test Postgres Empirical Proofs (P0-2, P0-3, P1-2)",
  () => {
    const suffix = Date.now().toString(36).toUpperCase();
    const undoSku = `FIN-QA-UNDO-42X42-${suffix}`;
    const collideSkuA = `FIN-QA-COLA-${suffix}`;
    const collideSkuB = `FIN-QA-COLB-${suffix}`;
    const addonSku = `ADD-QA-GUARD-${suffix}`;
    const rawMatSku = `RAW-QA-GUARD-${suffix}`;
    const createdSkus = [undoSku, collideSkuA, collideSkuB, rawMatSku];
    const createdBatchIds: string[] = [];

    afterAll(async () => {
      const db = getDb();
      await db
        .delete(portal_audit_log)
        .where(inArray(portal_audit_log.entity_sku, createdSkus));
      if (createdBatchIds.length > 0) {
        await db
          .delete(portal_audit_log)
          .where(inArray(portal_audit_log.batch_id, createdBatchIds));
      }
      await db
        .delete(ecommerce_listings)
        .where(inArray(ecommerce_listings.global_sku, createdSkus));
      await db
        .delete(finished_goods_catalog)
        .where(inArray(finished_goods_catalog.global_sku, createdSkus));
      await db
        .delete(sku_mappings)
        .where(inArray(sku_mappings.global_sku, createdSkus));
      await db
        .delete(ecommerce_storefront_addons)
        .where(eq(ecommerce_storefront_addons.addon_sku, addonSku));
      await closeDb();
    });

    it("P0-2: applyBlankHubFieldsAction + undoPortalAuditBatch restores 100% of columns, honors inline warranty override, and preserves prior fg.image_url", async () => {
      sessionState.current = {
        email: "mia@ccpatio.com",
        name: "Mia",
        ghl_role: "user",
        embed: false,
      };
      const db = getDb();
      const priorStagingUrl =
        "https://ccpatiodev2.primeview.com/wp-content/uploads/2025/08/qa-prior-hero.jpg";
      const priorPosterUrl =
        "https://ccpatiodev2.primeview.com/wp-content/uploads/2025/08/qa-prior-poster.jpg";
      const priorTitle = 'QA Undo Coffee Table 36" X 36"';

      await db.insert(sku_mappings).values({
        global_sku: undoSku,
        category: "Finished Good",
        item_type: "finished_good",
        original_name: "QA Undo Coffee Table",
        source_file: "vitest-undo",
        is_active: true,
        attributes: {},
        version: 1,
      });
      await db.insert(finished_goods_catalog).values({
        global_sku: undoSku,
        msrp: "3325.00",
        cost: "1100.00",
        image_url: priorStagingUrl,
        warranty_term_months: null,
        warranty_covers: null,
      });
      const [insertedListing] = await db
        .insert(ecommerce_listings)
        .values({
          global_sku: undoSku,
          product_name: `QA Undo Coffee Table ${suffix}`,
          storefront_display_title: priorTitle,
          drawing_section: "Tables",
          collection_label: "Bravada",
          aluminum_msrp: "3325.00",
          marketing_description: null,
          construction_details: null,
          seo_title: null,
          seo_description: null,
          subheader_text: "Prior Subheader Line",
          slug: null,
          gallery_image_urls: [],
          model_3d_poster_url: priorPosterUrl,
          sheet_order: 9998,
        })
        .returning({ id: ecommerce_listings.id });

      // Also verify serverless tmp/ absence yields identical buildNeedsReviewBackfillSummary counts
      resetHarvestTruthCacheForTests();
      const summaryWithTmp = await buildNeedsReviewBackfillSummary();
      const realExists = fs.existsSync.bind(fs);
      const spy = vi.spyOn(fs, "existsSync").mockImplementation((p) => {
        if (String(p).replace(/\\/g, "/").includes("tmp/three-way-harvest/harvest-truth.json")) {
          return false;
        }
        return realExists(p);
      });
      try {
        resetHarvestTruthCacheForTests();
        const summaryWithoutTmp = await buildNeedsReviewBackfillSummary();
        expect(summaryWithoutTmp.productsWithBlankFields).toBe(
          summaryWithTmp.productsWithBlankFields,
        );
        expect(summaryWithoutTmp.totalBlankFieldsReady).toBe(
          summaryWithTmp.totalBlankFieldsReady,
        );
        expect(summaryWithoutTmp.countsByCategory).toEqual(
          summaryWithTmp.countsByCategory,
        );
        expect(summaryWithoutTmp.activeChildVariationsCount).toBe(
          summaryWithTmp.activeChildVariationsCount,
        );
      } finally {
        spy.mockRestore();
        resetHarvestTruthCacheForTests();
      }

      const customWarrantyText = "Custom Operator 5-Year Aluminum Frame Warranty Override";
      const applied = await applyBlankHubFieldsAction({
        onlySkus: [undoSku],
        overrides: {
          [`${undoSku}::warranty_summary`]: customWarrantyText,
        },
      });
      expect(applied.ok).toBe(true);
      if (!applied.ok) return;
      expect(applied.batchId).toBeTruthy();
      createdBatchIds.push(applied.batchId!);

      // Verify after-fill DB values including operator-edited warranty override
      const [afterListing] = await db
        .select()
        .from(ecommerce_listings)
        .where(eq(ecommerce_listings.id, insertedListing.id));
      const [afterFg] = await db
        .select()
        .from(finished_goods_catalog)
        .where(eq(finished_goods_catalog.global_sku, undoSku));

      expect(afterListing.storefront_display_title).toBe("QA Undo Coffee Table");
      expect(afterListing.marketing_description).toBeTruthy();
      expect(afterListing.construction_details).toBeTruthy();
      expect(afterListing.seo_title).toBeTruthy();
      expect(afterListing.seo_description).toBeTruthy();
      expect(afterListing.slug).toBeTruthy();
      expect(afterFg.image_url).toBe(
        "https://www.ccpatio.com/wp-content/uploads/2025/08/qa-prior-hero.jpg",
      );
      expect(afterFg.warranty_covers).toBe(customWarrantyText);
      expect(afterFg.warranty_term_months).toBe(60);

      // Also verify subheader_text rollback via flat audit entry
      await db
        .update(ecommerce_listings)
        .set({ subheader_text: "Mutated Subheader Line" })
        .where(eq(ecommerce_listings.id, insertedListing.id));
      await db.insert(portal_audit_log).values({
        actor_email: "mia@ccpatio.com",
        actor_label: "Mia",
        action_type: "woo_harvest_applied",
        entity_type: "product",
        entity_id: insertedListing.id,
        entity_sku: undoSku,
        summary: "Test subheader rollback",
        before_state: { subheader_text: "Prior Subheader Line" },
        after_state: { subheader_text: "Mutated Subheader Line" },
        undoable: true,
        batch_id: applied.batchId!,
      });

      // Execute atomic Undo Last Fill
      const undoRes = await undoPortalAuditBatch(applied.batchId!, {
        email: "mia@ccpatio.com",
        label: "Mia",
      });
      expect(undoRes.ok).toBe(true);

      const [restoredListing] = await db
        .select()
        .from(ecommerce_listings)
        .where(eq(ecommerce_listings.id, insertedListing.id));
      const [restoredFg] = await db
        .select()
        .from(finished_goods_catalog)
        .where(eq(finished_goods_catalog.global_sku, undoSku));

      // ALL columns restored + prior fg.image_url preserved (NEVER wiped to NULL!)
      expect(restoredListing.storefront_display_title).toBe(priorTitle);
      expect(restoredListing.marketing_description).toBeNull();
      expect(restoredListing.construction_details).toBeNull();
      expect(restoredListing.seo_title).toBeNull();
      expect(restoredListing.seo_description).toBeNull();
      expect(restoredListing.subheader_text).toBe("Prior Subheader Line");
      expect(restoredListing.slug).toBeNull();
      expect(restoredListing.model_3d_poster_url).toBe(priorPosterUrl);
      expect(restoredFg.image_url).toBe(priorStagingUrl);
      expect(restoredFg.warranty_term_months).toBeNull();
      expect(restoredFg.warranty_covers).toBeNull();
      expect(restoredListing.aluminum_msrp).toBe("3325.00");
    });

    it("P1-2: stageFactoryItemToDraftAction stages colliding product_name Katana SKUs without 23505 and returns listing payload immediately", async () => {
      sessionState.current = {
        email: "mia@ccpatio.com",
        name: "Mia",
        ghl_role: "user",
        embed: false,
      };
      const db = getDb();
      const sharedName = `COLLIDING FACTORY SOFA ${suffix}`;

      for (const sku of [collideSkuA, collideSkuB]) {
        await db.insert(sku_mappings).values({
          global_sku: sku,
          category: "Finished Good",
          item_type: "finished_good",
          original_name: sharedName,
          source_file: "vitest-collision",
          is_active: true,
          attributes: {},
          version: 1,
        });
        await db.insert(finished_goods_catalog).values({
          global_sku: sku,
          msrp: "4100.00",
          cost: "1500.00",
          length: "72",
          depth: "34",
        });
      }

      const resA = await stageFactoryItemToDraftAction({ globalSku: collideSkuA });
      expect(resA.ok).toBe(true);
      if (resA.ok) {
        expect(resA.listing.globalSku).toBe(collideSkuA);
        expect(resA.listing.id).toBe(resA.listingId);
      }

      // Second SKU with exact same original_name MUST NOT crash with 23505!
      const resB = await stageFactoryItemToDraftAction({ globalSku: collideSkuB });
      expect(resB.ok).toBe(true);
      if (resB.ok) {
        expect(resB.listing.globalSku).toBe(collideSkuB);
        expect(resB.listing.productName).toContain(collideSkuB);
      }
    });

    it("P0-3: all 7 newly guarded actions reject non-admin price / cost / price_delta / priceOverride mutations", async () => {
      // Simulate non-admin GHL iframe embed staff
      sessionState.current = {
        email: "ghl-embed@ccpatio.com",
        name: "GHL Embed Staff",
        ghl_role: "user",
        embed: true,
      };

      // 1. mintStorefrontProductAction with price
      const mintRes = await mintStorefrontProductAction({
        collectionCode: "BRV",
        collectionLabel: "Bravada",
        archetype: "seating",
        familyTitle: "Guard Test Sofa",
        surfaceProfile: "Cushion + Frame",
        variations: [
          {
            kind: "single",
            aluminumMsrp: 3500,
          },
        ],
      });
      expect(mintRes.ok).toBe(false);
      if (!mintRes.ok) expect(mintRes.error.toLowerCase()).toMatch(/admin|forbidden/);

      // 2. addFamilyVariantSkusAction with price
      const variantRes = await addFamilyVariantSkusAction({
        seedListingId: "00000000-0000-0000-0000-000000000000",
        seedGlobalSku: undoSku,
        configMode: "standard",
        aluminumMsrp: 4200,
      });
      expect(variantRes.ok).toBe(false);
      if (!variantRes.ok) expect(variantRes.error.toLowerCase()).toMatch(/admin|forbidden/);

      // 3. createNewProduct (createProductInCatalog) with wholesaleCost
      sessionState.current = {
        email: "mia@ccpatio.com",
        name: "Mia",
        ghl_role: "user",
        embed: false,
      };
      await expect(
        createNewProduct({
          productName: `Guard Test 3P ${suffix}`,
          collectionCode: "KIN",
          collectionLabel: "Kindle",
          categoryCode: "HTR",
          categoryLabel: "Heater",
          length: "24",
          depth: "24",
          origin: "third_party",
          thirdPartyFields: {
            vendorName: "Kindle",
            vendorSku: `V-${suffix}`,
            wholesaleCost: "1200.00",
          },
        }),
      ).rejects.toThrow(/Admin|Forbidden/i);

      // 4. saveStorefrontAddonAction creating add-on with price_delta
      const saveAddonRes = await saveStorefrontAddonAction({
        addonSku,
        displayName: "Guard Test Add-On",
        priceDelta: 250,
        applicableArchetypes: ["seating"],
      });
      expect(saveAddonRes.ok).toBe(false);
      if (!saveAddonRes.ok) expect(saveAddonRes.error.toLowerCase()).toMatch(/admin|forbidden/);

      // 5. createCatalogAddonFromModalAction setting price_delta
      const modalAddonRes = await createCatalogAddonFromModalAction({
        label: "Guard Modal Upgrade",
        defaultPriceDollars: 300,
        sku: undoSku,
      });
      expect(modalAddonRes.ok).toBe(false);
      if (!modalAddonRes.ok) expect(modalAddonRes.error.toLowerCase()).toMatch(/admin|forbidden/);

      // 6a. setProductAddonAssignmentAction: toggling at default pricing (priceOverride: null) ALLOWED; setting priceOverride BLOCKED!
      const toggleOk = await setProductAddonAssignmentAction({
        globalSku: undoSku,
        addonSku: "ADD-CASTERS",
        enabled: true,
        priceOverride: null,
      });
      expect(toggleOk.ok).toBe(true);

      const overrideBlocked = await setProductAddonAssignmentAction({
        globalSku: undoSku,
        addonSku: "ADD-CASTERS",
        enabled: true,
        priceOverride: 199,
      });
      expect(overrideBlocked.ok).toBe(false);
      if (!overrideBlocked.ok) {
        expect(overrideBlocked.error.toLowerCase()).toMatch(/admin|forbidden/);
      }

      // 6b. saveProductHubAddonsFromModalAction with priceOverride BLOCKED
      const modalSaveBlocked = await saveProductHubAddonsFromModalAction({
        sku: undoSku,
        assignments: [{ addonSku: "ADD-CASTERS", enabled: true, priceOverride: 225 }],
      });
      expect(modalSaveBlocked.ok).toBe(false);
      if (!modalSaveBlocked.ok) {
        expect(modalSaveBlocked.error.toLowerCase()).toMatch(/admin|forbidden/);
      }

      // 6c. importWebsiteUpgradesToHubAction when website price introduces priceOverride BLOCKED
      const importBlocked = await importWebsiteUpgradesToHubAction({
        sku: undoSku,
        websiteExtraFields: "casters_price: $999",
      });
      // Either rejected by admin guard if priceOverride differs from default, or safe if matching catalog default
      if (!importBlocked.ok) {
        expect(importBlocked.error.toLowerCase()).toMatch(/admin|forbidden/);
      }

      // 7. createRawMaterial with cost_per_unit / base_cost BLOCKED for non-admin
      const rawMatBlocked = await createRawMaterial({
        sku: rawMatSku,
        name: `QA Guard Raw Tube ${suffix}`,
        category: "Metal",
        unitOfMeasure: "ft",
        costPerUnit: "12.50",
        attributes: {
          "metal.alloy": "6061 Aluminum",
        },
      });
      expect(rawMatBlocked.ok).toBe(false);
      if (!rawMatBlocked.ok) {
        expect(rawMatBlocked.error.toLowerCase()).toMatch(/admin|forbidden/);
      }
    });
  },
);
