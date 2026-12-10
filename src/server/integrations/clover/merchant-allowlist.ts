/**
 * Clover merchant allowlist (Phase 0 ringfence).
 *
 * `CLOVER_MERCHANT_ID` may be a single id or a comma/semicolon/whitespace-separated list.
 * Fail-closed: when the allowlist is empty/unset, no merchant is accepted for dispatch.
 */

export function cloverMerchantAllowlistFromEnv(
  env: Record<string, string | undefined> = process.env,
): Set<string> {
  const raw = env.CLOVER_MERCHANT_ID?.trim() ?? "";
  if (!raw) return new Set();
  return new Set(
    raw
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

/** True only when merchantId is explicitly listed in CLOVER_MERCHANT_ID. */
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
