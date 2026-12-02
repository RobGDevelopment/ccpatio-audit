import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function read(rel: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
}

describe("swatch-and-image-replace-with-cancel-and-error-clarity", () => {
  it("StagedMediaReplacePanel exposes Current vs New testids and AbortSignal-ready props", () => {
    const panel = read(
      "src/app/embed/admin/master-catalog/ecommerce/StagedMediaReplacePanel.tsx",
    );
    expect(panel).toContain('data-testid="staged-media-replace-panel"');
    expect(panel).toContain('data-testid="staged-replace-current"');
    expect(panel).toContain('data-testid="staged-replace-new"');
    expect(panel).toContain('data-testid="staged-replace-confirm"');
    expect(panel).toContain('data-testid="staged-replace-discard"');
    expect(panel).toContain('data-testid="staged-replace-error"');
    expect(panel).toContain('data-testid="staged-replace-retry"');
    expect(panel).toContain('data-testid="staged-replace-keep-current"');
    expect(panel).toContain("signal: ac.signal");
    expect(panel).toContain("AbortController");
    expect(panel).toContain("IntakeCropOverlay");
    expect(panel).toContain("StagedMediaReplaceSlot");
    expect(panel).toContain("StagedMediaReplaceKind");
    expect(panel).toContain('"thumb" | "texture_2k" | "poster"');
    expect(panel).toContain('"finish_swatch" | "product_3d"');
    expect(panel).toContain("confirmLockRef");
    expect(panel).toContain("Cancel / Keep Current");
    expect(panel).toContain("Review & Confirm");
    expect(panel).toContain("Yes, Replace Everywhere");
  });

  it("uploadEmbedAsset / putWithProgress accept AbortSignal and abort XHR cleanly", () => {
    const drawer = read(
      "src/app/embed/admin/master-catalog/ecommerce/SwatchesFinishesDrawer.tsx",
    );
    expect(drawer).toContain("signal?: AbortSignal");
    expect(drawer).toContain("signal?.aborted");
    expect(drawer).toContain('reject(new DOMException("Aborted", "AbortError"))');
    expect(drawer).toContain("xhr.abort()");
    expect(drawer).toContain("if (isAbortError(error)) throw error");
    expect(drawer).toContain("signal: opts.signal");
  });

  it("commit-upload writes undoable media_uploaded audit for finish + poster", () => {
    const route = read("src/app/api/assets/commit-upload/route.ts");
    expect(route).toContain('actionType: "media_uploaded"');
    expect(route).toContain("undoable: true");
    expect(route).toContain("finish_assets");
    expect(route).toContain("swatch_thumb_url");
    expect(route).toContain("model_3d_poster_url");
    expect(route).toContain('target.slot === "poster"');
    expect(route).not.toMatch(
      /auditRow:\s*"skipped: product_asset_kind enum has no swatch\/3D kind"/,
    );
  });

  it("restoreFinishAssets restores swatch_thumb_url; listings restore poster", () => {
    const audit = read("src/server/ecommerce/portal-audit-log.ts");
    expect(audit).toContain('"swatch_thumb_url"');
    expect(audit).toContain('"model_3d_poster_url"');
    const restoreFinish = audit.slice(
      audit.indexOf("async function restoreFinishAssets"),
      audit.indexOf("async function restoreMiaResolution"),
    );
    expect(restoreFinish).toContain("swatch_thumb_url");
    const restoreListings = audit.slice(
      audit.indexOf("async function restoreListings"),
      audit.indexOf("async function restoreShipProfiles"),
    );
    expect(restoreListings).toContain("model_3d_poster_url");
  });

  it("lightbox Replace opens staged panel — never fire-and-forget uploadEmbedAsset", () => {
    const ecc = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(ecc).toContain("StagedMediaReplacePanel");
    expect(ecc).toContain("setStagedReplace");
    expect(ecc).toContain("onRequestReplace");
    // Finish lightbox onReplace must stage — not createElement('input') + uploadEmbedAsset.
    const lightboxBlock = ecc.slice(
      ecc.indexOf("lightboxAsset ?"),
      ecc.indexOf("productLightbox ?"),
    );
    expect(lightboxBlock).toContain("setStagedReplace");
    expect(lightboxBlock).not.toContain("uploadEmbedAsset");
    expect(lightboxBlock).not.toContain('createElement("input")');

    const productBlock = ecc.slice(
      ecc.indexOf("productLightbox ?"),
      ecc.indexOf("stagedReplace ?"),
    );
    expect(productBlock).toContain("onReplace");
    expect(productBlock).toContain('slot: "poster"');
    expect(productBlock).toContain('kind: "product_3d"');

    const lightbox = read(
      "src/app/embed/admin/master-catalog/ecommerce/FullResImageLightbox.tsx",
    );
    expect(lightbox).toContain('data-testid="lightbox-replace"');
    expect(lightbox).toContain("Replace Product Photo");
    expect(lightbox).toContain('isProductPhoto ? "poster" : "texture_2k"');
  });

  it("drawer FinishRow DropButtons open staged panel (no immediate upload)", () => {
    const drawer = read(
      "src/app/embed/admin/master-catalog/ecommerce/SwatchesFinishesDrawer.tsx",
    );
    expect(drawer).toContain("StagedMediaReplacePanel");
    expect(drawer).toContain("onRequestReplace");
    expect(drawer).toContain("setStagedReplace");
    const finishRow = drawer.slice(
      drawer.indexOf("function FinishRow"),
      drawer.indexOf("export default function SwatchesFinishesDrawer"),
    );
    expect(finishRow).not.toContain("uploadEmbedAsset");
    expect(finishRow).toContain("onRequestReplace");
  });

  it("Cancel / Discard and error recovery paths clear staged state without touching live assets", () => {
    const panel = read(
      "src/app/embed/admin/master-catalog/ecommerce/StagedMediaReplacePanel.tsx",
    );
    expect(panel).toContain("discardAndClose");
    expect(panel).toContain("resetStaged");
    expect(panel).toContain("abortRef.current?.abort()");
    expect(panel).toContain("URL.revokeObjectURL");
    expect(panel).toContain("Your current image was kept");
    expect(panel).toContain("Unsupported or empty image file");
  });

  it("IntakeMediaStudio shows certified re-crop overlay when rawUrl exists", () => {
    const intake = read(
      "src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx",
    );
    expect(intake).toContain("showCertifiedRecrop");
    expect(intake).toContain('data-testid={showCertifiedRecrop ? "intake-certified-recrop"');
    expect(intake).toContain("Re-Crop & Update Certified Swatch");
  });

  it("preserves FIN-BRV floors and does not flip ledger / mutation modes", () => {
    const plan = read("docs/cad_3d_bom_build_plan.md");
    expect(plan).toContain("swatch-and-image-replace-with-cancel-and-error-clarity");
    expect(plan).toContain("Phase G");
    expect(plan).toContain("FIN-BRV-ARM-SOF-72X34");
    expect(plan).toMatch(/\$2,?880/);
    expect(plan).toMatch(/\$3,?875/);

    const lock = read(".cursor/phase.lock");
    expect(lock).toContain("swatch-and-image-replace-with-cancel-and-error-clarity");
    expect(lock).not.toContain("DOWNSTREAM_MUTATIONS=true");

    const route = read("src/app/api/assets/commit-upload/route.ts");
    expect(route).not.toMatch(/DOWNSTREAM_MUTATIONS\s*=/);
    expect(route).not.toMatch(/WOO_LEDGER_MODE\s*=/);
    expect(route).not.toMatch(/QBO_LEDGER_MODE\s*=/);
  });
});
