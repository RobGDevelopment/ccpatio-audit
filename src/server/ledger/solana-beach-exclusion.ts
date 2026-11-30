/**
 * Arizona QBO single-realm boundary.
 *
 * In-scope (single connected Arizona QBO company):
 *   WooCommerce e-commerce, Scottsdale Showroom (15037 N Scottsdale Rd), Phoenix Factory (85043).
 *
 * Hard-excluded (SOLANA_BEACH_EXCLUDED):
 *   Orders using ccpatio_pickup_solana, Solana Beach Clover terminal, or Solana Beach GHL
 *   location MUST bypass Arizona QBO posting cleanly without writing to QBO or failing to DLQ.
 */
import { RATE_ID_PICKUP_SOLANA } from "@/server/shipping/woo-checkout-quote";

export const SOLANA_BEACH_EXCLUDED = "SOLANA_BEACH_EXCLUDED" as const;
export const SOLANA_BEACH_SKIP_REASON = "solana_beach_separate_books" as const;

export type SolanaBeachExclusionSignal = {
  shippingMethodId?: string | null;
  shippingMethodTitle?: string | null;
  shippingLines?: ReadonlyArray<{
    method_id?: string | null;
    method_title?: string | null;
    instance_id?: string | null;
  }> | null;
  cloverMerchantId?: string | null;
  ghlLocationId?: string | null;
  ghlLocationName?: string | null;
  showroomKey?: string | null;
  meta?: Record<string, unknown> | null;
};

const SOLANA_RATE_MARKERS = [
  RATE_ID_PICKUP_SOLANA,
  "ccpatio_pickup_solana",
  "solana beach",
  "312 s. cedros",
  "312 s cedros",
] as const;

function containsSolanaMarker(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const hay = raw.trim().toLowerCase();
  if (!hay) return false;
  return SOLANA_RATE_MARKERS.some((m) => hay.includes(m.toLowerCase()));
}

/**
 * Env allowlists (optional). When set, any matching id is treated as Solana Beach.
 * Never required — rate-id / title detection still works without env.
 */
export function solanaBeachMerchantIdsFromEnv(
  env: Record<string, string | undefined> = process.env,
): Set<string> {
  const raw = env.SOLANA_BEACH_CLOVER_MERCHANT_IDS ?? env.CLOVER_SOLANA_MERCHANT_ID ?? "";
  return new Set(
    raw
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

export function solanaBeachGhlLocationIdsFromEnv(
  env: Record<string, string | undefined> = process.env,
): Set<string> {
  const raw = env.SOLANA_BEACH_GHL_LOCATION_IDS ?? "";
  return new Set(
    raw
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

export function isSolanaBeachExcluded(
  signal: SolanaBeachExclusionSignal,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (signal.showroomKey?.trim().toLowerCase() === "solana_beach") return true;
  if (containsSolanaMarker(signal.shippingMethodId)) return true;
  if (containsSolanaMarker(signal.shippingMethodTitle)) return true;

  if (Array.isArray(signal.shippingLines)) {
    for (const line of signal.shippingLines) {
      if (
        containsSolanaMarker(line.method_id) ||
        containsSolanaMarker(line.method_title) ||
        containsSolanaMarker(line.instance_id)
      ) {
        return true;
      }
    }
  }

  const meta = signal.meta;
  if (meta && typeof meta === "object") {
    const showroom = meta.showroom ?? meta.showroomKey ?? meta.pickup_showroom;
    if (typeof showroom === "string" && showroom.trim().toLowerCase() === "solana_beach") {
      return true;
    }
    for (const value of Object.values(meta)) {
      if (typeof value === "string" && containsSolanaMarker(value)) return true;
    }
  }

  const merchant = signal.cloverMerchantId?.trim() ?? "";
  if (merchant && solanaBeachMerchantIdsFromEnv(env).has(merchant)) return true;

  const locId = signal.ghlLocationId?.trim() ?? "";
  if (locId && solanaBeachGhlLocationIdsFromEnv(env).has(locId)) return true;
  if (containsSolanaMarker(signal.ghlLocationName)) return true;

  return false;
}

export type SolanaBeachSkipResult = {
  skipped: true;
  reason: typeof SOLANA_BEACH_SKIP_REASON;
  code: typeof SOLANA_BEACH_EXCLUDED;
};

/** Clean bypass payload — never throws, never posts, never DLQs. */
export function solanaBeachSkipped(): SolanaBeachSkipResult {
  return {
    skipped: true,
    reason: SOLANA_BEACH_SKIP_REASON,
    code: SOLANA_BEACH_EXCLUDED,
  };
}
