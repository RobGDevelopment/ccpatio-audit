import { eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { logistics_profiles, sku_mappings } from "@/server/db/schema";

/** Suppress Hub-echoed `variant.updated` webhooks within 5 minutes of a local `sku_mappings` write. */
export const VARIANT_HEAL_ECHO_WINDOW_MS = 5 * 60 * 1000;
/** Collapse duplicate `variant.updated` deliveries for the same variantId into one event per 15m bucket. */
export const VARIANT_HEAL_DEDUPE_WINDOW_MS = 15 * 60 * 1000;

export type VariantHealPrefilterResult =
  | { shouldEnqueue: true; reason: "needs_check" | "db_select_unavailable" }
  | { shouldEnqueue: false; reason: "no_local_mapping" | "recent_hub_echo" };

/** Deterministic 15-minute window bucket for `katana/variant.heal.requested` event-id deduplication. */
export function formatVariantHealWindowBucket(now: Date = new Date()): string {
  return `w${Math.floor(now.getTime() / VARIANT_HEAL_DEDUPE_WINDOW_MS)}`;
}

/**
 * Postgres pre-filter run BEFORE emitting `katana/variant.heal.requested`.
 *
 * Eliminates queue floods caused by:
 *   1. Unmapped Katana variants (`no_local_mapping`) — `healKatanaVariantSku` is a guaranteed no-op.
 *   2. Self-echoes from Hub writes (`recent_hub_echo`) — e.g. `flushStagedKatanaFinishAlignments`
 *      or `katana-catalog-reconcile` updating `sku_mappings` seconds before Katana echoes `variant.updated`.
 *
 * Falls through gracefully (`db_select_unavailable`) when a minimal DB mock omits `.select`.
 */
export async function shouldEnqueueKatanaVariantHeal(
  variantId: number,
  options?: {
    db?: Pick<ReturnType<typeof getDb>, "select"> | null;
    now?: Date;
    echoWindowMs?: number;
  },
): Promise<VariantHealPrefilterResult> {
  const db = options?.db !== undefined ? options.db : getDb();
  if (!db || typeof db.select !== "function") {
    return { shouldEnqueue: true, reason: "db_select_unavailable" };
  }

  const now = options?.now ?? new Date();
  const echoWindowMs = options?.echoWindowMs ?? VARIANT_HEAL_ECHO_WINDOW_MS;

  const [mappings, profiles] = await Promise.all([
    db
      .select({
        sku: sku_mappings.global_sku,
        updatedAt: sku_mappings.updated_at,
      })
      .from(sku_mappings)
      .where(eq(sku_mappings.katana_variant_id, variantId)),
    db
      .select({
        sku: logistics_profiles.variant_sku,
        updatedAt: logistics_profiles.updated_at,
      })
      .from(logistics_profiles)
      .where(eq(logistics_profiles.katana_variant_id, variantId))
      .limit(1),
  ]);

  if (mappings.length === 0 && profiles.length === 0) {
    return { shouldEnqueue: false, reason: "no_local_mapping" };
  }

  const nowMs = now.getTime();
  const hasRecentHubWrite = mappings.some((row) => {
    const ts = row.updatedAt instanceof Date ? row.updatedAt.getTime() : Number.NaN;
    if (!Number.isFinite(ts)) return false;
    const ageMs = nowMs - ts;
    return ageMs >= -60_000 && ageMs <= echoWindowMs;
  });
  if (hasRecentHubWrite) {
    return { shouldEnqueue: false, reason: "recent_hub_echo" };
  }

  return { shouldEnqueue: true, reason: "needs_check" };
}

/** Fast Postgres existence check used inside `heal-katana-variant-sku` before hitting Katana API. */
export async function hasLocalVariantMapping(
  variantId: number,
  db: Pick<ReturnType<typeof getDb>, "select"> | null = getDb(),
): Promise<boolean> {
  if (!db || typeof db.select !== "function") return true;
  const [mappings, profiles] = await Promise.all([
    db
      .select({ sku: sku_mappings.global_sku })
      .from(sku_mappings)
      .where(eq(sku_mappings.katana_variant_id, variantId))
      .limit(1),
    db
      .select({ sku: logistics_profiles.variant_sku })
      .from(logistics_profiles)
      .where(eq(logistics_profiles.katana_variant_id, variantId))
      .limit(1),
  ]);
  return mappings.length > 0 || profiles.length > 0;
}
