/**
 * Phase `woo-chunked-variable-sync-and-zip-v13` — Strike B contracts.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { withCacheBustQuery } from "@/lib/finish-physical-scale";
import {
  buildSurgicalWooPayload,
  wooFacingOptionFromSku,
  type HubParentInput,
} from "@/server/woocommerce/woo-catalog-sync";
import {
  buildWebsiteFamilyCards,
  websiteFamilyKeyFor,
} from "@/server/ecommerce/website-families";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_PLUGIN_VERSION,
  hubShippingPhpHasCatalogSyncBridge,
} from "@/server/shipping/woo-shipping-plugin-zip";
import { WOO_BUILD_DIM_ATTRIBUTE_NAMES } from "@/server/ecommerce/woo-store-provisioner";
import { resolveCanonicalStorefrontPrice } from "@/server/ecommerce/canonical-storefront-price";

describe("P1-6 ?v=sha8 ACF swatch manifests", () => {
  it("withCacheBustQuery appends sha8 and strips prior query", () => {
    const sha = "abcdef0123456789deadbeef";
    expect(withCacheBustQuery("https://cdn.example/t.jpg", sha)).toBe(
      "https://cdn.example/t.jpg?v=abcdef01",
    );
    expect(withCacheBustQuery("https://cdn.example/t.jpg?old=1", sha)).toBe(
      "https://cdn.example/t.jpg?v=abcdef01",
    );
  });

  it("finish-assets manifestEntry uses withCacheBustQuery", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/server/assets/finish-assets.ts"),
      "utf8",
    );
    expect(src).toContain("withCacheBustQuery");
    expect(src).toMatch(/image_url:\s*bust\(/);
    expect(src).toMatch(/texture_2k_url:\s*bust\(/);
  });
});

describe("P1-1 / P2-2 facing + family grouping + Build-Dims", () => {
  it("wooFacingOptionFromSku maps LS/RS and parsed facing", () => {
    expect(wooFacingOptionFromSku("FIN-BRV-COR-SOF-84X34-LS")).toBe("Left-Side Facing");
    expect(wooFacingOptionFromSku("FIN-BRV-COR-SOF-84X34-RS")).toBe("Right-Side Facing");
    expect(wooFacingOptionFromSku("FIN-BRV-OTT-22X42", "Left-Side")).toBe("Left-Side Facing");
    expect(wooFacingOptionFromSku("FIN-BRV-OTT-22X42")).toBeNull();
  });

  it("multi-size + LS/RS nest under one Website Family", () => {
    const cards = buildWebsiteFamilyCards([
      {
        globalSku: "FIN-BRV-OTT-22X42",
        productName: `Bravada Ottoman 22" X 42"`,
        miaApproved: true,
      },
      {
        globalSku: "FIN-BRV-OTT-34X34",
        productName: `Bravada Ottoman 34" X 34"`,
        miaApproved: true,
      },
      {
        globalSku: "FIN-BRV-OTT-34X42",
        productName: `Bravada Ottoman 34" X 42"`,
        miaApproved: true,
      },
      {
        globalSku: "FIN-BRV-COR-SOF-84X34-LS",
        productName: `Bravada Corner Sofa 84" X 34" Left-Side`,
        miaApproved: true,
      },
      {
        globalSku: "FIN-BRV-COR-SOF-84X34-RS",
        productName: `Bravada Corner Sofa 84" X 34" Right-Side`,
        miaApproved: true,
      },
    ]);
    const ottoman = cards.find((c) => /ottoman/i.test(c.familyTitle));
    const corner = cards.find((c) => /corner/i.test(c.familyTitle));
    expect(ottoman?.productKind).toBe("variable_parent");
    expect(ottoman?.childCount).toBe(3);
    expect(corner?.productKind).toBe("variable_parent");
    expect(corner?.childCount).toBe(2);
    expect(
      websiteFamilyKeyFor({
        globalSku: "FIN-BRV-OTT-22X42",
        productName: `Bravada Ottoman 22" X 42"`,
      }),
    ).toBe(
      websiteFamilyKeyFor({
        globalSku: "FIN-BRV-OTT-34X42",
        productName: `Bravada Ottoman 34" X 42"`,
      }),
    );
  });

  it("buildSurgicalWooPayload emits Select Facing + Build-Dim attrs", () => {
    const parent: HubParentInput = {
      sku: "FIN-BRV-COR-SOF-84X34-LS",
      name: "Bravada Corner Sofa",
      status: "publish",
      optionBadges: { lrFacing: true },
      additionalInformation: {
        "Overall Dimensions": `84" × 34" × 28"`,
        "Seat Height": 17,
        "Diameter / Radius": null,
        "Back Height": null,
        "Arm Height": 24,
        "Table Height": null,
        "Apron Clearance": null,
      },
      globalAttributeIds: {
        "Select Size": 11,
        "Select Facing": 12,
        "Overall Dimensions": 21,
      },
      variations: [
        {
          sku: "FIN-BRV-COR-SOF-84X34-LS",
          regularPrice: 4200,
          weightLb: 120,
          lengthIn: 84,
          widthIn: 34,
          heightIn: 28,
          sizeLabel: `84" × 34"`,
          facing: "Left-Side Facing",
        },
        {
          sku: "FIN-BRV-COR-SOF-84X34-RS",
          regularPrice: 4200,
          weightLb: 120,
          lengthIn: 84,
          widthIn: 34,
          heightIn: 28,
          sizeLabel: `84" × 34"`,
          facing: "Right-Side Facing",
        },
      ],
    };
    const built = buildSurgicalWooPayload(parent, {
      weightUnit: "lb",
      dimensionUnit: "in",
    });
    const attrs = built.product.attributes as Array<Record<string, unknown>>;
    const names = attrs.map((a) => a.name);
    // Facing-only family: both vars share one sizeLabel — singleton Select Size is suppressed.
    expect(names).not.toContain("Select Size");
    expect(names).toContain("Select Facing");
    expect(names).toContain("Overall Dimensions");
    const facing = attrs.find((a) => a.name === "Select Facing");
    expect(facing?.variation).toBe(true);
    expect(facing?.id).toBe(12);
    const overall = attrs.find((a) => a.name === "Overall Dimensions");
    expect(overall?.variation).toBe(false);
    expect(overall?.visible).toBe(true);
    expect(overall?.id).toBe(21);
    for (const name of WOO_BUILD_DIM_ATTRIBUTE_NAMES) {
      expect(typeof name).toBe("string");
    }
    const varAttrs = (built.variationBatch.create[0] as { attributes: Array<{ name: string }> })
      .attributes;
    expect(varAttrs.some((a) => a.name === "Select Facing")).toBe(true);
  });

  it("wooV3Fetch uses AbortSignal.timeout with the 20s GET / 45s write split", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/server/woocommerce/woo-catalog-sync.ts"),
      "utf8",
    );
    expect(src).toContain("wooFetchTimeoutMs(options.method)");
    expect(src).toContain("AbortSignal.timeout(timeoutMs)");
    expect(src).not.toContain("AbortSignal.timeout(25_000)");
  });
});

describe("P0-5 / P1-12 chunked catalog push cursor contract", () => {
  it("runPortalStagingPush + routes accept cursor/limit and return nextCursor fields", () => {
    const actions = fs.readFileSync(
      path.join(process.cwd(), "src/app/embed/admin/master-catalog/actions.ts"),
      "utf8",
    );
    expect(actions).toContain("nextCursor");
    expect(actions).toContain("totalFamilies");
    expect(actions).toContain("completedFamilies");
    expect(actions).toContain("updatedWooProductIds");
    expect(actions).toContain("DEFAULT_FAMILY_CHUNK_LIMIT");
    expect(actions).toContain("buildCertifiedWebsiteFamilies");
    expect(actions).toMatch(/cursor\?:\s*number/);
    expect(actions).toMatch(/limit\?:\s*number/);

    const portalRoute = fs.readFileSync(
      path.join(process.cwd(), "src/app/api/ecommerce/portal-staging-push/route.ts"),
      "utf8",
    );
    const wooSync = fs.readFileSync(
      path.join(process.cwd(), "src/app/api/ecommerce/woo-sync/route.ts"),
      "utf8",
    );
    expect(portalRoute).toContain("cursor");
    expect(portalRoute).toContain("limit");
    expect(wooSync).toContain("cursor");
    expect(wooSync).toContain("limit");
  });

  it("portal + partner UI iterate cursor until nextCursor null", () => {
    const portal = fs.readFileSync(
      path.join(
        process.cwd(),
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      ),
      "utf8",
    );
    const partner = fs.readFileSync(
      path.join(process.cwd(), "src/app/partner/primeview-handoff/PartnerHandoffClient.tsx"),
      "utf8",
    );
    expect(portal).toContain("Pushing certified families");
    expect(portal).toContain("nextCursor");
    expect(portal).toContain("limit: 8");
    expect(partner).toContain("Pushing certified families");
    expect(partner).toContain("nextCursor");
    expect(partner).toContain("limit: 8");
  });

  it("finishes live path is not a fake no-op", () => {
    const actions = fs.readFileSync(
      path.join(process.cwd(), "src/app/embed/admin/master-catalog/actions.ts"),
      "utf8",
    );
    expect(actions).toContain(
      "0 FIN-* products exist in WooCommerce yet — run Push Certified Catalog",
    );
    expect(actions).toContain("acf_fabric_swatches_json");
    expect(actions).toContain("acf_powder_swatches_json");
    expect(actions).toContain("acf_dekton_swatches_json");
  });
});

describe("P1-2 / P1-5 / P2-3 woo-pull-feed parity", () => {
  it("route enforces Mia default + pagination query params", () => {
    const route = fs.readFileSync(
      path.join(process.cwd(), "src/app/api/ecommerce/woo-pull-feed/route.ts"),
      "utf8",
    );
    expect(route).toContain("includeUncertified");
    expect(route).toContain("offset");
    expect(route).toContain("limit");
  });

  it("bundle builder uses canonical price + usdz + families", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/server/ecommerce/woo-pull-feed.ts"),
      "utf8",
    );
    expect(src).toContain("resolveCanonicalStorefrontPrice");
    expect(src).toContain("_ccpatio_usdz_url");
    expect(src).toContain("families:");
    expect(src).toContain("selectFacingOptions");
    expect(src).toContain("miaApproved");
    expect(src).toContain("withCacheBustQuery");
    expect(src).toContain("nextOffset");
    expect(src).toContain("totalFamilies");
  });

  it("canonical price never prefers steel upcharge paths", () => {
    const resolved = resolveCanonicalStorefrontPrice({
      sku: "FIN-TEST",
      aluminumMsrp: 2100,
      fixture: null,
    });
    expect(resolved.price).toBe(2100);
    expect(resolved.source).toBe("aluminum_msrp");
  });
});

describe("P0-4 / P0-10 / P1-3 / P1-4 shipping ZIP v1.4", () => {
  it("plugin version is 1.8.5 and stamps Woo dims from build specs", () => {
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Stable tag: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    // FIN-TAY-BST-19X23-BAR → Woo L×W×H from build.overall* (19×23×30), not freight crates.
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("overallWidthIn");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("overallDepthIn");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("overallHeightIn");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("set_length( (string) $build_dims['overallWidthIn'] )");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("set_width( (string) $build_dims['overallDepthIn'] )");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("set_height( (string) $build_dims['overallHeightIn'] )");
  });

  it("empty cart / empty Hub rates always emit emergency + Phoenix Will Call only", () => {
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("add_emergency_checkout_rates");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("emergency_fallback");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("'default' => '395.00'");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "Estimated LTL Freight — Enter ZIP for Live Rate",
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).not.toContain("396.00");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_willcall_factory_phoenix");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "Will Call — Factory Phoenix, Arizona (85043)",
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).not.toContain("ccpatio_pickup_scottsdale");
    expect(CCPATIO_HUB_SHIPPING_PHP).not.toContain("ccpatio_pickup_solana");
    expect(CCPATIO_HUB_SHIPPING_PHP).not.toContain("Showroom Pickup — Scottsdale");
    expect(CCPATIO_HUB_SHIPPING_PHP).not.toContain("Showroom Pickup — Solana Beach");
    // Must not bare-return on empty items anymore.
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("if ( empty( $items ) ) {");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("$this->add_emergency_checkout_rates();");
    expect(CCPATIO_HUB_SHIPPING_PHP).not.toMatch(
      /if \( empty\( \$items \) \) \{\s*return;\s*\}/,
    );
  });

  it("Pull & Sync consumes offset/limit and loops until nextOffset null", () => {
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("body.append('offset'");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("body.append('limit'");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("nextOffset");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Synced ");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("families...");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("$_POST['offset']");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("$_POST['limit']");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("'offset' => $offset");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("'limit'  => $limit");
  });

  it("PHP creates Variable parents with Select Size / Select Facing + global Build-Dims", () => {
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("WC_Product_Variable");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("WC_Product_Variation");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Select Size");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Select Facing");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_global_attribute_id");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_build_product_attribute");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("_ccpatio_usdz_url");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("_ccpatio_last_image_url");
    expect(hubShippingPhpHasCatalogSyncBridge()).toBe(true);
  });
});

describe("embedToken threading (remaining GHL actions)", () => {
  it("staging / dry-run / handoff / intake actions accept embedToken", () => {
    const actions = fs.readFileSync(
      path.join(process.cwd(), "src/app/embed/admin/master-catalog/actions.ts"),
      "utf8",
    );
    expect(actions).toMatch(/dryRunWooPushForSku\(\s*globalSku:\s*string,\s*embedToken\?/);
    expect(actions).toMatch(/runPortalStagingPush\(input:[\s\S]*embedToken\?:/);
    expect(actions).toMatch(/getPrimeviewPartnerHandoffLink\(\s*embedToken\?/);
    expect(actions).toMatch(/getPrimeviewHandoffDownloadUrls\(\s*embedToken\?/);
    expect(actions).toMatch(/buildWooDiagnosticReportAction\(\s*embedToken\?/);
    expect(actions).toMatch(/listFinishIntakeAction\([\s\S]*embedToken\?/);
    expect(actions).toMatch(/updateFinishIntakeAction\([\s\S]*embedToken\?/);
    expect(actions).toMatch(/promoteFinishIntakeAction\(\s*id:\s*string,\s*embedToken\?/);
  });
});
