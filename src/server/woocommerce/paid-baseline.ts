/**
 * Phase B1: decide what a PAID WooCommerce delivery means relative to the first one.
 *
 * The first paid delivery for an order writes a baseline row in `incoming_webhooks`
 * (`woo-paid-baseline:<orderId>`) holding the delivery key and the manufacturing fingerprint.
 * Every later paid delivery is compared against it:
 *
 *   first        no baseline, or the baseline was never enqueued: enqueue this delivery
 *   redelivery   same delivery key as the enqueued baseline: re-send (Inngest dedupes by event id)
 *   unchanged    different delivery, same fingerprint (routine status/note update): acknowledge
 *   edited       different delivery, different fingerprint: post-payment edit, alert only
 *
 * An `edited` order is NEVER reprocessed automatically (operator decision D9).
 */
import {
  getIncomingWebhook,
  insertIncomingWebhookOnce,
  setIncomingWebhookPayload,
  type IncomingWebhookRow,
  type WebhookLogInput,
} from "@/server/webhooks/incoming-log";

export function normalizeBaselineStoreHost(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const host = new URL(withProto).host.trim().toLowerCase().replace(/^www\./, "");
    return host || null;
  } catch {
    const host = trimmed
      .replace(/^https?:\/\//i, "")
      .split("/")[0]
      ?.trim()
      .toLowerCase()
      .replace(/^www\./, "");
    return host || null;
  }
}

export function wooBaselineKey(
  orderId: string | number,
  storeHost?: string | null,
): string {
  const host = normalizeBaselineStoreHost(storeHost);
  return host
    ? `woo-paid-baseline:${host}:${orderId}`
    : `woo-paid-baseline:${orderId}`;
}

export type BaselinePennyTelemetry = {
  pennyBalanceOk: boolean;
  expectedTotal: number;
  actualTotal: number;
  delta: number;
  feeLinesTotal: number;
};

export type BaselinePayload = {
  orderId: string;
  deliveryKey: string;
  fingerprint: string;
  /** TaxJar / fee_lines penny check from paid ingress (ops Live Orders). */
  pennyBalanceOk?: boolean;
  pennyExpectedTotal?: number;
  pennyActualTotal?: number;
  pennyDelta?: number;
  feeLinesTotal?: number;
};

export type BaselineDeps = {
  insertOnce(input: WebhookLogInput): Promise<"inserted" | "duplicate">;
  get(idempotencyKey: string): Promise<IncomingWebhookRow | null>;
  set(
    idempotencyKey: string,
    status: "received" | "processed" | "failed",
    payload: unknown,
  ): Promise<void>;
};

export const defaultBaselineDeps: BaselineDeps = {
  insertOnce: (input) => insertIncomingWebhookOnce(input),
  get: (key) => getIncomingWebhook(key),
  set: (key, status, payload) => setIncomingWebhookPayload(key, status, payload),
};

export type BaselineDecision =
  | { kind: "first" }
  | { kind: "redelivery" }
  | { kind: "unchanged" }
  | { kind: "edited"; previousFingerprint: string | null };

function readOptionalNumber(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw.trim()) {
    const n = Number(raw.trim());
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function readBaselinePayload(payload: unknown): Partial<BaselinePayload> {
  if (!payload || typeof payload !== "object") return {};
  const p = payload as Record<string, unknown>;
  return {
    orderId: typeof p.orderId === "string" ? p.orderId : undefined,
    deliveryKey: typeof p.deliveryKey === "string" ? p.deliveryKey : undefined,
    fingerprint: typeof p.fingerprint === "string" ? p.fingerprint : undefined,
    pennyBalanceOk:
      typeof p.pennyBalanceOk === "boolean" ? p.pennyBalanceOk : undefined,
    pennyExpectedTotal: readOptionalNumber(p.pennyExpectedTotal),
    pennyActualTotal: readOptionalNumber(p.pennyActualTotal),
    pennyDelta: readOptionalNumber(p.pennyDelta),
    feeLinesTotal: readOptionalNumber(p.feeLinesTotal),
  };
}

/** Pure reader for Live Orders / tests — extracts penny telemetry from a baseline payload. */
export function readBaselinePennyTelemetry(
  payload: unknown,
): BaselinePennyTelemetry | null {
  const baseline = readBaselinePayload(payload);
  if (typeof baseline.pennyBalanceOk !== "boolean") return null;
  return {
    pennyBalanceOk: baseline.pennyBalanceOk,
    expectedTotal: baseline.pennyExpectedTotal ?? 0,
    actualTotal: baseline.pennyActualTotal ?? 0,
    delta: baseline.pennyDelta ?? 0,
    feeLinesTotal: baseline.feeLinesTotal ?? 0,
  };
}

export async function decidePaidDelivery(
  input: {
    orderId: string;
    deliveryKey: string;
    fingerprint: string;
    topic: string;
    storeHost?: string | null;
  },
  deps: BaselineDeps = defaultBaselineDeps,
): Promise<BaselineDecision> {
  const key = wooBaselineKey(input.orderId, input.storeHost);
  const payload: BaselinePayload = {
    orderId: input.orderId,
    deliveryKey: input.deliveryKey,
    fingerprint: input.fingerprint,
  };

  const inserted = await deps.insertOnce({
    source: "woocommerce",
    eventName: `baseline:${input.topic}`,
    idempotencyKey: key,
    payload,
    status: "received",
  });
  if (inserted === "inserted") return { kind: "first" };

  const row = await deps.get(key);
  if (!row) {
    throw new Error(`Paid baseline ${key} exists on insert but could not be read back.`);
  }
  if (row.status !== "processed") {
    // The baseline delivery was never successfully enqueued. This delivery (latest state of an
    // order that has not been manufactured) takes over; the baseline is rewritten on success.
    return { kind: "first" };
  }

  const baseline = readBaselinePayload(row.payload);
  if (baseline.deliveryKey === input.deliveryKey) return { kind: "redelivery" };
  if (baseline.fingerprint === input.fingerprint) return { kind: "unchanged" };
  return { kind: "edited", previousFingerprint: baseline.fingerprint ?? null };
}

/** Called after `inngest.send` succeeded: pins the baseline to the delivery that was enqueued. */
export async function markBaselineEnqueued(
  input: {
    orderId: string;
    deliveryKey: string;
    fingerprint: string;
    storeHost?: string | null;
    penny?: BaselinePennyTelemetry | null;
  },
  deps: BaselineDeps = defaultBaselineDeps,
): Promise<void> {
  const payload: BaselinePayload = {
    orderId: input.orderId,
    deliveryKey: input.deliveryKey,
    fingerprint: input.fingerprint,
  };
  if (input.penny) {
    payload.pennyBalanceOk = input.penny.pennyBalanceOk;
    payload.pennyExpectedTotal = input.penny.expectedTotal;
    payload.pennyActualTotal = input.penny.actualTotal;
    payload.pennyDelta = input.penny.delta;
    payload.feeLinesTotal = input.penny.feeLinesTotal;
  }
  await deps.set(wooBaselineKey(input.orderId, input.storeHost), "processed", payload);
}

/**
 * Load penny-balance telemetry pinned on paid baselines for Live Orders ops UI.
 * Tries host-scoped keys first, then legacy unscoped keys.
 */
export async function loadPennyBalanceByWooIds(
  wooOrderIds: ReadonlyArray<string>,
  opts?: { storeHost?: string | null; deps?: BaselineDeps },
): Promise<Map<string, BaselinePennyTelemetry>> {
  const deps = opts?.deps ?? defaultBaselineDeps;
  const out = new Map<string, BaselinePennyTelemetry>();
  const ids = [...new Set(wooOrderIds.map((id) => String(id ?? "").trim()).filter(Boolean))];
  await Promise.all(
    ids.map(async (orderId) => {
      const keys = [
        wooBaselineKey(orderId, opts?.storeHost),
        wooBaselineKey(orderId, null),
      ];
      const uniqueKeys = [...new Set(keys)];
      for (const key of uniqueKeys) {
        const row = await deps.get(key);
        if (!row) continue;
        const penny = readBaselinePennyTelemetry(row.payload);
        if (penny) {
          out.set(orderId, penny);
          return;
        }
      }
    }),
  );
  return out;
}
