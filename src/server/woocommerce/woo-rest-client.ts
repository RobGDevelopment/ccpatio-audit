/**
 * Wave 3B: thin WooCommerce REST v3 reader for the order saga (authoritative Step-1 GET),
 * the reversal leg (refund line items) and the 10-minute pull reconciler (orders + webhooks).
 * Basic auth over HTTPS with the hub's consumer key; every call has a 15s timeout and throws a
 * `WooRestError` on non-2xx so callers (Inngest steps) retry or DLQ instead of guessing.
 */
import {
  getCachedWooCredentialsOverride,
  hydrateWooConnectionFromDb,
  normalizeWooBaseUrl,
} from "./woo-credentials-store";

export class WooRestError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "WooRestError";
    this.status = status;
  }
}

export type WooRestConfig = { baseUrl: string; consumerKey: string; consumerSecret: string };

export async function resolveWooRestConfig(
  env: Record<string, string | undefined> = process.env,
): Promise<WooRestConfig | null> {
  const envUrl = normalizeWooBaseUrl(env.WOOCOMMERCE_URL ?? "");
  const envKey = (env.WOOCOMMERCE_CONSUMER_KEY ?? "").trim();
  const envSecret = (env.WOOCOMMERCE_CONSUMER_SECRET ?? "").trim();
  if (envUrl && envKey && envSecret) {
    return { baseUrl: envUrl, consumerKey: envKey, consumerSecret: envSecret };
  }
  const cached = getCachedWooCredentialsOverride() ?? (await hydrateWooConnectionFromDb());
  if (cached?.baseUrl && cached.consumerKey && cached.consumerSecret) {
    return { baseUrl: cached.baseUrl, consumerKey: cached.consumerKey, consumerSecret: cached.consumerSecret };
  }
  return null;
}

export type WooRestDeps = {
  config?: WooRestConfig | null;
  fetch?: typeof fetch;
};

async function wooRequest<T>(
  path: string,
  init: { method?: "GET" | "PUT"; body?: unknown; allow404?: boolean } = {},
  deps: WooRestDeps = {},
): Promise<T | null> {
  const config = deps.config === undefined ? await resolveWooRestConfig() : deps.config;
  if (!config) {
    throw new WooRestError("WooCommerce REST credentials are not configured.", 0);
  }
  const doFetch = deps.fetch ?? fetch;
  const auth = "Basic " + Buffer.from(`${config.consumerKey}:${config.consumerSecret}`).toString("base64");
  const res = await doFetch(`${config.baseUrl}/wp-json/wc/v3${path}`, {
    method: init.method ?? "GET",
    headers: {
      Authorization: auth,
      Accept: "application/json",
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404 && init.allow404) return null;
  if (!res.ok) {
    throw new WooRestError(`WooCommerce ${init.method ?? "GET"} ${path.split("?")[0]} HTTP ${res.status}`, res.status);
  }
  return (await res.json()) as T;
}

/** Step-1 authoritative read: `GET /wp-json/wc/v3/orders/<id>`. `null` on 404. */
export function fetchWooOrder(wooOrderId: string | number, deps?: WooRestDeps): Promise<Record<string, unknown> | null> {
  return wooRequest<Record<string, unknown>>(`/orders/${encodeURIComponent(String(wooOrderId))}`, { allow404: true }, deps);
}

export async function fetchWooOrderRefunds(wooOrderId: string | number, deps?: WooRestDeps): Promise<unknown[]> {
  const body = await wooRequest<unknown[]>(
    `/orders/${encodeURIComponent(String(wooOrderId))}/refunds?per_page=50`,
    {},
    deps,
  );
  return Array.isArray(body) ? body : [];
}

export async function listWooOrdersModifiedAfter(
  input: { modifiedAfterIso: string; statuses: readonly string[]; page: number; perPage?: number },
  deps?: WooRestDeps,
): Promise<Array<Record<string, unknown>>> {
  const q = new URLSearchParams({
    status: input.statuses.join(","),
    modified_after: input.modifiedAfterIso,
    orderby: "modified",
    order: "desc",
    per_page: String(input.perPage ?? 50),
    page: String(input.page),
  });
  const body = await wooRequest<unknown[]>(`/orders?${q.toString()}`, {}, deps);
  return (Array.isArray(body) ? body : []).filter(
    (o): o is Record<string, unknown> => o !== null && typeof o === "object",
  );
}

function asRecords(body: unknown): Array<Record<string, unknown>> {
  return (Array.isArray(body) ? body : []).filter(
    (o): o is Record<string, unknown> => o !== null && typeof o === "object",
  );
}

/** Published products in one storefront category (`GET /products?category=<id>`). */
export async function listWooProductsInCategory(
  input: { categoryId: number; page: number; perPage?: number },
  deps?: WooRestDeps,
): Promise<Array<Record<string, unknown>>> {
  const q = new URLSearchParams({
    category: String(input.categoryId),
    status: "publish",
    per_page: String(input.perPage ?? 100),
    page: String(input.page),
  });
  return asRecords(await wooRequest<unknown[]>(`/products?${q.toString()}`, {}, deps));
}

export async function listWooProductVariations(
  input: { productId: number; page: number; perPage?: number },
  deps?: WooRestDeps,
): Promise<Array<Record<string, unknown>>> {
  const q = new URLSearchParams({ per_page: String(input.perPage ?? 100), page: String(input.page) });
  return asRecords(
    await wooRequest<unknown[]>(`/products/${encodeURIComponent(String(input.productId))}/variations?${q.toString()}`, {}, deps),
  );
}

export type WooWebhookRecord = { id: number; name: string; status: string; topic: string; delivery_url: string };

export async function listWooWebhooks(deps?: WooRestDeps): Promise<WooWebhookRecord[]> {
  const body = await wooRequest<unknown[]>(`/webhooks?per_page=20`, {}, deps);
  return (Array.isArray(body) ? body : [])
    .map((w) => (w && typeof w === "object" ? (w as Record<string, unknown>) : null))
    .filter((w): w is Record<string, unknown> => w !== null)
    .map((w) => ({
      id: Number(w.id),
      name: String(w.name ?? ""),
      status: String(w.status ?? ""),
      topic: String(w.topic ?? ""),
      delivery_url: String(w.delivery_url ?? ""),
    }))
    .filter((w) => Number.isInteger(w.id) && w.id > 0);
}

export async function activateWooWebhook(webhookId: number, deps?: WooRestDeps): Promise<void> {
  await wooRequest(`/webhooks/${webhookId}`, { method: "PUT", body: { status: "active" } }, deps);
}
