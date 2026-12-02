import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ARM_ADDON_OPTIONS,
  BACK_HEIGHT_OPTIONS,
  BUILD_SPEC_NA,
  ORIENTATION_OPTIONS,
  PILLOW_OPTIONS,
  SEAT_HEIGHT_OPTIONS,
  buildKatanaBuildSpecs,
  buildSpecAuditEnvelope,
  catalogActiveFilterChips,
  enrichBomWithBuildSpecs,
  fieldIsNa,
  hasCatalogActiveFilters,
  isBuildSpecNa,
  parseHeightSelectInches,
  toggleNaFieldList,
} from "@/server/ecommerce/portal-build-specs";
import { attachBuildSpecsToBom } from "@/server/ecommerce/cad-staged-intake-pure";
import { mirrorBuildDimsToFgcText } from "@/server/ecommerce/build-dims";
import {
  FAMILY_CONFIG_OPTIONS,
  FAMILY_ORIENTATION_NA_OPTION,
  buildFamilyVariantRowPayloads,
  type FamilySeedBundle,
} from "@/server/ecommerce/family-variant-builder-pure";
import {
  FILENAME_HELPER_ADDON_CATS,
  FILENAME_HELPER_BACK_HEIGHTS,
  FILENAME_HELPER_SEAT_HEIGHTS,
  FILENAME_HELPER_SPECS,
  buildHelperFilename,
  helperBuildSpecsSummary,
} from "@/server/ecommerce/sketchup-filename-minter";

const ROOT = process.cwd();

function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

describe("portal-ux-cleanup-na-and-build-specs", () => {
  describe("N/A selectors", () => {
    it("exposes N/A on pillow, arm, orientation, SH, and BH catalogs", () => {
      for (const catalog of [
        PILLOW_OPTIONS,
        ARM_ADDON_OPTIONS,
        ORIENTATION_OPTIONS,
        SEAT_HEIGHT_OPTIONS,
        BACK_HEIGHT_OPTIONS,
      ]) {
        expect(catalog.some((o) => o.value === BUILD_SPEC_NA)).toBe(true);
        expect(catalog[0]?.label.toLowerCase()).toContain("n/a");
      }
    });

    it("toggles na_fields and treats blank/N/A as not applicable", () => {
      expect(isBuildSpecNa("N/A")).toBe(true);
      expect(isBuildSpecNa("n/a")).toBe(true);
      expect(isBuildSpecNa("")).toBe(true);
      expect(isBuildSpecNa("31")).toBe(false);
      const next = toggleNaFieldList(["seat_height"], "back_height");
      expect(next).toEqual(["seat_height", "back_height"]);
      expect(fieldIsNa(next, "seat_height")).toBe(true);
      expect(parseHeightSelectInches("N/A")).toBeNull();
      expect(parseHeightSelectInches("24")).toBe(24);
    });

    it("Filename Helper specs / add-on cats / SH / BH include N/A", () => {
      expect(FILENAME_HELPER_SPECS.some((s) => s.code === "N/A")).toBe(true);
      expect(FILENAME_HELPER_ADDON_CATS.some((s) => s.code === "N/A")).toBe(true);
      expect(FILENAME_HELPER_SEAT_HEIGHTS.some((s) => s.code === "N/A")).toBe(true);
      expect(FILENAME_HELPER_BACK_HEIGHTS.some((s) => s.code === "N/A")).toBe(true);
      expect(
        buildHelperFilename({
          assetKind: "product",
          collectionCode: "BRV",
          typeOrCatCode: "ARM-SOF",
          widthIn: 72,
          depthIn: 34,
          spec: "N/A",
          extension: "glb",
        }),
      ).toBe("FIN-BRV-ARM-SOF-72X34.glb");
    });
  });

  describe("SH / BH build specs → BOM / Katana", () => {
    it("builds fabrication summary with SH/BH or explicit N/A", () => {
      const specs = buildKatanaBuildSpecs({
        widthIn: 72,
        depthIn: 34,
        heightIn: 31,
        seatHeightIn: 17,
        backHeightIn: 31,
      });
      expect(specs.seat_height_in).toBe(17);
      expect(specs.back_height_in).toBe(31);
      expect(specs.fabrication_summary).toContain('SH 17"');
      expect(specs.fabrication_summary).toContain('BH 31"');

      const na = buildKatanaBuildSpecs({
        widthIn: 48,
        depthIn: 48,
        naFields: ["seat_height", "back_height"],
      });
      expect(na.seat_height_na).toBe(true);
      expect(na.back_height_na).toBe(true);
      expect(na.fabrication_summary).toContain("SH N/A");
      expect(na.fabrication_summary).toContain("BH N/A");
    });

    it("enriches BOM JSON with build_specs for Katana recipes", () => {
      const { bom, specs } = attachBuildSpecsToBom({
        bom: { cut_list: [{ profile: "SQ2-16", lengthIn: 72, qtyEa: 2 }] },
        widthIn: 72,
        depthIn: 34,
        heightIn: 31,
        seatHeightIn: 17,
        backHeightIn: 31,
        orientation: "LS",
      });
      expect(specs.orientation).toBe("LS");
      expect(bom.build_specs).toMatchObject({
        seat_height_in: 17,
        back_height_in: 31,
        overall_width_in: 72,
      });
      expect(enrichBomWithBuildSpecs(null, specs).build_specs).toBeTruthy();
    });

    it("mirrors SH and BH into legacy FGC text columns", () => {
      const mirrored = mirrorBuildDimsToFgcText({
        overallWidthIn: 72,
        overallDepthIn: 34,
        overallHeightIn: 31,
        seatHeightIn: 17,
        backHeightIn: 31,
      });
      expect(mirrored.sit_height).toBe('17"');
      expect(mirrored.back_height).toBe('31"');
    });

    it("family variant mint inherits seed SH/BH (Counter/Bar override SH)", () => {
      const seed: FamilySeedBundle = {
        listing: {
          id: "1",
          globalSku: "FIN-BRV-ARM-SOF-72X34",
          productName: "Bravada Armless Sofa",
          storefrontDisplayTitle: "Bravada Armless Sofa",
          collectionLabel: "Bravada",
          drawingSection: "Bravada",
          marketingDescription: null,
          constructionDetails: null,
          productArchetype: "seating",
          geometryShape: null,
          aluminumMsrp: "3875",
          sheetOrder: 1,
          assignedAddons: [],
          model3dMaterialSlots: [],
          tags: [],
        },
        mapping: { category: "Bravada", attributes: { surface_profile: "Cushion + Frame" } },
        fgc: {
          overallWidthIn: 72,
          overallDepthIn: 34,
          overallHeightIn: 31,
          netWeightLbs: 85,
          seatHeightIn: 17,
          backHeightIn: 31,
          armHeightIn: 24,
          isWebVisible: true,
        },
        ship: null,
      };
      const payloads = buildFamilyVariantRowPayloads(
        seed,
        {
          seedListingId: "1",
          seedGlobalSku: "FIN-BRV-ARM-SOF-72X34",
          widthIn: 96,
          depthIn: 34,
          configMode: "standard",
          aluminumMsrp: 3875,
        },
        [
          {
            sku: "FIN-BRV-ARM-SOF-96X34",
            facing: "standard",
            heightMode: "standard",
            configLabel: null,
            sizeLabel: '96" × 34"',
            productName: "Bravada Armless Sofa 96×34",
            storefrontDisplayTitle: "Bravada Armless Sofa",
          },
        ],
      );
      expect(payloads[0]?.finishedGood.seat_height_in).toBe("17");
      expect(payloads[0]?.finishedGood.back_height_in).toBe("31");

      const bar = buildFamilyVariantRowPayloads(
        seed,
        {
          seedListingId: "1",
          seedGlobalSku: "FIN-BRV-ARM-SOF-72X34",
          widthIn: 18,
          depthIn: 18,
          configMode: "bar",
          aluminumMsrp: 1200,
        },
        [
          {
            sku: "FIN-BRV-BST-18X18-BAR",
            facing: "standard",
            heightMode: "BAR",
            configLabel: "Bar Height",
            sizeLabel: '18" × 18"',
            productName: "Bravada Barstool",
            storefrontDisplayTitle: "Bravada Barstool",
          },
        ],
      );
      expect(bar[0]?.finishedGood.seat_height_in).toBe("30");
      expect(FAMILY_ORIENTATION_NA_OPTION.value).toBe("N/A");
      expect(FAMILY_CONFIG_OPTIONS.length).toBeGreaterThanOrEqual(6);
    });

    it("helperBuildSpecsSummary and audit envelope keep Hub prices out of payload", () => {
      expect(
        helperBuildSpecsSummary({
          seatHeightCode: "24",
          backHeightCode: "N/A",
          widthIn: 18,
          depthIn: 18,
        }),
      ).toContain("SH 24");
      const env = buildSpecAuditEnvelope({
        sku: "FIN-BRV-ARM-SOF-72X34",
        action: "build_specs_updated",
        before: { seat_height_in: 17, steel_msrp: 2880 },
        after: { seat_height_in: 18, steel_msrp: 2880 },
        actorEmail: "mia@ccpatio.com",
      });
      expect(env.beforeState.steel_msrp).toBe(2880);
      expect(env.afterState.steel_msrp).toBe(2880);
      expect(env.summary).toContain("FIN-BRV-ARM-SOF-72X34");
    });
  });

  describe("portal IA filters + Finish vs Add-On", () => {
    it("builds live filter chips and detects active filters", () => {
      const chips = catalogActiveFilterChips({
        productTypeFilter: "sofas",
        readinessFilter: "missing_dims",
        search: "BRV",
        resultCount: 0,
        defaultLaunchPhaseScope: "phase1_only",
        launchPhaseScope: "phase1_only",
      });
      expect(chips.some((c) => c.id === "productType")).toBe(true);
      expect(chips.some((c) => c.id === "results" && c.count === 0)).toBe(true);
      expect(
        hasCatalogActiveFilters({
          productTypeFilter: "sofas",
          readinessFilter: "none",
          defaultLaunchPhaseScope: "phase1_only",
          launchPhaseScope: "phase1_only",
        }),
      ).toBe(true);
    });

    it("portal surfaces separate Finish vs Add-On and N/A / SH / BH controls", () => {
      const portal = read(
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      );
      expect(portal).toMatch(/finish-workflow-finishes/);
      expect(portal).toMatch(/finish-workflow-addons/);
      expect(portal).toMatch(/portal-addons-only-manager/);
      expect(portal).toMatch(/product-build-freight-pill-/);
      expect(portal).toMatch(/HubWooRowSyncControls/);
      expect(portal).toMatch(/edit-details-/);
      expect(portal).toMatch(/catalogActiveFilterChips/);

      const drawer = read(
        "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
      );
      expect(drawer).toMatch(/portal-drawer-bd-seat-height/);
      expect(drawer).toMatch(/\$\{testId\}-na/);
      expect(drawer).toMatch(/Storefront Add-Ons \(not Finishes\)/);
      expect(drawer).toMatch(/Seat Height \(SH\)/);
      expect(drawer).toMatch(/Back Height \(BH\)/);

      const cad = read(
        "src/app/embed/admin/master-catalog/ecommerce/CadIntakeStudio.tsx",
      );
      expect(cad).toMatch(/cad-helper-seat-height/);
      expect(cad).toMatch(/cad-helper-back-height/);
      expect(cad).toMatch(/cad-helper-pillow/);
      expect(cad).toMatch(/PRODUCT_WORKFLOW_LABEL/);
      expect(cad).toMatch(/ADDON_WORKFLOW_LABEL/);
      expect(cad).not.toMatch(/FINISH_WORKFLOW_LABEL/);

      const mint = read(
        "src/app/embed/admin/master-catalog/ecommerce/NewStorefrontProductModal.tsx",
      );
      expect(mint).toMatch(/N\/A — not handed/);
      expect(mint).toMatch(/N\/A — no arm \/ add-on/);
      expect(mint).toMatch(/seatHeightIn/);
      expect(mint).toMatch(/backHeightIn/);
      expect(mint).toMatch(/mint-variation-\$\{label\.toLowerCase\(\)\}-/);

      const empty = read(
        "src/app/embed/admin/master-catalog/ecommerce/PortalEmptyState.tsx",
      );
      expect(empty).toMatch(/filter-chips/);

      const phase1 = read(
        "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
      );
      expect(phase1).toMatch(/phase1-row-advanced-/);
      expect(phase1).toMatch(/Separate from Finishes/);
    });

    it("additive migration 0079 + schema/audit restore SH/BH", () => {
      const mig = "src/server/db/migrations/0079_portal_build_specs_na.sql";
      expect(existsSync(join(ROOT, mig))).toBe(true);
      const sql = read(mig);
      expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS "back_height"/);
      expect(sql).not.toMatch(/DROP /i);

      const schema = read("src/server/db/schema.ts");
      expect(schema).toMatch(/back_height: text\("back_height"\)/);
      expect(schema).toMatch(/seat_height_in/);
      expect(schema).toMatch(/back_height_in/);

      const audit = read("src/server/ecommerce/portal-audit-log.ts");
      expect(audit).toMatch(/"back_height_in"/);
      expect(audit).toMatch(/"na_fields"/);
    });
  });
});
