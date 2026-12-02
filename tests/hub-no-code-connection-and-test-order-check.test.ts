import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  HUB_SSOT_ALUMINUM_FLOOR,
  HUB_SSOT_CANARY_SKU,
  HUB_SSOT_STEEL_FLOOR,
  assertLedgerModesUnchanged,
  buildTaggedTestSmokeOrderPayload,
  buildTestSmokeMarker,
  evaluateSsotFloors,
  isTaggedTestSmokeMarker,
  snapshotLedgerModes,
} from "@/server/ecommerce/hub-connection-test-order-check";
import { parseWooOrderWebhook } from "@/server/woocommerce/ingress.schema";
import { extractWooLineSpecs } from "@/server/woocommerce/line-specs";
import { classifyWooTargetEnvironment } from "@/server/pipeline/ledger-mode";

function read(rel: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
}

describe("hub-no-code-connection-and-test-order-check", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("preserves FIN-BRV-ARM-SOF-72X34 SSOT floors and tagged TEST-SMOKE helpers", () => {
    expect(HUB_SSOT_CANARY_SKU).toBe("FIN-BRV-ARM-SOF-72X34");
    expect(HUB_SSOT_STEEL_FLOOR).toBe(2880);
    expect(HUB_SSOT_ALUMINUM_FLOOR).toBe(3875);

    const ok = evaluateSsotFloors({
      steelMsrp: 2880,
      aluminumMsrp: 3875,
    });
    expect(ok.intact).toBe(true);

    const bad = evaluateSsotFloors({
      steelMsrp: 2864,
      aluminumMsrp: 3875,
    });
    expect(bad.intact).toBe(false);

    const marker = buildTestSmokeMarker(new Date("2026-12-01T18:00:00.000Z"));
    expect(marker).toMatch(/^TEST-SMOKE-\d{14}$/);
    expect(isTaggedTestSmokeMarker(marker)).toBe(true);
    expect(isTaggedTestSmokeMarker("ORDER-123")).toBe(false);
  });

  it("builds a parseable unpaid TEST-SMOKE payload with finish slots", () => {
    const marker = "TEST-SMOKE-20261201180000";
    const payload = buildTaggedTestSmokeOrderPayload({ marker });
    expect(payload.status).toBe("pending");
    expect(payload.number).toBe(marker);
    expect(JSON.stringify(payload)).toContain("_ccpatio_test_smoke");
    expect(JSON.stringify(payload)).toContain(HUB_SSOT_CANARY_SKU);

    const parsed = parseWooOrderWebhook(payload);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const { specs } = extractWooLineSpecs(parsed.data);
    expect(specs.length).toBe(1);
    expect(Object.keys(specs[0]!.finishes).length).toBeGreaterThan(0);
  });

  it("never mutates ledger mode snapshot helpers", () => {
    const before = snapshotLedgerModes({
      DOWNSTREAM_MUTATIONS: "false",
      WOO_LEDGER_MODE: "log",
      QBO_LEDGER_MODE: "log",
      CLOVER_LEDGER_MODE: "log",
    });
    const after = snapshotLedgerModes({
      DOWNSTREAM_MUTATIONS: "false",
      WOO_LEDGER_MODE: "log",
      QBO_LEDGER_MODE: "log",
      CLOVER_LEDGER_MODE: "log",
    });
    expect(assertLedgerModesUnchanged(before, after)).toBe(true);
    expect(
      assertLedgerModesUnchanged(before, {
        ...after,
        WOO_LEDGER_MODE: "live",
      }),
    ).toBe(false);
  });

  it("classifies staging vs production Woo targets for badge display", () => {
    expect(classifyWooTargetEnvironment("https://ccpatiodev2.primeview.com")).toBe(
      "Staging",
    );
    expect(classifyWooTargetEnvironment("https://ccpatio.com")).toBe("Production");
  });

  it("rejects unauthorized callers from connection / test-order actions", async () => {
    vi.resetModules();
    vi.doMock("@/lib/pim-audit", async () => {
      const actual = await vi.importActual<typeof import("@/lib/pim-audit")>(
        "@/lib/pim-audit",
      );
      return {
        ...actual,
        getPimSession: vi.fn(async () => null),
      };
    });

    const actions = await import("@/app/embed/admin/master-catalog/actions");
    const conn = await actions.runHubConnectionCheckAction("bogus-token");
    expect(conn.ok).toBe(false);
    if (conn.ok) return;
    expect(conn.error).toMatch(/Unauthorized/i);

    const smoke = await actions.runTaggedTestOrderCheckAction("bogus-token");
    expect(smoke.ok).toBe(false);
    if (smoke.ok) return;
    expect(smoke.error).toMatch(/Unauthorized/i);
  });

  it("rejects partner sessions from connection / test-order actions", async () => {
    vi.resetModules();
    vi.doMock("@/lib/pim-audit", async () => {
      const actual = await vi.importActual<typeof import("@/lib/pim-audit")>(
        "@/lib/pim-audit",
      );
      return {
        ...actual,
        getPimSession: vi.fn(async () => ({
          email: "yardi@primeview.com",
          name: "Yardi",
          role: "partner_ecommerce",
          ghl_role: "partner_ecommerce",
        })),
      };
    });

    const actions = await import("@/app/embed/admin/master-catalog/actions");
    const conn = await actions.runHubConnectionCheckAction("partner-token");
    expect(conn.ok).toBe(false);
    if (conn.ok) return;
    expect(conn.error).toMatch(/Forbidden|internal operators/i);

    const smoke = await actions.runTaggedTestOrderCheckAction("partner-token");
    expect(smoke.ok).toBe(false);
    if (smoke.ok) return;
    expect(smoke.error).toMatch(/Forbidden|internal operators/i);
  });

  it("wires Sync & Health UI card + audit action types without mode flips", () => {
    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(portal).toContain('data-testid="hub-connection-test-order-card"');
    expect(portal).toContain('data-testid="hub-run-connection-check-btn"');
    expect(portal).toContain('data-testid="hub-run-test-order-check-btn"');
    expect(portal).toContain('data-testid="hub-test-order-target-url"');
    expect(portal).toContain('data-testid="hub-test-order-ledger-badge"');
    expect(portal).toContain('data-testid="hub-preflight-readiness"');
    expect(portal).toContain('data-testid="hub-preflight-mode-badges"');
    expect(portal).toContain("runHubConnectionCheckAction");
    expect(portal).toContain("runTaggedTestOrderCheckAction");
    expect(portal).not.toMatch(/process\.env\.(DOWNSTREAM_MUTATIONS|WOO_LEDGER_MODE)\s*=/);

    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    expect(actions).toContain("runHubConnectionCheckAction");
    expect(actions).toContain("runTaggedTestOrderCheckAction");
    expect(actions).toContain("hub_connection_check_run");
    expect(actions).toContain("hub_test_order_check_run");
    expect(actions).toContain("writePortalAuditEntry");

    const audit = read("src/server/ecommerce/portal-audit-log.ts");
    expect(audit).toContain('"hub_connection_check_run"');
    expect(audit).toContain('"hub_test_order_check_run"');
    expect(audit).toContain('"hub_health"');

    const core = read("src/server/ecommerce/hub-connection-test-order-check.ts");
    expect(core).toContain("TEST-SMOKE");
    expect(core).toContain("2880");
    expect(core).toContain("3875");
    expect(core).toContain("FIN-BRV-ARM-SOF-72X34");
    expect(core).toContain("buildLaunchPreflightReadiness");
    expect(core).not.toMatch(/process\.env\.(DOWNSTREAM_MUTATIONS|WOO_LEDGER_MODE)\s*=/);

    const orders = read(
      "src/app/embed/admin/master-catalog/ecommerce/OrdersFulfillmentWorkspace.tsx",
    );
    expect(orders).toContain("orders-test-order-check-hint");

    const sop = read("docs/sop/TEST_ORDER_PLAYBOOK.md");
    expect(sop).toContain("Run Connection Check");
    expect(sop).toContain("TEST-SMOKE");
    expect(sop).toContain("DO NOT BUILD");
  });
});
