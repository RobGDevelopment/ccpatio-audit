/**
 * Drizzle schema for middleware persistence.
 *
 * ORM choice: Drizzle (already configured in this repo via topology/;
 * V8 rules explicitly exclude Prisma). These tables live in the same
 * Postgres instance (POSTGRES_URL).
 */
import {
  bigint,
  boolean,
  check,
  index,
  char,
  date,
  doublePrecision,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import type {
  EcomCrmContext,
  EcomFulfillmentMode,
  EcomLineSnapshot,
  EcomMoProgressSnapshot,
  EcommerceStage,
} from "@/server/ecommerce/ecom-order-stage";

/** Manufacturing / BOM role — orthogonal to display `category`. */
export const itemTypeEnum = pgEnum("item_type", [
  "raw_material",
  "sub_assembly",
  "finished_good",
  "service",
]);

export const productOriginEnum = pgEnum("product_origin", [
  "manufactured",
  "third_party",
]);

export const userRoleEnum = pgEnum("user_role", [
  "SuperAdmin",
  "IT_Admin",
  "Ops_Manager",
  "Designer",
]);

export type ItemType = (typeof itemTypeEnum.enumValues)[number];
export type UserRole = (typeof userRoleEnum.enumValues)[number];

export type QboAccounts = {
  income?: string;
  cogs?: string;
  asset?: string;
  class?: string;
};

/** Canonical join: Global E2E SKU → Katana IDs + Woo/GHL display values. */
export const sku_mappings = pgTable("sku_mappings", {
  global_sku: text("global_sku").primaryKey(),
  product_origin: productOriginEnum("product_origin"),
  category: text("category").notNull(),
  item_type: itemTypeEnum("item_type").notNull().default("raw_material"),
  original_name: text("original_name").notNull().default(""),
  source_file: text("source_file").notNull().default(""),
  is_active: boolean("is_active").notNull().default(true),
  /** When true, SKU is eligible for WooCommerce catalog export. */
  sync_to_woo: boolean("sync_to_woo").notNull().default(false),
  /** When true, SKU is eligible for Clover POS catalog export. */
  sync_to_clover: boolean("sync_to_clover").notNull().default(false),
  uom_purchase: text("uom_purchase"),
  uom_consume: text("uom_consume"),
  base_cost: numeric("base_cost", { precision: 12, scale: 4 }),
  katana_variant_id: integer("katana_variant_id"),
  katana_material_id: integer("katana_material_id"),
  katana_matched_sku: text("katana_matched_sku"),
  katana_matched_name: text("katana_matched_name"),
  katana_match_locked: boolean("katana_match_locked").notNull().default(false),
  katana_matched_at: timestamp("katana_matched_at", { withTimezone: true }),
  katana_matched_by: text("katana_matched_by"),
  woo_product_id: varchar("woo_product_id", { length: 255 }),
  clover_item_id: varchar("clover_item_id", { length: 255 }),
  qbo_item_id: varchar("qbo_item_id", { length: 255 }),
  woo_attribute_slug: text("woo_attribute_slug"),
  ghl_dropdown_value: text("ghl_dropdown_value"),
  qbo_accounts: jsonb("qbo_accounts").$type<QboAccounts>().notNull().default({}),
  /** Category-specific manufacturing / commerce attrs (Zod-validated). */
  attributes: jsonb("attributes")
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
  /** Optimistic concurrency for multi-operator dictionary edits. */
  version: integer("version").notNull().default(1),
  updated_by: text("updated_by"),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  check(
    "origin_check",
    sql`(product_origin = \'manufactured\' AND global_sku LIKE \'FIN-%\') OR (product_origin = \'third_party\' AND global_sku LIKE \'3P-%\') OR (product_origin IS NULL)`
  )
]);

/**
 * PIM commerce attributes for finished goods (MSRP, dims, copy).
 * PK/FK → sku_mappings.global_sku. image_url is executive-owned — seeder
 * must not clobber a saved URL on re-seed.
 */
export const finished_goods_catalog = pgTable("finished_goods_catalog", {
  global_sku: text("global_sku")
    .primaryKey()
    .references(() => sku_mappings.global_sku, { onUpdate: "cascade" }),
  msrp: text("msrp"),
  cost: text("cost"),
  length: text("length"),
  depth: text("depth"),
  height: text("height"),
  arm_height: text("arm_height"),
  sit_height: text("sit_height"),
  /** Legacy text mirror for Back Height (BH); numeric SSOT is back_height_in. */
  back_height: text("back_height"),
  weight: text("weight"),
  description: text("description"),
  image_url: text("image_url"),
  qbo_item_code: text("qbo_item_code"),
  /** Woo / catalog URL slug (MDM Phase 1). */
  slug: text("slug"),
  seo_title: text("seo_title"),
  seo_description: text("seo_description"),
  /**
   * PIM fields explicitly marked Not Applicable (e.g. arm_height on a table).
   * Keys: msrp | length | depth | height | arm_height | sit_height | seat_height |
   * back_height | table_height | pillow | orientation | arm_style | addon_arm | image
   */
  na_fields: jsonb("na_fields").$type<string[]>().notNull().default([]),
  is_web_visible: boolean("is_web_visible").default(false),
  assembly_required: boolean("assembly_required").notNull().default(false),
  warranty_term_months: integer("warranty_term_months"),
  warranty_covers: text("warranty_covers"),
  /** Operator / device label for multi-browser audit trail. */
  updated_by: text("updated_by"),
  /** Additive numeric build dims (catalog-dims-pills phase). Legacy text cols stay in sync. */
  overall_width_in: numeric("overall_width_in", { precision: 10, scale: 2 }),
  overall_depth_in: numeric("overall_depth_in", { precision: 10, scale: 2 }),
  overall_height_in: numeric("overall_height_in", { precision: 10, scale: 2 }),
  net_weight_lbs: numeric("net_weight_lbs", { precision: 10, scale: 2 }),
  diameter_in: numeric("diameter_in", { precision: 10, scale: 2 }),
  radius_in: numeric("radius_in", { precision: 10, scale: 2 }),
  arc_corner_radius_in: numeric("arc_corner_radius_in", { precision: 10, scale: 2 }),
  seat_height_in: numeric("seat_height_in", { precision: 10, scale: 2 }),
  frame_deck_height_in: numeric("frame_deck_height_in", { precision: 10, scale: 2 }),
  back_height_in: numeric("back_height_in", { precision: 10, scale: 2 }),
  arm_height_in: numeric("arm_height_in", { precision: 10, scale: 2 }),
  seat_depth_in: numeric("seat_depth_in", { precision: 10, scale: 2 }),
  inside_seat_width_in: numeric("inside_seat_width_in", { precision: 10, scale: 2 }),
  cushion_thickness_in: numeric("cushion_thickness_in", { precision: 10, scale: 2 }),
  table_height_in: numeric("table_height_in", { precision: 10, scale: 2 }),
  height_tier: text("height_tier"),
  apron_clearance_in: numeric("apron_clearance_in", { precision: 10, scale: 2 }),
  top_thickness_mm: numeric("top_thickness_mm", { precision: 10, scale: 2 }),
  edge_radius_in: numeric("edge_radius_in", { precision: 10, scale: 2 }),
  riser_height_in: numeric("riser_height_in", { precision: 10, scale: 2 }),
  max_water_depth_in: numeric("max_water_depth_in", { precision: 10, scale: 2 }),
  canopy_span_in: numeric("canopy_span_in", { precision: 10, scale: 2 }),
  pole_diameter_in: numeric("pole_diameter_in", { precision: 10, scale: 2 }),
  base_weight_lbs: numeric("base_weight_lbs", { precision: 10, scale: 2 }),
  operator_locked_fields: jsonb("operator_locked_fields")
    .$type<string[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

export const quarantine_catalog = pgTable("quarantine_catalog", {
  id: uuid("id").defaultRandom().primaryKey(),
  sheet_description: varchar("sheet_description", { length: 255 }).notNull(),
  target_msrp: numeric("target_msrp", { precision: 10, scale: 2 }),
  is_web_visible: boolean("is_web_visible").default(false),
  created_at: timestamp("created_at").defaultNow().notNull(),
});

export const qbo_auth_tokens = pgTable("qbo_auth_tokens", {
  id: boolean("id").primaryKey().default(true),
  realm_id: varchar("realm_id", { length: 255 }),
  access_token: text("access_token"),
  refresh_token: text("refresh_token"),
  expires_at: timestamp("expires_at"),
});

/**
 * Backward-compatible aliases after finished-good SKU renames.
 * alias_sku (deprecated) → canonical_sku (current hub PK).
 */
export const sku_aliases = pgTable("sku_aliases", {
  alias_sku: text("alias_sku").primaryKey(),
  canonical_sku: text("canonical_sku")
    .notNull()
    .references(() => sku_mappings.global_sku, { onUpdate: "cascade" }),
  reason: text("reason"),
  created_at: timestamp("created_at").defaultNow().notNull(),
});

/**
 * Multi-level BOM — parent (finished_good | sub_assembly) → child
 * (raw_material | sub_assembly). Quantity pushed to Katana is
 * quantity * scrap_factor.
 */
export const product_bom = pgTable(
  "product_bom",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    parent_sku: text("parent_sku")
      .notNull()
      .references(() => sku_mappings.global_sku, {
        onUpdate: "cascade",
        onDelete: "cascade",
      }),
    child_sku: text("child_sku")
      .notNull()
      .references(() => sku_mappings.global_sku, {
        onUpdate: "cascade",
        onDelete: "restrict",
      }),
    quantity: numeric("quantity", { precision: 12, scale: 4 }).notNull(),
    scrap_factor: numeric("scrap_factor", { precision: 12, scale: 4 })
      .notNull()
      .default("1.0000"),
    unit_of_measure: text("unit_of_measure").notNull(),
    /** Chop-saw cut-list / mitre notes for Katana recipe row notes. */
    notes: text("notes"),
    /** Structured cut pieces (drawing CUT-* identity) — not Katana children. */
    cut_list: jsonb("cut_list")
      .$type<
        Array<{
          role: string;
          profile: string;
          lengthIn: number;
          endA: number | null;
          endB: number | null;
          qtyEa: number;
          lengthConvention: string;
          sourceName: string;
          confidence: string;
          drawingPartNumber: string | null;
        }>
      >()
      .notNull()
      .default([]),
    created_at: timestamp("created_at").defaultNow().notNull(),
    updated_at: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("product_bom_parent_child_uidx").on(
      table.parent_sku,
      table.child_sku,
    ),
  ],
);

/**
 * Manufacturing routings for a producible SKU (finished_good | sub_assembly).
 * Times stored in minutes; Katana sync converts to seconds.
 * Unique (item_sku, work_center, sequence) enables Approve upsert of times.
 */
export const item_operations = pgTable(
  "item_operations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    item_sku: text("item_sku")
      .notNull()
      .references(() => sku_mappings.global_sku, {
        onUpdate: "cascade",
        onDelete: "cascade",
      }),
    work_center: varchar("work_center", { length: 120 }).notNull(),
    sequence: integer("sequence").notNull().default(10),
    setup_time_mins: numeric("setup_time_mins", { precision: 12, scale: 4 }),
    run_time_mins: numeric("run_time_mins", { precision: 12, scale: 4 }),
    created_at: timestamp("created_at").defaultNow().notNull(),
    updated_at: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("item_operations_sku_wc_seq_uidx").on(
      table.item_sku,
      table.work_center,
      table.sequence,
    ),
  ],
);

/** Factory recipe review — drafts never feed explodeBomTree / Katana. */
export const recipeReviewStatusEnum = pgEnum("recipe_review_status", [
  "draft_pending_review",
  "edited",
  "factory_approved",
]);

export const cushionFulfillmentModeEnum = pgEnum("cushion_fulfillment_mode", ["standard", "vacuum_compressed"]);

export const recipeSourceEnum = pgEnum("recipe_source", [
  "heuristic",
  "manager",
  "katana_import",
  "sketchup_geometry",
  "secondary_extract",
]);

export type RecipeReviewStatus =
  (typeof recipeReviewStatusEnum.enumValues)[number];
export type RecipeSource = (typeof recipeSourceEnum.enumValues)[number];

/**
 * Manager-editable physics constants for Secondary Extraction (mass / powder area).
 * Prefer sku_mappings.attributes.weight_plf when set on the RM row.
 */
export const material_physics_factors = pgTable(
  "material_physics_factors",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    material_sku: text("material_sku")
      .notNull()
      .references(() => sku_mappings.global_sku, {
        onUpdate: "cascade",
        onDelete: "cascade",
      }),
    profile_code: text("profile_code").notNull().default(""),
    weight_plf: numeric("weight_plf", { precision: 12, scale: 4 }),
    density_pcf: numeric("density_pcf", { precision: 12, scale: 4 }),
    oz_per_yd2: numeric("oz_per_yd2", { precision: 12, scale: 4 }),
    fabric_width_in: numeric("fabric_width_in", { precision: 12, scale: 4 }),
    perimeter_in: numeric("perimeter_in", { precision: 12, scale: 4 }),
    coverage_sqft_per_lb: numeric("coverage_sqft_per_lb", {
      precision: 12,
      scale: 4,
    }),
    notes: text("notes"),
    created_at: timestamp("created_at").defaultNow().notNull(),
    updated_at: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("material_physics_factors_sku_profile_uidx").on(
      table.material_sku,
      table.profile_code,
    ),
  ],
);

/**
 * Draft-only Secondary Extraction outputs (weight / DIM / labor / packaging).
 * Never feeds Katana until Approve copies selected fields.
 */
export const recipe_estimates_draft = pgTable("recipe_estimates_draft", {
  root_sku: text("root_sku")
    .primaryKey()
    .references(() => sku_mappings.global_sku, {
      onUpdate: "cascade",
      onDelete: "cascade",
    }),
  est_weight_lbs: numeric("est_weight_lbs", { precision: 12, scale: 4 }),
  gross_freight_weight_lbs: numeric("gross_freight_weight_lbs", { precision: 12, scale: 4 }),
  cushion_fulfillment_mode: cushionFulfillmentModeEnum("cushion_fulfillment_mode")
    .notNull()
    .default("standard"),
  weight_breakdown: jsonb("weight_breakdown")
    .$type<Record<string, number>>()
    .notNull()
    .default({}),
  est_dim_weight_lbs: numeric("est_dim_weight_lbs", { precision: 12, scale: 4 }),
  carton_lwh_in: jsonb("carton_lwh_in").$type<{
    l: number;
    w: number;
    h: number;
  } | null>(),
  packaging_bom: jsonb("packaging_bom").$type<Record<string, unknown> | null>(),
  est_labor_minutes: numeric("est_labor_minutes", { precision: 12, scale: 4 }),
  labor_breakdown: jsonb("labor_breakdown")
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
  est_packaging_cost: numeric("est_packaging_cost", { precision: 12, scale: 4 }),
  overrides: jsonb("overrides")
    .$type<{
      weightLbs?: number;
      dimWeightLbs?: number;
      laborMinutes?: number;
      includePackagingBom?: boolean;
      applyEstimatedWeight?: boolean;
    }>()
    .notNull()
    .default({}),
  status: recipeReviewStatusEnum("status")
    .notNull()
    .default("draft_pending_review"),
  source: recipeSourceEnum("source").notNull().default("secondary_extract"),
  calc_version: text("calc_version").notNull().default("1"),
  inputs_hash: text("inputs_hash"),
  reviewed_by: text("reviewed_by"),
  reviewed_at: timestamp("reviewed_at"),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

/** CAD upload job tracker — Factory BOM drag-drop → Inngest draft extract. */
export const cadUploadStatusEnum = pgEnum("cad_upload_status", [
  "uploaded",
  "queued",
  "processing",
  "draft_ready",
  "failed",
]);

export type CadUploadStatus = (typeof cadUploadStatusEnum.enumValues)[number];

export const cadUploadThumbnailSourceEnum = pgEnum("cad_upload_thumbnail_source", [
  "skp_embed",
  "operator_upload",
  "none",
]);

export type CadUploadThumbnailSource =
  (typeof cadUploadThumbnailSourceEnum.enumValues)[number];

export const cad_uploads = pgTable("cad_uploads", {
  id: uuid("id").defaultRandom().primaryKey(),
  global_sku: text("global_sku")
    .notNull()
    .references(() => sku_mappings.global_sku, {
      onUpdate: "cascade",
      onDelete: "cascade",
    }),
  storage_path: text("storage_path").notNull(),
  original_filename: text("original_filename").notNull(),
  content_type: text("content_type"),
  byte_size: integer("byte_size"),
  sha256: text("sha256"),
  ext: text("ext").notNull(),
  status: cadUploadStatusEnum("status").notNull().default("uploaded"),
  inngest_event_id: text("inngest_event_id"),
  error_message: text("error_message"),
  thumbnail_source: cadUploadThumbnailSourceEnum("thumbnail_source")
    .notNull()
    .default("none"),
  thumbnail_url: text("thumbnail_url"),
  force_rename: boolean("force_rename").notNull().default(false),
  replace_image: boolean("replace_image").notNull().default(false),
  uploaded_by: text("uploaded_by"),
  geometry_snapshot: jsonb("geometry_snapshot"),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  index("cad_uploads_global_sku_idx").on(table.global_sku),
  index("cad_uploads_status_idx").on(table.status),
]);

export const product_bom_draft = pgTable(
  "product_bom_draft",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    parent_sku: text("parent_sku")
      .notNull()
      .references(() => sku_mappings.global_sku, {
        onUpdate: "cascade",
        onDelete: "cascade",
      }),
    child_sku: text("child_sku")
      .notNull()
      .references(() => sku_mappings.global_sku, {
        onUpdate: "cascade",
        onDelete: "restrict",
      }),
    quantity: numeric("quantity", { precision: 12, scale: 4 }).notNull(),
    scrap_factor: numeric("scrap_factor", { precision: 12, scale: 4 })
      .notNull()
      .default("1.0000"),
    unit_of_measure: text("unit_of_measure").notNull(),
    status: recipeReviewStatusEnum("status")
      .notNull()
      .default("draft_pending_review"),
    source: recipeSourceEnum("source").notNull().default("heuristic"),
    notes: text("notes"),
    /** Structured cut pieces — mirrors live product_bom.cut_list (no JSON trailer). */
    cut_list: jsonb("cut_list")
      .$type<
        Array<{
          role: string;
          profile: string;
          lengthIn: number;
          endA: number | null;
          endB: number | null;
          qtyEa: number;
          lengthConvention: string;
          sourceName: string;
          confidence: string;
          drawingPartNumber: string | null;
        }>
      >()
      .notNull()
      .default([]),
    reviewed_by: text("reviewed_by"),
    reviewed_at: timestamp("reviewed_at"),
    created_at: timestamp("created_at").defaultNow().notNull(),
    updated_at: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("product_bom_draft_parent_child_uidx").on(
      table.parent_sku,
      table.child_sku,
    ),
    index("product_bom_draft_parent_sku_idx").on(table.parent_sku),
    index("product_bom_draft_status_idx").on(table.status),
  ],
);

export const item_operations_draft = pgTable("item_operations_draft", {
  id: uuid("id").defaultRandom().primaryKey(),
  item_sku: text("item_sku")
    .notNull()
    .references(() => sku_mappings.global_sku, {
      onUpdate: "cascade",
      onDelete: "cascade",
    }),
  work_center: varchar("work_center", { length: 120 }).notNull(),
  sequence: integer("sequence").notNull().default(10),
  setup_time_mins: numeric("setup_time_mins", { precision: 12, scale: 4 }),
  run_time_mins: numeric("run_time_mins", { precision: 12, scale: 4 }),
  status: recipeReviewStatusEnum("status")
    .notNull()
    .default("draft_pending_review"),
  source: recipeSourceEnum("source").notNull().default("heuristic"),
  notes: text("notes"),
  reviewed_by: text("reviewed_by"),
  reviewed_at: timestamp("reviewed_at"),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  index("item_operations_draft_item_sku_idx").on(table.item_sku),
]);

/** Derived factory progress mirrored from Katana (Phase 15). Enforced in TS, not SQL. */
export const FACTORY_STAGES = ["in_production", "build_complete", "ready_to_ship", "delivered"] as const;
export type FactoryStage = (typeof FACTORY_STAGES)[number];

/**
 * Phase 15 (0057) reverse-flow mirror columns, shared by `order_intake` and `custom_build_jobs`.
 * A function so each table gets its own column instances.
 */
function katanaReverseFlowColumns() {
  return {
    katana_so_status: text("katana_so_status"),
    katana_production_status: text("katana_production_status"),
    katana_mo_done_ids: jsonb("katana_mo_done_ids").$type<number[] | null>(),
    factory_stage: text("factory_stage").$type<FactoryStage | null>(),
    katana_status_synced_at: timestamp("katana_status_synced_at", { withTimezone: true }),
    ghl_stage_pushed: text("ghl_stage_pushed").$type<FactoryStage | null>(),
    ghl_stage_pushed_at: timestamp("ghl_stage_pushed_at", { withTimezone: true }),
    /** Compare-and-set ordering token for the status mirror (never a financial key). */
    katana_status_observed_at: timestamp("katana_status_observed_at", { withTimezone: true }),
  };
}

/** Header for a custom build factory order, created from a designer's PDF. */
export const custom_build_jobs = pgTable(
  "custom_build_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    client_slug: text("client_slug").notNull(),
    display_name: text("display_name").notNull(),
    ghl_opportunity_id: text("ghl_opportunity_id").unique(),
    architect_name: text("architect_name"),
    designer_name: text("designer_name"),
    packet_storage_path: text("packet_storage_path"),
    created_by: text("created_by").notNull(),
    katana_sales_order_id: integer("katana_sales_order_id"),
    katana_order_no: text("katana_order_no"),
    katana_mo_ids: jsonb("katana_mo_ids"),
    ghl_sync_hash: text("ghl_sync_hash"),
    ghl_synced_at: timestamp("ghl_synced_at", { withTimezone: true }),
    ...katanaReverseFlowColumns(),
    created_at: timestamp("created_at").defaultNow().notNull(),
    updated_at: timestamp("updated_at").defaultNow().notNull(),
  }
);

/** Child items for a custom build job, tracking individual custom SKUs under an opportunity. */
export const custom_build_job_items = pgTable(
  "custom_build_job_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    job_id: uuid("job_id")
      .notNull()
      .references(() => custom_build_jobs.id, { onDelete: "restrict" }),
    global_sku: text("global_sku")
      .notNull()
      .unique()
      .references(() => sku_mappings.global_sku, { onUpdate: "cascade", onDelete: "restrict" }),
    quantity: integer("quantity").notNull().default(1),
    design_status: text("design_status").notNull().default("awaiting_cad"),
    cad_upload_id: uuid("cad_upload_id")
      .references(() => cad_uploads.id, { onDelete: "set null" }),
    finalized_dossier_hash: text("finalized_dossier_hash"),
    finalized_at: timestamp("finalized_at", { withTimezone: true }),
    finalized_by: text("finalized_by"),
    katana_sales_order_row_id: integer("katana_sales_order_row_id"),
    katana_mo_id: integer("katana_mo_id"),
    released_at: timestamp("released_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("custom_build_job_items_job_idx").on(table.job_id),
    check("custom_build_job_items_quantity_positive", sql`${table.quantity} > 0`),
  ],
).enableRLS();

export const skuMappingsRelations = relations(sku_mappings, ({ many }) => ({
  bomAsParent: many(product_bom, { relationName: "bom_parent" }),
  bomAsChild: many(product_bom, { relationName: "bom_child" }),
  operations: many(item_operations),
}));

export const productBomRelations = relations(product_bom, ({ one }) => ({
  parent: one(sku_mappings, {
    fields: [product_bom.parent_sku],
    references: [sku_mappings.global_sku],
    relationName: "bom_parent",
  }),
  child: one(sku_mappings, {
    fields: [product_bom.child_sku],
    references: [sku_mappings.global_sku],
    relationName: "bom_child",
  }),
}));

export const itemOperationsRelations = relations(item_operations, ({ one }) => ({
  item: one(sku_mappings, {
    fields: [item_operations.item_sku],
    references: [sku_mappings.global_sku],
  }),
}));

export const productBomDraftRelations = relations(
  product_bom_draft,
  ({ one }) => ({
    parent: one(sku_mappings, {
      fields: [product_bom_draft.parent_sku],
      references: [sku_mappings.global_sku],
      relationName: "bom_draft_parent",
    }),
    child: one(sku_mappings, {
      fields: [product_bom_draft.child_sku],
      references: [sku_mappings.global_sku],
      relationName: "bom_draft_child",
    }),
  }),
);

export const itemOperationsDraftRelations = relations(
  item_operations_draft,
  ({ one }) => ({
    item: one(sku_mappings, {
      fields: [item_operations_draft.item_sku],
      references: [sku_mappings.global_sku],
    }),
  }),
);

/**
 * Raw materials catalog — Katana materials, fabrics, powder, aluminum, etc.
 * `sku` must exist on the hub (`sku_mappings`) so BOM children stay consistent.
 */
export const raw_materials_catalog = pgTable("raw_materials_catalog", {
  id: uuid("id").defaultRandom().primaryKey(),
  sku: text("sku")
    .notNull()
    .unique()
    .references(() => sku_mappings.global_sku, {
      onUpdate: "cascade",
      onDelete: "restrict",
    }),
  name: text("name").notNull().default(""),
  category: text("category").notNull().default(""),
  unit_of_measure: text("unit_of_measure").notNull().default("ea"),
  cost_per_unit: numeric("cost_per_unit", { precision: 12, scale: 4 }),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

/** SketchUp / CAD intake lifecycle (MDM quarantine gate). */
export const productIntakeStatusEnum = pgEnum("product_intake_status", [
  "quarantined",
  "approved",
  "rejected",
  "superseded",
]);

export type ProductIntakeStatus =
  (typeof productIntakeStatusEnum.enumValues)[number];

/**
 * Validated SketchUp exports awaiting human MSRP/SEO review.
 * Invalid payloads never insert — Zod rejects at the webhook gateway.
 */
export const product_intake = pgTable("product_intake", {
  export_id: uuid("export_id").primaryKey(),
  status: productIntakeStatusEnum("status").notNull().default("quarantined"),
  raw_payload: jsonb("raw_payload").notNull(),
  zod_issues: jsonb("zod_issues").$type<unknown[] | null>(),
  proposed_sku: varchar("proposed_sku", { length: 120 }),
  created_by: varchar("created_by", { length: 255 }),
  reject_reason: text("reject_reason"),
  /** OCC token — bumped on every status mutation. */
  version: integer("version").notNull().default(1),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

/** GHL Produce Factory Order lifecycle (human SKU triage, then Katana). */
export const orderIntakeStatusEnum = pgEnum("order_intake_status", [
  "received",
  "approved",
  "pushed",
  "failed",
  "rejected",
]);

export type OrderIntakeStatus =
  (typeof orderIntakeStatusEnum.enumValues)[number];

export type OrderIntakeMappedLine = {
  finSku: string;
  fabricSku: string;
  quantity: number;
};

/** Present only after Katana accepts the hold line change. `applied` blocks a second deduct. */
export type OrderIntakeHoldRelief = {
  fabricSku: string;
  holdRowId: number;
  yardsBefore: number;
  yardsRelieved: number;
  applied: boolean;
};

/**
 * GHL opportunities waiting for a person to map FIN-* and FAB-* SKUs.
 * Invalid payloads never insert — Zod rejects at the webhook gateway.
 * Uniqueness is the GHL opportunity id.
 */
export const order_intake = pgTable(
  "order_intake",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ghl_opportunity_id: text("ghl_opportunity_id").notNull().unique(),
    status: orderIntakeStatusEnum("status").notNull().default("received"),
    raw_payload: jsonb("raw_payload").notNull(),
    zod_issues: jsonb("zod_issues").$type<unknown[] | null>(),
    contact_name: text("contact_name"),
    contact_email: text("contact_email"),
    stage_name: text("stage_name"),
    mapped_lines: jsonb("mapped_lines").$type<OrderIntakeMappedLine[] | null>(),
    katana_customer_id: integer("katana_customer_id"),
    katana_sales_order_id: integer("katana_sales_order_id"),
    katana_order_no: text("katana_order_no"),
    katana_mo_ids: jsonb("katana_mo_ids").$type<number[] | null>(),
    hold_relief: jsonb("hold_relief").$type<OrderIntakeHoldRelief[] | null>(),
    /** OCC token — bumped on every triage mutation. */
    version: integer("version").notNull().default(1),
    last_error: text("last_error"),
    ...katanaReverseFlowColumns(),
    created_at: timestamp("created_at").defaultNow().notNull(),
    updated_at: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [index("order_intake_status_idx").on(table.status)],
);

/** Showroom smart hold. 14 days from creation, extendable. Terminals are released and converted. */
export const inventoryHoldStatusEnum = pgEnum("inventory_hold_status", [
  "active",
  "releasing",
  "released",
  "converting",
  "converted",
]);

export type InventoryHoldStatus =
  (typeof inventoryHoldStatusEnum.enumValues)[number];

/** Null while the row is active, converting, or converted. */
export const inventoryHoldReleaseReasonEnum = pgEnum(
  "inventory_hold_release_reason",
  ["expired", "lost", "abandoned", "manual"],
);

export type InventoryHoldReleaseReason =
  (typeof inventoryHoldReleaseReasonEnum.enumValues)[number];

/**
 * Reservation ledger for showroom holds. Katana has no temporary hold, so
 * each row points at a HOLD- sales order. The browser never queries this table.
 */
export const inventory_holds = pgTable(
  "inventory_holds",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    katana_variant_id: integer("katana_variant_id").notNull(),
    sku: text("sku").notNull(),
    qty: numeric("qty", { precision: 12, scale: 4 }).notNull(),
    /** Rep who owns the hold. GHL user id, or the Supabase user id for a direct login. */
    ghl_user_id: varchar("ghl_user_id", { length: 128 }).notNull(),
    ghl_user_name: text("ghl_user_name").notNull(),
    ghl_user_email: text("ghl_user_email"),
    ghl_contact_id: text("ghl_contact_id").notNull(),
    ghl_opportunity_id: text("ghl_opportunity_id").notNull(),
    ghl_opportunity_name: text("ghl_opportunity_name").notNull(),
    note: text("note").notNull(),
    expires_at: timestamp("expires_at", { withTimezone: true })
      .notNull()
      .default(sql`(now() + interval '14 days')`),
    /** Set when the 48-hour warning is delivered. Cleared on extend. */
    warning_sent_at: timestamp("warning_sent_at", { withTimezone: true }),
    status: inventoryHoldStatusEnum("status").notNull().default("active"),
    release_reason: inventoryHoldReleaseReasonEnum("release_reason"),
    released_by: text("released_by"),
    released_at: timestamp("released_at", { withTimezone: true }),
    katana_dummy_so_id: integer("katana_dummy_so_id").notNull().unique(),
    katana_sales_order_row_id: integer("katana_sales_order_row_id"),
    order_no: text("order_no").notNull().unique(),
    conversion_order_intake_id: uuid("conversion_order_intake_id").references(
      () => order_intake.id,
    ),
    converted_katana_so_id: integer("converted_katana_so_id"),
    converted_order_no: text("converted_order_no"),
    last_error: text("last_error"),
    created_at: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("inventory_holds_status_expires_idx").on(table.status, table.expires_at),
    index("inventory_holds_opportunity_status_idx").on(
      table.ghl_opportunity_id,
      table.status,
    ),
    index("inventory_holds_variant_status_idx").on(
      table.katana_variant_id,
      table.status,
    ),
    check("inventory_holds_qty_positive", sql`${table.qty} > 0`),
  ],
);

/** Commercial document statuses. Phase 1 writes `draft` and `void`. */
export const quoteStatusEnum = pgEnum("quote_status", [
  "draft",
  "sent",
  "deposit_paid",
  "paid",
  "converted",
  "void",
  "expired",
]);

export type QuoteStatus = (typeof quoteStatusEnum.enumValues)[number];

export const quoteLineKindEnum = pgEnum("quote_line_kind", [
  "stock_hold",
  "configured",
  "custom",
]);

export type QuoteLineKind = (typeof quoteLineKindEnum.enumValues)[number];

export const distanceSourceEnum = pgEnum("distance_source", [
  "geocode",
  "manual_override",
]);

export type DistanceSource = (typeof distanceSourceEnum.enumValues)[number];

export const freightMethodEnum = pgEnum("freight_method", [
  "LOCAL_WHITE_GLOVE",
  "INTERNAL_FLEET",
  "INTERNAL_FLEET_CURBSIDE",
  "INTERNAL_FLEET_WHITE_GLOVE",
  "INTERNAL_FLEET_FLAT_RATE",
  "PRIORITY1_LTL",
]);

export type FreightMethodColumn = (typeof freightMethodEnum.enumValues)[number];

export const quoteOverrideFieldEnum = pgEnum("quote_override_field", [
  "freight_total",
  "promise_date",
  "distance_miles",
  "hold_expires_at",
]);

export type QuoteOverrideField = (typeof quoteOverrideFieldEnum.enumValues)[number];

/**
 * One commercial document per open GoHighLevel opportunity.
 * Walk-in estimates leave the opportunity, contact, and name null until a
 * GoHighLevel opportunity exists. `current_revision_id` points at the live
 * sent revision. The browser never queries this table.
 */
export const quotes = pgTable(
  "quotes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ghl_opportunity_id: text("ghl_opportunity_id"),
    ghl_contact_id: text("ghl_contact_id"),
    ghl_opportunity_name: text("ghl_opportunity_name"),
    ghl_user_id: varchar("ghl_user_id", { length: 128 }).notNull(),
    ghl_user_name: text("ghl_user_name").notNull(),
    ghl_user_email: text("ghl_user_email"),
    customer_name: text("customer_name"),
    customer_email: text("customer_email"),
    bill_to_address: text("bill_to_address"),
    ship_to_address: text("ship_to_address"),
    status: quoteStatusEnum("status").notNull().default("draft"),
    version: integer("version").notNull().default(1),
    dest_zip: char("dest_zip", { length: 5 }),
    distance_miles: numeric("distance_miles", { precision: 8, scale: 2 }),
    distance_source: distanceSourceEnum("distance_source"),
    packed_height_in: numeric("packed_height_in", { precision: 6, scale: 2 })
      .notNull()
      .default("40.00"),
    merchandise_total: numeric("merchandise_total", { precision: 12, scale: 2 }),
    discount_amount: numeric("discount_amount", { precision: 12, scale: 2 })
      .notNull()
      .default("0"),
    discount_type: varchar("discount_type", { length: 16 }).notNull().default("FLAT"),
    tax_amount: numeric("tax_amount", { precision: 12, scale: 2 })
      .notNull()
      .default("0"),
    freight_method: freightMethodEnum("freight_method"),
    freight_total: numeric("freight_total", { precision: 12, scale: 2 }),
    calculated_freight_total: numeric("calculated_freight_total", {
      precision: 12,
      scale: 2,
    }),
    freight_snapshot: jsonb("freight_snapshot"),
    freight_input_hash: char("freight_input_hash", { length: 64 }),
    freight_quoted_at: timestamp("freight_quoted_at", { withTimezone: true }),
    freight_error: text("freight_error"),
    selected_carrier_code: text("selected_carrier_code"),
    freight_override_id: uuid("freight_override_id").references(
      (): AnyPgColumn => quote_overrides.id,
      { onDelete: "set null" },
    ),
    executed_by: date("executed_by").notNull(),
    promise_date: date("promise_date"),
    calculated_promise_date: date("calculated_promise_date"),
    promise_truck_code: text("promise_truck_code"),
    promise_formula: text("promise_formula"),
    promise_calculated_at: timestamp("promise_calculated_at", {
      withTimezone: true,
    }),
    promise_error: text("promise_error"),
    promise_override_id: uuid("promise_override_id").references(
      (): AnyPgColumn => quote_overrides.id,
      { onDelete: "set null" },
    ),
    deposit_pct: numeric("deposit_pct", { precision: 5, scale: 2 }),
    current_revision_id: uuid("current_revision_id").references(
      (): AnyPgColumn => quote_revisions.id,
      { onDelete: "set null" },
    ),
    order_intake_id: uuid("order_intake_id").references(() => order_intake.id),
    katana_sales_order_id: integer("katana_sales_order_id"),
    katana_order_no: text("katana_order_no"),
    commercial_conflict: text("commercial_conflict"),
    void_reason: text("void_reason"),
    ghl_sync_error: text("ghl_sync_error"),
    created_at: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("quotes_open_opportunity_uidx")
      .on(table.ghl_opportunity_id)
      .where(sql`${table.status} in ('draft', 'sent')`),
    index("quotes_opportunity_idx").on(table.ghl_opportunity_id),
    check(
      "quotes_packed_height_band",
      sql`${table.packed_height_in} >= 36 and ${table.packed_height_in} <= 45`,
    ),
    check(
      "quotes_discount_type",
      sql`${table.discount_type} in ('PERCENTAGE', 'FLAT')`,
    ),
    check(
      "quotes_discount_amount_nonnegative",
      sql`${table.discount_amount} >= 0`,
    ),
    check("quotes_tax_amount_nonnegative", sql`${table.tax_amount} >= 0`),
  ],
);

/** SKU lines on a quote. Freight is a header total, not a line. */
export const quote_line_items = pgTable(
  "quote_line_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    quote_id: uuid("quote_id")
      .notNull()
      .references(() => quotes.id, { onDelete: "cascade" }),
    line_no: integer("line_no").notNull(),
    line_kind: quoteLineKindEnum("line_kind").notNull(),
    sku: text("sku").notNull(),
    /** Null on custom lines, which are not catalog or Katana variants. */
    katana_variant_id: integer("katana_variant_id"),
    qty: numeric("qty", { precision: 12, scale: 4 }).notNull(),
    unit_price: numeric("unit_price", { precision: 12, scale: 2 }),
    price_error: text("price_error"),
    description: text("description").notNull(),
    inventory_hold_id: uuid("inventory_hold_id").references(
      () => inventory_holds.id,
    ),
    weight_lb: numeric("weight_lb", { precision: 12, scale: 4 }),
    ltl_class: varchar("ltl_class", { length: 8 }),
    length_in: numeric("length_in", { precision: 12, scale: 4 }),
    width_in: numeric("width_in", { precision: 12, scale: 4 }),
    created_at: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("quote_line_items_quote_line_uidx").on(
      table.quote_id,
      table.line_no,
    ),
    index("quote_line_items_quote_idx").on(table.quote_id),
    index("quote_line_items_hold_idx")
      .on(table.inventory_hold_id)
      .where(sql`${table.inventory_hold_id} is not null`),
    check("quote_line_items_qty_positive", sql`${table.qty} > 0`),
  ],
);

/**
 * Immutable send snapshot. The only update is `voided_at` when a sent
 * quote returns to draft. The browser never queries this table.
 */
export const quote_revisions = pgTable(
  "quote_revisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    quote_id: uuid("quote_id")
      .notNull()
      .references(() => quotes.id, { onDelete: "cascade" }),
    revision_no: integer("revision_no").notNull(),
    payload: jsonb("payload").notNull(),
    merchandise_total: numeric("merchandise_total", {
      precision: 12,
      scale: 2,
    }).notNull(),
    freight_total: numeric("freight_total", { precision: 12, scale: 2 }).notNull(),
    deposit_pct: numeric("deposit_pct", { precision: 5, scale: 2 }).notNull(),
    amount_due: numeric("amount_due", { precision: 12, scale: 2 }).notNull(),
    voided_at: timestamp("voided_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("quote_revisions_quote_revision_uidx").on(
      table.quote_id,
      table.revision_no,
    ),
  ],
);

/**
 * Insert-only manager overrides. A later row replaces the shown value.
 * The browser never queries this table.
 */
export const quote_overrides = pgTable(
  "quote_overrides",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    quote_id: uuid("quote_id")
      .notNull()
      .references(() => quotes.id, { onDelete: "cascade" }),
    field: quoteOverrideFieldEnum("field").notNull(),
    inventory_hold_id: uuid("inventory_hold_id").references(
      () => inventory_holds.id,
    ),
    calculated_value: text("calculated_value").notNull(),
    override_value: text("override_value"),
    reason: text("reason").notNull(),
    actor_id: uuid("actor_id").notNull(),
    actor_role: text("actor_role").notNull(),
    created_at: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("quote_overrides_quote_idx").on(table.quote_id),
    check(
      "quote_overrides_reason_length",
      sql`char_length(${table.reason}) between 1 and 500`,
    ),
    check(
      "quote_overrides_actor_role",
      sql`${table.actor_role} in ('Ops_Manager', 'SuperAdmin')`,
    ),
  ],
);

/**
 * One measured dock-to-ZIP distance. Reused for 30 days.
 * A manager mile override is stored on the quote, not in this cache.
 */
export const dock_distances = pgTable(
  "dock_distances",
  {
    dest_zip: char("dest_zip", { length: 5 }).primaryKey(),
    origin_zip: char("origin_zip", { length: 5 }).notNull().default("85260"),
    distance_miles: numeric("distance_miles", { precision: 8, scale: 2 }).notNull(),
    source: text("source").notNull().default("geocode"),
    fetched_at: timestamp("fetched_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check("dock_distances_miles_nonnegative", sql`${table.distance_miles} >= 0`),
    check("dock_distances_source_geocode", sql`${table.source} = 'geocode'`),
  ],
);

/**
 * Priority1 / fleet plan keyed by the freight input hash.
 * Success rows last 20 minutes. Failure rows last 60 seconds.
 */
export const freight_rate_cache = pgTable("freight_rate_cache", {
  input_hash: char("input_hash", { length: 64 }).primaryKey(),
  dest_zip: char("dest_zip", { length: 5 }).notNull(),
  plan: jsonb("plan"),
  error: text("error"),
  expires_at: timestamp("expires_at", { withTimezone: true }).notNull(),
  created_at: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

/** Outbound catalog fan-out status per hub SKU × spoke. */
export const channelSyncStatusEnum = pgEnum("channel_sync_status", [
  "pending",
  "success",
  "failed",
]);

export type ChannelSyncStatus =
  (typeof channelSyncStatusEnum.enumValues)[number];

export const channelSyncChannelEnum = pgEnum("channel_sync_channel", [
  "katana",
  "woocommerce",
  "clover",
]);

export type ChannelSyncChannel =
  (typeof channelSyncChannelEnum.enumValues)[number];

export const channel_sync = pgTable(
  "channel_sync",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    global_sku: text("global_sku")
      .notNull()
      .references(() => sku_mappings.global_sku, {
        onUpdate: "cascade",
        onDelete: "cascade",
      }),
    channel: channelSyncChannelEnum("channel").notNull(),
    external_id: varchar("external_id", { length: 255 }),
    status: channelSyncStatusEnum("status").notNull().default("pending"),
    last_error: text("last_error"),
    /** SHA-256 of spoke payload; success + matching hash → Inngest step no-op. */
    payload_hash: varchar("payload_hash", { length: 64 }),
    created_at: timestamp("created_at").defaultNow().notNull(),
    updated_at: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("channel_sync_sku_channel_uidx").on(
      table.global_sku,
      table.channel,
    ),
  ],
);

/**
 * Idempotent ingress log for async webhook / queue processing.
 */
export const incoming_webhooks = pgTable("incoming_webhooks", {
  id: uuid("id").defaultRandom().primaryKey(),
  source: text("source", {
    enum: ["woocommerce", "ghl", "cad_convert", "katana", "clover"],
  }).notNull(),
  event_name: text("event_name").notNull(),
  idempotency_key: text("idempotency_key").notNull().unique(),
  payload: jsonb("payload").notNull(),
  status: text("status", {
    enum: ["received", "processed", "failed", "duplicate"],
  })
    .notNull()
    .default("received"),
  error_message: text("error_message"),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

/** Dead-letter for webhook payloads that fail Zod SKU validation. */
export const quarantined_orders = pgTable("quarantined_orders", {
  id: serial("id").primaryKey(),
  source: text("source", { enum: ["woocommerce", "ghl"] }).notNull(),
  external_id: text("external_id").notNull(),
  raw_payload: jsonb("raw_payload").notNull(),
  issues: jsonb("issues").notNull(),
  status: text("status", {
    enum: ["pending_review", "post_payment_edit", "resolved", "discarded"],
  })
    .default("pending_review")
    .notNull(),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

/** Local Katana MO index — unique external_ref for retry idempotency. */
export const katana_mo_records = pgTable("katana_mo_records", {
  id: serial("id").primaryKey(),
  external_ref: text("external_ref").notNull().unique(),
  katana_mo_id: text("katana_mo_id").notNull(),
  status: text("status").notNull(),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

/** Registered CC Patio operators (@ccpatio.com) for PIM dictionary access. */
export const pim_operators = pgTable("pim_operators", {
  email: text("email").primaryKey(),
  display_name: text("display_name").notNull(),
  registered_at: timestamp("registered_at").defaultNow().notNull(),
  last_seen_at: timestamp("last_seen_at").defaultNow().notNull(),
});

/** Field-level audit trail — who changed what on which SKU. */
export const pim_audit_log = pgTable("pim_audit_log", {
  id: uuid("id").defaultRandom().primaryKey(),
  operator_email: text("operator_email").notNull(),
  operator_name: text("operator_name"),
  global_sku: text("global_sku"),
  action: text("action").notNull(),
  field: text("field"),
  old_value: text("old_value"),
  new_value: text("new_value"),
  created_at: timestamp("created_at").defaultNow().notNull(),
});

/** Staff feedback and task notes, tied to a SKU and panel context. */
export const staff_notes = pgTable("staff_notes", {
  id: uuid("id").defaultRandom().primaryKey(),
  global_sku: text("global_sku"),
  panel_location: text("panel_location").notNull(),
  operator_email: text("operator_email").notNull(),
  note: text("note").notNull(),
  is_urgent: boolean("is_urgent").notNull().default(false),
  status: text("status", { enum: ["pending", "acknowledged", "completed"] })
    .notNull()
    .default("pending"),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

/** Mission Control RBAC — maps auth.users UUID to an application role. */
export const user_roles = pgTable("user_roles", {
  id: uuid("id").primaryKey(), // Tied to auth.users.id manually or via trigger
  role: userRoleEnum("role").notNull(),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

/**
 * Headless CPQ logistics for a Katana variant: packaged dims, NMFC class,
 * and the PrimeView glTF used by the agency configurator.
 * App access is POSTGRES_URL. Data API roles are revoked in the migration.
 */
export const logistics_profiles = pgTable(
  "logistics_profiles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    katana_variant_id: integer("katana_variant_id").notNull().unique(),
    variant_sku: varchar("variant_sku", { length: 128 }).notNull().unique(),
    length_in: numeric("length_in", { precision: 12, scale: 4 }),
    width_in: numeric("width_in", { precision: 12, scale: 4 }),
    height_in: numeric("height_in", { precision: 12, scale: 4 }),
    weight_lb: numeric("weight_lb", { precision: 12, scale: 4 }),
    ltl_class: varchar("ltl_class", { length: 8 }),
    asset_3d_url: text("asset_3d_url"),
    is_modular_component: boolean("is_modular_component")
      .notNull()
      .default(false),
    /** Calendar days after executed-by before a configured line can ship. Null blocks the promise. */
    lead_time_days: integer("lead_time_days"),
    created_at: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "logistics_profiles_dims_positive",
      sql`(
        (${table.length_in} is null or ${table.length_in} > 0) and
        (${table.width_in} is null or ${table.width_in} > 0) and
        (${table.height_in} is null or ${table.height_in} > 0) and
        (${table.weight_lb} is null or ${table.weight_lb} > 0)
      )`,
    ),
    check(
      "logistics_profiles_ltl_class_known",
      sql`${table.ltl_class} is null or ${table.ltl_class} in ('50', '55', '60', '65', '70', '77.5', '85', '92.5', '100', '110', '125', '150', '175', '200', '250', '300', '400', '500')`,
    ),
    check(
      "logistics_profiles_lead_time_nonnegative",
      sql`${table.lead_time_days} is null or ${table.lead_time_days} >= 0`,
    ),
  ],
);

/**
 * ZIP to delivery zone. Coordinates are filled when a zone row is created.
 * The browser never queries this table.
 */
export const delivery_zones = pgTable(
  "delivery_zones",
  {
    zip5: char("zip5", { length: 5 }).primaryKey(),
    zone_code: text("zone_code").notNull(),
    lat: numeric("lat", { precision: 9, scale: 6 }),
    lng: numeric("lng", { precision: 9, scale: 6 }),
    created_at: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("delivery_zones_zone_code_idx").on(table.zone_code)],
);

/**
 * Truck-day capacity for a zone. A promise reads remaining room and does not book it.
 * The browser never queries this table.
 */
export const delivery_days = pgTable(
  "delivery_days",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    service_date: date("service_date").notNull(),
    truck_code: text("truck_code").notNull(),
    zone_code: text("zone_code").notNull(),
    capacity_stops: integer("capacity_stops").notNull(),
    capacity_weight_lb: numeric("capacity_weight_lb", {
      precision: 12,
      scale: 2,
    }).notNull(),
    stops_booked: integer("stops_booked").notNull().default(0),
    weight_booked_lb: numeric("weight_booked_lb", {
      precision: 12,
      scale: 2,
    })
      .notNull()
      .default("0"),
  },
  (table) => [
    uniqueIndex("delivery_days_truck_day_uidx").on(
      table.service_date,
      table.truck_code,
      table.zone_code,
    ),
    check(
      "delivery_days_capacity_stops_positive",
      sql`${table.capacity_stops} > 0`,
    ),
    check(
      "delivery_days_capacity_weight_positive",
      sql`${table.capacity_weight_lb} > 0`,
    ),
    check(
      "delivery_days_stops_booked_band",
      sql`${table.stops_booked} >= 0 and ${table.stops_booked} <= ${table.capacity_stops}`,
    ),
    check(
      "delivery_days_weight_booked_nonnegative",
      sql`${table.weight_booked_lb} >= 0`,
    ),
  ],
);

export type LogisticsProfile = typeof logistics_profiles.$inferSelect;
export type NewLogisticsProfile = typeof logistics_profiles.$inferInsert;

/**
 * Singleton delivery-fee controls for hybrid fulfillment.
 * id is always 1. App access is POSTGRES_URL.
 * Data API roles are revoked in the migration.
 */
export const logistics_settings = pgTable(
  "logistics_settings",
  {
    id: integer("id").primaryKey().default(1),
    local_white_glove_fee: numeric("local_white_glove_fee", {
      precision: 10,
      scale: 2,
    })
      .notNull()
      .default("150.00"),
    local_radius_miles: integer("local_radius_miles").notNull().default(50),
    fleet_max_radius_miles: integer("fleet_max_radius_miles")
      .notNull()
      .default(500),
    ltl_handling_markup_pct: numeric("ltl_handling_markup_pct", {
      precision: 6,
      scale: 2,
    })
      .notNull()
      .default("15.00"),
    fleet_base_fee: numeric("fleet_base_fee", { precision: 10, scale: 2 }),
    fleet_per_mile: numeric("fleet_per_mile", { precision: 10, scale: 2 }),
    fleet_per_pound: numeric("fleet_per_pound", { precision: 10, scale: 4 }),
    fleet_transit_days: integer("fleet_transit_days").notNull().default(1),
    deposit_pct: numeric("deposit_pct", { precision: 5, scale: 2 })
      .notNull()
      .default("50.00"),
    updated_at: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check("logistics_settings_singleton", sql`${table.id} = 1`),
    check(
      "logistics_settings_fees_nonnegative",
      sql`${table.local_white_glove_fee} >= 0 and ${table.ltl_handling_markup_pct} >= 0`,
    ),
    check(
      "logistics_settings_radii_ordered",
      sql`${table.local_radius_miles} > 0 and ${table.fleet_max_radius_miles} >= ${table.local_radius_miles}`,
    ),
    check(
      "logistics_settings_fleet_fees_nonnegative",
      sql`(
        (${table.fleet_base_fee} is null or ${table.fleet_base_fee} >= 0) and
        (${table.fleet_per_mile} is null or ${table.fleet_per_mile} >= 0) and
        (${table.fleet_per_pound} is null or ${table.fleet_per_pound} >= 0)
      )`,
    ),
    check(
      "logistics_settings_fleet_transit_nonnegative",
      sql`${table.fleet_transit_days} >= 0`,
    ),
    check(
      "logistics_settings_deposit_pct_band",
      sql`${table.deposit_pct} > 0 and ${table.deposit_pct} <= 100`,
    ),
  ],
);

export type LogisticsSettingsRow = typeof logistics_settings.$inferSelect;
export type NewLogisticsSettingsRow = typeof logistics_settings.$inferInsert;

/** Mission Control Vault — encrypted API keys for vendors. */
export const vendor_credentials = pgTable("vendor_credentials", {
  id: uuid("id").defaultRandom().primaryKey(),
  service_name: varchar("service_name", { length: 255 }).notNull().unique(), // e.g. 'katana', 'woocommerce'
  encrypted_token: text("encrypted_token").notNull(), // pgsodium transparent encryption target
  updated_by: uuid("updated_by").references(() => user_roles.id),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

/**
 * E-Commerce roster (Master Catalog blueprint) — one row per Katana roster
 * product name whose hub SKU exists in sku_mappings. A hub SKU can back several
 * listings (e.g. FIN-TJM-MIS), so global_sku is a non-unique FK and identity is
 * the uuid `id`. product_name is the raw workbook name (NOT normalized: two
 * armless-sofa names differ only by whitespace and carry different prices) and
 * is the seed upsert target.
 */
export const ecommerce_listings = pgTable(
  "ecommerce_listings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    global_sku: text("global_sku")
      .notNull()
      .references(() => sku_mappings.global_sku, { onUpdate: "cascade" }),
    /**
     * Storefront WooCommerce SKU (1:1 with purchasable CSV SKU). Distinct from
     * `global_sku` / Katana canonical so Resale family buckets (Kindle, Tenjam,
     * BAR/CNT aliases) never overwrite each other's aluminum_msrp or approval.
     */
    woo_sku: text("woo_sku"),
    /** Workbook Original Name / Memo (raw). */
    product_name: text("product_name").notNull(),
    /**
     * Operator / clean storefront title (verbatim). Prefer over TitleCasing product_name.
     * Additive catalog-dims-pills phase — never clobber workbook product_name uniqueness.
     */
    storefront_display_title: text("storefront_display_title"),
    /** Field keys locked by Mia/Rob UI saves — hydrate scripts must skip these. */
    operator_locked_fields: jsonb("operator_locked_fields")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    product_archetype: text("product_archetype"),
    geometry_shape: text("geometry_shape"),
    /** Grid price (steel frame). Edited here, not on finished_goods_catalog. */
    steel_msrp: numeric("steel_msrp", { precision: 10, scale: 2 }),
    legacy_base_sku: text("legacy_base_sku"),
    /** True when another listing uses the same legacy base SKU. */
    legacy_sku_shared: boolean("legacy_sku_shared").notNull().default(false),
    /** True when another listing uses the same canonical hub SKU. */
    canonical_sku_shared: boolean("canonical_sku_shared")
      .notNull()
      .default(false),
    product_url: text("product_url"),
    /** 'row' | 'sibling' | 'missing' */
    url_source: text("url_source").notNull().default("missing"),
    /** True once an operator saved product_url inline; the seed must keep it. */
    url_operator_set: boolean("url_operator_set").notNull().default(false),
    /** True once an operator saved legacy_base_sku inline; the seed must keep it. */
    legacy_operator_set: boolean("legacy_operator_set").notNull().default(false),
    /** Product-type facet (workbook Drawing section header). */
    drawing_section: text("drawing_section").notNull(),
    collection_label: text("collection_label").notNull(),
    aluminum_msrp: numeric("aluminum_msrp", { precision: 10, scale: 2 }),
    marketing_description: text("marketing_description"),
    construction_details: text("construction_details"),
    /**
     * Optional Mia-authored callout rendered beneath the Woo product title
     * (e.g. `Back Height: 31"`). Blank/null by default; never required.
     */
    subheader_text: text("subheader_text"),
    seo_title: text("seo_title"),
    seo_description: text("seo_description"),
    slug: text("slug"),
    tags: jsonb("tags").$type<string[]>().notNull().default([]),
    sheet_order: integer("sheet_order").notNull(),
    sale_price: numeric("sale_price", { precision: 10, scale: 2 }),
    sale_ends_at: timestamp("sale_ends_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    archived_at: timestamp("archived_at"),
    updated_at: timestamp("updated_at").defaultNow().notNull(),
    /** Native 3D slots (phase 3d-glb-and-hires-swatch-studio). Never sent in Woo images[]. */
    model_3d_glb_url: text("model_3d_glb_url"),
    model_3d_usdz_url: text("model_3d_usdz_url"),
    model_3d_poster_url: text("model_3d_poster_url"),
    model_3d_material_slots: jsonb("model_3d_material_slots")
      .$type<unknown[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    model_3d_file_size: integer("model_3d_file_size"),
    model_3d_uploaded_by: text("model_3d_uploaded_by"),
    model_3d_updated_at: timestamp("model_3d_updated_at", { withTimezone: true }),
    /** Gallery / lifestyle renders (ordered public URLs). Additive intake-media phase. */
    gallery_image_urls: jsonb("gallery_image_urls")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** Supabase CDN product video (.mp4 / .webm). */
    product_video_url: text("product_video_url"),
    /** Optional external YouTube / Vimeo URL. */
    product_video_external_url: text("product_video_external_url"),
    /** Intake certification timestamp (null = not yet certified via Tab 1). */
    media_certified_at: timestamp("media_certified_at", { withTimezone: true }),
    media_certified_by: text("media_certified_by"),
    /** Storefront Add-Ons assigned to this listing (Strike D schema for Strike E UI/Woo). */
    assigned_addons: jsonb("assigned_addons")
      .$type<Array<{ addonSku: string; enabled: boolean; priceOverride?: number | null }>>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /**
     * Mint variation axis: `single` | `size` | `arm` | `handed`.
     * Sibling FIN-* rows share a family title; there is no separate variations table.
     */
    variation_kind: text("variation_kind"),
    /**
     * Orientation / arm configuration token for the minted row:
     * `standard` | `LS` | `RS` | `armless` | `with_arms`.
     */
    orientation_mode: text("orientation_mode"),
    /**
     * Storefront launch cohort: `phase_1` | `later` (default `later`).
     * Seeded from workbook E-Commerce=TRUE rows; toggled in Catalog portal.
     * Never mutates prices / descriptions / mia_approved.
     */
    launch_phase: text("launch_phase").notNull().default("later"),
    /**
     * Mia parent-review approval for Phase-1 go-live (migration 0083).
     * `pending` | `approved` | `needs_changes`. Kept in sync with
     * `sku_mappings.attributes.mia_phase1_approved` for grid filters.
     */
    mia_approval_status: text("mia_approval_status").notNull().default("pending"),
    /** Free-form parent notes / comments authored by Mia (or Rob). */
    mia_notes: text("mia_notes"),
    /** Email of last Mia reviewer. */
    mia_reviewed_by: text("mia_reviewed_by"),
    /** Timestamp of last Mia review status / notes save. */
    mia_reviewed_at: timestamp("mia_reviewed_at", { withTimezone: true }),
    /**
     * Soft-inactive twin flag (PR #20 / migration 0084). When false, excluded
     * from phase_1 publish and drafted on Woo (e.g. FIN-BRV-DYB-84X84-RND).
     */
    is_active: boolean("is_active").notNull().default(true),
    /**
     * Optional Hub-managed storefront disclaimer HTML (anti-bulldozer: blank
     * preserves live Woo `_ccpatio_disclaimer_html`).
     */
    storefront_disclaimer_html: text("storefront_disclaimer_html"),
    /** Optional installation / spec PDF URL (Supabase or external). */
    storefront_install_pdf_url: text("storefront_install_pdf_url"),
    /** Optional product FAQs `[{ question, answer }]`. */
    storefront_faqs_json: jsonb("storefront_faqs_json")
      .$type<Array<{ question: string; answer: string }>>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /**
     * Staged CAD lineage pointer (additive 0078). Paper trail from SketchUp
     * upload → visual/BOM approval → storefront / Katana fulfillment.
     */
    cad_asset_lineage_id: uuid("cad_asset_lineage_id"),
    /**
     * PR #45 — isolated Finisher v2.1 candidate governance.
     * Live storefront stays on `legacy_obj` until Approval Studio promotes.
     */
    viewer_3d_engine: text("viewer_3d_engine").notNull().default("legacy_obj"),
    v2_candidate_glb_url: text("v2_candidate_glb_url"),
    v2_candidate_ao_ktx2_url: text("v2_candidate_ao_ktx2_url"),
    v2_candidate_poster_webp_url: text("v2_candidate_poster_webp_url"),
    v2_candidate_sha8: text("v2_candidate_sha8"),
    v2_candidate_status: text("v2_candidate_status").notNull().default("none"),
    v2_gate_a_report_json: jsonb("v2_gate_a_report_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    v2_gate_b_report_json: jsonb("v2_gate_b_report_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    v2_gate_c_report_json: jsonb("v2_gate_c_report_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /**
     * PR #47 — Includes Standard Pillows (Needs Confirmation).
     * Hub-side only until PR #48; 0 automatic Woo writes.
     */
    includes_standard_pillows: boolean("includes_standard_pillows")
      .notNull()
      .default(false),
    standard_pillows_count: integer("standard_pillows_count"),
    standard_pillows_confirmation_status: text(
      "standard_pillows_confirmation_status",
    )
      .notNull()
      .default("needs_confirmation"),
    standard_pillows_confirmed_by: text("standard_pillows_confirmed_by"),
    standard_pillows_confirmed_at: timestamp("standard_pillows_confirmed_at", {
      withTimezone: true,
    }),
    v2_candidate_contact2x2_webp_url: text("v2_candidate_contact2x2_webp_url"),
  },
  (table) => [
    index("ecommerce_listings_global_sku_idx").on(table.global_sku),
    uniqueIndex("ecommerce_listings_product_name_uidx").on(table.product_name),
    /** One live listing per storefront Woo SKU (Phase 1 1:1 contract). */
    uniqueIndex("ecommerce_listings_woo_sku_active_uidx")
      .on(table.woo_sku)
      .where(sql`${table.archived_at} IS NULL AND ${table.woo_sku} IS NOT NULL`),
    /** Slugs are unique among live (non-archived) listings. */
    uniqueIndex("ecommerce_listings_slug_active_uidx")
      .on(table.slug)
      .where(sql`${table.archived_at} IS NULL AND ${table.slug} IS NOT NULL`),
    index("ecommerce_listings_cad_asset_lineage_id_idx").on(table.cad_asset_lineage_id),
  ],
);

/**
 * Roster names whose hub SKU is absent from sku_mappings. Keyed by product_name
 * because several missing names can share one absent hub SKU.
 */
export const ecommerce_roster_gaps = pgTable("ecommerce_roster_gaps", {
  product_name: text("product_name").primaryKey(),
  global_sku: text("global_sku").notNull(),
  reason: text("reason").notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

/**
 * High-res swatch / texture registry for fabrics (FAB-*), powders (PWD-*) and Dekton (DEC-*).
 * Seeded non-destructively; operators upload photoshoot-grade assets via presigned URLs.
 */
export const ecommerce_finish_assets = pgTable(
  "ecommerce_finish_assets",
  {
    sku: text("sku").primaryKey(),
    finish_category: text("finish_category")
      .$type<"fabric" | "powder" | "dekton" | "tenjam" | "ironwood" | "accent">()
      .notNull(),
    display_name: text("display_name").notNull(),
    hex_code: text("hex_code"),
    swatch_thumb_url: text("swatch_thumb_url"),
    texture_2k_url: text("texture_2k_url"),
    normal_map_url: text("normal_map_url"),
    roughness_map_url: text("roughness_map_url"),
    sample_width_in: numeric("sample_width_in", { precision: 10, scale: 3 }),
    sample_height_in: numeric("sample_height_in", { precision: 10, scale: 3 }),
    pattern_repeat_w_in: numeric("pattern_repeat_w_in", { precision: 10, scale: 3 }),
    pattern_repeat_h_in: numeric("pattern_repeat_h_in", { precision: 10, scale: 3 }),
    /** SHA-256 of the uploaded 2048 texture bytes (hex). */
    texture_sha256: text("texture_sha256"),
    /** Studio vs synthetic provenance from high-rez pipeline. */
    source_type: text("source_type").$type<"studio_photo" | "synthetic_fallback">(),
    /** Raw studio filename e.g. Fabrics/PV205084.JPG (null for synthetic). */
    source_filename: text("source_filename"),
    texture_width_px: integer("texture_width_px"),
    texture_height_px: integer("texture_height_px"),
    quality_status: text("quality_status")
      .$type<"placeholder_lowres" | "photoshoot_verified">()
      .notNull()
      .default("placeholder_lowres"),
    uploaded_by: text("uploaded_by"),
    /** Mill / vendor SKU for Katana enrichment (non-blocking). */
    vendor_sku: text("vendor_sku"),
    operator_locked_fields: jsonb("operator_locked_fields")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** PR #44 PBR registry — material class for MeshPhysicalMaterial presets. */
    material_family: text("material_family")
      .$type<
        | "sunbrella_cloth"
        | "ultraleather"
        | "powdercoat_matte"
        | "powdercoat_metallic"
        | "dekton_stone"
        | "tenjam_rotomold_pe"
        | "ironwood_hardwood"
      >()
      .notNull()
      .default("sunbrella_cloth"),
    substrate_id: text("substrate_id").notNull().default("sub_sunbrella_boucle"),
    target_slots: text("target_slots")
      .array()
      .notNull()
      .default(sql`ARRAY['Cushion']::text[]`),
    render_mode: text("render_mode")
      .$type<"textured_ktx2" | "solid_calibrated" | "speckled_pe_ktx2">()
      .notNull()
      .default("textured_ktx2"),
    base_color_srgb_hex: text("base_color_srgb_hex"),
    repeat_inches_x: numeric("repeat_inches_x", { precision: 6, scale: 2 })
      .notNull()
      .default("8.00"),
    repeat_inches_y: numeric("repeat_inches_y", { precision: 6, scale: 2 })
      .notNull()
      .default("8.00"),
    ktx2_1024_url: text("ktx2_1024_url"),
    ktx2_2048_url: text("ktx2_2048_url"),
    ar_fallback_1024_jpg_url: text("ar_fallback_1024_jpg_url"),
    cielab_delta_l95: numeric("cielab_delta_l95", { precision: 5, scale: 2 }),
    cielab_delta_c95: numeric("cielab_delta_c95", { precision: 5, scale: 2 }),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check(
      "ecommerce_finish_assets_finish_category_check",
      sql`${table.finish_category} IN ('fabric','powder','dekton','tenjam','ironwood','accent')`,
    ),
    check(
      "ecommerce_finish_assets_quality_status_check",
      sql`${table.quality_status} IN ('placeholder_lowres','photoshoot_verified')`,
    ),
    check(
      "ecommerce_finish_assets_material_family_check",
      sql`${table.material_family} IN ('sunbrella_cloth','ultraleather','powdercoat_matte','powdercoat_metallic','dekton_stone','tenjam_rotomold_pe','ironwood_hardwood')`,
    ),
    check(
      "ecommerce_finish_assets_render_mode_check",
      sql`${table.render_mode} IN ('textured_ktx2','solid_calibrated','speckled_pe_ktx2')`,
    ),
  ],
);

export type EcommerceFinishAssetRow = typeof ecommerce_finish_assets.$inferSelect;
export type EcommerceListingRow = typeof ecommerce_listings.$inferSelect;
export type EcommerceRosterGapRow = typeof ecommerce_roster_gaps.$inferSelect;

/**
 * Day-1 Storefront Add-Ons registry (migration 0066; ADD-QDR-COR retired in 0073).
 * Links optional WooCommerce add-ons (pillows, covers, umbrella bases, accents)
 * to Katana variant IDs and applicable product archetypes.
 */
export const ecommerce_storefront_addons = pgTable("ecommerce_storefront_addons", {
  addon_sku: text("addon_sku").primaryKey(),
  display_name: text("display_name").notNull(),
  description: text("description").notNull().default(""),
  price_delta: numeric("price_delta", { precision: 10, scale: 2 })
    .notNull()
    .default("0"),
  /** `flat` = price_delta once; `per_arm` = price_delta × product arm count at resolve time. */
  pricing_mode: text("pricing_mode").notNull().default("flat"),
  applicable_archetypes: jsonb("applicable_archetypes")
    .$type<string[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  katana_variant_id: integer("katana_variant_id"),
  katana_matched_sku: text("katana_matched_sku"),
  katana_matched_name: text("katana_matched_name"),
  image_url: text("image_url"),
  /** Optional add-on .glb / .usdz for storefront AR (additive 0076). */
  model_3d_glb_url: text("model_3d_glb_url"),
  model_3d_usdz_url: text("model_3d_usdz_url"),
  /** Staged CAD lineage pointer (additive 0078). */
  cad_asset_lineage_id: uuid("cad_asset_lineage_id"),
  is_active: boolean("is_active").notNull().default(true),
  sort_order: integer("sort_order").notNull().default(0),
  updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("ecommerce_storefront_addons_cad_asset_lineage_id_idx").on(
    table.cad_asset_lineage_id,
  ),
]);

export type EcommerceStorefrontAddonRow = typeof ecommerce_storefront_addons.$inferSelect;

/**
 * Staged SketchUp CAD revisions (migrations 0078 + 0080).
 * Dual-gated: visual_status vs bom_status approve independently.
 * file_sha256 is source_sha256 of raw bytes; duplicate guard is per
 * (canonical_sku, file_sha256) so shared geometry across SKUs is allowed.
 */
export const cad_asset_revisions = pgTable(
  "cad_asset_revisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    canonical_sku: text("canonical_sku").notNull(),
    asset_kind: text("asset_kind").$type<"product" | "addon">().notNull(),
    revision: integer("revision").notNull().default(1),
    file_sha256: text("file_sha256").notNull(),
    source_filename: text("source_filename").notNull(),
    dae_url: text("dae_url"),
    glb_url: text("glb_url"),
    usdz_url: text("usdz_url"),
    render_urls: jsonb("render_urls").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    extracted_bom_json: jsonb("extracted_bom_json").$type<Record<string, unknown> | null>(),
    geometry_digest: text("geometry_digest"),
    bom_digest: text("bom_digest"),
    extractor_version: text("extractor_version"),
    stock_table_version: text("stock_table_version"),
    approved_bom_digest: text("approved_bom_digest"),
    katana_pushed_digest: text("katana_pushed_digest"),
    katana_readback_digest: text("katana_readback_digest"),
    supersedes_revision_id: uuid("supersedes_revision_id").references(
      (): AnyPgColumn => cad_asset_revisions.id,
      { onDelete: "set null" },
    ),
    bom_stale: boolean("bom_stale").notNull().default(false),
    bom_stale_reason: text("bom_stale_reason"),
    visual_status: text("visual_status")
      .$type<"pending" | "approved" | "rejected">()
      .notNull()
      .default("pending"),
    bom_status: text("bom_status")
      .$type<"pending" | "approved" | "rejected">()
      .notNull()
      .default("pending"),
    uploaded_by_email: text("uploaded_by_email"),
    uploaded_by_name: text("uploaded_by_name"),
    approved_visuals_by: text("approved_visuals_by"),
    approved_bom_by: text("approved_bom_by"),
    dim_mismatch_summary: text("dim_mismatch_summary"),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("cad_asset_revisions_sku_revision_uidx").on(
      table.canonical_sku,
      table.revision,
    ),
    uniqueIndex("cad_asset_revisions_sku_file_sha256_uidx").on(
      table.canonical_sku,
      table.file_sha256,
    ),
    index("cad_asset_revisions_canonical_sku_idx").on(table.canonical_sku),
    index("cad_asset_revisions_visual_status_idx").on(table.visual_status),
    index("cad_asset_revisions_bom_status_idx").on(table.bom_status),
    index("cad_asset_revisions_supersedes_revision_id_idx").on(
      table.supersedes_revision_id,
    ),
    index("cad_asset_revisions_bom_stale_idx").on(table.bom_stale),
    index("cad_asset_revisions_geometry_digest_idx").on(table.geometry_digest),
    index("cad_asset_revisions_bom_digest_idx").on(table.bom_digest),
    check(
      "cad_asset_revisions_asset_kind_check",
      sql`${table.asset_kind} IN ('product','addon')`,
    ),
    check(
      "cad_asset_revisions_visual_status_check",
      sql`${table.visual_status} IN ('pending','approved','rejected')`,
    ),
    check(
      "cad_asset_revisions_bom_status_check",
      sql`${table.bom_status} IN ('pending','approved','rejected')`,
    ),
  ],
);

export type CadAssetRevisionRow = typeof cad_asset_revisions.$inferSelect;

/**
 * Flat CAD BOM / cut-list lines (migration 0080). No nested JSONB BOM trees.
 */
export const cad_bom_lines = pgTable(
  "cad_bom_lines",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    revision_id: uuid("revision_id")
      .notNull()
      .references(() => cad_asset_revisions.id, { onDelete: "cascade" }),
    canonical_sku: text("canonical_sku").notNull(),
    line_order: integer("line_order").notNull(),
    part_class: text("part_class").notNull(),
    stock_code: text("stock_code"),
    material_name: text("material_name"),
    quantity: numeric("quantity", { precision: 12, scale: 4 }).notNull().default("1"),
    unit: text("unit").notNull().default("ea"),
    long_point_in: numeric("long_point_in", { precision: 12, scale: 4 }),
    short_point_in: numeric("short_point_in", { precision: 12, scale: 4 }),
    miter_deg_a: numeric("miter_deg_a", { precision: 10, scale: 4 }),
    miter_deg_b: numeric("miter_deg_b", { precision: 10, scale: 4 }),
    miter_face: text("miter_face"),
    handedness: text("handedness"),
    flags_json: jsonb("flags_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    line_digest: text("line_digest"),
    notes: text("notes"),
    review_required: boolean("review_required").notNull().default(false),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("cad_bom_lines_revision_line_order_uidx").on(
      table.revision_id,
      table.line_order,
    ),
    index("cad_bom_lines_revision_id_idx").on(table.revision_id),
    index("cad_bom_lines_canonical_sku_idx").on(table.canonical_sku),
  ],
);

export type CadBomLineRow = typeof cad_bom_lines.$inferSelect;

/** Where a customer document object lives (0097 CHECK `ecommerce_customer_documents_storage_bucket_chk`). */
export type CustomerDocumentStorageBucket = "product-documents" | "product-specs";

/**
 * Shared customer-facing product documents (PDFs) — mounting specs, FAQs/install, care guides.
 * Many-to-many with products via ecommerce_customer_document_products; optional tag/category scopes.
 *
 * ONE model for the table (0071 columns + the Phase 4 / 0097 Docs Center columns), so
 * `db:drift:live` and every introspection tool see a single definition.
 *
 * Pre-0097 safety (ADR-2c.3, §4.5 r3): Drizzle names EVERY modelled column in a bare `select()`,
 * a bare `.returning()` and every insert. Legacy callers therefore read through
 * `CUSTOMER_DOC_CORE_COLUMNS` (the 14 columns of 0071) and insert through the core-column path in
 * `src/server/docs/unified-docs-service.ts`; only Phase 4 code names a 0097 column, and only after
 * the cached `LIMIT 0` probe reports the columns exist. `is_published` keeps its default of true;
 * `/m` drafts insert `false` explicitly (ADR-4.1).
 */
export const ecommerce_customer_documents = pgTable(
  "ecommerce_customer_documents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    title: text("title").notNull(),
    document_type: text("document_type").notNull(),
    storage_path: text("storage_path").notNull(),
    original_filename: text("original_filename").notNull(),
    content_type: text("content_type").notNull().default("application/pdf"),
    byte_size: integer("byte_size").notNull().default(0),
    sort_order: integer("sort_order").notNull().default(0),
    is_published: boolean("is_published").notNull().default(true),
    applicable_tags: jsonb("applicable_tags")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    applicable_categories: jsonb("applicable_categories")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    created_by: text("created_by"),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    // 0097 (Phase 4): Docs Center slugs, versions, collection scope, storage bucket.
    slug: text("slug"),
    version_number: integer("version_number").notNull().default(1),
    supersedes_doc_id: uuid("supersedes_doc_id").references(
      (): AnyPgColumn => ecommerce_customer_documents.id,
    ),
    collection_label: text("collection_label"),
    storage_bucket: text("storage_bucket")
      .$type<CustomerDocumentStorageBucket>()
      .notNull()
      .default("product-documents"),
  },
  (table) => [
    index("ecommerce_customer_documents_type_idx").on(table.document_type),
    index("ecommerce_customer_documents_published_idx").on(table.is_published),
    index("ecommerce_customer_documents_sort_idx").on(table.sort_order),
    uniqueIndex("ecommerce_customer_documents_slug_uidx")
      .on(sql`lower(${table.slug})`)
      .where(sql`${table.slug} is not null`),
    check(
      "ecommerce_customer_documents_storage_bucket_chk",
      sql`${table.storage_bucket} in ('product-documents', 'product-specs')`,
    ),
  ],
);

export type EcommerceCustomerDocumentRow = typeof ecommerce_customer_documents.$inferSelect;

/**
 * The 14 columns of 0071: the ONLY projection legacy (pre-0097-safe) callers may select or return.
 * Never use a bare `select()` / `.returning()` on `ecommerce_customer_documents`.
 */
export const CUSTOMER_DOC_CORE_COLUMNS = {
  id: ecommerce_customer_documents.id,
  title: ecommerce_customer_documents.title,
  document_type: ecommerce_customer_documents.document_type,
  storage_path: ecommerce_customer_documents.storage_path,
  original_filename: ecommerce_customer_documents.original_filename,
  content_type: ecommerce_customer_documents.content_type,
  byte_size: ecommerce_customer_documents.byte_size,
  sort_order: ecommerce_customer_documents.sort_order,
  is_published: ecommerce_customer_documents.is_published,
  applicable_tags: ecommerce_customer_documents.applicable_tags,
  applicable_categories: ecommerce_customer_documents.applicable_categories,
  created_by: ecommerce_customer_documents.created_by,
  created_at: ecommerce_customer_documents.created_at,
  updated_at: ecommerce_customer_documents.updated_at,
};

/** A customer document row read through `CUSTOMER_DOC_CORE_COLUMNS` (0071 columns only). */
export type EcommerceCustomerDocumentCoreRow = Pick<
  EcommerceCustomerDocumentRow,
  keyof typeof CUSTOMER_DOC_CORE_COLUMNS
>;

export const ecommerce_customer_document_products = pgTable(
  "ecommerce_customer_document_products",
  {
    document_id: uuid("document_id")
      .notNull()
      .references(() => ecommerce_customer_documents.id, { onDelete: "cascade" }),
    global_sku: text("global_sku")
      .notNull()
      .references(() => sku_mappings.global_sku, {
        onUpdate: "cascade",
        onDelete: "cascade",
      }),
  },
  (table) => [
    primaryKey({ columns: [table.document_id, table.global_sku] }),
    index("ecommerce_customer_document_products_sku_idx").on(table.global_sku),
  ],
);

/** 0097 (Phase 4): SKUs excluded from a collection-scoped customer document. */
export const collection_document_exclusions = pgTable(
  "collection_document_exclusions",
  {
    doc_id: uuid("doc_id")
      .notNull()
      .references(() => ecommerce_customer_documents.id, { onDelete: "cascade" }),
    global_sku: text("global_sku")
      .notNull()
      .references(() => sku_mappings.global_sku, {
        onUpdate: "cascade",
        onDelete: "cascade",
      }),
    excluded_by_staff_id: uuid("excluded_by_staff_id").references(
      (): AnyPgColumn => hub_staff_members.id,
    ),
    reason: text("reason"),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.doc_id, table.global_sku] })],
).enableRLS();

export type EcommerceCustomerDocumentProductRow =
  typeof ecommerce_customer_document_products.$inferSelect;

/**
 * Tab 1 Intake & Media Studio — finish photoshoot queue (27 raw studio shoots + ad-hoc uploads).
 * Additive only; never drops. Certified rows promote into ecommerce_finish_assets.
 */
export const finish_intake = pgTable(
  "finish_intake",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** Stable staging key e.g. Fabrics/PV205084.JPG */
    source_key: text("source_key").notNull(),
    category_folder: text("category_folder").notNull(),
    original_filename: text("original_filename").notNull(),
    /** Uncropped reference (max 1400px) for Mia visual ID. */
    raw_reference_url: text("raw_reference_url"),
    texture_2048_url: text("texture_2048_url"),
    thumb_512_url: text("thumb_512_url"),
    source_width: integer("source_width"),
    source_height: integer("source_height"),
    crop_x: integer("crop_x"),
    crop_y: integer("crop_y"),
    crop_side_px: integer("crop_side_px"),
    crop_x_norm: numeric("crop_x_norm", { precision: 12, scale: 8 }),
    crop_y_norm: numeric("crop_y_norm", { precision: 12, scale: 8 }),
    crop_side_norm: numeric("crop_side_norm", { precision: 12, scale: 8 }),
    material_class: text("material_class").$type<
      | "sunbrella"
      | "ultraleather"
      | "dekton"
      | "powder"
      | "addon"
      | null
    >(),
    display_name: text("display_name"),
    vendor_sku: text("vendor_sku"),
    material_description: text("material_description"),
    pattern_mode: text("pattern_mode").$type<"solid" | "striped" | null>(),
    repeat_w_in: numeric("repeat_w_in", { precision: 10, scale: 3 }),
    repeat_h_in: numeric("repeat_h_in", { precision: 10, scale: 3 }),
    proposed_sku: text("proposed_sku"),
    canonical_sku: text("canonical_sku"),
    status: text("status")
      .$type<"pending" | "crop_verified" | "classified" | "certified">()
      .notNull()
      .default("pending"),
    texture_sha256: text("texture_sha256"),
    raw_source_file: text("raw_source_file"),
    certified_at: timestamp("certified_at", { withTimezone: true }),
    certified_by: text("certified_by"),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("finish_intake_source_key_uidx").on(table.source_key),
    index("finish_intake_status_idx").on(table.status),
    index("finish_intake_canonical_sku_idx").on(table.canonical_sku),
  ],
);

export type FinishIntakeRow = typeof finish_intake.$inferSelect;

export const productAssetKindEnum = pgEnum("product_asset_kind", [
  "shop_drawing",
  "tear_sheet",
  "assembly",
  "gallery",
  "primary_image",
  "care_guide",
  "warranty",
]);

export type ProductAssetKind = (typeof productAssetKindEnum.enumValues)[number];

export const product_assets = pgTable(
  "product_assets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    global_sku: text("global_sku")
      .notNull()
      .references(() => sku_mappings.global_sku, {
        onUpdate: "cascade",
        onDelete: "cascade",
      }),
    kind: productAssetKindEnum("kind").notNull(),
    storage_path: text("storage_path").notNull(),
    original_filename: text("original_filename").notNull(),
    content_type: text("content_type").notNull(),
    byte_size: integer("byte_size").notNull(),
    revision: integer("revision").notNull().default(1),
    sha256: text("sha256"),
    effective_on: date("effective_on", { mode: 'string' }).defaultNow().notNull(),
    is_current: boolean("is_current").notNull().default(true),
    superseded_at: timestamp("superseded_at"),
    sort_order: integer("sort_order"),
    alt_text: text("alt_text"),
    created_at: timestamp("created_at").defaultNow().notNull(),
    updated_at: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("product_assets_global_sku_idx").on(table.global_sku),
    index("product_assets_kind_idx").on(table.kind),
    // One current revision per (sku, kind) for every kind except gallery.
    uniqueIndex("product_assets_one_current_uidx")
      .on(table.global_sku, table.kind)
      .where(sql`${table.is_current} AND ${table.kind} <> 'gallery'`),
    // Revision numbers are unique per (sku, kind) for every kind except gallery.
    uniqueIndex("product_assets_revision_uidx")
      .on(table.global_sku, table.kind, table.revision)
      .where(sql`${table.kind} <> 'gallery'`),
  ]
);

export type ProductAssetRow = typeof product_assets.$inferSelect;








export const nomenclature_collections = pgTable("nomenclature_collections", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: text("code").notNull().unique(), // ^[A-Z0-9]{2,4}$
  label: text("label").notNull().unique(),
  aliases: text("aliases").array(),
  is_active: boolean("is_active").notNull().default(true),
  created_by: text("created_by"),
  created_at: timestamp("created_at").defaultNow().notNull(),
});

export const nomenclature_categories = pgTable("nomenclature_categories", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: text("code").notNull().unique(), // ^[A-Z0-9]+(-[A-Z0-9]+)*$ max 24
  label: text("label").notNull().unique(),
  aliases: text("aliases").array(),
  is_active: boolean("is_active").notNull().default(true),
  created_by: text("created_by"),
  created_at: timestamp("created_at").defaultNow().notNull(),
});

export const nomenclature_sku_tokens = pgTable("nomenclature_sku_tokens", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: text("code").notNull().unique(), // ^[A-Z0-9-]+$ max 24
  label: text("label").notNull(),
  is_active: boolean("is_active").notNull().default(true),
  created_by: text("created_by"),
  created_at: timestamp("created_at").defaultNow().notNull(),
});

export const thirdPartyFulfillmentEnum = pgEnum("third_party_fulfillment", [
  "showroom_stock",
  "special_order",
]);

export const third_party_sources = pgTable("third_party_sources", {
  global_sku: text("global_sku").primaryKey().references(() => sku_mappings.global_sku, { onUpdate: "cascade", onDelete: "cascade" }),
  vendor_name: text("vendor_name").notNull(),
  vendor_sku: text("vendor_sku").notNull(),
  wholesale_cost: numeric("wholesale_cost", { precision: 12, scale: 4 }).notNull(),
  country_of_origin: text("country_of_origin"),
  fulfillment: thirdPartyFulfillmentEnum("fulfillment"),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

export const shipModeEnum = pgEnum("ship_mode", [
  "ltl",
  "parcel",
  "white_glove_only",
  "not_shipped"
]);

export const catalog_ship_profiles = pgTable("catalog_ship_profiles", {
  global_sku: text("global_sku").primaryKey().references(() => sku_mappings.global_sku, { onUpdate: "cascade", onDelete: "cascade" }),
  length_in: numeric("length_in", { precision: 10, scale: 2 }),
  width_in: numeric("width_in", { precision: 10, scale: 2 }),
  height_in: numeric("height_in", { precision: 10, scale: 2 }),
  weight_lb: numeric("weight_lb", { precision: 10, scale: 2 }),
  dim_weight_lb: numeric("dim_weight_lb", { precision: 10, scale: 2 }),
  billable_weight_lb: numeric("billable_weight_lb", { precision: 10, scale: 2 }),
  ltl_class: text("ltl_class"),
  nmfc_item: text("nmfc_item"),
  ship_mode: shipModeEnum("ship_mode"),
  stackable: boolean("stackable").notNull().default(false),
  assembly_required: boolean("assembly_required").notNull().default(false),
  /** True when L×W×H/weight were auto-derived from build dims (unit carton tare only — never 45 lb pallet). */
  freight_auto_derived: boolean("freight_auto_derived").notNull().default(false),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

/**
 * Needs Mia Resolution queue — price / Katana / finish-bind conflicts.
 * Additive catalog-dims-pills phase. Never auto-resolve; operator picks A or B (or C keep-both).
 */
export const mia_resolution_items = pgTable(
  "mia_resolution_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conflict_type: text("conflict_type").notNull(),
    sku_a: text("sku_a"),
    sku_b: text("sku_b"),
    finish_key: text("finish_key"),
    title: text("title").notNull(),
    why: text("why").notNull(),
    option_a: jsonb("option_a").$type<Record<string, unknown>>().notNull().default({}),
    option_b: jsonb("option_b").$type<Record<string, unknown>>().notNull().default({}),
    status: text("status").$type<"open" | "resolved" | "dismissed">().notNull().default("open"),
    resolved_choice: text("resolved_choice"),
    resolved_by: text("resolved_by"),
    resolved_at: timestamp("resolved_at", { withTimezone: true }),
    /** Snapshot of catalog/aliases state captured at resolve time for undo. */
    before_snapshot: jsonb("before_snapshot")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("mia_resolution_items_status_idx").on(table.status),
    index("mia_resolution_items_conflict_type_idx").on(table.conflict_type),
    index("mia_resolution_items_sku_a_idx").on(table.sku_a),
  ],
);

export type MiaResolutionItemRow = typeof mia_resolution_items.$inferSelect;

/**
 * Immutable portal black-box activity log with 1-click undo support.
 * Additive metal-white-ux-undo-log-and-restore phase.
 */
export const portal_audit_log = pgTable(
  "portal_audit_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    actor_email: text("actor_email"),
    actor_label: text("actor_label"),
    action_type: text("action_type").notNull(),
    entity_type: text("entity_type"),
    entity_id: text("entity_id"),
    entity_sku: text("entity_sku"),
    summary: text("summary").notNull(),
    before_state: jsonb("before_state")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    after_state: jsonb("after_state")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    undoable: boolean("undoable").notNull().default(true),
    reverted_at: timestamp("reverted_at", { withTimezone: true }),
    reverted_by: text("reverted_by"),
    /** Shared id for 1-click undo of hydrate / Woo harvest batches (Strike M1). */
    batch_id: uuid("batch_id"),
  },
  (table) => [
    index("portal_audit_log_created_at_idx").on(table.created_at),
    index("portal_audit_log_actor_label_idx").on(table.actor_label),
    index("portal_audit_log_action_type_idx").on(table.action_type),
    index("portal_audit_log_entity_sku_idx").on(table.entity_sku),
    index("portal_audit_log_batch_id_idx").on(table.batch_id),
  ],
);

export type PortalAuditLogRow = typeof portal_audit_log.$inferSelect;

export const productRelationRoleEnum = pgEnum("product_relation_role", [
  "composes_with",
  "requires",
  "accessory",
  "successor"
]);

export const product_relations = pgTable("product_relations", {
  id: uuid("id").defaultRandom().primaryKey(),
  from_sku: text("from_sku").notNull().references(() => sku_mappings.global_sku, { onUpdate: "cascade", onDelete: "cascade" }),
  to_sku: text("to_sku").notNull().references(() => sku_mappings.global_sku, { onUpdate: "cascade", onDelete: "cascade" }),
  role: productRelationRoleEnum("role").notNull(),
  note: varchar("note", { length: 200 }),
  created_at: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("product_relations_unq").on(table.from_sku, table.to_sku, table.role),
]);

export const factoryReleaseStatusEnum = pgEnum("factory_release_status", [
  "quarantined",
  "released",
]);

export const factory_release_gate = pgTable("factory_release_gate", {
  root_sku: text("root_sku")
    .primaryKey()
    .references(() => sku_mappings.global_sku, { onUpdate: "cascade", onDelete: "cascade" }),
  status: factoryReleaseStatusEnum("status").notNull().default("quarantined"),
  blocking_codes: jsonb("blocking_codes").notNull().default([]),
  checklist: jsonb("checklist").notNull().default({}),
  dossier_hash: varchar("dossier_hash", { length: 64 }),
  released_by: text("released_by"),
  released_at: timestamp("released_at"),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  check(
    "factory_release_gate_released_attested",
    sql`(status = 'quarantined') OR (status = 'released' AND released_by IS NOT NULL AND released_at IS NOT NULL AND dossier_hash IS NOT NULL AND jsonb_array_length(blocking_codes) = 0)`
  )
]);

/**
 * Airlock header for one custom build item.
 * Migration 0058_factory_airlock (additive only; never applied with drizzle-kit push).
 * BOM lines stay on product_bom_draft / item_operations_draft.
 */
export const factoryAirlockStatusEnum = pgEnum("factory_airlock_status", [
  "draft",
  "pending_manager",
  "rejected",
  "approved",
  "pushed",
]);

export type FactoryAirlockStatus = (typeof factoryAirlockStatusEnum.enumValues)[number];

export const factory_airlock_builds = pgTable(
  "factory_airlock_builds",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    job_item_id: uuid("job_item_id")
      .notNull()
      .references(() => custom_build_job_items.id, { onDelete: "restrict" }),
    root_sku: text("root_sku")
      .notNull()
      .references(() => sku_mappings.global_sku, {
        onUpdate: "cascade",
        onDelete: "restrict",
      }),
    status: factoryAirlockStatusEnum("status").notNull().default("draft"),
    dossier_hash: varchar("dossier_hash", { length: 64 }),
    submitted_by: text("submitted_by"),
    submitted_at: timestamp("submitted_at", { withTimezone: true }),
    approved_by: text("approved_by"),
    approved_at: timestamp("approved_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("factory_airlock_builds_job_item_uidx").on(table.job_item_id),
    index("factory_airlock_builds_status_idx").on(table.status),
    check(
      "factory_airlock_submitted_attested",
      sql`(status = 'draft') OR (submitted_by IS NOT NULL AND submitted_at IS NOT NULL)`,
    ),
    check(
      "factory_airlock_approved_attested",
      sql`status NOT IN ('approved', 'pushed') OR (approved_by IS NOT NULL AND approved_at IS NOT NULL AND dossier_hash IS NOT NULL)`,
    ),
  ],
).enableRLS();

/** Append-only manager and designer decisions for an airlock build. */
export const factory_airlock_decisions = pgTable(
  "factory_airlock_decisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    build_id: uuid("build_id")
      .notNull()
      .references(() => factory_airlock_builds.id, { onDelete: "restrict" }),
    action: text("action").notNull(),
    actor_email: text("actor_email").notNull(),
    actor_role: text("actor_role").notNull(),
    comment: text("comment"),
    dossier_hash: varchar("dossier_hash", { length: 64 }).notNull(),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("factory_airlock_decisions_build_idx").on(table.build_id, table.created_at),
    check(
      "factory_airlock_decisions_action",
      sql`${table.action} in ('submit', 'approve', 'reject')`,
    ),
    check(
      "factory_airlock_reject_comment",
      sql`(${table.action} <> 'reject') OR (${table.comment} IS NOT NULL AND char_length(btrim(${table.comment})) BETWEEN 10 AND 2000)`,
    ),
  ],
).enableRLS();

/* ---------------------------------------------------------------------------
 * Phase 9 — SRE primitives (migration 0054). ADDITIVE ONLY.
 * RLS is enabled with NO policies: deny-all for the Supabase Data API; the app
 * connects as the table owner via POSTGRES_URL, which bypasses RLS.
 * ------------------------------------------------------------------------- */

/** Global dead-letter queue: one row per failed Inngest run (unique run_id => idempotent). */
export const dlq_events = pgTable(
  "dlq_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    run_id: text("run_id").notNull().unique(),
    function_id: text("function_id").notNull(),
    event_id: text("event_id"),
    event_name: text("event_name").notNull(),
    error_name: text("error_name"),
    error_message: text("error_message").notNull(),
    error_stack: text("error_stack"),
    original_event: jsonb("original_event").notNull(),
    alert_sent: boolean("alert_sent").notNull().default(false),
    alert_attempts: integer("alert_attempts").notNull().default(0),
    alert_last_error: text("alert_last_error"),
    alert_next_at: timestamp("alert_next_at", { withTimezone: true }),
    status: text("status", { enum: ["open", "resolved"] })
      .notNull()
      .default("open"),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("dlq_events_function_created_idx").on(table.function_id, table.created_at)],
).enableRLS();

/** Durable in-app ops notifications (deduped by source_key). */
export const hub_notifications = pgTable(
  "hub_notifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    source: text("source").notNull(),
    source_key: text("source_key").notNull(),
    severity: text("severity", { enum: ["info", "warn", "critical"] }).notNull(),
    title: text("title").notNull(),
    body: text("body"),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    read_at: timestamp("read_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("hub_notifications_source_key_uidx").on(table.source_key),
    check(
      "hub_notifications_severity_check",
      sql`${table.severity} IN ('info', 'warn', 'critical')`,
    ),
  ],
).enableRLS();

export const sagaStatusEnum = pgEnum("saga_status", [
  "PENDING",
  "IN_PROGRESS",
  "COMPLETED",
  "COMPENSATING",
  "COMPENSATED",
  "SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION",
  "AWAITING_DEPOSIT",
]);

/**
 * Saga status ledger ONLY (path_a_cad | path_b_woo | clover_qbo). No poller,
 * no claim columns, no lease columns.
 */
export const saga_runs = pgTable(
  "saga_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    saga_type: text("saga_type").notNull(),
    correlation_key: text("correlation_key").notNull(),
    status: sagaStatusEnum("status").notNull().default("PENDING"),
    current_step: text("current_step"),
    paid_at: timestamp("paid_at", { withTimezone: true }),
    last_error: text("last_error"),
    release_requested_at: timestamp("release_requested_at", { withTimezone: true }),
    release_source: text("release_source"),
    release_requested_by: text("release_requested_by"),
    release_reason: text("release_reason"),
    deposit_cents: integer("deposit_cents"),
    deposit_ref: text("deposit_ref"),
    deposit_recorded_at: timestamp("deposit_recorded_at", { withTimezone: true }),
    release_attempts: integer("release_attempts"),
    released_at: timestamp("released_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("saga_runs_type_correlation_uidx").on(table.saga_type, table.correlation_key),
    index("saga_runs_awaiting_deposit_idx")
      .on(table.updated_at)
      .where(sql`${table.status} = 'AWAITING_DEPOSIT'`),
  ],
).enableRLS();

/** Cross-instance token bucket (Katana 1 req/s). One row per bucket key. */
export const rate_limit_buckets = pgTable("rate_limit_buckets", {
  key: text("key").primaryKey(),
  tokens: doublePrecision("tokens").notNull(),
  updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}).enableRLS();

/* ---------------------------------------------------------------------------
 * Phase 14 — QBO ledger (migrations 0056_pos_receipts, 0056_ledger_triage). ADDITIVE ONLY.
 * RLS is enabled with NO policies: deny-all for the Supabase Data API; the app connects as
 * the table owner via POSTGRES_URL, which bypasses RLS. Mirrors hand-written SQL: keep the
 * CHECK text in sync with src/server/db/migrations/0056_*.sql (tests/phase14 asserts it).
 *
 * GAAP rule: the showroom never touches QBO. QBO is written only when a capital event occurs
 * (a payment successfully attached to an approved quote), as a JournalEntry: debit the
 * clearing account, credit Customer Deposits. Cash received only: no tax, no revenue.
 * ------------------------------------------------------------------------- */

/**
 * One row per Clover payment seen. `status`: pending (stored, not yet decided) | posted
 * (JournalEntry exists in QBO) | triaged (a person must act, see ledger_triage) | ignored
 * (showroom sale or non-sale; never reaches QBO).
 */
export const pos_receipts = pgTable(
  "pos_receipts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    merchant_id: text("merchant_id").notNull(),
    /** Clover payment id WITHOUT the webhook `P:` prefix. */
    clover_payment_id: text("clover_payment_id").notNull(),
    /** Clover order id (the order link key stored for the register side). */
    clover_order_id: text("clover_order_id"),
    /** `GHL-<opportunityId>`: the approved-quote key, injected into the JournalEntry notes. */
    quote_ref: text("quote_ref"),
    ghl_contact_id: text("ghl_contact_id"),
    /** Lower-cased GHL contact email: the find-or-create key for the QBO customer. */
    customer_email: text("customer_email"),
    qbo_customer_id: text("qbo_customer_id"),
    status: text("status").notNull().default("pending"),
    /** Integer cents as Clover reports them. Null until the payment has been fetched. */
    amount_cents: integer("amount_cents"),
    currency: text("currency").notNull().default("USD"),
    paid_at: timestamp("paid_at", { withTimezone: true }),
    /** Accounting date (America/Phoenix) of the JournalEntry. */
    txn_date: date("txn_date", { mode: "string" }),
    qbo_doc_type: text("qbo_doc_type").notNull().default("JournalEntry"),
    /** Deterministic Intuit `requestid` (<= 50 chars), stable across every retry. */
    qbo_request_id: text("qbo_request_id").notNull(),
    qbo_journal_entry_id: text("qbo_journal_entry_id"),
    posted_at: timestamp("posted_at", { withTimezone: true }),
    last_error: text("last_error"),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("pos_receipts_merchant_payment_uidx").on(table.merchant_id, table.clover_payment_id),
    uniqueIndex("pos_receipts_journal_entry_uidx")
      .on(table.qbo_journal_entry_id)
      .where(sql`${table.qbo_journal_entry_id} is not null`),
    index("pos_receipts_status_created_idx").on(table.status, table.created_at),
    index("pos_receipts_quote_ref_idx").on(table.quote_ref),
    index("pos_receipts_clover_order_idx").on(table.clover_order_id),
    check(
      "pos_receipts_status_check",
      sql`${table.status} in ('pending', 'posted', 'triaged', 'ignored')`,
    ),
    check(
      "pos_receipts_amount_positive",
      sql`${table.amount_cents} is null or ${table.amount_cents} > 0`,
    ),
    check("pos_receipts_currency_usd", sql`${table.currency} = 'USD'`),
    check("pos_receipts_doc_type_check", sql`${table.qbo_doc_type} = 'JournalEntry'`),
    check(
      "pos_receipts_payment_id_bare",
      sql`${table.clover_payment_id} <> '' and ${table.clover_payment_id} not like 'P:%'`,
    ),
    check(
      "pos_receipts_quote_ref_format",
      sql`${table.quote_ref} is null or ${table.quote_ref} ~ '^GHL-[A-Za-z0-9_-]+$'`,
    ),
    check(
      "pos_receipts_email_lowercase",
      sql`${table.customer_email} is null or ${table.customer_email} = lower(${table.customer_email})`,
    ),
    check(
      "pos_receipts_posted_complete",
      sql`${table.status} <> 'posted' or (${table.amount_cents} is not null and ${table.quote_ref} is not null and ${table.qbo_customer_id} is not null and ${table.qbo_journal_entry_id} is not null and ${table.posted_at} is not null)`,
    ),
  ],
).enableRLS();

/**
 * Human-action queue for a capital event that could not be posted. One OPEN row per
 * (receipt, reason). Never deleted: a paid order is never discarded, only resolved.
 */
export const ledger_triage = pgTable(
  "ledger_triage",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    pos_receipt_id: uuid("pos_receipt_id")
      .notNull()
      .references(() => pos_receipts.id, { onDelete: "restrict" }),
    merchant_id: text("merchant_id").notNull(),
    clover_payment_id: text("clover_payment_id").notNull(),
    clover_order_id: text("clover_order_id"),
    quote_ref: text("quote_ref"),
    reason: text("reason").notNull(),
    /** Static, secret-free text (for example the NAMES of unset account settings). */
    detail: text("detail"),
    snapshot: jsonb("snapshot").notNull().default(sql`'{}'::jsonb`),
    status: text("status").notNull().default("open"),
    resolution_note: text("resolution_note"),
    resolved_at: timestamp("resolved_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("ledger_triage_open_reason_uidx")
      .on(table.pos_receipt_id, table.reason)
      .where(sql`${table.status} = 'open'`),
    index("ledger_triage_status_created_idx").on(table.status, table.created_at),
    index("ledger_triage_receipt_idx").on(table.pos_receipt_id),
    check(
      "ledger_triage_reason_check",
      sql`${table.reason} in ('quote_ref_invalid', 'quote_not_approved', 'invalid_amount', 'unsupported_currency', 'customer_email_missing', 'customer_unresolved', 'accounts_unconfigured', 'qbo_rejected', 'pre_cutover')`,
    ),
    check(
      "ledger_triage_status_check",
      sql`${table.status} in ('open', 'resolved', 'discarded')`,
    ),
    check(
      "ledger_triage_resolved_stamped",
      sql`${table.status} = 'open' or ${table.resolved_at} is not null`,
    ),
  ],
).enableRLS();

/* ── 0057 (Phase 15) — Katana PO receipt → QBO Bill delta ledger ──────────────
 * One row per distinct Katana PO receipt state. The QBO requestid derives from
 * (katana_po_id, receipt_fingerprint[, redrive seq]) — never from time. Rows are never
 * deleted; a ledger failure is retried or parked for a human, never rolled back.
 * CHECK SQL below must match 0057_katana_reverse_flow.sql character for character.
 */
export const KATANA_PO_BILL_STATUSES = [
  "pending",
  "posted",
  "dry_run",
  "no_delta",
  "requires_manual_intervention",
  "resolved_manually",
] as const;
export type KatanaPoBillStatus = (typeof KATANA_PO_BILL_STATUSES)[number];

export const KATANA_PO_BILL_ACTIONS = [
  "purchase_order.received",
  "purchase_order.partially_received",
] as const;
export type KatanaPoBillAction = (typeof KATANA_PO_BILL_ACTIONS)[number];

export const KATANA_PO_BILL_PARK_REASONS = [
  "config_missing",
  "vendor_qbo_id_missing",
  "vendor_qbo_id_invalid",
  "vendor_qbo_id_ambiguous",
  "vendor_qbo_id_not_found",
  "vendor_inactive",
  "vendor_currency_mismatch",
  "supplier_missing",
  "supplier_not_found",
  "currency_unsupported",
  "qbo_rejected",
  "qbo_bill_mismatch",
  "price_drift",
  "negative_receipt",
  "po_frozen",
  "pre_cutover",
  "purchase_collision",
  "supplier_unmapped",
  "lane_log_mode",
] as const;
export type KatanaPoBillParkReason = (typeof KATANA_PO_BILL_PARK_REASONS)[number];

export const KATANA_PO_BILL_RESOLUTION_KINDS = [
  "entered_by_hand",
  "vendor_credit_issued",
  "katana_correction",
] as const;
export type KatanaPoBillResolutionKind = (typeof KATANA_PO_BILL_RESOLUTION_KINDS)[number];

/** One billed line. Quantities in integer ten-thousandths are the delta-math source of truth. */
export type KatanaPoBillLine = {
  rowId: number;
  sku: string;
  description: string;
  receivedQtyCumulative: number;
  billedQtyBefore: number;
  billedQtyDelta: number;
  pricePerUnitCents: number;
  amountCents: number;
  priceChanged?: boolean;
  decreaseQtyE4?: number;
};

export type KatanaPoBillRedriveEntry = {
  seq: number;
  at: string;
  operator: string;
  action: string;
  parkReason: string | null;
  previousRequestId: string | null;
  previousError: string | null;
  outcome: string;
};

export const katana_po_bills = pgTable(
  "katana_po_bills",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    katana_po_id: integer("katana_po_id").notNull(),
    order_no: text("order_no").notNull(),
    receipt_fingerprint: text("receipt_fingerprint").notNull(),
    receipt_seq: integer("receipt_seq").notNull(),
    action: text("action").$type<KatanaPoBillAction>().notNull(),
    lines: jsonb("lines").$type<KatanaPoBillLine[]>().notNull(),
    delta_total_cents: integer("delta_total_cents").notNull(),
    qbo_request_id: text("qbo_request_id").notNull(),
    qbo_bill_id: text("qbo_bill_id"),
    status: text("status").$type<KatanaPoBillStatus>().notNull().default("pending"),
    last_error: text("last_error"),
    receipt_date: date("receipt_date"),
    qbo_vendor_id: text("qbo_vendor_id"),
    katana_supplier_id: integer("katana_supplier_id"),
    vendor_ref_error: text("vendor_ref_error"),
    park_reason: text("park_reason").$type<KatanaPoBillParkReason | null>(),
    parked_run_id: text("parked_run_id"),
    redrive_count: integer("redrive_count").notNull().default(0),
    redrive_log: jsonb("redrive_log")
      .$type<KatanaPoBillRedriveEntry[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    price_drift: jsonb("price_drift").$type<Record<string, unknown>[] | null>(),
    price_drift_approved_by: text("price_drift_approved_by"),
    price_drift_approved_at: timestamp("price_drift_approved_at", { withTimezone: true }),
    resolution_kind: text("resolution_kind").$type<KatanaPoBillResolutionKind | null>(),
    resolution_ref: text("resolution_ref"),
    resolved_by: text("resolved_by"),
    resolved_at: timestamp("resolved_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("katana_po_bills_po_fingerprint_uidx").on(table.katana_po_id, table.receipt_fingerprint),
    uniqueIndex("katana_po_bills_po_seq_uidx").on(table.katana_po_id, table.receipt_seq),
    uniqueIndex("katana_po_bills_request_id_uidx").on(table.qbo_request_id),
    index("katana_po_bills_status_created_idx").on(table.status, table.created_at),
    index("katana_po_bills_po_status_idx").on(table.katana_po_id, table.status),
    check(
      "katana_po_bills_status_check",
      sql`${table.status} in ('pending', 'posted', 'dry_run', 'no_delta', 'requires_manual_intervention', 'resolved_manually')`,
    ),
    check(
      "katana_po_bills_action_check",
      sql`${table.action} in ('purchase_order.received', 'purchase_order.partially_received')`,
    ),
    check(
      "katana_po_bills_delta_nonnegative",
      sql`${table.delta_total_cents} >= 0 or ${table.resolution_kind} = 'vendor_credit_issued'`,
    ),
    check("katana_po_bills_seq_positive", sql`${table.receipt_seq} >= 1`),
    check(
      "katana_po_bills_park_reason_check",
      sql`${table.park_reason} is null or ${table.park_reason} in ('config_missing', 'vendor_qbo_id_missing', 'vendor_qbo_id_invalid', 'vendor_qbo_id_ambiguous', 'vendor_qbo_id_not_found', 'vendor_inactive', 'vendor_currency_mismatch', 'supplier_missing', 'supplier_not_found', 'currency_unsupported', 'qbo_rejected', 'qbo_bill_mismatch', 'price_drift', 'negative_receipt', 'po_frozen', 'pre_cutover', 'purchase_collision', 'supplier_unmapped', 'lane_log_mode')`,
    ),
    check(
      "katana_po_bills_parked_has_reason",
      sql`${table.status} <> 'requires_manual_intervention' or ${table.park_reason} is not null`,
    ),
    check(
      "katana_po_bills_resolution_kind_check",
      sql`${table.resolution_kind} is null or ${table.resolution_kind} in ('entered_by_hand', 'vendor_credit_issued', 'katana_correction')`,
    ),
    check(
      "katana_po_bills_resolved_stamped",
      sql`${table.status} <> 'resolved_manually' or (${table.resolution_kind} is not null and ${table.resolved_by} is not null and ${table.resolved_at} is not null)`,
    ),
    check("katana_po_bills_redrive_count_nonnegative", sql`${table.redrive_count} >= 0`),
    check(
      "katana_po_bills_vendor_id_format",
      sql`${table.qbo_vendor_id} is null or ${table.qbo_vendor_id} ~ '^[1-9][0-9]{0,11}$'`,
    ),
  ],
).enableRLS();

/**
 * Owner-approved Katana supplier -> QBO vendor + expense account mapping (PR-03).
 * Written only via the owner-run CSV seed script (`scripts/ops/seed-supplier-vendor-map.ts`).
 */
export const katana_supplier_vendor_map = pgTable(
  "katana_supplier_vendor_map",
  {
    katana_supplier_id: text("katana_supplier_id").primaryKey(),
    supplier_name: text("supplier_name").notNull(),
    qbo_vendor_id: text("qbo_vendor_id").notNull(),
    qbo_account_id: text("qbo_account_id").notNull(),
    approved_by: text("approved_by").notNull(),
    approved_at: timestamp("approved_at", { withTimezone: true }).defaultNow().notNull(),
  },
).enableRLS();

export type KatanaSupplierVendorMapRow = typeof katana_supplier_vendor_map.$inferSelect;

/**
 * Showroom stock photo per SKU, chosen by the uploader at upload time (migration 0093).
 * Showroom cards prefer this row. `website_photo=false` means the photo is showroom-only and
 * finished_goods_catalog.image_url (the website feed image) was NOT changed.
 */
export const showroom_stock_photos = pgTable("showroom_stock_photos", {
  sku: text("sku").primaryKey(),
  image_url: text("image_url").notNull(),
  storage_path: text("storage_path").notNull(),
  website_photo: boolean("website_photo").notNull().default(false),
  uploaded_by: text("uploaded_by").notNull(),
  uploaded_at: timestamp("uploaded_at", { withTimezone: true }).defaultNow().notNull(),
}).enableRLS();

/**
 * Phase 0b (migration 0094): GPS-safe Hub master SHA-256 → WordPress attachment id per Woo
 * site, so re-pushes send `{ id }` instead of sideloading a duplicate. Self-heals on
 * `woocommerce_product_invalid_image_id` (row deleted, retried once with `{ src }`).
 */
export const woo_media_attachment_map = pgTable(
  "woo_media_attachment_map",
  {
    woo_site_host: text("woo_site_host").notNull(),
    source_sha256: text("source_sha256").notNull(),
    wp_attachment_id: integer("wp_attachment_id").notNull(),
    woo_web_path: text("woo_web_path").notNull(),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.woo_site_host, t.source_sha256] })],
).enableRLS();

export type WooMediaAttachmentMapRow = typeof woo_media_attachment_map.$inferSelect;

/**
 * Hub-backed Katana inventory snapshot for GHL Current Inventory (`/embed/showroom`).
 * SSR + GET /api/katana/showroom-inventory read these rows only (never live Katana HTTP).
 * Refreshed by seed script, POST sync, and Katana inventory/variant webhooks.
 */
export const katana_showroom_snapshot = pgTable(
  "katana_showroom_snapshot",
  {
    variant_id: integer("variant_id").notNull(),
    location_id: integer("location_id"),
    sku: text("sku").notNull(),
    name: text("name").notNull(),
    item_type: text("item_type").notNull(),
    category: text("category"),
    uom: text("uom"),
    location_name: text("location_name").notNull().default("All Locations"),
    in_stock: numeric("in_stock", { precision: 14, scale: 4 }).notNull().default("0"),
    committed: numeric("committed", { precision: 14, scale: 4 }).notNull().default("0"),
    expected: numeric("expected", { precision: 14, scale: 4 }).notNull().default("0"),
    available: numeric("available", { precision: 14, scale: 4 }).notNull().default("0"),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("katana_showroom_snapshot_variant_loc_uidx").on(
      table.variant_id,
      table.location_id,
    ),
    index("katana_showroom_snapshot_sku_idx").on(table.sku),
  ],
);

/** Single-row sync watermark for the showroom inventory snapshot. */
export const katana_sync_meta = pgTable("katana_sync_meta", {
  id: text("id").primaryKey().default("showroom_inventory"),
  last_synced_at: timestamp("last_synced_at", { withTimezone: true }),
  last_error: text("last_error"),
  row_count: integer("row_count").notNull().default(0),
  updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export type KatanaShowroomSnapshotRow = typeof katana_showroom_snapshot.$inferSelect;
export type KatanaSyncMetaRow = typeof katana_sync_meta.$inferSelect;

/* ---------------------------------------------------------------------------
 * Packet ghl-ecom-1 — Path B Woo → GHL E-Commerce Orders mirror (0069).
 * ADDITIVE ONLY. Stage/fulfillment closed sets live in
 * `src/server/ecommerce/ecom-order-stage.ts` (pure TS), not SQL CHECK.
 * ------------------------------------------------------------------------- */

export type {
  EcomCrmContext,
  EcomFulfillmentMode,
  EcomLineSnapshot,
  EcomMoProgressSnapshot,
  EcommerceStage,
} from "@/server/ecommerce/ecom-order-stage";
export {
  ECOMMERCE_STAGES,
  ECOM_FULFILLMENT_MODES,
} from "@/server/ecommerce/ecom-order-stage";

/**
 * Path B order projection for GHL E-Commerce pipeline + Live Orders iframe.
 * RLS deny-all for Data API; app connects as owner via POSTGRES_URL.
 */
export const ecommerce_order_mirrors = pgTable(
  "ecommerce_order_mirrors",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    woo_order_id: text("woo_order_id").notNull(),
    correlation_key: text("correlation_key").notNull(),
    ghl_contact_id: text("ghl_contact_id"),
    ghl_opportunity_id: text("ghl_opportunity_id"),
    ecommerce_stage: text("ecommerce_stage")
      .$type<EcommerceStage>()
      .notNull()
      .default("order_paid"),
    promised_by: timestamp("promised_by", { withTimezone: true }),
    fulfillment_mode: text("fulfillment_mode").$type<EcomFulfillmentMode>().notNull(),
    tracking_or_bol: text("tracking_or_bol"),
    katana_so_id: integer("katana_so_id"),
    katana_mo_ids: jsonb("katana_mo_ids").$type<number[] | null>(),
    mo_progress: jsonb("mo_progress").$type<EcomMoProgressSnapshot | null>(),
    line_snapshot: jsonb("line_snapshot").$type<EcomLineSnapshot | null>(),
    crm_context: jsonb("crm_context").$type<EcomCrmContext | null>(),
    ghl_stage_pushed: text("ghl_stage_pushed").$type<EcommerceStage | null>(),
    ghl_stage_pushed_at: timestamp("ghl_stage_pushed_at", { withTimezone: true }),
    needs_attention_at: timestamp("needs_attention_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("ecommerce_order_mirrors_woo_order_uidx").on(table.woo_order_id),
    uniqueIndex("ecommerce_order_mirrors_opportunity_uidx")
      .on(table.ghl_opportunity_id)
      .where(sql`${table.ghl_opportunity_id} is not null`),
    index("ecommerce_order_mirrors_contact_idx").on(table.ghl_contact_id),
    index("ecommerce_order_mirrors_stage_idx").on(table.ecommerce_stage),
    index("ecommerce_order_mirrors_correlation_idx").on(table.correlation_key),
  ],
).enableRLS();

export type EcommerceOrderMirrorRow = typeof ecommerce_order_mirrors.$inferSelect;
export type EcommerceOrderMirrorInsert = typeof ecommerce_order_mirrors.$inferInsert;

/* ---------------------------------------------------------------------------
 * PR #41 — Hub staff OTP roster + Storefront Sentinel + Liz audit (0086).
 * Additive only. RLS deny-all; app connects as owner via POSTGRES_URL.
 * ------------------------------------------------------------------------- */

export type HubStaffRole = "exec_admin" | "cad_studio" | "showroom_cs";
export type HubFeatureKey =
  | "products"
  | "capture"
  | "docs"
  | "review"
  | "orders_delivery"
  | "feeds_sentinel";
export type HubStaffProvisionedSource =
  | "legacy"
  | "bootstrap"
  | "ghl_sync"
  | "superadmin_invite";
export type HubStaffDeactivatedReason = "ghl_offboarded" | "superadmin_disabled";
export type HubStaffOtpChannel = "Email" | "SMS" | "AdminPasskey";
export type SentinelScanStatus = "running" | "ok" | "failed";
export type SentinelIssueSeverity = "info" | "warn" | "block";
export type SentinelIssueStatus = "open" | "accepted" | "resolved" | "suppressed";

export const hub_staff_members = pgTable(
  "hub_staff_members",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    email: text("email").notNull(),
    display_name: text("display_name").notNull(),
    phone: text("phone"),
    ghl_user_id: text("ghl_user_id"),
    role: text("role").$type<HubStaffRole>().notNull().default("showroom_cs"),
    is_active: boolean("is_active").notNull().default(true),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    // 0096 (Phase 2.6): two-path access & SuperAdmin feature-checkbox invites.
    feature_grants: text("feature_grants").array().$type<HubFeatureKey[]>(),
    provisioned_source: text("provisioned_source")
      .$type<HubStaffProvisionedSource>()
      .notNull()
      .default("legacy"),
    invited_by_staff_id: uuid("invited_by_staff_id").references(
      (): AnyPgColumn => hub_staff_members.id,
    ),
    deactivated_reason: text("deactivated_reason").$type<HubStaffDeactivatedReason>(),
    deactivated_at: timestamp("deactivated_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("hub_staff_members_email_uidx").on(sql`lower(${table.email})`),
    index("hub_staff_members_ghl_user_id_idx")
      .on(table.ghl_user_id)
      .where(sql`${table.ghl_user_id} is not null`),
    index("hub_staff_members_active_role_idx").on(table.is_active, table.role),
    check(
      "hub_staff_members_feature_grants_chk",
      sql`${table.feature_grants} is null or ${table.feature_grants} <@ array['products', 'capture', 'docs', 'review', 'orders_delivery', 'feeds_sentinel']::text[]`,
    ),
    check(
      "hub_staff_members_provisioned_source_chk",
      sql`${table.provisioned_source} in ('legacy', 'bootstrap', 'ghl_sync', 'superadmin_invite')`,
    ),
    check(
      "hub_staff_members_deactivated_reason_chk",
      sql`${table.deactivated_reason} is null or ${table.deactivated_reason} in ('ghl_offboarded', 'superadmin_disabled')`,
    ),
    check(
      "hub_staff_members_invite_shape_chk",
      sql`${table.provisioned_source} <> 'superadmin_invite' or (${table.feature_grants} is not null and cardinality(${table.feature_grants}) > 0 and ${table.invited_by_staff_id} is not null and right(lower(${table.email}), 12) = '@ccpatio.com')`,
    ),
  ],
).enableRLS();

export type HubStaffMemberRow = typeof hub_staff_members.$inferSelect;
export type HubStaffMemberInsert = typeof hub_staff_members.$inferInsert;

export const hub_staff_otp_challenges = pgTable(
  "hub_staff_otp_challenges",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    staff_id: uuid("staff_id")
      .notNull()
      .references(() => hub_staff_members.id, { onDelete: "cascade" }),
    code_sha256: text("code_sha256").notNull(),
    channel: text("channel").$type<HubStaffOtpChannel>().notNull(),
    expires_at: timestamp("expires_at", { withTimezone: true }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    consumed_at: timestamp("consumed_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    // 0095 (Phase 1): standalone e-mail OTP. `sha256` = legacy GHL-embed flow; `hkdf-hmac-sha256`
    // = keyed digest of `email:code` (a leaked row cannot be brute-forced offline).
    code_digest_alg: text("code_digest_alg")
      .$type<HubStaffOtpDigestAlg>()
      .notNull()
      .default("sha256"),
    request_ip_hmac: text("request_ip_hmac"),
    delivery_provider: text("delivery_provider").$type<"resend" | "ghl">(),
  },
  (table) => [
    index("hub_staff_otp_challenges_staff_id_idx").on(table.staff_id, table.created_at),
    index("hub_staff_otp_challenges_open_idx")
      .on(table.staff_id, table.expires_at)
      .where(sql`${table.consumed_at} is null`),
    index("hub_staff_otp_challenges_ip_idx").on(table.request_ip_hmac, table.created_at),
    check(
      "hub_staff_otp_challenges_digest_alg_check",
      sql`${table.code_digest_alg} in ('sha256', 'hkdf-hmac-sha256')`,
    ),
    check(
      "hub_staff_otp_challenges_delivery_provider_check",
      sql`${table.delivery_provider} is null or ${table.delivery_provider} in ('resend', 'ghl')`,
    ),
  ],
).enableRLS();

export type HubStaffOtpDigestAlg = "sha256" | "hkdf-hmac-sha256";

export type HubStaffOtpChallengeRow = typeof hub_staff_otp_challenges.$inferSelect;

export const sentinel_scan_runs = pgTable(
  "sentinel_scan_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    scope: jsonb("scope")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    tier: smallint("tier").notNull().default(1),
    triggered_by: text("triggered_by"),
    started_at: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    completed_at: timestamp("completed_at", { withTimezone: true }),
    summary_json: jsonb("summary_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    status: text("status").$type<SentinelScanStatus>().notNull().default("running"),
  },
  (table) => [index("sentinel_scan_runs_started_at_idx").on(table.started_at)],
).enableRLS();

export type SentinelScanRunRow = typeof sentinel_scan_runs.$inferSelect;

export const sentinel_issues = pgTable(
  "sentinel_issues",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    woo_product_id: integer("woo_product_id"),
    family_sku: text("family_sku"),
    check_code: text("check_code").notNull(),
    severity: text("severity").$type<SentinelIssueSeverity>().notNull().default("warn"),
    title: text("title").notNull(),
    detail: jsonb("detail")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    artifact_fingerprint: text("artifact_fingerprint").notNull(),
    fix_route_json: jsonb("fix_route_json").$type<Record<string, unknown> | null>(),
    detected_in_run_id: uuid("detected_in_run_id").references(() => sentinel_scan_runs.id, {
      onDelete: "set null",
    }),
    status: text("status").$type<SentinelIssueStatus>().notNull().default("open"),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("sentinel_issues_open_idx")
      .on(table.status, table.check_code)
      .where(sql`${table.status} = 'open'`),
    index("sentinel_issues_woo_product_id_idx").on(table.woo_product_id),
    index("sentinel_issues_family_sku_idx").on(table.family_sku),
    index("sentinel_issues_run_id_idx").on(table.detected_in_run_id),
    index("sentinel_issues_fingerprint_idx").on(
      table.woo_product_id,
      table.check_code,
      table.artifact_fingerprint,
    ),
  ],
).enableRLS();

export type SentinelIssueRow = typeof sentinel_issues.$inferSelect;

export const sentinel_suppressions = pgTable(
  "sentinel_suppressions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    woo_product_id: integer("woo_product_id").notNull(),
    check_code: text("check_code").notNull(),
    artifact_fingerprint: text("artifact_fingerprint").notNull(),
    reason: text("reason"),
    accepted_by_email: text("accepted_by_email").notNull(),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    revoked_at: timestamp("revoked_at", { withTimezone: true }),
    activity_log_id: uuid("activity_log_id"),
  },
  (table) => [
    uniqueIndex("sentinel_suppressions_active_uidx")
      .on(table.woo_product_id, table.check_code, table.artifact_fingerprint)
      .where(sql`${table.revoked_at} is null`),
    index("sentinel_suppressions_accepted_by_idx").on(table.accepted_by_email),
  ],
).enableRLS();

export type SentinelSuppressionRow = typeof sentinel_suppressions.$inferSelect;

export const family_comments = pgTable(
  "family_comments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    woo_product_id: integer("woo_product_id"),
    family_sku: text("family_sku"),
    author_name: text("author_name").notNull(),
    author_email: text("author_email").notNull(),
    body: text("body").notNull(),
    resolved_at: timestamp("resolved_at", { withTimezone: true }),
    resolved_by: text("resolved_by"),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("family_comments_open_idx")
      .on(table.woo_product_id, table.created_at)
      .where(sql`${table.resolved_at} is null`),
    index("family_comments_family_sku_idx").on(table.family_sku),
  ],
).enableRLS();

export type FamilyCommentRow = typeof family_comments.$inferSelect;

export const liz_audit_events = pgTable(
  "liz_audit_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    actor_email: text("actor_email").notNull(),
    actor_label: text("actor_label").notNull(),
    staff_role: text("staff_role").notNull(),
    tool_name: text("tool_name").notNull(),
    args_digest: text("args_digest").notNull(),
    confirmation_token: text("confirmation_token"),
    result_status: text("result_status").notNull(),
    token_in: integer("token_in"),
    token_out: integer("token_out"),
    cost_usd: numeric("cost_usd", { precision: 10, scale: 6 }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("liz_audit_events_created_at_idx").on(table.created_at),
    index("liz_audit_events_actor_email_idx").on(table.actor_email),
  ],
).enableRLS();

export type LizAuditEventRow = typeof liz_audit_events.$inferSelect;

/* ---------------------------------------------------------------------------
 * PR-04 — ASC 606 Deposit Relief Ledger (migration 0092). ADDITIVE ONLY.
 * Records every delivery/pickup deposit relief attempt (held or posted) so
 * physical fulfillment is never blocked while pre-cutover / log / misconfigured
 * / legacy pre-Hub orders park cleanly with 0 QBO POSTs.
 * RLS deny-all for Data API; app connects as owner via POSTGRES_URL.
 * ------------------------------------------------------------------------- */

export type DepositReliefEntryStatus = "held" | "posted" | "idempotent_hit";
export type DepositReliefEntryHoldReason =
  | "pre_go_live"
  | "deposit_account_unset"
  | "wrong_relief_account"
  | "missing_origin_deposit"
  | "log_mode"
  | "qbo_lane_not_live";

export const deposit_relief_entries = pgTable(
  "deposit_relief_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    doc_number: text("doc_number").notNull(),
    woo_order_id: text("woo_order_id").notNull(),
    shipment_id: text("shipment_id").notNull(),
    correlation_key: text("correlation_key").notNull(),
    txn_date: date("txn_date", { mode: "string" }).notNull(),
    status: text("status").$type<DepositReliefEntryStatus>().notNull(),
    hold_reason: text("hold_reason").$type<DepositReliefEntryHoldReason | null>(),
    debit_account_id: text("debit_account_id"),
    debit_cents: integer("debit_cents").notNull().default(0),
    qbo_request_id: text("qbo_request_id"),
    qbo_journal_entry_id: text("qbo_journal_entry_id"),
    origin_deposit_ref: text("origin_deposit_ref"),
    entry_payload: jsonb("entry_payload")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    detail: text("detail"),
    posted_at: timestamp("posted_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("deposit_relief_entries_doc_number_uidx").on(table.doc_number),
    index("deposit_relief_entries_woo_order_idx").on(table.woo_order_id, table.created_at),
    index("deposit_relief_entries_status_idx").on(table.status, table.created_at),
    check(
      "deposit_relief_entries_status_check",
      sql`${table.status} in ('held', 'posted', 'idempotent_hit')`,
    ),
    check(
      "deposit_relief_entries_hold_reason_check",
      sql`${table.hold_reason} is null or ${table.hold_reason} in ('pre_go_live', 'deposit_account_unset', 'wrong_relief_account', 'missing_origin_deposit', 'log_mode', 'qbo_lane_not_live')`,
    ),
    check(
      "deposit_relief_entries_debit_nonnegative",
      sql`${table.debit_cents} >= 0`,
    ),
  ],
).enableRLS();

export type DepositReliefEntryRow = typeof deposit_relief_entries.$inferSelect;
export type DepositReliefEntryInsert = typeof deposit_relief_entries.$inferInsert;

/* ---------------------------------------------------------------------------
 * Phase 5 — Delivery / assembly proofs, order ops events & crate audits (0098, 0099).
 * Additive sidecar tables keyed by `woo_order_id`. `ecommerce_order_mirrors` stays read-only.
 * RLS deny-all for Data API; app connects as owner via POSTGRES_URL.
 * ------------------------------------------------------------------------- */

export type DeliveryProofStage =
  | "pre_release_qc"
  | "dock_staged"
  | "delivered_placed"
  | "assembly_complete";

export type OrderOpsEventType =
  | "qc_checklist_completed"
  | "status_message_sent"
  | "attention_flagged";

export type OrderQcChecks = {
  weldFinishOk: boolean;
  cushionsOk: boolean;
  stoneTopOk: boolean;
  hardwareCoversOk: boolean;
};

export const delivery_assembly_proofs = pgTable(
  "delivery_assembly_proofs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    client_capture_uuid: uuid("client_capture_uuid").notNull().unique(),
    woo_order_id: text("woo_order_id").notNull(),
    proof_stage: text("proof_stage").$type<DeliveryProofStage>().notNull(),
    storage_bucket: text("storage_bucket")
      .$type<"photo-intake">()
      .notNull()
      .default("photo-intake"),
    storage_path: text("storage_path").notNull(),
    sha256: text("sha256").notNull(),
    pixel_width: integer("pixel_width").notNull(),
    pixel_height: integer("pixel_height").notNull(),
    captured_by_staff_id: uuid("captured_by_staff_id").references(() => hub_staff_members.id),
    captured_at: timestamp("captured_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("delivery_assembly_proofs_order_idx").on(table.woo_order_id, table.captured_at),
    check(
      "delivery_assembly_proofs_stage_chk",
      sql`${table.proof_stage} in ('pre_release_qc', 'dock_staged', 'delivered_placed', 'assembly_complete')`,
    ),
    check(
      "delivery_assembly_proofs_bucket_chk",
      sql`${table.storage_bucket} in ('photo-intake')`,
    ),
  ],
).enableRLS();

export type DeliveryAssemblyProofRow = typeof delivery_assembly_proofs.$inferSelect;
export type DeliveryAssemblyProofInsert = typeof delivery_assembly_proofs.$inferInsert;

export const ecommerce_order_ops_events = pgTable(
  "ecommerce_order_ops_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    client_idempotency_key: uuid("client_idempotency_key").notNull().unique(),
    woo_order_id: text("woo_order_id").notNull(),
    fulfillment_mode: text("fulfillment_mode").$type<EcomFulfillmentMode>().notNull(),
    event_type: text("event_type").$type<OrderOpsEventType>().notNull(),
    qc_checks: jsonb("qc_checks").$type<OrderQcChecks | null>(),
    ecommerce_stage_at_event: text("ecommerce_stage_at_event"),
    ghl_outcome: text("ghl_outcome"),
    recorded_by_staff_id: uuid("recorded_by_staff_id").references(() => hub_staff_members.id),
    recorded_at: timestamp("recorded_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("ecommerce_order_ops_events_order_idx").on(table.woo_order_id, table.recorded_at),
    check(
      "ecommerce_order_ops_events_mode_chk",
      sql`${table.fulfillment_mode} in ('SCOTTSDALE_PICKUP', 'SOLANA_BEACH_PICKUP', 'FACTORY_WILL_CALL_PHOENIX', 'FEDEX_LTL', 'FACTORY_DELIVERY_TEAM')`,
    ),
    check(
      "ecommerce_order_ops_events_type_chk",
      sql`${table.event_type} in ('qc_checklist_completed', 'status_message_sent', 'attention_flagged')`,
    ),
  ],
).enableRLS();

export type EcommerceOrderOpsEventRow = typeof ecommerce_order_ops_events.$inferSelect;
export type EcommerceOrderOpsEventInsert = typeof ecommerce_order_ops_events.$inferInsert;

export const ecommerce_order_crate_audits = pgTable(
  "ecommerce_order_crate_audits",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    client_idempotency_key: uuid("client_idempotency_key").notNull().unique(),
    woo_order_id: text("woo_order_id").notNull(),
    sku_summary: text("sku_summary").notNull(),
    actual_length_in: numeric("actual_length_in", { precision: 6, scale: 2 }).notNull(),
    actual_width_in: numeric("actual_width_in", { precision: 6, scale: 2 }).notNull(),
    actual_height_in: numeric("actual_height_in", { precision: 6, scale: 2 }).notNull(),
    actual_weight_lbs: numeric("actual_weight_lbs", { precision: 7, scale: 2 }).notNull(),
    solver_legacy_json: jsonb("solver_legacy_json").$type<Record<string, unknown>>().notNull(),
    solver_auto_json: jsonb("solver_auto_json").$type<Record<string, unknown>>().notNull(),
    measured_by_staff_id: uuid("measured_by_staff_id").references(() => hub_staff_members.id),
    measured_at: timestamp("measured_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("ecommerce_order_crate_audits_order_idx").on(table.woo_order_id, table.measured_at),
    check(
      "ecommerce_order_crate_audits_len_chk",
      sql`${table.actual_length_in} > 0 and ${table.actual_length_in} <= 300`,
    ),
    check(
      "ecommerce_order_crate_audits_wid_chk",
      sql`${table.actual_width_in} > 0 and ${table.actual_width_in} <= 150`,
    ),
    check(
      "ecommerce_order_crate_audits_hgt_chk",
      sql`${table.actual_height_in} > 0 and ${table.actual_height_in} <= 150`,
    ),
    check(
      "ecommerce_order_crate_audits_wgt_chk",
      sql`${table.actual_weight_lbs} > 0 and ${table.actual_weight_lbs} <= 5000`,
    ),
  ],
).enableRLS();

export type EcommerceOrderCrateAuditRow = typeof ecommerce_order_crate_audits.$inferSelect;
export type EcommerceOrderCrateAuditInsert = typeof ecommerce_order_crate_audits.$inferInsert;

/**
 * Phase 6 (0100): shadow log of GHL first-touch channel classification. Read-only evidence:
 * booleans and hostnames only, never click-ID values or full URLs. RLS deny-all for the Data API.
 */
export const hub_attribution_shadow_log = pgTable(
  "hub_attribution_shadow_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ghl_contact_id: text("ghl_contact_id").notNull(),
    ghl_opportunity_id: text("ghl_opportunity_id"),
    woo_order_id: text("woo_order_id"),
    staff_entered_source: text("staff_entered_source"),
    classified_channel: text("classified_channel").notNull(),
    evidence: jsonb("evidence")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    mode: text("mode").$type<"log" | "live">().notNull().default("log"),
    evaluated_at: timestamp("evaluated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("hub_attribution_shadow_log_contact_opp_uidx").on(
      table.ghl_contact_id,
      sql`coalesce(${table.ghl_opportunity_id}, '')`,
    ),
    index("hub_attribution_shadow_log_evaluated_idx").on(table.evaluated_at.desc()),
    check(
      "hub_attribution_shadow_log_channel_chk",
      sql`${table.classified_channel} in ('Google Ads', 'Google Business Profile', 'AI Assistant', 'Google Organic', 'Unverified Google', 'Direct / Other')`,
    ),
    check("hub_attribution_shadow_log_mode_chk", sql`${table.mode} in ('log', 'live')`),
  ],
).enableRLS();

export type HubAttributionShadowLogRow = typeof hub_attribution_shadow_log.$inferSelect;
export type HubAttributionShadowLogInsert = typeof hub_attribution_shadow_log.$inferInsert;

/**
 * Phase 7 (0101): editable Build & Ship lead-time rules (Lead-Time Studio). One row per
 * (scope_type, scope_key). Until 0101 is applied the Hub uses built-in defaults
 * (`DEFAULT_LEAD_TIMES`) and refuses writes with `pending_migration`. RLS deny-all for the Data API.
 */
export const catalog_lead_time_rules = pgTable(
  "catalog_lead_time_rules",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    scope_type: text("scope_type")
      .$type<"origin_default" | "vendor" | "family_sku" | "global_sku">()
      .notNull(),
    scope_key: text("scope_key").notNull(),
    min_business_days: integer("min_business_days").notNull(),
    max_business_days: integer("max_business_days").notNull(),
    customer_label: text("customer_label").notNull(),
    sync_to_woo: boolean("sync_to_woo").notNull().default(true),
    updated_by_email: text("updated_by_email"),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("catalog_lead_time_rules_scope_uidx").on(table.scope_type, table.scope_key),
    check(
      "catalog_lead_time_rules_scope_type_check",
      sql`${table.scope_type} in ('origin_default', 'vendor', 'family_sku', 'global_sku')`,
    ),
    check(
      "catalog_lead_time_rules_min_business_days_check",
      sql`${table.min_business_days} > 0 and ${table.min_business_days} <= 180`,
    ),
    check(
      "catalog_lead_time_rules_max_business_days_check",
      sql`${table.max_business_days} >= ${table.min_business_days} and ${table.max_business_days} <= 180`,
    ),
  ],
).enableRLS();

export type CatalogLeadTimeRuleRow = typeof catalog_lead_time_rules.$inferSelect;
export type CatalogLeadTimeRuleInsert = typeof catalog_lead_time_rules.$inferInsert;
