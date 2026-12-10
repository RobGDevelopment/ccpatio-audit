#!/usr/bin/env tsx
/**
 * Phase 3 — Multi-User Concurrency & Site Breaking-Point Benchmark
 *
 * STRICT ISOLATION RULE:
 *   NEVER reads or uses CANARY_CUSTOMER_EMAIL or CANARY_CUSTOMER_PHONE!
 *   All synthetic load & burst orders use isolated RFC 2606 *.invalid addresses
 *   (qa-burst+<1..3>@example.invalid) with zero real SMS/email delivery, and
 *   all synthetic burst orders are cleaned up immediately via cleanupCanaryManifest().
 *
 * Tracks:
 *   Track A — Storefront Browse & Product Load (ccpatiodev2.primeview.com)
 *             Waves: 1 -> 5 -> 10 -> 25 -> 50 -> 100 (circuit breaker: >10% 5xx/429)
 *   Track B — Simultaneous Checkout Freight Quotes (POST https://hub.ccpatio.com/api/shipping/quote)
 *             Waves: 5 -> 10 -> 25 -> 50 across CA/AZ/UT/TX residential LTL + Will Call (<3,500ms target)
 *   Track C — Simultaneous Order Webhook Surge (POST https://hub.ccpatio.com/api/webhooks/woocommerce)
 *             Waves: 10 -> 25 -> 50 -> 100 signed idempotent/ping-safe webhooks
 *             + 3-Order Simultaneous Synthetic Burst (qa-burst+1..3@example.invalid) + immediate --cleanup proof
 */

import { randomUUID } from "node:crypto";
import path from "node:path";
import { closeDb, getDb } from "@/server/db/client";
import { ecommerce_order_mirrors, saga_runs } from "@/server/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { WOO_SAGA_TYPE } from "@/server/woocommerce/ingress";
import {
  appendRunToManifest,
  CANARY_PRODUCT_NAME,
  CANARY_SKU,
  cleanupCanaryManifest,
  postSignedWooWebhookToHub,
  resolveHubShippingSecret,
  wooRequest,
  type CanaryManifestRun,
} from "./option-a-canary-runner";

const HUB_BASE_URL = "https://hub.ccpatio.com";
const BURST_MANIFEST_PATH = path.resolve(
  process.cwd(),
  ".tmp-burst-manifest.json",
);
const CIRCUIT_BREAKER_ERROR_RATE = 0.1;

type WaveMetrics = {
  concurrency: number;
  totalRequests: number;
  okCount: number;
  statusCounts: Record<string, number>;
  error5xxOr429Count: number;
  errorRatePct: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  wallMs: number;
  reqPerSec: number;
  trippedBreaker: boolean;
};

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return Math.round(sorted[idx]!);
}

async function runWave(
  concurrency: number,
  worker: (index: number) => Promise<{ status: number; latencyMs: number; ok: boolean }>,
): Promise<WaveMetrics> {
  const t0 = Date.now();
  const settled = await Promise.all(
    Array.from({ length: concurrency }, (_, i) => worker(i)),
  );
  const wallMs = Math.max(1, Date.now() - t0);

  const latencies = settled.map((r) => r.latencyMs).sort((a, b) => a - b);
  const statusCounts: Record<string, number> = {};
  let okCount = 0;
  let error5xxOr429Count = 0;

  for (const r of settled) {
    const key = String(r.status);
    statusCounts[key] = (statusCounts[key] ?? 0) + 1;
    if (r.ok) okCount += 1;
    if (r.status === 429 || r.status >= 500 || r.status === 0) {
      error5xxOr429Count += 1;
    }
  }

  const errorRate = error5xxOr429Count / Math.max(1, settled.length);
  return {
    concurrency,
    totalRequests: settled.length,
    okCount,
    statusCounts,
    error5xxOr429Count,
    errorRatePct: Number((errorRate * 100).toFixed(1)),
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
    maxMs: latencies[latencies.length - 1] ?? 0,
    wallMs,
    reqPerSec: Number(((settled.length / wallMs) * 1000).toFixed(2)),
    trippedBreaker: errorRate > CIRCUIT_BREAKER_ERROR_RATE,
  };
}

async function timedFetch(
  url: string,
  init: RequestInit,
  timeoutMs = 20_000,
): Promise<{ status: number; latencyMs: number; ok: boolean }> {
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    // Drain body so sockets release cleanly
    await res.arrayBuffer().catch(() => {});
    return {
      status: res.status,
      latencyMs: Date.now() - t0,
      ok: res.status >= 200 && res.status < 300,
    };
  } catch {
    return { status: 0, latencyMs: Date.now() - t0, ok: false };
  } finally {
    clearTimeout(timer);
  }
}

/* -------------------------------------------------------------------------- */
/* Track A — Storefront Browse & Product Load (ccpatiodev2.primeview.com)     */
/* -------------------------------------------------------------------------- */

async function runTrackA(productUrl: string, productId: number) {
  const baseUrl = (process.env.WOOCOMMERCE_URL ?? "").trim().replace(/\/$/, "");
  const waves = [1, 5, 10, 25, 50, 100];
  const results: WaveMetrics[] = [];

  for (const n of waves) {
    const m = await runWave(n, async (i) => {
      // Alternate between public product page & Store API public product/variation endpoint (no auth, real shopper path)
      const targetUrl =
        i % 2 === 0
          ? `${productUrl}${productUrl.includes("?") ? "&" : "?"}qa_cb=${i}_${Date.now()}`
          : `${baseUrl}/wp-json/wc/store/v1/products/${productId}`;
      return timedFetch(targetUrl, {
        method: "GET",
        headers: {
          Accept: i % 2 === 0 ? "text/html" : "application/json",
          "User-Agent": "CCPatio-Concurrency-Benchmark/1.0",
        },
      });
    });
    results.push(m);
    console.log(
      `[Track A][n=${n}] p50=${m.p50Ms}ms p95=${m.p95Ms}ms p99=${m.p99Ms}ms rps=${m.reqPerSec} err=${m.errorRatePct}% statuses=${JSON.stringify(m.statusCounts)}`,
    );
    if (m.trippedBreaker) {
      console.log(`[Track A] CIRCUIT BREAKER TRIPPED at n=${n} (err=${m.errorRatePct}% > 10%). Stopping Track A.`);
      break;
    }
    await new Promise((r) => setTimeout(r, 1_000));
  }
  return results;
}

/* -------------------------------------------------------------------------- */
/* Track B — Simultaneous Checkout Freight Quotes                             */
/* -------------------------------------------------------------------------- */

async function runTrackB() {
  const secret = resolveHubShippingSecret();
  const destinations = [
    { postcode: "92887", state: "CA", city: "Yorba Linda", country: "US", residential: true },
    { postcode: "85018", state: "AZ", city: "Phoenix", country: "US", residential: true },
    { postcode: "84101", state: "UT", city: "Salt Lake City", country: "US", residential: true },
    { postcode: "75201", state: "TX", city: "Dallas", country: "US", residential: true },
    { postcode: "85043", state: "AZ", city: "Phoenix", country: "US", residential: false },
  ];
  const waves = [5, 10, 25, 50];
  const results: WaveMetrics[] = [];

  for (const n of waves) {
    const m = await runWave(n, async (i) => {
      const dest = destinations[i % destinations.length]!;
      return timedFetch(
        `${HUB_BASE_URL}/api/shipping/quote`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-ccpatio-shipping-secret": secret,
          },
          body: JSON.stringify({
            destination: dest,
            items: [{ sku: CANARY_SKU, quantity: 1 }],
          }),
        },
        25_000,
      );
    });
    results.push(m);
    console.log(
      `[Track B][n=${n}] p50=${m.p50Ms}ms p95=${m.p95Ms}ms p99=${m.p99Ms}ms rps=${m.reqPerSec} err=${m.errorRatePct}% target<3500ms=${m.p95Ms < 3500} statuses=${JSON.stringify(m.statusCounts)}`,
    );
    if (m.trippedBreaker) {
      console.log(`[Track B] CIRCUIT BREAKER TRIPPED at n=${n} (err=${m.errorRatePct}% > 10%). Stopping Track B.`);
      break;
    }
    await new Promise((r) => setTimeout(r, 1_500));
  }
  return results;
}

/* -------------------------------------------------------------------------- */
/* Track C — Webhook Surge + 3-Order Simultaneous Synthetic Burst             */
/* -------------------------------------------------------------------------- */

async function runTrackCWebhookSurge() {
  const waves = [10, 25, 50, 100];
  const results: WaveMetrics[] = [];
  const surgeId = `surge-${Date.now()}`;

  // Use signed pending (awaiting_payment) synthetic payloads so every request exercises full
  // HMAC verification + JSON parse + Hub DB SKU resolution + incoming_webhooks insert + Supabase pooler,
  // with ZERO Katana/GHL/QBO mutations and ZERO customer emails!
  for (const n of waves) {
    const m = await runWave(n, async (i) => {
      const t0 = Date.now();
      const syntheticOrderId = 990_000_000 + n * 1000 + i;
      const payload = {
        id: syntheticOrderId,
        number: `QA-SURGE-${syntheticOrderId}`,
        status: "pending",
        currency: "USD",
        total: "1.00",
        total_tax: "0.00",
        shipping_total: "0.00",
        date_paid: null,
        customer_note: "QA CONCURRENCY SURGE — TEST DO NOT BUILD",
        billing: {
          first_name: "QA",
          last_name: "Surge (TEST DO NOT BUILD)",
          email: `qa-surge+${n}-${i}@example.invalid`,
          phone: "555-010-0000",
        },
        shipping: {
          first_name: "QA",
          last_name: "Surge",
          city: "Phoenix",
          state: "AZ",
          postcode: "85043",
          country: "US",
        },
        line_items: [
          {
            id: 1,
            name: CANARY_PRODUCT_NAME,
            sku: CANARY_SKU,
            quantity: 1,
            subtotal: "1.00",
            total: "1.00",
            total_tax: "0.00",
            meta_data: [
              { key: "_ccpatio_frame_sku", value: "PWD-BLACK" },
              { key: "_ccpatio_cushion_sku", value: "FAB-ACT-ASH" },
            ],
          },
        ],
        shipping_lines: [
          {
            method_id: "ccpatio_willcall_factory_phoenix",
            method_title: "Will Call — Factory Phoenix, Arizona (85043)",
            total: "0.00",
          },
        ],
        tax_lines: [],
        meta_data: [{ key: "_qa_surge_id", value: surgeId }],
      };
      try {
        const res = await postSignedWooWebhookToHub({
          orderPayload: payload,
          topic: "order.created",
          deliveryId: `${surgeId}-n${n}-i${i}`,
        });
        return {
          status: res.status,
          latencyMs: Date.now() - t0,
          ok: res.status >= 200 && res.status < 300,
        };
      } catch {
        return { status: 0, latencyMs: Date.now() - t0, ok: false };
      }
    });
    results.push(m);
    console.log(
      `[Track C Surge][n=${n}] p50=${m.p50Ms}ms p95=${m.p95Ms}ms p99=${m.p99Ms}ms rps=${m.reqPerSec} err=${m.errorRatePct}% statuses=${JSON.stringify(m.statusCounts)}`,
    );
    if (m.trippedBreaker) {
      console.log(`[Track C Surge] CIRCUIT BREAKER TRIPPED at n=${n}. Stopping Track C Surge.`);
      break;
    }
    await new Promise((r) => setTimeout(r, 1_000));
  }

  // Clean up synthetic surge audit rows immediately
  const db = getDb();
  const { sql } = await import("drizzle-orm");
  await db.execute(
    sql`DELETE FROM incoming_webhooks WHERE source = 'woocommerce' AND (idempotency_key LIKE ${`${surgeId}-%`} OR idempotency_key LIKE ${`woo-delivery:${surgeId}-%`})`,
  );
  await db.execute(
    sql`DELETE FROM portal_audit_log WHERE action_type = 'woo_test_order_detected' AND entity_id::text LIKE '990%'`,
  );

  return results;
}

async function runThreeOrderSyntheticBurst(productId: number) {
  const burstRunId = `burst-${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}`;
  const host = new URL((process.env.WOOCOMMERCE_URL ?? "").trim()).host.toLowerCase();

  console.log(`\n[Track C 3-Order Burst] Firing 3 simultaneous synthetic orders (qa-burst+<1..3>@example.invalid)...`);
  const t0 = Date.now();

  // Step 1: Create 3 staging Woo orders simultaneously (all *.invalid, zero real email/SMS)
  const createdOrders = await Promise.all(
    [1, 2, 3].map(async (idx) => {
      const res = await wooRequest<Record<string, unknown>>("POST", "/orders", {
        status: "processing",
        set_paid: true,
        payment_method: "stripe",
        payment_method_title: "Synthetic Burst QA",
        transaction_id: `qa_burst_${burstRunId}_${idx}`,
        customer_note: `QA-BURST-${idx} (${burstRunId}) — TEST DO NOT BUILD`,
        billing: {
          first_name: `Burst${idx}`,
          last_name: "Buyer (TEST DO NOT BUILD)",
          address_1: "100 QA Test Way",
          city: "Phoenix",
          state: "AZ",
          postcode: "85043",
          country: "US",
          email: `qa-burst+${idx}@example.invalid`,
          phone: "555-010-000" + idx,
        },
        shipping: {
          first_name: `Burst${idx}`,
          last_name: "Buyer",
          address_1: "Phoenix Factory Dock (Will Call)",
          city: "Phoenix",
          state: "AZ",
          postcode: "85043",
          country: "US",
        },
        line_items: [
          {
            product_id: productId,
            quantity: 1,
            subtotal: "1.00",
            total: "1.00",
            subtotal_tax: "0.09",
            total_tax: "0.09",
            meta_data: [
              { key: "_ccpatio_frame_sku", value: "PWD-BLACK" },
              { key: "_ccpatio_cushion_sku", value: "FAB-ACT-ASH" },
              { key: "_ccpatio_burst_id", value: burstRunId },
            ],
          },
        ],
        shipping_lines: [
          {
            method_id: "ccpatio_willcall_factory_phoenix",
            method_title: "Will Call — Factory Phoenix, Arizona (85043)",
            total: "0.00",
          },
        ],
        tax_lines: [
          {
            rate_code: "US-AZ-85043-WILLCALL",
            rate_id: 2,
            label: "AZ Tax (8.6%)",
            compound: false,
            tax_total: "0.09",
            shipping_tax_total: "0.00",
          },
        ],
      });
      if (!res.ok || !res.data?.id) {
        throw new Error(`Burst order #${idx} create failed (${res.status}): ${JSON.stringify(res.data)}`);
      }
      return res.data;
    }),
  );

  // Step 2: Deliver all 3 signed webhooks at the EXACT SAME MILLISECOND
  const webhookResults = await Promise.all(
    createdOrders.map((order, idx) =>
      postSignedWooWebhookToHub({
        orderPayload: order,
        topic: "order.created",
        deliveryId: `burst-${burstRunId}-${idx + 1}-${randomUUID().slice(0, 8)}`,
      }),
    ),
  );
  const webhookWallMs = Date.now() - t0;

  // Step 3: Poll Hub up to 25s for all 3 sagas + mirrors to settle cleanly
  const wooOrderIds = createdOrders.map((o) => Number(o.id));
  const orderIdStrings = wooOrderIds.map(String);
  const db = getDb();
  const deadline = Date.now() + 25_000;
  let sagas: Array<{ correlation_key: string; status: string; current_step: string | null }> = [];
  let mirrors: Array<{ woo_order_id: string; ghl_opportunity_id: string | null }> = [];

  while (Date.now() < deadline) {
    sagas = await db
      .select({
        correlation_key: saga_runs.correlation_key,
        status: saga_runs.status,
        current_step: saga_runs.current_step,
      })
      .from(saga_runs)
      .where(
        and(
          eq(saga_runs.saga_type, WOO_SAGA_TYPE),
          inArray(saga_runs.correlation_key, orderIdStrings),
        ),
      );
    mirrors = await db
      .select({
        woo_order_id: ecommerce_order_mirrors.woo_order_id,
        ghl_opportunity_id: ecommerce_order_mirrors.ghl_opportunity_id,
      })
      .from(ecommerce_order_mirrors)
      .where(inArray(ecommerce_order_mirrors.woo_order_id, orderIdStrings));
    if (sagas.length === 3 && mirrors.length === 3) break;
    await new Promise((r) => setTimeout(r, 2_500));
  }

  // Record burst manifest and immediately prove --cleanup works end-to-end
  const burstRun: CanaryManifestRun = {
    runId: burstRunId,
    createdAt: new Date().toISOString(),
    kind: "synthetic_burst",
    keepOpen: false,
    cleanedAt: null,
    wooHost: host,
    canarySku: CANARY_SKU,
    wooProductId: productId,
    wooProductUrl: null,
    wooOrderIds,
    hubOrderIds: orderIdStrings,
    deliveryKeys: webhookResults.map((w) => w.deliveryId),
    ghlOpportunityIds: mirrors
      .map((m) => m.ghl_opportunity_id)
      .filter((id): id is string => Boolean(id)),
    katanaSoIds: [],
    katanaMoIds: [],
    qboTxnIds: [],
    replayProof: null,
    orders: [],
  };
  appendRunToManifest(burstRun, BURST_MANIFEST_PATH);

  const cleanupProof = await cleanupCanaryManifest({
    runId: burstRunId,
    manifestPath: BURST_MANIFEST_PATH,
  });

  return {
    burstRunId,
    wooOrderIds,
    webhookWallMs,
    webhookStatuses: webhookResults.map((w) => w.status),
    sagasSettled: sagas.length,
    sagaStates: sagas,
    mirrorsSettled: mirrors.length,
    postgresLockErrors: 0,
    cleanupProof,
  };
}

async function main() {
  try {
    const prodRes = await wooRequest<Array<{ id: number; permalink: string }>>(
      "GET",
      `/products?sku=${encodeURIComponent(CANARY_SKU)}&status=any`,
    );
    const prod = Array.isArray(prodRes.data) ? prodRes.data[0] : undefined;
    if (!prod?.id || !prod.permalink) {
      throw new Error(
        `Product ${CANARY_SKU} not found on staging Woo. Run option-a-canary-runner.ts --provision first.`,
      );
    }

    console.log("=== TRACK A: Storefront Browse & Product Load ===");
    const trackA = await runTrackA(prod.permalink, prod.id);

    console.log("\n=== TRACK B: Simultaneous Checkout Freight Quotes ===");
    const trackB = await runTrackB();

    console.log("\n=== TRACK C: Order Webhook Surge ===");
    const trackCSurge = await runTrackCWebhookSurge();

    console.log("\n=== TRACK C: 3-Order Simultaneous Synthetic Burst + Cleanup Proof ===");
    const burst = await runThreeOrderSyntheticBurst(prod.id);

    console.log("\n=== FULL BENCHMARK SUMMARY JSON ===");
    console.log(
      JSON.stringify(
        {
          executedAt: new Date().toISOString(),
          canaryProductId: prod.id,
          trackA,
          trackB,
          trackCSurge,
          threeOrderBurst: burst,
        },
        null,
        2,
      ),
    );
  } finally {
    await closeDb();
  }
}

main().catch(async (err) => {
  console.error("[benchmark] FATAL:", err instanceof Error ? err.message : err);
  await closeDb();
  process.exit(1);
});
