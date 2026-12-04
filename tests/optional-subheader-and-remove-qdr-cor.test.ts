import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  normalizeOptionalSubheaderText,
  portalMerchandisingLockKeys,
} from "@/server/ecommerce/portal-merchandising";
import {
  computeDefaultAssignedAddons,
  isRemovedStorefrontAddon,
  resolveListingStorefrontAddons,
  serializeAddonsForWooFeed,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";

const ROOT = process.cwd();

function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

const SAMPLE_ADDONS: StorefrontAddonView[] = [
  {
    addonSku: "FIN-SQB-MIS-17X17",
    displayName: '17" × 17" Square Throw Pillow',
    description: "Accent pillow",
    priceDelta: 85,
    pricingMode: "flat",
    applicableArchetypes: ["seating", "lounger", "dining"],
    katanaVariantId: null,
    katanaMatchedSku: null,
    katanaMatchedName: null,
    imageUrl: null,
    isActive: true,
    sortOrder: 20,
    updatedAt: "2026-11-30T00:00:00.000Z",
  },
  {
    addonSku: "ADD-PRO-COV",
    displayName: "All-Weather Protective Furniture Cover",
    description: "Custom fitted cover",
    priceDelta: 195,
    pricingMode: "flat",
    applicableArchetypes: ["seating", "lounger", "dining", "table"],
    katanaVariantId: null,
    katanaMatchedSku: null,
    katanaMatchedName: null,
    imageUrl: null,
    isActive: true,
    sortOrder: 40,
    updatedAt: "2026-11-30T00:00:00.000Z",
  },
  {
    addonSku: "ADD-QDR-COR",
    displayName: "Quick-Dry Reticulated Foam Cushion Core Upgrade",
    description: "Should never serialize",
    priceDelta: 150,
    pricingMode: "flat",
    applicableArchetypes: ["seating", "lounger"],
    katanaVariantId: null,
    katanaMatchedSku: null,
    katanaMatchedName: null,
    imageUrl: null,
    isActive: true,
    sortOrder: 50,
    updatedAt: "2026-11-30T00:00:00.000Z",
  },
];

describe("optional product sub-header text", () => {
  it("normalizes blank / whitespace to null and preserves callouts", () => {
    expect(normalizeOptionalSubheaderText(undefined)).toBeNull();
    expect(normalizeOptionalSubheaderText(null)).toBeNull();
    expect(normalizeOptionalSubheaderText("")).toBeNull();
    expect(normalizeOptionalSubheaderText("   ")).toBeNull();
    expect(normalizeOptionalSubheaderText('  Back Height: 31"  ')).toBe(
      'Back Height: 31"',
    );
  });

  it("locks subheader_text on portal save so Katana/feed sync cannot clobber Mia edits", () => {
    expect(
      portalMerchandisingLockKeys({
        title: true,
        description: true,
        shortDescription: true,
        subheaderText: true,
      }),
    ).toEqual(
      expect.arrayContaining([
        "storefront_display_title",
        "marketing_description",
        "seo_description",
        "subheader_text",
      ]),
    );
  });

  it("wires schema, migration 0073, portal drawer, actions, and woo-pull-feed meta", () => {
    const schema = read("src/server/db/schema.ts");
    expect(schema).toContain("subheader_text");

    const migration = read(
      "src/server/db/migrations/0073_optional_subheader_and_remove_qdr_cor.sql",
    );
    expect(migration).toContain('ADD COLUMN IF NOT EXISTS "subheader_text" text');
    expect(migration).toContain("ADD-QDR-COR");
    expect(migration).toContain('"is_active" = false');

    const journal = read("src/server/db/migrations/meta/_journal.json");
    expect(journal).toContain("0073_optional_subheader_and_remove_qdr_cor");

    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    expect(actions).toContain("subheaderText");
    expect(actions).toContain("subheader_text");
    expect(actions).toContain("normalizeOptionalSubheaderText");

    const drawer = read(
      "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
    );
    expect(drawer).toContain("portal-drawer-subheader-text");
    expect(drawer).toContain("subheaderText");
    expect(drawer).toContain(
      "Product Subtitle / Size Line (Shown Under Title on Website)",
    );

    const feed = read("src/server/ecommerce/woo-pull-feed.ts");
    expect(feed).toContain("_ccpatio_subheader_text");
    expect(feed).toContain("subheaderText");
    expect(feed).toContain("normalizeOptionalSubheaderText");

    const plugin = read("src/server/shipping/woo-shipping-plugin-zip.ts");
    expect(plugin).toContain("_ccpatio_subheader_text");
    expect(plugin).toContain("ccpatio_hub_render_subheader_text");
    expect(plugin).toContain("woocommerce_single_product_summary");
    expect(plugin).toContain("ccpatio_hub_subheader_price_line_script");
    expect(plugin).toContain("price__changing-text");
  });

  it("serializes non-empty sub-header into feed meta shape and clears blanks", () => {
    const saved = normalizeOptionalSubheaderText('Back Height: 31"');
    const cleared = normalizeOptionalSubheaderText("");
    const payload = {
      subheaderText: saved,
      _ccpatio_subheader_text: saved ?? "",
    };
    const clearedPayload = {
      subheaderText: cleared,
      _ccpatio_subheader_text: cleared ?? "",
    };
    expect(payload._ccpatio_subheader_text).toBe('Back Height: 31"');
    expect(clearedPayload._ccpatio_subheader_text).toBe("");
    expect(JSON.stringify(payload)).toContain("_ccpatio_subheader_text");
  });
});

describe("ADD-QDR-COR retirement", () => {
  it("marks ADD-QDR-COR as removed and excludes it from defaults + resolved feed JSON", () => {
    expect(isRemovedStorefrontAddon("ADD-QDR-COR")).toBe(true);
    expect(isRemovedStorefrontAddon("add-qdr-cor")).toBe(true);
    expect(isRemovedStorefrontAddon("ADD-PRO-COV")).toBe(false);

    const defaults = computeDefaultAssignedAddons(
      {
        archetype: "sectional",
        globalSku: "FIN-BRV-COR-SOF-96X34-LS",
        productName: "Bravada Corner Sofa",
      },
      SAMPLE_ADDONS,
    );
    expect(defaults.map((a) => a.addonSku)).toEqual([
      "FIN-SQB-MIS-17X17",
      "ADD-PRO-COV",
    ]);
    expect(defaults.map((a) => a.addonSku)).not.toContain("ADD-QDR-COR");

    const resolved = resolveListingStorefrontAddons(
      [
        { addonSku: "ADD-PRO-COV", enabled: true },
        { addonSku: "ADD-QDR-COR", enabled: true },
        { addonSku: "FIN-SQB-MIS-21X21", enabled: true },
      ],
      SAMPLE_ADDONS,
    );
    const serialized = serializeAddonsForWooFeed(resolved);
    const json = JSON.stringify(serialized);
    expect(serialized.map((a) => a.addonSku)).toEqual([
      "FIN-SQB-MIS-17X17",
      "ADD-PRO-COV",
    ]);
    expect(json).not.toContain("FIN-SQB-MIS-21X21");
    expect(json).not.toContain("ADD-QDR-COR");
    expect(json).not.toContain("Quick-Dry");
  });

  it("storefront-addons + portal list path never expose ADD-QDR-COR as available", () => {
    const addonsSrc = read("src/server/ecommerce/storefront-addons.ts");
    expect(addonsSrc).toContain("REMOVED_STOREFRONT_ADDON_SKUS");
    expect(addonsSrc).toContain("isRemovedStorefrontAddon");
    expect(addonsSrc).not.toMatch(/if \(upper === "ADD-QDR-COR"\) return 0;/);

    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    expect(actions).toContain("isRemovedStorefrontAddon");
    expect(actions).toContain("has been retired and cannot be created or reactivated");

    const feed = read("src/server/ecommerce/woo-pull-feed.ts");
    expect(feed).toContain("isRemovedStorefrontAddon");
  });
});
