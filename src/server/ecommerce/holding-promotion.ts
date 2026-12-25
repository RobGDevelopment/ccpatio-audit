/**
 * Phase 7 (Workstream 3C) — certification → live push promotion, database part.
 *
 * A Phase 2 (Showroom / Holding) product that meets every readiness check and carries an explicit
 * `ecommerce_listings.mia_approval_status = approved` may be pushed live like a phase_1 product
 * (no holding deadlock). Its `launch_phase` is promoted to `phase_1` ONLY after a successful,
 * non-Practice (live mode) push that published the parent; Practice / log mode and dry-runs never
 * promote. The push's own `channel_sync` success row is the recorded live sync.
 *
 * Callers keep `assertCatalogWriteAllowed()` first and every approver / partner / price gate.
 */
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ecommerce_listings } from "@/server/db/schema";
import {
  applyCertifiedHoldingPromotion,
  isActivePhase1Listing,
  type PublishGateListingRow,
} from "@/server/ecommerce/woo-parent-publish-gate-pure";

export const HOLDING_PROMOTION_ROW_LIMIT = 200;

type Db = ReturnType<typeof getDb>;

export type HoldingPromotionDeps = {
  db?: Db;
  /** Open blocking review-card SKUs (upper-case); null = unreadable → fail closed. */
  loadBlockedSkus?: () => Promise<ReadonlySet<string> | null>;
};

async function defaultBlockedSkus(): Promise<ReadonlySet<string> | null> {
  try {
    const [{ loadReviewQueue }, { blockedSkusFromQueue }] = await Promise.all([
      import("@/server/ecommerce/catalog-review-queue"),
      import("@/server/seo/public-catalog-feeds"),
    ]);
    return blockedSkusFromQueue(await loadReviewQueue());
  } catch {
    return null;
  }
}

/**
 * Gate rows with certified holding rows presented as phase_1 (`promotedFromHolding`). When no row
 * is a holding candidate nothing is read. Any read failure returns the rows unchanged.
 */
export async function withCertifiedHoldingPromotion(
  rows: PublishGateListingRow[],
  deps: HoldingPromotionDeps = {},
): Promise<PublishGateListingRow[]> {
  const candidates = rows.filter(
    (r) => !isActivePhase1Listing(r) && r.isActive !== false && (r.archivedAt == null || String(r.archivedAt).trim() === ""),
  );
  if (candidates.length === 0) return rows;
  try {
    const db = deps.db ?? getDb();
    const skus = [...new Set(candidates.map((r) => r.globalSku.trim().toUpperCase()))].slice(0, HOLDING_PROMOTION_ROW_LIMIT);
    const [statusRows, blockedSkus] = await Promise.all([
      db
        .select({
          globalSku: ecommerce_listings.global_sku,
          miaApprovalStatus: ecommerce_listings.mia_approval_status,
          isActive: ecommerce_listings.is_active,
        })
        .from(ecommerce_listings)
        .where(and(inArray(ecommerce_listings.global_sku, skus), isNull(ecommerce_listings.archived_at)))
        .limit(HOLDING_PROMOTION_ROW_LIMIT),
      (deps.loadBlockedSkus ?? defaultBlockedSkus)(),
    ]);
    const miaApprovalColumnBySku = new Map<string, string | null>();
    for (const r of statusRows) {
      if (r.isActive === false) continue;
      miaApprovalColumnBySku.set(r.globalSku.trim().toUpperCase(), r.miaApprovalStatus);
    }
    return applyCertifiedHoldingPromotion(rows, { miaApprovalColumnBySku, blockedSkus });
  } catch {
    return rows;
  }
}

export type HoldingPromotionActor = { email: string | null; label: string };

/**
 * After a successful LIVE push only: set `launch_phase = phase_1` on the promoted holding SKUs and
 * write one undoable `listing_launch_phase_changed` audit entry per row. Idempotent (rows already
 * on phase_1 are skipped). Never throws: a promotion failure must not fail a push that already
 * reached the website.
 */
export async function promoteHoldingListingsAfterLivePush(
  skus: readonly string[],
  actor: HoldingPromotionActor,
  deps: { db?: Db } = {},
): Promise<string[]> {
  const wanted = [...new Set(skus.map((s) => s.trim().toUpperCase()).filter(Boolean))].slice(0, HOLDING_PROMOTION_ROW_LIMIT);
  if (wanted.length === 0) return [];
  try {
    const db = deps.db ?? getDb();
    const before = await db
      .select({
        id: ecommerce_listings.id,
        globalSku: ecommerce_listings.global_sku,
        launchPhase: ecommerce_listings.launch_phase,
      })
      .from(ecommerce_listings)
      .where(
        and(
          inArray(ecommerce_listings.global_sku, wanted),
          isNull(ecommerce_listings.archived_at),
          ne(ecommerce_listings.launch_phase, "phase_1"),
        ),
      )
      .limit(HOLDING_PROMOTION_ROW_LIMIT);
    const promoted: string[] = [];
    for (const row of before) {
      await db
        .update(ecommerce_listings)
        .set({ launch_phase: "phase_1", updated_at: new Date() })
        .where(and(eq(ecommerce_listings.id, row.id), ne(ecommerce_listings.launch_phase, "phase_1")));
      promoted.push(row.globalSku);
      try {
        const { writePortalAuditEntry } = await import("@/server/ecommerce/portal-audit-log");
        await writePortalAuditEntry({
          actor,
          actionType: "listing_launch_phase_changed",
          entityType: "product",
          entityId: row.id,
          entitySku: row.globalSku,
          summary: `Promoted ${row.globalSku} to Phase 1 after a Mia-certified live website push`,
          beforeState: { listings: [{ id: row.id, global_sku: row.globalSku, launch_phase: row.launchPhase }] },
          afterState: {
            listings: [{ id: row.id, global_sku: row.globalSku, launch_phase: "phase_1" }],
            reason: "certified_holding_live_push",
          },
          undoable: true,
        });
      } catch {
        // Audit table may be mid-migration in local sandboxes — never fail the promotion.
      }
    }
    if (promoted.length > 0) {
      const { bustWooPullFeedCache } = await import("@/server/ecommerce/pull-feed-cache-bust");
      await bustWooPullFeedCache();
    }
    return promoted;
  } catch {
    return [];
  }
}
