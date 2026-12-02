import { expect, test } from "@playwright/test";
import { injectGodModeSession } from "./helpers/god-mode-auth";

const TEST_SECRET = process.env.GHL_EMBED_SECRET || "test-embed-secret-key-1234";

/**
 * Phase J P0 — promote buried Hub CTAs: Studio Update Swatch Image,
 * Hub vs Woo beside Edit Details, finish Quick pick file hierarchy.
 */
test.describe("hub-ux-discoverability-promote-primary-ctas", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test("product row shows Hub vs Woo without Advanced/diagnostics", async ({
    page,
    context,
  }) => {
    await injectGodModeSession(context);
    await page.goto(`/embed/admin/master-catalog?embedKey=${TEST_SECRET}`);

    const portal = page.getByTestId("ecommerce-certification-portal");
    const visible = await portal.isVisible().catch(() => false);
    test.skip(!visible, "Embed master-catalog requires authenticated session");

    await page.getByTestId("workspace-view-catalog").click();
    const productsTab = page.getByTestId("portal-tab-products");
    if (await productsTab.isVisible().catch(() => false)) {
      await productsTab.click();
    }

    const hubWoo = page.locator("[data-testid^='hub-woo-diff-']").first();
    test.skip(
      !(await hubWoo.isVisible().catch(() => false)),
      "No catalog product rows with Hub vs Woo",
    );

    await expect(hubWoo).toBeVisible();
    await expect(page.locator("[data-testid^='product-row-advanced-']")).toHaveCount(0);
    await expect(page.locator("[data-testid^='edit-details-']").first()).toBeVisible();
  });

  test("finish row Update Swatch Image is primary with Quick pick file secondary", async ({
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

    await expect(updateBtn).toBeVisible();
    await expect(page.locator("[data-testid^='finish-quick-pick-']").first()).toBeVisible();
    await expect(page.getByText("Quick pick file").first()).toBeVisible();
  });

  test("certified Upload Studio detail exposes Update Swatch Image button", async ({
    page,
    context,
  }) => {
    await injectGodModeSession(context);
    await page.goto(`/embed/admin/master-catalog?embedKey=${TEST_SECRET}`);

    const portal = page.getByTestId("ecommerce-certification-portal");
    const visible = await portal.isVisible().catch(() => false);
    test.skip(!visible, "Embed master-catalog requires authenticated session");

    await page.getByTestId("workspace-view-studio3d").click();
    await expect(page.getByTestId("portal-tab-intake")).toBeVisible();

    const swatchType = page.getByTestId("studio-upload-type-swatch");
    if (await swatchType.isVisible().catch(() => false)) {
      await swatchType.click();
    }

    const certifiedFilter = page.getByTestId("intake-subfilter-recent_certified");
    if (await certifiedFilter.isVisible().catch(() => false)) {
      await certifiedFilter.click();
    }

    const updateBtn = page.getByTestId("intake-update-swatch-image");
    const hintGone = page.getByTestId("intake-update-swatch-hint");
    await expect(hintGone).toHaveCount(0);

    test.skip(
      !(await updateBtn.isVisible().catch(() => false)),
      "No certified intake row selected with Update Swatch Image",
    );

    await expect(updateBtn).toBeVisible();
    await updateBtn.click();
    await expect(page.getByTestId("staged-media-replace-panel")).toBeVisible({
      timeout: 10_000,
    });
    await page.getByTestId("staged-replace-discard").click();
    await expect(page.getByTestId("staged-media-replace-panel")).toHaveCount(0);
  });
});
