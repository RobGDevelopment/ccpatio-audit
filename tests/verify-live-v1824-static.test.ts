/**
 * Static contract for the post-upload plugin release gate (scripts/audit/verify-live-v1824.ts):
 * GET-only with 8 s timeouts, dynamic swatch discovery (no fixed count), pinned PrimeView
 * fingerprints, and a runbook that names it as a required step after every plugin upload.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXPECTED_HUB_VERSION } from "./helpers/expected-hub-version";

const ROOT = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const verifier = read("scripts/audit/verify-live-v1824.ts");
const contract = read("tests/w3d-highlight-clear-contract.test.ts");
const harness = read("tests/helpers/w3d-highlight-harness.ts");
const runbook = read("docs/RUNBOOK.md");

describe("verify-live-v1824 · read-only rules", () => {
  it("refuses every non-GET, non-https, unknown host and wp-admin request, and self-tests that guard", () => {
    expect(verifier).toContain("globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {");
    expect(verifier).toContain('if (method !== "GET") {');
    expect(verifier).toContain('if (url.protocol !== "https:") {');
    expect(verifier).toContain("if (!ALLOWED_HOSTS.has(url.hostname)) {");
    expect(verifier).toMatch(/\\\/wp-admin\\\/\|\\\/wp-login\\\.php/);
    expect(verifier).toContain('for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {');
    expect(verifier).toContain("await selfTestFetchGuard();");
    // The browser leg aborts any non-GET request the page itself tries to make.
    expect(verifier).toContain('if (req.method() !== "GET"');
    expect(verifier).toContain("return route.abort();");
  });

  it("every fetch and navigation is bounded at 8 seconds and output goes through process.stdout.write", () => {
    const fetches = verifier.match(/\bfetch\(/g) ?? [];
    const timeouts = verifier.match(/signal: AbortSignal\.timeout\(8000\)/g) ?? [];
    // Every fetch( call (the guard passthrough is realFetch) carries its own timeout.
    expect(fetches.length).toBeGreaterThanOrEqual(4);
    expect(timeouts.length).toBe(fetches.length);
    expect(verifier).toContain('await page.goto(url, { waitUntil: "load", timeout: 8000 });');
    expect(verifier).toContain("process.stdout.write(`${line}\\n`);");
    expect(verifier).not.toMatch(/console\.(log|info|warn|error)/);
    expect(verifier).not.toMatch(/process\.env|dotenv|postgres|wp-json\/wc\//);
  });

  it("expects the current plugin build", () => {
    expect(verifier).toContain(`const EXPECTED_BUILD_PREFIX = "${EXPECTED_HUB_VERSION}-";`);
  });
});

describe("verify-live-v1824 · swatch highlight check", () => {
  it("discovers rendered frame swatches and checks each pick one second later on #27650", () => {
    expect(verifier).toContain('const PDP_PATH = "/product/bravada-sofa/";');
    expect(verifier).toContain("document.querySelectorAll('.w3d-target-frame .wapf-swatch')");
    expect(verifier).toContain("const MIN_FRAME_SWATCHES = 6;");
    expect(verifier).toContain("swatches.length >= MIN_FRAME_SWATCHES");
    expect(verifier).toContain('const CORE_FRAME_FINISHES = ["Black", "Bone", "Gray", "Beige", "Bronze", "White"] as const;');
    expect(verifier).toContain("discovered ${swatches.length} rendered frame swatches");
    expect(verifier).toContain("const SETTLE_MS = 1000;");
    expect(verifier).toContain("await page.waitForTimeout(SETTLE_MS);");
    expect(verifier).toContain('const pass = emissive === "#000000" && hl === 0 && yellow >= 0 && yellow < YELLOW_PCT_MAX;');
    expect(verifier).toContain("const YELLOW_PCT_MAX = 1.5;");
    expect(verifier).toContain('import { yellowPctFromPng } from "./canvas-yellow";');
    expect(verifier).toContain("const hm = inst.highlightedMaterials;");
    expect(verifier).toContain("process.exit(failed ? 1 : 0);");
  });

  it("the legacy verifier shares the same canvas yellow helper", () => {
    expect(read("scripts/audit/verify-live-v1815.ts")).toContain('import { yellowPctFromPng } from "./canvas-yellow";');
    expect(read("scripts/audit/canvas-yellow.ts")).toContain("if (r > 160 && g > 120 && b < 120 && r - b > 40 && g - b > 20) yellow++;");
  });

  it("no fixed swatch count anywhere in the live check or the behavioural contract", () => {
    for (const [name, src] of [
      ["verifier", verifier],
      ["contract", contract],
      ["harness", harness],
    ] as const) {
      expect(src, name).not.toMatch(/toHaveLength\(\s*6\s*\)/);
      expect(src, name).not.toMatch(/[=!]==\s*6\b/);
      expect(src, name).not.toMatch(/\btoBe\(\s*6\s*\)/);
    }
  });
});

describe("verify-live-v1824 · PrimeView fingerprint", () => {
  it("pins SHA-256 of viewer.js and frontend.js, matched by path with ?ver ignored", () => {
    expect(verifier).toContain('path: "/wp-content/plugins/pv-wc-3d-variation-viewer/assets/js/viewer.js",');
    expect(verifier).toContain('sha256: "8812451893b770fdd6ba59261626ac1c2f55df84ace4f214edbbf5d62261eecd",');
    expect(verifier).toContain('path: "/wp-content/plugins/pv-wc-3d-variation-viewer/assets/js/frontend.js",');
    expect(verifier).toContain('sha256: "0495dc64a625f8ba12e39368d7c6c14385a4165d347f593285e9e77634df8391",');
    expect(verifier).toContain("if (u.pathname === path && ALLOWED_HOSTS.has(u.hostname)) return u.toString();");
    expect(verifier).toContain('createHash("sha256").update(res.bytes).digest("hex")');
    expect(verifier).toContain(
      "PrimeView changed: re-run tests/w3d-highlight-clear-contract.test.ts and this swatch check",
    );
  });
});

describe("runbook names the release gate after every plugin upload", () => {
  it("documents the command as required", () => {
    expect(runbook).toContain("npx tsx scripts/audit/verify-live-v1824.ts");
    expect(runbook).toMatch(/required after every plugin upload/i);
  });
});
