/**
 * Hotfix v1.8.1: woo-pull-feed cold-start 504 resilience + plugin batch=6
 * with automatic 502/503/504/timeout exponential retry.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_PLUGIN_VERSION,
  hubShippingPhpHasV176EscapeAndPaginatedPull,
} from "@/server/shipping/woo-shipping-plugin-zip";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

describe("Plugin v1.8.1 metadata + 504 resilience contracts", () => {
  it("ships Version 1.8.1 with limit=6 and exponential Hub retry", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe("1.8.1");
    const php = CCPATIO_HUB_SHIPPING_PHP;
    expect(php).toContain("Version: 1.8.1");
    expect(php).toContain("define( 'CCPATIO_HUB_SHIPPING_VERSION', '1.8.1' )");
    expect(CCPATIO_HUB_SHIPPING_README).toContain("Stable tag: 1.8.1");
    expect(php).toContain("var limit = 6;");
    expect(php).not.toContain("var limit = 12;");
    expect(php).toContain("paginated v1.8.1");
    expect(php).toContain("RETRY_DELAYS_MS = [2000, 4000, 8000]");
    expect(php).toContain("isRetryablePullFailure");
    expect(php).toContain("Hub pull failed HTTP (502|503|504)");
    expect(php).toContain("$hub_retry_delays = array( 2, 4, 8 )");
    expect(php).toContain("in_array( $code, array( 502, 503, 504 ), true )");
    expect(hubShippingPhpHasV176EscapeAndPaginatedPull(php)).toBe(true);
  });

  it("console + portal stamp v1.8.1 download CTAs", () => {
    const consoleUi = read("src/components/shipping/ShippingTaxjarConsole.tsx");
    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    const partner = read("src/app/partner/primeview-handoff/PartnerHandoffClient.tsx");
    expect(consoleUi).toContain("Download ccpatio-hub-shipping.zip (v1.8.1)");
    expect(portal).toContain("plugin v1.8.1");
    expect(portal).toContain("Pull & Sync (v1.8.1)");
    expect(partner).toContain("ccpatio-hub-shipping.zip (v1.8.1)");
  });
});

describe("woo-pull-feed cold-path page-scoped hydration", () => {
  it("route keeps maxDuration=60 and emits timing header", () => {
    const route = read("src/app/api/ecommerce/woo-pull-feed/route.ts");
    expect(route).toContain("export const maxDuration = 60");
    expect(route).toContain("X-CCPatio-Pull-Feed-Ms");
    expect(route).toContain("limit=6");
  });

  it("feed uses substrate cache + page-scoped FGC/ship maps for paginated pulls", () => {
    const feed = read("src/server/ecommerce/woo-pull-feed.ts");
    const ssot = read("src/server/ecommerce/catalog-ssot.ts");
    expect(feed).toContain("loadCatalogSsotIndexMaps");
    expect(feed).toContain("loadCatalogSsotPageMaps");
    expect(feed).toContain("loadPullFeedSubstrate");
    expect(feed).toContain("clearWooPullFeedSubstrateCache");
    expect(feed).toContain("PULL_FEED_SUBSTRATE_TTL_MS");
    expect(feed).toContain("usePageScoped");
    expect(ssot).toContain("export async function loadCatalogSsotIndexMaps");
    expect(ssot).toContain("export async function loadCatalogSsotPageMaps");
    expect(ssot).toContain("inArray(finished_goods_catalog.global_sku");
    expect(feed).not.toMatch(/await resolveProductSSOT\(/);
  });
});
