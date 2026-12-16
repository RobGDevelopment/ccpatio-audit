/**
 * v1.8.6 zero-trust-sync-cart: baked-plugin guards, `php -l`, and the PHP stub-runtime harness
 * (scripts/ops/plugin-php-harness.php) on php:8.2-cli / php:8.3-cli when Docker is available.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_PLUGIN_VERSION,
  buildCcpatioHubShippingPhp,
  hubShippingPhpHasV186ZeroTrust,
} from "@/server/shipping/woo-shipping-plugin-zip";
import { EXPECTED_HUB_VERSION } from "./helpers/expected-hub-version";

const HARNESS_SRC = path.resolve(process.cwd(), "scripts", "ops", "plugin-php-harness.php");

function commandWorks(cmd: string, args: string[]): boolean {
  try {
    const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 15_000, windowsHide: true });
    return !r.error && r.status === 0;
  } catch {
    return false;
  }
}

const HAS_LOCAL_PHP = commandWorks("php", ["-v"]);
// `docker info` (not `--version`) proves the daemon is reachable.
const HAS_DOCKER = commandWorks("docker", ["info", "--format", "{{.ServerVersion}}"]);

type HarnessCheck = { name: string; pass: boolean; detail: string };
type HarnessResult = {
  status: string;
  pass: boolean;
  total: number;
  failed: number;
  php: string;
  checks: HarnessCheck[];
};

function parseHarness(stdout: string): HarnessResult {
  return JSON.parse(stdout) as HarnessResult;
}

describe("plugin v1.8.6 — zero-trust sync + cart", () => {
  let workDir = "";
  let bakedPath = "";
  let baked = "";

  beforeAll(() => {
    baked = buildCcpatioHubShippingPhp({
      hubUrl: "https://hub.ccpatio.com",
      sharedSecret: "verify-secret",
    });
    workDir = mkdtempSync(path.join(tmpdir(), "ccpatio-v186-"));
    mkdirSync(workDir, { recursive: true });
    bakedPath = path.join(workDir, "ccpatio-hub-shipping.php");
    writeFileSync(bakedPath, baked, "utf8");
    // Harness is copied next to the baked file so a single bind-mount serves Docker.
    copyFileSync(HARNESS_SRC, path.join(workDir, "plugin-php-harness.php"));
  });

  afterAll(() => {
    if (workDir) rmSync(workDir, { recursive: true, force: true });
  });

  it("ships v1.8.13 / airgap-a2-ux-polish (v1.8.6 contract + $25 floor) and passes hubShippingPhpHasV186ZeroTrust", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe(EXPECTED_HUB_VERSION);
    expect(HUB_SHIPPING_PLUGIN_BUILD).toBe("airgap-a2-ux-polish");
    expect(hubShippingPhpHasV186ZeroTrust()).toBe(true);
    expect(hubShippingPhpHasV186ZeroTrust(baked)).toBe(true);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(baked).toContain(`define( 'CCPATIO_HUB_SHIPPING_VERSION', '${HUB_SHIPPING_PLUGIN_VERSION}' );`);
  });

  it("contains the key v1.8.6 guard strings", () => {
    expect(baked).toContain("try_filter_commerce_guard");
    expect(baked).toContain("FeaturesUtil");
    expect(baked).toContain("FeaturesUtil::declare_compatibility");
    expect(baked).toContain("unwind_hub_addon_delta");
    // Quote timeouts: 10s primary default + 5s single retry.
    expect(baked).toContain("get_option( 'timeout_sec', 10 )");
    expect(baked).toContain("'timeout' => 5");
    expect(baked).toContain("data-arm-count");
    expect(baked).toContain("Pass 2");
    expect(baked).toContain("1 === count( $matches )");
    expect(baked).toContain("write_commerce_mode_meta");
    expect(baked).toContain("allowZeroRate");
    expect(baked).toContain("ccpatio_hub_addon_is_single_qty");
    expect(baked).toContain("FIN-ESY-MIS-ARMS");
    expect(baked).toContain('data-single-qty="');
    // Timeout / transport failures must never produce a $0 rate.
    expect(baked).toMatch(/add_emergency_checkout_rates\(\s*true,\s*\$reason,\s*false\s*\)/);
    // Look-Ahead 1.4 Concierge hold CTA (verified Scottsdale DID, never markdown 480-630-3629).
    expect(baked).toContain("ccpatio_last_ship_hold_code");
    expect(baked).toContain("woocommerce_no_shipping_available_html");
    expect(baked).toContain("woocommerce_cart_no_shipping_available_html");
    expect(baked).toContain("QUOTE_TRANSIENT_ERROR");
    expect(baked).toContain("CONCIERGE_");
    expect(baked).toContain("480-949-4500");
    expect(baked).not.toContain("480-630-3629");
    // Look-Ahead 2 optional options[] / Gray|Tan choice (inert while enabled:false).
    expect(baked).toContain("ccpatio_addon_choice");
    expect(baked).toContain("ccpatio_hub_validate_addon_choice");
    expect(baked).toContain("_ccpatio_selected_addons_v2");
    expect(baked).toContain("ccpatio-addon-choice-sel");
  });

  it.skipIf(!HAS_LOCAL_PHP)("baked PHP passes local `php -l`", () => {
    const r = spawnSync("php", ["-l", bakedPath], { encoding: "utf8", timeout: 60_000, windowsHide: true });
    expect(r.stdout + r.stderr).toContain("No syntax errors detected");
    expect(r.status).toBe(0);
  });

  it.skipIf(!HAS_LOCAL_PHP)("harness passes locally (lint + static + runtime stubs)", () => {
    const r = spawnSync(
      "php",
      [HARNESS_SRC, `--php-file=${bakedPath}`, "--runtime-check"],
      { encoding: "utf8", timeout: 120_000, windowsHide: true },
    );
    const out = parseHarness(r.stdout);
    const failures = out.checks.filter((c) => !c.pass);
    expect(failures).toEqual([]);
    expect(out.status).toBe("PASS");
    expect(r.status).toBe(0);
  });

  if (!HAS_LOCAL_PHP) {
    console.warn(
      "[plugin-v186] local `php` not found: skipping local php -l (Docker lint below, if available).",
    );
  }
  if (!HAS_DOCKER) {
    console.warn("[plugin-v186] docker unavailable: skipping php:8.2-cli / php:8.3-cli harness runs.");
  }

  for (const image of ["php:8.2-cli", "php:8.3-cli"] as const) {
    it.skipIf(!HAS_DOCKER)(
      `${image}: php -l + harness --runtime-check on baked plugin`,
      () => {
        const r = spawnSync(
          "docker",
          [
            "run",
            "--rm",
            "-v",
            `${workDir}:/work:ro`,
            image,
            "php",
            "/work/plugin-php-harness.php",
            "--php-file=/work/ccpatio-hub-shipping.php",
            "--runtime-check",
          ],
          { encoding: "utf8", timeout: 280_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
        );
        expect(r.error, String(r.error)).toBeUndefined();
        const out = parseHarness(r.stdout);
        const failures = out.checks.filter((c) => !c.pass);
        expect(failures).toEqual([]);
        expect(out.status).toBe("PASS");
        expect(out.checks.find((c) => c.name === "php -l")?.pass).toBe(true);
        expect(out.checks.some((c) => c.name.startsWith("runtime:"))).toBe(true);
        expect(out.php.startsWith(image.replace("php:", "").replace("-cli", ""))).toBe(true);
        expect(r.status).toBe(0);
      },
      300_000,
    );
  }

  it.skipIf(!HAS_DOCKER)(
    "harness exits non-zero on a lint failure",
    () => {
      const bad = path.join(workDir, "broken.php");
      writeFileSync(bad, "<?php\nfunction oops( {\n", "utf8");
      const r = spawnSync(
        "docker",
        [
          "run",
          "--rm",
          "-v",
          `${workDir}:/work:ro`,
          "php:8.2-cli",
          "php",
          "/work/plugin-php-harness.php",
          "--php-file=/work/broken.php",
        ],
        { encoding: "utf8", timeout: 120_000, windowsHide: true },
      );
      expect(r.status).toBe(1);
      expect(parseHarness(r.stdout).status).toBe("FAIL");
    },
    150_000,
  );
});
