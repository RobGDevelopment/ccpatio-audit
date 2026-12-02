import { expect, test } from "@playwright/test";
import { injectGodModeSession } from "./helpers/god-mode-auth";

const TEST_SECRET = process.env.GHL_EMBED_SECRET || "test-embed-secret-key-1234";

/**
 * Phase I — Update Swatch Image: right-panel entry, visual tune, fail-safe Are you sure?,
 * Cancel / Keep Current, error recovery.
 */
test.describe("swatch-update-tuning-and-failsafe-replace", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test("Update Swatch Image → tune controls → Cancel / Discard leaves live assets", async ({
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

    const updateBtn = page.locator("[data-testid^='update-swatch-image-']").first();
    test.skip(
      !(await updateBtn.isVisible().catch(() => false)),
      "No Update Swatch Image control on finish rows",
    );

    await updateBtn.click();
    const staged = page.getByTestId("staged-media-replace-panel");
    await expect(staged).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("staged-replace-current")).toBeVisible();

    // Either auto-loaded existing source into tune, or chooser with Load existing / Choose file.
    const tune = page.getByTestId("staged-replace-tune-controls");
    const choose = page.getByTestId("staged-replace-choose-file");
    const loadExisting = page.getByTestId("staged-replace-load-existing");
    const hasTune = await tune.isVisible().catch(() => false);
    if (!hasTune) {
      // Avoid locator.or() strict-mode when both chooser CTAs are in the DOM.
      const chooseVisible = await choose.isVisible().catch(() => false);
      const loadVisible = await loadExisting.isVisible().catch(() => false);
      expect(chooseVisible || loadVisible).toBe(true);
      // Wait until a chooser CTA is enabled (preferLoadExisting may briefly disable both).
      await expect(choose.or(loadExisting).first()).toBeEnabled({ timeout: 15_000 });
      const fileInput = page.getByTestId("staged-replace-file-input");
      const jpegBuf = await page.evaluate(async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 128;
        canvas.height = 128;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("no canvas");
        ctx.fillStyle = "#8b7355";
        ctx.fillRect(0, 0, 128, 128);
        const blob = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob(
            (b) => (b ? resolve(b) : reject(new Error("toBlob failed"))),
            "image/jpeg",
            0.9,
          );
        });
        return Array.from(new Uint8Array(await blob.arrayBuffer()));
      });
      await fileInput.setInputFiles({
        name: "tune-test.jpg",
        mimeType: "image/jpeg",
        buffer: Buffer.from(jpegBuf),
      });
      await expect(tune).toBeVisible({ timeout: 15_000 });
    }

    await expect(page.getByTestId("staged-replace-rotate-90")).toBeVisible();
    await expect(page.getByTestId("staged-replace-reset-tune")).toBeVisible();
    await page.getByTestId("staged-replace-rotate-90").click();
    await page.getByTestId("staged-replace-reset-tune").click();

    await page.getByTestId("staged-replace-discard").click();
    await expect(staged).toHaveCount(0);
    await expect(portal).toBeVisible();
  });

  test("fail-safe Are you sure? → Yes Replace Everywhere error shows Retry / Keep Current", async ({
    page,
    context,
  }) => {
    await injectGodModeSession(context);

    await page.route("**/api/assets/presign-upload", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          signedUrl: "https://example.invalid/upload",
          contentType: "image/jpeg",
          bucket: "product-images",
          path: "test/fail-tune.jpg",
          publicUrl: "https://example.invalid/public/fail-tune.jpg",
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
      "No finish inspect control",
    );

    await inspectBtn.click();
    await expect(page.getByTestId("full-res-lightbox")).toBeVisible({ timeout: 10_000 });
    await page.getByTestId("lightbox-replace").click();

    const staged = page.getByTestId("staged-media-replace-panel");
    await expect(staged).toBeVisible({ timeout: 10_000 });

    const fileInput = page.getByTestId("staged-replace-file-input");
    const jpegBuf = await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 128;
      canvas.height = 128;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no canvas");
      ctx.fillStyle = "#c4a574";
      ctx.fillRect(0, 0, 128, 128);
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("toBlob failed"))),
          "image/jpeg",
          0.9,
        );
      });
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    });
    await fileInput.setInputFiles({
      name: "replace-failsafe.jpg",
      mimeType: "image/jpeg",
      buffer: Buffer.from(jpegBuf),
    });

    await expect(page.getByTestId("staged-replace-file-meta")).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByTestId("staged-replace-confirm")).toBeEnabled({
      timeout: 15_000,
    });
    await page.getByTestId("staged-replace-confirm").click();

    await expect(page.getByTestId("staged-replace-confirm-everywhere")).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId("staged-replace-propagation")).toBeVisible();
    await expect(page.getByTestId("staged-replace-go-back")).toBeVisible();
    await page.getByTestId("staged-replace-confirm-everywhere").click();

    await expect(page.getByTestId("staged-replace-error")).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId("staged-replace-retry")).toBeVisible();
    await expect(page.getByTestId("staged-replace-keep-current")).toBeVisible();

    await page.getByTestId("staged-replace-keep-current").click();
    await expect(staged).toHaveCount(0);
  });
});
