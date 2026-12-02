/**
 * Green / Red live e-commerce sync presentation helpers (Phase L).
 * Pure — does not flip ledger / mutation mode flags.
 */

import type { WooSyncStatus } from "@/server/woocommerce/woo-catalog-sync";

export type LiveEcommerceSyncTone = "green" | "red" | "amber" | "neutral";

export type LiveEcommerceSyncPresentation = {
  tone: LiveEcommerceSyncTone;
  /** Short badge label for catalog rows */
  label: string;
  /** Longer tooltip / title */
  title: string;
  /** data-sync-state value for tests */
  state: "live_synced" | "out_of_sync" | "error" | "not_live";
  /** Tailwind classes for the pill */
  pillClass: string;
  /** Dot color class */
  dotClass: string;
};

/**
 * Map WooSyncStatus (+ optional field-level differs) to operator-facing green/red.
 * - synced → Green Live / Synced
 * - dirty / never / missing Woo → Red Out of Sync / Not Live
 * - error → Red (error emphasis)
 */
export function liveEcommerceSyncPresentation(
  status: WooSyncStatus | undefined | null,
  opts?: { fieldDiffers?: boolean; wooMissing?: boolean },
): LiveEcommerceSyncPresentation {
  if (opts?.fieldDiffers || opts?.wooMissing) {
    return {
      tone: "red",
      label: "Out of Sync",
      title: opts.wooMissing
        ? "Not Live on E-Commerce — no matching Woo product"
        : "Out of Sync — Hub and WooCommerce differ",
      state: opts.wooMissing ? "not_live" : "out_of_sync",
      pillClass: "border-rose-400 bg-rose-50 text-rose-900",
      dotClass: "bg-rose-500",
    };
  }

  switch (status) {
    case "synced":
      return {
        tone: "green",
        label: "Live / Synced",
        title: "Live / Synced on E-Commerce — no pending drift",
        state: "live_synced",
        pillClass: "border-emerald-400 bg-emerald-50 text-emerald-900",
        dotClass: "bg-emerald-500",
      };
    case "error":
      return {
        tone: "red",
        label: "Out of Sync",
        title: "Out of Sync — last Woo sync error",
        state: "error",
        pillClass: "border-rose-400 bg-rose-50 text-rose-900",
        dotClass: "bg-rose-500",
      };
    case "dirty":
      return {
        tone: "red",
        label: "Out of Sync",
        title: "Out of Sync — Hub modified; needs push to E-Commerce",
        state: "out_of_sync",
        pillClass: "border-rose-400 bg-rose-50 text-rose-900",
        dotClass: "bg-rose-500",
      };
    case "never":
    default:
      return {
        tone: "red",
        label: "Not Live",
        title: "Not Live on E-Commerce — not yet pushed / published",
        state: "not_live",
        pillClass: "border-rose-300 bg-rose-50 text-rose-800",
        dotClass: "bg-rose-400",
      };
  }
}

/** Field-row indicator inside Hub vs Woo modal. */
export function fieldSyncPresentation(differs: boolean): LiveEcommerceSyncPresentation {
  return liveEcommerceSyncPresentation(differs ? "dirty" : "synced", {
    fieldDiffers: differs,
  });
}
