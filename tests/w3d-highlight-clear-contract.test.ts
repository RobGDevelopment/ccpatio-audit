/**
 * W3D frame highlight contract, run against the footer scripts the plugin PHP really prints in both
 * W3D modes (native and legacy).
 *
 * PrimeView's W3DViewer.selectMaterialTarget paints a 0xd89b2b emissive highlight on the shared
 * frame material and runs twice per swatch pick (click and change handlers). Only
 * applySwatchTexture / clearMaterialHighlight clear it. Any Hub script that swallows one of those
 * calls leaves the frame tinted gold. This suite fails CI if, one second after any pick, the frame
 * emissive is not #000000 or highlightedMaterials is not empty, in either mode.
 *
 * The finish list comes from the swatch registry baked into the plugin PHP, so a finish added in
 * the Hub is exercised without editing this file. The core six names are a presence check only.
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildCcpatioHubShippingPhp,
  CCPATIO_INLINE_NO_OPTIMIZE_ATTRS,
} from "@/server/shipping/woo-shipping-plugin-zip";
import {
  mergeW3dEffectiveRegistry,
  W3D_SWATCH_REGISTRY,
  w3dActiveRegistryRows,
} from "@/server/shipping/w3d-swatch-registry-v1821";
import {
  echoedScript,
  powderFinishesFromPhp,
  runHighlightContract,
  w3dFooterScripts,
  type FinishRow,
  type W3dMode,
} from "./helpers/w3d-highlight-harness";

const ROOT = join(__dirname, "..");
const php = buildCcpatioHubShippingPhp({ hubUrl: "https://hub.ccpatio.com", sharedSecret: "" });
const MODES: readonly W3dMode[] = ["native", "legacy"];
/** Presence check only: the full set is whatever the registry holds. */
const CORE_FINISHES = ["Black", "Bone", "Gray", "Beige", "Bronze", "White"] as const;
/** The commit that built the uploaded v1.8.23 zip; its native footer left the frame gold. */
const V1823_PLUGIN_COMMIT = "63b4225";
const BACKSTOP = "ccpatio_hub_w3d_highlight_clear_js";

const finishes = powderFinishesFromPhp(php);

/** The v1.8.23 plugin PHP, rebuilt from the builder source at that commit (TS template cooked). */
function v1823Php(): string {
  const src = execFileSync("git", ["show", `${V1823_PLUGIN_COMMIT}:src/server/shipping/woo-shipping-plugin-zip.ts`], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const open = "export const CCPATIO_HUB_SHIPPING_PHP = `";
  const start = src.indexOf(open);
  const end = src.indexOf("\n`;\n", start);
  expect(start).toBeGreaterThan(-1);
  return src
    .slice(start + open.length, end + 1)
    .replace(/\$\{CCPATIO_INLINE_NO_OPTIMIZE_ATTRS\}/g, CCPATIO_INLINE_NO_OPTIMIZE_ATTRS)
    .replace(/\$\{[A-Z0-9_]+\}/g, "")
    .replace(/\\([\\`$])/g, "$1");
}

function expectLiveContract(report: Awaited<ReturnType<typeof runHighlightContract>>, rows: readonly FinishRow[]) {
  expect(report.scriptErrors).toEqual([]);
  expect(report.finishCount).toBe(rows.length);
  expect(report.picks.length).toBe(rows.length * 3);
  for (const p of report.picks) {
    // Non-vacuous: PrimeView's double fire really highlighted the frame and a texture landed.
    expect(p.highlightsDuringPick, `${p.label} ${p.round}`).toBeGreaterThanOrEqual(2);
    expect(p.frameMap, `${p.label} ${p.round}`).toBeTruthy();
  }
  expect(report.failures).toEqual([]);
}

describe("W3D highlight contract · swatch discovery", () => {
  it("builds the frame finish list from the registry baked into the plugin PHP (no fixed count)", () => {
    const labels = finishes.map((f) => f.label);
    expect(finishes.length).toBeGreaterThanOrEqual(6);
    for (const core of CORE_FINISHES) expect(labels).toContain(core);
    const registryPowder = W3D_SWATCH_REGISTRY.filter((r) => r.group === "powder").map((r) => r.label);
    expect([...labels].sort()).toEqual([...registryPowder].sort());
    for (const f of finishes) expect(f.url, f.label).toMatch(/^https:\/\//);
  });
});

describe("W3D highlight contract · both modes clear the frame after every pick", () => {
  it.each(MODES)("%s footer: frame emissive is #000000 and highlightedMaterials is empty one second after each pick", async (mode) => {
    const report = await runHighlightContract(w3dFooterScripts(php, mode), finishes, mode);
    expectLiveContract(report, finishes);
  });

  it("the backstop is swatch-only: a Frame target pill click keeps the viewer's selection highlight", async () => {
    for (const mode of MODES) {
      const report = await runHighlightContract(w3dFooterScripts(php, mode), finishes, mode);
      expect(report.pill.highlightedSize, mode).toBe(1);
    }
    const native = await runHighlightContract(w3dFooterScripts(php, "native"), finishes, "native");
    expect(native.pill.emissive).toBe("#d89b2b");
  });

  it("a frame finish added in the Hub later is exercised with no test change", async () => {
    const overlay = {
      Sandstone: {
        label: "Sandstone",
        group: "powder",
        sku: "PWD-SANDSTONE",
        url: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/PWD-SANDSTONE/texture-2048-0a1b2c3d.jpg",
        scale: 12,
      },
    };
    const rows = w3dActiveRegistryRows(mergeW3dEffectiveRegistry(W3D_SWATCH_REGISTRY, overlay)).filter((r) => r.group === "powder");
    expect(rows.length).toBe(finishes.length + 1);
    for (const mode of MODES) {
      const report = await runHighlightContract(w3dFooterScripts(php, mode), rows, mode);
      expect(report.picks.map((p) => p.label)).toContain("Sandstone");
      expectLiveContract(report, rows);
    }
  });
});

describe("W3D highlight contract · negative controls and mutations", () => {
  it("fails against the v1.8.23 native footer: every pick leaves the frame gold", async () => {
    const old = v1823Php();
    const r = { vars: { pid: "27650" }, calls: {} };
    const scripts = [
      echoedScript(old, "ccpatio_hub_v1816_ux_polish_native", r),
      echoedScript(old, "ccpatio_hub_w3d_apply_texture_guard", r),
    ];
    expect(scripts[1]).toContain('wrap(W,"applySwatchTexture"');
    const report = await runHighlightContract(scripts, finishes, "native");
    expect(report.picks.length).toBe(finishes.length * 3);
    expect(report.failures.length).toBe(report.picks.length);
    for (const f of report.failures) {
      expect(f.emissive, f.label).toBe("#d89b2b");
      expect(f.highlightedSize, f.label).toBe(1);
    }
  });

  it("the harness reports a footer script that throws inside a pick handler", async () => {
    const throwing = 'document.addEventListener("click",function(){throw new Error("handler boom");},true);';
    const report = await runHighlightContract([...w3dFooterScripts(php, "native"), throwing], finishes, "native");
    expect(report.scriptErrors.some((e) => e.includes("handler boom"))).toBe(true);
  });

  it("legacy mode needs the shared backstop (its own 400 ms apply dedupe swallows the second clear)", async () => {
    const report = await runHighlightContract(w3dFooterScripts(php, "legacy", { calls: { [BACKSTOP]: "" } }), finishes, "legacy");
    expect(report.failures.length).toBeGreaterThan(0);
    for (const f of report.failures) expect(f.highlightedSize, f.label).toBe(1);
  });

  it("each layer holds on its own in native mode: the unwrapped apply, and the backstop under the v1.8.23 guard", async () => {
    const withoutBackstop = await runHighlightContract(w3dFooterScripts(php, "native", { calls: { [BACKSTOP]: "" } }), finishes, "native");
    expectLiveContract(withoutBackstop, finishes);
    const oldGuard = echoedScript(v1823Php(), "ccpatio_hub_w3d_apply_texture_guard", { vars: {}, calls: {} });
    const [nativePolish] = w3dFooterScripts(php, "native");
    const underOldGuard = await runHighlightContract([nativePolish!, oldGuard], finishes, "native");
    expectLiveContract(underOldGuard, finishes);
  });
});

describe("W3D highlight contract · static parity", () => {
  it("both modes print the same backstop, the guard no longer wraps applySwatchTexture, and nothing is strip-prone", () => {
    const backstop = echoedScript(php, "ccpatio_hub_v1816_ux_polish_native", { vars: { pid: "1" }, calls: {} }).length -
      echoedScript(php, "ccpatio_hub_v1816_ux_polish_native", { vars: { pid: "1" }, calls: { [BACKSTOP]: "" } }).length;
    expect(backstop).toBeGreaterThan(200);
    for (const mode of MODES) {
      const scripts = w3dFooterScripts(php, mode);
      const joined = scripts.join("\n");
      expect(joined, mode).toContain("inst.clearMaterialHighlight()");
      expect(joined, mode).toContain('document.addEventListener("w3d-material-target-change",onTargetChange,true)');
      expect(joined, mode).not.toMatch(/w3d-viewer/i);
      expect(joined, mode).not.toMatch(/[\x00-\x08\x0B\x0C\x0E-\x1F]/);
      const guard = scripts[scripts.length - 1]!;
      expect(guard).not.toContain('"applySwatchTexture"');
      expect(guard).toContain('wrap(W,"applyTexture"');
    }
    expect(php.split(`. ${BACKSTOP}()`).length - 1).toBe(2);
  });

  it("the swatch footer hook routes native to the native polish and legacy to the legacy guard and polish", () => {
    const hook = php.slice(php.indexOf("add_action( 'wp_footer', function(){\n        $native = function_exists( 'ccpatio_hub_w3d_is_native' )"));
    const hookBody = hook.slice(0, hook.indexOf("}, 33 );"));
    expect(hookBody).toContain("ccpatio_hub_try_action( 'ccpatio_hub_v1816_ux_polish' );");
    expect(hookBody).toContain("ccpatio_hub_try_action( 'ccpatio_hub_legacy_w3d_swatch_guard' );");
    expect(php).toContain("                ccpatio_hub_v1816_ux_polish_native();\n                return;");
    expect(php).toContain("add_action( 'wp_footer', function(){ ccpatio_hub_try_action( 'ccpatio_hub_w3d_apply_texture_guard' ); }, 34 );");
  });

  it("the W3D frame highlight invariant sits directly above the swatch footer hook, in domain language", () => {
    const hookAt = php.indexOf("add_action( 'wp_footer', function(){\n        $native = function_exists( 'ccpatio_hub_w3d_is_native' )");
    const start = php.lastIndexOf("/*\n * W3D frame highlight invariant", hookAt);
    expect(start).toBeGreaterThan(-1);
    const comment = php.slice(start, php.indexOf("*/", start) + 2);
    expect(php.slice(start + comment.length, hookAt)).toBe("\n");
    for (const needle of [
      "W3DViewer.selectMaterialTarget",
      "0xd89b2b",
      "shared frame material",
      "twice per swatch pick",
      "click handler",
      "change handler",
      "applySwatchTexture / clearMaterialHighlight",
      "wrapper, guard, dedupe or new W3D mode must preserve that clear path",
    ]) {
      expect(comment).toContain(needle);
    }
    expect(comment).not.toMatch(/\bv?1\.8\.\d+|\bphase\b|\bstage\b|\bpr\s*#?\d/i);
  });
});
