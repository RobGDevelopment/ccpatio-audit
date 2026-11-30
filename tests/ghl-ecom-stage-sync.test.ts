/**
 * Packet ghl-ecom-3 — monotonic ecom stage sync, mirror isolation, mo_progress,
 * Needs Attention SLA, and log/live gating.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  assertEcomStageConfigDisjoint,
  deriveMoStepperProgress,
} from "@/server/ecommerce/ecom-order-stage";
import {
  NEEDS_ATTENTION_TAG,
  buildMoProgressSnapshot,
  evaluateNeedsAttentionSla,
  planEcommerceStageAdvance,
  syncEcommerceOrderStage,
} from "@/server/ecommerce/ecom-stage-sync";
import {
  canMutateGhlEcom,
  getGhlEcomSyncMode,
} from "@/server/pipeline/ghl-ecom-sync-mode";
import type { EcommerceOrderMirrorRow } from "@/server/db/schema";

function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}

function baseMirror(
  overrides: Partial<EcommerceOrderMirrorRow> = {},
): EcommerceOrderMirrorRow {
  return {
    id: "mirror-1",
    woo_order_id: "9001",
    correlation_key: "9001",
    ghl_contact_id: "contact-1",
    ghl_opportunity_id: "opp-ecom-1",
    ecommerce_stage: "order_paid",
    promised_by: null,
    fulfillment_mode: "SCOTTSDALE_PICKUP",
    tracking_or_bol: null,
    katana_so_id: null,
    katana_mo_ids: null,
    mo_progress: null,
    line_snapshot: null,
    crm_context: null,
    ghl_stage_pushed: null,
    ghl_stage_pushed_at: null,
    needs_attention_at: null,
    created_at: new Date("2026-11-01T00:00:00Z"),
    updated_at: new Date("2026-11-01T00:00:00Z"),
    ...overrides,
  };
}

const LIVE_ENV = {
  GHL_LOCATION_ID: "loc-1",
  GHL_ECOM_PIPELINE_ID: "pipe-ecom",
  GHL_ECOM_STAGE_ID_ORDER_PAID: "ecom-paid",
  GHL_ECOM_STAGE_ID_QUEUED_FACTORY: "ecom-queued",
  GHL_ECOM_STAGE_ID_IN_PRODUCTION: "ecom-prod",
  GHL_ECOM_STAGE_ID_QC_READY: "ecom-qc",
  GHL_ECOM_STAGE_ID_DISPATCHED: "ecom-disp",
  GHL_ECOM_STAGE_ID_DELIVERED: "ecom-deliv",
  GHL_FACTORY_PIPELINE_ID: "pipe-factory",
  GHL_FACTORY_STAGE_IDS: "fac-entry",
  GHL_WON_STAGE_IDS: "fac-won",
  GHL_STAGE_ID_IN_PRODUCTION: "fac-prod",
  GHL_STAGE_ID_BUILD_COMPLETE: "fac-build",
  GHL_STAGE_ID_READY_TO_SHIP: "fac-ready",
  GHL_STAGE_ID_DELIVERED: "fac-deliv",
};

describe("GHL_ECOM_SYNC_MODE gate", () => {
  it("fails closed to log", () => {
    expect(getGhlEcomSyncMode({})).toBe("log");
    expect(canMutateGhlEcom("log")).toBe(false);
  });

  it("enables live mutations only for live", () => {
    expect(getGhlEcomSyncMode({ GHL_ECOM_SYNC_MODE: "live" })).toBe("live");
    expect(canMutateGhlEcom("live")).toBe(true);
  });
});

describe("monotonic stage planner", () => {
  it("advances forward only", () => {
    const plan = planEcommerceStageAdvance("order_paid", "in_production");
    expect(plan.action).toBe("advance");
    if (plan.action === "advance") {
      expect(plan.toStage).toBe("in_production");
      expect(plan.toRank).toBeGreaterThan(plan.fromRank);
    }
  });

  it("rejects regressions from out-of-order webhooks", () => {
    const plan = planEcommerceStageAdvance("qc_ready", "queued_factory");
    expect(plan).toEqual({
      action: "noop",
      reason: "regression_rejected",
      fromStage: "qc_ready",
      toStage: "queued_factory",
    });
  });

  it("noops when already at target", () => {
    const plan = planEcommerceStageAdvance("dispatched", "dispatched");
    expect(plan.action).toBe("noop");
    if (plan.action === "noop") {
      expect(plan.reason).toBe("already_at_or_past");
    }
  });
});

describe("disjoint ecom stage env", () => {
  it("passes when ecom ids are pairwise distinct and foreign-disjoint", () => {
    expect(() => assertEcomStageConfigDisjoint(LIVE_ENV)).not.toThrow();
  });

  it("throws when an ecom stage id overlaps factory reverse-sync", () => {
    expect(() =>
      assertEcomStageConfigDisjoint({
        ...LIVE_ENV,
        GHL_ECOM_STAGE_ID_IN_PRODUCTION: "fac-prod",
      }),
    ).toThrow(/overlaps/);
  });
});

describe("Needs Attention SLA", () => {
  const now = new Date("2026-11-30T12:00:00Z");

  it("breaches when promised_by is past and stage < delivered", () => {
    const sla = evaluateNeedsAttentionSla({
      now,
      promisedBy: "2026-11-29T00:00:00Z",
      ecommerceStage: "in_production",
    });
    expect(sla.breached).toBe(true);
  });

  it("does not breach after delivered", () => {
    expect(
      evaluateNeedsAttentionSla({
        now,
        promisedBy: "2026-11-01T00:00:00Z",
        ecommerceStage: "delivered",
      }),
    ).toEqual({ breached: false, reason: "already_delivered" });
  });

  it("does not breach within window", () => {
    expect(
      evaluateNeedsAttentionSla({
        now,
        promisedBy: "2026-12-01T00:00:00Z",
        ecommerceStage: "queued_factory",
      }),
    ).toEqual({ breached: false, reason: "within_window" });
  });
});

describe("mo_progress 4-step stepper", () => {
  it("maps DONE MO to 100% stepper", () => {
    const snap = buildMoProgressSnapshot({ moStatus: "DONE" });
    expect(snap?.percent).toBe(100);
    expect(snap?.steps).toHaveLength(4);
    expect(snap?.steps.every((s) => s.status === "done")).toBe(true);
  });

  it("matches deriveMoStepperProgress for IN_PROGRESS", () => {
    const hints = {
      moStatus: "IN_PROGRESS" as const,
      materialsAllocated: true,
      operations: [{ name: "Frame weld", status: "IN_PROGRESS" }],
    };
    expect(buildMoProgressSnapshot(hints)).toEqual(deriveMoStepperProgress(hints));
  });
});

describe("Path A isolation", () => {
  it("stage-sync modules never import Path A intake tables", () => {
    const files = [
      "src/server/ecommerce/ecom-stage-sync.ts",
      "src/server/ghl/ecom-opportunity-stage.ts",
      "src/inngest/ghl-ecom-stage-push.ts",
    ];
    const importNeedles = [
      /from\s+["'][^"']*order_intake[^"']*["']/,
      /from\s+["'][^"']*custom_build_jobs[^"']*["']/,
      /from\s+["']@\/server\/path-a[^"']*["']/,
      /\border_intake\b/,
      /\bcustom_build_jobs\b/,
    ];
    for (const file of files) {
      const src = read(file);
      // Strip block comments so docstring mentions do not false-positive.
      const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      for (const needle of importNeedles) {
        expect(code).not.toMatch(needle);
      }
    }
    expect(read("src/server/ecommerce/ecom-stage-sync.ts")).toContain(
      "ecommerce_order_mirrors",
    );
    expect(read("src/server/ghl/ecom-opportunity-stage.ts")).not.toMatch(
      /from\s+["']@\/server\/db\/schema["']/,
    );
    expect(read("src/inngest/ghl-ecom-stage-push.ts")).not.toMatch(
      /from\s+["']@\/server\/db\/schema["']/,
    );
  });
});

describe("syncEcommerceOrderStage orchestration", () => {
  function mockDb(mirror: EcommerceOrderMirrorRow) {
    const limit = vi.fn().mockResolvedValue([mirror]);
    const whereSelect = vi.fn().mockReturnValue({ limit });
    const from = vi.fn().mockReturnValue({ where: whereSelect });
    const select = vi.fn().mockReturnValue({ from });
    const whereUpdate = vi.fn().mockResolvedValue(undefined);
    const set = vi.fn().mockReturnValue({ where: whereUpdate });
    const update = vi.fn().mockReturnValue({ set });
    return {
      select,
      update,
      _set: set,
      _whereUpdate: whereUpdate,
    } as unknown as NonNullable<
      Parameters<typeof syncEcommerceOrderStage>[1]
    >["db"] & { _set: ReturnType<typeof vi.fn> };
  }

  it("log mode advances hub mirror + mo_progress without GHL mutations", async () => {
    const mirror = baseMirror({ ecommerce_stage: "order_paid" });
    const db = mockDb(mirror);
    const getGhl = vi.fn();
    const putGhl = vi.fn();
    const appendContactTags = vi.fn();

    const result = await syncEcommerceOrderStage(
      {
        wooOrderId: "9001",
        targetStage: "queued_factory",
        katanaSoId: 42,
        katanaMoIds: [101, 102],
        moHints: { moStatus: "NOT_STARTED", materialsAllocated: true },
        promisedByIso: "2026-12-15T00:00:00Z",
      },
      {
        db,
        ghl: { getGhl, putGhl },
        getMode: () => "log",
        env: LIVE_ENV,
        now: () => new Date("2026-11-30T12:00:00Z"),
        appendContactTags,
      },
    );

    expect(result.dryRun).toBe(true);
    expect(result.mode).toBe("log");
    expect(result.stagePlan.action).toBe("advance");
    expect(result.hubStage).toBe("queued_factory");
    expect(result.ghlPush).toEqual({ skipped: "log_mode" });
    expect(result.needsAttentionTagged).toBe(false);
    expect(result.moProgress?.steps[0]?.status).toBe("done");
    expect(getGhl).not.toHaveBeenCalled();
    expect(putGhl).not.toHaveBeenCalled();
    expect(appendContactTags).not.toHaveBeenCalled();
    expect(db._set).toHaveBeenCalled();
    const patch = db._set.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(patch.ecommerce_stage).toBe("queued_factory");
    expect(patch.katana_so_id).toBe(42);
    expect(patch.katana_mo_ids).toEqual([101, 102]);
    expect(patch.mo_progress).toBeTruthy();
  });

  it("log mode rejects regression without touching GHL", async () => {
    const mirror = baseMirror({ ecommerce_stage: "qc_ready" });
    const db = mockDb(mirror);
    const getGhl = vi.fn();
    const putGhl = vi.fn();

    const result = await syncEcommerceOrderStage(
      { wooOrderId: "9001", targetStage: "order_paid" },
      {
        db,
        ghl: { getGhl, putGhl },
        getMode: () => "log",
        env: LIVE_ENV,
      },
    );

    expect(result.stagePlan).toMatchObject({
      action: "noop",
      reason: "regression_rejected",
    });
    expect(result.hubStage).toBe("qc_ready");
    expect(getGhl).not.toHaveBeenCalled();
    expect(putGhl).not.toHaveBeenCalled();
  });

  it("live mode pushes GHL stage and tags Needs Attention on SLA breach", async () => {
    const mirror = baseMirror({
      ecommerce_stage: "in_production",
      promised_by: new Date("2026-11-01T00:00:00Z"),
      ghl_opportunity_id: "opp-ecom-1",
      ghl_contact_id: "contact-1",
    });
    const db = mockDb(mirror);
    const appendContactTags = vi.fn().mockResolvedValue(undefined);

    let getCount = 0;
    const getGhl = vi.fn().mockImplementation(async () => {
      getCount += 1;
      const stageId = getCount === 1 ? "ecom-prod" : "ecom-qc";
      return {
        ok: true as const,
        locationId: "loc-1",
        body: {
          opportunity: {
            id: "opp-ecom-1",
            locationId: "loc-1",
            status: "open",
            pipelineId: "pipe-ecom",
            pipelineStageId: stageId,
          },
        },
      };
    });
    const putGhl = vi.fn().mockResolvedValue({
      ok: true,
      locationId: "loc-1",
      body: {},
    });

    const result = await syncEcommerceOrderStage(
      {
        wooOrderId: "9001",
        targetStage: "qc_ready",
        trackingOrBol: "PRO-123",
      },
      {
        db,
        ghl: { getGhl, putGhl },
        getMode: () => "live",
        env: LIVE_ENV,
        now: () => new Date("2026-11-30T12:00:00Z"),
        appendContactTags,
      },
    );

    expect(result.dryRun).toBe(false);
    expect(result.stagePlan.action).toBe("advance");
    expect(result.hubStage).toBe("qc_ready");
    expect(result.sla.breached).toBe(true);
    expect(result.needsAttentionTagged).toBe(true);
    expect(appendContactTags).toHaveBeenCalledWith("contact-1", [NEEDS_ATTENTION_TAG]);
    expect(putGhl).toHaveBeenCalledWith(
      "/opportunities/opp-ecom-1",
      expect.objectContaining({
        pipelineId: "pipe-ecom",
        pipelineStageId: "ecom-qc",
      }),
    );
    const patch = db._set.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(patch.ecommerce_stage).toBe("qc_ready");
    expect(patch.ghl_stage_pushed).toBe("qc_ready");
    expect(patch.tracking_or_bol).toBe("PRO-123");
    expect(patch.needs_attention_at).toBeInstanceOf(Date);
  });

  it("live mode skips GHL PUT when regression rejected", async () => {
    const mirror = baseMirror({ ecommerce_stage: "delivered" });
    const db = mockDb(mirror);
    const getGhl = vi.fn();
    const putGhl = vi.fn();

    const result = await syncEcommerceOrderStage(
      { wooOrderId: "9001", targetStage: "dispatched" },
      {
        db,
        ghl: { getGhl, putGhl },
        getMode: () => "live",
        env: LIVE_ENV,
      },
    );

    expect(result.stagePlan.action).toBe("noop");
    if (result.stagePlan.action === "noop") {
      expect(result.stagePlan.reason).toBe("regression_rejected");
    }
    expect(result.ghlPush).toEqual({ skipped: "noop" });
    expect(putGhl).not.toHaveBeenCalled();
  });
});
