import { expect, test } from "@playwright/test";
import { injectGodModeSession } from "./helpers/god-mode-auth";

const TEST_SECRET = process.env.GHL_EMBED_SECRET || "test-embed-secret-key-1234";

/**
 * Phase E — Step 1 upload-type selector, conditional panels, guide modal.
 */
test.describe("adaptive studio redesign — Step 1 + guide modal", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test("Step 1 selector, conditional panels, guide modal, no inline howto", async ({
    page,
    context,
  }) => {
    await injectGodModeSession(context);
    await page.goto(`/embed/admin/master-catalog?embedKey=${TEST_SECRET}`);

    const portal = page.getByTestId("ecommerce-certification-portal");
    const visible = await portal.isVisible().catch(() => false);
    test.skip(!visible, "Embed master-catalog requires authenticated session");

    await page.getByTestId("workspace-view-studio3d").click();
    await expect(page.getByTestId("portal-tab-intake")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByTestId("studio-upload-shell")).toBeVisible();
    await expect(page.getByTestId("studio-upload-type-selector")).toBeVisible();
    await expect(page.getByTestId("studio-upload-empty")).toBeVisible();
    await expect(page.getByTestId("intake-howto-cards")).toHaveCount(0);
    await expect(page.getByTestId("intake-howto-toggle")).toHaveCount(0);

    // Guide modal
    await page.getByTestId("studio-guide-open").click();
    await expect(page.getByTestId("studio-guide-modal")).toBeVisible();
    await expect(page.getByTestId("studio-guide-photos-fold")).toBeVisible();
    await page.getByTestId("studio-guide-close").click();
    await expect(page.getByTestId("studio-guide-modal")).toHaveCount(0);

    // 3D Model → Cad dropzone-first
    await page.getByTestId("studio-upload-type-model3d").click();
    await expect(page.getByTestId("studio-panel-model3d")).toBeVisible();
    await expect(page.getByTestId("cad-intake-studio")).toBeVisible();
    await expect(page.getByTestId("cad-intake-studio")).toHaveAttribute(
      "data-layout",
      "dropzone_first",
    );
    await expect(page.getByTestId("cad-dropzone")).toBeVisible();
    await expect(page.getByTestId("cad-optional-specs-toggle")).toBeVisible();
    await expect(page.getByTestId("portal-panel-intake")).toHaveCount(0);

    // Change type → New Add-On
    await page.getByTestId("studio-upload-change-type").click();
    await expect(page.getByTestId("studio-upload-empty")).toBeVisible();
    await page.getByTestId("studio-upload-type-addon").click();
    await expect(page.getByTestId("studio-panel-addon")).toBeVisible();
    await expect(page.getByTestId("cad-helper-kind-locked")).toContainText(/ADDON/i);

    // Swatch Queue pre-selects Swatch
    await page.getByTestId("portal-tab-swatches-media").click();
    await expect(page.getByTestId("workspace-view-studio3d")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByTestId("studio-upload-type-swatch")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByTestId("studio-panel-swatch")).toBeVisible();
    await expect(page.getByTestId("portal-panel-intake")).toBeVisible();
    await expect(page.getByTestId("intake-howto-cards")).toHaveCount(0);
  });
});
