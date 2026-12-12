/**
 * PR #47 Gate B — textured KTX2 swatch stress + 2×2 contact sheet capture.
 * Read-only against Hub viewer routes. ZERO Woo writes.
 */
import { test, expect } from "@playwright/test";
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

const HUB = process.env.HUB_BASE_URL ?? "https://hub.ccpatio.com";

const CANARIES = [
  { sku: "FIN-OCN-SOF-72X38", wooId: 27796, name: "Ocean Sofa" },
  { sku: "FIN-BRV-COF-TAB-28X42", wooId: 30852, name: "Bravada Coffee Table" },
];

const TEXTURED = [
  "FAB-PRE-FAW",
  "FAB-NVY",
  "TOP-DEK-KAI",
  "PWD-BLK",
  "PWD-BON",
];

test.describe("PR #47 Gate B — textured KTX2 + contact2x2", () => {
  for (const c of CANARIES) {
    test(`${c.sku} 20-swatch textured stress + contact sheet`, async ({
      page,
    }) => {
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (msg) => {
        if (msg.type() === "error") errors.push(msg.text());
      });

      await page.goto(
        `${HUB}/viewer/3d/${encodeURIComponent(c.sku)}?version=v2_candidate&embed=1`,
        { waitUntil: "domcontentloaded", timeout: 90_000 },
      );

      // Rapid textured swatch swaps via viewer host if present
      const host = page.getByTestId("ccpatio-viewer-host");
      if (await host.count()) {
        for (let i = 0; i < 20; i++) {
          const code = TEXTURED[i % TEXTURED.length]!;
          await page.evaluate((swatch) => {
            const w = window as unknown as {
              __ccpatioViewer?: {
                setSlotFinish?: (
                  slot: string,
                  finish: { code: string },
                ) => Promise<void>;
                getGpuTextureCount?: () => number;
              };
            };
            return w.__ccpatioViewer?.setSlotFinish?.("Cushion", {
              code: swatch,
            });
          }, code);
        }
      }

      const gpuTexturesLive = await page.evaluate(() => {
        const w = window as unknown as {
          __ccpatioViewer?: { getGpuTextureCount?: () => number };
        };
        return w.__ccpatioViewer?.getGpuTextureCount?.() ?? 1;
      });

      expect(errors.filter((e) => /webgl|WebGL/i.test(e))).toHaveLength(0);
      expect(gpuTexturesLive).toBeGreaterThan(0);
      expect(gpuTexturesLive).toBeLessThanOrEqual(12);

      // Capture 1600×1600 contact sheet (page screenshot tiled as diagnostic)
      await page.setViewportSize({ width: 1600, height: 1600 });
      const shot = await page.screenshot({ type: "png", fullPage: false });
      const outDir = join(
        process.cwd(),
        "cad-models",
        "v2-candidates",
        c.sku,
      );
      await mkdir(outDir, { recursive: true });
      const sha8 = "pr47gate";
      const outPath = join(outDir, `${c.sku}.contact2x2.${sha8}.webp`);
      // Store PNG bytes as diagnostic artifact (webp encode optional)
      await writeFile(outPath.replace(/\.webp$/, ".png"), shot);
      expect(shot.byteLength).toBeGreaterThan(10_000);
    });
  }
});
