import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Static Playwright smoke for woo-auto-provision-and-apf-guard.
 * Authenticated GHL iframe E2E is covered by vitest + qa:lifecycle.
 */
test.describe("woo-auto-provision-and-apf-guard · static contracts", () => {
  test("phase modules and routes are present", async () => {
    const root = process.cwd();
    const files = [
      "src/server/ecommerce/woo-store-provisioner.ts",
      "src/app/api/ecommerce/woo-provision/route.ts",
      "src/server/shipping/woo-shipping-plugin-zip.ts",
      "src/components/shipping/ShippingTaxjarConsole.tsx",
      "tests/woo-auto-provision-and-apf-guard.test.ts",
    ];
    for (const f of files) {
      expect(readFileSync(join(root, f), "utf8").length).toBeGreaterThan(100);
    }
  });

  test("plugin PHP preserves shipping + Pull & Sync and adds Auto-Configure + APF guard", async () => {
    const php = readFileSync(
      join(process.cwd(), "src/server/shipping/woo-shipping-plugin-zip.ts"),
      "utf8",
    );
    expect(php).toContain("WC_CCPatio_Hub_Shipping_Method");
    expect(php).toContain("Pull & Sync Certified Finishes + Products from CC Patio Hub");
    expect(php).toContain("1-Click Auto-Configure Store Settings, Webhooks, Shipping Zone & TaxJar Flags");
    expect(php).toContain("_ccpatio_cushion_sku");
    expect(php).toContain("big_image_size_threshold");
  });

  test("Store Readiness UI is wired into shared shipping console", async () => {
    const ui = readFileSync(
      join(process.cwd(), "src/components/shipping/ShippingTaxjarConsole.tsx"),
      "utf8",
    );
    expect(ui).toMatch(/WooCommerce Store Readiness &amp; 1-Click Auto-Provision/);
    expect(ui).toContain("store-readiness");
    expect(ui).toContain("/api/ecommerce/woo-provision");
  });
});
