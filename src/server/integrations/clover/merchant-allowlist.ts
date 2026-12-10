/**
 * Clover merchant allowlist (Phase 0 ringfence, PR #13.1).
 *
 * `CLOVER_ALLOWED_MERCHANT_IDS` and/or `CLOVER_MERCHANT_ID` — each may be a single id or a
 * comma/semicolon/whitespace-separated list; the allowlist is their union.
 * Fail-closed: when both are empty/unset, no merchant is accepted for dispatch.
 */

export const CLOVER_MERCHANT_ALLOWLIST_ENV = ["CLOVER_ALLOWED_MERCHANT_IDS", "CLOVER_MERCHANT_ID"] as const;

export function cloverMerchantAllowlistFromEnv(
  env: Record<string, string | undefined> = process.env,
): Set<string> {
  const ids = new Set<string>();
  for (const name of CLOVER_MERCHANT_ALLOWLIST_ENV) {
    for (const id of (env[name] ?? "").split(/[,;\s]+/)) {
      const clean = id.trim();
      if (clean) ids.add(clean);
    }
  }
  return ids;
}

/** True only when merchantId is explicitly listed in CLOVER_ALLOWED_MERCHANT_IDS / CLOVER_MERCHANT_ID. */
export function isCloverMerchantAllowed(
  merchantId: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const id = merchantId.trim();
  if (!id) return false;
  const allowlist = cloverMerchantAllowlistFromEnv(env);
  if (allowlist.size === 0) return false;
  return allowlist.has(id);
}
