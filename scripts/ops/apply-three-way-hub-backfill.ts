/**
 * Atomic, Backed-Up 3-Way Hub Catalog Applier
 *
 * Strictly enforces:
 * - Defaults to `--dry-run` (requires `--apply` to mutate Postgres)
 * - HARD PRICE-IMMUTABILITY GUARD: throws `PriceMutationForbiddenError` if ANY
 *   price/cost field appears anywhere in the decisions JSON or patch set
 * - Server-side `LOCKED FOR E-COM` gate enforcement via `evaluateEcomReadinessLock()`
 * - Honors `operator_locked_fields` unless `--force-locked` is explicitly passed
 * - Full pre-change Postgres JSON backup to `tmp/three-way-harvest/backups/` before `--apply`
 * - Single-transaction execution + reversible `portal_audit_log` batch (`batch_id`)
 * - Optional `--push-woo` (surgical Woo Staging push preserving `_wapf_fieldgroup` + Website Categories,
 *   syncing `_ccpatio_subheader_text` and clean `#4` variable parent titles)
 * - Emits ZERO Inngest events
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/apply-three-way-hub-backfill.ts --decisions tmp/three-way-harvest/approved-hub-decisions.json
 *   npx dotenv -e .env.local -- tsx scripts/ops/apply-three-way-hub-backfill.ts --decisions tmp/three-way-harvest/approved-hub-decisions.json --apply
 *   npx dotenv -e .env.local -- tsx scripts/ops/apply-three-way-hub-backfill.ts --decisions tmp/three-way-harvest/approved-hub-decisions.json --apply --push-woo
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import postgres from "postgres";
import { createDefaultWooProvisionFetch } from "@/server/ecommerce/woo-store-provisioner";
import { hydrateWooConnectionFromDb } from "@/server/woocommerce/woo-credentials-store";
import { cleanVariableParentTitle } from "@/server/woocommerce/woo-catalog-sync";
import {
  assertNoPriceFieldsInDecision,
  evaluateEcomReadinessLock,
  FORBIDDEN_PRICE_FIELD_NAMES,
  generateCleanFamilyTitle,
  PriceMutationForbiddenError,
  scrubPolicyCopy,
} from "./lib/three-way-scrubber";

export const ALLOWED_LISTING_UPDATE_FIELDS = new Set<string>([
  "storefront_display_title",
  "subheader_text",
  "marketing_description",
  "construction_details",
  "gallery_image_urls",
  "slug",
  "seo_title",
  "seo_description",
  "product_url",
  "collection_label",
  "drawing_section",
  "launch_phase",
]);

export const ALLOWED_FG_UPDATE_FIELDS = new Set<string>([
  "image_url",
  "description",
  "slug",
  "seo_title",
  "seo_description",
  "warranty_term_months",
  "warranty_covers",
]);

export type FieldUpdateDecision = {
  globalSku: string;
  table: "ecommerce_listings" | "finished_goods_catalog";
  field: string;
  value: unknown;
  source?: string;
};

export type StageListingDecision = {
  globalSku: string;
  productName: string;
  storefrontDisplayTitle?: string | null;
  collectionLabel?: string | null;
  drawingSection?: string | null;
  launchPhase?: "phase_1" | "later";
  syncToWoo?: boolean;
};

export type SyncGateDecision = {
  globalSku: string;
  syncToWoo: boolean;
  launchPhase?: "phase_1" | "later";
};

export type ApprovedDecisionsArtifact = {
  schemaVersion?: string;
  generatedAt?: string;
  pricingPolicy?: string;
  fieldUpdates?: FieldUpdateDecision[];
  stageListings?: StageListingDecision[];
  syncGateChanges?: SyncGateDecision[];
};

export type ValidationResult = {
  ok: true;
  fieldUpdates: FieldUpdateDecision[];
  stageListings: StageListingDecision[];
  syncGateChanges: SyncGateDecision[];
};

/**
 * Pure validator enforced before ANY dry-run or apply.
 * Throws `PriceMutationForbiddenError` on ANY price/cost column or disallowed field.
 */
export function validateDecisionsArtifact(raw: unknown): ValidationResult {
  if (!raw || typeof raw !== "object") {
    throw new Error("Invalid decisions JSON: expected an object.");
  }
  // 1. Recursive check across entire artifact for any price/cost key
  assertNoPriceFieldsInDecision(raw);

  const art = raw as ApprovedDecisionsArtifact;
  const fieldUpdates = Array.isArray(art.fieldUpdates) ? art.fieldUpdates : [];
  const stageListings = Array.isArray(art.stageListings) ? art.stageListings : [];
  const syncGateChanges = Array.isArray(art.syncGateChanges) ? art.syncGateChanges : [];

  // 2. Check every fieldUpdate against explicit non-price allowlist
  for (const upd of fieldUpdates) {
    const field = String(upd?.field ?? "").trim();
    if (FORBIDDEN_PRICE_FIELD_NAMES.has(field)) {
      throw new PriceMutationForbiddenError([field]);
    }
    if (upd.table === "ecommerce_listings") {
      if (!ALLOWED_LISTING_UPDATE_FIELDS.has(field)) {
        throw new Error(`Disallowed ecommerce_listings field in decision: "${field}"`);
      }
    } else if (upd.table === "finished_goods_catalog") {
      if (!ALLOWED_FG_UPDATE_FIELDS.has(field)) {
        throw new Error(`Disallowed finished_goods_catalog field in decision: "${field}"`);
      }
    } else {
      throw new Error(`Disallowed target table in decision: "${String(upd.table)}"`);
    }
  }

  return {
    ok: true,
    fieldUpdates,
    stageListings,
    syncGateChanges,
  };
}

/**
 * Server-side `LOCKED FOR E-COM` guard for any attempt to flip `sync_to_woo` to `true`.
 */
export function assertSyncToWooAllowed(input: {
  globalSku: string;
  desiredSyncToWoo: boolean;
  katanaVariantId: number | null;
  shipProfile: {
    lengthIn: string | number | null;
    widthIn: string | number | null;
    heightIn: string | number | null;
    weightLb: string | number | null;
  } | null;
  aluminumMsrp: string | number | null;
  fgMsrp: string | number | null;
  fgCost: string | number | null;
  baseCost: string | number | null;
  wholesaleCost: string | number | null;
  currentlySyncedToWoo: boolean;
}): { allowed: boolean; failingGates: string[] } {
  if (!input.desiredSyncToWoo) {
    return { allowed: true, failingGates: [] };
  }
  const readiness = evaluateEcomReadinessLock(input);
  return {
    allowed: !readiness.locked,
    failingGates: readiness.failingGates,
  };
}

function parseArgValue(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  if (idx === -1) return null;
  return process.argv[idx + 1] ?? null;
}

async function main() {
  const decisionsPath =
    parseArgValue("--decisions") ??
    path.resolve(process.cwd(), "tmp/three-way-harvest/approved-hub-decisions.json");
  const isApply = process.argv.includes("--apply");
  const isPushWoo = process.argv.includes("--push-woo");
  const forceLocked = process.argv.includes("--force-locked");

  if (!fs.existsSync(decisionsPath)) {
    throw new Error(`Decisions file not found: ${decisionsPath}`);
  }
  const raw = JSON.parse(fs.readFileSync(decisionsPath, "utf8"));
  const validated = validateDecisionsArtifact(raw);

  const pgUrl = process.env.POSTGRES_URL?.trim();
  if (!pgUrl) {
    throw new Error("Missing process.env.POSTGRES_URL.");
  }

  const sql = postgres(pgUrl, { max: 4, idle_timeout: 20 });

  const affectedSkus = [
    ...new Set([
      ...validated.fieldUpdates.map((u) => u.globalSku.toUpperCase()),
      ...validated.stageListings.map((s) => s.globalSku.toUpperCase()),
      ...validated.syncGateChanges.map((g) => g.globalSku.toUpperCase()),
    ]),
  ];

  if (affectedSkus.length === 0) {
    console.log("[applier] Zero decisions in file — nothing to do.");
    await sql.end();
    return;
  }

  // Load current state for backup, operator lock checks, and E-Com Readiness Lock
  const [skuRows, fgRows, listingRows, shipRows, tpRows] = await Promise.all([
    sql`SELECT * FROM sku_mappings WHERE global_sku = ANY(${affectedSkus})`,
    sql`SELECT * FROM finished_goods_catalog WHERE global_sku = ANY(${affectedSkus})`,
    sql`SELECT * FROM ecommerce_listings WHERE archived_at IS NULL AND global_sku = ANY(${affectedSkus})`,
    sql`SELECT * FROM catalog_ship_profiles WHERE global_sku = ANY(${affectedSkus})`,
    sql`SELECT * FROM third_party_sources WHERE global_sku = ANY(${affectedSkus})`,
  ]);

  const skuMap = new Map(skuRows.map((r) => [String(r.global_sku).toUpperCase(), r]));
  const fgMap = new Map(fgRows.map((r) => [String(r.global_sku).toUpperCase(), r]));
  const listingMap = new Map(listingRows.map((r) => [String(r.global_sku).toUpperCase(), r]));
  const shipMap = new Map(shipRows.map((r) => [String(r.global_sku).toUpperCase(), r]));
  const tpMap = new Map(tpRows.map((r) => [String(r.global_sku).toUpperCase(), r]));

  // Plan & enforce server-side LOCKED FOR E-COM and operator_locked_fields
  const skippedLocked: Array<{ sku: string; field: string; reason: string }> = [];
  const rejectedSyncGates: Array<{ sku: string; failingGates: string[] }> = [];
  const plannedFieldUpdates: FieldUpdateDecision[] = [];
  const plannedStages: StageListingDecision[] = [];
  const plannedSyncChanges: SyncGateDecision[] = [];

  for (const upd of validated.fieldUpdates) {
    const sku = upd.globalSku.toUpperCase();
    const row = upd.table === "ecommerce_listings" ? listingMap.get(sku) : fgMap.get(sku);
    const lockedList: string[] = Array.isArray(row?.operator_locked_fields)
      ? (row!.operator_locked_fields as string[])
      : [];
    if (!forceLocked && lockedList.includes(upd.field)) {
      skippedLocked.push({ sku, field: upd.field, reason: "operator_locked_fields" });
      continue;
    }
    // Re-scrub text values defensively
    let cleanVal = upd.value;
    if (upd.field === "storefront_display_title" && typeof cleanVal === "string") {
      cleanVal = generateCleanFamilyTitle(cleanVal).cleanTitle;
    } else if (
      (upd.field === "marketing_description" ||
        upd.field === "construction_details" ||
        upd.field === "seo_title" ||
        upd.field === "seo_description") &&
      typeof cleanVal === "string"
    ) {
      cleanVal = scrubPolicyCopy(cleanVal).cleaned;
    }
    plannedFieldUpdates.push({ ...upd, globalSku: sku, value: cleanVal });
  }

  for (const st of validated.stageListings) {
    const sku = st.globalSku.toUpperCase();
    if (!skuMap.has(sku) || listingMap.has(sku)) continue;
    // Newly staged Katana products ALWAYS default to sync_to_woo=false & launch_phase='later'
    const desiredSync = Boolean(st.syncToWoo);
    if (desiredSync) {
      const sm = skuMap.get(sku)!;
      const fg = fgMap.get(sku);
      const sp = shipMap.get(sku);
      const tp = tpMap.get(sku);
      const gate = assertSyncToWooAllowed({
        globalSku: sku,
        desiredSyncToWoo: true,
        katanaVariantId: sm.katana_variant_id != null ? Number(sm.katana_variant_id) : null,
        shipProfile: sp
          ? { lengthIn: sp.length_in, widthIn: sp.width_in, heightIn: sp.height_in, weightLb: sp.weight_lb }
          : null,
        aluminumMsrp: null,
        fgMsrp: fg?.msrp ?? null,
        fgCost: fg?.cost ?? null,
        baseCost: sm.base_cost ?? null,
        wholesaleCost: tp?.wholesale_cost ?? null,
        currentlySyncedToWoo: Boolean(sm.sync_to_woo),
      });
      if (!gate.allowed) {
        rejectedSyncGates.push({ sku, failingGates: gate.failingGates });
        plannedStages.push({ ...st, globalSku: sku, launchPhase: "later", syncToWoo: false });
        continue;
      }
    }
    plannedStages.push({
      ...st,
      globalSku: sku,
      launchPhase: st.launchPhase ?? "later",
      syncToWoo: desiredSync,
    });
  }

  for (const sg of validated.syncGateChanges) {
    const sku = sg.globalSku.toUpperCase();
    const sm = skuMap.get(sku);
    if (!sm) continue;
    const fg = fgMap.get(sku);
    const el = listingMap.get(sku);
    const sp = shipMap.get(sku);
    const tp = tpMap.get(sku);

    const gate = assertSyncToWooAllowed({
      globalSku: sku,
      desiredSyncToWoo: sg.syncToWoo,
      katanaVariantId: sm.katana_variant_id != null ? Number(sm.katana_variant_id) : null,
      shipProfile: sp
        ? { lengthIn: sp.length_in, widthIn: sp.width_in, heightIn: sp.height_in, weightLb: sp.weight_lb }
        : null,
      aluminumMsrp: el?.aluminum_msrp ?? null,
      fgMsrp: fg?.msrp ?? null,
      fgCost: fg?.cost ?? null,
      baseCost: sm.base_cost ?? null,
      wholesaleCost: tp?.wholesale_cost ?? null,
      currentlySyncedToWoo: Boolean(sm.sync_to_woo),
    });

    if (!gate.allowed) {
      rejectedSyncGates.push({ sku, failingGates: gate.failingGates });
      continue;
    }
    plannedSyncChanges.push({ ...sg, globalSku: sku });
  }

  console.log(`[applier] Mode: ${isApply ? "APPLY (LIVE POSTGRES TRANSACTION)" : "DRY-RUN (READ-ONLY PREVIEW)"}`);
  console.log(`  - Planned field updates: ${plannedFieldUpdates.length}`);
  console.log(`  - Planned newly staged ecommerce_listings (launch_phase='later'): ${plannedStages.length}`);
  console.log(`  - Planned sync_to_woo changes: ${plannedSyncChanges.length}`);
  console.log(`  - Skipped operator_locked_fields: ${skippedLocked.length}`);
  console.log(`  - Rejected by LOCKED FOR E-COM gate: ${rejectedSyncGates.length}`);
  console.log(`  - Inngest events emitted: 0`);

  if (rejectedSyncGates.length > 0) {
    console.warn("[applier] Rejected LOCKED FOR E-COM SKUs:");
    for (const r of rejectedSyncGates) {
      console.warn(`  - ${r.sku}: ${r.failingGates.join(" | ")}`);
    }
  }

  if (!isApply) {
    console.log("[applier] Dry-run complete. Re-run with --apply to commit atomically.");
    await sql.end();
    return;
  }

  // Full pre-change Postgres JSON backup BEFORE mutating anything
  const backupDir = path.resolve(process.cwd(), "tmp/three-way-harvest/backups");
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = path.join(backupDir, `pre-apply-${stamp}.json`);
  fs.writeFileSync(
    backupPath,
    JSON.stringify(
      {
        backedUpAt: new Date().toISOString(),
        affectedSkus,
        sku_mappings: skuRows,
        finished_goods_catalog: fgRows,
        ecommerce_listings: listingRows,
      },
      null,
      2,
    ),
  );
  console.log(`[applier] Pre-change backup written: ${backupPath}`);

  const batchId = crypto.randomUUID();
  const maxOrderRow = await sql`SELECT COALESCE(MAX(sheet_order), 0)::int AS m FROM ecommerce_listings`;
  let nextSheetOrder = Number(maxOrderRow[0]?.m ?? 0) + 1;

  // Single atomic transaction
  await sql.begin(async (tx) => {
    const q = tx as unknown as postgres.Sql;

    // 1. Apply field updates (ZERO price columns possible — verified by allowlist)
    for (const upd of plannedFieldUpdates) {
      if (upd.table === "ecommerce_listings") {
        const before = listingMap.get(upd.globalSku);
        if (!before) continue;
        const val = (
          upd.field === "gallery_image_urls" ? JSON.stringify(upd.value) : upd.value
        ) as postgres.ParameterOrJSON<never>;
        await q.unsafe(
          `UPDATE ecommerce_listings SET "${upd.field}" = $1, version = version + 1, updated_at = NOW() WHERE id = $2`,
          [val, String(before.id)],
        );
        const beforeJson = JSON.stringify({ [upd.field]: before[upd.field] ?? null });
        const afterJson = JSON.stringify({ [upd.field]: upd.value ?? null });
        await q`
          INSERT INTO portal_audit_log (
            actor_email, actor_label, action_type, entity_type, entity_id, entity_sku,
            summary, before_state, after_state, undoable, batch_id
          ) VALUES (
            'ops-applier@ccpatio.com', '3-Way Catalog Applier', 'three_way_backfill',
            'ecommerce_listing', ${String(before.id)}, ${upd.globalSku},
            ${`Backfill ecommerce_listings.${upd.field} (${upd.source ?? "approved"})`},
            ${beforeJson}::jsonb,
            ${afterJson}::jsonb,
            true, ${batchId}
          )
        `;
      } else {
        const before = fgMap.get(upd.globalSku);
        if (!before) continue;
        await q.unsafe(
          `UPDATE finished_goods_catalog SET "${upd.field}" = $1, updated_at = NOW() WHERE global_sku = $2`,
          [upd.value as postgres.ParameterOrJSON<never>, upd.globalSku],
        );
        const beforeJson = JSON.stringify({ [upd.field]: before[upd.field] ?? null });
        const afterJson = JSON.stringify({ [upd.field]: upd.value ?? null });
        await q`
          INSERT INTO portal_audit_log (
            actor_email, actor_label, action_type, entity_type, entity_id, entity_sku,
            summary, before_state, after_state, undoable, batch_id
          ) VALUES (
            'ops-applier@ccpatio.com', '3-Way Catalog Applier', 'three_way_backfill',
            'finished_goods_catalog', ${upd.globalSku}, ${upd.globalSku},
            ${`Backfill finished_goods_catalog.${upd.field} (${upd.source ?? "approved"})`},
            ${beforeJson}::jsonb,
            ${afterJson}::jsonb,
            true, ${batchId}
          )
        `;
      }
    }

    // 2. Stage newly approved Katana products into ecommerce_listings (launch_phase='later', sync_to_woo=false default)
    for (const st of plannedStages) {
      const cleanTitle = generateCleanFamilyTitle(
        st.storefrontDisplayTitle || st.productName,
      ).cleanTitle;
      const inserted = await q`
        INSERT INTO ecommerce_listings (
          global_sku, product_name, storefront_display_title,
          drawing_section, collection_label, launch_phase, sheet_order
        ) VALUES (
          ${st.globalSku}, ${st.productName}, ${cleanTitle || null},
          ${st.drawingSection || "Outdoor Furniture"},
          ${st.collectionLabel || "CC Patio"},
          ${st.launchPhase ?? "later"},
          ${nextSheetOrder++}
        )
        ON CONFLICT (product_name) DO NOTHING
        RETURNING id
      `;
      if (inserted.length > 0) {
        await q`
          INSERT INTO portal_audit_log (
            actor_email, actor_label, action_type, entity_type, entity_id, entity_sku,
            summary, before_state, after_state, undoable, batch_id
          ) VALUES (
            'ops-applier@ccpatio.com', '3-Way Catalog Applier', 'three_way_stage_listing',
            'ecommerce_listing', ${String(inserted[0]!.id)}, ${st.globalSku},
            ${`Staged Katana SKU ${st.globalSku} into Hub ecommerce_listings (launch_phase=${st.launchPhase ?? "later"}, sync_to_woo=${Boolean(st.syncToWoo)})`},
            ${q.json({ existed: false })},
            ${q.json({ id: inserted[0]!.id, launch_phase: st.launchPhase ?? "later" })},
            true, ${batchId}
          )
        `;
      }
    }

    // 3. Apply verified sync_to_woo changes
    for (const sg of plannedSyncChanges) {
      const beforeSm = skuMap.get(sg.globalSku);
      await q`
        UPDATE sku_mappings
        SET sync_to_woo = ${sg.syncToWoo}, version = version + 1, updated_at = NOW()
        WHERE global_sku = ${sg.globalSku}
      `;
      if (sg.launchPhase && listingMap.has(sg.globalSku)) {
        await q`
          UPDATE ecommerce_listings
          SET launch_phase = ${sg.launchPhase}, version = version + 1, updated_at = NOW()
          WHERE archived_at IS NULL AND global_sku = ${sg.globalSku}
        `;
      }
      await q`
        INSERT INTO portal_audit_log (
          actor_email, actor_label, action_type, entity_type, entity_id, entity_sku,
          summary, before_state, after_state, undoable, batch_id
        ) VALUES (
          'ops-applier@ccpatio.com', '3-Way Catalog Applier', 'three_way_sync_gate',
          'sku_mappings', ${sg.globalSku}, ${sg.globalSku},
          ${`Updated sync_to_woo=${sg.syncToWoo} for ${sg.globalSku}`},
          ${q.json({ sync_to_woo: Boolean(beforeSm?.sync_to_woo) })},
          ${q.json({ sync_to_woo: sg.syncToWoo, launch_phase: sg.launchPhase ?? null })},
          true, ${batchId}
        )
      `;
    }
  });

  console.log(`[applier] Committed atomically! Reversible portal_audit_log batch_id = ${batchId}`);

  // 4. Optional surgical Woo Staging push (--push-woo ONLY)
  if (isPushWoo) {
    console.log("[applier] --push-woo enabled: surgically updating Woo Staging (preserving _wapf_fieldgroup & Website Categories)...");
    await hydrateWooConnectionFromDb({ force: true });
    const wooFetch = await createDefaultWooProvisionFetch();
    const updatedSkus = [...new Set(plannedFieldUpdates.map((u) => u.globalSku))];

    const refreshed = await sql`
      SELECT
        el.global_sku, el.storefront_display_title, el.subheader_text,
        el.marketing_description, el.construction_details,
        el.seo_title, el.seo_description,
        fg.warranty_term_months, fg.warranty_covers,
        sm.woo_product_id
      FROM ecommerce_listings el
      INNER JOIN sku_mappings sm ON sm.global_sku = el.global_sku
      LEFT JOIN finished_goods_catalog fg ON fg.global_sku = el.global_sku
      WHERE el.archived_at IS NULL
        AND el.global_sku = ANY(${updatedSkus})
        AND sm.woo_product_id IS NOT NULL
    `;

    let pushed = 0;
    for (const row of refreshed) {
      const wooId = Number(row.woo_product_id);
      if (!Number.isFinite(wooId) || wooId <= 0) continue;
      // Surgical payload: omits categories & _wapf_fieldgroup so Website Categories and WAPF stay 100% protected!
      const metaData: Array<{ key: string; value: string }> = [
        {
          key: "_ccpatio_subheader_text",
          value: typeof row.subheader_text === "string" ? row.subheader_text.trim() : "",
        },
      ];
      const materialsCare =
        typeof row.construction_details === "string"
          ? row.construction_details.trim()
          : "";
      if (materialsCare) {
        metaData.push({ key: "_ccpatio_materials_care", value: materialsCare });
      }
      const warrantyMonths =
        row.warranty_term_months != null ? Number(row.warranty_term_months) : null;
      const warrantyCovers =
        typeof row.warranty_covers === "string" ? row.warranty_covers.trim() : "";
      if (warrantyCovers || (warrantyMonths != null && warrantyMonths > 0)) {
        const years =
          warrantyMonths && warrantyMonths % 12 === 0
            ? `${warrantyMonths / 12}-Year`
            : warrantyMonths
              ? `${warrantyMonths}-Month`
              : "";
        const warrantyText =
          warrantyCovers ||
          (years ? `${years} Warranty` : "");
        if (warrantyText) {
          metaData.push({ key: "_ccpatio_warranty", value: warrantyText });
        }
      }
      const seoTitle =
        typeof row.seo_title === "string" ? row.seo_title.trim() : "";
      if (seoTitle) {
        metaData.push({ key: "_yoast_wpseo_title", value: seoTitle });
        metaData.push({ key: "rank_math_title", value: seoTitle });
        metaData.push({ key: "_ccpatio_seo_title", value: seoTitle });
      }
      const seoDesc =
        typeof row.seo_description === "string" ? row.seo_description.trim() : "";
      if (seoDesc) {
        metaData.push({ key: "_yoast_wpseo_metadesc", value: seoDesc });
        metaData.push({ key: "rank_math_description", value: seoDesc });
        metaData.push({ key: "_ccpatio_seo_description", value: seoDesc });
      }
      const body: Record<string, unknown> = {
        meta_data: metaData,
      };
      if (row.storefront_display_title) {
        body.name = cleanVariableParentTitle(String(row.storefront_display_title));
      }
      if (row.marketing_description) {
        body.description = String(row.marketing_description);
      }
      // R3 P2-4: Clear legacy buy-box blurbs identically across all 3 Woo sync paths when syncing copy.
      if (body.name || body.description || seoDesc || materialsCare) {
        body.short_description = "";
      }
      const res = await wooFetch(`/products/${wooId}`, { method: "PUT", body });
      if (res.ok) pushed += 1;
    }
    console.log(`[applier] Surgical Woo Staging push complete: ${pushed}/${refreshed.length} products updated.`);
  }

  await sql.end();
}

const isDirectRun =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1]?.replace(/\\/g, "/").endsWith("scripts/ops/apply-three-way-hub-backfill.ts");

if (isDirectRun) {
  main().catch((err) => {
    console.error("[applier] Fatal error:", err);
    process.exit(1);
  });
}
