/**
 * Restore the accidentally single-clicked 6th mia_resolution_items row
 * (open count dropped 6 → 5 after 2026-11-28T14:03:00Z).
 *
 * Cross-checks prod-snapshot-2026-11-28T14-03-03-879Z.json for listing/alias
 * mutations, reopens the resolved row, and writes portal_audit_log.
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/restore-accidental-mia-resolution.ts
 *   npx dotenv -e .env.local -- tsx scripts/ops/restore-accidental-mia-resolution.ts --dry-run
 */
import { loadEnvConfig } from "@next/env";
import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";

loadEnvConfig(process.cwd());

const SNAPSHOT_CANDIDATES = [
  "C:/Workspace/ccpatio-media-staging/backups/prod-snapshot-2026-11-28T14-03-03-879Z.json",
  path.resolve(
    process.cwd(),
    "../ccpatio-media-staging/backups/prod-snapshot-2026-11-28T14-03-03-879Z.json",
  ),
];

const CUTOVER_ISO = "2026-11-28T14:03:00.000Z";
const DRY_RUN = process.argv.includes("--dry-run");

type SnapshotTables = {
  ecommerce_listings?: Array<Record<string, unknown>>;
  finished_goods_catalog?: Array<Record<string, unknown>>;
  sku_aliases?: Array<Record<string, unknown>>;
  mia_resolution_items?: Array<Record<string, unknown>>;
};

function loadSnapshot(): SnapshotTables {
  for (const p of SNAPSHOT_CANDIDATES) {
    if (fs.existsSync(p)) {
      const raw = JSON.parse(fs.readFileSync(p, "utf8")) as {
        tables?: SnapshotTables;
      };
      return raw.tables ?? {};
    }
  }
  console.warn("WARN: prod-snapshot not found — restore will reopen without listing diffs");
  return {};
}

async function main(): Promise<void> {
  const url = process.env.POSTGRES_URL;
  if (!url) throw new Error("POSTGRES_URL is not set");
  const sql = postgres(url, { prepare: false, max: 1 });
  const snapshot = loadSnapshot();

  try {
    const resolved = await sql<
      Array<{
        id: string;
        status: string;
        sku_a: string | null;
        sku_b: string | null;
        title: string;
        conflict_type: string;
        resolved_choice: string | null;
        resolved_by: string | null;
        resolved_at: Date | null;
        option_a: Record<string, unknown>;
        option_b: Record<string, unknown>;
        created_at: Date;
        updated_at: Date;
      }>
    >`
      select *
      from mia_resolution_items
      where status != 'open'
        and coalesce(resolved_at, updated_at) >= ${CUTOVER_ISO}::timestamptz
      order by coalesce(resolved_at, updated_at) desc
    `;

    if (resolved.length === 0) {
      const openCount = await sql`select count(*)::int as n from mia_resolution_items where status = 'open'`;
      console.log(
        JSON.stringify(
          {
            ok: true,
            already_open: true,
            open_count: openCount[0]?.n ?? 0,
            message: "No post-cutover resolved Mia items to restore",
          },
          null,
          2,
        ),
      );
      return;
    }

    const item = resolved[0]!;
    const sku = item.sku_a ?? item.sku_b ?? "UNKNOWN";
    const title = item.title;

    // Compare listing prices for SKUs in options vs snapshot (when present).
    const optionSkus = [
      String((item.option_a as { sku?: string })?.sku ?? item.sku_a ?? ""),
      String((item.option_b as { sku?: string })?.sku ?? item.sku_b ?? ""),
    ].filter(Boolean);

    const snapListings = (snapshot.ecommerce_listings ?? []).filter((row) => {
      const g = String(row.global_sku ?? "");
      const w = String(row.woo_sku ?? "");
      return optionSkus.includes(g) || optionSkus.includes(w);
    });

    const liveListings = await sql`
      select id, global_sku, woo_sku, aluminum_msrp, steel_msrp, storefront_display_title, product_name
      from ecommerce_listings
      where global_sku = any(${optionSkus})
         or woo_sku = any(${optionSkus})
    `;

    // Reverse any mia_resolution:* aliases created for this item id.
    const aliasPattern = `%mia_resolution:%${item.id}%`;
    const miaAliases = await sql`
      select alias_sku, canonical_sku, reason
      from sku_aliases
      where reason like ${aliasPattern}
    `;

    const beforeState = {
      mia_resolution_item: item,
      listings: liveListings,
      snapshot_listings: snapListings,
      aliases_to_remove: miaAliases,
    };

    if (!DRY_RUN) {
      // Restore listing aluminum_msrp from snapshot when snapshot has matching rows
      // keyed by product_name or woo_sku (global_sku may be shared across siblings).
      for (const snap of snapListings) {
        const productName = String(snap.product_name ?? "");
        const wooSku = snap.woo_sku != null ? String(snap.woo_sku) : null;
        const aluminum = snap.aluminum_msrp;
        if (aluminum == null) continue;
        if (productName) {
          await sql`
            update ecommerce_listings
            set aluminum_msrp = ${String(aluminum)},
                updated_at = now()
            where product_name = ${productName}
              and aluminum_msrp is distinct from ${String(aluminum)}
          `;
        } else if (wooSku) {
          await sql`
            update ecommerce_listings
            set aluminum_msrp = ${String(aluminum)},
                updated_at = now()
            where woo_sku = ${wooSku}
              and aluminum_msrp is distinct from ${String(aluminum)}
          `;
        }
      }

      for (const alias of miaAliases) {
        await sql`
          delete from sku_aliases
          where alias_sku = ${alias.alias_sku}
            and canonical_sku = ${alias.canonical_sku}
            and reason = ${alias.reason}
        `;
      }

      await sql`
        update mia_resolution_items
        set status = 'open',
            resolved_choice = null,
            resolved_by = null,
            resolved_at = null,
            before_snapshot = '{}'::jsonb,
            updated_at = now()
        where id = ${item.id}
      `;

      const summary = `Restored accidentally clicked resolution card (${sku} — ${title}) back to Open`;
      await sql`
        insert into portal_audit_log (
          actor_email, actor_label, action_type, entity_type, entity_id, entity_sku,
          summary, before_state, after_state, undoable
        ) values (
          'system@ccpatio.com',
          'System',
          'mia_resolution_reopened',
          'resolution',
          ${item.id},
          ${sku},
          ${summary},
          ${sql.json(beforeState as never)},
          ${sql.json({ status: "open", restored_from: item.status } as never)},
          false
        )
      `;
    }

    const openAfter = await sql`select count(*)::int as n from mia_resolution_items where status = 'open'`;

    console.log(
      JSON.stringify(
        {
          ok: true,
          dry_run: DRY_RUN,
          restored_sku: sku,
          restored_title: title,
          restored_id: item.id,
          previous_choice: item.resolved_choice,
          aliases_removed: miaAliases.length,
          snapshot_listings_checked: snapListings.length,
          open_count: openAfter[0]?.n ?? null,
          summary: `Restored accidentally clicked resolution card (${sku} — ${title}) back to Open`,
        },
        null,
        2,
      ),
    );
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
