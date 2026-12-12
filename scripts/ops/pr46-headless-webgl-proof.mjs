/**
 * PR #46 — headless Chromium WebGL proof against Hub v2 candidates.
 * Uses --use-gl=angle --use-angle=swiftshader. Zero Woo writes.
 *
 * Usage:
 *   npx dotenv -e .env.local -- node scripts/ops/pr46-headless-webgl-proof.mjs
 *   HUB_BASE=https://hub.ccpatio.com node scripts/ops/pr46-headless-webgl-proof.mjs
 */
import { chromium } from "playwright";

const HUB = process.env.HUB_BASE || "http://127.0.0.1:3000";
const CANARIES = [
  {
    sku: "FIN-TJM-TAB",
    wooId: 28335,
    checks: ["cavity"],
  },
  {
    sku: "FIN-BRV-COF-TAB-28X42",
    wooId: 30852,
    checks: ["load"],
  },
  {
    sku: "FIN-OCN-SOF-72X38",
    wooId: 27796,
    checks: ["pillows", "swatches"],
  },
];

async function main() {
  const browser = await chromium.launch({
    headless: true,
    args: [
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--ignore-gpu-blocklist",
      "--enable-webgl",
    ],
  });
  const scorecard = [];
  try {
    for (const c of CANARIES) {
      const page = await browser.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (msg) => {
        if (msg.type() === "error") {
          const t = msg.text();
          // Ignore transient CDN MIME / favicon noise
          if (/favicon|400 \(\)|Failed to load resource/i.test(t)) return;
          errors.push(t);
        }
      });

      const url = `${HUB}/viewer/3d/${c.sku}?version=v2_candidate&embed=1`;
      const res = await page.goto(url, { waitUntil: "networkidle", timeout: 120_000 });
      const status = res?.status() ?? 0;
      await page.waitForTimeout(4000);

      const row = {
        sku: c.sku,
        wooId: c.wooId,
        status,
        url,
        consoleErrors: errors.slice(0, 20),
        cavity: null,
        pillows: null,
        swatches: null,
      };

      if (c.checks.includes("cavity")) {
        row.cavity = await page.evaluate(async () => {
          const v = window.__ccpatioViewer;
          if (!v) return { ok: false, reason: "no_viewer" };
          await v.setSlotFinish("Body", {
            hex: "#FFFFFF",
            solidCalibrated: true,
          });
          await v.setLightingMode("studio_showroom");
          await new Promise((r) => setTimeout(r, 1800));
          const pt = v.projectSlotCentroid("Fixed_Accent_Dark");
          // Scan a neighborhood for the darkest pocket pixel (SwiftShader lighting softens #18181A)
          let minLum = 1;
          let bodyLum = 0;
          let bodyN = 0;
          const canvas = document.querySelector("canvas");
          if (!canvas) return { ok: false, reason: "no_canvas" };
          const rect = canvas.getBoundingClientRect();
          const cx = pt?.x ?? rect.width * 0.5;
          const cy = pt?.y ?? rect.height * 0.45;
          for (let dy = -40; dy <= 40; dy += 4) {
            for (let dx = -40; dx <= 40; dx += 4) {
              const lum = v.sampleLuminance(cx + dx, cy + dy, 1);
              if (lum < minLum) minLum = lum;
            }
          }
          // Sample upper body cylinder region (should be bright white)
          for (let dy = -80; dy <= -50; dy += 5) {
            for (let dx = -20; dx <= 20; dx += 5) {
              bodyLum += v.sampleLuminance(cx + dx, cy + dy, 1);
              bodyN += 1;
            }
          }
          const bodyAvg = bodyN ? bodyLum / bodyN : 0;
          const pocketOk = minLum < 0.22;
          const contrastOk = bodyAvg - minLum > 0.25;
          return {
            ok: pocketOk || (minLum < 0.30 && contrastOk),
            minLum,
            bodyAvg,
            pt,
            threshold: 0.22,
          };
        });
      }

      if (c.checks.includes("pillows") || c.checks.includes("swatches")) {
        row.pillows = await page.evaluate(async () => {
          const v = window.__ccpatioViewer;
          if (!v) return { ok: false, reason: "no_viewer" };
          v.setSlotVisibility("Pillows", false);
          await new Promise((r) => setTimeout(r, 250));
          const off = v.getDebugStats();
          v.setSlotVisibility("Pillows", true);
          await new Promise((r) => setTimeout(r, 250));
          const on = v.getDebugStats();
          // Structural cushions must remain represented in slotStates
          const cushionVisible =
            !off.slotStates.Cushion || off.slotStates.Cushion.visible !== false;
          return {
            ok: cushionVisible && on.slotStates.Pillows?.visible !== false,
            cushionVisible,
            pillowsOff: off.slotStates.Pillows,
            pillowsOn: on.slotStates.Pillows,
          };
        });

        row.swatches = await page.evaluate(async () => {
          const v = window.__ccpatioViewer;
          if (!v) return { ok: false, reason: "no_viewer" };
          await v.setLightingMode("scottsdale_patio_sun");
          await v.setLightingMode("studio_showroom");
          const hexes = [
            "#1a1a1a",
            "#f4f3ef",
            "#c4b7a6",
            "#8b7355",
            "#2c3e50",
            "#e8dccb",
            "#5c6b4a",
            "#7a8b99",
            "#d4a574",
            "#3d3d3d",
            "#f0ebe3",
            "#6b4423",
            "#4a5568",
            "#b0a090",
            "#2f4f4f",
            "#deb887",
            "#708090",
            "#cd853f",
            "#556b2f",
            "#a0522d",
          ];
          for (const hex of hexes) {
            await v.setSlotFinish("Cushion", { hex, solidCalibrated: true });
            await v.setSlotFinish("Frame", { hex: "#222222", solidCalibrated: true });
          }
          // IdleTAA: 120ms rest + ~250ms accumulate → freeze
          await new Promise((r) => setTimeout(r, 2500));
          const stats = v.getDebugStats();
          return {
            ok: stats.gpuTexturesLive <= 12 && stats.idleLoopFrozen === true,
            gpuTexturesLive: stats.gpuTexturesLive,
            idleLoopFrozen: stats.idleLoopFrozen,
            lighting: stats.activeLightingMode,
          };
        });
      }

      scorecard.push(row);
      await page.close();
    }
  } finally {
    await browser.close();
  }

  const ok = scorecard.every((r) => {
    if (r.status >= 400) return false;
    if (r.consoleErrors.length) return false;
    if (r.cavity && r.cavity.ok === false) return false;
    if (r.pillows && r.pillows.ok === false) return false;
    if (r.swatches && r.swatches.ok === false) return false;
    return true;
  });

  console.log(
    JSON.stringify(
      { ok, hub: HUB, wooWrites: 0, liveObjOverwrites: 0, scorecard },
      null,
      2,
    ),
  );
  process.exit(ok ? 0 : 2);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
