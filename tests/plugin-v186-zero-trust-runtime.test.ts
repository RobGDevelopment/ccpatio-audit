/**
 * Plugin v1.8.6 zero-trust RUNTIME proof (complements tests/plugin-v186-zero-trust.test.ts).
 *
 * Executes scripts/ops/plugin-php-harness-v186.php inside php:8.2-cli and php:8.3-cli with the
 * baked plugin mounted. The harness `include`s the real plugin (hooks stubbed) and exercises:
 * try_filter_closed, arm counts, WAPF (+$) label normalisation, commerce-mode ringfence and
 * idempotent cart pricing. Also contract-asserts the baked PHP and runs `php -l` on both images.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_PLUGIN_VERSION,
  buildCcpatioHubShippingPhp,
  hubShippingPhpHasV186ZeroTrust,
} from "@/server/shipping/woo-shipping-plugin-zip";
import { EXPECTED_HUB_VERSION, EXPECTED_BUILD } from "./helpers/expected-hub-version";

const ROOT = process.cwd();
const HARNESS_NAME = "plugin-php-harness-v186.php";
const HARNESS_SRC = join(ROOT, "scripts", "ops", HARNESS_NAME);
const WORK_DIR = join(ROOT, "tmp", "plugin-v186-runtime");

const baked = buildCcpatioHubShippingPhp({
  hubUrl: "https://hub.ccpatio.com",
  sharedSecret: "v186-runtime-secret",
});

/** Slice a PHP function (declaration → matching brace) from the plugin source. */
function slicePhpFn(php: string, name: string): string {
  const start = php.indexOf(`\nfunction ${name}(`);
  if (start < 0) return "";
  let depth = 0;
  let started = false;
  for (let i = start; i < php.length; i += 1) {
    const ch = php[i];
    if (ch === "{") {
      depth += 1;
      started = true;
    } else if (ch === "}") {
      depth -= 1;
      if (started && depth === 0) return php.slice(start, i + 1);
    }
  }
  return php.slice(start);
}

function dockerReady(): boolean {
  const r = spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], {
    encoding: "utf8",
    timeout: 30_000,
  });
  return !r.error && r.status === 0;
}

const DOCKER = dockerReady();
const PHP_IMAGES = ["php:8.2-cli", "php:8.3-cli"] as const;

function stageWorkDir(): string {
  if (!existsSync(WORK_DIR)) mkdirSync(WORK_DIR, { recursive: true });
  writeFileSync(join(WORK_DIR, "ccpatio-hub-shipping.php"), baked, "utf8");
  copyFileSync(HARNESS_SRC, join(WORK_DIR, HARNESS_NAME));
  return WORK_DIR;
}

function dockerPhp(image: string, args: string[], env: Record<string, string> = {}) {
  const dir = stageWorkDir();
  const envArgs = Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  return spawnSync("docker", ["run", "--rm", ...envArgs, "-v", `${dir}:/work`, image, "php", ...args], {
    encoding: "utf8",
    timeout: 180_000,
  });
}

describe("plugin v1.8.6 — metadata + helper", () => {
  it("ships 1.8.7 (v1.8.6 zero-trust contract + $25 floor) with 1.8.7-zero-trust meta stamp", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe(EXPECTED_HUB_VERSION);
    expect(HUB_SHIPPING_PLUGIN_BUILD).toBe("airgap-a2-ux-polish");
    expect(baked).toContain(`Version: ${EXPECTED_HUB_VERSION}`);
    expect(baked).toContain(`define( 'CCPATIO_HUB_SHIPPING_VERSION', '${EXPECTED_HUB_VERSION}' );`);
    expect(baked).toContain(`CC Patio Build: ${HUB_SHIPPING_PLUGIN_BUILD}`);
    expect(baked).toContain(`meta name="x-ccpatio-hub-build" content="${EXPECTED_HUB_VERSION}-${EXPECTED_BUILD}"`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Stable tag: ${EXPECTED_HUB_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_README).toMatch(/v1\.8\.9 \(mia-visual-hub-single-addon-ssot\)/);
    expect(CCPATIO_HUB_SHIPPING_README).toMatch(/v1\.8\.8 \(zero-trust/);
    expect(CCPATIO_HUB_SHIPPING_README).toMatch(/v1\.8\.6 \(zero-trust/);
  });

  it("hubShippingPhpHasV186ZeroTrust() is true", () => {
    expect(hubShippingPhpHasV186ZeroTrust(baked)).toBe(true);
  });
});

describe("plugin v1.8.6 — contract assertions on baked PHP", () => {
  it("commerce gates fail closed (try_filter_closed / commerce_guard); display filters stay fail-open", () => {
    expect(baked).toContain("function ccpatio_hub_try_filter_closed");
    expect(baked).toContain("function ccpatio_hub_try_filter(");
    expect(baked).toMatch(
      /ccpatio_hub_try_filter_(?:closed|commerce_guard)\( 'ccpatio_hub_showroom_is_purchasable'/,
    );
    expect(baked).toMatch(
      /ccpatio_hub_try_filter_(?:closed|commerce_guard)\( 'ccpatio_hub_showroom_block_add_to_cart'/,
    );
    expect(baked).not.toContain("ccpatio_hub_try_filter( 'ccpatio_hub_showroom_is_purchasable'");
    expect(baked).toContain("ccpatio_hub_try_filter( 'ccpatio_hub_showroom_price_html'");
    const guard =
      slicePhpFn(baked, "ccpatio_hub_try_filter_commerce_guard") ||
      slicePhpFn(baked, "ccpatio_hub_try_filter_closed");
    expect(guard).toContain("return false;");
    expect(guard).toMatch(/catch \( \\?Throwable/);
  });

  it("store_api_compat + _ccpatio_addons_priced idempotency markers", () => {
    expect(baked).toContain("store_api_compat");
    expect(baked).toContain("woocommerce_store_api_cart_errors");
    expect(baked).toContain("woocommerce_before_calculate_totals");
    const pricing = slicePhpFn(baked, "ccpatio_hub_apply_addons_cart_pricing");
    expect(pricing).toContain("_ccpatio_addons_priced");
    expect(pricing).toContain("_ccpatio_base_price");
  });

  it("Chaise Arms / Casters / Frame Upgrade are single-qty checkbox-only (no .ccpatio-addon-qty number)", () => {
    expect(baked).toContain("function ccpatio_hub_addon_is_single_qty");
    expect(baked).toContain("FIN-ESY-MIS-ARMS");
    expect(baked).toContain('data-single-qty="');
    expect(baked).toContain("NEVER emit type=number .ccpatio-addon-qty");
    const render = slicePhpFn(baked, "ccpatio_hub_render_storefront_addons");
    expect(render).toContain("ccpatio_hub_addon_is_single_qty");
    expect(render).toContain('$single_qty');
    expect(render).toMatch(/\$is_per_arm && \$arm_count <= 0/);
    const add = slicePhpFn(baked, "ccpatio_hub_add_cart_item_addons");
    expect(add).toContain("ccpatio_hub_addon_is_single_qty");
    expect(add).toMatch(/\$qty\s*=\s*1/);
    const pricing = slicePhpFn(baked, "ccpatio_hub_apply_addons_cart_pricing");
    expect(pricing).toContain("ccpatio_hub_addon_is_single_qty");
    expect(baked).toContain("FeaturesUtil::declare_compatibility");
    expect(baked).toContain("custom_order_tables");
    expect(baked).toContain("cart_checkout_blocks");
  });

  it("armless 19X23 / ottoman / pillow parity in arm count", () => {
    const arm = slicePhpFn(baked, "ccpatio_hub_arm_count_for_addon");
    expect(arm).toContain("FIN-TAY-DIN-CHA-19X23");
    expect(arm).toContain("19X23");
    expect(arm).toContain("-OTT");
    expect(arm).toContain("(CAB|SQB|LMB)");
  });

  it("WAPF (+$…) suffix is stripped before allowlist match and never prunes a field to zero", () => {
    const norm = slicePhpFn(baked, "ccpatio_hub_normalize_fabric_choice_label");
    expect(norm).toContain("\\$[0-9,.]");
    const prune = slicePhpFn(baked, "ccpatio_hub_prune_wapf_fabrics_to_hub_roster");
    expect(
      prune.includes("\\$[0-9,.]") || prune.includes("ccpatio_hub_normalize_fabric_choice_label("),
    ).toBe(true);
    expect(prune).toMatch(/never prune a required WAPF field down to 0 choices/);
    expect(prune).toContain("empty( $kept )");
  });

  it("finish SKU resolver has no ambiguous substring Pass-2 binding", () => {
    const finish = slicePhpFn(baked, "ccpatio_hub_resolve_finish_sku");
    expect(finish.length).toBeGreaterThan(200);
    expect(finish).not.toMatch(/\b(?:stripos|strpos|str_contains)\s*\(\s*\$(?:dn|lower|clean|display)/);
    if (finish.includes("Pass 2:")) {
      // Allowed only as a single word-boundary match (never a guess).
      expect(finish).toContain("1 === count( $matches )");
      expect(finish).toContain("\\b");
    }
  });

  it("title adopt refuses candidates that own foreign variation SKUs (DAI-COLLIDE)", () => {
    const find = slicePhpFn(baked, "ccpatio_hub_find_variable_parent_by_title");
    expect(find).toContain("$allowed_child_skus");
    expect(find).toMatch(/\$foreign\s*=\s*true/);
    expect(baked).toContain("title adopt only when candidate owns no foreign variation SKUs");
  });

  it("Pull commerce-mode preservation: no silent ecommerce → showroom downgrade", () => {
    const flags = slicePhpFn(baked, "ccpatio_hub_apply_commerce_mode_flags");
    expect(flags).toContain("$allow_commerce_downgrade = false");
    expect(flags).toContain(
      "'ecommerce' === $existing && 'showroom_inquiry' === $mode && ! $allow_commerce_downgrade",
    );
    expect(flags).not.toContain("outofstock");
    const pull = slicePhpFn(baked, "ccpatio_hub_pull_sync_ajax");
    expect(pull).toContain("$_POST['allow_commerce_downgrade']");
    expect(pull).toContain("$json['allow_commerce_downgrade']");
    expect(pull).toContain("ccpatio_hub_apply_commerce_mode_flags( $product, $mode, $allow_commerce_downgrade )");
    expect(pull).toContain("ccpatio_hub_apply_commerce_mode_flags( $variation, $mode, $allow_commerce_downgrade )");
    expect(
      pull.includes("ccpatio_hub_write_commerce_mode_meta( $parent_id, $mode, $allow_commerce_downgrade )") ||
        pull.includes("update_post_meta( $parent_id, '_ccpatio_commerce_mode', $mode )"),
    ).toBe(true);
  });

  it("harness references every critical function and success tokens", () => {
    const harness = readFileSync(HARNESS_SRC, "utf8");
    for (const needle of [
      "ccpatio_hub_try_filter_closed",
      "ccpatio_hub_arm_count_for_addon",
      "ccpatio_hub_normalize_fabric_choice_label",
      "ccpatio_hub_apply_commerce_mode_flags",
      "ccpatio_hub_apply_addons_cart_pricing",
      "ccpatio_hub_addon_is_single_qty",
      "FIN-ESY-MIS-ARMS",
      "#30390",
      "#30885",
      "_ccpatio_addons_priced",
      "V186_HARNESS_OK",
      "SUITE_C_PHP_OK",
      "WC_Product_Simple",
      "WC_Product_Variable",
      "WC_Product_Variation",
      "Look-Ahead 1.4",
      "Look-Ahead 2",
      "ccpatio_hub_set_ship_hold",
      "ccpatio_addon_choice",
      "480-949-4500",
      "CONCIERGE_OVERSIZED_120",
      "QUOTE_TRANSIENT_ERROR",
    ]) {
      expect(harness, needle).toContain(needle);
    }
    for (const fn of [
      "ccpatio_hub_try_filter",
      "ccpatio_hub_try_filter_closed",
      "ccpatio_hub_arm_count_for_addon",
      "ccpatio_hub_normalize_fabric_choice_label",
      "ccpatio_hub_apply_commerce_mode_flags",
      "ccpatio_hub_apply_addons_cart_pricing",
    ]) {
      expect(baked, fn).toContain(`function ${fn}(`);
    }
  });
});

describe.skipIf(!DOCKER)("plugin v1.8.6 — Docker PHP proof (8.2 + 8.3)", () => {
  for (const image of PHP_IMAGES) {
    it(`php -l accepts baked plugin and harness on ${image}`, () => {
      stageWorkDir();
      for (const f of ["ccpatio-hub-shipping.php", HARNESS_NAME]) {
        const r = dockerPhp(image, ["-l", `/work/${f}`]);
        expect(r.error).toBeUndefined();
        expect(r.status, r.stdout + r.stderr).toBe(0);
        expect(r.stdout + r.stderr).toMatch(/No syntax errors detected/i);
      }
    });

    it(`harness (include mode) passes against baked PHP on ${image}`, () => {
      const r = dockerPhp(image, [`/work/${HARNESS_NAME}`]);
      const out = r.stdout + r.stderr;
      expect(r.error).toBeUndefined();
      expect(r.status, out).toBe(0);
      expect(out).toContain("SUITE_C_PHP_OK");
      expect(out).toContain("V186_HARNESS_OK");
      expect(out).not.toContain("[FAIL]");
      expect(out).toMatch(/harness_load_mode=(include|extract)/);
    });
  }

  it("harness extract mode (no plugin include) also passes on php:8.3-cli", () => {
    const r = dockerPhp("php:8.3-cli", [`/work/${HARNESS_NAME}`], { CCPATIO_HARNESS_MODE: "extract" });
    const out = r.stdout + r.stderr;
    expect(r.status, out).toBe(0);
    expect(out).toContain("harness_load_mode=extract");
    expect(out).toContain("V186_HARNESS_OK");
  });

  it("harness detects a regressed (fail-open / silent-downgrade) plugin via CCPATIO_BAKED_PHP", () => {
    const dir = stageWorkDir();
    const guardSrc =
      slicePhpFn(baked, "ccpatio_hub_try_filter_commerce_guard") ||
      slicePhpFn(baked, "ccpatio_hub_try_filter_closed");
    expect(guardSrc).toContain("return false;");
    const mutated = baked
      .replace(guardSrc, guardSrc.replaceAll("return false;", "return true;"))
      .replace("$allow_commerce_downgrade = false ) {", "$allow_commerce_downgrade = true ) {");
    expect(mutated).not.toBe(baked);
    writeFileSync(join(dir, "mutated-ccpatio-hub-shipping.php"), mutated, "utf8");
    const r = dockerPhp("php:8.2-cli", [`/work/${HARNESS_NAME}`], {
      CCPATIO_BAKED_PHP: "/work/mutated-ccpatio-hub-shipping.php",
    });
    const out = r.stdout + r.stderr;
    expect(r.status, out).not.toBe(0);
    expect(out).toContain("V186_HARNESS_FAIL");
    expect(out).toContain("[FAIL]");
  });
});
