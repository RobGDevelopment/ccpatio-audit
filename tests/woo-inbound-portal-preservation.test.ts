/**
 * WooCommerce → portal preservation guards.
 * Ensures Yardi store edits / harvest never clobber locked merchandising,
 * immutable SKUs, retired ADD-QDR-COR, freight/add-on state, or shipping SSOT.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEKTON_SIDE_ARM_ADDON_SKU,
  DEKTON_SIDE_ARM_UNIT_PRICE_USD,
  IRONWOOD_ACCENTS_ADDON_SKU,
  IRONWOOD_ACCENTS_UNIT_PRICE_USD,
  isRemovedStorefrontAddon,
  SLIDE_TABLE_UPGRADE_ADDON_SKU,
  SLIDE_TABLE_UPGRADE_PRICE_USD,
  WEATHER_PROOF_COVER_ADDON_SKU,
  WEATHER_PROOF_COVER_PRICE_USD,
} from "@/server/ecommerce/storefront-addons";
import {
  decideWooInboundFieldUpdate,
  detectsImmutableSkuMutation,
  IMMUTABLE_PRODUCT_IDENTITY_KEYS,
  isOperatorFieldLocked,
  isWooInboundPortalOwnedField,
  mergeWooInboundPortalPatch,
  portalMerchandisingLockKeys,
  sanitizeInboundAssignedAddons,
  stripImmutableSkuFields,
  WOO_INBOUND_PORTAL_OWNED_FIELDS,
} from "@/server/ecommerce/portal-merchandising";
import {
  isParentShellSku,
  wooParentContainerSku,
} from "@/server/woocommerce/woo-catalog-sync";
import {
  LTL_PALLET_MAX_CONTENT_WEIGHT_LB,
  LTL_PALLET_MAX_HEIGHT_IN,
  LTL_PALLET_MAX_LENGTH_IN,
  LTL_PALLET_MAX_WIDTH_IN,
} from "@/server/shipping/woo-checkout-quote";

const ROOT = process.cwd();

function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

describe("immutable SKUs + PARENT shell rules", () => {
  it("strips sku / parentSku / katana_variant_id from inbound patches", () => {
    const cleaned = stripImmutableSkuFields({
      marketing_description: "From Woo",
      sku: "FIN-HACK",
      parentSku: "FIN-HACK-PARENT",
      global_sku: "FIN-HACK",
      katana_variant_id: 999,
      katanaVariantId: 999,
    });
    expect(cleaned).toEqual({ marketing_description: "From Woo" });
    for (const key of IMMUTABLE_PRODUCT_IDENTITY_KEYS) {
      expect(key in cleaned).toBe(false);
    }
  });

  it("detects SKU mutation attempts and keeps -PARENT / anchor rules", () => {
    expect(
      detectsImmutableSkuMutation({
        existingSku: "FIN-BRV-OTT-34X34",
        attemptedSku: "FIN-BRV-OTT-34X34-HACK",
      }),
    ).toBe(true);
    expect(isParentShellSku("FIN-BRV-OTT-34X34-PARENT")).toBe(true);
    expect(isParentShellSku("FIN-BRV-OTT-34X34")).toBe(false);
    expect(wooParentContainerSku("FIN-BRV-OTT-34X34", true)).toBe(
      "FIN-BRV-OTT-34X34-PARENT",
    );
    expect(wooParentContainerSku("FIN-BRV-OTT-34X34", false)).toBe(
      "FIN-BRV-OTT-34X34",
    );
  });
});

describe("operator_locked_fields + portal-owned inbound merge", () => {
  it("locks subheader + freight via portalMerchandisingLockKeys", () => {
    const locks = portalMerchandisingLockKeys({
      title: true,
      description: true,
      shortDescription: true,
      subheaderText: true,
      freight: true,
    });
    expect(locks).toEqual(
      expect.arrayContaining([
        "storefront_display_title",
        "marketing_description",
        "seo_description",
        "subheader_text",
        "freight_weight_lb",
        "freight_length_in",
        "freight_width_in",
        "freight_height_in",
        "freight_stackable",
      ]),
    );
  });

  it("isOperatorFieldLocked honors listing locks + audit SKU::field keys", () => {
    expect(
      isOperatorFieldLocked(["subheader_text", "freight_weight_lb"], "subheader_text"),
    ).toBe(true);
    expect(isOperatorFieldLocked(["subheader_text"], "marketing_description")).toBe(
      false,
    );
    const portalLocks = new Set(["FIN-BRV-OTT-34X34::seo_description"]);
    expect(
      isOperatorFieldLocked([], "seo_description", portalLocks, "FIN-BRV-OTT-34X34"),
    ).toBe(true);
    expect(
      isOperatorFieldLocked([], "seo_description", portalLocks, "FIN-OTHER"),
    ).toBe(false);
  });

  it("portal-owned fields never apply from Woo inbound (subheader, freight, addons, docs, SKUs)", () => {
    for (const field of WOO_INBOUND_PORTAL_OWNED_FIELDS) {
      expect(isWooInboundPortalOwnedField(field)).toBe(true);
      const decision = decideWooInboundFieldUpdate({
        field,
        existingValue: null,
        proposedValue: field.includes("addon") ? [{ addonSku: "X" }] : "woo-value",
        sku: "FIN-BRV-OTT-34X34",
      });
      expect(decision.action).toBe("skip");
      expect(
        decision.action === "skip" &&
          (decision.reason === "portal_owned" || decision.reason === "immutable_sku"),
      ).toBe(true);
    }
  });

  it("mergeWooInboundPortalPatch preserves Hub merchandising under Woo clobber attempt", () => {
    const { patch, decisions } = mergeWooInboundPortalPatch({
      sku: "FIN-BRV-OTT-34X34",
      operatorLockedFields: ["marketing_description", "subheader_text"],
      portalEditedLocks: new Set(["FIN-BRV-OTT-34X34::seo_description"]),
      fillEmptyOnly: true,
      existing: {
        marketing_description: "Mia luxury copy",
        seo_description: "Mia SEO",
        subheader_text: "Handcrafted in Phoenix",
        assigned_addons: [
          { addonSku: IRONWOOD_ACCENTS_ADDON_SKU, enabled: true },
        ],
        freight_weight_lb: 40,
        freight_stackable: true,
        slug: null,
        gallery_image_urls: [],
      },
      proposed: {
        sku: "FIN-HACKED",
        parentSku: "FIN-HACKED-PARENT",
        katana_variant_id: 12345,
        marketing_description: "Yardi Woo overwrite",
        seo_description: "Yardi SEO overwrite",
        subheader_text: "Woo subheader wipe",
        assigned_addons: [
          { addonSku: "ADD-QDR-COR", enabled: true },
          { addonSku: IRONWOOD_ACCENTS_ADDON_SKU, enabled: false },
        ],
        freight_weight_lb: 999,
        freight_stackable: false,
        slug: "bravada-ottoman-34",
        gallery_image_urls: [
          "https://cdn.example/a.jpg",
          "https://cdn.example/b.jpg",
        ],
      },
    });

    expect(patch.sku).toBeUndefined();
    expect(patch.parentSku).toBeUndefined();
    expect(patch.katana_variant_id).toBeUndefined();
    expect(patch.marketing_description).toBeUndefined();
    expect(patch.seo_description).toBeUndefined();
    expect(patch.subheader_text).toBeUndefined();
    expect(patch.assigned_addons).toBeUndefined();
    expect(patch.freight_weight_lb).toBeUndefined();
    expect(patch.freight_stackable).toBeUndefined();
    expect(patch.slug).toBe("bravada-ottoman-34");
    expect(patch.gallery_image_urls).toEqual([
      "https://cdn.example/a.jpg",
      "https://cdn.example/b.jpg",
    ]);

    const skipped = decisions.filter((d) => d.action === "skip");
    expect(skipped.map((d) => d.field)).toEqual(
      expect.arrayContaining([
        "marketing_description",
        "seo_description",
        "subheader_text",
        "assigned_addons",
        "freight_weight_lb",
        "freight_stackable",
      ]),
    );
  });

  it("fill-empty-only skips when Hub already has copy", () => {
    const decision = decideWooInboundFieldUpdate({
      field: "marketing_description",
      existingValue: "Existing Hub copy",
      proposedValue: "Woo fill",
      fillEmptyOnly: true,
    });
    expect(decision).toEqual({
      action: "skip",
      field: "marketing_description",
      reason: "hub_has_value",
    });
  });
});

describe("ADD-QDR-COR retirement + add-on pricing preservation", () => {
  it("sanitizeInboundAssignedAddons drops ADD-QDR-COR and keeps welded/pillow pricing SKUs", () => {
    expect(isRemovedStorefrontAddon("ADD-QDR-COR")).toBe(true);
    const cleaned = sanitizeInboundAssignedAddons([
      { addonSku: "ADD-QDR-COR", enabled: true },
      { addonSku: IRONWOOD_ACCENTS_ADDON_SKU, enabled: true, priceOverride: 100 },
      { addonSku: DEKTON_SIDE_ARM_ADDON_SKU, enabled: true },
      { addonSku: SLIDE_TABLE_UPGRADE_ADDON_SKU, enabled: true },
      { addonSku: WEATHER_PROOF_COVER_ADDON_SKU, enabled: true, priceOverride: 250 },
      { addonSku: "FIN-SQB-MIS-21X21", enabled: true },
    ]);
    expect(cleaned.map((a) => a.addonSku)).not.toContain("ADD-QDR-COR");
    expect(cleaned.map((a) => a.addonSku)).not.toContain("FIN-SQB-MIS-21X21");
    expect(cleaned.map((a) => a.addonSku)).toEqual(
      expect.arrayContaining([
        IRONWOOD_ACCENTS_ADDON_SKU,
        DEKTON_SIDE_ARM_ADDON_SKU,
        SLIDE_TABLE_UPGRADE_ADDON_SKU,
        WEATHER_PROOF_COVER_ADDON_SKU,
        "FIN-SQB-MIS-17X17",
      ]),
    );
    expect(IRONWOOD_ACCENTS_UNIT_PRICE_USD).toBe(100);
    expect(DEKTON_SIDE_ARM_UNIT_PRICE_USD).toBe(300);
    expect(SLIDE_TABLE_UPGRADE_PRICE_USD).toBe(500);
    expect(WEATHER_PROOF_COVER_PRICE_USD).toBe(250);
  });
});

describe("shipping consolidation SSOT (90×40×45 / 2000 lb / stackable)", () => {
  it("checkout quote keeps pallet envelope + content weight cap", () => {
    expect(LTL_PALLET_MAX_LENGTH_IN).toBe(90);
    expect(LTL_PALLET_MAX_WIDTH_IN).toBe(40);
    expect(LTL_PALLET_MAX_HEIGHT_IN).toBe(45);
    expect(LTL_PALLET_MAX_CONTENT_WEIGHT_LB).toBe(2000);

    const quote = read("src/server/shipping/woo-checkout-quote.ts");
    expect(quote).toContain("stackable");
    expect(quote).toContain('shipMode: "parcel"');
    expect(quote).toContain("destination");
  });
});

describe("wiring · harvest + pull-feed + webhook source gate", () => {
  it("harvest catalog uses shared decideWooInboundFieldUpdate / isOperatorFieldLocked", () => {
    const harvest = read("src/server/ecommerce/woo-harvest-catalog.ts");
    expect(harvest).toContain("decideWooInboundFieldUpdate");
    expect(harvest).toContain("isOperatorFieldLocked");
    expect(harvest).toContain("canHarvestListingField");
    expect(harvest).toContain("fillEmptyOnly: true");

    const harvest3d = read("src/server/ecommerce/woo-harvest-3d.ts");
    expect(harvest3d).toContain("isOperatorFieldLocked");
  });

  it("pull-feed sanitizes assigned addons and excludes -PARENT shells", () => {
    const feed = read("src/server/ecommerce/woo-pull-feed.ts");
    expect(feed).toContain("sanitizeInboundAssignedAddons");
    expect(feed).toContain("isRemovedStorefrontAddon");
    expect(feed).toContain("isParentShellSku");
    expect(feed).toContain("_ccpatio_subheader_text");
    expect(feed).toContain("_ccpatio_documents_json");
  });

  it("order webhook keeps x-wc-webhook-source host alignment", () => {
    const route = read("src/app/api/webhooks/woocommerce/route.ts");
    expect(route).toContain("x-wc-webhook-source");
    expect(route).toContain("normalizeWooHostname");
    expect(route).toContain("woo-webhook-source-mismatch");
  });
});
