/**
 * Look-Ahead 4.2 / PR #13.1: the authoritative Stripe processing fee for a Woo order.
 *
 * Amex, international, FX and Link rates differ per charge, and Woo's `_stripe_fee` order meta
 * races to `0.00` on 3DS / async captures. The only fee the ledger books is the integer-cent
 * `balance_transaction.fee` of the charge. The order may reference a PaymentIntent (`pi_`,
 * read via `latest_charge.balance_transaction`) or a Charge (`ch_` card / `py_` ACH, read via
 * `charges/:id?expand[]=balance_transaction`). When Stripe has not created the balance
 * transaction yet the lookup is `pending` and the caller retries after
 * `STRIPE_FEE_PENDING_RETRY_DELAY`; a missing fee is never read as zero.
 *
 * Key: `STRIPE_RESTRICTED_READ_KEY` (preferred) then `STRIPE_SECRET_KEY`. A test-mode key
 * (`sk_test_` / `rk_test_`) is hard-rejected while `ORDER_PIPELINE_MODE=live`.
 */
import type { StripeBalanceTransactionFee } from "@/server/ledger/customer-deposit";

export const STRIPE_FEE_EXPAND = ["latest_charge.balance_transaction"] as const;
export const STRIPE_CHARGE_FEE_EXPAND = ["balance_transaction"] as const;
/** Inngest `step.sleep` duration before re-reading a pending balance transaction. */
export const STRIPE_FEE_PENDING_RETRY_DELAY = "2m" as const;

const PAYMENT_INTENT_ID = /^pi_[A-Za-z0-9]{1,250}$/;
const CHARGE_ID = /^(?:ch|py)_[A-Za-z0-9]{1,250}$/;
const TEST_MODE_KEY = /^(?:sk|rk)_test_/;

/** Woo offline gateways: money lands in Undeposited Funds, never Stripe Clearing, no Stripe fee. */
export const WOO_WIRE_LIKE_PAYMENT_METHODS = ["bacs", "cheque", "cod"] as const;

export type StripePaymentIntentsClient = {
  paymentIntents: {
    retrieve(id: string, params: { expand: string[] }): Promise<unknown>;
  };
};

export type StripeChargesClient = {
  charges: {
    retrieve(id: string, params: { expand: string[] }): Promise<unknown>;
  };
};

export type StripeRestClient = StripePaymentIntentsClient & StripeChargesClient;

export type StripeFeePendingReason =
  "charge_missing" | "balance_transaction_missing";

export type StripeFeeLookup =
  | ({
      pending: false;
      paymentIntentId: string | null;
      chargeId?: string;
    } & StripeBalanceTransactionFee)
  | {
      pending: true;
      paymentIntentId: string | null;
      chargeId?: string;
      reason: StripeFeePendingReason;
    };

export type StripeFeeLookupErrorCode =
  | "key_missing"
  | "test_key_in_live"
  | "unauthorized"
  | "http_error"
  | "invalid_id"
  | "invalid_response"
  | "currency_mismatch";

export class StripeFeeLookupError extends Error {
  readonly code: StripeFeeLookupErrorCode;
  readonly status: number | null;
  constructor(
    message: string,
    code: StripeFeeLookupErrorCode = "invalid_response",
    status: number | null = null,
  ) {
    super(message);
    this.name = "StripeFeeLookupError";
    this.code = code;
    this.status = status;
  }
}

/** Missing / rejected / 401 keys are retried after a sleep (an operator may be rotating them). */
export function isRetryableStripeKeyError(error: unknown): boolean {
  return (
    error instanceof StripeFeeLookupError &&
    (error.code === "key_missing" ||
      error.code === "unauthorized" ||
      error.code === "test_key_in_live")
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;
}

function readFee(
  balanceTransaction: Record<string, unknown>,
  label: string,
): StripeBalanceTransactionFee {
  const fee = balanceTransaction.fee;
  const id = balanceTransaction.id;
  if (typeof id !== "string" || !/^txn_[A-Za-z0-9]+$/.test(id)) {
    throw new StripeFeeLookupError(
      `${label}: balance_transaction has no txn_ id.`,
    );
  }
  if (typeof fee !== "number" || !Number.isSafeInteger(fee) || fee < 0) {
    throw new StripeFeeLookupError(
      `${label}: balance_transaction.fee is not integer cents.`,
    );
  }
  const currency = balanceTransaction.currency;
  if (typeof currency !== "string" || currency.toLowerCase() !== "usd") {
    throw new StripeFeeLookupError(
      `${label}: balance_transaction settled in ${String(currency ?? "unknown")}, expected usd.`,
      "currency_mismatch",
    );
  }
  return { balanceTransactionId: id, feeCents: fee };
}

/** Reads `latest_charge.balance_transaction.fee` from an expanded PaymentIntent. */
export function extractStripeFeeFromPaymentIntent(
  paymentIntent: unknown,
  paymentIntentId: string,
): StripeFeeLookup {
  const charge = asRecord(asRecord(paymentIntent)?.latest_charge);
  if (!charge)
    return { pending: true, paymentIntentId, reason: "charge_missing" };
  const balanceTransaction = asRecord(charge.balance_transaction);
  if (!balanceTransaction) {
    return {
      pending: true,
      paymentIntentId,
      reason: "balance_transaction_missing",
    };
  }
  return {
    pending: false,
    paymentIntentId,
    ...readFee(balanceTransaction, `PaymentIntent ${paymentIntentId}`),
  };
}

/** Reads `balance_transaction.fee` from an expanded Charge (`ch_` / `py_`). */
export function extractStripeFeeFromCharge(
  charge: unknown,
  chargeId: string,
): StripeFeeLookup {
  const record = asRecord(charge);
  const pi = record?.payment_intent;
  const paymentIntentId =
    typeof pi === "string" && PAYMENT_INTENT_ID.test(pi)
      ? pi
      : typeof asRecord(pi)?.id === "string" &&
          PAYMENT_INTENT_ID.test(String(asRecord(pi)?.id))
        ? String(asRecord(pi)?.id)
        : null;
  if (!record)
    return {
      pending: true,
      paymentIntentId,
      chargeId,
      reason: "charge_missing",
    };
  const balanceTransaction = asRecord(record.balance_transaction);
  if (!balanceTransaction) {
    return {
      pending: true,
      paymentIntentId,
      chargeId,
      reason: "balance_transaction_missing",
    };
  }
  return {
    pending: false,
    paymentIntentId,
    chargeId,
    ...readFee(balanceTransaction, `Charge ${chargeId}`),
  };
}

/**
 * `STRIPE_RESTRICTED_READ_KEY` then `STRIPE_SECRET_KEY`. Throws `key_missing` when neither is
 * set and `test_key_in_live` for a `sk_test_` / `rk_test_` key while `ORDER_PIPELINE_MODE=live`.
 */
export function resolveStripeReadKey(
  env: Record<string, string | undefined> = process.env,
): string {
  const clean = (raw: string | undefined) =>
    raw?.trim().replace(/^["']|["']$/g, "") ?? "";
  const key =
    clean(env.STRIPE_RESTRICTED_READ_KEY) || clean(env.STRIPE_SECRET_KEY);
  if (!key) {
    throw new StripeFeeLookupError(
      "STRIPE_RESTRICTED_READ_KEY / STRIPE_SECRET_KEY is not configured.",
      "key_missing",
    );
  }
  if (
    env.ORDER_PIPELINE_MODE?.trim().toLowerCase() === "live" &&
    TEST_MODE_KEY.test(key)
  ) {
    throw new StripeFeeLookupError(
      "Stripe test-mode key rejected while ORDER_PIPELINE_MODE=live (live fees only).",
      "test_key_in_live",
    );
  }
  return key;
}

/** Zero-dependency REST client over `fetch`: `paymentIntents.retrieve` + `charges.retrieve`. */
export function createStripeRestClient(
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): StripeRestClient {
  const get = async (
    path: string,
    id: string,
    expand: string[],
  ): Promise<unknown> => {
    const key = resolveStripeReadKey(env);
    const query = new URLSearchParams();
    for (const field of expand) query.append("expand[]", field);
    const res = await fetchImpl(
      `https://api.stripe.com/v1/${path}/${encodeURIComponent(id)}?${query.toString()}`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${key}` },
      },
    );
    if (!res.ok) {
      const text = await res.text();
      throw new StripeFeeLookupError(
        `Stripe ${res.status} retrieving ${id}: ${text.slice(0, 200)}`,
        res.status === 401 || res.status === 403
          ? "unauthorized"
          : "http_error",
        res.status,
      );
    }
    return (await res.json()) as unknown;
  };
  return {
    paymentIntents: {
      retrieve: (id, params) => get("payment_intents", id, params.expand),
    },
    charges: { retrieve: (id, params) => get("charges", id, params.expand) },
  };
}

/**
 * `stripe.paymentIntents.retrieve(piId, { expand: ["latest_charge.balance_transaction"] })`
 * reduced to the fee. Injectable client for tests and for the official SDK later.
 */
export async function retrieveStripeFeeCents(
  paymentIntentId: string,
  client: StripePaymentIntentsClient = createStripeRestClient(),
): Promise<StripeFeeLookup> {
  const id = paymentIntentId.trim();
  if (!PAYMENT_INTENT_ID.test(id)) {
    throw new StripeFeeLookupError(
      `"${paymentIntentId}" is not a Stripe PaymentIntent id.`,
      "invalid_id",
    );
  }
  const paymentIntent = await client.paymentIntents.retrieve(id, {
    expand: [...STRIPE_FEE_EXPAND],
  });
  return extractStripeFeeFromPaymentIntent(paymentIntent, id);
}

/** `stripe.charges.retrieve(chId, { expand: ["balance_transaction"] })` reduced to the fee. */
export async function retrieveStripeChargeFeeCents(
  chargeId: string,
  client: StripeChargesClient = createStripeRestClient(),
): Promise<StripeFeeLookup> {
  const id = chargeId.trim();
  if (!CHARGE_ID.test(id)) {
    throw new StripeFeeLookupError(
      `"${chargeId}" is not a Stripe Charge id (ch_/py_).`,
      "invalid_id",
    );
  }
  const charge = await client.charges.retrieve(id, {
    expand: [...STRIPE_CHARGE_FEE_EXPAND],
  });
  return extractStripeFeeFromCharge(charge, id);
}

export type WooStripePaymentFields = {
  payment_method?: string | null;
  transaction_id?: string | null;
  meta_data?: ReadonlyArray<{ key?: string; value?: unknown }> | null;
};

export type StripeFeeLookupRef = {
  kind: "payment_intent" | "charge";
  id: string;
  source: "_stripe_intent_id" | "_stripe_charge_id" | "transaction_id";
};

function readMeta(order: WooStripePaymentFields, key: string): string {
  const meta = Array.isArray(order.meta_data) ? order.meta_data : [];
  const value = meta.find((row) => row?.key === key)?.value;
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Polymorphic fee lookup reference, in priority order:
 *   `_stripe_intent_id` (pi_) -> `_stripe_charge_id` (ch_/py_) -> `transaction_id` (pi_/ch_/py_).
 */
export function resolveStripeFeeLookupFromOrder(
  order: WooStripePaymentFields,
): StripeFeeLookupRef | null {
  const intent = readMeta(order, "_stripe_intent_id");
  if (PAYMENT_INTENT_ID.test(intent))
    return { kind: "payment_intent", id: intent, source: "_stripe_intent_id" };
  const charge = readMeta(order, "_stripe_charge_id");
  if (CHARGE_ID.test(charge))
    return { kind: "charge", id: charge, source: "_stripe_charge_id" };
  const tx =
    typeof order.transaction_id === "string" ? order.transaction_id.trim() : "";
  if (PAYMENT_INTENT_ID.test(tx))
    return { kind: "payment_intent", id: tx, source: "transaction_id" };
  if (CHARGE_ID.test(tx))
    return { kind: "charge", id: tx, source: "transaction_id" };
  return null;
}

/** Dispatches a polymorphic reference to `paymentIntents.retrieve` or `charges.retrieve`. */
export async function retrieveStripeFeeForLookup(
  ref: StripeFeeLookupRef,
  client: StripeRestClient = createStripeRestClient(),
): Promise<StripeFeeLookup> {
  return ref.kind === "payment_intent"
    ? retrieveStripeFeeCents(ref.id, client)
    : retrieveStripeChargeFeeCents(ref.id, client);
}

/** The order's PaymentIntent: `_stripe_intent_id` meta first, then a `pi_` transaction id. */
export function resolveWooStripePaymentIntentId(
  order: WooStripePaymentFields,
): string | null {
  const ref = resolveStripeFeeLookupFromOrder(order);
  return ref?.kind === "payment_intent" ? ref.id : null;
}

export function isWooWireLikePaymentMethod(
  method: string | null | undefined,
): boolean {
  const clean = typeof method === "string" ? method.trim().toLowerCase() : "";
  return (WOO_WIRE_LIKE_PAYMENT_METHODS as readonly string[]).includes(clean);
}

export function isWooStripeOrder(order: WooStripePaymentFields): boolean {
  if (isWooWireLikePaymentMethod(order.payment_method)) return false;
  const method =
    typeof order.payment_method === "string"
      ? order.payment_method.trim().toLowerCase()
      : "";
  return (
    method.startsWith("stripe") ||
    resolveStripeFeeLookupFromOrder(order) !== null
  );
}

/** Tier-2 zero-key fee meta keys (WC Stripe Gateway + WooPayments). */
export const WOO_STRIPE_FEE_META_KEYS = [
  "_stripe_fee",
  "_wcpay_transaction_fee",
] as const;
export const WOO_STRIPE_NET_META_KEYS = ["_stripe_net", "_wcpay_net"] as const;
export const WOO_STRIPE_CUR_META_KEYS = [
  "_stripe_currency",
  "_wcpay_currency",
] as const;

export type WooMetaStripeFeeOrder = {
  total?: string | number | null;
  currency?: string | null;
  meta_data?: ReadonlyArray<{ key?: string; value?: unknown }> | null;
};

export type VerifiedWooMetaStripeFee =
  | {
      kind: "FOUND";
      feeUsdCents: number;
      netUsdCents: number;
      sourceMetaKey: string;
    }
  | { kind: "NOT_YET_WRITTEN" }
  | { kind: "CURRENCY_OR_MATH_MISMATCH"; reason: string };

/**
 * Concern 1.1 — Zero-key Tier-2 extractor for Woo REST order `_stripe_fee` /
 * `_wcpay_transaction_fee`. Treats `"0"` / `"0.00"` as NOT_YET_WRITTEN (async
 * charge.succeeded race). Sanity-bounds fee <= 9.5% + 60c and cross-checks net.
 */
export function extractVerifiedWooMetaStripeFeeCents(
  order: WooMetaStripeFeeOrder,
): VerifiedWooMetaStripeFee {
  const meta = new Map(
    (order.meta_data ?? []).map((m) => [
      String(m?.key ?? ""),
      String(m?.value ?? "").trim(),
    ]),
  );

  const rawCurrency = (
    WOO_STRIPE_CUR_META_KEYS.map((k) => meta.get(k)).find(Boolean) ??
    order.currency ??
    "USD"
  ).toUpperCase();
  if (rawCurrency !== "USD") {
    return {
      kind: "CURRENCY_OR_MATH_MISMATCH",
      reason: `Non-USD _stripe_currency: ${rawCurrency}`,
    };
  }

  const feeKey = WOO_STRIPE_FEE_META_KEYS.find(
    (k) => meta.get(k) !== undefined && meta.get(k) !== "",
  );
  if (!feeKey) return { kind: "NOT_YET_WRITTEN" };

  const feeFloat = Number(meta.get(feeKey));
  const feeCents = Math.round(feeFloat * 100);
  const grossCents = Math.round(Number(order.total) * 100);

  if (!Number.isFinite(feeFloat) || feeCents <= 0) {
    return { kind: "NOT_YET_WRITTEN" };
  }

  const maxReasonableFeeCents = Math.round(grossCents * 0.095) + 60;
  if (feeCents > maxReasonableFeeCents || feeCents >= grossCents) {
    return {
      kind: "CURRENCY_OR_MATH_MISMATCH",
      reason: `Implausible _stripe_fee=${feeCents}c on gross=${grossCents}c`,
    };
  }

  const netKey = WOO_STRIPE_NET_META_KEYS.find(
    (k) => meta.get(k) !== undefined && meta.get(k) !== "",
  );
  const netCents = netKey
    ? Math.round(Number(meta.get(netKey)) * 100)
    : grossCents - feeCents;
  if (netKey && Math.abs(grossCents - feeCents - netCents) > 1) {
    return {
      kind: "CURRENCY_OR_MATH_MISMATCH",
      reason: `Gross(${grossCents}) - Fee(${feeCents}) !== _stripe_net(${netCents})`,
    };
  }

  return {
    kind: "FOUND",
    feeUsdCents: feeCents,
    netUsdCents: netCents,
    sourceMetaKey: feeKey,
  };
}

/** Synthetic balance-txn id for verified Woo meta fees (never a rate formula). */
export function wooMetaFeeBalanceTransactionId(
  wooOrderId: string | number,
  sourceMetaKey: string,
): string {
  return `woo_meta:${sourceMetaKey}:${String(wooOrderId)}`;
}
