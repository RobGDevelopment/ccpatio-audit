/**
 * WooCommerce catalog REST helper for MDM fan-out (not order webhooks).
 * Binding SoT: docs/MDM_MASTER_BLUEPRINT.md Phase 4.
 */
import type { WooProductPayload } from "@/mappers/woocommerce";
import {
  guardWooCatalogHttpWrite,
  isMutatingHttpMethod,
} from "@/server/catalog/publish-guard";

/** Phase 1 F6: no Woo catalog call may hang a serverless function or Inngest step. */
export const WOO_FETCH_READ_TIMEOUT_MS = 20_000;
export const WOO_FETCH_WRITE_TIMEOUT_MS = 45_000;

export function wooFetchTimeoutMs(method: string | undefined): number {
  return isMutatingHttpMethod(method) ? WOO_FETCH_WRITE_TIMEOUT_MS : WOO_FETCH_READ_TIMEOUT_MS;
}

export class WooCommerceApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "WooCommerceApiError";
    this.status = status;
  }
}

/**
 * The store this helper writes to: env `WOOCOMMERCE_URL` only (the saved Hub connection is not
 * used here). Null when unset. Exported so callers can gate on the host the write really reaches.
 */
export function resolveWooCatalogPublishBaseUrl(env: NodeJS.Dict<string> = process.env): string | null {
  return env.WOOCOMMERCE_URL?.trim().replace(/\/$/, "") || null;
}

function resolveWooConfig(): { baseUrl: string; authHeader: string } {
  const baseUrl = process.env.WOOCOMMERCE_URL?.trim().replace(/\/$/, "");
  const key = process.env.WOOCOMMERCE_CONSUMER_KEY?.trim();
  const secret = process.env.WOOCOMMERCE_CONSUMER_SECRET?.trim();
  if (!baseUrl || !key || !secret) {
    throw new WooCommerceApiError(
      "Missing WOOCOMMERCE_URL / WOOCOMMERCE_CONSUMER_KEY / WOOCOMMERCE_CONSUMER_SECRET",
      0,
    );
  }
  const token = Buffer.from(`${key}:${secret}`).toString("base64");
  return { baseUrl, authHeader: `Basic ${token}` };
}

async function wooFetch<T = unknown>(
  pathname: string,
  options: { method?: string; body?: unknown } = {},
): Promise<{ data: T; status: number }> {
  // Phase 0a chokepoint B: no catalog PUT/POST/DELETE leaves the process in Practice mode.
  guardWooCatalogHttpWrite(pathname, options.method);
  const { baseUrl, authHeader } = resolveWooConfig();
  const url = `${baseUrl}/wp-json/wc/v3${pathname}`;
  const timeoutMs = wooFetchTimeoutMs(options.method);
  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method ?? "GET",
      headers: {
        Authorization: authHeader,
        Accept: "application/json",
        ...(options.body ? { "Content-Type": "application/json" } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error: unknown) {
    const name = error instanceof Error ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      throw new WooCommerceApiError(
        `WooCommerce did not answer within ${Math.round(timeoutMs / 1000)}s (${(options.method ?? "GET").toUpperCase()} ${pathname.split("?")[0]}).`,
        504,
      );
    }
    throw error;
  }

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      parsed = { message: text };
    }
  }

  if (!response.ok) {
    const message =
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as { message?: unknown }).message === "string"
        ? (parsed as { message: string }).message
        : `WooCommerce HTTP ${response.status}`;
    throw new WooCommerceApiError(message, response.status);
  }

  return { data: parsed as T, status: response.status };
}

/**
 * Create or update a simple product by SKU. Returns Woo product id as string.
 */
export async function upsertWooCommerceProduct(
  payload: WooProductPayload,
): Promise<{ externalId: string }> {
  const list = await wooFetch<Array<{ id?: number; sku?: string; type?: string }>>(
    `/products?sku=${encodeURIComponent(payload.sku)}&per_page=1`,
  );
  const existing = Array.isArray(list.data) ? list.data[0] : null;
  const existingId =
    existing && typeof existing.id === "number" ? existing.id : null;

  // Phase 0a: the MDM mapper only emits Simple payloads. Never PUT one over a live
  // Variable parent — the type flip orphans its variations (variable → simple flattening).
  const existingType = String(existing?.type ?? "").trim().toLowerCase();
  if (existingId != null && existingType === "variable" && String(payload.type) !== "variable") {
    throw new WooCommerceApiError(
      `Refusing to overwrite variable product #${existingId} (${payload.sku}) with a ${payload.type} payload`,
      409,
    );
  }

  if (existingId != null) {
    const updated = await wooFetch<{ id?: number }>(
      `/products/${existingId}`,
      { method: "PUT", body: payload },
    );
    const id = updated.data?.id ?? existingId;
    return { externalId: String(id) };
  }

  const created = await wooFetch<{ id?: number }>("/products", {
    method: "POST",
    body: payload,
  });
  const id = created.data?.id;
  if (id == null || !Number.isFinite(Number(id))) {
    throw new WooCommerceApiError(
      "WooCommerce product create returned no id",
      created.status,
    );
  }
  return { externalId: String(id) };
}
