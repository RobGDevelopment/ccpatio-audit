/**
 * Phase A3 — conditional-dekton-and-surface-profile-enforcement
 *
 * Dekton required only for Dekton Tabletop + Frame OR requiresDektonFinish
 * add-ons (Fly Table 15x30 / Sidearm). Hub 32 palette only — no drifted names.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DRIFTED_DEKTON_DISPLAY_NAMES,
  HUB32_DEKTON_DISPLAY_NAMES,
  HUB32_DEKTON_ROSTER,
  buildHub32DektonSwatchesJson,
  dektonJsonContainsDriftedNames,
  dektonRequiredMetaValue,
  sanitizeDektonSwatchesJsonToHub32,
  surfaceProfileRequiresDekton,
} from "@/server/ecommerce/website-families";
import { filterSwatchesBySurfaceProfile } from "@/server/ecommerce/storefront-swatches";
import { inferSurfaceProfile } from "@/server/ecommerce/portal-readiness";
import {
  FLY_TABLE_15X30_ADDON_SKU,
  DEKTON_SIDE_ARM_ADDON_SKU,
  addonRequiresDektonFinish,
  canonicalTopAddonAssignmentsForFamily,
} from "@/server/ecommerce/storefront-addons";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  hubShippingPhpHasConditionalDektonGuard,
} from "@/server/shipping/woo-shipping-plugin-zip";
import { buildSurgicalWooPayload } from "@/server/woocommerce/woo-catalog-sync";

const ROOT = process.cwd();

function read(rel: string): string {
  return readFileSync(join(ROOT, rel), "utf8");
}

const DRIFTED_PAYLOAD = JSON.stringify([
  { label: "Adami", dekton_sku: "DKT-ADAMI" },
  { label: "Aura", dekton_sku: "DKT-AURA" },
  { label: "Nilium", dekton_sku: "DKT-NILIUM" },
  { label: "Lumina", dekton_sku: "DKT-LUMINA" },
  { label: "Cirrus", dekton_sku: "DKT-CIRRUS" },
  { label: "Edora", dekton_sku: "DKT-EDORA" },
  { label: "Bromo", dekton_sku: "DKT-BROMO" },
  { label: "Sirocco", name: "Sirocco" },
  { label: "Olimpo", name: "Olimpo" },
  { label: "Strato", dekton_sku: "DKT-STRATO" },
]);

describe("conditional-dekton · Hub 32 roster helpers", () => {
  it("locks Hub 32 display names and drifted ban list", () => {
    expect([...HUB32_DEKTON_DISPLAY_NAMES]).toEqual([
      "Aldem",
      "Entzo",
      "Aura",
      "Lumina",
      "Nilium",
      "Strato",
    ]);
    expect([...DRIFTED_DEKTON_DISPLAY_NAMES]).toEqual([
      "Adami",
      "Cirrus",
      "Edora",
      "Bromo",
      "Sirocco",
      "Olimpo",
    ]);
    expect(HUB32_DEKTON_ROSTER.map((r) => r.displayName)).toEqual([
      ...HUB32_DEKTON_DISPLAY_NAMES,
    ]);
    expect(HUB32_DEKTON_ROSTER.find((r) => r.sku === "DKT-EDORA")?.displayName).toBe(
      "Entzo",
    );
  });

  it("sanitizes drifted swatch payloads to Hub 32 (Edora→Entzo; drops Adami/Cirrus/…)", () => {
    expect(dektonJsonContainsDriftedNames(DRIFTED_PAYLOAD)).toBe(true);
    const cleaned = sanitizeDektonSwatchesJsonToHub32(DRIFTED_PAYLOAD);
    expect(dektonJsonContainsDriftedNames(cleaned)).toBe(false);
    const parsed = JSON.parse(cleaned) as Array<{
      label: string;
      display_name: string;
      dekton_sku: string;
    }>;
    const labels = parsed.map((r) => r.label).sort();
    expect(labels).toEqual(["Aura", "Entzo", "Lumina", "Nilium", "Strato"].sort());
    expect(parsed.find((r) => r.dekton_sku === "DKT-EDORA")?.display_name).toBe("Entzo");
    expect(labels).not.toContain("Adami");
    expect(labels).not.toContain("Edora");
    expect(labels).not.toContain("Cirrus");
  });

  it("forceFullRoster emits all 6 Hub stones", () => {
    const full = sanitizeDektonSwatchesJsonToHub32("[]", { forceFullRoster: true });
    expect(full).toBe(buildHub32DektonSwatchesJson());
    const names = (JSON.parse(full) as Array<{ label: string }>).map((r) => r.label);
    expect(names).toEqual([...HUB32_DEKTON_DISPLAY_NAMES]);
  });
});

describe("conditional-dekton · surface_profile gating", () => {
  it("tables require Dekton; Daybed / Club Chair / Swivel do not", () => {
    expect(surfaceProfileRequiresDekton("Dekton Tabletop + Frame")).toBe(true);
    expect(dektonRequiredMetaValue("Dekton Tabletop + Frame")).toBe("1");

    for (const profile of [
      "Cushion + Frame",
      "Cushion + Pillow + Frame",
      "Cushion Fabric Only",
      "Frame Only",
    ]) {
      expect(surfaceProfileRequiresDekton(profile)).toBe(false);
      expect(dektonRequiredMetaValue(profile)).toBe("0");
    }

    expect(inferSurfaceProfile({ productName: "Bravada Coffee Table" })).toBe(
      "Dekton Tabletop + Frame",
    );
    expect(inferSurfaceProfile({ productName: "Ocean Coffee Table" })).toBe(
      "Dekton Tabletop + Frame",
    );
    expect(inferSurfaceProfile({ productName: "T Table" })).toBe(
      "Dekton Tabletop + Frame",
    );
    expect(inferSurfaceProfile({ productName: "Bravada Daybed" })).toBe("Cushion + Frame");
    expect(inferSurfaceProfile({ productName: "Bravada Club Chair" })).toBe(
      "Cushion + Frame",
    );
    expect(inferSurfaceProfile({ productName: "Ocean Swivel Chair" })).toBe(
      "Cushion + Frame",
    );
  });

  it("surface_profile filter emits empty Dekton for Daybed seating; full path for tables", () => {
    const hub32 = buildHub32DektonSwatchesJson();
    const daybed = filterSwatchesBySurfaceProfile("Cushion + Frame", {
      fabricJson: '[{"fabric_sku":"FAB-CAN-WHI"}]',
      powderJson: '[{"powder_sku":"PWD-WHITE"}]',
      dektonJson: hub32,
    });
    expect(daybed.dektonSwatchesJson).toBe("[]");
    expect(
      sanitizeDektonSwatchesJsonToHub32(daybed.dektonSwatchesJson, {
        forceFullRoster: surfaceProfileRequiresDekton("Cushion + Frame"),
      }),
    ).toBe("[]");

    const table = filterSwatchesBySurfaceProfile("Dekton Tabletop + Frame", {
      fabricJson: '[{"fabric_sku":"FAB-CAN-WHI"}]',
      powderJson: '[{"powder_sku":"PWD-WHITE"}]',
      dektonJson: DRIFTED_PAYLOAD,
    });
    const sanitized = sanitizeDektonSwatchesJsonToHub32(table.dektonSwatchesJson, {
      forceFullRoster: true,
    });
    expect(dektonJsonContainsDriftedNames(sanitized)).toBe(false);
    expect(JSON.parse(sanitized)).toHaveLength(6);
  });

  it("Bravada Daybed Fly Table 15x30 requires Dekton finish when selected; umbrella does not", () => {
    expect(addonRequiresDektonFinish(FLY_TABLE_15X30_ADDON_SKU)).toBe(true);
    expect(addonRequiresDektonFinish(DEKTON_SIDE_ARM_ADDON_SKU)).toBe(true);
    const daybed = canonicalTopAddonAssignmentsForFamily("bravada daybed");
    expect(daybed).toBeTruthy();
    const fly = daybed!.find((a) => a.addonSku === FLY_TABLE_15X30_ADDON_SKU);
    expect(fly).toBeTruthy();
    expect(addonRequiresDektonFinish(fly!.addonSku)).toBe(true);
  });
});

describe("conditional-dekton · surgical sync meta", () => {
  it("stamps _ccpatio_dekton_required=0 and empty Hub-sanitized Dekton for seating", () => {
    const built = buildSurgicalWooPayload(
      {
        wooProductId: "9001",
        sku: "FIN-BRV-DAY-PARENT",
        name: "Bravada Daybed",
        status: "publish",
        productType: "variable",
        surfaceProfile: "Cushion + Frame",
        fabricSwatchesJson: '[{"sku":"FAB-CAN-WHI"}]',
        powderSwatchesJson: '[{"sku":"PWD-WHITE"}]',
        dektonSwatchesJson: DRIFTED_PAYLOAD,
        variations: [
          {
            sku: "FIN-BRV-DAY-72X78",
            regularPrice: 7480,
            weightLb: 120,
            lengthIn: 80,
            widthIn: 80,
            heightIn: 30,
            sizeLabel: '72" × 78"',
          },
        ],
      },
      { weightUnit: "lb", dimensionUnit: "in" },
      { includeCopy: false },
    );
    const meta = new Map(
      (built.product.meta_data as Array<{ key: string; value: string }>).map((m) => [
        m.key,
        m.value,
      ]),
    );
    expect(meta.get("_ccpatio_surface_profile")).toBe("Cushion + Frame");
    expect(meta.get("_ccpatio_dekton_required")).toBe("0");
    expect(meta.get("acf_dekton_swatches_json")).toBe("[]");
    expect(dektonJsonContainsDriftedNames(meta.get("acf_dekton_swatches_json"))).toBe(false);
  });

  it("stamps _ccpatio_dekton_required=1 and Hub 32-only names for coffee tables", () => {
    const built = buildSurgicalWooPayload(
      {
        wooProductId: "9002",
        sku: "FIN-BRV-COF-PARENT",
        name: "Bravada Coffee Table",
        status: "publish",
        productType: "variable",
        surfaceProfile: "Dekton Tabletop + Frame",
        fabricSwatchesJson: '[{"sku":"FAB-CAN-WHI"}]',
        powderSwatchesJson: '[{"sku":"PWD-WHITE"}]',
        dektonSwatchesJson: DRIFTED_PAYLOAD,
        variations: [
          {
            sku: "FIN-BRV-COF-48X28",
            regularPrice: 2100,
            weightLb: 80,
            lengthIn: 52,
            widthIn: 32,
            heightIn: 18,
            sizeLabel: '48" × 28"',
          },
        ],
      },
      { weightUnit: "lb", dimensionUnit: "in" },
      { includeCopy: false },
    );
    const meta = new Map(
      (built.product.meta_data as Array<{ key: string; value: string }>).map((m) => [
        m.key,
        m.value,
      ]),
    );
    expect(meta.get("_ccpatio_dekton_required")).toBe("1");
    const dkt = meta.get("acf_dekton_swatches_json") ?? "[]";
    expect(dektonJsonContainsDriftedNames(dkt)).toBe(false);
    const labels = (JSON.parse(dkt) as Array<{ label: string }>).map((r) => r.label);
    for (const label of labels) {
      expect(HUB32_DEKTON_DISPLAY_NAMES).toContain(label);
    }
    expect(labels).toContain("Entzo");
    expect(labels).toContain("Aura");
    expect(labels).not.toContain("Adami");
    expect(labels).not.toContain("Edora");
    expect(labels).not.toContain("Cirrus");

    // Empty tabletop Dekton input → full Hub 32 roster fill.
    const filled = buildSurgicalWooPayload(
      {
        wooProductId: "9003",
        sku: "FIN-OCN-COF-PARENT",
        name: "Ocean Coffee Table",
        status: "publish",
        productType: "simple",
        surfaceProfile: "Dekton Tabletop + Frame",
        powderSwatchesJson: '[{"sku":"PWD-WHITE"}]',
        dektonSwatchesJson: "[]",
        variations: [
          {
            sku: "FIN-OCN-COF-42",
            regularPrice: 1900,
            weightLb: 70,
            lengthIn: 46,
            widthIn: 30,
            heightIn: 16,
          },
        ],
      },
      { weightUnit: "lb", dimensionUnit: "in" },
      { includeCopy: false },
    );
    const filledMeta = new Map(
      (filled.product.meta_data as Array<{ key: string; value: string }>).map((m) => [
        m.key,
        m.value,
      ]),
    );
    expect(filledMeta.get("_ccpatio_dekton_required")).toBe("1");
    expect(
      (JSON.parse(filledMeta.get("acf_dekton_swatches_json") ?? "[]") as unknown[]).length,
    ).toBe(6);
  });
});

describe("conditional-dekton · shipping plugin PHP", () => {
  it("ships conditional Dekton ATC + Hub 32 sanitizers", () => {
    expect(hubShippingPhpHasConditionalDektonGuard()).toBe(true);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("_ccpatio_dekton_required");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_validate_conditional_dekton");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_conditional_dekton_storefront_ui");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("FIN-ESY-MIS-FLYTBL-15X30");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Select a Dekton finish before adding this table to cart.");
    // Hub 32 names present; drifted display literals absent from roster helper.
    for (const name of HUB32_DEKTON_DISPLAY_NAMES) {
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain(`'${name}'`);
    }
    for (const drifted of ["Adami", "Cirrus", "Bromo", "Sirocco", "Olimpo"] as const) {
      expect(CCPATIO_HUB_SHIPPING_PHP).not.toContain(`'${drifted}'`);
    }
  });

  it("pull-feed + sync modules wire sanitize + dekton_required meta", () => {
    const feed = read("src/server/ecommerce/woo-pull-feed.ts");
    const sync = read("src/server/woocommerce/woo-catalog-sync.ts");
    expect(feed).toContain("sanitizeDektonSwatchesJsonToHub32");
    expect(feed).toContain("_ccpatio_dekton_required");
    expect(feed).toContain("dektonRequiredMetaValue");
    expect(sync).toContain("sanitizeDektonSwatchesJsonToHub32");
    expect(sync).toContain("_ccpatio_dekton_required");
    expect(sync).toContain("dektonRequiredMetaValue");
  });
});
