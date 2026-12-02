import { expect, test } from "@playwright/test";
import { injectGodModeSession } from "./helpers/god-mode-auth";

const TEST_SECRET = process.env.GHL_EMBED_SECRET || "test-embed-secret-key-1234";

/**
 * Phase G — staged swatch/image replace: Cancel preserves original; failure recovery; Confirm path.
 */
test.describe("swatch-and-image-replace-with-cancel-and-error-clarity", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test("Replace → stage → Cancel / Discard preserves original (no fire-and-forget)", async ({
    page,
    context,
  }) => {
    await injectGodModeSession(context);
    await page.goto(`/embed/admin/master-catalog?embedKey=${TEST_SECRET}`);

    const portal = page.getByTestId("ecommerce-certification-portal");
    const visible = await portal.isVisible().catch(() => false);
    test.skip(!visible, "Embed master-catalog requires authenticated session");

    await page.getByTestId("workspace-view-catalog").click();
    const finishesTab = page.getByTestId("portal-tab-finishes");
    if (await finishesTab.isVisible().catch(() => false)) {
      await finishesTab.click();
    }

    const inspectBtn = page.locator("[data-testid^='finish-inspect-']").first();
    test.skip(
      !(await inspectBtn.isVisible().catch(() => false)),
      "No finish inspect control to open lightbox replace",
    );

    await inspectBtn.click();
    const lightbox = page.getByTestId("full-res-lightbox");
    await expect(lightbox).toBeVisible({ timeout: 10_000 });
    const replaceBtn = page.getByTestId("lightbox-replace");
    await expect(replaceBtn).toBeVisible();
    await replaceBtn.click();

    const staged = page.getByTestId("staged-media-replace-panel");
    await expect(staged).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("staged-replace-current")).toBeVisible();
    await expect(page.getByTestId("staged-replace-new")).toBeVisible();
    await expect(page.getByTestId("staged-replace-confirm")).toBeDisabled();

    await page.getByTestId("staged-replace-discard").click();
    await expect(staged).toHaveCount(0);

    // Original lightbox (if still open) or portal still healthy — no stuck spinner.
    await expect(page.getByTestId("staged-replace-progress")).toHaveCount(0);
    await expect(portal).toBeVisible();
  });

  test("failure path shows error banner with Retry and Cancel / Keep Current", async ({
    page,
    context,
  }) => {
    await injectGodModeSession(context);

    // Force commit-upload failures after a successful stage.
    await page.route("**/api/assets/presign-upload", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          signedUrl: "https://example.invalid/upload",
          contentType: "image/jpeg",
          bucket: "product-images",
          path: "test/fail.jpg",
          publicUrl: "https://example.invalid/public/fail.jpg",
        }),
      });
    });
    await page.route("https://example.invalid/**", async (route) => {
      await route.abort("failed");
    });
    await page.route("**/api/assets/commit-upload", async (route) => {
      await route.fulfill({
        status: 502,
        contentType: "application/json",
        body: JSON.stringify({ ok: false, error: "Simulated commit failure" }),
      });
    });

    await page.goto(`/embed/admin/master-catalog?embedKey=${TEST_SECRET}`);
    const portal = page.getByTestId("ecommerce-certification-portal");
    const visible = await portal.isVisible().catch(() => false);
    test.skip(!visible, "Embed master-catalog requires authenticated session");

    await page.getByTestId("workspace-view-catalog").click();
    const finishesTab = page.getByTestId("portal-tab-finishes");
    if (await finishesTab.isVisible().catch(() => false)) {
      await finishesTab.click();
    }

    const inspectBtn = page.locator("[data-testid^='finish-inspect-']").first();
    test.skip(
      !(await inspectBtn.isVisible().catch(() => false)),
      "No finish inspect control to open lightbox replace",
    );

    await inspectBtn.click();
    await expect(page.getByTestId("full-res-lightbox")).toBeVisible({ timeout: 10_000 });
    await page.getByTestId("lightbox-replace").click();

    const staged = page.getByTestId("staged-media-replace-panel");
    await expect(staged).toBeVisible({ timeout: 10_000 });

    const fileInput = page.getByTestId("staged-replace-file-input");
    // Procedural ≥64×64 JPEG so finish 1:1 crop clears MIN_CROP_SIDE_PX and Confirm enables.
    const jpegBuf = await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 128;
      canvas.height = 128;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no canvas");
      ctx.fillStyle = "#c4a574";
      ctx.fillRect(0, 0, 128, 128);
      ctx.fillStyle = "#333";
      ctx.fillRect(32, 32, 64, 64);
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("toBlob failed"))),
          "image/jpeg",
          0.9,
        );
      });
      const ab = await blob.arrayBuffer();
      return Array.from(new Uint8Array(ab));
    });
    await fileInput.setInputFiles({
      name: "replace-test.jpg",
      mimeType: "image/jpeg",
      buffer: Buffer.from(jpegBuf),
    });

    await expect(page.getByTestId("staged-replace-file-meta")).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByTestId("staged-replace-crop-readout")).toBeVisible({
      timeout: 15_000,
    });

    const confirm = page.getByTestId("staged-replace-confirm");
    await expect(confirm).toBeEnabled({ timeout: 15_000 });
    await confirm.click();

    // Fail-safe Are you sure? step — upload only starts on Yes, Replace Everywhere.
    const everywhere = page.getByTestId("staged-replace-confirm-everywhere");
    await expect(everywhere).toBeVisible({ timeout: 20_000 });
    await everywhere.click();

    const errorBanner = page.getByTestId("staged-replace-error");
    await expect(errorBanner).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("staged-replace-retry")).toBeVisible();
    await expect(page.getByTestId("staged-replace-keep-current")).toBeVisible();

    await page.getByTestId("staged-replace-keep-current").click();
    await expect(staged).toHaveCount(0);
    await expect(page.getByTestId("staged-replace-progress")).toHaveCount(0);
  });
});
