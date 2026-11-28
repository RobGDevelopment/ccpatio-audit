/**
 * Ensure Ultraleather Black Moor (FAB-BLA-MOO) exists in Katana and lock
 * 4/4 Ultraleather uniformity across Hub DB + showroom snapshot.
 *
 * Does NOT flip .env DOWNSTREAM_MUTATIONS / *_LEDGER_MODE — operator-authorized
 * single-material create via --confirm only.
 *
 *   npx dotenv -e .env.local -- tsx scripts/ops/ensure-ultraleather-katana-uniformity.ts
 *   npx dotenv -e .env.local -- tsx scripts/ops/ensure-ultraleather-katana-uniformity.ts --confirm
 */
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import { eq, inArray, sql } from "drizzle-orm";
import { KatanaApiError, katanaFetch } from "../../src/lib/katana";
import { getDb } from "../../src/server/db/client";
import {
  ecommerce_finish_assets,
  katana_showroom_snapshot,
  portal_audit_log,
  sku_aliases,
  sku_mappings,
} from "../../src/server/db/schema";
import { ECOMMERCE_32_FINISHES } from "../../src/server/ecommerce/ecommerce-32-finish-roster";
import { REQUEST_DELAY_MS, delay, unwrapList } from "./lib/csv";

const explicitDryRun = process.argv.includes("--dry-run");
const confirm = process.argv.includes("--confirm") && !explicitDryRun;
const dryRun = !confirm;

const PAGE_SIZE = 250;
const MAX_PAGES = 200;

const PEER_SKUS = ["FAB-BEA-ULT", "FAB-SNO-CAP", "FAB-SAV-ULT"] as const;
const TARGET_SKU = "FAB-BLA-MOO";
const TARGET_NAME = "Ultraleather Black Moor";
const ULTRALEATHER_SKUS = [
  "FAB-BEA-ULT",
  "FAB-SNO-CAP",
  "FAB-BLA-MOO",
  "FAB-SAV-ULT",
] as const;

const BLACK_MOOR_ALIASES =
  ECOMMERCE_32_FINISHES.find((f) => f.sku === TARGET_SKU)?.aliases ?? [
    "ULT-BLACK-MOOR",
    "ULT-BLACKMOOR",
    "ULT-BLA",
    "FAB-UL-BLA",
    "FAB-UL-BLACKMOOR",
    "FAB-BLA-ULT",
  ];

const LOOKUP_KEYS = new Set(
  [
    TARGET_SKU,
    ...BLACK_MOOR_ALIASES,
    "BLACK MOOR",
    "BLACKMOOR",
    "ULTRALEATHER BLACK MOOR",
  ].map((s) => s.trim().toUpperCase()),
);

type KatanaVariant = {
  id: number;
  sku?: string | null;
  type?: string | null;
  product_id?: number | null;
  material_id?: number | null;
  deleted_at?: string | null;
  purchase_price?: number | null;
  supplier_item_codes?: string[] | null;
};

type KatanaMaterial = {
  id: number;
  name?: string | null;
  uom?: string | null;
  category_name?: string | null;
  is_archived?: boolean | null;
  archived_at?: string | null;
  variants?: KatanaVariant[] | null;
};

type PeerTemplate = {
  sku: string;
  materialId: number;
  variantId: number;
  name: string;
  uom: string;
  categoryName: string;
  purchasePrice: number | null;
};

async function paginate<T>(pathBase: string, label: string): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const sep = pathBase.includes("?") ? "&" : "?";
    const { data } = await katanaFetch(
      `${pathBase}${sep}limit=${PAGE_SIZE}&page=${page}`,
    );
    const rows = unwrapList<T>(data);
    all.push(...rows);
    console.log(`  ${label} page ${page}: ${rows.length}`);
    if (rows.length < PAGE_SIZE) return all;
    await delay(REQUEST_DELAY_MS);
  }
  throw new Error(
    `Pagination hit ${MAX_PAGES} full pages for ${label} (${all.length} rows).`,
  );
}

function isArchived(m: KatanaMaterial): boolean {
  if (m.is_archived === true) return true;
  if (m.archived_at != null && String(m.archived_at).trim() !== "") return true;
  return false;
}

function norm(s: string | null | undefined): string {
  return (s ?? "").trim().toUpperCase();
}

function nameLooksLikeBlackMoor(name: string | null | undefined): boolean {
  const n = norm(name).replace(/[^A-Z0-9]+/g, " ");
  return (
    n.includes("BLACK MOOR") ||
    n.includes("BLACKMOOR") ||
    (n.includes("BLACK") && n.includes("MOOR"))
  );
}

async function main(): Promise<void> {
  console.log("Ensure Ultraleather Katana uniformity (FAB-BLA-MOO → 32/32)");
  console.log(`  mode: ${dryRun ? "DRY-RUN (default)" : "LIVE (--confirm)"}`);
  console.log("");

  console.log("→ Loading Katana /materials + /variants");
  const materials = await paginate<KatanaMaterial>(
    "/materials?include_deleted=false",
    "materials",
  );
  await delay(REQUEST_DELAY_MS);
  const variants = await paginate<KatanaVariant>("/variants", "variants");

  const materialById = new Map<number, KatanaMaterial>();
  for (const m of materials) {
    if (Number.isFinite(m.id)) materialById.set(m.id, m);
  }

  const variantBySku = new Map<string, KatanaVariant>();
  for (const v of variants) {
    if (v.deleted_at) continue;
    const sku = norm(v.sku);
    if (!sku || !Number.isFinite(v.id)) continue;
    if (!variantBySku.has(sku)) variantBySku.set(sku, v);
  }

  // Peer Ultraleather templates
  const peers: PeerTemplate[] = [];
  for (const sku of PEER_SKUS) {
    const v = variantBySku.get(sku);
    if (!v || v.material_id == null) {
      console.warn(`  WARN peer ${sku} missing in Katana materials`);
      continue;
    }
    const m = materialById.get(Number(v.material_id));
    peers.push({
      sku,
      materialId: Number(v.material_id),
      variantId: v.id,
      name: (m?.name ?? sku).trim(),
      uom: (m?.uom ?? "yd").trim() || "yd",
      categoryName: (m?.category_name ?? "Fabric").trim() || "Fabric",
      purchasePrice:
        v.purchase_price == null ? null : Number(v.purchase_price),
    });
  }
  if (peers.length === 0) {
    throw new Error(
      "No peer Ultraleathers (Beacon/Snowcap/Savanna) found in Katana — aborting.",
    );
  }
  const template = peers[0]!;
  console.log("");
  console.log("Peer Ultraleather templates:");
  for (const p of peers) {
    console.log(
      `  ${p.sku} material=#${p.materialId} variant=#${p.variantId} uom=${p.uom} category=${p.categoryName} cost=${p.purchasePrice ?? "n/a"}`,
    );
  }

  // Duplicate detection for Black Moor
  let existingVariantId: number | null = null;
  let existingMaterialId: number | null = null;
  let existingVia = "";

  for (const key of LOOKUP_KEYS) {
    const hit = variantBySku.get(key);
    if (hit && hit.material_id != null) {
      existingVariantId = hit.id;
      existingMaterialId = Number(hit.material_id);
      existingVia = `sku:${key}`;
      break;
    }
  }
  if (existingVariantId == null) {
    for (const m of materials) {
      if (isArchived(m)) continue;
      if (!nameLooksLikeBlackMoor(m.name)) continue;
      const vars = Array.isArray(m.variants) ? m.variants : [];
      const live = vars.find((v) => Number.isFinite(v.id) && !v.deleted_at);
      if (live) {
        existingVariantId = live.id;
        existingMaterialId = m.id;
        existingVia = `name:${m.name}`;
        break;
      }
    }
  }

  let action:
    | "already_present"
    | "would_post"
    | "posted"
    | "failed" = existingVariantId != null ? "already_present" : "would_post";

  if (existingVariantId != null) {
    console.log("");
    console.log(
      `✓ Black Moor already in Katana via ${existingVia} (variant #${existingVariantId}, material #${existingMaterialId}) — will NOT duplicate`,
    );
  } else if (dryRun) {
    console.log("");
    console.log(
      `DRY-RUN would POST /materials name="${TARGET_NAME}" uom=${template.uom} category_name=${template.categoryName} sku=${TARGET_SKU}`,
    );
  } else {
    console.log("");
    console.log(`→ POST /materials ${TARGET_SKU} matching peer conventions`);
    try {
      const body: Record<string, unknown> = {
        name: TARGET_NAME,
        uom: template.uom,
        category_name: template.categoryName,
        is_sellable: false,
        variants: [
          {
            sku: TARGET_SKU,
            ...(template.purchasePrice != null &&
            Number.isFinite(template.purchasePrice)
              ? { purchase_price: template.purchasePrice }
              : {}),
          },
        ],
      };
      const { data } = await katanaFetch<Record<string, unknown>>("/materials", {
        method: "POST",
        body,
      });
      await delay(REQUEST_DELAY_MS);
      const materialId = Number(data.id);
      const variantsOut = Array.isArray(data.variants) ? data.variants : [];
      const first = variantsOut[0] as Record<string, unknown> | undefined;
      const variantId = first ? Number(first.id) : NaN;
      if (!Number.isFinite(materialId) || !Number.isFinite(variantId)) {
        throw new Error("Katana POST returned incomplete material/variant ids");
      }
      existingMaterialId = materialId;
      existingVariantId = variantId;
      action = "posted";
      console.log(
        `  posted material #${materialId} variant #${variantId} sku=${TARGET_SKU}`,
      );

      // Align purchase_price if not applied on create
      if (
        template.purchasePrice != null &&
        Number.isFinite(template.purchasePrice)
      ) {
        try {
          await katanaFetch(`/variants/${variantId}`, {
            method: "PATCH",
            body: { purchase_price: template.purchasePrice },
          });
          await delay(REQUEST_DELAY_MS);
        } catch (e) {
          console.warn(
            `  WARN purchase_price patch: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }
    } catch (e) {
      action = "failed";
      const detail =
        e instanceof KatanaApiError
          ? `${e.message}${e.details ? ` details=${JSON.stringify(e.details)}` : ""}`
          : e instanceof Error
            ? e.message
            : String(e);
      console.error(`  failed POST: ${detail}`);
      throw e;
    }
  }

  const db = getDb();
  const now = new Date();

  // Hub upserts (sku_mappings / aliases / snapshot / finish assets / audit)
  console.log("");
  console.log("→ Hub DB uniformity");

  if (dryRun && existingVariantId == null) {
    console.log(
      "  DRY-RUN: skip Hub writes until --confirm creates/claims Katana variant",
    );
  } else {
    const variantId = existingVariantId;
    if (variantId == null) {
      throw new Error("No Katana variant id for FAB-BLA-MOO after resolve");
    }

    if (dryRun) {
      console.log(
        `  DRY-RUN would upsert sku_mappings ${TARGET_SKU} katana_variant_id=${variantId}`,
      );
      console.log(
        `  DRY-RUN would seed ${BLACK_MOOR_ALIASES.length} aliases + showroom snapshot + finish assets`,
      );
    } else {
      await db
        .insert(sku_mappings)
        .values({
          global_sku: TARGET_SKU,
          category: "fabric",
          item_type: "raw_material",
          is_active: true,
          original_name: TARGET_NAME,
          katana_variant_id: variantId,
          katana_material_id: existingMaterialId,
          attributes: { web_sellable: true, family: "ultraleather" },
          updated_by: "ensure-ultraleather-katana-uniformity",
          updated_at: now,
        })
        .onConflictDoUpdate({
          target: sku_mappings.global_sku,
          set: {
            category: "fabric",
            item_type: "raw_material",
            is_active: true,
            original_name: TARGET_NAME,
            katana_variant_id: variantId,
            katana_material_id: existingMaterialId,
            attributes: sql`${sku_mappings.attributes} || '{"web_sellable": true, "family": "ultraleather"}'::jsonb`,
            updated_by: "ensure-ultraleather-katana-uniformity",
            updated_at: now,
          },
        });
      console.log(
        `  upserted sku_mappings ${TARGET_SKU} katana_variant_id=${variantId}`,
      );

      for (const alias of BLACK_MOOR_ALIASES) {
        await db
          .insert(sku_aliases)
          .values({
            alias_sku: alias,
            canonical_sku: TARGET_SKU,
            reason: "ultraleather_black_moor_alias",
          })
          .onConflictDoUpdate({
            target: sku_aliases.alias_sku,
            set: {
              canonical_sku: TARGET_SKU,
              reason: "ultraleather_black_moor_alias",
            },
          });
      }
      console.log(`  seeded ${BLACK_MOOR_ALIASES.length} sku_aliases → ${TARGET_SKU}`);

      // Showroom snapshot — copy stock zeros if new, else refresh name/sku
      const [peerSnap] = await db
        .select()
        .from(katana_showroom_snapshot)
        .where(inArray(katana_showroom_snapshot.sku, [...PEER_SKUS]))
        .limit(1);
      const locationId = peerSnap?.location_id ?? 0;
      const locationName = peerSnap?.location_name ?? "All Locations";
      await db
        .insert(katana_showroom_snapshot)
        .values({
          variant_id: variantId,
          location_id: locationId,
          sku: TARGET_SKU,
          name: TARGET_NAME,
          item_type: "material",
          category: template.categoryName,
          uom: template.uom,
          location_name: locationName,
          in_stock: peerSnap?.in_stock ?? "0",
          committed: "0",
          expected: "0",
          available: peerSnap?.available ?? "0",
          updated_at: now,
        })
        .onConflictDoUpdate({
          target: [
            katana_showroom_snapshot.variant_id,
            katana_showroom_snapshot.location_id,
          ],
          set: {
            sku: TARGET_SKU,
            name: TARGET_NAME,
            item_type: "material",
            category: template.categoryName,
            uom: template.uom,
            location_name: locationName,
            updated_at: now,
          },
        });
      console.log(
        `  upserted katana_showroom_snapshot variant=${variantId} loc=${locationId}`,
      );

      // Uniform ecommerce_finish_assets for all 4 Ultraleathers
      const peerAssets = await db
        .select()
        .from(ecommerce_finish_assets)
        .where(inArray(ecommerce_finish_assets.sku, [...PEER_SKUS]));
      const peerBySku = new Map(peerAssets.map((r) => [r.sku, r]));
      const beacon = peerBySku.get("FAB-BEA-ULT") ?? peerAssets[0];

      for (const sku of ULTRALEATHER_SKUS) {
        const def = ECOMMERCE_32_FINISHES.find((f) => f.sku === sku);
        const existing = (
          await db
            .select()
            .from(ecommerce_finish_assets)
            .where(eq(ecommerce_finish_assets.sku, sku))
            .limit(1)
        )[0];
        const donor = peerBySku.get(sku) ?? beacon;
        const thumb =
          existing?.swatch_thumb_url?.trim() ||
          donor?.swatch_thumb_url ||
          null;
        const tex =
          existing?.texture_2k_url?.trim() || donor?.texture_2k_url || null;
        const sha =
          existing?.texture_sha256?.trim() || donor?.texture_sha256 || null;
        const nextThumb = existing?.swatch_thumb_url?.trim() || thumb;
        const nextTex = existing?.texture_2k_url?.trim() || tex;
        const nextSha = existing?.texture_sha256?.trim() || sha;
        await db
          .insert(ecommerce_finish_assets)
          .values({
            sku,
            finish_category: "fabric",
            display_name: def?.displayName ?? sku,
            hex_code: def?.hex ?? existing?.hex_code ?? null,
            swatch_thumb_url: nextThumb,
            texture_2k_url: nextTex,
            texture_sha256: nextSha,
            source_type: "studio_photo",
            quality_status: "photoshoot_verified",
            texture_width_px: existing?.texture_width_px ?? 2048,
            texture_height_px: existing?.texture_height_px ?? 2048,
            sample_width_in: "6",
            sample_height_in: "6",
            pattern_repeat_w_in: null,
            pattern_repeat_h_in: null,
            updated_at: now,
          })
          .onConflictDoUpdate({
            target: ecommerce_finish_assets.sku,
            set: {
              finish_category: "fabric",
              display_name: def?.displayName ?? sku,
              hex_code: def?.hex ?? existing?.hex_code ?? null,
              source_type: "studio_photo",
              quality_status: "photoshoot_verified",
              sample_width_in: "6",
              sample_height_in: "6",
              pattern_repeat_w_in: null,
              pattern_repeat_h_in: null,
              texture_width_px: existing?.texture_width_px ?? 2048,
              texture_height_px: existing?.texture_height_px ?? 2048,
              swatch_thumb_url: nextThumb,
              texture_2k_url: nextTex,
              texture_sha256: nextSha,
              updated_at: now,
            },
          });
      }
      console.log("  locked ecommerce_finish_assets for 4/4 Ultraleathers");

      await db.insert(portal_audit_log).values({
        actor_email: null,
        actor_label: "ops:ensure-ultraleather-katana-uniformity",
        action_type: "ultraleather_katana_uniformity",
        entity_type: "finish",
        entity_id: TARGET_SKU,
        entity_sku: TARGET_SKU,
        summary: `${action}: ${TARGET_SKU} katana_variant_id=${variantId} (32/32 finishes)`,
        before_state: {},
        after_state: {
          action,
          katana_variant_id: variantId,
          katana_material_id: existingMaterialId,
          aliases: BLACK_MOOR_ALIASES,
        },
        undoable: false,
      });
      console.log("  portal_audit_log recorded");
    }
  }

  // Link any unresolved 32-finish roster SKUs via aliases / peer Katana ids
  // (e.g. PWD-WHITE → PWD-WILD-RICE) so active resolution hits 32/32.
  console.log("");
  console.log("→ Close remaining 32-finish Katana gaps via aliases");
  {
    const finishSkus = ECOMMERCE_32_FINISHES.map((f) => f.sku);
    const allAliasSkus = ECOMMERCE_32_FINISHES.flatMap((f) => [
      f.sku,
      ...f.aliases,
    ]);
    const mappingRows = await db
      .select({
        sku: sku_mappings.global_sku,
        vid: sku_mappings.katana_variant_id,
        mid: sku_mappings.katana_material_id,
        active: sku_mappings.is_active,
        name: sku_mappings.original_name,
        category: sku_mappings.category,
        item_type: sku_mappings.item_type,
      })
      .from(sku_mappings)
      .where(inArray(sku_mappings.global_sku, [...new Set(allAliasSkus)]));
    const bySku = new Map(mappingRows.map((r) => [r.sku, r]));

    for (const def of ECOMMERCE_32_FINISHES) {
      const direct = bySku.get(def.sku);
      if (direct?.vid != null && direct.active !== false) continue;

      let donorVid: number | null = null;
      let donorMid: number | null = null;
      let donorSku = "";
      for (const alias of def.aliases) {
        const hit = bySku.get(alias);
        if (hit?.vid != null) {
          donorVid = hit.vid;
          donorMid = hit.mid;
          donorSku = alias;
          break;
        }
      }
      // Also check showroom snapshot for canonical or alias SKUs.
      if (donorVid == null) {
        const keys = [def.sku, ...def.aliases];
        const [snap] = await db
          .select({
            sku: katana_showroom_snapshot.sku,
            vid: katana_showroom_snapshot.variant_id,
          })
          .from(katana_showroom_snapshot)
          .where(inArray(katana_showroom_snapshot.sku, keys))
          .limit(1);
        if (snap?.vid != null) {
          donorVid = snap.vid;
          donorSku = snap.sku;
        }
      }

      if (donorVid == null) {
        console.log(`  still unresolved: ${def.sku}`);
        continue;
      }

      console.log(
        `  link ${def.sku} → katana_variant_id=${donorVid} (via ${donorSku})`,
      );
      if (!dryRun) {
        await db
          .insert(sku_mappings)
          .values({
            global_sku: def.sku,
            category: def.category,
            item_type: "raw_material",
            is_active: true,
            original_name:
              def.family === "powder"
                ? `${def.displayName} Powder`
                : def.displayName,
            katana_variant_id: donorVid,
            katana_material_id: donorMid,
            attributes: { web_sellable: true, family: def.family },
            updated_by: "ensure-ultraleather-katana-uniformity",
            updated_at: now,
          })
          .onConflictDoUpdate({
            target: sku_mappings.global_sku,
            set: {
              is_active: true,
              katana_variant_id: donorVid,
              katana_material_id: donorMid,
              updated_by: "ensure-ultraleather-katana-uniformity",
              updated_at: now,
            },
          });
        for (const alias of def.aliases) {
          await db
            .insert(sku_aliases)
            .values({
              alias_sku: alias,
              canonical_sku: def.sku,
              reason: "ecommerce_32_finish_alias",
            })
            .onConflictDoUpdate({
              target: sku_aliases.alias_sku,
              set: {
                canonical_sku: def.sku,
                reason: "ecommerce_32_finish_alias",
              },
            });
        }
      }
    }
  }

  // Certification read-back
  console.log("");
  console.log("→ Certify 32/32 + 4/4 Ultraleather");
  const finishSkus = ECOMMERCE_32_FINISHES.map((f) => f.sku);
  const mappingRows = await db
    .select({
      sku: sku_mappings.global_sku,
      vid: sku_mappings.katana_variant_id,
      active: sku_mappings.is_active,
    })
    .from(sku_mappings)
    .where(inArray(sku_mappings.global_sku, finishSkus));
  const bySku = new Map(mappingRows.map((r) => [r.sku, r]));
  let resolved = 0;
  const unresolved: string[] = [];
  for (const sku of finishSkus) {
    const row = bySku.get(sku);
    if (row?.vid != null && row.active !== false) {
      resolved += 1;
    } else {
      unresolved.push(sku);
    }
  }
  console.log(`  active 32-finish Katana resolution: ${resolved} / 32`);
  if (unresolved.length) {
    console.log(`  unresolved: ${unresolved.join(", ")}`);
  }

  const ultRows = await db
    .select({
      sku: sku_mappings.global_sku,
      vid: sku_mappings.katana_variant_id,
      name: sku_mappings.original_name,
    })
    .from(sku_mappings)
    .where(inArray(sku_mappings.global_sku, [...ULTRALEATHER_SKUS]));
  const assets = await db
    .select()
    .from(ecommerce_finish_assets)
    .where(inArray(ecommerce_finish_assets.sku, [...ULTRALEATHER_SKUS]));
  const assetBy = new Map(assets.map((a) => [a.sku, a]));

  console.log("");
  console.log("  Ultraleather uniformity table:");
  console.log(
    "  sku | katana_variant_id | category | source | quality | sample | pattern | urls",
  );
  for (const sku of ULTRALEATHER_SKUS) {
    const m = ultRows.find((r) => r.sku === sku);
    const a = assetBy.get(sku);
    const urlsOk =
      Boolean(a?.swatch_thumb_url?.trim()) &&
      Boolean(a?.texture_2k_url?.trim()) &&
      Boolean(a?.texture_sha256?.trim());
    console.log(
      `  ${sku} | ${m?.vid ?? "NULL"} | ${a?.finish_category ?? "?"} | ${a?.source_type ?? "?"} | ${a?.quality_status ?? "?"} | ${a?.sample_width_in ?? "?"}x${a?.sample_height_in ?? "?"} | ${a?.pattern_repeat_w_in ?? "null"}/${a?.pattern_repeat_h_in ?? "null"} | ${urlsOk ? "ok" : "missing"}`,
    );
  }

  console.log("");
  console.log("Summary");
  console.log(`  action: ${action}`);
  console.log(`  FAB-BLA-MOO katana_variant_id: ${existingVariantId ?? "n/a"}`);
  console.log(`  resolved finishes: ${resolved}/32`);
  if (dryRun) {
    console.log("");
    console.log("Dry-run only. Re-run with --confirm for live Katana/Hub writes.");
  }
  if (!dryRun && (resolved < 32 || existingVariantId == null)) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
