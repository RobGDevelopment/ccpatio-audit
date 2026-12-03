/**
 * A7 — Clover bearer token env-name alignment.
 * Payment hydration historically read `CLOVER_MERCHANT_TOKEN`; catalog fan-out
 * read `CLOVER_API_TOKEN`. Resolve either name so log dry-run never fails on drift.
 *
 * April 2026+: every Clover HTTP API request must include a User-Agent that identifies
 * this Hub client (docs.clover.com changelog "Clover API updates - April 2026").
 */

/** Hub identity for outbound Clover REST (Platform / Ecommerce / REST Pay). */
export const CLOVER_HUB_USER_AGENT = "CCPatio-Hub-Clover/1.0 (hub.ccpatio.com)" as const;

export function resolveCloverBearerToken(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const merchant = env.CLOVER_MERCHANT_TOKEN?.trim();
  if (merchant) return merchant;
  const api = env.CLOVER_API_TOKEN?.trim();
  if (api) return api;
  return undefined;
}

export function resolveCloverApiBase(
  env: Record<string, string | undefined> = process.env,
): string {
  const fromBase = env.CLOVER_API_BASE?.trim().replace(/\/$/, "");
  if (fromBase) return fromBase;
  const fromUrl = env.CLOVER_API_URL?.trim().replace(/\/$/, "");
  if (fromUrl) return fromUrl;
  return "https://api.clover.com";
}

/** Shared headers for every Hub → Clover REST call. */
export function cloverApiHeaders(
  token: string,
  opts?: { jsonBody?: boolean },
): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
    "User-Agent": CLOVER_HUB_USER_AGENT,
  };
  if (opts?.jsonBody) {
    headers["Content-Type"] = "application/json";
  }
  return headers;
}
