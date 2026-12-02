import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildLaunchPreflightReadiness,
  buildModeBadges,
  HUB_SSOT_ALUMINUM_FLOOR,
  HUB_SSOT_CANARY_SKU,
  HUB_SSOT_STEEL_FLOOR,
  snapshotLedgerModes,
} from "@/server/ecommerce/hub-connection-test-order-check";
import {
  detectTestOrderMarkers,
  TEST_ORDER_BADGE_LABEL,
  WOO_TEST_ORDER_AUDIT_ACTION,
  WOO_TEST_ORDER_EVENT_FIELD,
} from "@/server/woocommerce/test-order-markers";
import { buildOrderLedgerPipelineView } from "@/app/embed/orders/OrderLedgerStatusStrip";
import { wooOrder } from "./helpers/woo-fakes";

function read(rel: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
}

describe("launch-test-readiness-and-test-order-guardrails", () => {
  it("detects TEST-SMOKE and DO NOT BUILD markers across note / customer / meta fields", () => {
    const smoke = detectTestOrderMarkers(
      wooOrder({
        number: "TEST-SMOKE-20261202090000",
        customer_note: "please process",
      }),
    );
    expect(smoke.isTestOrder).toBe(true);
    expect(smoke.badgeLabel).toBe(TEST_ORDER_BADGE_LABEL);
    expect(smoke.markers.some((m) => m.id === "test_smoke")).toBe(true);

    const phrase = detectTestOrderMarkers(
      wooOrder({
        customer_note: "TEST ORDER - DO NOT BUILD",
        billing: { first_name: "Ops", last_name: "Smoke", email: "ops@example.com" },
      }),
    );
    expect(phrase.isTestOrder).toBe(true);
    expect(phrase.markers.some((m) => m.id === "test_order_do_not_build")).toBe(true);

    const short = detectTestOrderMarkers(
      wooOrder({
        meta_data: [{ key: "_order_flag", value: "DO NOT BUILD" }],
      }),
    );
    expect(short.isTestOrder).toBe(true);
    expect(short.markers.some((m) => m.id === "do_not_build")).toBe(true);

    const clean = detectTestOrderMarkers(wooOrder());
    expect(clean.isTestOrder).toBe(false);
    expect(clean.badgeLabel).toBeNull();
  });

  it("preserves FIN-BRV SSOT floors and never implies ledger mode mutation helpers flip flags", () => {
    expect(HUB_SSOT_CANARY_SKU).toBe("FIN-BRV-ARM-SOF-72X34");
    expect(HUB_SSOT_STEEL_FLOOR).toBe(2880);
    expect(HUB_SSOT_ALUMINUM_FLOOR).toBe(3875);

    const before = snapshotLedgerModes({
      DOWNSTREAM_MUTATIONS: "false",
      WOO_LEDGER_MODE: "log",
      QBO_LEDGER_MODE: "log",
      CLOVER_LEDGER_MODE: "log",
    });
    const badges = buildModeBadges(before);
    expect(badges.map((b) => b.id)).toEqual(["downstream", "woo", "qbo", "clover"]);
    expect(badges.find((b) => b.id === "woo")?.value).toBe("log");
  });

  it("builds a concise pre-flight readiness summary without mutating modes", () => {
    const ledgerModes = snapshotLedgerModes({
      DOWNSTREAM_MUTATIONS: "false",
      WOO_LEDGER_MODE: "log",
      QBO_LEDGER_MODE: "log",
      CLOVER_LEDGER_MODE: "log",
    });
    const readiness = buildLaunchPreflightReadiness({
      storeUrl: "https://ccpatiodev2.primeview.com",
      storeEnvironment: "Staging",
      webhookConfigured: true,
      webhookReachable: true,
      webhookDetail: "HTTP 405 from hub webhook",
      ledgerModes,
      qboSync: {
        id: "qbo",
        label: "QuickBooks sync",
        state: "healthy",
        detail: "Token valid",
      },
      katanaSync: {
        id: "katana",
        label: "Katana sync",
        state: "healthy",
        detail: "Sync age 12m",
      },
      connectionOverallPass: true,
    });

    expect(readiness.overallReady).toBe(true);
    expect(readiness.storeUrl).toContain("ccpatiodev2");
    expect(readiness.webhookConfigured).toBe(true);
    expect(readiness.qboSync.state).toBe("healthy");
    expect(readiness.katanaSync.state).toBe("healthy");
    expect(readiness.modeBadges).toHaveLength(4);
    expect(readiness.summary).toContain("WOO=log");
    expect(readiness.ledgerModes.WOO_LEDGER_MODE).toBe("log");
  });

  it("surfaces test-order badge on ledger pipeline view for operator void/refund", () => {
    const view = buildOrderLedgerPipelineView({
      wooOrderId: "9001",
      canPostToQbo: false,
      wooLedgerMode: "log",
      qboLedgerMode: "log",
      isTestOrder: true,
      testOrderBadge: TEST_ORDER_BADGE_LABEL,
    });
    expect(view.isTestOrder).toBe(true);
    expect(view.testOrderBadge).toBe(TEST_ORDER_BADGE_LABEL);
    expect(view.summary).toMatch(/TEST ORDER/i);
    expect(view.summary).toMatch(/Path B Katana SO\/MO manufacturing is gated/i);
  });

  it("wires webhook route + portal_audit action + Sync & Health preflight without mode flips", () => {
    const route = read("src/app/api/webhooks/woocommerce/route.ts");
    expect(route).toContain("detectTestOrderMarkers");
    expect(route).toContain("recordTestOrderAuditOnce");
    expect(route).toContain("WOO_TEST_ORDER_EVENT_FIELD");
    expect(route).toContain("isTestOrder");
    expect(WOO_TEST_ORDER_EVENT_FIELD).toBe("_ccpatio_test_order");

    const markers = read("src/server/woocommerce/test-order-markers.ts");
    expect(markers).toContain(WOO_TEST_ORDER_AUDIT_ACTION);
    expect(markers).toContain("recordTestOrderAuditOnce");
    expect(markers).toContain("created: false");

    const audit = read("src/server/ecommerce/portal-audit-log.ts");
    expect(audit).toContain('"woo_test_order_detected"');
    expect(audit).toContain('"woo_order"');

    const hub = read("src/server/ecommerce/hub-connection-test-order-check.ts");
    expect(hub).toContain("buildLaunchPreflightReadiness");
    expect(hub).toContain("preflightReadiness");
    expect(hub).not.toMatch(/process\.env\.(DOWNSTREAM_MUTATIONS|WOO_LEDGER_MODE)\s*=/);

    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(portal).toContain('data-testid="hub-preflight-readiness"');
    expect(portal).toContain('data-testid="hub-preflight-store-url"');
    expect(portal).toContain('data-testid="hub-preflight-webhook-status"');
    expect(portal).toContain('data-testid="hub-preflight-qbo-status"');
    expect(portal).toContain('data-testid="hub-preflight-katana-status"');
    expect(portal).toContain('data-testid="hub-preflight-mode-badges"');

    const strip = read("src/app/embed/orders/OrderLedgerStatusStrip.tsx");
    expect(strip).toContain('data-testid="order-ledger-test-order-badge"');

    const live = read("src/app/embed/orders/LiveOrdersPortal.tsx");
    expect(live).toContain('data-testid="list-test-order-badge"');

    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    expect(actions).toContain("loadTestOrderFlagsByWooIds");

    const sop = read("docs/sop/TEST_ORDER_PLAYBOOK.md");
    expect(sop).toContain("DO NOT BUILD");
    expect(sop).toContain("pre-flight");
  });
});
