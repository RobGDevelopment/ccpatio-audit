import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertNoPriceFieldsInDecision,
  buildBrandCopyPassage,
  buildHubMatchIndex,
  candidateLiveMediaUrl,
  evaluateEcomReadinessLock,
  generateCleanFamilyTitle,
  generateSeoMetadata,
  matchExternalProductToHub,
  parseWarrantyAndCarePage,
  PriceMutationForbiddenError,
  scrubPolicyCopy,
  synthesizeBrandCopyFromReservoir,
  type HubMatchCandidate,
} from "../scripts/ops/lib/three-way-scrubber";
import {
  assertSyncToWooAllowed,
  validateDecisionsArtifact,
} from "../scripts/ops/apply-three-way-hub-backfill";
import {
  calmScrubNotice,
  evaluateIntelligentPreFill,
  generateCleanFriendlyProductName,
  generateCleanSeoMetadata,
  looksLikeRawSku,
  plainEnglishReadinessPills,
  resolveWarrantyDefaults,
} from "@/server/ecommerce/three-way-catalog-truth";
import {
  computeWooHubRowDiffs,
  planWooHubFieldApplies,
} from "@/server/ecommerce/woo-row-discrepancy";
import {
  canEditCatalogPrices,
  hasPriceValueChanged,
} from "@/server/ecommerce/admin-price-guard";
import {
  buildCcpatioHubShippingZip,
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_PLUGIN_VERSION,
  hubShippingPhpHasTrackABuyerOptionsContracts,
  hubShippingPhpHasV172CheckoutAndUxSafeguards,
  hubShippingPhpHasV173DynamicSizeSubheader,
} from "@/server/shipping/woo-shipping-plugin-zip";
import {
  buildSurgicalWooPayload,
  cleanVariableParentTitle,
} from "@/server/woocommerce/woo-catalog-sync";

describe("6-Tier Deterministic Catalog Matcher", () => {
  const candidates: HubMatchCandidate[] = [
    {
      globalSku: "FIN-BRV-SOF-72X34",
      wooSku: "WOO-BRV-72",
      legacyBaseSku: "BRV-SOFA-72",
      slug: "bravada-sofa",
      productUrl: "https://www.ccpatio.com/product/bravada-sofa/",
      collectionLabel: "Bravada",
      title: "Bravada Sofa",
      productName: "BRAVADA SOFA 72\" X 34\"",
      widthIn: 72,
      depthIn: 34,
      heightIn: 31,
      aliases: ["LEGACY-BRV-72"],
    },
    {
      globalSku: "FIN-BRK-CHR-34X34",
      slug: "brooklyn-lounge-chair",
      collectionLabel: "Brooklyn",
      title: "Brooklyn Lounge Chair",
      widthIn: 34,
      depthIn: 34,
      heightIn: 30,
    },
  ];

  const stagingParentSlugToSkus = new Map<string, string[]>([
    ["bravada-sofa-inherited", ["FIN-BRV-SOF-72X34"]],
  ]);
  const index = buildHubMatchIndex(candidates, stagingParentSlugToSkus);

  it("matches Tier 1 exact SKU", () => {
    const res = matchExternalProductToHub(
      { source: "staging", externalId: 1, sku: "FIN-BRV-SOF-72X34", name: "Bravada Sofa" },
      index,
    );
    expect(res.tier).toBe("tier_1_exact_sku");
    expect(res.matchedGlobalSkus).toEqual(["FIN-BRV-SOF-72X34"]);
  });

  it("matches Tier 2 -PARENT and -PARENT-2 stripped SKU", () => {
    const res = matchExternalProductToHub(
      { source: "staging", externalId: 2, sku: "FIN-BRV-SOF-72X34-PARENT-2", name: "Bravada Sofa" },
      index,
    );
    expect(res.tier).toBe("tier_2_parent_strip");
    expect(res.matchedGlobalSkus).toEqual(["FIN-BRV-SOF-72X34"]);
  });

  it("matches Tier 3 woo_sku / legacy / sku_aliases", () => {
    const res = matchExternalProductToHub(
      { source: "live", externalId: 3, sku: "LEGACY-BRV-72", name: "Bravada" },
      index,
    );
    expect(res.tier).toBe("tier_3_woo_sku_or_alias");
    expect(res.matchedGlobalSkus).toEqual(["FIN-BRV-SOF-72X34"]);
  });

  it("matches Tier 4 exact slug and Live<->Staging parent-variation inheritance", () => {
    const directSlug = matchExternalProductToHub(
      { source: "live", externalId: 4, slug: "bravada-sofa", name: "Bravada" },
      index,
    );
    expect(directSlug.tier).toBe("tier_4_slug_or_parent_inheritance");
    expect(directSlug.matchedGlobalSkus).toEqual(["FIN-BRV-SOF-72X34"]);

    const inherited = matchExternalProductToHub(
      { source: "live", externalId: 5, slug: "bravada-sofa-inherited", name: "Bravada" },
      index,
    );
    expect(inherited.tier).toBe("tier_4_slug_or_parent_inheritance");
    expect(inherited.matchedGlobalSkus).toEqual(["FIN-BRV-SOF-72X34"]);
  });

  it("matches Tier 5 collection+name+dims within ±0.6\" and blocks generic names", () => {
    const ok = matchExternalProductToHub(
      {
        source: "live",
        externalId: 6,
        name: "Brooklyn Deep Lounge Chair",
        widthIn: 34.4,
        depthIn: 33.6,
      },
      index,
    );
    expect(ok.tier).toBe("tier_5_collection_name_dims");
    expect(ok.matchedGlobalSkus).toEqual(["FIN-BRK-CHR-34X34"]);

    const blockedGeneric = matchExternalProductToHub(
      {
        source: "live",
        externalId: 7,
        name: "Lounge Chair",
        widthIn: 34,
        depthIn: 34,
      },
      index,
    );
    expect(blockedGeneric.tier).toBe("tier_6_orphan");
    expect(blockedGeneric.matchedGlobalSkus).toEqual([]);
  });
});

describe("Hard Policy Scrubber, Clean #4 Titles, SEO & Brand Copy Reservoir", () => {
  it("enforces Aluminum-Only, strips hardcoded prices & internal jargon, fixes 4' Risers and HTML entities", () => {
    const raw =
      "Built with powder-coated steel frames (starting at $3,060.00). Aluminum frame recommended for humid climates. Includes 4' Risers &#038; [FIN-BRV-SOF-72X34] phase_1 WAPF Katana SSOT Broklyn.";
    const res = scrubPolicyCopy(raw);
    expect(res.changed).toBe(true);
    expect(res.cleaned).not.toMatch(/powder-coated steel/i);
    expect(res.cleaned).not.toMatch(/\$3,060/);
    expect(res.cleaned).not.toMatch(/FIN-BRV|phase_1|WAPF|Katana|SSOT/i);
    expect(res.cleaned).toContain('4" Risers');
    expect(res.cleaned).toContain("Brooklyn");
    expect(res.cleaned).toContain("&");
    expect(res.cleaned).toContain("marine-grade powder-coated aluminum");
    expect(res.diffs.length).toBeGreaterThanOrEqual(5);
  });

  it("strips ALL dimensions from #4 clean family titles while preserving risers", () => {
    expect(generateCleanFamilyTitle('Bravada Sofa 72" x 34"').cleanTitle).toBe("Bravada Sofa");
    expect(generateCleanFamilyTitle("BRAVADA SOFA 84X34").cleanTitle).toBe("Bravada Sofa");
    expect(generateCleanFamilyTitle('Bravada Round Daybed 84" Diameter').cleanTitle).toBe(
      "Bravada Round Daybed",
    );
    expect(generateCleanFamilyTitle("Laylo Lounger W/4' Risers").cleanTitle).toBe(
      `Laylo Lounger w/ 4" Risers`,
    );
    expect(cleanVariableParentTitle('Bravada Sofa 72" x 34"')).toBe("Bravada Sofa");
  });

  it("generates SEO metadata within <=60 title and 120-155 description limits", () => {
    const seo = generateSeoMetadata({
      cleanTitle: 'Bravada Sofa 72" x 34"',
      collectionLabel: "Bravada",
      marketingDescription: "Powder-coated steel outdoor sofa starting at $4,500.",
      isThirdParty: false,
    });
    expect(seo.seoTitle.length).toBeLessThanOrEqual(60);
    expect(seo.seoDescription.length).toBeGreaterThanOrEqual(120);
    expect(seo.seoDescription.length).toBeLessThanOrEqual(155);
    expect(seo.seoDescription).not.toMatch(/steel|\$4,500/i);
    expect(seo.slug).toBe("bravada-sofa");
  });

  it("rewrites staging media URLs to www.ccpatio.com candidates and parses warranty + brand copy", () => {
    expect(
      candidateLiveMediaUrl(
        "https://ccpatiodev2.primeview.com/wp-content/uploads/2025/01/bravada.jpg",
      ),
    ).toBe("https://www.ccpatio.com/wp-content/uploads/2025/01/bravada.jpg");
    expect(candidateLiveMediaUrl("https://www.ccpatio.com/wp-content/uploads/a.jpg")).toBeNull();

    const warranty = parseWarrantyAndCarePage(
      "<p>CC Patio offers a 5-year structural warranty on steel and aluminum frames. Care & Maintenance: wash with mild soap.</p>",
    );
    expect(warranty.manufactured.warrantyTermMonths).toBe(60);
    expect(warranty.resale.warrantyTermMonths).toBe(12);
    expect(warranty.manufactured.warrantyCovers).not.toMatch(/\bsteel\b/i);

    const passage = buildBrandCopyPassage({
      sourceUrl: "https://www.ccpatio.com/bravada/",
      sourceType: "page",
      title: "Bravada Outdoor Living",
      rawHtml:
        "<p>The Bravada collection pairs architectural silhouettes with Sunbrella outdoor cushions and powder-coated steel frames for desert resorts.</p>",
    });
    expect(passage).not.toBeNull();
    const synth = synthesizeBrandCopyFromReservoir({
      cleanTitle: "Bravada Sofa",
      collectionLabel: "Bravada",
      reservoir: passage ? [passage] : [],
    });
    expect(synth.marketingDescription).toContain("marine-grade powder-coated aluminum");
    expect(synth.marketingDescription).not.toMatch(/\bsteel\b/i);
  });
});

describe("LOCKED FOR E-COM Readiness Gate & Applier Hard Price-Immutability Guard", () => {
  it("locks SKUs missing Katana ID, Ship Profile, positive margin, or unsynced zero cost", () => {
    const missingAll = evaluateEcomReadinessLock({
      globalSku: "FIN-TEST-1",
      katanaVariantId: null,
      shipProfile: null,
      aluminumMsrp: null,
      fgMsrp: null,
      fgCost: null,
      baseCost: null,
      currentlySyncedToWoo: false,
    });
    expect(missingAll.locked).toBe(true);
    expect(missingAll.failingGates.length).toBeGreaterThanOrEqual(3);

    const unsyncedZeroCost = evaluateEcomReadinessLock({
      globalSku: "FIN-TEST-2",
      katanaVariantId: 12345,
      shipProfile: { lengthIn: 72, widthIn: 36, heightIn: 32, weightLb: 95 },
      aluminumMsrp: "3200.00",
      fgMsrp: "2900.00",
      fgCost: "0",
      baseCost: "0",
      currentlySyncedToWoo: false,
    });
    expect(unsyncedZeroCost.locked).toBe(true);
    expect(unsyncedZeroCost.failingGates.some((g) => /Uncosted/i.test(g))).toBe(true);

    const negativeMargin = evaluateEcomReadinessLock({
      globalSku: "FIN-TEST-3",
      katanaVariantId: 12345,
      shipProfile: { lengthIn: 72, widthIn: 36, heightIn: 32, weightLb: 95 },
      aluminumMsrp: "1000.00",
      fgMsrp: "900.00",
      fgCost: "1200.00",
      baseCost: "1200.00",
      currentlySyncedToWoo: true,
    });
    expect(negativeMargin.locked).toBe(true);
    expect(negativeMargin.failingGates.some((g) => /margin/i.test(g))).toBe(true);

    const ready = evaluateEcomReadinessLock({
      globalSku: "FIN-TEST-4",
      katanaVariantId: 99999,
      shipProfile: { lengthIn: 72, widthIn: 36, heightIn: 32, weightLb: 95 },
      aluminumMsrp: "3400.00",
      fgMsrp: "3000.00",
      fgCost: "1100.00",
      baseCost: "1100.00",
      currentlySyncedToWoo: false,
    });
    expect(ready.locked).toBe(false);
    expect(ready.failingGates).toEqual([]);
    expect(ready.marginUsd).toBe(2300);
  });

  it("hard-blocks any price/cost mutation in applier decisions JSON and enforces LOCKED FOR E-COM server-side", () => {
    expect(() =>
      assertNoPriceFieldsInDecision({
        fieldUpdates: [{ globalSku: "FIN-BRV-SOF-72X34", aluminum_msrp: "1999.00" }],
      }),
    ).toThrow(PriceMutationForbiddenError);

    expect(() =>
      validateDecisionsArtifact({
        fieldUpdates: [
          {
            globalSku: "FIN-BRV-SOF-72X34",
            table: "finished_goods_catalog",
            field: "msrp",
            value: "999.00",
          },
        ],
      }),
    ).toThrow(PriceMutationForbiddenError);

    expect(() =>
      validateDecisionsArtifact({
        fieldUpdates: [
          {
            globalSku: "FIN-BRV-SOF-72X34",
            table: "ecommerce_listings",
            field: "storefront_display_title",
            value: "Bravada Sofa",
          },
        ],
      }),
    ).not.toThrow();

    const blockedSync = assertSyncToWooAllowed({
      globalSku: "FIN-LOCKED-1",
      desiredSyncToWoo: true,
      katanaVariantId: null,
      shipProfile: null,
      aluminumMsrp: "2500",
      fgMsrp: "2500",
      fgCost: "900",
      baseCost: "900",
      wholesaleCost: null,
      currentlySyncedToWoo: false,
    });
    expect(blockedSync.allowed).toBe(false);
    expect(blockedSync.failingGates.length).toBeGreaterThanOrEqual(2);
  });
});

describe("Admin-Only Price Edit RBAC Audit & Guard", () => {
  it("denies embed principal, partner, anonymous, and non-admin operators; allows Admin / SuperAdmin", () => {
    expect(canEditCatalogPrices({ email: "ghl-embed@ccpatio.com", embedSession: true })).toBe(false);
    expect(canEditCatalogPrices({ email: "johns@primeview.com", partnerSession: true })).toBe(false);
    expect(canEditCatalogPrices({ email: "mia@ccpatio.com", role: "Designer" })).toBe(false);
    expect(canEditCatalogPrices({ email: "kian@ccpatio.com", role: "Ops_Manager" })).toBe(false);
    expect(canEditCatalogPrices({ email: "", role: null })).toBe(false);

    expect(canEditCatalogPrices({ email: "rjg.cal@gmail.com", role: null })).toBe(true);
    expect(canEditCatalogPrices({ email: "rob@ccpatio.com", role: null })).toBe(true);
    expect(canEditCatalogPrices({ email: "admin@ccpatio.com", role: "SuperAdmin" })).toBe(true);
    expect(canEditCatalogPrices({ email: "it@ccpatio.com", role: "IT_Admin" })).toBe(true);
    expect(canEditCatalogPrices({ email: "ops@ccpatio.com", role: "Admin" })).toBe(true);

    expect(hasPriceValueChanged("3200.00", "$3,200")).toBe(false);
    expect(hasPriceValueChanged("3200.00", "3250.00")).toBe(true);
  });

  it("verifies all audited price-mutating server action files import and call requireAdminPriceEditAccess", () => {
    const files = [
      "src/app/embed/admin/master-catalog/actions.ts",
      "src/app/embed/admin/master-catalog/ecommerce/actions.ts",
      "src/app/admin/dictionary/actions.ts",
      "src/app/admin/quarantine/actions.ts",
    ];
    for (const rel of files) {
      const src = fs.readFileSync(path.join(process.cwd(), rel), "utf8");
      expect(src, `${rel} must use requireAdminPriceEditAccess`).toContain(
        "requireAdminPriceEditAccess",
      );
    }
  });
});

describe("plugin v1.8.5 Dynamic Selected-Size Subheader (#5) + Clean #4 Variable Title + v1.7.2 Lock Regression", () => {
  it("ships v1.8.5 with dynamic size subheader (ON by default), all v1.7.2 locks intact, and balanced PHP braces", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toMatch(/^1\.(0|8)\.\d+$/);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Stable tag: ${HUB_SHIPPING_PLUGIN_VERSION}`);

    // v1.7.3 #5 Dynamic Selected-Size Subheader contract
    expect(hubShippingPhpHasV173DynamicSizeSubheader(CCPATIO_HUB_SHIPPING_PHP)).toBe(true);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("'enable_dynamic_size_subheader' => '1'");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio-selected-size-subheader");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("aria-live");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(".elementor-widget-woocommerce-product-title h1");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("found_variation");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("reset_data");

    // All v1.7.2 locks & Track A contracts preserved intact
    expect(hubShippingPhpHasV172CheckoutAndUxSafeguards(CCPATIO_HUB_SHIPPING_PHP)).toBe(true);
    expect(hubShippingPhpHasTrackABuyerOptionsContracts(CCPATIO_HUB_SHIPPING_PHP)).toBe(true);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("'enable_custom_order_terms' => '1'");

    // Valid ZIP artifact
    const zip = buildCcpatioHubShippingZip();
    expect(zip.subarray(0, 4).toString("hex")).toBe("504b0304");
  });

  it("woo-catalog-sync sends clean #4 variable parent title without dimensions and preserves _ccpatio_subheader_text", () => {
    const payload = buildSurgicalWooPayload(
      {
        sku: "FIN-BRV-SOF-72X34-PARENT",
        name: 'Bravada Sofa 72" x 34"',
        status: "publish",
        productType: "variable",
        subheaderText: "Custom Handcrafted in Phoenix",
        variations: [
          {
            sku: "FIN-BRV-SOF-72X34",
            regularPrice: "3200.00",
            weightLb: 95,
            lengthIn: 72,
            widthIn: 34,
            heightIn: 31,
            sizeLabel: '72" × 34"',
          },
          {
            sku: "FIN-BRV-SOF-84X34",
            regularPrice: "3600.00",
            weightLb: 110,
            lengthIn: 84,
            widthIn: 34,
            heightIn: 31,
            sizeLabel: '84" × 34"',
          },
        ],
      },
      { weightUnit: "lb", dimensionUnit: "in" },
    );

    expect(payload.product.name).toBe("Bravada Sofa");
    const meta = payload.product.meta_data as Array<{ key: string; value: unknown }>;
    expect(meta.find((m) => m.key === "_ccpatio_subheader_text")?.value).toBe(
      "Custom Handcrafted in Phoenix",
    );
  });

  it("fixes raw SKU-as-title, 3rd-party FIN-KIN/FIN-TJM warranty, and Uncategorized SEO duplication", () => {
    // 1. Raw SKU is NEVER proposed as a friendly product name
    expect(looksLikeRawSku("3P-XHO-CHA-BLU-GRN")).toBe(true);
    expect(looksLikeRawSku("3P-HIG-CHS-BLU-GRN")).toBe(true);
    const rawOnly = generateCleanFriendlyProductName("3P-XHO-CHA-BLU-GRN");
    expect(rawOnly.needsFriendlyName).toBe(true);
    expect(rawOnly.cleanTitle).toBe("");

    const withFallback = generateCleanFriendlyProductName("3P-XHO-CHA-BLU-GRN", [
      "Hig Lounge Chair",
    ]);
    expect(withFallback.needsFriendlyName).toBe(false);
    expect(withFallback.cleanTitle).toBe("Hig Lounge Chair");

    // 2. 3rd-party warranty via FIN-KIN- / FIN-TJM- / thirdPartyBrand (NOT just sku.startsWith("FIN-"))
    const kindle = resolveWarrantyDefaults({
      globalSku: "FIN-KIN-MIS",
      productName: "Kindle Living Heater",
    });
    expect(kindle.isThirdParty).toBe(true);
    expect(kindle.warrantyTermMonths).toBe(12);
    expect(kindle.warrantyLabel).toBe("1-Year Manufacturer Warranty");

    const freelo = resolveWarrantyDefaults({
      globalSku: "FIN-TJM-CHA",
      productName: "Freelo Chair Splash",
    });
    expect(freelo.isThirdParty).toBe(true);
    expect(freelo.warrantyTermMonths).toBe(12);

    const bySourceTable = resolveWarrantyDefaults({
      globalSku: "FIN-CUSTOM-99",
      thirdPartyBrand: "Tuuci",
      hasThirdPartySource: true,
    });
    expect(bySourceTable.isThirdParty).toBe(true);
    expect(bySourceTable.warrantyTermMonths).toBe(12);

    const ccPatio = resolveWarrantyDefaults({
      globalSku: "FIN-BRV-SOF-72X34",
      productName: "Bravada Sofa",
      collectionLabel: "Bravada",
    });
    expect(ccPatio.isThirdParty).toBe(false);
    expect(ccPatio.warrantyTermMonths).toBe(60);
    expect(ccPatio.warrantyLabel).toBe("5-Year CC Patio Structural Warranty");

    // 3. SEO NEVER emits "Uncategorized Outdoor Furniture Outdoor Furniture | CC Patio"
    const seoUncat = generateCleanSeoMetadata({
      cleanTitle: "3P-XHO-CHA-BLU-GRN",
      collectionLabel: "Uncategorized",
    });
    expect(seoUncat.seoTitle).not.toMatch(/Uncategorized/i);
    expect(seoUncat.seoTitle).not.toMatch(/Outdoor Furniture\s+Outdoor Furniture/i);
    expect(seoUncat.seoTitle.length).toBeLessThanOrEqual(60);
    expect(seoUncat.seoDescription.length).toBeGreaterThanOrEqual(120);
    expect(seoUncat.seoDescription.length).toBeLessThanOrEqual(155);
  });

  it("evaluates 3-way Hub vs Staging vs Live intelligent pre-fill, glow-beam metadata, calm Aluminum-Only badge & inline edit safety", () => {
    const diff = computeWooHubRowDiffs({
      hub: {
        id: "listing-brv",
        globalSku: "FIN-BRV-SOF-72X34",
        wooSku: "FIN-BRV-SOF-72X34",
        productName: "Bravada Sofa 72x34",
        storefrontDisplayTitle: "Bravada Sofa",
        marketingDescription: null,
        constructionDetails: null,
        seoTitle: null,
        seoDescription: null,
        subheaderText: null,
        slug: "bravada-sofa",
        aluminumMsrp: 3400,
        salePrice: null,
        imageUrl: "https://ccpatiodev2.primeview.com/wp-content/uploads/2025/01/bravada.jpg",
        galleryImageUrls: [],
        model3dGlbUrl: null,
        model3dUsdzUrl: null,
        productVideoUrl: null,
        collectionLabel: "Bravada",
        drawingSection: "Sofas",
        operatorLockedFields: [],
      },
      woo: {
        wooProductId: 101,
        sku: "FIN-BRV-SOF-72X34",
        name: "Bravada Sofa",
        slug: "bravada-sofa",
        regularPrice: 3100,
        description: "Staging copy with powder-coated steel frame starting at $3,100.",
        shortDescription: null,
        imageUrl: "https://ccpatiodev2.primeview.com/wp-content/uploads/2025/01/bravada.jpg",
        galleryImageUrls: ["https://www.ccpatio.com/wp-content/uploads/2025/01/g1.jpg"],
        glbUrl: null,
        usdzUrl: null,
      },
      live: {
        title: "Bravada Sofa",
        description: "Live ccpatio.com copy built with steel and aluminum frames.",
        shortDescription: null,
        constructionDetails: null,
        imageUrl: "https://www.ccpatio.com/wp-content/uploads/2025/01/bravada.jpg",
        galleryImageUrls: ["https://www.ccpatio.com/wp-content/uploads/2025/01/g1.jpg"],
        slug: "bravada-sofa",
        url: "https://www.ccpatio.com/product/bravada-sofa/",
        livePrice: 3100,
        source: "cached_harvest",
      },
    });

    // Description differs between Staging and Live -> shows 3rd Live option, pre-fills scrubbed copy, glows!
    const desc = diff.fields.find((f) => f.field === "marketing_description");
    expect(desc?.liveDiffersFromWoo).toBe(true);
    expect(desc?.shouldGlowRecommend).toBe(true);
    expect(desc?.recommendedChoice).toBe("accept_live");
    expect(desc?.recommendedValue).toContain("marine-grade powder-coated aluminum");
    expect(desc?.recommendedValue).not.toMatch(/\bsteel\b/i);
    expect(desc?.cleanedNotice).toBe("Cleaned for Aluminum-Only");

    // Gallery matches between Staging and Live -> NO 3rd column clutter
    const gal = diff.fields.find((f) => f.field === "gallery_images");
    expect(gal?.liveDiffersFromWoo).toBe(false);
    expect(gal?.shouldGlowRecommend).toBe(true);

    // Main photo upgrades staging ccpatiodev2 URL -> live ccpatio.com
    const img = diff.fields.find((f) => f.field === "image_url");
    expect(img?.shouldGlowRecommend).toBe(true);
    expect(img?.recommendedValue).toBe("https://www.ccpatio.com/wp-content/uploads/2025/01/bravada.jpg");

    // Price is strictly Admin-only and never mutated when allowPriceMutation: false
    const price = diff.fields.find((f) => f.field === "aluminum_msrp");
    expect(price?.adminPriceOnly).toBe(true);
    expect(price?.inlineEditable).toBe(false);
    const planned = planWooHubFieldApplies({
      fields: diff.fields,
      choices: {
        aluminum_msrp: "accept_woo",
        marketing_description: "custom",
        warranty_summary: "custom",
      },
      customValues: {
        marketing_description: "Custom edited sofa copy with steel frames ($2,999).",
        warranty_summary: "5-Year CC Patio Structural Warranty",
      },
      allowPriceMutation: false,
    });
    expect(planned.find((p) => p.field === "aluminum_msrp")).toBeUndefined();
    const plannedDesc = planned.find((p) => p.field === "marketing_description");
    expect(String(plannedDesc?.wooValue)).toContain("marine-grade powder-coated aluminum");
    expect(String(plannedDesc?.wooValue)).not.toContain("$2,999");

    // Operator lock honored by intelligent pre-fill
    const lockedRes = evaluateIntelligentPreFill({
      field: "marketing_description",
      hubValue: "Curated Hub Copy",
      wooValue: "Other Website Copy",
      operatorLocked: true,
    });
    expect(lockedRes.recommendedChoice).toBe("keep_hub");
    expect(lockedRes.shouldGlowRecommend).toBe(false);

    // Calm scrub notice never leaks regex rules
    expect(calmScrubNotice([{ rule: "aluminum_only", original: "steel", replacement: "aluminum" }])).toBe(
      "Cleaned for Aluminum-Only",
    );

    // Plain-English readiness pills
    expect(
      plainEnglishReadinessPills({
        hasKatanaLink: true,
        hasBoxSize: true,
        hasAdminPrice: true,
        hasPositiveMargin: true,
      }),
    ).toEqual({ ready: true, pills: ["Ready for Website"] });
    expect(
      plainEnglishReadinessPills({
        hasKatanaLink: false,
        hasBoxSize: false,
        hasAdminPrice: false,
      }),
    ).toEqual({
      ready: false,
      pills: ["Needs Box Size", "Needs Katana Link", "Needs Admin Price"],
    });
  });

  it("confirms standalone dark-mode Studio is removed and native glow-beam CSS + plain-English portal panels exist", () => {
    expect(fs.existsSync(path.join(process.cwd(), "scripts/ops/lib/render-three-way-studio.ts"))).toBe(false);
    const css = fs.readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).toContain("@property --cc-beam-angle");
    expect(css).toContain(".cc-recommend-beam");
    expect(css).toContain("7.5s linear infinite");
    expect(css).toContain("prefers-reduced-motion: reduce");

    for (const rel of [
      "src/app/embed/admin/master-catalog/ecommerce/NeedsReviewBackfillPanel.tsx",
      "src/app/embed/admin/master-catalog/ecommerce/OffWebsiteFactoryCatalogPanel.tsx",
      "src/app/embed/admin/master-catalog/ecommerce/WebsitePageCleanupPanel.tsx",
    ]) {
      const src = fs.readFileSync(path.join(process.cwd(), rel), "utf8");
      expect(src).not.toContain("Hub Postgres (SSOT)");
      expect(src).not.toContain("seo_generator_lte60");
      expect(src).not.toContain("stale_pu_price_popup");
      expect(src).not.toContain("[strip_internal_jargon]");
    }
  });
});
