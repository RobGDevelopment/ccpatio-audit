/**
 * Scheduled 2-hour throttled Katana → Hub self-healing cron + manual trigger.
 * Binding: autonomous-katana-baton-pass.
 */
import { inngest } from "@/inngest/client";
import { runKatanaStep } from "./katana-step";
import {
  KATANA_RECONCILE_EVENT,
  runKatanaCatalogReconcile,
} from "@/server/katana/catalog-reconcile";
import {
  KATANA_CATALOG_BG_CONCURRENCY,
  runWithKatanaCatalogBudget,
} from "@/server/sre/katana-throttle";

export const katanaCatalogReconcile = inngest.createFunction(
  {
    id: "katana-catalog-reconcile",
    name: "Katana catalog reconcile (self-heal)",
    triggers: [
      { cron: "0 */6 * * *" },
      { event: KATANA_RECONCILE_EVENT },
    ],
    singleton: { mode: "skip" },
    priority: { run: "-50" },
    // Phase 1 F6: catalog lane (never the live-order `katana-tenant` slot) + 30% budget.
    concurrency: [{ limit: 1 }, KATANA_CATALOG_BG_CONCURRENCY],
    // ≤ 30 Katana-facing runs / minute across the env (defense in depth vs 429).
    throttle: { limit: 30, period: "1m" },
    retries: 2,
  },
  async ({ step }) => {
    return runKatanaStep(step, "reconcile-katana-catalog", () =>
      runWithKatanaCatalogBudget(() => runKatanaCatalogReconcile()),
    );
  },
);
