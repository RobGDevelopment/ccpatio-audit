import { expect, test } from "@playwright/test";
import {
  EMBED_TOKEN_HEADER,
  mintEmbedSessionToken,
} from "@/lib/embed-auth";

const TEST_SECRET = process.env.GHL_EMBED_SECRET || "test-embed-secret-key-1234";

/**
 * Human-eye + performance contracts for contrast-instant-ui-and-clean-media.
 */
test.describe("contrast-instant-ui-and-clean-media", () => {
  test("portal: metal-white sync cards, instant Edit Details drawer", async ({ page }) => {
    const secret = (process.env.GHL_EMBED_SECRET ?? "").trim() || TEST_SECRET;
    const embedToken = await mintEmbedSessionToken(secret);
    await page.setExtraHTTPHeaders({
      [EMBED_TOKEN_HEADER]: embedToken,
      Authorization: `Bearer ${embedToken}`,
    });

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
    const portalCls = (await portal.getAttribute("class")) ?? "";
    expect(portalCls).not.toContain("bg-slate-950");

    // WooCommerce Sync — zero pitch-black cards
    await page.getByTestId("workspace-view-sync").click();
    await page.getByTestId("portal-tab-sync").click();
    await expect(
      page.getByTestId("portal-shipping-taxjar-store-readiness").or(
        page.getByText(/Store Readiness/i),
      ).first(),
    ).toBeVisible({ timeout: 15_000 });
    // Zero pitch-black cards *inside* the metal-white portal (embed layout shell may still be dark).
    const darkPanels = await portal
      .locator("[class*='bg-slate-950'], [class*='bg-[#0b0f17]'], [class*='bg-[#111827]']")
      .evaluateAll((els) =>
        els.filter((el) => {
          const s = window.getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0;
        }).length,
      );
    expect(darkPanels).toBe(0);

    // Products → Edit Details opens instantly (no Loading product…)
    // Catalog sub-tabs are contextual — leave Sync & Health first.
    await page.getByTestId("workspace-view-catalog").click();
    await page.getByTestId("portal-tab-products").click();
    const editBtn = page.getByRole("button", { name: /Edit Details/i }).first();
    if ((await editBtn.count()) === 0) {
      test.skip(true, "no Edit Details row in this environment");
      return;
    }

    const t0 = Date.now();
    await editBtn.click();
    const drawer = page.getByTestId("portal-product-drawer");
    await expect(drawer).toBeVisible({ timeout: 2_000 });
    expect(Date.now() - t0).toBeLessThan(2000);
    await expect(drawer.getByText("Loading product…")).toHaveCount(0);
    await expect(drawer.locator("h2").first()).toBeVisible();
  });

  test("GET portal-product single-SKU with embed auth stays fast", async ({ request }) => {
    const secret = (process.env.GHL_EMBED_SECRET ?? "").trim() || TEST_SECRET;
    const embedToken = await mintEmbedSessionToken(secret);
    const sku = "FIN-BRV-CLB-CHA-34X34";
    const t0 = Date.now();
    const res = await request.get(
      `/api/ecommerce/portal-product?sku=${encodeURIComponent(sku)}`,
      {
        headers: {
          [EMBED_TOKEN_HEADER]: embedToken,
          Authorization: `Bearer ${embedToken}`,
        },
      },
    );
    const elapsed = Date.now() - t0;
    expect([200, 404]).toContain(res.status());
    expect(res.status()).not.toBe(401);
    expect(elapsed).toBeLessThan(2500);
  });
});
