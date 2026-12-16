/**
 * V20-B / V20-D / v1.8.20 sticky assigned_addons outlier planner + gated Hub repair.
 *
 * Default is dry-run (read-only). Writes require BOTH `--apply` (or `--restore`)
 * AND `ADDON_REPAIR_MODE=live`. Never writes Woo / WordPress.
 *
 * `--apply` requires a scope filter: `--only-woo <csv>`, `--only-sku <csv>`,
 * or explicit `--all-families`. Unfiltered `--apply` is refused by default.
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/repair-sticky-assigned-addons-v1820.ts
 *   npx dotenv -e .env.local -- tsx scripts/ops/repair-sticky-assigned-addons-v1820.ts --dry-run
 *   npx dotenv -e .env.local -- tsx scripts/ops/repair-sticky-assigned-addons-v1820.ts --dry-run --only-woo 27660
 *   ADDON_REPAIR_MODE=live npx dotenv -e .env.local -- tsx scripts/ops/repair-sticky-assigned-addons-v1820.ts --apply --only-woo 27660
 *   npx dotenv -e .env.local -- tsx scripts/ops/repair-sticky-assigned-addons-v1820.ts --verify-woo
 *   ADDON_REPAIR_MODE=live npx dotenv -e .env.local -- tsx scripts/ops/repair-sticky-assigned-addons-v1820.ts --restore reports/addon-repair-v1820/<ts>-before.json
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import postgres from "postgres";
import { listingWebsiteFamilyKey } from "../../src/server/ecommerce/launch-phase";
import {
  planStickyAddonRepair,
  type StickyRepairPlan,
} from "../../src/server/ecommerce/sticky-addon-repair-pure";
import { buildWooPullFeedBundle } from "../../src/server/ecommerce/woo-pull-feed";
import {
  WEATHER_PROOF_COVER_ADDON_SKU,
  type AssignedAddonEntry,
} from "../../src/server/ecommerce/storefront-addons";
import { resolveWooRestConfig } from "../../src/server/woocommerce/woo-rest-client";
import {
  parseAddonsJson,
  wooMetaValue,
} from "../../src/server/woocommerce/storefront-drift-policy";

function loadEnvLocal() {
  const p = resolve(process.cwd(), ".env.local");
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!m) continue;
    let val = m[2]!.trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!process.env[m[1]!]) process.env[m[1]!] = val;
  }
}

loadEnvLocal();

const argv = process.argv.slice(2);

function flagValue(name: string): string | undefined {
  const idx = argv.indexOf(name);
  if (idx < 0) return undefined;
  const next = argv[idx + 1];
  if (!next || next.startsWith("--")) return undefined;
  return next;
}

function parseCsvSet(raw: string | undefined): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
  );
}

const APPLY = argv.includes("--apply");
const VERIFY_WOO = argv.includes("--verify-woo");
const ALL_FAMILIES = argv.includes("--all-families");
const FORCE = argv.includes("--force");
const RESTORE_IDX = argv.indexOf("--restore");
const RESTORE_PATH = RESTORE_IDX >= 0 ? argv[RESTORE_IDX + 1] : undefined;
const ONLY_WOO = parseCsvSet(flagValue("--only-woo"));
const ONLY_SKU = new Set(
  [...parseCsvSet(flagValue("--only-sku"))].map((s) => s.toUpperCase()),
);
const LIVE = String(process.env.ADDON_REPAIR_MODE ?? "").trim().toLowerCase() === "live";
const OUT_DIR = resolve(process.cwd(), "reports/addon-repair-v1820");

type ListingRow = {
  id: string;
  global_sku: string;
  product_name: string | null;
  storefront_display_title: string | null;
  assigned_addons: unknown;
};

type PlanRow = StickyRepairPlan & {
  listingId: string;
  wooPostId: number | null;
};

type BeforeSnapshot = {
  listingId: string;
  globalSku: string;
  assigned_addons: unknown;
  /** Post-apply value used for optimistic restore CAS (unless --force). */
  assigned_addons_after?: unknown;
};

function requireLiveGate(flag: "--apply" | "--restore"): void {
  if (!LIVE) {
    console.warn(
      `[addon-repair] ${flag} refused: set ADDON_REPAIR_MODE=live to unlock Hub writes (double gate).`,
    );
    process.exit(2);
  }
}

function requireApplyScope(): void {
  if (!APPLY) return;
  if (ALL_FAMILIES || ONLY_WOO.size > 0 || ONLY_SKU.size > 0) return;
  console.error(
    "[addon-repair] --apply refused: pass --only-woo <csv>, --only-sku <csv>, or explicit --all-families.",
  );
  process.exit(2);
}

function rowMatchesFilters(row: PlanRow): boolean {
  if (ONLY_WOO.size === 0 && ONLY_SKU.size === 0) return true;
  const wooOk =
    ONLY_WOO.size === 0 ||
    (row.wooPostId != null && ONLY_WOO.has(String(row.wooPostId)));
  const skuOk = ONLY_SKU.size === 0 || ONLY_SKU.has(row.globalSku.toUpperCase());
  if (ONLY_WOO.size > 0 && ONLY_SKU.size > 0) return wooOk && skuOk;
  if (ONLY_WOO.size > 0) return wooOk;
  return skuOk;
}

function tsStamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function formatMissing(missing: AssignedAddonEntry[]): string {
  if (missing.length === 0) return "—";
  return missing
    .map((m) => {
      const price =
        m.priceOverride != null && Number.isFinite(Number(m.priceOverride))
          ? `$${Number(m.priceOverride)}`
          : "—";
      return `${m.addonSku} @ ${price}`;
    })
    .join(", ");
}

function printTable(rows: PlanRow[]): void {
  const header = [
    "SKU".padEnd(28),
    "Woo".padEnd(8),
    "family".padEnd(28),
    "status".padEnd(16),
    "missing",
    "operator-disabled",
    "retired",
  ].join(" | ");
  console.log(header);
  console.log("-".repeat(Math.min(160, header.length + 40)));
  for (const r of rows) {
    console.log(
      [
        r.globalSku.slice(0, 28).padEnd(28),
        String(r.wooPostId ?? "—").padEnd(8),
        r.familyKey.slice(0, 28).padEnd(28),
        r.status.padEnd(16),
        formatMissing(r.missing),
        r.operatorDisabled.join(",") || "—",
        r.retiredDropped.join(",") || "—",
      ].join(" | "),
    );
  }
}

async function fetchWooProductMeta(
  productId: number,
  config: { baseUrl: string; consumerKey: string; consumerSecret: string },
): Promise<Record<string, unknown> | null> {
  const auth =
    "Basic " +
    Buffer.from(`${config.consumerKey}:${config.consumerSecret}`).toString("base64");
  const res = await fetch(
    `${config.baseUrl}/wp-json/wc/v3/products/${productId}?_fields=id,sku,meta_data`,
    {
      method: "GET",
      headers: { Authorization: auth, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`Woo GET /products/${productId} HTTP ${res.status}`);
  }
  return (await res.json()) as Record<string, unknown>;
}

function addonSkuPriceMap(addons: Array<Record<string, unknown>>): Map<string, number | null> {
  const out = new Map<string, number | null>();
  for (const a of addons) {
    const sku = String(a.addonSku ?? a.sku ?? "")
      .trim()
      .toUpperCase();
    if (!sku) continue;
    const raw = a.unitPrice ?? a.priceDelta ?? a.priceOverride ?? a.price ?? null;
    const n = raw == null ? null : Number(raw);
    out.set(sku, n != null && Number.isFinite(n) ? n : null);
  }
  return out;
}

async function verifyWoo(): Promise<void> {
  const bundle = await buildWooPullFeedBundle();
  const config = await resolveWooRestConfig();
  if (!config) {
    console.error("[addon-repair] --verify-woo: Woo REST credentials not configured.");
    process.exit(1);
  }

  const drifts: string[] = [];
  const seenPostIds = new Set<number>();

  for (const family of bundle.families) {
    const postId = Number(family.targetWooPostId ?? 0);
    if (!Number.isInteger(postId) || postId <= 0) continue;
    if (seenPostIds.has(postId)) continue;
    seenPostIds.add(postId);

    const product = await fetchWooProductMeta(postId, config);
    if (!product) {
      drifts.push(`#${postId} missing on Woo`);
      continue;
    }

    const wooAddons = parseAddonsJson(wooMetaValue(product, "_ccpatio_addons_json"));
    const wooMap = addonSkuPriceMap(wooAddons);
    const bundleMap = addonSkuPriceMap(
      (family.storefrontAddons as unknown as Array<Record<string, unknown>>) ?? [],
    );

    if (wooMap.has("ADD-QDR-COR")) {
      drifts.push(`#${postId}: Woo still lists retired ADD-QDR-COR`);
    }

    const wooHasCover = wooMap.has(WEATHER_PROOF_COVER_ADDON_SKU);
    const hubHasCover = bundleMap.has(WEATHER_PROOF_COVER_ADDON_SKU);
    if (wooHasCover && !hubHasCover) {
      drifts.push(
        `#${postId}: ADD-PRO-COV present on Woo but absent from Hub-enabled bundle feed`,
      );
    }

    for (const [sku, hubPrice] of bundleMap) {
      if (!wooMap.has(sku)) {
        drifts.push(`#${postId}: missing ${sku} on Woo (Hub expects ${hubPrice ?? "—"})`);
        continue;
      }
      const wooPrice = wooMap.get(sku) ?? null;
      if (
        hubPrice != null &&
        wooPrice != null &&
        Math.abs(hubPrice - wooPrice) > 0.009
      ) {
        drifts.push(`#${postId}: ${sku} price drift Hub=${hubPrice} Woo=${wooPrice}`);
      }
    }

    if (postId === 27660) {
      const expect: Array<[string, number]> = [
        ["FIN-SQB-MIS-23X23", 95],
        ["FIN-SQB-MIS-17X17", 85],
        ["FIN-LMB-MIS-12X22", 75],
      ];
      for (const [sku, price] of expect) {
        const got = wooMap.get(sku);
        if (got == null || Math.abs(got - price) > 0.009) {
          drifts.push(`#27660: expected ${sku} @ $${price}, got ${got ?? "absent"}`);
        }
      }
    }
  }

  if (drifts.length > 0) {
    console.error(JSON.stringify({ ok: false, drifts }, null, 2));
    process.exit(1);
  }
  console.log(
    JSON.stringify({
      ok: true,
      mode: "verify-woo",
      postsChecked: seenPostIds.size,
      families: bundle.families.length,
      flatSkus: bundle.flatSkus.length,
    }),
  );
}

async function restoreBefore(path: string, sql: postgres.Sql): Promise<void> {
  requireLiveGate("--restore");
  const raw = JSON.parse(readFileSync(resolve(process.cwd(), path), "utf8")) as {
    rows?: BeforeSnapshot[];
  };
  const rows = Array.isArray(raw.rows) ? raw.rows : Array.isArray(raw) ? (raw as BeforeSnapshot[]) : [];
  let restored = 0;
  let skipped = 0;
  let conflicts = 0;
  for (const row of rows) {
    if (!row?.listingId) {
      skipped += 1;
      continue;
    }
    if (FORCE) {
      const result = await sql`
        UPDATE ecommerce_listings
        SET assigned_addons = ${sql.json(row.assigned_addons as never)},
            updated_at = NOW()
        WHERE id = ${row.listingId}
        RETURNING id
      `;
      if (result.length > 0) restored += 1;
      else skipped += 1;
      continue;
    }
    if (row.assigned_addons_after === undefined) {
      console.warn(
        `[addon-repair] --restore CAS skipped ${row.listingId}: missing assigned_addons_after (pass --force to overwrite).`,
      );
      skipped += 1;
      continue;
    }
    const result = await sql`
      UPDATE ecommerce_listings
      SET assigned_addons = ${sql.json(row.assigned_addons as never)},
          updated_at = NOW()
      WHERE id = ${row.listingId}
        AND assigned_addons = ${sql.json(row.assigned_addons_after as never)}
      RETURNING id
    `;
    if (result.length > 0) restored += 1;
    else conflicts += 1;
  }
  console.log(JSON.stringify({ mode: "restore", restored, skipped, conflicts, force: FORCE, path }));
}

async function main(): Promise<void> {
  if (VERIFY_WOO && !APPLY && RESTORE_PATH == null) {
    await verifyWoo();
    return;
  }

  if (!process.env.POSTGRES_URL) {
    console.error("[addon-repair] POSTGRES_URL is required.");
    process.exit(1);
  }

  const sql = postgres(process.env.POSTGRES_URL, { max: 1, prepare: false });

  try {
    if (RESTORE_PATH) {
      await restoreBefore(RESTORE_PATH, sql);
      return;
    }

    if (APPLY) {
      requireLiveGate("--apply");
      requireApplyScope();
    }

    const listings = (await sql`
      SELECT id, global_sku, product_name, storefront_display_title, assigned_addons
      FROM ecommerce_listings
      WHERE archived_at IS NULL
      ORDER BY global_sku
    `) as ListingRow[];

    const bundle = await buildWooPullFeedBundle();
    const skuToWooPostId = new Map<string, number>();
    const scopeSkus = new Set<string>();

    for (const family of bundle.families) {
      const postId = Number(family.targetWooPostId ?? 0);
      for (const v of family.variations) {
        const sku = String(v.globalSku ?? "")
          .trim()
          .toUpperCase();
        if (!sku) continue;
        scopeSkus.add(sku);
        if (Number.isInteger(postId) && postId > 0) skuToWooPostId.set(sku, postId);
      }
    }
    for (const flat of bundle.flatSkus) {
      const sku = String(flat.globalSku ?? "")
        .trim()
        .toUpperCase();
      if (!sku) continue;
      scopeSkus.add(sku);
      const postId = Number(flat.targetWooPostId ?? 0);
      if (Number.isInteger(postId) && postId > 0 && !skuToWooPostId.has(sku)) {
        skuToWooPostId.set(sku, postId);
      }
    }

    const planRows: PlanRow[] = [];
    for (const row of listings) {
      const sku = String(row.global_sku ?? "")
        .trim()
        .toUpperCase();
      if (!scopeSkus.has(sku)) continue;
      const familyKey = listingWebsiteFamilyKey({
        globalSku: row.global_sku,
        productName: row.product_name,
        storefrontDisplayTitle: row.storefront_display_title,
      });
      const plan = planStickyAddonRepair({
        globalSku: row.global_sku,
        familyKey,
        assignedAddons: row.assigned_addons,
      });
      planRows.push({
        ...plan,
        listingId: row.id,
        wooPostId: skuToWooPostId.get(sku) ?? null,
      });
    }

    const scopedRows = planRows.filter(rowMatchesFilters);

    mkdirSync(OUT_DIR, { recursive: true });
    const stamp = tsStamp();
    const planPath = resolve(OUT_DIR, `${stamp}-plan.json`);
    const beforePath = resolve(OUT_DIR, `${stamp}-before.json`);

    const repairRows = scopedRows.filter((r) => r.status === "repair");
    const beforeSnap: BeforeSnapshot[] = repairRows.map((r) => {
      const listing = listings.find((l) => l.id === r.listingId)!;
      return {
        listingId: r.listingId,
        globalSku: r.globalSku,
        assigned_addons: listing.assigned_addons,
        assigned_addons_after: r.after ?? undefined,
      };
    });

    writeFileSync(
      planPath,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          mode: APPLY ? "apply" : "dry-run",
          filters: {
            onlyWoo: [...ONLY_WOO],
            onlySku: [...ONLY_SKU],
            allFamilies: ALL_FAMILIES,
          },
          scopeSkuCount: scopeSkus.size,
          planned: scopedRows.length,
          plannedUnfiltered: planRows.length,
          byStatus: scopedRows.reduce(
            (acc, r) => {
              acc[r.status] = (acc[r.status] ?? 0) + 1;
              return acc;
            },
            {} as Record<string, number>,
          ),
          rows: scopedRows,
        },
        null,
        2,
      ),
    );
    writeFileSync(
      beforePath,
      JSON.stringify({ generatedAt: new Date().toISOString(), rows: beforeSnap }, null, 2),
    );

    printTable(scopedRows);

    let applied = 0;
    let conflicts = 0;
    if (APPLY) {
      for (const r of repairRows) {
        if (!r.after || !r.before) continue;
        const listing = listings.find((l) => l.id === r.listingId)!;
        const result = await sql`
          UPDATE ecommerce_listings
          SET assigned_addons = ${sql.json(r.after as never)},
              updated_at = NOW()
          WHERE id = ${r.listingId}
            AND assigned_addons = ${sql.json(listing.assigned_addons as never)}
          RETURNING id
        `;
        if (result.length > 0) applied += 1;
        else conflicts += 1;
      }
    }

    console.log(
      JSON.stringify({
        mode: APPLY ? "apply" : "dry-run",
        planned: scopedRows.length,
        plannedUnfiltered: planRows.length,
        repair: repairRows.length,
        applied,
        conflicts,
        filters: {
          onlyWoo: [...ONLY_WOO],
          onlySku: [...ONLY_SKU],
          allFamilies: ALL_FAMILIES,
        },
        planPath,
        beforePath,
        liveGate: LIVE,
      }),
    );

    if (VERIFY_WOO) {
      await verifyWoo();
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
