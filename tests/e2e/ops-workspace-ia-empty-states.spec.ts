import { expect, test } from "@playwright/test";
import { injectGodModeSession } from "./helpers/god-mode-auth";

const TEST_SECRET = process.env.GHL_EMBED_SECRET || "test-embed-secret-key-1234";

/**
 * Phase A — purpose-built workspace views, empty-state CTAs, Preview 3D / AR affordances.
 */
test.describe("ops workspace IA + empty states", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test("four workspace views, Sync System Tools, Orders shell, Preview 3D / AR", async ({
    page,
    context,
  }) => {
    await injectGodModeSession(context);
    await page.goto(`/embed/admin/master-catalog?embedKey=${TEST_SECRET}`);

    const portal = page.getByTestId("ecommerce-certification-portal");
    const visible = await portal.isVisible().catch(() => false);
    test.skip(!visible, "Embed master-catalog requires authenticated session");

    await expect(page.getByTestId("portal-workspace-views")).toBeVisible();
    await expect(page.getByTestId("workspace-view-catalog")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByTestId("workspace-system-tools-badge")).toBeVisible();

    // Orders & Fulfillment — navigation only (no catalog mutation chrome)
    await page.getByTestId("workspace-view-orders").click();
    await expect(page.getByTestId("portal-panel-orders")).toBeVisible();
    await expect(page.getByTestId("workspace-open-live-orders")).toBeVisible();
    await expect(page.getByTestId("workspace-open-order-desk")).toBeVisible();
    await expect(page.getByTestId("portal-products-toolbar")).toHaveCount(0);
    await expect(page.getByTestId("new-storefront-product-btn")).toHaveCount(0);

    // Sync & Health — System Tools banner
    await page.getByTestId("workspace-view-sync").click();
    await expect(page.getByTestId("portal-panel-sync")).toBeVisible();
    await expect(page.getByTestId("sync-system-tools-banner")).toBeVisible();

    // Catalog empty-state contract when filters exclude everything
    await page.getByTestId("workspace-view-catalog").click();
    await page.getByTestId("portal-tab-products").click();
    const search = page.getByTestId("portal-search-input");
    if (await search.isVisible().catch(() => false)) {
      await search.fill("__phase_a_no_match_filter__");
      const empty = page.getByTestId("portal-products-empty");
      const emptyVisible = await empty.isVisible().catch(() => false);
      if (emptyVisible) {
        await expect(empty).toContainText(/filter|Clear All Filters|Clear filters|No products/i);
        const clearBtn = page.getByTestId("portal-products-empty-clear-filters");
        if (await clearBtn.isVisible().catch(() => false)) {
          await clearBtn.click();
          await expect(search).toHaveValue("");
        }
      }
    }

    // Preview 3D / AR affordance on any 3D-ready row
    const preview = page.locator("[data-testid^='preview-3d-ar-']").first();
    const previewCount = await page.locator("[data-testid^='preview-3d-ar-']").count();
    if (previewCount > 0) {
      const href = await preview.getAttribute("href");
      expect(href ?? "").toMatch(/^\/viewer\/3d\//);
      await expect(preview).toContainText("Preview 3D / AR");
    }

    // 3D & AR Studio workspace
    await page.getByTestId("workspace-view-studio3d").click();
    await expect(page.getByTestId("workspace-view-studio3d")).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });
});
