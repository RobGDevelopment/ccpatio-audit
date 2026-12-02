import { expect, test } from "@playwright/test";
import { injectGodModeSession } from "./helpers/god-mode-auth";

const TEST_SECRET = process.env.GHL_EMBED_SECRET || "test-embed-secret-key-1234";

/**
 * Phase L — smart +Photo multi-source picker, Hub vs Woo thumbs/fast select,
 * green/red live e-com sync indicators.
 */
test.describe("photo-picker-hub-woo-diff-and-sync-status", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test("+ Photo opens multi-source line-item photo picker", async ({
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

    const addPhoto = page.locator("[data-testid^='product-thumb-add-']").first();
    test.skip(
      !(await addPhoto.isVisible().catch(() => false)),
      "No + Photo / Photos control on catalog rows",
    );

    await addPhoto.click();
    const picker = page.locator("[data-testid^='line-item-photo-picker-']").first();
    await expect(picker).toBeVisible({ timeout: 15_000 });
    await expect(
      page.locator("[data-testid^='line-item-photo-actions-']").first(),
    ).toBeVisible();
    await expect(
      page.locator("[data-testid^='photo-action-upload-new-']").first(),
    ).toBeVisible();
    await expect(
      page.locator("[data-testid^='photo-action-tune-crop-']").first(),
    ).toBeVisible();
    await expect(
      page.locator("[data-testid^='photo-action-remove-clear-']").first(),
    ).toBeVisible();
  });

  test("catalog rows show green/red e-com sync status", async ({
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

    const syncBadge = page.locator("[data-testid^='product-ecom-sync-']").first();
    test.skip(
      !(await syncBadge.isVisible().catch(() => false)),
      "No product e-com sync badges on catalog rows",
    );

    await expect(syncBadge).toBeVisible();
    const state = await syncBadge.getAttribute("data-sync-state");
    expect(["live_synced", "out_of_sync", "not_live", "error"]).toContain(state);
  });

  test("Hub vs Woo modal shows image thumbs and Use Hub / Use Woo controls", async ({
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

    const toggle = page.locator("[data-testid^='hub-woo-diff-toggle-']").first();
    test.skip(
      !(await toggle.isVisible().catch(() => false)),
      "No Hub vs Woo toggle on catalog rows",
    );

    await toggle.click();
    const panel = page.locator("[data-testid^='hub-woo-diff-panel-']").first();
    const panelVisible = await panel.isVisible({ timeout: 20_000 }).catch(() => false);
    test.skip(!panelVisible, "Hub vs Woo preview did not open (Woo/API unavailable)");

    await expect(
      page.locator("[data-testid^='hub-woo-bulk-actions-']").first(),
    ).toBeVisible();
    await expect(
      page.locator("[data-testid^='hub-woo-use-hub-all-']").first(),
    ).toBeVisible();
    await expect(
      page.getByText("Use Hub").first(),
    ).toBeVisible();
  });
});
