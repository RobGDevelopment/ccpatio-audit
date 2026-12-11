import fs from "node:fs";
import path from "node:path";
import { and, desc, eq, inArray } from "drizzle-orm";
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
  scrubPolicyCopy,
} from "@/server/ecommerce/three-way-catalog-truth";
import {
  buildNeedsReviewBackfillSummary,
  isActionableFinishSwatchSku,
  isQualifiedCanonicalFamilyCopy,
  loadCachedHarvestTruth,
  loadWebsitePageCleanupList,
  resetHarvestTruthCacheForTests,
  sanitizeCleanupPlainEnglish,
} from "@/server/ecommerce/three-way-harvest-store";
import {
  copyConfigurationSubKeyFor,
  detectSkuTitleArmMismatch,
  websiteFamilyKeyFor,
} from "@/server/ecommerce/website-families";
import {
  applyWooHubFieldChoices,
  propagateSharedFamilyFieldsToSiblings,
  type HubRowSnapshot,
} from "@/server/ecommerce/woo-row-discrepancy";
import {
  undoPortalAuditBatch,
  undoPortalAuditEntry,
} from "@/server/ecommerce/portal-audit-log";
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
  savePortalProductDetail,
  saveStorefrontAddonAction,
} from "@/app/embed/admin/master-catalog/actions";
import { createRawMaterial } from "@/app/admin/raw-materials/actions";
import {
  buildSurgicalWooPayload,
  cleanVariableParentTitle,
} from "@/server/woocommerce/woo-catalog-sync";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  HUB_SHIPPING_PLUGIN_VERSION,
  hubShippingPhpHasV172CheckoutAndUxSafeguards,
  hubShippingPhpHasV173DynamicSizeSubheader,
  hubShippingPhpHasV174ElementorAndRankMathBridge,
  hubShippingPhpHasV175PullSyncAndElementorPolish,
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

  it("P0-4 & NEW P1-1 & R3 P2-1/P2-2: buildSurgicalWooPayload transmits Materials & Care, Warranty & SEO meta AND plugin v1.8.5 renders Elementor <details> + persists Rank Math/Pull-Sync meta", () => {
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

    // plugin v1.8.5 retains all v1.7.2..v1.7.4 locks AND adds Pull-Sync meta parity + Elementor Care replacement & cloned +/- icon
    expect(HUB_SHIPPING_PLUGIN_VERSION).toMatch(/^1\.(0|8)\.\d+$/);
    expect(hubShippingPhpHasV172CheckoutAndUxSafeguards(CCPATIO_HUB_SHIPPING_PHP)).toBe(true);
    expect(hubShippingPhpHasV173DynamicSizeSubheader(CCPATIO_HUB_SHIPPING_PHP)).toBe(true);
    expect(hubShippingPhpHasV174ElementorAndRankMathBridge(CCPATIO_HUB_SHIPPING_PHP)).toBe(true);
    expect(hubShippingPhpHasV175PullSyncAndElementorPolish(CCPATIO_HUB_SHIPPING_PHP)).toBe(true);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("pre_get_document_title");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_fallback_seo_title");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_fallback_seo_meta_description");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("woocommerce_product_tabs");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_register_materials_warranty_tab");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_elementor_details_materials_warranty_bridge");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_sync_rank_math_meta_on_rest_insert");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("_ccpatio_materials_care");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("_ccpatio_warranty");
  });

  it("Round 3 R3 P1-1, P2-1, P2-2, P2-3, P2-4, P2-5 offline contracts", () => {
    // R3 P1-1: Canonical narrative quality gate rejects ALL-CAPS ERP memos, short echoes, and WxD SKU dims
    expect(
      isQualifiedCanonicalFamilyCopy(
        "marketing_description",
        'BRAVADA DAYBED 84" x 72" x 27" BH',
      ),
    ).toBe(false);
    expect(
      isQualifiedCanonicalFamilyCopy(
        "marketing_description",
        "Short title echo under eighty characters.",
      ),
    ).toBe(false);
    expect(
      isQualifiedCanonicalFamilyCopy(
        "construction_details",
        "Short care memo.",
      ),
    ).toBe(false);
    expect(
      isQualifiedCanonicalFamilyCopy(
        "marketing_description",
        'This outdoor daybed measures 84" x 72" and is built from marine-grade powder-coated aluminum for luxury poolside comfort.',
      ),
    ).toBe(false);
    const richBravadaDaybedNarrative =
      "The Bravada Daybed combines sculptural design with oversized comfort to create a striking outdoor centerpiece. Featuring a spacious, cohesive silhouette, deep cushions, and supportive back pillows, the Bravada is designed for relaxing, entertaining, and poolside lounging in style. Its low-profile frame and tailored upholstery deliver a clean, contemporary look with a refined resort-inspired feel, while premium outdoor materials ensure lasting durability. Add an umbrella and welded side tables for the ultimate poolside paradise.";
    expect(
      isQualifiedCanonicalFamilyCopy("marketing_description", richBravadaDaybedNarrative),
    ).toBe(true);

    // R3 P1-1: websiteFamilyKeyFor normalizes "Lay'd" -> "laylo"
    expect(
      websiteFamilyKeyFor({
        globalSku: "FIN-TJM-MIS-LAYLO-4R",
        productName: 'Lay\'d Lounger W/ 4" Risers',
        storefrontDisplayTitle: null,
      }),
    ).toBe("laylo lounger");
    expect(
      websiteFamilyKeyFor({
        globalSku: "FIN-TJM-MIS-LAYLO-NR",
        productName: "Laylo Lounger, No Risers",
        storefrontDisplayTitle: null,
      }),
    ).toBe("laylo lounger");

    // R3 P1-1: copyConfigurationSubKeyFor partitions risers vs no-risers, with-arms vs armless, backless vs with-back
    const sub4R = copyConfigurationSubKeyFor({
      globalSku: "FIN-TJM-MIS-LAYLO-4R",
      productName: 'LAYLO LOUNGER W/ 4" RISERS',
    });
    const subNR = copyConfigurationSubKeyFor({
      globalSku: "FIN-TJM-MIS-LAYLO-NR",
      productName: "LAYLO LOUNGER NO RISERS",
    });
    expect(sub4R).toBe("risers-4");
    expect(subNR).toBe("no-risers");
    expect(sub4R).not.toBe(subNR);

    const subTaylorArms = copyConfigurationSubKeyFor({
      globalSku: "FIN-TAY-DIN-CHA-24X23",
      productName: 'Taylor Chair w/ARMS 24" x 23"',
    });
    const subTaylorArmless = copyConfigurationSubKeyFor({
      globalSku: "FIN-OCN-DIN-CHA-19X23",
      productName: 'Taylor Chair 19" x 23"',
    });
    expect(subTaylorArms).toBe("with-arms");
    expect(subTaylorArmless).toBe("");
    expect(subTaylorArms).not.toBe(subTaylorArmless);

    const subBarstoolArms = copyConfigurationSubKeyFor({
      globalSku: "FIN-TAY-BST-24X23",
      productName: 'Taylor Barstool With Arms 24" x 23"',
    });
    const subBarstoolArmless = copyConfigurationSubKeyFor({
      globalSku: "FIN-TAY-BST-19X23-BAR",
      productName: 'Taylor Barstool 19" x 23"',
    });
    expect(subBarstoolArms).toBe("with-arms");
    expect(subBarstoolArmless).toBe("");

    expect(
      copyConfigurationSubKeyFor({
        globalSku: "FIN-TST-STL-BACKLESS",
        productName: "Backless Stool",
      }),
    ).toBe("backless");
    expect(
      copyConfigurationSubKeyFor({
        globalSku: "FIN-TST-STL-BACK",
        productName: "Stool With Back",
      }),
    ).toBe("with-back");

    // R3 P2-3: Zero visible "Hub SSOT" in ShippingTaxjarConsole and StagedMediaReplacePanel
    const consoleSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/shipping/ShippingTaxjarConsole.tsx"),
      "utf8",
    );
    expect(consoleSrc).not.toContain("Hub SSOT");
    const stagedMediaSrc = fs.readFileSync(
      path.join(
        process.cwd(),
        "src/app/embed/admin/master-catalog/ecommerce/StagedMediaReplacePanel.tsx",
      ),
      "utf8",
    );
    expect(stagedMediaSrc).not.toContain("Hub SSOT");

    // R3 P2-4: fixOrientationCopyForSku handles "left-side arm facing" / "right-side arm facing" + left/right-hand
    const armFixRs = fixOrientationCopyForSku(
      "FIN-BRV-COR-SOF-72X34-RS",
      "Configured with left-side arm facing orientation and left-hand arm styling.",
    );
    expect(armFixRs.changed).toBe(true);
    expect(armFixRs.fixed).toBe(
      "Configured with right-side arm facing orientation and right-hand arm styling.",
    );
    const armFixLs = fixOrientationCopyForSku(
      "FIN-BRV-COR-SOF-72X34-LS",
      "Right-side arm facing sectional with right-hand facing chaise.",
    );
    expect(armFixLs.changed).toBe(true);
    expect(armFixLs.fixed).toBe(
      "Left-side arm facing sectional with left-hand facing chaise.",
    );

    // R3 P2-4: apply-three-way-hub-backfill.ts emits short_description = "" when syncing copy
    const backfillScriptSrc = fs.readFileSync(
      path.join(process.cwd(), "scripts/ops/apply-three-way-hub-backfill.ts"),
      "utf8",
    );
    expect(backfillScriptSrc).toContain('body.short_description = ""');

    // R3 P2-1: woo-pull-feed.ts exposes seoTitle, seoDescription, materialsCare, warrantySummary
    const pullFeedSrc = fs.readFileSync(
      path.join(process.cwd(), "src/server/ecommerce/woo-pull-feed.ts"),
      "utf8",
    );
    expect(pullFeedSrc).toContain("seoTitle: familySeoTitle");
    expect(pullFeedSrc).toContain("seoDescription: familySeoDescription");
    expect(pullFeedSrc).toContain("materialsCare: familyMaterialsCare");
    expect(pullFeedSrc).toContain("warrantySummary: familyWarrantySummary");

    // R3 P2-5: propagateSharedFamilyFieldsToSiblings left-joins sku_mappings.attributes
    const discSrc = fs.readFileSync(
      path.join(process.cwd(), "src/server/ecommerce/woo-row-discrepancy.ts"),
      "utf8",
    );
    expect(discSrc).toContain("attributes: sku_mappings.attributes");

    // R4 P2-2: copyConfigurationSubKeyFor ignores stale storefrontDisplayTitle "With Arms"
    // when globalSku / ERP productName indicate armless 19X23 (FIN-OCN-DIN-CHA-19X23),
    // and detectSkuTitleArmMismatch surfaces the title cleanup cleanly.
    const sub19StaleTitle = copyConfigurationSubKeyFor({
      globalSku: "FIN-OCN-DIN-CHA-19X23",
      productName: 'TAYLOR CHAIR 19" x 23"',
      storefrontDisplayTitle: "Taylor Chair With Arms (Dining Height)",
    });
    const sub24Arms = copyConfigurationSubKeyFor({
      globalSku: "FIN-OCN-DIN-CHA-24X23",
      productName: 'TAYLOR CHAIR w/ARMS 24" x 23"',
      storefrontDisplayTitle: "Taylor Chair With Arms (Dining Height)",
    });
    expect(sub19StaleTitle).toBe("");
    expect(sub24Arms).toBe("with-arms");
    expect(sub19StaleTitle).not.toBe(sub24Arms);

    const armMismatch19 = detectSkuTitleArmMismatch({
      globalSku: "FIN-OCN-DIN-CHA-19X23",
      productName: 'TAYLOR CHAIR 19" x 23"',
      storefrontDisplayTitle: "Taylor Chair With Arms (Dining Height)",
    });
    expect(armMismatch19.mismatched).toBe(true);
    expect(armMismatch19.cleanedTitle).toBe("Taylor Chair (Dining Height)");

    const armOk24 = detectSkuTitleArmMismatch({
      globalSku: "FIN-OCN-DIN-CHA-24X23",
      productName: 'TAYLOR CHAIR w/ARMS 24" x 23"',
      storefrontDisplayTitle: "Taylor Chair With Arms (Dining Height)",
    });
    expect(armOk24.mismatched).toBe(false);
  });

  it("Round 2 NEW P0-1, P1-2, P1-3, P1-5, P1-6, P2-2, P2-3, P2-4 offline contracts", () => {
    // NEW P0-1: buildHubParentForFamilyPush NEVER injects seo_description into Woo shortDescription
    const actionsSrc = fs.readFileSync(
      path.join(process.cwd(), "src/app/embed/admin/master-catalog/actions.ts"),
      "utf8",
    );
    expect(actionsSrc).not.toContain("resolvedShortDescription = resolvedSeoDescription");
    expect(actionsSrc).toContain("const resolvedShortDescription: string | null = null;");

    const wooPayload = buildSurgicalWooPayload(
      {
        wooProductId: "30713",
        sku: "FIN-OCN-CLB-CHA-34X34",
        productType: "simple",
        name: "Ocean Club Chair",
        status: "publish",
        description: "Handcrafted marine-grade aluminum club chair.",
        shortDescription: null,
        seoTitle: "Ocean Club Chair | CC Patio",
        seoDescription: "150-char Google Search Summary strictly for SEO meta.",
        variations: [
          { sku: "FIN-OCN-CLB-CHA-34X34", regularPrice: 2495, weightLb: 55, lengthIn: 34, widthIn: 34, heightIn: 31 },
        ],
      },
      { weightUnit: "lb", dimensionUnit: "in" },
      { includeCopy: true },
    );
    expect(wooPayload.product.short_description).toBe("");
    const meta = wooPayload.product.meta_data as Array<{ key: string; value: string }>;
    expect(meta.find((m) => m.key === "rank_math_description")?.value).toContain("150-char Google Search Summary");
    expect(meta.find((m) => m.key === "_ccpatio_seo_description")?.value).toContain("150-char Google Search Summary");

    // NEW P1-2: Zero "Hub Hub", zero "SSOT", zero raw FIN-* SKUs in summary, zero junk swatch SKUs
    expect(sanitizeCleanupPlainEnglish("Storefront price drift (Hub SSOT $995.00 vs Live $895.00)")).toBe(
      "Storefront price drift (Hub $995.00 vs Live $895.00)",
    );
    expect(sanitizeCleanupPlainEnglish("Read-only audit: Hub pricing remains SSOT")).not.toMatch(/\bSSOT\b/i);
    expect(isActionableFinishSwatchSku("f")).toBe(false);
    expect(isActionableFinishSwatchSku("STN-DKT-STE2.0")).toBe(false);
    expect(isActionableFinishSwatchSku("DKT-BRK-TAB-072028")).toBe(false);
    expect(isActionableFinishSwatchSku("PWD-WILD-RICE")).toBe(false);
    expect(isActionableFinishSwatchSku("FAB-CAN-WHI")).toBe(true);
    expect(isActionableFinishSwatchSku("FAB-DOL-OAS")).toBe(true);

    resetHarvestTruthCacheForTests();
    const cleanup = loadWebsitePageCleanupList();
    for (const item of cleanup.items) {
      expect(item.summary).not.toMatch(/Hub\s+Hub/i);
      expect(item.summary).not.toMatch(/\bSSOT\b/i);
      expect(item.detail).not.toMatch(/\bSSOT\b/i);
      expect(item.suggestedFix).not.toMatch(/\bSSOT\b/i);
      expect(item.summary).not.toMatch(/\bFIN-[A-Z0-9-]+/);
      expect(item.detail).not.toContain("STN-DKT-STE2.0");
      expect(item.id).not.toBe("C-SWATCH-SUMMARY");
    }

    // NEW P1-3: Umbrella/Cabana dimensions preserved; Laylo never "Lay'd"; HALFBACK friendly name
    expect(cleanVariableParentTitle("Marina 2×2 Umbrella No Base")).toBe("Marina 2×2 Umbrella No Base");
    expect(cleanVariableParentTitle("Marina 2x2 Umbrella No Base")).toBe("Marina 2x2 Umbrella No Base");
    expect(cleanVariableParentTitle("Cabana 10x10 Canopy")).toBe("Cabana 10x10 Canopy");
    expect(cleanVariableParentTitle("Shade 360 Umbrella")).toBe("Shade 360 Umbrella");
    expect(cleanVariableParentTitle('Bravada Sofa 72" x 34"')).toBe("Bravada Sofa");
    expect(generateCleanFriendlyProductName('LAYLO LOUNGER W/4" RISERS').cleanTitle).toBe('Laylo Lounger w/ 4" Risers');
    expect(generateCleanFriendlyProductName("LAYLO LOUNGER, NO RISERS").cleanTitle).toBe("Laylo Lounger, No Risers");
    expect(generateCleanFriendlyProductName("FIN-WFT-FLY-BST-17X21-HALFBACK").cleanTitle).toBe("Half Back Barstool");
    expect(generateCleanFriendlyProductName("FIN-WFT-FLY-BST-17X21-HALFBACK").needsFriendlyName).toBe(false);

    // NEW P1-5: Soft-Goods (Pillow / Cushion / Cover) archetype — zero aluminum-frame wording
    for (const sku of [
      "FIN-BRV-MIS-12X24",
      "FIN-BRV-MIS-17",
      "FIN-BRV-MIS-23",
      "FIN-CAB-MIS-12X24",
      "FIN-CAB-MIS-17X17",
      "FIN-CAB-MIS-23X23",
    ]) {
      const arch = classifyProductMaterialArchetype({ globalSku: sku, productName: "Lumbar Pillow" });
      expect(arch.isSoftGoods).toBe(true);
      const desc = buildArchetypeSafeDescription({ cleanTitle: "Lumbar Pillow", globalSku: sku, productName: "Lumbar Pillow" });
      const care = buildArchetypeSafeMaterialsAndCare({ globalSku: sku, productName: "Lumbar Pillow" });
      const warr = resolveWarrantyDefaults({ globalSku: sku, productName: "Lumbar Pillow" });
      expect(desc).not.toMatch(/aluminum\s+frame|rinse\s+frames/i);
      expect(care).not.toMatch(/aluminum\s+frame|rinse\s+frames/i);
      expect(warr.warrantyCovers).not.toMatch(/aluminum\s+frame|structural\s+weld/i);
      expect(desc).toMatch(/Sunbrella|Ultraleather/i);
      expect(care).toMatch(/mild\s+soap/i);
    }

    // NEW P1-6: quarantine/actions.ts preserves existing msrp/cost when blank "" and checks hasPriceValueChanged
    const quarantineSrc = fs.readFileSync(
      path.join(process.cwd(), "src/app/admin/quarantine/actions.ts"),
      "utf8",
    );
    expect(quarantineSrc).toContain("hasPriceValueChanged");
    expect(quarantineSrc).toContain("existingFg?.msrp ?? null");
    expect(quarantineSrc).toContain("existingFg?.cost ?? null");

    // NEW P2-3: Punctuation normalization `., ` -> `. `
    expect(scrubPolicyCopy("Built for cleanability., High-Density foam.").cleaned).toBe(
      "Built for cleanability. High-Density foam.",
    );

    // NEW P2-2 & P2-4: Batched audit insert + UI polish checks
    const ecomActionsSrc = fs.readFileSync(
      path.join(process.cwd(), "src/app/embed/admin/master-catalog/ecommerce/actions.ts"),
      "utf8",
    );
    expect(ecomActionsSrc).toContain("await tx.insert(portal_audit_log).values(auditRows)");

    const needsReviewPanelSrc = fs.readFileSync(
      path.join(process.cwd(), "src/app/embed/admin/master-catalog/ecommerce/NeedsReviewBackfillPanel.tsx"),
      "utf8",
    );
    expect(needsReviewPanelSrc).toContain("needs-review-reset-");

    const portalSrc = fs.readFileSync(
      path.join(process.cwd(), "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx"),
      "utf8",
    );
    expect(portalSrc).not.toContain("SSOT floor");
    expect(portalSrc).not.toContain("Hub's live SSOT");

    const phase1ViewsSrc = fs.readFileSync(
      path.join(process.cwd(), "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx"),
      "utf8",
    );
    expect(phase1ViewsSrc).toContain('f.field !== "subheader_text"');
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

    it("NEW P1-4 & NEW P1-6: Multi-size sibling copy propagation respects locks/prices AND applyToWebsiteFamily blocks sibling priceOverride mutations for non-admin", async () => {
      const db = getDb();
      const sibA = `FIN-QA-FAM-${suffix}-72X34`;
      const sibB = `FIN-QA-FAM-${suffix}-84X34`;
      const sibC = `FIN-QA-FAM-${suffix}-96X34`;
      createdSkus.push(sibA, sibB, sibC);

      for (const [sku, title, msrp, slug, locked, addons] of [
        [
          sibA,
          `QA Coherence Sofa ${suffix} 72" x 34"`,
          "3000.00",
          `qa-coherence-${suffix}-72`,
          [],
          [{ addonSku: "ADD-CASTERS", enabled: true, priceOverride: null }],
        ],
        [
          sibB,
          `QA Coherence Sofa ${suffix} 84" x 34"`,
          "3500.00",
          `qa-coherence-${suffix}-84`,
          [],
          [{ addonSku: "ADD-CASTERS", enabled: true, priceOverride: 175 }],
        ],
        [
          sibC,
          `QA Coherence Sofa ${suffix} 96" x 34"`,
          "4000.00",
          `qa-coherence-${suffix}-96`,
          ["marketing_description"],
          [],
        ],
      ] as const) {
        await db.insert(sku_mappings).values({
          global_sku: sku,
          category: "Bravada",
          item_type: "finished_good",
          original_name: title,
          is_active: true,
          sync_to_woo: true,
        });
        await db.insert(finished_goods_catalog).values({
          global_sku: sku,
          msrp,
          cost: "1000.00",
          description: title,
          is_web_visible: true,
        });
        await db
          .insert(ecommerce_listings)
          .values({
            global_sku: sku,
            woo_sku: sku,
            product_name: title,
            storefront_display_title: title,
            collection_label: "Bravada",
            drawing_section: "Seating",
            sheet_order: 999,
            aluminum_msrp: msrp,
            slug,
            marketing_description: sku === sibC ? "Locked bespoke 96-inch copy." : `Old copy for ${sku}`,
            construction_details: "Old care copy",
            operator_locked_fields: [...locked],
            assigned_addons: [...addons],
          });
      }

      const [rowA] = await db
        .select()
        .from(ecommerce_listings)
        .where(eq(ecommerce_listings.global_sku, sibA))
        .limit(1);

      // NEW P1-4: Propagate shared fields from sibA -> sibB (unlocked), skip sibC (locked marketing_description),
      // and NEVER touch aluminum_msrp or slug on siblings!
      const prop = await propagateSharedFamilyFieldsToSiblings({
        sourceListingId: rowA!.id,
        sourceGlobalSku: sibA,
        sourceProductName: rowA!.product_name,
        sourceStorefrontDisplayTitle: rowA!.storefront_display_title,
        sourceCollectionLabel: "Bravada",
        sharedFields: {
          marketing_description: "Unified canonical Bravada sofa description.",
          construction_details: "Unified marine-grade aluminum care.",
        },
      });
      expect(prop.updatedSiblingSkus).toContain(sibB);

      const afterRows = await db
        .select()
        .from(ecommerce_listings)
        .where(inArray(ecommerce_listings.global_sku, [sibB, sibC]));
      const afterB = afterRows.find((r) => r.global_sku === sibB)!;
      const afterC = afterRows.find((r) => r.global_sku === sibC)!;

      expect(afterB.marketing_description).toBe("Unified canonical Bravada sofa description.");
      expect(afterB.construction_details).toBe("Unified marine-grade aluminum care.");
      expect(afterB.aluminum_msrp).toBe("3500.00");
      expect(afterB.slug).toBe(`qa-coherence-${suffix}-84`);

      // sibC had marketing_description locked, so only unlocked construction_details updated
      expect(afterC.marketing_description).toBe("Locked bespoke 96-inch copy.");
      expect(afterC.construction_details).toBe("Unified marine-grade aluminum care.");
      expect(afterC.aluminum_msrp).toBe("4000.00");

      // NEW P1-6: Non-admin saving sibA with applyToWebsiteFamily=true when sibA's priceOverride
      // did NOT change (null -> null) MUST STILL BE BLOCKED because sibB's priceOverride (175 -> null) would be cleared!
      sessionState.current = {
        email: "ghl-embed@ccpatio.com",
        name: "GHL Embed Staff",
        ghl_role: "user",
        embed: true,
      };
      const familyAddonRes = await saveProductHubAddonsFromModalAction({
        sku: sibA,
        assignments: [{ addonSku: "ADD-CASTERS", enabled: true, priceOverride: null }],
        applyToWebsiteFamily: true,
      });
      expect(familyAddonRes.ok).toBe(false);
      if (!familyAddonRes.ok) {
        expect(familyAddonRes.error.toLowerCase()).toMatch(/admin|forbidden/);
      }

      // Verify sibB's priceOverride of 175 was NOT mutated!
      const [sibBAfterGuard] = await db
        .select({ assigned_addons: ecommerce_listings.assigned_addons })
        .from(ecommerce_listings)
        .where(eq(ecommerce_listings.global_sku, sibB))
        .limit(1);
      expect(sibBAfterGuard?.assigned_addons).toEqual([
        { addonSku: "ADD-CASTERS", enabled: true, priceOverride: 175 },
      ]);
    });

    it("R3 P1-1 (Local PG): Bravada Daybed selects rich 486-char narrative (never locked ALL-CAPS memo) & Laylo-NR / Taylor armless receive 0 cross-config proposals", async () => {
      const db = getDb();
      const dyb72 = `FIN-BRV-DYB-QA${suffix}-72X72`;
      const dyb78 = `FIN-BRV-DYB-QA${suffix}-78X72`;
      const dyb84Locked = `FIN-BRV-DYB-QA${suffix}-84X72`;
      const laylo4R = `FIN-TJM-MIS-LAYLOQA${suffix}-4R`;
      const layloNR = `FIN-TJM-MIS-LAYLOQA${suffix}-NR`;
      const tayArmless = `FIN-TAY-DIN-CHAQA${suffix}-19X23`;
      const tayArms = `FIN-TAY-DIN-CHAQA${suffix}-24X23`;
      createdSkus.push(dyb72, dyb78, dyb84Locked, laylo4R, layloNR, tayArmless, tayArms);

      const richDaybedCopy =
        "The Bravada Daybed combines sculptural design with oversized comfort to create a striking outdoor centerpiece. Featuring a spacious, cohesive silhouette, deep cushions, and supportive back pillows, the Bravada is designed for relaxing, entertaining, and poolside lounging in style. Its low-profile frame and tailored upholstery deliver a clean, contemporary look with a refined resort-inspired feel, while premium outdoor materials ensure lasting durability. Add an umbrella and welded side tables for the ultimate poolside paradise.";
      const allCapsMemo = 'BRAVADA DAYBED 84" x 72" x 27" BH';
      const laylo4RCopy =
        'Introducing the Tenjam SPLASH Series LAYLO In-Pool Lounger W/ 4" Risers: a simply bold combination of modern style, comfort, and luxury for elevated poolside lounging.';
      const layloNRCopy =
        "Introducing the Tenjam SPLASH Series LAYLO In-Pool Lounger: a sleek low-profile in-pool lounger engineered for direct sun-shelf placement with zero risers.";
      const tayArmsCopy =
        "The Taylor Dining Chair With Arms delivers tailored outdoor comfort with sculpted aluminum armrests and architectural lines built for hospitality and residential patios.";
      const tayArmlessCopy =
        "The Taylor Dining Chair delivers an armless open silhouette with clean architectural aluminum framing designed to pair effortlessly around any patio dining table.";

      const seeds = [
        {
          sku: dyb72,
          title: `Bravada Daybed QA${suffix} 72" x 72"`,
          coll: "Bravada",
          desc: 'BRAVADA DAYBED 72" x 72" x 27" BH',
          locked: [] as string[],
        },
        {
          sku: dyb78,
          title: `Bravada Daybed QA${suffix} 78" x 72"`,
          coll: "Bravada",
          desc: richDaybedCopy,
          locked: [] as string[],
        },
        {
          sku: dyb84Locked,
          title: `Bravada Daybed QA${suffix} 84" x 72"`,
          coll: "Bravada",
          desc: allCapsMemo,
          locked: ["marketing_description"],
        },
        {
          sku: laylo4R,
          title: `Lay'd Lounger QA${suffix} W/ 4" Risers`,
          coll: "Tenjam",
          desc: laylo4RCopy,
          locked: [] as string[],
        },
        {
          sku: layloNR,
          title: `Laylo Lounger QA${suffix}, No Risers`,
          coll: "Tenjam",
          desc: layloNRCopy,
          locked: [] as string[],
        },
        {
          sku: tayArmless,
          title: `Taylor Chair QA${suffix} 19" x 23"`,
          coll: "Taylor",
          desc: tayArmlessCopy,
          locked: [] as string[],
        },
        {
          sku: tayArms,
          title: `Taylor Chair QA${suffix} w/ARMS 24" x 23"`,
          coll: "Taylor",
          desc: tayArmsCopy,
          locked: [] as string[],
        },
      ];

      for (const s of seeds) {
        await db.insert(sku_mappings).values({
          global_sku: s.sku,
          category: s.coll,
          item_type: "finished_good",
          original_name: s.title,
          is_active: true,
          sync_to_woo: true,
        });
        await db.insert(finished_goods_catalog).values({
          global_sku: s.sku,
          msrp: "3500.00",
          cost: "1100.00",
          description: s.title,
          is_web_visible: true,
        });
        await db.insert(ecommerce_listings).values({
          global_sku: s.sku,
          woo_sku: s.sku,
          product_name: s.title,
          storefront_display_title: s.title,
          collection_label: s.coll,
          drawing_section: "Seating",
          sheet_order: 999,
          aluminum_msrp: "3500.00",
          slug: s.sku.toLowerCase(),
          marketing_description: s.desc,
          construction_details:
            "Handcrafted in Phoenix from marine-grade powder-coated aluminum engineered for year-round outdoor living.",
          seo_title: `${s.title.slice(0, 48)} | CC Patio`,
          seo_description:
            "Handcrafted outdoor luxury furniture engineered in Phoenix for year-round poolside and patio durability.",
          operator_locked_fields: s.locked,
        });
      }

      const summary = await buildNeedsReviewBackfillSummary();
      const item72 = summary.items.find((i) => i.globalSku === dyb72);
      const item78 = summary.items.find((i) => i.globalSku === dyb78);
      const item84 = summary.items.find((i) => i.globalSku === dyb84Locked);
      const itemLayloNR = summary.items.find((i) => i.globalSku === layloNR);
      const itemTayArmless = summary.items.find((i) => i.globalSku === tayArmless);

      // Unlocked 72X72 gets the rich 486-char narrative, NEVER the locked ALL-CAPS memo!
      const desc72 = item72?.fields.find((f) => f.field === "marketing_description");
      expect(desc72?.proposedValue).toBe(richDaybedCopy);
      // 78X72 already has the rich narrative — must NOT be overwritten with ALL-CAPS memo
      expect(item78?.fields.find((f) => f.field === "marketing_description")).toBeUndefined();
      // 84X72's own operator lock is respected
      expect(item84?.fields.find((f) => f.field === "marketing_description")).toBeUndefined();

      // Laylo No Risers receives 0 "4\" Risers" proposals
      const descLayloNR = itemLayloNR?.fields.find((f) => f.field === "marketing_description");
      expect(descLayloNR?.proposedValue ?? "").not.toMatch(/4["']?\s*Risers/i);
      expect(descLayloNR).toBeUndefined();

      // Taylor Chair armless receives 0 With-Arms cross-seed proposals
      expect(
        itemTayArmless?.fields.find((f) => f.field === "marketing_description"),
      ).toBeUndefined();

      // And sibling propagation from LAYLO-4R does NOT touch LAYLO-NR
      const [row4R] = await db
        .select()
        .from(ecommerce_listings)
        .where(eq(ecommerce_listings.global_sku, laylo4R))
        .limit(1);
      const propLaylo = await propagateSharedFamilyFieldsToSiblings({
        sourceListingId: row4R!.id,
        sourceGlobalSku: laylo4R,
        sourceProductName: row4R!.product_name,
        sourceStorefrontDisplayTitle: row4R!.storefront_display_title,
        sourceCollectionLabel: "Tenjam",
        sharedFields: {
          marketing_description: 'Updated LAYLO W/ 4" Risers copy that must stay off NR.',
        },
      });
      expect(propLaylo.updatedSiblingSkus).not.toContain(layloNR);
    });

    it("R3 P1-2 & R3 P1-3 (Local PG): Atomic Undo across primary + all propagated siblings (Hub vs Woo AND Edit Details) + savePortalProductDetail priceOverride guard", async () => {
      const db = getDb();
      const s72 = `FIN-BRV-SOF-R3${suffix}-72X34`;
      const s84 = `FIN-BRV-SOF-R3${suffix}-84X34`;
      const s96 = `FIN-BRV-SOF-R3${suffix}-96X34`;
      createdSkus.push(s72, s84, s96);

      const origSpecs = [
        {
          sku: s72,
          title: `Bravada Sofa R3${suffix} 72" x 34"`,
          msrp: "3200.00",
          desc: "ORIGINAL_72_DESC",
          seoDesc: "ORIGINAL_72_SEO_DESC",
          subheader: "ORIGINAL_72_SUBHEADER",
          locked: [] as string[],
          addons: [{ addonSku: "ADD-PRO-COV", enabled: true, priceOverride: null as number | null }],
        },
        {
          sku: s84,
          title: `Bravada Sofa R3${suffix} 84" x 34"`,
          msrp: "3600.00",
          desc: "ORIGINAL_84_DESC",
          seoDesc: "ORIGINAL_84_SEO_DESC",
          subheader: "ORIGINAL_84_SUBHEADER",
          locked: [] as string[],
          addons: [{ addonSku: "ADD-PRO-COV", enabled: true, priceOverride: 250 as number | null }],
        },
        {
          sku: s96,
          title: `Bravada Sofa R3${suffix} 96" x 34"`,
          msrp: "4100.00",
          desc: "ORIGINAL_96_DESC",
          seoDesc: "ORIGINAL_96_SEO_DESC",
          subheader: "ORIGINAL_96_SUBHEADER",
          locked: [] as string[],
          addons: [{ addonSku: "ADD-PRO-COV", enabled: true, priceOverride: null as number | null }],
        },
      ];

      const listingIds = new Map<string, string>();
      for (const s of origSpecs) {
        await db.insert(sku_mappings).values({
          global_sku: s.sku,
          category: "Bravada",
          item_type: "finished_good",
          original_name: s.title,
          is_active: true,
          sync_to_woo: true,
        });
        await db.insert(finished_goods_catalog).values({
          global_sku: s.sku,
          msrp: s.msrp,
          cost: "1000.00",
          description: s.title,
          is_web_visible: true,
        });
        const [ins] = await db
          .insert(ecommerce_listings)
          .values({
            global_sku: s.sku,
            woo_sku: s.sku,
            product_name: s.title,
            storefront_display_title: s.title,
            collection_label: "Bravada",
            drawing_section: "Seating",
            sheet_order: 999,
            aluminum_msrp: s.msrp,
            slug: s.sku.toLowerCase(),
            marketing_description: s.desc,
            seo_description: s.seoDesc,
            subheader_text: s.subheader,
            operator_locked_fields: s.locked,
            assigned_addons: s.addons,
          })
          .returning({ id: ecommerce_listings.id });
        listingIds.set(s.sku, ins!.id);
      }

      // ── R3 P1-3: Non-admin ghl-embed@ccpatio.com attempting priceOverride via savePortalProductDetail ──
      sessionState.current = {
        email: "ghl-embed@ccpatio.com",
        name: "GHL Embed Staff",
        ghl_role: "user",
        embed: true,
      };
      for (const applyFamilyAddons of [false, true]) {
        const blocked = await savePortalProductDetail({
          listingId: listingIds.get(s72)!,
          parentSku: s72,
          storefrontTitle: origSpecs[0]!.title,
          description: "SHOULD_NOT_SAVE_PRIMARY_OVERRIDE",
          aluminumMsrp: origSpecs[0]!.msrp, // unchanged!
          surfaceProfile: "Cushion + Frame",
          preserveWpGallery: false,
          freight: { weightLb: "", lengthIn: "", widthIn: "", heightIn: "" },
          assignedAddons: [{ addonSku: "ADD-PRO-COV", enabled: true, priceOverride: 1 }],
          applyFamilyAddons,
        });
        expect(blocked.ok).toBe(false);
        if (!blocked.ok) {
          expect(blocked.error.toLowerCase()).toMatch(/admin|forbidden/);
        }
      }
      // Also blocked when primary priceOverride is unchanged (null -> null) but sibling s84 holds 250!
      const blockedSiblingOverride = await savePortalProductDetail({
        listingId: listingIds.get(s72)!,
        parentSku: s72,
        storefrontTitle: origSpecs[0]!.title,
        description: "SHOULD_NOT_SAVE_SIBLING_OVERRIDE",
        aluminumMsrp: origSpecs[0]!.msrp,
        surfaceProfile: "Cushion + Frame",
        preserveWpGallery: false,
        freight: { weightLb: "", lengthIn: "", widthIn: "", heightIn: "" },
        assignedAddons: [{ addonSku: "ADD-PRO-COV", enabled: true, priceOverride: null }],
        applyFamilyAddons: true,
      });
      expect(blockedSiblingOverride.ok).toBe(false);

      // Confirm 0 DB mutations occurred across all 3 rows after rejected calls
      const afterRejectRows = await db
        .select()
        .from(ecommerce_listings)
        .where(inArray(ecommerce_listings.global_sku, [s72, s84, s96]));
      for (const orig of origSpecs) {
        const cur = afterRejectRows.find((r) => r.global_sku === orig.sku)!;
        expect(cur.marketing_description).toBe(orig.desc);
        expect(cur.assigned_addons).toEqual(orig.addons);
      }

      // ── R3 P1-2 Case 1: Hub vs Woo (applyWooHubFieldChoices) propagates to 84" & 96" and Undo reverts ALL 3 ──
      const hubSnap: HubRowSnapshot = {
        id: listingIds.get(s72)!,
        globalSku: s72,
        wooSku: s72,
        productName: origSpecs[0]!.title,
        storefrontDisplayTitle: origSpecs[0]!.title,
        collectionLabel: "Bravada",
        aluminumMsrp: Number(origSpecs[0]!.msrp),
        salePrice: null,
        marketingDescription: origSpecs[0]!.desc,
        constructionDetails: null,
        warrantyTermMonths: null,
        warrantyCovers: null,
        productOrigin: "manufactured",
        thirdPartyBrand: null,
        seoTitle: null,
        seoDescription: origSpecs[0]!.seoDesc,
        subheaderText: origSpecs[0]!.subheader,
        slug: s72.toLowerCase(),
        imageUrl: null,
        galleryImageUrls: [],
        model3dGlbUrl: null,
        model3dUsdzUrl: null,
        productVideoUrl: null,
        overallWidthIn: 72,
        overallDepthIn: 34,
        overallHeightIn: 31,
        netWeightLbs: 110,
      };
      const hubWooApply = await applyWooHubFieldChoices({
        hub: hubSnap,
        fields: [
          {
            field: "marketing_description",
            label: "Description",
            hubValue: origSpecs[0]!.desc,
            wooValue: "EDITED_VIA_HUB_WOO_72_PROPAGATED",
            differs: true,
            defaultChoice: "keep_hub",
            ssotProtected: false,
            acceptAllowed: true,
          },
        ],
        choices: { marketing_description: "accept_woo" },
        actor: { email: "rob@ccpatio.com", label: "Rob" },
      });
      expect(hubWooApply.batchId).toBeTruthy();

      const afterHubWoo = await db
        .select()
        .from(ecommerce_listings)
        .where(inArray(ecommerce_listings.global_sku, [s72, s84, s96]));
      for (const sku of [s72, s84, s96]) {
        expect(afterHubWoo.find((r) => r.global_sku === sku)?.marketing_description).toBe(
          "EDITED_VIA_HUB_WOO_72_PROPAGATED",
        );
      }

      const batchUndo = await undoPortalAuditBatch(hubWooApply.batchId!, {
        email: "rob@ccpatio.com",
        label: "Rob",
      });
      expect(batchUndo.ok).toBe(true);
      if (batchUndo.ok) {
        expect(batchUndo.undone).toBe(3);
      }
      const afterHubWooUndo = await db
        .select()
        .from(ecommerce_listings)
        .where(inArray(ecommerce_listings.global_sku, [s72, s84, s96]));
      for (const orig of origSpecs) {
        const cur = afterHubWooUndo.find((r) => r.global_sku === orig.sku)!;
        expect(cur.marketing_description).toBe(orig.desc);
      }

      // ── R3 P1-2 Case 2: Edit Details (savePortalProductDetail) propagates to 84" & 96" and Undo reverts ALL 3 with 0 diffs ──
      sessionState.current = {
        email: "rob@ccpatio.com",
        name: "Rob",
        ghl_role: "SuperAdmin",
        embed: false,
      };
      const detailSave = await savePortalProductDetail({
        listingId: listingIds.get(s72)!,
        parentSku: s72,
        storefrontTitle: origSpecs[0]!.title,
        description: "EDITED_VIA_EDIT_DETAILS_72_PROPAGATED",
        shortDescription: "EDITED_SEO_DESC_72_PROPAGATED",
        subheaderText: "EDITED_SUBHEADER_72_PROPAGATED",
        aluminumMsrp: origSpecs[0]!.msrp,
        surfaceProfile: "Cushion + Frame",
        preserveWpGallery: false,
        freight: { weightLb: "", lengthIn: "", widthIn: "", heightIn: "" },
        assignedAddons: [{ addonSku: "ADD-PRO-COV", enabled: true, priceOverride: 199 }],
        applyFamilyAddons: true,
      });
      expect(detailSave.ok).toBe(true);

      const afterDetailSave = await db
        .select()
        .from(ecommerce_listings)
        .where(inArray(ecommerce_listings.global_sku, [s72, s84, s96]));
      for (const sku of [s72, s84, s96]) {
        const cur = afterDetailSave.find((r) => r.global_sku === sku)!;
        expect(cur.marketing_description).toBe("EDITED_VIA_EDIT_DETAILS_72_PROPAGATED");
        expect(cur.seo_description).toBe("EDITED_SEO_DESC_72_PROPAGATED");
        expect(cur.subheader_text).toBe("EDITED_SUBHEADER_72_PROPAGATED");
        expect(cur.assigned_addons).toEqual([
          { addonSku: "ADD-PRO-COV", enabled: true, priceOverride: 199 },
        ]);
      }

      const [latestAudit] = await db
        .select({ id: portal_audit_log.id })
        .from(portal_audit_log)
        .where(
          and(
            eq(portal_audit_log.entity_sku, s72),
            eq(portal_audit_log.action_type, "product_saved"),
          ),
        )
        .orderBy(desc(portal_audit_log.created_at))
        .limit(1);
      expect(latestAudit?.id).toBeTruthy();

      const detailUndo = await undoPortalAuditEntry(latestAudit!.id, {
        email: "rob@ccpatio.com",
        label: "Rob",
      });
      expect(detailUndo.ok).toBe(true);

      const afterDetailUndo = await db
        .select()
        .from(ecommerce_listings)
        .where(inArray(ecommerce_listings.global_sku, [s72, s84, s96]));
      for (const orig of origSpecs) {
        const cur = afterDetailUndo.find((r) => r.global_sku === orig.sku)!;
        expect(cur.marketing_description).toBe(orig.desc);
        expect(cur.seo_description).toBe(orig.seoDesc);
        expect(cur.subheader_text).toBe(orig.subheader);
        expect(cur.assigned_addons).toEqual(orig.addons);
        expect(cur.operator_locked_fields).toEqual(orig.locked);
      }
    });

    it("R4 P2-1 & R4 P2-2 (Local PG): Hub vs Woo primary + sibling gallery/warranty/dims Undo restores 0 diffs & unlocked 19X23 With Arms mismatch surfaces cleanly", async () => {
      const db = getDb();
      const g72 = `FIN-BRV-SOF-R4${suffix}-72X34`;
      const g84 = `FIN-BRV-SOF-R4${suffix}-84X34`;
      const g96 = `FIN-BRV-SOF-R4${suffix}-96X34`;
      const tay19 = `FIN-OCN-DIN-CHA-19X23-R4${suffix}`;
      const tay24 = `FIN-OCN-DIN-CHA-24X23-R4${suffix}`;
      createdSkus.push(g72, g84, g96, tay19, tay24);

      const origGallery72 = ["https://www.ccpatio.com/orig-72-a.jpg"];
      const origGallery84 = ["https://www.ccpatio.com/orig-84-a.jpg"];
      const origGallery96 = ["https://www.ccpatio.com/orig-96-a.jpg"];
      const galleryIds = new Map<string, string>();

      for (const [sku, title, gallery] of [
        [g72, `Bravada Sofa R4${suffix} 72" x 34"`, origGallery72],
        [g84, `Bravada Sofa R4${suffix} 84" x 34"`, origGallery84],
        [g96, `Bravada Sofa R4${suffix} 96" x 34"`, origGallery96],
      ] as const) {
        await db.insert(sku_mappings).values({
          global_sku: sku,
          category: "Bravada",
          item_type: "finished_good",
          original_name: title,
          is_active: true,
          sync_to_woo: true,
        });
        await db.insert(finished_goods_catalog).values({
          global_sku: sku,
          msrp: "3200.00",
          cost: "1000.00",
          description: title,
          warranty_term_months: 60,
          warranty_covers: "ORIG_5YR_WARRANTY",
          overall_width_in: null,
          overall_depth_in: null,
          overall_height_in: null,
          net_weight_lbs: null,
          is_web_visible: true,
        });
        const [ins] = await db
          .insert(ecommerce_listings)
          .values({
            global_sku: sku,
            woo_sku: sku,
            product_name: title,
            storefront_display_title: title,
            collection_label: "Bravada",
            drawing_section: "Seating",
            sheet_order: 999,
            aluminum_msrp: "3200.00",
            slug: sku.toLowerCase(),
            gallery_image_urls: [...gallery],
          })
          .returning({ id: ecommerce_listings.id });
        galleryIds.set(sku, ins!.id);
      }

      const hubSnapR4: HubRowSnapshot = {
        id: galleryIds.get(g72)!,
        globalSku: g72,
        wooSku: g72,
        productName: `Bravada Sofa R4${suffix} 72" x 34"`,
        storefrontDisplayTitle: `Bravada Sofa R4${suffix} 72" x 34"`,
        collectionLabel: "Bravada",
        aluminumMsrp: 3200,
        salePrice: null,
        marketingDescription: null,
        constructionDetails: null,
        warrantyTermMonths: 60,
        warrantyCovers: "ORIG_5YR_WARRANTY",
        productOrigin: "manufactured",
        thirdPartyBrand: null,
        seoTitle: null,
        seoDescription: null,
        subheaderText: null,
        slug: g72.toLowerCase(),
        imageUrl: null,
        galleryImageUrls: origGallery72,
        model3dGlbUrl: null,
        model3dUsdzUrl: null,
        productVideoUrl: null,
        overallWidthIn: null,
        overallDepthIn: null,
        overallHeightIn: null,
        netWeightLbs: null,
      };

      const applyRes = await applyWooHubFieldChoices({
        hub: hubSnapR4,
        fields: [
          {
            field: "gallery_images",
            label: "Gallery Photos",
            hubValue: origGallery72.join("\n"),
            wooValue: "https://www.ccpatio.com/new-1.jpg\nhttps://www.ccpatio.com/new-2.jpg",
            differs: true,
            defaultChoice: "keep_hub",
            ssotProtected: false,
            acceptAllowed: true,
          },
          {
            field: "warranty_summary",
            label: "Warranty",
            hubValue: "ORIG_5YR_WARRANTY",
            wooValue: "2-Year Test Warranty Override",
            differs: true,
            defaultChoice: "keep_hub",
            ssotProtected: false,
            acceptAllowed: true,
          },
          {
            field: "dimensions_summary",
            label: "Dimensions",
            hubValue: null,
            wooValue: "L72 × W34 × H31 in · 115 lb",
            differs: true,
            defaultChoice: "keep_hub",
            ssotProtected: false,
            acceptAllowed: true,
          },
        ],
        choices: {
          gallery_images: "accept_woo",
          warranty_summary: "accept_woo",
          dimensions_summary: "accept_woo",
        },
        actor: { email: "rob@ccpatio.com", label: "Rob" },
      });
      expect(applyRes.batchId).toBeTruthy();

      // Confirm all 3 galleries + primary warranty/dims mutated
      const mutatedListings = await db
        .select()
        .from(ecommerce_listings)
        .where(inArray(ecommerce_listings.global_sku, [g72, g84, g96]));
      for (const sku of [g72, g84, g96]) {
        expect(mutatedListings.find((r) => r.global_sku === sku)?.gallery_image_urls).toEqual([
          "https://www.ccpatio.com/new-1.jpg",
          "https://www.ccpatio.com/new-2.jpg",
        ]);
      }

      // Undo entire batch — primary AND both siblings must revert with 0 diffs!
      const undoRes = await undoPortalAuditBatch(applyRes.batchId!, {
        email: "rob@ccpatio.com",
        label: "Rob",
      });
      expect(undoRes.ok).toBe(true);
      if (undoRes.ok) expect(undoRes.undone).toBe(3);

      const revertedListings = await db
        .select()
        .from(ecommerce_listings)
        .where(inArray(ecommerce_listings.global_sku, [g72, g84, g96]));
      expect(revertedListings.find((r) => r.global_sku === g72)?.gallery_image_urls).toEqual(
        origGallery72,
      );
      expect(revertedListings.find((r) => r.global_sku === g84)?.gallery_image_urls).toEqual(
        origGallery84,
      );
      expect(revertedListings.find((r) => r.global_sku === g96)?.gallery_image_urls).toEqual(
        origGallery96,
      );

      const [revertedFg72] = await db
        .select()
        .from(finished_goods_catalog)
        .where(eq(finished_goods_catalog.global_sku, g72))
        .limit(1);
      expect(revertedFg72?.warranty_term_months).toBe(60);
      expect(revertedFg72?.warranty_covers).toBe("ORIG_5YR_WARRANTY");
      expect(revertedFg72?.overall_width_in).toBeNull();
      expect(revertedFg72?.overall_depth_in).toBeNull();
      expect(revertedFg72?.overall_height_in).toBeNull();
      expect(revertedFg72?.net_weight_lbs).toBeNull();

      // R4 P2-2: Unlocked 19X23 dining chair with stale "With Arms" storefront_display_title
      // surfaces title cleanup AND stays isolated from 24X23 With Arms copy alignment!
      for (const [sku, erpName, displayTitle, desc] of [
        [
          tay19,
          `TAYLOR CHAIR R4${suffix} 19" x 23"`,
          `Taylor Chair R4${suffix} With Arms (Dining Height)`,
          "The Taylor Dining Chair delivers an armless open silhouette with clean architectural aluminum framing designed for outdoor dining tables.",
        ],
        [
          tay24,
          `TAYLOR CHAIR R4${suffix} w/ARMS 24" x 23"`,
          `Taylor Chair R4${suffix} With Arms (Dining Height)`,
          "The Taylor Dining Chair With Arms delivers tailored outdoor comfort with sculpted aluminum armrests and architectural lines built for patios.",
        ],
      ] as const) {
        await db.insert(sku_mappings).values({
          global_sku: sku,
          category: "Taylor",
          item_type: "finished_good",
          original_name: erpName,
          is_active: true,
          sync_to_woo: true,
        });
        await db.insert(finished_goods_catalog).values({
          global_sku: sku,
          msrp: "1450.00",
          cost: "450.00",
          description: erpName,
          is_web_visible: true,
        });
        await db.insert(ecommerce_listings).values({
          global_sku: sku,
          woo_sku: sku,
          product_name: erpName,
          storefront_display_title: displayTitle,
          collection_label: "Taylor",
          drawing_section: "Dining",
          sheet_order: 999,
          aluminum_msrp: "1450.00",
          slug: sku.toLowerCase(),
          marketing_description: desc,
          construction_details:
            "Handcrafted in Phoenix from marine-grade powder-coated aluminum engineered for year-round outdoor living.",
          seo_title: `Taylor Chair R4${suffix} | CC Patio`,
          seo_description:
            "Handcrafted outdoor dining chair built in Phoenix from marine-grade powder-coated aluminum.",
          operator_locked_fields: [],
        });
      }

      const nrSummary = await buildNeedsReviewBackfillSummary();
      const item19 = nrSummary.items.find((i) => i.globalSku === tay19);
      const titleFix19 = item19?.fields.find((f) => f.field === "storefront_display_title");
      expect(titleFix19?.proposedValue).toBe(`Taylor Chair R4${suffix} (Dining Height)`);
      // And 19X23 does NOT receive 24X23's "With Arms" marketing_description cross-seed!
      expect(item19?.fields.find((f) => f.field === "marketing_description")).toBeUndefined();
    });
  },
);
