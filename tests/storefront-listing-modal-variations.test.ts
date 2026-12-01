import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { sanitizePortalActionError } from "@/server/ecommerce/portal-action-errors";
import {
  appendVariation,
  createDraftVariation,
  isSingleOnlyDraft,
  normalizeMintVariationKind,
  previewMintSkuPure,
  removeVariation,
  resetVariationsToSingle,
  toMintVariations,
} from "@/server/ecommerce/storefront-product-mint-pure";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("storefront mint variation draft helpers", () => {
  it("normalizes legacy simple → single", () => {
    expect(normalizeMintVariationKind("simple")).toBe("single");
    expect(normalizeMintVariationKind("size")).toBe("size");
    expect(normalizeMintVariationKind("arm")).toBe("arm");
    expect(normalizeMintVariationKind("handed")).toBe("handed");
  });

  it("Single mode resets and never leaves an empty draft", () => {
    const single = resetVariationsToSingle("seating");
    expect(single).toHaveLength(1);
    expect(isSingleOnlyDraft(single)).toBe(true);
    expect(single[0]!.kind).toBe("single");

    const emptied = removeVariation(single, single[0]!.id, "table");
    expect(emptied).toHaveLength(1);
    expect(emptied[0]!.kind).toBe("single");
    expect(emptied[0]!.furnitureTypeCode).toBe("TBL");
  });

  it("removes Size / Arm / Left-Right rows without stale leftover state", () => {
    let rows = resetVariationsToSingle("sectional");
    rows = [
      { ...rows[0]!, kind: "size" },
      createDraftVariation("arm", "sectional", { armStyle: "with_arms" }),
      createDraftVariation("handed", "sectional", { facing: "RS" }),
    ];
    expect(rows).toHaveLength(3);

    const armId = rows[1]!.id;
    rows = removeVariation(rows, armId, "sectional");
    expect(rows).toHaveLength(2);
    expect(rows.some((r) => r.id === armId)).toBe(false);
    expect(rows.map((r) => normalizeMintVariationKind(r.kind))).toEqual([
      "size",
      "handed",
    ]);

    rows = appendVariation(rows, "size", "sectional");
    expect(rows).toHaveLength(3);
    expect(normalizeMintVariationKind(rows[2]!.kind)).toBe("size");
  });

  it("toMintVariations strips draft ids and normalizes kind", () => {
    const draft = [
      createDraftVariation("single", "seating"),
      createDraftVariation("arm", "seating", { armStyle: "armless" }),
    ];
    const payload = toMintVariations(draft);
    expect(payload).toHaveLength(2);
    expect(payload.every((v) => !("id" in v))).toBe(true);
    expect(payload[0]!.kind).toBe("single");
    expect(payload[1]!.kind).toBe("arm");
    expect(payload[1]!.armStyle).toBe("armless");
  });

  it("previewMintSkuPure stays deterministic for handed rows", () => {
    const ls = previewMintSkuPure({
      collectionCode: "BRV",
      furnitureTypeCode: "SOF",
      lengthIn: 96,
      depthIn: 34,
      facing: "LS",
      collectionLabel: "Bravada",
      furnitureTypeLabel: "Sofa",
    });
    const rs = previewMintSkuPure({
      collectionCode: "BRV",
      furnitureTypeCode: "SOF",
      lengthIn: 96,
      depthIn: 34,
      facing: "RS",
      collectionLabel: "Bravada",
      furnitureTypeLabel: "Sofa",
    });
    expect(ls).toMatch(/-LS$/);
    expect(rs).toMatch(/-RS$/);
    expect(ls).not.toBe(rs);
  });
});

describe("modal + mint source contracts", () => {
  it("NewStorefrontProductModal exposes Single/Size/Arm/Left-Right + remove controls", () => {
    const modal = read(
      "src/app/embed/admin/master-catalog/ecommerce/NewStorefrontProductModal.tsx",
    );
    expect(modal).toContain('data-testid="mint-add-single"');
    expect(modal).toContain('data-testid="mint-add-size"');
    expect(modal).toContain('data-testid="mint-add-arm"');
    expect(modal).toContain('data-testid="mint-add-handed"');
    expect(modal).toContain("mint-remove-variation-");
    expect(modal).toContain("removeVariation");
    expect(modal).toContain("resetVariationsToSingle");
    expect(modal).not.toContain('data-testid="mint-add-simple"');
  });

  it("mint writes variation_kind + orientation_mode and sanitizes Failed query", () => {
    const mint = read("src/server/ecommerce/storefront-product-mint.ts");
    expect(mint).toContain("variation_kind:");
    expect(mint).toContain("orientation_mode:");
    expect(mint).toContain("sanitizePortalActionError");
    expect(mint).toContain("armStyleLabel");

    const schema = read("src/server/db/schema.ts");
    expect(schema).toContain('variation_kind: text("variation_kind")');
    expect(schema).toContain('orientation_mode: text("orientation_mode")');

    const migration = read(
      "src/server/db/migrations/0075_storefront_listing_variation_meta.sql",
    );
    expect(migration).toContain('ADD COLUMN IF NOT EXISTS "orientation_mode"');
    expect(migration).toContain('ADD COLUMN IF NOT EXISTS "variation_kind"');
    expect(migration).toContain("ecommerce_listings");
  });

  it("sanitizePortalActionError maps listing Failed query dumps", () => {
    expect(
      sanitizePortalActionError(
        'Failed query: insert into "ecommerce_listings" ("global_sku") values ($1) params: FIN-X',
      ),
    ).toMatch(/Could not mint storefront listing/i);
    expect(
      sanitizePortalActionError(
        'Failed query: insert into "storefront_listings" ("id") values ($1)',
      ),
    ).toMatch(/Could not mint storefront listing/i);
  });
});

/**
 * .GLB photorealistic viewer — manual test flow (documented for operators / QA)
 *
 * Route: `/viewer/3d/[sku]`  (e.g. `/viewer/3d/FIN-BRV-SOF-96X34`)
 * API:   `/api/viewer/3d/[sku]`
 *
 * Steps:
 * 1. Open Master Catalog → product drawer → 3D / Gallery studio.
 * 2. Upload a test `.glb` (and optional `.usdz`) against the Hub listing; confirm
 *    `ecommerce_listings.model_3d_glb_url` is set.
 * 3. Visit `/viewer/3d/{SKU}` (or `?embed=1` for iframe).
 * 4. Verify studio HDRI environment (`Environment preset="park"`),
 *    `ACESFilmicToneMapping`, ground `ContactShadows`, and the four material slots:
 *      - Frame Powder Coat
 *      - Cushion Fabric
 *      - Tabletop Stone (Dekton)
 *      - Accent / Welt
 * 5. Optional swatch query params: `?frame=…&fabric=…&dekton=…&accent=…`
 */
describe("3D .GLB viewer test flow documentation", () => {
  it("ships /viewer/3d/[sku] with ACESFilmic, HDRI, ContactShadows, and 4 material slots", () => {
    const page = read("src/app/viewer/3d/[sku]/page.tsx");
    expect(page).toContain("PhotorealisticProductViewerLazy");
    expect(page).toContain("Studio HDRI · ACESFilmic");
    expect(page).toContain("HUB_MATERIAL_SLOT_DEFS");

    const viewer = read("src/components/viewer/PhotorealisticProductViewer.tsx");
    expect(viewer).toContain("ACESFilmicToneMapping");
    expect(viewer).toContain("ContactShadows");
    expect(viewer).toContain('Environment preset="park"');

    const slots = read("src/server/ecommerce/woo-3d-asset-pipeline.ts");
    expect(slots).toContain("Frame Powder Coat");
    expect(slots).toContain("Cushion Fabric");
    expect(slots).toContain("Tabletop Stone (Dekton)");
    expect(slots).toContain("Accent / Welt");

    expect(fs.existsSync(path.join(ROOT, "src/app/api/viewer/3d/[sku]/route.ts"))).toBe(
      true,
    );
  });
});

describe("Phase G2 drawer + batch GLB ergonomics", () => {
  it("PortalProductDrawer has summary strip, collapsible sections, and sticky save", () => {
    const drawer = read(
      "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
    );
    expect(drawer).toContain('data-testid="portal-drawer-summary-strip"');
    expect(drawer).toContain('data-testid="portal-drawer-summary-dims"');
    expect(drawer).toContain('data-testid="portal-drawer-summary-3d"');
    expect(drawer).toContain('data-testid="portal-drawer-summary-approval"');
    expect(drawer).toContain("CollapsibleDrawerSection");
    expect(drawer).toContain("Customer Description");
    expect(drawer).toContain("Sub-Builder / Add-On Checkboxes");
    expect(drawer).toContain("Freight Packaging");
    expect(drawer).toContain("3D & Gallery Studio");
    expect(drawer).toContain('data-testid="portal-drawer-save"');
    expect(drawer).toContain("sticky bottom-0");
  });

  it("Model3dCell exposes one-click Attach / Upload .GLB with SKU pre-fill", () => {
    const views = read(
      "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
    );
    expect(views).toContain("Attach / Upload .GLB");
    expect(views).toContain("model-3d-attach-glb-");
    expect(views).toContain("uploadEmbedAsset");
    expect(views).toContain("kind: \"product_3d\"");
    expect(views).toContain("slot: \"glb\"");
    expect(views).toContain("sku,");
  });

  it("BatchGlbMatcher reuses woo-sku-matcher + glb-mesh-inspect and gates on capability", () => {
    const media = read(
      "src/app/embed/admin/master-catalog/ecommerce/Product3dMediaDrawer.tsx",
    );
    expect(media).toContain("BatchGlbMatcher");
    expect(media).toContain("matchGlbFilenameToCatalog");
    expect(media).toContain("previewGlbMeshBytes");
    expect(media).toContain("skuHintFromGlbFilename");
    expect(media).toContain("pickBestWooMatch");
    expect(media).toContain("inspectGlbBytes");
    expect(media).toContain("validateMeshScaleAgainstDisplayDims");
    expect(media).toContain("batch_glb_auto_match");
    expect(media).toContain("capabilityEnabled");
    expect(media).toContain("product-3d-drawer-retired-banner");
    expect(media).toContain('data-testid="batch-glb-matcher"');

    const intake = read(
      "src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx",
    );
    expect(intake).toContain("BatchGlbMatcher");
    expect(intake).toContain("batchGlbAutoMatchEnabled");
    expect(intake).toContain("catalogRowsFromNeedsMedia");
  });

  it("commit-upload returns meshPreview and refuses reject-scale overwrite without forceConfirm", () => {
    const route = read("src/app/api/assets/commit-upload/route.ts");
    expect(route).toContain("meshPreview");
    expect(route).toContain("forceConfirm");
    expect(route).toContain("validateMeshScaleAgainstDisplayDims");
    expect(route).toContain("Prior .glb/.usdz URLs kept");
  });
});

describe("Phase G2 batch GLB pure helpers", () => {
  it("skuHintFromGlbFilename + matchGlbFilenameToCatalog score exact FIN SKUs", async () => {
    const {
      skuHintFromGlbFilename,
      matchGlbFilenameToCatalog,
    } = await import(
      "@/app/embed/admin/master-catalog/ecommerce/Product3dMediaDrawer"
    );
    expect(skuHintFromGlbFilename("FIN-BRV-SOF-96X34.glb")).toBe("FIN-BRV-SOF-96X34");
    expect(skuHintFromGlbFilename("path/to/fin-brv-sof-96x34_PARENT.GLB")).toBe(
      "FIN-BRV-SOF-96X34",
    );
    const preview = matchGlbFilenameToCatalog("FIN-BRV-SOF-96X34.glb", [
      {
        globalSku: "FIN-BRV-SOF-96X34",
        wooSku: "FIN-BRV-SOF-96X34",
        productName: "Bravada Sofa 96",
      },
      {
        globalSku: "FIN-OTHER-CHF-36",
        wooSku: "FIN-OTHER-CHF-36",
        productName: "Other Chair",
      },
    ]);
    expect(preview.autoFill).toBe(true);
    expect(preview.suggestedSku).toBe("FIN-BRV-SOF-96X34");
    expect(preview.match.confidence).toBeGreaterThanOrEqual(0.92);
  });
});
