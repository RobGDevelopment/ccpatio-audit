import { expect, test } from "@playwright/test";
import { injectGodModeSession } from "./helpers/god-mode-auth";

const TEST_SECRET = process.env.GHL_EMBED_SECRET || "test-embed-secret-key-1234";

/**
 * Launch prep — Sync & Health pre-flight readiness + test-order visibility hooks.
 */
test.describe("launch test readiness + test-order guardrails", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test("Sync & Health shows pre-flight readiness without mode-flip controls", async ({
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
    await expect(page.getByTestId("hub-preflight-readiness")).toBeVisible();
    await expect(page.getByTestId("hub-preflight-store-url")).toBeVisible();
    await expect(page.getByTestId("hub-preflight-webhook-status")).toBeVisible();
    await expect(page.getByTestId("hub-preflight-qbo-status")).toBeVisible();
    await expect(page.getByTestId("hub-preflight-katana-status")).toBeVisible();
    await expect(page.getByTestId("hub-preflight-mode-badges")).toBeVisible();
    await expect(page.getByTestId("hub-preflight-mode-woo")).toBeVisible();
    await expect(page.getByTestId("hub-preflight-mode-qbo")).toBeVisible();
    await expect(page.getByTestId("hub-preflight-mode-downstream")).toBeVisible();

    // No UI control that flips ledger / mutation modes on this card.
    await expect(page.getByTestId("hub-connection-test-order-card")).not.toContainText(
      "Set WOO_LEDGER_MODE=live",
    );
    await expect(page.getByTestId("hub-run-connection-check-btn")).toBeVisible();
    await expect(page.getByTestId("hub-run-test-order-check-btn")).toBeVisible();
  });
});
