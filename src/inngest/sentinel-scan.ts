/**
 * PR #43 — Storefront Sentinel automation.
 * - Event: 15s after Sync Family → Tier-1 family scan
 * - Cron: 5:30 AM MST (`30 12 * * *` UTC) full 41-family sweep
 * Zero Woo writes. Creds from Hub vendor_credentials only.
 */

import { inngest } from "@/inngest/client";
import { runTier1Scan } from "@/server/sentinel/tier1Scanner";

export const SENTINEL_FAMILY_SCAN_EVENT = "sentinel/family.scan.requested" as const;
export const SENTINEL_POST_SYNC_SLEEP = "15s" as const;
/** 5:30 AM America/Denver (MST/MDT) ≈ 12:30 UTC during MST. */
export const SENTINEL_DAILY_CRON = "30 12 * * *";

export type SentinelFamilyScanEventData = {
  wooProductId: number;
  familySku?: string | null;
  familyTitle?: string | null;
  trigger?: "post_sync" | "manual" | "api";
};

export async function runTier1FamilyScan(input: {
  wooProductId: number;
  triggeredBy?: string | null;
}) {
  return runTier1Scan({
    scope: "family",
    wooProductId: input.wooProductId,
    triggeredBy: input.triggeredBy ?? "post_sync",
    downloadImages: false,
  });
}

export async function runTier1AllPhase1Scan(triggeredBy: string) {
  return runTier1Scan({
    scope: "all",
    triggeredBy,
    downloadImages: false,
  });
}

/** 15s debounce after Sync Family to WooCommerce completes. */
export const sentinelPostSyncFamilyScan = inngest.createFunction(
  {
    id: "sentinel-post-sync-family-scan",
    name: "Sentinel · post-sync family scan (15s)",
    triggers: [{ event: SENTINEL_FAMILY_SCAN_EVENT }],
    concurrency: [{ limit: 2 }],
    priority: { run: "-25" },
    retries: 1,
  },
  async ({ event, step }) => {
    const data = event.data as SentinelFamilyScanEventData;
    const wooProductId = Number(data.wooProductId);
    if (!Number.isFinite(wooProductId) || wooProductId <= 0) {
      return { ok: false as const, error: "Invalid wooProductId" };
    }

    await step.sleep("wait-for-woo-propagation", SENTINEL_POST_SYNC_SLEEP);

    const result = await step.run("run-tier1-family-scan", async () =>
      runTier1FamilyScan({
        wooProductId,
        triggeredBy: data.trigger ?? "post_sync",
      }),
    );

    return {
      ok: true as const,
      runId: result.runId,
      wooProductId,
      standInCount: result.summary.standInCount,
      ghostWapfPillowCount: result.summary.ghostWapfPillowCount,
      openAfterSuppressions: result.summary.openAfterSuppressions,
      wooWrites: 0 as const,
    };
  },
);

/** Daily 5:30 AM MST full 41-family Tier-1 sweep. */
export const sentinelDailyPhase1Sweep = inngest.createFunction(
  {
    id: "sentinel-daily-phase1-sweep",
    name: "Sentinel · daily 41-family Tier-1 sweep (5:30 AM MST)",
    triggers: [{ cron: SENTINEL_DAILY_CRON }],
    singleton: { mode: "skip" },
    concurrency: { limit: 1 },
    priority: { run: "-50" },
    retries: 1,
  },
  async ({ step }) => {
    const result = await step.run("run-tier1-all-phase1", async () =>
      runTier1AllPhase1Scan("daily_cron"),
    );
    return {
      ok: true as const,
      runId: result.runId,
      familyCount: result.summary.familyCount,
      standInCount: result.summary.standInCount,
      ghostWapfPillowCount: result.summary.ghostWapfPillowCount,
      archiveOk: result.summary.archiveOk,
      wooWrites: 0 as const,
    };
  },
);
