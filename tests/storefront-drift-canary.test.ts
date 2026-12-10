/**
 * Wave 4 — hourly GET-only storefront / agency drift canary.
 * Policy: src/server/woocommerce/storefront-drift-policy.ts; I/O: src/inngest/storefront-drift-canary.ts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { inngestFunctions } from "@/inngest/functions";
import {
  runStorefrontDriftCanary,
  STOREFRONT_DRIFT_CANARY_FN_ID,
  storefrontDriftCanary,
  type StorefrontDriftCanaryDeps,
} from "@/inngest/storefront-drift-canary";
import {
  evaluateCommerceReadiness,
  evaluateWapfCoverage,
  evaluateWebhookHealth,
  extractWapfFields,
  formatStorefrontDriftAlert,
  planWapfChoiceChecks,
  readStorefrontDriftConfig,
  shouldAlertStorefrontDrift,
  STOREFRONT_626_EXPECTED_LISTINGS_DEFAULT,
  STOREFRONT_DRIFT_DIGEST_UTC_HOUR,
  driftFinding,
  type WooRecord,
} from "@/server/woocommerce/storefront-drift-policy";

const HUB_URL = "https://hub.ccpatio.com/api/webhooks/woocommerce";
const ROOT = process.cwd();

function meta(entries: Record<string, unknown>) {
  return Object.entries(entries).map(([key, value], i) => ({ id: i + 1, key, value }));
}

function wapfGroup(fields: Array<{ label: string; choices: string[] }>) {
  return {
    fields: fields.map((f, i) => ({
      id: `f${i}`,
      label: f.label,
      type: "image-swatch",
      options: { choices: f.choices.map((label, j) => ({ slug: `c${j}`, label })) },
    })),
  };
}

function product(input: {
  id: number;
  sku: string;
  type?: "simple" | "variable";
  price?: string;
  mode?: string;
  addons?: unknown[];
  wapf?: Array<{ label: string; choices: string[] }>;
}): WooRecord {
  return {
    id: input.id,
    sku: input.sku,
    type: input.type ?? "simple",
    price: input.price ?? "1200.00",
    meta_data: meta({
      _ccpatio_commerce_mode: input.mode ?? "ecommerce",
      _ccpatio_addons_json: JSON.stringify(input.addons ?? []),
      ...(input.wapf ? { _wapf_fieldgroup: wapfGroup(input.wapf) } : {}),
    }),
  };
}

const COVER = { addonSku: "ADD-PRO-COV", label: "Weather-Proof Covers", unitPrice: 250, pricingMode: "flat" };
const CONFIG = { expectedListings: 2, coverAllowlist: [] as string[] };

describe("config", () => {
  it("defaults to log mode, the 54-product #626 baseline and the route's accepted topics", () => {
    const c = readStorefrontDriftConfig({});
    expect(c.mode).toBe("log");
    expect(c.expectedListings).toBe(STOREFRONT_626_EXPECTED_LISTINGS_DEFAULT);
    expect(STOREFRONT_626_EXPECTED_LISTINGS_DEFAULT).toBe(54);
    expect(c.requiredTopics).toEqual(["order.created", "order.updated"]);
    expect(c.coverAllowlist).toEqual([]);
  });

  it("reads live mode, baseline override and cover allowlist; junk falls back", () => {
    const c = readStorefrontDriftConfig({
      STOREFRONT_DRIFT_CANARY_MODE: " LIVE ",
      WOO_626_EXPECTED_LISTINGS: "61",
      STOREFRONT_COVER_ALLOWED_SKUS: "fin-dai-din-98, FIN-OCN-DOU-CHS-58X79",
    });
    expect(c.mode).toBe("live");
    expect(c.expectedListings).toBe(61);
    expect(c.coverAllowlist).toEqual(["FIN-DAI-DIN-98", "FIN-OCN-DOU-CHS-58X79"]);
    expect(readStorefrontDriftConfig({ STOREFRONT_DRIFT_CANARY_MODE: "on", WOO_626_EXPECTED_LISTINGS: "-4" })).toMatchObject({
      mode: "log",
      expectedListings: 54,
    });
  });
});

describe("1. hub order webhook health", () => {
  const topics = ["order.created", "order.updated"];

  it("healthy when each topic has an active hub webhook (a stale disabled duplicate is fine)", () => {
    expect(
      evaluateWebhookHealth(
        [
          { id: 1, status: "active", topic: "order.created", delivery_url: HUB_URL },
          { id: 2, status: "active", topic: "order.updated", delivery_url: HUB_URL },
          { id: 3, status: "disabled", topic: "order.updated", delivery_url: HUB_URL },
        ],
        topics,
      ),
    ).toEqual([]);
  });

  it("P0 webhook_inactive when every hub webhook for a topic is disabled/paused", () => {
    const findings = evaluateWebhookHealth(
      [
        { id: 1, status: "disabled", topic: "order.created", delivery_url: HUB_URL },
        { id: 2, status: "paused", topic: "order.updated", delivery_url: HUB_URL },
      ],
      topics,
    );
    expect(findings.map((f) => [f.code, f.severity, f.subject])).toEqual([
      ["webhook_inactive", "P0", "order.created"],
      ["webhook_inactive", "P0", "order.updated"],
    ]);
    expect(findings[1]!.detail).toContain("#2=paused");
  });

  it("P0 webhook_topic_missing; webhooks to other endpoints never count", () => {
    const findings = evaluateWebhookHealth(
      [
        { id: 1, status: "active", topic: "order.created", delivery_url: HUB_URL },
        { id: 9, status: "active", topic: "order.updated", delivery_url: "https://zapier.example/hooks/1" },
      ],
      topics,
    );
    expect(findings.map((f) => f.code)).toEqual(["webhook_topic_missing"]);
    expect(findings[0]!.subject).toBe("order.updated");
  });
});

describe("2. #626 commerce readiness", () => {
  it("counts products + variations and is clean for priced ecommerce listings with no covers", () => {
    const r = evaluateCommerceReadiness({
      products: [product({ id: 1, sku: "FIN-A" }), product({ id: 2, sku: "FIN-B", type: "variable", price: "" })],
      variationsByParent: { "2": [{ id: 21, price: "900" }, { id: 22, price: "950" }] },
      config: CONFIG,
    });
    expect(r).toMatchObject({ rows: 4, products: 2, variations: 2, findings: [] });
  });

  it("P0 cover_on_pdp for ADD-PRO-COV in _ccpatio_addons_json unless the SKU is allowlisted", () => {
    const products = [product({ id: 30390, sku: "FIN-BRV-DOU-CHS-58X79", addons: [COVER] }), product({ id: 2, sku: "FIN-OK" }), product({ id: 3, sku: "FIN-C" })];
    const r = evaluateCommerceReadiness({ products, variationsByParent: {}, config: CONFIG });
    expect(r.findings.map((f) => [f.code, f.severity, f.subject])).toEqual([
      ["cover_on_pdp", "P0", "#30390 FIN-BRV-DOU-CHS-58X79"],
    ]);
    expect(r.findings[0]!.detail).toContain("$250");
    const allowed = evaluateCommerceReadiness({
      products,
      variationsByParent: {},
      config: { ...CONFIG, coverAllowlist: ["FIN-BRV-DOU-CHS-58X79"] },
    });
    expect(allowed.findings).toEqual([]);
  });

  it("P1 not_ecommerce_mode / listing_count_drop; P0 below_price_floor for blank, $0 and < $25 (PR #13.1)", () => {
    const r = evaluateCommerceReadiness({
      products: [
        product({ id: 28311, sku: "FIN-KIN-MIS-HEATER", mode: "showroom_inquiry" }),
        product({ id: 5, sku: "FIN-ZERO", price: "0" }),
        product({ id: 6, sku: "FIN-VAR", type: "variable", price: "" }),
      ],
      variationsByParent: { "6": [{ id: 61, price: "" }, { id: 62, price: "10", status: "publish" }, { id: 63, price: "", status: "private" }] },
      config: { ...CONFIG, expectedListings: 54 },
    });
    expect(r.findings.map((f) => [f.code, f.severity])).toEqual([
      ["not_ecommerce_mode", "P1"],
      ["below_price_floor", "P0"],
      ["below_price_floor", "P0"],
      ["listing_count_drop", "P1"],
    ]);
    expect(r.findings[1]!.detail).toContain("$25.00 floor");
    expect(r.findings[2]!.detail).toContain("#61");
    expect(r.findings[2]!.detail).toContain('#62="10"');
    expect(r.findings[2]!.detail).not.toContain("#63");
    expect(r.findings[3]!.detail).toBe("3 published products < expected 54 (6 rows incl. 3 variations).");
  });

  it("$24.99 is P0, $25.00 is clean; ADD-* and the canary SKUs are exempt (saga floor parity)", () => {
    const r = evaluateCommerceReadiness({
      products: [
        product({ id: 1, sku: "FIN-LOW", price: "24.99" }),
        product({ id: 2, sku: "FIN-EDGE", price: "25.00" }),
        product({ id: 3, sku: "ADD-PRO-PIL", price: "12.00" }),
        product({ id: 4, sku: "CANARY-TEST-DO-NOT-BUILD", price: "1.00" }),
        product({ id: 5, sku: "ADD-SWATCH-KIT", type: "variable", price: "" }),
      ],
      variationsByParent: { "5": [{ id: 51, price: "0" }] },
      config: { ...CONFIG, expectedListings: 5 },
    });
    expect(r.findings.map((f) => [f.code, f.severity, f.subject])).toEqual([["below_price_floor", "P0", "#1 FIN-LOW"]]);
  });

  it("invalid addons JSON renders no add-ons (plugin parity), so it is not a cover finding", () => {
    const p = product({ id: 7, sku: "FIN-X" });
    (p.meta_data as Array<{ key: string; value: unknown }>)[1]!.value = "{not json";
    expect(evaluateCommerceReadiness({ products: [p], variationsByParent: {}, config: { ...CONFIG, expectedListings: 1 } }).findings).toEqual([]);
  });
});

describe("3. WAPF choice alias coverage (through the saga's extractWooLineSpecs)", () => {
  it("extracts fields from object, nested-group and JSON-string payloads; skips choice-less fields", () => {
    const group = wapfGroup([
      { label: "Dekton", choices: ["Aura"] },
      { label: "Arms quantity", choices: [] },
    ]);
    expect(extractWapfFields(group)).toEqual([{ label: "Dekton", choices: ["Aura"] }]);
    expect(extractWapfFields([group])).toEqual([{ label: "Dekton", choices: ["Aura"] }]);
    expect(extractWapfFields({ g1: group })).toEqual([{ label: "Dekton", choices: ["Aura"] }]);
    expect(extractWapfFields(JSON.stringify(group))).toEqual([{ label: "Dekton", choices: ["Aura"] }]);
    expect(extractWapfFields("a:1:{s:6:\"fields\";}")).toEqual([]);
    expect(extractWapfFields(null)).toEqual([]);
  });

  const LIVE_SHAPE = product({
    id: 27650,
    sku: "FIN-BRV-SOF-72X34-PARENT",
    type: "variable",
    wapf: [
      { label: "Fabric", choices: ["Premium Sunbrella®", "Premium Ultraleather®"] },
      { label: "Premium Sunbrella® Fabrics", choices: ["Canvas White (+$0.00)", "Ritzy Nectar", "Crush Ash (C)"] },
      { label: "Powder-Coated Frames", choices: ["Black", "Bronze"] },
      { label: "Pillow", choices: ["Premium Sunbrella®"] },
      { label: "Accent Pillow Sunbrella® Fabric", choices: ["Canvas White"] },
      { label: "Add-on", choices: ["Arms", "Dekton Sidearm"] },
    ],
  });

  it("maps finish fields to candidate SKUs; tier selectors, add-ons and covered pillow fields are not findings", () => {
    const plan = planWapfChoiceChecks([LIVE_SHAPE]);
    expect(plan.findings).toEqual([]);
    const bySku = Object.fromEntries(plan.candidates.map((c) => [`${c.field}=${c.choice}`, [c.slot, c.sku]]));
    expect(bySku).toEqual({
      "Premium Sunbrella® Fabrics=Canvas White (+$0.00)": ["fabric", "FAB-CAN-WHI"],
      "Premium Sunbrella® Fabrics=Ritzy Nectar": ["fabric", "RITZY NECTAR"],
      // Wave 5: WAPF grade marker "(C)" resolves to canonical FAB-CRU-ASH
      "Premium Sunbrella® Fabrics=Crush Ash (C)": ["fabric", "FAB-CRU-ASH"],
      "Powder-Coated Frames=Black": ["powder_coat", "PWD-BLACK"],
      "Powder-Coated Frames=Bronze": ["powder_coat", "PWD-OIL-RUB-BRONZE"],
    });
  });

  it("P1 wapf_field_unmapped when a material selector has no slot field to cover it", () => {
    const lonely = product({ id: 9, sku: "FIN-PIL", wapf: [{ label: "Accent Pillow Sunbrella® Fabric", choices: ["Canvas White"] }] });
    const plan = planWapfChoiceChecks([lonely]);
    expect(plan.findings.map((f) => [f.code, f.severity, f.subject])).toEqual([
      ["wapf_field_unmapped", "P1", 'WAPF field "Accent Pillow Sunbrella® Fabric"'],
    ]);
  });

  it("P1 wapf_choice_unresolved when the saga parser itself raises an issue (bare Canvas)", () => {
    const plan = planWapfChoiceChecks([
      product({ id: 10, sku: "FIN-A", wapf: [{ label: "Select Fabric", choices: ["Canvas"] }] }),
      product({ id: 11, sku: "FIN-B", wapf: [{ label: "Select Fabric", choices: ["Canvas"] }] }),
    ]);
    expect(plan.findings).toHaveLength(1);
    expect(plan.findings[0]).toMatchObject({ code: "wapf_choice_unresolved", severity: "P1", subject: 'WAPF "Select Fabric" = "Canvas"' });
    expect(plan.findings[0]!.detail).toMatch(/ambiguous/);
    expect(plan.findings[0]!.detail).toContain("#10, #11");
  });

  it("hub resolution decides coverage: missing or inactive SKUs are findings, aliased active SKUs are not", () => {
    const { candidates } = planWapfChoiceChecks([LIVE_SHAPE]);
    const findings = evaluateWapfCoverage(candidates, {
      "FAB-CAN-WHI": { canonical: "FAB-CAN-WHI", active: true },
      "RITZY NECTAR": { canonical: "FAB-RIT-NEC", active: true },
      // Crush Ash (C) now resolves to FAB-CRU-ASH before hub lookup
      "FAB-CRU-ASH": null,
      "PWD-BLACK": { canonical: "PWD-BLACK", active: true },
      "PWD-OIL-RUB-BRONZE": { canonical: "PWD-OIL-RUB-BRONZE", active: false },
    });
    expect(findings.map((f) => [f.subject, f.detail.split(".")[0]])).toEqual([
      ['WAPF "Premium Sunbrella® Fabrics" = "Crush Ash (C)"', "fabric FAB-CRU-ASH is not in the hub (sku_mappings / sku_aliases)"],
      ['WAPF "Powder-Coated Frames" = "Bronze"', "powder_coat PWD-OIL-RUB-BRONZE -> PWD-OIL-RUB-BRONZE is inactive in the hub"],
    ]);
  });

  it("without a hub, coverage falls back to the finish-slot SKU prefix", () => {
    const { candidates } = planWapfChoiceChecks([LIVE_SHAPE]);
    // Crush Ash (C) → FAB-CRU-ASH passes the prefix fallback; Ritzy Nectar still does not.
    expect(evaluateWapfCoverage(candidates, null).map((f) => f.subject)).toEqual([
      'WAPF "Premium Sunbrella® Fabrics" = "Ritzy Nectar"',
    ]);
  });
});

describe("alert policy", () => {
  const p0 = [driftFinding("webhook_inactive", "order.updated", "x")];
  const p1 = [driftFinding("not_ecommerce_mode", "#1", "x")];
  const at = (hour: number) => Date.UTC(2026, 11, 10, hour, 17);

  it("log mode never alerts; live alerts P0 every hour and P1-only once a day", () => {
    expect(shouldAlertStorefrontDrift({ mode: "log", findings: p0, nowMs: at(3) })).toBe(false);
    expect(shouldAlertStorefrontDrift({ mode: "live", findings: p0, nowMs: at(3) })).toBe(true);
    expect(shouldAlertStorefrontDrift({ mode: "live", findings: p1, nowMs: at(3) })).toBe(false);
    expect(shouldAlertStorefrontDrift({ mode: "live", findings: p1, nowMs: at(STOREFRONT_DRIFT_DIGEST_UTC_HOUR) })).toBe(true);
    expect(shouldAlertStorefrontDrift({ mode: "live", findings: [], nowMs: at(STOREFRONT_DRIFT_DIGEST_UTC_HOUR) })).toBe(false);
  });

  it("formats P0 first and caps the body", () => {
    const many = Array.from({ length: 30 }, (_, i) => driftFinding("not_ecommerce_mode", `#${i}`, "x"));
    const body = formatStorefrontDriftAlert({ host: "www.ccpatio.com", findings: [...many, ...p0] });
    const lines = body.split("\n");
    expect(lines[0]).toBe("Storefront drift canary (www.ccpatio.com): 1 P0 / 30 P1.");
    expect(lines[1]).toMatch(/^P0 webhook_inactive/);
    expect(lines.at(-1)).toBe("... and 6 more.");
  });
});

function fakeDeps(over: Partial<StorefrontDriftCanaryDeps> = {}) {
  const calls: string[] = [];
  const alert = vi.fn<StorefrontDriftCanaryDeps["alert"]>(async () => {});
  const deps: StorefrontDriftCanaryDeps = {
    env: { WOO_626_EXPECTED_LISTINGS: "2" },
    now: () => Date.UTC(2026, 11, 10, 3, 17),
    targetHost: async () => "www.ccpatio.com",
    listWebhooks: async () => {
      calls.push("GET /webhooks");
      return [
        { id: 1, name: "c", status: "active", topic: "order.created", delivery_url: HUB_URL },
        { id: 2, name: "u", status: "active", topic: "order.updated", delivery_url: HUB_URL },
      ];
    },
    listCategoryProducts: async (page) => {
      calls.push(`GET /products?category=626&page=${page}`);
      return page === 1
        ? [
            product({ id: 1, sku: "FIN-A", wapf: [{ label: "Dekton", choices: ["Aura"] }] }),
            product({ id: 2, sku: "FIN-B", type: "variable", price: "" }),
          ]
        : [];
    },
    listVariations: async (productId, page) => {
      calls.push(`GET /products/${productId}/variations?page=${page}`);
      return [{ id: 21, price: "100" }, { id: 22, price: "120" }];
    },
    resolveHubFinishes: async (skus) => Object.fromEntries(skus.map((s) => [s, { canonical: s, active: true }])),
    alert,
    ...over,
  };
  return { deps, calls, alert };
}

const step = { run: <T>(_id: string, fn: () => Promise<T>) => fn() };

describe("runStorefrontDriftCanary", () => {
  it("clean storefront: ok report, GET-only call log, no alert", async () => {
    const { deps, calls, alert } = fakeDeps();
    const report = await runStorefrontDriftCanary({ step, deps });
    expect(report).toMatchObject({
      ok: true,
      mode: "log",
      host: "www.ccpatio.com",
      counts: { P0: 0, P1: 0 },
      catalog: { rows: 4, products: 2, variations: 2, expectedListings: 2 },
      wapf: { products: 2, fields: 1, choices: 1, candidates: 1, hubChecked: true },
      alerted: false,
    });
    expect(calls).toEqual(["GET /webhooks", "GET /products?category=626&page=1", "GET /products/2/variations?page=1"]);
    expect(alert).not.toHaveBeenCalled();
  });

  it("live mode alerts once with every finding; Woo outage becomes a P0 finding, not a crash", async () => {
    const { deps, alert } = fakeDeps({
      env: { STOREFRONT_DRIFT_CANARY_MODE: "live", WOO_626_EXPECTED_LISTINGS: "2" },
      listWebhooks: async () => {
        throw new Error("WooCommerce GET /webhooks HTTP 403");
      },
      resolveHubFinishes: async () => ({ "DKT-AURA": null }),
    });
    const report = await runStorefrontDriftCanary({ step, deps });
    expect(report.ok).toBe(false);
    expect(report.findings.map((f) => f.code)).toEqual(["woo_rest_unreachable", "wapf_choice_unresolved"]);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0]![0]).toMatchObject({ externalId: "storefront-drift-www.ccpatio.com" });
    expect(alert.mock.calls[0]![0].message).toContain("HTTP 403");
  });

  it("log mode never alerts even with P0 drift", async () => {
    const { deps, alert } = fakeDeps({
      listCategoryProducts: async () => [product({ id: 1, sku: "FIN-A", addons: [COVER] }), product({ id: 3, sku: "FIN-C" })],
    });
    const report = await runStorefrontDriftCanary({ step, deps });
    expect(report.counts.P0).toBe(1);
    expect(report.alerted).toBe(false);
    expect(alert).not.toHaveBeenCalled();
  });
});

describe("GET-only / read-only guarantees", () => {
  const canarySrc = readFileSync(join(ROOT, "src/inngest/storefront-drift-canary.ts"), "utf8");
  const policySrc = readFileSync(join(ROOT, "src/server/woocommerce/storefront-drift-policy.ts"), "utf8");

  it("canary + policy never call Woo write helpers or hub write builders", () => {
    for (const src of [canarySrc, policySrc]) {
      expect(src).not.toMatch(/activateWooWebhook|method:\s*"(PUT|POST|DELETE|PATCH)"|\.insert\(|\.update\(|\.delete\(|getMutexDb|katanaFetch|qboFetch/);
    }
    expect(canarySrc).toMatch(/listWooWebhooks\(\)/);
    expect(canarySrc).toMatch(/listWooProductsInCategory\(/);
    expect(canarySrc).toMatch(/listWooProductVariations\(/);
  });

  it("the Woo REST readers it uses are GET (no init.method override)", () => {
    const client = readFileSync(join(ROOT, "src/server/woocommerce/woo-rest-client.ts"), "utf8");
    for (const fn of ["listWooProductsInCategory", "listWooProductVariations", "listWooWebhooks"]) {
      const start = client.indexOf(`export async function ${fn}(`);
      expect(start, fn).toBeGreaterThan(0);
      const body = client.slice(start, client.indexOf("\n}\n", start));
      expect(body, fn).toMatch(/wooRequest<unknown\[\]>\([\s\S]*?,\s*\{\},\s*deps\)/);
      expect(body, fn).not.toMatch(/method:/);
    }
  });

  it("is registered hourly with concurrency 1 and a unique id", () => {
    expect(inngestFunctions).toContain(storefrontDriftCanary);
    const opts = (storefrontDriftCanary as unknown as { opts: Record<string, unknown> }).opts;
    expect(opts.id).toBe(STOREFRONT_DRIFT_CANARY_FN_ID);
    expect(opts.triggers).toEqual([{ cron: "17 * * * *" }]);
    expect(opts.concurrency).toEqual({ limit: 1 });
    expect(opts.onFailure).toBeUndefined();
    const ids = inngestFunctions.map((fn) => (fn as unknown as { id: () => string }).id());
    expect(ids.filter((id) => id === STOREFRONT_DRIFT_CANARY_FN_ID)).toHaveLength(1);
  });
});
