/**
 * PR #46 — Playwright WebGL smoke (SwiftShader). Skips if HUB_BASE unset in CI.
 */
import { test, expect } from "@playwright/test";

const HUB = process.env.HUB_BASE || process.env.PLAYWRIGHT_BASE_URL || "";

test.describe("PR #46 viewer-3d candidate WebGL", () => {
  test.skip(!HUB, "HUB_BASE / PLAYWRIGHT_BASE_URL not set");

  test.use({
    launchOptions: {
      args: [
        "--use-gl=angle",
        "--use-angle=swiftshader",
        "--ignore-gpu-blocklist",
      ],
    },
  });

  test("Ocean Sofa candidate loads with 0 console errors", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    await page.goto(
      `${HUB}/viewer/3d/FIN-OCN-SOF-72X38?version=v2_candidate&embed=1`,
      { waitUntil: "domcontentloaded", timeout: 120_000 },
    );
    await page.waitForTimeout(3000);
    await expect(page.getByTestId("ccpatio-viewer-host")).toBeVisible({
      timeout: 60_000,
    });
    expect(errors.filter((e) => !/favicon|ResizeObserver/i.test(e))).toEqual([]);
  });
});
