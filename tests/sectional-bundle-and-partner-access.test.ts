import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  canSelfRegisterHubEmail,
  evaluateLaunchpadRouteAccess,
  isStorefrontPartnerEmail,
  resolveLaunchpadAccess,
  storefrontPartnerEmailsFromEnv,
} from "@/lib/launchpad-rbac";
import {
  isAuthorizedPortalOperatorSession,
  isPartnerPrincipalForInternalRoutes,
  isPartnerRestrictedInternalPath,
} from "@/lib/internal-route-guard";
import {
  evaluateBackofficeAccess,
  isBackofficeAllowedEmail,
  shouldShowBackofficeLaunchpadLink,
} from "@/server/backoffice/access";
import {
  canAccessEcommercePortal,
  canAccessFullMasterCatalog,
  canEditWooInfrastructureSecrets,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  normalizeSizeChildDisplayTitle,
  extractSkuDimensionTokens,
} from "@/server/ecommerce/title-clean";
import { buildWebsiteFamilyCards } from "@/server/ecommerce/website-families";
import {
  calculateSectionalSetPrice,
  expandSetComponentsForManufacturing,
  extractPreservedSectionalMetaEntries,
  formatSectionalSetBadge,
  readSectionalBundleFromListingMeta,
  shouldSuppressStandaloneWooPush,
  stripSectionalMetaFromMaterialSlots,
  summarizeSectionalDimensions,
  writeSectionalBundleToListingMeta,
  writeSectionalMemberLinkToListingMeta,
  type SectionalBundleConfig,
  type SectionalComponentCatalogInfo,
} from "@/server/ecommerce/sectional-bundle-pure";
import { buildSurgicalWooPayload } from "@/server/woocommerce/woo-catalog-sync";
import { computeWooHubRowDiffs } from "@/server/ecommerce/woo-row-discrepancy";
import {
  buildWooCheckoutQuote,
  type CatalogDimRow,
} from "@/server/shipping/woo-checkout-quote";

function readSource(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

describe("1. Scoped Storefront Partner Access (johns@primeview.com & HUB_STOREFRONT_PARTNER_EMAILS)", () => {
  it("grants johns@primeview.com Storefront Catalog access and supports HUB_STOREFRONT_PARTNER_EMAILS env list", () => {
    expect(isStorefrontPartnerEmail("johns@primeview.com")).toBe(true);
    expect(isStorefrontPartnerEmail("JOHNS@PRIMEVIEW.COM")).toBe(true);
    expect(isStorefrontPartnerEmail("stranger@example.com")).toBe(false);

    const env = {
      HUB_STOREFRONT_PARTNER_EMAILS: "yardi@primeview.com, newpartner@primeview.com",
    };
    expect(storefrontPartnerEmailsFromEnv(env)).toEqual([
      "yardi@primeview.com",
      "newpartner@primeview.com",
    ]);
    expect(isStorefrontPartnerEmail("newpartner@primeview.com", env)).toBe(true);

    const access = resolveLaunchpadAccess({ email: "johns@primeview.com" });
    expect(access.approved).toBe(true);
    expect(access.isSuperAdmin).toBe(false);
    expect(access.isStorefrontPartner).toBe(true);
    expect(access.modules).toEqual(["ghlhub"]);

    // Storefront Catalog portal allowed, full Master Catalog / Mission Control denied.
    expect(canAccessEcommercePortal({ email: "johns@primeview.com" })).toBe(true);
    expect(canAccessFullMasterCatalog({ email: "johns@primeview.com" })).toBe(false);
    expect(canEditWooInfrastructureSecrets({ partnerSession: true })).toBe(false);

    // Root hub.ccpatio.com auto-redirects scoped storefront partners straight to Storefront Catalog.
    const rootPage = readSource("src/app/page.tsx");
    expect(rootPage).toContain("access.isStorefrontPartner");
    expect(rootPage).toContain('redirect("/embed/admin/master-catalog")');
  });

  it("strictly denies johns@primeview.com from /backoffice, financial/ledger routes, and system mutations", () => {
    // /backoffice stays strictly locked to rjg.cal@gmail.com + AAL2 TOTP MFA.
    expect(isBackofficeAllowedEmail("johns@primeview.com")).toBe(false);
    expect(shouldShowBackofficeLaunchpadLink("johns@primeview.com")).toBe(false);
    const backofficeDecision = evaluateBackofficeAccess({
      email: "johns@primeview.com",
      aal: "aal2",
      hasTotpFactor: true,
      requireAal2: true,
    });
    expect(backofficeDecision.allowed).toBe(false);
    if (!backofficeDecision.allowed) {
      expect(backofficeDecision.reason).toBe("email_denied");
    }

    // Proxy/launchpad guards explicitly block backoffice, ledger, QBO, Clover, and admin routes.
    const deniedPaths = [
      "/backoffice",
      "/api/backoffice/proforma",
      "/api/backoffice/export",
      "/mission-control",
      "/admin/keys",
      "/admin/sync-shipping",
      "/admin/order-triage",
      "/admin/quarantine",
      "/api/auth/qbo/connect",
      "/api/embed/orders",
      "/embed/orders",
      "/embed/order-desk",
      "/api/webhooks/clover",
      "/api/webhooks/woocommerce",
    ];
    for (const pathname of deniedPaths) {
      const decision = evaluateLaunchpadRouteAccess({
        pathname,
        email: "johns@primeview.com",
      });
      expect(decision.allowed, `expected ${pathname} denied for johns@primeview.com`).toBe(
        false,
      );
      expect(decision.reason).toBe("module_denied");
    }

    // Internal route guard treats johns@primeview.com as partner and blocks internal routes.
    expect(
      isPartnerPrincipalForInternalRoutes({ email: "johns@primeview.com" }),
    ).toBe(true);
    expect(isPartnerRestrictedInternalPath("/backoffice")).toBe(true);
    expect(isPartnerRestrictedInternalPath("/api/backoffice/proforma")).toBe(true);
    expect(isPartnerRestrictedInternalPath("/api/auth/qbo/connect")).toBe(true);
    expect(isPartnerRestrictedInternalPath("/api/embed/orders")).toBe(true);
    expect(
      isAuthorizedPortalOperatorSession({
        email: "johns@primeview.com",
        name: "John",
        ghl_role: "partner_ecommerce",
      } as never),
    ).toBe(false);
  });

  it("allows @ccpatio.com and allowlisted storefront partner emails to self-register while blocking unallowlisted external emails", () => {
    const env = {
      HUB_STOREFRONT_PARTNER_EMAILS:
        "johnsamuel@primeview.com,yardifox@gmail.com,johns@primeview.com",
    };
    expect(canSelfRegisterHubEmail("qa.test@ccpatio.com", env)).toBe(true);
    expect(canSelfRegisterHubEmail("johns@primeview.com", env)).toBe(true);
    expect(canSelfRegisterHubEmail("johnsamuel@primeview.com", env)).toBe(true);
    expect(canSelfRegisterHubEmail("yardifox@gmail.com", env)).toBe(true);
    expect(canSelfRegisterHubEmail("YARDIFOX@GMAIL.COM", env)).toBe(true);
    expect(canSelfRegisterHubEmail("yardi@primeview.com", env)).toBe(true);

    // Unallowlisted external emails must stay fail-closed.
    expect(canSelfRegisterHubEmail("rogue.user@gmail.com", env)).toBe(false);
    expect(canSelfRegisterHubEmail("stranger@example.com", env)).toBe(false);
    expect(canSelfRegisterHubEmail("", env)).toBe(false);

    // Client form delegates domain/allowlist check to server action (so server-only HUB_STOREFRONT_PARTNER_EMAILS works).
    const formSrc = readSource("src/app/LandingRegisterForm.tsx");
    expect(formSrc).not.toContain('!email.endsWith("@ccpatio.com")');
    expect(formSrc).toContain("Create @ccpatio.com Account");

    const actionsSrc = readSource("src/app/register-actions.ts");
    expect(actionsSrc).toContain("canSelfRegisterHubEmail(email)");
    expect(actionsSrc).toContain(
      "Access denied. Must use a @ccpatio.com email address.",
    );
  });
});

describe("2. Default Catalog View (Website Families) & Cloned Size Title Normalization", () => {
  it("defaults Catalog view mode to Website Families while keeping All SKUs one click away", () => {
    const portal = readSource(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(portal).toMatch(
      /const \[tab3View, setTab3View\] = useState<[\s\S]*?>\("families"\)/,
    );
    expect(portal).toContain('data-testid="tab3-view-all"');
    expect(portal).toContain('data-testid="tab3-view-families"');
  });

  it("normalizes cloned Bravada Sofa 72\" titles on 84X34 and 96X34 SKUs idempotently and groups under Bravada Sofa", () => {
    expect(extractSkuDimensionTokens("FIN-BRV-SOF-84X34")).toEqual({
      primaryIn: 84,
      secondaryIn: 34,
      isDiameter: false,
    });
    expect(extractSkuDimensionTokens("FIN-BRV-SOF-96X34")).toEqual({
      primaryIn: 96,
      secondaryIn: 34,
      isDiameter: false,
    });

    const fix84 = normalizeSizeChildDisplayTitle({
      globalSku: "FIN-BRV-SOF-84X34",
      title: 'Bravada Sofa 72"',
      productName: 'BRAVADA SOFA 72"',
    });
    expect(fix84.titleHadMismatchedSize).toBe(true);
    expect(fix84.mismatchedSizeToken).toBe('72"');
    expect(fix84.displayTitle).toBe('Bravada Sofa 84"');
    expect(fix84.familyTitle).toBe("Bravada Sofa");

    // Idempotent when re-run on already-corrected title.
    const fix84Again = normalizeSizeChildDisplayTitle({
      globalSku: "FIN-BRV-SOF-84X34",
      title: fix84.displayTitle,
    });
    expect(fix84Again.titleHadMismatchedSize).toBe(false);
    expect(fix84Again.displayTitle).toBe('Bravada Sofa 84"');

    const fix96 = normalizeSizeChildDisplayTitle({
      globalSku: "FIN-BRV-SOF-96X34",
      title: 'Bravada Sofa 72"',
      productName: 'BRAVADA SOFA 72"',
    });
    expect(fix96.titleHadMismatchedSize).toBe(true);
    expect(fix96.displayTitle).toBe('Bravada Sofa 96"');
    expect(fix96.familyTitle).toBe("Bravada Sofa");

    // Never mutates riser/height callouts.
    const risers = normalizeSizeChildDisplayTitle({
      globalSku: "FIN-BRV-SOF-84X34",
      title: 'Bravada Sofa With 6" Risers',
    });
    expect(risers.titleHadMismatchedSize).toBe(false);
    expect(risers.displayTitle).toBe('Bravada Sofa With 6" Risers');

    // Groups cleanly under one "Bravada Sofa" family in Website Families with 72" / 84" / 96".
    const cards = buildWebsiteFamilyCards([
      {
        globalSku: "FIN-BRV-SOF-72X34",
        productName: 'BRAVADA SOFA 72"',
        storefrontDisplayTitle: 'Bravada Sofa 72"',
      },
      {
        globalSku: "FIN-BRV-SOF-84X34",
        productName: 'BRAVADA SOFA 72"',
        storefrontDisplayTitle: 'Bravada Sofa 72"',
      },
      {
        globalSku: "FIN-BRV-SOF-96X34",
        productName: 'BRAVADA SOFA 72"',
        storefrontDisplayTitle: 'Bravada Sofa 72"',
      },
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.familyTitle).toBe("Bravada Sofa");
    expect(cards[0]!.sizeOptions).toEqual(['72"', '84"', '96"']);
    expect(
      cards[0]!.children.find((c) => c.globalSku === "FIN-BRV-SOF-84X34")
        ?.storefrontDisplayTitle,
    ).toBe('Bravada Sofa 84"');
    expect(
      cards[0]!.children.find((c) => c.globalSku === "FIN-BRV-SOF-96X34")
        ?.storefrontDisplayTitle,
    ).toBe('Bravada Sofa 96"');
  });
});

describe("3. Multi-Piece 3-Piece Bravada Sectional (Pricing, LTL Quote, Manufacturing Explosion, Woo Push)", () => {
  const bravadaSetSku = "FIN-BRV-SEC-3PC-SET";
  const pieceSkus = {
    left: "FIN-BRV-LEF-ARM-SOF-84X34",
    corner: "FIN-BRV-CRN-SEC-36X36",
    right: "FIN-BRV-RIG-ARM-SOF-72X34",
  } as const;

  const bundleConfig: SectionalBundleConfig = {
    isMultiPieceSet: true,
    setPieceCountLabel: "3-Piece Sectional",
    components: [
      {
        sku: pieceSkus.left,
        qty: 1,
        pieceLabel: 'Bravada Left-Arm Sofa 84"',
        orientation: "LS",
      },
      {
        sku: pieceSkus.corner,
        qty: 1,
        pieceLabel: 'Bravada Corner Piece 36"',
        orientation: "standard",
      },
      {
        sku: pieceSkus.right,
        qty: 1,
        pieceLabel: 'Bravada Right-Arm Sofa 72"',
        orientation: "RS",
      },
    ],
    pricingMode: "sum_pieces",
    componentStandaloneMode: "set_only_hide_standalone",
  };

  const catalogBySku = new Map<string, SectionalComponentCatalogInfo>([
    [
      pieceSkus.left,
      {
        sku: pieceSkus.left,
        title: 'Bravada Left-Arm Sofa 84"',
        aluminumMsrp: 4200,
        widthIn: 84,
        depthIn: 34,
        heightIn: 31,
        weightLb: 115,
        katanaSku: pieceSkus.left,
      },
    ],
    [
      pieceSkus.corner,
      {
        sku: pieceSkus.corner,
        title: 'Bravada Corner Piece 36"',
        aluminumMsrp: 2150,
        widthIn: 36,
        depthIn: 36,
        heightIn: 31,
        weightLb: 68,
        katanaSku: pieceSkus.corner,
      },
    ],
    [
      pieceSkus.right,
      {
        sku: pieceSkus.right,
        title: 'Bravada Right-Arm Sofa 72"',
        aluminumMsrp: 3850,
        widthIn: 72,
        depthIn: 34,
        heightIn: 31,
        weightLb: 102,
        katanaSku: pieceSkus.right,
      },
    ],
  ]);

  it("persists cleanly in existing JSONB metadata without clobbering 3D material slots", () => {
    const existing3dSlots = [
      { slot: "frame_finish", mesh_name: "Aluminum_Frame" },
      { slot: "cushion_fabric", mesh_name: "Seat_Cushion" },
    ];
    const written = writeSectionalBundleToListingMeta(existing3dSlots, bundleConfig);
    const parsed = readSectionalBundleFromListingMeta(written);
    expect(parsed).toEqual(bundleConfig);
    expect(formatSectionalSetBadge(parsed)).toBe("3-Piece Set");

    // 3D viewer slot reader strips sectional metadata cleanly.
    expect(stripSectionalMetaFromMaterialSlots(written)).toEqual(existing3dSlots);
    // 3D slot writer preserves sectional entries.
    expect(extractPreservedSectionalMetaEntries(written)).toHaveLength(1);
  });

  it("computes combined price in both sum_pieces and custom_set_price modes", () => {
    const sumPrice = calculateSectionalSetPrice(bundleConfig, catalogBySku, 9500);
    expect(sumPrice.effectiveMsrp).toBe(10200); // 4200 + 2150 + 3850
    expect(sumPrice.summedPiecesMsrp).toBe(10200);
    expect(sumPrice.missingPriceSkus).toEqual([]);

    const customPrice = calculateSectionalSetPrice(
      { ...bundleConfig, pricingMode: "custom_set_price" },
      catalogBySku,
      9650,
    );
    expect(customPrice.effectiveMsrp).toBe(9650);
    expect(customPrice.summedPiecesMsrp).toBe(10200);
  });

  it("expands all 3 pieces' weights and dimensions in /api/shipping/quote LTL math", async () => {
    const dimMap = new Map<string, CatalogDimRow>([
      [
        pieceSkus.left,
        {
          globalSku: pieceSkus.left,
          lengthIn: 84,
          widthIn: 34,
          heightIn: 31,
          weightLb: 115,
          shipMode: "ltl",
          ltlClass: "175",
          stackable: false,
        },
      ],
      [
        pieceSkus.corner,
        {
          globalSku: pieceSkus.corner,
          lengthIn: 36,
          widthIn: 36,
          heightIn: 31,
          weightLb: 68,
          shipMode: "ltl",
          ltlClass: "175",
          stackable: false,
        },
      ],
      [
        pieceSkus.right,
        {
          globalSku: pieceSkus.right,
          lengthIn: 72,
          widthIn: 34,
          heightIn: 31,
          weightLb: 102,
          shipMode: "ltl",
          ltlClass: "175",
          stackable: false,
        },
      ],
    ]);

    const quote = await buildWooCheckoutQuote(
      {
        destination: {
          country: "US",
          state: "AZ",
          postcode: "85251",
          city: "Scottsdale",
          residential: true,
        },
        items: [{ sku: bravadaSetSku, quantity: 1 }],
      },
      {
        resolveAliases: async (skus) => new Map(skus.map((s) => [s, s])),
        loadSectionalBundles: async () => new Map([[bravadaSetSku, bundleConfig]]),
        loadDims: async () => dimMap,
        forceFallback: true,
      },
    );

    expect(quote.ok).toBe(true);
    // 3 sectional frame pieces → 3 dedicated Packet 1.1 skids, content 115 + 68 + 102 = 285 lb + 3 × 55 lb skid tare = 450 lb.
    expect(quote.palletSummary.palletCount).toBe(3);
    expect(quote.palletSummary.totalWeightLbs).toBe(450);
    expect(quote.palletSummary.usedFallbackDims).toBe(false);
  });

  it("explodes into all 3 underlying Katana SKUs for manufacturing while keeping set totals intact", () => {
    const exploded = expandSetComponentsForManufacturing(
      bravadaSetSku,
      2,
      new Map([[bravadaSetSku, bundleConfig]]),
      (sku) => `KAT-${sku}`,
    );
    expect(exploded.isMultiPieceSet).toBe(true);
    expect(exploded.requestedQty).toBe(2);
    expect(exploded.manufacturingLines).toEqual([
      {
        hubSku: pieceSkus.left,
        katanaSku: `KAT-${pieceSkus.left}`,
        qty: 2,
        pieceLabel: 'Bravada Left-Arm Sofa 84"',
        fromSetSku: bravadaSetSku,
      },
      {
        hubSku: pieceSkus.corner,
        katanaSku: `KAT-${pieceSkus.corner}`,
        qty: 2,
        pieceLabel: 'Bravada Corner Piece 36"',
        fromSetSku: bravadaSetSku,
      },
      {
        hubSku: pieceSkus.right,
        katanaSku: `KAT-${pieceSkus.right}`,
        qty: 2,
        pieceLabel: 'Bravada Right-Arm Sofa 72"',
        fromSetSku: bravadaSetSku,
      },
    ]);
  });

  it("suppresses standalone Woo push for set_only_hide_standalone pieces & pushes set cleanly with Included Pieces", () => {
    // Component listing with member link is suppressed (draft) from standalone Woo push.
    const memberSlots = writeSectionalMemberLinkToListingMeta(
      [],
      bravadaSetSku,
      "set_only_hide_standalone",
    );
    const suppression = shouldSuppressStandaloneWooPush(pieceSkus.left, {
      listingMeta: memberSlots,
    });
    expect(suppression.suppressed).toBe(true);
    expect(suppression.status).toBe("draft");
    expect(suppression.parentSetSkus).toEqual([bravadaSetSku]);

    // Standalone payload forces draft + _ccpatio_set_only_hidden meta.
    const suppressedWoo = buildSurgicalWooPayload(
      {
        sku: pieceSkus.left,
        name: 'Bravada Left-Arm Sofa 84"',
        productType: "simple",
        status: "publish",
        suppressStandaloneBecauseSetOnly: true,
        variations: [
          {
            sku: pieceSkus.left,
            regularPrice: 4200,
            weightLb: 115,
            lengthIn: 84,
            widthIn: 34,
            heightIn: 31,
          },
        ],
      },
      { weightUnit: "lb", dimensionUnit: "in" },
    );
    expect(suppressedWoo.product.status).toBe("draft");

    // Set pushes as a clean single WooCommerce product preserving website categories (omitted by default).
    const setWoo = buildSurgicalWooPayload(
      {
        sku: bravadaSetSku,
        name: "Bravada 3-Piece Sectional",
        productType: "simple",
        status: "publish",
        description: "<p>Handcrafted outdoor aluminum sectional.</p>",
        sectionalBundle: bundleConfig,
        sectionalComponentsInfo: [...catalogBySku.values()],
        categories: [{ name: "Sectionals" }],
        variations: [
          {
            sku: bravadaSetSku,
            regularPrice: 9500,
            weightLb: 285,
            lengthIn: 120,
            widthIn: 84,
            heightIn: 31,
          },
        ],
      },
      { weightUnit: "lb", dimensionUnit: "in" },
    );
    expect(setWoo.product.status).toBe("publish");
    expect(setWoo.product.regular_price).toBe("10200.00");
    // Use Website category protection default: categories omitted unless explicitly overridden.
    expect(setWoo.product.categories).toBeUndefined();
    expect(String(setWoo.product.description)).toContain(
      "Included Pieces &amp; Dimensions",
    );
    expect(String(setWoo.product.description)).toContain("Bravada Left-Arm Sofa 84&quot;");
    expect(String(setWoo.product.description)).toContain("Bravada Corner Piece 36&quot;");
    expect(String(setWoo.product.description)).toContain("Bravada Right-Arm Sofa 72&quot;");

    // Hub vs Woo discrepancy shows included pieces in Product Details & Product Sizes.
    const diff = computeWooHubRowDiffs({
      hub: {
        id: "set-id",
        globalSku: bravadaSetSku,
        wooSku: bravadaSetSku,
        productName: "Bravada 3-Piece Sectional",
        storefrontDisplayTitle: "Bravada 3-Piece Sectional",
        marketingDescription: "Coastal aluminum 3-piece sectional.",
        seoDescription: null,
        slug: null,
        aluminumMsrp: 10200,
        imageUrl: null,
        model3dGlbUrl: null,
        model3dUsdzUrl: null,
        sectionalBundle: bundleConfig,
        sectionalComponentsInfo: [...catalogBySku.values()],
      },
      woo: null,
    });
    const detailsField = diff.fields.find((f) => f.field === "marketing_description");
    const sizesField = diff.fields.find((f) => f.field === "dimensions_summary");
    expect(String(detailsField?.hubValue)).toContain("Included Pieces & Dimensions");
    expect(String(detailsField?.hubValue)).toContain('Bravada Corner Piece 36"');
    expect(String(sizesField?.hubValue)).toContain("3-Piece Sectional");
    expect(String(sizesField?.hubValue)).toContain("285 lb");

    const summary = summarizeSectionalDimensions(bundleConfig, catalogBySku);
    expect(summary.pieceCount).toBe(3);
    expect(summary.totalWeightLb).toBe(285);
  });

  it("contains zero forbidden developer jargon in SectionalBundleBuilderModal user-visible copy", () => {
    const modalSrc = readSource(
      "src/components/ecommerce/SectionalBundleBuilderModal.tsx",
    );
    const forbidden = /\b(SSOT|ACF|JSON|API|payload|schema|GLB|USDZ)\b/i;
    expect(modalSrc).not.toMatch(forbidden);
  });
});
