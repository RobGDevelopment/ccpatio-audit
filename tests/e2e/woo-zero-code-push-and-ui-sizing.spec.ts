import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Static Playwright smoke for woo-zero-code-push-and-ui-sizing.
 * Full authenticated GHL iframe E2E is covered by vitest source contracts + qa:lifecycle.
 */
test.describe("woo-zero-code-push-and-ui-sizing · static contracts", () => {
  test("phase modules and routes are present", async () => {
    const root = process.cwd();
    const files = [
      "src/server/ecommerce/pattern-repeat-ui.ts",
      "src/server/ecommerce/website-families.ts",
      "src/server/ecommerce/storefront-product-mint.ts",
      "src/server/ecommerce/woo-pull-feed.ts",
      "src/app/api/ecommerce/woo-pull-feed/route.ts",
      "src/app/embed/admin/master-catalog/ecommerce/WebsiteFamilyCards.tsx",
      "src/app/embed/admin/master-catalog/ecommerce/NewStorefrontProductModal.tsx",
      "tests/woo-zero-code-push-and-ui-sizing.test.ts",
    ];
    for (const f of files) {
      expect(readFileSync(join(root, f), "utf8").length).toBeGreaterThan(100);
    }
  });

  test("shipping plugin PHP advertises Hub Sync pull", async () => {
    const php = readFileSync(
      join(process.cwd(), "src/server/shipping/woo-shipping-plugin-zip.ts"),
      "utf8",
    );
    expect(php).toContain("WC_CCPatio_Hub_Shipping_Method");
    expect(php).toContain("Pull & Sync Certified Finishes + Products from CC Patio Hub");
    expect(php).toContain("/api/ecommerce/woo-pull-feed");
  });
});
