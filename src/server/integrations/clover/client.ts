import {
  cloverApiHeaders,
  resolveCloverApiBase,
  resolveCloverBearerToken,
} from "@/server/integrations/clover/credentials";

export class CloverClientError extends Error {
  readonly status: number;
  readonly bodySnippet: string | null;

  constructor(message: string, status: number, bodySnippet: string | null = null) {
    super(message);
    this.name = "CloverClientError";
    this.status = status;
    this.bodySnippet = bodySnippet;
  }
}

export type CloverPaymentRecord = {
  id: string;
  amount: number;
  tipAmount?: number;
  taxAmount?: number;
  result?: string;
  createdTime?: number;
  order?: { id?: string };
  refunds?: unknown;
};

export type CloverPaymentHydration = {
  /** Bare Clover payment id (no `P:`). */
  paymentId: string;
  payment: CloverPaymentRecord;
  order: Record<string, unknown>;
};

async function readCloverErrorBody(res: Response): Promise<string | null> {
  try {
    const text = (await res.text()).trim();
    if (!text) return null;
    return text.slice(0, 400);
  } catch {
    return null;
  }
}

/**
 * Hydrate a Clover payment + linked order (line items + customers) for ASC 606.
 * Always sends the April 2026+ required `User-Agent`.
 */
export async function fetchCloverPaymentHydration(
  merchantId: string,
  paymentId: string,
): Promise<CloverPaymentHydration> {
  const baseUrl = resolveCloverApiBase();
  const token = resolveCloverBearerToken();
  if (!token) {
    throw new CloverClientError("Missing CLOVER_MERCHANT_TOKEN / CLOVER_API_TOKEN", 0);
  }

  const barePaymentId = paymentId.startsWith("P:") ? paymentId.slice(2) : paymentId;
  const headers = cloverApiHeaders(token);

  const paymentRes = await fetch(
    `${baseUrl}/v3/merchants/${encodeURIComponent(merchantId)}/payments/${encodeURIComponent(barePaymentId)}?expand=order`,
    { headers },
  );

  if (!paymentRes.ok) {
    const snippet = await readCloverErrorBody(paymentRes);
    throw new CloverClientError(
      `Clover Payment Fetch failed: HTTP ${paymentRes.status}${snippet ? ` — ${snippet}` : ""}`,
      paymentRes.status,
      snippet,
    );
  }

  const paymentData = (await paymentRes.json()) as CloverPaymentRecord;
  const orderId =
    typeof paymentData.order?.id === "string" && paymentData.order.id.trim()
      ? paymentData.order.id.trim()
      : null;

  if (!orderId) {
    throw new CloverClientError(
      `Clover Payment ${barePaymentId} has no linked order`,
      404,
    );
  }

  const orderRes = await fetch(
    `${baseUrl}/v3/merchants/${encodeURIComponent(merchantId)}/orders/${encodeURIComponent(orderId)}?expand=lineItems%2Ccustomers`,
    { headers },
  );

  if (!orderRes.ok) {
    const snippet = await readCloverErrorBody(orderRes);
    throw new CloverClientError(
      `Clover Order Fetch failed: HTTP ${orderRes.status}${snippet ? ` — ${snippet}` : ""}`,
      orderRes.status,
      snippet,
    );
  }

  const order = (await orderRes.json()) as Record<string, unknown>;
  return {
    paymentId: barePaymentId,
    payment: {
      ...paymentData,
      id: typeof paymentData.id === "string" ? paymentData.id : barePaymentId,
    },
    order,
  };
}

/**
 * @deprecated Prefer `fetchCloverPaymentHydration` (returns payment + order).
 * Kept for callers that only need the order JSON.
 */
export async function fetchCloverOrder(merchantId: string, paymentId: string) {
  const hydrated = await fetchCloverPaymentHydration(merchantId, paymentId);
  return hydrated.order;
}
