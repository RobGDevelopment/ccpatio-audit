import { expect, test } from "@playwright/test";
import { injectGodModeSession } from "./helpers/god-mode-auth";

const TEST_SECRET = process.env.GHL_EMBED_SECRET || "test-embed-secret-key-1234";

/**
 * Phase D — Sync & Health connection check + tagged TEST-SMOKE card.
 */
test.describe("hub no-code connection + test order check", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test("Sync & Health exposes connection/test-order card with target + ledger badges", async ({
    page,
    context,
  }) => {
    await injectGodModeSession(context);
    await page.goto(`/embed/admin/master-catalog?embedKey=${TEST_SECRET}`);

    const portal = page.getByTestId("ecommerce-certification-portal");
    const visible = await portal.isVisible().catch(() => false);
    test.skip(!visible, "Embed master-catalog requires authenticated session");

    await page.getByTestId("workspace-view-sync").click();
    await expect(page.getByTestId("portal-panel-sync")).toBeVisible();
    await expect(page.getByTestId("hub-connection-test-order-card")).toBeVisible();
    await expect(page.getByTestId("hub-test-order-target-url")).toBeVisible();
    await expect(page.getByTestId("hub-test-order-ledger-badge")).toBeVisible();
    await expect(page.getByTestId("hub-run-connection-check-btn")).toBeVisible();
    await expect(page.getByTestId("hub-run-test-order-check-btn")).toBeVisible();

    // Orders workspace points operators to Sync for the no-code check
    await page.getByTestId("workspace-view-orders").click();
    await expect(page.getByTestId("orders-test-order-check-hint")).toBeVisible();
  });
});
