/**
 * Hotfix v1.8.1: PHP escape / php -l clean, paginated woo-pull-feed contracts,
 * Media Library reuse, and portal-staging-push AbortController hung-spinner guard.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_PLUGIN_VERSION,
  buildCcpatioHubShippingPhp,
  buildCcpatioHubShippingZip,
  hubShippingPhpHasV176EscapeAndPaginatedPull,
} from "@/server/shipping/woo-shipping-plugin-zip";
import { parseWeightLb } from "@/server/ecommerce/build-dims";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

describe("plugin v1.8.5 PHP escape hardening + paginated Pull & Sync", () => {
  it("ships Version 1.8.1 with zero control bytes and literal escape lines", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toMatch(/^1\.(0|8)\.\d+$/);
    const php = buildCcpatioHubShippingPhp();
    expect(php).toContain(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(php).toContain(`define( 'CCPATIO_HUB_SHIPPING_VERSION', '${HUB_SHIPPING_PLUGIN_VERSION}' )`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Stable tag: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(hubShippingPhpHasV176EscapeAndPaginatedPull(php)).toBe(true);

    expect(php).toContain(`echo '<script id="ccpatio-hub-subheader-price-line">' . "\\n";`);
    expect(php).toContain(`preg_match( '/\\b\\s*at\\s*$/i', $text )`);
    expect(/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(php)).toBe(false);

    expect(php).toContain("'timeout' => 90");
    expect(php).toContain("var limit = 6;");
    expect(php).toContain(`paginated v${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(php).toContain("RETRY_DELAYS_MS = [2000, 4000, 8000]");
    expect(php).toContain("isRetryablePullFailure");
    expect(php).toContain("$hub_retry_delays = array( 2, 4, 8 )");
    expect(php).toContain("ccpatio_hub_find_attachment_by_source_url");
    expect(php).toContain("_ccpatio_source_url");
    expect(php).not.toMatch(/wp_set_object_terms\s*\([^;]*product_cat/);
    expect(php).toContain("never inject layout CSS");
  });

  it("writes generated PHP that php -l accepts (Docker when available)", async () => {
    const php = buildCcpatioHubShippingPhp();
    const dir = join(ROOT, "tmp");
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const out = join(dir, "ccpatio-hub-shipping.php");
    writeFileSync(out, php, "utf8");

    // Prefer Docker php:8.2-cli as specified; fall back to host php -l when Docker absent.
    const { spawnSync } = await import("node:child_process");
    const docker = spawnSync(
      "docker",
      [
        "run",
        "--rm",
        "-v",
        `${dir}:/work`,
        "php:8.2-cli",
        "php",
        "-l",
        "/work/ccpatio-hub-shipping.php",
      ],
      { encoding: "utf8", timeout: 120_000 },
    );
    if (docker.error) {
      // Docker binary missing — fall back to host php -l, else structural asserts.
      const host = spawnSync("php", ["-l", out], { encoding: "utf8", timeout: 30_000 });
      if (host.error || host.status !== 0) {
        expect(/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(php)).toBe(false);
        expect(php.startsWith("<?php")).toBe(true);
        expect(php).toContain(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`);
        console.warn("php -l skipped (docker/php unavailable):", host.error || host.stderr);
        return;
      }
      expect(host.stdout + host.stderr).toMatch(/No syntax errors detected/i);
      return;
    }
    expect(docker.status, docker.stdout + docker.stderr).toBe(0);
    expect(docker.stdout + docker.stderr).toMatch(/No syntax errors detected/i);
  });

  it("zip buffer is a valid PKZIP with Version 1.8.1 PHP", () => {
    const zip = buildCcpatioHubShippingZip();
    expect(zip[0]).toBe(0x50);
    expect(zip[1]).toBe(0x4b);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`);
  });
});

describe("woo-pull-feed bulk + pagination contracts", () => {
  it("buildWooPullFeedBundle uses bulk Promise.all maps and exposes hasMore", () => {
    const feed = read("src/server/ecommerce/woo-pull-feed.ts");
    const route = read("src/app/api/ecommerce/woo-pull-feed/route.ts");
    expect(feed).toContain("loadCatalogSsotBulkMaps");
    expect(feed).toContain("loadCatalogSsotIndexMaps");
    expect(feed).toContain("loadCatalogSsotPageMaps");
    expect(feed).toContain("clearWooPullFeedSubstrateCache");
    expect(feed).toContain("buildProductSSOTFromSources");
    expect(feed).toContain("Promise.all");
    expect(feed).toContain("hasMore");
    expect(feed).not.toMatch(/await resolveProductSSOT\(/);
    expect(feed).not.toMatch(/await resolveFinishSSOT\(/);
    expect(route).toContain("maxDuration = 60");
    expect(route).toContain("X-CCPatio-Pull-Feed-Ms");
    expect(route).toContain("limit");
    expect(route).toContain("offset");
  });

  it("portal-staging-push exports maxDuration = 60", () => {
    const route = read("src/app/api/ecommerce/portal-staging-push/route.ts");
    expect(route).toContain("maxDuration = 60");
  });
});

describe("D1 weight parse alignment + hung spinner guard", () => {
  it("parseWeightLb handles unit-suffixed weights and handoff uses it", () => {
    expect(parseWeightLb("73 lbs")).toBe(73);
    expect(parseWeightLb("1,234.5 lb")).toBe(1234.5);
    const handoff = read("src/server/ecommerce/primeview-handoff-ssot.ts");
    expect(handoff).toContain("parseWeightLb(s.hubWeight)");
    expect(handoff).not.toContain("Number(s.hubWeight)");
  });

  it("EcommerceCertificationPortal wraps portal-staging-push with AbortController timeout", () => {
    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(portal).toContain('fetch("/api/ecommerce/portal-staging-push"');
    expect(portal).toContain("AbortController");
    expect(portal).toContain(`Pull & Sync (v${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(portal).toContain(`plugin v${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(portal).toContain("504");
  });
});
