/**
 * Go-live ops visibility — pure classifiers so provisional MOs, ledger triage,
 * quarantine, and penny-balance drift cannot read as completed/verified.
 */

import {
  PROVISIONAL_BOM_STATUS,
  PROVISIONAL_RECIPE,
  buildProvisionalMoOpsWarning,
} from "@/server/ecommerce/provisional-shell";

/** Mirrors `WOO_LEDGER_TRIAGED_STEP` without importing server-only ledger-leg (DB). */
export const LEDGER_TRIAGED_STEP = "ledger_triaged_for_qbo" as const;

export type OpsVisibilitySeverity = "info" | "warn" | "error";

export type OpsVisibilityFlag = {
  code:
    | "ledger_triaged_for_qbo"
    | "provisional_shell_mo"
    | "quarantined_paid_order"
    | "penny_balance_mismatch"
    | "saga_manual_intervention";
  severity: OpsVisibilitySeverity;
  message: string;
};

export type OrderOpsVisibility = {
  /** False whenever any unresolved triage/warning flag is present. */
  verifiedComplete: boolean;
  flags: OpsVisibilityFlag[];
};

const GENERIC_RM = new Set<string>(PROVISIONAL_RECIPE);

/**
 * Detect provisional / generic-RM manufacturing risk from resolved flags or
 * finish SKUs that still point at RM-FAB-GENERIC / RM-PWD-GENERIC.
 */
export function detectProvisionalMoRisk(input: {
  provisionalShell?: boolean | null;
  finishSkus?: ReadonlyArray<string | null | undefined> | null;
  bomStatus?: string | null;
}): OpsVisibilityFlag | null {
  const finishes = (input.finishSkus ?? [])
    .map((s) => (s ?? "").trim().toUpperCase())
    .filter(Boolean);
  const hasGenericRm = finishes.some((sku) => GENERIC_RM.has(sku));
  const provisional =
    input.provisionalShell === true ||
    input.bomStatus === PROVISIONAL_BOM_STATUS ||
    hasGenericRm;
  if (!provisional) return null;
  const warning = buildProvisionalMoOpsWarning({
    provisionalShell: true,
    fabricSku: finishes.find((s) => s.startsWith("RM-FAB") || s.startsWith("FAB-")) ?? null,
    powderSku: finishes.find((s) => s.startsWith("RM-PWD") || s.startsWith("PWD-")) ?? null,
  });
  return warning;
}

/** Classify whether an order may be treated as completed/verified by ops. */
export function classifyOrderOpsVisibility(input: {
  sagaStatus?: string | null;
  currentStep?: string | null;
  quarantineId?: number | null;
  provisionalShellLines?: number | null;
  finishSkus?: ReadonlyArray<string | null | undefined> | null;
  pennyBalanceOk?: boolean | null;
  /** Optional operator-facing detail (expected vs actual Δ, fee_lines note). */
  pennyBalanceMessage?: string | null;
}): OrderOpsVisibility {
  const flags: OpsVisibilityFlag[] = [];

  if (input.quarantineId != null) {
    flags.push({
      code: "quarantined_paid_order",
      severity: "error",
      message:
        "Paid order is held in quarantine — manufacturing must not be treated as verified until replay clears the hold.",
    });
  }

  if (input.currentStep === LEDGER_TRIAGED_STEP) {
    flags.push({
      code: "ledger_triaged_for_qbo",
      severity: "warn",
      message:
        "QBO ledger parked in ledger_triage (ledger_triaged_for_qbo) — saga may show COMPLETED but accounting is unresolved.",
    });
  }

  if (input.sagaStatus === "SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION") {
    flags.push({
      code: "saga_manual_intervention",
      severity: "error",
      message:
        "Saga requires manual intervention — never treat as completed/verified.",
    });
  }

  const provisionalCount = Math.max(0, Math.floor(input.provisionalShellLines ?? 0));
  if (provisionalCount > 0) {
    flags.push({
      code: "provisional_shell_mo",
      severity: "warn",
      message: `${provisionalCount} line(s) used a provisional shell (RM-FAB-GENERIC / RM-PWD-GENERIC) — Factory BOM must be completed before treating MO as verified.`,
    });
  } else {
    const fromFinishes = detectProvisionalMoRisk({
      finishSkus: input.finishSkus,
    });
    if (fromFinishes) flags.push(fromFinishes);
  }

  if (input.pennyBalanceOk === false) {
    flags.push({
      code: "penny_balance_mismatch",
      severity: "warn",
      message:
        input.pennyBalanceMessage?.trim() ||
        "Woo order penny-balance check failed — line items + fees/discounts/shipping/tax do not match order.total; do not treat ledger amounts as verified.",
    });
  }

  return {
    verifiedComplete: flags.length === 0,
    flags,
  };
}
