/**
 * Two-tab E-Commerce Command Center view helpers.
 * Tab 1 = Live storefront (sync_to_woo). Tab 2 = Phase 2 staging library.
 */

import {
  framePolicyBadge,
  classifyFramePolicy,
  hasHalfCent,
  STOREFRONT_POLICY_BANNER,
  type FramePolicy,
} from "./alu10-pricing";
import {
  phase1SpotCheckSkus,
  readPriceReviewFlag,
  suggestedNearest5,
  PRICE_REVIEW_MISSING,
  PRICE_REVIEW_ODD,
  type PriceReviewFlag,
} from "./mia-aluminum-pricing";
import { isFinishOrAddonSku, isPhase1StorefrontRow } from "./phase1-portal";

export {
  STOREFRONT_POLICY_BANNER,
  framePolicyBadge,
  classifyFramePolicy,
  hasHalfCent,
  phase1SpotCheckSkus,
  readPriceReviewFlag,
  suggestedNearest5,
  PRICE_REVIEW_MISSING,
  PRICE_REVIEW_ODD,
};
export type { FramePolicy, PriceReviewFlag };
import {
  evaluateFieldBadges,
  isReadyToPromote,
  type BomReadiness,
  type FieldBadges,
} from "./phase2-hydration";
import { isProvisionalShell } from "./provisional-shell";

export type EcommerceCommandTab = "live" | "phase2";

export type Phase2SubFilter =
  | "phase2_sow"
  | "hub_library"
  | "ready_to_promote"
  | "needs_fields";

export type LiveSubView = "grouped_parents" | "sheet_grid";

export const LIVE_TAB_LABEL = "Live E-Commerce";
export const PHASE2_TAB_LABEL = "Phase 2 & New Products";

export const PHASE2_SUBFILTER_LABELS: Record<Phase2SubFilter, string> = {
  phase2_sow: "Phase 2 SOW Backlog (162)",
  hub_library: "Pre-Built Hub Library",
  ready_to_promote: "Ready to Promote",
  needs_fields: "Needs Fields",
};

export function isQboNoiseSku(input: {
  globalSku: string;
  productName?: string | null;
  msrpValue?: number | null;
}): boolean {
  const sku = input.globalSku.trim().toUpperCase();
  const name = (input.productName ?? "").toUpperCase();
  if (name.includes("ACCRUAL BASIS")) return true;
  if (sku.includes("ACCRUAL")) return true;
  if (input.msrpValue != null && input.msrpValue <= 0 && !sku.startsWith("FIN-") && !sku.startsWith("3P-")) {
    return true;
  }
  return false;
}

/** Tab 1: storefront-only rows. */
export function isLiveEcommerceRow(input: {
  globalSku: string;
  syncToWoo: boolean;
  productName?: string | null;
  msrpValue?: number | null;
}): boolean {
  if (!input.syncToWoo) return false;
  if (isQboNoiseSku(input)) return false;
  if (isFinishOrAddonSku(input.globalSku)) return false;
  return isPhase1StorefrontRow({
    globalSku: input.globalSku,
    msrpValue: input.msrpValue ?? null,
  }) || input.globalSku.startsWith("FIN-") || input.globalSku.startsWith("3P-");
}

/** FIN-JOB-* are internal service / labor codes, never storefront products. */
export function isInternalServiceSku(globalSku: string): boolean {
  return globalSku.trim().toUpperCase().startsWith("FIN-JOB-");
}

/**
 * Mia's catalog editor: every active storefront listing across Phase 1 and
 * Phase 2 (showroom / later / sync_to_woo=false). Archived rows never reach here
 * (roster query filters archived_at); QBO noise, finishes/add-ons, and FIN-JOB-*
 * stay hidden.
 */
export function isStorefrontEditorRow(input: {
  globalSku: string;
  productName?: string | null;
  msrpValue?: number | null;
  archivedAt?: string | Date | null;
}): boolean {
  if (input.archivedAt) return false;
  if (isInternalServiceSku(input.globalSku)) return false;
  if (isQboNoiseSku(input)) return false;
  if (isFinishOrAddonSku(input.globalSku)) return false;
  return isPhase1StorefrontRow({
    globalSku: input.globalSku,
    msrpValue: input.msrpValue ?? null,
  });
}

export function readSowPhase(
  attributes: Record<string, unknown> | null | undefined,
): number | null {
  const raw = attributes?.sow_phase;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw.trim() !== "" && Number.isFinite(Number(raw))) {
    return Number(raw);
  }
  return null;
}

export function readBomReadiness(
  attributes: Record<string, unknown> | null | undefined,
): BomReadiness {
  const raw = attributes?.bom_readiness;
  if (raw === "ready" || raw === "needs_variant_heal" || raw === "no_bom_yet") return raw;
  if (isProvisionalShell(attributes)) return "no_bom_yet";
  return "no_bom_yet";
}

export function readOptionCategories(
  attributes: Record<string, unknown> | null | undefined,
): string[] {
  const raw = attributes?.allowed_option_categories;
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean);
  if (typeof raw === "string" && raw.trim()) {
    return raw.split(/[|,]/).map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

export type Phase2RowLike = {
  globalSku: string;
  productName: string;
  syncToWoo: boolean;
  msrpValue: number | null;
  hubLength: string | null;
  hubDepth: string | null;
  hubHeight: string | null;
  hubWeight: string | null;
  attributes?: Record<string, unknown> | null;
};

export function phase2BadgesForRow(row: Phase2RowLike): FieldBadges {
  return evaluateFieldBadges({
    msrp: row.msrpValue,
    length: row.hubLength,
    depth: row.hubDepth,
    height: row.hubHeight,
    weight: row.hubWeight,
    optionCategories: readOptionCategories(row.attributes),
    bomReadiness: readBomReadiness(row.attributes),
  });
}

/** Mia Aluminum Price List CSV (human-readable). */
export function buildMiaAluminumPriceListCsv(
  rows: Array<{
    collection: string;
    product: string;
    size?: string;
    facing?: string;
    sku: string;
    framePolicy: FramePolicy;
    steelBase: number | null;
    aluPrice: number | null;
    salePrice: number | null;
    miaApproved: boolean;
  }>,
): string {
  const headers = [
    "Collection",
    "Product",
    "Size",
    "Facing",
    "SKU",
    "Frame Policy",
    "Steel Base MSRP (reference)",
    "Website Price (Aluminum)",
    "Sale Price",
    "Mia Approved",
  ];
  const esc = (v: string) =>
    /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  const lines = [
    headers.join(","),
    ...rows.map((r) =>
      [
        esc(r.collection),
        esc(r.product),
        esc(r.size ?? ""),
        esc(r.facing ?? ""),
        esc(r.sku),
        esc(framePolicyBadge(r.framePolicy)),
        r.steelBase != null ? r.steelBase.toFixed(2) : "",
        r.aluPrice != null ? r.aluPrice.toFixed(2) : "",
        r.salePrice != null ? r.salePrice.toFixed(2) : "",
        r.miaApproved ? "yes" : "no",
      ].join(","),
    ),
  ];
  return lines.join("\n");
}

/** Phase 1 rows needing Mia spot-check (4 missing Milan + 3 odd-dollar). Exact 7. */
export function needsMiaSpotCheck(input: {
  globalSku: string;
  attributes?: Record<string, unknown> | null;
  wooSku?: string | null;
  /** When true, pending spot-check badge/filter membership is cleared (102/102 parity). */
  miaApproved?: boolean | null;
}): boolean {
  // Approved items never show Needs Spot-Check — odd-dollar PDF notes live in Edit Details.
  if (input.miaApproved === true) return false;

  const sku = input.globalSku.trim().toUpperCase();
  const woo = (input.wooSku ?? "").trim().toUpperCase();
  const identity = woo || sku;
  const spot = phase1SpotCheckSkus().map((s) => s.toUpperCase());

  // Fly Leg BAR is never spot-check (keep mia_approved / $945 path).
  if (identity === "FIN-WFT-FLY-BST-18X18-BAR") return false;

  // Fly Leg odd-dollar is scoped strictly to counter-height woo_sku.
  if (
    sku === "FIN-WFT-FLY-BST-18X18" ||
    identity.startsWith("FIN-WFT-FLY-BST-18X18")
  ) {
    return identity === "FIN-WFT-FLY-BST-18X18-CNT";
  }

  if (spot.includes(identity) || spot.includes(sku) || spot.includes(woo)) return true;

  const flag = readPriceReviewFlag(input.attributes);
  if (flag === PRICE_REVIEW_MISSING || flag === PRICE_REVIEW_ODD) return true;

  const base = sku.replace(/-(LS|RS)$/i, "");
  return spot.some((s) => s === base && !s.includes("FLY-BST-18X18"));
}

/** Odd-dollar / missing-PDF note for Edit Details drawer (not a contradictory row badge). */
export function spotCheckDrawerNote(input: {
  globalSku: string;
  attributes?: Record<string, unknown> | null;
  wooSku?: string | null;
}): string | null {
  const flag = readPriceReviewFlag(input.attributes);
  if (flag === PRICE_REVIEW_ODD) {
    return "Odd-dollar PDF reference — confirm Aluminum MSRP matches Mia sheet before storefront push.";
  }
  if (flag === PRICE_REVIEW_MISSING) {
    return "Missing from Mia PDF — confirm Aluminum MSRP before storefront push.";
  }
  // Fall back: SKU is on the spot-check list even without a price_review_flag.
  const withoutApproval = needsMiaSpotCheck({ ...input, miaApproved: false });
  if (!withoutApproval) return null;
  return "Flagged for Mia spot-check (odd-dollar / PDF reference). Notes stay in this drawer after approval.";
}

export function matchesPhase2SubFilter(
  row: Phase2RowLike,
  filter: Phase2SubFilter,
): boolean {
  if (isQboNoiseSku(row) || isFinishOrAddonSku(row.globalSku)) return false;
  if (!(row.globalSku.startsWith("FIN-") || row.globalSku.startsWith("3P-"))) return false;
  if (row.syncToWoo) return false; // already live

  const sowPhase = readSowPhase(row.attributes);
  const badges = phase2BadgesForRow(row);
  const ready = isReadyToPromote(badges);

  switch (filter) {
    case "phase2_sow":
      return sowPhase === 2;
    case "hub_library":
      return sowPhase !== 2 && (row.msrpValue == null || row.msrpValue > 0);
    case "ready_to_promote":
      return ready;
    case "needs_fields":
      return !ready;
    default:
      return false;
  }
}

/* ─── Phase A: purpose-built ops workspace views ─── */

export type OpsWorkspaceView = "catalog" | "studio3d" | "orders" | "sync";

export type OpsWorkspaceViewDef = {
  id: OpsWorkspaceView;
  label: string;
  testId: string;
  /** Sync & Health is labeled System Tools so daily catalog work stays separate. */
  systemTools?: boolean;
  description: string;
};

export const OPS_WORKSPACE_VIEWS: readonly OpsWorkspaceViewDef[] = [
  {
    id: "catalog",
    label: "Catalog",
    testId: "workspace-view-catalog",
    description: "Product curation, finishes & add-ons, and Needs Review.",
  },
  {
    id: "studio3d",
    label: "3D & Studio",
    testId: "workspace-view-studio3d",
    description: "Upload Studio (Step 1 type selector) and Swatch Queue.",
  },
  {
    id: "orders",
    label: "Orders & Fulfillment",
    testId: "workspace-view-orders",
    description: "Live Orders and Order Desk — no catalog mutation controls.",
  },
  {
    id: "sync",
    label: "Sync & Health",
    testId: "workspace-view-sync",
    systemTools: true,
    description: "WooCommerce Sync and Stack & Ledger Health (System Tools).",
  },
] as const;

/** Portal sub-tab ids — always scoped under one top workspace. */
export type PortalTab =
  | "products"
  | "finishes"
  | "needs_review"
  | "layout_preview"
  | "intake"
  | "swatches_media"
  | "approval_studio"
  | "sync"
  | "stack_health";

export type PortalSubTabDef = {
  id: PortalTab;
  label: string;
  testId: string;
};

/**
 * Contextual second-row tabs for the active top workspace.
 * Orders has none — catalog/sync pills must never appear under Orders.
 */
export function portalSubTabsForWorkspace(
  view: OpsWorkspaceView,
): readonly PortalSubTabDef[] {
  switch (view) {
    case "catalog":
      return [
        { id: "products", label: "Products", testId: "portal-tab-products" },
        {
          id: "finishes",
          label: "Finishes & Add-Ons",
          testId: "portal-tab-finishes",
        },
        {
          id: "needs_review",
          label: "Needs Review",
          testId: "portal-tab-needs-review",
        },
        {
          id: "layout_preview",
          label: "Layout Preview",
          testId: "portal-tab-layout-preview",
        },
      ];
    case "studio3d":
      return [
        {
          id: "approval_studio",
          label: "Approval Studio",
          testId: "portal-tab-approval-studio",
        },
        {
          id: "intake",
          label: "Upload Studio",
          testId: "portal-tab-intake",
        },
        {
          id: "swatches_media",
          label: "Swatch Queue",
          testId: "portal-tab-swatches-media",
        },
      ];
    case "sync":
      return [
        {
          id: "sync",
          label: "WooCommerce Sync",
          testId: "portal-tab-sync",
        },
        {
          id: "stack_health",
          label: "Stack & Ledger Health",
          testId: "portal-tab-stack-health",
        },
      ];
    case "orders":
    default:
      return [];
  }
}

/** True when a sub-tab belongs to the given workspace (guards cross-workspace clicks). */
export function portalTabBelongsToWorkspace(
  tab: PortalTab,
  view: OpsWorkspaceView,
): boolean {
  return portalSubTabsForWorkspace(view).some((t) => t.id === tab);
}

/** Deep link to the photoreal / AR viewer for a storefront or hub SKU. */
export function viewer3dHref(sku: string): string {
  const clean = sku.trim().toUpperCase();
  return `/viewer/3d/${encodeURIComponent(clean)}`;
}

export type Model3dUrlKind = "glb" | "usdz";

/**
 * Pasted 3D / AR model URL. Blank clears (null). Requires http(s); rejects the
 * swapped extension (.usdz in the GLB field and vice versa). Extensionless CDN
 * URLs are accepted with a warning.
 */
export function normalizeModel3dUrl(
  raw: string | null | undefined,
  kind: Model3dUrlKind,
): { ok: true; value: string | null; warning?: string } | { ok: false; error: string } {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return { ok: true, value: null };
  const label = kind === "glb" ? "3D Model (.GLB) URL" : "AR Model (.USDZ) URL";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: `${label} must be a full http(s) URL.` };
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
    return { ok: false, error: `${label} must start with http:// or https://.` };
  }
  const path = parsed.pathname.toLowerCase();
  const other: Model3dUrlKind = kind === "glb" ? "usdz" : "glb";
  if (path.endsWith(`.${other}`)) {
    return {
      ok: false,
      error: `${label} points to a .${other} file — paste it in the ${other === "glb" ? "3D Model (.GLB)" : "AR Model (.USDZ)"} field.`,
    };
  }
  if (!path.endsWith(`.${kind}`)) {
    return { ok: true, value: trimmed, warning: `${label} has no .${kind} suffix — saved as-is.` };
  }
  return { ok: true, value: trimmed };
}

export type PortalEmptyCta = "clear_filters" | "open_sync";

export type PortalEmptyStateCopy = {
  title: string;
  body: string;
  cta: PortalEmptyCta;
  ctaLabel: string;
  /** Active filter chips for zero-result progressive disclosure. */
  filterChips?: Array<{ id: string; label: string; count: number | null }>;
};

/**
 * Plain-English empty state for the products grid.
 * Distinguishes active filters from an empty / unsynced catalog.
 */
export function catalogProductsEmptyState(input: {
  hasActiveFilters: boolean;
  listingsLoadedCount: number;
  filterChips?: Array<{ id: string; label: string; count: number | null }>;
}): PortalEmptyStateCopy {
  if (input.hasActiveFilters) {
    return {
      title: "No products match these filters",
      body: "A product type, readiness, shape, or search filter is active. Clear All Filters to see the full catalog again.",
      cta: "clear_filters",
      ctaLabel: "Clear All Filters",
      filterChips: input.filterChips ?? [],
    };
  }
  if (input.listingsLoadedCount === 0) {
    return {
      title: "No storefront products loaded yet",
      body: "Nothing has synced into this catalog view yet. Open Sync & Health to check the Woo connection or run a staging pull.",
      cta: "open_sync",
      ctaLabel: "Open Sync & Health",
    };
  }
  return {
    title: "No products to show",
    body: "The catalog is loaded, but this view has nothing to display. Try Sync & Health if you expected rows here.",
    cta: "open_sync",
    ctaLabel: "Open Sync & Health",
  };
}

/** Catalog sub-nav: Finishes stay separate from Storefront Add-Ons. */
export const CATALOG_FINISH_NAV_LABEL = "Finishes";
export const CATALOG_ADDON_NAV_LABEL = "Storefront Add-Ons";

export function workspaceViewFromPortalTab(tab: PortalTab): OpsWorkspaceView {
  if (tab === "intake" || tab === "swatches_media" || tab === "approval_studio") {
    return "studio3d";
  }
  if (tab === "sync" || tab === "stack_health") return "sync";
  return "catalog";
}

export function defaultPortalTabForWorkspace(view: OpsWorkspaceView): PortalTab {
  switch (view) {
    case "studio3d":
      return "approval_studio";
    case "sync":
      return "sync";
    case "orders":
      // Orders is workspace-only; keep a safe catalog landing if a tab is required.
      return "products";
    default:
      return "products";
  }
}
