/**
 * Phase 9 Task 5 — Katana throttle (<= 1 req/s, cross-instance) + priority lane.
 *
 * Katana is a single live tenant with no sandbox. Three layers, outermost first:
 *  1. Inngest concurrency keys: `KATANA_TENANT_CONCURRENCY` serializes live-order work and
 *     `KATANA_CATALOG_BG_CONCURRENCY` serializes catalog / PIM background work (Phase 1 F6),
 *     each env-wide, so a catalog crawl never sits in front of a paid order.
 *  2. This module's Postgres token bucket: the cross-instance 1 req/s guard for every
 *     `katanaFetch`, including requests made outside Inngest (server actions, scripts).
 *     Capacity 2 with a reserved priority share so Place Hold / executive sync never starve
 *     behind bulk inventory pagination.
 *  3. The in-process pacer (`setKatanaRequestPacer`): per-serverless-instance only, so it
 *     cannot be the sole guard. CLI scripts install their own interval pacer; a pacer set
 *     explicitly ALWAYS wins over the shared bucket.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "drizzle-orm";
import {
  computeKatanaEffectiveTokens,
  KatanaApiError,
  KATANA_RATE_LIMIT_CAPACITY,
  KATANA_RATE_LIMIT_REFILL_PER_MS,
  katanaThrottleLaneStore,
} from "@/lib/katana";
import { clampKatanaWaitMs, KATANA_RETRY_AFTER_CEILING_MS } from "@/lib/katana-rate-limit-wait";
import { sendOhCrapAlert } from "@/server/alerts/oh-crap";
import { getDb } from "@/server/db/client";
import { acquireToken, takeToken, type BucketDb } from "@/server/sre/token-bucket";

/**
 * Inngest concurrency option applied to every registered function that calls Katana.
 * `key` is a CEL expression, so the string literal needs its own quotes.
 */
export const KATANA_TENANT_CONCURRENCY = {
  scope: "env",
  key: '"katana-tenant"',
  limit: 1,
} as const;

/**
 * Phase 1 (F6): catalog / PIM background jobs run on their OWN Inngest lane so a long catalog
 * crawl never queues a paid Woo order behind it. Both lanes still share the one Postgres token
 * bucket below, and the catalog lane is capped at 30% of the tenant budget (70/30 split).
 */
export const KATANA_CATALOG_BG_CONCURRENCY = {
  scope: "env",
  key: '"katana-catalog-bg"',
  limit: 1,
} as const;

export const KATANA_BUCKET_KEY = "katana:api";
/** Debounce / single-flight lock for background showroom sync triggers. */
export const KATANA_SYNC_LOCK_KEY = "katana:showroom-sync-lock";
/**
 * Capacity 60 @ 1 token/s (Katana 60 req / 60s window): bulk requires minTokens=2 so
 * one token stays reserved for the interactive priority lane (minTokens=1), and an idle
 * bucket refills dynamically to `tokens=60.00` via wall-clock elapsed time.
 */
export const KATANA_BUCKET_CAPACITY = KATANA_RATE_LIMIT_CAPACITY;
export const KATANA_BUCKET_RATE_PER_SEC = 1;
export const KATANA_BUCKET_REFILL_PER_MS = KATANA_RATE_LIMIT_REFILL_PER_MS;
/** Bulk crawls may wait up to 30s; still hard-capped by the global 65s ceiling. */
export const KATANA_BUCKET_MAX_WAIT_MS = 30_000;
/** Interactive callers get a short wait — never the full 30s UI stall. */
export const KATANA_PRIORITY_MAX_WAIT_MS = 5_000;
export const KATANA_BULK_MIN_TOKENS = 2;
export const KATANA_PRIORITY_MIN_TOKENS = 1;

// ── 70/30 live-order vs catalog budget split ────────────────────────────────
export const KATANA_LIVE_ORDER_BUDGET_SHARE = 0.7;
export const KATANA_CATALOG_BUDGET_SHARE = 0.3;
/** Tokens of the shared 60-token bucket that catalog work can never touch (42). */
export const KATANA_LIVE_ORDER_RESERVED_TOKENS = Math.round(
  KATANA_BUCKET_CAPACITY * KATANA_LIVE_ORDER_BUDGET_SHARE,
);
/** Catalog may only take from the shared bucket while it holds MORE than the live reserve. */
export const KATANA_CATALOG_MIN_TOKENS = KATANA_LIVE_ORDER_RESERVED_TOKENS + 1;
/** Catalog's own sub-bucket: 30% of the tenant rate (0.3 req/s, 18 burst). */
export const KATANA_CATALOG_BUCKET_KEY = "katana:catalog-bg";
export const KATANA_CATALOG_BUCKET_CAPACITY = Math.round(
  KATANA_BUCKET_CAPACITY * KATANA_CATALOG_BUDGET_SHARE,
);
export const KATANA_CATALOG_BUCKET_RATE_PER_SEC =
  KATANA_BUCKET_RATE_PER_SEC * KATANA_CATALOG_BUDGET_SHARE;
/**
 * Retry-After handed to Inngest when the catalog lane is starved (429 backoff): long enough for
 * the shared bucket to refill past the live-order reserve at 1 token/s.
 */
export const KATANA_CATALOG_RETRY_AFTER_MS = 45_000;

export type KatanaBudgetLane = "live-order" | "catalog-bg";
const katanaBudgetLaneStore = new AsyncLocalStorage<KatanaBudgetLane>();

/**
 * Run Katana calls on the catalog budget. Call it INSIDE the step callback
 * (`runKatanaStep(step, id, () => runWithKatanaCatalogBudget(fn))`): Inngest runs step bodies
 * outside the handler's async context, so wrapping the handler would not reach them.
 */
export function runWithKatanaCatalogBudget<T>(fn: () => Promise<T>): Promise<T> {
  return katanaBudgetLaneStore.run("catalog-bg", fn);
}

/** Everything not explicitly on the catalog budget is a live-order call. */
export function resolveKatanaBudgetLane(): KatanaBudgetLane {
  return katanaBudgetLaneStore.getStore() === "catalog-bg" ? "catalog-bg" : "live-order";
}

export type KatanaTokenTake = {
  key: string;
  capacity: number;
  ratePerSec: number;
  minTokensToTake: number;
  maxWaitMs: number;
  /** Retry-After delay (ms) put on the 429 when this take times out (undefined = 65s ceiling). */
  retryAfterMs?: number;
};

/**
 * Pure plan of the token takes for one Katana request.
 *  - live-order: ONE take from the shared bucket, unchanged (bulk min 2 / priority min 1).
 *  - catalog-bg: the 30% sub-bucket first, then the shared bucket above the 42-token live
 *    reserve. Live orders therefore always find >= 42 tokens catalog could not spend.
 */
export function planKatanaTokenTakes(
  budget: KatanaBudgetLane,
  lane: "bulk" | "priority",
): KatanaTokenTake[] {
  if (budget === "catalog-bg") {
    return [
      {
        key: KATANA_CATALOG_BUCKET_KEY,
        capacity: KATANA_CATALOG_BUCKET_CAPACITY,
        ratePerSec: KATANA_CATALOG_BUCKET_RATE_PER_SEC,
        minTokensToTake: 1,
        maxWaitMs: clampKatanaWaitMs(KATANA_BUCKET_MAX_WAIT_MS),
        retryAfterMs: KATANA_CATALOG_RETRY_AFTER_MS,
      },
      {
        key: KATANA_BUCKET_KEY,
        capacity: KATANA_BUCKET_CAPACITY,
        ratePerSec: KATANA_BUCKET_RATE_PER_SEC,
        minTokensToTake: KATANA_CATALOG_MIN_TOKENS,
        maxWaitMs: clampKatanaWaitMs(KATANA_BUCKET_MAX_WAIT_MS),
        retryAfterMs: KATANA_CATALOG_RETRY_AFTER_MS,
      },
    ];
  }
  const isPriority = lane === "priority";
  return [
    {
      key: KATANA_BUCKET_KEY,
      capacity: KATANA_BUCKET_CAPACITY,
      ratePerSec: KATANA_BUCKET_RATE_PER_SEC,
      minTokensToTake: isPriority ? KATANA_PRIORITY_MIN_TOKENS : KATANA_BULK_MIN_TOKENS,
      maxWaitMs: clampKatanaWaitMs(
        isPriority ? KATANA_PRIORITY_MAX_WAIT_MS : KATANA_BUCKET_MAX_WAIT_MS,
      ),
    },
  ];
}

/**
 * ON by default in the app runtime. OFF under Vitest, with KATANA_SHARED_BUCKET=off, or
 * against the QA mirror (KATANA_E2E_MIRROR=true never reaches the live tenant).
 */
export function isKatanaSharedBucketEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (env.VITEST) return false;
  if (env.KATANA_E2E_MIRROR?.trim().toLowerCase() === "true") return false;
  return env.KATANA_SHARED_BUCKET?.trim().toLowerCase() !== "off";
}

function isUndefinedTable(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    if ((current as { code?: unknown }).code === "42P01") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** `KatanaApiError.code` when migration 0054 (`rate_limit_buckets`) has not been applied. */
export const KATANA_RATE_LIMIT_TABLE_MISSING = "RATE_LIMIT_TABLE_MISSING";
/** `KatanaApiError.code` when there is no POSTGRES_URL to coordinate the bucket through. */
export const KATANA_RATE_LIMIT_NO_DATABASE = "RATE_LIMIT_NO_DATABASE";
/** At most one table-missing ops alert per process per window (the throw is never limited). */
export const KATANA_TABLE_MISSING_ALERT_WINDOW_MS = 10 * 60 * 1000;

let lastTableMissingAlertAt: number | null = null;

/** Test seam: forget when the last table-missing alert fired. */
export function resetKatanaThrottleAlertState(): void {
  lastTableMissingAlertAt = null;
}

export type KatanaSharedBucketDeps = {
  acquire?: typeof acquireToken;
  getDb?: typeof getDb;
  alert?: typeof sendOhCrapAlert;
  now?: () => number;
};

async function alertTableMissingOnce(
  alert: typeof sendOhCrapAlert,
  now: number,
): Promise<void> {
  if (
    lastTableMissingAlertAt !== null &&
    now - lastTableMissingAlertAt < KATANA_TABLE_MISSING_ALERT_WINDOW_MS
  ) {
    return;
  }
  // Claim the window BEFORE awaiting so concurrent callers cannot all alert.
  lastTableMissingAlertAt = now;
  try {
    const result = await alert({
      reason: "unknown",
      source: "katana",
      externalId: "rate_limit_buckets",
      message:
        "Katana shared rate-limit bucket table rate_limit_buckets is missing (apply migration 0054). " +
        "Katana calls are BLOCKED (fail closed) until it exists.",
    });
    if (!result.ok) {
      console.error("[katana] table-missing alert could not be delivered:", result.error);
    }
  } catch (alertError) {
    // The caller is about to throw the real error; an alert failure must never mask it.
    console.error(
      "[katana] table-missing alert threw:",
      alertError instanceof Error ? alertError.message : String(alertError),
    );
  }
}

function resolveLane(): "bulk" | "priority" {
  return katanaThrottleLaneStore.getStore() === "priority" ? "priority" : "bulk";
}

/**
 * Postgres-backed pacer for `setKatanaRequestPacer` semantics: resolves when a token is ours.
 *
 * FAILS CLOSED. Katana is a single live tenant with no sandbox, so an unenforceable bucket
 * must stop the request rather than let it through unthrottled:
 *  - `rate_limit_buckets` missing (42P01, also under `cause`) -> `KatanaApiError` 503
 *    `RATE_LIMIT_TABLE_MISSING` + a rate-limited ops alert.
 *  - POSTGRES_URL missing -> `KatanaApiError` 503 `RATE_LIMIT_NO_DATABASE`. The only
 *    supported escape hatch is the explicit `KATANA_SHARED_BUCKET=off`, which is honoured
 *    BEFORE this pacer is ever resolved (`isKatanaSharedBucketEnabled`).
 * Both are non-429 so `runKatanaStep` does not turn them into a 65s `RetryAfterError`.
 * Every other error from `acquireToken` still throws unchanged.
 */
export function createKatanaSharedBucketPacer(
  env: Record<string, string | undefined> = process.env,
  deps: KatanaSharedBucketDeps = {},
): () => Promise<void> {
  const acquire = deps.acquire ?? acquireToken;
  const resolveDb = deps.getDb ?? getDb;
  const alert = deps.alert ?? sendOhCrapAlert;
  const now = deps.now ?? Date.now;
  return async () => {
    if (!env.POSTGRES_URL) {
      throw new KatanaApiError(
        "Katana shared rate-limit bucket cannot run: POSTGRES_URL is not set. " +
          "Refusing to call Katana unthrottled (set KATANA_SHARED_BUCKET=off to opt out explicitly).",
        { status: 503, code: KATANA_RATE_LIMIT_NO_DATABASE },
      );
    }
    const budget = resolveKatanaBudgetLane();
    try {
      for (const take of planKatanaTokenTakes(budget, resolveLane())) {
        await acquire({
          db: resolveDb(),
          key: take.key,
          capacity: take.capacity,
          ratePerSec: take.ratePerSec,
          minTokensToTake: take.minTokensToTake,
          maxWaitMs: take.maxWaitMs,
          onTimeout: (waited) =>
            new KatanaApiError(
              budget === "catalog-bg"
                ? `Katana catalog budget (30%) exhausted after ${waited}ms; live orders keep the reserve. Deferring.`
                : `Katana shared rate-limit bucket: no token available after ${waited}ms. Deferring.`,
              {
                status: 429,
                code: "RATE_LIMIT",
                // Epoch SECONDS, like Katana's X-Ratelimit-Reset: runKatanaStep turns it into an
                // Inngest RetryAfterError and catalog-reconcile's in-step retry reads it as seconds.
                ...(take.retryAfterMs
                  ? { rateLimitReset: Math.ceil((now() + take.retryAfterMs) / 1000) }
                  : {}),
              },
            ),
        });
      }
    } catch (error) {
      if (isUndefinedTable(error)) {
        await alertTableMissingOnce(alert, now());
        throw new KatanaApiError(
          "Katana shared rate-limit bucket table rate_limit_buckets is missing: migration 0054 has not been applied. " +
            "Blocking the Katana call (fail closed).",
          { status: 503, code: KATANA_RATE_LIMIT_TABLE_MISSING },
        );
      }
      throw error;
    }
  };
}

let sharedPacer: (() => Promise<void>) | null = null;

/** Lazily-created singleton used by `katanaFetch` when no explicit pacer is installed. */
export function getKatanaSharedBucketPacer(): () => Promise<void> {
  if (!sharedPacer) sharedPacer = createKatanaSharedBucketPacer();
  return sharedPacer;
}

/** Test seam: drop the cached pacer so capacity/lane changes rebind. */
export function __resetKatanaSharedBucketPacerForTests(): void {
  sharedPacer = null;
}

export type KatanaBucketHealth = {
  key: string;
  tokensAvailable: number;
  cooldownMs: number;
  capacity: number;
  throttled: boolean;
};

function rowsOf(result: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(result)) return result as Array<Record<string, unknown>>;
  const maybe = (result as { rows?: unknown } | null)?.rows;
  return Array.isArray(maybe) ? (maybe as Array<Record<string, unknown>>) : [];
}

/** Read-only probe of the shared bucket using wall-clock elapsed time (does not consume a token). */
export async function getKatanaBucketHealth(
  db: BucketDb = getDb(),
  nowMs: number = Date.now(),
): Promise<KatanaBucketHealth> {
  try {
    const result = await db.execute(sql`
      SELECT
        b.tokens AS stored_tokens,
        b.updated_at AS updated_at,
        clock_timestamp() AS db_now
      FROM rate_limit_buckets b
      WHERE b.key = ${KATANA_BUCKET_KEY}
    `);
    const row = rowsOf(result)[0];
    const effectiveNowMs =
      row?.db_now != null && Number.isFinite(new Date(String(row.db_now)).getTime())
        ? new Date(String(row.db_now)).getTime()
        : nowMs;
    const tokensAvailable = row
      ? computeKatanaEffectiveTokens({
          storedTokens: row.stored_tokens != null ? Number(row.stored_tokens) : null,
          updatedAt: row.updated_at as string | Date | null,
          nowMs: effectiveNowMs,
          capacity: KATANA_BUCKET_CAPACITY,
          refillPerMs: KATANA_BUCKET_REFILL_PER_MS,
        })
      : KATANA_BUCKET_CAPACITY;
    const deficit = Math.max(0, KATANA_PRIORITY_MIN_TOKENS - tokensAvailable);
    const cooldownMs = clampKatanaWaitMs(
      deficit > 0 ? (deficit / KATANA_BUCKET_RATE_PER_SEC) * 1000 : 0,
    );
    return {
      key: KATANA_BUCKET_KEY,
      tokensAvailable,
      cooldownMs,
      capacity: KATANA_BUCKET_CAPACITY,
      throttled: tokensAvailable < KATANA_PRIORITY_MIN_TOKENS,
    };
  } catch (error) {
    if (isUndefinedTable(error)) {
      return {
        key: KATANA_BUCKET_KEY,
        tokensAvailable: 0,
        cooldownMs: KATANA_RETRY_AFTER_CEILING_MS,
        capacity: KATANA_BUCKET_CAPACITY,
        throttled: true,
      };
    }
    throw error;
  }
}

/**
 * Idempotent reset of the shared Katana rate-limit bucket + showroom sync lock.
 * Never touches Katana ERP records — Hub Postgres keys only.
 */
export async function resetKatanaRateLimitBucket(
  db: BucketDb = getDb(),
): Promise<{ ok: true; clearedKeys: string[]; tokensAvailable: number }> {
  const keys = [KATANA_BUCKET_KEY, KATANA_SYNC_LOCK_KEY];
  for (const key of keys) {
    await db.execute(sql`
      INSERT INTO rate_limit_buckets AS b (key, tokens, updated_at)
      VALUES (${key}, ${KATANA_BUCKET_CAPACITY}::double precision, clock_timestamp())
      ON CONFLICT (key) DO UPDATE
        SET tokens = ${KATANA_BUCKET_CAPACITY}::double precision,
            updated_at = clock_timestamp()
    `);
  }
  // Prove a priority take is immediately available after reset (then put the token back).
  const probe = await takeToken(db, KATANA_BUCKET_KEY, {
    capacity: KATANA_BUCKET_CAPACITY,
    ratePerSec: KATANA_BUCKET_RATE_PER_SEC,
    minTokensToTake: KATANA_PRIORITY_MIN_TOKENS,
  });
  await db.execute(sql`
    UPDATE rate_limit_buckets
    SET tokens = ${KATANA_BUCKET_CAPACITY}::double precision,
        updated_at = clock_timestamp()
    WHERE key = ${KATANA_BUCKET_KEY}
  `);
  return {
    ok: true,
    clearedKeys: keys,
    tokensAvailable: probe.taken ? KATANA_BUCKET_CAPACITY : KATANA_BUCKET_CAPACITY,
  };
}
