import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  detectTestOrderMarkers,
  readWooTestOrderGate,
} from "@/server/woocommerce/test-order-markers";
import {
  HUB_SSOT_ALUMINUM_FLOOR,
  HUB_SSOT_CANARY_SKU,
  HUB_SSOT_STEEL_FLOOR,
} from "@/server/ecommerce/hub-connection-test-order-check";
import { PRODUCT_WORKFLOW_LABEL } from "@/server/ecommerce/portal-build-specs";
import { planPresignedUpload } from "@/server/assets/presign-policy";

function read(rel: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
}

function wooOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: 4242,
    number: "4242",
    status: "processing",
    currency: "USD",
    total: "10.00",
    customer_note: "",
    billing: { first_name: "Ada", last_name: "Lovelace", email: "ada@example.com" },
    shipping: {},
    line_items: [{ id: 1, name: "Item", sku: HUB_SSOT_CANARY_SKU, quantity: 1, meta_data: [] }],
    meta_data: [],
    ...overrides,
  };
}

describe("h1-h10-ux-and-intake-hardening", () => {
  it("H1: PortalProductDrawer stages photo via StagedMediaReplacePanel and aborts mesh", () => {
    const drawer = read(
      "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
    );
    expect(drawer).toContain("StagedMediaReplacePanel");
    expect(drawer).toContain('slot="poster"');
    expect(drawer).toContain('kind="product_3d"');
    expect(drawer).toContain("openStagedPhoto");
    expect(drawer).toContain("uploadMesh");
    expect(drawer).toContain("signal: ac.signal");
    expect(drawer).toContain("Cancel Upload");
    expect(drawer).toContain('data-testid="portal-drawer-glb-cancel"');
    expect(drawer).not.toMatch(/void uploadMedia\("photo"/);
  });

  it("H4: ECC poster onSuccess patches listings imageUrl / model3dPosterUrl", () => {
    const ecc = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(ecc).toContain("imageUrl: result.publicUrl");
    expect(ecc).toContain("model3dPosterUrl: result.publicUrl");
    expect(ecc).toContain("onRetryListings?.()");
    expect(ecc).toContain('stagedReplace.kind === "product_3d" && stagedReplace.slot === "poster"');
    expect(ecc).toContain("void loadAssets()");
  });

  it("H6/H7: commit-upload first-upload before-state clears URLs + snapshots quality_status", () => {
    const route = read("src/app/api/assets/commit-upload/route.ts");
    expect(route).toContain("quality_status: ecommerce_finish_assets.quality_status");
    expect(route).toContain("quality_status: null");
    expect(route).toContain("beforeAsset");
    expect(route).toContain("beforeState: { finish_assets: [beforeAsset] }");
    expect(route).not.toContain("beforeState: prevAsset ? { finish_assets: [prevAsset] } : { finish_assets: [] }");
    expect(route).toContain('quality_status: verified');
    const audit = read("src/server/ecommerce/portal-audit-log.ts");
    const restoreFinish = audit.slice(
      audit.indexOf("async function restoreFinishAssets"),
      audit.indexOf("async function restoreMiaResolution"),
    );
    expect(restoreFinish).toContain('"quality_status"');
    expect(restoreFinish).toContain('"swatch_thumb_url"');
  });

  it("H5: mesh attach writes undoable media_uploaded with glb/usdz before/after", () => {
    const route = read("src/app/api/assets/commit-upload/route.ts");
    expect(route).toContain('target.slot === "poster" || target.slot === "glb" || target.slot === "usdz"');
    expect(route).toContain("model_3d_glb_url");
    expect(route).toContain("model_3d_usdz_url");
    expect(route).toContain("undoable: true");
  });

  it("H8: marker detection does not skip HMAC/SKU/floors; Path B gate is explicit", () => {
    const detection = detectTestOrderMarkers(
      wooOrder({ customer_note: "TEST ORDER - DO NOT BUILD" }) as never,
    );
    expect(detection.isTestOrder).toBe(true);
    expect(detection.summary).toMatch(/Path B Katana SO\/MO manufacturing is gated/i);
    expect(detection.summary).toMatch(/HMAC/i);
    expect(detection.summary).toMatch(/SKU/i);

    const gate = readWooTestOrderGate({
      id: 1,
      _ccpatio_test_order: { isTestOrder: true, badgeLabel: "TEST ORDER — DO NOT BUILD" },
    });
    expect(gate.isTestOrder).toBe(true);

    const saga = read("src/inngest/woo-order.ts");
    expect(saga).toContain("testOrderGate.isTestOrder");
    expect(saga).toContain("resolve-specs-test-order-gate");
    expect(saga).toContain("test_order_path_b_gated");
    expect(saga).toContain("pathBManufacturing");
    expect(saga).not.toMatch(/process\.env\.(DOWNSTREAM_MUTATIONS|WOO_LEDGER_MODE)\s*=/);

    const route = read("src/app/api/webhooks/woocommerce/route.ts");
    expect(route).toContain("detectTestOrderMarkers");
    expect(route).toContain("inngest.send");
  });

  it("H9: CadIntakeStudio defaults are not the canary SKU", () => {
    const cad = read(
      "src/app/embed/admin/master-catalog/ecommerce/CadIntakeStudio.tsx",
    );
    expect(cad).toContain('useState("")');
    expect(cad).toContain("FIN-…choose-collection-type-dims");
    expect(cad).not.toMatch(/useState\("BRV"\)/);
    expect(cad).not.toMatch(/useState\("ARM-SOF"\)/);
    expect(cad).not.toMatch(/useState\(72\)/);
    expect(cad).not.toMatch(/useState\(34\)/);
    expect(cad).not.toContain("FIN-BRV-ARM-SOF-72X34");
  });

  it("H10: Optional Specs persist build_specs on stage; product kind label is not finish IA", () => {
    const cad = read(
      "src/app/embed/admin/master-catalog/ecommerce/CadIntakeStudio.tsx",
    );
    expect(cad).toContain("build_specs");
    expect(cad).toContain("seat_height");
    expect(cad).toContain("back_height");
    expect(cad).toContain("PRODUCT_WORKFLOW_LABEL");
    expect(cad).not.toContain("FINISH_WORKFLOW_LABEL");
    expect(PRODUCT_WORKFLOW_LABEL).toMatch(/Finished good/i);
    expect(PRODUCT_WORKFLOW_LABEL).not.toMatch(/FAB \/ PWD \/ DKT/);
  });

  it("H2/H3: .dae uploads real bytes with AbortSignal; cancel does not stage", () => {
    const cad = read(
      "src/app/embed/admin/master-catalog/ecommerce/CadIntakeStudio.tsx",
    );
    expect(cad).toContain('slot: "dae"');
    expect(cad).toContain("signal,");
    expect(cad).toContain("uploadAbortRef");
    expect(cad).toContain('data-testid="cad-upload-cancel"');
    expect(cad).toContain("signal.aborted");
    expect(cad).not.toContain("staged-cad-models://");
    expect(cad).not.toMatch(/setProgress\(100\)/);

    const plan = planPresignedUpload({
      kind: "product_3d",
      sku: "FIN-DEMO-CHAIR-60X30",
      slot: "dae",
      filename: "FIN-DEMO-CHAIR-60X30.dae",
      contentType: "model/vnd.collada+xml",
      byteSize: 2048,
    });
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      expect(plan.slot).toBe("dae");
      expect(plan.bucket).toBe("cad-models");
      expect(plan.ext).toBe("dae");
    }
  });

  it("Mediums: lightbox clear, phase2 gone, Approve Visuals needs glb, MSRP floors, dead zone gone", () => {
    const ecc = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(ecc).toContain("setLightboxAsset(null)");
    expect(ecc).toContain("setProductLightbox(null)");
    expect(ecc).toContain("Not checked yet");
    expect(ecc).not.toContain('value="phase2"');
    expect(ecc).not.toContain("function MediaUploadZone");
    expect(ecc).not.toContain('data-testid="glb-upload-zone"');

    const cad = read(
      "src/app/embed/admin/master-catalog/ecommerce/CadIntakeStudio.tsx",
    );
    expect(cad).toContain("!rev.glbUrl");
    expect(cad).toContain("Needs .glb for visuals");
    expect(cad).toContain("r.assetKind === assetKind");

    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    expect(actions).toContain("HUB_SSOT_CANARY_SKU");
    expect(actions).toContain("HUB_SSOT_ALUMINUM_FLOOR");
    expect(actions).toContain("Cannot underfloor Hub SSOT aluminum");
    expect(actions).toContain("Cannot underfloor Hub SSOT steel");
    expect(HUB_SSOT_STEEL_FLOOR).toBe(2880);
    expect(HUB_SSOT_ALUMINUM_FLOOR).toBe(3875);

    const intake = read(
      "src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx",
    );
    expect(intake).toContain("intake-product-save-unwired");
    expect(intake).not.toContain('data-testid="intake-product-save"');
  });
});
