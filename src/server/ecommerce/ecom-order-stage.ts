/**
 * Packet ghl-ecom-1 — pure E-Commerce order stage / stepper / GHL env guards.
 *
 * Zero I/O. Zero Katana / GHL HTTP. Enforced in TypeScript only.
 */

import {
  factoryStageIdsFromEnv,
  wonStageIdsFromEnv,
} from "@/server/ghl/factory-stage";

/** Layer A — GHL E-Commerce Orders pipeline stages (hub SoT). */
export const ECOMMERCE_STAGES = [
  "order_paid",
  "queued_factory",
  "in_production",
  "qc_ready",
  "dispatched",
  "delivered",
] as const;

export type EcommerceStage = (typeof ECOMMERCE_STAGES)[number];

export const ECOMMERCE_STAGE_RANK: Record<EcommerceStage, number> = {
  order_paid: 1,
  queued_factory: 2,
  in_production: 3,
  qc_ready: 4,
  dispatched: 5,
  delivered: 6,
};

/** Fulfillment modes on `ecommerce_order_mirrors` (includes Solana visibility). */
export const ECOM_FULFILLMENT_MODES = [
  "SCOTTSDALE_PICKUP",
  "SOLANA_BEACH_PICKUP",
  /** $0 Phoenix factory dock will-call (`ccpatio_willcall_factory_phoenix`). */
  "FACTORY_WILL_CALL_PHOENIX",
  "FEDEX_LTL",
  "FACTORY_DELIVERY_TEAM",
] as const;

export type EcomFulfillmentMode = (typeof ECOM_FULFILLMENT_MODES)[number];

/** Layer B — showroom-facing MO progress stepper (iframe). */
export const MO_STEPPER_KEYS = [
  "materials_allocated",
  "frame_powder",
  "cushion_cut_sew",
  "final_assembly_qc",
] as const;

export type MoStepperKey = (typeof MO_STEPPER_KEYS)[number];

export const MO_STEPPER_LABELS: Record<MoStepperKey, string> = {
  materials_allocated: "Materials Allocated",
  frame_powder: "Frame Fabrication & Powder Coat",
  cushion_cut_sew: "Cushion Cut & Sew",
  final_assembly_qc: "Final Assembly & QC",
};

export type MoStepperStepStatus = "pending" | "active" | "done";

export type MoStepperStep = {
  key: MoStepperKey;
  label: string;
  status: MoStepperStepStatus;
};

export type MoStepperProgress = {
  steps: MoStepperStep[];
  /** 0–100 integer percent of completed steps. */
  percent: number;
  currentKey: MoStepperKey | null;
};

/** Persisted on `ecommerce_order_mirrors.mo_progress`. */
export type EcomMoProgressSnapshot = MoStepperProgress;

export type EcomLineSnapshot = {
  lines: Array<{
    name: string;
    sku?: string | null;
    qty?: number | null;
    finishes?: Record<string, string | null | undefined> | null;
    rawMeta?: unknown;
  }>;
};

export type EcomCrmContext = {
  assignedTo?: string | null;
  assignedToName?: string | null;
  source?: string | null;
  tags?: string[];
  isRepeatBuyer?: boolean;
  isTradeOrDesigner?: boolean;
  isVip?: boolean;
  swatchTags?: string[];
  swatchNotes?: string[];
  openShowroomOpportunityId?: string | null;
  /** Denormalized CSR search fields (authorized embed lookup only). */
  customerName?: string | null;
  customerEmail?: string | null;
  customerPhone?: string | null;
  /** Stored GHL Contact phone when it differs from the Woo checkout billing phone. */
  crmPhone?: string | null;
  /** True when reusing a GHL Contact whose stored phone differs from the checkout callback phone. */
  checkoutPhoneDiffersFromCrm?: boolean;
  /** Stored GHL Contact email when it differs from the Woo checkout billing email. */
  crmEmail?: string | null;
  /** True when reusing a GHL Contact (matched by phone) whose stored email differs from checkout email. */
  checkoutEmailDiffersFromCrm?: boolean;
};

export type KatanaMoStatusInput = "NOT_STARTED" | "BLOCKED" | "IN_PROGRESS" | "DONE" | null;

export type MoOperationHint = {
  name?: string | null;
  status?: string | null;
  completed?: boolean | null;
};

export type DeriveMoStepperInput = {
  moStatus: KatanaMoStatusInput;
  /** Optional Katana operation rows (name/status) for finer mapping. */
  operations?: ReadonlyArray<MoOperationHint> | null;
  /** True when materials / recipe rows are reserved or issued. */
  materialsAllocated?: boolean | null;
};

/** Align with `solana-beach-exclusion` skip contract (Packet 6 wiring). */
export const ECOM_SOLANA_SKIP_REASON = "solana_beach_separate_books" as const;
export const ECOM_SOLANA_EXCLUDED_CODE = "SOLANA_BEACH_EXCLUDED" as const;

export type PickupRecognitionGate =
  | { recognize: true; mode: EcomFulfillmentMode }
  | {
      recognize: false;
      mode: "SOLANA_BEACH_PICKUP";
      skipped: typeof ECOM_SOLANA_SKIP_REASON;
      code: typeof ECOM_SOLANA_EXCLUDED_CODE;
    };

const VALID_STAGES: ReadonlySet<string> = new Set(ECOMMERCE_STAGES);
const VALID_MODES: ReadonlySet<string> = new Set(ECOM_FULFILLMENT_MODES);

export function isEcommerceStage(value: unknown): value is EcommerceStage {
  return typeof value === "string" && VALID_STAGES.has(value);
}

export function isEcomFulfillmentMode(value: unknown): value is EcomFulfillmentMode {
  return typeof value === "string" && VALID_MODES.has(value);
}

export function rankOfEcommerceStage(stage: string | null | undefined): number {
  if (!stage || !VALID_STAGES.has(stage)) return 0;
  return ECOMMERCE_STAGE_RANK[stage as EcommerceStage];
}

export function ecommerceStageFromRank(rank: number): EcommerceStage | null {
  for (const stage of ECOMMERCE_STAGES) {
    if (ECOMMERCE_STAGE_RANK[stage] === rank) return stage;
  }
  return null;
}

/** Monotonic forward-only stage moves (equal = already there). */
export function canAdvanceEcommerceStage(
  from: EcommerceStage | null | undefined,
  to: EcommerceStage,
): boolean {
  const fromRank = rankOfEcommerceStage(from);
  const toRank = ECOMMERCE_STAGE_RANK[to];
  return toRank >= fromRank && toRank > 0;
}

export function isSolanaBeachPickupMode(mode: string | null | undefined): boolean {
  return mode === "SOLANA_BEACH_PICKUP";
}

/**
 * Packet 6 gate: Solana Beach pickup advances CRM/mirror only — zero Arizona QBO writes.
 */
export function pickupRecognitionGate(
  mode: EcomFulfillmentMode,
): PickupRecognitionGate {
  if (mode === "SOLANA_BEACH_PICKUP") {
    return {
      recognize: false,
      mode: "SOLANA_BEACH_PICKUP",
      skipped: ECOM_SOLANA_SKIP_REASON,
      code: ECOM_SOLANA_EXCLUDED_CODE,
    };
  }
  return { recognize: true, mode };
}

function opBlob(op: MoOperationHint): string {
  return `${op.name ?? ""} ${op.status ?? ""}`.toLowerCase();
}

function opDone(op: MoOperationHint): boolean {
  if (op.completed === true) return true;
  const status = (op.status ?? "").trim().toUpperCase();
  return status === "DONE" || status === "COMPLETED" || status === "COMPLETE";
}

function opsMatch(
  ops: ReadonlyArray<MoOperationHint>,
  needles: ReadonlyArray<string>,
): { any: boolean; allDone: boolean; anyActive: boolean } {
  const matched = ops.filter((op) => {
    const blob = opBlob(op);
    return needles.some((n) => blob.includes(n));
  });
  if (matched.length === 0) {
    return { any: false, allDone: false, anyActive: false };
  }
  const allDone = matched.every(opDone);
  const anyActive = matched.some((op) => {
    if (opDone(op)) return false;
    const status = (op.status ?? "").trim().toUpperCase();
    return status === "IN_PROGRESS" || status === "ACTIVE" || status === "BLOCKED";
  });
  return { any: true, allDone, anyActive };
}

/**
 * Derive the 4-stage showroom stepper from Katana MO status (+ optional operations).
 *
 * Heuristics when operations are absent:
 * - NOT_STARTED / null → materials pending (or done if materialsAllocated)
 * - IN_PROGRESS / BLOCKED → materials done; earliest incomplete fabrication step active
 * - DONE → all four done
 */
export function deriveMoStepperProgress(input: DeriveMoStepperInput): MoStepperProgress {
  const ops = input.operations ?? [];
  const status = input.moStatus;

  if (status === "DONE") {
    const steps: MoStepperStep[] = MO_STEPPER_KEYS.map((key) => ({
      key,
      label: MO_STEPPER_LABELS[key],
      status: "done" as const,
    }));
    return { steps, percent: 100, currentKey: null };
  }

  const materialsOps = opsMatch(ops, ["material", "allocat", "reserve", "issue", "kit"]);
  const frame = opsMatch(ops, ["frame", "weld", "powder", "coat", "fabricat", "metal"]);
  const cushion = opsMatch(ops, ["cushion", "sew", "upholster", "sunbrella", "fabric", "cut"]);
  const assembly = opsMatch(ops, ["assembl", "qc", "quality", "final", "pack"]);

  const doneFlags = [false, false, false, false];

  if (status === "NOT_STARTED" || status === null) {
    doneFlags[0] = input.materialsAllocated === true || materialsOps.allDone;
  } else if (status === "IN_PROGRESS" || status === "BLOCKED") {
    doneFlags[0] = true;
    if (frame.any || cushion.any || assembly.any) {
      doneFlags[1] = frame.any ? frame.allDone : false;
      doneFlags[2] = cushion.any ? cushion.allDone : false;
      doneFlags[3] = assembly.any ? assembly.allDone : false;
      // If later ops completed without earlier named ops, treat earlier as done.
      if (doneFlags[2] || doneFlags[3]) doneFlags[1] = doneFlags[1] || !frame.any || frame.allDone;
      if (doneFlags[3]) doneFlags[2] = doneFlags[2] || !cushion.any || cushion.allDone;
      if (!frame.any && (cushion.any || assembly.any)) doneFlags[1] = true;
      if (!cushion.any && assembly.any) doneFlags[2] = true;
    }
  }

  const firstIncomplete = doneFlags.findIndex((d) => !d);
  const steps: MoStepperStep[] = MO_STEPPER_KEYS.map((key, i) => {
    let stepStatus: MoStepperStepStatus;
    if (doneFlags[i]) stepStatus = "done";
    else if (i === firstIncomplete) stepStatus = "active";
    else stepStatus = "pending";
    return { key, label: MO_STEPPER_LABELS[key], status: stepStatus };
  });

  const doneCount = steps.filter((s) => s.status === "done").length;
  const percent = Math.round((doneCount / MO_STEPPER_KEYS.length) * 100);
  const current = steps.find((s) => s.status === "active");

  return {
    steps,
    percent,
    currentKey: current?.key ?? null,
  };
}

export type EcomStageEnvMap = Record<string, string | undefined>;

const ECOM_STAGE_ENV_KEYS: Array<{ stage: EcommerceStage; envKey: string }> = [
  { stage: "order_paid", envKey: "GHL_ECOM_STAGE_ID_ORDER_PAID" },
  { stage: "queued_factory", envKey: "GHL_ECOM_STAGE_ID_QUEUED_FACTORY" },
  { stage: "in_production", envKey: "GHL_ECOM_STAGE_ID_IN_PRODUCTION" },
  { stage: "qc_ready", envKey: "GHL_ECOM_STAGE_ID_QC_READY" },
  { stage: "dispatched", envKey: "GHL_ECOM_STAGE_ID_DISPATCHED" },
  { stage: "delivered", envKey: "GHL_ECOM_STAGE_ID_DELIVERED" },
];

const FACTORY_REVERSE_ENV_KEYS = [
  "GHL_STAGE_ID_IN_PRODUCTION",
  "GHL_STAGE_ID_BUILD_COMPLETE",
  "GHL_STAGE_ID_READY_TO_SHIP",
  "GHL_STAGE_ID_DELIVERED",
] as const;

export function ecomStageIdFor(
  stage: EcommerceStage,
  env: EcomStageEnvMap = process.env,
): string | null {
  const row = ECOM_STAGE_ENV_KEYS.find((item) => item.stage === stage);
  const raw = row ? env[row.envKey]?.trim() ?? "" : "";
  return raw.length > 0 ? raw : null;
}

function configuredEcomTargets(
  env: EcomStageEnvMap,
): Array<{ stage: EcommerceStage; stageId: string }> {
  const list: Array<{ stage: EcommerceStage; stageId: string }> = [];
  for (const item of ECOM_STAGE_ENV_KEYS) {
    const id = ecomStageIdFor(item.stage, env);
    if (id !== null) list.push({ stage: item.stage, stageId: id });
  }
  return list;
}

function foreignStageIdSet(env: EcomStageEnvMap): ReadonlySet<string> {
  const set = new Set<string>();
  for (const id of factoryStageIdsFromEnv(env.GHL_FACTORY_STAGE_IDS)) set.add(id);
  for (const id of wonStageIdsFromEnv(env.GHL_WON_STAGE_IDS)) set.add(id);
  for (const key of FACTORY_REVERSE_ENV_KEYS) {
    const id = env[key]?.trim() ?? "";
    if (id.length > 0) set.add(id);
  }
  return set;
}

/**
 * Echo-loop / collision guard: configured `GHL_ECOM_STAGE_ID_*` must be pairwise
 * distinct and disjoint from factory entry stages, won stages, and factory reverse-sync targets.
 */
export function assertEcomStageConfigDisjoint(env: EcomStageEnvMap = process.env): void {
  const foreign = foreignStageIdSet(env);
  const seen = new Set<string>();

  for (const item of configuredEcomTargets(env)) {
    if (seen.has(item.stageId)) {
      throw new Error(
        `GHL ecom stage config invalid: duplicate target stage id "${item.stageId}" across GHL_ECOM_STAGE_ID_* variables.`,
      );
    }
    seen.add(item.stageId);

    if (foreign.has(item.stageId)) {
      throw new Error(
        `GHL ecom stage config invalid: ${item.stage} stage id "${item.stageId}" overlaps GHL_FACTORY_STAGE_IDS, GHL_WON_STAGE_IDS, or GHL_STAGE_ID_* (echo-loop hazard).`,
      );
    }
  }
}
