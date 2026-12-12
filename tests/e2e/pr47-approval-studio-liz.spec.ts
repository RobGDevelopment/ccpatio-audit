/**
 * PR #47 — Liz branding + Approval Studio before/after smoke on Hub.
 * ZERO Woo writes.
 */
import { test, expect } from "@playwright/test";

const HUB = process.env.HUB_BASE_URL ?? "https://hub.ccpatio.com";
const EMBED_KEY = process.env.GHL_EMBED_SECRET ?? process.env.E2E_EMBED_KEY ?? "";

test.describe("PR #47 Liz + Approval Studio", () => {
  test.skip(!EMBED_KEY, "GHL_EMBED_SECRET / E2E_EMBED_KEY required");

  test("Needs Review shows Liz branding (0 Sentinel UI labels)", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));

    await page.goto(
      `${HUB}/embed/admin/master-catalog?key=${encodeURIComponent(EMBED_KEY)}`,
      { waitUntil: "domcontentloaded", timeout: 90_000 },
    );

    const catalog = page.getByTestId("workspace-view-catalog");
    if (await catalog.count()) await catalog.click();
    const needs = page.getByTestId("portal-tab-needs-review");
    if (await needs.count()) await needs.click();

    const inbox = page.getByTestId("sentinel-needs-review-inbox");
    await expect(inbox).toBeVisible({ timeout: 90_000 });
    await expect(inbox).toContainText("Liz");
    await expect(inbox).not.toContainText("Storefront Sentinel");
    await expect(page.getByTestId("sentinel-scan-all-41")).toContainText("Liz");
    expect(errors.filter((e) => /webgl|WebGL/i.test(e))).toHaveLength(0);
  });

  test("3D & Studio Approval Studio split-screen for canaries", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (msg) => {
      if (msg.type() === "error" && /webgl/i.test(msg.text())) {
        errors.push(msg.text());
      }
    });

    await page.goto(
      `${HUB}/embed/admin/master-catalog?key=${encodeURIComponent(EMBED_KEY)}&workspace=studio3d&tab=approval_studio`,
      { waitUntil: "domcontentloaded", timeout: 90_000 },
    );

    // Navigate via workspace pills if query params ignored
    const studioTab = page.getByTestId("workspace-view-studio3d");
    if (await studioTab.count()) {
      await studioTab.click();
    }
    const approvalTab = page.getByTestId("portal-tab-approval-studio");
    if (await approvalTab.count()) {
      await approvalTab.click();
    }

    const studio = page.getByTestId("approval-studio");
    await expect(studio).toBeVisible({ timeout: 60_000 });
    await expect(studio).toContainText("Before vs After");
    await expect(page.getByTestId("approval-filter-candidates_ready")).toBeVisible();
    await expect(page.getByTestId("gate-c-badge")).toContainText("Gate C Vision");

    const sync = page.getByTestId("camera-sync-toggle");
    if (await sync.count()) {
      await expect(sync).toContainText("ON");
    }

    expect(errors).toHaveLength(0);
  });
});
