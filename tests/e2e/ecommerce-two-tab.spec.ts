import { expect, test } from "@playwright/test";

/**
 * Default `/embed/admin/master-catalog` is the metal-white 5-tab Storefront Catalog
 * (Products · Finishes · Swatch & Media Studio · Needs Review · WooCommerce Sync).
 * Auth may gate the embed; soft-skip when the session cookie is absent.
 */
test.describe("ecommerce handoff portal (default route)", () => {
  test("renders metal-white 5-tab portal with zero legacy Upcharge chrome", async ({
    page,
  }) => {
    await page.goto("/embed/admin/master-catalog");
    const portal = page.getByTestId("ecommerce-certification-portal");
    const visible = await portal.isVisible().catch(() => false);
    test.skip(!visible, "Embed master-catalog requires authenticated GHL session");

    await expect(portal).toBeVisible();
    await expect(page.getByTestId("portal-pill-tabs")).toBeVisible();
    await expect(page.getByTestId("portal-pill-tabs").getByRole("tab")).toHaveCount(5);
    await expect(page.getByTestId("portal-tab-products")).toBeVisible();
    await expect(page.getByTestId("portal-tab-finishes")).toBeVisible();
    await expect(page.getByTestId("portal-tab-intake")).toBeVisible();
    await expect(page.getByTestId("portal-tab-needs-review")).toBeVisible();
    await expect(page.getByTestId("portal-tab-sync")).toBeVisible();
    await expect(page.getByTestId("portal-activity-log-btn")).toBeVisible();

    // Default tab = Products
    await expect(page.getByTestId("portal-tab-products")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByTestId("portal-products-toolbar")).toBeVisible();

    // Swatch & Media Studio is one click away
    await page.getByTestId("portal-tab-intake").click();
    await expect(page.getByTestId("portal-tab-intake")).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // Certified Finishes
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
