import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  collectLaterVariationDraftUpdates,
} from "@/server/woocommerce/woo-catalog-sync";
import { FLY_TABLE_PRICE_USD } from "@/server/ecommerce/storefront-addons";
import { LEGACY_WEBSITE_UPGRADE_SPECS } from "@/server/ecommerce/hub-woo-upgrade-matcher-pure";
import {
  HUB_SHIPPING_PLUGIN_VERSION,
  hubShippingPhpHasV185ZeroTrustSimpleAtc,
  hubShippingPhpHasV186ZeroTrust,
  CCPATIO_HUB_SHIPPING_PHP,
} from "@/server/shipping/woo-shipping-plugin-zip";

describe("PR #19 — draft pre-existing later Woo variations (mixed-family leak)", () => {
  it("drafts #30852 later coffee-table sizes omitted from phase_1 keep set", () => {
    const drafts = collectLaterVariationDraftUpdates({
      keepSkus: [
        "FIN-BRV-COF-TAB-28X42",
        "FIN-BRV-COF-TAB-36X36",
        "FIN-BRV-COF-TAB-36X56",
        "FIN-BRV-COF-TAB-42X28",
        "FIN-BRV-COF-TAB-42X42",
        "FIN-BRV-COF-TAB-42X56",
        "FIN-BRV-COF-TAB-56X36",
        "FIN-BRV-COF-TAB-56X42",
        "FIN-BRV-COF-TAB-56X56",
      ],
      existingVariationIdsBySku: {
        "FIN-BRV-COF-TAB-28X42": 30853,
        "FIN-BRV-COF-TAB-36X36": 30854,
        "FIN-BRV-COF-TAB-36X56": 30855,
        "FIN-BRV-COF-TAB-42X42": 30856,
        "FIN-BRV-COF-TAB-42X56": 30857,
        "FIN-BRV-COF-TAB-42X72": 30858,
        "FIN-BRV-COF-TAB-56X56": 30859,
        "FIN-BRV-COF-TAB-56X72": 30860,
        "FIN-BRV-COF-TAB-42X28": 30893,
        "FIN-BRV-COF-TAB-56X36": 30894,
        "FIN-BRV-COF-TAB-56X42": 30895,
      },
      strippedLaterSkus: ["FIN-BRV-COF-TAB-42X72", "FIN-BRV-COF-TAB-56X72"],
    });
    const ids = drafts.map((d) => d.id).sort((a, b) => a - b);
    expect(ids).toEqual([30858, 30860]);
    expect(drafts.every((d) => d.status === "draft")).toBe(true);
  });

  it("does not draft phase_1 keep-set variations", () => {
    const drafts = collectLaterVariationDraftUpdates({
      keepSkus: ["FIN-BRV-COF-TAB-28X42"],
      existingVariationIdsBySku: { "FIN-BRV-COF-TAB-28X42": 30853 },
      strippedLaterSkus: [],
    });
    expect(drafts).toEqual([]);
  });

  it("pushParentToWoo wires collectLaterVariationDraftUpdates and has no bypassPublishGate option", () => {
    const src = readFileSync("src/server/woocommerce/woo-catalog-sync.ts", "utf8");
    expect(src).toContain("collectLaterVariationDraftUpdates");
    expect(src).toContain('status: "draft"');
    expect(src).toContain("draftedLaterVariations");
    expect(src).toContain("removed bypassPublishGate");
    expect(src).not.toMatch(/bypassPublishGate\s*\?/);
    expect(src).not.toMatch(/options\?\.bypassPublishGate/);
  });
});

describe("PR #19 — monotonic plugin v1.8.10 + Fly Table $500", () => {
  it("ships monotonic 1.8.11 (not 1.0.3) and restores strict v1.8.x bake contracts", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe("1.8.11");
    expect(HUB_SHIPPING_PLUGIN_VERSION).toMatch(/^1\.8\.\d+$/);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(" * Version: 1.8.11\n");
    expect(CCPATIO_HUB_SHIPPING_PHP).not.toContain("Version: 1.0.3");
    expect(hubShippingPhpHasV185ZeroTrustSimpleAtc()).toBe(true);
    expect(hubShippingPhpHasV186ZeroTrust()).toBe(true);
    const zipSrc = readFileSync(
      "src/server/shipping/woo-shipping-plugin-zip.ts",
      "utf8",
    );
    expect(zipSrc).not.toContain("Version: 1.0.3");
    expect(zipSrc).not.toContain('content="1.0.3-zero-trust"');
  });

  it("Fly Table matcher default is $500 (never $480)", () => {
    expect(FLY_TABLE_PRICE_USD).toBe(500);
    const fly = LEGACY_WEBSITE_UPGRADE_SPECS.find((s) => s.key === "fly_table");
    expect(fly?.defaultPriceUsd).toBe(500);
  });
});
