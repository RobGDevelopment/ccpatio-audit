/**
 * READ-ONLY Hub↔Woo discrepancy simulation for PR #4 proof.
 * - WooCommerce: GET only
 * - Postgres: BEGIN READ ONLY (no writes)
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/parent-sync-readonly-discrepancy-sim.ts
 */

import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import postgres from "postgres";
import {
  computeWooHubRowDiffs,
  fetchWooSnapshotForHubSku,
  HUB_WOO_DIFF_COUNT_EXCLUDED_FIELDS,
  isActionableHubWooDiffField,
  loadHubFamilyVariationSides,
  loadHubRowSnapshot,
  parseWooProductRowForDiff,
} from "@/server/ecommerce/woo-row-discrepancy";
import { wooV3Fetch } from "@/server/woocommerce/woo-catalog-sync";

const TARGETS = [
  { label: "Bravada Swivel #27630", sku: "FIN-BRV-SWV-CHA-34X34", wooIdHint: 27630 },
  { label: "Ocean Swivel #30812", sku: "FIN-OCN-SWV-CHA-34X34", wooIdHint: 30812 },
] as const;

type DiffReport = {
  label: string;
  sku: string;
  resolvedSku: string;
  wooProductId: number | null;
  productType: string | null;
  /** Legacy numerator: every field with differs===true (pre true-green engine). */
  legacyDiffCount: number;
  /** New actionable Out of Sync numerator. */
  diffCount: number;
  variationDiffCount: number;
  showVariationDropdown: boolean;
  isChildVariation: boolean;
  parentAnchorSku: string | null;
  legacyDifferingFields: string[];
  remainingActionableFields: Array<{
    field: string;
    label: string;
    hub: string;
    woo: string;
  }>;
  remainingVisibleNonActionable: string[];
};

async function fetchWooById(id: number) {
  const res = await wooV3Fetch<Record<string, unknown>>(`/products/${id}`);
  if (!res.data || typeof res.data !== "object") return null;
  const snap = parseWooProductRowForDiff(res.data as Record<string, unknown>);
  if (
    snap.wooProductId &&
    (snap.productType === "variable" || /-PARENT$/i.test(snap.sku))
  ) {
    try {
      const vars = await wooV3Fetch<unknown[]>(
        `/products/${snap.wooProductId}/variations?per_page=100&status=any`,
      );
      const rows = Array.isArray(vars.data) ? vars.data : [];
      snap.variations = rows
        .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
        .map((raw) => {
          const attrs = Array.isArray(raw.attributes) ? raw.attributes : [];
          let sizeLabel: string | null = null;
          for (const a of attrs) {
            if (!a || typeof a !== "object") continue;
            const row = a as { name?: unknown; option?: unknown };
            const name = String(row.name ?? "").toLowerCase();
            if (/size|dimension|width|depth|diameter/.test(name) && typeof row.option === "string") {
              sizeLabel = row.option.trim();
              break;
            }
          }
          return {
            id:
              typeof raw.id === "number"
                ? raw.id
                : Number.isFinite(Number(raw.id))
                  ? Number(raw.id)
                  : null,
            sku: String(raw.sku ?? "").trim().toUpperCase(),
            sizeLabel,
            regularPrice:
              raw.regular_price != null && String(raw.regular_price).trim()
                ? Number(String(raw.regular_price).replace(/[^0-9.-]+/g, ""))
                : null,
          };
        });
    } catch {
      snap.variations = [];
    }
  }
  return snap;
}

async function resolveHubSku(target: (typeof TARGETS)[number]): Promise<string> {
  const direct = await loadHubRowSnapshot(target.sku);
  if (direct) return target.sku;
  // Fall back: Woo GET by id → SKU → Hub
  const woo = await fetchWooById(target.wooIdHint);
  const wooSku = (woo?.sku || "").replace(/-PARENT$/i, "").trim().toUpperCase();
  if (wooSku) {
    const byWoo = await loadHubRowSnapshot(wooSku);
    if (byWoo) return byWoo.globalSku;
    if (woo?.variations?.length) {
      for (const v of woo.variations) {
        const vSku = (v.sku || "").trim().toUpperCase();
        if (!vSku) continue;
        const hit = await loadHubRowSnapshot(vSku);
        if (hit) return hit.globalSku;
      }
    }
  }
  throw new Error(
    `Hub listing not found for ${target.sku} (woo #${target.wooIdHint})`,
  );
}

async function reportForSku(target: (typeof TARGETS)[number]): Promise<DiffReport> {
  const resolvedSku = await resolveHubSku(target);
  const hub = await loadHubRowSnapshot(resolvedSku);
  if (!hub) {
    throw new Error(`Hub listing not found for ${resolvedSku}`);
  }
  let woo = await fetchWooSnapshotForHubSku(hub.wooSku || hub.globalSku);
  if (!woo || woo.wooProductId !== target.wooIdHint) {
    const byId = await fetchWooById(target.wooIdHint);
    if (byId) woo = byId;
  }
  const hubVariations = await loadHubFamilyVariationSides(hub.globalSku);
  const diff = computeWooHubRowDiffs({
    hub,
    woo,
    hubVariations,
    liveWriteActive: false,
  });
  const legacyDiffering = diff.fields.filter((f) => f.differs);
  const actionable = legacyDiffering.filter((f) =>
    isActionableHubWooDiffField(f.field, {
      defaultChoice: f.defaultChoice,
      wooValue: f.wooValue,
      hubValue: f.hubValue,
    }),
  );
  const nonActionable = legacyDiffering
    .filter(
      (f) =>
        !isActionableHubWooDiffField(f.field, {
          defaultChoice: f.defaultChoice,
          wooValue: f.wooValue,
          hubValue: f.hubValue,
        }),
    )
    .map((f) => f.field);

  return {
    label: target.label,
    sku: target.sku,
    resolvedSku,
    wooProductId: woo?.wooProductId ?? null,
    productType: woo?.productType ?? null,
    legacyDiffCount: legacyDiffering.length,
    diffCount: diff.diffCount,
    variationDiffCount: diff.variationDiffCount,
    showVariationDropdown: diff.showVariationDropdown,
    isChildVariation: diff.isChildVariation,
    parentAnchorSku: diff.parentAnchorSku,
    legacyDifferingFields: legacyDiffering.map((f) => f.field),
    remainingActionableFields: actionable.map((f) => ({
      field: f.field,
      label: f.label,
      hub: f.hubValue == null ? "—" : String(f.hubValue).slice(0, 160),
      woo: f.wooValue == null ? "—" : String(f.wooValue).slice(0, 160),
    })),
    remainingVisibleNonActionable: nonActionable,
  };
}

async function main() {
  const url = process.env.POSTGRES_URL?.trim();
  if (!url) throw new Error("POSTGRES_URL is not set");

  // Dedicated max:1 client so we can prove a READ ONLY transaction session.
  const sql = postgres(url, {
    max: 1,
    prepare: false,
    connect_timeout: 15,
    idle_timeout: 20,
  });

  try {
    const readOnlyProbe = await sql.begin("read only", async (tx) => {
      const rows = await tx<{ ok: number }[]>`select 1::int as ok`;
      return rows[0]?.ok === 1;
    });
    if (!readOnlyProbe) {
      throw new Error("READ ONLY probe failed");
    }

    const reports: DiffReport[] = [];
    for (const target of TARGETS) {
      // Hub loaders are SELECT-only; Woo path uses wooV3Fetch GET only.
      reports.push(await reportForSku(target));
    }
    console.log(
      JSON.stringify(
        {
          mode: "GET-only Woo + postgres begin('read only') probe",
          readOnlyProbe,
          excludedFromDiffCount: [...HUB_WOO_DIFF_COUNT_EXCLUDED_FIELDS],
          generatedAt: new Date().toISOString(),
          reports,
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
  process.exitCode = 1;
});
