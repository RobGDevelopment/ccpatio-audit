import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  applyKatanaSafetyLockLamp,
  classifySupabaseStackLamp,
  HUB_ACTIVE_STORAGE_BUCKETS,
} from "@/server/ecommerce/executive-stack-health";
import {
  countStaleTestDlqFailures,
  isStaleTestDlqFailure,
  resolveStaleTestArchiveAction,
  STALE_TEST_ZERO_BUTTON_LABEL,
} from "@/server/ecommerce/dlq-stale-test-pure";
import {
  bindSelectedRowNetDims,
  bindSelectedRowRetailPrice,
  FORBIDDEN_WP_ADMIN_CONFIGURE,
  HUB_MANAGED_BADGE,
  shapeLiveWooProductHydrate,
} from "@/server/ecommerce/drawer-live-woo-hydrate-pure";
import { HUB_SHIPPING_PLUGIN_VERSION as CLIENT_PLUGIN_VERSION } from "@/server/shipping/hub-shipping-plugin-version";
import { HUB_SHIPPING_PLUGIN_VERSION as ZIP_PLUGIN_VERSION } from "@/server/shipping/woo-shipping-plugin-zip";

const root = process.cwd();

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

describe("PR #24 drawer MSRP binding", () => {
  it("binds selected-row MSRP/dims and never falls back when selected is present", () => {
    expect(
      bindSelectedRowRetailPrice({
        selectedRetailPrice: "$2,450.00",
        parentRetailPrice: "$3,175.00",
      }),
    ).toBe("$2,450.00");
    expect(
      bindSelectedRowNetDims({
        selectedNetDims: '72" × 34" × 30"',
        parentNetDims: '84" × 34" × 30"',
      }),
    ).toBe('72" × 34" × 30"');
  });

  it("CustomerStorefrontPreview uses bind helpers + selected-row test ids", () => {
    const src = read(
      "src/app/embed/admin/master-catalog/ecommerce/CustomerStorefrontPreview.tsx",
    );
    expect(src).toContain("bindSelectedRowRetailPrice");
    expect(src).toContain("bindSelectedRowNetDims");
    expect(src).toContain('data-testid="storefront-preview-msrp"');
    expect(src).toContain("HUB_MANAGED_BADGE");
    expect(src).not.toContain(FORBIDDEN_WP_ADMIN_CONFIGURE);
  });
});

describe("PR #24 Hub Managed (no Configure in WP Admin)", () => {
  it("portal + drawer surfaces never contain Configure in WP Admin", () => {
    const files = [
      "src/app/embed/admin/master-catalog/ecommerce/CustomerStorefrontPreview.tsx",
      "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
      "src/app/embed/admin/master-catalog/ecommerce/ComparisonApprovalPanel.tsx",
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
    ];
    for (const f of files) {
      const src = read(f);
      expect(src).not.toContain(FORBIDDEN_WP_ADMIN_CONFIGURE);
    }
    expect(HUB_MANAGED_BADGE).toBe("Hub Managed");
    const drawer = read(
      "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
    );
    expect(drawer).toContain("HUB_MANAGED_BADGE");
    expect(drawer).toContain("drawer-live-woo-hydrate-pure");
    const preview = read(
      "src/app/embed/admin/master-catalog/ecommerce/CustomerStorefrontPreview.tsx",
    );
    expect(preview).toContain("{HUB_MANAGED_BADGE}");
  });
});

describe("PR #24 plugin download label v1.8.11", () => {
  it("binds ShippingTaxjarConsole download label to HUB_SHIPPING_PLUGIN_VERSION", () => {
    expect(ZIP_PLUGIN_VERSION).toBe("1.8.11");
    expect(CLIENT_PLUGIN_VERSION).toBe(ZIP_PLUGIN_VERSION);
    const consoleSrc = read("src/components/shipping/ShippingTaxjarConsole.tsx");
    expect(consoleSrc).toContain("hub-shipping-plugin-version");
    expect(consoleSrc).toContain("HUB_SHIPPING_PLUGIN_VERSION");
    expect(consoleSrc).toContain(
      "`Download ccpatio-hub-shipping.zip (v${HUB_SHIPPING_PLUGIN_VERSION})`",
    );
    expect(consoleSrc).not.toContain(
      "Download ccpatio-hub-shipping.zip (v1.8.8)",
    );
  });
});

describe("PR #24 LIVE WOO hydrate shaping", () => {
  it("shows Loading… then live name/price/status/variationCount", () => {
    expect(shapeLiveWooProductHydrate(null, { loading: true }).name).toBe(
      "Loading…",
    );
    const live = shapeLiveWooProductHydrate({
      name: "Bravada Loveseat",
      regular_price: "2450",
      status: "publish",
      variationCount: 2,
    });
    expect(live.regularPrice).toBe("$2450.00");
    expect(live.status).toBe("publish");
    expect(live.variationCount).toBe(2);
    expect(live.loading).toBe(false);
  });

  it("ComparisonApprovalPanel calls getLiveWooProductForDrawerAction", () => {
    const src = read(
      "src/app/embed/admin/master-catalog/ecommerce/ComparisonApprovalPanel.tsx",
    );
    expect(src).toContain("getLiveWooProductForDrawerAction");
    expect(src).toContain("Loading…");
  });
});

describe("PR #24 health classification", () => {
  it("probes active Hub buckets including cad-models", () => {
    expect(HUB_ACTIVE_STORAGE_BUCKETS).toContain("cad-models");
    expect(HUB_ACTIVE_STORAGE_BUCKETS).toContain("product-images");
    const healthy = classifySupabaseStackLamp({
      dbOk: true,
      bucketResults: [
        { id: "cad-models", ok: true, httpStatus: 200 },
        { id: "product-images", ok: true, httpStatus: 200 },
      ],
      finishAssetReady: 32,
    });
    expect(healthy.status).toBe("Healthy");
    expect(healthy.detail).toMatch(/cad-models/);
  });

  it("Katana safety lock paints amber Read-Only instead of Action Required", () => {
    const locked = applyKatanaSafetyLockLamp({
      lamp: "Action Required",
      downstreamMutationsEnabled: false,
      detail: "lastSyncedAt=never",
    });
    expect(locked.status).toBe("Degraded");
    expect(locked.detail).toContain("Read-Only (Safety Locked)");
  });

  it("staleTest === 0 disables archive button over accounting holds", () => {
    expect(
      isStaleTestDlqFailure({
        functionId: "qbo/sync-invoice",
        errorMessage: "QBO accounting hold",
      }),
    ).toBe(false);
    expect(
      isStaleTestDlqFailure({
        functionId: "woo/test-smoke",
        eventName: "TEST-SMOKE-dry-run",
        errorMessage: "stale test failure",
      }),
    ).toBe(true);
    expect(
      countStaleTestDlqFailures([
        { functionId: "qbo/ledger", errorMessage: "accounting hold" },
        { functionId: "katana/mo", errorMessage: "Katana hold" },
      ]),
    ).toBe(0);
    const action = resolveStaleTestArchiveAction(0);
    expect(action.disabled).toBe(true);
    expect(action.label).toBe(STALE_TEST_ZERO_BUTTON_LABEL);
    const strip = read(
      "src/app/embed/admin/master-catalog/ecommerce/ExecutiveStackHealthStrip.tsx",
    );
    expect(strip).toContain("a.disabled");
  });
});

describe("PR #24 interactive 3D in drawer preview", () => {
  it("CustomerStorefrontPreview mounts Preview 3D modal (no broken inline View 3D toggle)", () => {
    const src = read(
      "src/app/embed/admin/master-catalog/ecommerce/CustomerStorefrontPreview.tsx",
    );
    expect(src).toContain("storefront-preview-model-viewer");
    expect(src).toContain("storefront-preview-3d-modal");
    expect(src).toContain("Preview 3D");
    // PR #26: removed broken inline View 3D toggle (grey box / dead cube).
    expect(src).not.toContain("storefront-preview-3d-toggle");
    expect(src).not.toContain("3D Viewer · .glb linked");
  });
});
