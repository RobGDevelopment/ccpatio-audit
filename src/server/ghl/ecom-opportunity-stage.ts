/**
 * Packet ghl-ecom-3 — monotonic GHL E-Commerce Opportunity stage writer.
 *
 * Parallel to `opportunity-stage.ts` (factory pipeline) but scoped to
 * `GHL_ECOM_PIPELINE_ID` / `GHL_ECOM_STAGE_ID_*` only.
 *
 * Invariants:
 *  - Zero Katana imports.
 *  - Zero Path A intake-table imports.
 *  - PUT body carries strictly `{ pipelineId, pipelineStageId }`.
 *  - Never regresses within the ecom stage rank set.
 */

import { logStructured } from "@/lib/log/structured";
import {
  ECOMMERCE_STAGES,
  ECOMMERCE_STAGE_RANK,
  assertEcomStageConfigDisjoint,
  ecomStageIdFor,
  type EcommerceStage,
  type EcomStageEnvMap,
} from "@/server/ecommerce/ecom-order-stage";
import {
  asGhlRecord,
  ghlGet,
  ghlPut,
  type GhlResult,
} from "@/server/ghl/private-api";

const MOVABLE_OPPORTUNITY_STATUSES: ReadonlySet<string> = new Set(["open", "won"]);

export type MoveEcomOpportunityStageSkipReason =
  | "stage_unconfigured"
  | "wrong_location"
  | "foreign_status"
  | "wrong_pipeline"
  | "already_at_or_past"
  | "foreign_stage";

export type MoveEcomOpportunityStageResult =
  | {
      moved: true;
      fromStageId: string | null;
      targetStageId: string;
      raceDetected?: boolean;
    }
  | {
      moved: false;
      reason: MoveEcomOpportunityStageSkipReason;
    };

export type MoveEcomOpportunityStageDeps = {
  getGhl: (path: string) => Promise<GhlResult>;
  putGhl: (path: string, body: unknown) => Promise<GhlResult>;
};

function extractOpportunityRecord(body: unknown): Record<string, unknown> | null {
  const root = asGhlRecord(body);
  return asGhlRecord(root?.opportunity) ?? root;
}

function configuredEcomTargets(
  env: EcomStageEnvMap,
): Array<{ stage: EcommerceStage; stageId: string; rank: number }> {
  const list: Array<{ stage: EcommerceStage; stageId: string; rank: number }> = [];
  for (const stage of ECOMMERCE_STAGES) {
    const id = ecomStageIdFor(stage, env);
    if (id !== null) {
      list.push({ stage, stageId: id, rank: ECOMMERCE_STAGE_RANK[stage] });
    }
  }
  return list;
}

/**
 * Move an Opportunity forward within `GHL_ECOM_PIPELINE_ID` only.
 * Rejects foreign pipelines and never regresses an already-advanced ecom stage.
 */
export async function moveEcomOpportunityStage(
  input: {
    opportunityId: string;
    targetStage: EcommerceStage;
    env?: EcomStageEnvMap;
  },
  deps: MoveEcomOpportunityStageDeps = { getGhl: ghlGet, putGhl: ghlPut },
): Promise<MoveEcomOpportunityStageResult> {
  const env = input.env ?? process.env;
  assertEcomStageConfigDisjoint(env);

  const id = input.opportunityId.trim();
  if (!id) {
    throw new Error("Opportunity id is required.");
  }

  const targetStageId = ecomStageIdFor(input.targetStage, env);
  if (!targetStageId) {
    return { moved: false, reason: "stage_unconfigured" };
  }

  const targetRank = ECOMMERCE_STAGE_RANK[input.targetStage];
  const encodedPath = `/opportunities/${encodeURIComponent(id)}`;

  const loaded = await deps.getGhl(encodedPath);
  if (!loaded.ok) {
    throw new Error(loaded.error);
  }

  const opportunity = extractOpportunityRecord(loaded.body);
  const expectedLocationId = (env.GHL_LOCATION_ID?.trim() || loaded.locationId || "").trim();
  const oppLocationId =
    typeof opportunity?.locationId === "string" ? opportunity.locationId.trim() : "";
  if (!expectedLocationId || !oppLocationId || oppLocationId !== expectedLocationId) {
    return { moved: false, reason: "wrong_location" };
  }

  const oppStatus =
    typeof opportunity?.status === "string" ? opportunity.status.trim().toLowerCase() : "";
  if (!MOVABLE_OPPORTUNITY_STATUSES.has(oppStatus)) {
    return { moved: false, reason: "foreign_status" };
  }

  const ecomPipelineId = env.GHL_ECOM_PIPELINE_ID?.trim() ?? "";
  const oppPipelineId =
    typeof opportunity?.pipelineId === "string" ? opportunity.pipelineId.trim() : "";
  if (!ecomPipelineId || oppPipelineId !== ecomPipelineId) {
    return { moved: false, reason: "wrong_pipeline" };
  }

  const ourRankByStageId = new Map<string, number>();
  for (const item of configuredEcomTargets(env)) {
    ourRankByStageId.set(item.stageId, item.rank);
  }

  const currentStageId =
    typeof opportunity?.pipelineStageId === "string"
      ? opportunity.pipelineStageId.trim()
      : "";

  if (ourRankByStageId.has(currentStageId)) {
    const currentRank = ourRankByStageId.get(currentStageId)!;
    if (currentRank >= targetRank) {
      return { moved: false, reason: "already_at_or_past" };
    }
  } else if (currentStageId) {
    // Unknown stage inside ecom pipeline: allow forward move from entry/unknown.
    // Completely foreign stage ids outside our map are still movable once (bootstrap),
    // but we never regress once we own the rank map.
    logStructured("info", "ghl-ecom-stage-bootstrap", {
      targetStage: input.targetStage,
      currentStageId,
    });
  }

  const putResult = await deps.putGhl(encodedPath, {
    pipelineId: ecomPipelineId,
    pipelineStageId: targetStageId,
  });
  if (!putResult.ok) {
    throw new Error(putResult.error);
  }

  const verifyResult = await deps.getGhl(encodedPath);
  if (verifyResult.ok) {
    const afterOpp = extractOpportunityRecord(verifyResult.body);
    const afterStageId =
      typeof afterOpp?.pipelineStageId === "string"
        ? afterOpp.pipelineStageId.trim()
        : "";
    const afterStatus =
      typeof afterOpp?.status === "string" ? afterOpp.status.trim().toLowerCase() : "";
    if (afterStageId !== targetStageId || !MOVABLE_OPPORTUNITY_STATUSES.has(afterStatus)) {
      logStructured("warn", "ghl-ecom-stage-race-detected", {
        expectedStageId: targetStageId,
        observedStageId: afterStageId || null,
        observedStatus: afterStatus || null,
      });
      return {
        moved: true,
        fromStageId: currentStageId || null,
        targetStageId,
        raceDetected: true,
      };
    }
  } else {
    logStructured("warn", "ghl-ecom-stage-post-verify-unavailable", {
      targetStage: input.targetStage,
    });
  }

  return {
    moved: true,
    fromStageId: currentStageId || null,
    targetStageId,
  };
}
