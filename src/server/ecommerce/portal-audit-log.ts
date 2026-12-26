/**
 * Portal black-box activity log + 1-click undo engine.
 * Additive metal-white-ux-undo-log-and-restore phase.
 */
import { and, desc, eq, ilike, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import {
  cad_asset_revisions,
  catalog_ship_profiles,
  ecommerce_finish_assets,
  ecommerce_listings,
  ecommerce_storefront_addons,
  finished_goods_catalog,
  mia_resolution_items,
  portal_audit_log,
  sku_aliases,
  sku_mappings,
} from "@/server/db/schema";

export type PortalActorLabel =
  | "Rob"
  | "Mia"
  | "Kian"
  | "Alejandra"
  | "Paula"
  | "Yardi"
  | "John"
  | "PrimeView Partner"
  | "System"
  | "Executive";

/** Activity Log & Undo dropdown — always includes Yardi + John + System. */
export const PORTAL_AUDIT_ACTOR_FILTERS = [
  { value: "all", label: "All Actors" },
  { value: "System", label: "System" },
  { value: "Mia", label: "Mia" },
  { value: "Rob", label: "Rob" },
  { value: "Kian", label: "Kian" },
  { value: "Alejandra", label: "Alejandra" },
  { value: "Paula", label: "Paula" },
  { value: "Yardi", label: "Yardi" },
  { value: "John", label: "John" },
] as const;

/**
 * True when a stored `actor_label` matches the Activity Log filter value.
 * `Yardi` matches both `Yardi` and `PrimeView (Yardi)`; `John` matches
 * `John`, `PrimeView (John)`, and `PrimeView (john@…)`.
 */
export function matchesPortalActorFilter(
  storedLabel: string | null | undefined,
  filterValue: string | null | undefined,
): boolean {
  const filter = (filterValue ?? "").trim();
  if (!filter || filter === "all") return true;
  const label = (storedLabel ?? "").trim();
  if (!label) return false;
  if (filter === "Yardi") {
    return /^yardi$/i.test(label) || /\byardi\b/i.test(label);
  }
  if (filter === "John") {
    return (
      /^john$/i.test(label) ||
      /\(john\)/i.test(label) ||
      /\bjohn@/i.test(label) ||
      /^primeview \(john\b/i.test(label)
    );
  }
  return label === filter;
}

export type PortalActionType =
  | "mia_resolution_applied"
  | "mia_resolution_reopened"
  | "product_saved"
  | "product_approval_changed"
  | "product_minted"
  | "product_family_variants_added"
  | "finish_saved"
  | "finish_promoted"
  | "media_uploaded"
  | "woo_store_provisioned"
  | "woo_catalog_pushed"
  | "woo_credentials_updated"
  | "partner_portal_checkin"
  | "partner_portal_policy_updated"
  | "katana_match_saved"
  | "storefront_addon_saved"
  | "storefront_addon_bulk_applied"
  | "catalog_hydrate_applied"
  | "woo_harvest_applied"
  | "woo_discrepancy_resolved"
  | "listing_launch_phase_changed"
  | "product_sku_reminted"
  | "cad_upload_staged"
  | "cad_revision_staged"
  | "cad_visuals_approved"
  | "cad_bom_approved"
  | "cad_visuals_rejected"
  | "cad_bom_rejected"
  | "cad_bom_marked_stale"
  | "cad_katana_digests_recorded"
  | "hub_connection_check_run"
  | "hub_test_order_check_run"
  | "hub_simulated_woo_order_proof_run"
  | "woo_test_order_detected"
  | "qc_notepad_note_added"
  | "qc_notepad_note_resolved"
  | "qc_notepad_note_reopened"
  | "woo_size_family_membership_set"
  | "woo_size_family_membership_cleared"
  | "woo_site_truth_snapshot"
  | "audit_undo_executed"
  | "audit_batch_undo_executed";

export type PortalEntityType =
  | "product"
  | "finish"
  | "addon"
  | "resolution"
  | "woo_sync"
  | "woo_credentials"
  | "woo_site_truth"
  | "partner_access"
  | "hub_health"
  | "woo_order"
  | "audit";

export type PortalAuditActor = {
  email: string | null;
  label: PortalActorLabel | string;
};

export type WritePortalAuditInput = {
  actor: PortalAuditActor;
  actionType: PortalActionType | string;
  entityType?: PortalEntityType | string | null;
  entityId?: string | null;
  entitySku?: string | null;
  summary: string;
  beforeState?: Record<string, unknown>;
  afterState?: Record<string, unknown>;
  undoable?: boolean;
  /** Shared UUID so hydrate / harvest runs undo in one click. */
  batchId?: string | null;
};

const EMAIL_LABELS: Array<{ match: RegExp; label: PortalActorLabel }> = [
  { match: /mia@/i, label: "Mia" },
  { match: /rob@|robert@/i, label: "Rob" },
  { match: /kian@/i, label: "Kian" },
  { match: /alejandra@/i, label: "Alejandra" },
  { match: /paula@/i, label: "Paula" },
  { match: /system@|ghl-embed@/i, label: "System" },
];

/** Map session email / name to a human operator label. */
export function resolvePortalActorLabel(
  email: string | null | undefined,
  name?: string | null,
): PortalActorLabel | string {
  const cleanEmail = (email ?? "").trim();
  const cleanName = (name ?? "").trim();
  const blob = `${cleanName} ${cleanEmail}`.trim();
  if (!blob) return "System";
  for (const row of EMAIL_LABELS) {
    if (row.match.test(blob)) return row.label;
  }
  if (cleanEmail.toLowerCase().endsWith("@primeview.com") || /primeview/i.test(blob)) {
    const ident =
      cleanName && cleanName.toLowerCase() !== cleanEmail.toLowerCase()
        ? cleanName
        : cleanEmail || "Partner";
    return `PrimeView (${ident})`;
  }
  if (/partner/i.test(blob)) return "PrimeView Partner";
  if (/^rob\b/i.test(blob)) return "Rob";
  if (/^mia\b/i.test(blob)) return "Mia";
  if (/^kian\b/i.test(blob)) return "Kian";
  if (/^alejandra\b/i.test(blob)) return "Alejandra";
  if (/^paula\b/i.test(blob)) return "Paula";
  if (/^yardi\b/i.test(blob)) return "Yardi";
  if (/^john\b/i.test(blob)) return "John";
  if (/executive|superadmin/i.test(blob)) return "Executive";
  return cleanName || cleanEmail.split("@")[0] || "System";
}

export async function writePortalAuditEntry(
  input: WritePortalAuditInput,
): Promise<{ id: string }> {
  const db = getDb();
  const [row] = await db
    .insert(portal_audit_log)
    .values({
      actor_email: input.actor.email,
      actor_label: input.actor.label,
      action_type: input.actionType,
      entity_type: input.entityType ?? null,
      entity_id: input.entityId ?? null,
      entity_sku: input.entitySku ?? null,
      summary: input.summary,
      before_state: input.beforeState ?? {},
      after_state: input.afterState ?? {},
      undoable: input.undoable !== false,
      batch_id: input.batchId ?? null,
    })
    .returning({ id: portal_audit_log.id });
  if (!row) throw new Error("Failed to write portal_audit_log");
  return { id: row.id };
}

/** Generate a shared batch_id for fill-blank hydrate / Woo harvest applies. */
export function createPortalAuditBatchId(): string {
  return crypto.randomUUID();
}

export type PortalAuditListFilters = {
  actorLabel?: string | null;
  actionType?: string | null;
  skuQuery?: string | null;
  limit?: number;
};

export async function listPortalAuditEntries(filters: PortalAuditListFilters = {}) {
  const db = getDb();
  const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
  const clauses = [];
  const actorFilter = (filters.actorLabel ?? "").trim();
  if (actorFilter && actorFilter !== "all") {
    if (actorFilter === "Yardi") {
      clauses.push(
        or(
          eq(portal_audit_log.actor_label, "Yardi"),
          ilike(portal_audit_log.actor_label, "%Yardi%"),
        )!,
      );
    } else if (actorFilter === "John") {
      clauses.push(
        or(
          eq(portal_audit_log.actor_label, "John"),
          ilike(portal_audit_log.actor_label, "%(John)%"),
          ilike(portal_audit_log.actor_label, "%john@%"),
        )!,
      );
    } else {
      clauses.push(eq(portal_audit_log.actor_label, actorFilter));
    }
  }
  if (filters.actionType !== "woo_site_truth_snapshot") {
    clauses.push(ne(portal_audit_log.action_type, "woo_site_truth_snapshot"));
  }
  if (filters.actionType && filters.actionType !== "all") {
    clauses.push(eq(portal_audit_log.action_type, filters.actionType));
  }
  if (filters.skuQuery?.trim()) {
    const q = `%${filters.skuQuery.trim()}%`;
    clauses.push(
      or(
        ilike(portal_audit_log.entity_sku, q),
        ilike(portal_audit_log.summary, q),
      )!,
    );
  }
  // Over-fetch slightly when Yardi/John alias filters are active, then exact-match
  // in JS so "Bryan" etc. never leak through loose ILIKE.
  const fetchLimit =
    actorFilter === "Yardi" || actorFilter === "John"
      ? Math.min(limit * 3, 500)
      : limit;
  const rows = await db
    .select()
    .from(portal_audit_log)
    .where(clauses.length ? and(...clauses) : undefined)
    .orderBy(desc(portal_audit_log.created_at))
    .limit(fetchLimit);
  return rows
    .filter((r) => matchesPortalActorFilter(r.actor_label, actorFilter || "all"))
    .slice(0, limit)
    .map((r) => ({
      id: r.id,
      createdAt: r.created_at.toISOString(),
      actorEmail: r.actor_email,
      actorLabel: r.actor_label,
      actionType: r.action_type,
      entityType: r.entity_type,
      entityId: r.entity_id,
      entitySku: r.entity_sku,
      summary: r.summary,
      beforeState: r.before_state,
      afterState: r.after_state,
      undoable: r.undoable && !r.reverted_at,
      revertedAt: r.reverted_at?.toISOString() ?? null,
      revertedBy: r.reverted_by,
      batchId: r.batch_id ?? null,
    }));
}

type ListingPatch = {
  id?: string;
  global_sku?: string;
  woo_sku?: string | null;
  aluminum_msrp?: string | number | null;
  steel_msrp?: string | number | null;
  storefront_display_title?: string | null;
  product_name?: string | null;
  marketing_description?: string | null;
  model_3d_glb_url?: string | null;
  model_3d_usdz_url?: string | null;
  [key: string]: unknown;
};

async function restoreListings(before: Record<string, unknown>): Promise<void> {
  const db = getDb();
  const listings = (before.listings ?? before.ecommerce_listings ?? []) as ListingPatch[];
  if (!Array.isArray(listings)) return;
  for (const row of listings) {
    if (!row || typeof row !== "object") continue;
    // Bump version so a drawer opened before this Undo hits the P0-10 conflict
    // check instead of silently writing the undone values back.
    const patch: Record<string, unknown> = {
      updated_at: new Date(),
      version: sql`${ecommerce_listings.version} + 1`,
    };
    for (const key of [
      "aluminum_msrp",
      "steel_msrp",
      "sale_price",
      "storefront_display_title",
      "marketing_description",
      "construction_details",
      "seo_title",
      "seo_description",
      "subheader_text",
      "model_3d_glb_url",
      "model_3d_usdz_url",
      "model_3d_poster_url",
      "product_video_url",
      "assigned_addons",
      "gallery_image_urls",
      "slug",
      "product_url",
      "launch_phase",
      "operator_locked_fields",
    ] as const) {
      if (key in row) patch[key] = row[key];
    }
    if (row.id) {
      await db
        .update(ecommerce_listings)
        .set(patch as never)
        .where(eq(ecommerce_listings.id, String(row.id)));
      continue;
    }
    if (row.woo_sku) {
      await db
        .update(ecommerce_listings)
        .set(patch as never)
        .where(eq(ecommerce_listings.woo_sku, String(row.woo_sku)));
      continue;
    }
    if (row.global_sku) {
      await db
        .update(ecommerce_listings)
        .set(patch as never)
        .where(eq(ecommerce_listings.global_sku, String(row.global_sku)));
    }
  }
}

async function restoreShipProfiles(before: Record<string, unknown>): Promise<void> {
  const db = getDb();
  const rows = (before.ship_profiles ?? before.catalog_ship_profiles ?? []) as Array<
    Record<string, unknown>
  >;
  if (!Array.isArray(rows)) return;
  for (const row of rows) {
    const sku = String(row.global_sku ?? "");
    if (!sku) continue;
    const patch: Record<string, unknown> = { updated_at: new Date() };
    for (const key of ["length_in", "width_in", "height_in", "weight_lb", "freight_auto_derived"]) {
      if (key in row) patch[key] = row[key];
    }
    await db
      .update(catalog_ship_profiles)
      .set(patch as never)
      .where(eq(catalog_ship_profiles.global_sku, sku));
  }
}

async function restoreFinishedGoods(before: Record<string, unknown>): Promise<void> {
  const db = getDb();
  // P0-7: Hero / primary photo audits snapshot the FGC row under `catalog`
  // (ecommerce/actions.ts setPrimaryProductPhoto / clear). Without this alias the
  // Undo restored the listing poster but left finished_goods_catalog.image_url changed.
  const rows = (before.finished_goods ??
    before.finished_goods_catalog ??
    before.catalog ??
    []) as Array<
    Record<string, unknown>
  >;
  if (!Array.isArray(rows)) return;
  for (const row of rows) {
    const sku = String(row.global_sku ?? "");
    if (!sku) continue;
    const patch: Record<string, unknown> = { updated_at: new Date() };
    for (const key of [
      "overall_width_in",
      "overall_depth_in",
      "overall_height_in",
      "seat_height_in",
      "back_height_in",
      "arm_height_in",
      "table_height_in",
      "sit_height",
      "back_height",
      "arm_height",
      "na_fields",
      "diameter_in",
      "net_weight_lbs",
      "image_url",
      "description",
      "warranty_term_months",
      "warranty_covers",
      "is_web_visible",
    ]) {
      if (key in row) patch[key] = row[key];
    }
    await db
      .update(finished_goods_catalog)
      .set(patch as never)
      .where(eq(finished_goods_catalog.global_sku, sku));
  }
}

async function restoreFinishAssets(before: Record<string, unknown>): Promise<void> {
  const db = getDb();
  const rows = (before.finish_assets ?? before.ecommerce_finish_assets ?? []) as Array<
    Record<string, unknown>
  >;
  if (!Array.isArray(rows)) return;
  for (const row of rows) {
    const sku = String(row.sku ?? "");
    if (!sku) continue;
    const patch: Record<string, unknown> = { updated_at: new Date() };
    for (const key of [
      "display_name",
      "texture_2k_url",
      "swatch_thumb_url",
      "texture_sha256",
      "quality_status",
      "source_type",
      "vendor_sku",
    ]) {
      if (key in row) patch[key] = row[key];
    }
    // `swatch_url` is an audit synonym (not a DB column). Restore into texture_2k_url
    // when the before-state omitted texture_2k_url but recorded swatch_url.
    if ("swatch_url" in row && !("texture_2k_url" in patch)) {
      patch.texture_2k_url = row.swatch_url;
    }
    await db
      .update(ecommerce_finish_assets)
      .set(patch as never)
      .where(eq(ecommerce_finish_assets.sku, sku));
  }
}

async function restoreMiaResolution(before: Record<string, unknown>): Promise<void> {
  const db = getDb();
  const item = (before.mia_resolution_item ?? before.resolution ?? null) as Record<
    string,
    unknown
  > | null;
  if (!item?.id) return;
  await db
    .update(mia_resolution_items)
    .set({
      status: (item.status as "open" | "resolved" | "dismissed") ?? "open",
      resolved_choice: (item.resolved_choice as string | null) ?? null,
      resolved_by: (item.resolved_by as string | null) ?? null,
      resolved_at: item.resolved_at ? new Date(String(item.resolved_at)) : null,
      before_snapshot: (item.before_snapshot as Record<string, unknown>) ?? {},
      updated_at: new Date(),
    })
    .where(eq(mia_resolution_items.id, String(item.id)));

  const aliasesToRemove = (before.aliases_created ?? []) as Array<{
    alias_sku: string;
    canonical_sku: string;
  }>;
  for (const a of aliasesToRemove) {
    await db
      .delete(sku_aliases)
      .where(
        and(
          eq(sku_aliases.alias_sku, a.alias_sku),
          eq(sku_aliases.canonical_sku, a.canonical_sku),
        ),
      );
  }
}

async function restoreKatanaMatch(before: Record<string, unknown>): Promise<void> {
  const db = getDb();
  const mapping = before.sku_mapping as
    | {
        global_sku?: string;
        katana_variant_id?: number | null;
        katana_matched_sku?: string | null;
        katana_matched_name?: string | null;
        katana_match_locked?: boolean;
        katana_matched_at?: string | null;
        katana_matched_by?: string | null;
      }
    | undefined;
  if (mapping?.global_sku) {
    await db
      .update(sku_mappings)
      .set({
        katana_variant_id: mapping.katana_variant_id ?? null,
        katana_matched_sku: mapping.katana_matched_sku ?? null,
        katana_matched_name: mapping.katana_matched_name ?? null,
        katana_match_locked: Boolean(mapping.katana_match_locked),
        katana_matched_at: mapping.katana_matched_at ? new Date(mapping.katana_matched_at) : null,
        katana_matched_by: mapping.katana_matched_by ?? null,
        updated_at: new Date(),
      })
      .where(eq(sku_mappings.global_sku, mapping.global_sku));
  }
  const addon = before.storefront_addon as
    | {
        addon_sku?: string;
        katana_variant_id?: number | null;
        katana_matched_sku?: string | null;
        katana_matched_name?: string | null;
      }
    | undefined;
  if (addon?.addon_sku) {
    await db
      .update(ecommerce_storefront_addons)
      .set({
        katana_variant_id: addon.katana_variant_id ?? null,
        katana_matched_sku: addon.katana_matched_sku ?? null,
        katana_matched_name: addon.katana_matched_name ?? null,
        updated_at: new Date(),
      })
      .where(eq(ecommerce_storefront_addons.addon_sku, addon.addon_sku));
  }
  const aliasesToRemove = (before.aliases_created ?? []) as Array<{
    alias_sku: string;
    canonical_sku: string;
  }>;
  for (const a of aliasesToRemove) {
    await db
      .delete(sku_aliases)
      .where(
        and(
          eq(sku_aliases.alias_sku, a.alias_sku),
          eq(sku_aliases.canonical_sku, a.canonical_sku),
        ),
      );
  }
}

async function restoreStorefrontAddons(before: Record<string, unknown>): Promise<void> {
  const db = getDb();
  const addons = (before.storefront_addons ?? []) as Array<{
    addon_sku?: string;
    display_name?: string;
    description?: string;
    price_delta?: string | number;
    pricing_mode?: string | null;
    applicable_archetypes?: string[];
    is_active?: boolean;
    sort_order?: number;
    katana_variant_id?: number | null;
    katana_matched_sku?: string | null;
    katana_matched_name?: string | null;
    image_url?: string | null;
    model_3d_glb_url?: string | null;
    model_3d_usdz_url?: string | null;
  }>;
  for (const addon of addons) {
    if (!addon?.addon_sku) continue;
    await db
      .update(ecommerce_storefront_addons)
      .set({
        ...(addon.display_name !== undefined ? { display_name: addon.display_name } : {}),
        ...(addon.description !== undefined ? { description: addon.description } : {}),
        ...(addon.price_delta !== undefined ? { price_delta: String(addon.price_delta) } : {}),
        ...(addon.pricing_mode !== undefined
          ? { pricing_mode: addon.pricing_mode ?? "flat" }
          : {}),
        ...(addon.applicable_archetypes !== undefined
          ? { applicable_archetypes: addon.applicable_archetypes }
          : {}),
        ...(addon.is_active !== undefined ? { is_active: addon.is_active } : {}),
        ...(addon.sort_order !== undefined ? { sort_order: addon.sort_order } : {}),
        ...(addon.katana_variant_id !== undefined
          ? { katana_variant_id: addon.katana_variant_id }
          : {}),
        ...(addon.katana_matched_sku !== undefined
          ? { katana_matched_sku: addon.katana_matched_sku }
          : {}),
        ...(addon.katana_matched_name !== undefined
          ? { katana_matched_name: addon.katana_matched_name }
          : {}),
        ...(addon.image_url !== undefined ? { image_url: addon.image_url } : {}),
        ...(addon.model_3d_glb_url !== undefined
          ? { model_3d_glb_url: addon.model_3d_glb_url }
          : {}),
        ...(addon.model_3d_usdz_url !== undefined
          ? { model_3d_usdz_url: addon.model_3d_usdz_url }
          : {}),
        updated_at: new Date(),
      })
      .where(eq(ecommerce_storefront_addons.addon_sku, addon.addon_sku));
  }
  const createdSku = typeof before.created_addon_sku === "string" ? before.created_addon_sku : null;
  if (createdSku) {
    await db
      .update(ecommerce_storefront_addons)
      .set({ is_active: false, updated_at: new Date() })
      .where(eq(ecommerce_storefront_addons.addon_sku, createdSku));
  }
}

/** Strike J: undo for the 1-click `+ Add Size / Configuration` builder. */
async function restoreCreatedFamilyVariants(before: Record<string, unknown>): Promise<void> {
  const skus = before.created_family_variant_skus;
  if (!Array.isArray(skus) || skus.length === 0) return;
  const { undoCreatedFamilyVariants } = await import("@/server/ecommerce/family-variant-builder");
  await undoCreatedFamilyVariants(skus.map((s) => String(s)));
}

/**
 * Undo CAD staging / dual approval. Restores visual URLs + lineage id and
 * visual/bom status. Never writes steel_msrp / aluminum_msrp / sale_price /
 * price_delta (Hub SSOT floors stay intact).
 */
async function restoreCadAssetLineage(before: Record<string, unknown>): Promise<void> {
  const db = getDb();
  const rev = before.cad_asset_revision as
    | {
        id?: string;
        visual_status?: "pending" | "approved" | "rejected";
        bom_status?: "pending" | "approved" | "rejected";
      }
    | null
    | undefined;

  if (rev?.id) {
    const patch: Record<string, unknown> = { updated_at: new Date() };
    if (rev.visual_status) patch.visual_status = rev.visual_status;
    if (rev.bom_status) patch.bom_status = rev.bom_status;
    if (rev.visual_status === "pending") patch.approved_visuals_by = null;
    if (rev.bom_status === "pending") patch.approved_bom_by = null;
    await db
      .update(cad_asset_revisions)
      .set(patch as never)
      .where(eq(cad_asset_revisions.id, rev.id));
  }

  // Upload / revision stage undo: remove the staged row when before marks null prior.
  if (before.cad_asset_revision === null && typeof before.staged_revision_id === "string") {
    await db
      .delete(cad_asset_revisions)
      .where(eq(cad_asset_revisions.id, before.staged_revision_id));
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * P0-7: plan a non-destructive `sku_mappings.attributes` restore.
 *
 * Undo used to write `before_state.attributes` over the whole JSONB, so undoing a
 * Mia approval (whose snapshot holds only the two approval keys) wiped every other
 * attribute: surface profile, price override, size family, spot-check notes.
 *
 * Now only the keys the audited action changed are touched, on top of the CURRENT
 * attributes:
 *  - with an `after` snapshot, a key is restored when its before/after values differ,
 *    and removed when the action added it (absent before, present after);
 *  - without one (legacy rows), each `before` key is patched in and nothing is removed.
 */
export function planUndoAttributesPatch(
  current: Record<string, unknown> | null | undefined,
  before: Record<string, unknown> | null | undefined,
  after?: Record<string, unknown> | null,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(current ?? {}) };
  const prior = before ?? {};
  if (!isPlainRecord(after)) {
    for (const [key, value] of Object.entries(prior)) next[key] = value;
    return next;
  }
  const has = (obj: Record<string, unknown>, key: string) =>
    Object.prototype.hasOwnProperty.call(obj, key);
  for (const key of new Set([...Object.keys(prior), ...Object.keys(after)])) {
    const inBefore = has(prior, key);
    if (inBefore && has(after, key) && sameJson(prior[key], after[key])) continue;
    if (inBefore) next[key] = prior[key];
    else delete next[key];
  }
  return next;
}

/** Listing review columns a Mia approval Undo puts back (P0-7). */
export function planMiaListingStatusRestore(
  before: Record<string, unknown>,
): { mia_approval_status: string; mia_reviewed_by?: string | null; mia_reviewed_at?: Date | null } | null {
  const attrs = isPlainRecord(before.attributes) ? before.attributes : null;
  if (!attrs || !Object.prototype.hasOwnProperty.call(attrs, "mia_phase1_approved")) return null;
  const review = isPlainRecord(before.mia_review) ? before.mia_review : null;
  const status =
    typeof review?.status === "string" &&
    ["pending", "approved", "needs_changes"].includes(review.status)
      ? review.status
      : attrs.mia_phase1_approved === true
        ? "approved"
        : "pending";
  if (!review) return { mia_approval_status: status };
  const reviewedAt =
    typeof review.reviewed_at === "string" && review.reviewed_at
      ? new Date(review.reviewed_at)
      : null;
  return {
    mia_approval_status: status,
    mia_reviewed_by: typeof review.reviewed_by === "string" ? review.reviewed_by : null,
    mia_reviewed_at: reviewedAt && !Number.isNaN(reviewedAt.getTime()) ? reviewedAt : null,
  };
}

/**
 * Atomically restore `before_state` for an audit entry and mark it reverted.
 */
export type PortalUndoOwnership = {
  /** When set (partner sessions), only entries written by this email may be undone. */
  requireActorEmail?: string | null;
};

const UNDO_NOT_OWNER_ERROR =
  "Forbidden: partners may only undo changes made from their own session.";

function isUndoOwner(
  entryActorEmail: string | null | undefined,
  ownership: PortalUndoOwnership | undefined,
): boolean {
  if (ownership?.requireActorEmail == null) return true;
  const required = ownership.requireActorEmail.trim().toLowerCase();
  return Boolean(required) && (entryActorEmail ?? "").trim().toLowerCase() === required;
}

export async function undoPortalAuditEntry(
  auditId: string,
  actor: PortalAuditActor,
  ownership?: PortalUndoOwnership,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const db = getDb();
  const [entry] = await db
    .select()
    .from(portal_audit_log)
    .where(eq(portal_audit_log.id, auditId))
    .limit(1);
  if (!entry) return { ok: false, error: "Audit entry not found." };
  if (!isUndoOwner(entry.actor_email, ownership)) {
    return { ok: false, error: UNDO_NOT_OWNER_ERROR };
  }
  if (!entry.undoable) return { ok: false, error: "This entry is not undoable." };
  if (entry.reverted_at) return { ok: false, error: "Already undone." };

  const before = (entry.before_state ?? {}) as Record<string, unknown>;

  // Strike M1 hydrate/harvest writes flat field maps keyed by column name.
  // Normalize into the array shapes the restore helpers already understand.
  const normalized: Record<string, unknown> = { ...before };
  if (
    entry.entity_sku &&
    !Array.isArray(before.listings) &&
    !Array.isArray(before.ecommerce_listings)
  ) {
    const listingKeys = [
      "storefront_display_title",
      "marketing_description",
      "construction_details",
      "seo_title",
      "seo_description",
      "subheader_text",
      "gallery_image_urls",
      "slug",
      "product_url",
      "model_3d_glb_url",
      "model_3d_usdz_url",
      "model_3d_poster_url",
      "product_video_url",
      "aluminum_msrp",
      "sale_price",
      "assigned_addons",
      "launch_phase",
      "operator_locked_fields",
    ] as const;
    const hasLegacyGalleryAlias =
      !("gallery_image_urls" in before) && "gallery_images" in before;
    if (listingKeys.some((k) => k in before) || hasLegacyGalleryAlias) {
      const legacyGalleryUrls = hasLegacyGalleryAlias
        ? Array.isArray(before.gallery_images)
          ? before.gallery_images.map((u) => String(u).trim()).filter(Boolean)
          : typeof before.gallery_images === "string"
            ? before.gallery_images
                .split(/\n+|\s*\|\s*/)
                .map((s) => s.trim())
                .filter(Boolean)
            : []
        : undefined;
      normalized.listings = [
        {
          id: entry.entity_id,
          global_sku: entry.entity_sku,
          ...Object.fromEntries(
            listingKeys.filter((k) => k in before).map((k) => [k, before[k]]),
          ),
          ...(legacyGalleryUrls !== undefined
            ? { gallery_image_urls: legacyGalleryUrls }
            : {}),
        },
      ];
    }
    const fgKeys = [
      "image_url",
      "description",
      "warranty_term_months",
      "warranty_covers",
      "overall_width_in",
      "overall_depth_in",
      "overall_height_in",
      "net_weight_lbs",
      "is_web_visible",
    ] as const;
    if (fgKeys.some((k) => k in before)) {
      normalized.finished_goods = [
        {
          global_sku: entry.entity_sku,
          ...Object.fromEntries(
            fgKeys.filter((k) => k in before).map((k) => [k, before[k]]),
          ),
        },
      ];
    }
    if ("vendor_sku" in before) {
      normalized.finish_assets = [
        { sku: entry.entity_sku, vendor_sku: before.vendor_sku },
      ];
    }
    const restoreSyncToWoo = typeof before.sync_to_woo === "boolean";
    if ("katana_variant_id" in before || "attributes" in before || restoreSyncToWoo) {
      const db = getDb();
      const entitySku = entry.entity_sku;
      const patch: Record<string, unknown> = { updated_at: new Date() };
      if ("katana_variant_id" in before) patch.katana_variant_id = before.katana_variant_id;
      if (restoreSyncToWoo) patch.sync_to_woo = before.sync_to_woo;
      if ("attributes" in before) {
        // P0-7: patch only the audited keys onto the live attributes (row-locked
        // read-modify-write), never replace the whole JSONB.
        const beforeAttrs = isPlainRecord(before.attributes) ? before.attributes : {};
        const afterState = (entry.after_state ?? null) as Record<string, unknown> | null;
        const afterAttrs = isPlainRecord(afterState?.attributes) ? afterState.attributes : null;
        await db.transaction(async (tx) => {
          const [live] = await tx
            .select({ attributes: sku_mappings.attributes })
            .from(sku_mappings)
            .where(eq(sku_mappings.global_sku, entitySku))
            .limit(1)
            .for("update");
          await tx
            .update(sku_mappings)
            .set({
              ...patch,
              attributes: planUndoAttributesPatch(
                (live?.attributes as Record<string, unknown> | null) ?? null,
                beforeAttrs,
                afterAttrs,
              ),
              version: sql`${sku_mappings.version} + 1`,
            } as never)
            .where(eq(sku_mappings.global_sku, entitySku));
        });
      } else {
        await db
          .update(sku_mappings)
          .set(patch as never)
          .where(eq(sku_mappings.global_sku, entitySku));
      }
      // Keep the listing review status in step with the restored approval flag.
      const listingRestore = planMiaListingStatusRestore(before);
      if (listingRestore) {
        await db
          .update(ecommerce_listings)
          .set({ ...listingRestore, updated_at: new Date() } as never)
          .where(
            and(
              eq(ecommerce_listings.global_sku, entitySku),
              isNull(ecommerce_listings.archived_at),
            ),
          );
      }
    }
  }

  await restoreListings(normalized);
  await restoreShipProfiles(normalized);
  await restoreFinishedGoods(normalized);
  await restoreFinishAssets(normalized);
  await restoreMiaResolution(normalized);
  await restoreKatanaMatch(normalized);
  await restoreStorefrontAddons(normalized);
  await restoreCreatedFamilyVariants(normalized);
  if (
    entry.action_type === "product_sku_reminted" ||
    (before.remint &&
      typeof before.remint === "object" &&
      (before.remint as { from_sku?: string }).from_sku)
  ) {
    const remintReason = (before.remint as { reason?: string } | undefined)?.reason;
    const hasFinishRemint = Array.isArray(before.finish_assets) && before.finish_assets.length > 0;
    if (remintReason === "name_remint" || hasFinishRemint) {
      const { restoreNameRemint } = await import(
        "@/server/ecommerce/remint-sku-from-name"
      );
      await restoreNameRemint(normalized);
    } else {
      const { restoreSkuRemint } = await import(
        "@/server/ecommerce/remint-fin-sku-from-dims"
      );
      await restoreSkuRemint(normalized);
    }
  }
  if (
    entry.action_type.startsWith("cad_") ||
    before.cad_asset_revision !== undefined ||
    before.visual_undo !== undefined ||
    before.bom_undo !== undefined
  ) {
    await restoreCadAssetLineage(normalized);
  }

  if (
    entry.action_type.startsWith("qc_notepad_") ||
    Array.isArray(before.staff_notes) ||
    Array.isArray((entry.after_state as Record<string, unknown> | null)?.staff_notes)
  ) {
    const { restoreQcNotepadFromAudit } = await import(
      "@/server/ecommerce/line-item-qc-notepad"
    );
    await restoreQcNotepadFromAudit(
      before,
      (entry.after_state ?? {}) as Record<string, unknown>,
    );
  }

  const policySnapshot = before.partner_portal_policy as
    | {
        enabled?: boolean;
        allowedDomains?: string[];
        allowedEmails?: string[];
        updatedByEmail?: string | null;
      }
    | undefined;
  if (policySnapshot && typeof policySnapshot.enabled === "boolean") {
    const { savePartnerPortalPolicy } = await import(
      "@/server/ecommerce/partner-portal-access"
    );
    await savePartnerPortalPolicy({
      enabled: policySnapshot.enabled,
      allowedDomains: Array.isArray(policySnapshot.allowedDomains)
        ? policySnapshot.allowedDomains
        : ["primeview.com", "ccpatio.com"],
      allowedEmails: Array.isArray(policySnapshot.allowedEmails)
        ? policySnapshot.allowedEmails
        : [],
      updatedByEmail: actor.email ?? policySnapshot.updatedByEmail ?? null,
    });
  }

  // Generic field map: { table, id/sku, fields }
  const generic = before.entity_restore as
    | { table?: string; key?: string; keyValue?: string; fields?: Record<string, unknown> }
    | undefined;
  if (generic?.table === "mia_resolution_items" && generic.keyValue) {
    const fieldPatch = { ...(generic.fields ?? {}), updated_at: new Date() };
    await db
      .update(mia_resolution_items)
      .set(fieldPatch as typeof mia_resolution_items.$inferInsert)
      .where(eq(mia_resolution_items.id, generic.keyValue));
  }

  await db
    .update(portal_audit_log)
    .set({
      reverted_at: new Date(),
      reverted_by: actor.label || actor.email || "System",
    })
    .where(and(eq(portal_audit_log.id, auditId), isNull(portal_audit_log.reverted_at)));

  await writePortalAuditEntry({
    actor,
    actionType: "audit_undo_executed",
    entityType: "audit",
    entityId: auditId,
    entitySku: entry.entity_sku,
    summary: `Undid: ${entry.summary}`,
    beforeState: { undone_audit_id: auditId, after_was: entry.after_state },
    afterState: { restored: before },
    undoable: false,
  });

  return { ok: true };
}

/**
 * Undo every undoable, non-reverted audit row sharing `batchId` (newest first).
 * Restores each entry's `before_state` via `undoPortalAuditEntry`.
 */
export async function undoPortalAuditBatch(
  batchId: string,
  actor: PortalAuditActor,
  ownership?: PortalUndoOwnership,
): Promise<{ ok: true; undone: number } | { ok: false; error: string; undone: number }> {
  const clean = (batchId ?? "").trim();
  if (!clean) return { ok: false, error: "batch_id is required.", undone: 0 };
  const db = getDb();
  const rows = await db
    .select({ id: portal_audit_log.id, actorEmail: portal_audit_log.actor_email })
    .from(portal_audit_log)
    .where(
      and(
        eq(portal_audit_log.batch_id, clean),
        eq(portal_audit_log.undoable, true),
        isNull(portal_audit_log.reverted_at),
      ),
    )
    .orderBy(desc(portal_audit_log.created_at));

  // All-or-nothing: one foreign row rejects the whole batch before any restore runs.
  if (rows.some((row) => !isUndoOwner(row.actorEmail, ownership))) {
    return { ok: false, error: UNDO_NOT_OWNER_ERROR, undone: 0 };
  }

  let undone = 0;
  for (const row of rows) {
    const result = await undoPortalAuditEntry(row.id, actor, ownership);
    if (result.ok) undone += 1;
  }

  await writePortalAuditEntry({
    actor,
    actionType: "audit_batch_undo_executed",
    entityType: "audit",
    entityId: clean,
    summary: `Undid batch ${clean} (${undone} entries)`,
    beforeState: { batch_id: clean, entry_count: rows.length },
    afterState: { undone },
    undoable: false,
    batchId: clean,
  });

  if (rows.length === 0) {
    return { ok: false, error: "No undoable entries for this batch_id.", undone: 0 };
  }
  return { ok: true, undone };
}

export {
  diffBeforeAfter,
  plainEnglishMiaTitle,
  keepBothPricesGuarantee,
} from "@/lib/ecommerce/mia-resolution-ui";

/** Capture listing rows for audit before/after. */
export async function snapshotListingsForSkus(skus: string[]): Promise<ListingPatch[]> {
  if (skus.length === 0) return [];
  const db = getDb();
  const uniq = Array.from(new Set(skus.map((s) => s.trim()).filter(Boolean)));
  if (uniq.length === 0) return [];
  const rows = await db
    .select({
      id: ecommerce_listings.id,
      global_sku: ecommerce_listings.global_sku,
      woo_sku: ecommerce_listings.woo_sku,
      aluminum_msrp: ecommerce_listings.aluminum_msrp,
      steel_msrp: ecommerce_listings.steel_msrp,
      storefront_display_title: ecommerce_listings.storefront_display_title,
      product_name: ecommerce_listings.product_name,
      marketing_description: ecommerce_listings.marketing_description,
      model_3d_glb_url: ecommerce_listings.model_3d_glb_url,
      model_3d_usdz_url: ecommerce_listings.model_3d_usdz_url,
      launch_phase: ecommerce_listings.launch_phase,
    })
    .from(ecommerce_listings)
    .where(
      or(
        inArray(ecommerce_listings.global_sku, uniq),
        inArray(ecommerce_listings.woo_sku, uniq),
      ),
    );
  return rows;
}
