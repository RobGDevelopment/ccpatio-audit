import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  attachPriceConflictBanner,
  computeWooHubRowDiffs,
  planWooHubFieldApplies,
  type HubRowSnapshot,
  type WooProductSnapshot,
} from "@/server/ecommerce/woo-row-discrepancy";
import {
  resolveListingStorefrontAddons,
  serializeAddonsForWooFeed,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";
import type { HubSkuRosterEntry } from "@/server/ecommerce/measurement-aware-sku-normalizer";

const ROOT = process.cwd();

function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

const hubSofa: HubRowSnapshot = {
  id: "listing-1",
  globalSku: "FIN-BRV-ARM-SOF-72X34",
  wooSku: "FIN-BRV-ARM-SOF-72X34",
  productName: "Bravada Sofa 72×34",
  storefrontDisplayTitle: "Bravada Sofa 72×34",
  marketingDescription: "Hub long copy",
  seoDescription: "Hub short",
  slug: "bravada-sofa-72x34",
  aluminumMsrp: 4290,
  imageUrl: "https://cdn.example/hub.jpg",
  model3dGlbUrl: null,
  model3dUsdzUrl: null,
  operatorLockedFields: [],
};

const wooSofa: WooProductSnapshot = {
  wooProductId: 99,
  sku: "FIN-BRV-ARM-SOF-72X34",
  name: "Bravada Sofa (Yardi title)",
  slug: "bravada-sofa-72",
  regularPrice: 3864,
  description: "Woo long copy",
  shortDescription: "Woo short",
  imageUrl: "https://cdn.example/woo.jpg",
  glbUrl: "https://cdn.example/sofa.glb",
  usdzUrl: null,
};

describe("catalog-row-woo-diff-and-addon-editor", () => {
  describe("Hub vs Woo discrepancy defaults", () => {
    it("defaults Keep Hub on aluminum_msrp and marks SSOT protected", () => {
      const diff = computeWooHubRowDiffs({ hub: hubSofa, woo: wooSofa });
      const price = diff.fields.find((f) => f.field === "aluminum_msrp");
      expect(price?.differs).toBe(true);
      expect(price?.defaultChoice).toBe("keep_hub");
      expect(price?.ssotProtected).toBe(true);
      expect(price?.acceptAllowed).toBe(true);
      expect(price?.hubValue).toBe(4290);
      expect(price?.wooValue).toBe(3864);
    });

    it("allows Accept Woo on non-SSOT title / media when values differ", () => {
      const diff = computeWooHubRowDiffs({ hub: hubSofa, woo: wooSofa });
      const title = diff.fields.find((f) => f.field === "storefront_display_title");
      const glb = diff.fields.find((f) => f.field === "model_3d_glb_url");
      expect(title?.differs).toBe(true);
      expect(title?.defaultChoice).toBe("keep_hub");
      expect(title?.acceptAllowed).toBe(true);
      expect(glb?.differs).toBe(true);
      expect(glb?.acceptAllowed).toBe(true);
    });

    it("planWooHubFieldApplies never writes price unless Accept Woo chosen", () => {
      const diff = computeWooHubRowDiffs({ hub: hubSofa, woo: wooSofa });
      const keepAll = planWooHubFieldApplies({
        fields: diff.fields,
        choices: {},
      });
      expect(keepAll.find((p) => p.field === "aluminum_msrp")).toBeUndefined();

      const acceptPrice = planWooHubFieldApplies({
        fields: diff.fields,
        choices: { aluminum_msrp: "accept_woo", model_3d_glb_url: "accept_woo" },
      });
      expect(acceptPrice.map((p) => p.field).sort()).toEqual([
        "aluminum_msrp",
        "model_3d_glb_url",
      ]);
    });

    it("attachPriceConflictBanner flags FIN-BRV-ARM-SOF-72X34 Hub vs Woo price", () => {
      const diff = computeWooHubRowDiffs({ hub: hubSofa, woo: wooSofa });
      const roster: HubSkuRosterEntry[] = [
        {
          globalSku: "FIN-BRV-ARM-SOF-72X34",
          aluminumMsrp: 4290,
          productName: "Bravada Sofa 72×34",
          wooSku: "FIN-BRV-ARM-SOF-72X34",
        },
      ];
      const withBanner = attachPriceConflictBanner(diff, roster);
      expect(withBanner.priceConflict).toBe(true);
      expect(withBanner.priceConflictReason).toBeTruthy();
    });
  });

  describe("add-on image / 3D through resolve + serialize", () => {
    it("copies imageUrl and 3D URLs into _ccpatio_addons_json payload shape", () => {
      const catalog: StorefrontAddonView[] = [
        {
          addonSku: "ADD-PRO-COV",
          displayName: "Weather-Proof Covers",
          description: "Cover",
          priceDelta: 250,
          pricingMode: "flat",
          applicableArchetypes: ["seating"],
          katanaVariantId: null,
          katanaMatchedSku: null,
          katanaMatchedName: null,
          imageUrl: "https://cdn.example/cover.jpg",
          model3dGlbUrl: "https://cdn.example/cover.glb",
          model3dUsdzUrl: "https://cdn.example/cover.usdz",
          isActive: true,
          sortOrder: 10,
          updatedAt: new Date().toISOString(),
        },
      ];
      const resolved = resolveListingStorefrontAddons(
        [{ addonSku: "ADD-PRO-COV", enabled: true }],
        catalog,
        { globalSku: "FIN-BRV-ARM-SOF-72X34" },
      );
      expect(resolved[0]?.imageUrl).toBe("https://cdn.example/cover.jpg");
      expect(resolved[0]?.model3dGlbUrl).toBe("https://cdn.example/cover.glb");
      const feed = serializeAddonsForWooFeed(resolved);
      expect(feed[0]?.imageUrl).toBe("https://cdn.example/cover.jpg");
      expect(feed[0]?.model3dUsdzUrl).toBe("https://cdn.example/cover.usdz");
    });
  });

  describe("wiring · migration + UI + actions", () => {
    it("0076 additive migration adds addon 3D columns", () => {
      const sql = read(
        "src/server/db/migrations/0076_storefront_addon_3d_urls.sql",
      );
      expect(sql).toContain("model_3d_glb_url");
      expect(sql).toContain("model_3d_usdz_url");
      expect(sql).toContain("ADD COLUMN IF NOT EXISTS");
      expect(sql).not.toMatch(/DROP\s+TABLE/i);
      expect(sql).not.toMatch(/drizzle-kit\s+push/i);
    });

    it("schema + discrepancy module + portal actions exist", () => {
      expect(
        existsSync(join(ROOT, "src/server/ecommerce/woo-row-discrepancy.ts")),
      ).toBe(true);
      const schema = read("src/server/db/schema.ts");
      expect(schema).toContain('model_3d_glb_url: text("model_3d_glb_url")');
      const actions = read(
        "src/app/embed/admin/master-catalog/ecommerce/actions.ts",
      );
      expect(actions).toContain("previewWooHubRowDiscrepancyAction");
      expect(actions).toContain("resolveAndSyncHubWooRowAction");
      expect(actions).toContain("updateStorefrontAddonAction");
      expect(actions).toContain("pushSkuToWoo");
    });

    it("Phase1 UI exposes Sync This Item + addon image/3D edit fields", () => {
      const views = read(
        "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
      );
      expect(views).toContain("HubWooRowSyncControls");
      expect(views).toContain("sync-this-item-");
      expect(views).toContain("Use Hub");
      expect(views).toContain("Use Woo");
      expect(views).toContain("keep_hub");
      expect(views).toContain("accept_woo");
      expect(views).toContain("phase1-addon-edit-image-");
      expect(views).toContain("phase1-addon-edit-glb-");
      expect(views).toContain("phase1-addon-edit-usdz-");
      expect(views).toContain("updateStorefrontAddonAction");

      const portal = read(
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      );
      expect(portal).toContain("HubWooRowSyncControls");
    });

    it("saveStorefrontAddonAction persists image + 3D URLs with audit", () => {
      const actions = read("src/app/embed/admin/master-catalog/actions.ts");
      expect(actions).toContain("model3dGlbUrl");
      expect(actions).toContain("model_3d_glb_url");
      expect(actions).toContain("image_url: resolvedImageUrl");
      expect(actions).toContain("model_3d_usdz_url");
    });

    it("pull-feed + audit restore include addon media fields", () => {
      const feed = read("src/server/ecommerce/woo-pull-feed.ts");
      expect(feed).toContain("model3dGlbUrl");
      expect(feed).toContain("model3dUsdzUrl");
      const audit = read("src/server/ecommerce/portal-audit-log.ts");
      expect(audit).toContain("woo_discrepancy_resolved");
      expect(audit).toContain("model_3d_glb_url");
      expect(audit).toContain("image_url");
      expect(audit).toContain("pricing_mode");
    });
  });
});
