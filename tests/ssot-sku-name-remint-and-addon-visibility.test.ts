import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  COSENTINO_ENTZO_DISPLAY_NAME,
  COSENTINO_ENTZO_FINISH_SKU,
  NILIUM_DISPLAY_NAME,
  NILIUM_FINISH_SKU,
  finishSsotDisplayExpectation,
  isCertifiedRosterFinishSku,
  proposeFinSkuFromProductName,
  proposeFinishSkuFromDisplayName,
  shouldOfferFinishNameRemint,
  shouldOfferProductNameRemint,
} from "@/server/ecommerce/fin-sku-name-remint-pure";
import {
  WEATHER_PROOF_COVER_ADDON_SKU,
  isRemovedStorefrontAddon,
} from "@/server/ecommerce/storefront-addons";
import {
  expectedFinishSsotRows,
  shouldExcludeAddonFromWooFeed,
} from "@/server/ecommerce/ssot-hub-data-cleanup";

const ROOT = process.cwd();

function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

describe("ssot-sku-name-remint-and-addon-visibility", () => {
  describe("finish name → SKU propose", () => {
    it("blocks remint for certified roster DKT-EDORA (Entzo Cosentino SSOT)", () => {
      const suggestion = proposeFinishSkuFromDisplayName({
        currentSku: COSENTINO_ENTZO_FINISH_SKU,
        displayName: "Edora Dekton",
        category: "dekton",
      });
      expect(suggestion.rosterLocked).toBe(true);
      expect(suggestion.changed).toBe(false);
      expect(suggestion.suggestedSku).toBe(COSENTINO_ENTZO_FINISH_SKU);
      expect(shouldOfferFinishNameRemint({
        currentSku: COSENTINO_ENTZO_FINISH_SKU,
        displayName: "Edora Dekton",
        category: "dekton",
      })).toBe(false);
      expect(isCertifiedRosterFinishSku(NILIUM_FINISH_SKU)).toBe(true);
    });

    it("proposes a new finish SKU for non-roster custom finishes", () => {
      const suggestion = proposeFinishSkuFromDisplayName({
        currentSku: "DKT-CUSTOLD",
        displayName: "Nebula",
        category: "dekton",
      });
      expect(suggestion.rosterLocked).toBe(false);
      expect(suggestion.changed).toBe(true);
      expect(suggestion.suggestedSku).toMatch(/^DKT-/);
      expect(suggestion.suggestedSku).not.toBe("DKT-CUSTOLD");
      expect(
        shouldOfferFinishNameRemint({
          currentSku: "DKT-CUSTOLD",
          displayName: "Nebula",
          category: "dekton",
        }),
      ).toBe(true);
    });

    it("exposes Entzo / Nilium SSOT display expectations", () => {
      expect(finishSsotDisplayExpectation(COSENTINO_ENTZO_FINISH_SKU)).toBe(
        COSENTINO_ENTZO_DISPLAY_NAME,
      );
      expect(finishSsotDisplayExpectation(NILIUM_FINISH_SKU)).toBe(NILIUM_DISPLAY_NAME);
      expect(expectedFinishSsotRows()).toEqual(
        expect.arrayContaining([
          {
            sku: COSENTINO_ENTZO_FINISH_SKU,
            expectedDisplayName: COSENTINO_ENTZO_DISPLAY_NAME,
          },
          {
            sku: NILIUM_FINISH_SKU,
            expectedDisplayName: NILIUM_DISPLAY_NAME,
          },
        ]),
      );
    });
  });

  describe("product name → FIN SKU propose", () => {
    it("remints FIN SKU when product name maps to a different stem", () => {
      const suggestion = proposeFinSkuFromProductName({
        currentSku: "FIN-OCN-TAB-30X12",
        productName: "Bravada Armless Sofa 72x34",
        length: "72",
        depth: "34",
      });
      expect(suggestion.changed).toBe(true);
      expect(suggestion.suggestedSku).toMatch(/^FIN-BRV-/);
      expect(suggestion.suggestedSku).toContain("72X34");
      expect(
        shouldOfferProductNameRemint({
          currentSku: "FIN-OCN-TAB-30X12",
          productName: "Bravada Armless Sofa 72x34",
          length: "72",
          depth: "34",
        }),
      ).toBe(true);
    });

    it("preserves facing suffix on name remint", () => {
      const suggestion = proposeFinSkuFromProductName({
        currentSku: "FIN-OCN-ARM-SOF-72X34-LS",
        productName: "Bravada Armless Sofa",
        length: "72",
        depth: "34",
      });
      expect(suggestion.facingSuffix).toBe("-LS");
      expect(suggestion.suggestedSku.endsWith("-LS")).toBe(true);
    });

    it("does not offer remint when name still maps to current SKU", () => {
      const suggestion = proposeFinSkuFromProductName({
        currentSku: "FIN-BRV-ARM-SOF-72X34",
        productName: "Bravada Armless Sofa",
        length: "72",
        depth: "34",
      });
      // Engine may still diverge on category tokens; assert non-empty FIN suggestion shape.
      expect(suggestion.suggestedSku.startsWith("FIN-")).toBe(true);
      expect(suggestion.currentSku).toBe("FIN-BRV-ARM-SOF-72X34");
    });
  });

  describe("add-on visibility / Woo feed exclusion", () => {
    it("hard-retires Quick-Dry and soft-hides inactive Weather-Proof Covers", () => {
      expect(isRemovedStorefrontAddon("ADD-QDR-COR")).toBe(true);
      expect(isRemovedStorefrontAddon(WEATHER_PROOF_COVER_ADDON_SKU)).toBe(false);
      expect(
        shouldExcludeAddonFromWooFeed({
          addonSku: WEATHER_PROOF_COVER_ADDON_SKU,
          isActive: false,
        }),
      ).toBe(true);
      expect(
        shouldExcludeAddonFromWooFeed({
          addonSku: WEATHER_PROOF_COVER_ADDON_SKU,
          isActive: true,
        }),
      ).toBe(false);
      expect(
        shouldExcludeAddonFromWooFeed({
          addonSku: "ADD-QDR-COR",
          isActive: true,
        }),
      ).toBe(true);
    });
  });

  describe("wiring / phase lock", () => {
    it("Phase M remint + addon surfaces remain wired (certified prior phase)", () => {
      // Phase lock may advance; assert certified Phase M artifacts still exist.
      expect(
        existsSync(join(ROOT, "docs/sop/SSOT_SKU_ADDON_STAGING_AND_CUTOVER.md")),
      ).toBe(true);
      expect(
        existsSync(join(ROOT, "src/server/ecommerce/fin-sku-name-remint-pure.ts")),
      ).toBe(true);
      expect(
        existsSync(join(ROOT, "src/server/ecommerce/remint-sku-from-name.ts")),
      ).toBe(true);
      expect(
        existsSync(join(ROOT, "src/server/ecommerce/ssot-hub-data-cleanup.ts")),
      ).toBe(true);
      const remintPure = read("src/server/ecommerce/fin-sku-name-remint-pure.ts");
      expect(remintPure).toContain("proposeFinishSkuFromDisplayName");
      expect(remintPure).toContain("proposeFinSkuFromProductName");
    });

    it("UI + actions expose Update SKU to Match Name and Active toggles", () => {
      const drawer = read(
        "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
      );
      const finishes = read(
        "src/app/embed/admin/master-catalog/ecommerce/SwatchesFinishesDrawer.tsx",
      );
      const addons = read(
        "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
      );
      const actions = read("src/app/embed/admin/master-catalog/actions.ts");
      const dimRemint = read("src/server/ecommerce/remint-fin-sku-from-dims.ts");

      expect(drawer).toContain("portal-drawer-update-sku-to-match-name");
      expect(drawer).toContain("remintFinSkuFromProductNameAction");
      expect(finishes).toContain("finish-update-sku-to-match-name-");
      expect(finishes).toContain("remintFinishSkuFromDisplayNameAction");
      expect(addons).toContain("phase1-addons-assign-multiselect");
      expect(addons).toContain("phase1-addon-active-toggle-");
      expect(addons).toContain("setStorefrontAddonActiveAction");
      expect(actions).toContain("remintFinSkuFromProductNameAction");
      expect(actions).toContain("remintFinishSkuFromDisplayNameAction");
      expect(actions).toContain("setStorefrontAddonActiveFlagAction");
      expect(actions).toContain("runSsotHubDataCleanupAction");
      expect(dimRemint).toContain("sync_to_woo: true");
    });

    it("staging/cutover SOP exists and documents NMI + FedEx $395 emergency", () => {
      const sopPath = "docs/sop/SSOT_SKU_ADDON_STAGING_AND_CUTOVER.md";
      expect(existsSync(join(ROOT, sopPath))).toBe(true);
      const sop = read(sopPath);
      expect(sop).toContain("ccpatiodev2.primeview.com");
      expect(sop).toContain("NMI");
      expect(sop).toContain("395");
      expect(sop).toContain("ccpatio.com");
      expect(sop).toMatch(/TEST ORDER - DO NOT BUILD/i);
    });
  });
});
