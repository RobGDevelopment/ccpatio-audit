import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildOrderLedgerPipelineView } from "@/app/embed/orders/OrderLedgerStatusStrip";
import { classifyOrderOpsVisibility } from "@/server/ecommerce/ops-triage-visibility";
import {
  hubShippingPhpHasAddonsExclusiveGuard,
  CCPATIO_HUB_SHIPPING_PHP,
} from "@/server/shipping/woo-shipping-plugin-zip";
import {
  readBaselinePennyTelemetry,
  type BaselinePayload,
} from "@/server/woocommerce/paid-baseline";
import {
  assertPennyExactOrderBalance,
  extractTaxJarTelemetry,
  formatPennyBalanceOpsWarning,
} from "@/server/woocommerce/taxjar-passthrough";
import {
  dedupeLineAddonsPreferringStorefront,
  extractWooLineSpecs,
} from "@/server/woocommerce/line-specs";
import { wooLine, wooOrder } from "./helpers/woo-fakes";

const ROOT = process.cwd();
function read(rel: string): string {
  return readFileSync(join(ROOT, rel), "utf8");
}

describe("addon-exclusive-fee-lines-penny-ops · Woo plugin exclusivity", () => {
  it("bakes _ccpatio_addons_exclusive guard into Hub shipping PHP", () => {
    expect(hubShippingPhpHasAddonsExclusiveGuard()).toBe(true);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_product_addons_exclusive");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "ccpatio_hub_strip_legacy_cart_addons_when_exclusive",
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("_ccpatio_addons_exclusive");
  });
});

describe("addon-exclusive-fee-lines-penny-ops · ACF vs Hub-native dedupe", () => {
  it("dedupeLineAddonsPreferringStorefront drops ACF when Hub JSON channel present", () => {
    const out = dedupeLineAddonsPreferringStorefront(
      [
        {
          key: "fin-esy-mis-addirondwood",
          rawValue: "Ironwood Accents",
          sku: "FIN-ESY-MIS-ADDIRONWOOD",
          fromStorefrontAddonsJson: true,
        },
        { key: "ironwood", rawValue: "1", sku: "FIN-ESY-MIS-ADDIRONWOOD" },
        { key: "arms", rawValue: "1", sku: "FIN-ESY-MIS-ARMS" },
      ],
      { storefrontJsonPresent: true },
    );
    expect(out).toHaveLength(1);
    expect(out[0]?.fromStorefrontAddonsJson).toBe(true);
  });

  it("extractWooLineSpecs collapses Hub+ACF coexistence to a single storefront addon", () => {
    const { specs } = extractWooLineSpecs(
      wooOrder({
        line_items: [
          wooLine({
            meta_data: [
              { key: "ironwood", value: "1" },
              {
                key: "_ccpatio_addons_selected_json",
                value: [
                  {
                    addonSku: "FIN-ESY-MIS-ADDIRONWOOD",
                    qty: 2,
                    unitPriceDelta: 100,
                    label: "Ironwood Accents",
                  },
                ],
              },
            ],
          }),
        ],
      }),
    );
    expect(specs[0]!.addons.map((a) => a.sku)).toEqual(["FIN-ESY-MIS-ADDIRONWOOD"]);
  });

  it("ingress dual-read keeps Ironwood / Casters / Fly / Sidearm Hub-native when both channels present", () => {
    const { specs } = extractWooLineSpecs(
      wooOrder({
        line_items: [
          wooLine({
            meta_data: [
              { key: "ironwood", value: "1" },
              { key: "casters", value: "1" },
              { key: "fly_tables", value: "1" },
              { key: "dekton_sidearm", value: "1" },
              {
                key: "_ccpatio_addons_selected_json",
                value: [
                  {
                    addonSku: "FIN-ESY-MIS-ADDIRONWOOD",
                    qty: 2,
                    unitPriceDelta: 100,
                    label: "Ironwood Accents",
                  },
                  {
                    addonSku: "FIN-ESY-CHS",
                    qty: 1,
                    unitPriceDelta: 200,
                    label: "Casters (Wheels)",
                  },
                  {
                    addonSku: "FIN-OCN-TAB-34X12",
                    qty: 1,
                    unitPriceDelta: 500,
                    label: "Fly Table",
                  },
                  {
                    addonSku: "FIN-ESY-MIS-DKT-SIDEARM",
                    qty: 1,
                    unitPriceDelta: 300,
                    label: "Dekton Sidearm",
                  },
                ],
              },
            ],
          }),
        ],
      }),
    );
    expect(specs[0]!.addons.map((a) => a.sku)).toEqual([
      "FIN-ESY-MIS-ADDIRONWOOD",
      "FIN-ESY-CHS",
      "FIN-OCN-TAB-34X12",
      "FIN-ESY-MIS-DKT-SIDEARM",
    ]);
    expect(specs[0]!.addons.every((a) => a.fromStorefrontAddonsJson === true)).toBe(true);
  });
});

describe("addon-exclusive-fee-lines-penny-ops · fee_lines penny math", () => {
  it("includes fee_lines in extract + assertPennyExactOrderBalance", () => {
    const telemetry = extractTaxJarTelemetry({
      total: "220.00",
      total_tax: "20.00",
      cart_tax: "18.00",
      shipping_tax: "2.00",
      shipping_total: "25.00",
      discount_total: "5.00",
      line_items: [{ subtotal: "150.00" }],
      fee_lines: [
        { name: "White Glove", total: "30.00" },
        { id: 2, total: "0" },
      ],
    });
    expect(telemetry.fee_lines_total).toBe(30);
    // 150 - 5 + 30 + 25 + 20 = 220
    const balance = assertPennyExactOrderBalance(telemetry);
    expect(balance.ok).toBe(true);
    expect(balance.expectedTotal).toBe(220);

    const drift = assertPennyExactOrderBalance({
      ...telemetry,
      order_total: 200,
    });
    expect(drift.ok).toBe(false);
    const warn = formatPennyBalanceOpsWarning({
      ...drift,
      feeLinesTotal: telemetry.fee_lines_total,
    });
    expect(warn?.message).toMatch(/fees \$30\.00/);
  });
});

describe("addon-exclusive-fee-lines-penny-ops · Live Orders pennyBalanceOk wiring", () => {
  it("baseline penny telemetry round-trips into pipeline ops flags", () => {
    const payload: BaselinePayload = {
      orderId: "9001",
      deliveryKey: "del-1",
      fingerprint: "abc",
      pennyBalanceOk: false,
      pennyExpectedTotal: 220,
      pennyActualTotal: 200,
      pennyDelta: 20,
      feeLinesTotal: 30,
    };
    const penny = readBaselinePennyTelemetry(payload);
    expect(penny?.pennyBalanceOk).toBe(false);
    const warn = formatPennyBalanceOpsWarning({
      ok: false,
      expectedTotal: penny!.expectedTotal,
      actualTotal: penny!.actualTotal,
      delta: penny!.delta,
      feeLinesTotal: penny!.feeLinesTotal,
    });
    const view = buildOrderLedgerPipelineView({
      wooOrderId: "9001",
      sagaStatus: "COMPLETED",
      currentStep: "ledger_staged_for_qbo",
      canPostToQbo: false,
      wooLedgerMode: "log",
      qboLedgerMode: "log",
      pennyBalanceOk: false,
      pennyBalanceMessage: warn?.message,
    });
    expect(view.pennyBalanceOk).toBe(false);
    expect(view.verifiedComplete).toBe(false);
    expect(view.opsFlags.some((f) => f.code === "penny_balance_mismatch")).toBe(true);
    expect(view.opsFlags[0]?.message).toMatch(/Δ \$20\.00/);

    const ops = classifyOrderOpsVisibility({
      pennyBalanceOk: true,
    });
    expect(ops.verifiedComplete).toBe(true);
  });

  it("actions.ts + webhook route wire loadPennyBalanceByWooIds / markBaselineEnqueued penny", () => {
    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    const route = read("src/app/api/webhooks/woocommerce/route.ts");
    const strip = read("src/app/embed/orders/OrderLedgerStatusStrip.tsx");
    expect(actions).toContain("loadPennyBalanceByWooIds");
    expect(actions).toContain("pennyBalanceOk");
    expect(actions).toContain("formatPennyBalanceOpsWarning");
    expect(route).toContain("feeLinesTotal: taxjarTelemetry.fee_lines_total");
    expect(route).toContain("pennyBalanceOk: taxBalance.ok");
    expect(strip).toContain("data-penny-balance-ok");
    expect(strip).toContain("pennyBalanceMessage");
  });
});
