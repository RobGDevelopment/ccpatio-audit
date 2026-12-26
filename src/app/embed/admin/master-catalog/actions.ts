"use server";

import { getDb } from "@/server/db/client";
import { actorDisplayName } from "@/lib/privacy/actor-display-name";
import { createClient } from "@/utils/supabase/server";
import { commercialOverrideAllowed } from "@/server/quotes/override-role";
import {
  finished_goods_catalog,
  sku_mappings,
  quarantine_catalog,
  ecommerce_listings,
  ecommerce_finish_assets,
  ecommerce_roster_gaps,
  ecommerce_storefront_addons,
  ecommerce_customer_documents,
  CUSTOMER_DOC_CORE_COLUMNS,
  ecommerce_customer_document_products,
  cad_uploads,
  product_bom,
  product_bom_draft,
  channel_sync,
  pim_audit_log,
  product_assets,
  third_party_sources,
  nomenclature_collections,
  nomenclature_categories,
  nomenclature_sku_tokens,
  user_roles,
  catalog_ship_profiles,
  product_relations,
  logistics_profiles,
  katana_showroom_snapshot,
  katana_sync_meta,
  mia_resolution_items,
  sku_aliases,
} from "@/server/db/schema";
import { eq, desc, asc, count, and, inArray, sql, max, or, not, like, ilike, isNull } from "drizzle-orm";
import {
  buildFactoryEvidence,
  deriveFactoryReadiness,
  relatedParents,
  type FactoryReadiness,
} from "@/server/factory-bom/derive-readiness";
import { mintHubSkuInTx } from "@/server/master-catalog/mint-hub-sku";
import { createNewProductCore } from "@/server/master-catalog/create-product-core";
import {
  normalizeLegacySku,
  normalizeProductUrl,
  sharedLegacyPatches,
} from "@/lib/ecommerce-roster";
import {
  createAssetSignedUpload,
  createAssetSignedDownload,
  createSignedUploadUrlUpsert,
  getVaultStorage,
  PRODUCT_DOCUMENTS_BUCKET,
} from "@/lib/supabase-storage";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { revalidateShowroomMedia } from "@/server/showroom/revalidate-showroom-media";
import { z } from "zod";
import { buildCompletenessSnapshot, scoreProduct, batchCompletenessSnapshots } from "@/server/pim/completeness";
import { getPimSession, logPimAudit, isEmbedPrincipal, type PimSession } from "@/lib/pim-audit";
import {
  AdminPriceGuardError,
  aluminumMsrpSubmission,
  hasAddonPriceOverrideMutation,
  hasPriceValueChanged,
  requireAdminPriceEditAccess,
} from "@/server/ecommerce/admin-price-guard";
import {
  planAssetUpload,
  confirmAssetCore,
  listVaultAssets,
  KIND_POLICY,
  deleteGalleryAssetCore,
  updateAssetAltTextCore,
  type ConfirmedAsset,
  type VaultAssetView,
} from "@/server/pim/asset-vault";
import type { EcommerceCustomerDocumentCoreRow, ProductAssetKind } from "@/server/db/schema";
import { insertCustomerDocumentCoreRow } from "@/server/docs/unified-docs-service";
import { normalizeStoryInput, storyHtmlToPlainText } from "@/server/pim/html-sanitize";
import {
  requestSeoSuggestion,
  seoAssistantConfigured,
  dimensionsForPrompt,
  SEO_NOT_CONFIGURED,
} from "@/server/pim/seo-assistant";
import { SEO_LIMITS, SLUG_RE, normalizeTags } from "@/lib/seo-limits";
import { deriveDfmFreight } from "@/lib/freight-utils";
import {
  deriveWooSyncStatus,
  fetchWooStoreUnits,
  mapWithConcurrency,
  pushParentToWoo,
  resetWooStoreUnitsMemo,
  resolveWooConnection,
  testWooConnection,
  wooFacingOptionFromSku,
  wooParentContainerSku,
  listingBuildAdditionalInformation,
  wooV3Fetch,
  type WooSyncStatus,
  type HubParentInput,
  type HubVariationInput,
} from "@/server/woocommerce/woo-catalog-sync";
import {
  assertCatalogWriteAllowed,
  CATALOG_PRACTICE_MESSAGE,
} from "@/server/catalog/publish-guard";
import {
  isFinishOrAddonSku,
  isPhase1StorefrontRow,
  readMiaApproval,
  writeMiaApproval,
  type Phase1PortalView,
} from "@/server/ecommerce/phase1-portal";
import {
  extractPreservedSectionalMetaEntries,
  readSectionalBundleFromListingMeta,
  readSectionalMemberLinksFromListingMeta,
  shouldSuppressStandaloneWooPush,
  stripSectionalMetaFromMaterialSlots,
  type SectionalBundleConfig,
  type SectionalComponentCatalogInfo,
  type SectionalMemberLink,
} from "@/server/ecommerce/sectional-bundle-pure";
import {
  classifyFramePolicy,
  DEFAULT_ALU_UPCHARGE_PCT,
  hasHalfCent,
  isMiaPriceLocked,
  roundAluToWholeDollar,
  wooEcommercePrice,
  buildAluAttributePatch,
} from "@/server/ecommerce/alu10-pricing";
import {
  buildMiaAluminumPriceListCsv,
  spotCheckDrawerNote,
} from "@/server/ecommerce/two-tab-portal";
import {
  addEcommerceFinishAsset,
  disableEcommerceFinishAsset,
  enableEcommerceFinishAsset,
  filterActiveEcommerceFinishes,
  listFinishAssets,
  isStaleFinishDisplayName,
  resolveListing3dTarget,
  seedEcommerceFinishAssets,
  updateFinishAsset,
} from "@/server/assets/finish-assets";
import {
  resolveW3dSwatchSyncBaseUrl,
  resolveW3dSwatchSyncMode,
  syncW3dSwatchesAfterFinishChange,
} from "@/server/shipping/w3d-swatch-sync";
import {
  canAccessEcommercePortal,
  canAccessFullMasterCatalog,
  canApproveCatalogProducts,
  canEditCatalogMerchandising,
  canEditWooInfrastructureSecrets,
  NAMED_APPROVER_REQUIRED_ERROR,
  ecommerceFinishBySku,
  ECOMMERCE_FINISH_DISABLED_SENTINEL,
  isEcommerce32FinishSku,
  isFinishSkuLocked,
  storefrontFinishDisplayName,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  detectsImmutableSkuMutation,
  normalizeOptionalSubheaderText,
  portalBuildDimLockKeys,
  portalMerchandisingLockKeys,
  recalculateFreightFromBuildDimensions,
} from "@/server/ecommerce/portal-merchandising";
import type { ExecutiveStackHealth } from "@/server/ecommerce/executive-stack-health";
import {
  buildWooDiagnosticReport,
  type StackLayerPill,
} from "@/server/ecommerce/executive-stack-health";
import { pingGhl, readDlqSnapshot } from "@/server/mission-control/health-probes";
import { isOwnerSuperAdminSession } from "@/server/alerts/dlq-readonly";
import {
  filterExistingFacingChildren,
  pickGroupedSkuRow,
  resolveGroupedSkuCandidates,
} from "@/server/ecommerce/grouped-sku-resolve";
import {
  inferSurfaceProfile,
  stagingPushGuardrailMessage,
  storefrontDisplayTitle,
  type SurfaceProfile,
} from "@/server/ecommerce/portal-readiness";
import {
  deriveFedExLtlLampStatus,
  formatFedExLtlPillLabel,
  formatFreightDimsHealthDetail,
  summarizeFreightDimsCensus,
} from "@/server/ecommerce/freight-dims-census";
import {
  scrubRecordingNotes,
  isLikelyOperatorCustomTitle,
  formatDimPill,
  parseConfigFromRawTitle,
} from "@/server/ecommerce/title-clean";
import {
  buildWebsiteFamilyCards,
  websiteFamilyKeyFor,
  type WebsiteFamilyCard,
} from "@/server/ecommerce/website-families";
import {
  applyWooSizeFamilyMembership,
  membershipSnapshot,
  parseWooSizeFamilyMembership,
  WOO_SIZE_ANCHOR_SKU_KEY,
  WOO_SIZE_PARENT_KEY,
  WOO_SIZE_VARIATION_OF_KEY,
} from "@/server/ecommerce/woo-size-family-membership-pure";
import { deriveFamilyStem } from "@/server/ecommerce/family-variant-builder-pure";
import { WOO_BUILD_DIM_ATTRIBUTE_NAMES } from "@/server/ecommerce/woo-store-provisioner";
import {
  assertSyncTargetLock,
  buildEnvGuardrailsBadgeSnapshot,
  buildMutationPreflightSummary,
  classifyWooTargetEnvironment,
  partnerWooWriteBlockReason,
  type EnvGuardrailsBadgeSnapshot,
  type MutationPreflightKind,
  type MutationPreflightSummary,
  type WooTargetEnvironment,
} from "@/server/pipeline/ledger-mode";
import {
  inferProductArchetype,
  deriveFreightFromBuildDims,
  resolveRosterNetDims,
  mirrorBuildDimsToFgcText,
  allowsTableTopSlot,
  parseFgcTextDim,
  type ProductArchetype,
} from "@/server/ecommerce/build-dims";
import { mergeLocked } from "@/server/ecommerce/catalog-ssot";
import {
  formatCanonicalStorefrontPrice,
  loadMiaAluminumFixture,
  parseStorefrontMoney,
  readStorefrontAluminumOverride,
  resolveCanonicalStorefrontPrice,
} from "@/server/ecommerce/canonical-storefront-price";
import {
  isRemovedStorefrontAddon,
  mergeAssignedAddonsForBulkApply,
  normalizeArchetypeForAddons,
  mergeFamilyAddonsForSibling,
  normalizeAssignedAddonEntries,
  normalizePricingMode,
  resolveListingStorefrontAddons,
  serializeAddonsForWooFeed,
  topAddonMigrationSeedRows,
  type AssignedAddonEntry,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";
import { isGalleryCuratedByOperator } from "@/server/ecommerce/gallery-curation-pure";
import {
  sanitizePortalActionError,
  sanitizeReplayPortalError,
  sanitizeSyncPortalError,
} from "@/server/ecommerce/portal-action-errors";
import {
  describeRosterLoadFailure,
  type RosterLoadFailureCode,
} from "@/server/ecommerce/roster-load-error";
import { filterSwatchesBySurfaceProfile } from "@/server/ecommerce/storefront-swatches";
import {
  isPartnerSession,
  redactListingForPartner,
} from "@/server/ecommerce/partner-portal-access";
import { upgradeToVerifiedCatalogApprover } from "@/server/staff/staff-auth";
import {
  liveCatalogPushBlockReason,
  liveCatalogPushDeniedMessage,
  resolveLiveCatalogPushAccess,
} from "@/server/ecommerce/live-push-trust";
import {
  CUSTOMER_DOCUMENT_MAX_BYTES,
  filterDocumentsForProduct,
  normalizeCustomerDocumentType,
  planCustomerDocumentStoragePath,
  resolveHubPublicOrigin,
  serializeDocumentsForWooFeed,
  type CustomerDocumentRecord,
  type CustomerDocumentType,
  type ResolvedCustomerDocument,
} from "@/server/ecommerce/customer-documents";

/**
 * Woo Regular price via single-price Aluminum truth.
 * Never falls back to steel MSRP or +10% steel upcharges.
 */
function wooRegularFromListing(
  s: EcommerceListing,
  attributes?: Record<string, unknown> | null,
): number | null {
  const resolved = resolveCanonicalStorefrontPrice({
    sku: s.globalSku,
    wooSku: s.wooSku,
    sowName: s.productName,
    storefrontAluminumOverride: readStorefrontAluminumOverride(attributes),
    aluminumMsrp: s.aluminumMsrpValue,
    fixture: loadMiaAluminumFixture(),
  });
  return resolved.price;
}

export type { WooSyncStatus, Phase1PortalView };

/** The AI action needs a real @ccpatio.com person; a human session outranks the embed principal. */
function aiOperatorEligible(session: PimSession): boolean {
  return !isEmbedPrincipal(session) && /@ccpatio\.com$/i.test(session.email);
}

function isUniqueViolation(err: unknown, constraint: string): boolean {
  const e = err as { code?: string; constraint_name?: string; cause?: { code?: string; constraint_name?: string } };
  const code = e?.code ?? e?.cause?.code;
  const name = e?.constraint_name ?? e?.cause?.constraint_name;
  return code === "23505" && (!name || name === constraint);
}

/**
 * Resolve a PIM session, optionally using an explicit embed token from the client.
 * Server Actions call this instead of `getPimSession()` directly so the client-side
 * `embedToken` can authenticate requests when third-party cookies are blocked.
 */
async function resolvePortalSession(
  embedToken?: string | null,
): Promise<PimSession | null> {
  return getPimSession(embedToken);
}

function sessionCanApproveProducts(session: PimSession): boolean {
  return canApproveCatalogProducts({
    email: session.email,
    role: session.ghl_role,
    embedSession: isEmbedPrincipal(session),
    partnerSession: isPartnerSession(session),
  });
}

/**
 * Approval-only session: the normal portal session, upgraded to a verified
 * Staff Sign-In approver (header token or CHIPS cookie) when the iframe session
 * itself cannot approve. Edits never use this upgrade.
 */
async function resolveApproverSession(
  embedToken?: string | null,
): Promise<PimSession | null> {
  const base = await resolvePortalSession(embedToken);
  return upgradeToVerifiedCatalogApprover(base, sessionCanApproveProducts);
}

/**
 * Finish edits save for every editor. Only the live-push allowlist (or a verified Staging
 * target) also pushes the swatch registry to the live WordPress store; anyone else leaves the
 * live swatches untouched until one of them syncs.
 */
async function syncW3dSwatchesAfterFinishChangeFor(
  session: PimSession | null,
  row: Parameters<typeof syncW3dSwatchesAfterFinishChange>[0],
): Promise<void> {
  if (resolveW3dSwatchSyncMode() === "live") {
    const blocked = await liveCatalogPushBlockReason(session, {
      targetHost: resolveW3dSwatchSyncBaseUrl(),
    });
    if (blocked) return;
  }
  await syncW3dSwatchesAfterFinishChange(row);
}

const INTERNAL_OPERATOR_ONLY_ERROR =
  "Forbidden: only CC Patio internal operators may perform this action.";

async function requireInternalCatalogOperator(
  embedToken?: string | null,
): Promise<PimSession> {
  const session = await resolvePortalSession(embedToken);
  if (!session) {
    throw new Error("Unauthorized: valid operator session required.");
  }
  if (isPartnerSession(session)) {
    throw new Error(
      "Forbidden: only CC Patio internal operators may perform this action.",
    );
  }
  return session;
}

/**
 * NOTE: `finished_goods_catalog` is keyed by `global_sku` (no uuid id), and the
 * product name / Katana / Woo IDs live on `sku_mappings`. `id` below is the
 * global SKU.
 */
export interface CatalogItem {
  id: string;
  productName: string;
  globalSku: string;
  msrp: string;
  isWebVisible: boolean;
  imageUrl: string | null;
  dbSynced: boolean;
  katanaSynced: boolean;
  wooSynced: boolean;
  status?: "red" | "amber" | "green";
}

export interface QuarantineItem {
  id: string;
  sheetDescription: string;
  targetMsrp: string;
  isWebVisible: boolean;
  createdAt: Date | null;
}

function formatMoney(raw: string | number | null | undefined): string {
  const n = Number(String(raw ?? "").replace(/[^0-9.-]+/g, ""));
  if (!raw || Number.isNaN(n)) return "$0.00";
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
}

function parsePrice(raw: string): number {
  return Number(raw.replace(/[^0-9.-]+/g, ""));
}

// 1. Fetch Active Catalog (Retail Finished Goods)
export async function getActiveCatalog(
  embedToken?: string | null,
): Promise<CatalogItem[]> {
  const session = await resolvePortalSession(embedToken);
  if (!session) {
    throw new Error("Unauthorized: valid operator session required.");
  }
  if (isPartnerSession(session)) {
    return [];
  }
  const db = getDb();
  const rows = await db
    .select({
      globalSku: finished_goods_catalog.global_sku,
      productName: sku_mappings.original_name,
      msrp: finished_goods_catalog.msrp,
      isWebVisible: finished_goods_catalog.is_web_visible,
      imageUrl: finished_goods_catalog.image_url,
      katanaVariantId: sku_mappings.katana_variant_id,
      wooProductId: sku_mappings.woo_product_id,
      syncToWoo: sku_mappings.sync_to_woo,
    })
    .from(finished_goods_catalog)
    .innerJoin(
      sku_mappings,
      eq(finished_goods_catalog.global_sku, sku_mappings.global_sku),
    )
    .where(
      and(
        eq(sku_mappings.item_type, 'finished_good'),
        inArray(sku_mappings.product_origin, ['manufactured', 'third_party']),
        not(like(sku_mappings.global_sku, 'RM-%')),
        not(like(sku_mappings.global_sku, 'PWD-%')),
        not(like(sku_mappings.global_sku, 'FAB-%')),
        not(like(sku_mappings.global_sku, 'ASM-%')),
        not(like(sku_mappings.global_sku, 'SA-%'))
      )
    )
    .orderBy(sku_mappings.original_name);

  const listingRows = await db
    .select({ globalSku: ecommerce_listings.global_sku, id: ecommerce_listings.id })
    .from(ecommerce_listings);
  const listingsBySku = new Map<string, string>();
  for (const r of listingRows) {
    if (!listingsBySku.has(r.globalSku)) listingsBySku.set(r.globalSku, r.id);
  }

  const itemsForBatch = rows.map(r => ({
    globalSku: r.globalSku,
    listingId: listingsBySku.get(r.globalSku) || "",
    factoryState: "published",
  }));

  const snaps = await batchCompletenessSnapshots(db, itemsForBatch);

  return rows.map((r, idx) => {
    const snap = snaps[idx];
    const { score, canSyncWoo } = scoreProduct(snap);

    let status: "red" | "amber" | "green" | undefined;
    if (canSyncWoo && r.syncToWoo) {
      status = "green";
    } else if (score === 100 && snap.assets.hasPrimary && r.isWebVisible && !r.syncToWoo) {
      status = "amber";
    } else if (r.isWebVisible || r.syncToWoo) {
      status = "red";
    }

    return {
      id: r.globalSku,
      productName: r.productName || "Unnamed Product",
      globalSku: r.globalSku,
      msrp: formatMoney(r.msrp),
      isWebVisible: Boolean(r.isWebVisible),
      imageUrl: r.imageUrl ?? null,
      dbSynced: true,
      katanaSynced: Boolean(r.katanaVariantId),
      wooSynced: Boolean(r.wooProductId),
      status,
    };
  });
}

// 2. Fetch Quarantine Queue
export async function getQuarantineQueue(
  embedToken?: string | null,
): Promise<QuarantineItem[]> {
  const session = await resolvePortalSession(embedToken);
  if (!session) {
    throw new Error("Unauthorized: valid operator session required.");
  }
  if (isPartnerSession(session)) {
    return [];
  }
  const db = getDb();
  const rows = await db
    .select()
    .from(quarantine_catalog)
    .orderBy(desc(quarantine_catalog.created_at));

  return rows.map((r) => ({
    id: r.id,
    sheetDescription: r.sheet_description,
    targetMsrp: formatMoney(r.target_msrp),
    isWebVisible: Boolean(r.is_web_visible),
    createdAt: r.created_at,
  }));
}

// 3. Update MSRP Inline (Admin / SuperAdmin only)
export async function updateProductMSRP(
  id: string,
  newPriceRaw: string,
  embedToken?: string | null,
) {
  await requireAdminPriceEditAccess(embedToken);
  const db = getDb();
  const sanitized = parsePrice(newPriceRaw);
  if (Number.isNaN(sanitized)) throw new Error("Invalid numeric price");

  await db
    .update(finished_goods_catalog)
    .set({ msrp: sanitized.toFixed(2), updated_at: new Date() })
    .where(eq(finished_goods_catalog.global_sku, id));

  revalidatePath("/embed/admin/master-catalog");
  return { success: true };
}

// 4. Toggle Web Visibility
export async function toggleWebVisibility(
  id: string,
  currentStatus: boolean,
  embedToken?: string | null,
) {
  await requireInternalCatalogOperator(embedToken);
  const db = getDb();
  await db
    .update(finished_goods_catalog)
    .set({ is_web_visible: !currentStatus, updated_at: new Date() })
    .where(eq(finished_goods_catalog.global_sku, id));

  revalidatePath("/embed/admin/master-catalog");
  return { success: true };
}

// 5. Mint New Product from Quarantine
export async function mintProductFromQuarantine(data: {
  quarantineId: string;
  productName: string;
  globalSku: string;
  msrp: string;
  isWebVisible: boolean;
  embedToken?: string | null;
}) {
  await requireInternalCatalogOperator(data.embedToken);
  if (data.msrp.trim()) {
    await requireAdminPriceEditAccess(data.embedToken);
  }
  const db = getDb();
  const price = parsePrice(data.msrp);
  const sanitizedPrice = Number.isNaN(price) ? 0 : price;
  const globalSku = data.globalSku.toUpperCase().trim();

  await db.transaction(async (tx) => {
    await tx.insert(sku_mappings).values({
      global_sku: globalSku,
      category: "finished_good",
      item_type: "finished_good",
      original_name: data.productName.trim(),
      source_file: "master-catalog-quarantine",
    });

    await tx.insert(finished_goods_catalog).values({
      global_sku: globalSku,
      msrp: sanitizedPrice.toFixed(2),
      is_web_visible: data.isWebVisible,
    });

    await tx
      .delete(quarantine_catalog)
      .where(eq(quarantine_catalog.id, data.quarantineId));
  });

  revalidatePath("/embed/admin/master-catalog");
  return { success: true, newProductId: globalSku };
}

/* ───────────────────── E-Commerce roster ───────────────────── */

export interface EcommerceListing {
  /** Stable listing id (uuid) — row key, expand key, price-editor key. */
  id: string;
  /** Canonical hub SKU (not unique: several listings can share one). */
  globalSku: string;
  /** Storefront Woo SKU (1:1); falls back to globalSku when unset. */
  wooSku: string;
  productName: string;
  storefrontDisplayTitle?: string | null;
  legacyBaseSku: string | null;
  legacySkuShared: boolean;
  canonicalSkuShared: boolean;
  productUrl: string | null;
  urlSource: "row" | "sibling" | "missing";
  /** Product-type facet. */
  drawingSection: string;
  collectionLabel: string;
  /** Steel MSRP from ecommerce_listings.steel_msrp, formatted for display. */
  /** Display string; an em dash when steel_msrp is null. */
  msrp: string;
  /** Numeric steel MSRP for sorting; null sorts last. */
  msrpValue: number | null;
  aluminumMsrp: string | null;
  /** Numeric Woo Aluminum / Regular price; null when unset. */
  aluminumMsrpValue: number | null;
  marketingDescription: string | null;
  constructionDetails: string | null;
  sheetOrder: number;
  /** Read-only factory readiness, computed once per hub SKU. */
  factory: FactoryReadiness;
  version: number;
  hubVersion: number;
  hubLength: string | null;
  hubDepth: string | null;
  hubWeight: string | null;
  hubHeight: string | null;
  hubArmHeight: string | null;
  hubSitHeight: string | null;
  hubNaFields: string[];
  /** Crated pallet / carton dims from catalog_ship_profiles (Strato J: real CRATE DIMS). */
  shipLengthIn?: string | null;
  shipWidthIn?: string | null;
  shipHeightIn?: string | null;
  shipWeightLb?: string | null;
  /** Additive build dims from finished_goods_catalog (REST push / Build-Dim parity). */
  overallWidthIn?: string | null;
  overallDepthIn?: string | null;
  overallHeightIn?: string | null;
  diameterIn?: string | null;
  radiusIn?: string | null;
  seatHeightIn?: string | null;
  backHeightIn?: string | null;
  armHeightIn?: string | null;
  tableHeightIn?: string | null;
  imageUrl: string | null;
  archivedAt: Date | null;
  katanaVariantId: number | null;
  katanaMatchedSku?: string | null;
  katanaMatchedName?: string | null;
  katanaMatchLocked?: boolean;
  wooProductId: string | null;
  syncToWoo: boolean;
  syncToClover: boolean;
  cloverItemId: string | null;
  qboItemId: string | null;
  baseCost: string | null;
  cost: string | null;
  salePrice: string | null;
  saleEndsAt: string | null;
  isWebVisible: boolean;
  assemblyRequired: boolean;
  warrantyTermMonths: number | null;
  warrantyCovers: string | null;
  thirdParty: {
    vendorName: string | null;
    vendorSku: string | null;
    wholesaleCost: string | null;
  } | null;
  status?: "red" | "amber" | "green";
  /** Native 3D slots (phase 3d-glb-and-hires-swatch-studio). Never sent in Woo images[]. */
  model3dGlbUrl?: string | null;
  model3dUsdzUrl?: string | null;
  model3dPosterUrl?: string | null;
  model3dFileSize?: number | null;
  model3dUploadedBy?: string | null;
  model3dUpdatedAt?: string | null;
  model3dMaterialSlots?: unknown[];
  /** Multi-Piece Sectional / Set configuration stored in existing JSONB metadata. */
  sectionalBundle?: SectionalBundleConfig | null;
  /** Parent set links when this SKU is included as a component in a Multi-Piece Set. */
  sectionalMemberLinks?: SectionalMemberLink[];
  galleryImageUrls?: string[];
  /** Phase 5.1: true when an operator deleted / re-ordered gallery photos in Hub. */
  galleryCurated?: boolean;
  assignedAddons?: AssignedAddonEntry[];
  /** Storefront launch cohort: `phase_1` | `later` (default later). */
  launchPhase?: "phase_1" | "later" | string | null;
}

export interface EcommerceRosterGap {
  globalSku: string;
  productName: string;
  reason: string;
}

export interface EcommerceRoster {
  listings: EcommerceListing[];
  gaps: EcommerceRosterGap[];
}

interface ListingFields {
  id: string;
  globalSku: string;
  wooSku?: string | null;
  productName: string;
  storefrontDisplayTitle?: string | null;
  legacyBaseSku: string | null;
  legacySkuShared: boolean;
  canonicalSkuShared: boolean;
  productUrl: string | null;
  urlSource: string;
  drawingSection: string;
  collectionLabel: string;
  aluminumMsrp: string | null;
  marketingDescription: string | null;
  constructionDetails: string | null;
  sheetOrder: number;
  msrp: string | null;
  version: number;
  hubVersion: number;
  hubLength: string | null;
  hubDepth: string | null;
  hubWeight: string | null;
  hubNaFields: string[];
  shipLengthIn?: string | null;
  shipWidthIn?: string | null;
  shipHeightIn?: string | null;
  shipWeightLb?: string | null;
  imageUrl: string | null;
  archivedAt: Date | null;
  katanaVariantId: number | null;
  katanaMatchedSku?: string | null;
  katanaMatchedName?: string | null;
  katanaMatchLocked?: boolean;
  wooProductId: string | null;
  syncToWoo: boolean;
  syncToClover: boolean;
  cloverItemId: string | null;
  qboItemId: string | null;
  baseCost: string | null;
  cost: string | null;
  salePrice: string | null;
  saleEndsAt: Date | null;
  hubHeight: string | null;
  hubArmHeight: string | null;
  hubSitHeight: string | null;
  overallWidthIn?: string | null;
  overallDepthIn?: string | null;
  overallHeightIn?: string | null;
  diameterIn?: string | null;
  radiusIn?: string | null;
  seatHeightIn?: string | null;
  backHeightIn?: string | null;
  armHeightIn?: string | null;
  tableHeightIn?: string | null;
  isWebVisible: boolean;
  assemblyRequired: boolean;
  warrantyTermMonths: number | null;
  warrantyCovers: string | null;
  vendorName: string | null;
  vendorSku: string | null;
  wholesaleCost: string | null;
  model3dGlbUrl?: string | null;
  model3dUsdzUrl?: string | null;
  model3dPosterUrl?: string | null;
  model3dFileSize?: number | null;
  model3dUploadedBy?: string | null;
  model3dUpdatedAt?: Date | null;
  model3dMaterialSlots?: unknown[] | null;
  galleryImageUrls?: string[] | null;
  operatorLockedFields?: string[] | null;
  assignedAddons?: AssignedAddonEntry[] | null;
  launchPhase?: string | null;
}

/** A null steel MSRP displays as an em dash and sorts last (never "$0.00"). */
function toListing(r: ListingFields, factory: FactoryReadiness): EcommerceListing {
  return {
    id: r.id,
    globalSku: r.globalSku,
    wooSku: (r.wooSku || r.globalSku || "").trim().toUpperCase() || r.globalSku,
    productName: r.productName,
    storefrontDisplayTitle: r.storefrontDisplayTitle ?? null,
    legacyBaseSku: r.legacyBaseSku,
    legacySkuShared: r.legacySkuShared,
    canonicalSkuShared: r.canonicalSkuShared,
    productUrl: r.productUrl,
    urlSource:
      r.urlSource === "row" || r.urlSource === "sibling" ? r.urlSource : "missing",
    drawingSection: r.drawingSection,
    collectionLabel: r.collectionLabel,
    msrp: r.msrp === null ? "—" : formatMoney(r.msrp),
    msrpValue: r.msrp === null ? null : parsePrice(r.msrp) || 0,
    aluminumMsrp: r.aluminumMsrp ? formatMoney(r.aluminumMsrp) : null,
    aluminumMsrpValue: r.aluminumMsrp === null ? null : parsePrice(r.aluminumMsrp) || 0,
    // Defence in depth: legacy rows may hold plain text or unsanitized HTML.
    marketingDescription: normalizeStoryInput(r.marketingDescription),
    constructionDetails: normalizeStoryInput(r.constructionDetails),
    sheetOrder: r.sheetOrder,
    factory,
    version: r.version,
    hubVersion: r.hubVersion,
    hubLength: r.hubLength,
    hubDepth: r.hubDepth,
    hubWeight: r.hubWeight,
    hubNaFields: r.hubNaFields || [],
    shipLengthIn: r.shipLengthIn ?? null,
    shipWidthIn: r.shipWidthIn ?? null,
    shipHeightIn: r.shipHeightIn ?? null,
    shipWeightLb: r.shipWeightLb ?? null,
    imageUrl: r.imageUrl,
    archivedAt: r.archivedAt,
    katanaVariantId: r.katanaVariantId,
    katanaMatchedSku: r.katanaMatchedSku ?? null,
    katanaMatchedName: r.katanaMatchedName ?? null,
    katanaMatchLocked: Boolean(r.katanaMatchLocked),
    wooProductId: r.wooProductId,
    syncToWoo: r.syncToWoo,
    syncToClover: r.syncToClover,
    cloverItemId: r.cloverItemId,
    qboItemId: r.qboItemId,
    baseCost: r.baseCost,
    cost: r.cost,
    salePrice: r.salePrice,
    saleEndsAt: r.saleEndsAt ? r.saleEndsAt.toISOString() : null,
    hubHeight: r.hubHeight,
    hubArmHeight: r.hubArmHeight,
    hubSitHeight: r.hubSitHeight,
    overallWidthIn: r.overallWidthIn ?? null,
    overallDepthIn: r.overallDepthIn ?? null,
    overallHeightIn: r.overallHeightIn ?? null,
    diameterIn: r.diameterIn ?? null,
    radiusIn: r.radiusIn ?? null,
    seatHeightIn: r.seatHeightIn ?? null,
    backHeightIn: r.backHeightIn ?? null,
    armHeightIn: r.armHeightIn ?? null,
    tableHeightIn: r.tableHeightIn ?? null,
    isWebVisible: r.isWebVisible,
    assemblyRequired: r.assemblyRequired,
    warrantyTermMonths: r.warrantyTermMonths,
    warrantyCovers: r.warrantyCovers,
    thirdParty: (r.vendorName || r.vendorSku || r.wholesaleCost) ? {
      vendorName: r.vendorName,
      vendorSku: r.vendorSku,
      wholesaleCost: r.wholesaleCost,
    } : null,
    model3dGlbUrl: r.model3dGlbUrl ?? null,
    model3dUsdzUrl: r.model3dUsdzUrl ?? null,
    model3dPosterUrl: r.model3dPosterUrl ?? null,
    model3dFileSize: r.model3dFileSize ?? null,
    model3dUploadedBy: r.model3dUploadedBy ?? null,
    assignedAddons: Array.isArray(r.assignedAddons) ? r.assignedAddons : [],
    model3dUpdatedAt: r.model3dUpdatedAt ? r.model3dUpdatedAt.toISOString() : null,
    model3dMaterialSlots: stripSectionalMetaFromMaterialSlots(r.model3dMaterialSlots),
    sectionalBundle: readSectionalBundleFromListingMeta(r.model3dMaterialSlots),
    sectionalMemberLinks: readSectionalMemberLinksFromListingMeta(r.model3dMaterialSlots),
    galleryImageUrls: Array.isArray(r.galleryImageUrls) ? r.galleryImageUrls : [],
    galleryCurated: isGalleryCuratedByOperator(r.operatorLockedFields),
    launchPhase:
      r.launchPhase === "phase_1" || r.launchPhase === "later"
        ? r.launchPhase
        : r.launchPhase
          ? String(r.launchPhase)
          : "later",
  };
}

/**
 * Hub fields for a finished good that has no ecommerce listing.
 * `id` is empty so hub save does not look up a listing row.
 */
export async function getHubProductForDrawer(
  globalSku: string,
  embedToken?: string | null,
): Promise<EcommerceListing | null> {
  const session = await resolvePortalSession(embedToken);
  if (!session) {
    throw new Error("Unauthorized: valid operator session required.");
  }
  const db = getDb();
  const grouped = resolveGroupedSkuCandidates(globalSku);
  const candidates = [
    ...new Set([grouped.requestedSku, grouped.parentSku, ...grouped.childSkus].filter(Boolean)),
  ];
  const hits = await db
    .select({
      globalSku: sku_mappings.global_sku,
      productName: sku_mappings.original_name,
      hubVersion: sku_mappings.version,
      syncToWoo: sku_mappings.sync_to_woo,
      syncToClover: sku_mappings.sync_to_clover,
      cloverItemId: sku_mappings.clover_item_id,
      qboItemId: sku_mappings.qbo_item_id,
      baseCost: sku_mappings.base_cost,
      length: finished_goods_catalog.length,
      depth: finished_goods_catalog.depth,
      height: finished_goods_catalog.height,
      armHeight: finished_goods_catalog.arm_height,
      sitHeight: finished_goods_catalog.sit_height,
      weight: finished_goods_catalog.weight,
      naFields: finished_goods_catalog.na_fields,
      imageUrl: finished_goods_catalog.image_url,
      katanaVariantId: sku_mappings.katana_variant_id,
      wooProductId: sku_mappings.woo_product_id,
      isWebVisible: finished_goods_catalog.is_web_visible,
      assemblyRequired: finished_goods_catalog.assembly_required,
      warrantyTermMonths: finished_goods_catalog.warranty_term_months,
      warrantyCovers: finished_goods_catalog.warranty_covers,
      cost: finished_goods_catalog.cost,
      vendorName: third_party_sources.vendor_name,
      vendorSku: third_party_sources.vendor_sku,
      wholesaleCost: third_party_sources.wholesale_cost,
    })
    .from(sku_mappings)
    .leftJoin(finished_goods_catalog, eq(finished_goods_catalog.global_sku, sku_mappings.global_sku))
    .leftJoin(third_party_sources, eq(third_party_sources.global_sku, sku_mappings.global_sku))
    .where(inArray(sku_mappings.global_sku, candidates))
    .limit(8);
  const picked = pickGroupedSkuRow(hits, globalSku);
  const row = picked.row;
  if (!row) return null;

  const readiness = await getFactoryReadinessMap([row.globalSku]);
  return {
    id: "",
    globalSku: row.globalSku,
    wooSku: row.globalSku,
    productName: row.productName || "Unnamed Product",
    legacyBaseSku: null,
    legacySkuShared: false,
    canonicalSkuShared: false,
    productUrl: null,
    urlSource: "missing",
    drawingSection: "",
    collectionLabel: "",
    msrp: "—",
    msrpValue: null,
    aluminumMsrp: null,
    aluminumMsrpValue: null,
    marketingDescription: null,
    constructionDetails: null,
    sheetOrder: 0,
    factory: readiness.get(globalSku) ?? UNKNOWN_FACTORY_READINESS,
    version: 0,
    hubVersion: row.hubVersion,
    hubLength: row.length,
    hubDepth: row.depth,
    hubWeight: row.weight,
    hubHeight: row.height,
    hubArmHeight: row.armHeight,
    hubSitHeight: row.sitHeight,
    hubNaFields: row.naFields ?? [],
    imageUrl: row.imageUrl,
    archivedAt: null,
    katanaVariantId: row.katanaVariantId,
    wooProductId: row.wooProductId,
    syncToWoo: Boolean(row.syncToWoo),
    syncToClover: Boolean(row.syncToClover),
    cloverItemId: row.cloverItemId,
    qboItemId: row.qboItemId,
    baseCost: isPartnerSession(session) ? null : row.baseCost,
    cost: isPartnerSession(session) ? null : row.cost,
    salePrice: null,
    saleEndsAt: null,
    isWebVisible: Boolean(row.isWebVisible),
    assemblyRequired: Boolean(row.assemblyRequired),
    warrantyTermMonths: row.warrantyTermMonths,
    warrantyCovers: row.warrantyCovers,
    thirdParty: row.vendorName || row.vendorSku || row.wholesaleCost
      ? isPartnerSession(session)
        ? {
            vendorName: null,
            vendorSku: null,
            wholesaleCost: null,
          }
        : {
            vendorName: row.vendorName,
            vendorSku: row.vendorSku,
            wholesaleCost: row.wholesaleCost,
          }
      : null,
  };
}

/** Safe default if a hub SKU is ever missing from the readiness map. */
const UNKNOWN_FACTORY_READINESS: FactoryReadiness = {
  state: "missing_cad",
  sublabel: "Unknown",
  cadFilename: null,
  cadStatus: null,
  draftRollup: "none",
  liveRecipe: false,
  katanaStatus: null,
  recipePublished: false,
};

// 6. E-Commerce roster (listings ⨝ sku_mappings) + gaps. Price is the listing's
// own steel_msrp: finished_goods_catalog.msrp is one number per hub SKU and
// can't represent several listings that share a SKU.
export async function getFactoryReadinessMap(hubSkus: string[]) {
  const db = getDb();
  const parentSkus = [...new Set(hubSkus.flatMap(relatedParents))];
  const [cadRows, draftRows, liveRows, katanaRows, auditRows] =
    hubSkus.length === 0
      ? [[], [], [], [], []]
      : await Promise.all([
          db
            .select({
              global_sku: cad_uploads.global_sku,
              ext: cad_uploads.ext,
              status: cad_uploads.status,
              original_filename: cad_uploads.original_filename,
              created_at: cad_uploads.created_at,
            })
            .from(cad_uploads)
            .where(inArray(cad_uploads.global_sku, hubSkus)),
          db
            .select({
              parent_sku: product_bom_draft.parent_sku,
              status: product_bom_draft.status,
            })
            .from(product_bom_draft)
            .where(inArray(product_bom_draft.parent_sku, parentSkus)),
          db
            .selectDistinct({ parent_sku: product_bom.parent_sku })
            .from(product_bom)
            .where(inArray(product_bom.parent_sku, parentSkus)),
          db
            .select({
              global_sku: channel_sync.global_sku,
              status: channel_sync.status,
            })
            .from(channel_sync)
            .where(
              and(
                eq(channel_sync.channel, "katana"),
                inArray(channel_sync.global_sku, hubSkus),
              ),
            ),
          db
            .selectDistinct({ global_sku: pim_audit_log.global_sku })
            .from(pim_audit_log)
            .where(
              and(
                eq(pim_audit_log.action, "factory_bom_katana_recipes"),
                inArray(pim_audit_log.global_sku, hubSkus),
              ),
            ),
        ]);

  const evidence = buildFactoryEvidence(hubSkus, {
    cadRows,
    draftRows,
    liveParents: liveRows.map((r) => r.parent_sku),
    katanaRows,
    auditSkus: auditRows.flatMap((r) => (r.global_sku ? [r.global_sku] : [])),
  });
  const readiness = new Map<string, FactoryReadiness>();
  for (const [sku, ev] of evidence) readiness.set(sku, deriveFactoryReadiness(ev));
  return readiness;
}

export async function getEcommerceRoster(
  embedToken?: string | null,
): Promise<EcommerceRoster> {
  const session = await resolvePortalSession(embedToken);
  if (!session) {
    throw new Error("Unauthorized embed session.");
  }
  const partnerRedacted = isPartnerSession(session);
  const db = getDb();
  const [rows, gapRows] = await Promise.all([
    db
      .select({
        id: ecommerce_listings.id,
        globalSku: ecommerce_listings.global_sku,
        wooSku: ecommerce_listings.woo_sku,
        productName: ecommerce_listings.product_name,
        legacyBaseSku: ecommerce_listings.legacy_base_sku,
        legacySkuShared: ecommerce_listings.legacy_sku_shared,
        canonicalSkuShared: ecommerce_listings.canonical_sku_shared,
        productUrl: ecommerce_listings.product_url,
        urlSource: ecommerce_listings.url_source,
        drawingSection: ecommerce_listings.drawing_section,
        collectionLabel: ecommerce_listings.collection_label,
        aluminumMsrp: ecommerce_listings.aluminum_msrp,
        marketingDescription: ecommerce_listings.marketing_description,
        constructionDetails: ecommerce_listings.construction_details,
        sheetOrder: ecommerce_listings.sheet_order,
        msrp: ecommerce_listings.steel_msrp,
        version: ecommerce_listings.version,
        archivedAt: ecommerce_listings.archived_at,
        hubVersion: sku_mappings.version,
        hubLength: finished_goods_catalog.length,
        hubDepth: finished_goods_catalog.depth,
        hubWeight: finished_goods_catalog.weight,
        shipLengthIn: catalog_ship_profiles.length_in,
        shipWidthIn: catalog_ship_profiles.width_in,
        shipHeightIn: catalog_ship_profiles.height_in,
        shipWeightLb: catalog_ship_profiles.weight_lb,
        shipFreightAutoDerived: catalog_ship_profiles.freight_auto_derived,
        rosterNetWeightLbs: finished_goods_catalog.net_weight_lbs,
        hubNaFields: finished_goods_catalog.na_fields,
        imageUrl: finished_goods_catalog.image_url,
        katanaVariantId: sku_mappings.katana_variant_id,
        katanaMatchedSku: sku_mappings.katana_matched_sku,
        katanaMatchedName: sku_mappings.katana_matched_name,
        katanaMatchLocked: sku_mappings.katana_match_locked,
        wooProductId: sku_mappings.woo_product_id,
        syncToWoo: sku_mappings.sync_to_woo,
        syncToClover: sku_mappings.sync_to_clover,
        cloverItemId: sku_mappings.clover_item_id,
        qboItemId: sku_mappings.qbo_item_id,
        baseCost: sku_mappings.base_cost,
        cost: finished_goods_catalog.cost,
        salePrice: ecommerce_listings.sale_price,
        saleEndsAt: ecommerce_listings.sale_ends_at,
        storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
        hubHeight: finished_goods_catalog.height,
        hubArmHeight: finished_goods_catalog.arm_height,
        hubSitHeight: finished_goods_catalog.sit_height,
        overallWidthIn: finished_goods_catalog.overall_width_in,
        overallDepthIn: finished_goods_catalog.overall_depth_in,
        overallHeightIn: finished_goods_catalog.overall_height_in,
        diameterIn: finished_goods_catalog.diameter_in,
        radiusIn: finished_goods_catalog.radius_in,
        seatHeightIn: finished_goods_catalog.seat_height_in,
        backHeightIn: finished_goods_catalog.back_height_in,
        armHeightIn: finished_goods_catalog.arm_height_in,
        tableHeightIn: finished_goods_catalog.table_height_in,
        isWebVisible: finished_goods_catalog.is_web_visible,
        assemblyRequired: finished_goods_catalog.assembly_required,
        warrantyTermMonths: finished_goods_catalog.warranty_term_months,
        warrantyCovers: finished_goods_catalog.warranty_covers,
        vendorName: third_party_sources.vendor_name,
        vendorSku: third_party_sources.vendor_sku,
        wholesaleCost: third_party_sources.wholesale_cost,
        model3dGlbUrl: ecommerce_listings.model_3d_glb_url,
        model3dUsdzUrl: ecommerce_listings.model_3d_usdz_url,
        model3dPosterUrl: ecommerce_listings.model_3d_poster_url,
        model3dFileSize: ecommerce_listings.model_3d_file_size,
        model3dUploadedBy: ecommerce_listings.model_3d_uploaded_by,
        model3dUpdatedAt: ecommerce_listings.model_3d_updated_at,
        model3dMaterialSlots: ecommerce_listings.model_3d_material_slots,
        galleryImageUrls: ecommerce_listings.gallery_image_urls,
        operatorLockedFields: ecommerce_listings.operator_locked_fields,
        assignedAddons: ecommerce_listings.assigned_addons,
        launchPhase: ecommerce_listings.launch_phase,
      })
      .from(ecommerce_listings)
      .innerJoin(
        sku_mappings,
        eq(ecommerce_listings.global_sku, sku_mappings.global_sku),
      )
      .leftJoin(
        finished_goods_catalog,
        eq(sku_mappings.global_sku, finished_goods_catalog.global_sku),
      )
      .leftJoin(
        catalog_ship_profiles,
        eq(sku_mappings.global_sku, catalog_ship_profiles.global_sku),
      )
      .leftJoin(
        third_party_sources,
        eq(sku_mappings.global_sku, third_party_sources.global_sku),
      )
      .where(
        and(
          isNull(ecommerce_listings.archived_at),
          eq(sku_mappings.item_type, 'finished_good'),
          inArray(sku_mappings.product_origin, ['manufactured', 'third_party']),
          not(like(sku_mappings.global_sku, 'RM-%')),
          not(like(sku_mappings.global_sku, 'PWD-%')),
          not(like(sku_mappings.global_sku, 'FAB-%')),
          not(like(sku_mappings.global_sku, 'ASM-%')),
          not(like(sku_mappings.global_sku, 'SA-%'))
        )
      )
      .orderBy(asc(ecommerce_listings.sheet_order)),
    db
      .select()
      .from(ecommerce_roster_gaps)
      .where(
        and(
          not(like(ecommerce_roster_gaps.global_sku, 'RM-%')),
          not(like(ecommerce_roster_gaps.global_sku, 'PWD-%')),
          not(like(ecommerce_roster_gaps.global_sku, 'FAB-%')),
          not(like(ecommerce_roster_gaps.global_sku, 'ASM-%')),
          not(like(ecommerce_roster_gaps.global_sku, 'SA-%'))
        )
      )
      .orderBy(asc(ecommerce_roster_gaps.product_name)),
  ]);

  const hubSkus = [...new Set(rows.map((r) => r.globalSku))];
  const readiness = await getFactoryReadinessMap(hubSkus);

  const itemsForBatch = rows.map(r => ({
    globalSku: r.globalSku,
    listingId: r.id,
    factoryState: readiness.get(r.globalSku)?.state ?? "unknown",
  }));

  const snaps = await batchCompletenessSnapshots(db, itemsForBatch);

  const listings: EcommerceListing[] = rows.map((r, idx) => {
    // Phase 0d: hub* dims feed product display, Woo `dimensions` and size labels, so they are
    // NET. An operator-entered (net) ship profile still wins over legacy FGC text; a crated
    // (build + 4) profile never reaches the product — build dims, then crate − 4.
    const netDims = resolveRosterNetDims({
      legacyLength: r.hubLength,
      legacyDepth: r.hubDepth,
      legacyHeight: r.hubHeight,
      legacyWeight: r.hubWeight,
      overallWidthIn: r.overallWidthIn,
      overallDepthIn: r.overallDepthIn,
      overallHeightIn: r.overallHeightIn,
      diameterIn: r.diameterIn,
      netWeightLbs: r.rosterNetWeightLbs,
      shipLengthIn: r.shipLengthIn,
      shipWidthIn: r.shipWidthIn,
      shipHeightIn: r.shipHeightIn,
      shipWeightLb: r.shipWeightLb,
      freightAutoDerived: r.shipFreightAutoDerived,
      globalSku: r.globalSku,
    });
    const listing = toListing({
      ...r,
      hubLength: netDims.length,
      hubDepth: netDims.depth,
      hubHeight: netDims.height,
      hubWeight: netDims.weight,
      hubNaFields: r.hubNaFields || [],
      isWebVisible: Boolean(r.isWebVisible),
      assemblyRequired: Boolean(r.assemblyRequired)
    }, readiness.get(r.globalSku) ?? UNKNOWN_FACTORY_READINESS);
    
    const snap = snaps[idx];
    const { score, canSyncWoo } = scoreProduct(snap);
    
    let status: "red" | "amber" | "green" | undefined;
    if (canSyncWoo && r.syncToWoo) {
      status = "green";
    } else if (score === 100 && snap.assets.hasPrimary && r.isWebVisible && !r.syncToWoo) {
      status = "amber";
    } else if (r.isWebVisible || r.syncToWoo) {
      status = "red";
    }

    const full = { ...listing, status };
    return partnerRedacted ? redactListingForPartner(full) : full;
  });

  const gaps: EcommerceRosterGap[] = partnerRedacted
    ? []
    : gapRows.map((g) => ({
        globalSku: g.global_sku,
        productName: g.product_name,
        reason: g.reason,
      }));

  return { listings, gaps };
}

// 7. Legacy portal MSRP edit — ALWAYS writes aluminum_msrp (storefront Regular)
// keyed by listing id / woo_sku. Never mutates sibling SKUs that share a
// canonical Resale bucket. steel_msrp is left untouched.
export async function updateListingMsrp(
  id: string,
  newPriceRaw: string,
  embedToken?: string | null,
) {
  await requireAdminPriceEditAccess(embedToken);
  const result = await updateListingAluminumMsrp(id, newPriceRaw, embedToken);
  if (!result.ok) throw new Error(result.error);
  const db = getDb();
  const [row] = await db
    .select({
      version: ecommerce_listings.version,
      wooSku: ecommerce_listings.woo_sku,
      globalSku: ecommerce_listings.global_sku,
    })
    .from(ecommerce_listings)
    .where(eq(ecommerce_listings.id, id))
    .limit(1);
  revalidatePath("/embed/admin/master-catalog");
  return {
    success: true,
    mirroredSku: row?.wooSku || row?.globalSku || null,
    version: row?.version ?? 0,
  };
}

// 8. Inline link. Writes product_url + url_source=row + the operator flag so a
// re-seed keeps it. Never copies the URL onto sibling listings.
export async function updateListingUrl(
  id: string,
  raw: string,
  embedToken?: string | null,
): Promise<{ url: string; version: number }> {
  await requireInternalCatalogOperator(embedToken);
  const n = normalizeProductUrl(raw);
  if (!n.ok) throw new Error(n.error);
  const db = getDb();
  const [row] = await db
    .update(ecommerce_listings)
    .set({
      product_url: n.value,
      url_source: "row",
      url_operator_set: true,
      updated_at: new Date(),
      version: sql`version + 1`,
    })
    .where(eq(ecommerce_listings.id, id))
    .returning({ id: ecommerce_listings.id, version: ecommerce_listings.version });
  if (!row) throw new Error("Listing not found");
  revalidatePath("/embed/admin/master-catalog");
  return { url: n.value, version: row.version };
}

// 9. Inline legacy base SKU. Recomputes legacy_sku_shared for every listing and
// returns each flag that changed (including a previous twin that lost its chip).
export async function updateListingLegacySku(
  id: string,
  raw: string,
  embedToken?: string | null,
): Promise<{
  legacyBaseSku: string;
  sharedPatches: { id: string; legacySkuShared: boolean }[];
  version: number;
}> {
  await requireInternalCatalogOperator(embedToken);
  const n = normalizeLegacySku(raw);
  if (!n.ok) throw new Error(n.error);
  const db = getDb();
  const sharedPatches = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(ecommerce_listings)
      .set({
        legacy_base_sku: n.value,
        legacy_operator_set: true,
        updated_at: new Date(),
        version: sql`version + 1`,
      })
      .where(eq(ecommerce_listings.id, id))
      .returning({ id: ecommerce_listings.id, version: ecommerce_listings.version });
    if (!row) throw new Error("Listing not found");

    const all = await tx
      .select({
        id: ecommerce_listings.id,
        productName: ecommerce_listings.product_name,
        legacyBaseSku: ecommerce_listings.legacy_base_sku,
        legacySkuShared: ecommerce_listings.legacy_sku_shared,
      })
      .from(ecommerce_listings);
    const patches = sharedLegacyPatches(all);
    for (const p of patches) {
      await tx
        .update(ecommerce_listings)
        .set({ legacy_sku_shared: p.legacySkuShared })
        .where(eq(ecommerce_listings.id, p.id));
    }
    return { patches, version: row.version };
  });
  revalidatePath("/embed/admin/master-catalog");
  return { legacyBaseSku: n.value, sharedPatches: sharedPatches.patches, version: sharedPatches.version };
}

export interface MintHubSkuResult {
  globalSku: string;
  listings: EcommerceListing[];
  sharedPatches: { id: string; canonicalSkuShared: boolean }[];
  promotedGapNames: string[];
}

// 10. Mint a hub SKU from a gap group in ONE transaction (see mintHubSkuInTx).
// No Katana / WooCommerce / CAD call.
export async function mintHubSkuFromGap(
  globalSku: string,
  embedToken?: string | null,
): Promise<MintHubSkuResult> {
  await requireInternalCatalogOperator(embedToken);
  const db = getDb();
  const result = await db.transaction((tx) => mintHubSkuInTx(tx, globalSku));
  revalidatePath("/embed/admin/master-catalog");

  // A brand-new hub SKU has no CAD, drafts, recipe or Katana row.
  const factory = deriveFactoryReadiness({
    liveRecipe: false,
    draftStatuses: [],
    latestDae: null,
    katanaStatus: null,
    recipePublished: false,
  });
  return {
    globalSku: globalSku.trim().toUpperCase(),
    listings: result.inserted.map((r) =>
      toListing(
        {
          id: r.id,
          globalSku: r.global_sku,
          productName: r.product_name,
          legacyBaseSku: r.legacy_base_sku,
          legacySkuShared: r.legacy_sku_shared,
          canonicalSkuShared: r.canonical_sku_shared,
          productUrl: r.product_url,
          urlSource: r.url_source,
          drawingSection: r.drawing_section,
          collectionLabel: r.collection_label,
          aluminumMsrp: r.aluminum_msrp,
          marketingDescription: r.marketing_description,
          constructionDetails: r.construction_details,
          sheetOrder: r.sheet_order,
          msrp: r.steel_msrp,
          version: 1,
          hubVersion: 1,
          hubLength: null,
          hubDepth: null,
          hubWeight: null,
          hubNaFields: [],
          imageUrl: null,
          archivedAt: null,
          katanaVariantId: null,
          wooProductId: null,
          syncToWoo: false,
          syncToClover: false,
          cloverItemId: null,
          qboItemId: null,
          baseCost: null,
          cost: null,
          salePrice: null,
          saleEndsAt: null,
          hubHeight: null,
          hubArmHeight: null,
          hubSitHeight: null,
          isWebVisible: false,
          assemblyRequired: false,
          warrantyTermMonths: null,
          warrantyCovers: null,
          vendorName: null,
          vendorSku: null,
          wholesaleCost: null,
        },
        factory,
      ),
    ),
    sharedPatches: result.sharedPatches,
    promotedGapNames: result.promotedGapNames,
  };
}

// 11. Drawer save for listing fields. Uses expectedVersion for optimistic locking.
export async function updateListingInDrawer(
  id: string,
  expectedVersion: number,
  payload: {
    productName: string;
    drawingSection: string;
    collectionLabel: string;
    steelMsrp: string | null; // formatted or raw, will parse
    aluminumMsrp: string | null;
    legacyBaseSku: string | null;
    productUrl: string | null;
    salePrice: string | null;
    saleEndsAt: string | null;
  },
  embedToken?: string | null,
) {
  await requireInternalCatalogOperator(embedToken);
  const db = getDb();
  const parsedPrice = payload.steelMsrp ? parsePrice(payload.steelMsrp) : null;
  const fixedPrice = parsedPrice !== null && !Number.isNaN(parsedPrice) ? parsedPrice.toFixed(2) : null;
  
  const parsedAlumPrice = payload.aluminumMsrp ? parsePrice(payload.aluminumMsrp) : null;
  
  const parsedSalePrice = payload.salePrice ? parsePrice(payload.salePrice) : null;
  const fixedSalePrice = parsedSalePrice !== null && !Number.isNaN(parsedSalePrice) ? parsedSalePrice.toFixed(2) : null;

  if (parsedSalePrice !== null && !Number.isNaN(parsedSalePrice)) {
    if (parsedSalePrice <= 0) {
      throw new Error("Sale price must be greater than zero.");
    }
    if (!payload.saleEndsAt) {
      throw new Error("Sale price requires an end date.");
    }
    if (parsedPrice !== null && parsedSalePrice >= parsedPrice) {
      throw new Error("Sale price must be less than Steel MSRP.");
    }
    if (parsedAlumPrice !== null && parsedSalePrice >= parsedAlumPrice) {
      throw new Error("Sale price must be less than Aluminum MSRP.");
    }
  } else {
    // If salePrice is cleared, force saleEndsAt to null
    payload.saleEndsAt = null;
  }

  const { HUB_SSOT_CANARY_SKU, HUB_SSOT_STEEL_FLOOR, HUB_SSOT_ALUMINUM_FLOOR } = await import(
    "@/server/ecommerce/hub-connection-test-order-check"
  );
  const [floorGuardListing] = await db
    .select({
      sku: ecommerce_listings.global_sku,
      steelMsrp: ecommerce_listings.steel_msrp,
      aluminumMsrp: ecommerce_listings.aluminum_msrp,
      salePrice: ecommerce_listings.sale_price,
    })
    .from(ecommerce_listings)
    .where(eq(ecommerce_listings.id, id))
    .limit(1);
  const priceChanged =
    floorGuardListing &&
    (hasPriceValueChanged(floorGuardListing.steelMsrp, fixedPrice) ||
      hasPriceValueChanged(
        floorGuardListing.aluminumMsrp,
        payload.aluminumMsrp ? parsePrice(payload.aluminumMsrp).toFixed(2) : null,
      ) ||
      hasPriceValueChanged(floorGuardListing.salePrice, fixedSalePrice));
  if (priceChanged) {
    await requireAdminPriceEditAccess(embedToken);
  }
  if (floorGuardListing?.sku?.toUpperCase() === HUB_SSOT_CANARY_SKU) {
    if (parsedPrice !== null && !Number.isNaN(parsedPrice) && parsedPrice < HUB_SSOT_STEEL_FLOOR) {
      throw new Error(
        `Cannot underfloor Hub SSOT steel for ${HUB_SSOT_CANARY_SKU} (floor $${HUB_SSOT_STEEL_FLOOR}).`,
      );
    }
    if (
      parsedAlumPrice !== null &&
      !Number.isNaN(parsedAlumPrice) &&
      parsedAlumPrice < HUB_SSOT_ALUMINUM_FLOOR
    ) {
      throw new Error(
        `Cannot underfloor Hub SSOT aluminum for ${HUB_SSOT_CANARY_SKU} (floor $${HUB_SSOT_ALUMINUM_FLOOR}).`,
      );
    }
  }
  
  const legacyNormal = payload.legacyBaseSku ? normalizeLegacySku(payload.legacyBaseSku) : ({ ok: true, value: null } as const);
  if (!legacyNormal.ok) throw new Error(legacyNormal.error);
  
  const urlNormal = payload.productUrl ? normalizeProductUrl(payload.productUrl) : ({ ok: true, value: null } as const);
  if (!urlNormal.ok) throw new Error(urlNormal.error);

  const sharedPatches = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(ecommerce_listings)
      .set({
        product_name: payload.productName,
        drawing_section: payload.drawingSection,
        collection_label: payload.collectionLabel,
        steel_msrp: fixedPrice,
        aluminum_msrp: payload.aluminumMsrp ? parsePrice(payload.aluminumMsrp).toFixed(2) : null,
        sale_price: fixedSalePrice,
        sale_ends_at: payload.saleEndsAt ? new Date(payload.saleEndsAt) : null,
        legacy_base_sku: legacyNormal.value,
        legacy_operator_set: legacyNormal.value ? true : false,
        product_url: urlNormal.value,
        url_source: urlNormal.value ? "row" : "missing",
        url_operator_set: urlNormal.value ? true : false,
        updated_at: new Date(),
        version: sql`version + 1`,
      })
      .where(
        and(
          eq(ecommerce_listings.id, id),
          eq(ecommerce_listings.version, expectedVersion)
        )
      )
      .returning({ id: ecommerce_listings.id, version: ecommerce_listings.version, globalSku: ecommerce_listings.global_sku });
      
    if (!row) {
      throw new Error("This product was saved by someone else. Reload.");
    }

    // Recompute legacy shared flags
    const all = await tx
      .select({
        id: ecommerce_listings.id,
        productName: ecommerce_listings.product_name,
        legacyBaseSku: ecommerce_listings.legacy_base_sku,
        legacySkuShared: ecommerce_listings.legacy_sku_shared,
      })
      .from(ecommerce_listings);
    const patches = sharedLegacyPatches(all);
    for (const p of patches) {
      await tx
        .update(ecommerce_listings)
        .set({ legacy_sku_shared: p.legacySkuShared })
        .where(eq(ecommerce_listings.id, p.id));
    }
    return patches;
  });

  revalidatePath("/embed/admin/master-catalog");
  return {
    success: true,
    sharedPatches,
  };
}

// 12. Drawer save for hub fields. Uses expectedVersion on sku_mappings.
export async function updateHubInDrawer(
  listingId: string,
  globalSku: string,
  expectedVersion: number,
  payload: {
    length?: string | null;
    depth?: string | null;
    height?: string | null;
    armHeight?: string | null;
    sitHeight?: string | null;
    weight?: string | null;
    imageUrl?: string | null;
    seoTitle?: string | null;
    seoDescription?: string | null;
    slug?: string | null;
    isWebVisible?: boolean;
    baseCost?: string | null;
    cost?: string | null;
    /** Accepted from existing callers. This phase does not write channel sync flags. */
    syncToWoo?: boolean;
    syncToClover?: boolean;
    publishConfirmed?: boolean;
    naFields?: string[];
    assemblyRequired?: boolean;
    warrantyTermMonths?: number | null;
    warrantyCovers?: string | null;
    vendorName?: string | null;
    vendorSku?: string | null;
    wholesaleCost?: string | null;
  }
) {
  const session = await getPimSession();
  if (!session || isEmbedPrincipal(session) || !session.email?.endsWith("@ccpatio.com")) {
    throw new Error("Unauthorized");
  }
  if ("baseCost" in payload || "cost" in payload || "wholesaleCost" in payload) {
    await requireAdminPriceEditAccess();
  }

  const db = getDb();
  
  try {
    await db.transaction(async (tx) => {
    const hubOnly = listingId.length === 0;
    const [listing] = hubOnly
      ? [undefined]
      : await tx
          .select()
          .from(ecommerce_listings)
          .where(eq(ecommerce_listings.id, listingId));

    if (!hubOnly && !listing) throw new Error("Listing not found");

    // 2. Bump version on sku_mappings
    const mappingSet: any = { version: sql`version + 1`, updated_at: new Date() };
    if ("baseCost" in payload) mappingSet.base_cost = payload.baseCost ? parsePrice(payload.baseCost).toFixed(2) : null;

    const [mappingRow] = await tx
      .update(sku_mappings)
      .set(mappingSet)
      .where(
        and(
          eq(sku_mappings.global_sku, globalSku),
          eq(sku_mappings.version, expectedVersion)
        )
      )
      .returning({ globalSku: sku_mappings.global_sku, version: sku_mappings.version });
      
    if (!mappingRow) {
      throw new Error("This product was saved by someone else. Reload.");
    }

    // 2. Update finished_goods_catalog
    const catalogSet: any = { updated_at: new Date() };
    if ("length" in payload) catalogSet.length = payload.length;
    if ("depth" in payload) catalogSet.depth = payload.depth;
    if ("height" in payload) catalogSet.height = payload.height;
    if ("armHeight" in payload) catalogSet.arm_height = payload.armHeight;
    if ("sitHeight" in payload) catalogSet.sit_height = payload.sitHeight;
    if ("weight" in payload) catalogSet.weight = payload.weight;
    if ("imageUrl" in payload) catalogSet.image_url = payload.imageUrl;
    if ("seoTitle" in payload) catalogSet.seo_title = payload.seoTitle;
    if ("seoDescription" in payload) catalogSet.seo_description = payload.seoDescription;
    if ("slug" in payload) catalogSet.slug = payload.slug;
    if ("isWebVisible" in payload) catalogSet.is_web_visible = payload.isWebVisible;
    if ("cost" in payload) catalogSet.cost = payload.cost ? parsePrice(payload.cost).toFixed(2) : null;
    if ("naFields" in payload) catalogSet.na_fields = payload.naFields;
    if ("assemblyRequired" in payload) catalogSet.assembly_required = payload.assemblyRequired;
    if ("warrantyTermMonths" in payload) catalogSet.warranty_term_months = payload.warrantyTermMonths;
    if ("warrantyCovers" in payload) catalogSet.warranty_covers = payload.warrantyCovers;

    await tx
      .insert(finished_goods_catalog)
      .values({ global_sku: globalSku, ...catalogSet })
      .onConflictDoUpdate({
        target: finished_goods_catalog.global_sku,
        set: catalogSet,
      });

    // 3. Update third_party_sources if vendor fields are present
    if ("vendorName" in payload || "vendorSku" in payload || "wholesaleCost" in payload) {
      const tpSet: any = { updated_at: new Date() };
      if ("vendorName" in payload) tpSet.vendor_name = payload.vendorName;
      if ("vendorSku" in payload) tpSet.vendor_sku = payload.vendorSku;
      if ("wholesaleCost" in payload) tpSet.wholesale_cost = payload.wholesaleCost ? parsePrice(payload.wholesaleCost).toFixed(2) : null;
      
      await tx
        .insert(third_party_sources)
        .values({ global_sku: globalSku, ...tpSet })
        .onConflictDoUpdate({
          target: third_party_sources.global_sku,
          set: tpSet,
        });
    }
    });
  } catch (err: unknown) {
    throw err;
  }

  revalidatePath("/embed/admin/master-catalog");
  if ("imageUrl" in payload) revalidateShowroomMedia();
  return { success: true };
}

// 13. Create a brand new product from the empty drawer
import { previewSku } from "@/server/master-catalog/sku-preview";

export async function createSuccessorProduct(
  oldGlobalSku: string,
  listingId: string,
  payload: {
    productName: string;
    collectionLabel: string;
    categoryCode: string;
    categoryLabel: string;
    length: string;
    depth: string;
    origin: "manufactured" | "third_party";
    token?: string;
    collectionCode?: string;
  }
) {
  const db = getDb();
  const session = await getPimSession();
  
  if (!session || isEmbedPrincipal(session) || !session.email?.endsWith("@ccpatio.com")) {
    throw new Error("Unauthorized");
  }

  const preview = await previewSku(
    payload.productName,
    payload.collectionLabel,
    payload.categoryCode,
    payload.length,
    payload.depth,
    null,
    payload.origin,
    payload.token,
    payload.collectionCode,
    payload.categoryLabel
  );

  if (preview.isCollision) {
    throw new Error(`Successor SKU ${preview.sku} already exists as ${preview.existingProductName}`);
  }

  const newSku = preview.sku;

  await db.transaction(async (tx) => {
    const [oldListing] = await tx
      .select()
      .from(ecommerce_listings)
      .where(eq(ecommerce_listings.id, listingId));

    if (!oldListing) throw new Error("Original listing not found");

    await tx.insert(sku_mappings).values({
      global_sku: newSku,
      product_origin: payload.origin,
      category: preview.categoryLabel || "Uncategorized",
      item_type: "finished_good",
      original_name: payload.productName,
      source_file: "master-catalog-successor",
      is_active: true,
    });

    await tx.insert(finished_goods_catalog).values({
      global_sku: newSku,
      length: payload.length,
      depth: payload.depth,
    });

    const { id, created_at, updated_at, ...listingWithoutId } = oldListing as any;
    await tx.insert(ecommerce_listings).values({
      ...listingWithoutId,
      global_sku: newSku,
      version: 1,
    });

    await tx.insert(product_relations).values({
      from_sku: oldGlobalSku,
      to_sku: newSku,
      role: 'successor',
    });
  });

  revalidatePath("/embed/admin/master-catalog");
  return { success: true, newSku };
}
import { matchHubSku } from "@/lib/hub-sku-codes";

export async function previewSkuAction(name: string, collectionLabel: string, categoryCode: string, length: string, depth: string, existingSku?: string | null, origin: "manufactured" | "third_party" = "manufactured", token?: string, collectionCode?: string, categoryLabel?: string) {
  return previewSku(name, collectionLabel, categoryCode, length, depth, existingSku, origin, token, collectionCode, categoryLabel);
}

export async function createNewProduct(payload: {
  productName: string;
  /** Operator-selected label (primary label or alias) for collectionCode. */
  collectionLabel: string;
  categoryCode: string;
  /** Operator-selected label (primary label or alias) for categoryCode. */
  categoryLabel: string;
  length: string;
  depth: string;
  origin: "manufactured" | "third_party";
  token?: string;
  collectionCode?: string;
  embedToken?: string | null;
  thirdPartyFields?: {
    vendorName: string;
    vendorSku: string;
    wholesaleCost: string;
  }
}) {
  await requireInternalCatalogOperator(payload.embedToken);
  if (
    payload.origin === "third_party" ||
    (payload.thirdPartyFields?.wholesaleCost != null &&
      String(payload.thirdPartyFields.wholesaleCost).trim() !== "")
  ) {
    // Setting wholesale_cost is strictly Admin/SuperAdmin-only (P0-3)
    await requireAdminPriceEditAccess(payload.embedToken);
  }
  const db = getDb();
  
  // 1. Validate SKU
  const preview = await previewSku(
    payload.productName,
    payload.collectionLabel,
    payload.categoryCode,
    payload.length,
    payload.depth,
    null,
    payload.origin,
    payload.token,
    payload.collectionCode,
    payload.categoryLabel
  );
  
  if (preview.isCollision) {
    throw new Error(`SKU ${preview.sku} already exists as ${preview.existingProductName}`);
  }

  if (payload.origin === "third_party") {
    if (!payload.thirdPartyFields?.vendorName || !payload.thirdPartyFields?.vendorSku || !payload.thirdPartyFields?.wholesaleCost) {
      throw new Error("Missing required third party fields: vendor name, sku, or wholesale cost");
    }
    const cost = parseFloat(payload.thirdPartyFields.wholesaleCost);
    if (isNaN(cost) || cost < 0) {
      throw new Error("Invalid wholesale cost");
    }
    // Setting wholesale_cost is strictly Admin/SuperAdmin-only (P0-3)
    await requireAdminPriceEditAccess(payload.embedToken);
  } else if (
    payload.thirdPartyFields?.wholesaleCost != null &&
    String(payload.thirdPartyFields.wholesaleCost).trim() !== ""
  ) {
    await requireAdminPriceEditAccess(payload.embedToken);
  }

  const sku = preview.sku;

  const result = await db.transaction(async (tx) => {
    return createNewProductCore(
      tx,
      {
        sku,
        productName: payload.productName,
        origin: payload.origin,
        categoryLabel: preview.categoryLabel,
        collectionLabel: preview.collectionLabel,
        length: payload.length,
        depth: payload.depth,
        thirdPartyFields: payload.thirdPartyFields,
      }
    );
  });

  revalidatePath("/embed/admin/master-catalog");
  return result;
}

/** Dark Executive FIN-* mint for Tab 3 + New Storefront Product modal. */
export async function mintStorefrontProductAction(input: {
  collectionCode: string;
  collectionLabel: string;
  archetype: import("@/server/ecommerce/build-dims").ProductArchetype;
  familyTitle: string;
  surfaceProfile: import("@/server/ecommerce/portal-readiness").SurfaceProfile;
  description?: string | null;
  variations: import("@/server/ecommerce/storefront-product-mint").MintVariationInput[];
  heroImageUrl?: string | null;
  galleryImageUrls?: string[];
  productVideoUrl?: string | null;
  model3dGlbUrl?: string | null;
  qaTestPrefix?: boolean;
  embedToken?: string | null;
}) {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false as const, error: "Unauthorized embed session." };
  const hasPriceInput = (input.variations ?? []).some((v) => {
    const raw = (v as { aluminumMsrp?: number | string | null; msrp?: number | string | null });
    return (
      (raw.aluminumMsrp != null && String(raw.aluminumMsrp).trim() !== "") ||
      (raw.msrp != null && String(raw.msrp).trim() !== "")
    );
  });
  if (hasPriceInput) {
    try {
      await requireAdminPriceEditAccess(input.embedToken);
    } catch (err: unknown) {
      return {
        ok: false as const,
        error:
          err instanceof AdminPriceGuardError
            ? err.message
            : "Forbidden: Only Hub Admin / SuperAdmin may set product pricing.",
      };
    }
  }
  const { mintStorefrontProduct } = await import(
    "@/server/ecommerce/storefront-product-mint"
  );
  const result = await mintStorefrontProduct(input, session.email ?? null);
  if (result.ok) {
    revalidatePath("/embed/admin/master-catalog");
    revalidatePath("/partner/primeview-handoff");
  }
  return result;
}

/**
 * Strike J: Mia's 1-click `+ Add Size / Configuration` builder. Mints canonical FIN-* SKU(s)
 * that inherit the seed family's collection, copy, archetype, surface profile, 3D material
 * slots and add-ons, with a collision guard and one undoable audit entry.
 */
export async function addFamilyVariantSkusAction(
  input: import("@/server/ecommerce/family-variant-builder-pure").AddFamilyVariantInput,
) {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false as const, error: "Unauthorized embed session." };
  const rawPrice = (input as { aluminumMsrp?: number | string | null; msrp?: number | string | null });
  if (
    (rawPrice.aluminumMsrp != null && String(rawPrice.aluminumMsrp).trim() !== "") ||
    (rawPrice.msrp != null && String(rawPrice.msrp).trim() !== "")
  ) {
    try {
      await requireAdminPriceEditAccess(input.embedToken);
    } catch (err: unknown) {
      return {
        ok: false as const,
        error:
          err instanceof AdminPriceGuardError
            ? err.message
            : "Forbidden: Only Hub Admin / SuperAdmin may set variant pricing.",
      };
    }
  }
  const { addFamilyVariantSkus } = await import("@/server/ecommerce/family-variant-builder");
  const { resolvePortalActorLabel } = await import("@/server/ecommerce/portal-audit-log");
  const result = await addFamilyVariantSkus(input, {
    email: session.email ?? null,
    label: resolvePortalActorLabel(session.email, session.name),
  });
  if (result.ok) {
    revalidatePath("/embed/admin/master-catalog");
    revalidatePath("/partner/primeview-handoff");
  }
  return result;
}

export async function createDictionaryCode(
  type: "collection" | "category" | "token",
  code: string,
  label: string
) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const userId = user?.id ?? null;
  const email = user?.email ?? null;
  
  if (!userId || !email) {
    throw new Error("Unauthorized: Session required.");
  }

  const db = getDb();
  const [row] = await db
    .select({ role: user_roles.role })
    .from(user_roles)
    .where(eq(user_roles.id, userId))
    .limit(1);

  if (!commercialOverrideAllowed({ email, role: row?.role ?? null })) {
    throw new Error("Unauthorized: Only Ops Manager or SuperAdmin can add dictionary codes.");
  }

  const safeCode = code.trim().toUpperCase();
  const safeLabel = label.trim();

  if (!safeCode || !safeLabel) {
    throw new Error("Code and label are required");
  }

  const exactReserved = ["FIN", "FAB", "MIS", "RM", "PWD", "3P", "ASM", "SA"];
  const prefixReserved = ["RM-", "PWD-", "FAB-", "ASM-", "SA-"];
  if (exactReserved.includes(safeCode) || prefixReserved.some(p => safeCode.startsWith(p))) {
    throw new Error(`Code ${safeCode} is a reserved system code.`);
  }

  if (type === "collection") {
    if (!/^[A-Z0-9]{2,4}$/.test(safeCode)) {
      throw new Error("Collection code must be 2 to 4 characters (A-Z, 0-9 only, no hyphens).");
    }
    await db.insert(nomenclature_collections).values({
      code: safeCode,
      label: safeLabel,
      created_by: email,
    });
  } else if (type === "category") {
    if (safeCode.length > 24 || !/^[A-Z0-9]+(-[A-Z0-9]+)*$/.test(safeCode)) {
      throw new Error("Category code format invalid: use A-Z/0-9 segments separated by hyphens, max 24 characters.");
    }
    await db.insert(nomenclature_categories).values({
      code: safeCode,
      label: safeLabel,
      created_by: email,
    });
  } else if (type === "token") {
    if (safeCode.length > 24 || !/^[A-Z0-9-]+$/.test(safeCode)) {
      throw new Error("Token format invalid: use A-Z, 0-9, and hyphens, max 24 characters.");
    }
    await db.insert(nomenclature_sku_tokens).values({
      code: safeCode,
      label: safeLabel,
      created_by: email,
    }).onConflictDoUpdate({
      target: nomenclature_sku_tokens.code,
      set: { label: safeLabel }
    });
  }
}

export async function canEditDictionary(): Promise<boolean> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const userId = user?.id ?? null;
  const email = user?.email ?? null;
  if (!userId || !email) return false;
  
  const db = getDb();
  const [row] = await db
    .select({ role: user_roles.role })
    .from(user_roles)
    .where(eq(user_roles.id, userId))
    .limit(1);

  return commercialOverrideAllowed({ email, role: row?.role ?? null });
}

// 14. Asset Vault actions (zero-trust: server picks bucket + object key; confirm re-verifies bytes)

async function requireOperator() {
  const session = await getPimSession();
  if (!session) throw new Error("Unauthorized: operator session required.");
  return session;
}

export interface SignedAssetUpload {
  path: string;
  token: string;
  signedUrl: string;
  bucket: string;
  kind: ProductAssetKind;
  revision: number;
  filename: string;
}

/**
 * Validates bucket (product-images | product-documents), sanitizes the filename,
 * verifies the extension, and signs an upload to a SERVER-generated key
 * `{sku}/{kind}/{revision}-{random}.{ext}`. The browser never chooses the key.
 */
export async function requestAssetUpload(input: {
  globalSku: string;
  kind: string;
  filename: string;
  /** Optional. If sent, must be allowlisted AND be the bucket this kind lives in. */
  bucket?: string;
  byteSize?: number;
}): Promise<SignedAssetUpload> {
  await requireOperator();
  const plan = await planAssetUpload(input);
  const signed = await createAssetSignedUpload({ bucket: plan.bucket, path: plan.path });
  return {
    path: signed.path,
    token: signed.token,
    signedUrl: signed.signedUrl,
    bucket: plan.bucket,
    kind: plan.kind,
    revision: plan.revision,
    filename: plan.cleanFilename,
  };
}

/**
 * Runs after the browser PUT. Sniffs magic bytes, hashes (sha256), inserts the
 * next revision as current and supersedes the previous current row for
 * (global_sku, kind). Gallery rows skip the revision/supersede logic.
 */
export async function confirmAsset(input: {
  globalSku: string;
  kind: string;
  storagePath: string;
  originalFilename: string;
  altText?: string | null;
}): Promise<ConfirmedAsset> {
  const session = await requireOperator();
  const confirmed = await confirmAssetCore(input, getVaultStorage());

  const sha = `sha256:${confirmed.sha256.slice(0, 12)}`;
  await logPimAudit({
    operatorEmail: session.email,
    operatorName: session.name,
    globalSku: confirmed.globalSku,
    action: "asset_confirm",
    field: confirmed.kind,
    newValue: `rev ${confirmed.revision} ${sha} ${confirmed.storagePath}`,
  });
  if (confirmed.supersededId) {
    await logPimAudit({
      operatorEmail: session.email,
      operatorName: session.name,
      globalSku: confirmed.globalSku,
      action: "asset_supersede",
      field: confirmed.kind,
      oldValue: `rev ${confirmed.supersededRevision}`,
      newValue: `rev ${confirmed.revision}`,
    });
  }

  revalidatePath("/embed/admin/master-catalog");
  return confirmed;
}

export interface VaultAssetWithUrl extends VaultAssetView {
  url: string | null;
}

/**
 * Revision history + links for the Asset Vault tab. EVERY revision gets a link, so a
 * superseded warranty/tear sheet can still be opened: images use the public CDN URL,
 * documents get a 5-minute signed URL (the bucket is private).
 */
export async function getProductAssets(globalSku: string): Promise<VaultAssetWithUrl[]> {
  await requireOperator();
  const assets = await listVaultAssets(globalSku);
  const storage = getVaultStorage();
  return Promise.all(
    assets.map(async (a) => {
      try {
        const bucket = KIND_POLICY[a.kind].bucket;
        const url =
          bucket === "product-images"
            ? storage.publicUrl(bucket, a.storagePath)
            : await createAssetSignedDownload(bucket, a.storagePath);
        return { ...a, url };
      } catch {
        return { ...a, url: null };
      }
    }),
  );
}

const assetIdSchema = z.string().uuid("Invalid asset id");

/** Deletes one GALLERY image (row + stored object). Revisioned kinds can't be deleted. */
export async function deleteGalleryAsset(input: { globalSku: string; assetId: string }): Promise<{ id: string }> {
  const session = await requireOperator();
  const assetId = assetIdSchema.parse(input.assetId);
  const deleted = await deleteGalleryAssetCore({ globalSku: input.globalSku, assetId }, getVaultStorage());
  await logPimAudit({
    operatorEmail: session.email,
    operatorName: session.name,
    globalSku: input.globalSku,
    action: "asset_delete",
    field: "gallery",
    oldValue: deleted.storagePath,
  });
  revalidatePath("/embed/admin/master-catalog");
  return { id: deleted.id };
}

/** Alt text for a gallery or primary image. Empty string clears it. */
export async function updateAssetAltText(input: {
  globalSku: string;
  assetId: string;
  altText: string;
}): Promise<{ altText: string | null }> {
  const session = await requireOperator();
  const assetId = assetIdSchema.parse(input.assetId);
  const altText = await updateAssetAltTextCore({ globalSku: input.globalSku, assetId, altText: input.altText });
  await logPimAudit({
    operatorEmail: session.email,
    operatorName: session.name,
    globalSku: input.globalSku,
    action: "asset_alt_text",
    field: assetId,
    newValue: altText,
  });
  return { altText };
}

/* ───────────────────────── Story + SEO (listing-scoped) ───────────────────────── */

export interface ListingEditorData {
  id: string;
  globalSku: string;
  version: number;
  productName: string;
  collectionLabel: string;
  marketingDescription: string | null;
  constructionDetails: string | null;
  /** Values explicitly saved on THIS listing (null = never saved; hub default may apply). */
  seoTitle: string | null;
  seoDescription: string | null;
  slug: string | null;
  /** Hub (finished_goods_catalog) defaults: display fallbacks only, never written by the SEO tab. */
  hubSeoTitle: string | null;
  hubSeoDescription: string | null;
  hubSlug: string | null;
  tags: string[];
  seoAssistantConfigured: boolean;
  /** False only for the embed principal with no human session (the AI action needs a person). */
  aiOperatorEligible: boolean;
}

export async function getListingEditorData(listingId: string): Promise<ListingEditorData> {
  const session = await requireOperator();
  const db = getDb();
  const [r] = await db
    .select({
      id: ecommerce_listings.id,
      globalSku: ecommerce_listings.global_sku,
      version: ecommerce_listings.version,
      productName: ecommerce_listings.product_name,
      collectionLabel: ecommerce_listings.collection_label,
      marketingDescription: ecommerce_listings.marketing_description,
      constructionDetails: ecommerce_listings.construction_details,
      seoTitle: ecommerce_listings.seo_title,
      seoDescription: ecommerce_listings.seo_description,
      slug: ecommerce_listings.slug,
      tags: ecommerce_listings.tags,
      hubSeoTitle: finished_goods_catalog.seo_title,
      hubSeoDescription: finished_goods_catalog.seo_description,
      hubSlug: finished_goods_catalog.slug,
    })
    .from(ecommerce_listings)
    .leftJoin(finished_goods_catalog, eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku))
    .where(eq(ecommerce_listings.id, listingId))
    .limit(1);
  if (!r) throw new Error("Listing not found");
  return {
    id: r.id,
    globalSku: r.globalSku,
    version: r.version,
    productName: r.productName,
    collectionLabel: r.collectionLabel,
    marketingDescription: r.marketingDescription,
    constructionDetails: r.constructionDetails,
    // Saved listing values and hub defaults are returned SEPARATELY so the UI can show
    // which is which. Hub columns are display fallbacks; nothing is written until the operator saves.
    seoTitle: r.seoTitle?.trim() ? r.seoTitle : null,
    seoDescription: r.seoDescription?.trim() ? r.seoDescription : null,
    slug: r.slug?.trim() ? r.slug : null,
    hubSeoTitle: r.hubSeoTitle?.trim() ? r.hubSeoTitle : null,
    hubSeoDescription: r.hubSeoDescription?.trim() ? r.hubSeoDescription : null,
    hubSlug: r.hubSlug?.trim() ? r.hubSlug : null,
    tags: r.tags ?? [],
    seoAssistantConfigured: seoAssistantConfigured(),
    aiOperatorEligible: aiOperatorEligible(session),
  };
}

/** Server-side sanitize (p, br, strong, em, ul, ol, li, a[http/https]) then save with an optimistic lock. */
export async function saveListingStory(
  listingId: string,
  expectedVersion: number,
  payload: { marketingDescription: string | null; constructionDetails: string | null },
): Promise<{ version: number; marketingDescription: string | null; constructionDetails: string | null }> {
  const session = await requireOperator();
  const marketing = normalizeStoryInput(payload.marketingDescription);
  const construction = normalizeStoryInput(payload.constructionDetails);

  const db = getDb();
  const [row] = await db
    .update(ecommerce_listings)
    .set({
      marketing_description: marketing,
      construction_details: construction,
      updated_at: new Date(),
      version: sql`version + 1`,
    })
    .where(and(eq(ecommerce_listings.id, listingId), eq(ecommerce_listings.version, expectedVersion)))
    .returning({ version: ecommerce_listings.version, globalSku: ecommerce_listings.global_sku });
  if (!row) throw new Error("This product was saved by someone else. Reload.");

  await logPimAudit({
    operatorEmail: session.email,
    operatorName: session.name,
    globalSku: row.globalSku,
    action: "story_save",
    field: "marketing_description,construction_details",
    newValue: `${(marketing ?? "").length} / ${(construction ?? "").length} chars (sanitized)`,
  });
  revalidatePath("/embed/admin/master-catalog");
  return { version: row.version, marketingDescription: marketing, constructionDetails: construction };
}

const seoSaveSchema = z.object({
  seoTitle: z.string().trim().max(SEO_LIMITS.title, `Shorten to ${SEO_LIMITS.title} characters.`),
  seoDescription: z.string().trim().max(SEO_LIMITS.description, `Shorten to ${SEO_LIMITS.description} characters.`),
  slug: z
    .string()
    .trim()
    .max(SEO_LIMITS.slug, `Shorten to ${SEO_LIMITS.slug} characters.`)
    .refine((s) => s === "" || SLUG_RE.test(s), "Slug may only contain lowercase letters, numbers and single hyphens."),
  tags: z.array(z.string().trim().min(1).max(40)).max(20),
});

async function findSlugConflict(listingId: string, slug: string): Promise<string | null> {
  if (!slug) return null;
  const db = getDb();
  const [hit] = await db
    .select({ name: ecommerce_listings.product_name })
    .from(ecommerce_listings)
    .where(
      and(
        eq(ecommerce_listings.slug, slug),
        sql`${ecommerce_listings.archived_at} is null`,
        sql`${ecommerce_listings.id} <> ${listingId}`,
      ),
    )
    .limit(1);
  return hit?.name ?? null;
}

export async function saveListingSeo(
  listingId: string,
  expectedVersion: number,
  payload: { seoTitle: string; seoDescription: string; slug: string; tags: string[] },
): Promise<{ version: number; tags: string[] }> {
  const session = await requireOperator();
  const parsed = seoSaveSchema.safeParse({
    seoTitle: payload.seoTitle ?? "",
    seoDescription: payload.seoDescription ?? "",
    slug: payload.slug ?? "",
    tags: normalizeTags(payload.tags ?? []),
  });
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Invalid SEO fields");
  const v = parsed.data;

  const conflict = await findSlugConflict(listingId, v.slug);
  if (conflict) throw new Error(`Slug "${v.slug}" is already used by "${conflict}".`);

  const db = getDb();
  let row: { version: number; globalSku: string } | undefined;
  try {
    [row] = await db
      .update(ecommerce_listings)
      .set({
        seo_title: v.seoTitle || null,
        seo_description: v.seoDescription || null,
        slug: v.slug || null,
        tags: v.tags,
        updated_at: new Date(),
        version: sql`version + 1`,
      })
      .where(and(eq(ecommerce_listings.id, listingId), eq(ecommerce_listings.version, expectedVersion)))
      .returning({ version: ecommerce_listings.version, globalSku: ecommerce_listings.global_sku });
  } catch (err) {
    // ecommerce_listings_slug_active_uidx: a concurrent save won the race for this slug.
    if (isUniqueViolation(err, "ecommerce_listings_slug_active_uidx")) {
      const owner = (await findSlugConflict(listingId, v.slug)) ?? "another listing";
      throw new Error(`Slug "${v.slug}" is already used by "${owner}".`);
    }
    throw err;
  }
  if (!row) throw new Error("This product was saved by someone else. Reload.");

  await logPimAudit({
    operatorEmail: session.email,
    operatorName: session.name,
    globalSku: row.globalSku,
    action: "seo_save",
    field: "seo_title,seo_description,slug,tags",
    newValue: v.slug || null,
  });
  revalidatePath("/embed/admin/master-catalog");
  return { version: row.version, tags: v.tags };
}

export interface AiSeoSuggestion {
  seoTitle: string;
  metaDescription: string;
  slug: string;
  /** Name of another non-archived listing already using the suggested slug, if any. */
  slugConflict: string | null;
}

/**
 * Human-in-the-loop AI SEO. Reads ONLY committed data (saved marketing copy,
 * collection/category label, dimensions, origin) and returns a suggestion.
 * It NEVER writes the listing: the operator reviews, edits and saves.
 */
export async function generateAiSeoAction(listingId: string): Promise<AiSeoSuggestion> {
  const session = await requireOperator();
  if (!aiOperatorEligible(session)) {
    throw new Error("The SEO assistant requires a signed-in @ccpatio.com operator.");
  }
  if (!seoAssistantConfigured()) throw new Error(SEO_NOT_CONFIGURED);

  const db = getDb();
  const [r] = await db
    .select({
      globalSku: ecommerce_listings.global_sku,
      productName: ecommerce_listings.product_name,
      collectionLabel: ecommerce_listings.collection_label,
      categoryLabel: ecommerce_listings.drawing_section,
      marketing: ecommerce_listings.marketing_description,
      origin: sku_mappings.product_origin,
      length: finished_goods_catalog.length,
      depth: finished_goods_catalog.depth,
      height: finished_goods_catalog.height,
      naFields: finished_goods_catalog.na_fields,
    })
    .from(ecommerce_listings)
    .innerJoin(sku_mappings, eq(sku_mappings.global_sku, ecommerce_listings.global_sku))
    .leftJoin(finished_goods_catalog, eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku))
    .where(eq(ecommerce_listings.id, listingId))
    .limit(1);
  if (!r) throw new Error("Listing not found");

  const marketingCopy = storyHtmlToPlainText(r.marketing);
  if (!marketingCopy) throw new Error("Save a marketing description before optimizing SEO.");

  // Dimensions flagged N/A (finished_goods_catalog.na_fields) never reach the model.
  const dims = dimensionsForPrompt({
    length: r.length,
    depth: r.depth,
    height: r.height,
    naFields: r.naFields,
  });
  const suggestion = await requestSeoSuggestion({
    productName: r.productName,
    collectionLabel: r.collectionLabel,
    categoryLabel: r.categoryLabel,
    origin: r.origin === "third_party" ? "third_party" : "manufactured",
    ...dims,
    marketingCopy,
  });

  await logPimAudit({
    operatorEmail: session.email,
    operatorName: session.name,
    globalSku: r.globalSku,
    action: "seo_suggest",
    field: listingId,
  });

  // Deliberately no db write here.
  return {
    seoTitle: suggestion.seoTitle,
    metaDescription: suggestion.metaDescription,
    slug: suggestion.slug,
    slugConflict: await findSlugConflict(listingId, suggestion.slug),
  };
}

export async function getDictionaries() {
  const db = getDb();
  const collections = await db.select().from(nomenclature_collections).where(eq(nomenclature_collections.is_active, true));
  const categories = await db.select().from(nomenclature_categories).where(eq(nomenclature_categories.is_active, true));
  const dictionaryTokens = await db.select().from(nomenclature_sku_tokens).where(eq(nomenclature_sku_tokens.is_active, true));

  const live3pMappings = await db.select({ sku: sku_mappings.global_sku }).from(sku_mappings).where(and(eq(sku_mappings.product_origin, "third_party"), sql`global_sku LIKE '3P-%'`));
  const liveTokens = new Set<string>();
  const collectionCodes = collections.map((c) => c.code);
  const categoryCodes = categories.map((c) => c.code);

  for (const m of live3pMappings) {
    const token = matchHubSku(m.sku, collectionCodes, categoryCodes).token;
    if (token) liveTokens.add(token);
  }

  const mergedTokens = new Map<string, typeof dictionaryTokens[0]>();
  for (const t of dictionaryTokens) {
    mergedTokens.set(t.code, t);
  }
  for (const t of liveTokens) {
    if (!mergedTokens.has(t)) {
      mergedTokens.set(t, { id: '', code: t, label: t, is_active: true, created_by: null, created_at: new Date() });
    }
  }

  return { collections, categories, tokens: Array.from(mergedTokens.values()) };
}

export type ShipProfileData = {
  shipMode: string;
  lengthIn: string;
  widthIn: string;
  heightIn: string;
  weightLb: string;
  ltlClass: string;
  stackable: boolean;
};

export async function getFreightProfile(globalSku: string) {
  const db = getDb();
  const [row] = await db
    .select()
    .from(catalog_ship_profiles)
    .where(eq(catalog_ship_profiles.global_sku, globalSku));
  
  if (!row) return null;
  return {
    shipMode: row.ship_mode || "",
    lengthIn: row.length_in || "",
    widthIn: row.width_in || "",
    heightIn: row.height_in || "",
    weightLb: row.weight_lb || "",
    ltlClass: row.ltl_class || "",
    stackable: row.stackable,
  };
}

export async function saveFreightProfile(
  globalSku: string,
  data: ShipProfileData,
  embedToken?: string | null,
) {
  const session = await resolvePortalSession(embedToken);
  if (
    !session ||
    !canEditCatalogMerchandising({
      email: session.email,
      role: session.ghl_role,
      embedSession: isEmbedPrincipal(session),
      partnerSession: isPartnerSession(session),
    })
  ) {
    throw new Error("Unauthorized");
  }

  const validClasses = ["50", "55", "60", "65", "70", "77.5", "85", "92.5", "100", "110", "125", "150", "175", "200", "250", "300", "400", "500"];
  if (data.ltlClass && !validClasses.includes(data.ltlClass)) {
    throw new Error("Validation Error: Invalid NMFC LTL class.");
  }

  const db = getDb();
  const [hub] = await db
    .select({
      length: finished_goods_catalog.length,
      depth: finished_goods_catalog.depth,
      height: finished_goods_catalog.height,
      weight: finished_goods_catalog.weight,
    })
    .from(finished_goods_catalog)
    .where(eq(finished_goods_catalog.global_sku, globalSku))
    .limit(1);

  const dfm = deriveDfmFreight({
    hubLength: hub?.length,
    hubDepth: hub?.depth,
    hubHeight: hub?.height,
    hubWeight: hub?.weight,
    packagedLength: data.lengthIn,
    packagedWidth: data.widthIn,
    packagedHeight: data.heightIn,
    packagedWeight: data.weightLb,
    shipMode: data.shipMode,
  });

  const ltlClass = data.ltlClass || null;

  const payload = {
    global_sku: globalSku,
    ship_mode: (dfm.shipMode || null) as any,
    length_in: dfm.lengthIn,
    width_in: dfm.widthIn,
    height_in: dfm.heightIn,
    weight_lb: dfm.weightLb,
    ltl_class: ltlClass,
    stackable: data.stackable ?? false,
    dim_weight_lb: dfm.dimWeightLb,
    billable_weight_lb: dfm.billableWeightLb,
  };

  await db.insert(catalog_ship_profiles).values(payload).onConflictDoUpdate({
    target: catalog_ship_profiles.global_sku,
    set: { ...payload, updated_at: new Date() },
  });
}

import { generateTearSheetPdf } from "@/server/pim/tear-sheet";

export async function generateTearSheetAction(globalSku: string, listingId?: string) {
  return generateTearSheetPdf(globalSku, listingId);
}
export async function getListingScoreAction(globalSku: string, listingId: string, factoryState: string, payload?: any) {
  const db = getDb();
  const snap = await db.transaction(async (tx) => {
    return await buildCompletenessSnapshot(tx, globalSku, listingId, factoryState, payload || {});
  });
  return scoreProduct(snap);
}

import { downloadCadObject } from "@/lib/supabase-storage";
import {
  evaluateCadDimensionGate,
  parseDaeWeldmentFromXml,
} from "@/lib/sketchup-cutlist/parse-dae-weldment";

export async function getCadExtractAvailability(globalSku: string): Promise<{ ready: boolean }> {
  const session = await getPimSession();
  if (!session || !aiOperatorEligible(session)) return { ready: false };

  const db = getDb();
  const [upload] = await db
    .select({ id: cad_uploads.id })
    .from(cad_uploads)
    .where(
      and(
        eq(cad_uploads.global_sku, globalSku),
        eq(cad_uploads.ext, "dae"),
        eq(cad_uploads.status, "draft_ready"),
      ),
    )
    .limit(1);

  return { ready: Boolean(upload) };
}

export async function extractCadDimensions(globalSku: string) {
  const session = await getPimSession();
  if (!session || !aiOperatorEligible(session)) throw new Error("Unauthorized");

  const db = getDb();
  const uploads = await db.select().from(cad_uploads)
    .where(and(eq(cad_uploads.global_sku, globalSku), eq(cad_uploads.ext, 'dae'), eq(cad_uploads.status, 'draft_ready')))
    .orderBy(desc(cad_uploads.created_at))
    .limit(1);

  const upload = uploads[0];
  if (!upload) throw new Error("No processed .dae upload found for this product.");

  const buffer = await downloadCadObject(upload.storage_path);
  const parsed = parseDaeWeldmentFromXml(buffer, upload.storage_path);

  const gate =
    parsed.dimensionGate ??
    evaluateCadDimensionGate({
      overall: parsed.walker.overall,
      sourceLabel: upload.storage_path,
      hits: parsed.hits,
    });

  if (!gate.allowed) {
    const detail = gate.reviewFlags.join(", ") || gate.reason || "needs_review";
    if (gate.widthDepthSwap) {
      throw new Error(
        `CAD dimension write gated: width/depth swap vs filename tokens (${detail}). Route to review — catalog length/depth/height not overwritten.`,
      );
    }
    throw new Error(
      `CAD dimension write gated: ${detail}. Unverified, mirrored, non-uniform-scale, or envelope-mismatched parses cannot overwrite finished_goods_catalog dimensions.`,
    );
  }

  const aabb = parsed.walker.overall;
  if (!aabb || aabb.lengthIn === null || aabb.depthIn === null || aabb.heightIn === null) {
    throw new Error("Could not compute bounding box.");
  }

  await db.update(finished_goods_catalog)
    .set({
       length: String(aabb.lengthIn),
       depth: String(aabb.depthIn),
       height: String(aabb.heightIn),
       updated_at: new Date()
    })
    .where(eq(finished_goods_catalog.global_sku, globalSku));

  return { length: String(aabb.lengthIn), depth: String(aabb.depthIn), height: String(aabb.heightIn) };
}

export async function getLogisticsProfile(katanaVariantId: number) {
  const db = getDb();
  const [row] = await db
    .select({ weightLb: logistics_profiles.weight_lb, ltlClass: logistics_profiles.ltl_class })
    .from(logistics_profiles)
    .where(eq(logistics_profiles.katana_variant_id, katanaVariantId))
    .limit(1);
  return row || null;
}

export async function updateLogisticsProfile(globalSku: string, weightLb: string, ltlClass: string) {
  const session = await getPimSession();
  if (!session || isEmbedPrincipal(session) || !session.email?.endsWith("@ccpatio.com")) {
    throw new Error("Unauthorized");
  }

  const db = getDb();
  const [mapping] = await db.select({ katanaVariantId: sku_mappings.katana_variant_id })
    .from(sku_mappings)
    .where(eq(sku_mappings.global_sku, globalSku))
    .limit(1);

  if (!mapping || typeof mapping.katanaVariantId !== "number") {
    throw new Error("Cannot update logistics profile: no established Katana variant ID exists.");
  }

  const [updated] = await db.update(logistics_profiles)
    .set({ weight_lb: weightLb, ltl_class: ltlClass, updated_at: new Date() })
    .where(eq(logistics_profiles.katana_variant_id, mapping.katanaVariantId))
    .returning({ id: logistics_profiles.katana_variant_id });

  if (!updated) {
    throw new Error("Cannot update logistics profile: no row exists in logistics_profiles yet.");
  }

  return true;
}

/* ───────────────────── GHL E-Commerce Woo sync portal ───────────────────── */

export async function getWooConnectionBadge(opts?: { fast?: boolean }): Promise<{
  configured: boolean;
  label: string;
  host: string | null;
  ok?: boolean;
  httpStatus?: number;
  status?: "Healthy" | "Degraded" | "Action Required";
}> {
  // Match testWooConnection / Sync tab: portal-saved DB creds must hydrate before resolve.
  try {
    const { hydrateWooConnectionFromDb } = await import(
      "@/server/woocommerce/woo-credentials-store"
    );
    await hydrateWooConnectionFromDb().catch(() => undefined);
  } catch {
    // soft — env defaults still apply
  }
  const conn = resolveWooConnection();
  if (!conn.configured) {
    return {
      configured: false,
      label: conn.reason,
      host: null,
      ok: false,
      status: "Action Required",
    };
  }
  const probe = await testWooConnection({ fast: opts?.fast ?? true });
  if (probe.ok) {
    return {
      configured: true,
      label: `Connected to ${probe.host}`,
      host: probe.host,
      ok: true,
      httpStatus: 200,
      status: "Healthy",
    };
  }
  return {
    configured: true,
    label: probe.reason,
    host: conn.host,
    ok: false,
    httpStatus: probe.httpStatus ?? 500,
    status: probe.critical ? "Action Required" : "Degraded",
  };
}

export async function testWooConnectionAction(): Promise<
  | { ok: true; host: string }
  | {
      ok: false;
      reason: string;
      critical?: boolean;
      snippet?: string;
      httpStatus?: number;
      diagnosticReport?: string;
    }
> {
  return testWooConnection();
}

export async function getPhase1PortalRows(
  view: Phase1PortalView = "phase1_parents",
  embedToken?: string | null,
) {
  const roster = await getEcommerceRoster(embedToken);
  const db = getDb();
  const attrRows = await db
    .select({
      sku: sku_mappings.global_sku,
      attributes: sku_mappings.attributes,
      updatedAt: sku_mappings.updated_at,
      wooProductId: sku_mappings.woo_product_id,
    })
    .from(sku_mappings);

  const syncRows = await db
    .select({
      sku: channel_sync.global_sku,
      status: channel_sync.status,
      lastError: channel_sync.last_error,
      updatedAt: channel_sync.updated_at,
    })
    .from(channel_sync)
    .where(eq(channel_sync.channel, "woocommerce"));

  const attrsBySku = new Map(attrRows.map((r) => [r.sku, r]));
  const syncBySku = new Map(syncRows.map((r) => [r.sku, r]));

  const miaFixture = loadMiaAluminumFixture();
  const enriched = roster.listings.map((listing) => {
    const attr = attrsBySku.get(listing.globalSku);
    const sync = syncBySku.get(listing.globalSku);
    const attributes = (attr?.attributes as Record<string, unknown>) ?? {};
    const mia = readMiaApproval(attributes);
    const wooStatus = deriveWooSyncStatus({
      wooProductId: listing.wooProductId,
      hubUpdatedAt: attr?.updatedAt?.toISOString?.() ?? null,
      lastSyncedAt: sync?.updatedAt?.toISOString?.() ?? null,
      lastError: sync?.lastError ?? null,
    });
    const canonical = resolveCanonicalStorefrontPrice({
      sku: listing.globalSku,
      wooSku: listing.wooSku,
      sowName: listing.productName,
      storefrontAluminumOverride: readStorefrontAluminumOverride(attributes),
      aluminumMsrp: listing.aluminumMsrpValue,
      fixture: miaFixture,
    });
    return {
      ...listing,
      // Single-price Aluminum truth for Tab 2 / drawer / CSV / Woo parity.
      aluminumMsrpValue: canonical.price,
      aluminumMsrp: formatCanonicalStorefrontPrice(canonical.price),
      miaApproved: mia.approved,
      miaApprovedAt: mia.approvedAt,
      wooSyncStatus: wooStatus as WooSyncStatus,
      attributes,
    };
  });

  if (view === "all_hub") return { view, listings: enriched, gaps: roster.gaps };
  if (view === "finishes_addons") {
    return {
      view,
      listings: enriched.filter((l) => isFinishOrAddonSku(l.globalSku)),
      gaps: roster.gaps,
    };
  }
  const phase1 = enriched.filter((l) =>
    isPhase1StorefrontRow({ globalSku: l.globalSku, msrpValue: l.msrpValue }),
  );
  return { view, listings: phase1, gaps: roster.gaps };
}

export async function toggleMiaApproval(
  globalSku: string,
  approved: boolean,
  embedToken?: string | null,
  listingId?: string | null,
): Promise<{ ok: true; approvedAt: string | null } | { ok: false; error: string }> {
  const session = await resolveApproverSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  // P0-9: approval needs a verified named approver, never the anonymous `?key=`
  // embed principal or a partner session (both may still edit merchandising).
  if (!sessionCanApproveProducts(session)) {
    return { ok: false, error: NAMED_APPROVER_REQUIRED_ERROR };
  }
  const db = getDb();
  let targetSku = globalSku.trim().toUpperCase();
  if (listingId?.trim()) {
    const [listed] = await db
      .select({ globalSku: ecommerce_listings.global_sku })
      .from(ecommerce_listings)
      .where(eq(ecommerce_listings.id, listingId.trim()))
      .limit(1);
    if (listed?.globalSku) targetSku = listed.globalSku.trim().toUpperCase();
  }
  const now = new Date();
  const listingStatus = approved ? "approved" : "pending";
  // One transaction: the approval keys are patched onto the row-locked live
  // attributes (never a stale copy) and ecommerce_listings.mia_approval_status
  // moves with them, so the toggle and the parent approval panel never disagree.
  const outcome = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ attributes: sku_mappings.attributes, version: sku_mappings.version })
      .from(sku_mappings)
      .where(eq(sku_mappings.global_sku, targetSku))
      .limit(1)
      .for("update");
    if (!row) return null;
    const [review] = await tx
      .select({
        status: ecommerce_listings.mia_approval_status,
        reviewedBy: ecommerce_listings.mia_reviewed_by,
        reviewedAt: ecommerce_listings.mia_reviewed_at,
      })
      .from(ecommerce_listings)
      .where(
        and(eq(ecommerce_listings.global_sku, targetSku), isNull(ecommerce_listings.archived_at)),
      )
      .limit(1);
    const prevAttrs = (row.attributes as Record<string, unknown>) ?? {};
    const next = writeMiaApproval(prevAttrs, approved, now);
    await tx
      .update(sku_mappings)
      .set({
        attributes: next,
        updated_at: now,
        updated_by: session.email,
        version: row.version + 1,
      })
      .where(eq(sku_mappings.global_sku, targetSku));
    await tx
      .update(ecommerce_listings)
      .set({
        mia_approval_status: listingStatus,
        mia_reviewed_by: session.email,
        mia_reviewed_at: now,
        updated_at: now,
      })
      .where(
        and(eq(ecommerce_listings.global_sku, targetSku), isNull(ecommerce_listings.archived_at)),
      );
    return { prevAttrs, next, review: review ?? null };
  });
  if (!outcome) return { ok: false, error: "SKU not found." };
  const { prevAttrs, next, review } = outcome;
  await logPimAudit({
    operatorEmail: session.email,
    globalSku: targetSku,
    action: approved ? "mia_phase1_approved" : "mia_phase1_unapproved",
    field: "attributes.mia_phase1_approved",
    newValue: String(approved),
  });
  try {
    const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    await writePortalAuditEntry({
      actor: {
        email: session.email,
        label: resolvePortalActorLabel(session.email, session.name),
      },
      actionType: "product_approval_changed",
      entityType: "product",
      entityId: listingId?.trim() || targetSku,
      entitySku: targetSku,
      summary: approved
        ? `Marked ${targetSku} Mia Approved`
        : `Removed Mia Approval from ${targetSku}`,
      beforeState: {
        attributes: {
          mia_phase1_approved: prevAttrs.mia_phase1_approved ?? false,
          mia_approved_at: prevAttrs.mia_approved_at ?? null,
        },
        mia_review: review
          ? {
              status: review.status,
              reviewed_by: review.reviewedBy ?? null,
              reviewed_at: review.reviewedAt ? review.reviewedAt.toISOString() : null,
            }
          : null,
      },
      afterState: {
        attributes: {
          mia_phase1_approved: next.mia_phase1_approved ?? false,
          mia_approved_at: next.mia_approved_at ?? null,
        },
        mia_review: { status: listingStatus, reviewed_by: session.email },
      },
      undoable: true,
    });
  } catch {
    // Audit table may be mid-migration in local sandboxes — never block approval.
  }
  return { ok: true, approvedAt: approved ? String(next.mia_approved_at) : null };
}

export async function approveAllVisibleSkus(
  skus: string[],
  embedToken?: string | null,
): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  const session = await resolveApproverSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (!sessionCanApproveProducts(session)) {
    return { ok: false, error: NAMED_APPROVER_REQUIRED_ERROR };
  }
  let count = 0;
  for (const sku of [...new Set(skus.map((s) => s.trim()).filter(Boolean))]) {
    const result = await toggleMiaApproval(sku, true, embedToken);
    if (result.ok) count += 1;
  }
  return { ok: true, count };
}

type PortalListingRow = EcommerceListing & {
  miaApproved?: boolean;
  attributes?: Record<string, unknown> | null;
};

function variationSizeAndFacing(listing: PortalListingRow): {
  sizeLabel: string | null;
  facing: HubVariationInput["facing"];
} {
  const parsed = parseConfigFromRawTitle(listing.productName);
  const sizeLabel =
    parsed.sizeLabel ||
    parsed.diameterLabel ||
    formatDimPill({
      w: listing.hubLength,
      d: listing.hubDepth,
      h: listing.hubHeight,
    }) ||
    null;
  const facing = wooFacingOptionFromSku(
    listing.wooSku || listing.globalSku,
    parsed.facingLabel,
  );
  return { sizeLabel, facing };
}

/** Group Phase-1 flat listings into Website Family cards for variable push. */
function buildCertifiedWebsiteFamilies(
  listings: PortalListingRow[],
): WebsiteFamilyCard[] {
  return buildWebsiteFamilyCards(
    listings.map((l) => ({
      id: l.id,
      globalSku: l.globalSku,
      wooSku: l.wooSku,
      productName: l.productName,
      storefrontDisplayTitle: l.storefrontDisplayTitle,
      aluminumMsrpValue: l.aluminumMsrpValue,
      hubWeight: l.hubWeight,
      hubLength: l.hubLength,
      hubDepth: l.hubDepth,
      hubHeight: l.hubHeight,
      imageUrl: l.imageUrl,
      model3dGlbUrl: l.model3dGlbUrl,
      miaApproved: l.miaApproved,
      attributes: l.attributes ?? undefined,
    })),
  );
}

function familyCardForSku(
  cards: WebsiteFamilyCard[],
  globalSku: string,
): WebsiteFamilyCard | null {
  const key = globalSku.trim().toUpperCase();
  return (
    cards.find((c) =>
      c.children.some(
        (ch) =>
          ch.globalSku.toUpperCase() === key ||
          (ch.wooSku ?? "").toUpperCase() === key,
      ),
    ) ?? null
  );
}

async function buildHubParentForFamilyPush(input: {
  listings: PortalListingRow[];
  seedSku: string;
  dryRun: boolean;
}): Promise<
  | {
      ok: true;
      parent: HubParentInput;
      childSkus: string[];
      hasHighResMedia: boolean;
      familyTitle: string;
      /** Phase 7: certified holding SKUs a successful live push promotes to phase_1. */
      promotedHoldingSkus: string[];
    }
  | { ok: false; error: string }
> {
  const cards = buildCertifiedWebsiteFamilies(input.listings);
  const card = familyCardForSku(cards, input.seedSku);
  const seed = input.listings.find(
    (l) =>
      l.globalSku === input.seedSku ||
      (l.wooSku || "").toUpperCase() === input.seedSku.toUpperCase(),
  );
  if (!seed) return { ok: false, error: "Listing not found." };

  const familyChildren = card
    ? card.children
        .map((ch) =>
          input.listings.find(
            (l) =>
              l.globalSku === ch.globalSku ||
              (l.wooSku || "").toUpperCase() === (ch.wooSku || "").toUpperCase(),
          ),
        )
        .filter((l): l is PortalListingRow => Boolean(l))
    : [seed];

  const allFamilyRows =
    familyChildren.length > 0 ? familyChildren : [seed];

  // PR #18: never push `later` child variations — only active phase_1 rows.
  const {
    formatConsumerVariationLabel,
    disambiguateSiblingVariationLabels,
  } = await import("@/server/ecommerce/woo-variation-label-pure");
  const {
    evaluateParentWooPublishGate,
    normalizeMiaApprovalStatus,
  } = await import("@/server/ecommerce/woo-parent-publish-gate-pure");

  const siblingLabelInputs = allFamilyRows.map((l) => ({
    globalSku: l.globalSku,
    orientationMode: (l as { orientationMode?: string | null }).orientationMode,
    lengthIn: l.hubLength ?? l.overallWidthIn,
    widthIn: l.hubDepth ?? l.overallDepthIn,
    depthIn: l.hubDepth ?? l.overallDepthIn,
    heightIn: l.hubHeight ?? l.overallHeightIn,
    productName: l.productName,
  }));
  const disambiguatedLabels =
    disambiguateSiblingVariationLabels(siblingLabelInputs);

  const toGateRow = (l: PortalListingRow) => {
    const attrs = (l.attributes ?? {}) as Record<string, unknown>;
    const miaAttr =
      attrs.mia_phase1_approved === true ||
      attrs.mia_phase1_approved === "true";
    const listingMia = (l as { miaApprovalStatus?: string | null })
      .miaApprovalStatus;
    const variationLabel =
      disambiguatedLabels.get(l.globalSku) ??
      formatConsumerVariationLabel({
        globalSku: l.globalSku,
        orientationMode: (l as { orientationMode?: string | null })
          .orientationMode,
        lengthIn: l.hubLength ?? l.overallWidthIn,
        widthIn: l.hubDepth ?? l.overallDepthIn,
        depthIn: l.hubDepth ?? l.overallDepthIn,
        heightIn: l.hubHeight ?? l.overallHeightIn,
        productName: l.productName,
      });
    const isActive =
      (l as { isActive?: boolean | null }).isActive !== false &&
      attrs.is_active !== false &&
      attrs.is_active !== "false";
    return {
      globalSku: l.globalSku,
      archivedAt: l.archivedAt,
      launchPhase: l.launchPhase ?? "later",
      isActive,
      miaApprovalStatus: normalizeMiaApprovalStatus(
        listingMia,
        Boolean(l.miaApproved) || miaAttr,
      ),
      miaPhase1ApprovedAttr: Boolean(l.miaApproved) || miaAttr,
      netLengthIn: l.hubLength ? Number(l.hubLength) : l.overallWidthIn ? Number(l.overallWidthIn) : null,
      netWidthIn: l.hubDepth ? Number(l.hubDepth) : l.overallDepthIn ? Number(l.overallDepthIn) : null,
      netDepthIn: l.hubDepth ? Number(l.hubDepth) : l.overallDepthIn ? Number(l.overallDepthIn) : null,
      netHeightIn: l.hubHeight ? Number(l.hubHeight) : l.overallHeightIn ? Number(l.overallHeightIn) : null,
      retailPrice:
        l.aluminumMsrpValue != null
          ? Number(l.aluminumMsrpValue)
          : l.aluminumMsrp
            ? Number(l.aluminumMsrp)
            : null,
      heroImageUrl: l.imageUrl,
      variationLabel,
      // Stage 4 QC: Copy ✓ for the certified-holding promotion (curated customer copy, never a title fallback).
      hasCuratedCopy: Boolean(
        l.marketingDescription?.trim() || (l as { seoDescription?: string | null }).seoDescription?.trim(),
      ),
    };
  };

  // Phase 7 (Workstream 3C): a certified holding row that passes every readiness check (explicit
  // mia_approval_status = approved, net dims, price, clean hero, no open blocking card) is pushed as
  // phase_1. Its launch_phase is promoted only after a successful live push (pushSkuToWoo).
  const { withCertifiedHoldingPromotion } = await import("@/server/ecommerce/holding-promotion");
  const publishGateRows = await withCertifiedHoldingPromotion(allFamilyRows.map(toGateRow));
  const publishGate = evaluateParentWooPublishGate(publishGateRows);
  const promotedHoldingSkus = publishGate.promotedHoldingSkus ?? [];
  const variationRows =
    publishGate.phase1Rows.length > 0
      ? allFamilyRows.filter((l) =>
          publishGate.phase1Rows.some(
            (g) => g.globalSku.toUpperCase() === l.globalSku.toUpperCase(),
          ),
        )
      : allFamilyRows;

  const {
    buildFabricSwatchesManifestJson,
    buildPowderSwatchesManifestJson,
    buildDektonSwatchesManifestJson,
  } = await import("@/server/assets/finish-assets");
  const { loadStorefrontLayoutPolicy } = await import(
    "@/server/ecommerce/storefront-layout-policy"
  );
  // Push always stamps `_ccpatio_commerce_mode`; resolve it so force-showroom SKUs
  // (Kindle + launch shells) are never flipped to ecommerce by a Hub sync.
  const { resolveCommerceMode } = await import("@/server/ecommerce/woo-pull-feed");
  const db = getDb();
  const [
    fabricSwatchesJson,
    powderSwatchesJson,
    dektonSwatchesJson,
    addonCatalogRows,
    storefrontLayoutPolicy,
  ] =
    await Promise.all([
      buildFabricSwatchesManifestJson(),
      buildPowderSwatchesManifestJson(),
      buildDektonSwatchesManifestJson(),
      db
        .select()
        .from(ecommerce_storefront_addons)
        .where(eq(ecommerce_storefront_addons.is_active, true))
        .orderBy(asc(ecommerce_storefront_addons.sort_order)),
      loadStorefrontLayoutPolicy(),
    ]);

  const addonViews: StorefrontAddonView[] = addonCatalogRows
    .filter((r) => !isRemovedStorefrontAddon(r.addon_sku))
    .map(toStorefrontAddonView);
  const seedAssigned =
    (seed.assignedAddons && seed.assignedAddons.length > 0
      ? seed.assignedAddons
      : variationRows.find((r) => (r.assignedAddons?.length ?? 0) > 0)?.assignedAddons) ?? [];
  const resolvedAddons = resolveListingStorefrontAddons(seedAssigned, addonViews, {
    globalSku: seed.globalSku,
  });
  // PR #22: serializeAddonsForWooFeed strips ADDON-HEADREST-FABRIC (WAPF-only)
  // and stamps allowQuantity/maxQty for structural flat checkboxes.
  // PR #30: embed pillow_fabric_config sentinel when throw pillows are assigned.
  const {
    addonsJsonHasThrowPillow,
    buildPillowFabricConfigFromFinishAssets,
    embedPillowFabricConfigInAddonsJson,
  } = await import("@/server/ecommerce/pillow-fabric-config-pure");
  const serializedAddons = serializeAddonsForWooFeed(resolvedAddons);
  let storefrontAddonsJson = JSON.stringify(serializedAddons);
  if (addonsJsonHasThrowPillow(serializedAddons)) {
    const fabricAssets = await listFinishAssets({ category: "fabric" });
    const pillowCfg = buildPillowFabricConfigFromFinishAssets(fabricAssets);
    storefrontAddonsJson = embedPillowFabricConfigInAddonsJson(
      storefrontAddonsJson,
      pillowCfg,
    );
  }

  const hasHighResMedia = variationRows.some(
    (l) => Boolean(l.imageUrl) || Boolean(l.model3dGlbUrl),
  );
  // Product subtitle, SEO, construction & warranty metadata — Hub → Woo (P0-4).
  // Prefer seed listing; fall back to first non-empty family sibling.
  const { normalizeOptionalSubheaderText } = await import(
    "@/server/ecommerce/portal-merchandising"
  );
  const { formatWarrantySummary } = await import(
    "@/server/ecommerce/three-way-catalog-truth"
  );
  const familySkus = variationRows.map((r) => r.globalSku);
  const [metaRows, warrantyRows] = await Promise.all([
    db
      .select({
        globalSku: ecommerce_listings.global_sku,
        subheaderText: ecommerce_listings.subheader_text,
        constructionDetails: ecommerce_listings.construction_details,
        seoTitle: ecommerce_listings.seo_title,
        seoDescription: ecommerce_listings.seo_description,
      })
      .from(ecommerce_listings)
      .where(
        familySkus.length === 1
          ? eq(ecommerce_listings.global_sku, familySkus[0]!)
          : inArray(ecommerce_listings.global_sku, familySkus),
      ),
    db
      .select({
        globalSku: finished_goods_catalog.global_sku,
        warrantyTermMonths: finished_goods_catalog.warranty_term_months,
        warrantyCovers: finished_goods_catalog.warranty_covers,
      })
      .from(finished_goods_catalog)
      .where(
        familySkus.length === 1
          ? eq(finished_goods_catalog.global_sku, familySkus[0]!)
          : inArray(finished_goods_catalog.global_sku, familySkus),
      ),
  ]);
  const seedMeta = metaRows.find(
    (r) => r.globalSku.toUpperCase() === seed.globalSku.toUpperCase(),
  );
  const seedSubheader = normalizeOptionalSubheaderText(seedMeta?.subheaderText);
  const familySubheader =
    seedSubheader ??
    normalizeOptionalSubheaderText(
      metaRows.map((r) => r.subheaderText).find((t) => Boolean(t?.trim())),
    );
  const resolvedConstructionDetails =
    seed.constructionDetails?.trim() ||
    seedMeta?.constructionDetails?.trim() ||
    metaRows.map((r) => r.constructionDetails).find((t) => Boolean(t?.trim()))?.trim() ||
    null;
  const resolvedSeoTitle =
    seedMeta?.seoTitle?.trim() ||
    metaRows.map((r) => r.seoTitle).find((t) => Boolean(t?.trim()))?.trim() ||
    null;
  const resolvedSeoDescription =
    seedMeta?.seoDescription?.trim() ||
    metaRows.map((r) => r.seoDescription).find((t) => Boolean(t?.trim()))?.trim() ||
    null;
  // NEW P0-1: PrimeView's Elementor PDP renders `short_description` directly under <h1>
  // inside the buy-box, whereas 82/82 live www.ccpatio.com products intentionally keep it blank.
  // NEVER inject `seo_description` into Woo `shortDescription` — keep `seo_description` strictly
  // in `rank_math_description` / `_yoast_wpseo_metadesc` / `_ccpatio_seo_description`.
  const resolvedShortDescription: string | null = null;
  const seedWarranty =
    warrantyRows.find(
      (r) => r.globalSku.toUpperCase() === seed.globalSku.toUpperCase(),
    ) ?? warrantyRows[0];
  const resolvedWarrantySummary = formatWarrantySummary(
    seedWarranty?.warrantyTermMonths ?? null,
    seedWarranty?.warrantyCovers ?? null,
  );
  const familyTitle =
    card?.familyTitle ||
    storefrontDisplayTitle(seed.productName) ||
    seed.productName;
  // Prefer operator-declared woo_size_anchor_sku when present on any family member.
  const explicitAnchorSku = variationRows
    .map((l) => {
      const attrs = (l.attributes ?? {}) as Record<string, unknown>;
      const raw = attrs.woo_size_anchor_sku;
      return typeof raw === "string" ? raw.trim().toUpperCase() : "";
    })
    .find((s) => Boolean(s));
  const anchorFromMembership = explicitAnchorSku
    ? variationRows.find((l) => l.globalSku.toUpperCase() === explicitAnchorSku) ??
      null
    : null;
  const anchor =
    anchorFromMembership ??
    variationRows.find((l) => l.wooProductId) ??
    variationRows[0] ??
    seed;
  const lrFacing = variationRows.some((l) =>
    Boolean(wooFacingOptionFromSku(l.wooSku || l.globalSku)),
  );
  // Single active phase_1 SKU → simple product (no Select Configuration dropdown).
  const { resolvePhase1CommerceShape } = await import(
    "@/server/ecommerce/woo-variation-label-pure"
  );
  const commerceShape = resolvePhase1CommerceShape(variationRows.length);
  const isVariable =
    commerceShape.productType === "variable" &&
    (variationRows.length > 1 || lrFacing);
  const parentSku = wooParentContainerSku(anchor.globalSku, isVariable);
  const surfaceProfile = inferSurfaceProfile({
    productName: seed.productName,
    collectionLabel: seed.collectionLabel,
    attributes: seed.attributes ?? undefined,
  });
  const filteredSwatches = filterSwatchesBySurfaceProfile(surfaceProfile, {
    fabricJson: fabricSwatchesJson,
    powderJson: powderSwatchesJson,
    dektonJson: dektonSwatchesJson,
  });
  const seedGallery = Array.from(
    new Set(
      [
        ...(Array.isArray(seed.galleryImageUrls) ? seed.galleryImageUrls : []),
        ...variationRows.flatMap((r) =>
          Array.isArray(r.galleryImageUrls) ? r.galleryImageUrls : [],
        ),
      ]
        .map((u) => (typeof u === "string" ? u.trim() : ""))
        .filter(Boolean),
    ),
  );

  const allBundles = input.listings
    .filter((l) => l.sectionalBundle?.isMultiPieceSet)
    .map((l) => ({
      setSku: l.globalSku,
      config: l.sectionalBundle!,
    }));
  const standaloneSuppression = shouldSuppressStandaloneWooPush(seed.globalSku, {
    allBundles,
  });
  const seedBundle = seed.sectionalBundle?.isMultiPieceSet
    ? seed.sectionalBundle
    : null;
  const sectionalComponentsInfo: SectionalComponentCatalogInfo[] | null = seedBundle
    ? seedBundle.components.map((comp) => {
        const matched = input.listings.find(
          (l) => l.globalSku.toUpperCase() === comp.sku.toUpperCase(),
        );
        const toN = (v: string | number | null | undefined) => {
          const n = v != null ? Number(v) : NaN;
          return Number.isFinite(n) && n > 0 ? n : null;
        };
        return {
          sku: comp.sku,
          title:
            matched?.storefrontDisplayTitle ||
            matched?.productName ||
            comp.pieceLabel,
          aluminumMsrp: matched?.aluminumMsrpValue ?? null,
          widthIn: toN(matched?.overallWidthIn ?? matched?.hubLength),
          depthIn: toN(matched?.overallDepthIn ?? matched?.hubDepth),
          heightIn: toN(matched?.overallHeightIn ?? matched?.hubHeight),
          weightLb: toN(matched?.hubWeight),
          katanaSku: matched?.globalSku ?? comp.sku,
          katanaVariantId: matched?.katanaVariantId ?? null,
        };
      })
    : null;

  const parent: HubParentInput = {
    wooProductId: anchor.wooProductId,
    sku: parentSku,
    productType: isVariable ? "variable" : "simple",
    commerceMode: resolveCommerceMode({
      launchPhase: promotedHoldingSkus.some((s) => s.toUpperCase() === seed.globalSku.toUpperCase())
        ? "phase_1"
        : seed.launchPhase,
      heroImageUrl: seed.imageUrl,
      globalSku: seed.globalSku,
    }),
    // Phase 7: Build & Ship lead time (Lead-Time Studio rule or in-house 30–40 / third-party 20).
    leadTimeMeta: await (async () => {
      const { resolveLeadTimeMetaForPush } = await import("@/server/ecommerce/lead-time-service");
      return resolveLeadTimeMetaForPush({
        globalSku: seed.globalSku,
        familySku: anchor.globalSku,
        familyMemberSkus: [seed.globalSku, ...variationRows.map((r) => r.globalSku)],
        vendorName: seed.thirdParty?.vendorName ?? null,
        productName: seed.productName,
        collectionLabel: seed.collectionLabel,
      });
    })(),
    surfaceProfile,
    name: familyTitle,
    // P0-4: Correct copy mapping — description = marketingDescription, shortDescription = shortDescription
    description: seed.marketingDescription ?? null,
    shortDescription: resolvedShortDescription,
    constructionDetails: resolvedConstructionDetails,
    warrantySummary: resolvedWarrantySummary,
    seoTitle: resolvedSeoTitle,
    seoDescription: resolvedSeoDescription,
    // Always pass string ("" clears) so surgical push emits `_ccpatio_subheader_text`.
    subheaderText: familySubheader ?? "",
    // PR #26: never send publish when gate has 0 phase_1 / later-only family,
    // even if finished_goods_catalog.is_web_visible or stale mia_phase1_approved.
    status: standaloneSuppression.suppressed
      ? "draft"
      : publishGate.canPublish &&
          publishGate.phase1Rows.length > 0 &&
          seed.isWebVisible
        ? "publish"
        : "draft",
    suppressStandaloneBecauseSetOnly: standaloneSuppression.suppressed,
    sectionalBundle: seedBundle,
    sectionalComponentsInfo,
    heroImageUrl: input.dryRun
      ? seed.imageUrl
      : hasHighResMedia
        ? seed.imageUrl
        : null,
    galleryImageUrls: seedGallery.length > 0 ? seedGallery : null,
    preserveExistingImages: !hasHighResMedia,
    // Phase 5.1: operator deleted / re-ordered gallery photos in Hub → push the exact list.
    galleryCurated: [seed, ...variationRows].some((r) => r.galleryCurated === true),
    fabricSwatchesJson: filteredSwatches.fabricSwatchesJson,
    powderSwatchesJson: filteredSwatches.powderSwatchesJson,
    dektonSwatchesJson: filteredSwatches.dektonSwatchesJson,
    storefrontAddonsJson,
    storefrontLayout: storefrontLayoutPolicy.layoutId,
    model3dGlbUrl: seed.model3dGlbUrl ?? null,
    model3dUsdzUrl: seed.model3dUsdzUrl ?? null,
    optionBadges: { lrFacing },
    additionalInformation: listingBuildAdditionalInformation(seed),
    publishGateRows,
    variations: isVariable
      ? variationRows.map((s) => {
          const { facing } = variationSizeAndFacing(s);
          const netLabel =
            formatConsumerVariationLabel({
              globalSku: s.globalSku,
              orientationMode: (s as { orientationMode?: string | null })
                .orientationMode,
              lengthIn: s.hubLength ?? s.overallWidthIn,
              widthIn: s.hubDepth ?? s.overallDepthIn,
              depthIn: s.hubDepth ?? s.overallDepthIn,
              heightIn: s.hubHeight ?? s.overallHeightIn,
              facing,
              productName: s.productName,
            }) ?? variationSizeAndFacing(s).sizeLabel;
          // Multi-variation phase_1: emit Select Configuration only (prune pa_size).
          const sizeLabel = commerceShape.pruneSelectSize ? null : netLabel;
          const configLabel = commerceShape.emitSelectConfiguration
            ? netLabel
            : null;
          return {
            sku: s.wooSku || s.globalSku,
            regularPrice: wooRegularFromListing(s, s.attributes),
            salePrice: s.salePrice,
            weightLb: s.hubWeight ? Number(s.hubWeight) : null,
            lengthIn: s.hubLength ? Number(s.hubLength) : null,
            widthIn: s.hubDepth ? Number(s.hubDepth) : null,
            heightIn: s.hubHeight ? Number(s.hubHeight) : null,
            sizeLabel,
            facing,
            configLabel,
            katanaSku: s.globalSku,
            makeOrResale: s.thirdParty ? "Resale" : "Make",
            model3dGlbUrl: s.model3dGlbUrl ?? null,
            model3dUsdzUrl: s.model3dUsdzUrl ?? null,
          } satisfies HubVariationInput;
        })
      : [
          {
            sku: anchor.wooSku || anchor.globalSku,
            regularPrice: wooRegularFromListing(anchor, anchor.attributes),
            salePrice: anchor.salePrice,
            weightLb: anchor.hubWeight ? Number(anchor.hubWeight) : null,
            lengthIn: anchor.hubLength ? Number(anchor.hubLength) : null,
            widthIn: anchor.hubDepth ? Number(anchor.hubDepth) : null,
            heightIn: anchor.hubHeight ? Number(anchor.hubHeight) : null,
            sizeLabel:
              formatConsumerVariationLabel({
                globalSku: anchor.globalSku,
                lengthIn: anchor.hubLength ?? anchor.overallWidthIn,
                widthIn: anchor.hubDepth ?? anchor.overallDepthIn,
                depthIn: anchor.hubDepth ?? anchor.overallDepthIn,
                heightIn: anchor.hubHeight ?? anchor.overallHeightIn,
                productName: anchor.productName,
              }) ?? variationSizeAndFacing(anchor).sizeLabel,
            facing: null,
            katanaSku: anchor.globalSku,
            makeOrResale: anchor.thirdParty ? "Resale" : "Make",
            model3dGlbUrl: anchor.model3dGlbUrl ?? null,
            model3dUsdzUrl: anchor.model3dUsdzUrl ?? null,
          } satisfies HubVariationInput,
        ],
  };

  return {
    ok: true,
    parent,
    childSkus: variationRows.map((s) => s.globalSku),
    hasHighResMedia,
    familyTitle,
    promotedHoldingSkus,
  };
}

async function writebackWooProductIds(input: {
  childSkus: string[];
  productId: string | null;
  ok: boolean;
  error?: string;
}): Promise<number> {
  const db = getDb();
  let updated = 0;
  for (const sku of input.childSkus) {
    if (input.ok && input.productId) {
      await db
        .update(sku_mappings)
        .set({ woo_product_id: input.productId, updated_at: new Date() })
        .where(eq(sku_mappings.global_sku, sku));
      updated += 1;
    }
    await db
      .insert(channel_sync)
      .values({
        global_sku: sku,
        channel: "woocommerce",
        status: input.ok ? "success" : "failed",
        external_id: input.ok ? input.productId : null,
        last_error: input.ok ? null : input.error ?? "Woo push failed",
        updated_at: new Date(),
      })
      .onConflictDoUpdate({
        target: [channel_sync.global_sku, channel_sync.channel],
        set: {
          status: input.ok ? "success" : "failed",
          external_id: input.ok ? input.productId : null,
          last_error: input.ok ? null : input.error ?? "Woo push failed",
          updated_at: new Date(),
        },
      });
  }
  return updated;
}

export async function dryRunWooPushForSku(
  globalSku: string,
  embedToken?: string | null,
) {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false as const, error: "Unauthorized embed session." };
  const roster = await getPhase1PortalRows("phase1_flat", embedToken);
  const built = await buildHubParentForFamilyPush({
    listings: roster.listings as PortalListingRow[],
    seedSku: globalSku,
    dryRun: true,
  });
  if (!built.ok) return built;
  const hasCuratedCopy = Boolean(
    built.parent.description?.trim() || built.parent.shortDescription?.trim(),
  );
  const result = await pushParentToWoo(built.parent, {
    dryRun: true,
    includeCopy: hasCuratedCopy,
    overrideCategories: false,
  });
  return {
    ok: true as const,
    ...result,
    canPublish: result.canPublish ?? false,
    blockReasons: result.blockReasons ?? [],
    fieldDiffs: result.preview ?? null,
    overwriteLegacyMedia: built.hasHighResMedia,
    familyTitle: built.familyTitle,
    childSkus: built.childSkus,
  };
}

export async function pushSkuToWoo(
  globalSku: string,
  embedToken?: string | null,
  options?: {
    preserveWebsiteCategories?: boolean;
    /**
     * Phase 0a: replace the live WordPress gallery with Hub media. Default false — the
     * live gallery is preserved unless the operator explicitly asked to overwrite it.
     */
    overwriteLegacyMedia?: boolean;
  },
) {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false as const, error: "Unauthorized embed session." };
  // Phase 0a Website Push Lock: Practice result before any roster build or Woo I/O.
  const catalogLock = assertCatalogWriteAllowed();
  if (!catalogLock.allowed) {
    return {
      ok: false as const,
      practice: true as const,
      error: CATALOG_PRACTICE_MESSAGE,
    };
  }
  // Only the live-push allowlist (Rob, Mia, Yardi; verified Hub login or Staff Sign-In) may
  // write to Production. Everyone else, partners included, is a Staging-only actor: refused
  // here before any Woo I/O unless the active store is a verified Staging host, and flagged to
  // pushParentToWoo so the write path refuses Production on its own as well.
  let partnerActor = false;
  const liveAccess = await resolveLiveCatalogPushAccess(session);
  if (!liveAccess.allowed) {
    partnerActor = true;
    try {
      const { hydrateWooConnectionFromDb } = await import(
        "@/server/woocommerce/woo-credentials-store"
      );
      await hydrateWooConnectionFromDb().catch(() => undefined);
    } catch {
      // soft — resolveWooConnection still reads env
    }
    const conn = resolveWooConnection();
    const blockReason = partnerWooWriteBlockReason({
      activeHost: conn.configured ? conn.host : null,
      requireVerifiedStaging: true,
    });
    if (blockReason) {
      return {
        ok: false as const,
        error: liveCatalogPushDeniedMessage(session, { access: liveAccess }),
      };
    }
  }
  const roster = await getPhase1PortalRows("phase1_flat", embedToken);
  const built = await buildHubParentForFamilyPush({
    listings: roster.listings as PortalListingRow[],
    seedSku: globalSku,
    dryRun: false,
  });
  if (!built.ok) return built;
  try {
    const hasCuratedCopy = Boolean(
      built.parent.description?.trim() || built.parent.shortDescription?.trim(),
    );
    const result = await pushParentToWoo(built.parent, {
      dryRun: false,
      includeCopy: hasCuratedCopy,
      overrideCategories: options?.preserveWebsiteCategories === false,
      preserveWpImages: options?.overwriteLegacyMedia !== true,
      actor: { partner: partnerActor },
    });
    if (result.practice) {
      // Lock flipped between the entry check and the push: no writeback, no Sentinel scan.
      return { ok: false as const, practice: true as const, error: CATALOG_PRACTICE_MESSAGE };
    }
    const updated = await writebackWooProductIds({
      childSkus: built.childSkus,
      productId: result.productId,
      ok: true,
    });
    // Phase 7 (Workstream 3C): a successful LIVE push (Practice already returned above) of a
    // published parent promotes its certified holding rows to phase_1. The channel_sync success
    // row written just above is the recorded live sync.
    let promotedToPhase1: string[] = [];
    const { holdingSkusToPromoteAfterPush } = await import(
      "@/server/ecommerce/woo-parent-publish-gate-pure"
    );
    const toPromote = holdingSkusToPromoteAfterPush(
      { canPublish: true, promotedHoldingSkus: built.promotedHoldingSkus },
      { live: catalogLock.allowed && built.parent.status === "publish" && Boolean(result.productId), ok: true },
    );
    if (toPromote.length > 0) {
      const { promoteHoldingListingsAfterLivePush } = await import("@/server/ecommerce/holding-promotion");
      const { resolvePortalActorLabel } = await import("@/server/ecommerce/portal-audit-log");
      promotedToPhase1 = await promoteHoldingListingsAfterLivePush(toPromote, {
        email: session.email,
        label: String(resolvePortalActorLabel(session.email, session.name)),
      });
    }
    // PR #43: schedule Sentinel Tier-1 family scan 15s after successful Sync Family.
    if (result.productId) {
      try {
        const { inngest } = await import("@/inngest/client");
        const { SENTINEL_FAMILY_SCAN_EVENT } = await import(
          "@/inngest/sentinel-scan"
        );
        await inngest.send({
          name: SENTINEL_FAMILY_SCAN_EVENT,
          data: {
            wooProductId: result.productId,
            familySku: globalSku,
            familyTitle: built.familyTitle ?? null,
            trigger: "post_sync",
          },
        });
      } catch {
        // Soft — sync succeeded; Sentinel automation must not fail the push.
      }
    }
    return {
      ok: true as const,
      ...result,
      childSkus: built.childSkus,
      familyTitle: built.familyTitle,
      updatedWooProductIds: updated,
      promotedToPhase1,
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Woo push failed";
    if (error instanceof Error && error.name === "CatalogPracticeModeError") {
      // Chokepoint refusal is Practice, not a sync failure: leave the Hub sync status alone.
      return { ok: false as const, practice: true as const, error: CATALOG_PRACTICE_MESSAGE };
    }
    if (error instanceof Error && error.name === "PartnerProductionWriteError") {
      // A refused Production write is not a sync failure: no writeback, no failed row.
      return { ok: false as const, error: liveCatalogPushDeniedMessage(session, { access: liveAccess }) };
    }
    await writebackWooProductIds({
      childSkus: built.childSkus,
      productId: null,
      ok: false,
      error: message,
    });
    return { ok: false as const, error: message };
  }
}

export async function syncApprovedToWoo(skus: string[], embedToken?: string | null) {
  // Phase 5.1: resolve (and forward) the caller's verified embed session.
  const session = await getPimSession(embedToken ?? undefined);
  if (!session) return { ok: false as const, error: "Unauthorized embed session." };
  if (!assertCatalogWriteAllowed().allowed) {
    return { ok: false as const, practice: true as const, error: CATALOG_PRACTICE_MESSAGE };
  }
  // Refuse once, before any Woo I/O, instead of failing every SKU in the batch.
  const liveBlock = await liveCatalogPushBlockReason(session);
  if (liveBlock) return { ok: false as const, error: liveBlock };
  // One store-units fetch per sync invocation; parents at concurrency 4.
  resetWooStoreUnitsMemo();
  await fetchWooStoreUnits().catch(() => undefined);
  const unique = [...new Set(skus.map((s) => s.trim()).filter(Boolean))];
  const results = await mapWithConcurrency(unique, 4, async (sku) => {
    const pushed = await pushSkuToWoo(sku, embedToken ?? null);
    return {
      sku,
      ok: pushed.ok,
      error: pushed.ok ? undefined : pushed.error,
    };
  });
  resetWooStoreUnitsMemo();
  return { ok: true as const, results };
}

/** Absolute tokenized PrimeView read-only handoff URL for clipboard copy. */
export async function getPrimeviewPartnerHandoffLink(
  embedToken?: string | null,
): Promise<
  { ok: true; url: string; path: string } | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const {
    buildPrimeviewHandoffPath,
    resolveExpectedPrimeviewHandoffToken,
  } = await import("@/lib/primeview-handoff-auth");
  const token = resolveExpectedPrimeviewHandoffToken();
  if (!token) {
    return {
      ok: false,
      error: "PRIMEVIEW_HANDOFF_TOKEN / GHL_EMBED_SECRET not configured.",
    };
  }
  const path = buildPrimeviewHandoffPath(token);
  const base =
    process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") ||
    process.env.VERCEL_URL?.replace(/\/$/, "") ||
    "https://hub.ccpatio.com";
  const origin = base.startsWith("http") ? base : `https://${base}`;
  return { ok: true, url: `${origin}${path}`, path };
}

/** Authenticated (embed session) download URLs for live handoff artifacts. */
export async function getPrimeviewHandoffDownloadUrls(
  embedToken?: string | null,
): Promise<
  | {
      ok: true;
      csv: string;
      spec: string;
      swatches: string;
      finishes: string;
      productsJson: string;
      finishesCsv: string;
      addonsJson: string;
      partnerPath: string;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const {
    buildPrimeviewHandoffPath,
    downloadUrlForArtifact,
    resolveExpectedPrimeviewHandoffToken,
  } = await import("@/lib/primeview-handoff-auth");
  const token = resolveExpectedPrimeviewHandoffToken();
  if (!token) {
    return {
      ok: false,
      error: "PRIMEVIEW_HANDOFF_TOKEN / GHL_EMBED_SECRET not configured.",
    };
  }
  const enc = encodeURIComponent(token);
  return {
    ok: true,
    csv: downloadUrlForArtifact("csv", token),
    spec: downloadUrlForArtifact("spec", token),
    swatches: downloadUrlForArtifact("swatches", token),
    finishes: downloadUrlForArtifact("finishes", token),
    productsJson: `/api/partner/primeview-handoff/download?artifact=products-json&token=${enc}`,
    finishesCsv: `/api/partner/primeview-handoff/download?artifact=finishes-csv&token=${enc}`,
    addonsJson: `/api/partner/primeview-handoff/download?artifact=addons-json&token=${enc}`,
    partnerPath: buildPrimeviewHandoffPath(token),
  };
}

/** Live E-Commerce tab: sync_to_woo storefront rows only (no QBO $0 noise / add-ons). */
export async function getLiveEcommerceRows(embedToken?: string | null) {
  const roster = await getPhase1PortalRows("phase1_flat", embedToken);
  const { isLiveEcommerceRow } = await import("@/server/ecommerce/two-tab-portal");
  const listings = roster.listings.filter((l) =>
    isLiveEcommerceRow({
      globalSku: l.globalSku,
      syncToWoo: Boolean(l.syncToWoo),
      productName: l.productName,
      msrpValue: l.msrpValue,
    }),
  );
  return { listings, gaps: roster.gaps };
}

/** Phase 2 staging library with sub-filter. */
export async function getPhase2PortalRows(
  filter: "phase2_sow" | "hub_library" | "ready_to_promote" | "needs_fields" = "phase2_sow",
  embedToken?: string | null,
) {
  const roster = await getEcommerceRoster(embedToken);
  const db = getDb();
  const attrRows = await db
    .select({
      sku: sku_mappings.global_sku,
      attributes: sku_mappings.attributes,
      syncToWoo: sku_mappings.sync_to_woo,
    })
    .from(sku_mappings);
  const attrsBySku = new Map(attrRows.map((r) => [r.sku, r]));
  const { matchesPhase2SubFilter } = await import("@/server/ecommerce/two-tab-portal");

  const enriched = roster.listings.map((listing) => {
    const attr = attrsBySku.get(listing.globalSku);
    return {
      ...listing,
      syncToWoo: attr?.syncToWoo ?? listing.syncToWoo,
      attributes: (attr?.attributes as Record<string, unknown>) ?? {},
    };
  });

  const listings = enriched.filter((row) =>
    matchesPhase2SubFilter(
      {
        globalSku: row.globalSku,
        productName: row.productName,
        syncToWoo: Boolean(row.syncToWoo),
        msrpValue: row.msrpValue,
        hubLength: row.hubLength,
        hubDepth: row.hubDepth,
        hubHeight: row.hubHeight,
        hubWeight: row.hubWeight,
        attributes: row.attributes,
      },
      filter,
    ),
  );
  return { filter, listings };
}

/**
 * Single-pass portal bundle: calls getEcommerceRoster(embedToken) ONCE,
 * sku_mappings ONCE, and channel_sync ONCE, deriving liveListings and
 * phase2Listings in memory in one pass (<1.5s).
 */
export async function getInitialEcommerceBundleAction(
  phase2Filter: "phase2_sow" | "hub_library" | "ready_to_promote" | "needs_fields" = "phase2_sow",
  embedToken?: string | null,
) {
  const db = getDb();
  const [roster, attrRows, syncRows, twoTabMod] = await Promise.all([
    getEcommerceRoster(embedToken),
    db
      .select({
        sku: sku_mappings.global_sku,
        attributes: sku_mappings.attributes,
        updatedAt: sku_mappings.updated_at,
        wooProductId: sku_mappings.woo_product_id,
        syncToWoo: sku_mappings.sync_to_woo,
      })
      .from(sku_mappings)
      .where(eq(sku_mappings.item_type, "finished_good")),
    db
      .select({
        sku: channel_sync.global_sku,
        status: channel_sync.status,
        lastError: channel_sync.last_error,
        updatedAt: channel_sync.updated_at,
      })
      .from(channel_sync)
      .where(eq(channel_sync.channel, "woocommerce")),
    import("@/server/ecommerce/two-tab-portal"),
  ]);

  const attrsBySku = new Map(attrRows.map((r) => [r.sku, r]));
  const syncBySku = new Map(syncRows.map((r) => [r.sku, r]));
  const miaFixture = loadMiaAluminumFixture();
  const { isStorefrontEditorRow, matchesPhase2SubFilter } = twoTabMod;

  const enriched = roster.listings.map((listing) => {
    const attr = attrsBySku.get(listing.globalSku);
    const sync = syncBySku.get(listing.globalSku);
    const attributes = (attr?.attributes as Record<string, unknown>) ?? {};
    const mia = readMiaApproval(attributes);
    const wooStatus = deriveWooSyncStatus({
      wooProductId: listing.wooProductId,
      hubUpdatedAt: attr?.updatedAt?.toISOString?.() ?? null,
      lastSyncedAt: sync?.updatedAt?.toISOString?.() ?? null,
      lastError: sync?.lastError ?? null,
    });
    const canonical = resolveCanonicalStorefrontPrice({
      sku: listing.globalSku,
      wooSku: listing.wooSku,
      sowName: listing.productName,
      storefrontAluminumOverride: readStorefrontAluminumOverride(attributes),
      aluminumMsrp: listing.aluminumMsrpValue,
      fixture: miaFixture,
    });
    return {
      ...listing,
      syncToWoo: attr?.syncToWoo ?? listing.syncToWoo,
      aluminumMsrpValue: canonical.price,
      aluminumMsrp: formatCanonicalStorefrontPrice(canonical.price),
      miaApproved: mia.approved,
      miaApprovedAt: mia.approvedAt,
      wooSyncStatus: wooStatus as WooSyncStatus,
      attributes,
    };
  });

  // Phase 1 + Phase 2 storefront rows regardless of sync_to_woo; the portal's
  // launch-phase scope splits them for Mia.
  const liveListings = enriched.filter((l) =>
    isStorefrontEditorRow({
      globalSku: l.globalSku,
      productName: l.productName,
      msrpValue: l.msrpValue,
      archivedAt: l.archivedAt,
    }),
  );

  const phase2Listings = enriched.filter((row) =>
    matchesPhase2SubFilter(
      {
        globalSku: row.globalSku,
        productName: row.productName,
        syncToWoo: Boolean(row.syncToWoo),
        msrpValue: row.msrpValue,
        hubLength: row.hubLength,
        hubDepth: row.hubDepth,
        hubHeight: row.hubHeight,
        hubWeight: row.hubWeight,
        attributes: row.attributes,
      },
      phase2Filter,
    ),
  );

  return {
    roster,
    liveListings,
    phase2Listings,
  };
}

type InitialEcommerceBundle = Awaited<ReturnType<typeof getInitialEcommerceBundleAction>>;

export type InitialEcommerceBundleResult =
  | ({ ok: true } & InitialEcommerceBundle)
  | { ok: false; code: RosterLoadFailureCode; error: string };

/**
 * Portal boot entry point for the roster. Same single-pass bundle as above, but
 * a failure comes back as data the operator can read instead of a thrown error
 * (which a production build redacts to "Minified React error #441").
 * The raw error is logged at error level so it still shows up in Vercel logs.
 */
export async function loadInitialEcommerceBundleAction(
  phase2Filter: "phase2_sow" | "hub_library" | "ready_to_promote" | "needs_fields" = "phase2_sow",
  embedToken?: string | null,
): Promise<InitialEcommerceBundleResult> {
  try {
    const bundle = await getInitialEcommerceBundleAction(phase2Filter, embedToken);
    return { ok: true, ...bundle };
  } catch (error: unknown) {
    const failure = describeRosterLoadFailure(error);
    console.error(`[master-catalog] roster load failed (${failure.code})`, error);
    return { ok: false, code: failure.code, error: failure.error };
  }
}

/** Promote a staging FIN/3P into Live E-Commerce (sync_to_woo=true, draft Woo until web visible). */
export async function promoteToLiveEcommerce(
  globalSku: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const session = await getPimSession();
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const sku = globalSku.trim().toUpperCase();
  const db = getDb();
  const [row] = await db
    .select({
      version: sku_mappings.version,
      attributes: sku_mappings.attributes,
      itemType: sku_mappings.item_type,
    })
    .from(sku_mappings)
    .where(eq(sku_mappings.global_sku, sku))
    .limit(1);
  if (!row) return { ok: false, error: "SKU not found." };
  if (row.itemType !== "finished_good") {
    return { ok: false, error: "Only finished goods can be promoted." };
  }
  await db
    .update(sku_mappings)
    .set({
      sync_to_woo: true,
      updated_at: new Date(),
      updated_by: session.email,
      version: row.version + 1,
    })
    .where(eq(sku_mappings.global_sku, sku));
  await db
    .update(finished_goods_catalog)
    .set({ is_web_visible: false, updated_at: new Date(), updated_by: session.email })
    .where(eq(finished_goods_catalog.global_sku, sku));
  await logPimAudit({
    operatorEmail: session.email,
    globalSku: sku,
    action: "promote_to_live_ecommerce",
    field: "sync_to_woo",
    newValue: "true",
  });
  revalidatePath("/embed/admin/master-catalog");
  return { ok: true };
}

/**
 * Heal missing katana_variant_id on the parent (and children when possible) without
 * mutating product_bom edges. Seeds provisional shell ONLY when BOM edge count is 0.
 */
export async function healAndLinkKatana(
  globalSku: string,
): Promise<{ ok: true; bomReadiness: string; provisional: boolean } | { ok: false; error: string }> {
  const session = await getPimSession();
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const sku = globalSku.trim().toUpperCase();
  const db = getDb();
  const edges = await db
    .select({ id: product_bom.id, child: product_bom.child_sku })
    .from(product_bom)
    .where(eq(product_bom.parent_sku, sku));
  const [mapping] = await db
    .select()
    .from(sku_mappings)
    .where(eq(sku_mappings.global_sku, sku))
    .limit(1);
  if (!mapping) return { ok: false, error: "SKU not found." };

  const {
    buildProvisionalBomEdges,
    markProvisionalAttributes,
  } = await import("@/server/ecommerce/provisional-shell");
  const { deriveBomReadiness } = await import("@/server/ecommerce/phase2-hydration");

  let provisional = false;
  if (edges.length === 0 && mapping.product_origin !== "third_party") {
    provisional = true;
    const starter = buildProvisionalBomEdges(sku);
    for (const edge of starter) {
      await db
        .insert(product_bom)
        .values({
          parent_sku: edge.parent_sku,
          child_sku: edge.child_sku,
          quantity: edge.quantity,
          unit_of_measure: edge.unit_of_measure,
          notes: edge.notes,
        })
        .onConflictDoNothing({
          target: [product_bom.parent_sku, product_bom.child_sku],
        });
    }
    await db
      .update(sku_mappings)
      .set({
        attributes: markProvisionalAttributes(mapping.attributes as Record<string, unknown>),
        updated_at: new Date(),
        updated_by: session.email,
        version: mapping.version + 1,
      })
      .where(eq(sku_mappings.global_sku, sku));
  }

  // Best-effort: resolve live Katana variant by SKU when hub id is null (no BOM rewrite).
  if (mapping.katana_variant_id == null) {
    try {
      const { resolveKatanaVariantId } = await import("@/lib/katana");
      const vid = await resolveKatanaVariantId(sku);
      if (vid > 0) {
        await db
          .update(sku_mappings)
          .set({
            katana_variant_id: vid,
            updated_at: new Date(),
            updated_by: session.email,
          })
          .where(and(eq(sku_mappings.global_sku, sku), isNull(sku_mappings.katana_variant_id)));
      }
    } catch {
      // Leave readiness as needs_variant_heal when Katana cannot resolve.
    }
  }

  const [fresh] = await db
    .select({
      vid: sku_mappings.katana_variant_id,
      attributes: sku_mappings.attributes,
      version: sku_mappings.version,
    })
    .from(sku_mappings)
    .where(eq(sku_mappings.global_sku, sku))
    .limit(1);
  const edgeCount = (
    await db.select({ id: product_bom.id }).from(product_bom).where(eq(product_bom.parent_sku, sku))
  ).length;
  const readiness = deriveBomReadiness({
    bomEdgeCount: edgeCount,
    parentKatanaVariantId: fresh?.vid ?? null,
    childMissingVariantCount: 0,
  });
  const attrs = {
    ...((fresh?.attributes as Record<string, unknown>) ?? {}),
    bom_readiness: readiness,
  };
  await db
    .update(sku_mappings)
    .set({
      attributes: attrs,
      updated_at: new Date(),
      updated_by: session.email,
      version: (fresh?.version ?? mapping.version) + 1,
    })
    .where(eq(sku_mappings.global_sku, sku));

  await logPimAudit({
    operatorEmail: session.email,
    globalSku: sku,
    action: provisional ? "seed_provisional_shell" : "heal_link_katana",
    field: "attributes.bom_readiness",
    newValue: readiness,
  });
  revalidatePath("/embed/admin/master-catalog");
  return { ok: true, bomReadiness: readiness, provisional };
}

/** Recalculate Aluminum Woo prices from Steel base × upcharge% (respects Mia locks). */
export async function recalculateAluminumUpcharge(upchargePct = DEFAULT_ALU_UPCHARGE_PCT): Promise<
  | { ok: true; updated: number; skippedLocked: number; pct: number }
  | { ok: false; error: string }
> {
  let session: PimSession;
  try {
    session = await requireAdminPriceEditAccess();
  } catch (err) {
    return {
      ok: false,
      error: err instanceof AdminPriceGuardError ? err.message : "Unauthorized: Admin access required.",
    };
  }
  const pct = Number.isFinite(upchargePct) && upchargePct >= 0 ? upchargePct : DEFAULT_ALU_UPCHARGE_PCT;
  const db = getDb();
  const rows = await db
    .select({
      id: ecommerce_listings.id,
      sku: ecommerce_listings.global_sku,
      steel: ecommerce_listings.steel_msrp,
      version: ecommerce_listings.version,
      thirdParty: third_party_sources.global_sku,
      attributes: sku_mappings.attributes,
      mapVersion: sku_mappings.version,
    })
    .from(ecommerce_listings)
    .innerJoin(sku_mappings, eq(sku_mappings.global_sku, ecommerce_listings.global_sku))
    .leftJoin(third_party_sources, eq(third_party_sources.global_sku, ecommerce_listings.global_sku))
    .where(and(isNull(ecommerce_listings.archived_at), eq(sku_mappings.sync_to_woo, true)));

  let updated = 0;
  let skippedLocked = 0;
  for (const row of rows) {
    const attrs = (row.attributes as Record<string, unknown>) ?? {};
    if (isMiaPriceLocked(attrs)) {
      skippedLocked += 1;
      continue;
    }
    const steel = row.steel != null ? Number(row.steel) : NaN;
    if (!Number.isFinite(steel) || steel <= 0) continue;
    const policy = classifyFramePolicy({
      globalSku: row.sku,
      isThirdParty: Boolean(row.thirdParty),
      attributes: attrs,
    });
    const alu =
      wooEcommercePrice({
        steelMsrp: steel,
        framePolicy: policy,
        upchargePct: pct,
      }) ?? steel;
    const nextAttrs = buildAluAttributePatch(attrs, {
      sowBaseSteelMsrp: steel,
      framePolicy: policy,
      upchargePct: pct,
      wooAluMsrp: alu,
    });
    await db
      .update(ecommerce_listings)
      .set({
        aluminum_msrp: alu.toFixed(2),
        version: row.version + 1,
        updated_at: new Date(),
      })
      .where(eq(ecommerce_listings.id, row.id));
    await db
      .update(sku_mappings)
      .set({
        attributes: nextAttrs,
        version: row.mapVersion + 1,
        updated_at: new Date(),
        updated_by: session.email,
      })
      .where(eq(sku_mappings.global_sku, row.sku));
    updated += 1;
  }
  await logPimAudit({
    operatorEmail: session.email,
    globalSku: "*",
    action: "recalculate_alu_upcharge",
    field: "aluminum_msrp",
    newValue: String(pct),
  });
  revalidatePath("/embed/admin/master-catalog");
  return { ok: true, updated, skippedLocked, pct };
}

/** Round .50 cent Aluminum prices to nearest whole dollar (Taylor 4 SKUs etc.). */
export async function roundHalfCentAluminumPrices(): Promise<
  | { ok: true; rounded: Array<{ sku: string; from: number; to: number }> }
  | { ok: false; error: string }
> {
  let session: PimSession;
  try {
    session = await requireAdminPriceEditAccess();
  } catch (err) {
    return {
      ok: false,
      error: err instanceof AdminPriceGuardError ? err.message : "Unauthorized: Admin access required.",
    };
  }
  const db = getDb();
  const rows = await db
    .select({
      id: ecommerce_listings.id,
      sku: ecommerce_listings.global_sku,
      alum: ecommerce_listings.aluminum_msrp,
      version: ecommerce_listings.version,
    })
    .from(ecommerce_listings)
    .where(isNull(ecommerce_listings.archived_at));

  const rounded: Array<{ sku: string; from: number; to: number }> = [];
  for (const row of rows) {
    if (row.alum == null) continue;
    const from = Number(row.alum);
    if (!Number.isFinite(from) || !hasHalfCent(from)) continue;
    const to = roundAluToWholeDollar(from);
    await db
      .update(ecommerce_listings)
      .set({
        aluminum_msrp: to.toFixed(2),
        version: row.version + 1,
        updated_at: new Date(),
      })
      .where(eq(ecommerce_listings.id, row.id));
    rounded.push({ sku: row.sku, from, to });
  }
  await logPimAudit({
    operatorEmail: session.email,
    globalSku: "*",
    action: "round_half_cent_alu",
    field: "aluminum_msrp",
    newValue: String(rounded.length),
  });
  revalidatePath("/embed/admin/master-catalog");
  return { ok: true, rounded };
}

/** 1-click Round to Nearest $5 for Mia odd-dollar PDF rows. Clears odd flag. */
export async function roundListingAluminumNearest5(
  listingId: string,
): Promise<
  | { ok: true; from: number; to: number }
  | { ok: false; error: string }
> {
  let session: PimSession;
  try {
    session = await requireAdminPriceEditAccess();
  } catch (err) {
    return {
      ok: false,
      error: err instanceof AdminPriceGuardError ? err.message : "Unauthorized: Admin access required.",
    };
  }
  const db = getDb();
  const [listing] = await db
    .select({
      id: ecommerce_listings.id,
      sku: ecommerce_listings.global_sku,
      alum: ecommerce_listings.aluminum_msrp,
      version: ecommerce_listings.version,
      attributes: sku_mappings.attributes,
      mapVersion: sku_mappings.version,
    })
    .from(ecommerce_listings)
    .innerJoin(sku_mappings, eq(sku_mappings.global_sku, ecommerce_listings.global_sku))
    .where(eq(ecommerce_listings.id, listingId))
    .limit(1);
  if (!listing) return { ok: false, error: "Listing not found." };
  const from = listing.alum != null ? Number(listing.alum) : NaN;
  if (!Number.isFinite(from) || from <= 0) {
    return { ok: false, error: "No aluminum price to round." };
  }
  const { suggestedNearest5 } = await import("@/server/ecommerce/mia-aluminum-pricing");
  const to = suggestedNearest5(from);
  const attrs: Record<string, unknown> = {
    ...((listing.attributes as Record<string, unknown>) ?? {}),
    mia_price_locked: true,
    woo_alu_msrp: to,
    mia_pdf_price_before_round: from,
  };
  delete attrs.price_review_flag;
  await db
    .update(ecommerce_listings)
    .set({
      aluminum_msrp: to.toFixed(2),
      version: listing.version + 1,
      updated_at: new Date(),
    })
    .where(eq(ecommerce_listings.id, listingId));
  await db
    .update(sku_mappings)
    .set({
      attributes: attrs,
      version: listing.mapVersion + 1,
      updated_at: new Date(),
      updated_by: session.email,
    })
    .where(eq(sku_mappings.global_sku, listing.sku));
  await logPimAudit({
    operatorEmail: session.email,
    globalSku: listing.sku,
    action: "round_nearest_5_alu",
    field: "aluminum_msrp",
    oldValue: String(from),
    newValue: String(to),
  });
  revalidatePath("/embed/admin/master-catalog");
  return { ok: true, from, to };
}

export async function updateListingAluminumMsrp(
  listingId: string,
  aluminumMsrp: string,
  embedToken?: string | null,
): Promise<{ ok: true } | { ok: false; error: string }> {
  let session: PimSession;
  try {
    session = await requireAdminPriceEditAccess(embedToken);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof AdminPriceGuardError ? err.message : "Unauthorized: Admin access required.",
    };
  }
  const parsed = parsePrice(aluminumMsrp);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return { ok: false, error: "Invalid aluminum price." };
  }
  const db = getDb();
  const [listing] = await db
    .select({
      id: ecommerce_listings.id,
      sku: ecommerce_listings.global_sku,
      version: ecommerce_listings.version,
      attributes: sku_mappings.attributes,
      mapVersion: sku_mappings.version,
    })
    .from(ecommerce_listings)
    .innerJoin(sku_mappings, eq(sku_mappings.global_sku, ecommerce_listings.global_sku))
    .where(eq(ecommerce_listings.id, listingId))
    .limit(1);
  if (!listing) return { ok: false, error: "Listing not found." };
  const { HUB_SSOT_CANARY_SKU, HUB_SSOT_ALUMINUM_FLOOR } = await import(
    "@/server/ecommerce/hub-connection-test-order-check"
  );
  if (
    listing.sku?.toUpperCase() === HUB_SSOT_CANARY_SKU &&
    parsed < HUB_SSOT_ALUMINUM_FLOOR
  ) {
    return {
      ok: false,
      error: `Cannot underfloor Hub SSOT aluminum for ${HUB_SSOT_CANARY_SKU} (floor $${HUB_SSOT_ALUMINUM_FLOOR}).`,
    };
  }
  const attrs = {
    ...((listing.attributes as Record<string, unknown>) ?? {}),
    mia_price_locked: true,
    woo_alu_msrp: parsed,
  };
  await db
    .update(ecommerce_listings)
    .set({
      aluminum_msrp: parsed.toFixed(2),
      version: listing.version + 1,
      updated_at: new Date(),
    })
    .where(eq(ecommerce_listings.id, listingId));
  await db
    .update(sku_mappings)
    .set({
      attributes: attrs,
      version: listing.mapVersion + 1,
      updated_at: new Date(),
      updated_by: session.email,
    })
    .where(eq(sku_mappings.global_sku, listing.sku));
  revalidatePath("/embed/admin/master-catalog");
  return { ok: true };
}

export async function exportMiaAluminumPriceListCsv(
  embedToken?: string | null,
): Promise<{ ok: true; csv: string } | { ok: false; error: string }> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const roster = await getPhase1PortalRows("phase1_flat", embedToken);
  const csv = buildMiaAluminumPriceListCsv(
    roster.listings.map((l) => {
      const policy = classifyFramePolicy({
        globalSku: l.globalSku,
        isThirdParty: Boolean(l.thirdParty),
      });
      return {
        collection: l.collectionLabel,
        product: l.productName,
        sku: l.globalSku,
        framePolicy: policy,
        steelBase: l.msrpValue,
        aluPrice: l.aluminumMsrpValue ?? l.msrpValue,
        salePrice: l.salePrice ? parsePrice(l.salePrice) : null,
        miaApproved: Boolean((l as { miaApproved?: boolean }).miaApproved),
      };
    }),
  );
  return { ok: true, csv };
}

/* ───────────── Swatches, Finishes & 3D media (phase 3d-glb-and-hires-swatch-studio) ───────────── */

export type FinishAssetCategory =
  | "fabric"
  | "powder"
  | "dekton"
  | "tenjam"
  | "ironwood"
  | "accent";

/** Serializable finish registry row for the GHL drawer (numerics are plain numbers). */
export interface FinishAssetView {
  sku: string;
  finishCategory: FinishAssetCategory;
  displayName: string;
  hexCode: string | null;
  swatchThumbUrl: string | null;
  texture2kUrl: string | null;
  normalMapUrl: string | null;
  roughnessMapUrl: string | null;
  sampleWidthIn: number | null;
  sampleHeightIn: number | null;
  patternRepeatWIn: number | null;
  patternRepeatHIn: number | null;
  textureSha256: string | null;
  sourceType: "studio_photo" | "synthetic_fallback" | null;
  sourceFilename: string | null;
  textureWidthPx: number | null;
  textureHeightPx: number | null;
  qualityStatus: "placeholder_lowres" | "photoshoot_verified";
  uploadedBy: string | null;
  updatedAt: string;
  vendorSku: string | null;
  katanaVariantId?: number | null;
  katanaMatchedSku?: string | null;
  katanaMatchedName?: string | null;
  katanaMatchLocked?: boolean;
}

function toFinishAssetView(r: Awaited<ReturnType<typeof listFinishAssets>>[number]): FinishAssetView {
  const n = (v: string | null) => (v == null ? null : Number(v));
  return {
    sku: r.sku,
    finishCategory: r.finish_category,
    displayName: storefrontFinishDisplayName(r.sku, r.display_name),
    hexCode: r.hex_code,
    swatchThumbUrl: r.swatch_thumb_url,
    texture2kUrl: r.texture_2k_url,
    normalMapUrl: r.normal_map_url,
    roughnessMapUrl: r.roughness_map_url,
    sampleWidthIn: n(r.sample_width_in),
    sampleHeightIn: n(r.sample_height_in),
    patternRepeatWIn: n(r.pattern_repeat_w_in),
    patternRepeatHIn: n(r.pattern_repeat_h_in),
    textureSha256: r.texture_sha256 ?? null,
    sourceType: r.source_type ?? null,
    sourceFilename: r.source_filename ?? null,
    textureWidthPx: r.texture_width_px ?? null,
    textureHeightPx: r.texture_height_px ?? null,
    qualityStatus: r.quality_status,
    // Phase 8 (O-6): a display name, never the uploader's email (sentinels pass through).
    uploadedBy: actorDisplayName(r.uploaded_by),
    updatedAt: r.updated_at.toISOString(),
    vendorSku: r.vendor_sku ?? null,
  };
}

export async function getEcommercePortalAccess(
  embedToken?: string | null,
): Promise<{
  ok: true;
  canAccess: boolean;
  canFullCatalog: boolean;
  isPartnerPrincipal: boolean;
  email: string | null;
  role: string | null;
  embedSession: boolean;
} | { ok: false; error: string }> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  let role: string | null = null;
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (user?.id) {
      const [row] = await getDb()
        .select({ role: user_roles.role })
        .from(user_roles)
        .where(eq(user_roles.id, user.id))
        .limit(1);
      role = row?.role ?? null;
    }
  } catch {
    role = null;
  }
  const effectiveRole = role ?? session.ghl_role ?? null;
  const embedSession =
    isEmbedPrincipal(session) || effectiveRole === "partner_ecommerce";
  const isPartnerPrincipal = isPartnerSession({
    email: session.email,
    ghl_role: effectiveRole,
  });
  return {
    ok: true,
    canAccess: canAccessEcommercePortal({
      email: session.email,
      role: effectiveRole,
      embedSession,
    }),
    canFullCatalog:
      effectiveRole === "partner_ecommerce"
        ? false
        : canAccessFullMasterCatalog({ email: session.email, role: effectiveRole }),
    isPartnerPrincipal,
    email: session.email,
    role: effectiveRole,
    embedSession,
  };
}

export async function listFinishAssetsForPortal(
  embedToken?: string | null,
  opts?: { readOnly?: boolean },
): Promise<
  | {
      ok: true;
      assets: FinishAssetView[];
      archivedAssets: FinishAssetView[];
      seeded?: { inserted: number; existing: number };
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    let seeded: { inserted: number; existing: number } | undefined;
    let allRows = opts?.readOnly ? await listFinishAssets() : [];
    if (!opts?.readOnly || allRows.length === 0) {
      // Idempotent hydrate — merge all 32 canonical finishes on first read / boot.
      seeded = await seedEcommerceFinishAssets();
      allRows = await listFinishAssets();
    }
    const rows = filterActiveEcommerceFinishes(allRows);
    const archivedAssetsRaw = allRows
      .filter(
        (r) =>
          isEcommerce32FinishSku(r.sku) &&
          (r.uploaded_by ?? "").toLowerCase() === ECOMMERCE_FINISH_DISABLED_SENTINEL,
      );

    // Hydrate Katana Match metadata for every finish row (checking canonical + aliases / STN-DKT bridge).
    const db = getDb();
    const { finishSkuLookupKeys } = await import("@/server/ecommerce/katana-ssot-bridge");
    const lookupKeys = new Set<string>();
    for (const r of [...rows, ...archivedAssetsRaw]) {
      for (const k of finishSkuLookupKeys(r.sku)) lookupKeys.add(k);
    }
    const keyList = [...lookupKeys];
    const mapBySku = new Map<
      string,
      {
        katanaVariantId: number | null;
        katanaMatchedSku: string | null;
        katanaMatchedName: string | null;
        katanaMatchLocked: boolean;
        originalName: string;
      }
    >();
    const snapByVariant = new Map<number, { sku: string; name: string }>();
    if (keyList.length > 0) {
      const mappingRows = await db
        .select({
          globalSku: sku_mappings.global_sku,
          originalName: sku_mappings.original_name,
          katanaVariantId: sku_mappings.katana_variant_id,
          katanaMatchedSku: sku_mappings.katana_matched_sku,
          katanaMatchedName: sku_mappings.katana_matched_name,
          katanaMatchLocked: sku_mappings.katana_match_locked,
        })
        .from(sku_mappings)
        .where(inArray(sku_mappings.global_sku, keyList));
      for (const m of mappingRows) {
        mapBySku.set(m.globalSku.trim().toUpperCase(), {
          katanaVariantId: m.katanaVariantId ?? null,
          katanaMatchedSku: m.katanaMatchedSku ?? null,
          katanaMatchedName: m.katanaMatchedName ?? null,
          katanaMatchLocked: Boolean(m.katanaMatchLocked),
          originalName: m.originalName,
        });
      }
      const vids = [
        ...new Set(mappingRows.map((m) => m.katanaVariantId).filter((v): v is number => v != null)),
      ];
      if (vids.length > 0) {
        const snapRows = await db
          .select({
            variantId: katana_showroom_snapshot.variant_id,
            sku: katana_showroom_snapshot.sku,
            name: katana_showroom_snapshot.name,
          })
          .from(katana_showroom_snapshot)
          .where(inArray(katana_showroom_snapshot.variant_id, vids));
        for (const s of snapRows) {
          if (!snapByVariant.has(s.variantId)) {
            snapByVariant.set(s.variantId, { sku: s.sku, name: s.name });
          }
        }
      }
    }

    const enrichFinish = (r: (typeof allRows)[number]): FinishAssetView => {
      const base = toFinishAssetView(r);
      const keys = finishSkuLookupKeys(r.sku);
      const direct = mapBySku.get(r.sku.trim().toUpperCase());
      const hit =
        (direct && (direct.katanaVariantId != null || direct.katanaMatchedSku))
          ? direct
          : keys
              .map((k) => mapBySku.get(k))
              .find((m) => m && (m.katanaVariantId != null || m.katanaMatchedSku)) ?? direct;
      const vid = hit?.katanaVariantId ?? null;
      const snap = vid != null ? snapByVariant.get(vid) : undefined;
      return {
        ...base,
        katanaVariantId: vid,
        katanaMatchedSku: hit?.katanaMatchedSku ?? snap?.sku ?? (vid != null ? keys.find((k) => mapBySku.get(k)?.katanaVariantId === vid) ?? null : null),
        katanaMatchedName: hit?.katanaMatchedName ?? snap?.name ?? hit?.originalName ?? null,
        katanaMatchLocked: hit?.katanaMatchLocked ?? false,
      };
    };

    return {
      ok: true,
      assets: rows.map(enrichFinish),
      archivedAssets: archivedAssetsRaw.map(enrichFinish),
      seeded: { inserted: seeded?.inserted ?? 0, existing: seeded?.existing ?? allRows.length },
    };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not load finish assets" };
  }
}

/* ───────────────────────── Tab 1 · Intake & Media Studio ───────────────────────── */

import {
  apfTargetGroupForMaterial,
  defaultUvScale,
  listFinishIntake,
  mintCanonicalFinishSku,
  promoteFinishIntake,
  resolveFinishDefBySkuOrAlias,
  searchFinishSkuMatches,
  updateFinishIntakeMeta,
  type FinishIntakeView,
  type MaterialClass,
} from "@/server/ecommerce/finish-intake";

export type FinishIntakeListOptions = Parameters<typeof listFinishIntake>[0];
export type FinishIntakePatchInput = Parameters<typeof updateFinishIntakeMeta>[1];
export type FinishSkuSearchResult = {
  matches: ReturnType<typeof searchFinishSkuMatches>;
  /** Deterministic canonical SKU minted from display name + material class (null until both set). */
  mintedSku: string | null;
  /** Existing roster SKU the proposed/minted SKU binds to (alias / STN-DKT bridge aware). */
  boundExistingSku: string | null;
  apfGroup: ReturnType<typeof apfTargetGroupForMaterial> | null;
  uvScale: number | null;
};

const INTAKE_MATERIAL_CLASSES = ["sunbrella", "ultraleather", "dekton", "powder", "addon"] as const;

const intakePatchSchema = z
  .object({
    materialClass: z.enum(INTAKE_MATERIAL_CLASSES).nullable().optional(),
    displayName: z.string().max(120).nullable().optional(),
    vendorSku: z.string().max(80).nullable().optional(),
    materialDescription: z.string().max(500).nullable().optional(),
    patternMode: z.enum(["solid", "striped"]).nullable().optional(),
    repeatWIn: z.number().nonnegative().nullable().optional(),
    repeatHIn: z.number().nonnegative().nullable().optional(),
    proposedSku: z.string().max(64).nullable().optional(),
    cropX: z.number().int().nonnegative().nullable().optional(),
    cropY: z.number().int().nonnegative().nullable().optional(),
    cropSidePx: z.number().int().positive().nullable().optional(),
    sourceWidth: z.number().int().positive().nullable().optional(),
    sourceHeight: z.number().int().positive().nullable().optional(),
    // "certified" is only ever set by promoteFinishIntakeAction.
    status: z.enum(["pending", "crop_verified", "classified"]).optional(),
  })
  .strict();

const intakeCropSchema = z.object({
  id: z.string().uuid(),
  cropX: z.number().int().nonnegative(),
  cropY: z.number().int().nonnegative(),
  cropSidePx: z.number().int().min(64),
  sourceWidth: z.number().int().positive(),
  sourceHeight: z.number().int().positive(),
});

/** Powder coats whose roster display name was shortened to Gray / Beige / Bronze. */
const POWDER_SOFT_PATCH_SKUS = ["PWD-FANUC-GRAY", "PWD-LITE-BEIGE", "PWD-OIL-RUB-BRONZE"] as const;

/**
 * Soft-patch powder display names (Gray / Beige / Bronze) to the roster name.
 * Only writes when the stored name is empty or a known stale roster variant
 * (`isStaleFinishDisplayName`) — a customized name is NEVER overwritten.
 * Throws on DB failure so callers surface it.
 */
async function ensurePowderDisplayNamesCore(operatorEmail: string): Promise<string[]> {
  const rows = await listFinishAssets({ category: "powder" });
  const patched: string[] = [];
  for (const sku of POWDER_SOFT_PATCH_SKUS) {
    const row = rows.find((r) => r.sku === sku);
    const def = ecommerceFinishBySku(sku);
    if (!row || !def) continue;
    if (!isStaleFinishDisplayName(sku, row.display_name)) continue;
    const updated = await updateFinishAsset(sku, { display_name: def.displayName });
    if (!updated) continue;
    patched.push(sku);
    await logPimAudit({
      operatorEmail,
      globalSku: sku,
      action: "ecommerce_finish_powder_display_soft_patch",
      field: "ecommerce_finish_assets.display_name",
      oldValue: row.display_name,
      newValue: updated.display_name,
    });
  }
  return patched;
}

export async function ensurePowderDisplayNamesAction(): Promise<
  { ok: true; patched: string[] } | { ok: false; error: string }
> {
  const session = await getPimSession();
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    return { ok: true, patched: await ensurePowderDisplayNamesCore(session.email) };
  } catch (error: unknown) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Could not patch powder display names",
    };
  }
}

export type StorefrontFinishSsotRepairResult =
  | {
      ok: true;
      repairedDisplaySkus: string[];
      clearedPowderVendorSkus: string[];
      pwdWhiteLinkCleared: boolean;
      pwdWhiteKatanaVariantId: null;
      operatorFollowUp: string;
    }
  | { ok: false; error: string };

/**
 * One-shot, internal-operator repair for the Wave 1 finish SSOT audit.
 * Keeps DKT-EDORA as Entzo, never mints DKT-ENTZO, preserves the
 * PWD-WILD-RICE alias, and intentionally leaves PWD-WHITE unlinked.
 */
export async function repairStorefrontFinishSsotAction(
  embedToken?: string | null,
): Promise<StorefrontFinishSsotRepairResult> {
  let session: PimSession;
  try {
    session = await requireInternalCatalogOperator(embedToken);
  } catch (error: unknown) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Internal operator required.",
    };
  }

  try {
    const db = getDb();
    const now = new Date();
    const result = await db.transaction(async (tx) => {
      const finishBefore = await tx
        .select({
          sku: ecommerce_finish_assets.sku,
          finishCategory: ecommerce_finish_assets.finish_category,
          displayName: ecommerce_finish_assets.display_name,
          vendorSku: ecommerce_finish_assets.vendor_sku,
        })
        .from(ecommerce_finish_assets)
        .where(
          or(
            inArray(ecommerce_finish_assets.sku, ["DKT-EDORA", "DKT-NILIUM"]),
            eq(ecommerce_finish_assets.finish_category, "powder"),
          ),
        );

      const mappingBefore = await tx
        .select({
          globalSku: sku_mappings.global_sku,
          originalName: sku_mappings.original_name,
          katanaVariantId: sku_mappings.katana_variant_id,
          katanaMatchedSku: sku_mappings.katana_matched_sku,
          katanaMatchedName: sku_mappings.katana_matched_name,
          katanaMatchLocked: sku_mappings.katana_match_locked,
          katanaMatchedAt: sku_mappings.katana_matched_at,
          katanaMatchedBy: sku_mappings.katana_matched_by,
        })
        .from(sku_mappings)
        .where(inArray(sku_mappings.global_sku, ["PWD-WHITE", "PWD-WILD-RICE"]));

      const repairedDisplaySkus: string[] = [];
      for (const [sku, displayName] of [
        ["DKT-EDORA", "Entzo"],
        ["DKT-NILIUM", "Nilium"],
      ] as const) {
        const row = finishBefore.find((candidate) => candidate.sku === sku);
        if (!row || row.displayName === displayName) continue;
        await tx
          .update(ecommerce_finish_assets)
          .set({ display_name: displayName, updated_at: now })
          .where(eq(ecommerce_finish_assets.sku, sku));
        repairedDisplaySkus.push(sku);
      }

      const clearedPowderVendorSkus = finishBefore
        .filter((row) => {
          if (row.finishCategory !== "powder") return false;
          const vendorSku = row.vendorSku?.trim() ?? "";
          return /^FAB-/i.test(vendorSku) || /^[0-9A-F]{8}$/i.test(vendorSku);
        })
        .map((row) => row.sku);
      if (clearedPowderVendorSkus.length > 0) {
        await tx
          .update(ecommerce_finish_assets)
          .set({ vendor_sku: null, updated_at: now })
          .where(inArray(ecommerce_finish_assets.sku, clearedPowderVendorSkus));
      }

      const badWhiteMappings = mappingBefore.filter((row) => {
        const matchedSku = row.katanaMatchedSku?.trim().toUpperCase() ?? "";
        const matchedName = row.katanaMatchedName?.trim() ?? "";
        if (row.globalSku === "PWD-WILD-RICE") {
          return (
            row.katanaVariantId != null ||
            Boolean(matchedSku) ||
            Boolean(matchedName) ||
            row.katanaMatchLocked
          );
        }
        return matchedSku === "PWD-WILD-RICE" || /WILD\s*RICE/i.test(matchedName);
      });
      if (badWhiteMappings.length > 0) {
        await tx
          .update(sku_mappings)
          .set({
            katana_variant_id: null,
            katana_matched_sku: null,
            katana_matched_name: null,
            katana_match_locked: false,
            katana_matched_at: null,
            katana_matched_by: null,
            updated_at: now,
            updated_by: session.email,
          })
          .where(
            inArray(
              sku_mappings.global_sku,
              badWhiteMappings.map((row) => row.globalSku),
            ),
          );
      }

      const finishAfter = await tx
        .select({
          sku: ecommerce_finish_assets.sku,
          finishCategory: ecommerce_finish_assets.finish_category,
          displayName: ecommerce_finish_assets.display_name,
          vendorSku: ecommerce_finish_assets.vendor_sku,
        })
        .from(ecommerce_finish_assets)
        .where(
          or(
            inArray(ecommerce_finish_assets.sku, ["DKT-EDORA", "DKT-NILIUM"]),
            eq(ecommerce_finish_assets.finish_category, "powder"),
          ),
        );
      const mappingAfter = await tx
        .select({
          globalSku: sku_mappings.global_sku,
          originalName: sku_mappings.original_name,
          katanaVariantId: sku_mappings.katana_variant_id,
          katanaMatchedSku: sku_mappings.katana_matched_sku,
          katanaMatchedName: sku_mappings.katana_matched_name,
          katanaMatchLocked: sku_mappings.katana_match_locked,
          katanaMatchedAt: sku_mappings.katana_matched_at,
          katanaMatchedBy: sku_mappings.katana_matched_by,
        })
        .from(sku_mappings)
        .where(inArray(sku_mappings.global_sku, ["PWD-WHITE", "PWD-WILD-RICE"]));

      return {
        finishBefore,
        finishAfter,
        mappingBefore,
        mappingAfter,
        repairedDisplaySkus,
        clearedPowderVendorSkus,
        pwdWhiteLinkCleared: badWhiteMappings.length > 0,
      };
    });

    const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    await writePortalAuditEntry({
      actor: {
        email: session.email,
        label: resolvePortalActorLabel(session.email, session.name),
      },
      actionType: "finish_saved",
      entityType: "finish",
      entityId: "storefront-finish-ssot-wave1",
      entitySku: "PWD-WHITE",
      summary: "Repaired certified Dekton and powder storefront SSOT",
      beforeState: {
        finish_assets: result.finishBefore,
        white_katana_mappings: result.mappingBefore,
      },
      afterState: {
        finish_assets: result.finishAfter,
        white_katana_mappings: result.mappingAfter,
      },
      undoable: false,
    });

    revalidateShowroomMedia();
    revalidatePath("/embed/admin/master-catalog");
    return {
      ok: true,
      repairedDisplaySkus: result.repairedDisplaySkus,
      clearedPowderVendorSkus: result.clearedPowderVendorSkus,
      pwdWhiteLinkCleared: result.pwdWhiteLinkCleared,
      pwdWhiteKatanaVariantId: null,
      operatorFollowUp:
        "PWD-WHITE remains unlinked. Operator must pick the true White variant in the Katana matcher; do not reuse PWD-WILD-RICE.",
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : "Could not repair storefront finish SSOT.",
    };
  }
}

/** Intake queue (27 photoshoot finishes + ad-hoc). Runs the powder soft-patch first unless readOnly. */
export async function listFinishIntakeAction(
  opts?: FinishIntakeListOptions & { embedToken?: string | null; readOnly?: boolean },
): Promise<
  | {
      ok: true;
      items: FinishIntakeView[];
      powderPatched: string[];
      /** Non-fatal: queue loaded but the powder soft-patch failed. Surface to the operator. */
      powderWarning: string | null;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(opts?.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    let powderPatched: string[] = [];
    let powderWarning: string | null = null;
    if (!opts?.readOnly) {
      try {
        powderPatched = await ensurePowderDisplayNamesCore(session.email);
      } catch (error: unknown) {
        powderWarning = `Powder display-name soft-patch failed: ${
          error instanceof Error ? error.message : "unknown error"
        }`;
      }
    }
    const items = await listFinishIntake(opts);
    return { ok: true, items, powderPatched, powderWarning };
  } catch (error: unknown) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Could not load finish intake queue",
    };
  }
}

export async function updateFinishIntakeAction(
  id: string,
  patch: FinishIntakePatchInput,
  embedToken?: string | null,
): Promise<{ ok: true; view: FinishIntakeView } | { ok: false; error: string }> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const idOk = z.string().uuid().safeParse(id);
  if (!idOk.success) return { ok: false, error: "Invalid intake id" };
  const parsed = intakePatchSchema.safeParse(patch);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid intake patch" };
  }
  try {
    const view = await updateFinishIntakeMeta(id, parsed.data as FinishIntakePatchInput);
    if (view.status === "certified" && view.canonicalSku) {
      const db = getDb();
      const [existingAsset] = await db
        .select({
          sku: ecommerce_finish_assets.sku,
          display_name: ecommerce_finish_assets.display_name,
          vendor_sku: ecommerce_finish_assets.vendor_sku,
          pattern_repeat_w_in: ecommerce_finish_assets.pattern_repeat_w_in,
          pattern_repeat_h_in: ecommerce_finish_assets.pattern_repeat_h_in,
        })
        .from(ecommerce_finish_assets)
        .where(eq(ecommerce_finish_assets.sku, view.canonicalSku))
        .limit(1);
      if (existingAsset) {
        const assetPatch: Record<string, unknown> = { updated_at: new Date() };
        if (parsed.data.displayName !== undefined && view.displayName) {
          assetPatch.display_name = view.displayName;
        }
        if (parsed.data.vendorSku !== undefined) {
          assetPatch.vendor_sku = view.vendorSku;
        }
        if (parsed.data.repeatWIn !== undefined) {
          assetPatch.pattern_repeat_w_in =
            view.repeatWIn != null ? String(view.repeatWIn) : null;
        }
        if (parsed.data.repeatHIn !== undefined) {
          assetPatch.pattern_repeat_h_in =
            view.repeatHIn != null ? String(view.repeatHIn) : null;
        }
        if (Object.keys(assetPatch).length > 1) {
          await db
            .update(ecommerce_finish_assets)
            .set(assetPatch as never)
            .where(eq(ecommerce_finish_assets.sku, view.canonicalSku));
          const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
            "@/server/ecommerce/portal-audit-log"
          );
          await writePortalAuditEntry({
            actor: {
              email: session.email,
              label: resolvePortalActorLabel(session.email, session.name),
            },
            actionType: "finish_saved",
            entityType: "finish",
            entityId: view.canonicalSku,
            entitySku: view.canonicalSku,
            summary: `Updated certified swatch details for ${view.canonicalSku}`,
            beforeState: { finish_assets: [existingAsset] },
            afterState: { finish_assets: [assetPatch] },
            undoable: true,
          });
          revalidateShowroomMedia();
          revalidatePath("/embed/admin/master-catalog");
        }
      }
    }
    return { ok: true, view };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not update intake item" };
  }
}

/** Persist the crop square via cloud-backed Apply Crop (same path as /api/ecommerce/intake-crop). */
export async function applyFinishIntakeCropAction(input: {
  id: string;
  cropX: number;
  cropY: number;
  cropSidePx: number;
  sourceWidth: number;
  sourceHeight: number;
  embedToken?: string | null;
}): Promise<{ ok: true; view: FinishIntakeView } | { ok: false; error: string }> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const parsed = intakeCropSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid crop box" };
  }
  const crop = parsed.data;
  try {
    const { applyIntakeCropFromCloud } = await import("@/server/ecommerce/apply-intake-crop");
    const result = await applyIntakeCropFromCloud(crop);
    if (!result.ok) return result;

    await logPimAudit({
      operatorEmail: session.email,
      globalSku: result.view.canonicalSku ?? result.view.proposedSku ?? null,
      action: "finish_intake_crop_applied",
      field: "finish_intake.crop",
      newValue: JSON.stringify({
        id: crop.id,
        cropX: crop.cropX,
        cropY: crop.cropY,
        cropSidePx: crop.cropSidePx,
        sha256: result.view.textureSha256,
        source: result.source,
      }),
    });

    revalidateShowroomMedia();
    return { ok: true, view: result.view };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not apply crop" };
  }
}

/** Approve & Promote to Certified — delegates to promoteFinishIntake (never clobbers customized names). */
export async function promoteFinishIntakeAction(
  id: string,
  embedToken?: string | null,
): Promise<
  { ok: true; view: FinishIntakeView; canonicalSku: string } | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const idOk = z.string().uuid().safeParse(id);
  if (!idOk.success) return { ok: false, error: "Invalid intake id" };
  try {
    const result = await promoteFinishIntake({ id, actor: session.email });
    if (!result.ok) return { ok: false, error: result.error };
    await logPimAudit({
      operatorEmail: session.email,
      globalSku: result.canonicalSku,
      action: "finish_intake_promoted",
      field: "finish_intake.status",
      newValue: "certified",
    });
    revalidatePath("/embed/admin/master-catalog");
    revalidateShowroomMedia();
    return { ok: true, view: result.view, canonicalSku: result.canonicalSku };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not promote intake item" };
  }
}

/** Live SKU preview — roster/alias search + the SKU promote would mint/bind. */
export async function searchFinishSkuAction(input: {
  query?: string;
  displayName?: string | null;
  materialClass?: MaterialClass | null;
  proposedSku?: string | null;
  embedToken?: string | null;
}): Promise<({ ok: true } & FinishSkuSearchResult) | { ok: false; error: string }> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const query = (input.query ?? "").trim().slice(0, 80);
    const displayName = (input.displayName ?? "").trim();
    const materialClass = input.materialClass ?? null;
    const mintedSku =
      displayName && materialClass ? mintCanonicalFinishSku(displayName, materialClass) : null;
    const candidate = (input.proposedSku ?? "").trim() || mintedSku;
    const bound = candidate ? resolveFinishDefBySkuOrAlias(candidate) : null;
    return {
      ok: true,
      matches: searchFinishSkuMatches(query),
      mintedSku,
      boundExistingSku: bound?.sku ?? null,
      apfGroup: materialClass ? apfTargetGroupForMaterial(materialClass) : null,
      uvScale: materialClass ? defaultUvScale(materialClass) : null,
    };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : "SKU search failed" };
  }
}

/** Soft-archived storefront listings for the Tab 2 Archived (N) vault. */
export async function listArchivedEcommerceListingsForPortal(): Promise<
  | {
      ok: true;
      listings: Array<{
        id: string;
        globalSku: string;
        wooSku: string | null;
        productName: string;
        collectionLabel: string;
        archivedAt: string | null;
      }>;
    }
  | { ok: false; error: string }
> {
  const session = await getPimSession();
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const rows = await getDb()
      .select({
        id: ecommerce_listings.id,
        globalSku: ecommerce_listings.global_sku,
        wooSku: ecommerce_listings.woo_sku,
        productName: ecommerce_listings.product_name,
        collectionLabel: ecommerce_listings.collection_label,
        archivedAt: ecommerce_listings.archived_at,
      })
      .from(ecommerce_listings)
      .where(sql`${ecommerce_listings.archived_at} is not null`)
      .orderBy(desc(ecommerce_listings.archived_at))
      .limit(500);
    return {
      ok: true,
      listings: rows.map((r) => ({
        id: r.id,
        globalSku: r.globalSku,
        wooSku: r.wooSku,
        productName: r.productName,
        collectionLabel: r.collectionLabel,
        archivedAt: r.archivedAt ? r.archivedAt.toISOString() : null,
      })),
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Could not load archived listings",
    };
  }
}

/** Soft-archive a storefront listing in Hub only — never Woo DELETE. */
export async function archiveEcommerceListingForPortal(
  listingId: string,
): Promise<{ ok: true; globalSku: string } | { ok: false; error: string }> {
  const session = await getPimSession();
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const db = getDb();
    const [row] = await db
      .select({ id: ecommerce_listings.id, globalSku: ecommerce_listings.global_sku })
      .from(ecommerce_listings)
      .where(and(eq(ecommerce_listings.id, listingId), isNull(ecommerce_listings.archived_at)))
      .limit(1);
    if (!row) return { ok: false, error: "Active listing not found." };
    await db
      .update(ecommerce_listings)
      .set({ archived_at: new Date(), updated_at: new Date() })
      .where(eq(ecommerce_listings.id, listingId));
    await logPimAudit({
      operatorEmail: session.email,
      globalSku: row.globalSku,
      action: "ecommerce_listing_archived",
      field: "ecommerce_listings.archived_at",
      newValue: new Date().toISOString(),
    });
    revalidatePath("/embed/admin/master-catalog");
    return { ok: true, globalSku: row.globalSku };
  } catch (error: unknown) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Could not archive listing",
    };
  }
}

/** Restore a soft-archived listing — Hub-only, no Woo DELETE. */
export async function restoreEcommerceListingForPortal(
  listingId: string,
): Promise<{ ok: true; globalSku: string } | { ok: false; error: string }> {
  const session = await getPimSession();
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const db = getDb();
    const [row] = await db
      .select({ id: ecommerce_listings.id, globalSku: ecommerce_listings.global_sku })
      .from(ecommerce_listings)
      .where(eq(ecommerce_listings.id, listingId))
      .limit(1);
    if (!row) return { ok: false, error: "Listing not found." };
    await db
      .update(ecommerce_listings)
      .set({ archived_at: null, updated_at: new Date() })
      .where(eq(ecommerce_listings.id, listingId));
    await logPimAudit({
      operatorEmail: session.email,
      globalSku: row.globalSku,
      action: "ecommerce_listing_restored",
      field: "ecommerce_listings.archived_at",
      newValue: null,
    });
    revalidatePath("/embed/admin/master-catalog");
    return { ok: true, globalSku: row.globalSku };
  } catch (error: unknown) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Could not restore listing",
    };
  }
}

/** Soft-remove (−) a finish from the active e-commerce roster (SKU retained in Hub). */
export async function disableFinishRowForPortal(
  sku: string,
): Promise<{ ok: true; asset: FinishAssetView } | { ok: false; error: string }> {
  const session = await getPimSession();
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const row = await disableEcommerceFinishAsset(sku);
    if (!row) return { ok: false, error: `Unknown finish SKU ${sku}` };
    await logPimAudit({
      operatorEmail: session.email,
      globalSku: row.sku,
      action: "ecommerce_finish_disabled",
      field: "ecommerce_finish_assets.uploaded_by",
      newValue: row.uploaded_by,
    });
    await syncW3dSwatchesAfterFinishChangeFor(session, row);
    revalidatePath("/embed/admin/master-catalog");
    return { ok: true, asset: toFinishAssetView(row) };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not disable finish" };
  }
}

/** + add finish row — SKU auto-minted and locked. */
export async function addFinishRowForPortal(input: {
  category: FinishAssetCategory;
  displayName: string;
  hexCode?: string | null;
}): Promise<{ ok: true; asset: FinishAssetView; skuLocked: true } | { ok: false; error: string }> {
  const session = await getPimSession();
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const name = input.displayName?.trim();
    if (!name) return { ok: false, error: "Display name is required." };
    const row = await addEcommerceFinishAsset({
      category: input.category,
      displayName: name,
      hexCode: input.hexCode ?? null,
    });
    await logPimAudit({
      operatorEmail: session.email,
      globalSku: row.sku,
      action: "ecommerce_finish_added",
      field: "ecommerce_finish_assets",
      newValue: JSON.stringify({ sku: row.sku, displayName: name, locked: isFinishSkuLocked(row.sku) }),
    });
    await syncW3dSwatchesAfterFinishChangeFor(session, row);
    revalidatePath("/embed/admin/master-catalog");
    return { ok: true, asset: toFinishAssetView(row), skuLocked: true };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not add finish" };
  }
}

/** Edit allowed fields (display name / hex) — SKU stays locked. */
export async function updateFinishDisplayForPortal(
  sku: string,
  input: { displayName?: string; hexCode?: string | null },
  embedToken?: string | null,
): Promise<{ ok: true; asset: FinishAssetView } | { ok: false; error: string }> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    if (!isFinishSkuLocked(sku)) {
      return { ok: false, error: "SKU lock invariant violated." };
    }
    const rosterDef = ecommerceFinishBySku(sku);
    if (
      rosterDef &&
      input.displayName !== undefined &&
      input.displayName.trim() !== rosterDef.displayName
    ) {
      return {
        ok: false,
        error: `Certified roster display name is read-only (${rosterDef.displayName}).`,
      };
    }
    const row = await updateFinishAsset(sku, {
      ...(input.displayName !== undefined
        ? { display_name: rosterDef?.displayName ?? input.displayName }
        : {}),
      ...(input.hexCode !== undefined ? { hex_code: input.hexCode } : {}),
    });
    if (!row) return { ok: false, error: `Unknown finish SKU ${sku}` };
    await logPimAudit({
      operatorEmail: session.email,
      globalSku: row.sku,
      action: "ecommerce_finish_display_updated",
      field: "ecommerce_finish_assets.display_name",
      newValue: row.display_name,
    });
    await syncW3dSwatchesAfterFinishChangeFor(session, row);
    return { ok: true, asset: toFinishAssetView(row) };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not update finish" };
  }
}

export async function reenableFinishRowForPortal(
  sku: string,
): Promise<{ ok: true; asset: FinishAssetView } | { ok: false; error: string }> {
  const session = await getPimSession();
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const row = await enableEcommerceFinishAsset(sku);
    if (!row) return { ok: false, error: `Unknown finish SKU ${sku}` };
    await logPimAudit({
      operatorEmail: session.email,
      globalSku: row.sku,
      action: "ecommerce_finish_reenabled",
      field: "ecommerce_finish_assets.uploaded_by",
    });
    await syncW3dSwatchesAfterFinishChangeFor(session, row);
    revalidatePath("/embed/admin/master-catalog");
    return { ok: true, asset: toFinishAssetView(row) };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not re-enable finish" };
  }
}

export interface FinishCalibrationInput {
  sample_width_in: number | null;
  sample_height_in: number | null;
  pattern_repeat_w_in: number | null;
  pattern_repeat_h_in: number | null;
}

/** Persists physical sample size + pattern repeat (inches). null clears a field. */
export async function saveFinishCalibration(
  sku: string,
  input: FinishCalibrationInput,
  embedToken?: string | null,
): Promise<{ ok: true; asset: FinishAssetView } | { ok: false; error: string }> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const row = await updateFinishAsset(sku, {
      sample_width_in: input.sample_width_in,
      sample_height_in: input.sample_height_in,
      pattern_repeat_w_in: input.pattern_repeat_w_in,
      pattern_repeat_h_in: input.pattern_repeat_h_in,
    });
    if (!row) return { ok: false, error: `Unknown finish SKU ${sku}` };
    await logPimAudit({
      operatorEmail: session.email,
      globalSku: row.sku,
      action: "finish_calibration_saved",
      field: "ecommerce_finish_assets.calibration",
      newValue: JSON.stringify(input),
    });
    await syncW3dSwatchesAfterFinishChangeFor(session, row);
    return { ok: true, asset: toFinishAssetView(row) };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not save calibration" };
  }
}

const MATERIAL_SLOT_KEYS = [
  "frame_metal",
  "frame_finish",
  "cushion_fabric",
  "stone_top",
  "table_top",
  "accent_pillow",
  "accent_accents",
] as const;
type MaterialSlotKey = (typeof MATERIAL_SLOT_KEYS)[number];

export interface Product3dMaterialSlot {
  slot: MaterialSlotKey;
  /** Optional glTF material / mesh name that the viewer maps this slot to. */
  mesh_name: string | null;
}

export interface Product3dSlots {
  listingId: string;
  wooSku: string | null;
  globalSku: string;
  glbUrl: string | null;
  usdzUrl: string | null;
  posterUrl: string | null;
  fileSize: number | null;
  uploadedBy: string | null;
  updatedAt: string | null;
  materialSlots: Product3dMaterialSlot[];
  /** Real crypto sha256 hex from product_assets, or null when pending upload. */
  sha256: string | null;
}

function normalizeMaterialSlots(raw: unknown): Product3dMaterialSlot[] {
  if (!Array.isArray(raw)) return [];
  const out: Product3dMaterialSlot[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const key =
      typeof entry === "string"
        ? entry
        : entry && typeof entry === "object" && typeof (entry as { slot?: unknown }).slot === "string"
          ? (entry as { slot: string }).slot
          : null;
    if (!key || !(MATERIAL_SLOT_KEYS as readonly string[]).includes(key) || seen.has(key)) continue;
    seen.add(key);
    const mesh =
      entry && typeof entry === "object" && typeof (entry as { mesh_name?: unknown }).mesh_name === "string"
        ? (entry as { mesh_name: string }).mesh_name.trim() || null
        : null;
    out.push({ slot: key as MaterialSlotKey, mesh_name: mesh });
  }
  return out;
}

/** Resolves a listing by Woo (storefront) SKU first, then by an unambiguous global SKU. */
async function resolveProduct3dListing(sku: string) {
  const trimmed = sku.trim();
  const byWoo = await resolveListing3dTarget({ woo_sku: trimmed });
  if (byWoo.ok) return byWoo;
  const byGlobal = await resolveListing3dTarget({ sku: trimmed });
  return byGlobal.ok ? byGlobal : byWoo.status === 404 ? byGlobal : byWoo;
}

export async function getProduct3dSlots(
  wooSkuOrGlobalSku: string,
  embedToken?: string | null,
): Promise<{ ok: true; slots: Product3dSlots } | { ok: false; error: string }> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const target = await resolveProduct3dListing(wooSkuOrGlobalSku);
    if (!target.ok) return { ok: false, error: target.reason };
    const l = ecommerce_listings;
    const db = getDb();
    const [row] = await db
      .select({
        glb: l.model_3d_glb_url,
        usdz: l.model_3d_usdz_url,
        poster: l.model_3d_poster_url,
        size: l.model_3d_file_size,
        by: l.model_3d_uploaded_by,
        at: l.model_3d_updated_at,
        slots: l.model_3d_material_slots,
      })
      .from(l)
      .where(eq(l.id, target.id))
      .limit(1);
    if (!row) return { ok: false, error: "Listing not found." };

    // Real sha256 from commit-upload (attributes); never fabricate placeholder hashes.
    const [mapping] = await db
      .select({ attributes: sku_mappings.attributes })
      .from(sku_mappings)
      .where(eq(sku_mappings.global_sku, target.global_sku))
      .limit(1);
    const attrs = (mapping?.attributes as Record<string, unknown> | null) ?? {};
    const glbHash =
      typeof attrs.model_3d_glb_sha256 === "string" ? attrs.model_3d_glb_sha256 : null;
    const usdzHash =
      typeof attrs.model_3d_usdz_sha256 === "string" ? attrs.model_3d_usdz_sha256 : null;
    const sha256 = glbHash || usdzHash || null;

    return {
      ok: true,
      slots: {
        listingId: target.id,
        wooSku: target.woo_sku,
        globalSku: target.global_sku,
        glbUrl: row.glb,
        usdzUrl: row.usdz,
        posterUrl: row.poster,
        fileSize: row.size,
        uploadedBy: actorDisplayName(row.by),
        updatedAt: row.at ? row.at.toISOString() : null,
        materialSlots: normalizeMaterialSlots(row.slots),
        sha256,
      },
    };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not load 3D slots" };
  }
}

export async function saveProduct3dMaterialSlots(
  wooSkuOrGlobalSku: string,
  slots: { slot: string; mesh_name?: string | null }[],
  embedToken?: string | null,
): Promise<{ ok: true; materialSlots: Product3dMaterialSlot[] } | { ok: false; error: string }> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const invalid = slots.find((s) => !(MATERIAL_SLOT_KEYS as readonly string[]).includes(s.slot));
  if (invalid) {
    return { ok: false, error: `Unknown material slot "${invalid.slot}". Allowed: ${MATERIAL_SLOT_KEYS.join(", ")}` };
  }
  try {
    const target = await resolveProduct3dListing(wooSkuOrGlobalSku);
    if (!target.ok) return { ok: false, error: target.reason };
    const normalized = normalizeMaterialSlots(slots);
    const db = getDb();
    const [existingSlotsRow] = await db
      .select({ slots: ecommerce_listings.model_3d_material_slots })
      .from(ecommerce_listings)
      .where(eq(ecommerce_listings.id, target.id))
      .limit(1);
    const preservedSectional = extractPreservedSectionalMetaEntries(
      existingSlotsRow?.slots,
    );
    await db
      .update(ecommerce_listings)
      .set({
        model_3d_material_slots: [...normalized, ...preservedSectional],
        model_3d_updated_at: new Date(),
      })
      .where(eq(ecommerce_listings.id, target.id));
    await logPimAudit({
      operatorEmail: session.email,
      globalSku: target.global_sku,
      action: "model_3d_material_slots_saved",
      field: "ecommerce_listings.model_3d_material_slots",
      newValue: JSON.stringify(normalized),
    });
    revalidatePath("/embed/admin/master-catalog");
    return { ok: true, materialSlots: normalized };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not save material slots" };
  }
}

/**
 * Pushes the listing's parent to WooCommerce through the existing `pushSkuToWoo` path
 * (the 3D/finish meta mapping lives in woo-catalog-sync). Requires a stored .glb.
 */
export async function syncProduct3dToWoo(
  wooSkuOrGlobalSku: string,
): Promise<{ ok: true; globalSku: string; productId?: string | null } | { ok: false; error: string }> {
  const session = await getPimSession();
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (!assertCatalogWriteAllowed().allowed) {
    return { ok: false, error: CATALOG_PRACTICE_MESSAGE };
  }
  const slots = await getProduct3dSlots(wooSkuOrGlobalSku);
  if (!slots.ok) return slots;
  if (!slots.slots.glbUrl) {
    return { ok: false, error: "Upload a .glb before syncing 3D to WooCommerce." };
  }
  const pushed = await pushSkuToWoo(slots.slots.globalSku);
  if (!pushed.ok) return { ok: false, error: pushed.error };
  return {
    ok: true,
    globalSku: slots.slots.globalSku,
    productId: (pushed as { productId?: string | null }).productId ?? null,
  };
}

/* ─── Phase E — order ledger pipeline visibility ─── */

export type OrderLedgerPipelineView = import("@/app/embed/orders/OrderLedgerStatusStrip").OrderLedgerPipelineView;

/**
 * Read-only enrichment: saga + quarantine + ledger modes for Live Orders / Order Desk.
 * Never flips modes; never deletes paid orders.
 */
export async function loadOrderLedgerPipelineStatuses(
  wooOrderIds: string[],
  opts?: {
    embedToken?: string | null;
    embedQuery?: string;
    /** Set only after Route Handler `authorizeEmbedRequest` (or equivalent) already passed. */
    alreadyAuthorized?: boolean;
  },
): Promise<
  | { ok: true; byOrderId: Record<string, OrderLedgerPipelineView> }
  | { ok: false; error: string }
> {
  if (!opts?.alreadyAuthorized) {
    const session = await resolvePortalSession(opts?.embedToken);
    if (!session) return { ok: false, error: "Unauthorized embed session." };
  }
  const ids = [
    ...new Set(
      wooOrderIds
        .map((id) => String(id ?? "").trim())
        .filter((id) => id.length > 0),
    ),
  ].slice(0, 100);
  if (ids.length === 0) return { ok: true, byOrderId: {} };

  try {
    const { ecommerce_order_mirrors, saga_runs, quarantined_orders } = await import(
      "@/server/db/schema"
    );
    const { and, eq, inArray } = await import("drizzle-orm");
    const { WOO_SAGA_TYPE } = await import("@/server/woocommerce/ingress");
    const { canPostToQbo, getLedgerMode } = await import(
      "@/server/pipeline/ledger-mode"
    );
    const { buildOrderLedgerPipelineView } = await import(
      "@/app/embed/orders/OrderLedgerStatusStrip"
    );
    const { loadTestOrderFlagsByWooIds } = await import(
      "@/server/woocommerce/test-order-markers"
    );
    const { loadPennyBalanceByWooIds } = await import(
      "@/server/woocommerce/paid-baseline"
    );
    const { formatPennyBalanceOpsWarning } = await import(
      "@/server/woocommerce/taxjar-passthrough"
    );

    const postingAllowed = canPostToQbo("woo");
    const wooLedgerMode = getLedgerMode("woo");
    const qboLedgerMode = getLedgerMode("qbo");
    const db = getDb();

    const [mirrors, sagas, quarantine, testOrderFlags, pennyByOrder] = await Promise.all([
      db
        .select({
          woo_order_id: ecommerce_order_mirrors.woo_order_id,
          correlation_key: ecommerce_order_mirrors.correlation_key,
          ecommerce_stage: ecommerce_order_mirrors.ecommerce_stage,
          katana_so_id: ecommerce_order_mirrors.katana_so_id,
          katana_mo_ids: ecommerce_order_mirrors.katana_mo_ids,
        })
        .from(ecommerce_order_mirrors)
        .where(inArray(ecommerce_order_mirrors.woo_order_id, ids)),
      db
        .select({
          correlation_key: saga_runs.correlation_key,
          status: saga_runs.status,
          current_step: saga_runs.current_step,
          last_error: saga_runs.last_error,
        })
        .from(saga_runs)
        .where(
          and(
            eq(saga_runs.saga_type, WOO_SAGA_TYPE),
            inArray(saga_runs.correlation_key, ids),
          ),
        ),
      db
        .select({
          id: quarantined_orders.id,
          external_id: quarantined_orders.external_id,
          status: quarantined_orders.status,
        })
        .from(quarantined_orders)
        .where(
          and(
            inArray(quarantined_orders.status, [
              "pending_review",
              "post_payment_edit",
            ]),
            inArray(quarantined_orders.external_id, [
              ...ids,
              ...ids.map((id) => `WOO-${id}`),
            ]),
          ),
        ),
      loadTestOrderFlagsByWooIds(ids).catch(() => new Map()),
      loadPennyBalanceByWooIds(ids).catch(() => new Map()),
    ]);

    const mirrorById = new Map(mirrors.map((m) => [m.woo_order_id, m]));
    const sagaByKey = new Map(sagas.map((s) => [s.correlation_key, s]));
    const quarantineByOrder = new Map<string, { id: number; status: string }>();
    for (const row of quarantine) {
      const raw = row.external_id.replace(/^WOO-/i, "");
      if (!quarantineByOrder.has(raw)) {
        quarantineByOrder.set(raw, { id: row.id, status: row.status });
      }
    }

    const stageLabels: Record<string, string> = {
      order_paid: "Order Paid",
      queued_factory: "Queued Factory",
      in_production: "In Production",
      qc_ready: "QC Ready",
      dispatched: "Dispatched",
      delivered: "Delivered",
    };

    const byOrderId: Record<string, OrderLedgerPipelineView> = {};
    for (const wooOrderId of ids) {
      const mirror = mirrorById.get(wooOrderId);
      const saga = sagaByKey.get(wooOrderId) ?? sagaByKey.get(mirror?.correlation_key ?? "");
      const held = quarantineByOrder.get(wooOrderId) ?? null;
      const moIds = Array.isArray(mirror?.katana_mo_ids)
        ? (mirror!.katana_mo_ids as number[]).filter(
            (n) => typeof n === "number" && Number.isFinite(n),
          )
        : [];
      const testFlag = testOrderFlags.get(wooOrderId);
      const penny = pennyByOrder.get(wooOrderId) ?? null;
      const pennyWarning =
        penny && penny.pennyBalanceOk === false
          ? formatPennyBalanceOpsWarning({
              ok: false,
              expectedTotal: penny.expectedTotal,
              actualTotal: penny.actualTotal,
              delta: penny.delta,
              feeLinesTotal: penny.feeLinesTotal,
            })
          : null;
      byOrderId[wooOrderId] = buildOrderLedgerPipelineView({
        wooOrderId,
        correlationKey: mirror?.correlation_key ?? wooOrderId,
        ecommerceStageLabel: mirror?.ecommerce_stage
          ? (stageLabels[mirror.ecommerce_stage] ?? mirror.ecommerce_stage)
          : null,
        sagaStatus: saga?.status ?? null,
        currentStep: saga?.current_step ?? null,
        lastError: saga?.last_error ?? null,
        quarantineId: held?.id ?? null,
        quarantineStatus: held?.status ?? null,
        katanaSoId: mirror?.katana_so_id ?? null,
        katanaMoIds: moIds,
        canPostToQbo: postingAllowed,
        wooLedgerMode,
        qboLedgerMode,
        embedQuery: opts?.embedQuery,
        isTestOrder: testFlag?.isTestOrder === true,
        testOrderBadge: testFlag?.badgeLabel ?? null,
        pennyBalanceOk: penny ? penny.pennyBalanceOk : null,
        pennyBalanceMessage: pennyWarning?.message ?? null,
      });
    }
    return { ok: true, byOrderId };
  } catch (error: unknown) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : "Could not load order ledger pipeline status",
    };
  }
}

/** Opportunity / contact → optional paid Woo mirror pipeline strip for Order Desk. */
export async function loadOrderDeskLedgerPipelineAction(
  input: {
    opportunityId?: string | null;
    contactId?: string | null;
    embedToken?: string | null;
  },
): Promise<
  | { ok: true; pipeline: OrderLedgerPipelineView | null }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const opportunityId = input.opportunityId?.trim() || null;
  const contactId = input.contactId?.trim() || null;
  if (!opportunityId && !contactId) return { ok: true, pipeline: null };
  try {
    const { ecommerce_order_mirrors } = await import("@/server/db/schema");
    const { desc, eq } = await import("drizzle-orm");
    // Prefer opportunity match; fall back to contact so Order Desk still surfaces a strip.
    const [byOpp] = opportunityId
      ? await getDb()
          .select({ woo_order_id: ecommerce_order_mirrors.woo_order_id })
          .from(ecommerce_order_mirrors)
          .where(eq(ecommerce_order_mirrors.ghl_opportunity_id, opportunityId))
          .orderBy(desc(ecommerce_order_mirrors.updated_at))
          .limit(1)
      : [];
    const [byContact] =
      !byOpp?.woo_order_id && contactId
        ? await getDb()
            .select({ woo_order_id: ecommerce_order_mirrors.woo_order_id })
            .from(ecommerce_order_mirrors)
            .where(eq(ecommerce_order_mirrors.ghl_contact_id, contactId))
            .orderBy(desc(ecommerce_order_mirrors.updated_at))
            .limit(1)
        : [];
    const row = byOpp?.woo_order_id ? byOpp : byContact;
    if (!row?.woo_order_id) return { ok: true, pipeline: null };
    const loaded = await loadOrderLedgerPipelineStatuses([row.woo_order_id], {
      embedToken: input.embedToken,
    });
    if (!loaded.ok) return loaded;
    return { ok: true, pipeline: loaded.byOrderId[row.woo_order_id] ?? null };
  } catch (error: unknown) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : "Could not load Order Desk ledger pipeline",
    };
  }
}

/* ─── System Health / baton-pass (autonomous-katana-baton-pass) ─── */

export type SystemHealthSnapshot = Awaited<
  ReturnType<typeof import("@/server/ops/keepalive").getSystemHealthSnapshot>
>;

export async function getSystemHealthAction(
  embedToken?: string | null,
): Promise<{ ok: true; snapshot: SystemHealthSnapshot } | { ok: false; error: string }> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const { getSystemHealthSnapshot } = await import("@/server/ops/keepalive");
    const snapshot = await getSystemHealthSnapshot();
    return { ok: true, snapshot };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "System health probe failed"),
    };
  }
}

export async function requestKatanaSelfHealAction(): Promise<
  { ok: true; eventIds: string[] } | { ok: false; error: string }
> {
  const session = await getPimSession();
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (isPartnerSession(session)) return { ok: false, error: INTERNAL_OPERATOR_ONLY_ERROR };
  try {
    const { inngest } = await import("@/inngest/client");
    const { KATANA_RECONCILE_EVENT } = await import("@/server/katana/catalog-reconcile");
    const sent = await inngest.send({
      name: KATANA_RECONCILE_EVENT,
      data: {
        requestedBy: session.email,
        source: "master-catalog-system-health",
      },
    });
    await logPimAudit({
      operatorEmail: session.email,
      action: "request_katana_self_heal",
      field: "katana_reconcile",
      newValue: "ops/katana.reconcile.requested",
    });
    return { ok: true, eventIds: sent.ids ?? [] };
  } catch (error: unknown) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Could not enqueue self-heal",
    };
  }
}

export async function replayHeldWooOrderAction(
  quarantineId: number,
  opts?: {
    embedToken?: string | null;
    /** Operator acknowledged pre-flight modal (required for live replay). */
    confirmPreflight?: boolean;
  },
): Promise<
  | { ok: true; message: string; canPostToQbo: boolean; retryModeLabel: string }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(opts?.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (isPartnerSession(session)) return { ok: false, error: INTERNAL_OPERATOR_ONLY_ERROR };
  if (opts?.confirmPreflight !== true) {
    return {
      ok: false,
      error:
        "Confirm the pre-flight summary before replaying a held order. Retries will not create duplicates; paid orders are never deleted.",
    };
  }
  try {
    const { canPostToQbo, getLedgerMode } = await import(
      "@/server/pipeline/ledger-mode"
    );
    const { buildRetryModeLabel } = await import(
      "@/app/embed/orders/OrderLedgerStatusStrip"
    );
    const postingAllowed = canPostToQbo("woo");
    const retryModeLabel = buildRetryModeLabel({
      canPostToQbo: postingAllowed,
      wooLedgerMode: getLedgerMode("woo"),
      qboLedgerMode: getLedgerMode("qbo"),
    });
    const { replayWooQuarantinedOrder } = await import(
      "@/app/admin/quarantine/woo-actions"
    );
    const result = await replayWooQuarantinedOrder(quarantineId);
    if (!result.ok) {
      return { ok: false, error: sanitizeReplayPortalError(result.error) };
    }
    revalidatePath("/embed/admin/master-catalog");
    revalidatePath("/embed/orders");
    const modeSuffix = postingAllowed
      ? " Live QBO posting is enabled."
      : " Dry-run / log mode — QuickBooks will not receive a live post.";
    return {
      ok: true,
      message: `${result.message}${modeSuffix}`,
      canPostToQbo: postingAllowed,
      retryModeLabel,
    };
  } catch (error: unknown) {
    return { ok: false, error: sanitizeReplayPortalError(error) };
  }
}

/** Read-only env badge snapshot for embed chrome / Sync & Health (never flips modes). */
export async function getEnvGuardrailsBadgeAction(
  embedToken?: string | null,
): Promise<
  | {
      ok: true;
      badge: EnvGuardrailsBadgeSnapshot & {
        wooActiveHost: string | null;
        wooTargetEnvironment: WooTargetEnvironment;
      };
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const { hydrateWooConnectionFromDb } = await import(
      "@/server/woocommerce/woo-credentials-store"
    );
    await hydrateWooConnectionFromDb().catch(() => undefined);
  } catch {
    // soft — env snapshot still works
  }
  const snap = buildEnvGuardrailsBadgeSnapshot();
  const conn = resolveWooConnection();
  const wooActiveHost = conn.configured ? conn.host : snap.wooEnvHost;
  return {
    ok: true,
    badge: {
      ...snap,
      wooActiveHost,
      wooTargetEnvironment: classifyWooTargetEnvironment(wooActiveHost),
    },
  };
}

/** Assemble a pre-flight summary without writing any sync / replay rows. */
export async function getMutationPreflightAction(input: {
  kind: MutationPreflightKind;
  affectedCount: number;
  sampleIds?: string[];
  destinations?: string[];
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      summary: MutationPreflightSummary;
      canPostToQbo: boolean;
      retryModeLabel: string | null;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const { hydrateWooConnectionFromDb } = await import(
      "@/server/woocommerce/woo-credentials-store"
    );
    await hydrateWooConnectionFromDb().catch(() => undefined);
  } catch {
    // soft
  }
  const conn = resolveWooConnection();
  const activeHost = conn.configured
    ? conn.host
    : buildEnvGuardrailsBadgeSnapshot().wooEnvHost;
  const { canPostToQbo, getLedgerMode } = await import(
    "@/server/pipeline/ledger-mode"
  );
  const { buildRetryModeLabel } = await import(
    "@/app/embed/orders/OrderLedgerStatusStrip"
  );
  const postingAllowed = canPostToQbo("woo");
  const retryModeLabel =
    input.kind === "order_replay"
      ? buildRetryModeLabel({
          canPostToQbo: postingAllowed,
          wooLedgerMode: getLedgerMode("woo"),
          qboLedgerMode: getLedgerMode("qbo"),
        })
      : null;
  const destinations = [...(input.destinations ?? [])];
  if (input.kind === "order_replay" && retryModeLabel) {
    destinations.push(retryModeLabel);
  }
  return {
    ok: true,
    canPostToQbo: postingAllowed,
    retryModeLabel,
    summary: buildMutationPreflightSummary({
      kind: input.kind,
      affectedCount: input.affectedCount,
      sampleIds: input.sampleIds,
      destinations: destinations.length ? destinations : undefined,
      activeHost,
    }),
  };
}

export type PortalProductDetail = {
  listingId: string;
  /** P0-10: `ecommerce_listings.version` at load; echoed back as `expectedVersion`. */
  listingVersion?: number | null;
  parentSku: string;
  childSkus: string[];
  requestedSku: string;
  factoryName: string;
  storefrontTitle: string;
  description: string;
  aluminumMsrp: string | null;
  aluminumMsrpValue: number | null;
  /** Raw `ecommerce_listings.aluminum_msrp` (no fixture / fallback). Price-locked saves echo this. */
  storedAluminumMsrp: string | null;
  surfaceProfile: SurfaceProfile;
  preserveWpGallery: boolean;
  /** Woo short_description — maps to ecommerce_listings.seo_description. */
  shortDescription: string;
  /** Optional callout under the product title (e.g. Back Height: 31"). */
  subheaderText: string;
  freight: {
    weightLb: string;
    lengthIn: string;
    widthIn: string;
    heightIn: string;
  };
  /** catalog_ship_profiles.stackable — omitted/null treated as stackable by quotes. */
  stackable: boolean;
  media: {
    imageUrl: string | null;
    model3dGlbUrl: string | null;
    model3dPosterUrl?: string | null;
    galleryImageUrls?: string[];
  };
  katanaVariantId?: number | null;
  katanaMatchedSku?: string | null;
  katanaMatchedName?: string | null;
  katanaMatchLocked?: boolean;
  spotCheckNote: string | null;
  miaApproved: boolean;
  productArchetype: ProductArchetype;
  freightAutoDerived: boolean;
  operatorLockedFields: string[];
  configPill: string | null;
  assignedAddons: AssignedAddonEntry[];
  /** Woo size-family membership (sku_mappings.attributes). */
  wooSizeVariationOf: boolean;
  wooSizeParentKey: string | null;
  wooSizeAnchorSku: string | null;
  /** Suggested parent family key from title heuristics. */
  suggestedSizeParentKey: string | null;
  /** Sibling FIN-* SKUs in the same size family (stem + explicit key). */
  sizeFamilySiblingSkus: string[];
  buildDims: {
    overallWidthIn: number | null;
    overallDepthIn: number | null;
    overallHeightIn: number | null;
    netWeightLbs: number | null;
    diameterIn: number | null;
    radiusIn: number | null;
    seatHeightIn: number | null;
    backHeightIn: number | null;
    armHeightIn: number | null;
    tableHeightIn: number | null;
  };
};

/** Resolve simple or grouped parent SKUs (-LS/-RS) for the dark Edit Details drawer. */
export async function getPortalProductDetail(
  rawSku: string,
  listingId?: string | null,
  opts?: { embedToken?: string | null; alreadyAuthorized?: boolean },
): Promise<{ ok: true; detail: PortalProductDetail } | { ok: false; error: string }> {
  if (!opts?.alreadyAuthorized) {
    const session = await getPimSession(opts?.embedToken);
    if (!session) return { ok: false, error: "Unauthorized embed session." };
  }
  const sku = rawSku.trim().toUpperCase();
  if (!sku && !listingId?.trim()) return { ok: false, error: "SKU is required." };

  try {
    const grouped = resolveGroupedSkuCandidates(sku);
    const candidates = [
      ...new Set([grouped.requestedSku, grouped.parentSku, ...grouped.childSkus].filter(Boolean)),
    ];
    const db = getDb();

    const listingSelect = {
      id: ecommerce_listings.id,
      version: ecommerce_listings.version,
      globalSku: ecommerce_listings.global_sku,
      wooSku: ecommerce_listings.woo_sku,
      productName: ecommerce_listings.product_name,
      storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
      operatorLockedFields: ecommerce_listings.operator_locked_fields,
      collectionLabel: ecommerce_listings.collection_label,
      marketingDescription: ecommerce_listings.marketing_description,
      seoDescription: ecommerce_listings.seo_description,
      subheaderText: ecommerce_listings.subheader_text,
      aluminumMsrp: ecommerce_listings.aluminum_msrp,
      steelMsrp: ecommerce_listings.steel_msrp,
      assignedAddons: ecommerce_listings.assigned_addons,
      imageUrl: finished_goods_catalog.image_url,
      model3dGlbUrl: ecommerce_listings.model_3d_glb_url,
      model3dPosterUrl: ecommerce_listings.model_3d_poster_url,
      galleryImageUrls: ecommerce_listings.gallery_image_urls,
      katanaVariantId: sku_mappings.katana_variant_id,
      katanaMatchedSku: sku_mappings.katana_matched_sku,
      katanaMatchedName: sku_mappings.katana_matched_name,
      katanaMatchLocked: sku_mappings.katana_match_locked,
      attributes: sku_mappings.attributes,
      fgcOverallWidthIn: finished_goods_catalog.overall_width_in,
      fgcOverallDepthIn: finished_goods_catalog.overall_depth_in,
      fgcOverallHeightIn: finished_goods_catalog.overall_height_in,
      fgcNetWeightLbs: finished_goods_catalog.net_weight_lbs,
      fgcDiameterIn: finished_goods_catalog.diameter_in,
      fgcRadiusIn: finished_goods_catalog.radius_in,
      fgcSeatHeightIn: finished_goods_catalog.seat_height_in,
      fgcBackHeightIn: finished_goods_catalog.back_height_in,
      fgcArmHeightIn: finished_goods_catalog.arm_height_in,
      fgcTableHeightIn: finished_goods_catalog.table_height_in,
      fgcLength: finished_goods_catalog.length,
      fgcDepth: finished_goods_catalog.depth,
      fgcHeight: finished_goods_catalog.height,
      fgcWeight: finished_goods_catalog.weight,
      fgcSitHeight: finished_goods_catalog.sit_height,
      fgcArmHeight: finished_goods_catalog.arm_height,
    };

    const listingHits = await db
      .select(listingSelect)
      .from(ecommerce_listings)
      .leftJoin(sku_mappings, eq(sku_mappings.global_sku, ecommerce_listings.global_sku))
      .leftJoin(
        finished_goods_catalog,
        eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku),
      )
      .where(
        listingId?.trim()
          ? or(
              eq(ecommerce_listings.id, listingId.trim()),
              inArray(ecommerce_listings.global_sku, candidates),
              inArray(ecommerce_listings.woo_sku, candidates),
            )
          : or(
              inArray(ecommerce_listings.global_sku, candidates),
              inArray(ecommerce_listings.woo_sku, candidates),
            ),
      )
      .limit(12);

    const exactListingHit = listingId?.trim()
      ? listingHits.find((h) => h.id === listingId.trim()) ?? null
      : null;

    const listingPicked = pickGroupedSkuRow(
      listingHits.map((h) => ({ ...h, globalSku: h.globalSku })),
      sku,
    );

    // Only emit -LS/-RS children that actually exist in Hub — never synthetics.
    const realChildren = filterExistingFacingChildren(
      grouped.parentSku,
      listingHits.map((h) => h.globalSku),
    );

    let detailBase = exactListingHit ?? listingPicked.row;
    if (!detailBase) {
      const hub = await getHubProductForDrawer(sku);
      if (!hub) {
        return {
          ok: false,
          error: `Failed to load ${sku} detail: SKU not found (tried parent + -LS/-RS).`,
        };
      }
      const attrs = null;
      const surface = inferSurfaceProfile({
        productName: hub.productName,
        collectionLabel: hub.collectionLabel,
        attributes: attrs,
      });
      const archetype = inferProductArchetype({
        productName: hub.productName,
        globalSku: hub.globalSku,
        collectionLabel: hub.collectionLabel,
      });
      const [ship] = await db
        .select()
        .from(catalog_ship_profiles)
        .where(eq(catalog_ship_profiles.global_sku, hub.globalSku))
        .limit(1);
      const [logRow] = await db
        .select()
        .from(logistics_profiles)
        .where(eq(logistics_profiles.variant_sku, hub.globalSku))
        .limit(1);
      const canonical = resolveCanonicalStorefrontPrice({
        sku: hub.globalSku,
        wooSku: hub.wooSku,
        sowName: hub.productName,
        aluminumMsrp: hub.aluminumMsrpValue,
        fixture: loadMiaAluminumFixture(),
      });
      const freightW = ship?.weight_lb?.toString() ?? logRow?.weight_lb?.toString() ?? hub.hubWeight ?? "";
      const freightL = ship?.length_in?.toString() ?? logRow?.length_in?.toString() ?? hub.hubLength ?? "";
      const freightWi = ship?.width_in?.toString() ?? logRow?.width_in?.toString() ?? hub.hubDepth ?? "";
      const freightH = ship?.height_in?.toString() ?? logRow?.height_in?.toString() ?? hub.hubHeight ?? "";
      return {
        ok: true,
        detail: {
          listingId: hub.id || "",
          parentSku: grouped.parentSku,
          childSkus: realChildren,
          requestedSku: grouped.requestedSku,
          factoryName: hub.productName,
          storefrontTitle: storefrontDisplayTitle(hub.productName),
          description: hub.marketingDescription ?? "",
          shortDescription: "",
          subheaderText: "",
          aluminumMsrp: formatCanonicalStorefrontPrice(canonical.price),
          aluminumMsrpValue: canonical.price,
          storedAluminumMsrp: null,
          surfaceProfile: surface,
          preserveWpGallery: true,
          freight: {
            weightLb: freightW,
            lengthIn: freightL,
            widthIn: freightWi,
            heightIn: freightH,
          },
          stackable: ship?.stackable !== false,
          media: {
            imageUrl: hub.imageUrl,
            model3dGlbUrl: hub.model3dGlbUrl ?? null,
            model3dPosterUrl: hub.model3dPosterUrl ?? null,
            galleryImageUrls: hub.galleryImageUrls ?? [],
          },
          katanaVariantId: hub.katanaVariantId ?? null,
          katanaMatchedSku: hub.katanaMatchedSku ?? null,
          katanaMatchedName: hub.katanaMatchedName ?? null,
          katanaMatchLocked: Boolean(hub.katanaMatchLocked),
          spotCheckNote: spotCheckDrawerNote({
            globalSku: hub.globalSku,
            wooSku: hub.wooSku,
            attributes: null,
          }),
          miaApproved: false,
          productArchetype: archetype,
          freightAutoDerived: ship?.freight_auto_derived === true,
          operatorLockedFields: [],
          configPill: null,
          assignedAddons: [],
          wooSizeVariationOf: false,
          wooSizeParentKey: null,
          wooSizeAnchorSku: null,
          suggestedSizeParentKey: websiteFamilyKeyFor({
            globalSku: hub.globalSku,
            productName: hub.productName,
            storefrontDisplayTitle: null,
          }),
          sizeFamilySiblingSkus: [],
          buildDims: {
            overallWidthIn: null,
            overallDepthIn: null,
            overallHeightIn: null,
            netWeightLbs: null,
            diameterIn: null,
            radiusIn: null,
            seatHeightIn: null,
            backHeightIn: null,
            armHeightIn: null,
            tableHeightIn: null,
          },
        },
      };
    }

    const attrs = (detailBase.attributes as Record<string, unknown> | null) ?? null;
    const sizeMembership = parseWooSizeFamilyMembership(attrs);
    const suggestedSizeParentKey = websiteFamilyKeyFor({
      globalSku: detailBase.globalSku,
      productName: detailBase.productName,
      storefrontDisplayTitle: detailBase.storefrontDisplayTitle,
      attributes: null, // heuristic suggestion only
    });
    const sizeFamilySiblingSkus: string[] = [];
    {
      const stem = deriveFamilyStem(detailBase.globalSku);
      const parentKey =
        sizeMembership.wooSizeParentKey || suggestedSizeParentKey;
      // listingHits is LS/RS-scoped — also load stem / explicit-key siblings for size families.
      const stemHits = await db
        .select({
          globalSku: ecommerce_listings.global_sku,
          attributes: sku_mappings.attributes,
        })
        .from(ecommerce_listings)
        .leftJoin(
          sku_mappings,
          eq(sku_mappings.global_sku, ecommerce_listings.global_sku),
        )
        .where(
          and(
            isNull(ecommerce_listings.archived_at),
            parentKey
              ? or(
                  ilike(ecommerce_listings.global_sku, `${stem}%`),
                  sql`lower(coalesce(${sku_mappings.attributes}->>'woo_size_parent_key', '')) = ${parentKey}`,
                )
              : ilike(ecommerce_listings.global_sku, `${stem}%`),
          ),
        )
        .limit(48);
      for (const h of [...listingHits, ...stemHits]) {
        const s = h.globalSku.trim().toUpperCase();
        if (!s || sizeFamilySiblingSkus.includes(s)) continue;
        if (s.startsWith(stem)) {
          sizeFamilySiblingSkus.push(s);
          continue;
        }
        const hMembership = parseWooSizeFamilyMembership(
          (h.attributes as Record<string, unknown> | null) ?? null,
        );
        if (parentKey && hMembership.wooSizeParentKey === parentKey) {
          sizeFamilySiblingSkus.push(s);
        }
      }
      if (!sizeFamilySiblingSkus.includes(detailBase.globalSku.toUpperCase())) {
        sizeFamilySiblingSkus.unshift(detailBase.globalSku.toUpperCase());
      }
    }
    const surface = inferSurfaceProfile({
      productName: detailBase.productName,
      collectionLabel: detailBase.collectionLabel,
      attributes: attrs,
    });
    const archetype = inferProductArchetype({
      productName: detailBase.productName,
      globalSku: detailBase.globalSku,
      collectionLabel: detailBase.collectionLabel,
    });
    const locked = (detailBase.operatorLockedFields as string[] | null) ?? [];

    const [ship] = await db
      .select()
      .from(catalog_ship_profiles)
      .where(eq(catalog_ship_profiles.global_sku, detailBase.globalSku))
      .limit(1);
    const [logRow] = await db
      .select()
      .from(logistics_profiles)
      .where(eq(logistics_profiles.variant_sku, detailBase.globalSku))
      .limit(1);

    const _num = (v: unknown): number | null => {
      if (v == null || v === "") return null;
      const n = typeof v === "number" ? v : Number(v);
      return Number.isFinite(n) && n > 0 ? n : null;
    };

    const overallWidthIn = _num(detailBase.fgcOverallWidthIn) ?? parseFgcTextDim(detailBase.fgcLength);
    const overallDepthIn = _num(detailBase.fgcOverallDepthIn) ?? parseFgcTextDim(detailBase.fgcDepth);
    const overallHeightIn = _num(detailBase.fgcOverallHeightIn) ?? parseFgcTextDim(detailBase.fgcHeight);
    const netWeightLbs = _num(detailBase.fgcNetWeightLbs) ?? parseFgcTextDim(detailBase.fgcWeight);
    const diameterIn = _num(detailBase.fgcDiameterIn);
    const radiusIn = _num(detailBase.fgcRadiusIn);
    const seatHeightIn = _num(detailBase.fgcSeatHeightIn) ?? parseFgcTextDim(detailBase.fgcSitHeight);
    const backHeightIn = _num(detailBase.fgcBackHeightIn);
    const armHeightIn = _num(detailBase.fgcArmHeightIn) ?? parseFgcTextDim(detailBase.fgcArmHeight);
    const tableHeightIn = _num(detailBase.fgcTableHeightIn);

    const freightW = ship?.weight_lb?.toString() ?? logRow?.weight_lb?.toString()
      ?? (netWeightLbs != null ? String(netWeightLbs) : "");
    const freightL = ship?.length_in?.toString() ?? logRow?.length_in?.toString()
      ?? (overallWidthIn != null ? String(overallWidthIn) : diameterIn != null ? String(diameterIn) : "");
    const freightWi = ship?.width_in?.toString() ?? logRow?.width_in?.toString()
      ?? (overallDepthIn != null ? String(overallDepthIn) : diameterIn != null ? String(diameterIn) : "");
    const freightH = ship?.height_in?.toString() ?? logRow?.height_in?.toString()
      ?? (overallHeightIn != null ? String(overallHeightIn) : "");

    // Prefer listing.storefront_display_title verbatim (scrub notes only).
    const storedDisplayTitle = scrubRecordingNotes(detailBase.storefrontDisplayTitle);
    const sfTitle = storedDisplayTitle && isLikelyOperatorCustomTitle(storedDisplayTitle)
      ? storedDisplayTitle
      : storedDisplayTitle || storefrontDisplayTitle(detailBase.productName);

    const aluNum = parseStorefrontMoney(detailBase.aluminumMsrp);
    const canonical = resolveCanonicalStorefrontPrice({
      sku: detailBase.globalSku,
      wooSku: detailBase.wooSku,
      sowName: detailBase.productName,
      storefrontAluminumOverride: readStorefrontAluminumOverride(attrs),
      aluminumMsrp: aluNum,
      fixture: loadMiaAluminumFixture(),
    });

    const configPill =
      formatDimPill({
        w: overallWidthIn ?? undefined,
        d: overallDepthIn ?? undefined,
        h: overallHeightIn ?? undefined,
        diameter: diameterIn ?? undefined,
        radius: radiusIn ?? undefined,
      }) || null;

    return {
      ok: true,
      detail: {
        listingId: detailBase.id,
        listingVersion: detailBase.version ?? null,
        parentSku: grouped.parentSku,
        childSkus: realChildren,
        requestedSku: grouped.requestedSku,
        factoryName: detailBase.productName,
        storefrontTitle: sfTitle,
        description: detailBase.marketingDescription ?? "",
        shortDescription:
          (detailBase as { seoDescription?: string | null }).seoDescription ?? "",
        subheaderText:
          normalizeOptionalSubheaderText(
            (detailBase as { subheaderText?: string | null }).subheaderText,
          ) ?? "",
        aluminumMsrp: formatCanonicalStorefrontPrice(canonical.price),
        aluminumMsrpValue: canonical.price,
        storedAluminumMsrp: detailBase.aluminumMsrp ?? null,
        surfaceProfile: surface,
        preserveWpGallery:
          attrs?.preserve_wp_gallery === false ? false : true,
        freight: {
          weightLb: freightW,
          lengthIn: freightL,
          widthIn: freightWi,
          heightIn: freightH,
        },
        stackable: ship?.stackable !== false,
        media: {
          imageUrl: detailBase.imageUrl,
          model3dGlbUrl: detailBase.model3dGlbUrl,
          model3dPosterUrl: detailBase.model3dPosterUrl ?? null,
          galleryImageUrls: Array.isArray(detailBase.galleryImageUrls)
            ? detailBase.galleryImageUrls
            : [],
        },
        katanaVariantId: detailBase.katanaVariantId ?? null,
        katanaMatchedSku: detailBase.katanaMatchedSku ?? null,
        katanaMatchedName: detailBase.katanaMatchedName ?? null,
        katanaMatchLocked: Boolean(detailBase.katanaMatchLocked),
        spotCheckNote: spotCheckDrawerNote({
          globalSku: detailBase.globalSku,
          wooSku: detailBase.wooSku,
          attributes: attrs,
        }),
        miaApproved: readMiaApproval(attrs).approved,
        productArchetype: archetype,
        freightAutoDerived: ship?.freight_auto_derived === true,
        operatorLockedFields: locked,
        configPill,
        assignedAddons: Array.isArray(detailBase.assignedAddons) ? detailBase.assignedAddons : [],
        wooSizeVariationOf: sizeMembership.wooSizeVariationOf,
        wooSizeParentKey: sizeMembership.wooSizeParentKey,
        wooSizeAnchorSku: sizeMembership.wooSizeAnchorSku,
        suggestedSizeParentKey,
        sizeFamilySiblingSkus,
        buildDims: {
          overallWidthIn,
          overallDepthIn,
          overallHeightIn,
          netWeightLbs,
          diameterIn,
          radiusIn,
          seatHeightIn,
          backHeightIn,
          armHeightIn,
          tableHeightIn,
        },
      },
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: `Failed to load ${sku} detail: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  }
}

/** P0-10: plain-English compare-and-set conflict for the Edit Details drawer. */
const PRODUCT_SAVE_CONFLICT_ERROR =
  "Someone else saved changes to this product while you were editing, so your changes were not saved. Close this panel, open the product again to load the latest version, then redo your edit.";

/** Thrown inside the save transaction to roll it back on a lost compare-and-set. */
class PortalProductSaveConflict extends Error {}

export async function savePortalProductDetail(input: {
  listingId: string;
  parentSku: string;
  /**
   * P0-10: `ecommerce_listings.version` the drawer loaded. When the live row has
   * moved on, the save is refused with a conflict instead of overwriting it.
   */
  expectedVersion?: number | null;
  storefrontTitle: string;
  description: string;
  shortDescription?: string | null;
  /** Optional; blank clears. Maps to ecommerce_listings.subheader_text. */
  subheaderText?: string | null;
  aluminumMsrp: string | null;
  surfaceProfile: SurfaceProfile;
  preserveWpGallery: boolean;
  freight: {
    weightLb: string;
    lengthIn: string;
    widthIn: string;
    heightIn: string;
  };
  /** When true, weight came from build-dim formula — do not hard-lock freight_weight_lb. */
  freightAutoDerived?: boolean;
  /** When true, operator locked a custom shipping weight against dim-driven updates. */
  weightOperatorLocked?: boolean;
  stackable?: boolean;
  buildDims?: {
    overallWidthIn?: number | null;
    overallDepthIn?: number | null;
    overallHeightIn?: number | null;
    netWeightLbs?: number | null;
    diameterIn?: number | null;
    radiusIn?: number | null;
    seatHeightIn?: number | null;
    backHeightIn?: number | null;
    armHeightIn?: number | null;
    tableHeightIn?: number | null;
  } | null;
  applyFamilyTitle?: boolean;
  assignedAddons?: AssignedAddonEntry[];
  applyFamilyAddons?: boolean;
  /** Mark this FIN-* as a Woo size variation of a base parent family. */
  wooSizeVariationOf?: boolean;
  wooSizeParentKey?: string | null;
  wooSizeAnchorSku?: string | null;
  /** Pasted http(s) model URLs; undefined = untouched, blank/null clears. */
  model3dGlbUrl?: string | null;
  model3dUsdzUrl?: string | null;
  embedToken?: string | null;
}): Promise<{ ok: true; version?: number } | { ok: false; error: string; conflict?: boolean }> {
  // parentSku / listingId are routing keys only — never written onto sku_mappings /
  // ecommerce_listings.global_sku / katana_variant_id.
  const safeInput = input;
  const session = await resolvePortalSession(safeInput.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (
    !canEditCatalogMerchandising({
      email: session.email,
      role: session.ghl_role,
      embedSession: isEmbedPrincipal(session),
      partnerSession: isPartnerSession(session),
    })
  ) {
    return { ok: false, error: "Forbidden: catalog merchandising edit denied." };
  }
  const db = getDb();
  let responseVersion: number | undefined;
  try {
    if (safeInput.listingId) {
      const [row] = await db
        .select({
          id: ecommerce_listings.id,
          globalSku: ecommerce_listings.global_sku,
          wooSku: ecommerce_listings.woo_sku,
          productName: ecommerce_listings.product_name,
          storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
          collectionLabel: ecommerce_listings.collection_label,
          aluminumMsrp: ecommerce_listings.aluminum_msrp,
          marketingDescription: ecommerce_listings.marketing_description,
          constructionDetails: ecommerce_listings.construction_details,
          subheaderText: ecommerce_listings.subheader_text,
          seoTitle: ecommerce_listings.seo_title,
          seoDescription: ecommerce_listings.seo_description,
          slug: ecommerce_listings.slug,
          galleryImageUrls: ecommerce_listings.gallery_image_urls,
          model3dGlbUrl: ecommerce_listings.model_3d_glb_url,
          model3dUsdzUrl: ecommerce_listings.model_3d_usdz_url,
          model3dPosterUrl: ecommerce_listings.model_3d_poster_url,
          productVideoUrl: ecommerce_listings.product_video_url,
          assignedAddons: ecommerce_listings.assigned_addons,
          version: ecommerce_listings.version,
          operatorLockedFields: ecommerce_listings.operator_locked_fields,
          attributes: sku_mappings.attributes,
          skuVersion: sku_mappings.version,
        })
        .from(ecommerce_listings)
        .leftJoin(sku_mappings, eq(sku_mappings.global_sku, ecommerce_listings.global_sku))
        .where(eq(ecommerce_listings.id, safeInput.listingId))
        .limit(1);
      if (!row) return { ok: false, error: "Listing not found." };

      const beforeListingsById = new Map<string, Record<string, unknown>>([
        [
          row.id,
          {
            id: row.id,
            global_sku: row.globalSku,
            product_name: row.productName,
            storefront_display_title: row.storefrontDisplayTitle ?? null,
            aluminum_msrp: row.aluminumMsrp ?? null,
            marketing_description: row.marketingDescription ?? null,
            construction_details: row.constructionDetails ?? null,
            subheader_text: row.subheaderText ?? null,
            seo_title: row.seoTitle ?? null,
            seo_description: row.seoDescription ?? null,
            slug: row.slug ?? null,
            gallery_image_urls: Array.isArray(row.galleryImageUrls)
              ? row.galleryImageUrls
              : [],
            model_3d_glb_url: row.model3dGlbUrl ?? null,
            model_3d_usdz_url: row.model3dUsdzUrl ?? null,
            model_3d_poster_url: row.model3dPosterUrl ?? null,
            product_video_url: row.productVideoUrl ?? null,
            assigned_addons: Array.isArray(row.assignedAddons) ? row.assignedAddons : [],
            operator_locked_fields: Array.isArray(row.operatorLockedFields)
              ? row.operatorLockedFields
              : [],
          },
        ],
      ]);

      // aluminum_msrp is only written when the price actually changes, so copy-only
      // saves never reformat a stored "4015" into "4015.00".
      const { changed: aluminumMsrpChanged, next: nextAluStr } = aluminumMsrpSubmission(
        row.aluminumMsrp,
        safeInput.aluminumMsrp,
      );
      let writeAluminumMsrp = false;
      if (aluminumMsrpChanged) {
        try {
          await requireAdminPriceEditAccess(safeInput.embedToken);
          writeAluminumMsrp = true;
        } catch (err) {
          // Older drawers seeded the disabled field with the canonical storefront
          // price (Mia fixture / override) instead of the stored column. Echoing
          // that displayed value back is not a price edit: skip the write.
          const canonicalDisplayed = resolveCanonicalStorefrontPrice({
            sku: row.globalSku,
            wooSku: row.wooSku,
            sowName: row.productName,
            storefrontAluminumOverride: readStorefrontAluminumOverride(
              (row.attributes as Record<string, unknown> | null) ?? null,
            ),
            aluminumMsrp: parseStorefrontMoney(row.aluminumMsrp),
            fixture: loadMiaAluminumFixture(),
          }).price;
          if (hasPriceValueChanged(canonicalDisplayed, nextAluStr)) {
            return {
              ok: false,
              error:
                err instanceof AdminPriceGuardError
                  ? err.message
                  : "Forbidden: Only Hub Admin / SuperAdmin may edit product pricing.",
            };
          }
        }
      }

      // R3 P1-3: Lock assignedAddons[].priceOverride mutations on primary AND every target
      // family sibling (when applyFamilyAddons is true) BEFORE any database write executes.
      if (safeInput.assignedAddons !== undefined) {
        const beforePrimaryAddons = normalizeAssignedAddonEntries(
          Array.isArray(row.assignedAddons)
            ? (row.assignedAddons as AssignedAddonEntry[])
            : [],
        );
        const nextNormalizedAddons = normalizeAssignedAddonEntries(
          safeInput.assignedAddons,
        );
        let anyAddonPriceOverrideMutation = hasAddonPriceOverrideMutation(
          beforePrimaryAddons,
          nextNormalizedAddons,
        );
        if (!anyAddonPriceOverrideMutation && safeInput.applyFamilyAddons) {
          const targetFamilyKey = websiteFamilyKeyFor({
            globalSku: row.globalSku,
            productName: row.productName,
            storefrontDisplayTitle: null,
            attributes: (row.attributes as Record<string, unknown> | null) ?? null,
          });
          const siblingAddonRows = await db
            .select({
              id: ecommerce_listings.id,
              globalSku: ecommerce_listings.global_sku,
              productName: ecommerce_listings.product_name,
              assignedAddons: ecommerce_listings.assigned_addons,
              attributes: sku_mappings.attributes,
            })
            .from(ecommerce_listings)
            .leftJoin(
              sku_mappings,
              eq(sku_mappings.global_sku, ecommerce_listings.global_sku),
            )
            .where(
              and(
                isNull(ecommerce_listings.archived_at),
                sql`${ecommerce_listings.id} != ${safeInput.listingId}`,
              ),
            );
          for (const sib of siblingAddonRows) {
            const sibKey = websiteFamilyKeyFor({
              globalSku: sib.globalSku,
              productName: sib.productName,
              storefrontDisplayTitle: null,
              attributes: (sib.attributes as Record<string, unknown> | null) ?? null,
            });
            if (sibKey !== targetFamilyKey) continue;
            const sibBeforeAddons = normalizeAssignedAddonEntries(
              Array.isArray(sib.assignedAddons)
                ? (sib.assignedAddons as AssignedAddonEntry[])
                : [],
            );
            // Phase 5.1: evaluate against the sibling's OWN merged-after state
            // (its existing overrides carried forward), never the primary's raw list.
            const sibMergedAfter = mergeFamilyAddonsForSibling({
              primaryBefore: beforePrimaryAddons,
              primaryAfter: nextNormalizedAddons,
              siblingBefore: sibBeforeAddons,
            });
            if (hasAddonPriceOverrideMutation(sibBeforeAddons, sibMergedAfter)) {
              anyAddonPriceOverrideMutation = true;
              break;
            }
          }
        }
        if (anyAddonPriceOverrideMutation) {
          try {
            await requireAdminPriceEditAccess(safeInput.embedToken);
          } catch (err) {
            return {
              ok: false,
              error:
                err instanceof AdminPriceGuardError
                  ? err.message
                  : "Forbidden: Only Hub Admin / SuperAdmin may edit add-on price overrides.",
            };
          }
        }
      }

      const freightDimsProvided = Boolean(
        safeInput.freight.lengthIn ||
          safeInput.freight.widthIn ||
          safeInput.freight.heightIn ||
          safeInput.stackable !== undefined,
      );
      const freightWeightProvided = Boolean(safeInput.freight.weightLb);
      const weightOperatorLocked =
        safeInput.weightOperatorLocked === true ||
        (freightWeightProvided && safeInput.freightAutoDerived !== true);

      // Write storefront_display_title (never overwrite product_name with display title).
      // Lock copy + freight so harvest / Katana hydrate cannot clobber Mia's edits.
      // Auto-derived weight stays unlocked so later dim updates can refresh it.
      const existingLocked = (row.operatorLockedFields as string[] | null) ?? [];
      const newLocked = mergeLocked(
        existingLocked,
        portalMerchandisingLockKeys({
          title: true,
          description: true,
          shortDescription: safeInput.shortDescription !== undefined,
          subheaderText: safeInput.subheaderText !== undefined,
          freightWeight: weightOperatorLocked,
          freightDims: freightDimsProvided || freightWeightProvided,
        }),
      );
      // Snap back: unlock weight when Mia explicitly recalculated from dimensions.
      const lockedAfterUnlock =
        safeInput.freightAutoDerived === true && !weightOperatorLocked
          ? newLocked.filter((k) => k !== "freight_weight_lb")
          : newLocked;

      const listingSet: Record<string, unknown> = {
        storefront_display_title: safeInput.storefrontTitle.trim() || null,
        operator_locked_fields: lockedAfterUnlock,
        marketing_description: safeInput.description,
        ...(writeAluminumMsrp ? { aluminum_msrp: nextAluStr } : {}),
        updated_at: new Date(),
      };
      if (safeInput.shortDescription !== undefined) {
        listingSet.seo_description =
          (safeInput.shortDescription ?? "").trim() || null;
      }
      if (safeInput.subheaderText !== undefined) {
        listingSet.subheader_text = normalizeOptionalSubheaderText(
          safeInput.subheaderText,
        );
      }
      if (safeInput.assignedAddons !== undefined) {
        listingSet.assigned_addons = normalizeAssignedAddonEntries(safeInput.assignedAddons);
      }
      if (safeInput.model3dGlbUrl !== undefined || safeInput.model3dUsdzUrl !== undefined) {
        const { normalizeModel3dUrl } = await import("@/server/ecommerce/two-tab-portal");
        const modelUrlFields = [
          ["model_3d_glb_url", safeInput.model3dGlbUrl, "glb", row.model3dGlbUrl],
          ["model_3d_usdz_url", safeInput.model3dUsdzUrl, "usdz", row.model3dUsdzUrl],
        ] as const;
        let modelUrlChanged = false;
        for (const [column, raw, kind, current] of modelUrlFields) {
          if (raw === undefined) continue;
          const normalized = normalizeModel3dUrl(raw, kind);
          if (!normalized.ok) return { ok: false, error: normalized.error };
          if (normalized.value === (current ?? null)) continue;
          listingSet[column] = normalized.value;
          modelUrlChanged = true;
        }
        if (modelUrlChanged) {
          listingSet.model_3d_updated_at = new Date();
          listingSet.model_3d_uploaded_by = session.email;
        }
      }

      // Infer archetype for table_top slot filtering on material slots.
      const archetype = inferProductArchetype({
        productName: safeInput.storefrontTitle || row.productName,
        globalSku: row.globalSku,
      });
      if (!allowsTableTopSlot(archetype)) {
        listingSet.product_archetype = archetype;
      }

      // Woo size-family intent (pure). Applied inside the transaction on top of the
      // freshly merged attributes, never on the stale pre-save copy.
      const sizeMembershipIntent =
        safeInput.wooSizeVariationOf !== undefined
          ? (() => {
              const heuristicKey = websiteFamilyKeyFor({
                globalSku: row.globalSku,
                productName: row.productName,
                storefrontDisplayTitle: safeInput.storefrontTitle.trim() || null,
                attributes: null,
              });
              return {
                wooSizeVariationOf: Boolean(safeInput.wooSizeVariationOf),
                wooSizeParentKey: safeInput.wooSizeVariationOf
                  ? (safeInput.wooSizeParentKey?.trim() || heuristicKey || null)
                  : null,
                wooSizeAnchorSku: safeInput.wooSizeVariationOf
                  ? (safeInput.wooSizeAnchorSku?.trim().toUpperCase() || null)
                  : null,
              };
            })()
          : null;
      const nextAluNum = nextAluStr != null ? Number(nextAluStr) : null;
      const expectedListingVersion =
        typeof safeInput.expectedVersion === "number" && Number.isFinite(safeInput.expectedVersion)
          ? safeInput.expectedVersion
          : row.version;
      let savedListingVersion = row.version + 1;
      // `as` keeps the declared union: it is assigned inside the transaction callback.
      let sizeFamilyChange = null as {
        beforeMembership: ReturnType<typeof parseWooSizeFamilyMembership>;
        afterMembership: ReturnType<typeof parseWooSizeFamilyMembership>;
        beforeAttrs: Record<string, unknown>;
        afterAttrs: Record<string, unknown>;
      } | null;

      // ── P0-10: one transaction for the listing + sku_mappings core write. ──
      // A per-listing advisory lock serialises drawer saves; compare-and-set on
      // `version` refuses a save whose drawer loaded an older row. Attributes are
      // merged onto the row read under the lock so a price override, surface
      // profile and size-family edit land together and concurrent keys survive.
      // Only `tx` is used inside (no nested getDb) so a small pool cannot deadlock.
      let saveOutcome: "saved" | "conflict";
      try {
        saveOutcome = await db.transaction(async (tx) => {
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${`portal-product-save:${row.id}`}, 0))`,
          );
          const [fresh] = await tx
            .select({
              version: ecommerce_listings.version,
              attributes: sku_mappings.attributes,
              skuVersion: sku_mappings.version,
            })
            .from(ecommerce_listings)
            .leftJoin(sku_mappings, eq(sku_mappings.global_sku, ecommerce_listings.global_sku))
            .where(eq(ecommerce_listings.id, safeInput.listingId))
            .limit(1);
          if (!fresh || fresh.version !== expectedListingVersion) return "conflict" as const;

          const listingWrite = await tx
            .update(ecommerce_listings)
            .set({ ...listingSet, version: fresh.version + 1 })
            .where(
              and(
                eq(ecommerce_listings.id, safeInput.listingId),
                eq(ecommerce_listings.version, fresh.version),
              ),
            )
            .returning({ id: ecommerce_listings.id });
          if (listingWrite.length === 0) return "conflict" as const;
          savedListingVersion = fresh.version + 1;

          const freshAttrs = (fresh.attributes as Record<string, unknown> | null) ?? {};
          let nextAttrs: Record<string, unknown> = {
            ...freshAttrs,
            surface_profile: safeInput.surfaceProfile,
            preserve_wp_gallery: safeInput.preserveWpGallery,
          };
          if (writeAluminumMsrp && nextAluNum != null && nextAluNum > 0) {
            nextAttrs.storefront_aluminum_override = nextAluNum;
          }
          let sizeFamilyChanged = false;
          if (sizeMembershipIntent) {
            const beforeMembership = parseWooSizeFamilyMembership(freshAttrs);
            nextAttrs = applyWooSizeFamilyMembership(nextAttrs, sizeMembershipIntent);
            sizeFamilyChanged =
              beforeMembership.wooSizeVariationOf !== sizeMembershipIntent.wooSizeVariationOf ||
              beforeMembership.wooSizeParentKey !== (sizeMembershipIntent.wooSizeParentKey ?? null) ||
              beforeMembership.wooSizeAnchorSku !== (sizeMembershipIntent.wooSizeAnchorSku ?? null);
            if (sizeFamilyChanged) {
              const membershipKeys: string[] = [
                WOO_SIZE_VARIATION_OF_KEY,
                WOO_SIZE_PARENT_KEY,
                WOO_SIZE_ANCHOR_SKU_KEY,
              ];
              const pick = (attrs: Record<string, unknown>) =>
                Object.fromEntries(
                  Object.entries(attrs).filter(([k]) => membershipKeys.includes(k)),
                );
              sizeFamilyChange = {
                beforeMembership,
                afterMembership: parseWooSizeFamilyMembership(nextAttrs),
                beforeAttrs: pick(freshAttrs),
                afterAttrs: pick(nextAttrs),
              };
            }
          }

          if (fresh.skuVersion != null) {
            // Never rewrite katana_variant_id / matched SKU from merchandising saves.
            const skuWrite = await tx
              .update(sku_mappings)
              .set({
                attributes: nextAttrs,
                ...(sizeFamilyChanged ? { sync_to_woo: true } : {}),
                updated_at: new Date(),
                updated_by: session.email,
                version: fresh.skuVersion + 1,
              })
              .where(
                and(
                  eq(sku_mappings.global_sku, row.globalSku),
                  eq(sku_mappings.version, fresh.skuVersion),
                ),
              )
              .returning({ globalSku: sku_mappings.global_sku });
            // A writer that skips the advisory lock slipped in: roll back the listing too.
            if (skuWrite.length === 0) throw new PortalProductSaveConflict();
          }
          return "saved" as const;
        });
      } catch (error: unknown) {
        if (!(error instanceof PortalProductSaveConflict)) throw error;
        saveOutcome = "conflict";
      }
      if (saveOutcome === "conflict") {
        return { ok: false, error: PRODUCT_SAVE_CONFLICT_ERROR, conflict: true };
      }

      // NEW P1-4: Propagate shared family-level merchandising fields to unlocked multi-size siblings
      // (NEVER touches size-specific aluminum_msrp, slug, variation_size, or dimensions).
      const sharedFamilyPatch: Record<string, unknown> = {
        marketing_description: safeInput.description,
      };
      if (safeInput.shortDescription !== undefined) {
        sharedFamilyPatch.seo_description =
          (safeInput.shortDescription ?? "").trim() || null;
      }
      if (safeInput.subheaderText !== undefined) {
        sharedFamilyPatch.subheader_text = normalizeOptionalSubheaderText(
          safeInput.subheaderText,
        );
      }
      const { propagateSharedFamilyFieldsToSiblings } = await import(
        "@/server/ecommerce/woo-row-discrepancy"
      );
      const siblingPropagation = await propagateSharedFamilyFieldsToSiblings({
        sourceListingId: safeInput.listingId,
        sourceGlobalSku: row.globalSku,
        sourceProductName: row.productName,
        sourceStorefrontDisplayTitle: safeInput.storefrontTitle.trim() || null,
        sourceCollectionLabel: row.collectionLabel,
        sourceAttributes: (row.attributes as Record<string, unknown> | null) ?? null,
        sharedFields: sharedFamilyPatch,
      });
      // R3 P1-2: Capture exact pre-mutation snapshots for every sibling mutated by copy propagation.
      for (const mutated of siblingPropagation.mutatedSiblings) {
        if (!beforeListingsById.has(mutated.id)) {
          beforeListingsById.set(mutated.id, mutated.beforeListing);
        }
      }

      // ── Freight: only set fields that are provided (non-null); never null out existing. ──
      const freightSet: Record<string, unknown> = {};
      let hasFreightField = false;
      let freightManuallySet = false;
      if (safeInput.freight.weightLb) {
        freightSet.weight_lb = safeInput.freight.weightLb;
        hasFreightField = true;
        freightManuallySet = true;
      }
      if (safeInput.freight.lengthIn) {
        freightSet.length_in = safeInput.freight.lengthIn;
        hasFreightField = true;
        freightManuallySet = true;
      }
      if (safeInput.freight.widthIn) {
        freightSet.width_in = safeInput.freight.widthIn;
        hasFreightField = true;
        freightManuallySet = true;
      }
      if (safeInput.freight.heightIn) {
        freightSet.height_in = safeInput.freight.heightIn;
        hasFreightField = true;
        freightManuallySet = true;
      }
      if (safeInput.stackable !== undefined) {
        freightSet.stackable = Boolean(safeInput.stackable);
        hasFreightField = true;
        freightManuallySet = true;
      }
      // Manual portal freight edits clear auto-derived so they permanently override heuristics.
      // Explicit auto-derive from the drawer keeps freight_auto_derived=true.
      if (safeInput.freightAutoDerived === true) {
        freightSet.freight_auto_derived = true;
      } else if (freightManuallySet) {
        freightSet.freight_auto_derived = false;
      }

      // Auto-derive freight from build dims when freight empty OR weight unlocked + dims present.
      const bd = safeInput.buildDims;
      if (bd) {
        const hasAnyBuild = [bd.overallWidthIn, bd.overallDepthIn, bd.overallHeightIn, bd.diameterIn, bd.netWeightLbs]
          .some((v) => v != null && Number.isFinite(v) && Number(v) > 0);
        if (hasAnyBuild && (!hasFreightField || safeInput.freightAutoDerived === true)) {
          const derived = recalculateFreightFromBuildDimensions({
            overallWidthIn: bd.overallWidthIn,
            overallDepthIn: bd.overallDepthIn,
            overallHeightIn: bd.overallHeightIn,
            diameterIn: bd.diameterIn,
            netWeightLbs: bd.netWeightLbs,
            weightLocked: weightOperatorLocked,
            currentWeightLb: safeInput.freight.weightLb,
            forceRecalculateWeight:
              safeInput.freightAutoDerived === true && !weightOperatorLocked,
          });
          if (derived) {
            if (!safeInput.freight.lengthIn) {
              freightSet.length_in = String(derived.lengthIn);
            }
            if (!safeInput.freight.widthIn) {
              freightSet.width_in = String(derived.widthIn);
            }
            if (!safeInput.freight.heightIn) {
              freightSet.height_in = String(derived.heightIn);
            }
            if (!weightOperatorLocked || safeInput.freightAutoDerived === true) {
              freightSet.weight_lb = String(derived.weightLb);
              freightSet.freight_auto_derived = true;
            }
            hasFreightField = true;
          }
        }
      }

      if (hasFreightField) {
        await db
          .insert(catalog_ship_profiles)
          .values({
            global_sku: row.globalSku,
            ...freightSet,
          } as typeof catalog_ship_profiles.$inferInsert)
          .onConflictDoUpdate({
            target: catalog_ship_profiles.global_sku,
            set: freightSet,
          });
        // Keep logistics_profiles synchronized with catalog_ship_profiles.
        // katana_variant_id is NOT NULL + unique — never insert without it (raw SQL toast root cause).
        const logSet: Record<string, unknown> = { updated_at: new Date() };
        if (freightSet.weight_lb !== undefined) logSet.weight_lb = freightSet.weight_lb;
        if (freightSet.length_in !== undefined) logSet.length_in = freightSet.length_in;
        if (freightSet.width_in !== undefined) logSet.width_in = freightSet.width_in;
        if (freightSet.height_in !== undefined) logSet.height_in = freightSet.height_in;

        const [skuMap] = await db
          .select({ katanaVariantId: sku_mappings.katana_variant_id })
          .from(sku_mappings)
          .where(eq(sku_mappings.global_sku, row.globalSku))
          .limit(1);
        const katanaVariantId =
          skuMap?.katanaVariantId != null && Number.isFinite(Number(skuMap.katanaVariantId))
            ? Number(skuMap.katanaVariantId)
            : null;

        if (katanaVariantId != null) {
          await db
            .insert(logistics_profiles)
            .values({
              katana_variant_id: katanaVariantId,
              variant_sku: row.globalSku,
              ...(logSet as Record<string, unknown>),
            } as typeof logistics_profiles.$inferInsert)
            .onConflictDoUpdate({
              target: logistics_profiles.katana_variant_id,
              set: {
                ...logSet,
                variant_sku: row.globalSku,
              },
            });
        } else {
          // No Katana variant yet — update an existing profile by Hub SKU only; never insert.
          await db
            .update(logistics_profiles)
            .set(logSet)
            .where(eq(logistics_profiles.variant_sku, row.globalSku));
        }
      }

      // ── Build dims: write numeric FGC columns AND mirror to legacy text. ──
      if (bd) {
        const fgcNum: Record<string, unknown> = {};
        if (bd.overallWidthIn != null) fgcNum.overall_width_in = bd.overallWidthIn;
        if (bd.overallDepthIn != null) fgcNum.overall_depth_in = bd.overallDepthIn;
        if (bd.overallHeightIn != null) fgcNum.overall_height_in = bd.overallHeightIn;
        if (bd.netWeightLbs != null) fgcNum.net_weight_lbs = bd.netWeightLbs;
        if (bd.diameterIn != null) fgcNum.diameter_in = bd.diameterIn;
        if (bd.radiusIn != null) fgcNum.radius_in = bd.radiusIn;
        if (bd.seatHeightIn != null) fgcNum.seat_height_in = bd.seatHeightIn;
        if (bd.backHeightIn != null) fgcNum.back_height_in = bd.backHeightIn;
        if (bd.armHeightIn != null) fgcNum.arm_height_in = bd.armHeightIn;
        if (bd.tableHeightIn != null) fgcNum.table_height_in = bd.tableHeightIn;

        const legacy = mirrorBuildDimsToFgcText(bd);
        const [fgcRow] = await db
          .select({ locked: finished_goods_catalog.operator_locked_fields })
          .from(finished_goods_catalog)
          .where(eq(finished_goods_catalog.global_sku, row.globalSku))
          .limit(1);
        const fgcLocked = mergeLocked(
          (fgcRow?.locked as string[] | null) ?? [],
          portalBuildDimLockKeys({
            netWeight: bd.netWeightLbs != null,
            overallDims:
              bd.overallWidthIn != null ||
              bd.overallDepthIn != null ||
              bd.overallHeightIn != null ||
              bd.diameterIn != null,
          }),
        );
        const merged = {
          ...fgcNum,
          ...legacy,
          operator_locked_fields: fgcLocked,
          updated_at: new Date(),
        };
        if (Object.keys(fgcNum).length > 0 || Object.keys(legacy).length > 0) {
          await db
            .update(finished_goods_catalog)
            .set(merged)
            .where(eq(finished_goods_catalog.global_sku, row.globalSku));

          // Dimension edit without matching new CAD → mark linked BOM stale.
          try {
            const { flagStaleBomForDimensionChange } = await import(
              "@/server/ecommerce/cad-stale-bom"
            );
            const { resolvePortalActorLabel } = await import(
              "@/server/ecommerce/portal-audit-log"
            );
            await flagStaleBomForDimensionChange({
              canonicalSku: row.globalSku,
              dimensionsChanged: true,
              matchingNewCadGeometryDigest: null,
              actor: {
                email: session.email,
                label: resolvePortalActorLabel(session.email, session.name),
              },
            });
          } catch (error: unknown) {
            // Stale-BOM bookkeeping must never block product save.
            console.error(
              "[cad-stale-bom] flag after dimension edit failed (non-blocking)",
              {
                canonicalSku: row.globalSku,
                reason: "dimensions_changed_without_cad",
                error:
                  error instanceof Error
                    ? {
                        name: error.name,
                        message: error.message,
                        stack: error.stack,
                      }
                    : { message: String(error) },
              },
            );
          }
        }
      }

      // ── Apply clean family title to all Website Family siblings (plus Add-Ons; size + facing). ──
      const shouldSyncFamilyTitle = Boolean(
        safeInput.applyFamilyTitle && safeInput.storefrontTitle.trim(),
      );
      const shouldSyncFamilyAddons = Boolean(
        safeInput.applyFamilyAddons && safeInput.assignedAddons !== undefined,
      );
      if (shouldSyncFamilyTitle || shouldSyncFamilyAddons) {
        const targetFamilyKey = websiteFamilyKeyFor({
          globalSku: row.globalSku,
          productName: row.productName,
          storefrontDisplayTitle: null,
          attributes: (row.attributes as Record<string, unknown> | null) ?? null,
        });
        const candidates = await db
          .select({
            id: ecommerce_listings.id,
            globalSku: ecommerce_listings.global_sku,
            productName: ecommerce_listings.product_name,
            storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
            aluminumMsrp: ecommerce_listings.aluminum_msrp,
            marketingDescription: ecommerce_listings.marketing_description,
            constructionDetails: ecommerce_listings.construction_details,
            subheaderText: ecommerce_listings.subheader_text,
            seoTitle: ecommerce_listings.seo_title,
            seoDescription: ecommerce_listings.seo_description,
            slug: ecommerce_listings.slug,
            galleryImageUrls: ecommerce_listings.gallery_image_urls,
            model3dGlbUrl: ecommerce_listings.model_3d_glb_url,
            model3dUsdzUrl: ecommerce_listings.model_3d_usdz_url,
            model3dPosterUrl: ecommerce_listings.model_3d_poster_url,
            productVideoUrl: ecommerce_listings.product_video_url,
            assignedAddons: ecommerce_listings.assigned_addons,
            operatorLockedFields: ecommerce_listings.operator_locked_fields,
            attributes: sku_mappings.attributes,
          })
          .from(ecommerce_listings)
          .leftJoin(
            sku_mappings,
            eq(sku_mappings.global_sku, ecommerce_listings.global_sku),
          )
          .where(
            and(
              isNull(ecommerce_listings.archived_at),
              sql`${ecommerce_listings.id} != ${safeInput.listingId}`,
            ),
          );
        for (const sib of candidates) {
          const sibKey = websiteFamilyKeyFor({
            globalSku: sib.globalSku,
            productName: sib.productName,
            storefrontDisplayTitle: null,
            attributes: (sib.attributes as Record<string, unknown> | null) ?? null,
          });
          if (sibKey !== targetFamilyKey) continue;
          if (!beforeListingsById.has(sib.id)) {
            beforeListingsById.set(sib.id, {
              id: sib.id,
              global_sku: sib.globalSku,
              product_name: sib.productName,
              storefront_display_title: sib.storefrontDisplayTitle ?? null,
              aluminum_msrp: sib.aluminumMsrp ?? null,
              marketing_description: sib.marketingDescription ?? null,
              construction_details: sib.constructionDetails ?? null,
              subheader_text: sib.subheaderText ?? null,
              seo_title: sib.seoTitle ?? null,
              seo_description: sib.seoDescription ?? null,
              slug: sib.slug ?? null,
              gallery_image_urls: Array.isArray(sib.galleryImageUrls)
                ? sib.galleryImageUrls
                : [],
              model_3d_glb_url: sib.model3dGlbUrl ?? null,
              model_3d_usdz_url: sib.model3dUsdzUrl ?? null,
              model_3d_poster_url: sib.model3dPosterUrl ?? null,
              product_video_url: sib.productVideoUrl ?? null,
              assigned_addons: Array.isArray(sib.assignedAddons) ? sib.assignedAddons : [],
              operator_locked_fields: Array.isArray(sib.operatorLockedFields)
                ? sib.operatorLockedFields
                : [],
            });
          }
          const sibPatch: Record<string, unknown> = { updated_at: new Date() };
          if (shouldSyncFamilyTitle) {
            sibPatch.storefront_display_title = safeInput.storefrontTitle.trim();
            sibPatch.operator_locked_fields = mergeLocked(
              Array.isArray(sib.operatorLockedFields) ? sib.operatorLockedFields : [],
              portalMerchandisingLockKeys({ title: true }),
            );
          }
          if (shouldSyncFamilyAddons) {
            // Phase 5.1: carry each sibling's own priceOverride forward for SKUs whose
            // primary override this save did not change (matches the pre-write guard).
            sibPatch.assigned_addons = mergeFamilyAddonsForSibling({
              primaryBefore: Array.isArray(row.assignedAddons)
                ? (row.assignedAddons as AssignedAddonEntry[])
                : [],
              primaryAfter: safeInput.assignedAddons ?? [],
              siblingBefore: Array.isArray(sib.assignedAddons)
                ? (sib.assignedAddons as AssignedAddonEntry[])
                : [],
            });
          }
          await db
            .update(ecommerce_listings)
            .set(sibPatch as typeof ecommerce_listings.$inferInsert)
            .where(eq(ecommerce_listings.id, sib.id));
        }
      }

      // ── Woo size-family membership audit (written in the transaction above). ──
      // Before/after carry only the membership keys so its Undo (P0-7 diff restore)
      // never reverts the price override or surface profile saved alongside it.
      if (sizeFamilyChange) {
        const change = sizeFamilyChange;
        const membershipOn = change.afterMembership.wooSizeVariationOf;
        try {
          const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
            "@/server/ecommerce/portal-audit-log"
          );
          await writePortalAuditEntry({
            actor: {
              email: session.email,
              label: resolvePortalActorLabel(session.email, session.name),
            },
            actionType: membershipOn
              ? "woo_size_family_membership_set"
              : "woo_size_family_membership_cleared",
            entityType: "product",
            entityId: safeInput.listingId,
            entitySku: row.globalSku,
            summary: membershipOn
              ? `Marked ${row.globalSku} as size variation of parent "${change.afterMembership.wooSizeParentKey}"`
              : `Cleared Woo size-family membership for ${row.globalSku}`,
            beforeState: {
              attributes: change.beforeAttrs,
              membership: membershipSnapshot(change.beforeMembership),
            },
            afterState: {
              attributes: change.afterAttrs,
              membership: membershipSnapshot(change.afterMembership),
            },
            undoable: true,
          });
        } catch {
          // The save already committed; a missing audit row must not report failure.
        }
      }

      try {
        const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
          "@/server/ecommerce/portal-audit-log"
        );
        await writePortalAuditEntry({
          actor: {
            email: session.email,
            label: resolvePortalActorLabel(session.email, session.name),
          },
          actionType: "product_saved",
          entityType: "product",
          entityId: safeInput.listingId,
          entitySku: row.globalSku,
          summary: `Saved product detail for ${row.globalSku}`,
          beforeState: {
            listings: Array.from(beforeListingsById.values()),
          },
          afterState: {
            storefront_display_title: safeInput.storefrontTitle.trim() || null,
            marketing_description: safeInput.description,
            seo_description: safeInput.shortDescription ?? null,
            subheader_text:
              safeInput.subheaderText !== undefined
                ? normalizeOptionalSubheaderText(safeInput.subheaderText)
                : undefined,
            aluminum_msrp: writeAluminumMsrp ? nextAluStr : row.aluminumMsrp ?? null,
            freight: safeInput.freight,
            stackable: safeInput.stackable ?? null,
            buildDims: safeInput.buildDims ?? null,
            assigned_addons: safeInput.assignedAddons ?? null,
            model_3d_glb_url: listingSet.model_3d_glb_url,
            model_3d_usdz_url: listingSet.model_3d_usdz_url,
          },
          undoable: true,
        });
      } catch {
        // Audit table may be mid-migration — never block product save.
      }
      responseVersion = savedListingVersion;
    }
    revalidatePath("/embed/admin/master-catalog");
    revalidatePath("/embed/admin/showroom");
    revalidatePath("/partner/primeview-handoff");
    {
      const { bustWooPullFeedCache } = await import("@/server/ecommerce/pull-feed-cache-bust");
      await bustWooPullFeedCache();
    }
    return responseVersion !== undefined ? { ok: true, version: responseVersion } : { ok: true };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Could not save product detail"),
    };
  }
}

/**
 * 1-click Apply New SKU after Edit Details dimension change.
 * Cascades global_sku, writes sku_aliases + previous_skus, audits for undo.
 * Never mutates Hub SSOT aluminum/steel floors.
 */
export async function remintFinSkuFromDimsAction(input: {
  currentSku: string;
  suggestedSku?: string | null;
  dims: {
    overallWidthIn?: number | null;
    overallDepthIn?: number | null;
    diameterIn?: number | null;
    widthIn?: number | null;
    depthIn?: number | null;
  };
  embedToken?: string | null;
}): Promise<
  | { ok: true; fromSku: string; toSku: string; listingId: string | null }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (
    !canEditCatalogMerchandising({
      email: session.email,
      role: session.ghl_role,
      embedSession: isEmbedPrincipal(session),
      partnerSession: isPartnerSession(session),
    })
  ) {
    return { ok: false, error: "Forbidden: catalog merchandising edit denied." };
  }

  try {
    const { remintFinSkuFromDims } = await import(
      "@/server/ecommerce/remint-fin-sku-from-dims"
    );
    const { resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    const result = await remintFinSkuFromDims({
      currentSku: input.currentSku,
      suggestedSku: input.suggestedSku,
      dims: input.dims,
      actor: {
        email: session.email,
        label: resolvePortalActorLabel(session.email, session.name),
      },
      persistDims: true,
    });
    if (!result.ok) return result;
    revalidatePath("/embed/admin/master-catalog");
    return {
      ok: true,
      fromSku: result.fromSku,
      toSku: result.toSku,
      listingId: result.listingId,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Could not remint SKU from dimensions"),
    };
  }
}

/**
 * One-click Update SKU to Match Name after product rename.
 * Cascades global_sku, writes sku_aliases + previous_skus, marks sync_to_woo, audits for undo.
 */
export async function remintFinSkuFromProductNameAction(input: {
  currentSku: string;
  productName: string;
  suggestedSku?: string | null;
  collection?: string | null;
  length?: string | null;
  depth?: string | null;
  embedToken?: string | null;
}): Promise<
  | { ok: true; fromSku: string; toSku: string; listingId: string | null }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (
    !canEditCatalogMerchandising({
      email: session.email,
      role: session.ghl_role,
      embedSession: isEmbedPrincipal(session),
      partnerSession: isPartnerSession(session),
    })
  ) {
    return { ok: false, error: "Forbidden: catalog merchandising edit denied." };
  }

  try {
    const { remintFinSkuFromProductName } = await import(
      "@/server/ecommerce/remint-sku-from-name"
    );
    const { resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    const result = await remintFinSkuFromProductName({
      currentSku: input.currentSku,
      productName: input.productName,
      suggestedSku: input.suggestedSku,
      collection: input.collection,
      length: input.length,
      depth: input.depth,
      actor: {
        email: session.email,
        label: resolvePortalActorLabel(session.email, session.name),
      },
    });
    if (!result.ok) return result;
    revalidatePath("/embed/admin/master-catalog");
    return {
      ok: true,
      fromSku: result.fromSku,
      toSku: result.toSku,
      listingId: result.listingId,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Could not remint SKU from product name"),
    };
  }
}

/**
 * One-click Update SKU to Match Name for finishes (non-roster).
 * Certified roster finishes (DKT-EDORA / Entzo, etc.) are rejected.
 */
export async function remintFinishSkuFromDisplayNameAction(input: {
  currentSku: string;
  displayName: string;
  suggestedSku?: string | null;
  category?: FinishAssetCategory | null;
  embedToken?: string | null;
}): Promise<
  | { ok: true; fromSku: string; toSku: string }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (
    !canEditCatalogMerchandising({
      email: session.email,
      role: session.ghl_role,
      embedSession: isEmbedPrincipal(session),
      partnerSession: isPartnerSession(session),
    })
  ) {
    return { ok: false, error: "Forbidden: catalog merchandising edit denied." };
  }

  try {
    const { remintFinishSkuFromDisplayName } = await import(
      "@/server/ecommerce/remint-sku-from-name"
    );
    const { resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    const result = await remintFinishSkuFromDisplayName({
      currentSku: input.currentSku,
      displayName: input.displayName,
      suggestedSku: input.suggestedSku,
      category: input.category,
      actor: {
        email: session.email,
        label: resolvePortalActorLabel(session.email, session.name),
      },
    });
    if (!result.ok) return result;
    revalidatePath("/embed/admin/master-catalog");
    return {
      ok: true,
      fromSku: result.fromSku,
      toSku: result.toSku,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Could not remint finish SKU from display name"),
    };
  }
}


/** Phase N: align Entzo/Nilium display SSOT + deactivate Weather-Proof Covers + Mini Loveseat scrub. */
export async function runSsotHubDataCleanupAction(input?: {
  embedToken?: string | null;
  alignFinishes?: boolean;
  deactivateWeatherCovers?: boolean;
  scrubMiniLoveseat?: boolean;
}): Promise<
  | {
      ok: true;
      finishUpdated: string[];
      weatherProof: { deactivated: boolean; unassignedCount: number };
      miniLoveseatScrubbed: string[];
      status: Awaited<
        ReturnType<
          typeof import("@/server/ecommerce/ssot-hub-data-cleanup").hubDataCleanupStatus
        >
      >;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input?.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (
    !canEditCatalogMerchandising({
      email: session.email,
      role: session.ghl_role,
      embedSession: isEmbedPrincipal(session),
      partnerSession: isPartnerSession(session),
    })
  ) {
    return { ok: false, error: "Forbidden: catalog merchandising edit denied." };
  }

  try {
    const {
      alignFinishSsotDisplayNames,
      deactivateWeatherProofCovers,
      scrubMiniLoveseatBarHeightCopy,
      hubDataCleanupStatus,
    } = await import("@/server/ecommerce/ssot-hub-data-cleanup");
    const { resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    const actor = {
      email: session.email,
      label: resolvePortalActorLabel(session.email, session.name),
    };

    let finishUpdated: string[] = [];
    if (input?.alignFinishes !== false) {
      const aligned = await alignFinishSsotDisplayNames({ actor });
      if (!aligned.ok) return aligned;
      finishUpdated = aligned.updated;
    }

    let weatherProof = { deactivated: false, unassignedCount: 0 };
    if (input?.deactivateWeatherCovers !== false) {
      const covers = await deactivateWeatherProofCovers({ actor });
      if (!covers.ok) return covers;
      weatherProof = {
        deactivated: covers.deactivated,
        unassignedCount: covers.unassignedCount,
      };
    }

    let miniLoveseatScrubbed: string[] = [];
    if (input?.scrubMiniLoveseat !== false) {
      const scrubbed = await scrubMiniLoveseatBarHeightCopy({ actor });
      if (!scrubbed.ok) return scrubbed;
      miniLoveseatScrubbed = scrubbed.updatedSkus;
    }

    const status = await hubDataCleanupStatus();
    revalidatePath("/embed/admin/master-catalog");
    return { ok: true, finishUpdated, weatherProof, miniLoveseatScrubbed, status };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Hub SSOT data cleanup failed"),
    };
  }
}

export async function getSsotHubDataCleanupStatusAction(embedToken?: string | null): Promise<
  | {
      ok: true;
      status: Awaited<
        ReturnType<
          typeof import("@/server/ecommerce/ssot-hub-data-cleanup").hubDataCleanupStatus
        >
      >;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const { hubDataCleanupStatus } = await import(
      "@/server/ecommerce/ssot-hub-data-cleanup"
    );
    return { ok: true, status: await hubDataCleanupStatus() };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Could not load Hub cleanup status"),
    };
  }
}

/** Line-Item QC Notepad — list notes for a product or finish SKU. */
export async function listLineItemQcNotesAction(input: {
  globalSku: string;
  includeResolved?: boolean;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      notes: Awaited<
        ReturnType<
          typeof import("@/server/ecommerce/line-item-qc-notepad").listLineItemQcNotes
        >
      >;
      openCount: number;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const { listLineItemQcNotes, countOpenQcNotes } = await import(
      "@/server/ecommerce/line-item-qc-notepad"
    );
    const notes = await listLineItemQcNotes({
      globalSku: input.globalSku,
      includeResolved: input.includeResolved !== false,
    });
    return { ok: true, notes, openCount: countOpenQcNotes(notes) };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Could not load QC notes"),
    };
  }
}

export async function addLineItemQcNoteAction(input: {
  globalSku: string;
  body: string;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      note: import("@/server/ecommerce/line-item-qc-notepad").LineItemQcNote;
      openCount: number;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (
    !canEditCatalogMerchandising({
      email: session.email,
      role: session.ghl_role,
      embedSession: isEmbedPrincipal(session),
      partnerSession: isPartnerSession(session),
    })
  ) {
    return { ok: false, error: "Forbidden: catalog merchandising edit denied." };
  }
  try {
    const { addLineItemQcNote } = await import(
      "@/server/ecommerce/line-item-qc-notepad"
    );
    const { resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    const result = await addLineItemQcNote({
      globalSku: input.globalSku,
      body: input.body,
      actor: {
        email: session.email,
        label: resolvePortalActorLabel(session.email, session.name),
      },
    });
    if (!result.ok) return result;
    revalidatePath("/embed/admin/master-catalog");
    return result;
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Could not add QC note"),
    };
  }
}

export async function setLineItemQcNoteStatusAction(input: {
  noteId: string;
  status: "open" | "resolved";
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      note: import("@/server/ecommerce/line-item-qc-notepad").LineItemQcNote;
      openCount: number;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (
    !canEditCatalogMerchandising({
      email: session.email,
      role: session.ghl_role,
      embedSession: isEmbedPrincipal(session),
      partnerSession: isPartnerSession(session),
    })
  ) {
    return { ok: false, error: "Forbidden: catalog merchandising edit denied." };
  }
  try {
    const { setLineItemQcNoteStatus } = await import(
      "@/server/ecommerce/line-item-qc-notepad"
    );
    const { resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    const result = await setLineItemQcNoteStatus({
      noteId: input.noteId,
      status: input.status,
      actor: {
        email: session.email,
        label: resolvePortalActorLabel(session.email, session.name),
      },
    });
    if (!result.ok) return result;
    revalidatePath("/embed/admin/master-catalog");
    return result;
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Could not update QC note status"),
    };
  }
}

export async function listSkusWithOpenQcNotesAction(input?: {
  embedToken?: string | null;
}): Promise<{ ok: true; skus: string[] } | { ok: false; error: string }> {
  const session = await resolvePortalSession(input?.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const { listSkusWithOpenQcNotes } = await import(
      "@/server/ecommerce/line-item-qc-notepad"
    );
    return { ok: true, skus: await listSkusWithOpenQcNotes() };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Could not list open QC note SKUs"),
    };
  }
}

export type StagingPushKind = "swatches_scales" | "certified_catalog";
export type StagingPushMode = "catalog" | "finishes" | "sku";

export type StagingPushBatchSummary = {
  totalProducts: number;
  variationsCount: number;
  wpGalleryPreservedCount: number;
  missingDimsCount: number;
  mutationMode: "simulated" | "live";
  preserveWpGalleryWhenEmpty: boolean;
  skippedMissing: number;
  mode: StagingPushMode;
  sampleSku?: string | null;
  /** Resumable parent-family cursor (catalog chunks). */
  nextCursor?: number | null;
  totalFamilies?: number;
  completedFamilies?: number;
  updatedWooProductIds?: number;
  /** Honest finishes live message when no FIN-* products exist yet. */
  finishesMessage?: string | null;
};

const DEFAULT_FAMILY_CHUNK_LIMIT = 8;
const FAMILY_PUSH_CONCURRENCY = 3;
const FINISH_MANIFEST_CHUNK_LIMIT = 15;

/** Phase 0a: structured per-family push failure (no longer swallowed into a counter). */
export type StagingPushFamilyFailure = {
  familyTitle: string;
  seedSku: string | null;
  error: string;
};

/** Staging push under DOWNSTREAM_MUTATIONS / WOO_LEDGER_MODE guardrails (never flips env).
 *  confirmLiveCatalogPush authorizes storefront catalog/swatch writes without unlocking
 *  Katana/QBO/Clover financial mutations.
 */
export async function runPortalStagingPush(input: {
  kind: StagingPushKind;
  preserveWpImages?: boolean;
  /** Batch mode: catalog (all certified), finishes, or single sku. */
  mode?: StagingPushMode;
  sku?: string | null;
  /**
   * When `phase1_only` (default for portal batch), restrict certified push to
   * listings with launch_phase='phase_1'. Single-SKU Sync This Item ignores this.
   */
  phaseScope?: "phase1_only" | "all_phases" | null;
  /** Explicit operator authorization for live Woo storefront catalog upsert. */
  confirmLiveCatalogPush?: boolean;
  overwrite_legacy_media?: boolean;
  /** Set only by authenticated API routes (partner token / embed) after auth. */
  authorizedByApiRoute?: boolean;
  /** True when caller authenticated via partner token / partner_ecommerce role. */
  partnerSession?: boolean;
  /** Parent-family resume cursor (0-based index into deduped family list). */
  cursor?: number;
  /** Max parent families per chunk (default 8). */
  limit?: number;
  embedToken?: string | null;
  /** Operator-selected Staging | Production — must match badge host. */
  selectedDestination?: WooTargetEnvironment | string | null;
  /** Required when destination is Production — type "Production". */
  typedEnvironmentConfirmation?: string | null;
  /** Embed live pushes require an acknowledged pre-flight modal. */
  confirmPreflight?: boolean;
}): Promise<
  | {
      ok: true;
      simulated: boolean;
      guardrail: string;
      readiness: { finishes: number; blockers: string[] };
      summary: StagingPushBatchSummary;
      preview?: unknown;
      overwrite_legacy_media?: boolean;
      wooPreflight?: { ok: boolean; httpStatus?: number; host?: string; reason?: string };
      /** Phase 0a: true when the Website Push Lock kept this run simulated. */
      practice?: boolean;
      /** Phase 0a: one entry per family/product that did not push, with the reason. */
      failures: StagingPushFamilyFailure[];
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session && !input.authorizedByApiRoute) {
    return { ok: false, error: "Unauthorized embed session." };
  }
  const practice = !assertCatalogWriteAllowed().allowed;
  const failures: StagingPushFamilyFailure[] = [];
  // Production writes are limited to the live-push allowlist (Rob, Mia, Yardi).
  const liveAccess = await resolveLiveCatalogPushAccess(session);
  const partnerFlag =
    input.partnerSession === true || (session ? isPartnerSession(session) : false);
  const isPartnerCaller = partnerFlag && !liveAccess.allowed;

  const guard = stagingPushGuardrailMessage({
    confirmLiveCatalogPush: input.confirmLiveCatalogPush === true,
  });
  const mutationMode: "simulated" | "live" = guard.liveWrite ? "live" : "simulated";

  // Partner sessions may only push approved catalog updates to Staging (ccpatiodev2):
  // Production is blocked in live AND simulated mode; live additionally requires a
  // verified Staging host. Every other caller off the allowlist keeps simulated runs
  // (no Woo writes) but a live run needs a verified Staging host. Practice keeps the
  // run simulated, so the Practice answer still comes first for non-partners.
  if (isPartnerCaller) {
    try {
      const { hydrateWooConnectionFromDb } = await import(
        "@/server/woocommerce/woo-credentials-store"
      );
      await hydrateWooConnectionFromDb().catch(() => undefined);
    } catch {
      // soft — resolveWooConnection still reads env
    }
    const conn = resolveWooConnection();
    const blockReason = partnerWooWriteBlockReason({
      activeHost: conn.configured ? conn.host : null,
      selectedDestination: input.selectedDestination,
      requireVerifiedStaging: mutationMode === "live",
    });
    if (blockReason) {
      return {
        ok: false,
        error: sanitizeSyncPortalError(
          liveCatalogPushDeniedMessage(session, { partner: true, access: liveAccess }),
        ),
      };
    }
  } else if (!liveAccess.allowed && mutationMode === "live") {
    const liveBlock = await liveCatalogPushBlockReason(session, {
      selectedDestination: input.selectedDestination,
      access: liveAccess,
    });
    if (liveBlock) return { ok: false, error: sanitizeSyncPortalError(liveBlock) };
  }

  // Embed live catalog / staging pushes: pre-flight + host target lock (never flips env).
  if (mutationMode === "live" && !input.authorizedByApiRoute) {
    if (input.confirmPreflight !== true) {
      return {
        ok: false,
        error: sanitizeSyncPortalError(
          "Confirm the pre-flight summary before pushing. Retries will not create duplicates; paid orders are never deleted.",
        ),
      };
    }
    try {
      const { hydrateWooConnectionFromDb } = await import(
        "@/server/woocommerce/woo-credentials-store"
      );
      await hydrateWooConnectionFromDb().catch(() => undefined);
    } catch {
      // soft — resolveWooConnection still reads env
    }
    const conn = resolveWooConnection();
    const activeHost = conn.configured ? conn.host : null;
    const selectedDestination =
      input.selectedDestination ?? classifyWooTargetEnvironment(activeHost);
    const lock = assertSyncTargetLock({
      activeHost,
      selectedDestination,
      typedEnvironmentConfirmation: input.typedEnvironmentConfirmation,
    });
    if (!lock.ok) {
      return { ok: false, error: sanitizeSyncPortalError(lock.error) };
    }
  }

  const overwriteLegacy =
    input.overwrite_legacy_media === true || input.preserveWpImages === false;
  const preserveWpGalleryWhenEmpty = !overwriteLegacy;
  const seeded = await seedEcommerceFinishAssets();
  const finishes = filterActiveEcommerceFinishes(await listFinishAssets());
  const blockers: string[] = [];
  if (finishes.length < 32) {
    blockers.push(`Active finishes ${finishes.length}/32 — seed incomplete`);
  }

  const mode: StagingPushMode =
    input.mode ??
    (input.kind === "swatches_scales" ? "finishes" : input.sku ? "sku" : "catalog");

  let wooPreflight: { ok: boolean; httpStatus?: number; host?: string; reason?: string } | undefined;
  try {
    const probe = await testWooConnectionAction();
    if (probe.ok) {
      wooPreflight = { ok: true, host: probe.host, httpStatus: 200 };
    } else {
      wooPreflight = {
        ok: false,
        httpStatus: probe.httpStatus,
        reason: probe.reason,
      };
      if (mutationMode === "live") {
        return {
          ok: false,
          error: sanitizeSyncPortalError(
            `WooCommerce pre-flight failed${
              probe.httpStatus ? ` (HTTP ${probe.httpStatus})` : ""
            }: ${probe.reason}. Fix WordPress before live catalog push.`,
          ),
        };
      }
    }
  } catch (e) {
    wooPreflight = {
      ok: false,
      reason: e instanceof Error ? e.message : "Woo probe failed",
    };
  }

  if (mode === "finishes" || input.kind === "swatches_scales") {
    const {
      buildFabricSwatchesManifestJson,
      buildPowderSwatchesManifestJson,
      buildDektonSwatchesManifestJson,
    } = await import("@/server/assets/finish-assets");
    const [fabricJson, powderJson, dektonJson] = await Promise.all([
      buildFabricSwatchesManifestJson(),
      buildPowderSwatchesManifestJson(),
      buildDektonSwatchesManifestJson(),
    ]);

    let finishesMessage: string | null = null;
    let updatedWooProductIds = 0;
    let skippedMissing = 0;

    if (mutationMode === "live") {
      const cursor = Math.max(0, Math.floor(input.cursor ?? 0));
      const limit = Math.max(
        1,
        Math.min(50, Math.floor(input.limit ?? FINISH_MANIFEST_CHUNK_LIMIT)),
      );
      const pageIndex = Math.floor(cursor / 100);
      const offsetInPage = cursor % 100;
      let finProducts: Array<{ id?: number; sku?: string; name?: string }> = [];
      try {
        const listed = await wooV3Fetch<Array<{ id?: number; sku?: string; name?: string }>>(
          `/products?status=any&per_page=100&page=${pageIndex + 1}`,
        );
        finProducts = Array.isArray(listed.data) ? listed.data : [];
      } catch {
        finProducts = [];
      }
      // Top-level FIN-* Simple products and FIN-*-PARENT Variable parents.
      const finOnly = finProducts.filter((p) => {
        const sku = String(p.sku ?? "").toUpperCase();
        return sku.startsWith("FIN-");
      });
      if (finOnly.length === 0 && cursor === 0) {
        finishesMessage =
          "32/32 swatch manifests verified; 0 FIN-* products exist in WooCommerce yet — run Push Certified Catalog to attach manifests to products";
      } else {
        const chunk = finOnly.slice(offsetInPage, offsetInPage + limit);
        const anchorSkus = Array.from(
          new Set(
            chunk
              .map((p) =>
                String(p.sku ?? "")
                  .trim()
                  .toUpperCase()
                  .replace(/-PARENT$/, ""),
              )
              .filter(Boolean),
          ),
        );
        const hubProfileBySku = new Map<string, SurfaceProfile>();
        if (anchorSkus.length > 0) {
          try {
            const db = getDb();
            const [hubListings, hubMappings] = await Promise.all([
              db
                .select({
                  globalSku: ecommerce_listings.global_sku,
                  wooSku: ecommerce_listings.woo_sku,
                  productName: ecommerce_listings.product_name,
                  collectionLabel: ecommerce_listings.collection_label,
                })
                .from(ecommerce_listings)
                .where(inArray(ecommerce_listings.global_sku, anchorSkus)),
              db
                .select({
                  globalSku: sku_mappings.global_sku,
                  originalName: sku_mappings.original_name,
                  attributes: sku_mappings.attributes,
                })
                .from(sku_mappings)
                .where(inArray(sku_mappings.global_sku, anchorSkus)),
            ]);
            const mapBySku = new Map(
              hubMappings.map((m) => [m.globalSku.toUpperCase(), m]),
            );
            for (const anchorSku of anchorSkus) {
              const listing = hubListings.find(
                (l) =>
                  l.globalSku.toUpperCase() === anchorSku ||
                  (l.wooSku ?? "").toUpperCase() === anchorSku,
              );
              const mapping = mapBySku.get(anchorSku);
              const attrs =
                mapping?.attributes &&
                typeof mapping.attributes === "object" &&
                !Array.isArray(mapping.attributes)
                  ? (mapping.attributes as Record<string, unknown>)
                  : undefined;
              hubProfileBySku.set(
                anchorSku,
                inferSurfaceProfile({
                  productName:
                    listing?.productName ?? mapping?.originalName ?? anchorSku,
                  collectionLabel: listing?.collectionLabel ?? null,
                  attributes: attrs,
                }),
              );
            }
          } catch {
            // Soft fallback to product name inference if DB unavailable in unit mock.
          }
        }
        const results = await mapWithConcurrency(chunk, FAMILY_PUSH_CONCURRENCY, async (product) => {
          if (!product.id) return false;
          const anchorSku = String(product.sku ?? "")
            .trim()
            .toUpperCase()
            .replace(/-PARENT$/, "");
          const surfaceProfile =
            hubProfileBySku.get(anchorSku) ??
            inferSurfaceProfile({
              productName: product.name ?? anchorSku,
            });
          const filtered = filterSwatchesBySurfaceProfile(surfaceProfile, {
            fabricJson,
            powderJson,
            dektonJson,
          });
          try {
            await wooV3Fetch(`/products/${product.id}`, {
              method: "PUT",
              body: {
                meta_data: [
                  { key: "_ccpatio_surface_profile", value: surfaceProfile },
                  { key: "acf_fabric_swatches_json", value: filtered.fabricSwatchesJson },
                  { key: "acf_powder_swatches_json", value: filtered.powderSwatchesJson },
                  { key: "acf_dekton_swatches_json", value: filtered.dektonSwatchesJson },
                ],
              },
            });
            return true;
          } catch (err) {
            failures.push({
              familyTitle: product.name ?? anchorSku,
              seedSku: anchorSku || null,
              error: err instanceof Error ? err.message : String(err),
            });
            return false;
          }
        });
        updatedWooProductIds = results.filter(Boolean).length;
        skippedMissing = results.length - updatedWooProductIds;
        // Register/verify global finish-related attrs (Select Size / Facing / Build-Dim).
        try {
          await wooV3Fetch("/products/attributes?per_page=100");
        } catch {
          // soft
        }
        const endInPage = offsetInPage + limit;
        let next: number | null;
        if (endInPage < finOnly.length) {
          next = pageIndex * 100 + endInPage;
        } else if (finProducts.length >= 100) {
          next = (pageIndex + 1) * 100;
        } else {
          next = null;
        }
        finishesMessage =
          next == null
            ? `Attached ?v=sha8 swatch manifests to ${updatedWooProductIds} FIN-* products`
            : `Attached manifests to ${updatedWooProductIds} FIN-* products (more remain)`;
        const summary: StagingPushBatchSummary = {
          totalProducts: finishes.length,
          variationsCount: 0,
          wpGalleryPreservedCount: overwriteLegacy ? 0 : finishes.length,
          missingDimsCount: 0,
          mutationMode,
          preserveWpGalleryWhenEmpty,
          skippedMissing,
          mode: "finishes",
          nextCursor: next,
          totalFamilies: finOnly.length,
          completedFamilies: updatedWooProductIds,
          updatedWooProductIds,
          finishesMessage,
        };
        return {
          ok: true,
          simulated: false,
          guardrail: guard.label,
          readiness: { finishes: finishes.length, blockers },
          summary,
          overwrite_legacy_media: overwriteLegacy,
          wooPreflight,
          practice,
          failures,
          preview: {
            kind: "swatches_scales",
            finishCount: finishes.length,
            seeded,
            mutationMode,
            finishesMessage,
            manifestsVerified: 32,
          },
        };
      }
    }

    const summary: StagingPushBatchSummary = {
      totalProducts: finishes.length,
      variationsCount: 0,
      wpGalleryPreservedCount: overwriteLegacy ? 0 : finishes.length,
      missingDimsCount: 0,
      mutationMode,
      preserveWpGalleryWhenEmpty,
      skippedMissing: 0,
      mode: "finishes",
      nextCursor: null,
      totalFamilies: 0,
      completedFamilies: 0,
      updatedWooProductIds: 0,
      finishesMessage:
        finishesMessage ??
        (mutationMode === "simulated"
          ? "32/32 swatch manifests ready (simulated — no Woo write)"
          : finishesMessage),
    };
    return {
      ok: true,
      simulated: mutationMode === "simulated",
      guardrail: guard.label,
      readiness: { finishes: finishes.length, blockers },
      summary,
      overwrite_legacy_media: overwriteLegacy,
      wooPreflight,
      practice,
      failures,
      preview: {
        kind: "swatches_scales",
        finishCount: finishes.length,
        seeded,
        preserveWpImages: !overwriteLegacy,
        overwrite_legacy_media: overwriteLegacy,
        mutationMode,
        confirmLiveCatalogPush: input.confirmLiveCatalogPush === true,
        finishesMessage: summary.finishesMessage,
        manifests: { fabric: true, powder: true, dekton: true },
      },
    };
  }

  // Catalog / single-SKU path — HARD GATE: only Mia-certified products.
  const roster = await getPhase1PortalRows("phase1_flat", input.embedToken);
  const { filterByLaunchPhaseScope } = await import(
    "@/server/ecommerce/launch-phase"
  );
  let certified = (roster.listings as PortalListingRow[]).filter(
    (l) => l.miaApproved === true,
  );
  // Batch catalog export respects Phase 1 Only scope; 1-by-1 SKU mode does not.
  if (mode !== "sku") {
    const scope =
      input.phaseScope === "all_phases" ? "all_phases" : "phase1_only";
    certified = filterByLaunchPhaseScope(
      certified.map((l) => ({
        ...l,
        launchPhase: (l as EcommerceListing).launchPhase ?? "later",
      })),
      scope,
    ) as PortalListingRow[];
  }
  const families = buildCertifiedWebsiteFamilies(
    mode === "sku" && input.sku
      ? certified.filter(
          (l) =>
            l.globalSku === input.sku!.trim().toUpperCase() ||
            (l.wooSku || "").toUpperCase() === input.sku!.trim().toUpperCase() ||
            websiteFamilyKeyFor(l) ===
              websiteFamilyKeyFor(
                certified.find(
                  (c) =>
                    c.globalSku === input.sku!.trim().toUpperCase() ||
                    (c.wooSku || "").toUpperCase() === input.sku!.trim().toUpperCase(),
                ) ?? l,
              ),
        )
      : certified,
  );

  const cursor = Math.max(0, Math.floor(input.cursor ?? 0));
  const limit = Math.max(
    1,
    Math.min(50, Math.floor(input.limit ?? DEFAULT_FAMILY_CHUNK_LIMIT)),
  );
  const chunk = families.slice(cursor, cursor + limit);
  const nextCursor = cursor + limit < families.length ? cursor + limit : null;

  let variationsCount = 0;
  let wpGalleryPreservedCount = 0;
  let missingDimsCount = 0;
  for (const card of chunk) {
    variationsCount += card.childCount;
    for (const child of card.children) {
      const listing = certified.find((l) => l.globalSku === child.globalSku);
      if (!listing) continue;
      const hasDims = [
        listing.hubWeight,
        listing.hubLength,
        listing.hubDepth,
        listing.hubHeight,
      ].every((v) => v != null && Number(v) > 0);
      if (!hasDims) missingDimsCount += 1;
      if (!listing.imageUrl || input.preserveWpImages !== false) {
        wpGalleryPreservedCount += 1;
      }
    }
  }

  let samplePreview: unknown = null;
  let skippedMissing = 0;
  let updatedWooProductIds = 0;
  const sampleSku = chunk[0]?.children[0]?.globalSku ?? null;

  if (chunk.length > 0) {
    if (mutationMode === "simulated") {
      if (sampleSku) {
        const dry = await dryRunWooPushForSku(sampleSku, input.embedToken);
        if (!dry.ok) {
          skippedMissing += 1;
          failures.push({
            familyTitle: chunk[0]?.familyTitle ?? sampleSku,
            seedSku: sampleSku,
            error: dry.error,
          });
        } else samplePreview = dry;
      }
    } else {
      resetWooStoreUnitsMemo();
      await fetchWooStoreUnits().catch(() => undefined);
      const results = await mapWithConcurrency(
        chunk,
        FAMILY_PUSH_CONCURRENCY,
        async (card) => {
          const seedSku = card.children[0]?.globalSku;
          if (!seedSku) {
            failures.push({
              familyTitle: card.familyTitle,
              seedSku: null,
              error: "Family has no child SKU to push.",
            });
            return { ok: false as const, updated: 0 };
          }
          const live = await pushSkuToWoo(seedSku, input.embedToken, {
            overwriteLegacyMedia: overwriteLegacy,
          });
          if (!live.ok) {
            failures.push({ familyTitle: card.familyTitle, seedSku, error: live.error });
            return { ok: false as const, updated: 0 };
          }
          return {
            ok: true as const,
            updated: "updatedWooProductIds" in live ? live.updatedWooProductIds ?? 0 : 0,
            preview: live,
          };
        },
      );
      resetWooStoreUnitsMemo();
      for (const r of results) {
        if (!r.ok) skippedMissing += 1;
        else {
          updatedWooProductIds += r.updated;
          if (!samplePreview && "preview" in r) samplePreview = r.preview;
        }
      }
    }
  }

  const summary: StagingPushBatchSummary = {
    totalProducts: certified.length,
    variationsCount,
    wpGalleryPreservedCount,
    missingDimsCount,
    mutationMode,
    preserveWpGalleryWhenEmpty,
    skippedMissing,
    mode,
    sampleSku,
    nextCursor,
    totalFamilies: families.length,
    completedFamilies: Math.min(families.length, cursor + chunk.length),
    updatedWooProductIds,
  };

  return {
    ok: true,
    simulated: mutationMode === "simulated",
    guardrail: guard.label,
    readiness: { finishes: finishes.length, blockers },
    summary,
    overwrite_legacy_media: overwriteLegacy,
    wooPreflight,
    practice,
    failures,
    preview: {
      batch: true,
      summary,
      sample: samplePreview,
      overwrite_legacy_media: overwriteLegacy,
      confirmLiveCatalogPush: input.confirmLiveCatalogPush === true,
      chunkFamilies: chunk.map((c) => c.familyTitle),
    },
  };
}

/** Seven-layer Executive Control Center health strip (read-only probes; DLQ layer strictly owner-SuperAdmin only). */
export async function getExecutiveStackHealthAction(
  embedToken?: string | null,
  options?: { force?: boolean },
): Promise<
  | {
      ok: true;
      health: Omit<ExecutiveStackHealth, "openDlqCount"> & {
        openDlqCount?: number;
      };
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const canViewDlq =
      !isPartnerSession(session) &&
      isOwnerSuperAdminSession({
        email: session.email,
        role: session.ghl_role,
      });
    const force = options?.force === true;
    if (force) {
      const { clearQboLiveProbeCache } = await import(
        "@/server/integrations/qbo/live-token-probe"
      );
      const { clearFedExLtlQuoteProbeCache } = await import(
        "@/server/ecommerce/fedex-ltl-quote-probe"
      );
      clearQboLiveProbeCache();
      clearFedExLtlQuoteProbeCache();
    }
    const checkedAt = new Date().toISOString();
    const qboLedgerMode = (process.env.QBO_LEDGER_MODE ?? "log").trim() || "log";
    const { getSystemHealthSnapshot } = await import("@/server/ops/keepalive");
    const snapshot = await getSystemHealthSnapshot();
    const dlq = canViewDlq ? await readDlqSnapshot() : null;
    const ghl = await pingGhl();

    const db = getDb();
    let dbOk = true;
    try {
      await db.select({ n: count() }).from(user_roles).limit(1);
    } catch {
      dbOk = false;
    }

    const storageEnvReady = Boolean(
      process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() &&
        (process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
          process.env.SUPABASE_ANON_KEY?.trim() ||
          process.env.SUPABASE_SECRET_KEY?.trim()),
    );
    let finishAssetReady = 0;
    try {
      const finishRows = await db
        .select({
          n: sql<number>`cast(count(*) filter (where ${ecommerce_finish_assets.texture_2k_url} is not null and ${ecommerce_finish_assets.texture_2k_url} <> '') as int)`,
        })
        .from(ecommerce_finish_assets);
      finishAssetReady = Number(finishRows[0]?.n ?? 0);
    } catch {
      finishAssetReady = 0;
    }

    const {
      classifySupabaseStackLamp,
      applyKatanaSafetyLockLamp,
      HUB_ACTIVE_STORAGE_BUCKETS,
    } = await import("@/server/ecommerce/executive-stack-health");
    const bucketResults: Array<{
      id: string;
      ok: boolean;
      httpStatus?: number | null;
    }> = [];
    if (storageEnvReady) {
      try {
        const { getSupabaseAdmin } = await import("@/lib/supabase-storage");
        const supabase = getSupabaseAdmin();
        for (const bucketId of HUB_ACTIVE_STORAGE_BUCKETS) {
          try {
            const { error } = await supabase.storage.from(bucketId).list("", {
              limit: 1,
            });
            bucketResults.push({
              id: bucketId,
              ok: !error,
              httpStatus: error ? 500 : 200,
            });
          } catch {
            bucketResults.push({ id: bucketId, ok: false, httpStatus: 0 });
          }
        }
      } catch {
        for (const bucketId of HUB_ACTIVE_STORAGE_BUCKETS) {
          bucketResults.push({ id: bucketId, ok: false, httpStatus: 0 });
        }
      }
    } else {
      for (const bucketId of HUB_ACTIVE_STORAGE_BUCKETS) {
        bucketResults.push({ id: bucketId, ok: false, httpStatus: null });
      }
    }
    const supabaseProbe = classifySupabaseStackLamp({
      dbOk: dbOk && storageEnvReady,
      bucketResults,
      finishAssetReady,
    });
    const supabaseLayer: StackLayerPill = {
      id: "supabase",
      label: "Supabase",
      status: supabaseProbe.status,
      detail: supabaseProbe.detail,
      actions: [{ id: "layer_reprobe", label: "Re-Probe" }],
    };

    const { getKatanaBucketHealth, KATANA_BUCKET_CAPACITY } = await import(
      "@/server/sre/katana-throttle"
    );
    const { resolveHubSyncBadge, HUB_SYNC_STALE_MS } = await import(
      "@/server/stock/hub-sync-freshness"
    );
    const { SHOWROOM_SYNC_META_ID, expireStaleShowroomSyncLock, isSyncErrorMarker } = await import(
      "@/server/stock/showroom-snapshot"
    );
    const { deriveKatanaStackLamp } = await import(
      "@/server/ecommerce/executive-stack-health"
    );
    await expireStaleShowroomSyncLock();
    const [syncMeta] = await db
      .select()
      .from(katana_sync_meta)
      .where(eq(katana_sync_meta.id, SHOWROOM_SYNC_META_ID))
      .limit(1);
    const lastSyncedAt = syncMeta?.last_synced_at?.toISOString?.() ?? null;
    const badge = resolveHubSyncBadge(lastSyncedAt, Date.now(), {
      syncError: isSyncErrorMarker(syncMeta?.last_error) ? "sync_failed" : null,
    });
    let bucketHealth: {
      tokensAvailable: number;
      cooldownMs: number;
      throttled: boolean;
    } = { tokensAvailable: KATANA_BUCKET_CAPACITY, cooldownMs: 0, throttled: false };
    try {
      bucketHealth = await getKatanaBucketHealth();
    } catch {
      bucketHealth = { tokensAvailable: 0, cooldownMs: 0, throttled: true };
    }
    const katanaLampRaw = deriveKatanaStackLamp({
      lastSyncedAt,
      throttled: bucketHealth.throttled,
      staleThresholdMs: HUB_SYNC_STALE_MS,
    });
    const downstreamMutationsEnabled =
      process.env.DOWNSTREAM_MUTATIONS === "true";
    const { computeKatanaAlignmentSummary } = await import(
      "@/server/ecommerce/katana-ssot-bridge"
    );
    const { ECOMMERCE_32_FINISHES: finishRoster } = await import(
      "@/server/ecommerce/ecommerce-32-finish-roster"
    );
    const { katana_showroom_snapshot } = await import("@/server/db/schema");
    const snapRows = await db
      .select({
        sku: katana_showroom_snapshot.sku,
        name: katana_showroom_snapshot.name,
        variantId: katana_showroom_snapshot.variant_id,
      })
      .from(katana_showroom_snapshot);
    const snapBySku = new Map(
      snapRows.map((r) => [r.sku.trim().toUpperCase(), r] as const),
    );
    const alignmentPairs = finishRoster.map((f) => {
      const hit =
        snapBySku.get(f.sku) ??
        f.aliases.map((a) => snapBySku.get(a.toUpperCase())).find(Boolean);
      return {
        ecommerceSku: f.sku,
        ecommerceName: f.displayName,
        katanaVariantId: hit?.variantId ?? null,
        katanaSku: hit?.sku ?? null,
        katanaName: hit?.name ?? null,
      };
    });
    const alignment = computeKatanaAlignmentSummary(
      alignmentPairs,
      downstreamMutationsEnabled,
    );
    const katanaDetailBase = [
      badge.statusLabel,
      lastSyncedAt ? `lastSyncedAt=${lastSyncedAt}` : "lastSyncedAt=never",
      `tokens=${bucketHealth.tokensAvailable.toFixed(2)}`,
      bucketHealth.throttled ? `cooldownMs=${bucketHealth.cooldownMs}` : null,
      alignment.label,
    ]
      .filter(Boolean)
      .join(" · ");
    const katanaLocked = applyKatanaSafetyLockLamp({
      lamp: katanaLampRaw,
      downstreamMutationsEnabled,
      detail: katanaDetailBase,
    });
    const katanaLayer: StackLayerPill = {
      id: "katana",
      label: "Katana MRP",
      status: katanaLocked.status,
      detail: katanaLocked.detail,
      actions: [
        { id: "katana_sync_now", label: "Run Katana Sync Now" },
        { id: "katana_reset_bucket_sync", label: "Reset Bucket & Sync Katana Now" },
      ],
    };

    const { probeLiveQboToken } = await import(
      "@/server/integrations/qbo/live-token-probe"
    );
    const qboProbe = await probeLiveQboToken({ force });
    const { getSanitizedQboConfig } = await import("@/server/integrations/qbo/oauth");
    const qboCfg = getSanitizedQboConfig(process.env);
    const qboLayer: StackLayerPill = {
      id: "qbo",
      label: "QuickBooks",
      status: qboProbe.status,
      detail: `${qboProbe.detail} · QBO_LEDGER_MODE=${qboLedgerMode} (read-only) · secretSha256Prefix8=${qboCfg.secretSha256Prefix8 || "n/a"}`,
      actions: [
        { id: "layer_recheck", label: "Re-check" },
        { id: "qbo_reconnect", label: "Reconnect QuickBooks" },
        { id: "qbo_verify_token", label: "Verify Live QBO Token" },
        { id: "qbo_verify_credentials_pair", label: "Verify QBO Credentials Pair" },
      ],
    };

    const wooProbe = await testWooConnection({ fast: true });
    const wooLayer: StackLayerPill =
      wooProbe.ok
        ? {
            id: "woocommerce",
            label: "WooCommerce",
            status: "Healthy",
            detail: `Connected to ${wooProbe.host}`,
            actions: [
              { id: "layer_recheck", label: "Re-check" },
              { id: "woo_retest", label: "Re-Test Connection" },
              { id: "woo_held_orders", label: "Held Orders" },
            ],
          }
        : {
            id: "woocommerce",
            label: "WooCommerce",
            status: wooProbe.critical ? "Action Required" : "Degraded",
            // Plain English on the card — raw JSON/HTML stays in errorSnippet for <details>.
            detail: wooProbe.reason.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
            errorSnippet: wooProbe.rawBody ?? wooProbe.snippet ?? null,
            actions: [
              { id: "layer_recheck", label: "Re-check" },
              { id: "woo_retest", label: "Re-Test Connection" },
              ...(wooProbe.diagnosticReport
                ? [{ id: "woo_copy_diagnostic", label: "Copy Diagnostic Report for PrimeView" }]
                : []),
              { id: "woo_held_orders", label: "Held Orders" },
            ],
          };

    const ghlLayer: StackLayerPill = {
      id: "ghl",
      label: "GHL CRM",
      status: !ghl.configured
        ? "Degraded"
        : ghl.ok
          ? "Healthy"
          : ghl.authFailed
            ? "Action Required"
            : "Degraded",
      detail: !ghl.configured
        ? "GHL token / location not configured"
        : ghl.ok
          ? `Connected · Location ${process.env.GHL_LOCATION_ID?.trim() || "configured"} · ${session.email ?? "operator"}`
          : ghl.authFailed
            ? `Token rejected (HTTP ${ghl.status ?? "?"})`
            : `HTTP ${ghl.status ?? "unreachable"}`,
      actions: [{ id: "layer_reprobe", label: "Re-Probe" }],
    };

    const { probeFedExLtlLiveQuote } = await import(
      "@/server/ecommerce/fedex-ltl-quote-probe"
    );
    const fedexQuoteProbe = await probeFedExLtlLiveQuote({ force });
    const fedexConfigured = fedexQuoteProbe.fedexConfigured;
    // Secondary census: raw/unmapped catalog rows missing ship profiles (historical ~1998).
    const [rawDimsRow] = await db
      .select({
        n: sql<number>`cast(count(*) as int)`,
      })
      .from(ecommerce_listings)
      .leftJoin(
        catalog_ship_profiles,
        eq(catalog_ship_profiles.global_sku, ecommerce_listings.global_sku),
      )
      .where(
        and(
          isNull(ecommerce_listings.archived_at),
          or(
            sql`coalesce(${catalog_ship_profiles.weight_lb}, 0) <= 0`,
            sql`coalesce(${catalog_ship_profiles.length_in}, 0) <= 0`,
            sql`coalesce(${catalog_ship_profiles.width_in}, 0) <= 0`,
            sql`coalesce(${catalog_ship_profiles.height_in}, 0) <= 0`,
          ),
        ),
      );
    const rawSnapshotMissingDimsCount = Number(rawDimsRow?.n ?? 0);

    // Primary census: active storefront catalog rows using the same hub* rule as
    // the "Missing Build/Crate Dims" filter (FGC build dims with ship fallback).
    const { isLiveEcommerceRow } = await import("@/server/ecommerce/two-tab-portal");
    const storefrontDimRows = await db
      .select({
        globalSku: ecommerce_listings.global_sku,
        productName: ecommerce_listings.product_name,
        aluminumMsrp: ecommerce_listings.aluminum_msrp,
        syncToWoo: sku_mappings.sync_to_woo,
        hubLength: finished_goods_catalog.length,
        hubDepth: finished_goods_catalog.depth,
        hubHeight: finished_goods_catalog.height,
        hubWeight: finished_goods_catalog.weight,
        shipLengthIn: catalog_ship_profiles.length_in,
        shipWidthIn: catalog_ship_profiles.width_in,
        shipHeightIn: catalog_ship_profiles.height_in,
        shipWeightLb: catalog_ship_profiles.weight_lb,
      })
      .from(ecommerce_listings)
      .leftJoin(sku_mappings, eq(sku_mappings.global_sku, ecommerce_listings.global_sku))
      .leftJoin(
        finished_goods_catalog,
        eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku),
      )
      .leftJoin(
        catalog_ship_profiles,
        eq(catalog_ship_profiles.global_sku, ecommerce_listings.global_sku),
      )
      .where(isNull(ecommerce_listings.archived_at));

    const cleanDim = (legacyVal: string | null, shipVal: string | null) => {
      const t = legacyVal?.trim();
      if (t) return t;
      const s = shipVal?.trim();
      return s || null;
    };

    const storefrontRows = storefrontDimRows
      .filter((r) => {
        const msrpValue =
          r.aluminumMsrp != null && Number.isFinite(Number(r.aluminumMsrp))
            ? Number(r.aluminumMsrp)
            : null;
        return (
          isPhase1StorefrontRow({ globalSku: r.globalSku, msrpValue }) &&
          isLiveEcommerceRow({
            globalSku: r.globalSku,
            syncToWoo: Boolean(r.syncToWoo),
            productName: r.productName,
            msrpValue,
          })
        );
      })
      .map((r) => ({
        globalSku: r.globalSku,
        productName: r.productName,
        hubLength: cleanDim(r.hubLength, r.shipLengthIn),
        hubDepth: cleanDim(r.hubDepth, r.shipWidthIn),
        hubHeight: cleanDim(r.hubHeight, r.shipHeightIn),
        hubWeight: cleanDim(r.hubWeight, r.shipWeightLb),
      }));

    const dimsCensus = summarizeFreightDimsCensus({
      storefrontRows,
      rawSnapshotMissingCount: rawSnapshotMissingDimsCount,
    });
    const missingDimsSkuCount = dimsCensus.storefrontMissingCount;

    // Live quote probe drives connection color; dims census stays secondary in detail.
    // Raw snapshot totals never color the pill.
    const fedexLayer: StackLayerPill = {
      id: "fedex",
      label: formatFedExLtlPillLabel(missingDimsSkuCount),
      status: deriveFedExLtlLampStatus({
        quoteProbe: fedexQuoteProbe.kind,
        fedexConfigured,
        storefrontMissingCount: missingDimsSkuCount,
      }),
      detail: [
        fedexQuoteProbe.detail,
        fedexQuoteProbe.rateSource
          ? `rateSource=${fedexQuoteProbe.rateSource}`
          : null,
        formatFreightDimsHealthDetail(dimsCensus),
      ]
        .filter(Boolean)
        .join(" · "),
      errorSnippet: fedexQuoteProbe.fallbackReason ?? null,
      actions: [
        { id: "layer_recheck", label: "Re-check" },
        {
          id: "fedex_view_missing_dims",
          label: dimsCensus.censusBreakdownCta,
        },
      ],
    };

    const inngestLayer: StackLayerPill | null = dlq
      ? {
          id: "inngest_dlq",
          label: "Inngest",
          status:
            dlq.open === 0
              ? "Healthy"
              : dlq.unalerted > 0 || dlq.open >= 10
                ? "Action Required"
                : "Degraded",
          detail:
            dlq.open === 0
              ? "Healthy · 0 open DLQ"
              : `${dlq.open} open DLQ failure(s)${dlq.unalerted ? ` · ${dlq.unalerted} unalerted` : ""} · SuperAdmin read-only in /backoffice/notifications`,
          actions: undefined,
        }
      : null;

    const health: Omit<ExecutiveStackHealth, "openDlqCount"> & {
      openDlqCount?: number;
    } = {
      checkedAt,
      layers: [
        supabaseLayer,
        katanaLayer,
        qboLayer,
        wooLayer,
        ghlLayer,
        fedexLayer,
        ...(inngestLayer ? [inngestLayer] : []),
      ],
      heldOrderCount: snapshot.heldOrderRows.length,
      missingDimsSkuCount,
      rawSnapshotMissingDimsCount,
      missingDimsSkus: dimsCensus.storefrontMissingSkus,
      ...(dlq ? { openDlqCount: dlq.open } : {}),
      qboLedgerMode,
    };

    return { ok: true, health };
  } catch (error: unknown) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Executive stack health probe failed",
    };
  }
}

export type KatanaSyncActionOk = {
  ok: true;
  message: string;
  syncedItemsCount: number;
  lastSyncedAt: string;
  durationMs: number;
  rowCount?: number;
  clearedKeys?: string[];
};

/**
 * Inbound read-only Katana → Hub inventory pull (direct awaited).
 * NEVER gated by DOWNSTREAM_MUTATIONS (that flag only blocks outbound writes).
 */
export async function runKatanaSyncNowAction(): Promise<
  KatanaSyncActionOk | { ok: false; error: string }
> {
  const session = await getPimSession();
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const { syncKatanaInventoryNow } = await import("@/server/stock/showroom-snapshot");
    const { runWithKatanaPriorityLane } = await import("@/lib/katana");
    const result = await runWithKatanaPriorityLane(() => syncKatanaInventoryNow());
    if (!result.ok) return result;
    return {
      ok: true,
      message: `Synced ${result.syncedItemsCount} items from Katana · just now`,
      syncedItemsCount: result.syncedItemsCount,
      lastSyncedAt: result.lastSyncedAt,
      durationMs: result.durationMs,
      rowCount: result.syncedItemsCount,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Katana inbound inventory pull failed",
    };
  }
}

/** Reset wedged shared bucket/lock, then direct awaited inbound Hub inventory sync (GET). */
export async function resetKatanaBucketAndSyncAction(): Promise<
  KatanaSyncActionOk | { ok: false; error: string }
> {
  const session = await getPimSession();
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const { resetBucketAndSyncKatanaNow } = await import("@/server/stock/showroom-snapshot");
  const { runWithKatanaPriorityLane } = await import("@/lib/katana");
  // Inbound GET pull — must not be blocked by DOWNSTREAM_MUTATIONS=false.
  const result = await runWithKatanaPriorityLane(() =>
    resetBucketAndSyncKatanaNow({ resetBucket: true }),
  );
  if (!result.ok) return result;
  return {
    ok: true,
    message: `Bucket reset · synced ${result.syncedItemsCount} items from Katana · just now`,
    syncedItemsCount: result.syncedItemsCount,
    lastSyncedAt: result.lastSyncedAt,
    durationMs: result.durationMs,
    rowCount: result.syncedItemsCount,
    clearedKeys: result.clearedKeys,
  };
}

/** Live QBO CompanyInfo / token validity probe (never flips QBO_LEDGER_MODE). */
export async function verifyLiveQboTokenAction(): Promise<
  | { ok: true; message: string; companyName?: string }
  | { ok: false; error: string; reconnectRequired?: boolean }
> {
  const session = await getPimSession();
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const {
      createDefaultQboFetchDeps,
      qboFetchWithRefresh,
      QboAuthError,
    } = await import("@/server/integrations/qbo/token-refresh");
    const {
      getQboEnvironment,
      getQboTokenId,
      getQboBaseUrl,
    } = await import("@/server/integrations/qbo/client");
    const { getDb } = await import("@/server/db/client");
    const { qbo_auth_tokens } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");

    const qboEnv = getQboEnvironment();
    const targetId = getQboTokenId(qboEnv);
    const [tokenRow] = await getDb()
      .select({ realm_id: qbo_auth_tokens.realm_id, refresh_token: qbo_auth_tokens.refresh_token })
      .from(qbo_auth_tokens)
      .where(eq(qbo_auth_tokens.id, targetId))
      .limit(1);
    if (!tokenRow?.refresh_token) {
      return {
        ok: false,
        reconnectRequired: true,
        error: "No QBO refresh token stored — Reconnect Required.",
      };
    }
    if (!tokenRow.realm_id) {
      return {
        ok: false,
        reconnectRequired: true,
        error: "QBO realm missing — Reconnect Required.",
      };
    }
    const realmId = tokenRow.realm_id;
    const body = (await qboFetchWithRefresh(
      `/v3/company/${realmId}/companyinfo/${realmId}`,
      { method: "GET" },
      createDefaultQboFetchDeps({
        env: qboEnv,
        targetId,
        baseUrl: getQboBaseUrl(),
      }),
    )) as { CompanyInfo?: { CompanyName?: string } } | null;
    const companyName = body?.CompanyInfo?.CompanyName ?? "QuickBooks Company";
    return { ok: true, message: `Live QBO token valid · ${companyName}`, companyName };
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : "QBO verify failed — Reconnect Required";
    const reconnectRequired =
      (error instanceof Error && error.name === "QboAuthError") ||
      /401|auth|refresh|reconnect/i.test(msg);
    return { ok: false, reconnectRequired, error: msg };
  }
}

/**
 * PR #24 — Authenticated GET-only LIVE WOO VALUE hydration for the Edit drawer.
 * Never POST/PUT/DELETE against Woo.
 */
export async function getLiveWooProductForDrawerAction(input: {
  wooProductId?: number | string | null;
  globalSku?: string | null;
  /** Optional sku_mappings.woo_product_id when listing-side id is null on variation rows. */
  skuMappingWooProductId?: number | string | null;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      name: string | null;
      regularPrice: string | null;
      status: string | null;
      variationCount: number;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const {
      shapeLiveWooProductHydrate,
      resolveDrawerWooProductId,
      LIVE_WOO_HYDRATE_TIMEOUT_MS,
      withLiveWooHydrateTimeout,
    } = await import("@/server/ecommerce/drawer-live-woo-hydrate-pure");
    const { wooV3Fetch } = await import("@/server/woocommerce/woo-catalog-sync");

    const work = async () => {
      let productId = resolveDrawerWooProductId({
        listingWooProductId: input.wooProductId,
        skuMappingWooProductId: input.skuMappingWooProductId,
      });

      // Variation rows often have null listing woo id — resolve via sku_mappings.
      if (
        (productId == null || productId <= 0) &&
        input.globalSku?.trim()
      ) {
        const db = getDb();
        const mapRows = await db
          .select({ wooProductId: sku_mappings.woo_product_id })
          .from(sku_mappings)
          .where(eq(sku_mappings.global_sku, input.globalSku.trim().toUpperCase()))
          .limit(1);
        productId = resolveDrawerWooProductId({
          listingWooProductId: null,
          skuMappingWooProductId: mapRows[0]?.wooProductId ?? null,
        });
      }

      let raw: Record<string, unknown> | null = null;
      if (productId != null && productId > 0) {
        const res = await wooV3Fetch<Record<string, unknown>>(
          `/products/${productId}?_fields=id,name,regular_price,status,type,variations`,
        );
        if (res.data && typeof res.data === "object") {
          raw = res.data as Record<string, unknown>;
        }
      } else if (input.globalSku?.trim()) {
        const { fetchWooSnapshotForHubSku } = await import(
          "@/server/ecommerce/woo-row-discrepancy"
        );
        const snap = await fetchWooSnapshotForHubSku(input.globalSku.trim());
        if (snap?.wooProductId) {
          const res = await wooV3Fetch<Record<string, unknown>>(
            `/products/${snap.wooProductId}?_fields=id,name,regular_price,status,type,variations`,
          );
          if (res.data && typeof res.data === "object") {
            raw = res.data as Record<string, unknown>;
          }
        } else if (snap) {
          const shaped = shapeLiveWooProductHydrate({
            name: snap.name,
            regular_price: snap.regularPrice,
            status: null,
            variationCount: snap.variations?.length ?? 0,
          });
          return {
            ok: true as const,
            name: shaped.name,
            regularPrice: shaped.regularPrice,
            status: shaped.status,
            variationCount: shaped.variationCount,
          };
        }
      }

      if (!raw) {
        const shaped = shapeLiveWooProductHydrate(null);
        return {
          ok: true as const,
          name: shaped.name,
          regularPrice: shaped.regularPrice,
          status: shaped.status,
          variationCount: shaped.variationCount,
        };
      }

      const resolvedProductId =
        productId != null && productId > 0 ? productId : Number(raw.id);
      let variationCount = Array.isArray(raw.variations)
        ? raw.variations.length
        : 0;
      if (
        variationCount === 0 &&
        String(raw.type ?? "") === "variable" &&
        Number.isFinite(resolvedProductId) &&
        resolvedProductId > 0
      ) {
        const vars = await wooV3Fetch<unknown[]>(
          `/products/${resolvedProductId}/variations?per_page=100&_fields=id`,
        );
        variationCount = Array.isArray(vars.data) ? vars.data.length : 0;
      }

      const shaped = shapeLiveWooProductHydrate({
        name: typeof raw.name === "string" ? raw.name : null,
        regular_price:
          typeof raw.regular_price === "string" ||
          typeof raw.regular_price === "number"
            ? raw.regular_price
            : null,
        status: typeof raw.status === "string" ? raw.status : null,
        variationCount,
      });
      return {
        ok: true as const,
        name: shaped.name,
        regularPrice: shaped.regularPrice,
        status: shaped.status,
        variationCount: shaped.variationCount,
      };
    };

    const raced = await withLiveWooHydrateTimeout(
      work(),
      LIVE_WOO_HYDRATE_TIMEOUT_MS,
    );
    if (raced && typeof raced === "object" && "timedOut" in raced) {
      return { ok: false, error: "Live Woo GET timed out (8s)" };
    }
    return raced as
      | {
          ok: true;
          name: string | null;
          regularPrice: string | null;
          status: string | null;
          variationCount: number;
        }
      | { ok: false; error: string };
  } catch (error: unknown) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : "Live Woo GET hydrate failed",
    };
  }
}

export async function buildWooDiagnosticReportAction(
  embedToken?: string | null,
): Promise<
  { ok: true; report: string } | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const probe = await testWooConnection();
  const conn = resolveWooConnection();
  if (!conn.configured) {
    return { ok: false, error: conn.reason };
  }
  const report = buildWooDiagnosticReport({
    host: conn.host,
    httpStatus: probe.ok ? 200 : probe.httpStatus ?? 500,
    label: probe.ok ? "Connected" : probe.reason,
    snippet: probe.ok ? null : probe.snippet ?? null,
    checkedAt: new Date().toISOString(),
    sourceHost: "https://hub.ccpatio.com",
    endpointProbed: `https://${conn.host.replace(/^https?:\/\//, "")}/wp-json/wc/v3`,
    finishesStaged: 32,
    aluminumSkusStaged: 107,
  });
  return { ok: true, report };
}

/** Zero-side-effect RFC 6749 credential-pair probe (invalid_grant = valid pair). */
export async function verifyQboCredentialsPairAction(): Promise<
  | {
      ok: true;
      verdict: "valid_pair" | "mismatch" | "other";
      label: string;
      oauthError: string | null;
      secretSha256Prefix8: string;
    }
  | { ok: false; error: string }
> {
  const session = await getPimSession();
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const { probeQboCredentialPair } = await import("@/server/integrations/qbo/oauth");
    const result = await probeQboCredentialPair(process.env);
    return {
      ok: true,
      verdict: result.verdict,
      label: result.label,
      oauthError: result.oauthError,
      secretSha256Prefix8: result.secretSha256Prefix8,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "QBO credential pair probe failed",
    };
  }
}

/* ───────────────────── Katana Explicit Match Action ───────────────────── */

export async function saveKatanaExplicitMatchAction(input: {
  hubSku: string;
  targetKind: "product" | "finish" | "addon";
  katanaVariantId?: number | null;
  katanaSku?: string | null;
  katanaName?: string | null;
  clear?: boolean;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      hubSku: string;
      katanaVariantId: number | null;
      katanaMatchedSku: string | null;
      katanaMatchedName: string | null;
      katanaMatchLocked: boolean;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };

  const hubSku = input.hubSku.trim().toUpperCase();
  if (!hubSku) return { ok: false, error: "Hub SKU is required." };

  const isClear = input.clear === true;
  const katanaSku = isClear ? null : input.katanaSku?.trim().toUpperCase() || null;
  const katanaName = isClear ? null : input.katanaName?.trim() || null;
  const katanaVariantId = isClear
    ? null
    : input.katanaVariantId != null && Number.isFinite(Number(input.katanaVariantId))
      ? Number(input.katanaVariantId)
      : null;

  if (!isClear && (!katanaVariantId || !katanaSku)) {
    return { ok: false, error: "Select a Katana item (variant ID & SKU required)." };
  }

  try {
    const db = getDb();

    // Resolve target sku_mappings row (finishes may map via bridge keys e.g. DKT-AURA ↔ STN-DKT-AUR1.2)
    let targetMappingSku = hubSku;
    let [existingMapping] = await db
      .select({
        global_sku: sku_mappings.global_sku,
        katana_variant_id: sku_mappings.katana_variant_id,
        katana_matched_sku: sku_mappings.katana_matched_sku,
        katana_matched_name: sku_mappings.katana_matched_name,
        katana_match_locked: sku_mappings.katana_match_locked,
        katana_matched_at: sku_mappings.katana_matched_at,
        katana_matched_by: sku_mappings.katana_matched_by,
      })
      .from(sku_mappings)
      .where(eq(sku_mappings.global_sku, hubSku))
      .limit(1);

    if (!existingMapping && input.targetKind === "finish") {
      const { finishSkuLookupKeys } = await import("@/server/ecommerce/katana-ssot-bridge");
      const keys = finishSkuLookupKeys(hubSku);
      if (keys.length > 0) {
        const candidates = await db
          .select({
            global_sku: sku_mappings.global_sku,
            katana_variant_id: sku_mappings.katana_variant_id,
            katana_matched_sku: sku_mappings.katana_matched_sku,
            katana_matched_name: sku_mappings.katana_matched_name,
            katana_match_locked: sku_mappings.katana_match_locked,
            katana_matched_at: sku_mappings.katana_matched_at,
            katana_matched_by: sku_mappings.katana_matched_by,
          })
          .from(sku_mappings)
          .where(inArray(sku_mappings.global_sku, keys));
        if (candidates[0]) {
          existingMapping = candidates[0];
          targetMappingSku = candidates[0].global_sku;
        }
      }
    }

    let existingAddon:
      | {
          addon_sku: string;
          katana_variant_id: number | null;
          katana_matched_sku: string | null;
          katana_matched_name: string | null;
        }
      | undefined;
    if (input.targetKind === "addon") {
      const [row] = await db
        .select({
          addon_sku: ecommerce_storefront_addons.addon_sku,
          katana_variant_id: ecommerce_storefront_addons.katana_variant_id,
          katana_matched_sku: ecommerce_storefront_addons.katana_matched_sku,
          katana_matched_name: ecommerce_storefront_addons.katana_matched_name,
        })
        .from(ecommerce_storefront_addons)
        .where(eq(ecommerce_storefront_addons.addon_sku, hubSku))
        .limit(1);
      existingAddon = row;
    }

    if (!existingMapping && !existingAddon) {
      return { ok: false, error: `Hub SKU ${hubSku} was not found in sku_mappings or storefront add-ons.` };
    }

    const now = new Date();
    const aliasesCreated: Array<{ alias_sku: string; canonical_sku: string }> = [];

    if (existingMapping) {
      await db
        .update(sku_mappings)
        .set({
          ...(isClear ? {} : { katana_variant_id: katanaVariantId }),
          katana_matched_sku: katanaSku,
          katana_matched_name: katanaName,
          katana_match_locked: !isClear,
          katana_matched_at: isClear ? null : now,
          katana_matched_by: isClear ? null : session.email,
          updated_at: now,
          updated_by: session.email,
        })
        .where(eq(sku_mappings.global_sku, targetMappingSku));
    }

    if (existingAddon) {
      const [updatedAddon] = await db
        .update(ecommerce_storefront_addons)
        .set({
          ...(isClear ? {} : { katana_variant_id: katanaVariantId }),
          katana_matched_sku: katanaSku,
          katana_matched_name: katanaName,
          updated_at: now,
        })
        .where(eq(ecommerce_storefront_addons.addon_sku, hubSku))
        .returning();
      if (updatedAddon) {
        await syncAddonToSkuMappings(db, updatedAddon, session.email);
      }
    }

    // Safely upsert sku_aliases (katanaSku -> targetMappingSku) ONLY when katanaSku is not another active Hub canonical SKU
    if (!isClear && katanaSku && katanaSku !== targetMappingSku && existingMapping) {
      const [conflictingCanonical] = await db
        .select({ global_sku: sku_mappings.global_sku, is_active: sku_mappings.is_active })
        .from(sku_mappings)
        .where(eq(sku_mappings.global_sku, katanaSku))
        .limit(1);
      if (!conflictingCanonical || !conflictingCanonical.is_active) {
        const [existingAlias] = await db
          .select({ alias_sku: sku_aliases.alias_sku, canonical_sku: sku_aliases.canonical_sku })
          .from(sku_aliases)
          .where(eq(sku_aliases.alias_sku, katanaSku))
          .limit(1);
        if (!existingAlias) {
          await db
            .insert(sku_aliases)
            .values({
              alias_sku: katanaSku,
              canonical_sku: targetMappingSku,
              reason: `katana_explicit_match:${input.targetKind}`,
            })
            .onConflictDoNothing();
          aliasesCreated.push({ alias_sku: katanaSku, canonical_sku: targetMappingSku });
        }
      }
    }

    const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    await writePortalAuditEntry({
      actor: {
        email: session.email,
        label: resolvePortalActorLabel(session.email, session.name),
      },
      actionType: "katana_match_saved",
      entityType: input.targetKind,
      entityId: targetMappingSku,
      entitySku: targetMappingSku,
      summary: isClear
        ? `Cleared explicit Katana match lock for ${targetMappingSku}`
        : `Matched ${targetMappingSku} -> Katana ${katanaSku} (#${katanaVariantId})`,
      beforeState: {
        sku_mapping: existingMapping
          ? {
              ...existingMapping,
              katana_matched_at: existingMapping.katana_matched_at?.toISOString() ?? null,
            }
          : undefined,
        storefront_addon: existingAddon,
        aliases_created: aliasesCreated,
      },
      afterState: {
        hubSku: targetMappingSku,
        katanaVariantId: isClear ? existingMapping?.katana_variant_id ?? null : katanaVariantId,
        katanaMatchedSku: katanaSku,
        katanaMatchedName: katanaName,
        katanaMatchLocked: !isClear,
      },
      undoable: true,
    });

    revalidateShowroomMedia();
    revalidatePath("/embed/admin/master-catalog");

    return {
      ok: true,
      hubSku: targetMappingSku,
      katanaVariantId: isClear ? existingMapping?.katana_variant_id ?? null : katanaVariantId,
      katanaMatchedSku: katanaSku,
      katanaMatchedName: katanaName,
      katanaMatchLocked: !isClear,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Failed to save Katana match"),
    };
  }
}

/* ───────────────────── Mia Resolution Queue ───────────────────── */

export type MiaResolutionRow = {
  id: string;
  conflictType: string;
  skuA: string | null;
  skuB: string | null;
  finishKey: string | null;
  title: string;
  why: string;
  optionA: Record<string, unknown>;
  optionB: Record<string, unknown>;
  titleA?: string | null;
  titleB?: string | null;
  dimsA?: string | null;
  dimsB?: string | null;
  status: "open" | "resolved" | "dismissed";
  resolvedChoice: string | null;
  createdAt: string;
};

async function hydrateMiaResolutionRows(
  rawRows: Array<typeof mia_resolution_items.$inferSelect>,
): Promise<MiaResolutionRow[]> {
  if (rawRows.length === 0) return [];
  const db = getDb();
  const skus = Array.from(
    new Set(
      rawRows
        .flatMap((r) => [r.sku_a, r.sku_b])
        .filter((s): s is string => Boolean(s && s.trim()))
        .map((s) => s.trim().toUpperCase()),
    ),
  );

  const listingsBySku = new Map<
    string,
    Array<{
      globalSku: string;
      wooSku: string | null;
      productName: string;
      storefrontDisplayTitle: string | null;
      aluminumMsrp: string | null;
      collectionLabel: string;
    }>
  >();
  const mappingNameBySku = new Map<string, string>();

  if (skus.length > 0) {
    const [listingRows, mappingRows] = await Promise.all([
      db
        .select({
          globalSku: ecommerce_listings.global_sku,
          wooSku: ecommerce_listings.woo_sku,
          productName: ecommerce_listings.product_name,
          storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
          aluminumMsrp: ecommerce_listings.aluminum_msrp,
          collectionLabel: ecommerce_listings.collection_label,
        })
        .from(ecommerce_listings)
        .where(
          and(
            isNull(ecommerce_listings.archived_at),
            or(
              inArray(ecommerce_listings.global_sku, skus),
              inArray(ecommerce_listings.woo_sku, skus),
            ),
          ),
        ),
      db
        .select({
          sku: sku_mappings.global_sku,
          originalName: sku_mappings.original_name,
        })
        .from(sku_mappings)
        .where(inArray(sku_mappings.global_sku, skus)),
    ]);

    for (const l of listingRows) {
      const k1 = l.globalSku.trim().toUpperCase();
      const arr1 = listingsBySku.get(k1) ?? [];
      arr1.push(l);
      listingsBySku.set(k1, arr1);
      if (l.wooSku) {
        const k2 = l.wooSku.trim().toUpperCase();
        if (k2 !== k1) {
          const arr2 = listingsBySku.get(k2) ?? [];
          arr2.push(l);
          listingsBySku.set(k2, arr2);
        }
      }
    }
    for (const m of mappingRows) {
      if (m.originalName?.trim()) {
        mappingNameBySku.set(m.sku.trim().toUpperCase(), m.originalName.trim());
      }
    }
  }

  const pickOptionContext = (
    skuRaw: string | null,
    opt: Record<string, unknown>,
    otherOpt: Record<string, unknown>,
  ): { title: string | null; dims: string | null } => {
    const optTitle = opt.title ?? opt.display_name ?? opt.product_name;
    const optDims = opt.dimensions ?? opt.dims ?? opt.dimension_label;
    const sku = skuRaw?.trim().toUpperCase() ?? "";
    const candidates = sku ? listingsBySku.get(sku) ?? [] : [];
    const optPrice = Number(opt.aluminum_msrp ?? opt.storefront_msrp ?? opt.msrp ?? opt.price);
    const otherPrice = Number(
      otherOpt.aluminum_msrp ?? otherOpt.storefront_msrp ?? otherOpt.msrp ?? otherOpt.price,
    );

    let matched = candidates[0];
    if (candidates.length > 1 && Number.isFinite(optPrice)) {
      const exactPriceMatch = candidates.find(
        (c) => c.aluminumMsrp != null && Math.abs(Number(c.aluminumMsrp) - optPrice) < 0.02,
      );
      if (exactPriceMatch) {
        matched = exactPriceMatch;
      } else if (Number.isFinite(otherPrice)) {
        // When price A was edited (e.g. $599.99 -> $729.99) pick the listing not matching otherPrice
        const nonOther = candidates.find(
          (c) => c.aluminumMsrp != null && Math.abs(Number(c.aluminumMsrp) - otherPrice) >= 0.02,
        );
        if (nonOther) matched = nonOther;
      }
    }

    const rawTitle =
      (typeof optTitle === "string" && optTitle.trim()) ||
      matched?.storefrontDisplayTitle?.trim() ||
      matched?.productName?.trim() ||
      (sku ? mappingNameBySku.get(sku) : null) ||
      null;
    const cleanTitle = rawTitle ? storefrontDisplayTitle(rawTitle) || rawTitle : null;
    const dims =
      typeof optDims === "string" && optDims.trim()
        ? optDims.trim()
        : null;
    return { title: cleanTitle, dims };
  };

  return rawRows.map((r) => {
    const a = pickOptionContext(r.sku_a, r.option_a, r.option_b);
    const b = pickOptionContext(r.sku_b, r.option_b, r.option_a);
    return {
      id: r.id,
      conflictType: r.conflict_type,
      skuA: r.sku_a,
      skuB: r.sku_b,
      finishKey: r.finish_key,
      title: r.title,
      why: r.why,
      optionA: r.option_a,
      optionB: r.option_b,
      titleA: a.title,
      titleB: b.title,
      dimsA: a.dims,
      dimsB: b.dims,
      status: r.status,
      resolvedChoice: r.resolved_choice,
      createdAt: r.created_at.toISOString(),
    };
  });
}

export async function listOpenMiaResolutions(
  embedToken?: string | null,
): Promise<
  { ok: true; items: MiaResolutionRow[] } | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(mia_resolution_items)
      .where(eq(mia_resolution_items.status, "open"))
      .orderBy(desc(mia_resolution_items.created_at))
      .limit(100);
    return {
      ok: true,
      items: await hydrateMiaResolutionRows(rows),
    };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : "Failed to load Mia resolutions" };
  }
}

export async function listResolvedMiaResolutions(
  embedToken?: string | null,
): Promise<
  { ok: true; items: MiaResolutionRow[] } | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(mia_resolution_items)
      .where(eq(mia_resolution_items.status, "resolved"))
      .orderBy(desc(mia_resolution_items.updated_at))
      .limit(200);
    return {
      ok: true,
      items: await hydrateMiaResolutionRows(rows),
    };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : "Failed to load resolved Mia resolutions" };
  }
}

export async function resolveMiaConflict(input: {
  id: string;
  choice: "a" | "b" | "c";
  embedToken?: string | null;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const db = getDb();
    const [row] = await db
      .select()
      .from(mia_resolution_items)
      .where(eq(mia_resolution_items.id, input.id))
      .limit(1);
    if (!row) return { ok: false, error: "Resolution item not found." };
    if (row.status !== "open") return { ok: false, error: "Already resolved." };

    const beforeSnapshot = {
      mia_resolution_item: {
        id: row.id,
        status: row.status,
        resolved_choice: row.resolved_choice,
        resolved_by: row.resolved_by,
        resolved_at: row.resolved_at?.toISOString() ?? null,
        before_snapshot: row.before_snapshot,
      },
      aliases_created: [] as Array<{ alias_sku: string; canonical_sku: string }>,
      listings: [] as Array<{
        id: string;
        global_sku: string;
        woo_sku: string | null;
        aluminum_msrp: string | null;
      }>,
    };

    // Choice C = keep both prices, dismiss alert — no sku_aliases or price overwrite.
    if (input.choice !== "c") {
      const loserSku = input.choice === "a" ? row.sku_b : row.sku_a;
      const winnerSku = input.choice === "a" ? row.sku_a : row.sku_b;
      if (loserSku && winnerSku && loserSku !== winnerSku) {
        await db
          .insert(sku_aliases)
          .values({
            alias_sku: loserSku,
            canonical_sku: winnerSku,
            reason: `mia_resolution:${row.conflict_type}:${row.id}`,
          })
          .onConflictDoNothing();
        beforeSnapshot.aliases_created.push({ alias_sku: loserSku, canonical_sku: winnerSku });
      }

      const winnerOption = input.choice === "a" ? row.option_a : row.option_b;
      const chosenPriceRaw =
        winnerOption?.aluminum_msrp ??
        winnerOption?.storefront_msrp ??
        winnerOption?.msrp ??
        winnerOption?.price;
      const chosenPrice = Number(chosenPriceRaw);
      const affectedSkus = Array.from(
        new Set([winnerSku, loserSku].filter((s): s is string => Boolean(s && s.trim()))),
      );
      if (Number.isFinite(chosenPrice) && chosenPrice > 0 && affectedSkus.length > 0) {
        try {
          await requireAdminPriceEditAccess(input.embedToken);
        } catch (err) {
          return {
            ok: false,
            error:
              err instanceof AdminPriceGuardError
                ? err.message
                : "Forbidden: Only Hub Admin / SuperAdmin may overwrite listing prices.",
          };
        }
        const matchingListings = await db
          .select({
            id: ecommerce_listings.id,
            global_sku: ecommerce_listings.global_sku,
            woo_sku: ecommerce_listings.woo_sku,
            aluminum_msrp: ecommerce_listings.aluminum_msrp,
          })
          .from(ecommerce_listings)
          .where(
            and(
              isNull(ecommerce_listings.archived_at),
              or(
                inArray(ecommerce_listings.global_sku, affectedSkus),
                inArray(ecommerce_listings.woo_sku, affectedSkus),
              ),
            ),
          );
        if (matchingListings.length > 0) {
          beforeSnapshot.listings = matchingListings;
          const nextPriceStr = chosenPrice.toFixed(2);
          await db
            .update(ecommerce_listings)
            .set({
              aluminum_msrp: nextPriceStr,
              updated_at: new Date(),
              version: sql`${ecommerce_listings.version} + 1`,
            })
            .where(
              inArray(
                ecommerce_listings.id,
                matchingListings.map((m) => m.id),
              ),
            );
        }
      }
    }

    await db
      .update(mia_resolution_items)
      .set({
        status: "resolved",
        resolved_choice: input.choice,
        resolved_by: session.email,
        resolved_at: new Date(),
        before_snapshot: beforeSnapshot,
        updated_at: new Date(),
      })
      .where(eq(mia_resolution_items.id, input.id));

    const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    await writePortalAuditEntry({
      actor: {
        email: session.email,
        label: resolvePortalActorLabel(session.email, session.name),
      },
      actionType: "mia_resolution_applied",
      entityType: "resolution",
      entityId: row.id,
      entitySku: row.sku_a ?? row.sku_b ?? null,
      summary: `Resolved ${row.title} — chose option ${input.choice.toUpperCase()}${input.choice === "c" ? " (keep both prices)" : ""}`,
      beforeState: beforeSnapshot,
      afterState: {
        resolved_choice: input.choice,
        resolved_by: session.email,
      },
      undoable: true,
    });

    revalidatePath("/embed/admin/master-catalog");
    return { ok: true };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : "Failed to resolve conflict" };
  }
}

export async function reopenMiaResolution(input: {
  id: string;
  embedToken?: string | null;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const db = getDb();
    const [row] = await db
      .select()
      .from(mia_resolution_items)
      .where(eq(mia_resolution_items.id, input.id))
      .limit(1);
    if (!row) return { ok: false, error: "Resolution item not found." };
    if (row.status === "open") return { ok: false, error: "Already open." };

    await db
      .update(mia_resolution_items)
      .set({
        status: "open",
        resolved_choice: null,
        resolved_by: null,
        resolved_at: null,
        updated_at: new Date(),
      })
      .where(eq(mia_resolution_items.id, input.id));

    const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    await writePortalAuditEntry({
      actor: {
        email: session.email,
        label: resolvePortalActorLabel(session.email, session.name),
      },
      actionType: "mia_resolution_reopened",
      entityType: "resolution",
      entityId: row.id,
      entitySku: row.sku_a ?? row.sku_b ?? null,
      summary: `Reopened ${row.title} (was: option ${(row.resolved_choice ?? "?").toUpperCase()})`,
      beforeState: {
        mia_resolution_item: {
          id: row.id,
          status: row.status,
          resolved_choice: row.resolved_choice,
          resolved_by: row.resolved_by,
          resolved_at: row.resolved_at?.toISOString() ?? null,
        },
      },
      afterState: { status: "open" },
      undoable: false,
    });

    revalidatePath("/embed/admin/master-catalog");
    return { ok: true };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : "Failed to reopen resolution" };
  }
}

/* ───────────────────── Storefront Add-Ons Registry (Strike E / WS2) ───────────────────── */

async function syncAddonToSkuMappings(
  db: ReturnType<typeof getDb>,
  addon: typeof ecommerce_storefront_addons.$inferSelect,
  actorEmail: string,
): Promise<void> {
  const upper = addon.addon_sku.trim().toUpperCase();
  const itemType = upper === "ADD-QDR-COR" ? "service" : "finished_good";
  const productOrigin = upper.startsWith("FIN-")
    ? "manufactured"
    : upper.startsWith("3P-")
      ? "third_party"
      : null;
  await db
    .insert(sku_mappings)
    .values({
      global_sku: upper,
      product_origin: productOrigin,
      category: "storefront_addon",
      item_type: itemType,
      original_name: addon.display_name,
      source_file: "storefront_addons_portal",
      is_active: addon.is_active,
      sync_to_woo: false,
      katana_variant_id: addon.katana_variant_id ?? null,
      katana_matched_sku: addon.katana_matched_sku ?? null,
      katana_matched_name: addon.katana_matched_name ?? null,
      katana_match_locked: Boolean(addon.katana_variant_id && addon.katana_matched_sku),
      attributes: { web_sellable: true, storefront_addon: true },
      updated_at: new Date(),
      updated_by: actorEmail,
    })
    .onConflictDoUpdate({
      target: sku_mappings.global_sku,
      set: {
        is_active: addon.is_active,
        item_type: itemType,
        original_name: addon.display_name,
        katana_variant_id: addon.katana_variant_id ?? null,
        katana_matched_sku: addon.katana_matched_sku ?? null,
        katana_matched_name: addon.katana_matched_name ?? null,
        attributes: sql`COALESCE(${sku_mappings.attributes}, '{}'::jsonb) || '{"web_sellable": true, "storefront_addon": true}'::jsonb`,
        updated_at: new Date(),
        updated_by: actorEmail,
      },
    });
}

function toStorefrontAddonView(
  a: typeof ecommerce_storefront_addons.$inferSelect,
): StorefrontAddonView {
  return {
    addonSku: a.addon_sku,
    displayName: a.display_name,
    description: a.description,
    priceDelta: Number(a.price_delta ?? 0),
    pricingMode: normalizePricingMode(
      (a as { pricing_mode?: string | null }).pricing_mode,
      a.addon_sku,
    ),
    applicableArchetypes: Array.isArray(a.applicable_archetypes) ? a.applicable_archetypes : [],
    katanaVariantId: a.katana_variant_id != null ? Number(a.katana_variant_id) : null,
    katanaMatchedSku: a.katana_matched_sku ?? null,
    katanaMatchedName: a.katana_matched_name ?? null,
    imageUrl: a.image_url ?? null,
    model3dGlbUrl: a.model_3d_glb_url ?? null,
    model3dUsdzUrl: a.model_3d_usdz_url ?? null,
    isActive: a.is_active,
    sortOrder: a.sort_order,
    updatedAt: a.updated_at.toISOString(),
  };
}

function normalizeOptionalMediaUrl(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (!/^https?:\/\//i.test(trimmed) && !trimmed.startsWith("/")) {
    return trimmed; // allow relative vault paths
  }
  return trimmed;
}

export async function listStorefrontAddonsAction(
  embedToken?: string | null,
): Promise<
  { ok: true; addons: StorefrontAddonView[] } | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(ecommerce_storefront_addons)
      .orderBy(asc(ecommerce_storefront_addons.sort_order), asc(ecommerce_storefront_addons.addon_sku));
    return {
      ok: true,
      addons: rows
        .filter((r) => !isRemovedStorefrontAddon(r.addon_sku))
        .map(toStorefrontAddonView),
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Failed to load storefront add-ons",
    };
  }
}

/**
 * Insert only missing legacy top add-ons. Existing rows, including inactive rows,
 * are never updated or reactivated.
 */
export async function seedMissingTopStorefrontAddonsAction(
  embedToken?: string | null,
): Promise<
  | { ok: true; insertedCount: number; insertedSkus: string[] }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (
    !canEditCatalogMerchandising({
      email: session.email,
      role: session.ghl_role,
      embedSession: isEmbedPrincipal(session),
      partnerSession: isPartnerSession(session),
    })
  ) {
    return { ok: false, error: "Forbidden: catalog merchandising edit denied." };
  }

  try {
    const db = getDb();
    const inserted = await db
      .insert(ecommerce_storefront_addons)
      .values(topAddonMigrationSeedRows())
      .onConflictDoNothing({
        target: ecommerce_storefront_addons.addon_sku,
      })
      .returning();

    for (const addon of inserted) {
      await syncAddonToSkuMappings(db, addon, session.email);
    }

    revalidatePath("/embed/admin/master-catalog");
    revalidatePath("/partner/primeview-handoff");
    return {
      ok: true,
      insertedCount: inserted.length,
      insertedSkus: inserted.map((row) => row.addon_sku),
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Failed to seed missing storefront add-ons"),
    };
  }
}

export async function saveStorefrontAddonAction(input: {
  addonSku: string;
  displayName: string;
  description?: string;
  priceDelta: number | string;
  applicableArchetypes: string[];
  /** When omitted on update, preserves the existing Active flag (never force-on). */
  isActive?: boolean;
  sortOrder?: number;
  pricingMode?: string | null;
  imageUrl?: string | null;
  model3dGlbUrl?: string | null;
  model3dUsdzUrl?: string | null;
  /** When updating an existing add-on, must match the row SKU — renames are rejected. */
  expectedAddonSku?: string | null;
  embedToken?: string | null;
}): Promise<
  { ok: true; addon: StorefrontAddonView } | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (
    !canEditCatalogMerchandising({
      email: session.email,
      role: session.ghl_role,
      embedSession: isEmbedPrincipal(session),
      partnerSession: isPartnerSession(session),
    })
  ) {
    return { ok: false, error: "Forbidden: catalog merchandising edit denied." };
  }

  const addonSku = input.addonSku.trim().toUpperCase();
  const displayName = input.displayName.trim();
  const priceNum = Number(String(input.priceDelta ?? 0).replace(/[^0-9.-]+/g, ""));
  const pricingMode = normalizePricingMode(input.pricingMode, addonSku);
  const imageUrl =
    "imageUrl" in input
      ? normalizeOptionalMediaUrl(input.imageUrl)
      : undefined;
  const model3dGlbUrl =
    "model3dGlbUrl" in input
      ? normalizeOptionalMediaUrl(input.model3dGlbUrl)
      : undefined;
  const model3dUsdzUrl =
    "model3dUsdzUrl" in input
      ? normalizeOptionalMediaUrl(input.model3dUsdzUrl)
      : undefined;
  if (!addonSku || !/^[A-Z0-9][A-Z0-9-]{2,48}$/.test(addonSku)) {
    return { ok: false, error: "Enter a valid Add-On SKU (letters, numbers, hyphens)." };
  }
  if (isRemovedStorefrontAddon(addonSku)) {
    return {
      ok: false,
      error: `${addonSku} has been retired and cannot be created or reactivated.`,
    };
  }
  if (!displayName) {
    return { ok: false, error: "Display name is required." };
  }
  if (!Number.isFinite(priceNum) || priceNum < 0) {
    return { ok: false, error: "Price delta must be a non-negative number." };
  }
  if (
    detectsImmutableSkuMutation({
      existingSku: input.expectedAddonSku ?? "",
      attemptedSku: addonSku,
    })
  ) {
    return {
      ok: false,
      error: "Add-on SKUs are immutable — create a new add-on instead of renaming.",
    };
  }

  try {
    const db = getDb();
    const [existing] = await db
      .select()
      .from(ecommerce_storefront_addons)
      .where(eq(ecommerce_storefront_addons.addon_sku, addonSku))
      .limit(1);

    // Guard #4 (P0-3): Setting or changing storefront add-on price_delta is strictly Admin/SuperAdmin-only
    const isCreatingWithPrice = !existing;
    const isChangingPrice =
      Boolean(existing) &&
      hasPriceValueChanged(existing.price_delta, priceNum.toFixed(2));
    if (isCreatingWithPrice || isChangingPrice) {
      try {
        await requireAdminPriceEditAccess(input.embedToken);
      } catch (err: unknown) {
        return {
          ok: false,
          error:
            err instanceof AdminPriceGuardError
              ? err.message
              : "Forbidden: Only Hub Admin / SuperAdmin may set or modify add-on pricing.",
        };
      }
    }

    const archetypes = [...new Set(input.applicableArchetypes.map((s) => s.trim().toLowerCase()).filter(Boolean))];
    const sortOrder =
      input.sortOrder != null && Number.isFinite(Number(input.sortOrder))
        ? Math.floor(Number(input.sortOrder))
        : existing?.sort_order ?? 100;

    const resolvedImageUrl =
      imageUrl !== undefined ? imageUrl : (existing?.image_url ?? null);
    const resolvedGlb =
      model3dGlbUrl !== undefined
        ? model3dGlbUrl
        : (existing?.model_3d_glb_url ?? null);
    const resolvedUsdz =
      model3dUsdzUrl !== undefined
        ? model3dUsdzUrl
        : (existing?.model_3d_usdz_url ?? null);
    const resolvedIsActive =
      input.isActive !== undefined
        ? Boolean(input.isActive)
        : (existing?.is_active ?? true);

    // Upsert by PK — addon_sku is never rewritten on conflict (immutable identity).
    const [saved] = await db
      .insert(ecommerce_storefront_addons)
      .values({
        addon_sku: addonSku,
        display_name: displayName,
        description: (input.description ?? "").trim(),
        price_delta: priceNum.toFixed(2),
        pricing_mode: pricingMode,
        applicable_archetypes: archetypes,
        image_url: resolvedImageUrl,
        model_3d_glb_url: resolvedGlb,
        model_3d_usdz_url: resolvedUsdz,
        is_active: resolvedIsActive,
        sort_order: sortOrder,
        updated_at: new Date(),
      })
      .onConflictDoUpdate({
        target: ecommerce_storefront_addons.addon_sku,
        set: {
          display_name: displayName,
          description: (input.description ?? "").trim(),
          price_delta: priceNum.toFixed(2),
          pricing_mode: pricingMode,
          applicable_archetypes: archetypes,
          image_url: resolvedImageUrl,
          model_3d_glb_url: resolvedGlb,
          model_3d_usdz_url: resolvedUsdz,
          is_active: resolvedIsActive,
          sort_order: sortOrder,
          updated_at: new Date(),
        },
      })
      .returning();

    if (!saved) return { ok: false, error: "Failed to save storefront add-on." };
    await syncAddonToSkuMappings(db, saved, session.email);

    try {
      const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
        "@/server/ecommerce/portal-audit-log"
      );
      await writePortalAuditEntry({
        actor: {
          email: session.email,
          label: resolvePortalActorLabel(session.email, session.name),
        },
        actionType: "storefront_addon_saved",
        entityType: "addon",
        entityId: addonSku,
        entitySku: addonSku,
        summary: existing
          ? `Updated add-on ${addonSku} (${displayName}, +$${priceNum.toFixed(2)}${pricingMode === "per_arm" ? "/arm" : ""})`
          : `Created add-on ${addonSku} (${displayName}, +$${priceNum.toFixed(2)}${pricingMode === "per_arm" ? "/arm" : ""})`,
        beforeState: existing
          ? {
              storefront_addons: [
                {
                  addon_sku: existing.addon_sku,
                  display_name: existing.display_name,
                  description: existing.description,
                  price_delta: existing.price_delta,
                  pricing_mode: (existing as { pricing_mode?: string }).pricing_mode,
                  applicable_archetypes: existing.applicable_archetypes,
                  is_active: existing.is_active,
                  sort_order: existing.sort_order,
                  image_url: existing.image_url,
                  model_3d_glb_url: existing.model_3d_glb_url,
                  model_3d_usdz_url: existing.model_3d_usdz_url,
                },
              ],
            }
          : { created_addon_sku: addonSku },
        afterState: {
          addon_sku: saved.addon_sku,
          display_name: saved.display_name,
          price_delta: saved.price_delta,
          pricing_mode: pricingMode,
          applicable_archetypes: saved.applicable_archetypes,
          is_active: saved.is_active,
          image_url: saved.image_url,
          model_3d_glb_url: saved.model_3d_glb_url,
          model_3d_usdz_url: saved.model_3d_usdz_url,
        },
        undoable: true,
      });
    } catch {
      // Audit logging should never block save
    }

    revalidatePath("/embed/admin/master-catalog");
    revalidatePath("/partner/primeview-handoff");
    return { ok: true, addon: toStorefrontAddonView(saved) };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Failed to save storefront add-on"),
    };
  }
}

/** One-click Active / storefront visibility toggle (does not delete the add-on). */
export async function setStorefrontAddonActiveFlagAction(input: {
  addonSku: string;
  isActive: boolean;
  embedToken?: string | null;
}): Promise<
  { ok: true; addon: StorefrontAddonView } | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (
    !canEditCatalogMerchandising({
      email: session.email,
      role: session.ghl_role,
      embedSession: isEmbedPrincipal(session),
      partnerSession: isPartnerSession(session),
    })
  ) {
    return { ok: false, error: "Forbidden: catalog merchandising edit denied." };
  }

  const addonSku = input.addonSku.trim().toUpperCase();
  if (!addonSku) return { ok: false, error: "Add-On SKU is required." };
  if (input.isActive && isRemovedStorefrontAddon(addonSku)) {
    return {
      ok: false,
      error: `${addonSku} has been retired and cannot be reactivated.`,
    };
  }

  try {
    const db = getDb();
    const [existing] = await db
      .select()
      .from(ecommerce_storefront_addons)
      .where(eq(ecommerce_storefront_addons.addon_sku, addonSku))
      .limit(1);
    if (!existing) return { ok: false, error: `Unknown add-on ${addonSku}` };

    const [saved] = await db
      .update(ecommerce_storefront_addons)
      .set({ is_active: Boolean(input.isActive), updated_at: new Date() })
      .where(eq(ecommerce_storefront_addons.addon_sku, addonSku))
      .returning();
    if (!saved) return { ok: false, error: "Failed to update add-on Active flag." };

    if (!input.isActive) {
      const listings = await db
        .select({
          id: ecommerce_listings.id,
          assignedAddons: ecommerce_listings.assigned_addons,
        })
        .from(ecommerce_listings)
        .where(isNull(ecommerce_listings.archived_at));
      for (const row of listings) {
        const current = Array.isArray(row.assignedAddons) ? row.assignedAddons : [];
        const next = current.map((e) =>
          e.addonSku.trim().toUpperCase() === addonSku
            ? { ...e, enabled: false }
            : e,
        );
        if (JSON.stringify(current) === JSON.stringify(next)) continue;
        await db
          .update(ecommerce_listings)
          .set({ assigned_addons: next, updated_at: new Date() })
          .where(eq(ecommerce_listings.id, row.id));
      }
    }

    try {
      const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
        "@/server/ecommerce/portal-audit-log"
      );
      await writePortalAuditEntry({
        actor: {
          email: session.email,
          label: resolvePortalActorLabel(session.email, session.name),
        },
        actionType: "storefront_addon_saved",
        entityType: "addon",
        entityId: addonSku,
        entitySku: addonSku,
        summary: input.isActive
          ? `Activated storefront add-on ${addonSku}`
          : `Deactivated storefront add-on ${addonSku} (hidden from Woo feed)`,
        beforeState: {
          storefront_addons: [
            {
              addon_sku: existing.addon_sku,
              is_active: existing.is_active,
              display_name: existing.display_name,
            },
          ],
        },
        afterState: {
          addon_sku: saved.addon_sku,
          is_active: saved.is_active,
        },
        undoable: true,
      });
    } catch {
      // Audit must never block toggle
    }

    revalidatePath("/embed/admin/master-catalog");
    return { ok: true, addon: toStorefrontAddonView(saved) };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Failed to toggle add-on Active flag"),
    };
  }
}

export async function applyAddonToArchetypeProductsAction(input: {
  addonSku: string;
  archetypes: string[];
  embedToken?: string | null;
}): Promise<{ ok: true; updatedCount: number } | { ok: false; error: string }> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const addonSku = input.addonSku.trim().toUpperCase();
  const targetArchs = new Set(input.archetypes.map((s) => s.trim().toLowerCase()).filter(Boolean));
  if (!addonSku) return { ok: false, error: "Add-On SKU is required." };
  if (targetArchs.size === 0) return { ok: false, error: "Select at least one applicable archetype." };

  try {
    const db = getDb();
    const rows = await db
      .select({
        id: ecommerce_listings.id,
        globalSku: ecommerce_listings.global_sku,
        productName: ecommerce_listings.product_name,
        collectionLabel: ecommerce_listings.collection_label,
        productArchetype: ecommerce_listings.product_archetype,
        assignedAddons: ecommerce_listings.assigned_addons,
      })
      .from(ecommerce_listings)
      .where(isNull(ecommerce_listings.archived_at));

    const beforeListings: Array<{
      id: string;
      global_sku: string;
      assigned_addons: AssignedAddonEntry[];
    }> = [];
    let updatedCount = 0;

    for (const row of rows) {
      const rawArch =
        row.productArchetype ||
        inferProductArchetype({
          productName: row.productName,
          globalSku: row.globalSku,
          collectionLabel: row.collectionLabel,
        });
      const norm = normalizeArchetypeForAddons(rawArch, row.globalSku, row.productName);
      if (!norm || !targetArchs.has(norm)) continue;

      const current = Array.isArray(row.assignedAddons) ? row.assignedAddons : [];
      const alreadyEnabled = current.some(
        (e) => e.addonSku.trim().toUpperCase() === addonSku && e.enabled === true,
      );
      if (alreadyEnabled) continue;

      const merged = mergeAssignedAddonsForBulkApply(current, addonSku);
      beforeListings.push({
        id: row.id,
        global_sku: row.globalSku,
        assigned_addons: current,
      });
      await db
        .update(ecommerce_listings)
        .set({ assigned_addons: merged, updated_at: new Date() })
        .where(eq(ecommerce_listings.id, row.id));
      updatedCount += 1;
    }

    if (updatedCount > 0) {
      try {
        const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
          "@/server/ecommerce/portal-audit-log"
        );
        await writePortalAuditEntry({
          actor: {
            email: session.email,
            label: resolvePortalActorLabel(session.email, session.name),
          },
          actionType: "storefront_addon_bulk_applied",
          entityType: "addon",
          entityId: addonSku,
          entitySku: addonSku,
          summary: `Enabled add-on ${addonSku} on ${updatedCount} matching (${[...targetArchs].join(", ")}) products`,
          beforeState: { listings: beforeListings },
          afterState: { addon_sku: addonSku, archetypes: [...targetArchs], updatedCount },
          undoable: true,
        });
      } catch {
        // never block
      }
    }

    revalidatePath("/embed/admin/master-catalog");
    return { ok: true, updatedCount };
  } catch (error: unknown) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Bulk add-on apply failed",
    };
  }
}

/* ───────────────────── Customer product documents ───────────────────── */

function toCustomerDocumentRecord(
  // 0071 core columns only (pre-0097 safe; ADR-2c.3 / Phase 4 Stage 4 R1).
  row: EcommerceCustomerDocumentCoreRow,
  assignedSkus: string[],
): CustomerDocumentRecord {
  return {
    id: row.id,
    title: row.title,
    documentType: normalizeCustomerDocumentType(row.document_type),
    storagePath: row.storage_path,
    originalFilename: row.original_filename,
    contentType: row.content_type,
    byteSize: row.byte_size,
    sortOrder: row.sort_order,
    isPublished: row.is_published,
    applicableTags: Array.isArray(row.applicable_tags) ? row.applicable_tags : [],
    applicableCategories: Array.isArray(row.applicable_categories)
      ? row.applicable_categories
      : [],
    assignedSkus,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

async function loadCustomerDocumentRecords(
  db: ReturnType<typeof getDb>,
): Promise<CustomerDocumentRecord[]> {
  const [docs, links] = await Promise.all([
    db
      .select(CUSTOMER_DOC_CORE_COLUMNS)
      .from(ecommerce_customer_documents)
      .orderBy(
        asc(ecommerce_customer_documents.sort_order),
        asc(ecommerce_customer_documents.title),
      ),
    db.select().from(ecommerce_customer_document_products),
  ]);
  const byDoc = new Map<string, string[]>();
  for (const link of links) {
    const list = byDoc.get(link.document_id) ?? [];
    list.push(link.global_sku);
    byDoc.set(link.document_id, list);
  }
  return docs.map((d) => toCustomerDocumentRecord(d, byDoc.get(d.id) ?? []));
}

export async function listCustomerDocumentsAction(
  embedToken?: string | null,
): Promise<
  { ok: true; documents: CustomerDocumentRecord[] } | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const documents = await loadCustomerDocumentRecords(getDb());
    return { ok: true, documents };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Failed to load product documents"),
    };
  }
}

export async function listCustomerDocumentsForProductAction(input: {
  globalSku: string;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      documents: CustomerDocumentRecord[];
      applicable: ResolvedCustomerDocument[];
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const globalSku = input.globalSku.trim().toUpperCase();
  if (!globalSku) return { ok: false, error: "SKU is required." };
  try {
    const db = getDb();
    const documents = await loadCustomerDocumentRecords(db);
    const [listing] = await db
      .select({
        tags: ecommerce_listings.tags,
        collectionLabel: ecommerce_listings.collection_label,
        drawingSection: ecommerce_listings.drawing_section,
        productArchetype: ecommerce_listings.product_archetype,
      })
      .from(ecommerce_listings)
      .where(eq(ecommerce_listings.global_sku, globalSku))
      .limit(1);
    const applicableDocs = filterDocumentsForProduct(documents, {
      globalSku,
      tags: listing?.tags ?? [],
      collectionLabel: listing?.collectionLabel ?? null,
      drawingSection: listing?.drawingSection ?? null,
      productArchetype: listing?.productArchetype ?? null,
    });
    return {
      ok: true,
      documents,
      applicable: serializeDocumentsForWooFeed(applicableDocs, resolveHubPublicOrigin()),
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Failed to load product documents"),
    };
  }
}

export async function presignCustomerDocumentUploadAction(input: {
  filename: string;
  byteSize: number;
  contentType?: string | null;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      documentId: string;
      bucket: string;
      path: string;
      signedUrl: string;
      token: string;
      contentType: string;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (typeof input.byteSize !== "number" || !Number.isFinite(input.byteSize) || input.byteSize <= 0) {
    return { ok: false, error: "File size is required." };
  }
  if (input.byteSize > CUSTOMER_DOCUMENT_MAX_BYTES) {
    return { ok: false, error: "PDF exceeds the 25MB limit." };
  }
  const documentId = randomUUID();
  const plan = planCustomerDocumentStoragePath({
    documentId,
    filename: input.filename,
  });
  if (!plan.ok) return { ok: false, error: plan.reason };
  try {
    const signed = await createSignedUploadUrlUpsert(PRODUCT_DOCUMENTS_BUCKET, plan.path);
    return {
      ok: true,
      documentId,
      bucket: PRODUCT_DOCUMENTS_BUCKET,
      path: plan.path,
      signedUrl: signed.signedUrl,
      token: signed.token,
      contentType: plan.contentType,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Could not prepare document upload"),
    };
  }
}

export async function confirmCustomerDocumentUploadAction(input: {
  documentId: string;
  storagePath: string;
  title: string;
  documentType: string;
  originalFilename: string;
  byteSize: number;
  sortOrder?: number | null;
  isPublished?: boolean;
  assignGlobalSkus?: string[];
  applicableTags?: string[];
  applicableCategories?: string[];
  embedToken?: string | null;
}): Promise<
  { ok: true; document: CustomerDocumentRecord } | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };

  const documentId = input.documentId.trim().toLowerCase();
  const title = input.title.trim();
  const documentType = normalizeCustomerDocumentType(input.documentType);
  const originalFilename = input.originalFilename.trim();
  const storagePath = input.storagePath.trim();
  const byteSize = Math.max(0, Math.floor(Number(input.byteSize) || 0));

  if (!/^[0-9a-f-]{36}$/.test(documentId)) {
    return { ok: false, error: "Invalid document id." };
  }
  if (!title) return { ok: false, error: "Document title is required." };
  if (!originalFilename.toLowerCase().endsWith(".pdf")) {
    return { ok: false, error: "Only PDF documents are supported." };
  }
  const plan = planCustomerDocumentStoragePath({
    documentId,
    filename: originalFilename,
  });
  if (!plan.ok) return { ok: false, error: plan.reason };
  if (storagePath !== plan.path && !storagePath.startsWith(`customer-docs/${documentId}/`)) {
    return { ok: false, error: "Storage path does not match the signed upload." };
  }

  const assignSkus = [
    ...new Set(
      (input.assignGlobalSkus ?? [])
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean),
    ),
  ];
  const tags = [
    ...new Set(
      (input.applicableTags ?? [])
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  const categories = [
    ...new Set(
      (input.applicableCategories ?? [])
        .map((c) => c.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];

  try {
    const db = getDb();
    // Core-column insert: never names a 0097 column, so it works before and after 0097.
    const saved = await insertCustomerDocumentCoreRow(db, {
      id: documentId,
      title,
      documentType,
      storagePath,
      originalFilename,
      contentType: "application/pdf",
      byteSize,
      sortOrder:
        input.sortOrder != null && Number.isFinite(Number(input.sortOrder))
          ? Math.floor(Number(input.sortOrder))
          : 0,
      isPublished: input.isPublished !== false,
      applicableTags: tags,
      applicableCategories: categories,
      createdBy: session.email,
    });

    if (!saved) return { ok: false, error: "Failed to save document metadata." };

    if (assignSkus.length > 0) {
      await db
        .insert(ecommerce_customer_document_products)
        .values(assignSkus.map((global_sku) => ({ document_id: documentId, global_sku })))
        .onConflictDoNothing();
    }

    revalidatePath("/embed/admin/master-catalog");
    revalidatePath("/api/ecommerce/woo-pull-feed");
    return { ok: true, document: toCustomerDocumentRecord(saved, assignSkus) };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Failed to save product document"),
    };
  }
}

export async function updateCustomerDocumentAction(input: {
  documentId: string;
  title?: string;
  documentType?: string;
  sortOrder?: number | null;
  isPublished?: boolean;
  applicableTags?: string[];
  applicableCategories?: string[];
  embedToken?: string | null;
}): Promise<
  { ok: true; document: CustomerDocumentRecord } | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const documentId = input.documentId.trim().toLowerCase();
  if (!/^[0-9a-f-]{36}$/.test(documentId)) {
    return { ok: false, error: "Invalid document id." };
  }

  try {
    const db = getDb();
    const [existing] = await db
      .select({ id: ecommerce_customer_documents.id })
      .from(ecommerce_customer_documents)
      .where(eq(ecommerce_customer_documents.id, documentId))
      .limit(1);
    if (!existing) return { ok: false, error: "Document not found." };

    const patch: Partial<typeof ecommerce_customer_documents.$inferInsert> = {
      updated_at: new Date(),
    };
    if (typeof input.title === "string") {
      const title = input.title.trim();
      if (!title) return { ok: false, error: "Document title is required." };
      patch.title = title;
    }
    if (input.documentType != null) {
      patch.document_type = normalizeCustomerDocumentType(input.documentType);
    }
    if (input.sortOrder != null && Number.isFinite(Number(input.sortOrder))) {
      patch.sort_order = Math.floor(Number(input.sortOrder));
    }
    if (typeof input.isPublished === "boolean") {
      patch.is_published = input.isPublished;
    }
    if (input.applicableTags) {
      patch.applicable_tags = [
        ...new Set(input.applicableTags.map((t) => t.trim().toLowerCase()).filter(Boolean)),
      ];
    }
    if (input.applicableCategories) {
      patch.applicable_categories = [
        ...new Set(
          input.applicableCategories.map((c) => c.trim().toLowerCase()).filter(Boolean),
        ),
      ];
    }

    const [saved] = await db
      .update(ecommerce_customer_documents)
      .set(patch)
      .where(eq(ecommerce_customer_documents.id, documentId))
      .returning(CUSTOMER_DOC_CORE_COLUMNS);
    if (!saved) return { ok: false, error: "Failed to update document." };

    const links = await db
      .select({ globalSku: ecommerce_customer_document_products.global_sku })
      .from(ecommerce_customer_document_products)
      .where(eq(ecommerce_customer_document_products.document_id, documentId));

    revalidatePath("/embed/admin/master-catalog");
    revalidatePath("/api/ecommerce/woo-pull-feed");
    return {
      ok: true,
      document: toCustomerDocumentRecord(
        saved,
        links.map((l) => l.globalSku),
      ),
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Failed to update product document"),
    };
  }
}

export async function setCustomerDocumentProductAssignmentAction(input: {
  documentId: string;
  globalSku: string;
  assigned: boolean;
  embedToken?: string | null;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const documentId = input.documentId.trim().toLowerCase();
  const globalSku = input.globalSku.trim().toUpperCase();
  if (!/^[0-9a-f-]{36}$/.test(documentId)) {
    return { ok: false, error: "Invalid document id." };
  }
  if (!globalSku) return { ok: false, error: "SKU is required." };

  try {
    const db = getDb();
    const [doc] = await db
      .select({ id: ecommerce_customer_documents.id })
      .from(ecommerce_customer_documents)
      .where(eq(ecommerce_customer_documents.id, documentId))
      .limit(1);
    if (!doc) return { ok: false, error: "Document not found." };

    if (input.assigned) {
      const [skuRow] = await db
        .select({ globalSku: sku_mappings.global_sku })
        .from(sku_mappings)
        .where(eq(sku_mappings.global_sku, globalSku))
        .limit(1);
      if (!skuRow) return { ok: false, error: `Unknown Hub SKU ${globalSku}.` };
      await db
        .insert(ecommerce_customer_document_products)
        .values({ document_id: documentId, global_sku: globalSku })
        .onConflictDoNothing();
    } else {
      await db
        .delete(ecommerce_customer_document_products)
        .where(
          and(
            eq(ecommerce_customer_document_products.document_id, documentId),
            eq(ecommerce_customer_document_products.global_sku, globalSku),
          ),
        );
    }

    revalidatePath("/embed/admin/master-catalog");
    revalidatePath("/api/ecommerce/woo-pull-feed");
    return { ok: true };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Failed to update document assignment"),
    };
  }
}

export type { CustomerDocumentRecord, CustomerDocumentType, ResolvedCustomerDocument };

export async function getShippingPickupPolicyAction(
  embedToken?: string | null,
): Promise<
  | {
      ok: true;
      policy: import("@/server/ecommerce/shipping-pickup-policy").ShippingPickupPolicy;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const { loadShippingPickupPolicy } = await import(
    "@/server/ecommerce/shipping-pickup-policy"
  );
  const policy = await loadShippingPickupPolicy();
  return { ok: true, policy };
}

/**
 * Read-only shipping console status: FedEx sandbox|production path, origin ZIP,
 * and which pickup / will-call methods are active. Never flips ledger modes.
 */
export async function getShippingConsoleStatusAction(
  embedToken?: string | null,
): Promise<
  | {
      ok: true;
      fedexEnvironment: "sandbox" | "production";
      fedexConfigured: boolean;
      originZip: string;
      allowSolanaBeachPickup: boolean;
      activeMethods: Array<{
        id: string;
        label: string;
        costLabel: string;
        taxable: boolean;
        alwaysOn: boolean;
      }>;
      erpLocksIntact: {
        DOWNSTREAM_MUTATIONS: string;
        WOO_LEDGER_MODE: string;
        QBO_LEDGER_MODE: string;
        CLOVER_LEDGER_MODE: string;
      };
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const [
    { loadShippingPickupPolicy, listActiveShippingMethods },
    { resolveFedExFreightEnvironment, isFedExFreightConfigured },
    { CCPATIO_FREIGHT_ORIGIN_ZIP },
  ] = await Promise.all([
    import("@/server/ecommerce/shipping-pickup-policy"),
    import("@/lib/freight/fedex-freight"),
    import("@/server/shipping/woo-checkout-quote"),
  ]);
  const policy = await loadShippingPickupPolicy();
  const activeMethods = listActiveShippingMethods(policy).map((m) => ({
    id: m.id,
    label: m.label,
    costLabel: m.costLabel,
    taxable: m.taxable,
    alwaysOn: m.alwaysOn,
  }));
  return {
    ok: true,
    fedexEnvironment: resolveFedExFreightEnvironment(),
    fedexConfigured: isFedExFreightConfigured(),
    originZip:
      process.env.CCPATIO_FREIGHT_ORIGIN_ZIP?.trim() || CCPATIO_FREIGHT_ORIGIN_ZIP,
    allowSolanaBeachPickup: policy.allowSolanaBeachPickup === true,
    activeMethods,
    erpLocksIntact: {
      DOWNSTREAM_MUTATIONS: process.env.DOWNSTREAM_MUTATIONS?.trim() || "false",
      WOO_LEDGER_MODE: process.env.WOO_LEDGER_MODE?.trim() || "log",
      QBO_LEDGER_MODE: process.env.QBO_LEDGER_MODE?.trim() || "log",
      CLOVER_LEDGER_MODE: process.env.CLOVER_LEDGER_MODE?.trim() || "log",
    },
  };
}

export async function saveShippingPickupPolicyAction(input: {
  allowSolanaBeachPickup: boolean;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      policy: import("@/server/ecommerce/shipping-pickup-policy").ShippingPickupPolicy;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (session.ghl_role === "partner_ecommerce") {
    return {
      ok: false,
      error: "Only CC Patio internal operators can change Solana Beach pickup.",
    };
  }
  const { saveShippingPickupPolicy } = await import(
    "@/server/ecommerce/shipping-pickup-policy"
  );
  const { before, after } = await saveShippingPickupPolicy({
    allowSolanaBeachPickup: input.allowSolanaBeachPickup === true,
    updatedByEmail: session.email,
  });
  try {
    const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    await writePortalAuditEntry({
      actor: {
        email: session.email,
        label: resolvePortalActorLabel(session.email, session.name),
      },
      actionType: "shipping_pickup_policy_updated",
      entityType: "shipping_policy",
      entityId: "ecommerce_shipping_pickup_policy",
      entitySku: null,
      summary: `Solana Beach Showroom Pickup ${after.allowSolanaBeachPickup ? "Enabled" : "Disabled"}`,
      beforeState: { shipping_pickup_policy: before },
      afterState: { shipping_pickup_policy: after },
      undoable: true,
    });
  } catch {
    // never block
  }
  revalidatePath("/embed/admin/master-catalog");
  revalidatePath("/api/shipping/quote");
  return { ok: true, policy: after };
}

export async function seedArizonaGaapLedgerAction(
  embedToken?: string | null,
): Promise<
  | {
      ok: true;
      realmId: string;
      companyName: string;
      accounts: import("@/server/ledger/arizona-gaap-accounts").ArizonaGaapAccountRefs;
      createdAccountKeys: string[];
      factoryDeliveryClassId: string | null;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (session.ghl_role === "partner_ecommerce") {
    return { ok: false, error: "Only CC Patio internal operators can seed QBO GAAP accounts." };
  }
  try {
    const { seedArizonaGaapChartOfAccounts } = await import(
      "@/server/ledger/arizona-gaap-seed"
    );
    const result = await seedArizonaGaapChartOfAccounts();
    return {
      ok: true,
      realmId: result.realmId,
      companyName: result.companyName,
      accounts: result.accounts,
      createdAccountKeys: result.createdAccountKeys,
      factoryDeliveryClassId: result.factoryDeliveryClassId,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "QBO GAAP seed failed.",
    };
  }
}

export async function getPartnerPortalPolicyAction(
  embedToken?: string | null,
): Promise<
  | {
      ok: true;
      policy: import("@/server/ecommerce/partner-portal-access").PartnerPortalPolicy;
      handoffUrl: string;
      handoffPath: string;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const { loadPartnerPortalPolicy } = await import(
    "@/server/ecommerce/partner-portal-access"
  );
  const {
    buildPrimeviewHandoffPath,
    resolveExpectedPrimeviewHandoffToken,
  } = await import("@/lib/primeview-handoff-auth");
  const policy = await loadPartnerPortalPolicy();
  const token = resolveExpectedPrimeviewHandoffToken();
  const handoffPath = buildPrimeviewHandoffPath(token);
  const base =
    process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") ||
    "https://hub.ccpatio.com";
  const origin = base.startsWith("http") ? base : `https://${base}`;
  return {
    ok: true,
    policy,
    handoffUrl: `${origin}${handoffPath}`,
    handoffPath,
  };
}

export async function savePartnerPortalPolicyAction(input: {
  enabled: boolean;
  allowedDomains: string[] | string;
  allowedEmails: string[] | string;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      policy: import("@/server/ecommerce/partner-portal-access").PartnerPortalPolicy;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (session.ghl_role === "partner_ecommerce") {
    return {
      ok: false,
      error: "Only CC Patio internal operators can change Partner Link Access.",
    };
  }
  const { savePartnerPortalPolicy } = await import(
    "@/server/ecommerce/partner-portal-access"
  );
  const { before, after } = await savePartnerPortalPolicy({
    enabled: input.enabled,
    allowedDomains: input.allowedDomains,
    allowedEmails: input.allowedEmails,
    updatedByEmail: session.email,
  });
  try {
    const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    await writePortalAuditEntry({
      actor: {
        email: session.email,
        label: resolvePortalActorLabel(session.email, session.name),
      },
      actionType: "partner_portal_policy_updated",
      entityType: "partner_access",
      entityId: "partner_portal_policy",
      entitySku: null,
      summary: `Partner Link Access ${after.enabled ? "Active" : "Locked"} (domains: ${after.allowedDomains.join(", ") || "none"})`,
      beforeState: { partner_portal_policy: before },
      afterState: { partner_portal_policy: after },
      undoable: true,
    });
  } catch {
    // never block
  }
  revalidatePath("/partner/primeview-handoff");
  revalidatePath("/embed/admin/master-catalog");
  return { ok: true, policy: after };
}

export async function verifyPartnerIdentityCheckInAction(input: {
  token: string;
  fullName: string;
  email: string;
}): Promise<{ ok: true; email: string; name: string } | { ok: false; error: string }> {
  const { authenticatePrimeviewHandoffToken } = await import(
    "@/lib/primeview-handoff-auth"
  );
  const auth = authenticatePrimeviewHandoffToken(input.token);
  if (!auth.ok) {
    return { ok: false, error: auth.reason };
  }
  const {
    PARTNER_CHECKIN_COOKIE,
    isEmailAllowedByPartnerPolicy,
    loadPartnerPortalPolicy,
    partnerCheckInCookieOptions,
    signPartnerCheckInCookie,
  } = await import("@/server/ecommerce/partner-portal-access");
  const policy = await loadPartnerPortalPolicy();
  if (!policy.enabled) {
    return {
      ok: false,
      error: "Partner Portal Access is currently paused by CC Patio.",
    };
  }
  const name = (input.fullName ?? "").trim();
  const email = (input.email ?? "").trim().toLowerCase();
  if (name.length < 2) {
    return { ok: false, error: "Please enter your full name." };
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: "Please enter a valid work email address." };
  }
  if (!isEmailAllowedByPartnerPolicy(email, policy)) {
    return {
      ok: false,
      error: `Email "${email}" is not on the certified partner allowlist. Contact CC Patio to add your email.`,
    };
  }
  const { isReservedInternalEmailForPartnerHandoff } = await import(
    "@/server/ecommerce/partner-portal-access"
  );
  if (isReservedInternalEmailForPartnerHandoff(email)) {
    return {
      ok: false,
      error:
        "Internal / SuperAdmin emails cannot be used for partner check-in. Sign in with your Hub account instead.",
    };
  }
  const signed = signPartnerCheckInCookie({ email, name });
  try {
    const { cookies } = await import("next/headers");
    const jar = await cookies();
    jar.set(PARTNER_CHECKIN_COOKIE, signed, partnerCheckInCookieOptions());
  } catch {
    return { ok: false, error: "Could not persist partner check-in cookie." };
  }
  try {
    const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    await writePortalAuditEntry({
      actor: {
        email,
        label: resolvePortalActorLabel(email, name),
      },
      actionType: "partner_portal_checkin",
      entityType: "partner_access",
      entityId: "partner_checkin",
      entitySku: null,
      summary: `Certified partner check-in: ${name} (${email})`,
      beforeState: {},
      afterState: { email, name },
      undoable: false,
    });
  } catch {
    // never block check-in
  }
  revalidatePath("/partner/primeview-handoff");
  return { ok: true, email, name };
}

export async function getWooConnectionConfigAction(
  embedToken?: string | null,
): Promise<
  | {
      ok: true;
      config: import("@/server/woocommerce/woo-credentials-store").MaskedWooConnectionStatus;
      probe: Awaited<ReturnType<typeof testWooConnection>>;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const { getMaskedWooConnectionStatus } = await import(
    "@/server/woocommerce/woo-credentials-store"
  );
  const config = await getMaskedWooConnectionStatus();
  // GET-only fast probe — no credential writes. Bundled so Sync & Health never
  // shows "Not Connected" from a null config race while probe is still pending.
  const probe = await testWooConnection({ fast: true });
  return { ok: true, config, probe };
}

export async function saveWooConnectionConfigAction(input: {
  baseUrl: string;
  consumerKey: string;
  consumerSecret: string;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      config: import("@/server/woocommerce/woo-credentials-store").MaskedWooConnectionStatus;
      probe: Awaited<ReturnType<typeof testWooConnection>>;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (
    !canEditWooInfrastructureSecrets({
      partnerSession: isPartnerSession(session),
    })
  ) {
    return {
      ok: false,
      error: "Only CC Patio internal operators can update WooCommerce REST credentials.",
    };
  }
  const {
    getMaskedWooConnectionStatus,
    maskWooConsumerKey,
    saveWooCredentialsToDb,
  } = await import("@/server/woocommerce/woo-credentials-store");
  try {
    const saved = await saveWooCredentialsToDb({
      baseUrl: input.baseUrl,
      consumerKey: input.consumerKey,
      consumerSecret: input.consumerSecret,
      updatedByEmail: session.email,
    });
    resetWooStoreUnitsMemo();
    const probe = await testWooConnection({ fast: true });
    const config = await getMaskedWooConnectionStatus();
    try {
      const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
        "@/server/ecommerce/portal-audit-log"
      );
      await writePortalAuditEntry({
        actor: {
          email: session.email,
          label: resolvePortalActorLabel(session.email, session.name),
        },
        actionType: "woo_credentials_updated",
        entityType: "woo_credentials",
        entityId: "woocommerce_rest",
        entitySku: null,
        summary: `Updated WooCommerce REST credentials for ${saved.baseUrl} (${maskWooConsumerKey(saved.consumerKey) ?? "ck_••••"})`,
        beforeState: {},
        afterState: {
          baseUrl: saved.baseUrl,
          maskedConsumerKey: maskWooConsumerKey(saved.consumerKey),
          probeOk: probe.ok,
        },
        undoable: false,
      });
    } catch {
      // never block
    }
    return { ok: true, config, probe };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Failed to save WooCommerce connection.",
    };
  }
}

/** Strike M1: 1-click undo for Woo harvest / hydrate audit batches. */
export async function undoPortalHarvestBatchAction(
  batchId: string,
  embedToken?: string | null,
): Promise<{ ok: true; undone: number } | { ok: false; error: string; undone: number }> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session.", undone: 0 };
  const { undoPortalAuditBatch, resolvePortalActorLabel } = await import(
    "@/server/ecommerce/portal-audit-log"
  );
  return undoPortalAuditBatch(
    batchId,
    {
      email: session.email,
      label: resolvePortalActorLabel(session.email, session.name),
    },
    isPartnerSession(session) ? { requireActorEmail: session.email } : undefined,
  );
}

/**
 * Phase D — read-only Woo connection / webhook / SSOT / ledger-mode check.
 * Never flips DOWNSTREAM_MUTATIONS or *_LEDGER_MODE. Never posts orders.
 */
export async function runHubConnectionCheckAction(
  embedToken?: string | null,
): Promise<
  | {
      ok: true;
      result: import("@/server/ecommerce/hub-connection-test-order-check").HubConnectionCheckResult;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) {
    return { ok: false, error: "Unauthorized: valid admin/operator session required." };
  }
  if (isPartnerSession(session)) {
    return {
      ok: false,
      error: "Forbidden: only CC Patio internal operators may run the connection check.",
    };
  }
  try {
    const { runHubConnectionCheck } = await import(
      "@/server/ecommerce/hub-connection-test-order-check"
    );
    const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    const result = await runHubConnectionCheck();
    try {
      await writePortalAuditEntry({
        actor: {
          email: session.email,
          label: resolvePortalActorLabel(session.email, session.name),
        },
        actionType: "hub_connection_check_run",
        entityType: "hub_health",
        entityId: result.targetHost ?? "woo-unconfigured",
        entitySku: result.ssotFloors.sku,
        summary: `Connection check ${result.overallPass ? "PASS" : "FAIL"} · ${result.targetStoreUrl ?? "no store"} · WOO=${result.ledgerModes.WOO_LEDGER_MODE}`,
        beforeState: {
          ledgerModes: result.ledgerModes,
          ssotFloors: result.ssotFloors,
        },
        afterState: {
          overallPass: result.overallPass,
          steps: result.steps,
          webhook: result.webhook,
          restConnectivity: result.restConnectivity,
          ledgerModes: result.ledgerModes,
          ssotFloors: result.ssotFloors,
        },
        undoable: false,
      });
    } catch {
      // never block the operator on audit write failure
    }
    return { ok: true, result };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Connection check failed"),
    };
  }
}

/**
 * Phase D — no-code tagged TEST-SMOKE dry-run. Validates SKU / finishes / floors /
 * webhook parse without creating live Woo orders or QBO posts. Audited.
 */
export async function runTaggedTestOrderCheckAction(
  embedToken?: string | null,
): Promise<
  | {
      ok: true;
      result: import("@/server/ecommerce/hub-connection-test-order-check").TaggedTestOrderCheckResult;
      auditId: string | null;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) {
    return { ok: false, error: "Unauthorized: valid admin/operator session required." };
  }
  if (isPartnerSession(session)) {
    return {
      ok: false,
      error: "Forbidden: only CC Patio internal operators may run the tagged test order check.",
    };
  }
  try {
    const { runTaggedTestOrderCheck } = await import(
      "@/server/ecommerce/hub-connection-test-order-check"
    );
    const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    const result = await runTaggedTestOrderCheck();
    let auditId: string | null = null;
    try {
      const written = await writePortalAuditEntry({
        actor: {
          email: session.email,
          label: resolvePortalActorLabel(session.email, session.name),
        },
        actionType: "hub_test_order_check_run",
        entityType: "hub_health",
        entityId: result.runId,
        entitySku: result.ssotFloorsAfter.sku,
        summary: result.auditSummary,
        beforeState: {
          ledgerModes: result.ledgerModesBefore,
          ssotFloors: result.ssotFloorsBefore,
          targetStoreUrl: result.targetStoreUrl,
          marker: result.marker,
        },
        afterState: {
          ledgerModes: result.ledgerModesAfter,
          ssotFloors: result.ssotFloorsAfter,
          overallPass: result.overallPass,
          modesUnchanged: result.modesUnchanged,
          floorsUnchanged: result.floorsUnchanged,
          steps: result.steps,
          targetStoreUrl: result.targetStoreUrl,
          checkedAt: result.checkedAt,
        },
        undoable: false,
      });
      auditId = written.id;
    } catch {
      // never block
    }
    return { ok: true, result, auditId };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Tagged test order check failed"),
    };
  }
}

/**
 * Phase P — one-click simulated paid Woo TEST-SMOKE order through the real
 * webhook/saga ingress path, returning a single-screen pipeline proof.
 * Never flips DOWNSTREAM_MUTATIONS / *_LEDGER_MODE / GHL_ECOM_SYNC_MODE.
 */
export async function runSimulatedWooOrderProofAction(
  embedToken?: string | null,
): Promise<
  | {
      ok: true;
      result: import("@/server/ecommerce/hub-simulated-woo-order-proof").SimulatedWooOrderProofResult;
      auditId: string | null;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) {
    return { ok: false, error: "Unauthorized: valid admin/operator session required." };
  }
  if (isPartnerSession(session)) {
    return {
      ok: false,
      error:
        "Forbidden: only CC Patio internal operators may run the simulated Woo order proof.",
    };
  }
  try {
    const { runSimulatedWooOrderProof } = await import(
      "@/server/ecommerce/hub-simulated-woo-order-proof"
    );
    const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    const result = await runSimulatedWooOrderProof();
    let auditId: string | null = null;
    try {
      const written = await writePortalAuditEntry({
        actor: {
          email: session.email,
          label: resolvePortalActorLabel(session.email, session.name),
        },
        actionType: "hub_simulated_woo_order_proof_run",
        entityType: "hub_health",
        entityId: result.runId,
        entitySku: result.ssotFloorsAfter.sku,
        summary: result.auditSummary,
        beforeState: {
          failClosedModes: result.failClosedModes,
          ledgerModes: result.ledgerModesBefore,
          ssotFloors: result.ssotFloorsBefore,
          targetStoreUrl: result.targetStoreUrl,
          marker: result.marker,
        },
        afterState: {
          failClosedModes: result.failClosedModes,
          ledgerModes: result.ledgerModesAfter,
          ssotFloors: result.ssotFloorsAfter,
          overallPass: result.overallPass,
          modesUnchanged: result.modesUnchanged,
          floorsUnchanged: result.floorsUnchanged,
          wooOrderId: result.wooOrderId,
          deliveryKey: result.deliveryKey,
          webhookHttpStatus: result.webhookHttpStatus,
          webhookAccepted: result.webhookAccepted,
          pipelineLanes: result.pipelineLanes,
          purgeReference: result.purgeReference,
          steps: result.steps,
          checkedAt: result.checkedAt,
        },
        undoable: false,
      });
      auditId = written.id;
    } catch {
      // never block the operator on audit write failure
    }
    return { ok: true, result, auditId };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Simulated Woo order proof failed"),
    };
  }
}
