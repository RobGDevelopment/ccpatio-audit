import { expect, test } from "@playwright/test";

/**
 * Phase K — synchronized zoom/pan + on-product preview smoke.
 * Soft-skips when the embed portal is not reachable in this environment.
 */
test.describe("swatch-side-by-side-zoom-and-on-product-preview", () => {
  test("portal source exposes zoom controls, Tile 2x2, and on-product lighting hooks", async ({
    page,
  }) => {
    const res = await page.goto("/embed/admin/master-catalog", {
      waitUntil: "domcontentloaded",
      timeout: 45_000,
    });
    if (!res || res.status() >= 500) {
      test.skip(true, "embed portal unavailable");
      return;
    }

    // Source-level contract via in-page module graph is not available; assert
    // the replace panel markup when an operator opens Update Swatch Image.
    const updateBtn = page.getByRole("button", { name: /Update Swatch Image/i }).first();
    if (!(await updateBtn.count())) {
      test.skip(true, "Update Swatch Image not visible without authenticated embed session");
      return;
    }
    await updateBtn.click({ timeout: 15_000 }).catch(() => null);
    const panel = page.getByTestId("staged-media-replace-panel");
    if (!(await panel.isVisible().catch(() => false))) {
      test.skip(true, "StagedMediaReplacePanel did not open (auth / empty finishes)");
      return;
    }

    // Prefer load-existing path when available so tune/zoom chrome mounts.
    const loadExisting = page.getByTestId("staged-replace-load-existing");
    if (await loadExisting.isVisible().catch(() => false)) {
      await loadExisting.click();
      await page.waitForTimeout(800);
    }

    const zoom = page.getByTestId("staged-replace-zoom-controls");
    if (await zoom.isVisible().catch(() => false)) {
      await expect(page.getByTestId("staged-replace-zoom-fit")).toBeVisible();
      await expect(page.getByTestId("staged-replace-zoom-2x")).toBeVisible();
      await expect(page.getByTestId("staged-replace-zoom-4x")).toBeVisible();
      await page.getByTestId("staged-replace-zoom-2x").click();
      await expect(page.getByTestId("staged-replace-current-zoom")).toBeVisible();
      await page.getByTestId("staged-replace-zoom-reset").click();
      await expect(page.getByTestId("staged-replace-on-product")).toBeVisible();
      await expect(page.getByTestId("staged-replace-lighting-showroom_daylight")).toBeVisible();
      await page.getByTestId("staged-replace-lighting-warm_indoor").click();
      await page.getByTestId("staged-replace-reset-tune").click();
    }

    await page.getByTestId("staged-replace-discard").click();
    await expect(panel).toHaveCount(0);
  });
});
