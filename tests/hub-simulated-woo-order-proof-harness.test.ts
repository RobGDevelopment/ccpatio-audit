import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  HUB_SSOT_ALUMINUM_FLOOR,
  HUB_SSOT_CANARY_SKU,
  HUB_SSOT_STEEL_FLOOR,
} from "@/server/ecommerce/hub-connection-test-order-check";
import {
  SIMULATED_PROOF_DO_NOT_BUILD,
  SIMULATED_PROOF_PURGE_WARNING,
  SIMULATED_PROOF_SHIPPING_TOTAL,
  SIMULATED_PROOF_TEST_ORDER_PHRASE,
  buildFailClosedModeBadges,
  buildManualPurgeReference,
  buildSimulatedPaidTestSmokeOrderPayload,
  runSimulatedWooOrderProof,
  snapshotFailClosedModes,
} from "@/server/ecommerce/hub-simulated-woo-order-proof";
import { parseWooOrderWebhook } from "@/server/woocommerce/ingress.schema";
import { classifyWooOrder } from "@/server/woocommerce/order-state";
import { detectTestOrderMarkers } from "@/server/woocommerce/test-order-markers";
import { extractWooLineSpecs } from "@/server/woocommerce/line-specs";

function read(rel: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
}

describe("hub-simulated-woo-order-proof-harness", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("preserves Hub SSOT floors and TEST-SMOKE / DO NOT BUILD constants", () => {
    expect(HUB_SSOT_CANARY_SKU).toBe("FIN-BRV-ARM-SOF-72X34");
    expect(HUB_SSOT_STEEL_FLOOR).toBe(2880);
    expect(HUB_SSOT_ALUMINUM_FLOOR).toBe(3875);
    expect(SIMULATED_PROOF_DO_NOT_BUILD).toBe("DO NOT BUILD");
    expect(SIMULATED_PROOF_TEST_ORDER_PHRASE).toContain("DO NOT BUILD");
    expect(SIMULATED_PROOF_SHIPPING_TOTAL).toBe(95);
    expect(SIMULATED_PROOF_PURGE_WARNING).toMatch(/does not automatically delete/i);
    expect(SIMULATED_PROOF_PURGE_WARNING).toMatch(/QBO|Katana/i);
  });

  it("builds a parseable paid TEST-SMOKE payload with shipping + markers", () => {
    const marker = "TEST-SMOKE-20261202150000";
    const payload = buildSimulatedPaidTestSmokeOrderPayload({
      marker,
      steelTotal: 2880,
      shippingTotal: 95,
      orderId: 9100000001,
    });

    expect(payload.status).toBe("processing");
    expect(payload.date_paid).toBeTruthy();
    expect(payload.number).toBe(marker);
    expect(String(payload.customer_note)).toContain(marker);
    expect(String(payload.customer_note)).toContain("DO NOT BUILD");
    expect(JSON.stringify(payload)).toContain(HUB_SSOT_CANARY_SKU);
    expect(JSON.stringify(payload)).toContain("_ccpatio_test_smoke");
    expect(Array.isArray(payload.shipping_lines)).toBe(true);
    expect((payload.shipping_lines as unknown[]).length).toBeGreaterThan(0);
    expect(String(payload.total)).toBe("2975.00");

    const parsed = parseWooOrderWebhook(payload);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(classifyWooOrder(parsed.data)).toBe("paid");
    const detection = detectTestOrderMarkers(parsed.data);
    expect(detection.isTestOrder).toBe(true);
    const { specs } = extractWooLineSpecs(parsed.data);
    expect(specs.length).toBe(1);
    expect(Object.keys(specs[0]!.finishes).length).toBeGreaterThan(0);
  });

  it("snapshots fail-closed modes without mutating env and flags live risk", () => {
    const modes = snapshotFailClosedModes({
      ORDER_PIPELINE_MODE: "log",
      WOO_LEDGER_MODE: "log",
      QBO_LEDGER_MODE: "log",
      GHL_ECOM_SYNC_MODE: "log",
      DOWNSTREAM_MUTATIONS: "false",
      CLOVER_LEDGER_MODE: "log",
    });
    expect(modes.ORDER_PIPELINE_MODE).toBe("log");
    expect(modes.WOO_LEDGER_MODE).toBe("log");
    expect(modes.QBO_LEDGER_MODE).toBe("log");
    expect(modes.GHL_ECOM_SYNC_MODE).toBe("log");

    const badges = buildFailClosedModeBadges({
      ...modes,
      ORDER_PIPELINE_MODE: "live",
      QBO_LEDGER_MODE: "live",
    });
    expect(badges.find((b) => b.id === "order_pipeline")?.liveRisk).toBe(true);
    expect(badges.find((b) => b.id === "qbo_ledger")?.liveRisk).toBe(true);
    expect(badges.find((b) => b.id === "ghl_ecom")?.liveRisk).toBe(false);

    const purge = buildManualPurgeReference({
      wooOrderId: "9100000001",
      marker: "TEST-SMOKE-20261202150000",
      failClosedModes: {
        ...modes,
        ORDER_PIPELINE_MODE: "live",
      },
      katanaSoId: "42",
    });
    expect(purge.warning).toBe(SIMULATED_PROOF_PURGE_WARNING);
    expect(purge.liveModeRisk).toBe(true);
    expect(purge.hubTables).toContain("incoming_webhooks");
    expect(purge.externalControllers.some((c) => c.system === "Katana")).toBe(true);
    expect(purge.externalControllers.some((c) => c.system === "QBO")).toBe(true);
  });

  it("runSimulatedWooOrderProof skipLiveIngress keeps modes intact and marks ingress skipped", async () => {
    const result = await runSimulatedWooOrderProof({
      marker: "TEST-SMOKE-20261202150100",
      skipLiveIngress: true,
    });
    expect(result.marker).toBe("TEST-SMOKE-20261202150100");
    expect(result.modesUnchanged).toBe(true);
    expect(result.failClosedModes.ORDER_PIPELINE_MODE).toBeTruthy();
    expect(result.modeBadges.some((b) => b.label === "GHL_ECOM_SYNC_MODE")).toBe(true);
    expect(result.steps.find((s) => s.id === "webhook_ingress")?.status).toBe("skip");
    expect(result.purgeReference.warning).toMatch(/does not automatically delete/i);
    expect(result.pipelineLanes.map((l) => l.id)).toEqual(
      expect.arrayContaining([
        "ingress",
        "incoming_webhooks",
        "saga_runs",
        "ecommerce_order_mirrors",
        "katana",
        "qbo",
        "ghl",
      ]),
    );
  });

  it("rejects unauthorized and partner callers from simulated proof action", async () => {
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
    const unauthorized = await actions.runSimulatedWooOrderProofAction("bogus-token");
    expect(unauthorized.ok).toBe(false);
    if (unauthorized.ok) return;
    expect(unauthorized.error).toMatch(/Unauthorized/i);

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

    const actions2 = await import("@/app/embed/admin/master-catalog/actions");
    const partner = await actions2.runSimulatedWooOrderProofAction("partner-token");
    expect(partner.ok).toBe(false);
    if (partner.ok) return;
    expect(partner.error).toMatch(/Forbidden|internal operators/i);
  });

  it("wires Sync & Health proof card + audit type without mode flips", () => {
    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(portal).toContain('data-testid="hub-pipeline-proof-card"');
    expect(portal).toContain('data-testid="hub-run-simulated-woo-proof-btn"');
    expect(portal).toContain('data-testid="hub-pipeline-proof-mode-badges"');
    expect(portal).toContain('data-testid="hub-pipeline-proof-purge-reference"');
    expect(portal).toContain('data-testid="hub-pipeline-proof-purge-warning"');
    expect(portal).toContain("runSimulatedWooOrderProofAction");
    expect(portal).toContain("ORDER_PIPELINE_MODE");
    expect(portal).toContain("GHL_ECOM_SYNC_MODE");
    expect(portal).toContain("DO NOT BUILD");
    expect(portal).not.toMatch(
      /process\.env\.(DOWNSTREAM_MUTATIONS|WOO_LEDGER_MODE|ORDER_PIPELINE_MODE|GHL_ECOM_SYNC_MODE)\s*=[^=]/,
    );

    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    expect(actions).toContain("runSimulatedWooOrderProofAction");
    expect(actions).toContain("hub_simulated_woo_order_proof_run");
    expect(actions).not.toMatch(
      /process\.env\.(DOWNSTREAM_MUTATIONS|WOO_LEDGER_MODE)\s*=[^=]/,
    );

    const audit = read("src/server/ecommerce/portal-audit-log.ts");
    expect(audit).toContain('"hub_simulated_woo_order_proof_run"');

    const core = read("src/server/ecommerce/hub-simulated-woo-order-proof.ts");
    expect(core).toContain("buildSimulatedPaidTestSmokeOrderPayload");
    expect(core).toContain("incoming_webhooks");
    expect(core).toContain("saga_runs");
    expect(core).toContain("ecommerce_order_mirrors");
    expect(core).toContain(SIMULATED_PROOF_PURGE_WARNING.slice(0, 40));
    expect(core).not.toMatch(
      /process\.env\.(DOWNSTREAM_MUTATIONS|WOO_LEDGER_MODE|ORDER_PIPELINE_MODE)\s*=[^=]/,
    );

    const orders = read(
      "src/app/embed/admin/master-catalog/ecommerce/OrdersFulfillmentWorkspace.tsx",
    );
    expect(orders).toContain("simulated paid pipeline proof");

    const sop = read("docs/sop/TEST_ORDER_PLAYBOOK.md");
    expect(sop).toContain("Run Simulated Paid Pipeline Proof");
    expect(sop).toContain("Manual purge");

    // Phase.lock advances after certification — assert harness remains grounded in
    // PROJECT_STATE / CAD plan / BUILD_PLAN history rather than the active phase_id.
    const state = read("PROJECT_STATE.md");
    expect(state).toContain("hub-simulated-woo-order-proof-harness");
    const cadPlan = read("docs/cad_3d_bom_build_plan.md");
    expect(cadPlan).toContain("hub-simulated-woo-order-proof-harness");
    const plan = read("BUILD_PLAN.md");
    const lock = read(".cursor/phase.lock");
    const groundedInPlanOrPrior =
      plan.includes("hub-simulated-woo-order-proof-harness") ||
      state.includes("hub-simulated-woo-order-proof-harness CERTIFIED") ||
      /"phase_id":\s*"hub-simulated-woo-order-proof-harness"/.test(lock) ||
      /Prior phases[\s\S]*hub-simulated-woo-order-proof-harness/i.test(plan) ||
      state.includes("Phase P");
    expect(groundedInPlanOrPrior).toBe(true);
  });
});
