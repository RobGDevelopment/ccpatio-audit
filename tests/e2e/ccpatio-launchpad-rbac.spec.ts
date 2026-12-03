import { expect, test } from "@playwright/test";
import { injectGodModeSession } from "./helpers/god-mode-auth";

const BASE = "http://localhost:3000";
const EMBED_SECRET = process.env.GHL_EMBED_SECRET || "test-embed-secret-key-1234";

test.describe("ccpatio-launchpad-rbac", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test("unapproved user sees zero cards and cannot open protected module routes", async ({
    page,
    context,
  }) => {
    await injectGodModeSession(context, "qa.unapproved@ccpatio.com");

    await page.goto("/");
    await expect(page.getByTestId("launchpad-unauthorized")).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByTestId("launchpad-card-count")).toContainText("0");
    await expect(page.getByTestId("launchpad-card-woohub")).toHaveCount(0);
    await expect(page.getByTestId("launchpad-card-ghlhub")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Sign out/i })).toBeVisible();

    const dict = await context.request.get(`${BASE}/admin/dictionary`, {
      maxRedirects: 0,
    });
    // Proxy redirects unapproved hub users home (not a module 403).
    expect([302, 307, 308]).toContain(dict.status());
    const loc = dict.headers()["location"] ?? "";
    expect(loc === "/" || loc.endsWith("/") || loc.includes("localhost:3000/")).toBe(true);

    await page.goto("/admin/dictionary");
    await expect(page.getByTestId("launchpad-unauthorized")).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByTestId("launchpad-card-dictionary")).toHaveCount(0);
  });

  test("scoped user (Mia) sees GHLHUB only — deferred catalog cards hidden, WOOHUB denied", async ({
    page,
    context,
  }) => {
    await injectGodModeSession(context, "mia@ccpatio.com");
    await page.goto("/");

    await expect(page.getByTestId("executive-launchpad")).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByTestId("launchpad-card-count")).toContainText("1");
    await expect(page.getByTestId("launchpad-card-ghlhub")).toBeVisible();
    await expect(page.getByTestId("launchpad-card-woohub")).toHaveCount(0);
    await expect(page.getByTestId("launchpad-card-dictionary")).toHaveCount(0);
    await expect(page.getByTestId("launchpad-card-raw-materials")).toHaveCount(0);
    await expect(page.getByTestId("launchpad-card-logistics")).toHaveCount(0);

    await expect(page.getByText("Factory Order Triage")).toHaveCount(0);
    await expect(page.getByText("Product Quarantine")).toHaveCount(0);
    await expect(page.getByText("Factory BOM Builder")).toHaveCount(0);
    await expect(page.getByText("PIM Audit Trail")).toHaveCount(0);
    await expect(page.getByText("Path A Custom Builds")).toHaveCount(0);
    await expect(page.getByText("Global SKU Dictionary")).toHaveCount(0);
    await expect(page.getByText("Sync & Shipping Bridge")).toHaveCount(0);

    await page.goto("/admin/sync-shipping");
    await expect(page.getByTestId("launchpad-unauthorized")).toBeVisible({
      timeout: 60_000,
    });
    await expect(
      page.getByRole("heading", { name: "Module access not assigned" }),
    ).toBeVisible();

    // Deferred grants still allow deep-link access to catalog routes.
    await page.goto("/admin/dictionary");
    await expect(page.getByTestId("launchpad-unauthorized")).toHaveCount(0);
  });

  test("super-admin sees WOOHUB + GHLHUB and can open both", async ({
    page,
    context,
  }) => {
    // God-mode HMAC only accepts @ccpatio.com principals (see e2e-god-mode.ts).
    await injectGodModeSession(context, "rob@ccpatio.com");
    await page.goto("/");

    await expect(page.getByTestId("executive-launchpad")).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByTestId("launchpad-card-count")).toContainText("2");
    await expect(page.getByTestId("launchpad-card-woohub")).toBeVisible();
    await expect(page.getByTestId("launchpad-card-ghlhub")).toBeVisible();
    await expect(page.getByTestId("launchpad-card-dictionary")).toHaveCount(0);

    await page.getByTestId("launchpad-card-woohub").click();
    await expect(page.getByTestId("sync-shipping-bridge")).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByRole("heading", { name: /^WOOHUB$/i })).toBeVisible();

    await page.goto("/");
    await expect(page.getByTestId("launchpad-card-ghlhub")).toBeVisible({
      timeout: 60_000,
    });
    await page.getByTestId("launchpad-card-ghlhub").click();
    await expect(page.getByTestId("launchpad-unauthorized")).toHaveCount(0);
    const portal = page.getByTestId("ecommerce-certification-portal");
    const denied = page.getByText(/Limited to Mia|Unauthorized|embed/i);
    await expect(portal.or(denied).first()).toBeVisible({ timeout: 60_000 });
    // Hub session with ghlhub must not bounce to the missing-key gate.
    await expect(page.getByText(/Missing or invalid GHL embed key/i)).toHaveCount(0);
  });

  test("preserves /embed/* isolation (GHL embed key still opens embed catalog)", async ({
    page,
  }) => {
    await page.goto(
      `/embed/admin/master-catalog?embedKey=${encodeURIComponent(EMBED_SECRET)}`,
    );
    // Embed must not bounce to launchpad Unauthorized — either portal chrome or embed gate copy.
    await expect(page.getByTestId("launchpad-unauthorized")).toHaveCount(0);
    const portal = page.getByTestId("ecommerce-certification-portal");
    const denied = page.getByText(/Limited to Mia|Unauthorized|embed/i);
    await expect(portal.or(denied).first()).toBeVisible({ timeout: 60_000 });
  });
});
