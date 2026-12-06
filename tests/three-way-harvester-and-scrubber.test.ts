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
import { renderThreeWayStudioHtml } from "../scripts/ops/lib/render-three-way-studio";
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
      `Lay'd Lounger With 4" Risers`,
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

describe("Plugin v1.7.3 Dynamic Selected-Size Subheader (#5) + Clean #4 Variable Title + v1.7.2 Lock Regression", () => {
  it("ships v1.7.3 with dynamic size subheader (ON by default), all v1.7.2 locks intact, and balanced PHP braces", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe("1.7.3");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Version: 1.7.3");
    expect(CCPATIO_HUB_SHIPPING_README).toContain("Stable tag: 1.7.3");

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
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("'enable_custom_order_terms' => '0'");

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

  it("renders self-contained offline Visual Studio HTML with Read-Only pricing lock, safe JSON embedding, and zero JS SyntaxErrors", () => {
    const adversarial =
      "Bravada's 72\" Sofa </script><script>alert(1)</script> <!-- comment --> `backtick`\nline2\r\nline3\u2028\u2029";
    const html = renderThreeWayStudioHtml({
      generatedAt: "2026-12-06T00:00:00.000Z",
      mode: { playwrightRan: false, stagingConnected: true, liveReachable: true },
      baselineCounts: {
        skuMappingsTotal: 4276,
        skuMappingsFinishedGood: 1351,
        skuMappingsActive: 453,
        skuMappingsSyncToWooTrue: 111,
        skuMappingsSyncToWooFalse: 1240,
        finishedGoodsCatalogTotal: 1374,
        ecommerceListingsLive: 186,
        ecommerceListingsPhase1: 71,
        ecommerceListingsLater: 115,
        catalogShipProfilesTotal: 175,
        thirdPartySourcesTotal: 26,
        productBomLines: 3343,
        skuAliasesTotal: 413,
        productAssetsTotal: 0,
        finishAssetsTotal: 231,
        storefrontAddonsActive: 19,
        stagingParentsTotal: 89,
        stagingVariationsTotal: 166,
        stagingWapfCount: 73,
        liveSitemapProducts: 87,
        liveStoreApiProducts: 82,
        livePagesCount: 66,
        livePostsCount: 34,
        brandReservoirPassages: 50,
        unlistedSynced12Count: 12,
        katanaUnsyncedStagingCount: 1188,
        mediaRewritesVerified200: 10,
        mediaRewritesFailed: 0,
      },
      fieldMatrix22: [
        {
          number: 4,
          label: "Clean Family Title",
          hubTarget: "ecommerce_listings.storefront_display_title",
          populatedCount: 186,
          totalCount: 186,
          notes: adversarial,
        },
      ],
      extraHubColumnsDiscovered: [],
      tab1Families: [
        {
          familyKey: "bravada-sofa",
          cleanFamilyTitle: adversarial,
          collectionLabel: "Bravada",
          skuCount: 1,
          globalSkus: ["FIN-BRV-SOF-72X34"],
          listingIds: ["listing-1"],
          heroImageUrl: "https://www.ccpatio.com/wp-content/uploads/hero'test\".jpg",
          readOnlyPriceRange: "$3,200.00",
          sharedProposals: [
            {
              field: "marketing_description",
              table: "ecommerce_listings",
              currentHub: null,
              proposedValue: adversarial,
              source: "live_ccpatio",
              safeFill: true,
              operatorLocked: false,
              scrubDiffs: [],
            },
          ],
          perSkuProposals: [],
        },
      ],
      tab2Conflicts: [],
      tab3CatalogRows: [],
      tab3UnlistedSynced12: [],
      tab3Orphans: [],
      tab4Contradictions: [],
    });

    expect(html).toContain("PRICING 100% READ-ONLY (ADMIN-ONLY IN HUB)");
    expect(html).toContain("approved-hub-decisions.json");
    expect(html).toContain("READ_ONLY_ZERO_PRICE_MUTATIONS");
    expect(html).toContain("LOCKED FOR E-COM");
    expect(html).toContain('id="bootErrorBanner"');
    expect(html).not.toContain('onclick="openZoom(');

    const scriptBlocks = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/gi)];
    expect(scriptBlocks.length).toBe(3);

    let jsonBlockCount = 0;
    let executableBlockCount = 0;
    for (const [, attrs, body] of scriptBlocks) {
      if (attrs.includes('type="application/json"')) {
        jsonBlockCount += 1;
        expect(body).not.toMatch(/<\/script/i);
        expect(body).not.toContain("<!--");
        const parsed = JSON.parse(body);
        expect(parsed.tab1Families[0].cleanFamilyTitle).toBe(adversarial);
        expect(parsed.fieldMatrix22[0].notes).toBe(adversarial);
      } else {
        executableBlockCount += 1;
        expect(() => new Function(body)).not.toThrow();
      }
    }
    expect(jsonBlockCount).toBe(1);
    expect(executableBlockCount).toBe(2);
  });
});
