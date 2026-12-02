import { expect, test } from "@playwright/test";
import {
  derivePrimeviewHandoffTokenFromEmbedSecret,
  resolveExpectedPrimeviewHandoffToken,
} from "../../src/lib/primeview-handoff-auth";

function partnerToken(): string | null {
  const explicit = process.env.PRIMEVIEW_HANDOFF_TOKEN?.trim();
  if (explicit) return explicit;
  const secret = process.env.GHL_EMBED_SECRET?.trim();
  if (secret) return derivePrimeviewHandoffTokenFromEmbedSecret(secret);
  try {
    return resolveExpectedPrimeviewHandoffToken();
  } catch {
    return null;
  }
}

test.describe("primeview-handoff-ssot-parity", () => {
  test.use({ viewport: { width: 1400, height: 900 } });

  test("partner portal routes to Sync & Health workspace opening on WooCommerce Sync", async ({
    page,
  }) => {
    const token = partnerToken();
    test.skip(!token, "PRIMEVIEW_HANDOFF_TOKEN / GHL_EMBED_SECRET not configured");

    await page.goto(`/partner/primeview-handoff?token=${encodeURIComponent(token!)}`);

    const portal = page.getByTestId("partner-handoff-portal");
    await expect(portal).toBeVisible({ timeout: 45_000 });
    await expect(portal).toHaveAttribute("data-force-dynamic", "true");
    await expect(page.getByTestId("ecommerce-certification-portal")).toBeVisible();

    // Opens on Sync & Health with contextual Woo / Stack sub-tabs only
    await expect(page.getByTestId("workspace-view-sync")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByTestId("portal-pill-tabs").getByRole("tab")).toHaveCount(2);
    await expect(page.getByTestId("portal-tab-sync")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("portal-tab-stack-health")).toBeVisible();
    await expect(page.getByTestId("portal-tab-products")).toHaveCount(0);
    await expect(page.getByTestId("portal-tab-intake")).toHaveCount(0);
    await expect(page.getByTestId("portal-panel-sync")).toBeVisible();

    // Partner sees Connect WooCommerce Store, NOT internal GHL Partner Link Control bar
    await expect(page.getByTestId("woo-connect-store-card")).toBeVisible();
    await expect(page.getByTestId("partner-link-control-card")).toHaveCount(0);
    await expect(page.getByText(/Full 38 Finishes/i)).toHaveCount(0);

    // Exports & diagnostics visible on WooCommerce Sync
    await expect(page.getByTestId("download-woo-csv")).toBeVisible();
    await expect(page.getByTestId("download-products-json")).toBeVisible();
    await expect(page.getByTestId("download-handoff-spec")).toBeVisible();
    await expect(page.getByTestId("download-finishes-json")).toBeVisible();
    await expect(page.getByTestId("download-finishes-csv")).toBeVisible();
    await expect(page.getByTestId("test-woo-connection")).toBeVisible();
    await expect(page.getByTestId("copy-woo-diagnostic-primeview")).toBeVisible();

    // Finishes tab + FullResImageLightbox (via Catalog workspace)
    await page.getByTestId("workspace-view-catalog").click();
    await page.getByTestId("portal-tab-finishes").click();
    await expect(page.getByTestId("portal-panel-finishes")).toBeVisible();
    const firstFinishThumb = page
      .locator('[data-testid^="finish-row-"] button')
      .first();
    if (await firstFinishThumb.isVisible().catch(() => false)) {
      await firstFinishThumb.click();
      const lightbox = page.getByTestId("full-res-lightbox");
      await expect(lightbox).toBeVisible();
      await expect(page.getByTestId("full-res-mode-fit")).toBeVisible();
      await expect(page.getByTestId("full-res-mode-zoom")).toBeVisible();
      await expect(page.getByTestId("full-res-mode-tile")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(lightbox).toBeHidden();
    }

    // Products tab
    await page.getByTestId("portal-tab-products").click();
    await expect(page.getByTestId("portal-panel-products")).toBeVisible();
  });
});
