import { expect, test } from "@playwright/test";

/**
 * Default `/embed/admin/master-catalog` uses four purpose-built workspace views
 * (Catalog · 3D & Studio · Orders & Fulfillment · Sync & Health).
 * Catalog sub-tabs are contextual: Products · Finishes & Add-Ons · Needs Review · Layout Preview.
 * Auth may gate the embed; soft-skip when the session cookie is absent.
 */
test.describe("ecommerce handoff portal (default route)", () => {
  test("renders workspace views + catalog sub-tabs with zero legacy Upcharge chrome", async ({
    page,
  }) => {
    await page.goto("/embed/admin/master-catalog");
    const portal = page.getByTestId("ecommerce-certification-portal");
    const visible = await portal.isVisible().catch(() => false);
    test.skip(!visible, "Embed master-catalog requires authenticated GHL session");

    await expect(portal).toBeVisible();
    await expect(page.getByTestId("portal-workspace-views")).toBeVisible();
    await expect(page.getByTestId("portal-workspace-views").getByRole("tab")).toHaveCount(4);
    await expect(page.getByTestId("workspace-view-catalog")).toBeVisible();
    await expect(page.getByTestId("workspace-view-studio3d")).toBeVisible();
    await expect(page.getByTestId("workspace-view-orders")).toBeVisible();
    await expect(page.getByTestId("workspace-view-sync")).toBeVisible();
    await expect(page.getByTestId("workspace-system-tools-badge")).toBeVisible();

    await expect(page.getByTestId("portal-pill-tabs")).toBeVisible();
    await expect(page.getByTestId("portal-pill-tabs").getByRole("tab")).toHaveCount(4);
    await expect(page.getByTestId("portal-tab-products")).toBeVisible();
    await expect(page.getByTestId("portal-tab-finishes")).toBeVisible();
    await expect(page.getByTestId("portal-tab-needs-review")).toBeVisible();
    await expect(page.getByTestId("portal-tab-layout-preview")).toBeVisible();
    await expect(page.getByTestId("portal-tab-intake")).toHaveCount(0);
    await expect(page.getByTestId("portal-tab-sync")).toHaveCount(0);
    await expect(page.getByTestId("portal-activity-log-btn")).toBeVisible();

    // Default tab = Products under Catalog
    await expect(page.getByTestId("workspace-view-catalog")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByTestId("portal-tab-products")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByTestId("portal-products-toolbar")).toBeVisible();

    // 3D & Studio → Upload Studio (Step 1)
    await page.getByTestId("workspace-view-studio3d").click();
    await expect(page.getByTestId("workspace-view-studio3d")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByTestId("portal-pill-tabs").getByRole("tab")).toHaveCount(2);
    await expect(page.getByTestId("portal-tab-intake")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByTestId("portal-tab-swatches-media")).toBeVisible();
    await expect(page.getByTestId("studio-upload-shell")).toBeVisible();

    // Certified Finishes (return to Catalog first)
    await page.getByTestId("workspace-view-catalog").click();
    await page.getByTestId("portal-tab-finishes").click();
    await expect(page.getByTestId("portal-panel-finishes")).toBeVisible();

    // Legacy clutter must stay off the default route
    await expect(page.getByTestId("recalculate-upcharge-btn")).toHaveCount(0);
    await expect(page.getByTestId("upcharge-pct-input")).toHaveCount(0);
    await expect(page.getByTestId("live-ecommerce-toolbar")).toHaveCount(0);
    await expect(page.getByTestId("global-swatches-btn")).toHaveCount(0);
    await expect(page.getByTestId("tab-live-ecommerce")).toHaveCount(0);

    // Products tab: exactly one search input
    await page.getByTestId("portal-tab-products").click();
    await expect(page.getByTestId("portal-panel-products")).toBeVisible();
    await expect(page.getByTestId("portal-search-input")).toHaveCount(1);

    const cls = (await portal.getAttribute("class")) ?? "";
    expect(cls).not.toContain("bg-slate-950");
  });
});
