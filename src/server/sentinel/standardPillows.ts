/**
 * PR #47 — Per-product "Includes Standard Pillows (Needs Confirmation)".
 * 0 automatic WooCommerce writes. Confirmation is Hub-side only until PR #48.
 */
import {
  collectWapfPillowFieldMeta,
  hasLegacyWapfPillowGroup,
} from "@/server/sentinel/wapfPillow";

export const STANDARD_PILLOWS_CONFIRMATION_STATUSES = [
  "needs_confirmation",
  "confirmed",
] as const;

export type StandardPillowsConfirmationStatus =
  (typeof STANDARD_PILLOWS_CONFIRMATION_STATUSES)[number];

export type StandardPillowsState = {
  includesStandardPillows: boolean;
  standardPillowsCount: number | null;
  confirmationStatus: StandardPillowsConfirmationStatus;
  confirmedBy: string | null;
  confirmedAt: string | null;
};

export type StandardPillowsIssueDraft = {
  checkCode:
    | "standard_pillows_needs_confirmation"
    | "standard_pillow_missing_color_swatches";
  severity: "info" | "warn";
  title: string;
  detail: Record<string, unknown>;
};

/**
 * Backfill rule: families whose live WAPF currently carries a top Pillow*
 * field → includes_standard_pillows = true (24 families). Others false (17).
 */
export function backfillIncludesStandardPillows(wapfFieldgroup: unknown): boolean {
  return hasLegacyWapfPillowGroup(wapfFieldgroup);
}

export function confirmStandardPillows(input: {
  includes: boolean;
  count?: number | null;
  actorEmail: string;
  now?: Date;
}): StandardPillowsState {
  return {
    includesStandardPillows: input.includes,
    standardPillowsCount:
      input.includes && typeof input.count === "number" ? input.count : null,
    confirmationStatus: "confirmed",
    confirmedBy: input.actorEmail,
    confirmedAt: (input.now ?? new Date()).toISOString(),
  };
}

export function detectStandardPillowsIssues(input: {
  includesStandardPillows: boolean;
  confirmationStatus: StandardPillowsConfirmationStatus;
  wapfFieldgroup: unknown;
}): StandardPillowsIssueDraft[] {
  const issues: StandardPillowsIssueDraft[] = [];
  const hasWapf = hasLegacyWapfPillowGroup(input.wapfFieldgroup);

  if (
    (hasWapf || input.includesStandardPillows) &&
    input.confirmationStatus === "needs_confirmation"
  ) {
    issues.push({
      checkCode: "standard_pillows_needs_confirmation",
      severity: "info",
      title:
        "Standard Pillows: Live page currently includes a base Pillow selector (Yes / No) — please confirm",
      detail: {
        includes_standard_pillows: input.includesStandardPillows,
        live_wapf_pillow_present: hasWapf,
        woo_writes: 0,
      },
    });
  }

  if (input.includesStandardPillows || hasWapf) {
    const meta = collectWapfPillowFieldMeta(input.wapfFieldgroup);
    if (meta.hit && meta.colorSwatchSquareCount === 0 && meta.optionCount > 0) {
      issues.push({
        checkCode: "standard_pillow_missing_color_swatches",
        severity: "warn",
        title:
          "Standard Pillow WAPF shows text radios (Sunbrella vs Ultraleather) with 0 color swatch squares",
        detail: {
          option_count: meta.optionCount,
          color_swatch_square_count: 0,
          option_labels: meta.optionLabels,
          woo_writes: 0,
        },
      });
    }
  }

  return issues;
}
