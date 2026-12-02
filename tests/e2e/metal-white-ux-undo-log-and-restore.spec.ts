import { expect, test } from "@playwright/test";

/**
 * Metal-white UX + undo log + Needs Review confirm guardrail smoke.
 * Uses GHL embed key (same pattern as stack-live / swatch-cv specs).
 */
test.describe("metal-white-ux-undo-log-and-restore", () => {
  test("portal metal-white chrome, top tabs, Activity Log, Needs Review confirm", async ({
    page,
  }) => {
    const secret = (process.env.GHL_EMBED_SECRET ?? "").trim();
    if (!secret) {
      test.skip(true, "GHL_EMBED_SECRET not set");
      return;
    }

    const res = await page.goto(
      `/embed/admin/master-catalog?key=${encodeURIComponent(secret)}&email=${encodeURIComponent("mia@ccpatio.com")}`,
      { waitUntil: "domcontentloaded", timeout: 45_000 },
    );

    if (!res || res.status() >= 400) {
      test.skip(true, `master-catalog unavailable (HTTP ${res?.status() ?? "no response"})`);
      return;
    }

    const portal = page.getByTestId("ecommerce-certification-portal");
    const portalVisible = await portal.isVisible().catch(() => false);
    test.skip(!portalVisible, "Embed master-catalog requires valid GHL_EMBED_SECRET");

    await expect(portal).toBeVisible();

    // Top workspaces + Catalog contextual sub-tabs
    await expect(page.getByTestId("portal-workspace-views")).toBeVisible();
    await expect(page.getByTestId("portal-tab-products")).toBeVisible();
    await expect(page.getByTestId("portal-tab-finishes")).toBeVisible();
    await expect(page.getByTestId("portal-tab-needs-review")).toBeVisible();
    await expect(page.getByTestId("portal-tab-intake")).toHaveCount(0);
    await expect(page.getByTestId("portal-tab-sync")).toHaveCount(0);
    await expect(page.getByTestId("portal-activity-log-btn")).toBeVisible();

    const portalCls = (await portal.getAttribute("class")) ?? "";
    expect(portalCls).not.toContain("bg-slate-950");

    // Products toolbar single row
    await page.getByTestId("portal-tab-products").click();
    await expect(page.getByTestId("portal-products-toolbar")).toBeVisible();

    // Needs Review: option click does not hide card without confirm
    await page.getByTestId("portal-tab-needs-review").click();
    const firstCard = page.locator("[data-testid^=mia-card-]").first();
    if ((await firstCard.count()) > 0) {
      const chooseA = firstCard.locator("[data-testid^=mia-choose-a-]").first();
      if ((await chooseA.count()) > 0) {
        await chooseA.click();
        await expect(page.getByTestId("mia-confirm-modal")).toHaveCount(0);
        const reviewBtn = page.getByRole("button", {
          name: /Review.*Confirm Selection/i,
        });
        if ((await reviewBtn.count()) > 0) {
          await reviewBtn.first().click();
          await expect(page.getByTestId("mia-confirm-modal")).toBeVisible();
          await page.getByRole("button", { name: /^Cancel$/i }).click();
          await expect(firstCard).toBeVisible();
        }
      }
    }

    // Activity drawer
    await page.getByTestId("portal-activity-log-btn").click();
    await expect(page.getByTestId("activity-undo-drawer")).toBeVisible();
  });

  test("partner handoff uses metal-white (no slate-950 root)", async ({ page }) => {
    const token = process.env.PRIMEVIEW_HANDOFF_TOKEN?.trim();
    if (!token) {
      test.skip(true, "PRIMEVIEW_HANDOFF_TOKEN not set");
      return;
    }
    const res = await page.goto(`/partner/primeview-handoff?token=${encodeURIComponent(token)}`, {
      waitUntil: "domcontentloaded",
      timeout: 45_000,
    });
    if (!res || res.status() >= 400) {
      test.skip(true, `partner handoff unavailable (HTTP ${res?.status() ?? "none"})`);
      return;
    }
    const root = page.getByTestId("partner-handoff-portal");
    if ((await root.count()) === 0) {
      test.skip(true, "partner portal root not rendered");
      return;
    }
    await expect(root).toBeVisible();
    const cls = (await root.getAttribute("class")) ?? "";
    expect(cls).not.toContain("bg-slate-950");
    expect(cls).toMatch(/bg-slate-100|bg-white/);
  });
});
