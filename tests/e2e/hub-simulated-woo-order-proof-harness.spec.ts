import { expect, test } from "@playwright/test";
import { injectGodModeSession } from "./helpers/god-mode-auth";

const TEST_SECRET = process.env.GHL_EMBED_SECRET || "test-embed-secret-key-1234";

/**
 * Phase P — Sync & Health simulated paid Woo pipeline proof card.
 */
test.describe("hub simulated woo order proof harness", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test("Sync & Health exposes pipeline proof card with mode badges and purge copy", async ({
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
    await expect(page.getByTestId("hub-pipeline-proof-card")).toBeVisible();
    await expect(page.getByTestId("hub-run-simulated-woo-proof-btn")).toBeVisible();
    await expect(page.getByTestId("hub-pipeline-proof-mode-badges")).toBeVisible();
    await expect(page.getByTestId("hub-pipeline-proof-mode-order_pipeline")).toBeVisible();
    await expect(page.getByTestId("hub-pipeline-proof-mode-woo_ledger")).toBeVisible();
    await expect(page.getByTestId("hub-pipeline-proof-mode-qbo_ledger")).toBeVisible();
    await expect(page.getByTestId("hub-pipeline-proof-mode-ghl_ecom")).toBeVisible();

    await expect(page.getByTestId("hub-pipeline-proof-card")).toContainText("DO NOT BUILD");
    await expect(page.getByTestId("hub-pipeline-proof-card")).toContainText(
      "ORDER_PIPELINE_MODE",
    );

    await page.getByTestId("workspace-view-orders").click();
    await expect(page.getByTestId("orders-test-order-check-hint")).toBeVisible();
    await expect(page.getByTestId("orders-test-order-check-hint")).toContainText(
      "simulated paid pipeline proof",
    );
  });
});
