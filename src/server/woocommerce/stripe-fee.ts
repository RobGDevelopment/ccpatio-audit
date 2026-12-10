/**
 * Look-Ahead 4.2: the authoritative Stripe processing fee for a Woo order.
 *
 * Amex, international, FX and Link rates differ per charge, and Woo's `_stripe_fee` order meta
 * races to `0.00` on 3DS / async captures. The only fee the ledger books is the integer-cent
 * `balance_transaction.fee` of the PaymentIntent's latest charge. When Stripe has not created
 * the balance transaction yet the lookup is `pending` and the caller retries after
 * `STRIPE_FEE_PENDING_RETRY_DELAY`; a missing fee is never read as zero.
 */
import type { StripeBalanceTransactionFee } from "@/server/ledger/customer-deposit";

export const STRIPE_FEE_EXPAND = ["latest_charge.balance_transaction"] as const;
/** Inngest `step.sleep` duration before re-reading a pending balance transaction. */
export const STRIPE_FEE_PENDING_RETRY_DELAY = "5m" as const;

const PAYMENT_INTENT_ID = /^pi_[A-Za-z0-9]{1,250}$/;

export type StripePaymentIntentsClient = {
  paymentIntents: {
    retrieve(id: string, params: { expand: string[] }): Promise<unknown>;
  };
};

export type StripeFeeLookup =
  | ({ pending: false; paymentIntentId: string } & StripeBalanceTransactionFee)
  | {
      pending: true;
      paymentIntentId: string;
      reason: "charge_missing" | "balance_transaction_missing";
    };

export class StripeFeeLookupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StripeFeeLookupError";
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

/** Reads `latest_charge.balance_transaction.fee` from an expanded PaymentIntent. */
export function extractStripeFeeFromPaymentIntent(
  paymentIntent: unknown,
  paymentIntentId: string,
): StripeFeeLookup {
  const charge = asRecord(asRecord(paymentIntent)?.latest_charge);
  if (!charge) return { pending: true, paymentIntentId, reason: "charge_missing" };
  const balanceTransaction = asRecord(charge.balance_transaction);
  if (!balanceTransaction) {
    return { pending: true, paymentIntentId, reason: "balance_transaction_missing" };
  }
  const fee = balanceTransaction.fee;
  const id = balanceTransaction.id;
  if (typeof id !== "string" || !/^txn_[A-Za-z0-9]+$/.test(id)) {
    throw new StripeFeeLookupError(`PaymentIntent ${paymentIntentId}: balance_transaction has no txn_ id.`);
  }
  if (typeof fee !== "number" || !Number.isSafeInteger(fee) || fee < 0) {
    throw new StripeFeeLookupError(`PaymentIntent ${paymentIntentId}: balance_transaction.fee is not integer cents.`);
  }
  const currency = balanceTransaction.currency;
  if (typeof currency === "string" && currency.toLowerCase() !== "usd") {
    throw new StripeFeeLookupError(
      `PaymentIntent ${paymentIntentId}: balance_transaction settled in ${currency}, expected usd.`,
    );
  }
  return { pending: false, paymentIntentId, balanceTransactionId: id, feeCents: fee };
}

/** Minimal REST client over `fetch`; satisfies the `stripe.paymentIntents.retrieve` shape. */
export function createStripeRestClient(
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): StripePaymentIntentsClient {
  return {
    paymentIntents: {
      async retrieve(id, params) {
        const key = env.STRIPE_SECRET_KEY?.trim().replace(/^["']|["']$/g, "");
        if (!key) throw new StripeFeeLookupError("STRIPE_SECRET_KEY is not configured.");
        const query = new URLSearchParams();
        for (const field of params.expand) query.append("expand[]", field);
        const res = await fetchImpl(
          `https://api.stripe.com/v1/payment_intents/${encodeURIComponent(id)}?${query.toString()}`,
          { method: "GET", headers: { Authorization: `Bearer ${key}` } },
        );
        if (!res.ok) {
          const text = await res.text();
          throw new StripeFeeLookupError(`Stripe ${res.status} retrieving ${id}: ${text.slice(0, 200)}`);
        }
        return (await res.json()) as unknown;
      },
    },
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
    throw new StripeFeeLookupError(`"${paymentIntentId}" is not a Stripe PaymentIntent id.`);
  }
  const paymentIntent = await client.paymentIntents.retrieve(id, { expand: [...STRIPE_FEE_EXPAND] });
  return extractStripeFeeFromPaymentIntent(paymentIntent, id);
}

export type WooStripePaymentFields = {
  payment_method?: string | null;
  transaction_id?: string | null;
  meta_data?: ReadonlyArray<{ key?: string; value?: unknown }> | null;
};

/** The order's PaymentIntent: `_stripe_intent_id` meta first, then a `pi_` transaction id. */
export function resolveWooStripePaymentIntentId(order: WooStripePaymentFields): string | null {
  const meta = Array.isArray(order.meta_data) ? order.meta_data : [];
  const fromMeta = meta.find((row) => row?.key === "_stripe_intent_id")?.value;
  if (typeof fromMeta === "string" && PAYMENT_INTENT_ID.test(fromMeta.trim())) return fromMeta.trim();
  const tx = typeof order.transaction_id === "string" ? order.transaction_id.trim() : "";
  return PAYMENT_INTENT_ID.test(tx) ? tx : null;
}

export function isWooStripeOrder(order: WooStripePaymentFields): boolean {
  const method = typeof order.payment_method === "string" ? order.payment_method.trim().toLowerCase() : "";
  return method.startsWith("stripe") || resolveWooStripePaymentIntentId(order) !== null;
}
