/**
 * Phase 6 daily "Google & AI search" probe (ADR-6.3).
 * Cron `0 13 * * *` UTC (06:00 America/Phoenix), its own concurrency key, singleton skip.
 * Step 1: GET-only SEO probes of the public storefront. Step 2: attribution SHADOW pass
 * (reads CRM contacts, logs only when ALL_EO_MODE=live, never writes to the CRM).
 * Both steps are idempotent and return plain summaries (no raw payloads).
 */
import { inngest } from "@/inngest/client";
import { runAttributionShadowPass } from "@/server/ghl/first-touch-attribution";
import { runSeoProbes } from "@/server/sentinel/seo-probes";

export const SENTINEL_SEO_DAILY_CRON = "0 13 * * *";

export const sentinelSeoDailyProbe = inngest.createFunction(
  {
    id: "sentinel-seo-daily-probe",
    name: "Sentinel · Google & AI search probes + attribution shadow (daily)",
    triggers: [{ cron: SENTINEL_SEO_DAILY_CRON }],
    singleton: { mode: "skip" },
    concurrency: { limit: 1, key: '"sentinel-seo-daily"' },
    priority: { run: "-50" },
    retries: 1,
  },
  async ({ step }) => {
    const probes = await step.run("run-seo-probes", async () => runSeoProbes());
    const attribution = await step.run("run-attribution-shadow", async () => runAttributionShadowPass());
    return { ok: true as const, probes, attribution, wooWrites: 0 as const, ghlWrites: 0 as const };
  },
);
