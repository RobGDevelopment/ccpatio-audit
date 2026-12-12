/**
 * Fail-closed WooCommerce REST GET helpers for Sentinel.
 * Credentials ONLY from Hub `vendor_credentials` (`woocommerce_rest`).
 * Hostname MUST be `www.ccpatio.com`. Never reads `.env.local` Woo keys.
 * Zero writes.
 */

import postgres from "postgres";
import {
  decryptWooCredentials,
  normalizeWooBaseUrl,
  WOO_CREDENTIALS_SERVICE_NAME,
  type WooStoredCredentials,
} from "@/server/woocommerce/woo-credentials-store";

export const SENTINEL_CANONICAL_WOO_HOST = "www.ccpatio.com";

export type SentinelWooConn = {
  baseUrl: string;
  host: string;
  authHeader: string;
  consumerKey: string;
  consumerSecret: string;
};

export async function loadSentinelWooCredentialsFromHub(
  postgresUrl: string = process.env.POSTGRES_URL ?? "",
): Promise<SentinelWooConn> {
  const url = postgresUrl.trim();
  if (!url) throw new Error("POSTGRES_URL is required for Sentinel Woo credentials.");

  const sql = postgres(url, {
    max: 1,
    prepare: false,
    connect_timeout: 15,
    ssl: url.includes("127.0.0.1") || url.includes("localhost") ? false : "require",
    onnotice: () => {},
  });

  try {
    const rows = await sql<{ encrypted_token: string }[]>`
      select encrypted_token
      from vendor_credentials
      where service_name = ${WOO_CREDENTIALS_SERVICE_NAME}
      limit 1
    `;
    const token = rows[0]?.encrypted_token?.trim();
    if (!token) {
      throw new Error("vendor_credentials.woocommerce_rest is missing.");
    }
    const creds = decryptWooCredentials(token);
    if (!creds) {
      throw new Error("Failed to decrypt vendor_credentials.woocommerce_rest.");
    }
    const baseUrl = normalizeWooBaseUrl(creds.baseUrl);
    let host = "";
    try {
      host = new URL(baseUrl).hostname.toLowerCase();
    } catch {
      throw new Error(`Invalid Woo base URL in vendor_credentials: ${creds.baseUrl}`);
    }
    if (host !== SENTINEL_CANONICAL_WOO_HOST) {
      throw new Error(
        `REFUSED: Woo hostname is ${host}, expected ${SENTINEL_CANONICAL_WOO_HOST}`,
      );
    }
    if (!creds.consumerKey || !creds.consumerSecret) {
      throw new Error("Woo consumer key/secret missing in vendor_credentials.");
    }
    const authHeader = `Basic ${Buffer.from(`${creds.consumerKey}:${creds.consumerSecret}`).toString("base64")}`;
    return {
      baseUrl,
      host,
      authHeader,
      consumerKey: creds.consumerKey,
      consumerSecret: creds.consumerSecret,
    };
  } finally {
    await sql.end({ timeout: 5 });
  }
}

function appendQueryAuth(url: string, key: string, secret: string): string {
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}consumer_key=${encodeURIComponent(key)}&consumer_secret=${encodeURIComponent(secret)}`;
}

/**
 * GET-only Woo REST helper. Throws if method is not GET.
 */
export async function sentinelWooGetJson<T = unknown>(
  conn: SentinelWooConn,
  pathname: string,
): Promise<{ data: T; status: number; headers: Headers }> {
  if (!pathname.startsWith("/")) {
    throw new Error("pathname must start with /");
  }
  const url = `${conn.baseUrl}/wp-json/wc/v3${pathname}`;
  const run = (target: string, useBasic: boolean) =>
    fetch(target, {
      method: "GET",
      headers: {
        ...(useBasic ? { Authorization: conn.authHeader } : {}),
        Accept: "application/json",
        "User-Agent": "CCPatio-Hub-Sentinel/1.0",
      },
      signal: AbortSignal.timeout(25_000),
    });

  let response = await run(url, true);
  if (response.status === 401 || response.status === 403) {
    response = await run(
      appendQueryAuth(url, conn.consumerKey, conn.consumerSecret),
      false,
    );
  }
  const text = await response.text();
  let data: T;
  try {
    data = text ? (JSON.parse(text) as T) : (null as T);
  } catch {
    throw new Error(`Woo GET ${pathname} returned non-JSON (${response.status})`);
  }
  return { data, status: response.status, headers: response.headers };
}

/** Public HTML GET (archive grid) — no auth, no writes. */
export async function sentinelPublicGetHtml(pathOrUrl: string): Promise<{
  status: number;
  html: string;
}> {
  const url = pathOrUrl.startsWith("http")
    ? pathOrUrl
    : `https://${SENTINEL_CANONICAL_WOO_HOST}${pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`}`;
  const host = new URL(url).hostname.toLowerCase();
  if (host !== SENTINEL_CANONICAL_WOO_HOST) {
    throw new Error(`REFUSED public GET to ${host}`);
  }
  const response = await fetch(url, {
    method: "GET",
    headers: { "User-Agent": "CCPatio-Hub-Sentinel/1.0", Accept: "text/html" },
    signal: AbortSignal.timeout(25_000),
    redirect: "follow",
  });
  const html = await response.text();
  return { status: response.status, html };
}
