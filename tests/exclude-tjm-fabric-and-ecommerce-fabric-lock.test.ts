import { describe, expect, it } from "vitest";
import {
  isMoldedOrThirdPartyNonUpholsteredSku,
  stripUpholsteryAddonsForMoldedThirdParty,
} from "@/server/ecommerce/non-upholstered-third-party";
import {
  HUB_ECOMMERCE_SUNBRELLA_LABELS,
  HUB_ECOMMERCE_ULTRALEATHER_LABELS,
  isHubAllowedSunbrellaLabel,
  pruneWapfFieldGroupToHubEcommerceFabrics,
  WAPF_EXTRA_SUNBRELLA_LABELS_TO_PRUNE,
} from "@/server/ecommerce/ecommerce-wapf-fabric-lock";
import { inferSurfaceProfile } from "@/server/ecommerce/portal-readiness";
import { filterSwatchesBySurfaceProfile } from "@/server/ecommerce/storefront-swatches";
import {
  HUB_SHIPPING_PLUGIN_VERSION,
  hubShippingPhpHasTjmFabricAndEcommerceLockGuard,
  buildCcpatioHubShippingPhp,
} from "@/server/shipping/woo-shipping-plugin-zip";

describe("exclude FIN-TJM-*/3P-* from Hub Fabric * + pillow add-ons", () => {
  it("detects molded / third-party SKUs", () => {
    expect(isMoldedOrThirdPartyNonUpholsteredSku("FIN-TJM-MIS-LAYLO-NR")).toBe(true);
    expect(isMoldedOrThirdPartyNonUpholsteredSku("FIN-TJM-MIS-LAYLO-4R-PARENT")).toBe(true);
    expect(isMoldedOrThirdPartyNonUpholsteredSku("3P-TJM-CHA-MIBSTER")).toBe(true);
    expect(isMoldedOrThirdPartyNonUpholsteredSku("FIN-BRV-SOF-72X34")).toBe(false);
  });

  it("infers Finish/Hardware Only for Tenjam loungers (never Cushion + Frame)", () => {
    expect(
      inferSurfaceProfile({
        productName: "Laylo Lounger, No Risers",
        collectionLabel: "Tenjam",
        globalSku: "FIN-TJM-MIS-LAYLO-NR",
      }),
    ).toBe("Finish / Hardware Only [Heaters, Lamps, Pool]");
    expect(
      inferSurfaceProfile({
        productName: "Bravada Sofa",
        collectionLabel: "Bravada",
        globalSku: "FIN-BRV-SOF-72X34",
      }),
    ).toBe("Cushion + Frame");
  });

  it("strips pillows + weather covers from molded listings but keeps umbrella bases", () => {
    const cleaned = stripUpholsteryAddonsForMoldedThirdParty("FIN-TJM-MIS-LAYLO-NR", [
      { addonSku: "FIN-SQB-MIS-17X17", enabled: true },
      { addonSku: "FIN-SQB-MIS-23X23", enabled: true },
      { addonSku: "FIN-LMB-MIS-12X22", enabled: true },
      { addonSku: "ADD-PRO-COV", enabled: true },
      { addonSku: "ADD-UMB-BAS", enabled: true },
    ]);
    expect(cleaned.map((a) => a.addonSku)).toEqual(["ADD-UMB-BAS"]);
  });

  it("Finish/Hardware Only surface profile emits empty fabric JSON", () => {
    const filtered = filterSwatchesBySurfaceProfile(
      "Finish / Hardware Only [Heaters, Lamps, Pool]",
      {
        fabricJson: '[{"label":"Crush Ash","fabric_sku":"FAB-CRU-ASH"}]',
        powderJson: '[{"label":"Black","powder_sku":"PWD-BLACK"}]',
        dektonJson: '[{"label":"Aura","dekton_sku":"DKT-AURA"}]',
      },
    );
    expect(filtered.fabricSwatchesJson).toBe("[]");
    expect(filtered.powderSwatchesJson).toBe("[]");
    expect(filtered.dektonSwatchesJson).toBe("[]");
  });
});

describe("lock Woo WAPF fabric choices to Hub curated E-Commerce set", () => {
  it("Hub curated Sunbrella roster is exactly 16 and excludes Shelter White", () => {
    expect(HUB_ECOMMERCE_SUNBRELLA_LABELS).toHaveLength(16);
    expect(HUB_ECOMMERCE_ULTRALEATHER_LABELS).toHaveLength(4);
    expect(HUB_ECOMMERCE_SUNBRELLA_LABELS).toContain("Crush Ash");
    expect(HUB_ECOMMERCE_SUNBRELLA_LABELS).toContain("Kindle Silk");
    expect(HUB_ECOMMERCE_SUNBRELLA_LABELS).not.toContain("Shelter White");
    expect(WAPF_EXTRA_SUNBRELLA_LABELS_TO_PRUNE).toContain("Shelter White");
    expect(isHubAllowedSunbrellaLabel("Crush Ash (C)")).toBe(true);
    expect(isHubAllowedSunbrellaLabel("Ritzy Nectar")).toBe(true);
    expect(isHubAllowedSunbrellaLabel("Shelter White")).toBe(false);
  });

  it("prunes Bravada-style 17-swatch WAPF Sunbrella field down to Hub 16", () => {
    const group = {
      id: "p_27650",
      type: "wapf_product",
      fields: [
        {
          id: "fece4fa",
          label: "Fabric",
          type: "radio",
          options: {
            choices: [
              { slug: "an5p1", label: "Premium Sunbrella®" },
              { slug: "otk5y", label: "Premium Ultraleather®" },
            ],
          },
        },
        {
          id: "293c0e6",
          label: "Premium Sunbrella® Fabrics",
          type: "image-swatch",
          options: {
            choices: [
              { slug: "a", label: "Canvas White" },
              { slug: "b", label: "Crush Ash (C)" },
              { slug: "c", label: "Kindle Silk" },
              { slug: "d", label: "Shelter White" },
              { slug: "e", label: "Shelter Linen" },
            ],
          },
        },
        {
          id: "fcs01c1",
          label: "Available Finishes & Colors",
          type: "image-swatch",
          options: {
            choices: [
              { slug: "v", label: "Violet" },
              { slug: "w", label: "White Granite" },
            ],
          },
        },
      ],
    };
    const { group: next, result } = pruneWapfFieldGroupToHubEcommerceFabrics(group);
    expect(result.changed).toBe(true);
    expect(result.removedLabels).toEqual(["Shelter White"]);
    const sunbrella = next.fields!.find((f) => f.id === "293c0e6")!;
    expect(sunbrella.options!.choices!.map((c) => c.label)).toEqual([
      "Canvas White",
      "Crush Ash (C)",
      "Kindle Silk",
      "Shelter Linen",
    ]);
    // Tenjam resin colors untouched
    const resin = next.fields!.find((f) => f.id === "fcs01c1")!;
    expect(resin.options!.choices!.map((c) => c.label)).toEqual([
      "Violet",
      "White Granite",
    ]);
    // Tier radio untouched
    expect(next.fields!.find((f) => f.id === "fece4fa")!.options!.choices).toHaveLength(2);
  });
});

describe("plugin v1.8.5 TJM fabric guard", () => {
  it("ships v1.8.5 with molded SKU suppress + WAPF prune helpers", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toMatch(/^1\.(0|8)\.\d+$/);
    const php = buildCcpatioHubShippingPhp();
    expect(hubShippingPhpHasTjmFabricAndEcommerceLockGuard(php)).toBe(true);
    expect(php).toContain("ccpatio_hub_should_suppress_hub_fabric_ui");
    expect(php).toContain("ccpatio_hub_prune_wapf_fabrics_to_hub_roster");
  });
});
