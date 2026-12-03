/**
 * Idempotent sku_aliases upsert from ecommerceFinishAliasRecords().
 * Additive only — never deletes non-roster aliases, never flips ledger modes.
 */
import { inArray } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { sku_aliases, sku_mappings } from "@/server/db/schema";
import {
  ECOMMERCE_32_FINISHES,
  ecommerceFinishAliasRecords,
  type SkuAliasRecord,
} from "@/server/ecommerce/ecommerce-32-finish-roster";

export const ROSTER_ALIAS_REASON_PREFIX = "ecommerce-32-finish-roster:";

export type FinishAliasSyncAction =
  | "insert"
  | "update"
  | "noop"
  | "skip_missing_canonical"
  | "skip_active_mapping_collision";

export type FinishAliasSyncPlanRow = {
  aliasSku: string;
  canonicalSku: string;
  reason: string;
  action: FinishAliasSyncAction;
  existingCanonical?: string | null;
};

export type FinishAliasSyncPlan = {
  records: SkuAliasRecord[];
  rows: FinishAliasSyncPlanRow[];
  counts: {
    insert: number;
    update: number;
    noop: number;
    skip_missing_canonical: number;
    skip_active_mapping_collision: number;
  };
};

export type FinishAliasSyncResult = FinishAliasSyncPlan & {
  applied: boolean;
  written: number;
};

function emptyCounts(): FinishAliasSyncPlan["counts"] {
  return {
    insert: 0,
    update: 0,
    noop: 0,
    skip_missing_canonical: 0,
    skip_active_mapping_collision: 0,
  };
}

/** Pure planner — no I/O. Used by Vitest + the DB planner. */
export function planEcommerceFinishAliasSync(input: {
  records: SkuAliasRecord[];
  existingAliases: ReadonlyMap<string, { canonicalSku: string; reason: string | null }>;
  existingCanonicals: ReadonlySet<string>;
  /** Alias SKUs that are themselves active sku_mappings rows (must not be aliased away). */
  activeMappingAliasSkus: ReadonlySet<string>;
}): FinishAliasSyncPlan {
  const rows: FinishAliasSyncPlanRow[] = [];
  const counts = emptyCounts();

  for (const record of input.records) {
    const aliasSku = record.aliasSku.trim().toUpperCase();
    const canonicalSku = record.canonicalSku.trim().toUpperCase();
    const reason = record.reason;

    if (!input.existingCanonicals.has(canonicalSku)) {
      rows.push({
        aliasSku,
        canonicalSku,
        reason,
        action: "skip_missing_canonical",
      });
      counts.skip_missing_canonical++;
      continue;
    }

    // Never turn an active Hub SKU into an alias of a different SKU.
    if (
      input.activeMappingAliasSkus.has(aliasSku) &&
      aliasSku !== canonicalSku
    ) {
      rows.push({
        aliasSku,
        canonicalSku,
        reason,
        action: "skip_active_mapping_collision",
      });
      counts.skip_active_mapping_collision++;
      continue;
    }

    const existing = input.existingAliases.get(aliasSku);
    if (!existing) {
      rows.push({ aliasSku, canonicalSku, reason, action: "insert" });
      counts.insert++;
      continue;
    }

    if (existing.canonicalSku === canonicalSku) {
      rows.push({
        aliasSku,
        canonicalSku,
        reason,
        action: "noop",
        existingCanonical: existing.canonicalSku,
      });
      counts.noop++;
      continue;
    }

    // Only rewrite when the row is roster-owned (or reason empty/legacy roster).
    const reasonOk =
      !existing.reason ||
      existing.reason.startsWith(ROSTER_ALIAS_REASON_PREFIX);
    if (!reasonOk) {
      rows.push({
        aliasSku,
        canonicalSku,
        reason,
        action: "noop",
        existingCanonical: existing.canonicalSku,
      });
      counts.noop++;
      continue;
    }

    rows.push({
      aliasSku,
      canonicalSku,
      reason,
      action: "update",
      existingCanonical: existing.canonicalSku,
    });
    counts.update++;
  }

  return { records: input.records, rows, counts };
}

export async function buildEcommerceFinishAliasSyncPlan(): Promise<FinishAliasSyncPlan> {
  const db = getDb();
  const records = ecommerceFinishAliasRecords();
  const aliasSkus = [...new Set(records.map((r) => r.aliasSku))];
  const canonicalSkus = [...new Set(records.map((r) => r.canonicalSku))];

  const [aliasRows, canonicalRows, collisionRows] = await Promise.all([
    aliasSkus.length > 0
      ? db
          .select({
            alias: sku_aliases.alias_sku,
            canonical: sku_aliases.canonical_sku,
            reason: sku_aliases.reason,
          })
          .from(sku_aliases)
          .where(inArray(sku_aliases.alias_sku, aliasSkus))
      : Promise.resolve([]),
    canonicalSkus.length > 0
      ? db
          .select({ sku: sku_mappings.global_sku })
          .from(sku_mappings)
          .where(inArray(sku_mappings.global_sku, canonicalSkus))
      : Promise.resolve([]),
    aliasSkus.length > 0
      ? db
          .select({ sku: sku_mappings.global_sku, active: sku_mappings.is_active })
          .from(sku_mappings)
          .where(inArray(sku_mappings.global_sku, aliasSkus))
      : Promise.resolve([]),
  ]);

  const existingAliases = new Map(
    aliasRows.map((r) => [
      String(r.alias).toUpperCase(),
      {
        canonicalSku: String(r.canonical).toUpperCase(),
        reason: r.reason ?? null,
      },
    ]),
  );
  const existingCanonicals = new Set(
    canonicalRows.map((r) => String(r.sku).toUpperCase()),
  );
  const activeMappingAliasSkus = new Set(
    collisionRows
      .filter((r) => r.active !== false)
      .map((r) => String(r.sku).toUpperCase()),
  );

  return planEcommerceFinishAliasSync({
    records,
    existingAliases,
    existingCanonicals,
    activeMappingAliasSkus,
  });
}

/**
 * Optionally mint lightweight raw_material stubs for roster canonicals that are
 * missing from sku_mappings (needed for local/test DBs). Never overwrites
 * existing rows.
 */
export async function ensureEcommerceFinishCanonicalMappings(input?: {
  actor?: string;
}): Promise<{ inserted: string[]; skipped: string[] }> {
  const db = getDb();
  const actor = input?.actor ?? "sync-ecommerce-finish-aliases";
  const finishes = ECOMMERCE_32_FINISHES.filter((f) => f.aliases.length > 0);
  const skus = finishes.map((f) => f.sku);
  const existing = skus.length
    ? await db
        .select({ sku: sku_mappings.global_sku })
        .from(sku_mappings)
        .where(inArray(sku_mappings.global_sku, skus))
    : [];
  const have = new Set(existing.map((r) => r.sku));
  const inserted: string[] = [];
  const skipped: string[] = [];

  for (const finish of finishes) {
    if (have.has(finish.sku)) {
      skipped.push(finish.sku);
      continue;
    }
    await db.insert(sku_mappings).values({
      global_sku: finish.sku,
      category: finish.category,
      item_type: "raw_material",
      original_name: finish.displayName,
      source_file: "ecommerce-32-finish-roster",
      is_active: true,
      sync_to_woo: false,
      attributes: { web_sellable: true, finish_family: finish.family },
      updated_by: actor,
      updated_at: new Date(),
    });
    inserted.push(finish.sku);
  }

  return { inserted, skipped };
}

export async function applyEcommerceFinishAliasSync(input?: {
  dryRun?: boolean;
  ensureCanonicals?: boolean;
  actor?: string;
}): Promise<FinishAliasSyncResult> {
  const dryRun = input?.dryRun !== false ? true : false;
  const ensureCanonicals = input?.ensureCanonicals === true;

  if (!dryRun && ensureCanonicals) {
    await ensureEcommerceFinishCanonicalMappings({ actor: input?.actor });
  }

  const plan = await buildEcommerceFinishAliasSyncPlan();
  if (dryRun) {
    return { ...plan, applied: false, written: 0 };
  }

  const db = getDb();
  let written = 0;
  for (const row of plan.rows) {
    if (row.action === "insert") {
      await db
        .insert(sku_aliases)
        .values({
          alias_sku: row.aliasSku,
          canonical_sku: row.canonicalSku,
          reason: row.reason,
        })
        .onConflictDoNothing();
      written++;
      continue;
    }
    if (row.action === "update") {
      await db
        .insert(sku_aliases)
        .values({
          alias_sku: row.aliasSku,
          canonical_sku: row.canonicalSku,
          reason: row.reason,
        })
        .onConflictDoUpdate({
          target: sku_aliases.alias_sku,
          set: {
            canonical_sku: row.canonicalSku,
            reason: row.reason,
          },
        });
      written++;
    }
  }

  return { ...plan, applied: true, written };
}

/** Spot-check helpers for tests / ops reports. */
export function expectedDektonEntzoNiliumAliases(): Array<{
  aliasSku: string;
  canonicalSku: string;
}> {
  return ecommerceFinishAliasRecords().filter(
    (r) =>
      r.canonicalSku === "DKT-EDORA" ||
      r.canonicalSku === "DKT-NILIUM" ||
      r.aliasSku.includes("ENTZO") ||
      r.aliasSku.includes("EDORA") ||
      r.aliasSku.includes("NILIUM"),
  );
}
