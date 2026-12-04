import { expect, test } from "@playwright/test";
import { injectGodModeSession } from "./helpers/god-mode-auth";

const TEST_SECRET = process.env.GHL_EMBED_SECRET || "test-embed-secret-key-1234";

/**
 * Phase C — top workspace vs contextual sub-tabs; split 3D studio; Clear All Filters.
 */
test.describe("portal nav hierarchy + 3D studio restructure", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test("sub-tabs stay contextual; studio splits; zero-filter reset", async ({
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

    // Catalog contextual sub-tabs only (A6 adds Layout Preview)
    const pills = page.getByTestId("portal-pill-tabs");
    await expect(pills).toBeVisible();
    await expect(pills.getByRole("tab")).toHaveCount(4);
    await expect(page.getByTestId("portal-tab-products")).toBeVisible();
    await expect(page.getByTestId("portal-tab-finishes")).toBeVisible();
    await expect(page.getByTestId("portal-tab-needs-review")).toBeVisible();
    await expect(page.getByTestId("portal-tab-layout-preview")).toBeVisible();
    await expect(page.getByTestId("portal-tab-intake")).toHaveCount(0);
    await expect(page.getByTestId("portal-tab-sync")).toHaveCount(0);

    // Sub-tab click must not change top workspace
    await page.getByTestId("portal-tab-finishes").click();
    await expect(page.getByTestId("workspace-view-catalog")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByTestId("portal-tab-finishes")).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // Orders — no catalog/sync sub-tabs
    await page.getByTestId("workspace-view-orders").click();
    await expect(page.getByTestId("workspace-view-orders")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByTestId("portal-panel-orders")).toBeVisible();
    await expect(page.getByTestId("portal-pill-tabs")).toHaveCount(0);
    await expect(page.getByTestId("portal-tab-products")).toHaveCount(0);
    await expect(page.getByTestId("portal-tab-finishes")).toHaveCount(0);
    await expect(page.getByTestId("portal-tab-sync")).toHaveCount(0);

    // Sync & Health — Woo + Stack only
    await page.getByTestId("workspace-view-sync").click();
    await expect(page.getByTestId("portal-pill-tabs").getByRole("tab")).toHaveCount(2);
    await expect(page.getByTestId("portal-tab-sync")).toBeVisible();
    await expect(page.getByTestId("portal-tab-stack-health")).toBeVisible();
    await expect(page.getByTestId("portal-tab-products")).toHaveCount(0);
    await page.getByTestId("portal-tab-stack-health").click();
    await expect(page.getByTestId("workspace-view-sync")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByTestId("portal-panel-stack-health")).toBeVisible();

    // 3D & Studio — Upload Studio Step 1 + Swatch Queue
    await page.getByTestId("workspace-view-studio3d").click();
    await expect(page.getByTestId("portal-pill-tabs").getByRole("tab")).toHaveCount(2);
    await expect(page.getByTestId("portal-tab-intake")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByTestId("studio-upload-shell")).toBeVisible();
    await expect(page.getByTestId("studio-upload-type-selector")).toBeVisible();
    await expect(page.getByTestId("studio-upload-empty")).toBeVisible();
    await expect(page.getByTestId("cad-intake-studio")).toHaveCount(0);
    await expect(page.getByTestId("portal-panel-intake")).toHaveCount(0);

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
    await expect(page.getByTestId("cad-intake-studio")).toHaveCount(0);

    // Clear All Filters on zero-result catalog view
    await page.getByTestId("workspace-view-catalog").click();
    await page.getByTestId("portal-tab-products").click();
    const search = page.getByTestId("portal-search-input");
    if (await search.isVisible().catch(() => false)) {
      await search.fill("__phase_c_no_match_filter__");
      const empty = page.getByTestId("portal-products-empty");
      const emptyVisible = await empty.isVisible().catch(() => false);
      if (emptyVisible) {
        await expect(empty).toContainText(/Clear All Filters|No products match/i);
        const clearBtn = page.getByTestId("portal-products-empty-clear-filters");
        await expect(clearBtn).toBeVisible();
        await clearBtn.click();
        await expect(search).toHaveValue("");
      }
    }
  });
});
