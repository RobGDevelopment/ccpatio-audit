import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildHubWooAccordionComparison,
  buildHubWooBuyerOptionsComparison,
  HUB_CATALOG_ACCORDION_COPY,
  HUB_WOO_ACCORDION_SECTION_TITLES,
  parseWooBuyerOptionMeta,
} from "@/server/ecommerce/hub-woo-buyer-options-and-accordions-pure";
import {
  formatHubWooMediaFileDisplay,
  looksLikeRawMediaStorageUrl,
} from "@/server/ecommerce/hub-woo-child-variation-pure";
import { computeWooHubRowDiffs } from "@/server/ecommerce/woo-row-discrepancy";
import { guidanceCopyContainsForbiddenJargon } from "@/server/ecommerce/hub-woo-smart-guidance";

const ROOT = process.cwd();
function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

const CLUB = "FIN-BRV-CLB-CHA-34X34";

describe("hub-woo-buyer-options-and-accordions", () => {
  describe("media file rows never print raw storage URLs", () => {
    it("Hub vs Woo 3D / Phone AR rows hide supabase links and file extensions", () => {
      const glbUrl =
        "https://xyz.supabase.co/storage/v1/object/public/media/club-chair-preview.glb";
      const usdzUrl =
        "https://xyz.supabase.co/storage/v1/object/public/media/club-chair-ar.usdz";
      expect(looksLikeRawMediaStorageUrl(glbUrl)).toBe(true);
      expect(looksLikeRawMediaStorageUrl(usdzUrl)).toBe(true);

      const hubGlb = formatHubWooMediaFileDisplay(glbUrl, "preview_3d", "hub");
      const wooUsdz = formatHubWooMediaFileDisplay(usdzUrl, "phone_ar", "woo");

      for (const display of [hubGlb, wooUsdz]) {
        expect(display).not.toContain("https://");
        expect(display).not.toContain("supabase");
        expect(display.toLowerCase()).not.toContain(".glb");
        expect(display.toLowerCase()).not.toContain(".usdz");
        expect(display.toLowerCase()).not.toMatch(/\bglb\b/);
        expect(display.toLowerCase()).not.toMatch(/\busdz\b/);
        expect(guidanceCopyContainsForbiddenJargon(display)).toBeNull();
      }

      expect(hubGlb).toMatch(/Staged in Hub Studio \(Ready\)/);
      expect(wooUsdz).toMatch(/Staged on website \(Ready\)/);
      expect(formatHubWooMediaFileDisplay(null, "preview_3d")).toBe(
        "Not staged",
      );
    });
  });

  describe("buyer selection options", () => {
    it("builds Hub vs Website frame / fabric / add-on comparison rows", () => {
      const comparison = buildHubWooBuyerOptionsComparison({
        globalSku: CLUB,
        productName: "Bravada Club Chair",
        storefrontDisplayTitle: "Bravada Club Chair",
        attributes: null,
        assignedAddons: [
          {
            addonSku: "ADD-PRO-COV",
            enabled: true,
            priceOverride: null,
          },
        ],
        woo: parseWooBuyerOptionMeta([
          { key: "_ccpatio_upholstery_label", value: "Fabric" },
          { key: "_ccpatio_pillow_label", value: "Pillow" },
          { key: "_ccpatio_frame_section_label", value: "Powder-Coated Frames" },
          { key: "_ccpatio_coastal_frame_note", value: "1" },
          {
            key: "acf_powder_swatches_json",
            value: JSON.stringify([
              { label: "Black" },
              { label: "Bone" },
              { label: "Gray" },
            ]),
          },
          {
            key: "_ccpatio_addons_json",
            value: JSON.stringify([{ label: "Weather-Proof Cover" }]),
          },
        ]),
      });

      expect(comparison.sections.length).toBeGreaterThanOrEqual(4);
      const titles = comparison.sections.map((s) => s.title).join(" | ");
      expect(titles).toMatch(/frame/i);
      expect(titles).toMatch(/fabric|pillow/i);
      expect(titles).toMatch(/add-on/i);
      expect(titles).toMatch(/dekton|stone/i);

      const frame = comparison.sections.find((s) => /frame/i.test(s.title))!;
      expect(frame.hubValue).toMatch(/Powder-Coated Frames/);
      expect(frame.hubValue).toMatch(/Black/);
      expect(frame.hubValue).toMatch(/Bone/);
      expect(frame.recommendation).toMatch(/Recommended: Hub|Match/);
      expect(guidanceCopyContainsForbiddenJargon(frame.hubValue)).toBeNull();
      expect(guidanceCopyContainsForbiddenJargon(frame.wooValue)).toBeNull();
    });
  });

  describe("bottom accordion sections", () => {
    it("includes Product Details, Care, Frames, Fabrics, and Dekton", () => {
      const accordion = buildHubWooAccordionComparison({
        globalSku: CLUB,
        productName: "Bravada Club Chair",
        storefrontDisplayTitle: "Bravada Club Chair",
      });

      const titles = accordion.sections.map((s) => s.title);
      for (const required of HUB_WOO_ACCORDION_SECTION_TITLES) {
        expect(titles).toContain(required);
        expect(HUB_CATALOG_ACCORDION_COPY[required].length).toBeGreaterThan(40);
      }

      for (const section of accordion.sections) {
        expect(guidanceCopyContainsForbiddenJargon(section.title)).toBeNull();
        expect(guidanceCopyContainsForbiddenJargon(section.hubValue)).toBeNull();
        expect(guidanceCopyContainsForbiddenJargon(section.wooValue)).toBeNull();
        expect(section.hubValue.toLowerCase()).not.toMatch(/\b(glb|usdz|acf|ssot|json|api|payload|schema)\b/);
        expect(section.whyRecommended.toLowerCase()).not.toMatch(/\b(glb|usdz|acf|ssot|json|api|payload|schema)\b/);
      }

      expect(
        accordion.sections.find((s) => s.title === "Care Instructions")!.hubValue,
      ).toMatch(/mild soap/i);
      expect(
        accordion.sections.find((s) => s.title === "Powder-Coated Frames")!
          .hubValue,
      ).toMatch(/Black/);
      expect(
        accordion.sections.find(
          (s) => s.title === "Sunbrella® & Ultraleather® Fabrics",
        )!.hubValue,
      ).toMatch(/Sunbrella/);
      expect(
        accordion.sections.find((s) => s.title === "Dekton®")!.hubValue,
      ).toMatch(/25-year/i);
    });
  });

  describe("discrepancy + modal wiring", () => {
    it("computeWooHubRowDiffs attaches buyer options and accordion sections", () => {
      const diff = computeWooHubRowDiffs({
        hub: {
          id: "1",
          globalSku: CLUB,
          wooSku: CLUB,
          productName: "Bravada Club Chair",
          storefrontDisplayTitle: "Bravada Club Chair",
          marketingDescription: null,
          seoDescription: null,
          slug: "bravada-club-chair",
          aluminumMsrp: 2100,
          imageUrl: null,
          model3dGlbUrl:
            "https://xyz.supabase.co/storage/v1/object/public/media/club.glb",
          model3dUsdzUrl: null,
          attributes: null,
          assignedAddons: [],
        },
        woo: {
          wooProductId: 10,
          sku: CLUB,
          name: "Bravada Club Chair",
          slug: "bravada-club-chair",
          regularPrice: 2100,
          description: null,
          shortDescription: null,
          imageUrl: null,
          glbUrl: null,
          usdzUrl: null,
          productType: "simple",
          buyerOptionMeta: parseWooBuyerOptionMeta([
            { key: "_ccpatio_upholstery_label", value: "Fabric" },
            { key: "_ccpatio_frame_section_label", value: "Powder-Coated Frames" },
          ]),
        },
      });

      expect(diff.buyerOptions.sections.length).toBeGreaterThanOrEqual(4);
      expect(diff.accordionSections.sections.map((s) => s.title)).toEqual(
        [...HUB_WOO_ACCORDION_SECTION_TITLES],
      );

      const glbField = diff.fields.find((f) => f.field === "model_3d_glb_url");
      expect(glbField?.hubValue).toContain("supabase");
      const display = formatHubWooMediaFileDisplay(
        glbField?.hubValue,
        "preview_3d",
        "hub",
      );
      expect(display).not.toContain("supabase");
      expect(display).not.toMatch(/\.glb/i);
    });

    it("modal surfaces buyer options, accordion blocks, and media formatter", () => {
      const views = read(
        "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
      );
      expect(views).toContain("hub-woo-buyer-options-");
      expect(views).toContain("hub-woo-accordions-");
      expect(views).toContain("Buyer selection options");
      expect(views).toContain("Bottom expandable sections");
      expect(views).toContain("discrepancy.buyerOptions");
      expect(views).toContain("discrepancy.accordionSections");
      expect(views).toContain("formatHubWooMediaFileDisplay");
      expect(views).toMatch(/formatDiffValueFull\([^)]*["']hub["']/);
      expect(views).toMatch(/formatDiffValueFull\([^)]*["']woo["']/);
    });
  });
});
