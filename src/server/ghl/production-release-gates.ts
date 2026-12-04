/**
 * 3-gate Katana manufacturing-order release rule (fail closed).
 *
 * Gate 1 — Factory order complete (specs/BOM / FIN+FAB mapping finalized).
 * Gate 2 — Final payment received in full OR explicit upper-management holdback.
 * Gate 3 — Delivery scheduled by the delivery team.
 *
 * A deposit (`deposit_paid`) may queue `order_intake` for material prep only.
 * It never satisfies Gate 2 and must never release a Katana MO.
 *
 * Evidence is stored under `order_intake.raw_payload._hub.productionRelease`
 * (no schema migration this phase).
 */

export const HUB_PRODUCTION_RELEASE_KEY = "_hub" as const;

export type ProductionReleaseHoldback = {
  approvedAt: string;
  approvedBy: string;
  role: "Ops_Manager" | "SuperAdmin";
  reason: string;
};

export type ProductionReleaseDelivery = {
  scheduledAt: string;
  scheduledBy: string;
  /** Optional board / appointment reference until delivery_stops ships. */
  stopRef?: string | null;
};

export type ProductionReleaseEvidenceRecord = {
  factoryOrderCompleteAt?: string | null;
  factoryOrderCompleteBy?: string | null;
  holdback?: ProductionReleaseHoldback | null;
  delivery?: ProductionReleaseDelivery | null;
};

export type ProductionReleaseEvidence = {
  /** Specs/BOM finalized — mapped FIN/FAB lines present and marked complete. */
  factoryOrderComplete: boolean;
  /** Quote status is `paid` (balance collected). `deposit_paid` alone is false. */
  finalPaymentReceived: boolean;
  /** Explicit Ops_Manager/SuperAdmin holdback approval. */
  holdbackApproved: boolean;
  /** Delivery team scheduled a stop. */
  deliveryScheduled: boolean;
  /** Quote status for diagnostics (never treats deposit_paid as paid-in-full). */
  quoteStatus?: string | null;
};

export type ProductionReleaseGateId =
  | "factory_order_complete"
  | "final_payment_or_holdback"
  | "delivery_scheduled";

export type ProductionReleaseDecision =
  | { ok: true }
  | { ok: false; missing: ProductionReleaseGateId[]; message: string };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Read Hub production-release evidence from an order_intake raw_payload. */
export function readProductionReleaseRecord(
  rawPayload: unknown,
): ProductionReleaseEvidenceRecord {
  const root = asRecord(rawPayload);
  const hub = asRecord(root?.[HUB_PRODUCTION_RELEASE_KEY]);
  const release = asRecord(hub?.productionRelease);
  if (!release) return {};

  const holdbackRaw = asRecord(release.holdback);
  const deliveryRaw = asRecord(release.delivery);

  const holdback: ProductionReleaseHoldback | null = holdbackRaw
    ? {
        approvedAt: String(holdbackRaw.approvedAt ?? ""),
        approvedBy: String(holdbackRaw.approvedBy ?? ""),
        role:
          holdbackRaw.role === "SuperAdmin" ? "SuperAdmin" : "Ops_Manager",
        reason: String(holdbackRaw.reason ?? ""),
      }
    : null;

  const delivery: ProductionReleaseDelivery | null = deliveryRaw
    ? {
        scheduledAt: String(deliveryRaw.scheduledAt ?? ""),
        scheduledBy: String(deliveryRaw.scheduledBy ?? ""),
        stopRef:
          deliveryRaw.stopRef == null ? null : String(deliveryRaw.stopRef),
      }
    : null;

  return {
    factoryOrderCompleteAt:
      release.factoryOrderCompleteAt == null
        ? null
        : String(release.factoryOrderCompleteAt),
    factoryOrderCompleteBy:
      release.factoryOrderCompleteBy == null
        ? null
        : String(release.factoryOrderCompleteBy),
    holdback: holdback?.approvedAt && holdback.approvedBy ? holdback : null,
    delivery: delivery?.scheduledAt && delivery.scheduledBy ? delivery : null,
  };
}

/** Merge Hub production-release evidence into raw_payload without dropping GHL fields. */
export function mergeProductionReleaseRecord(
  rawPayload: unknown,
  patch: Partial<ProductionReleaseEvidenceRecord>,
): Record<string, unknown> {
  const root = asRecord(rawPayload) ?? {};
  const hub = asRecord(root[HUB_PRODUCTION_RELEASE_KEY]) ?? {};
  const prior = readProductionReleaseRecord(root);
  const next: ProductionReleaseEvidenceRecord = {
    factoryOrderCompleteAt:
      patch.factoryOrderCompleteAt !== undefined
        ? patch.factoryOrderCompleteAt
        : prior.factoryOrderCompleteAt,
    factoryOrderCompleteBy:
      patch.factoryOrderCompleteBy !== undefined
        ? patch.factoryOrderCompleteBy
        : prior.factoryOrderCompleteBy,
    holdback: patch.holdback !== undefined ? patch.holdback : prior.holdback,
    delivery: patch.delivery !== undefined ? patch.delivery : prior.delivery,
  };
  return {
    ...root,
    [HUB_PRODUCTION_RELEASE_KEY]: {
      ...hub,
      productionRelease: next,
    },
  };
}

/**
 * Mapped FIN/FAB lines mean triage finished specs for the GHL factory path.
 * Used together with the explicit complete stamp for Gate 1.
 */
export function mappedLinesAreComplete(
  mappedLines: ReadonlyArray<{ finSku?: string; fabricSku?: string; quantity?: number }> | null | undefined,
): boolean {
  if (!Array.isArray(mappedLines) || mappedLines.length === 0) return false;
  for (const line of mappedLines) {
    const fin = String(line.finSku ?? "").trim().toUpperCase();
    const fab = String(line.fabricSku ?? "").trim().toUpperCase();
    const qty = Number(line.quantity);
    if (!fin.startsWith("FIN-") || !fab.startsWith("FAB-")) return false;
    if (!Number.isFinite(qty) || qty <= 0) return false;
  }
  return true;
}

export function buildProductionReleaseEvidence(input: {
  record: ProductionReleaseEvidenceRecord;
  mappedLinesComplete: boolean;
  /** Latest quote status for this opportunity, if any. */
  quoteStatus?: string | null;
}): ProductionReleaseEvidence {
  const status = input.quoteStatus?.trim().toLowerCase() ?? null;
  const finalPaymentReceived = status === "paid" || status === "converted";
  // deposit_paid is intentionally NOT final payment.
  return {
    factoryOrderComplete:
      input.mappedLinesComplete && Boolean(input.record.factoryOrderCompleteAt),
    finalPaymentReceived,
    holdbackApproved: Boolean(input.record.holdback?.approvedAt),
    deliveryScheduled: Boolean(input.record.delivery?.scheduledAt),
    quoteStatus: input.quoteStatus ?? null,
  };
}

/** Pure 3-gate decision — never elevates deposit_paid to paid-in-full. */
export function decideKatanaProductionRelease(
  evidence: ProductionReleaseEvidence,
): ProductionReleaseDecision {
  const missing: ProductionReleaseGateId[] = [];

  if (!evidence.factoryOrderComplete) {
    missing.push("factory_order_complete");
  }
  if (!evidence.finalPaymentReceived && !evidence.holdbackApproved) {
    missing.push("final_payment_or_holdback");
  }
  if (!evidence.deliveryScheduled) {
    missing.push("delivery_scheduled");
  }

  if (missing.length === 0) return { ok: true };

  const parts: string[] = [];
  if (missing.includes("factory_order_complete")) {
    parts.push("factory order incomplete (specs/BOM not finalized)");
  }
  if (missing.includes("final_payment_or_holdback")) {
    const statusNote =
      evidence.quoteStatus === "deposit_paid"
        ? "deposit_paid alone never releases production"
        : "final payment not received and no holdback approval";
    parts.push(statusNote);
  }
  if (missing.includes("delivery_scheduled")) {
    parts.push("delivery not scheduled");
  }

  return {
    ok: false,
    missing,
    message: `Katana MO release blocked — ${parts.join("; ")}.`,
  };
}
