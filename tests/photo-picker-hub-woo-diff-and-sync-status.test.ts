import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  collectPhotoCandidates,
  isImageDiffField,
  joinGallerySummary,
  LINE_ITEM_PHOTO_ACTIONS,
  looksLikeImageUrl,
  splitGallerySummary,
} from "@/lib/photo-picker-candidates";
import {
  fieldSyncPresentation,
  liveEcommerceSyncPresentation,
} from "@/lib/ecommerce-sync-status";
import {
  computeWooHubRowDiffs,
  type HubRowSnapshot,
  type WooProductSnapshot,
} from "@/server/ecommerce/woo-row-discrepancy";

const ROOT = process.cwd();

function read(rel: string): string {
  return fs.readFileSync(path.resolve(ROOT, rel), "utf8");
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
  galleryImageUrls: ["https://cdn.example/hub-g1.jpg"],
  model3dPosterUrl: "https://cdn.example/hub-poster.jpg",
  model3dGlbUrl: null,
  model3dUsdzUrl: null,
  isWebVisible: true,
  syncToWoo: true,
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
  galleryImageUrls: ["https://cdn.example/woo-g1.jpg"],
  stockStatus: "instock",
  categoriesSummary: "Seating",
  attributesSummary: "Size: 72x34",
  glbUrl: "https://cdn.example/sofa.glb",
  usdzUrl: null,
};

describe("photo-picker-hub-woo-diff-and-sync-status", () => {
  describe("multi-source photo candidates", () => {
    it("collects Woo, Hub, Katana, CAD, and Drizzle candidates with source tags", () => {
      const candidates = collectPhotoCandidates({
        wooPrimaryUrl: "https://cdn.example/woo.jpg",
        wooGalleryUrls: ["https://cdn.example/woo-g1.jpg"],
        hubImageUrl: "https://cdn.example/hub.jpg",
        posterUrl: "https://cdn.example/poster.jpg",
        galleryUrls: ["https://cdn.example/hub-g1.jpg"],
        cadRenderUrls: ["https://cdn.example/cad-render.png"],
        katanaImageUrl: "https://cdn.example/katana.jpg",
        drizzleUrls: ["https://cdn.example/drizzle.jpg"],
      });
      const sources = new Set(candidates.map((c) => c.source));
      expect(sources.has("woo")).toBe(true);
      expect(sources.has("hub")).toBe(true);
      expect(sources.has("cad")).toBe(true);
      expect(sources.has("katana")).toBe(true);
      expect(sources.has("drizzle")).toBe(true);
      expect(candidates.every((c) => looksLikeImageUrl(c.url))).toBe(true);
      // Dedupes identical URLs across sources
      const duped = collectPhotoCandidates({
        hubImageUrl: "https://cdn.example/same.jpg",
        wooPrimaryUrl: "https://cdn.example/same.jpg",
        drizzleUrls: ["https://cdn.example/same.jpg"],
      });
      expect(duped).toHaveLength(1);
      expect(duped[0]?.source).toBe("woo");
    });

    it("exposes all line-item photo actions", () => {
      expect(LINE_ITEM_PHOTO_ACTIONS.map((a) => a.id)).toEqual([
        "select_existing",
        "upload_new",
        "tune_crop",
        "set_main",
        "remove_clear",
      ]);
    });

    it("LineItemPhotoPicker + actions + ECC +Photo wiring exist", () => {
      const picker = read(
        "src/app/embed/admin/master-catalog/ecommerce/LineItemPhotoPicker.tsx",
      );
      expect(picker).toContain("line-item-photo-picker-");
      expect(picker).toContain("photo-action-select-existing-");
      expect(picker).toContain("photo-action-upload-new-");
      expect(picker).toContain("photo-action-tune-crop-");
      expect(picker).toContain("photo-action-set-main-");
      expect(picker).toContain("photo-action-remove-clear-");
      expect(picker).toContain("discoverProductPhotoCandidatesAction");
      expect(picker).toContain("setProductPrimaryImageAction");
      expect(picker).toContain("clearProductPrimaryImageAction");

      const portal = read(
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      );
      expect(portal).toContain("LineItemPhotoPicker");
      expect(portal).toContain("setPhotoPickerSku");
      expect(portal).toContain("product-thumb-add-");
      expect(portal).toContain("+ Photo");

      const drawer = read(
        "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
      );
      expect(drawer).toContain("LineItemPhotoPicker");
      expect(drawer).toContain("portal-drawer-photo-picker");
    });
  });

  describe("upload / existing-image load reliability", () => {
    it("classifies load errors separately from upload network errors", () => {
      const panel = read(
        "src/app/embed/admin/master-catalog/ecommerce/StagedMediaReplacePanel.tsx",
      );
      expect(panel).toContain('phase: "load" | "upload" | "bake"');
      expect(panel).toContain("Could not load the existing image for preview");
      expect(panel).toContain("fetchUrlAsFileViaProxy");
      expect(panel).toContain("/api/assets/fetch-remote-image");
      expect(panel).toContain('classifyStageError(');
      expect(panel).toContain('"load"');
      // False upload network wording must not be used for load phase.
      const loadBranch = panel.slice(
        panel.indexOf('if (phase === "load")'),
        panel.indexOf('if (phase === "bake")'),
      );
      expect(loadBranch).not.toContain("Network error during upload");
    });

    it("fetch-remote-image route authenticates and returns base64", () => {
      const route = read("src/app/api/assets/fetch-remote-image/route.ts");
      expect(route).toContain("authenticateAssetStudioRequest");
      expect(route).toContain("base64");
      expect(route).toContain("MAX_BYTES");
    });

    it("poster commit also writes finished_goods_catalog.image_url", () => {
      const route = read("src/app/api/assets/commit-upload/route.ts");
      expect(route).toContain("finished_goods_catalog");
      expect(route).toContain('target.slot === "poster"');
      expect(route).toContain("image_url: publicUrl");
      expect(route).toContain("catalog_image_url");
    });
  });

  describe("Hub vs Woo full plain-view diff", () => {
    it("diffs primary image, gallery, sku, stock, category/attrs with Hub-only as differs", () => {
      const diff = computeWooHubRowDiffs({ hub: hubSofa, woo: wooSofa });
      const image = diff.fields.find((f) => f.field === "image_url");
      const gallery = diff.fields.find((f) => f.field === "gallery_images");
      const sku = diff.fields.find((f) => f.field === "sku");
      const stock = diff.fields.find((f) => f.field === "stock_status");
      const cats = diff.fields.find((f) => f.field === "category_attributes");
      expect(image?.differs).toBe(true);
      expect(image?.hubValue).toBe("https://cdn.example/hub.jpg");
      expect(gallery?.differs).toBe(true);
      expect(sku?.acceptAllowed).toBe(false);
      // Hub web_visible ↔ Woo instock are equivalent sellability — not a false Out-of-Sync.
      expect(stock?.hubValue).toBe("web_visible");
      expect(stock?.wooValue).toBe("instock");
      expect(stock?.differs).toBe(false);
      expect(cats?.label).toBe("Category / Attributes");

      // Hub image present, Woo missing → still differs (not false Match / N/A)
      const hubOnly = computeWooHubRowDiffs({
        hub: hubSofa,
        woo: { ...wooSofa, imageUrl: null, galleryImageUrls: [] },
      });
      expect(hubOnly.fields.find((f) => f.field === "image_url")?.differs).toBe(
        true,
      );
    });

    it("gallery summary helpers round-trip", () => {
      const joined = joinGallerySummary([
        "https://cdn.example/a.jpg",
        "https://cdn.example/b.jpg",
      ]);
      expect(splitGallerySummary(joined)).toEqual([
        "https://cdn.example/a.jpg",
        "https://cdn.example/b.jpg",
      ]);
      expect(isImageDiffField("image_url")).toBe(true);
      expect(isImageDiffField("gallery_images")).toBe(true);
      expect(isImageDiffField("slug")).toBe(false);
    });

    it("Phase1 modal renders Hub/Woo image thumbs + bulk Use Hub/Use Woo", () => {
      const views = read(
        "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
      );
      expect(views).toContain("DiffImageSide");
      expect(views).toContain("hub-woo-${side}-thumbs-");
      expect(views).toContain("hub-woo-use-hub-all-");
      expect(views).toContain("hub-woo-use-woo-all-");
      expect(views).toContain("Use Hub");
      expect(views).toContain("Use Woo");
      // Thumb path — never false N/A when a Hub/Woo image URL exists
      expect(views).toContain("looksLikeImageUrl");
      expect(views).toContain("splitGallerySummary");
      expect(views).toContain("hub-woo-${side}-img-");
    });
  });

  describe("green / red live e-com sync status", () => {
    it("maps synced → green Live/Synced and dirty/never/error → red", () => {
      expect(liveEcommerceSyncPresentation("synced").tone).toBe("green");
      expect(liveEcommerceSyncPresentation("synced").label).toBe("Live / Synced");
      expect(liveEcommerceSyncPresentation("synced").state).toBe("live_synced");

      expect(liveEcommerceSyncPresentation("dirty").tone).toBe("red");
      expect(liveEcommerceSyncPresentation("dirty").label).toBe("Out of Sync");
      expect(liveEcommerceSyncPresentation("never").tone).toBe("red");
      expect(liveEcommerceSyncPresentation("never").label).toBe("Not Live");
      expect(liveEcommerceSyncPresentation("error").tone).toBe("red");

      expect(fieldSyncPresentation(true).tone).toBe("red");
      expect(fieldSyncPresentation(false).tone).toBe("green");
    });

    it("surfaces sync badges on catalog rows and Hub vs Woo controls", () => {
      const portal = read(
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      );
      expect(portal).toContain("product-ecom-sync-");
      expect(portal).toContain("liveEcommerceSyncPresentation");
      expect(portal).toContain("wooSyncStatus={row.wooSyncStatus}");

      const views = read(
        "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
      );
      expect(views).toContain("ecom-sync-status-");
      expect(views).toContain("hub-woo-field-sync-");
      expect(views).toContain("data-sync-state");
      expect(views).toContain("Live / Synced");
      expect(views).toContain("Out of Sync");
    });
  });

  describe("guardrails", () => {
    it("phase docs preserve FIN-BRV floors and forbid ledger flips / schema push", () => {
      const plan = read("docs/cad_3d_bom_build_plan.md");
      expect(plan).toContain("photo-picker-hub-woo-diff-and-sync-status");
      expect(plan).toContain("FIN-BRV-ARM-SOF-72X34");
      expect(plan).toMatch(/\$2,?880/);
      expect(plan).toMatch(/\$3,?875/);
      expect(plan).toMatch(/DOWNSTREAM_MUTATIONS/);
      expect(plan).toMatch(/drizzle-kit push/);

      const lock = read(".cursor/phase.lock");
      // Active phase may rotate; always forbid silent ledger/mode flips in lock intent.
      expect(lock).toMatch(/No schema\/ledger\/mode flips|never flip DOWNSTREAM_MUTATIONS/i);
      expect(lock).not.toMatch(/"DOWNSTREAM_MUTATIONS"\s*:\s*"live"/);
    });
  });
});
