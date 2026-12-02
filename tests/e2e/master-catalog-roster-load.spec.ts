import { expect, test, type Page, type Request } from "@playwright/test";
import { getGhlEmbedSecret } from "../../src/lib/embed-auth";

/**
 * hotfix-roster-schema-drift-guard
 *
 * /embed/admin/master-catalog must load its E-Commerce roster. On 2026-12-01
 * the roster Server Action returned 500 in production (missing column) and the
 * existing specs passed anyway because they `test.skip` when the portal or a
 * product row is not there. Nothing in this file skips: if the portal does not
 * render or the roster does not load, the gauntlet fails.
 */

const TEST_SECRET = process.env.GHL_EMBED_SECRET || "test-embed-secret-key-1234";

/** What operators were shown during the outage. Must never reach the banner. */
const REDACTED_REACT_ERROR =
  "Minified React error #441; visit https://react.dev/errors/441 for the full message or use the non-minified dev environment for full errors and additional helpful warnings.";

/** Hydration mismatches and redacted server errors, as a production build reports them. */
const RENDER_ERROR_RE =
  /hydrat|did not match|server rendered (html|text)|Minified React error #(418|419|421|422|423|425|441|461)\b/i;

function portalUrl(): string {
  const secret = getGhlEmbedSecret() || TEST_SECRET;
  return `/embed/admin/master-catalog?key=${encodeURIComponent(secret)}&email=${encodeURIComponent("{{user.email}}")}`;
}

/**
 * The roster boot call is the only Server Action on this page whose first
 * argument is the Phase 2 sub-filter (`["phase2_sow", <embed token>]`).
 */
function isRosterLoad(request: Request): boolean {
  if (request.method() !== "POST" || !request.headers()["next-action"]) return false;
  return (request.postData() ?? "").startsWith('["phase2_sow"');
}

async function openProductsTab(page: Page): Promise<void> {
  await expect(
    page.getByTestId("ecommerce-certification-portal"),
    "portal must render for a valid embed key (auth gate or blank shell is a failure, not a skip)",
  ).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("portal-tab-products").click();
}

test.describe("master-catalog roster load", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("roster loads: no error banner, no failed roster action, no hydration error", async ({
    page,
    context,
  }) => {
    const renderErrors: string[] = [];
    const rosterStatuses: number[] = [];
    const failedActions: string[] = [];

    page.on("console", (message) => {
      if (message.type() === "error" && RENDER_ERROR_RE.test(message.text())) {
        renderErrors.push(`console.error: ${message.text().slice(0, 300)}`);
      }
    });
    page.on("pageerror", (error) => {
      if (RENDER_ERROR_RE.test(error.message)) {
        renderErrors.push(`pageerror: ${error.message.slice(0, 300)}`);
      }
    });
    page.on("response", (response) => {
      const request = response.request();
      if (request.method() !== "POST" || !request.headers()["next-action"]) return;
      if (isRosterLoad(request)) rosterStatuses.push(response.status());
      if (response.status() >= 500) {
        failedActions.push(`${response.status()} action ${request.headers()["next-action"].slice(0, 12)}`);
      }
    });

    await context.clearCookies();
    await page.goto(portalUrl());
    await openProductsTab(page);

    // The roster call is queued behind the other boot actions; wait for its response.
    await expect
      .poll(() => rosterStatuses.length, {
        message: "the roster Server Action never answered",
        timeout: 60_000,
      })
      .toBeGreaterThan(0);
    expect(rosterStatuses, "roster Server Action HTTP status").toEqual([200]);

    await expect(page.getByTestId("portal-products-loading")).toHaveCount(0, { timeout: 30_000 });
    const banner = page.getByTestId("portal-listings-error");
    const bannerText = (await banner.count()) > 0 ? await banner.innerText() : "";
    expect(bannerText, "roster error banner must not be shown").toBe("");
    await expect(page.getByText("Could not load the E-Commerce roster")).toHaveCount(0);

    // Loaded state: the tab shows a real count, not the "(…)" placeholder.
    await expect(page.getByTestId("portal-tab-products")).toContainText(/\(\d+\)/);

    expect(failedActions, "Server Actions that returned 5xx during boot").toEqual([]);
    expect(renderErrors, "hydration / redacted React errors during boot").toEqual([]);
  });

  test("roster failure shows a readable message, and Retry recovers without a reload", async ({
    page,
    context,
  }) => {
    let failing = true;
    let blocked = 0;
    let passed = 0;
    let documentLoads = 0;
    page.on("load", () => {
      documentLoads += 1;
    });

    // Reproduce the outage for the roster call only: HTTP 500 whose text is the
    // redacted React error. Every other request goes through untouched.
    await page.route("**/embed/admin/master-catalog**", async (route) => {
      if (!isRosterLoad(route.request())) return route.fallback();
      if (!failing) {
        passed += 1;
        return route.fallback();
      }
      blocked += 1;
      return route.fulfill({
        status: 500,
        contentType: "text/plain",
        body: REDACTED_REACT_ERROR,
      });
    });

    await context.clearCookies();
    await page.goto(portalUrl());
    await openProductsTab(page);

    const banner = page.getByTestId("portal-listings-error");
    const retry = page.getByTestId("portal-listings-retry");

    await expect(banner).toBeVisible({ timeout: 60_000 });
    expect(blocked, "the simulated outage must have hit the roster call").toBe(1);
    await expect(banner).toContainText("Could not load the E-Commerce roster");
    await expect(banner).toContainText("Click Retry");
    await expect(banner).not.toContainText("Minified React error");
    await expect(banner).not.toContainText("react.dev");
    await expect(retry).toBeVisible();

    // Retry while the server is still failing: it must call the server again
    // (not stay stuck on the old error) and land back on the readable banner.
    await retry.click();
    await expect.poll(() => blocked, { timeout: 30_000 }).toBe(2);
    await expect(banner).toBeVisible({ timeout: 30_000 });
    await expect(banner).not.toContainText("Minified React error");

    // Server recovers. Retry must clear the banner and load the roster in place.
    failing = false;
    await retry.click();
    await expect.poll(() => passed, { timeout: 30_000 }).toBe(1);
    await expect(banner).toHaveCount(0, { timeout: 60_000 });
    await expect(page.getByTestId("portal-products-loading")).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId("portal-tab-products")).toContainText(/\(\d+\)/);
    expect(documentLoads, "recovery must not need a page reload").toBe(1);
  });
});
