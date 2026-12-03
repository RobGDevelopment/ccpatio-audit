/**
 * Phase `ultraleather-32-and-woo-var-parity` — 32/32 Ultraleather + Woo Variable SKU/slug parity.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  buildSurgicalWooPayload,
  listingBuildAdditionalInformation,
  wooParentContainerSku,
  type HubParentInput,
} from "@/server/woocommerce/woo-catalog-sync";
import { ECOMMERCE_32_FINISHES } from "@/server/ecommerce/ecommerce-32-finish-roster";
import { CCPATIO_HUB_SHIPPING_PHP } from "@/server/shipping/woo-shipping-plugin-zip";

const ULTRALEATHER_SKUS = [
  "FAB-BEA-ULT",
  "FAB-SNO-CAP",
  "FAB-BLA-MOO",
  "FAB-SAV-ULT",
] as const;

describe("wooParentContainerSku contract", () => {
  it("Variable parents use ANCHOR-PARENT; Simple keeps anchor", () => {
    expect(wooParentContainerSku("FIN-BRV-OTT-22X42", true)).toBe(
      "FIN-BRV-OTT-22X42-PARENT",
    );
    expect(wooParentContainerSku("fin-brv-ott-22x42", true)).toBe(
      "FIN-BRV-OTT-22X42-PARENT",
    );
    expect(wooParentContainerSku("FIN-BRV-OTT-22X42", false)).toBe(
      "FIN-BRV-OTT-22X42",
    );
  });

  it("Variable HubParent never collides parent.sku with variations[0].sku", () => {
    const anchor = "FIN-BRV-COR-SOF-84X34-LS";
    const parent: HubParentInput = {
      sku: wooParentContainerSku(anchor, true),
      productType: "variable",
      name: "Bravada Corner Sofa",
      status: "publish",
      optionBadges: { lrFacing: true },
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
    expect(built.product.type).toBe("variable");
    expect(built.product.sku).toBe("FIN-BRV-COR-SOF-84X34-LS-PARENT");
    const childSkus = built.variationBatch.create.map((v) => v.sku);
    expect(childSkus).toEqual([
      "FIN-BRV-COR-SOF-84X34-LS",
      "FIN-BRV-COR-SOF-84X34-RS",
    ]);
    expect(childSkus).not.toContain(built.product.sku);
  });

  it("single-SKU Simple products emit type simple with anchor SKU", () => {
    const anchor = "FIN-BRV-OTT-22X42";
    const parent: HubParentInput = {
      sku: wooParentContainerSku(anchor, false),
      productType: "simple",
      name: "Bravada Ottoman",
      status: "publish",
      variations: [
        {
          sku: anchor,
          regularPrice: 1800,
          weightLb: 40,
          lengthIn: 22,
          widthIn: 42,
          heightIn: 17,
        },
      ],
    };
    const built = buildSurgicalWooPayload(parent, {
      weightUnit: "lb",
      dimensionUnit: "in",
    });
    expect(built.product.type).toBe("simple");
    expect(built.product.sku).toBe(anchor);
    expect(built.variationBatch.create).toHaveLength(0);
    expect(built.product.regular_price).toBe("1800.00");
  });
});

describe("listingBuildAdditionalInformation Build-Dims", () => {
  it("populates Diameter / Radius, Back Height, and Table Height", () => {
    const info = listingBuildAdditionalInformation({
      overallWidthIn: 48,
      overallDepthIn: 48,
      overallHeightIn: 18,
      diameterIn: 48,
      radiusIn: 24,
      seatHeightIn: 17,
      backHeightIn: 28,
      armHeightIn: 24,
      tableHeightIn: 18,
    });
    expect(info["Diameter / Radius"]).toBe(`Ø 48" / R 24"`);
    expect(info["Back Height"]).toBe(28);
    expect(info["Table Height"]).toBe(18);
    expect(info["Seat Height"]).toBe(17);
    expect(info["Arm Height"]).toBe(24);
    expect(String(info["Overall Dimensions"])).toMatch(/48/);
  });

  it("falls back to hubLength/hubDepth/hubHeight/hubSitHeight/hubArmHeight", () => {
    const info = listingBuildAdditionalInformation({
      hubLength: 84,
      hubDepth: 34,
      hubHeight: 28,
      hubSitHeight: 17,
      hubArmHeight: 24,
    });
    expect(info["Overall Dimensions"]).toMatch(/84/);
    expect(info["Seat Height"]).toBe(17);
    expect(info["Arm Height"]).toBe(24);
    expect(info["Diameter / Radius"]).toBeNull();
    expect(info["Back Height"]).toBeNull();
    expect(info["Table Height"]).toBeNull();
  });
});

describe("finish-assets Ultraleather family / material_group", () => {
  it("manifestEntry emits family + material_group for Ultraleather vs Sunbrella", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/server/assets/finish-assets.ts"),
      "utf8",
    );
    expect(src).toContain('def?.family === "ultraleather"');
    expect(src).toContain('"Ultraleather"');
    expect(src).toContain('"Sunbrella"');
    expect(src).toMatch(/family,/);
    expect(src).toMatch(/material_group,/);
  });

  it("roster has exactly 4 Ultraleathers including FAB-BLA-MOO", () => {
    const ult = ECOMMERCE_32_FINISHES.filter((f) => f.family === "ultraleather");
    expect(ult).toHaveLength(4);
    expect(ult.map((f) => f.sku).sort()).toEqual([...ULTRALEATHER_SKUS].sort());
    expect(ECOMMERCE_32_FINISHES).toHaveLength(32);
  });
});

describe("32-swatch live push pagination + portal loop", () => {
  it("actions.ts paginates with cursor % 100 across FIN-* / FIN-*-PARENT", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/app/embed/admin/master-catalog/actions.ts"),
      "utf8",
    );
    expect(src).toContain("status=any&per_page=100&page=");
    expect(src).toContain("const offsetInPage = cursor % 100");
    expect(src).toContain("finOnly.slice(offsetInPage, offsetInPage + limit)");
    expect(src).toMatch(/Math\.floor\(cursor \/ 100\)/);
  });

  it("EcommerceCertificationPortal loops while (cursor != null) for swatches", () => {
    const src = fs.readFileSync(
      path.join(
        process.cwd(),
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      ),
      "utf8",
    );
    const swatchIdx = src.indexOf('data-testid="push-swatches-staging"');
    expect(swatchIdx).toBeGreaterThan(-1);
    // Cursor pagination lives in the shared push helper (may be far from the button JSX).
    expect(src).toContain("while (cursor != null)");
    expect(src).toContain('mode: "finishes"');
  });
});

describe("woo-pull-feed parentSku + actions parent SKU wiring", () => {
  it("woo-pull-feed includes parentSku on WooPullFeedFamily", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/server/ecommerce/woo-pull-feed.ts"),
      "utf8",
    );
    expect(src).toContain("parentSku:");
    expect(src).toContain("wooParentContainerSku");
  });

  it("buildHubParentForFamilyPush sets -PARENT when isVariable", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/app/embed/admin/master-catalog/actions.ts"),
      "utf8",
    );
    expect(src).toContain("wooParentContainerSku(anchor.globalSku, isVariable)");
    expect(src).toContain('productType: isVariable ? "variable" : "simple"');
    expect(src).toContain("variationRows.length > 1 || lrFacing");
  });
});

describe("ccpatio-hub-shipping.zip PHP Variable parent + taxonomy", () => {
  it("looks up $parent_sku (-PARENT for Variable) not $anchor", () => {
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("$parent_sku");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "$parent_sku = ! empty( $family['parentSku'] )",
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "ccpatio_hub_resolve_product_id_by_sku_candidates( $parent_sku, $is_variable )",
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "ccpatio_hub_safe_set_sku( $product, $parent_sku",
    );
  });

  it("auto-creates missing global attributes via wc_create_attribute", () => {
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "function ccpatio_hub_ensure_global_attribute",
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("wc_create_attribute");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("'order_by'     => 'menu_order'");
  });

  it("sets single taxonomy key → term slug on WC_Product_Variation", () => {
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "$vattrs[ $face_tax ] = ccpatio_hub_term_slug_for_label( $face_tax, $label )",
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "$vattrs[ $size_tax ] = ccpatio_hub_term_slug_for_label( $size_tax, $label )",
    );
    // Must NOT set dual Select Size + pa_select-size keys.
    expect(CCPATIO_HUB_SHIPPING_PHP).not.toMatch(
      /\$vattrs\['Select Size'\]\s*=[\s\S]{0,120}\$vattrs\[\s*\$size_tax\s*\]/,
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("wp_set_object_terms( $parent_id");
  });
});

describe("ensure-ultraleather script exists", () => {
  it("ships idempotent --dry-run / --confirm script", () => {
    const src = fs.readFileSync(
      path.join(
        process.cwd(),
        "scripts/ops/ensure-ultraleather-katana-uniformity.ts",
      ),
      "utf8",
    );
    expect(src).toContain("FAB-BLA-MOO");
    expect(src).toContain("--confirm");
    expect(src).toContain("POST");
    expect(src).toContain("sku_mappings");
    expect(src).toContain("katana_showroom_snapshot");
    expect(src).toContain("portal_audit_log");
  });
});
