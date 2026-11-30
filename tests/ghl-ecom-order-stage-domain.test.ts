/**
 * Packet ghl-ecom-1-schema-domain — pure stage / stepper / env / Solana mode tests.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ECOMMERCE_STAGES,
  ECOM_FULFILLMENT_MODES,
  ECOM_SOLANA_EXCLUDED_CODE,
  ECOM_SOLANA_SKIP_REASON,
  MO_STEPPER_KEYS,
  MO_STEPPER_LABELS,
  assertEcomStageConfigDisjoint,
  canAdvanceEcommerceStage,
  deriveMoStepperProgress,
  isEcomFulfillmentMode,
  isEcommerceStage,
  isSolanaBeachPickupMode,
  pickupRecognitionGate,
  rankOfEcommerceStage,
} from "@/server/ecommerce/ecom-order-stage";
import {
  SOLANA_BEACH_EXCLUDED,
  SOLANA_BEACH_SKIP_REASON,
} from "@/server/ledger/solana-beach-exclusion";

function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}

describe("ecommerce_order_mirrors migration + schema", () => {
  it("0069 migration is additive CREATE TABLE with RLS and woo_order_id unique index", () => {
    const sql = read("src/server/db/migrations/0069_ecommerce_order_mirrors.sql");
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "ecommerce_order_mirrors"');
    expect(sql).toContain('"woo_order_id" text NOT NULL');
    expect(sql).toContain('"correlation_key" text NOT NULL');
    expect(sql).toContain('"crm_context" jsonb');
    expect(sql).toContain('"mo_progress" jsonb');
    expect(sql).toContain('"line_snapshot" jsonb');
    expect(sql).toContain('"fulfillment_mode" text NOT NULL');
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("ecommerce_order_mirrors_woo_order_uidx");
    expect(sql).not.toMatch(/^\s*DROP\b/im);
    expect(sql).not.toMatch(/^\s*TRUNCATE\b/im);
  });

  it("journal lists 0069_ecommerce_order_mirrors", () => {
    const journal = JSON.parse(read("src/server/db/migrations/meta/_journal.json")) as {
      entries: Array<{ tag: string }>;
    };
    expect(journal.entries.some((e) => e.tag === "0069_ecommerce_order_mirrors")).toBe(true);
  });

  it("schema exports ecommerce_order_mirrors with Solana-capable fulfillment_mode", () => {
    const schema = read("src/server/db/schema.ts");
    expect(schema).toContain('pgTable(\n  "ecommerce_order_mirrors"');
    expect(schema).toContain("fulfillment_mode");
    expect(schema).toContain("crm_context");
    expect(schema).toContain("mo_progress");
  });
});

describe("EcommerceStage monotonicity", () => {
  it("exposes the closed 6-stage set in order", () => {
    expect(ECOMMERCE_STAGES).toEqual([
      "order_paid",
      "queued_factory",
      "in_production",
      "qc_ready",
      "dispatched",
      "delivered",
    ]);
  });

  it("ranks stages monotonically 1..6", () => {
    for (let i = 0; i < ECOMMERCE_STAGES.length; i++) {
      expect(rankOfEcommerceStage(ECOMMERCE_STAGES[i])).toBe(i + 1);
    }
    expect(rankOfEcommerceStage(null)).toBe(0);
    expect(rankOfEcommerceStage("nope")).toBe(0);
  });

  it("allows forward and same-rank advances; blocks regressions", () => {
    expect(canAdvanceEcommerceStage("order_paid", "queued_factory")).toBe(true);
    expect(canAdvanceEcommerceStage("order_paid", "delivered")).toBe(true);
    expect(canAdvanceEcommerceStage("qc_ready", "qc_ready")).toBe(true);
    expect(canAdvanceEcommerceStage(null, "order_paid")).toBe(true);
    expect(canAdvanceEcommerceStage("dispatched", "in_production")).toBe(false);
    expect(canAdvanceEcommerceStage("delivered", "order_paid")).toBe(false);
  });

  it("type guards reject unknown stages", () => {
    expect(isEcommerceStage("in_production")).toBe(true);
    expect(isEcommerceStage("in_progress")).toBe(false);
  });
});

describe("MO stepper derivation (4 showroom stages)", () => {
  it("labels match the Live Orders cockpit copy", () => {
    expect(MO_STEPPER_KEYS).toHaveLength(4);
    expect(MO_STEPPER_LABELS.materials_allocated).toBe("Materials Allocated");
    expect(MO_STEPPER_LABELS.frame_powder).toBe("Frame Fabrication & Powder Coat");
    expect(MO_STEPPER_LABELS.cushion_cut_sew).toBe("Cushion Cut & Sew");
    expect(MO_STEPPER_LABELS.final_assembly_qc).toBe("Final Assembly & QC");
  });

  it("NOT_STARTED keeps materials active at 0%", () => {
    const progress = deriveMoStepperProgress({ moStatus: "NOT_STARTED" });
    expect(progress.percent).toBe(0);
    expect(progress.currentKey).toBe("materials_allocated");
    expect(progress.steps.map((s) => s.status)).toEqual([
      "active",
      "pending",
      "pending",
      "pending",
    ]);
  });

  it("materialsAllocated marks first step done while still NOT_STARTED", () => {
    const progress = deriveMoStepperProgress({
      moStatus: "NOT_STARTED",
      materialsAllocated: true,
    });
    expect(progress.percent).toBe(25);
    expect(progress.currentKey).toBe("frame_powder");
    expect(progress.steps[0].status).toBe("done");
    expect(progress.steps[1].status).toBe("active");
  });

  it("IN_PROGRESS without ops advances materials and activates frame/powder", () => {
    const progress = deriveMoStepperProgress({ moStatus: "IN_PROGRESS" });
    expect(progress.percent).toBe(25);
    expect(progress.currentKey).toBe("frame_powder");
    expect(progress.steps.map((s) => s.status)).toEqual([
      "done",
      "active",
      "pending",
      "pending",
    ]);
  });

  it("maps named operations into cushion then assembly progress", () => {
    const progress = deriveMoStepperProgress({
      moStatus: "IN_PROGRESS",
      operations: [
        { name: "Powder Coat", status: "DONE" },
        { name: "Cushion Cut & Sew", status: "IN_PROGRESS" },
        { name: "Final Assembly", status: "NOT_STARTED" },
      ],
    });
    expect(progress.steps[0].status).toBe("done");
    expect(progress.steps[1].status).toBe("done");
    expect(progress.steps[2].status).toBe("active");
    expect(progress.percent).toBe(50);
  });

  it("DONE completes all four steps at 100%", () => {
    const progress = deriveMoStepperProgress({ moStatus: "DONE" });
    expect(progress.percent).toBe(100);
    expect(progress.currentKey).toBeNull();
    expect(progress.steps.every((s) => s.status === "done")).toBe(true);
  });
});

describe("GHL_ECOM_STAGE_ID_* disjoint guard", () => {
  const base = {
    GHL_ECOM_STAGE_ID_ORDER_PAID: "ecom-1",
    GHL_ECOM_STAGE_ID_QUEUED_FACTORY: "ecom-2",
    GHL_ECOM_STAGE_ID_IN_PRODUCTION: "ecom-3",
    GHL_ECOM_STAGE_ID_QC_READY: "ecom-4",
    GHL_ECOM_STAGE_ID_DISPATCHED: "ecom-5",
    GHL_ECOM_STAGE_ID_DELIVERED: "ecom-6",
    GHL_FACTORY_STAGE_IDS: "factory-entry-a,factory-entry-b",
    GHL_WON_STAGE_IDS: "won-1",
    GHL_STAGE_ID_IN_PRODUCTION: "rev-1",
    GHL_STAGE_ID_BUILD_COMPLETE: "rev-2",
    GHL_STAGE_ID_READY_TO_SHIP: "rev-3",
    GHL_STAGE_ID_DELIVERED: "rev-4",
  };

  it("passes when ecom ids are unique and disjoint from factory/won/reverse ids", () => {
    expect(() => assertEcomStageConfigDisjoint(base)).not.toThrow();
  });

  it("rejects duplicate ecom stage ids", () => {
    expect(() =>
      assertEcomStageConfigDisjoint({
        ...base,
        GHL_ECOM_STAGE_ID_DELIVERED: "ecom-1",
      }),
    ).toThrow(/duplicate target stage id/i);
  });

  it("rejects collision with GHL_FACTORY_STAGE_IDS", () => {
    expect(() =>
      assertEcomStageConfigDisjoint({
        ...base,
        GHL_ECOM_STAGE_ID_QUEUED_FACTORY: "factory-entry-a",
      }),
    ).toThrow(/echo-loop hazard/i);
  });

  it("rejects collision with factory reverse-sync GHL_STAGE_ID_*", () => {
    expect(() =>
      assertEcomStageConfigDisjoint({
        ...base,
        GHL_ECOM_STAGE_ID_IN_PRODUCTION: "rev-1",
      }),
    ).toThrow(/echo-loop hazard/i);
  });
});

describe("SOLANA_BEACH_PICKUP mode representation", () => {
  it("is a first-class fulfillment mode", () => {
    expect(ECOM_FULFILLMENT_MODES).toContain("SOLANA_BEACH_PICKUP");
    expect(isEcomFulfillmentMode("SOLANA_BEACH_PICKUP")).toBe(true);
    expect(isSolanaBeachPickupMode("SOLANA_BEACH_PICKUP")).toBe(true);
    expect(isSolanaBeachPickupMode("SCOTTSDALE_PICKUP")).toBe(false);
  });

  it("pickupRecognitionGate skips Arizona QBO for Solana with shared skip codes", () => {
    expect(ECOM_SOLANA_SKIP_REASON).toBe(SOLANA_BEACH_SKIP_REASON);
    expect(ECOM_SOLANA_EXCLUDED_CODE).toBe(SOLANA_BEACH_EXCLUDED);

    const solana = pickupRecognitionGate("SOLANA_BEACH_PICKUP");
    expect(solana).toEqual({
      recognize: false,
      mode: "SOLANA_BEACH_PICKUP",
      skipped: "solana_beach_separate_books",
      code: "SOLANA_BEACH_EXCLUDED",
    });

    const scottsdale = pickupRecognitionGate("SCOTTSDALE_PICKUP");
    expect(scottsdale).toEqual({ recognize: true, mode: "SCOTTSDALE_PICKUP" });

    const factory = pickupRecognitionGate("FACTORY_DELIVERY_TEAM");
    expect(factory).toEqual({ recognize: true, mode: "FACTORY_DELIVERY_TEAM" });
  });
});
