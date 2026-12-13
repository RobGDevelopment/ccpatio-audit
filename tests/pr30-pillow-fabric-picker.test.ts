/**
 * PR #30 — Hub-controlled conditional Throw Pillow fabric picker (plugin v1.8.12).
 */
import { describe, expect, it } from "vitest";
import {
  addonsJsonHasThrowPillow,
  buildPillowFabricConfigFromFinishAssets,
  embedPillowFabricConfigInAddonsJson,
  extractPillowFabricConfig,
  formatPillowFabricLineItemLabel,
  pillowFabricHubManagedBadge,
  stripPillowFabricConfigRows,
} from "@/server/ecommerce/pillow-fabric-config-pure";
import { filterHeadrestFabricFromAddonsJson } from "@/server/woocommerce/woo-catalog-sync";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_PLUGIN_VERSION,
  buildCcpatioHubShippingZip,
  hubShippingPhpHasV1810IronwoodServerHtml,
} from "@/server/shipping/woo-shipping-plugin-zip";
import { HUB_SHIPPING_PLUGIN_VERSION as CLIENT_PLUGIN_VERSION } from "@/server/shipping/hub-shipping-plugin-version";
import { HUB_MANAGED_PILLOW_FABRIC_BADGE } from "@/server/ecommerce/drawer-live-woo-hydrate-pure";

const SAMPLE_ADDONS = [
  {
    addonSku: "FIN-SQB-MIS-17X17",
    label: '17" × 17" Square Throw Pillow',
    priceDelta: 85,
    unitPrice: 85,
    pricingMode: "flat",
  },
  {
    addonSku: "ADD-PRO-COV",
    label: "All-Weather Protective Furniture Cover",
    priceDelta: 250,
    unitPrice: 250,
    pricingMode: "flat",
  },
];

const SAMPLE_ASSETS = [
  {
    sku: "FAB-PRE-FAW",
    display_name: "Precise Fawn",
    swatch_thumb_url: "https://cdn.example/FAB-PRE-FAW-512.jpg",
    finish_category: "fabric",
  },
  {
    sku: "FAB-CAN-WHI",
    display_name: "Canvas White",
    swatch_thumb_url: "https://cdn.example/FAB-CAN-WHI-512.jpg",
    finish_category: "fabric",
  },
  {
    sku: "FAB-BEA-ULT",
    display_name: "Beacon",
    swatch_thumb_url: "https://cdn.example/FAB-BEA-ULT-512.jpg",
    finish_category: "fabric",
  },
  {
    sku: "FAB-SNO-CAP",
    display_name: "Snowcap",
    swatch_thumb_url: "https://cdn.example/FAB-SNO-CAP-512.jpg",
    finish_category: "fabric",
  },
  {
    sku: "FAB-BLA-MOO",
    display_name: "Black Moor",
    swatch_thumb_url: "https://cdn.example/FAB-BLA-MOO-512.jpg",
    finish_category: "fabric",
  },
  {
    sku: "FAB-SAV-ULT",
    display_name: "Savanna",
    swatch_thumb_url: "https://cdn.example/FAB-SAV-ULT-512.jpg",
    finish_category: "fabric",
  },
];

describe("PR #30 pillow_fabric_config payload", () => {
  it("detects throw pillow add-ons and embeds a BC-safe sentinel row", () => {
    expect(addonsJsonHasThrowPillow(SAMPLE_ADDONS)).toBe(true);
    expect(addonsJsonHasThrowPillow([{ addonSku: "ADD-PRO-COV", label: "Cover" }])).toBe(
      false,
    );

    const cfg = buildPillowFabricConfigFromFinishAssets(SAMPLE_ASSETS);
    expect(cfg.fabrics.length).toBeGreaterThanOrEqual(6);
    expect(cfg.ultraleather_count).toBe(4);
    expect(cfg.fabrics.every((f) => f.swatch_url.startsWith("https://"))).toBe(true);

    const enriched = embedPillowFabricConfigInAddonsJson(
      JSON.stringify(SAMPLE_ADDONS),
      cfg,
    );
    const parsed = JSON.parse(enriched) as unknown[];
    expect(parsed.filter((r) => (r as { addonSku?: string }).addonSku).length).toBe(2);
    const extracted = extractPillowFabricConfig(parsed);
    expect(extracted?.fabrics.length).toBe(cfg.fabrics.length);
    expect(extracted?.enabled).toBe(true);

    // v1.8.10 BC: rows without addonSku are skipped by the PHP reader.
    const addonOnly = stripPillowFabricConfigRows(parsed);
    expect(addonOnly).toHaveLength(2);
    expect(addonOnly.every((r) => (r as { addonSku?: string }).addonSku)).toBe(true);
  });

  it("preserves sentinel through headrest filter and formats line-item labels", () => {
    const cfg = buildPillowFabricConfigFromFinishAssets(SAMPLE_ASSETS);
    const withHeadrest = [
      ...SAMPLE_ADDONS,
      { addonSku: "ADDON-HEADREST-FABRIC", label: "Headrest Fabric", priceDelta: 0 },
      { pillow_fabric_config: cfg },
    ];
    const filtered = filterHeadrestFabricFromAddonsJson(JSON.stringify(withHeadrest));
    const parsed = JSON.parse(filtered) as unknown[];
    expect(parsed.some((r) => (r as { addonSku?: string }).addonSku === "ADDON-HEADREST-FABRIC")).toBe(
      false,
    );
    expect(extractPillowFabricConfig(parsed)?.fabrics.length).toBe(cfg.fabrics.length);

    expect(
      formatPillowFabricLineItemLabel({
        mode: "match",
        cushionFabricLabel: "Precise Fawn",
      }),
    ).toBe("Match Cushion Fabric (Precise Fawn)");
    expect(
      formatPillowFabricLineItemLabel({
        mode: "accent",
        tier: "Sunbrella",
        fabricLabel: "Precise Fawn",
      }),
    ).toBe("Sunbrella — Precise Fawn");
    expect(
      pillowFabricHubManagedBadge({ hasThrowPillow: true, hasPillowFabricConfig: true }),
    ).toBe("Hub Managed · Conditional Additional Pillow Fabric Swatches");
  });

  it("does not embed config when no throw pillows are present (BC)", () => {
    const cfg = buildPillowFabricConfigFromFinishAssets(SAMPLE_ASSETS);
    const json = embedPillowFabricConfigInAddonsJson(
      JSON.stringify([{ addonSku: "ADD-PRO-COV", label: "Cover", priceDelta: 250 }]),
      cfg,
    );
    expect(extractPillowFabricConfig(json)).toBeNull();
    expect(JSON.parse(json)).toHaveLength(1);
  });
});

describe("PR #30 plugin v1.8.12 contracts", () => {
  it("ships monotonic 1.8.12 with pillow fabric PHP + POSIX zip paths", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe("1.8.13");
    expect(CLIENT_PLUGIN_VERSION).toBe(HUB_SHIPPING_PLUGIN_VERSION);
    expect(HUB_SHIPPING_PLUGIN_BUILD).toBe("airgap-a2-legacy-w3d");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Version: 1.8.13");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "define( 'CCPATIO_HUB_SHIPPING_VERSION', '1.8.13' )",
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_read_pillow_fabric_config");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_validate_pillow_fabric");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Additional Pillow Fabric");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Additional Throw Pillows");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Match Cushion Fabric (Included)");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Choose Accent Fabric");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("_ccpatio_pillow_fabric_mode");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("data-throw-pillow");
    expect(CCPATIO_HUB_SHIPPING_README).toContain("Stable tag: 1.8.13");
    expect(hubShippingPhpHasV1810IronwoodServerHtml()).toBe(true);

    const zip = buildCcpatioHubShippingZip();
    // Local file headers store entry names as UTF-8 after the fixed 30-byte header.
    const names: string[] = [];
    let offset = 0;
    while (offset + 30 < zip.length) {
      const sig = zip.readUInt32LE(offset);
      if (sig !== 0x04034b50) break;
      const nameLen = zip.readUInt16LE(offset + 26);
      const extraLen = zip.readUInt16LE(offset + 28);
      const compSize = zip.readUInt32LE(offset + 18);
      const name = zip.subarray(offset + 30, offset + 30 + nameLen).toString("utf8");
      names.push(name);
      offset += 30 + nameLen + extraLen + compSize;
    }
    expect(names.length).toBeGreaterThan(0);
    expect(names.every((n) => n.includes("/") && !n.includes("\\"))).toBe(true);
    expect(names.some((n) => n === "ccpatio-hub-shipping/ccpatio-hub-shipping.php")).toBe(
      true,
    );
  });
});
