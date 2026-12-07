import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertGuidancePlainEnglish,
  buildHubWooSmartGuidance,
  buildHubWooSmartGuidanceForFields,
  guidanceCopyContainsForbiddenJargon,
  mapSubheaderTextToWooMeta,
  SMART_GUIDANCE_FORBIDDEN_JARGON,
} from "@/server/ecommerce/hub-woo-smart-guidance";
import { WOO_HUB_COMPARISON_FIELD_SPECS } from "@/server/ecommerce/woo-hub-comparison-fields-pure";
import { normalizeOptionalSubheaderText } from "@/server/ecommerce/portal-merchandising";
import { buildSurgicalWooPayload } from "@/server/woocommerce/woo-catalog-sync";

const ROOT = process.cwd();

function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

describe("hub-woo-smart-guidance-subtitle-sync", () => {
  describe("plain-English Smart Guidance", () => {
    it("covers every comparison field with recommended defaults and no forbidden jargon", () => {
      const fields = WOO_HUB_COMPARISON_FIELD_SPECS.map((spec) => ({
        field: spec.field,
        acceptAllowed: spec.field === "category_attributes",
        ssotProtected: spec.ssot,
        differs: true,
        hubValue: "Hub value",
        wooValue: "Website value",
      }));
      const guidance = buildHubWooSmartGuidanceForFields(fields);
      expect(guidance).toHaveLength(WOO_HUB_COMPARISON_FIELD_SPECS.length);

      for (const g of guidance) {
        if (g.field === "category_attributes") {
          expect(g.recommended).toBe("woo");
          expect(g.recommendedBadge).toBe("Recommended: Website");
          expect(g.useWooDisabledReason).toBeNull();
          expect(g.warningBanner).toMatch(/featured pages/i);
          expect(g.warningBanner).toMatch(/main catalog pages/i);
        } else {
          expect(g.recommended).toBe("hub");
          expect(g.recommendedBadge).toBe("Recommended: Hub");
          expect(g.useWooDisabledReason).toBeTruthy();
        }
        expect(g.whyRecommended.length).toBeGreaterThan(20);
        expect(g.otherOptionConsequence.length).toBeGreaterThan(20);
        assertGuidancePlainEnglish(g);
      }
    });

    it("explains disabled Use Website for product codes and view-only rows", () => {
      const sku = buildHubWooSmartGuidance({
        field: "sku",
        acceptAllowed: false,
        hubValue: "FIN-BRV-CLB-CHR-34X34",
        wooValue: "FIN-BRV-CLB-CHR-34X34",
      });
      expect(sku.useWooDisabledReason).toMatch(/Hub only/i);
      expect(guidanceCopyContainsForbiddenJargon(sku.useWooDisabledReason!)).toBeNull();

      const meta = buildHubWooSmartGuidance({
        field: "acf_meta_summary",
        acceptAllowed: false,
        wooValue: "extras",
      });
      expect(meta.useWooDisabledReason).toMatch(/viewing only|view-only/i);
      assertGuidancePlainEnglish(meta);
    });

    it("recommends Hub for product subtitle / size line and explains Hub-filled disable", () => {
      const g = buildHubWooSmartGuidance({
        field: "subheader_text",
        acceptAllowed: false,
        hubValue: '34" x 34" x 31" BH (Club Chair)',
        wooValue: "Starting at",
      });
      expect(g.recommendedBadge).toBe("Recommended: Hub");
      expect(g.plainLabel).toMatch(/Product Subtitle \/ Size Line/i);
      expect(g.whyRecommended).toMatch(/under the product title/i);
      expect(g.useWooDisabledReason).toMatch(/Hub already has a subtitle/i);
      for (const term of SMART_GUIDANCE_FORBIDDEN_JARGON) {
        expect(g.whyRecommended.toUpperCase()).not.toContain(term.toUpperCase());
        expect(g.otherOptionConsequence.toUpperCase()).not.toContain(
          term.toUpperCase(),
        );
      }
    });

    it("allows Use Website fill-empty guidance without a disabled reason", () => {
      const g = buildHubWooSmartGuidance({
        field: "subheader_text",
        acceptAllowed: true,
        hubValue: null,
        wooValue: '58" x 79" x 14" SH (Double Chaise Lounge)',
      });
      expect(g.useWooDisabledReason).toBeNull();
      expect(g.recommended).toBe("hub");
    });

    it("Phase1 modal renders recommendation badge, why, consequence, and visible disabled reason", () => {
      const views = read(
        "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
      );
      expect(views).toContain("buildHubWooSmartGuidance");
      expect(views).toContain("hub-woo-recommend-");
      expect(views).toContain("hub-woo-guidance-");
      expect(views).toContain("hub-woo-disabled-reason-");
      expect(views).toContain("Why it&apos;s recommended:");
      expect(views).toContain("If you pick the other option:");
      expect(views).toContain("Why {websiteChoiceLabel} is turned off:");
      expect(views).toContain(
        'const websiteChoiceLabel = showThirdLiveColumn ? "Use Staging" : "Use Website";',
      );
      expect(views).not.toMatch(/Hub SSOT/);
      // Disabled reasons must not be title/hover-only.
      expect(views).not.toMatch(
        /title=\{[^}]*useWooDisabledReason|title=\{[^}]*acceptAllowed/,
      );
    });
  });

  describe("Product Subtitle / Size Line Hub → Woo sync", () => {
    it("drawer labels the field in plain English and keeps the save test id", () => {
      const drawer = read(
        "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
      );
      expect(drawer).toContain(
        "Product Subtitle / Size Line (Shown Under Title on Website)",
      );
      expect(drawer).toContain('data-testid="portal-drawer-subheader-text"');
      expect(drawer).toContain("subheaderText");
      expect(drawer).toMatch(/Starting at/);
    });

    it("persists via normalizeOptionalSubheaderText and maps into Woo meta", () => {
      const saved = normalizeOptionalSubheaderText(
        '  34" x 34" x 31" BH (Club Chair)  ',
      );
      expect(saved).toBe('34" x 34" x 31" BH (Club Chair)');
      const meta = mapSubheaderTextToWooMeta(saved);
      expect(meta).toEqual({
        key: "_ccpatio_subheader_text",
        value: '34" x 34" x 31" BH (Club Chair)',
      });
      expect(mapSubheaderTextToWooMeta("")).toEqual({
        key: "_ccpatio_subheader_text",
        value: "",
      });
      expect(mapSubheaderTextToWooMeta(null)).toBeNull();
    });

    it("surgical Hub → Woo payload includes _ccpatio_subheader_text from HubParentInput", () => {
      const units = { weightUnit: "lb" as const, dimensionUnit: "in" as const };
      const built = buildSurgicalWooPayload(
        {
          sku: "FIN-BRV-ARM-SOF-72X34",
          name: "Bravada Sofa",
          status: "publish",
          productType: "simple",
          subheaderText: '34" x 34" x 31" BH (Club Chair)',
          variations: [
            {
              sku: "FIN-BRV-ARM-SOF-72X34",
              regularPrice: "4290",
              weightLb: null,
              lengthIn: null,
              widthIn: null,
              heightIn: null,
            },
          ],
        },
        units,
      );
      const meta = built.product.meta_data as Array<{ key: string; value: string }>;
      expect(meta).toEqual(
        expect.arrayContaining([
          {
            key: "_ccpatio_subheader_text",
            value: '34" x 34" x 31" BH (Club Chair)',
          },
        ]),
      );

      const cleared = buildSurgicalWooPayload(
        {
          sku: "FIN-BRV-ARM-SOF-72X34",
          name: "Bravada Sofa",
          status: "publish",
          productType: "simple",
          subheaderText: "",
          variations: [
            {
              sku: "FIN-BRV-ARM-SOF-72X34",
              regularPrice: "4290",
              weightLb: null,
              lengthIn: null,
              widthIn: null,
              heightIn: null,
            },
          ],
        },
        units,
      );
      const clearedMeta = cleared.product.meta_data as Array<{
        key: string;
        value: string;
      }>;
      expect(clearedMeta).toEqual(
        expect.arrayContaining([
          { key: "_ccpatio_subheader_text", value: "" },
        ]),
      );
    });

    it("family push builder loads subheader_text into HubParentInput.subheaderText", () => {
      const actions = read("src/app/embed/admin/master-catalog/actions.ts");
      expect(actions).toContain("subheaderText: familySubheader ?? \"\"");
      expect(actions).toContain("ecommerce_listings.subheader_text");
      expect(actions).toContain("normalizeOptionalSubheaderText");
    });

    it("comparison matrix keeps subheader_text → meta:_ccpatio_subheader_text", () => {
      const spec = WOO_HUB_COMPARISON_FIELD_SPECS.find(
        (f) => f.field === "subheader_text",
      );
      expect(spec?.wooKey).toBe("meta:_ccpatio_subheader_text");
      expect(spec?.hubTarget).toBe("ecommerce_listings.subheader_text");
    });

    it("website plugin applies Hub subtitle to under-title price line", () => {
      const plugin = read("src/server/shipping/woo-shipping-plugin-zip.ts");
      expect(plugin).toContain("ccpatio_hub_subheader_price_line_script");
      expect(plugin).toContain("price__changing-text");
      expect(plugin).toContain("_ccpatio_subheader_text");
      expect(plugin).toContain("ccpatio-hub-subheader-price-line");
    });
  });
});
