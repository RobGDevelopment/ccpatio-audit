/**
 * Wave 4 — hourly GET-only storefront / agency drift canary (cron `17 * * * *`, concurrency 1).
 *
 * WooCommerce reads only: `GET /webhooks`, `GET /products?category=626`, `GET /products/<id>/variations`.
 * Hub reads only: the paid-order saga's own SELECT-only alias + `sku_mappings` lookups.
 * It never re-enables webhooks (the 10-minute pull reconciler owns that) and never writes to
 * Woo / Katana / QBO / hub tables. Policy lives in `storefront-drift-policy.ts`.
 *
 * `STOREFRONT_DRIFT_CANARY_MODE=live` sends one Oh-Crap alert per run (P0 every hour, P1-only
 * as a daily digest); the default `log` mode only logs the structured report.
 */
import { inngest } from "@/inngest/client";
import { logStructured } from "@/lib/log/structured";
import { sendOhCrapAlert } from "@/server/alerts/oh-crap";
import { lookupSkusFromHub, resolveAliasesFromHub } from "@/server/woocommerce/sku-resolver";
import {
  countBySeverity,
  driftFinding,
  evaluateCommerceReadiness,
  evaluateWapfCoverage,
  evaluateWebhookHealth,
  formatStorefrontDriftAlert,
  planWapfChoiceChecks,
  readStorefrontDriftConfig,
  shouldAlertStorefrontDrift,
  STOREFRONT_DRIFT_MAX_PRODUCT_PAGES,
  STOREFRONT_ONLINE_CATEGORY_ID,
  type DriftFinding,
  type HubFinishResolution,
  type StorefrontDriftConfig,
  type WapfChoiceCandidate,
  type WooRecord,
} from "@/server/woocommerce/storefront-drift-policy";
import {
  listWooProductsInCategory,
  listWooProductVariations,
  listWooWebhooks,
  resolveWooRestConfig,
  type WooWebhookRecord,
} from "@/server/woocommerce/woo-rest-client";

export const STOREFRONT_DRIFT_CANARY_FN_ID = "storefront-drift-canary";
const PAGE_SIZE = 100;
const MAX_VARIATION_PAGES = 3;

export type StorefrontDriftCanaryDeps = {
  env: Record<string, string | undefined>;
  now: () => number;
  targetHost: () => Promise<string>;
  listWebhooks: () => Promise<WooWebhookRecord[]>;
  listCategoryProducts: (page: number) => Promise<WooRecord[]>;
  listVariations: (productId: number, page: number) => Promise<WooRecord[]>;
  /** `null` = no hub DB: coverage falls back to the finish-SKU prefix check. */
  resolveHubFinishes: ((skus: string[]) => Promise<HubFinishResolution>) | null;
  alert: (input: { externalId: string; message: string }) => Promise<void>;
};

export type StorefrontDriftStep = {
  run: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function probeWebhookHealth(deps: StorefrontDriftCanaryDeps, config: StorefrontDriftConfig) {
  let webhooks: WooWebhookRecord[];
  try {
    webhooks = await deps.listWebhooks();
  } catch (error) {
    return { hubWebhooks: [], findings: [driftFinding("woo_rest_unreachable", "GET /webhooks", errorMessage(error))] };
  }
  return {
    hubWebhooks: webhooks.map((w) => ({ id: w.id, topic: w.topic, status: w.status })),
    findings: evaluateWebhookHealth(webhooks, config.requiredTopics),
  };
}

async function fetchCategory(deps: StorefrontDriftCanaryDeps) {
  const products: WooRecord[] = [];
  for (let page = 1; page <= STOREFRONT_DRIFT_MAX_PRODUCT_PAGES; page += 1) {
    const batch = await deps.listCategoryProducts(page);
    products.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  const variationsByParent: Record<string, WooRecord[]> = {};
  for (const product of products) {
    if (product.type !== "variable") continue;
    const children: WooRecord[] = [];
    for (let page = 1; page <= MAX_VARIATION_PAGES; page += 1) {
      const batch = await deps.listVariations(Number(product.id), page);
      children.push(...batch);
      if (batch.length < PAGE_SIZE) break;
    }
    variationsByParent[String(product.id)] = children;
  }
  return { products, variationsByParent };
}

/** Fetch + evaluate in one step so raw WAPF payloads never become step output. */
export async function probeCatalog(deps: StorefrontDriftCanaryDeps, config: StorefrontDriftConfig) {
  let catalog: Awaited<ReturnType<typeof fetchCategory>>;
  try {
    catalog = await fetchCategory(deps);
  } catch (error) {
    return {
      reachable: false as const,
      readiness: null,
      wapf: null,
      candidates: [] as WapfChoiceCandidate[],
      findings: [
        driftFinding("woo_rest_unreachable", `GET /products?category=${STOREFRONT_ONLINE_CATEGORY_ID}`, errorMessage(error)),
      ],
    };
  }
  const readiness = evaluateCommerceReadiness({ ...catalog, config });
  const plan = planWapfChoiceChecks(catalog.products);
  return {
    reachable: true as const,
    readiness: {
      rows: readiness.rows,
      products: readiness.products,
      variations: readiness.variations,
      expectedListings: config.expectedListings,
    },
    wapf: { products: plan.products, fields: plan.fields, choices: plan.choices, candidates: plan.candidates.length },
    candidates: plan.candidates,
    findings: [...readiness.findings, ...plan.findings],
  };
}

export async function runStorefrontDriftCanary(input: { step: StorefrontDriftStep; deps?: StorefrontDriftCanaryDeps }) {
  const deps = input.deps ?? defaultStorefrontDriftCanaryDeps();
  const config = readStorefrontDriftConfig(deps.env);
  const host = await input.step.run("resolve-target", () => deps.targetHost());
  const webhooks = await input.step.run("probe-woo-webhooks", () => probeWebhookHealth(deps, config));
  const catalog = await input.step.run("probe-626-catalog", () => probeCatalog(deps, config));
  const coverage = await input.step.run("resolve-wapf-finishes", async () => {
    const resolve = deps.resolveHubFinishes;
    if (catalog.candidates.length === 0) return { hubChecked: resolve !== null, findings: [] as DriftFinding[] };
    const hub = resolve ? await resolve([...new Set(catalog.candidates.map((c) => c.sku))]) : null;
    return { hubChecked: hub !== null, findings: evaluateWapfCoverage(catalog.candidates, hub) };
  });

  const findings = [...webhooks.findings, ...catalog.findings, ...coverage.findings];
  const counts = countBySeverity(findings);
  const alert = shouldAlertStorefrontDrift({ mode: config.mode, findings, nowMs: deps.now() });
  if (alert) {
    await input.step.run("send-drift-alert", () =>
      deps.alert({ externalId: `storefront-drift-${host}`, message: formatStorefrontDriftAlert({ host, findings }) }),
    );
  }
  const report = {
    ok: counts.P0 === 0 && counts.P1 === 0,
    mode: config.mode,
    host,
    counts,
    alerted: alert,
    webhooks: webhooks.hubWebhooks,
    catalog: catalog.readiness,
    wapf: catalog.wapf ? { ...catalog.wapf, hubChecked: coverage.hubChecked } : null,
    findings,
  };
  logStructured("info", "storefront-drift-canary", {
    ok: report.ok,
    mode: report.mode,
    host,
    counts,
    alerted: alert,
  });
  return report;
}

// ---------------------------------------------------------------------------
// Default I/O (GET-only Woo, SELECT-only hub)
// ---------------------------------------------------------------------------

export async function resolveHubFinishesReadOnly(skus: string[]): Promise<HubFinishResolution> {
  const upper = skus.map((s) => s.trim().toUpperCase());
  const aliases = await resolveAliasesFromHub(upper);
  const canonical = upper.map((s) => aliases.get(s) ?? s);
  const records = await lookupSkusFromHub([...new Set(canonical)]);
  const out: Record<string, { canonical: string; active: boolean } | null> = {};
  upper.forEach((sku, i) => {
    const record = records.get(canonical[i]!);
    out[sku] = record ? { canonical: canonical[i]!, active: record.isActive } : null;
  });
  return out;
}

export function defaultStorefrontDriftCanaryDeps(): StorefrontDriftCanaryDeps {
  return {
    env: process.env,
    now: () => Date.now(),
    targetHost: async () => {
      const config = await resolveWooRestConfig();
      return config ? new URL(config.baseUrl).host : "(woo-unconfigured)";
    },
    listWebhooks: () => listWooWebhooks(),
    listCategoryProducts: (page) =>
      listWooProductsInCategory({ categoryId: STOREFRONT_ONLINE_CATEGORY_ID, page, perPage: PAGE_SIZE }),
    listVariations: (productId, page) => listWooProductVariations({ productId, page, perPage: PAGE_SIZE }),
    resolveHubFinishes: resolveHubFinishesReadOnly,
    alert: async ({ externalId, message }) => {
      const result = await sendOhCrapAlert({
        reason: "unknown",
        source: "woocommerce",
        externalId,
        message,
        resolutionPath: "/embed/admin/master-catalog",
      });
      if (!result.ok) throw new Error(`storefront drift alert undelivered: ${result.error}`);
    },
  };
}

export const storefrontDriftCanary = inngest.createFunction(
  {
    id: STOREFRONT_DRIFT_CANARY_FN_ID,
    name: "Storefront Drift Canary (hourly, GET-only)",
    triggers: [{ cron: "17 * * * *" }],
    priority: { run: "-50" },
    concurrency: { limit: 1 },
    retries: 1,
  },
  async ({ step }) => runStorefrontDriftCanary({ step: step as unknown as StorefrontDriftStep }),
);
