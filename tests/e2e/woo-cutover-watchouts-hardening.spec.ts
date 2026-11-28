import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Static Playwright smoke for woo-cutover-watchouts-hardening.
 * Runtime provision/harvest covered by vitest + qa:lifecycle.
 */
test.describe("woo-cutover-watchouts-hardening · static contracts", () => {
  test("phase modules and harvest route are present", async () => {
    const root = process.cwd();
    const files = [
      "src/server/ecommerce/woo-store-provisioner.ts",
      "src/server/ecommerce/woo-harvest-3d.ts",
      "src/app/api/ecommerce/woo-harvest-3d/route.ts",
      "src/server/woocommerce/woo-catalog-sync.ts",
      "src/server/shipping/woo-shipping-plugin-zip.ts",
      "src/components/shipping/ShippingTaxjarConsole.tsx",
      "tests/woo-cutover-watchouts-hardening.test.ts",
    ];
    for (const f of files) {
      expect(readFileSync(join(root, f), "utf8").length).toBeGreaterThan(100);
    }
  });

  test("provisioner rejects Vercel/localhost webhook hosts and paginates products", async () => {
    const src = readFileSync(
      join(process.cwd(), "src/server/ecommerce/woo-store-provisioner.ts"),
      "utf8",
    );
    expect(src).toContain("isEphemeralOrLocalOrigin");
    expect(src).toContain("hasExactCanonicalDeliveryUrl");
    expect(src).toContain("paginateWooProducts");
    // Must not issue Woo exact-match SKU prefix queries (comments mentioning FIN- are fine).
    expect(src).not.toMatch(/\/products\?[^`"'\\\n]*sku=FIN-/);
    expect(src).toContain('method_id: "ccpatio_hub_shipping"');
    expect(src).toContain("put_method_settings");
  });

  test("UI harvest + partner hide + PHP heal contracts", async () => {
    const ui = readFileSync(
      join(process.cwd(), "src/components/shipping/ShippingTaxjarConsole.tsx"),
      "utf8",
    );
    expect(ui).toContain("Pull 3D (.glb) Models from WooCommerce");
    expect(ui).toContain("/api/ecommerce/woo-harvest-3d");

    const partner = readFileSync(
      join(process.cwd(), "src/app/partner/primeview-handoff/PartnerHandoffClient.tsx"),
      "utf8",
    );
    expect(partner).toContain("allowHarvest3d={false}");

    const php = readFileSync(
      join(process.cwd(), "src/server/shipping/woo-shipping-plugin-zip.ts"),
      "utf8",
    );
    expect(php).toContain("Healed webhook");
    expect(php).toContain("_ccpatio_superseded_sku");
    expect(php).toContain(".vercel.app");
  });
});
