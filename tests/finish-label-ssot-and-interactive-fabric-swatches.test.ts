/**
 * Phase A4 — finish-label-ssot-and-interactive-fabric-swatches
 *
 * Family-tagged Sunbrella (16) + Ultraleather (4) swatches; Bone/Bronze powder
 * SSOT; section/coastal meta; interactive fabric color ATC → line-specs fabric.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  COASTAL_ALUMINUM_FRAME_NOTE,
  DRIFTED_POWDER_DISPLAY_NAMES,
  FRAME_SECTION_LABEL,
  HUB_CANONICAL_POWDER_DISPLAY_NAMES,
  HUB_CANONICAL_POWDER_ROSTER,
  buildFinishLabelSectionMeta,
  coastalFrameNoteMetaValue,
  coastalFrameNoteTextMeta,
  enrichFabricSwatchesWithFamily,
  pillowSectionLabelMeta,
  powderJsonContainsDriftedNames,
  sanitizePowderSwatchesJsonToHubCanonical,
  upholsterySectionLabelForFamilyKey,
} from "@/server/ecommerce/website-families";
import {
  buildActiveFabricSwatchesJson,
  buildActivePowderSwatchesJson,
} from "@/server/ecommerce/storefront-swatches";
import { ECOMMERCE_32_FINISHES } from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  hubShippingPhpHasInteractiveFabricGuard,
} from "@/server/shipping/woo-shipping-plugin-zip";
import { extractWooLineSpecs } from "@/server/woocommerce/line-specs";
import { buildSurgicalWooPayload } from "@/server/woocommerce/woo-catalog-sync";
import type { WooOrderWebhook } from "@/server/woocommerce/ingress.schema";

const ROOT = process.cwd();

function read(rel: string): string {
  return readFileSync(join(ROOT, rel), "utf8");
}

const DRIFTED_POWDER_PAYLOAD = JSON.stringify([
  { label: "Bone Powder Coat", powder_sku: "PWD-BONE" },
  { label: "Oil Rubbed Bronze", powder_sku: "PWD-OIL-RUB-BRONZE" },
  { label: "Fanuc Gray", powder_sku: "PWD-FANUC-GRAY" },
  { label: "Black", powder_sku: "PWD-BLACK" },
  { label: "White", powder_sku: "PWD-WHITE" },
  { label: "Beige", powder_sku: "PWD-LITE-BEIGE" },
]);

describe("finish-label-ssot · fabric family JSON", () => {
  it("emits 16 Sunbrella + 4 Ultraleather rows each with family + fabric_sku", () => {
    const json = buildActiveFabricSwatchesJson();
    const rows = JSON.parse(json) as Array<{
      family?: string;
      fabric_sku?: string;
      label?: string;
    }>;
    const sunbrella = rows.filter((r) => r.family === "sunbrella");
    const ultraleather = rows.filter((r) => r.family === "ultraleather");
    expect(sunbrella).toHaveLength(16);
    expect(ultraleather).toHaveLength(4);
    expect(rows).toHaveLength(20);
    for (const row of rows) {
      expect(row.fabric_sku).toMatch(/^FAB-/);
      expect(["sunbrella", "ultraleather"]).toContain(row.family);
    }
    expect(rows.some((r) => r.fabric_sku === "FAB-CAB-CLA")).toBe(true);
    expect(rows.some((r) => r.fabric_sku === "FAB-BEA-ULT")).toBe(true);
    // Drifted accordion names must not be the Hub SSOT labels.
    const labels = new Set(rows.map((r) => r.label));
    expect(labels.has("Melancholia Fog")).toBe(false);
    expect(labels.has("Black Miser")).toBe(false);
    expect(labels.has("Snow Cap")).toBe(false);
  });

  it("enrichFabricSwatchesWithFamily stamps family onto roster SKUs", () => {
    const bare = JSON.stringify([
      { label: "Canvas White", fabric_sku: "FAB-CAN-WHI" },
      { label: "Beacon", fabric_sku: "FAB-BEA-ULT" },
    ]);
    const enriched = JSON.parse(enrichFabricSwatchesWithFamily(bare)) as Array<{
      family: string;
      fabric_sku: string;
    }>;
    expect(enriched.find((r) => r.fabric_sku === "FAB-CAN-WHI")?.family).toBe(
      "sunbrella",
    );
    expect(enriched.find((r) => r.fabric_sku === "FAB-BEA-ULT")?.family).toBe(
      "ultraleather",
    );
  });

  it("Hub roster counts match 16 sunbrella + 4 ultraleather + 6 powder + 6 dekton", () => {
    expect(ECOMMERCE_32_FINISHES.filter((f) => f.family === "sunbrella")).toHaveLength(
      16,
    );
    expect(
      ECOMMERCE_32_FINISHES.filter((f) => f.family === "ultraleather"),
    ).toHaveLength(4);
    expect(ECOMMERCE_32_FINISHES.filter((f) => f.family === "powder")).toHaveLength(6);
    expect(ECOMMERCE_32_FINISHES.filter((f) => f.family === "dekton")).toHaveLength(6);
  });
});

describe("finish-label-ssot · powder Bone/Bronze canonicalization", () => {
  it("locks Hub powder display names and drifted ban list", () => {
    expect([...HUB_CANONICAL_POWDER_DISPLAY_NAMES].sort()).toEqual(
      ["Beige", "Black", "Bone", "Bronze", "Gray", "White"].sort(),
    );
    expect(HUB_CANONICAL_POWDER_ROSTER.map((r) => r.displayName).sort()).toEqual(
      [...HUB_CANONICAL_POWDER_DISPLAY_NAMES].sort(),
    );
    expect([...DRIFTED_POWDER_DISPLAY_NAMES]).toContain("Bone Powder Coat");
    expect([...DRIFTED_POWDER_DISPLAY_NAMES]).toContain("Oil Rubbed Bronze");
  });

  it("sanitizes drifted powder labels to Bone / Bronze", () => {
    expect(powderJsonContainsDriftedNames(DRIFTED_POWDER_PAYLOAD)).toBe(true);
    const cleaned = sanitizePowderSwatchesJsonToHubCanonical(DRIFTED_POWDER_PAYLOAD);
    expect(powderJsonContainsDriftedNames(cleaned)).toBe(false);
    const rows = JSON.parse(cleaned) as Array<{
      label: string;
      powder_sku: string;
      family?: string;
    }>;
    expect(rows.find((r) => r.powder_sku === "PWD-BONE")?.label).toBe("Bone");
    expect(rows.find((r) => r.powder_sku === "PWD-OIL-RUB-BRONZE")?.label).toBe(
      "Bronze",
    );
    expect(rows.find((r) => r.powder_sku === "PWD-FANUC-GRAY")?.label).toBe("Gray");
    for (const row of rows) {
      expect(row.family).toBe("powder");
    }
    const active = JSON.parse(buildActivePowderSwatchesJson()) as Array<{
      label: string;
    }>;
    expect(active.map((r) => r.label).sort()).toEqual(
      [...HUB_CANONICAL_POWDER_DISPLAY_NAMES].sort(),
    );
  });
});

describe("finish-label-ssot · section labels + coastal note", () => {
  it("pins coastal note to the six audited families with exact audit copy", () => {
    expect(COASTAL_ALUMINUM_FRAME_NOTE).toBe(
      "Aluminum frame recommended for humid climates, or properties situated within 15 miles of the Coast.",
    );
    expect(FRAME_SECTION_LABEL).toBe("Powder-Coated Frames");
    const coastalOn = [
      "bravada club chair",
      "bravada swivel chair",
      "bravada loveseat",
      "bravada daybed",
      "bravada corner chaise",
      "cube ottoman",
    ];
    for (const key of coastalOn) {
      expect(coastalFrameNoteMetaValue(key)).toBe("1");
      expect(coastalFrameNoteTextMeta(key)).toBe(COASTAL_ALUMINUM_FRAME_NOTE);
    }
    expect(coastalFrameNoteMetaValue("bravada mini loveseat")).toBe("0");
    expect(coastalFrameNoteTextMeta("ocean club chair")).toBe("");
    expect(coastalFrameNoteMetaValue("fly table")).toBe("0");
  });

  it("maps Fabric vs Cushion vs none from A0 family keys", () => {
    expect(upholsterySectionLabelForFamilyKey("bravada club chair")).toBe("Fabric");
    expect(upholsterySectionLabelForFamilyKey("bravada mini loveseat")).toBe(
      "Cushion",
    );
    expect(upholsterySectionLabelForFamilyKey("fly table")).toBe("none");
    expect(pillowSectionLabelMeta("bravada club chair")).toBe("Pillow");
    expect(pillowSectionLabelMeta("fly table")).toBe("");
    const meta = buildFinishLabelSectionMeta("bravada club chair");
    expect(meta._ccpatio_upholstery_label).toBe("Fabric");
    expect(meta._ccpatio_pillow_label).toBe("Pillow");
    expect(meta._ccpatio_frame_section_label).toBe(FRAME_SECTION_LABEL);
    expect(meta._ccpatio_coastal_frame_note).toBe("1");
    expect(meta._ccpatio_coastal_frame_note_text).toBe(COASTAL_ALUMINUM_FRAME_NOTE);
  });

  it("surgical sync stamps fabric family, powder Bone/Bronze, and section/coastal meta", () => {
    const built = buildSurgicalWooPayload(
      {
        wooProductId: "9101",
        sku: "FIN-BRV-CLB-PARENT",
        name: "Bravada Club Chair",
        websiteFamilyKey: "bravada club chair",
        status: "publish",
        productType: "variable",
        surfaceProfile: "Cushion + Frame",
        fabricSwatchesJson: buildActiveFabricSwatchesJson(),
        powderSwatchesJson: DRIFTED_POWDER_PAYLOAD,
        dektonSwatchesJson: "[]",
        variations: [
          {
            sku: "FIN-BRV-CLB",
            regularPrice: 3200,
            weightLb: 60,
            lengthIn: 40,
            widthIn: 36,
            heightIn: 32,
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
    const fabric = JSON.parse(String(meta.get("acf_fabric_swatches_json"))) as Array<{
      family?: string;
    }>;
    expect(fabric.filter((r) => r.family === "sunbrella").length).toBe(16);
    expect(fabric.filter((r) => r.family === "ultraleather").length).toBe(4);
    const powder = JSON.parse(String(meta.get("acf_powder_swatches_json"))) as Array<{
      label: string;
    }>;
    expect(powder.some((r) => r.label === "Bone")).toBe(true);
    expect(powder.some((r) => r.label === "Bronze")).toBe(true);
    expect(powder.some((r) => r.label === "Bone Powder Coat")).toBe(false);
    expect(meta.get("_ccpatio_upholstery_label")).toBe("Fabric");
    expect(meta.get("_ccpatio_pillow_label")).toBe("Pillow");
    expect(meta.get("_ccpatio_frame_section_label")).toBe("Powder-Coated Frames");
    expect(meta.get("_ccpatio_coastal_frame_note")).toBe("1");
    expect(meta.get("_ccpatio_coastal_frame_note_text")).toBe(
      COASTAL_ALUMINUM_FRAME_NOTE,
    );
  });
});

describe("finish-label-ssot · plugin interactive fabric + ingress", () => {
  it("plugin PHP includes interactive fabric UI, powder sanitize, coastal echo, Bone/Bronze resolve", () => {
    expect(hubShippingPhpHasInteractiveFabricGuard(CCPATIO_HUB_SHIPPING_PHP)).toBe(
      true,
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_interactive_fabric_storefront_ui");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("_ccpatio_cushion_sku");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("_ccpatio_fabric_sku");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "Aluminum frame recommended for humid climates, or properties situated within 15 miles of the Coast.",
    );
  });

  it("extractWooLineSpecs captures Hub fabric color via _ccpatio_cushion_sku and _ccpatio_fabric_sku", () => {
    const orderViaCushion = {
      id: 9001,
      status: "processing",
      currency: "USD",
      prices_include_tax: false,
      date_created_gmt: "2026-12-04T12:00:00",
      date_modified_gmt: "2026-12-04T12:00:00",
      customer_id: 0,
      billing: {},
      shipping: {},
      line_items: [
        {
          id: 1,
          name: "Bravada Club Chair",
          product_id: 10,
          variation_id: 0,
          quantity: 1,
          sku: "FIN-BRV-CLB",
          meta_data: [
            { key: "_ccpatio_cushion_sku", value: "FAB-CAN-NAV" },
            { key: "_ccpatio_frame_sku", value: "PWD-BONE" },
          ],
        },
      ],
      shipping_lines: [],
      fee_lines: [],
      coupon_lines: [],
      tax_lines: [],
      meta_data: [],
    } as unknown as WooOrderWebhook;

    const viaCushion = extractWooLineSpecs(orderViaCushion);
    expect(viaCushion.issues).toEqual([]);
    expect(viaCushion.specs[0]?.finishes.fabric).toBe("FAB-CAN-NAV");
    expect(viaCushion.specs[0]?.finishes.powder_coat).toBe("PWD-BONE");

    const orderViaFabricMeta = {
      ...orderViaCushion,
      line_items: [
        {
          id: 2,
          name: "Ocean Swivel Chair",
          product_id: 11,
          variation_id: 0,
          quantity: 1,
          sku: "FIN-OCN-SWV",
          meta_data: [
            { key: "_ccpatio_fabric_sku", value: "FAB-BEA-ULT" },
            { key: "Fabric Color", value: "Beacon" },
          ],
        },
      ],
    } as unknown as WooOrderWebhook;

    const viaFabric = extractWooLineSpecs(orderViaFabricMeta);
    expect(viaFabric.issues).toEqual([]);
    expect(viaFabric.specs[0]?.finishes.fabric).toBe("FAB-BEA-ULT");
  });

  it("active Wave 1 lock keeps A4 certified and allows the finish SSOT regression", () => {
    const lock = JSON.parse(read(".cursor/phase.lock")) as {
      phase_id: string;
      allowed_files: string[];
      status: string;
    };
    expect(lock.phase_id).toBe("storefront-qa-corrective-wave1");
    expect(lock.allowed_files).toContain(
      "tests/finish-label-ssot-and-interactive-fabric-swatches.test.ts",
    );
    expect(lock.allowed_files).toContain(
      "src/server/ecommerce/ecommerce-32-finish-roster.ts",
    );
    const plan = read("BUILD_PLAN.md");
    expect(plan).toContain("finish-label-ssot-and-interactive-fabric-swatches");
    expect(plan).toMatch(/Phase A4[\s\S]*CERTIFIED/);
    expect(plan).toContain("storefront-qa-corrective-wave1");
  });
});
