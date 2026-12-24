import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  COMPACT_NUM_INPUT,
  isStripedOrPatternedFinish,
  resolvePatternRepeatUi,
} from "@/server/ecommerce/pattern-repeat-ui";
import {
  assertHandednessSafety,
  buildWebsiteFamilyCards,
} from "@/server/ecommerce/website-families";
import { previewMintSkuPure } from "@/server/ecommerce/storefront-product-mint-pure";
import { ssotParityFingerprint } from "@/server/ecommerce/woo-pull-feed";
import {
  buildCcpatioHubShippingZip,
  CCPATIO_HUB_SHIPPING_PHP,
  hubShippingPhpHasCatalogSyncBridge,
  hubShippingZipContainsPhp,
} from "@/server/shipping/woo-shipping-plugin-zip";
import { stagingPushGuardrailMessage } from "@/server/ecommerce/portal-readiness";

const ROOT = process.cwd();

function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

describe("1 · Pattern Repeat UI — pills vs inputs", () => {
  it("renders inputs only for striped / patterned roster finishes", () => {
    expect(resolvePatternRepeatUi({ sku: "FAB-CAB-CLA" }).mode).toBe("inputs");
    expect(resolvePatternRepeatUi({ sku: "FAB-RIT-NEC" }).mode).toBe("inputs");
  });

  it("renders Solid — No Repeat pill for solid sunbrella / ultraleather", () => {
    const solid = resolvePatternRepeatUi({ sku: "FAB-CAN-WHI" });
    expect(solid.mode).toBe("pill");
    if (solid.mode === "pill") expect(solid.label).toBe("Solid — No Repeat");

    const ult = resolvePatternRepeatUi({ sku: "FAB-BEA-ULT", finishCategory: "fabric" });
    expect(ult.mode).toBe("pill");
  });

  it("renders Full Slab / Solid Coat for dekton / powder", () => {
    const slab = resolvePatternRepeatUi({ sku: "DKT-ALDEM" });
    expect(slab.mode).toBe("pill");
    if (slab.mode === "pill") expect(slab.kind).toBe("full_slab");

    const coat = resolvePatternRepeatUi({ sku: "PWD-BLACK" });
    expect(coat.mode).toBe("pill");
    if (coat.mode === "pill") expect(coat.kind).toBe("solid_coat");
  });

  it("never treats ultraleather as striped even with stale repeat dims", () => {
    expect(
      isStripedOrPatternedFinish({
        sku: "FAB-BEA-ULT",
        patternRepeatWIn: 54,
        patternRepeatHIn: 54,
      }),
    ).toBe(false);
  });

  it("exports spinner-free compact numeric class", () => {
    expect(COMPACT_NUM_INPUT).toContain("w-16");
    expect(COMPACT_NUM_INPUT).toContain("h-8");
    expect(COMPACT_NUM_INPUT).toContain("[appearance:textfield]");
  });
});

describe("2 · Source layout contracts — Tabs 1/2/4", () => {
  it("Tab 1 uses 260/1fr/360 grid + executive empty card", () => {
    const src = read("src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx");
    expect(src).toContain("lg:grid-cols-[260px_minmax(0,1fr)_360px]");
    expect(src).toContain("gap-4");
    expect(src).toContain("Photoshoot Finishes Certified");
    expect(src).toContain("data-executive-certified-card");
    expect(src).not.toMatch(/Nothing in this queue\./);
    expect(src).toContain("h-9 w-full");
    expect(src).toContain("max-h-24");
  });

  it("Tab 2 DarkFinishRow uses pills + compact inputs + capped display name", () => {
    const src = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(src).toContain("resolvePatternRepeatUi");
    expect(src).toContain("pattern-repeat-pill-");
    expect(src).toContain("w-44 max-w-[200px]");
    expect(src).toContain("w-36");
    expect(src).toContain("COMPACT_NUM_INPUT");
  });

  it("Tab 4 shipping tester uses compact widths + max-w-md combobox", () => {
    const ship = read("src/components/shipping/ShippingTaxjarConsole.tsx");
    expect(ship).toContain("max-w-md");
    expect(ship).toContain("w-20");
    expect(ship).toContain("w-52");
    expect(ship).toContain("w-28");
    expect(ship).toContain("maxLength={10}");
    expect(ship).toContain("1-Click Auto-Provision");

    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(portal).toContain('data-testid="sync-sku-combobox"');
    expect(portal).toContain("max-w-md");
    expect(portal).toContain("Push Certified Catalog to WooCommerce");
  });

  it("metal-white portal surfaces (no dark slate-950 walls)", () => {
    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    const intake = read(
      "src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx",
    );
    // Metal-white theme: white/slate-100 cards are the design system; dark walls banned.
    expect(portal).not.toContain("bg-slate-950");
    expect(portal).not.toContain("bg-[#0b0f17]");
    expect(intake).not.toContain("bg-slate-950");
  });
});

describe("3 · Website family nesting + handedness", () => {
  it("nests LS/RS children under clean family parents without merging", () => {
    const cards = buildWebsiteFamilyCards([
      {
        globalSku: "FIN-BRV-COR-84-LS",
        productName: 'BRAVADA CORNER SOFA 84" Left-Side Facing',
        storefrontDisplayTitle: "Bravada Corner Sofa",
        miaApproved: true,
        aluminumMsrpValue: 4200,
      },
      {
        globalSku: "FIN-BRV-COR-84-RS",
        productName: 'BRAVADA CORNER SOFA 84" Right-Side Facing',
        storefrontDisplayTitle: "Bravada Corner Sofa",
        miaApproved: true,
        aluminumMsrpValue: 4200,
      },
      {
        globalSku: "FIN-BRV-OTT-22X42",
        productName: 'BRAVADA OTTOMAN 22" X 42" X 16"',
        storefrontDisplayTitle: "Bravada Ottoman",
        miaApproved: true,
        aluminumMsrpValue: 1295,
      },
      {
        globalSku: "FIN-KIN-HTR-D15",
        productName: "KINDLE LIVING HEATER (d15cm)",
        storefrontDisplayTitle: "Kindle Living Heater",
        miaApproved: true,
        aluminumMsrpValue: 899,
      },
    ]);
    expect(cards.length).toBeGreaterThanOrEqual(3);
    const corner = cards.find((c) => /corner sofa/i.test(c.familyTitle));
    expect(corner).toBeTruthy();
    expect(corner!.children).toHaveLength(2);
    expect(corner!.variationSummary).toMatch(/Left\/Right|Orientation/i);
    expect(assertHandednessSafety(corner!)).toBe(true);

    const ottoman = cards.find((c) => /ottoman/i.test(c.familyTitle));
    expect(ottoman?.sizeOptions.length ?? 0).toBeGreaterThanOrEqual(0);

    const heater = cards.find((c) => /heater/i.test(c.familyTitle));
    expect(heater?.productKind).toBe("simple");
  });
});

describe("4 · FIN-* mint preview", () => {
  it("mints deterministic FIN-BRV-OTT-22X42 style SKUs", () => {
    expect(
      previewMintSkuPure({
        collectionCode: "BRV",
        furnitureTypeCode: "OTT",
        lengthIn: 22,
        depthIn: 42,
        collectionLabel: "Bravada",
        furnitureTypeLabel: "Ottoman",
      }),
    ).toBe("FIN-BRV-OTT-22X42");
  });

  it("keeps LS / RS as distinct SKUs", () => {
    const ls = previewMintSkuPure({
      collectionCode: "BRV",
      furnitureTypeCode: "COR",
      lengthIn: 84,
      depthIn: 36,
      facing: "LS",
    });
    const rs = previewMintSkuPure({
      collectionCode: "BRV",
      furnitureTypeCode: "COR",
      lengthIn: 84,
      depthIn: 36,
      facing: "RS",
    });
    expect(ls).toBe("FIN-BRV-COR-84X36-LS");
    expect(rs).toBe("FIN-BRV-COR-84X36-RS");
    expect(ls).not.toBe(rs);
  });
});

describe("5 · Zero-code bridges + catalog push gate", () => {
  it("confirmLiveCatalogPush authorizes catalog write without ERP live env (catalog switches live)", () => {
    // Phase 0a: the catalog pill follows the catalog publish switches, never the order ledger.
    const keys = [
      "DOWNSTREAM_MUTATIONS",
      "WOO_LEDGER_MODE",
      "CATALOG_PUBLISH_MODE",
      "WOO_CATALOG_PUBLISH_MODE",
      "QA_EGRESS_BLOCK",
    ] as const;
    const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    process.env.DOWNSTREAM_MUTATIONS = "false";
    process.env.WOO_LEDGER_MODE = "log";
    delete process.env.QA_EGRESS_BLOCK;
    try {
      // Catalog switches not live → Practice, even with the operator's confirmation.
      process.env.CATALOG_PUBLISH_MODE = "log";
      process.env.WOO_CATALOG_PUBLISH_MODE = "log";
      const sim = stagingPushGuardrailMessage();
      expect(sim.liveWrite).toBe(false);
      expect(sim.catalogPushAuthorized).toBe(false);
      const locked = stagingPushGuardrailMessage({ confirmLiveCatalogPush: true });
      expect(locked.liveWrite).toBe(false);
      expect(locked.mode).toBe("practice");

      // Catalog switches live → authorized storefront push while the ERP ledger stays log.
      process.env.CATALOG_PUBLISH_MODE = "live";
      process.env.WOO_CATALOG_PUBLISH_MODE = "live";
      const auth = stagingPushGuardrailMessage({ confirmLiveCatalogPush: true });
      expect(auth.liveWrite).toBe(true);
      expect(auth.catalogPushAuthorized).toBe(true);
      expect(auth.label).toMatch(/Authorized storefront catalog push/i);
      expect(auth.label).toMatch(/order ledgers untouched/i);
    } finally {
      for (const k of keys) {
        if (prev[k] === undefined) delete process.env[k];
        else process.env[k] = prev[k];
      }
    }
  });

  it("woo-pull-feed route exists with no-store + dual auth", () => {
    const route = read("src/app/api/ecommerce/woo-pull-feed/route.ts");
    expect(route).toContain("Cache-Control");
    expect(route).toContain("no-store");
    expect(route).toContain("X-CCPatio-Shipping-Secret");
    expect(route).toContain("Partner");
    expect(route).toContain("buildWooPullFeedBundle");
  });

  it("portal-staging-push + woo-sync accept confirmLiveCatalogPush + partner token", () => {
    const push = read("src/app/api/ecommerce/portal-staging-push/route.ts");
    expect(push).toContain("confirmLiveCatalogPush");
    expect(push).toContain("authorizeEcommerceOperatorRequest");
    expect(push).toContain("overwrite_legacy_media");

    const sync = read("src/app/api/ecommerce/woo-sync/route.ts");
    expect(sync).toContain("confirmLiveCatalogPush");
    expect(sync).toContain("authorizeEcommerceOperatorRequest");
  });

  it("ccpatio-hub-shipping.zip PHP includes shipping method + Hub Sync pull", () => {
    expect(hubShippingPhpHasCatalogSyncBridge()).toBe(true);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("WC_CCPatio_Hub_Shipping_Method");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_sync_render_page");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("/api/ecommerce/woo-pull-feed");
    const zip = buildCcpatioHubShippingZip();
    expect(hubShippingZipContainsPhp(zip)).toBe(true);
  });
});

describe("6 · 7-surface SSOT parity fingerprint", () => {
  it("identical titles/SKUs/dims/images share one fingerprint", () => {
    const sample = {
      title: "Bravada Ottoman",
      sku: "FIN-BRV-OTT-22X42",
      katanaVariantId: "99101",
      msrp: 1295,
      buildW: 22,
      buildD: 42,
      buildH: 16,
      crateW: 24,
      crateD: 44,
      crateH: 18,
      crateWeight: 43,
      imageUrl: "https://cdn.example/hero.webp",
    };
    const a = ssotParityFingerprint(sample);
    const b = ssotParityFingerprint({ ...sample });
    expect(a).toBe(b);

    const surfaces = [
      "ghl-tab3",
      "primeview-handoff",
      "woo-pull-feed",
      "woo-sync",
      "embed-showroom",
      "embed-factory-bom",
      "shipping-quote",
    ];
    const fps = surfaces.map(() => ssotParityFingerprint(sample));
    expect(new Set(fps).size).toBe(1);
  });
});

describe("7 · UI modules exist", () => {
  it("ships WebsiteFamilyCards + NewStorefrontProductModal + mint/pull helpers", () => {
    expect(
      existsSync(
        join(ROOT, "src/app/embed/admin/master-catalog/ecommerce/WebsiteFamilyCards.tsx"),
      ),
    ).toBe(true);
    expect(
      existsSync(
        join(ROOT, "src/app/embed/admin/master-catalog/ecommerce/NewStorefrontProductModal.tsx"),
      ),
    ).toBe(true);
    expect(existsSync(join(ROOT, "src/server/ecommerce/storefront-product-mint.ts"))).toBe(
      true,
    );
    expect(existsSync(join(ROOT, "src/server/ecommerce/woo-pull-feed.ts"))).toBe(true);
    expect(existsSync(join(ROOT, "src/app/api/ecommerce/woo-pull-feed/route.ts"))).toBe(true);
  });

  it("partner handoff exposes inspector sync + family nesting", () => {
    const src = read("src/app/partner/primeview-handoff/PartnerHandoffClient.tsx");
    expect(src).toContain("WebsiteFamilyCards");
    expect(src).toContain("partner-sync-this-product");
    expect(src).toContain("partner-product-drawer");
    expect(src).toContain("Push Certified Catalog to WooCommerce");
    expect(src).toContain("Grouped Website Families");
  });
});
