/**
 * Woo checkout → GHL Opportunity / QBO ledger sync gates.
 *
 * Documents fail-closed modes, staging host cutover, and that Origin/created_via
 * does not block Path B ingress. Live mutations require explicit `*=live` env.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canMutateGhlEcom,
  getGhlEcomSyncMode,
} from "@/server/pipeline/ghl-ecom-sync-mode";
import {
  canPostToQbo,
  getLedgerMode,
} from "@/server/pipeline/ledger-mode";
import { getOrderPipelineMode } from "@/server/pipeline/mode";
import { normalizeWooHostname } from "@/server/woocommerce/woo-credentials-store";
import {
  buildHumanLineSnapshot,
  detectFulfillmentModeFromWoo,
} from "@/server/ghl/ecom-order-upsert";
import type { WooOrderWebhook } from "@/server/woocommerce/ingress.schema";
import {
  IRONWOOD_ACCENTS_ADDON_SKU,
  SLIDE_TABLE_UPGRADE_ADDON_SKU,
} from "@/server/ecommerce/storefront-addons";

const ROOT = process.cwd();

function readSrc(rel: string): string {
  return readFileSync(join(ROOT, rel), "utf8");
}

function baseOrder(overrides: Partial<WooOrderWebhook> = {}): WooOrderWebhook {
  return {
    id: 44001,
    status: "processing",
    currency: "USD",
    total: "2499.00",
    created_via: "checkout",
    billing: {
      first_name: "Test",
      last_name: "Buyer",
      email: "test.buyer@example.com",
      phone: "4805550100",
    },
    shipping_lines: [
      {
        method_id: "ccpatio_fedex_ltl_curbside",
        method_title: "FedEx LTL Curbside Freight",
      },
    ],
    line_items: [
      {
        id: 1,
        name: "Taylor Dining Chair",
        product_id: 88,
        quantity: 1,
        sku: "FIN-TAY-DIN-CHA-24X23",
        meta_data: [
          {
            key: "_ccpatio_addons_selected_json",
            value: JSON.stringify([
              {
                addonSku: IRONWOOD_ACCENTS_ADDON_SKU,
                quantity: 2,
                pricingMode: "per_arm",
              },
              { addonSku: SLIDE_TABLE_UPGRADE_ADDON_SKU, quantity: 1 },
            ]),
          },
        ],
      },
    ],
    meta_data: [],
    ...overrides,
  } as WooOrderWebhook;
}

describe("pipeline mode gates · fail closed", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("ORDER / GHL ecom / Woo+QBO ledger modes default to log (zero mutating side effects)", () => {
    expect(getGhlEcomSyncMode({})).toBe("log");
    expect(canMutateGhlEcom(getGhlEcomSyncMode({}))).toBe(false);
    expect(getLedgerMode("woo", {})).toBe("log");
    expect(getLedgerMode("qbo", {})).toBe("log");
    expect(canPostToQbo("woo", {})).toBe(false);
  });

  it("live mutations require exact live on both Woo and QBO ledger lanes", () => {
    vi.stubEnv("ORDER_PIPELINE_MODE", "live");
    const live = {
      ORDER_PIPELINE_MODE: "live",
      WOO_LEDGER_MODE: "live",
      QBO_LEDGER_MODE: "live",
      GHL_ECOM_SYNC_MODE: "live",
    };
    expect(getOrderPipelineMode()).toBe("live");
    expect(canMutateGhlEcom(getGhlEcomSyncMode(live))).toBe(true);
    expect(canPostToQbo("woo", live)).toBe(true);
    // PR #13.1: both legacy lane flags live without the ORDER master never POST.
    const { ORDER_PIPELINE_MODE: _order, ...lanesOnly } = live;
    expect(canPostToQbo("woo", lanesOnly)).toBe(false);
  });

  it("WOO_LEDGER_MODE=live alone is not enough to POST QBO (QBO lane must also be live)", () => {
    expect(
      canPostToQbo("woo", {
        WOO_LEDGER_MODE: "live",
        QBO_LEDGER_MODE: "log",
      }),
    ).toBe(false);
  });
});

describe("Path B ingress · staging host cutover (not Origin/created_via)", () => {
  it("normalizes staging + live Woo hosts for x-wc-webhook-source comparison", () => {
    expect(normalizeWooHostname("https://ccpatiodev2.primeview.com/")).toBe(
      "ccpatiodev2.primeview.com",
    );
    expect(normalizeWooHostname("https://www.ccpatio.com/wp-json/wc/v3")).toBe(
      "ccpatio.com",
    );
  });

  it("webhook route rejects source_host_mismatch after cutover (staging vs active store)", () => {
    const route = readSrc("src/app/api/webhooks/woocommerce/route.ts");
    expect(route).toContain("source_host_mismatch");
    expect(route).toContain("x-wc-webhook-source");
    // Host equality is dynamic (normalizeWooHostname + active store); staging host string
    // is not hard-coded in the route body (see normalizeWooHostname unit above).
    expect(route).toMatch(/sourceHost\s*!==\s*activeStoreHost/);
  });

  it("does not skip orders based on created_via / Origin Direct", () => {
    const route = readSrc("src/app/api/webhooks/woocommerce/route.ts");
    expect(route).not.toMatch(/created_via/);
    expect(route).not.toMatch(/Origin:\s*Direct/i);
    const order = baseOrder({ created_via: "admin" });
    expect(order.created_via).toBe("admin");
    expect(detectFulfillmentModeFromWoo(order)).toBe("FEDEX_LTL");
  });
});

describe("GHL / QBO payload serialization · add-ons + per_arm", () => {
  it("preserves add-on meta (Ironwood per_arm + Slide Table) in human line snapshot", () => {
    const snap = buildHumanLineSnapshot(baseOrder());
    expect(snap.lines).toHaveLength(1);
    const meta = snap.lines[0]!.rawMeta;
    expect(Array.isArray(meta)).toBe(true);
    const jsonRow = (meta as Array<{ key?: string; value?: unknown }>).find(
      (m) => m.key === "_ccpatio_addons_selected_json",
    );
    expect(jsonRow).toBeTruthy();
    const parsed = JSON.parse(String(jsonRow!.value));
    expect(parsed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          addonSku: IRONWOOD_ACCENTS_ADDON_SKU,
          pricingMode: "per_arm",
          quantity: 2,
        }),
        expect.objectContaining({ addonSku: SLIDE_TABLE_UPGRADE_ADDON_SKU }),
      ]),
    );
  });

  it("GHL ecom upsert + Woo ledger leg are wired as sibling Path B listeners", () => {
    const upsert = readSrc("src/inngest/woo-ghl-ecom-upsert.ts");
    const ledger = readSrc("src/server/woocommerce/ledger-leg.ts");
    const wooOrder = readSrc("src/inngest/woo-order.ts");
    expect(upsert).toContain("GHL_ECOM_SYNC_MODE");
    expect(upsert).toContain("woo.order.validated");
    expect(ledger).toContain("WOO_LEDGER_MODE");
    expect(ledger).toContain("QBO_LEDGER_MODE");
    expect(wooOrder).toContain("ledger-leg");
    expect(wooOrder).toContain("ORDER_PIPELINE_MODE");
  });

  it("SOP + env example list required GHL ecom pipeline / custom-field ids", () => {
    const example = readSrc(".env.example");
    for (const key of [
      "GHL_ECOM_SYNC_MODE",
      "GHL_ECOM_PIPELINE_ID",
      "GHL_ECOM_STAGE_ID_ORDER_PAID",
      "GHL_ECOM_CF_LAST_ORDER_NUMBER",
      "GHL_ECOM_CF_HUB_DEEP_LINK",
      "WOO_LEDGER_MODE",
      "QBO_LEDGER_MODE",
      "QBO_EXPECTED_REALM_ID",
    ]) {
      expect(example).toContain(key);
    }
    const sop = readSrc("docs/sop/GHL_ECOM_LIVE_ORDERS_SOP.md");
    expect(sop).toContain("GHL_ECOM_SYNC_MODE");
    expect(sop).toContain("WOO_LEDGER_MODE");
    expect(sop).toContain("QBO_LEDGER_MODE");
  });

  it("bootstrap + replay scripts exist for GHL pipeline env + test-order backfill", () => {
    const bootstrap = readSrc("scripts/ops/bootstrap-ghl-ecom-pipeline.ts");
    expect(bootstrap).toContain("E-Commerce Orders");
    expect(bootstrap).toContain("GHL_ECOM_PIPELINE_ID");
    expect(bootstrap).toContain("GHL_ECOM_STAGE_ID_ORDER_PAID");
    expect(bootstrap).toContain("GHL_ECOM_STAGE_ID_CANCELLED");
    expect(bootstrap).toContain("GHL_ECOM_CF_LAST_ORDER_NUMBER");
    expect(bootstrap).toContain("New / Processing");
    expect(bootstrap).toContain("In Production / Katana");
    expect(bootstrap).toContain("Ready to Ship / LTL");
    expect(bootstrap).toContain("Completed / Delivered");
    expect(bootstrap).toContain("Cancelled / Refunded");
    expect(bootstrap).toContain("documentType");
    expect(bootstrap).toContain("parentId");
    expect(bootstrap).toContain("5N8TzzI6cW96vKo0ffED");
    expect(bootstrap).toContain("5N8TZzI6eW96vKo0ffED");
    expect(bootstrap).toContain("9130352062428876");

    const replay = readSrc("scripts/ops/replay-woo-orders-to-hub.ts");
    expect(replay).toContain("/api/webhooks/woocommerce");
    expect(replay).toContain("x-wc-webhook-source");
    expect(replay).toContain("WOOCOMMERCE_WEBHOOK_SECRET");
    expect(replay).toContain("--orders");
  });

  it("live QBO gate requires the ORDER_PIPELINE_MODE master (realm-aware, kill switch closed)", () => {
    expect(canPostToQbo("woo", {
      ORDER_PIPELINE_MODE: "live",
      WOO_LEDGER_MODE: "live",
      QBO_LEDGER_MODE: "live",
    })).toBe(true);
    expect(canPostToQbo("woo", {
      WOO_LEDGER_MODE: "live",
      QBO_LEDGER_MODE: "live",
    })).toBe(false);
    expect(canPostToQbo("woo", {
      ORDER_PIPELINE_MODE: "live",
      QBO_LEDGER_KILL_SWITCH: "true",
    })).toBe(false);
    expect(canMutateGhlEcom(getGhlEcomSyncMode({ GHL_ECOM_SYNC_MODE: "log" }))).toBe(
      false,
    );
    expect(canMutateGhlEcom(getGhlEcomSyncMode({ GHL_ECOM_SYNC_MODE: "live" }))).toBe(
      true,
    );
    const example = readSrc(".env.example");
    expect(example).toContain("QBO_EXPECTED_REALM_ID");
  });
});
