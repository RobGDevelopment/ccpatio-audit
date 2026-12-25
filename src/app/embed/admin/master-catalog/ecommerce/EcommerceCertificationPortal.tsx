"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  Activity,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ImagePlus,
  KeyRound,
  Loader2,
  Lock,
  Archive,
  Palette,
  Search,
  Shield,
  UploadCloud,
} from "lucide-react";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import BuildVersionGuard from "@/components/BuildVersionGuard";
import { HUB_SHIPPING_PLUGIN_VERSION } from "@/server/shipping/hub-shipping-plugin-version";
import {
  ECOMMERCE_32_FINISH_COUNT,
  ECOMMERCE_32_FINISHES,
  isFinishSkuLocked,
} from "@/lib/ecommerce-roster";
import {
  PHASE1_PARENT_COUNT,
  PHASE1_PURCHASABLE_SKU_COUNT,
  PHASE1_SIMPLE_COUNT,
  PHASE1_SOW_ITEM_COUNT,
  PHASE1_VARIATION_COUNT,
  isPhase1StorefrontRow,
  reconcileMiaApprovedCounts,
  sowKeyFromSku,
} from "@/server/ecommerce/phase1-portal";
import { ecommerceFinishBySku } from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  CATALOG_ADDON_NAV_LABEL,
  CATALOG_FINISH_NAV_LABEL,
  catalogProductsEmptyState,
  needsMiaSpotCheck,
  OPS_WORKSPACE_VIEWS,
  portalSubTabsForWorkspace,
  portalTabBelongsToWorkspace,
  STOREFRONT_POLICY_BANNER,
  type OpsWorkspaceView,
  type PortalTab,
  workspaceViewFromPortalTab,
} from "@/server/ecommerce/two-tab-portal";
import { catalogActiveFilterChips } from "@/server/ecommerce/portal-build-specs";
import {
  apfTargetGroupForFamily,
  formatVariationsFacing,
  freightDimsBadge,
  inferSurfaceProfile,
  mediaBadge,
  mediaReadinessPill,
  storefrontDisplayTitle,
  stripFinBracketsFromTitle,
  surfaceBadgeFromProfile,
} from "@/server/ecommerce/portal-readiness";
import type { StagingPushGuardrail } from "@/server/ecommerce/portal-readiness";
import { sameGroupedParent } from "@/server/ecommerce/grouped-sku-resolve";
import { deriveFamilyStem } from "@/server/ecommerce/family-variant-builder-pure";
import { websiteFamilyKeyFor } from "@/server/ecommerce/website-families";
import {
  COMPACT_NUM_INPUT,
  resolvePatternRepeatUi,
} from "@/server/ecommerce/pattern-repeat-ui";
import {
  isAllCapsFactoryTitle,
  powderFactorySubtitle,
} from "@/server/ecommerce/katana-ssot-bridge";
import {
  addFinishRowForPortal,
  archiveEcommerceListingForPortal,
  disableFinishRowForPortal,
  reenableFinishRowForPortal,
  dryRunWooPushForSku,
  getPrimeviewHandoffDownloadUrls,
  getPrimeviewPartnerHandoffLink,
  listArchivedEcommerceListingsForPortal,
  listFinishAssetsForPortal,
  restoreEcommerceListingForPortal,
  runPortalStagingPush,
  saveFinishCalibration,
  testWooConnectionAction,
  buildWooDiagnosticReportAction,
  toggleMiaApproval,
  updateFinishDisplayForPortal,
  type FinishAssetCategory,
  type FinishAssetView,
  verifyLiveQboTokenAction,
  verifyQboCredentialsPairAction,
  listFinishIntakeAction,
  listOpenMiaResolutions,
  type MiaResolutionRow,
  listStorefrontAddonsAction,
  listSkusWithOpenQcNotesAction,
  getWooConnectionConfigAction,
  saveWooConnectionConfigAction,
  getPartnerPortalPolicyAction,
  savePartnerPortalPolicyAction,
  getShippingPickupPolicyAction,
  saveShippingPickupPolicyAction,
  seedArizonaGaapLedgerAction,
  getExecutiveStackHealthAction,
  runHubConnectionCheckAction,
  runTaggedTestOrderCheckAction,
  runSimulatedWooOrderProofAction,
} from "../actions";
import type {
  ChecklistStep,
  HubConnectionCheckResult,
  LaunchPreflightReadiness,
  TaggedTestOrderCheckResult,
} from "@/server/ecommerce/hub-connection-test-order-check";
import type { SimulatedWooOrderProofResult } from "@/server/ecommerce/hub-simulated-woo-order-proof";
import {
  toggleListingLaunchPhaseAction,
  getPartnerStorefrontLayoutHandoffAction,
} from "./actions";
import type { PartnerStorefrontLayoutHandoff } from "@/server/ecommerce/primeview-handoff-ssot";
import { PartnerStorefrontLayoutHandoffPanel } from "@/app/partner/primeview-handoff/PartnerStorefrontLayoutHandoffPanel";
import {
  countLaunchPhases,
  filterByLaunchPhaseScope,
  isPhase1Launch,
  launchPhaseLabel,
  pushPhaseScopeFor,
  storefrontCommerceBadge,
  LAUNCH_PHASE_SCOPE_LABELS,
  STOREFRONT_COMMERCE_BADGE_LABELS,
  PHASE1_FAMILY_COUNT,
  PHASE1_SKU_COUNT,
  phase1ScopePillLabel,
  type LaunchPhaseScope,
  type StorefrontCommerceBadge,
  DEFAULT_LAUNCH_PHASE_SCOPE,
} from "@/server/ecommerce/launch-phase";
import ActionGuideTooltip from "@/components/ui/ActionGuideTooltip";
import type { MaskedWooConnectionStatus } from "@/server/woocommerce/woo-credentials-store";
import type { PartnerPortalPolicy } from "@/server/ecommerce/partner-portal-access";
import type { ShippingPickupPolicy } from "@/server/ecommerce/shipping-pickup-policy";
import {
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";
import { isExcludedFromMiaStorefrontTabs } from "@/server/ecommerce/storefront-tab-filter";
import type { FinishIntakeView } from "@/server/ecommerce/finish-intake";
import {
  deriveStorefrontDisplayTitle,
  normalizeSizeChildDisplayTitle,
} from "@/server/ecommerce/title-clean";
import { formatSectionalSetBadge } from "@/server/ecommerce/sectional-bundle-pure";
import { fixSizeChildTitleAction } from "./actions";

const SectionalBundleBuilderModal = dynamic(
  () => import("@/components/ecommerce/SectionalBundleBuilderModal"),
  { ssr: false },
);
import { attributesHaveOpenQcNotes } from "@/server/ecommerce/line-item-qc-notepad-pure";
import ShippingTaxjarConsole from "@/components/shipping/ShippingTaxjarConsole";
import { DropButton, uploadEmbedAsset } from "./SwatchesFinishesDrawer";
/** CadIntakeStudio mounts via StudioUploadShell Step 1 (product / addon / 3D model). */
import StudioUploadShell from "./StudioUploadShell";
import {
  HubWooRowSyncControls,
  Model3dCell,
  Phase1AddonsManager,
  type Phase1Listing,
} from "./Phase1PortalViews";
import FullResImageLightbox from "./FullResImageLightbox";
import StagedMediaReplacePanel, {
  type StagedMediaReplaceKind,
  type StagedMediaReplaceSlot,
} from "./StagedMediaReplacePanel";
import LineItemPhotoPicker from "./LineItemPhotoPicker";
import { liveEcommerceSyncPresentation } from "@/lib/ecommerce-sync-status";
import KatanaMatchPicker from "./KatanaMatchPicker";
import ExecutiveStackHealthStrip from "./ExecutiveStackHealthStrip";
import ArchiveImpactModal, { type ArchiveImpactTarget } from "./ArchiveImpactModal";
import PendingCommitBar, { type StagedPortalChange } from "./PendingCommitBar";
import MiaResolutionCards from "./MiaResolutionCards";
import NeedsReviewBackfillPanel from "./NeedsReviewBackfillPanel";
import OffWebsiteFactoryCatalogPanel from "./OffWebsiteFactoryCatalogPanel";
import WebsitePageCleanupPanel from "./WebsitePageCleanupPanel";
import ActivityUndoDrawer from "./ActivityUndoDrawer";
import WebsiteFamilyCards from "./WebsiteFamilyCards";
import StaffIdentityPill from "./StaffIdentityPill";
import SentinelNeedsReviewInbox from "./SentinelNeedsReviewInbox";
import ApprovalStudio from "./ApprovalStudio";
import type { ApprovalCandidateView } from "@/server/cad/approvalStudio";
import type {
  FamilyCommentView,
  SentinelIssueView,
} from "./SentinelCenterCard";
import StorefrontLayoutPreview from "./StorefrontLayoutPreview";
import {
  CatalogFamilyCardsSkeleton,
  CatalogProductRowsSkeleton,
} from "../CatalogFirstPaintSkeleton";
import NewStorefrontProductModal from "./NewStorefrontProductModal";
import AddFamilyVariantModal from "./AddFamilyVariantModal";
import { WooHarvestDiffModal } from "./WooHarvestDiffModal";
import { LeadTimeStudioModal } from "./LeadTimeStudioModal";
import HubSystemPulse from "./HubSystemPulse";
import CascadingCatalogExplorer, { type ExplorerView } from "./CascadingCatalogExplorer";
import HubInteractiveTourModal from "./HubInteractiveTourModal";
import LiveProductionActionsZone, { confirmLiveAction } from "./LiveProductionActionsZone";
import { getLeadTimeStudioAction } from "../lead-time-actions";
import {
  ALL_COLLECTIONS_KEY,
  catalogReadinessMeter,
  effectiveLens,
  familyReadinessDots,
  inCollection,
  matchesFurnitureType,
  matchesReadinessLens,
  readinessDotsFor,
  startingMsrpLabel,
  type ExplorerRow,
  type ReadinessLensKey,
  type StudioCardMeta,
} from "@/lib/catalog/cascading-explorer";
import { buildShipPillLabel, type LeadTimeCatalogItem } from "@/lib/catalog/lead-time-picker";
import type { TourDestination, TourStats } from "@/lib/hub/interactive-tour";
import {
  familyRuleSkuAmong,
  indexLeadTimeRules,
  publicVendorBrand,
  resolveLeadTime,
  resolveLeadTimeOriginKind,
  type LeadTimeRule,
} from "@/server/ecommerce/lead-time-rules-pure";
import {
  buildWebsiteFamilyCards,
  formatBuildDims,
  type WebsiteFamilyCard,
} from "@/server/ecommerce/website-families";
import type { StackLayerPill } from "@/server/ecommerce/executive-stack-health";
import { formatFinishRepeatScaleLabel } from "@/lib/finish-physical-scale";
import {
  miaApprovedBadge,
  miaApprovedReadinessFlags,
  miaApprovedState,
} from "@/server/ecommerce/mia-resolution";
import { storefrontMissingFreightDims } from "@/server/ecommerce/freight-dims-census";
import FreightDimsCensusPanel from "./FreightDimsCensusPanel";
import PortalEmptyState from "./PortalEmptyState";
import OrdersFulfillmentWorkspace from "./OrdersFulfillmentWorkspace";
import { PreflightSummaryModal } from "./SystemHealthDrawer";
import {
  buildMutationPreflightSummary,
  classifyWooTargetEnvironment,
  type MutationPreflightSummary,
  type WooTargetEnvironment,
} from "@/server/pipeline/ledger-mode";
import { sanitizeSyncPortalError } from "@/server/ecommerce/portal-action-errors";

type CatalogSubTab = "products" | "finishes" | "needs_review" | "layout_preview";
type StudioSubTab = "intake" | "swatches_media";
type SyncSubTab = "sync" | "stack_health";
type StatusFilter = "all" | "spot_check" | "approved";
type FinishSubFilter =
  | "all_active"
  | "sunbrella"
  | "ultraleather"
  | "dekton"
  | "powder"
  | "addons"
  | "archived";
type CatalogShapeFilter = "all" | "parents" | "variations" | "simple" | "purchasable";
type ProductTypeFilter = "all" | "sofas" | "chairs" | "tables" | "ottomans" | "swings" | "misc";
type ReadinessFilter =
  | "none"
  | "missing_dims"
  | "missing_media"
  | "spot_check"
  | "approved"
  | "archived"
  | "needs_price"
  | "unlinked_sku"
  | "open_qc";

const PORTAL_TIMESTAMP_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Phoenix",
  dateStyle: "medium",
  timeStyle: "short",
});

function formatPortalTimestamp(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : PORTAL_TIMESTAMP_FORMATTER.format(date);
}

type Props = {
  listings: Phase1Listing[];
  listingsLoading: boolean;
  listingsError: string | null;
  miaApprovedCount: number;
  sowItemCount: number;
  parentCount?: number;
  variationCount?: number;
  simpleCount?: number;
  purchasableSkuCount?: number;
  wooBadgeLabel: string | null;
  wooConfigured: boolean;
  initialTab?: PortalTab;
  isPartnerLinkSession?: boolean;
  partnerToken?: string | null;
  partnerIdentity?: { email: string; name: string } | null;
  stagingGuardrail: StagingPushGuardrail;
  onToast: (msg: string) => void;
  onListingsChange: (next: Phase1Listing[]) => void;
  onOpenProductEdit: (
    listing: Phase1Listing,
    focus?: "general" | "freight" | "dims" | "media" | "surface" | "title" | "katana" | "addons",
  ) => void;
  /** SSR-hydrated finishes so Tab 1 never flashes 0/16. */
  initialAssets?: FinishAssetView[];
  /** SSR-hydrated 7-pill stack so Katana MRP never unmounts. */
  initialStackLayers?: StackLayerPill[];
  /** SSR-hydrated Tab 1 intake queue (27 photoshoot finishes + ad-hoc). */
  initialIntake?: FinishIntakeView[];
  /** SSR-hydrated Mia resolution queue so Needs Review renders in 0ms. */
  initialMiaResolutions?: MiaResolutionRow[];
  /** SSR-hydrated Storefront Add-Ons catalog. */
  initialAddons?: StorefrontAddonView[];
  onAddonsChange?: (next: StorefrontAddonView[]) => void;
  onRetryListings?: () => void;
};

const FAMILY_GROUPS = [
  {
    key: "sunbrella" as const,
    title: "Sunbrella Fabrics",
    count: 16,
    category: "fabric" as FinishAssetCategory,
    skus: () => ECOMMERCE_32_FINISHES.filter((f) => f.family === "sunbrella").map((f) => f.sku),
    apf: apfTargetGroupForFamily("sunbrella"),
  },
  {
    key: "ultraleather" as const,
    title: "Ultraleather",
    count: 4,
    category: "fabric" as FinishAssetCategory,
    skus: () => ECOMMERCE_32_FINISHES.filter((f) => f.family === "ultraleather").map((f) => f.sku),
    apf: apfTargetGroupForFamily("ultraleather"),
  },
  {
    key: "dekton" as const,
    title: "Dekton Stones",
    count: 6,
    category: "dekton" as FinishAssetCategory,
    skus: () => ECOMMERCE_32_FINISHES.filter((f) => f.family === "dekton").map((f) => f.sku),
    apf: apfTargetGroupForFamily("dekton"),
  },
  {
    key: "powder" as const,
    title: "Aluminum Frame Powder Coats",
    count: 6,
    category: "powder" as FinishAssetCategory,
    skus: () => ECOMMERCE_32_FINISHES.filter((f) => f.family === "powder").map((f) => f.sku),
    apf: apfTargetGroupForFamily("powder"),
    policyBadge: true,
  },
];

/** Client-side ceiling for a live Woo probe before the badge falls back to an actionable failure. */
const WOO_PROBE_TIMEOUT_MS = 10_000;
const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp,.jpg,.png,.webp";
const FINISH_INPUT =
  "border border-slate-300 bg-white text-slate-900 placeholder:text-slate-400 focus:border-amber-400";

function chip(active: boolean) {
  return `rounded-full border px-3 py-1.5 text-xs font-semibold transition-all ${
    active
      ? "border-slate-900 bg-slate-900 text-white"
      : "border-slate-300 bg-white text-slate-700 hover:border-slate-400"
  }`;
}

const COMMERCE_BADGE_CLASS: Record<StorefrontCommerceBadge, string> = {
  buy_online: "border-emerald-500 bg-emerald-100 text-emerald-950",
  showroom_quote: "border-indigo-400 bg-indigo-50 text-indigo-950",
  hold_needs_photo: "border-amber-400 bg-amber-50 text-amber-950",
};

function DarkFinishRow({
  asset,
  embedToken,
  onChanged,
  onToast,
  onArchive,
  restoreMode = false,
  onRestore,
  onInspect,
  onRequestReplace,
  onUpdateSwatchImage,
}: {
  asset: FinishAssetView;
  embedToken: string | null;
  onChanged: () => void;
  onToast: (msg: string) => void;
  onArchive: (sku: string, displayName: string) => void;
  restoreMode?: boolean;
  onRestore?: (sku: string) => void;
  onInspect?: () => void;
  /** Opens staged Current vs New panel — never fire-and-forget upload. */
  onRequestReplace?: (slot: "thumb" | "texture_2k", file: File) => void;
  /** Direct Update Swatch Image (tune existing or pick new) without DropButton. */
  onUpdateSwatchImage?: (slot: "thumb" | "texture_2k") => void;
}) {
  const [displayName, setDisplayName] = useState(asset.displayName);
  const [repeatW, setRepeatW] = useState(asset.patternRepeatWIn?.toString() ?? "");
  const [repeatH, setRepeatH] = useState(asset.patternRepeatHIn?.toString() ?? "");
  const [textureScale, setTextureScale] = useState(
    asset.patternRepeatWIn?.toString() ?? asset.sampleWidthIn?.toString() ?? "",
  );
  const [saving, setSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<"idle" | "saving" | "saved">("idle");
  const [imgBroken, setImgBroken] = useState(false);
  const skuLocked = isFinishSkuLocked(asset.sku);
  const finishDef = ecommerceFinishBySku(asset.sku);
  const rosterLocked = finishDef != null;

  useEffect(() => {
    setDisplayName(asset.displayName);
    setRepeatW(asset.patternRepeatWIn?.toString() ?? "");
    setRepeatH(asset.patternRepeatHIn?.toString() ?? "");
    setTextureScale(asset.patternRepeatWIn?.toString() ?? asset.sampleWidthIn?.toString() ?? "");
    setImgBroken(false);
  }, [asset]);

  function requestReplace(slot: "thumb" | "texture_2k", file: File) {
    if (onRequestReplace) {
      onRequestReplace(slot, file);
      return;
    }
    onToast("Staged replace unavailable");
  }

  function fieldDirty() {
    const parse = (v: string) => {
      const t = v.trim();
      if (!t) return null;
      const n = Number(t);
      return Number.isFinite(n) && n >= 0 ? n : null;
    };
    return (
      (!rosterLocked &&
        displayName.trim() &&
        displayName.trim() !== asset.displayName) ||
      parse(repeatW) !== asset.patternRepeatWIn ||
      parse(repeatH) !== asset.patternRepeatHIn ||
      parse(textureScale) !==
        (asset.patternRepeatWIn ?? asset.sampleWidthIn ?? null)
    );
  }

  async function save() {
    if (!fieldDirty()) return;
    setSaving(true);
    setSaveFeedback("saving");
    if (
      !rosterLocked &&
      displayName.trim() &&
      displayName.trim() !== asset.displayName
    ) {
      const renamed = await updateFinishDisplayForPortal(asset.sku, {
        displayName: displayName.trim(),
      }, embedToken);
      if (!renamed.ok) {
        setSaving(false);
        setSaveFeedback("idle");
        onToast(renamed.error);
        return;
      }
    }
    const parse = (v: string) => {
      const t = v.trim();
      if (!t) return null;
      const n = Number(t);
      return Number.isFinite(n) && n >= 0 ? n : null;
    };
    const scale = parse(textureScale);
    const res = await saveFinishCalibration(asset.sku, {
      sample_width_in: scale,
      sample_height_in: scale,
      pattern_repeat_w_in: parse(repeatW) ?? scale,
      pattern_repeat_h_in: parse(repeatH) ?? scale,
    }, embedToken);
    setSaving(false);
    if (!res.ok) {
      setSaveFeedback("idle");
      onToast(res.error);
      return;
    }
    setSaveFeedback("saved");
    onToast(`${asset.sku} saved`);
    onChanged();
    window.setTimeout(() => setSaveFeedback("idle"), 1600);
  }

  return (
    <tr className="border-t border-slate-100" data-testid={`finish-row-${asset.sku}`}>
      <td className="px-3 py-2.5">
        <button
          type="button"
          className="block cursor-pointer"
          data-testid={`finish-inspect-${asset.sku}`}
          onClick={() => onInspect?.()}
          aria-label={`Inspect ${asset.displayName}`}
        >
          <span className="block h-12 w-12 min-w-12 aspect-square overflow-hidden rounded-md border border-slate-700 p-0">
            {asset.swatchThumbUrl && !imgBroken ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={asset.swatchThumbUrl}
                alt={asset.displayName}
                className="block h-full w-full object-cover"
                onError={() => setImgBroken(true)}
              />
            ) : (
              <span
                className="block h-full w-full"
                style={{ backgroundColor: asset.hexCode ?? "#334155" }}
                title={asset.hexCode ?? "No swatch"}
              />
            )}
          </span>
        </button>
      </td>
      <td className="px-3 py-2.5">
        {asset.qualityStatus === "photoshoot_verified" ? (
          <button
            type="button"
            onClick={() => onInspect?.()}
            className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-300 px-2 py-0.5 text-[10px] font-medium text-emerald-900 cursor-pointer hover:bg-emerald-100"
          >
            <CheckCircle2 className="h-3 w-3" />
            2048px Ready
          </button>
        ) : (
          <span className="inline-flex rounded-full bg-amber-50 border border-amber-300 px-2 py-0.5 text-[10px] font-medium text-slate-700">
            Needs 2048px
          </span>
        )}
      </td>
      <td className="px-3 py-2.5">
        <span
          className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-slate-700"
          data-testid={`finish-sku-locked-${asset.sku}`}
          title="System-generated SKU — locked"
        >
          {skuLocked ? <Lock className="h-3 w-3 text-slate-700" /> : null}
          <input
            readOnly
            value={asset.sku}
            aria-readonly="true"
            className="w-32 cursor-not-allowed whitespace-nowrap rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] text-slate-700"
          />
        </span>
      </td>
      <td className="px-3 py-2.5">
        <div className="flex flex-col gap-1">
          <input
            value={displayName}
            onChange={(e) => {
              setDisplayName(e.target.value);
              setSaveFeedback("idle");
            }}
            readOnly={rosterLocked}
            aria-readonly={rosterLocked}
            title={rosterLocked ? "Certified roster label — read-only" : undefined}
            onBlur={() => void save()}
            data-testid={`finish-display-${asset.sku}`}
            className={`w-44 max-w-[200px] rounded px-2 py-1 text-xs ${FINISH_INPUT} ${
              rosterLocked ? "cursor-not-allowed bg-slate-50" : ""
            }`}
          />
          {asset.vendorSku ? (
            <input
              readOnly
              value={asset.vendorSku}
              title="Vendor / Mill SKU"
              data-testid={`finish-vendor-${asset.sku}`}
              className={`w-36 cursor-default rounded px-1.5 py-0.5 font-mono text-[10px] text-sky-700 ${FINISH_INPUT}`}
            />
          ) : null}
          <span
            className="text-[10px] font-semibold text-emerald-900"
            data-testid={`finish-save-feedback-${asset.sku}`}
          >
            {saveFeedback === "saving"
              ? "Saving…"
              : saveFeedback === "saved"
                ? "Saved ✓"
                : "\u00a0"}
          </span>
        </div>
      </td>
      <td className="px-3 py-2.5">
        {(() => {
          const ui = resolvePatternRepeatUi({
            sku: asset.sku,
            finishCategory: asset.finishCategory,
            patternRepeatWIn: asset.patternRepeatWIn,
            patternRepeatHIn: asset.patternRepeatHIn,
          });
          if (ui.mode === "pill") {
            return (
              <span
                className="inline-flex rounded-full bg-slate-100 border border-slate-300 px-2 py-0.5 text-[10px] font-medium text-slate-800"
                data-testid={`pattern-repeat-pill-${asset.sku}`}
                data-pill-kind={ui.kind}
              >
                {ui.label}
              </span>
            );
          }
          return (
            <div className="flex items-center gap-1" data-testid={`pattern-repeat-inputs-${asset.sku}`}>
              <input
                inputMode="decimal"
                value={repeatW}
                onChange={(e) => setRepeatW(e.target.value)}
                onBlur={() => void save()}
                placeholder="W"
                aria-label='Pattern repeat width (in)'
                className={`${COMPACT_NUM_INPUT} rounded font-mono text-[11px] ${FINISH_INPUT}`}
                data-testid={`cal-patternRepeatWIn-${asset.sku}`}
              />
              <span className="text-slate-700">×</span>
              <input
                inputMode="decimal"
                value={repeatH}
                onChange={(e) => setRepeatH(e.target.value)}
                onBlur={() => void save()}
                placeholder="H"
                aria-label='Pattern repeat height (in)'
                className={`${COMPACT_NUM_INPUT} rounded font-mono text-[11px] ${FINISH_INPUT}`}
                data-testid={`cal-patternRepeatHIn-${asset.sku}`}
              />
            </div>
          );
        })()}
      </td>
      <td className="px-3 py-2.5">
        <div className="flex items-center gap-1">
          <input
            inputMode="decimal"
            value={textureScale}
            onChange={(e) => setTextureScale(e.target.value)}
            onBlur={() => void save()}
            placeholder="Scale"
            title="Texture Scale (in) for Yardi 3D plugin"
            className={`${COMPACT_NUM_INPUT} rounded font-mono text-[11px] ${FINISH_INPUT}`}
            data-testid={`cal-textureScale-${asset.sku}`}
          />
          <span className="text-[10px] font-semibold text-slate-700">in</span>
        </div>
      </td>
      <td className="min-w-[165px] whitespace-nowrap px-3 py-2.5">
        {asset.finishCategory === "fabric" ? (
          <span
            className="inline-flex rounded-full bg-slate-100 border border-slate-300 px-2 py-0.5 text-[10px] font-medium text-slate-800"
            title="fabric_sku"
          >
            Cushion &amp; Pillow
          </span>
        ) : asset.finishCategory === "dekton" ? (
          <span
            className="inline-flex rounded-full bg-slate-100 border border-slate-300 px-2 py-0.5 text-[10px] font-medium text-slate-800"
            title="dekton"
          >
            Dekton Tabletop
          </span>
        ) : (
          <span
            className="inline-flex rounded-full bg-amber-50 border border-amber-300 px-2 py-0.5 text-[10px] font-medium text-amber-950"
            title="powder_coat"
          >
            Aluminum Frame
          </span>
        )}
        {asset.finishCategory === "powder" && finishDef ? (
          <span
            className="mt-0.5 block text-[9px] text-slate-700"
            title={`Factory SKU: ${asset.sku}`}
            data-testid={`finish-factory-subtitle-${asset.sku}`}
          >
            {powderFactorySubtitle(asset.sku) ?? asset.sku}
          </span>
        ) : null}
      </td>
      <td className="px-3 py-2.5">
        <KatanaMatchPicker
          hubSku={asset.sku}
          hubName={asset.displayName}
          targetKind="finish"
          variant="compact"
          katanaVariantId={asset.katanaVariantId ?? null}
          katanaMatchedSku={asset.katanaMatchedSku ?? null}
          katanaMatchedName={asset.katanaMatchedName ?? null}
          katanaMatchLocked={Boolean(asset.katanaMatchLocked)}
          onToast={onToast}
          onMatched={() => onChanged()}
        />
      </td>
      <td className="px-3 py-2.5">
        <div className="flex min-w-[12rem] flex-col gap-1">
          <button
            type="button"
            data-testid={`update-swatch-image-${asset.sku}`}
            disabled={saving}
            onClick={() =>
              onUpdateSwatchImage?.(
                asset.texture2kUrl || asset.swatchThumbUrl ? "texture_2k" : "thumb",
              )
            }
            className="inline-flex items-center justify-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-50"
            title="Update Swatch Image — tune, compare, fail-safe replace"
          >
            Update Swatch Image
          </button>
          <div
            className="flex flex-col gap-0.5"
            data-testid={`finish-quick-pick-${asset.sku}`}
          >
            <span className="text-[8px] font-semibold uppercase tracking-wide text-slate-500">
              Quick pick file
            </span>
            <div className="flex flex-row gap-1">
              <DropButton
                label="↑ Swatch"
                accept={IMAGE_ACCEPT}
                busy={false}
                disabled={saving}
                onFile={(f) => requestReplace("thumb", f)}
                testId={`upload-thumb-${asset.sku}`}
              />
              <DropButton
                label="↑ 2048px"
                accept={IMAGE_ACCEPT}
                busy={false}
                disabled={saving}
                onFile={(f) => requestReplace("texture_2k", f)}
                testId={`upload-texture-${asset.sku}`}
              />
            </div>
          </div>
        </div>
      </td>
      <td className="px-3 py-2.5">
        {restoreMode ? (
          <button
            type="button"
            data-testid={`finish-row-restore-${asset.sku}`}
            onClick={() => onRestore?.(asset.sku)}
            className="rounded-lg border border-emerald-300 bg-emerald-50 border border-emerald-300 px-2 py-1 text-[10px] font-semibold text-emerald-900"
          >
            Restore
          </button>
        ) : (
          <button
            type="button"
            data-testid={`finish-row-archive-${asset.sku}`}
            title="Archive from e-commerce roster"
            onClick={() => onArchive(asset.sku, asset.displayName)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-rose-300 bg-rose-50 border border-rose-300 text-rose-900 hover:bg-rose-100"
          >
            <Archive className="h-3.5 w-3.5" />
          </button>
        )}
      </td>
    </tr>
  );
}

/**
 * Unified dark E-Commerce Certification & Handoff Portal —
 * default surface for `/embed/admin/master-catalog` (GHL tab).
 */
export default function EcommerceCertificationPortal({
  listings,
  listingsLoading,
  listingsError,
  miaApprovedCount,
  sowItemCount,
  parentCount = PHASE1_PARENT_COUNT,
  variationCount = PHASE1_VARIATION_COUNT,
  simpleCount = PHASE1_SIMPLE_COUNT,
  purchasableSkuCount = PHASE1_PURCHASABLE_SKU_COUNT,
  wooBadgeLabel,
  wooConfigured,
  initialTab = "products",
  isPartnerLinkSession = false,
  partnerToken = null,
  partnerIdentity = null,
  stagingGuardrail,
  onToast,
  onListingsChange,
  onOpenProductEdit,
  initialAssets,
  initialStackLayers,
  initialIntake,
  initialMiaResolutions,
  initialAddons,
  onAddonsChange,
  onRetryListings,
}: Props) {
  const { embedToken } = useEmbedSession();
  const [staffEmbedKey, setStaffEmbedKey] = useState<string | null>(null);
  const [staffPrefillEmail, setStaffPrefillEmail] = useState<string | null>(null);
  const [sentinelIssues, setSentinelIssues] = useState<SentinelIssueView[]>([]);
  const [sentinelComments, setSentinelComments] = useState<FamilyCommentView[]>([]);
  const [sentinelScanning, setSentinelScanning] = useState(false);
  const [sentinelLastScannedAt, setSentinelLastScannedAt] = useState<string | null>(null);
  const [approvalStudioCandidates, setApprovalStudioCandidates] = useState<
    ApprovalCandidateView[]
  >([]);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    setStaffEmbedKey(
      params.get("key") ||
        params.get("access_key") ||
        params.get("embedKey") ||
        null,
    );
    setStaffPrefillEmail(
      params.get("email") ||
        params.get("ghlUserEmail") ||
        partnerIdentity?.email ||
        null,
    );
  }, [partnerIdentity?.email]);

  const refreshSentinelInbox = useCallback(async () => {
    try {
      const res = await fetch("/api/sentinel/issues", {
        credentials: "include",
        headers: staffEmbedKey
          ? { "x-ccpatio-embed-key": staffEmbedKey }
          : undefined,
        cache: "no-store",
      });
      const data = (await res.json()) as {
        ok?: boolean;
        issues?: SentinelIssueView[];
        comments?: FamilyCommentView[];
      };
      if (data.ok) {
        setSentinelIssues(data.issues ?? []);
        setSentinelComments(data.comments ?? []);
      }
    } catch {
      /* soft */
    }
  }, [staffEmbedKey]);

  const refreshApprovalStudio = useCallback(async () => {
    try {
      const studioHeaders: Record<string, string> = {};
      if (staffEmbedKey) studioHeaders["x-ccpatio-embed-key"] = staffEmbedKey;
      // Phase 0 P0.2: the proxy strips the embed key on /api/*; the signed session
      // token is what the studio routes authenticate when GHL blocks cookies.
      if (embedToken) studioHeaders["x-ccpatio-embed-token"] = embedToken;
      const res = await fetch("/api/studio/approval/queue", {
        credentials: "include",
        headers: studioHeaders,
        cache: "no-store",
      });
      const data = (await res.json()) as {
        ok?: boolean;
        candidates?: ApprovalCandidateView[];
      };
      if (res.ok && data.candidates) {
        setApprovalStudioCandidates(data.candidates);
      }
    } catch {
      /* soft — queue stays empty when the Hub is unreachable or auth fails */
    }
  }, [staffEmbedKey, embedToken]);

  useEffect(() => {
    void refreshSentinelInbox();
    void refreshApprovalStudio();
  }, [refreshSentinelInbox, refreshApprovalStudio]);

  const [tab, setTab] = useState<PortalTab>(initialTab);
  const [workspace, setWorkspace] = useState<OpsWorkspaceView>(() =>
    workspaceViewFromPortalTab(initialTab),
  );
  const [catalogSubTab, setCatalogSubTab] = useState<CatalogSubTab>(() =>
    initialTab === "finishes" ||
    initialTab === "needs_review" ||
    initialTab === "layout_preview"
      ? initialTab
      : "products",
  );
  const [studioSubTab, setStudioSubTab] = useState<StudioSubTab>(() =>
    initialTab === "swatches_media" ? "swatches_media" : "intake",
  );
  const [syncSubTab, setSyncSubTab] = useState<SyncSubTab>(() =>
    initialTab === "stack_health" ? "stack_health" : "sync",
  );

  /** Contextual sub-tab click — never mutates the top workspace selector. */
  function goTab(next: PortalTab) {
    if (!portalTabBelongsToWorkspace(next, workspace)) return;
    setTab(next);
    if (
      next === "products" ||
      next === "finishes" ||
      next === "needs_review" ||
      next === "layout_preview"
    ) {
      setCatalogSubTab(next);
    } else if (next === "intake" || next === "swatches_media") {
      setStudioSubTab(next);
    } else if (next === "sync" || next === "stack_health") {
      setSyncSubTab(next);
    }
  }

  function goWorkspace(view: OpsWorkspaceView) {
    setWorkspace(view);
    if (view === "catalog") {
      setTab(catalogSubTab);
    } else if (view === "studio3d") {
      setTab(studioSubTab);
    } else if (view === "sync") {
      setTab(syncSubTab);
    }
    // orders: workspace-only shell — leave last tab intact; second row hides
  }

  /** Cross-workspace deep link (top selector + sub-tab together). */
  function goWorkspaceTab(view: OpsWorkspaceView, next: PortalTab) {
    setWorkspace(view);
    setTab(next);
    if (
      next === "products" ||
      next === "finishes" ||
      next === "needs_review" ||
      next === "layout_preview"
    ) {
      setCatalogSubTab(next);
    } else if (next === "intake" || next === "swatches_media") {
      setStudioSubTab(next);
    } else if (next === "sync" || next === "stack_health") {
      setSyncSubTab(next);
    }
  }
  const [activityDrawerOpen, setActivityDrawerOpen] = useState(false);
  // Phase 7: Build & Ship Lead-Time Studio (partners open it read-only; saves answer 403).
  const [leadTimeStudioOpen, setLeadTimeStudioOpen] = useState(false);
  // Phase 8: ✨ Walk Me Through tour + Cascading Explorer (collection → type → readiness lens).
  const [tourOpen, setTourOpen] = useState(false);
  const [explorerCollection, setExplorerCollection] = useState<string>(ALL_COLLECTIONS_KEY);
  const [explorerLens, setExplorerLens] = useState<ReadinessLensKey>("all");
  const [leadTimeRules, setLeadTimeRules] = useState<LeadTimeRule[]>([]);
  useEffect(() => {
    // Read-only: stored lead-time rules for the Build & Ship pill on each card (defaults if none).
    let cancelled = false;
    void getLeadTimeStudioAction(embedToken)
      .then((res) => {
        if (cancelled || !res || !("rules" in res) || !Array.isArray(res.rules)) return;
        setLeadTimeRules(res.rules as LeadTimeRule[]);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [embedToken]);
  const [intakeItems, setIntakeItems] = useState<FinishIntakeView[]>(() => initialIntake ?? []);
  const [intakeError, setIntakeError] = useState<string | null>(null);
  const [intakeLoading, setIntakeLoading] = useState(false);
  const [syncSkuQuery, setSyncSkuQuery] = useState("");
  const [syncSkuOpen, setSyncSkuOpen] = useState(false);
  const [syncSku, setSyncSku] = useState("");
  const [harvestDiffOpen, setHarvestDiffOpen] = useState(false);
  const [finishSubFilter, setFinishSubFilter] = useState<FinishSubFilter>("all_active");
  const [archivedAssets, setArchivedAssets] = useState<FinishAssetView[]>([]);
  const [archivedProducts, setArchivedProducts] = useState<
    Array<{
      id: string;
      globalSku: string;
      wooSku: string | null;
      productName: string;
      collectionLabel: string;
      archivedAt: string | null;
    }>
  >([]);
  const [stagedChanges, setStagedChanges] = useState<StagedPortalChange[]>([]);
  const [committing, setCommitting] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<
    (ArchiveImpactTarget & { listingId?: string }) | null
  >(null);
  const [guidance, setGuidance] = useState<string | null>(null);
  const [productTypeFilter, setProductTypeFilter] = useState<ProductTypeFilter>("all");
  const [readinessFilter, setReadinessFilter] = useState<ReadinessFilter>("none");
  const [miaItems, setMiaItems] = useState<MiaResolutionRow[]>(() => initialMiaResolutions ?? []);
  const [miaResolutionCount, setMiaResolutionCount] = useState(
    () => initialMiaResolutions?.length ?? 0,
  );
  const [openConflictSkus, setOpenConflictSkus] = useState<Set<string>>(() => {
    const skus = new Set<string>();
    for (const item of initialMiaResolutions ?? []) {
      if (item.skuA) skus.add(item.skuA.trim().toUpperCase());
      if (item.skuB) skus.add(item.skuB.trim().toUpperCase());
    }
    return skus;
  });
  const [tab3View, setTab3View] = useState<
    "all" | "certified" | "needs_attention" | "families" | "mia_resolution"
  >("families");
  const [launchPhaseScope, setLaunchPhaseScope] = useState<LaunchPhaseScope>(
    DEFAULT_LAUNCH_PHASE_SCOPE,
  );
  const [showOffWebsiteCatalog, setShowOffWebsiteCatalog] = useState(false);
  const [offWebsiteCount, setOffWebsiteCount] = useState<number | null>(null);
  const [offWebsiteSearch, setOffWebsiteSearch] = useState("");
  const [mintOpen, setMintOpen] = useState(false);
  const [sectionalBuilderOpen, setSectionalBuilderOpen] = useState(false);
  const [sectionalBuilderTargetSku, setSectionalBuilderTargetSku] = useState<string | null>(null);
  const [fixingSizeTitleSku, setFixingSizeTitleSku] = useState<string | null>(null);
  const [addVariantFamily, setAddVariantFamily] = useState<WebsiteFamilyCard | null>(null);
  const [syncingFamilyKey, setSyncingFamilyKey] = useState<string | null>(null);
  const [familyActionBanner, setFamilyActionBanner] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);
  const [censusPanelOpen, setCensusPanelOpen] = useState(false);
  const [censusMissingSkus, setCensusMissingSkus] = useState<string[]>([]);
  const [censusRawMissingCount, setCensusRawMissingCount] = useState(0);
  useEffect(() => {
    if (!addVariantFamily) return;
    setFamilyActionBanner({
      tone: "ok",
      text: `Opening Add Size / Config for ${addVariantFamily.familyTitle}…`,
    });
  }, [addVariantFamily]);
  const [assets, setAssets] = useState<FinishAssetView[]>(() => initialAssets ?? []);
  const [assetsLoading, setAssetsLoading] = useState(!(initialAssets && initialAssets.length > 0));
  const [assetsError, setAssetsError] = useState<string | null>(null);
  const [addName, setAddName] = useState<Partial<Record<FinishAssetCategory, string>>>({});
  const [adding, setAdding] = useState<FinishAssetCategory | null>(null);
  const [search, setSearch] = useState("");
  const [collection, setCollection] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [openQcSkus, setOpenQcSkus] = useState<ReadonlySet<string>>(() => new Set());
  const [downloadUrls, setDownloadUrls] = useState<{
    csv: string;
    spec: string;
    swatches: string;
    finishes: string;
    productsJson: string;
    finishesCsv: string;
    addonsJson: string;
  } | null>(null);
  const [wooConnConfig, setWooConnConfig] = useState<MaskedWooConnectionStatus | null>(null);
  const [wooConnLoading, setWooConnLoading] = useState(false);
  const [wooConnAuthError, setWooConnAuthError] = useState<string | null>(null);
  const [wooUrlInput, setWooUrlInput] = useState("");
  const [wooKeyInput, setWooKeyInput] = useState("");
  const [wooSecretInput, setWooSecretInput] = useState("");
  const [wooConnectSaving, setWooConnectSaving] = useState(false);
  const [wooConnectNotice, setWooConnectNotice] = useState<string | null>(null);
  const [partnerPolicy, setPartnerPolicy] = useState<PartnerPortalPolicy | null>(null);
  const [partnerHandoffUrl, setPartnerHandoffUrl] = useState<string>("");
  const [domainsInput, setDomainsInput] = useState("primeview.com, ccpatio.com");
  const [emailsInput, setEmailsInput] = useState("");
  const [allowedEmailsEditing, setAllowedEmailsEditing] = useState(false);
  const [policySaving, setPolicySaving] = useState(false);
  const [partnerStorefrontLayout, setPartnerStorefrontLayout] =
    useState<PartnerStorefrontLayoutHandoff | null>(null);
  const [shippingPickupPolicy, setShippingPickupPolicy] =
    useState<ShippingPickupPolicy | null>(null);
  const [shippingPickupSaving, setShippingPickupSaving] = useState(false);
  const [gaapSeedBusy, setGaapSeedBusy] = useState(false);
  const [gaapSeedNote, setGaapSeedNote] = useState<string | null>(null);
  const [connectionCheckBusy, setConnectionCheckBusy] = useState(false);
  const [connectionCheckResult, setConnectionCheckResult] =
    useState<HubConnectionCheckResult | null>(null);
  const [connectionCheckError, setConnectionCheckError] = useState<string | null>(null);
  const [testOrderCheckBusy, setTestOrderCheckBusy] = useState(false);
  const [testOrderCheckResult, setTestOrderCheckResult] =
    useState<TaggedTestOrderCheckResult | null>(null);
  const [testOrderCheckError, setTestOrderCheckError] = useState<string | null>(null);
  const [simulatedProofBusy, setSimulatedProofBusy] = useState(false);
  const [simulatedProofResult, setSimulatedProofResult] =
    useState<SimulatedWooOrderProofResult | null>(null);
  const [simulatedProofError, setSimulatedProofError] = useState<string | null>(null);
  const [webhookUrl, setWebhookUrl] = useState("https://hub.ccpatio.com/api/webhooks/woocommerce");
  const [dryRunJson, setDryRunJson] = useState<string | null>(null);
  const [addErrors, setAddErrors] = useState<Partial<Record<FinishAssetCategory, string>>>({});
  const [stagingBusy, setStagingBusy] = useState<"swatches_scales" | "certified_catalog" | null>(
    null,
  );
  const [stagingNote, setStagingNote] = useState<string | null>(null);
  const [pushPreflight, setPushPreflight] = useState<{
    kind: "swatches_scales" | "certified_catalog" | "family_sku";
    family?: WebsiteFamilyCard;
    sku?: string;
  } | null>(null);
  const [pushPreflightSummary, setPushPreflightSummary] =
    useState<MutationPreflightSummary | null>(null);
  const [pushDestination, setPushDestination] =
    useState<WooTargetEnvironment>("Staging");
  const [pushTypedConfirmation, setPushTypedConfirmation] = useState("");
  const [lightboxAsset, setLightboxAsset] = useState<FinishAssetView | null>(null);
  const [productLightbox, setProductLightbox] = useState<{
    sku: string;
    title: string;
    imageUrl: string;
    collection: string;
  } | null>(null);
  const [stagedReplace, setStagedReplace] = useState<{
    sku: string;
    slot: StagedMediaReplaceSlot;
    kind: StagedMediaReplaceKind;
    currentUrl: string | null;
    currentThumbUrl?: string | null;
    sourceUrl?: string | null;
    preferLoadExisting?: boolean;
    displayName?: string | null;
    finishCategory?: string | null;
    filename?: string | null;
    sha256?: string | null;
    initialFile?: File | null;
    wooSku?: string | null;
  } | null>(null);
  const [photoPickerSku, setPhotoPickerSku] = useState<string | null>(null);
  /** Leaving workspace / sub-tab / finish filter must not leave a stuck staged spinner or error. */
  useEffect(() => {
    setStagedReplace(null);
    setLightboxAsset(null);
    setProductLightbox(null);
    setPhotoPickerSku(null);
  }, [tab, workspace, finishSubFilter]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const res = await listSkusWithOpenQcNotesAction({ embedToken });
      if (cancelled || !res.ok) return;
      setOpenQcSkus(new Set(res.skus.map((s) => s.trim().toUpperCase())));
    })();
    return () => {
      cancelled = true;
    };
  }, [embedToken, listings]);
  const [catalogShapeFilter, setCatalogShapeFilter] = useState<CatalogShapeFilter>("all");
  const [operatorInfoOpen, setOperatorInfoOpen] = useState(false);
  const [policyInfoOpen, setPolicyInfoOpen] = useState(false);
  const [addons, setAddons] = useState<StorefrontAddonView[]>(() => initialAddons ?? []);
  /** Live Woo probe for Tab 4 — never trust env-only `wooConfigured` for a green badge. */
  const [wooProbe, setWooProbe] = useState<
    | { state: "probing" }
    | { state: "ok"; host: string }
    | { state: "failed"; reason: string; httpStatus?: number }
  >({ state: "probing" });

  /** Monotonic probe id — only the newest request may write `wooProbe` (no stale overwrites). */
  const wooProbeRequestRef = useRef(0);
  const wooProbeInFlightRef = useRef(false);
  const wooProbeStateRef = useRef<"probing" | "ok" | "failed">("probing");
  useEffect(() => {
    wooProbeStateRef.current = wooProbe.state;
  }, [wooProbe.state]);

  const runWooProbe = useCallback(async () => {
    const requestId = ++wooProbeRequestRef.current;
    wooProbeInFlightRef.current = true;
    setWooProbe({ state: "probing" });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Server actions are queued one-at-a-time; never let a slow neighbour pin the badge on
      // "Checking Woo…" forever — fall back to an actionable failure after 10s.
      const result = await Promise.race([
        testWooConnectionAction(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  `Woo probe timed out after ${WOO_PROBE_TIMEOUT_MS / 1000}s — click Test Woo Connection to retry.`,
                ),
              ),
            WOO_PROBE_TIMEOUT_MS,
          );
        }),
      ]);
      if (requestId === wooProbeRequestRef.current) {
        if (result.ok) {
          setWooProbe({ state: "ok", host: result.host });
        } else {
          setWooProbe({
            state: "failed",
            reason: result.reason,
            httpStatus: result.httpStatus,
          });
        }
      }
      return result;
    } catch (err) {
      const reason = err instanceof Error ? err.message : "Woo probe threw";
      if (requestId === wooProbeRequestRef.current) {
        setWooProbe({ state: "failed", reason, httpStatus: 500 });
      }
      return { ok: false as const, reason };
    } finally {
      if (timer) clearTimeout(timer);
      if (requestId === wooProbeRequestRef.current) wooProbeInFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (tab !== "sync") return;
    setWooConnLoading(true);
    setWooConnAuthError(null);
    void getWooConnectionConfigAction(embedToken).then((res) => {
      setWooConnLoading(false);
      if (!res.ok) {
        setWooConnAuthError(res.error);
        onToast?.(res.error);
        return;
      }
      setWooConnConfig(res.config);
      if (res.config.baseUrl) {
        setWooUrlInput((prev) => (!prev ? res.config.baseUrl : prev));
      }
      // Prefer bundled GET probe so badges flip to Connected without a null-config flash.
      if (res.probe?.ok) {
        setWooProbe({
          state: "ok",
          host: res.probe.host,
        });
      } else if (res.probe && res.probe.ok === false) {
        setWooProbe({
          state: "failed",
          reason: res.probe.reason || "Woo probe failed",
          httpStatus: res.probe.httpStatus,
        });
      } else if (wooProbeStateRef.current !== "ok" && !wooProbeInFlightRef.current) {
        void runWooProbe();
      }
    });
    if (!isPartnerLinkSession) {
      void getPartnerPortalPolicyAction(embedToken).then((res) => {
        if (!res.ok) return;
        setPartnerPolicy(res.policy);
        setPartnerHandoffUrl(res.handoffUrl);
        setDomainsInput(res.policy.allowedDomains.join(", "));
        setEmailsInput(res.policy.allowedEmails.join(", "));
      });
      void getShippingPickupPolicyAction(embedToken).then((res) => {
        if (!res.ok) return;
        setShippingPickupPolicy(res.policy);
      });
    }
  }, [tab, runWooProbe, embedToken, isPartnerLinkSession, onToast]);

  /** Live partner path: load saved storefront layout + PrimeView build directives. */
  useEffect(() => {
    if (!isPartnerLinkSession) {
      setPartnerStorefrontLayout(null);
      return;
    }
    let cancelled = false;
    void getPartnerStorefrontLayoutHandoffAction(embedToken).then((res) => {
      if (cancelled || !res.ok) return;
      setPartnerStorefrontLayout(res.storefrontLayout);
    });
    return () => {
      cancelled = true;
    };
  }, [isPartnerLinkSession, embedToken]);

  const reconciled = useMemo(
    () => reconcileMiaApprovedCounts(listings),
    [listings],
  );
  const approvedShown = listings.length ? reconciled.miaApprovedCount : miaApprovedCount;
  const sowShown = listings.length ? reconciled.sowItemCount : sowItemCount || PHASE1_SOW_ITEM_COUNT;
  const quoteTesterSkus = useMemo(() => {
    const source = isPartnerLinkSession
      ? listings.filter((listing) => isPhase1StorefrontRow(listing))
      : listings;
    const seen = new Set<string>();
    return source.flatMap((listing) => {
      const sku = (listing.wooSku || listing.globalSku).trim();
      const key = sku.toUpperCase();
      if (!key || seen.has(key)) return [];
      seen.add(key);
      return [{
        sku,
        label:
          `${listing.storefrontDisplayTitle ||
            storefrontDisplayTitle(listing.productName) ||
            stripFinBracketsFromTitle(listing.productName) ||
            listing.productName}${
            ((listing.attributes ?? {}) as Record<string, unknown>).config_pill
              ? ` · ${String(((listing.attributes ?? {}) as Record<string, unknown>).config_pill)}`
              : ""
          }`,
      }];
    });
  }, [isPartnerLinkSession, listings]);

  const loadAssets = useCallback(async () => {
    setAssetsLoading(true);
    const res = await listFinishAssetsForPortal(embedToken);
    if (res.ok) {
      setAssets(res.assets);
      setArchivedAssets(res.archivedAssets ?? []);
      setAssetsError(null);
    } else {
      setAssetsError(res.error);
    }
    setAssetsLoading(false);
  }, [embedToken]);

  const loadAddons = useCallback(async () => {
    const res = await listStorefrontAddonsAction(embedToken);
    if (res.ok) {
      setAddons(res.addons);
      onAddonsChange?.(res.addons);
    }
  }, [embedToken, onAddonsChange]);

  useEffect(() => {
    if (!initialAssets || initialAssets.length === 0) {
      void loadAssets();
    }
    if (!initialAddons || initialAddons.length === 0) {
      void loadAddons();
    }
  }, [initialAssets, loadAssets, loadAddons, initialAddons]);

  useEffect(() => {
    if (
      tab === "finishes" &&
      finishSubFilter === "archived" &&
      archivedAssets.length === 0 &&
      !assetsLoading
    ) {
      void loadAssets();
    }
  }, [tab, finishSubFilter, archivedAssets.length, assetsLoading, loadAssets]);

  const refreshIntake = useCallback(async () => {
    setIntakeLoading(true);
    const res = await listFinishIntakeAction({ embedToken });
    if (res.ok) {
      setIntakeItems(res.items);
      setIntakeError(res.powderWarning);
      if (res.powderPatched.length > 0) void loadAssets();
    } else {
      setIntakeError(res.error);
    }
    setIntakeLoading(false);
  }, [loadAssets, embedToken]);

  // SSR normally hydrates the queue; fetch only when it did not (or came back empty).
  useEffect(() => {
    if (!initialIntake || initialIntake.length === 0) void refreshIntake();
  }, [initialIntake, refreshIntake]);

  /** Products missing media OR freight dims — Tab 1 Mode B queue. */
  const productsNeedingMedia = useMemo(
    () =>
      listings
        .filter((l) => {
          const dimsReady =
            freightDimsBadge({
              weightLb: l.hubWeight,
              lengthIn: l.hubLength,
              widthIn: l.hubDepth,
              heightIn: l.hubHeight,
            }) === "Ready";
          const hasMedia = Boolean(l.model3dGlbUrl || l.imageUrl);
          return !dimsReady || !hasMedia;
        })
        .map((l) => ({
          wooSku: (l.wooSku || l.globalSku).toUpperCase(),
          title: stripFinBracketsFromTitle(l.productName) || l.productName,
        })),
    [listings],
  );

  const syncSkuOptions = useMemo(() => {
    const q = syncSkuQuery.trim().toLowerCase();
    return listings
      .map((l) => ({
        sku: l.globalSku,
        label: stripFinBracketsFromTitle(l.productName) || l.productName,
        woo: (l.wooSku ?? "").toUpperCase(),
      }))
      .filter(
        (o) =>
          !q ||
          o.sku.toLowerCase().includes(q) ||
          o.woo.toLowerCase().includes(q) ||
          o.label.toLowerCase().includes(q),
      )
      .slice(0, 40);
  }, [listings, syncSkuQuery]);

  const handleDrawerAction = useCallback(
    async (_layerId: string, actionId: string) => {
      if (actionId === "qbo_verify_token") {
        const res = await verifyLiveQboTokenAction();
        onToast(res.ok ? `QBO token valid — ${res.companyName ?? "OK"}` : res.error);
      } else if (actionId === "qbo_verify_credentials_pair") {
        const res = await verifyQboCredentialsPairAction();
        onToast(
          res.ok
            ? `${res.label} · secretSha256Prefix8=${res.secretSha256Prefix8} · oauth_error=${res.oauthError ?? "n/a"}`
            : res.error,
        );
      } else if (actionId === "fedex_view_missing_dims") {
        goWorkspaceTab("catalog", "products");
        setReadinessFilter("missing_dims");
        const localSkus = listings
          .filter((l) =>
            storefrontMissingFreightDims({
              globalSku: l.globalSku,
              hubWeight: l.hubWeight,
              hubLength: l.hubLength,
              hubDepth: l.hubDepth,
              hubHeight: l.hubHeight,
            }),
          )
          .map((l) => l.globalSku);
        setCensusMissingSkus(localSkus);
        setCensusPanelOpen(true);
        setGuidance(
          "Filtered to products missing freight dimensions — VIEW CENSUS BREAKDOWN open.",
        );
        if (!isPartnerLinkSession) {
          void getExecutiveStackHealthAction(embedToken).then((res) => {
            if (!res.ok) return;
            setCensusRawMissingCount(res.health.rawSnapshotMissingDimsCount ?? 0);
            if (res.health.missingDimsSkus?.length) {
              setCensusMissingSkus(res.health.missingDimsSkus);
            }
          });
        }
      } else if (actionId === "woo_held_orders") {
        onToast("Held orders are managed in WooCommerce admin → Orders → On Hold.");
        setGuidance("View held orders in WooCommerce admin → Orders → On Hold.");
      } else if (actionId === "layer_reprobe" || actionId === "layer_recheck") {
        onToast("Re-checking live connections…");
      }
    },
    [onToast, listings, embedToken, isPartnerLinkSession],
  );

  const loadMiaResolutionCount = useCallback(async () => {
    const res = await listOpenMiaResolutions(embedToken);
    if (res.ok) {
      setMiaItems(res.items);
      setMiaResolutionCount(res.items.length);
      const skus = new Set<string>();
      for (const item of res.items) {
        if (item.skuA) skus.add(item.skuA.trim().toUpperCase());
        if (item.skuB) skus.add(item.skuB.trim().toUpperCase());
      }
      setOpenConflictSkus(skus);
    }
  }, [embedToken]);

  useEffect(() => {
    if (initialMiaResolutions === undefined) {
      void loadMiaResolutionCount();
    }
  }, [initialMiaResolutions, loadMiaResolutionCount]);

  useEffect(() => {
    if (tab !== "sync" || downloadUrls !== null) return;
    void getPrimeviewHandoffDownloadUrls(embedToken).then((res) => {
      if (!res.ok) return;
      setDownloadUrls({
        csv: res.csv,
        spec: res.spec,
        swatches: res.swatches,
        finishes: res.finishes ?? res.swatches,
        productsJson: res.productsJson,
        finishesCsv: res.finishesCsv,
        addonsJson: res.addonsJson,
      });
    });
  }, [tab, downloadUrls, embedToken]);

  const collections = useMemo(
    () => [...new Set(listings.map((l) => l.collectionLabel).filter(Boolean))].sort(),
    [listings],
  );

  /**
   * Phase 8: one readiness row per listing (photo · net sizes · copy & price · Mia certified ·
   * live on website) for the Cascading Explorer, System Pulse meter and Studio View cards.
   */
  const explorerRowById = useMemo(() => {
    const map = new Map<string, ExplorerRow>();
    for (const l of listings) {
      const vendor = l.thirdParty?.vendorName ?? null;
      const origin = resolveLeadTimeOriginKind({
        globalSku: l.globalSku,
        vendorName: vendor,
        productName: l.productName,
        collectionLabel: l.collectionLabel,
      });
      const hasPrice = Boolean(l.aluminumMsrp || (l.aluminumMsrpValue != null && l.aluminumMsrpValue > 0));
      const hasCopy = Boolean((l.marketingDescription ?? "").replace(/<[^>]*>/g, "").trim());
      map.set(l.id, {
        id: l.id,
        globalSku: l.globalSku,
        productName: l.productName,
        collectionLabel: l.collectionLabel,
        partnerBrand: origin === "third_party" ? publicVendorBrand(vendor || l.collectionLabel) || null : null,
        isLive: isPhase1Launch(l.launchPhase),
        miaCertified: Boolean(l.miaApproved),
        hasPhoto: Boolean(l.imageUrl || l.galleryImageUrls?.[0]),
        hasNetSizes: Boolean(
          formatBuildDims({
            width: l.overallWidthIn,
            depth: l.overallDepthIn,
            height: l.overallHeightIn,
            diameter: l.diameterIn,
          }),
        ),
        hasCopyAndPrice: hasPrice && hasCopy,
      });
    }
    return map;
  }, [listings]);

  /** Explorer base: the storefront rows in the current website launch group. */
  const explorerBaseRows = useMemo(
    () =>
      filterByLaunchPhaseScope(
        listings
          .filter((l) => !isExcludedFromMiaStorefrontTabs(l.globalSku))
          .map((l) => ({ ...l, launchPhase: l.launchPhase ?? "later" })),
        launchPhaseScope,
      )
        .map((l) => explorerRowById.get(l.id))
        .filter((r): r is ExplorerRow => Boolean(r)),
    [listings, launchPhaseScope, explorerRowById],
  );

  /** System Pulse meter over every storefront row (not just the current filter). */
  const pulseMeter = useMemo(
    () =>
      catalogReadinessMeter(
        listings
          .filter((l) => !isExcludedFromMiaStorefrontTabs(l.globalSku))
          .map((l) => explorerRowById.get(l.id))
          .filter((r): r is ExplorerRow => Boolean(r)),
      ),
    [listings, explorerRowById],
  );

  /** Phase 8: listing lookup by SKU for Studio View cards (hero, dots, Build & Ship pill). */
  const listingBySku = useMemo(() => {
    const map = new Map<string, Phase1Listing>();
    for (const l of listings) {
      map.set(l.globalSku.toUpperCase(), l);
      if (l.wooSku) map.set(l.wooSku.toUpperCase(), l);
    }
    return map;
  }, [listings]);
  const leadTimeIndex = useMemo(() => indexLeadTimeRules(leadTimeRules), [leadTimeRules]);

  const studioMetaFor = useCallback(
    (card: WebsiteFamilyCard): StudioCardMeta | null => {
      const members = card.children
        .map((c) => listingBySku.get(c.globalSku.toUpperCase()))
        .filter((l): l is Phase1Listing => Boolean(l));
      const first = members[0] ?? null;
      const heroUrl =
        card.children.find((c) => c.imageUrl)?.imageUrl ??
        members.find((l) => l.imageUrl || l.galleryImageUrls?.[0])?.imageUrl ??
        members.find((l) => l.galleryImageUrls?.[0])?.galleryImageUrls?.[0] ??
        null;
      const dims = card.children.map((c) => c.buildDimsLabel).filter((d): d is string => Boolean(d));
      const netDims = dims.length === 0 ? null : dims.length === 1 ? dims[0]! : `${dims[0]} + ${dims.length - 1} more`;
      const dots = familyReadinessDots(
        members.map((l) => {
          const r = explorerRowById.get(l.id);
          return r
            ? readinessDotsFor(r)
            : { photo: false, netSizes: false, copyAndPrice: false, miaCertified: Boolean(l.miaApproved) };
        }),
      );
      let shipPill: string | null = null;
      if (first) {
        const vendorName = first.thirdParty?.vendorName ?? null;
        const originKind = resolveLeadTimeOriginKind({
          globalSku: first.globalSku,
          vendorName,
          productName: first.productName,
          collectionLabel: first.collectionLabel,
        });
        const resolved = resolveLeadTime(
          {
            globalSku: first.globalSku,
            familySku: familyRuleSkuAmong(
              card.children.map((c) => c.globalSku),
              leadTimeIndex,
            ),
            vendorName,
            originKind,
          },
          leadTimeIndex,
        );
        shipPill = buildShipPillLabel(resolved);
      }
      return {
        heroUrl,
        netDims,
        startingMsrp: startingMsrpLabel(card.children.map((c) => c.aluminumMsrp)),
        dots,
        shipPill,
      };
    },
    [listingBySku, explorerRowById, leadTimeIndex],
  );

  /** Phase 8: brand / family / product choices for the Lead-Time Studio picker. */
  const leadTimeCatalog = useMemo<LeadTimeCatalogItem[]>(() => {
    const storefront = listings.filter((l) => !isExcludedFromMiaStorefrontTabs(l.globalSku));
    // Same website-family grouping as Studio View, so "Product Family" lists real families.
    const familyOf = new Map<string, { title: string; skus: string[] }>();
    if (leadTimeStudioOpen) {
      for (const card of buildWebsiteFamilyCards(
        storefront.map((l) => ({
          id: l.id,
          globalSku: l.globalSku,
          wooSku: l.wooSku,
          productName: l.productName,
          storefrontDisplayTitle: (l as { storefrontDisplayTitle?: string | null }).storefrontDisplayTitle ?? null,
          attributes: (l.attributes ?? {}) as Record<string, unknown>,
          aluminumMsrpValue: l.aluminumMsrpValue ?? null,
          collectionLabel: l.collectionLabel,
        })),
      )) {
        const skus = card.children.map((c) => c.globalSku);
        for (const sku of skus) familyOf.set(sku.toUpperCase(), { title: card.familyTitle, skus });
      }
    }
    return storefront.map((l) => {
      const fam = familyOf.get(l.globalSku.toUpperCase());
      return {
        globalSku: l.globalSku,
        productName: l.productName,
        collectionLabel: l.collectionLabel,
        vendorName: l.thirdParty?.vendorName ?? null,
        familyTitle: fam && fam.skus.length > 1 ? fam.title : null,
        familySkus: fam && fam.skus.length > 1 ? fam.skus : null,
      };
    });
  }, [listings, leadTimeStudioOpen]);

  /** Phase 8: live numbers for the ✨ Walk Me Through tour. */
  const tourStats = useMemo<TourStats>(() => {
    const storefront = listings.filter((l) => !isExcludedFromMiaStorefrontTabs(l.globalSku));
    const rowsForTour = storefront
      .map((l) => explorerRowById.get(l.id))
      .filter((r): r is ExplorerRow => Boolean(r));
    return {
      products: storefront.length,
      collections: new Set(storefront.map((l) => l.collectionLabel || "Uncategorized")).size,
      withPhoto: rowsForTour.filter((r) => r.hasPhoto).length,
      missingPhoto: rowsForTour.filter((r) => !r.hasPhoto).length,
      curatedGalleries: storefront.filter((l) => Boolean(l.galleryCurated)).length,
      withAddOns: storefront.filter((l) => (l.assignedAddons?.length ?? 0) > 0).length,
      leadTimeRules: leadTimeRules.length,
      live: pulseMeter.live,
      miaCertified: pulseMeter.miaCertified,
      readyToCertify: rowsForTour.filter((r) => matchesReadinessLens(r, "ready_to_certify")).length,
      readyForSearchAndAi: pulseMeter.readyForSearchAndAi,
    };
  }, [listings, explorerRowById, leadTimeRules, pulseMeter]);

  const explorerView: ExplorerView = tab3View === "families" ? "studio" : "compact";
  const advancedFiltersActive = readinessFilter !== "none";

  /** The lens the explorer shows as active (an emptied warning lens falls back to All). */
  const explorerActiveLens = useMemo(
    () =>
      effectiveLens(explorerBaseRows, {
        collectionKey: explorerCollection,
        furnitureType: productTypeFilter,
        lens: explorerLens,
      }),
    [explorerBaseRows, explorerCollection, productTypeFilter, explorerLens],
  );

  const productRows = useMemo(() => {
    const q = search.toLowerCase().trim();
    // Phase 8: same name rules as before, from the shared pure module (+ "daybed" under swings).
    const typeMatch = (name: string) => matchesFurnitureType(name, productTypeFilter);
    let filtered = listings
      .filter((l) => {
        // PR #26: hide canaries / 3P-* fabrics / factory sub-parts from storefront tabs.
        if (isExcludedFromMiaStorefrontTabs(l.globalSku)) return false;
        if (collection && l.collectionLabel !== collection) return false;
        if (!typeMatch(l.productName)) return false;
        const explorerRow = explorerRowById.get(l.id);
        if (explorerRow && !inCollection(explorerRow, explorerCollection)) return false;
        if (explorerRow && !matchesReadinessLens(explorerRow, explorerActiveLens)) return false;
        if (statusFilter === "approved" && !l.miaApproved) return false;
        if (
          statusFilter === "spot_check" &&
          !needsMiaSpotCheck({
            globalSku: l.globalSku,
            attributes: l.attributes,
            wooSku: l.wooSku,
            miaApproved: l.miaApproved,
          })
        ) {
          return false;
        }
        const freight = freightDimsBadge({
          weightLb: l.hubWeight,
          lengthIn: l.hubLength,
          widthIn: l.hubDepth,
          heightIn: l.hubHeight,
        });
        if (readinessFilter === "missing_dims" && freight === "Ready") return false;
        if (readinessFilter === "needs_price" || readinessFilter === "unlinked_sku") {
          const flags = miaApprovedReadinessFlags({
            miaApproved: Boolean(l.miaApproved),
            aluminumMsrpValue: l.aluminumMsrpValue ?? null,
            aluminumMsrpLabel: l.aluminumMsrp ?? null,
            katanaVariantId: l.katanaVariantId ?? null,
            katanaMatchedSku: l.katanaMatchedSku ?? null,
          });
          if (readinessFilter === "needs_price" && !flags.includes("Needs Price")) return false;
          if (readinessFilter === "unlinked_sku" && !flags.includes("Unlinked SKU")) return false;
        }
        if (readinessFilter === "missing_media" && Boolean(l.model3dGlbUrl || l.imageUrl))
          return false;
        if (
          readinessFilter === "spot_check" &&
          !needsMiaSpotCheck({
            globalSku: l.globalSku,
            attributes: l.attributes,
            wooSku: l.wooSku,
            miaApproved: l.miaApproved,
          })
        ) {
          return false;
        }
        if (readinessFilter === "approved" && !l.miaApproved) return false;
        if (readinessFilter === "archived") return false;
        if (readinessFilter === "open_qc") {
          const sku = l.globalSku.trim().toUpperCase();
          const hasOpen =
            openQcSkus.has(sku) || attributesHaveOpenQcNotes(l.attributes);
          if (!hasOpen) return false;
        }
        if (!q) return true;
        return (
          l.productName.toLowerCase().includes(q) ||
          l.globalSku.toLowerCase().includes(q) ||
          (l.wooSku ?? "").toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.sheetOrder - b.sheetOrder || a.globalSku.localeCompare(b.globalSku));

    if (catalogShapeFilter === "variations") {
      filtered = filtered.filter((l) => /-(LS|RS)$/i.test(l.wooSku || l.globalSku));
    } else if (catalogShapeFilter === "simple") {
      filtered = filtered.filter((l) => {
        const sku = (l.wooSku || l.globalSku).toUpperCase();
        if (/-(LS|RS)$/i.test(sku)) return false;
        const vLabel = formatVariationsFacing({
          globalSku: l.globalSku,
          wooSku: l.wooSku,
          hasLsRsPair: false,
          variationCount: 1,
          productName: l.productName,
          collectionLabel: l.collectionLabel,
        });
        return vLabel === "Simple";
      });
    } else if (catalogShapeFilter === "parents") {
      const seen = new Set<string>();
      filtered = filtered.filter((l) => {
        const key = sowKeyFromSku(l.globalSku);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      filtered.sort((a, b) => {
        const aIsParent = !/-(LS|RS)$/i.test(a.wooSku || a.globalSku) ? 0 : 1;
        const bIsParent = !/-(LS|RS)$/i.test(b.wooSku || b.globalSku) ? 0 : 1;
        return aIsParent - bIsParent || a.globalSku.localeCompare(b.globalSku);
      });
    }

    if (tab3View === "certified") {
      filtered = filtered.filter((l) => l.miaApproved === true);
    } else if (tab3View === "needs_attention") {
      filtered = filtered.filter((l) => {
        const freight = freightDimsBadge({
          weightLb: l.hubWeight,
          lengthIn: l.hubLength,
          widthIn: l.hubDepth,
          heightIn: l.hubHeight,
        });
        return (
          !l.miaApproved ||
          freight !== "Ready" ||
          !Boolean(l.imageUrl || l.model3dGlbUrl) ||
          needsMiaSpotCheck({
            globalSku: l.globalSku,
            attributes: l.attributes,
            wooSku: l.wooSku,
            miaApproved: l.miaApproved,
          })
        );
      });
    }

    // Phase 1 Launch scope (default Phase 1 Only) — Mia focuses launch cohort.
    filtered = filterByLaunchPhaseScope(
      filtered.map((l) => ({
        ...l,
        launchPhase: l.launchPhase ?? "later",
      })),
      launchPhaseScope,
    );

    return filtered;
  }, [
    listings,
    search,
    collection,
    statusFilter,
    productTypeFilter,
    readinessFilter,
    catalogShapeFilter,
    tab3View,
    launchPhaseScope,
    openQcSkus,
    explorerRowById,
    explorerCollection,
    explorerActiveLens,
  ]);

  const launchPhaseCounts = useMemo(
    () =>
      countLaunchPhases(
        listings.map((l) => ({ launchPhase: l.launchPhase ?? "later" })),
      ),
    [listings],
  );

  const commerceBadgeCounts = useMemo(() => {
    const counts: Record<StorefrontCommerceBadge, number> = {
      buy_online: 0,
      showroom_quote: 0,
      hold_needs_photo: 0,
    };
    for (const l of listings) {
      counts[storefrontCommerceBadge({ launchPhase: l.launchPhase, heroImageUrl: l.imageUrl })] += 1;
    }
    return counts;
  }, [listings]);

  const hasActiveProductFilters =
    productTypeFilter !== "all" ||
    readinessFilter !== "none" ||
    catalogShapeFilter !== "all" ||
    statusFilter !== "all" ||
    launchPhaseScope !== DEFAULT_LAUNCH_PHASE_SCOPE ||
    Boolean(search.trim()) ||
    Boolean(collection.trim());

  const activeFilterChips = catalogActiveFilterChips({
    productTypeFilter,
    readinessFilter,
    catalogShapeFilter,
    statusFilter,
    launchPhaseScope,
    search,
    collection,
    resultCount: productRows.length,
    defaultLaunchPhaseScope: DEFAULT_LAUNCH_PHASE_SCOPE,
  });

  const productsEmptyCopy = catalogProductsEmptyState({
    hasActiveFilters: hasActiveProductFilters,
    listingsLoadedCount: listings.length,
    filterChips: activeFilterChips,
  });

  function clearProductFilters() {
    setProductTypeFilter("all");
    setReadinessFilter("none");
    setCatalogShapeFilter("all");
    setStatusFilter("all");
    setLaunchPhaseScope(DEFAULT_LAUNCH_PHASE_SCOPE);
    setSearch("");
    setCollection("");
  }

  async function handleAdd(category: FinishAssetCategory) {
    const name = (addName[category] ?? "").trim();
    if (!name) {
      setAddErrors((prev) => ({
        ...prev,
        [category]: "Enter a display name before adding a finish.",
      }));
      return;
    }
    setAddErrors((prev) => ({ ...prev, [category]: undefined }));
    setAdding(category);
    const res = await addFinishRowForPortal({ category, displayName: name });
    setAdding(null);
    if (!res.ok) {
      setAddErrors((prev) => ({ ...prev, [category]: res.error }));
      onToast(res.error);
      return;
    }
    setAddName((prev) => ({ ...prev, [category]: "" }));
    onToast(`Added ${res.asset.sku} (SKU locked)`);
    await loadAssets();
  }

  async function loadArchivedProducts() {
    const res = await listArchivedEcommerceListingsForPortal();
    if (res.ok) setArchivedProducts(res.listings);
  }

  function stageArchiveFinish(sku: string, displayName: string) {
    const id = `archive_finish:${sku}:${Date.now()}`;
    setStagedChanges((prev) => [
      ...prev.filter((c) => !(c.kind === "archive_finish" && c.sku === sku)),
      { id, kind: "archive_finish", sku, label: displayName, stagedAt: new Date().toISOString() },
    ]);
    onToast(`Staged archive for ${sku}`);
  }

  function stageArchiveProduct(listingId: string, sku: string, productName: string) {
    const id = `archive_product:${listingId}:${Date.now()}`;
    setStagedChanges((prev) => [
      ...prev.filter((c) => !(c.kind === "archive_product" && c.listingId === listingId)),
      {
        id,
        kind: "archive_product",
        sku,
        listingId,
        label: productName,
        stagedAt: new Date().toISOString(),
      },
    ]);
    onToast(`Staged product archive for ${sku}`);
  }

  async function commitStagedChanges() {
    if (!stagedChanges.length) return;
    setCommitting(true);
    for (const change of stagedChanges) {
      if (change.kind === "archive_finish") {
        const res = await disableFinishRowForPortal(change.sku);
        if (!res.ok) {
          onToast(res.error);
          setCommitting(false);
          return;
        }
      } else if (change.kind === "restore_finish") {
        const res = await reenableFinishRowForPortal(change.sku);
        if (!res.ok) {
          onToast(res.error);
          setCommitting(false);
          return;
        }
      } else if (change.kind === "archive_product") {
        const res = await archiveEcommerceListingForPortal(change.listingId);
        if (!res.ok) {
          onToast(res.error);
          setCommitting(false);
          return;
        }
        onListingsChange(listings.filter((l) => l.id !== change.listingId));
      } else if (change.kind === "restore_product") {
        const res = await restoreEcommerceListingForPortal(change.listingId);
        if (!res.ok) {
          onToast(res.error);
          setCommitting(false);
          return;
        }
      }
    }
    setStagedChanges([]);
    setCommitting(false);
    onToast("Committed roster/catalog changes");
    await loadAssets();
    await loadArchivedProducts();
  }

  const variationPairSkus = useMemo(() => {
    const parents = new Map<string, Set<string>>();
    for (const l of listings) {
      const sku = (l.wooSku || l.globalSku).toUpperCase();
      const parent = sku.replace(/-(LS|RS)$/i, "");
      if (!parents.has(parent)) parents.set(parent, new Set());
      parents.get(parent)!.add(sku);
    }
    return parents;
  }, [listings]);

  /** Size-family child counts (stem + explicit woo_size_parent_key / title key). */
  const sizeFamilyCounts = useMemo(() => {
    const byKey = new Map<string, Set<string>>();
    for (const l of listings) {
      const sku = l.globalSku.trim().toUpperCase();
      if (!sku) continue;
      const stem = deriveFamilyStem(sku);
      const titleKey = websiteFamilyKeyFor({
        globalSku: sku,
        productName: l.productName,
        storefrontDisplayTitle: l.storefrontDisplayTitle,
        attributes: l.attributes ?? null,
      });
      for (const key of [stem, titleKey].filter(Boolean)) {
        if (!byKey.has(key)) byKey.set(key, new Set());
        byKey.get(key)!.add(sku);
      }
    }
    return byKey;
  }, [listings]);

  const sanitizedInitialStackLayers = useMemo(
    () =>
      initialStackLayers
        ? initialStackLayers.filter((layer) => layer.id !== "inngest_dlq")
        : null,
    [initialStackLayers],
  );

  return (
    <div
      className="h-[100dvh] max-h-[100dvh] min-h-0 overflow-y-auto overscroll-contain bg-[#F3F2EE] pb-24 text-slate-900"
      data-testid="ecommerce-certification-portal"
    >
      <BuildVersionGuard />
      <div className="w-full max-w-none px-5 py-6 xl:px-8">
        {/* Phase 8: Live System Pulse (breathing dot · store target · readiness meter · System Status). */}
        <HubSystemPulse
          meter={pulseMeter}
          loading={listingsLoading}
          publishingLive={stagingGuardrail.liveWrite}
          fallbackStoreLabel={stagingGuardrail.label}
          utilityActions={
            <>
                  {!isPartnerLinkSession ? (
                    <StaffIdentityPill
                      embedKey={staffEmbedKey}
                      prefillEmail={staffPrefillEmail}
                      onToast={onToast}
                    />
                  ) : null}
                  {/* Stack Health popover — hidden for partner-link sessions */}
                  {!isPartnerLinkSession ? (
                    <details className="relative" data-testid="stack-health-popover">
                      <summary className="cursor-pointer list-none rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 max-md:inline-flex max-md:min-h-11 max-md:items-center max-md:text-xs">
                        Stack Health ▾
                      </summary>
                      <div
                        className="absolute right-0 top-full z-40 mt-1 w-[420px] rounded-xl border border-slate-200 bg-white p-3 shadow-xl max-md:fixed max-md:inset-x-3 max-md:top-16 max-md:mt-0 max-md:w-auto max-md:max-w-[calc(100vw-1.5rem)] max-md:max-h-[calc(100dvh-5rem)] max-md:overflow-x-hidden max-md:overflow-y-auto max-md:[&_.flex]:flex-wrap max-md:[&_*]:min-w-0 max-md:[&_button]:min-h-11"
                        data-testid="stack-health-popover-panel"
                      >
                        {/* Phones: the fixed panel covers its own <summary>, so give it a close control. */}
                        <button
                          type="button"
                          data-testid="stack-health-popover-close"
                          aria-label="Close Stack Health"
                          onClick={(e) => {
                            const d = e.currentTarget.closest("details");
                            if (d) d.open = false;
                          }}
                          className="mb-2 hidden w-full items-center justify-center rounded-lg border border-slate-300 bg-slate-50 text-xs font-semibold text-slate-800 max-md:inline-flex"
                        >
                          Close Stack Health ✕
                        </button>
                        <ExecutiveStackHealthStrip
                          onToast={onToast}
                          initialLayers={sanitizedInitialStackLayers}
                          onDrawerAction={handleDrawerAction}
                        />
                      </div>
                    </details>
                  ) : null}
                  {!isPartnerLinkSession ? (
                    <button
                      type="button"
                      data-testid="portal-activity-log-btn"
                      onClick={() => setActivityDrawerOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 max-md:min-h-11 max-md:text-xs"
                    >
                      <Activity className="h-3.5 w-3.5" />
                      Activity Log &amp; Undo
                    </button>
                  ) : null}
            </>
          }
        />
        {/* Row 1: Compact sticky header (title + primary daily tools) */}
        <div
          className="sticky top-0 z-30 flex h-12 items-center justify-between gap-3 border-b border-[#CBD5E1] bg-white px-5 max-md:static max-md:h-auto max-md:flex-wrap max-md:gap-2 max-md:px-3 max-md:py-2"
          data-testid="portal-header"
        >
          <div className="flex items-center gap-3 min-w-0 max-md:w-full max-md:flex-wrap max-md:gap-x-2 max-md:gap-y-1">
            <h1 className="text-sm font-semibold text-slate-900 whitespace-nowrap max-md:whitespace-normal">
              CC Patio · Storefront Catalog
            </h1>
            {isPartnerLinkSession && partnerIdentity ? (
              <span
                className="hidden md:inline-flex items-center rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-900"
                data-testid="partner-session-badge"
              >
                Partner: {partnerIdentity.name}
              </span>
            ) : null}
            <span className="hidden sm:inline-flex items-center gap-2 text-[11px] text-slate-700">
              {listingsLoading && listings.length === 0 && !purchasableSkuCount
                ? `Loading catalog… · ${assets.length} Finishes`
                : `${purchasableSkuCount} Products · ${assets.length} Finishes · ${approvedShown} Approved`}
            </span>
          </div>
          <div className="flex items-center gap-2 max-md:w-full max-md:flex-wrap" data-testid="portal-primary-actions">
            <button
              type="button"
              data-testid="hub-tour-launch-btn"
              onClick={() => setTourOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-slate-800 max-md:min-h-11 max-md:text-xs"
            >
              ✨ Walk Me Through
            </button>
            <button
              type="button"
              data-testid="portal-lead-time-studio-btn"
              onClick={() => setLeadTimeStudioOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-600 bg-emerald-50 px-3 py-1.5 text-[11px] font-semibold text-emerald-900 shadow-sm hover:bg-emerald-100 max-md:min-h-11 max-md:text-xs"
            >
              <Clock className="h-3.5 w-3.5" />
              Build &amp; Ship Lead Times
            </button>
          </div>
        </div>

        {isPartnerLinkSession && partnerStorefrontLayout ? (
          <div className="mx-5 mt-3" data-testid="partner-live-layout-handoff">
            <PartnerStorefrontLayoutHandoffPanel
              storefrontLayout={partnerStorefrontLayout}
            />
          </div>
        ) : null}

        {guidance && tab === "products" ? (
          <div
            className="mx-5 mt-3 flex items-start justify-between gap-3 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-xs text-sky-800"
            data-testid="portal-guidance-strip"
          >
            <span>{guidance}</span>
            <button
              type="button"
              className="text-sky-700 hover:text-sky-900"
              onClick={() => setGuidance(null)}
            >
              Dismiss
            </button>
          </div>
        ) : null}

        {/* Row 2: Purpose-built workspace views */}
        <nav
          className="sticky top-12 z-20 flex flex-wrap items-center gap-0 border-b border-slate-200 bg-white px-5 max-md:static max-md:px-2 max-md:[&>button]:min-h-11 max-md:[&>button]:px-3"
          role="tablist"
          aria-label="Workspace views"
          data-testid="portal-workspace-views"
        >
          {OPS_WORKSPACE_VIEWS.filter(
            (view) => !isPartnerLinkSession || view.id !== "orders",
          ).map((view) => {
            const selected = workspace === view.id;
            return (
              <button
                key={view.id}
                type="button"
                role="tab"
                aria-selected={selected}
                data-testid={view.testId}
                title={view.description}
                onClick={() => goWorkspace(view.id)}
                className={`relative px-4 py-3 text-xs font-semibold transition-colors ${
                  selected
                    ? "text-slate-900 after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-slate-900"
                    : "text-slate-700 hover:text-slate-900"
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  {view.label}
                  {view.systemTools ? (
                    <span
                      className="rounded border border-amber-300 bg-amber-50 px-1.5 py-px text-[9px] font-bold uppercase tracking-wide text-amber-950"
                      data-testid="workspace-system-tools-badge"
                    >
                      System Tools
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </nav>

        {portalSubTabsForWorkspace(workspace).length > 0 ? (
          <nav
            className="sticky top-[5.5rem] z-20 flex items-center gap-0 border-b border-slate-200 bg-slate-50 px-5 max-md:static max-md:flex-wrap max-md:px-2 max-md:[&>button]:min-h-11"
            role="tablist"
            aria-label={`${OPS_WORKSPACE_VIEWS.find((v) => v.id === workspace)?.label ?? "Workspace"} sections`}
            data-testid="portal-pill-tabs"
          >
            {portalSubTabsForWorkspace(workspace).map((sub) => {
              const selected = tab === sub.id;
              let label = sub.label;
              if (sub.id === "products") {
                label =
                  listingsLoading && listings.length === 0 && !purchasableSkuCount
                    ? "Products (…)"
                    : `Products (${purchasableSkuCount})`;
              } else if (sub.id === "finishes") {
                label = `Finishes & Add-Ons (${assets.length})`;
              }
              return (
                <button
                  key={sub.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-testid={sub.testId}
                  onClick={() => goTab(sub.id)}
                  className={`relative px-4 py-2.5 text-[11px] font-semibold transition-colors ${
                    selected
                      ? "text-slate-900 after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-slate-900"
                      : "text-slate-700 hover:text-slate-900"
                  }`}
                >
                  {sub.id === "needs_review" ? (
                    <span className="inline-flex items-center gap-1.5">
                      Needs Review
                      {miaResolutionCount + sentinelIssues.length + sentinelComments.length >
                      0 ? (
                        <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full border border-amber-300 bg-amber-50 px-1.5 text-[10px] font-medium text-amber-950">
                          {miaResolutionCount +
                            sentinelIssues.length +
                            sentinelComments.length}
                        </span>
                      ) : null}
                    </span>
                  ) : (
                    label
                  )}
                </button>
              );
            })}
          </nav>
        ) : (
          <div data-testid="portal-pill-tabs-empty" className="hidden" aria-hidden="true" />
        )}

        {!isPartnerLinkSession && workspace === "orders" ? (
          <OrdersFulfillmentWorkspace />
        ) : null}

        {workspace === "studio3d" && tab === "approval_studio" ? (
          <ApprovalStudio
            candidates={approvalStudioCandidates}
            gateCReady={false}
            gateCBadge="Gate C Vision: Ready once Gemini API Key is added"
            onToast={onToast}
            onCompile={async (sku) => {
              onToast(`Compile queued for ${sku} (local/worker) · 0 Woo writes`);
            }}
            onApprove={async (sku) => {
              const res = await fetch("/api/studio/approval/stage", {
                method: "POST",
                credentials: "include",
                headers: {
                  "Content-Type": "application/json",
                  ...(staffEmbedKey
                    ? { "x-ccpatio-embed-key": staffEmbedKey }
                    : {}),
                  ...(embedToken ? { "x-ccpatio-embed-token": embedToken } : {}),
                },
                body: JSON.stringify({ sku, action: "approve_staged" }),
              });
              const data = (await res.json()) as { ok?: boolean; error?: string };
              if (!res.ok || !data.ok) {
                throw new Error(data.error || "Stage approve failed");
              }
            }}
            onFlag={async (sku, note) => {
              await fetch("/api/studio/approval/stage", {
                method: "POST",
                credentials: "include",
                headers: {
                  "Content-Type": "application/json",
                  ...(staffEmbedKey
                    ? { "x-ccpatio-embed-key": staffEmbedKey }
                    : {}),
                  ...(embedToken ? { "x-ccpatio-embed-token": embedToken } : {}),
                },
                body: JSON.stringify({ sku, action: "flag_cad_fix", note }),
              });
            }}
            onRunGateC={async (sku) => {
              onToast(
                `Liz Vision Check deferred for ${sku} — add LIZ_GOOGLE_API_KEY to enable Gate C`,
              );
            }}
          />
        ) : null}

        {workspace === "studio3d" && (tab === "intake" || tab === "swatches_media") ? (
          <>
            {intakeError ? (
              <p
                className="mt-6 rounded-lg bg-rose-50 border border-rose-300 p-3 text-xs text-rose-900"
                data-testid="intake-load-error"
              >
                {intakeError}
              </p>
            ) : null}
            {intakeLoading ? (
              <p className="mt-4 flex items-center gap-2 text-xs text-slate-700">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Refreshing intake queue…
              </p>
            ) : null}
            <StudioUploadShell
              key={tab}
              initialType={tab === "swatches_media" ? "swatch" : null}
              onToast={onToast}
              initialItems={intakeItems}
              onRefresh={() => void refreshIntake()}
              productsNeedingMedia={productsNeedingMedia}
              miaResolutionCount={miaResolutionCount}
              certifiedPhotoshootCount={27}
              onSwitchToProductsTab={() => {
                goWorkspaceTab("catalog", "products");
                setReadinessFilter("missing_dims");
                setGuidance("Filtered to products needing photos or dimensions.");
              }}
              onOpenCertifiedFinishes={() => {
                goWorkspaceTab("catalog", "finishes");
              }}
              onOpenMasterProducts={() => {
                goWorkspaceTab("catalog", "products");
                setTab3View("all");
              }}
              onOpenMiaResolution={() => {
                goWorkspaceTab("catalog", "needs_review");
              }}
              onUpdateSwatchImage={(item) => {
                const sku = (item.canonicalSku ?? "").trim().toUpperCase();
                if (!sku) return;
                setStagedReplace({
                  sku,
                  slot: item.texture2048Url || item.thumb512Url ? "texture_2k" : "thumb",
                  kind: "finish_swatch",
                  currentUrl: item.texture2048Url || item.thumb512Url,
                  currentThumbUrl: item.thumb512Url,
                  sourceUrl:
                    item.rawReferenceUrl ||
                    item.texture2048Url ||
                    item.thumb512Url,
                  displayName: item.displayName,
                  finishCategory: item.materialClass ?? null,
                  filename: item.originalFilename,
                  sha256: item.textureSha256,
                  initialFile: null,
                  preferLoadExisting: Boolean(
                    item.rawReferenceUrl ||
                      item.texture2048Url ||
                      item.thumb512Url,
                  ),
                });
              }}
            />
          </>
        ) : null}

        {workspace === "catalog" && tab === "layout_preview" ? (
          <StorefrontLayoutPreview
            onToast={onToast}
            listings={listings}
            onOpenProductEdit={onOpenProductEdit}
            canSetLayout={!isPartnerLinkSession}
            readOnly={isPartnerLinkSession}
          />
        ) : null}

        {workspace === "catalog" && tab === "needs_review" ? (
          <div className="mt-6 space-y-4" data-testid="portal-panel-needs-review">
            <SentinelNeedsReviewInbox
              issues={sentinelIssues}
              comments={sentinelComments}
              scanning={sentinelScanning}
              onScanAll={async () => {
                setSentinelScanning(true);
                try {
                  const res = await fetch("/api/sentinel/scan", {
                    method: "POST",
                    credentials: "include",
                    headers: {
                      "Content-Type": "application/json",
                      ...(staffEmbedKey
                        ? { "x-ccpatio-embed-key": staffEmbedKey }
                        : {}),
                    },
                    body: JSON.stringify({
                      scope: "all",
                      key: staffEmbedKey,
                      downloadImages: true,
                    }),
                  });
                  const data = (await res.json()) as {
                    ok?: boolean;
                    error?: string;
                    summary?: { openAfterSuppressions?: number };
                  };
                  if (!res.ok || !data.ok) {
                    onToast(data.error || "Liz scan failed");
                    return;
                  }
                  setSentinelLastScannedAt(new Date().toISOString());
                  onToast(
                    `Liz scan complete · ${data.summary?.openAfterSuppressions ?? 0} open issues · 0 Woo writes`,
                  );
                  await refreshSentinelInbox();
                } finally {
                  setSentinelScanning(false);
                }
              }}
              onBatchAcceptSecondary={async () => {
                const items = sentinelIssues
                  .filter((i) => i.check_code === "shared_secondary_collection_photo")
                  .map((i) => ({
                    wooProductId: i.woo_product_id!,
                    artifactFingerprint: i.artifact_fingerprint,
                    familySku: i.family_sku,
                  }))
                  .filter((i) => Number.isFinite(i.wooProductId));
                const res = await fetch("/api/sentinel/accept", {
                  method: "POST",
                  credentials: "include",
                  headers: {
                    "Content-Type": "application/json",
                    ...(staffEmbedKey
                      ? { "x-ccpatio-embed-key": staffEmbedKey }
                      : {}),
                  },
                  body: JSON.stringify({
                    mode: "batch_secondary",
                    items,
                    key: staffEmbedKey,
                  }),
                });
                const data = (await res.json()) as {
                  ok?: boolean;
                  accepted?: number;
                  error?: string;
                };
                if (!res.ok || !data.ok) {
                  onToast(data.error || "Batch accept failed — sign in via Staff Identity");
                  return;
                }
                onToast(`Batch accepted ${data.accepted ?? 0} secondary collection shots`);
                await refreshSentinelInbox();
              }}
              onAccept={async (issue) => {
                const res = await fetch("/api/sentinel/accept", {
                  method: "POST",
                  credentials: "include",
                  headers: {
                    "Content-Type": "application/json",
                    ...(staffEmbedKey
                      ? { "x-ccpatio-embed-key": staffEmbedKey }
                      : {}),
                  },
                  body: JSON.stringify({
                    wooProductId: issue.woo_product_id,
                    checkCode: issue.check_code,
                    artifactFingerprint: issue.artifact_fingerprint,
                    familySku: issue.family_sku,
                    key: staffEmbedKey,
                  }),
                });
                const data = (await res.json()) as { ok?: boolean; error?: string };
                if (!res.ok || !data.ok) {
                  onToast(data.error || "Accept failed — sign in via Staff Identity");
                  return;
                }
                onToast("Accepted · logged to Activity Log");
                await refreshSentinelInbox();
              }}
              onFix={(issue) => {
                const surface = String(issue.fix_route_json?.surface ?? "");
                if (surface === "studio3d") {
                  goWorkspaceTab("studio3d", "intake");
                  return;
                }
                if (surface === "swatches") {
                  // Ghost WAPF Pillow* groups → Finishes & Add-Ons / family editor
                  goWorkspaceTab("catalog", "finishes");
                  return;
                }
                const sku = issue.family_sku;
                const hit = sku
                  ? listings.find((l) => l.globalSku === sku || l.wooSku === sku)
                  : null;
                if (hit) {
                  // aluminum_msrp_parity → Aluminum MSRP variation pricing editor
                  onOpenProductEdit(
                    hit,
                    surface === "pricing" ? "general" : "media",
                  );
                } else if (surface === "pricing" && sku) {
                  // Variation SKU may not be the family stem — still open products
                  goWorkspaceTab("catalog", "products");
                  onToast(`Open Aluminum MSRP editor for ${sku}`);
                } else {
                  goWorkspaceTab("catalog", "products");
                }
              }}
              onResolveNote={async (commentId) => {
                const res = await fetch("/api/sentinel/comments", {
                  method: "POST",
                  credentials: "include",
                  headers: {
                    "Content-Type": "application/json",
                    ...(staffEmbedKey
                      ? { "x-ccpatio-embed-key": staffEmbedKey }
                      : {}),
                  },
                  body: JSON.stringify({
                    action: "resolve",
                    commentId,
                    key: staffEmbedKey,
                  }),
                });
                const data = (await res.json()) as { ok?: boolean; error?: string };
                if (!res.ok || !data.ok) {
                  onToast(data.error || "Resolve failed");
                  return;
                }
                await refreshSentinelInbox();
              }}
            />
            <div className="px-5 space-y-4">
              <NeedsReviewBackfillPanel
                onToast={onToast}
                onCatalogChanged={() => onRetryListings?.()}
              />
              <MiaResolutionCards
                initialOpenItems={miaItems}
                onToast={onToast}
                onResolved={() => void loadMiaResolutionCount()}
              />
            </div>
          </div>
        ) : null}

        {workspace === "catalog" && tab === "finishes" ? (
          <div className="mt-6 space-y-6" data-testid="portal-panel-finishes">
                        <div className="space-y-3" data-testid="portal-finish-addon-ia">
              <div className="flex flex-wrap gap-2" data-testid="portal-finish-vs-addon">
                <button
                  type="button"
                  data-testid="finish-workflow-finishes"
                  onClick={() => setFinishSubFilter("all_active")}
                  className={chip(finishSubFilter !== "addons")}
                >
                  {CATALOG_FINISH_NAV_LABEL} ({assets.length})
                </button>
                <button
                  type="button"
                  data-testid="finish-workflow-addons"
                  onClick={() => setFinishSubFilter("addons")}
                  className={chip(finishSubFilter === "addons")}
                >
                  {CATALOG_ADDON_NAV_LABEL} ({addons.length})
                </button>
              </div>
              {finishSubFilter !== "addons" ? (
                <div className="flex flex-wrap gap-2" data-testid="portal-finish-subfilters">
                  {(
                    [
                      ["all_active", `All Active (${assets.length})`],
                      ["sunbrella", `Sunbrella (${assets.filter((a) => { const d = ecommerceFinishBySku(a.sku); return d?.family === "sunbrella"; }).length})`],
                      ["ultraleather", `Ultraleather (${assets.filter((a) => { const d = ecommerceFinishBySku(a.sku); return d?.family === "ultraleather"; }).length})`],
                      ["dekton", `Dekton (${assets.filter((a) => { const d = ecommerceFinishBySku(a.sku); return d?.family === "dekton"; }).length})`],
                      ["powder", `Powder Coats (${assets.filter((a) => { const d = ecommerceFinishBySku(a.sku); return d?.family === "powder"; }).length})`],
                      ["archived", `Archived (${archivedAssets.length})`],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      data-testid={`finish-subfilter-${key}`}
                      onClick={() => setFinishSubFilter(key)}
                      className={chip(finishSubFilter === key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <div className="relative">
              <button
                type="button"
                onClick={() => setPolicyInfoOpen((v) => !v)}
                className="w-full rounded-xl border border-amber-300 bg-amber-50 border border-amber-300 px-4 py-3 text-left text-xs text-amber-950 cursor-pointer hover:bg-amber-100"
              >
                {STOREFRONT_POLICY_BANNER}
              </button>
              {policyInfoOpen ? (
                <div
                  data-testid="policy-info-popover"
                  className="absolute left-0 top-full z-30 mt-2 w-96 rounded-xl border border-slate-200 bg-white p-4 text-xs text-slate-700 shadow-xl"
                >
                  <p className="font-semibold text-slate-900">Aluminum-Only Storefront Policy</p>
                  <p className="mt-2">
                    Only aluminum-frame products are exported to the web storefront.
                    Steel frames carry a +10% surcharge and are excluded from automated
                    WooCommerce sync. This prevents incorrect pricing from reaching customers.
                  </p>
                  <p className="mt-2 text-slate-700">
                    Powder coat finishes (6 active) apply exclusively to the aluminum frame SKUs.
                    Steel variants must be quoted manually.
                  </p>
                  <button
                    type="button"
                    onClick={() => setPolicyInfoOpen(false)}
                    className="mt-3 text-[10px] text-slate-700 hover:text-slate-900"
                  >
                    Dismiss
                  </button>
                </div>
              ) : null}
            </div>
            {assetsError ? (
              <p className="rounded-lg bg-rose-50 border border-rose-300 p-3 text-xs text-rose-900">{assetsError}</p>
            ) : null}
            {finishSubFilter === "archived" ? (
              <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
                <table className="min-w-full text-left text-xs">
                  <tbody>
                    {archivedAssets.length === 0 ? (
                      <tr>
                        <td className="px-3 py-8 text-center text-slate-700">No archived finishes.</td>
                      </tr>
                    ) : (
                      archivedAssets.map((a) => (
                        <DarkFinishRow
                          key={a.sku}
                          asset={a}
                          embedToken={embedToken}
                          onChanged={() => void loadAssets()}
                          onToast={onToast}
                          onArchive={() => {}}
                          restoreMode
                          onRequestReplace={(slot, file) => {
                            setStagedReplace({
                              sku: a.sku,
                              slot,
                              kind: "finish_swatch",
                              currentUrl:
                                slot === "thumb" ? a.swatchThumbUrl : a.texture2kUrl,
                              currentThumbUrl: a.swatchThumbUrl,
                              sourceUrl: a.texture2kUrl || a.swatchThumbUrl,
                              displayName: a.displayName,
                              finishCategory: a.finishCategory,
                              filename: a.sourceFilename,
                              sha256: a.textureSha256,
                              initialFile: file,
                              preferLoadExisting: false,
                            });
                          }}
                          onUpdateSwatchImage={(slot) => {
                            setStagedReplace({
                              sku: a.sku,
                              slot,
                              kind: "finish_swatch",
                              currentUrl:
                                slot === "thumb" ? a.swatchThumbUrl : a.texture2kUrl,
                              currentThumbUrl: a.swatchThumbUrl,
                              sourceUrl: a.texture2kUrl || a.swatchThumbUrl,
                              displayName: a.displayName,
                              finishCategory: a.finishCategory,
                              filename: a.sourceFilename,
                              sha256: a.textureSha256,
                              initialFile: null,
                              preferLoadExisting: Boolean(
                                a.texture2kUrl || a.swatchThumbUrl,
                              ),
                            });
                          }}
                          onRestore={(sku) => {
                            setStagedChanges((prev) => [
                              ...prev,
                              {
                                id: `restore_finish:${sku}:${Date.now()}`,
                                kind: "restore_finish",
                                sku,
                                label: a.displayName,
                                stagedAt: new Date().toISOString(),
                              },
                            ]);
                            onToast(`Staged restore for ${sku}`);
                          }}
                        />
                      ))
                    )}
                  </tbody>
                </table>
              </section>
            ) : null}
            {finishSubFilter === "addons" ? (
              <section
                className="space-y-4"
                data-testid="storefront-addons-editor"
              >
                <div
                  className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3"
                  data-testid="portal-addons-only-manager"
                >
                  <h2 className="text-sm font-semibold text-slate-900">
                    {CATALOG_ADDON_NAV_LABEL}
                  </h2>
                  <p className="mt-1 text-xs text-slate-700">
                    Pillows, covers, and optional upgrades — kept separate from{" "}
                    {CATALOG_FINISH_NAV_LABEL} (FAB / PWD / DKT). Edit prices,
                    archetypes, and product assignments below.
                  </p>
                </div>
                <Phase1AddonsManager
                  listings={listings.map((l) => ({
                    id: l.id,
                    globalSku: l.globalSku,
                    productName: l.productName,
                    assignedAddons: l.assignedAddons,
                  }))}
                  onToast={onToast}
                />
              </section>
            ) : null}
            {assetsLoading && assets.length === 0 ? (
              <div className="flex items-center gap-2 py-16 text-sm text-slate-700">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading finishes…
              </div>
            ) : finishSubFilter !== "archived" && finishSubFilter !== "addons" ? (
              FAMILY_GROUPS.filter((group) => {
                if (finishSubFilter === "all_active") return true;
                return finishSubFilter === group.key;
              }).map((group) => {
                const rosterSkus = new Set(group.skus());
                const rows = assets.filter(
                  (a) => a.finishCategory === group.category && rosterSkus.has(a.sku),
                );
                const fallbackRows =
                  rows.length > 0
                    ? rows
                    : assets.filter((a) => {
                        const def = ECOMMERCE_32_FINISHES.find((f) => f.sku === a.sku);
                        return def?.family === group.key;
                      });
                const shown = fallbackRows.length ? fallbackRows : rows;
                return (
                  <section
                    key={group.key}
                    className="overflow-hidden rounded-2xl border border-[#CBD5E1] bg-white shadow-xs"
                    data-testid={`finish-group-${group.key}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#CBD5E1] bg-[#F1F5F9] px-4 py-3">
                      <div>
                        <h2 className="text-sm font-semibold text-slate-900">
                          {group.title}{" "}
                          <span
                            className="text-slate-700"
                            data-testid={`finish-group-count-${group.key}`}
                          >
                            ({shown.length}/{group.count})
                          </span>
                        </h2>
                        <p className="mt-1 inline-flex rounded-full bg-slate-100 border border-slate-300 px-2 py-0.5 text-[10px] font-medium text-slate-800">
                          APF Target Group · {group.apf}
                        </p>
                        {group.policyBadge ? (
                          <p className="mt-1 inline-flex rounded-full bg-amber-50 border border-amber-300 px-2 py-0.5 text-[10px] font-medium text-amber-950">
                            Aluminum frames only — steel excluded
                          </p>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-end gap-2" data-testid={`finish-add-${group.category}`}>
                        <button
                          type="button"
                          data-testid={`finish-stage-intake-${group.category}`}
                          onClick={() => goWorkspaceTab("studio3d", "swatches_media")}
                          className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-slate-800"
                        >
                          {`+ Stage New ${group.title} in 3D & Studio →`}
                        </button>
                      </div>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="min-w-full text-left text-xs">
                        <thead className="bg-slate-50 text-[10px] uppercase tracking-wide text-slate-700">
                          <tr>
                            <th className="px-3 py-2">Swatch</th>
                            <th className="px-3 py-2">2048px</th>
                            <th className="px-3 py-2">Canonical SKU</th>
                            <th className="px-3 py-2">Display Name</th>
                            <th className="px-3 py-2">Pattern Repeat (in)</th>
                            <th className="px-3 py-2">Texture Scale</th>
                            <th className="min-w-[165px] px-3 py-2">APF GROUP</th>
                            <th className="px-3 py-2">Katana Match</th>
                            <th className="px-3 py-2">Upload</th>
                            <th className="px-3 py-2" />
                          </tr>
                        </thead>
                        <tbody>
                          {shown.length === 0 ? (
                            <tr>
                              <td colSpan={10} className="px-3 py-8 text-center text-slate-700">
                                No active rows — stage a new finish in Tab 1 Intake (SKU auto-locks).
                              </td>
                            </tr>
                          ) : (
                            shown.map((a) => (
                              <DarkFinishRow
                                key={a.sku}
                                asset={a}
                                embedToken={embedToken}
                                onChanged={() => void loadAssets()}
                                onToast={onToast}
                                onArchive={(sku, displayName) =>
                                  setArchiveTarget({ kind: "finish", sku, displayName })
                                }
                                onInspect={() => setLightboxAsset(a)}
                                onRequestReplace={(slot, file) => {
                                  setStagedReplace({
                                    sku: a.sku,
                                    slot,
                                    kind: "finish_swatch",
                                    currentUrl:
                                      slot === "thumb" ? a.swatchThumbUrl : a.texture2kUrl,
                                    currentThumbUrl: a.swatchThumbUrl,
                                    sourceUrl: a.texture2kUrl || a.swatchThumbUrl,
                                    displayName: a.displayName,
                                    finishCategory: a.finishCategory,
                                    filename: a.sourceFilename,
                                    sha256: a.textureSha256,
                                    initialFile: file,
                                    preferLoadExisting: false,
                                  });
                                }}
                                onUpdateSwatchImage={(slot) => {
                                  setStagedReplace({
                                    sku: a.sku,
                                    slot,
                                    kind: "finish_swatch",
                                    currentUrl:
                                      slot === "thumb" ? a.swatchThumbUrl : a.texture2kUrl,
                                    currentThumbUrl: a.swatchThumbUrl,
                                    sourceUrl: a.texture2kUrl || a.swatchThumbUrl,
                                    displayName: a.displayName,
                                    finishCategory: a.finishCategory,
                                    filename: a.sourceFilename,
                                    sha256: a.textureSha256,
                                    initialFile: null,
                                    preferLoadExisting: Boolean(
                                      a.texture2kUrl || a.swatchThumbUrl,
                                    ),
                                  });
                                }}
                              />
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </section>
                );
              })
            ) : null}
          </div>
        ) : null}

        {workspace === "catalog" && tab === "products" ? (
          <div
            className="mt-6 space-y-4 px-5 max-md:mt-3 max-md:px-2 max-md:[&_button]:min-h-11 max-md:[&_select]:min-h-11 max-md:[&_section]:max-w-full max-md:[&_section]:min-w-0 max-md:[&_section>header>*]:basis-full max-md:[&_section>header>*]:w-full"
            data-testid="portal-panel-products"
          >
            {/* Phase 8: Cascading Explorer — collection → furniture type → readiness lens. */}
            <CascadingCatalogExplorer
              rows={explorerBaseRows}
              loading={listingsLoading}
              selection={{
                collectionKey: explorerCollection,
                furnitureType: productTypeFilter,
                lens: explorerActiveLens,
              }}
              onSelectionChange={(next) => {
                setExplorerCollection(next.collectionKey);
                setProductTypeFilter(next.furnitureType);
                setExplorerLens(next.lens);
              }}
              view={explorerView}
              onViewChange={(next: ExplorerView) => setTab3View(next === "studio" ? "families" : "all")}
              searchSlot={
                <>
                  <div className="relative w-64 max-md:w-full lg:w-80" data-testid="portal-product-search">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-700" />
                    <input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search SKU…"
                      className="h-8 w-full rounded-lg border border-slate-300 bg-white pl-8 pr-2 text-xs text-slate-700 placeholder:text-slate-400"
                      data-testid="portal-search-input"
                    />
                  </div>
                </>
              }
              scopeSlot={
                <>
                  {/* Phase 1 Launch scope — default Phase 1 Only */}
                  <div
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50/60 p-0.5"
                    data-testid="launch-phase-scope-toggle"
                    title="Phase 1 Launch filter"
                  >
                    <button
                      type="button"
                      data-testid="launch-phase-scope-phase1"
                      onClick={() => {
                        setShowOffWebsiteCatalog(false);
                        setLaunchPhaseScope("phase1_only");
                      }}
                      className={`rounded-md px-3 py-1 text-[10px] font-semibold transition-colors ${
                        !showOffWebsiteCatalog && launchPhaseScope === "phase1_only"
                          ? "bg-emerald-700 text-white"
                          : "text-emerald-900 hover:bg-emerald-100"
                      }`}
                    >
                      {phase1ScopePillLabel(launchPhaseCounts.phase1 || PHASE1_SKU_COUNT)}
                    </button>
                    <button
                      type="button"
                      data-testid="launch-phase-scope-phase2"
                      onClick={() => {
                        setShowOffWebsiteCatalog(false);
                        setLaunchPhaseScope("phase2_only");
                      }}
                      className={`rounded-md px-3 py-1 text-[10px] font-semibold transition-colors ${
                        !showOffWebsiteCatalog && launchPhaseScope === "phase2_only"
                          ? "bg-emerald-700 text-white"
                          : "text-emerald-900 hover:bg-emerald-100"
                      }`}
                    >
                      {LAUNCH_PHASE_SCOPE_LABELS.phase2_only} ({launchPhaseCounts.later})
                    </button>
                    <button
                      type="button"
                      data-testid="launch-phase-scope-all"
                      onClick={() => {
                        setShowOffWebsiteCatalog(false);
                        setLaunchPhaseScope("all_phases");
                      }}
                      className={`rounded-md px-3 py-1 text-[10px] font-semibold transition-colors ${
                        !showOffWebsiteCatalog && launchPhaseScope === "all_phases"
                          ? "bg-emerald-700 text-white"
                          : "text-emerald-900 hover:bg-emerald-100"
                      }`}
                    >
                      {LAUNCH_PHASE_SCOPE_LABELS.all_phases} ({launchPhaseCounts.total})
                    </button>
                    <button
                      type="button"
                      data-testid="launch-phase-scope-off-website"
                      onClick={() => setShowOffWebsiteCatalog(true)}
                      className={`rounded-md px-3 py-1 text-[10px] font-semibold transition-colors ${
                        showOffWebsiteCatalog
                          ? "bg-slate-900 text-white"
                          : "text-slate-700 hover:bg-emerald-100"
                      }`}
                    >
                      Off Website / Factory Catalog
                      {offWebsiteCount != null ? ` (${offWebsiteCount})` : ""}
                    </button>
                  </div>
                </>
              }
            />
            {/* Compact toolbar */}
            <div
              className="flex min-h-11 flex-wrap items-center gap-2 rounded-xl border border-[#CBD5E1] bg-white px-3 py-1.5 shadow-2xs max-md:px-2 max-md:py-2 max-md:[&>*]:max-w-full max-md:[&_.inline-flex]:flex-wrap max-md:[&_button]:min-h-11 max-md:[&_select]:min-h-11 max-md:[&_select]:flex-1 max-md:[&_select]:text-base max-md:[&_input]:min-h-11 max-md:[&_input]:text-base"
              data-testid="portal-products-toolbar"
            >
              {/* Phase 8: secondary filters & legacy views stay one click away (all hooks unchanged). */}
              <details className="group min-w-0" data-testid="portal-advanced-filters" open={advancedFiltersActive || undefined}>
                <summary className="inline-flex min-h-8 cursor-pointer list-none items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50">
                  More filters &amp; views{advancedFiltersActive ? " · on" : ""} <span aria-hidden className="group-open:rotate-180">▾</span>
                </summary>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <select
                    value={productTypeFilter}
                    onChange={(e) => setProductTypeFilter(e.target.value as ProductTypeFilter)}
                    className="h-8 rounded-lg border border-slate-300 bg-white px-2 text-xs text-slate-700"
                    data-testid="portal-category-select"
                  >
                    <option value="all">All Categories</option>
                    <option value="sofas">Sofas &amp; Sectionals</option>
                    <option value="chairs">Chairs &amp; Loungers</option>
                    <option value="tables">Tables</option>
                    <option value="ottomans">Ottomans</option>
                    <option value="swings">Swings &amp; Daybeds</option>
                    <option value="misc">Umbrellas, Heaters &amp; More</option>
                  </select>
                  <select
                    value={readinessFilter}
                    onChange={(e) => {
                      const key = e.target.value as ReadinessFilter;
                      setReadinessFilter(key);
                      if (key === "spot_check") setStatusFilter("spot_check");
                      else if (key === "approved") setStatusFilter("approved");
                      else setStatusFilter("all");
                      if (key === "archived") void loadArchivedProducts();
                    }}
                    className="h-8 rounded-lg border border-slate-300 bg-white px-2 text-xs text-slate-700"
                    data-testid="portal-readiness-select"
                  >
                    <option value="none">All Statuses</option>
                    <option value="approved">Certified &amp; Complete</option>
                    <option value="spot_check">Needs Attention</option>
                    <option value="open_qc">Open QC Notes</option>
                    <option value="missing_dims">Missing Build/Crate Dims</option>
                    <option value="needs_price">Mia Approved · Needs Price</option>
                    <option value="unlinked_sku">Mia Approved · Unlinked SKU</option>
                    <option value="missing_media">Legacy Media Only</option>
                    <option value="archived">Archived</option>
                  </select>
                  {/* Segmented All SKUs | Website Families */}
                  <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5">
                    <button
                      type="button"
                      data-testid="tab3-view-all"
                      onClick={() => setTab3View("all")}
                      className={`rounded-md px-3 py-1 text-[10px] font-semibold transition-colors ${
                        tab3View !== "families"
                          ? "bg-slate-900 text-white"
                          : "text-slate-700 hover:text-slate-900"
                      }`}
                    >
                      Compact View · All SKUs
                    </button>
                    <button
                      type="button"
                      data-testid="tab3-view-families"
                      onClick={() => setTab3View("families")}
                      className={`rounded-md px-3 py-1 text-[10px] font-semibold transition-colors ${
                        tab3View === "families"
                          ? "bg-slate-900 text-white"
                          : "text-slate-700 hover:text-slate-900"
                      }`}
                    >
                      Studio View · Website Families
                    </button>
                  </div>
                  {!showOffWebsiteCatalog ? (
                    <div
                      className="inline-flex flex-wrap items-center gap-1"
                      data-testid="storefront-commerce-badge-legend"
                    >
                      {(Object.keys(STOREFRONT_COMMERCE_BADGE_LABELS) as StorefrontCommerceBadge[]).map(
                        (key) => (
                          <span
                            key={key}
                            data-testid={`storefront-commerce-badge-count-${key}`}
                            className={`rounded-full border px-2 py-0.5 text-[9px] font-bold tracking-wide ${COMMERCE_BADGE_CLASS[key]}`}
                          >
                            {STOREFRONT_COMMERCE_BADGE_LABELS[key]} · {commerceBadgeCounts[key]}
                          </span>
                        ),
                      )}
                    </div>
                  ) : null}
                </div>
              </details>
              <div className="flex-1" />
              <button
                type="button"
                data-testid="open-sectional-builder-btn"
                onClick={() => {
                  setSectionalBuilderTargetSku(null);
                  setSectionalBuilderOpen(true);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-900 hover:bg-indigo-100"
              >
                + Create / Edit Sectional Set
              </button>
              <button
                type="button"
                data-testid="soft-add-product"
                onClick={() => setMintOpen(true)}
                className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
              >
                + New Product
              </button>
            </div>

            {showOffWebsiteCatalog ? (
              <OffWebsiteFactoryCatalogPanel
                searchQuery={offWebsiteSearch}
                onSearchQueryChange={setOffWebsiteSearch}
                onToast={onToast}
                onTotalCountChange={(count) => setOffWebsiteCount(count)}
                onStagedAndOpenEdit={(sku, stagedListing) => {
                  setShowOffWebsiteCatalog(false);
                  setLaunchPhaseScope("all_phases");
                  setSearch(sku);
                  onRetryListings?.();
                  const existing = listings.find(
                    (l) => l.globalSku.toUpperCase() === sku.toUpperCase(),
                  );
                  if (existing) {
                    onOpenProductEdit(existing, "general");
                  } else if (stagedListing) {
                    onOpenProductEdit(
                      {
                        id: stagedListing.id,
                        globalSku: stagedListing.globalSku,
                        wooSku: stagedListing.wooSku,
                        productName: stagedListing.productName,
                        storefrontDisplayTitle: stagedListing.storefrontDisplayTitle,
                        aluminumMsrp: stagedListing.aluminumMsrp,
                        aluminumMsrpValue: stagedListing.aluminumMsrpValue,
                        marketingDescription: stagedListing.marketingDescription,
                        imageUrl: stagedListing.imageUrl,
                        model3dPosterUrl: stagedListing.model3dPosterUrl,
                        hubLength: stagedListing.hubLength,
                        hubDepth: stagedListing.hubDepth,
                        hubHeight: stagedListing.hubHeight,
                        hubWeight: stagedListing.hubWeight,
                        launchPhase: "later",
                      } as unknown as Phase1Listing,
                      "general",
                    );
                  }
                }}
              />
            ) : listingsError ? (
              <div
                data-testid="portal-listings-error"
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-300 bg-white px-4 py-3 text-sm text-slate-900 shadow-sm"
              >
                <span className="font-medium text-rose-800">{listingsError}</span>
                {onRetryListings ? (
                  <button
                    type="button"
                    data-testid="portal-listings-retry"
                    onClick={onRetryListings}
                    className="rounded-lg border border-slate-300 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800"
                  >
                    Retry
                  </button>
                ) : null}
              </div>
            ) : listingsLoading && listings.length === 0 ? (
              // Keep literal data-testid here for roster-single-pass static guards + E2E.
              <div data-testid="portal-products-loading">
                {tab3View === "families" ? (
                  <CatalogFamilyCardsSkeleton statusText="Loading certified catalog…" />
                ) : (
                  <CatalogProductRowsSkeleton statusText="Loading certified catalog…" />
                )}
              </div>
            ) : tab3View === "families" ? (
              <WebsiteFamilyCards
                studioMode
                studioMeta={studioMetaFor}
                loading={listingsLoading && listings.length === 0}
                rows={productRows.map((row) => ({
                  id: row.id,
                  globalSku: row.globalSku,
                  wooSku: row.wooSku,
                  productName: row.productName,
                  storefrontDisplayTitle:
                    (row as { storefrontDisplayTitle?: string | null }).storefrontDisplayTitle ??
                    null,
                  sectionalBundle: row.sectionalBundle ?? null,
                  aluminumMsrpValue: row.aluminumMsrpValue ?? null,
                  aluminumMsrp: row.aluminumMsrp ?? null,
                  attributes: (row.attributes ?? {}) as Record<string, unknown>,
                  hubWeight: row.hubWeight,
                  hubLength: row.hubLength,
                  hubDepth: row.hubDepth,
                  hubHeight: row.hubHeight,
                  overallWidthIn: row.overallWidthIn ?? null,
                  overallDepthIn: row.overallDepthIn ?? null,
                  overallHeightIn: row.overallHeightIn ?? null,
                  diameterIn: row.diameterIn ?? null,
                  shipLengthIn: row.shipLengthIn ?? null,
                  shipWidthIn: row.shipWidthIn ?? null,
                  shipHeightIn: row.shipHeightIn ?? null,
                  shipWeightLb: row.shipWeightLb ?? null,
                  katanaVariantId: row.katanaVariantId ?? null,
                  katanaMatchedSku: row.katanaMatchedSku ?? null,
                  katanaMatchedName: row.katanaMatchedName ?? null,
                  imageUrl: row.imageUrl,
                  model3dGlbUrl: row.model3dGlbUrl,
                  miaApproved: row.miaApproved,
                  collectionLabel: row.collectionLabel,
                }))}
                sentinelIssues={sentinelIssues}
                sentinelComments={sentinelComments}
                sentinelLastScannedAt={sentinelLastScannedAt}
                resolveWooProductId={(family) => {
                  for (const child of family.children) {
                    const hit = listings.find(
                      (l) =>
                        l.globalSku === child.globalSku ||
                        l.wooSku === child.globalSku,
                    ) as { wooProductId?: string | number | null } | undefined;
                    const raw = hit?.wooProductId;
                    const n = raw == null ? NaN : Number(raw);
                    if (Number.isFinite(n)) return n;
                  }
                  return null;
                }}
                onSentinelScanFamily={async (wooProductId) => {
                  setSentinelScanning(true);
                  try {
                    const res = await fetch("/api/sentinel/scan", {
                      method: "POST",
                      credentials: "include",
                      headers: {
                        "Content-Type": "application/json",
                        ...(staffEmbedKey
                          ? { "x-ccpatio-embed-key": staffEmbedKey }
                          : {}),
                      },
                      body: JSON.stringify({
                        scope: "family",
                        wooProductId,
                        key: staffEmbedKey,
                      }),
                    });
                    const data = (await res.json()) as {
                      ok?: boolean;
                      error?: string;
                    };
                    if (!res.ok || !data.ok) {
                      onToast(data.error || "Family scan failed");
                      return;
                    }
                    setSentinelLastScannedAt(new Date().toISOString());
                    await refreshSentinelInbox();
                    onToast(`Family #${wooProductId} scanned · 0 Woo writes`);
                  } finally {
                    setSentinelScanning(false);
                  }
                }}
                onSentinelAccept={async (issue) => {
                  const res = await fetch("/api/sentinel/accept", {
                    method: "POST",
                    credentials: "include",
                    headers: {
                      "Content-Type": "application/json",
                      ...(staffEmbedKey
                        ? { "x-ccpatio-embed-key": staffEmbedKey }
                        : {}),
                    },
                    body: JSON.stringify({
                      wooProductId: issue.woo_product_id,
                      checkCode: issue.check_code,
                      artifactFingerprint: issue.artifact_fingerprint,
                      familySku: issue.family_sku,
                      key: staffEmbedKey,
                    }),
                  });
                  const data = (await res.json()) as { ok?: boolean; error?: string };
                  if (!res.ok || !data.ok) {
                    onToast(data.error || "Accept requires Staff Identity");
                    return;
                  }
                  await refreshSentinelInbox();
                }}
                onSentinelFix={(issue) => {
                  const surface = String(issue.fix_route_json?.surface ?? "");
                  if (surface === "studio3d") {
                    goWorkspaceTab("studio3d", "intake");
                    return;
                  }
                  const sku = issue.family_sku;
                  const hit = sku
                    ? listings.find((l) => l.globalSku === sku || l.wooSku === sku)
                    : null;
                  if (hit) onOpenProductEdit(hit, surface === "pricing" ? "general" : "media");
                }}
                onSentinelAddNote={async (input) => {
                  const res = await fetch("/api/sentinel/comments", {
                    method: "POST",
                    credentials: "include",
                    headers: {
                      "Content-Type": "application/json",
                      ...(staffEmbedKey
                        ? { "x-ccpatio-embed-key": staffEmbedKey }
                        : {}),
                    },
                    body: JSON.stringify({ ...input, key: staffEmbedKey }),
                  });
                  const data = (await res.json()) as { ok?: boolean; error?: string };
                  if (!res.ok || !data.ok) {
                    onToast(data.error || "Note requires Staff Identity");
                    return;
                  }
                  await refreshSentinelInbox();
                }}
                onSentinelResolveNote={async (commentId) => {
                  const res = await fetch("/api/sentinel/comments", {
                    method: "POST",
                    credentials: "include",
                    headers: {
                      "Content-Type": "application/json",
                      ...(staffEmbedKey
                        ? { "x-ccpatio-embed-key": staffEmbedKey }
                        : {}),
                    },
                    body: JSON.stringify({
                      action: "resolve",
                      commentId,
                      key: staffEmbedKey,
                    }),
                  });
                  await refreshSentinelInbox();
                  void res;
                }}
                syncingFamilyKey={syncingFamilyKey}
                addingVariantFamilyKey={addVariantFamily?.familyKey ?? null}
                actionBanner={familyActionBanner}
                onAddVariant={(family) => setAddVariantFamily(family)}
                onOpenChild={(sku, listingId) => {
                  const hit =
                    listings.find((l) => l.id === listingId) ||
                    listings.find((l) => l.globalSku === sku || l.wooSku === sku);
                  if (hit) onOpenProductEdit(hit, "title");
                }}
                onSyncFamily={async (family) => {
                  const sku = family.children[0]?.globalSku;
                  if (!sku) {
                    setFamilyActionBanner({
                      tone: "error",
                      text: `Cannot sync ${family.familyTitle} — no child SKUs.`,
                    });
                    onToast(`Cannot sync ${family.familyTitle} — no child SKUs.`);
                    return;
                  }
                  const activeHost =
                    wooConnConfig?.host ||
                    (wooProbe.state === "ok" ? wooProbe.host : null);
                  const env = classifyWooTargetEnvironment(activeHost);
                  setPushDestination(env === "Unknown" ? "Staging" : env);
                  setPushTypedConfirmation("");
                  setPushPreflight({ kind: "family_sku", family, sku });
                  setPushPreflightSummary(
                    buildMutationPreflightSummary({
                      kind: "bulk_sync",
                      affectedCount: family.children.length || 1,
                      sampleIds: family.children
                        .map((c) => c.globalSku)
                        .filter(Boolean)
                        .slice(0, 8),
                      activeHost,
                      destinations: [
                        `WooCommerce family sync · ${family.familyTitle}`,
                      ],
                    }),
                  );
                }}
              />
            ) : productRows.length === 0 ? (
              // Legacy static-guard phrase: "0 items match this filter"
              // (live copy now comes from catalogProductsEmptyState).
              <PortalEmptyState
                copy={productsEmptyCopy}
                testId="portal-products-empty"
                onClearFilters={clearProductFilters}
                onOpenSync={() => goWorkspaceTab("sync", "sync")}
              />
            ) : (
              <div className="overflow-x-auto rounded-2xl border border-[#CBD5E1] bg-white shadow-xs">
                <table className="min-w-full text-left text-sm" data-testid="portal-products-table">
                  <thead className="border-b border-[#CBD5E1] bg-[#F1F5F9] text-[10px] uppercase tracking-wide text-slate-700">
                    <tr>
                      <th className="px-3 py-2.5">Product Name</th>
                      <th className="px-3 py-2.5">Canonical Hub SKU</th>
                      <th className="px-3 py-2.5">Variations / Facing</th>
                      <th className="px-3 py-2.5">Aluminum MSRP</th>
                      <th className="px-3 py-2.5">Readiness</th>
                      <th className="px-3 py-2.5">Media / 3D</th>
                      <th className="px-3 py-2.5">Mia Approved</th>
                      <th className="px-3 py-2.5" />
                    </tr>
                  </thead>
                  <tbody>
                    {productRows.map((row) => {
                      const parentKey = (row.wooSku || row.globalSku)
                        .toUpperCase()
                        .replace(/-(LS|RS)$/i, "");
                      const pairSize = variationPairSkus.get(parentKey)?.size ?? 1;
                      const hasLsRs =
                        pairSize >= 2 ||
                        [...(variationPairSkus.get(parentKey) ?? [])].some((s) =>
                          /-(LS|RS)$/i.test(s),
                        ) ||
                        listings.some(
                          (o) =>
                            o.id !== row.id &&
                            sameGroupedParent(o.globalSku, row.globalSku),
                        );
                      const sizeStem = deriveFamilyStem(row.globalSku);
                      const sizeTitleKey = websiteFamilyKeyFor({
                        globalSku: row.globalSku,
                        productName: row.productName,
                        storefrontDisplayTitle: row.storefrontDisplayTitle,
                        attributes: row.attributes ?? null,
                      });
                      const sizeVariationCount = Math.max(
                        sizeFamilyCounts.get(sizeStem)?.size ?? 1,
                        sizeFamilyCounts.get(sizeTitleKey)?.size ?? 1,
                      );
                      const variationsLabel = formatVariationsFacing({
                        globalSku: row.globalSku,
                        wooSku: row.wooSku,
                        hasLsRsPair: hasLsRs,
                        variationCount: pairSize,
                        productName: row.productName,
                        collectionLabel: row.collectionLabel,
                        sizeVariationCount,
                        familyProductKind:
                          sizeVariationCount > 1 ? "variable_parent" : "simple",
                      });
                      const surface = inferSurfaceProfile({
                        productName: row.productName,
                        collectionLabel: row.collectionLabel,
                        attributes: row.attributes,
                      });
                      const surfaceBadge = surfaceBadgeFromProfile(surface);
                      const freightBadge = freightDimsBadge({
                        weightLb: row.hubWeight,
                        lengthIn: row.hubLength,
                        widthIn: row.hubDepth,
                        heightIn: row.hubHeight,
                      });
                      const media = mediaBadge({
                        hasGlb: Boolean(row.model3dGlbUrl),
                        hasHubMedia: Boolean(row.imageUrl),
                        preserveWpGallery: true,
                      });
                      const needsSpot = needsMiaSpotCheck({
                        globalSku: row.globalSku,
                        attributes: row.attributes,
                        wooSku: row.wooSku,
                        miaApproved: row.miaApproved,
                      });
                      const hasOpenQc =
                        openQcSkus.has(row.globalSku.trim().toUpperCase()) ||
                        attributesHaveOpenQcNotes(row.attributes);
                      const rowThumbUrl =
                        row.imageUrl ||
                        row.galleryImageUrls?.[0] ||
                        row.model3dPosterUrl ||
                        null;
                      const rawPrimaryTitle =
                        deriveStorefrontDisplayTitle(
                          (row as { storefrontDisplayTitle?: string | null }).storefrontDisplayTitle ||
                            row.productName,
                        ) ||
                        storefrontDisplayTitle(row.productName) ||
                        row.productName;
                      const normalizedRowTitle = normalizeSizeChildDisplayTitle({
                        globalSku: row.globalSku,
                        title: rawPrimaryTitle,
                        productName: row.productName,
                        widthIn: row.overallWidthIn ?? row.hubLength,
                        depthIn: row.overallDepthIn ?? row.hubDepth,
                        diameterIn: row.diameterIn,
                      });
                      const primaryTitle = normalizedRowTitle.displayTitle || rawPrimaryTitle;
                      const sectionalBadge = formatSectionalSetBadge(row.sectionalBundle);
                      const showFactorySubtitle =
                        isAllCapsFactoryTitle(row.productName) &&
                        row.productName.trim().toLowerCase() !== primaryTitle.trim().toLowerCase();
                      const hasPrice = Boolean(
                        row.aluminumMsrp ||
                          (row.aluminumMsrpValue != null && row.aluminumMsrpValue > 0),
                      );
                      const hasCopy = Boolean(
                        (row.marketingDescription ?? "").replace(/<[^>]*>/g, "").trim(),
                      );
                      return (
                        <tr
                          key={row.id}
                          className="border-t border-slate-100 text-slate-700"
                          data-testid={`product-row-${row.globalSku}`}
                          data-has-qc-note={hasOpenQc ? "true" : undefined}
                        >
                          <td className="px-3 py-2.5">
                            <div className="flex items-start gap-2.5">
                              {rowThumbUrl ? (
                                <div className="flex shrink-0 flex-col items-center gap-0.5">
                                  <button
                                    type="button"
                                    data-testid={`product-thumb-${row.globalSku}`}
                                    onClick={() =>
                                      setProductLightbox({
                                        sku: row.globalSku,
                                        title: primaryTitle,
                                        imageUrl: rowThumbUrl,
                                        collection: row.collectionLabel,
                                      })
                                    }
                                    title="Inspect product photo & pixel dimensions"
                                    className="group relative h-10 w-10 overflow-hidden rounded-lg border border-slate-200 bg-slate-50 hover:border-slate-400"
                                  >
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                      src={rowThumbUrl}
                                      alt={primaryTitle}
                                      className="h-full w-full object-cover transition-transform group-hover:scale-105"
                                    />
                                  </button>
                                  <button
                                    type="button"
                                    data-testid={`product-thumb-add-${row.globalSku}`}
                                    onClick={() => setPhotoPickerSku(row.globalSku)}
                                    title="Manage product photos (Woo / Hub / Katana / upload)"
                                    className="text-[9px] font-semibold text-slate-500 hover:text-slate-900"
                                  >
                                    Photos
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  data-testid={`product-thumb-add-${row.globalSku}`}
                                  onClick={() => setPhotoPickerSku(row.globalSku)}
                                  title="Add product photo — pick from Woo / Hub / Katana or upload"
                                  className="flex h-10 w-10 shrink-0 flex-col items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50 text-[9px] font-semibold text-slate-500 hover:border-slate-500 hover:text-slate-800"
                                >
                                  + Photo
                                </button>
                              )}
                              <div className="min-w-0">
                                <div className="font-medium text-slate-900">
                                  {primaryTitle}
                                  {sectionalBadge ? (
                                    <button
                                      type="button"
                                      data-testid={`product-sectional-badge-${row.globalSku}`}
                                      onClick={() => {
                                        setSectionalBuilderTargetSku(row.globalSku);
                                        setSectionalBuilderOpen(true);
                                      }}
                                      title="Edit Multi-Piece Sectional Set"
                                      className="ml-2 inline-flex rounded-full border border-indigo-300 bg-indigo-50 px-1.5 py-0.5 text-[9px] font-bold text-indigo-800 hover:bg-indigo-100"
                                    >
                                      {sectionalBadge}
                                    </button>
                                  ) : null}
                                  {normalizedRowTitle.titleHadMismatchedSize ? (
                                    <button
                                      type="button"
                                      disabled={fixingSizeTitleSku === row.globalSku}
                                      data-testid={`fix-size-title-${row.globalSku}`}
                                      onClick={async () => {
                                        setFixingSizeTitleSku(row.globalSku);
                                        const res = await fixSizeChildTitleAction({
                                          listingId: row.id,
                                          globalSku: row.globalSku,
                                          embedToken,
                                        });
                                        setFixingSizeTitleSku(null);
                                        if (!res.ok) {
                                          onToast(res.error);
                                          return;
                                        }
                                        onListingsChange(
                                          listings.map((item) =>
                                            item.id === row.id
                                              ? { ...item, storefrontDisplayTitle: res.title }
                                              : item,
                                          ),
                                        );
                                        onToast(`Updated size title to "${res.title}"`);
                                      }}
                                      title={`Stored title had ${normalizedRowTitle.mismatchedSizeToken}; click to save "${normalizedRowTitle.suggestedTitle}"`}
                                      className="ml-2 inline-flex rounded-full border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[9px] font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                                    >
                                      {fixingSizeTitleSku === row.globalSku
                                        ? "Saving…"
                                        : "Save Fixed Size Title"}
                                    </button>
                                  ) : null}
                                  {(() => {
                                    const attrs = (row.attributes ?? {}) as Record<string, unknown>;
                                    const pill = attrs.config_pill as string | undefined;
                                    return pill ? (
                                      <span className="ml-2 inline-flex rounded-full bg-slate-100 border border-slate-300 px-1.5 py-0.5 text-[9px] font-medium text-slate-800">
                                        {pill}
                                      </span>
                                    ) : null;
                                  })()}
                                  {hasOpenQc ? (
                                    <span
                                      className="ml-2 inline-flex rounded-full border border-sky-300 bg-sky-50 px-1.5 py-0.5 text-[9px] font-semibold text-sky-900"
                                      title="Open Line-Item QC note(s)"
                                      data-testid={`product-qc-note-${row.globalSku}`}
                                    >
                                      QC note
                                    </span>
                                  ) : null}
                                </div>
                                {showFactorySubtitle ? (
                                  <div
                                    className="text-[11px] text-slate-500"
                                    data-testid={`product-factory-title-${row.globalSku}`}
                                  >
                                    {row.productName}
                                  </div>
                                ) : null}
                                <div className="text-[11px] text-slate-700">{row.collectionLabel}</div>
                                {(() => {
                                  const sync = liveEcommerceSyncPresentation(row.wooSyncStatus);
                                  return (
                                    <span
                                      data-testid={`product-ecom-sync-${row.globalSku}`}
                                      data-sync-state={sync.state}
                                      title={sync.title}
                                      className={`mt-1 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${sync.pillClass}`}
                                    >
                                      <span
                                        className={`inline-block h-1.5 w-1.5 rounded-full ${sync.dotClass}`}
                                      />
                                      {sync.label}
                                    </span>
                                  );
                                })()}
                                {needsSpot ? (
                                  <span
                                    className="mt-1 inline-flex rounded-full bg-amber-50 border border-amber-300 px-2 py-0.5 text-[10px] font-medium text-amber-950"
                                    data-testid={`needs-spot-check-${row.globalSku}`}
                                  >
                                    Needs Spot-Check
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex flex-col items-start gap-1">
                              <span className="inline-flex items-center gap-1 whitespace-nowrap font-mono text-xs text-slate-700">
                                <Lock className="h-3 w-3 text-slate-700" />
                                {row.globalSku}
                              </span>
                              <button
                                type="button"
                                data-testid={`product-katana-pill-${row.globalSku}`}
                                onClick={() => onOpenProductEdit(row, "katana")}
                                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                                  row.katanaVariantId != null || row.katanaMatchedSku
                                    ? "border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
                                    : "border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100"
                                }`}
                                title={
                                  row.katanaMatchedName
                                    ? `${row.katanaMatchedName} (#${row.katanaVariantId ?? "—"})`
                                    : "Click to inspect or change Katana match"
                                }
                              >
                                {row.katanaMatchedSku
                                  ? `Katana: ${row.katanaMatchedSku}`
                                  : row.katanaVariantId != null
                                    ? "Katana Linked"
                                    : "Unlinked SKU"}
                              </button>
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-xs text-slate-700">
                            {variationsLabel}
                          </td>
                          <td
                            className="px-3 py-2.5 tabular-nums"
                            data-testid={`product-price-${row.globalSku}`}
                          >
                            {row.aluminumMsrp
                              ? row.aluminumMsrp
                              : row.aluminumMsrpValue != null
                                ? `$${row.aluminumMsrpValue.toFixed(2)}`
                                : "—"}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex flex-wrap gap-1">
                              {/* Combined Build + Crate dims */}
                              <button
                                type="button"
                                data-testid={`product-build-freight-pill-${row.globalSku}`}
                                onClick={() => onOpenProductEdit(row, "freight")}
                                className={`cursor-pointer rounded-full px-2 py-0.5 text-[10px] font-medium border ${
                                  freightBadge === "Ready"
                                    ? "bg-emerald-50 border border-emerald-300 text-emerald-900 "
                                    : "bg-amber-50 border border-amber-300 text-amber-950 "
                                }`}
                              >
                                {freightBadge === "Ready"
                                  ? `Dims ✓ · ${row.hubLength ?? "?"}×${row.hubDepth ?? "?"}×${row.hubHeight ?? "?"}`
                                  : "Missing Build/Crate Dims"}
                              </button>
                              {/* Copy & Price pill */}
                              <button
                                type="button"
                                data-testid={`copy-price-pill-${row.globalSku}`}
                                onClick={() => onOpenProductEdit(row, "title")}
                                className={`cursor-pointer rounded-full px-2 py-0.5 text-[10px] font-medium border ${
                                  hasPrice && hasCopy
                                    ? "bg-emerald-50 border border-emerald-300 text-emerald-900 "
                                    : "bg-amber-50 border border-amber-300 text-amber-950 "
                                }`}
                              >
                                {hasPrice && hasCopy
                                  ? "Copy & Price ✓"
                                  : hasPrice
                                    ? "Price ✓ · Add Copy"
                                    : "Missing Copy/Price"}
                              </button>
                              {/* High-Res Media pill */}
                              <button
                                type="button"
                                onClick={() => onOpenProductEdit(row, "media")}
                                data-testid={`hi-res-media-pill-${row.globalSku}`}
                                className={`cursor-pointer rounded-full px-2 py-0.5 text-[10px] font-medium border ${
                                  mediaReadinessPill(media).ready
                                    ? "bg-emerald-50 border border-emerald-300 text-emerald-900 "
                                    : "bg-amber-50 border border-amber-300 text-amber-950 "
                                }`}
                              >
                                {mediaReadinessPill(media).label}
                              </button>
                              {/* Storefront Add-Ons pill */}
                              <button
                                type="button"
                                data-testid={`product-addons-pill-${row.globalSku}`}
                                onClick={() => onOpenProductEdit(row, "addons")}
                                className="cursor-pointer rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-800 hover:bg-slate-200"
                              >
                                {`Add-Ons (${(row.assignedAddons ?? []).filter((a) => a.enabled).length})`}
                              </button>
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <Model3dCell
                              glbUrl={row.model3dGlbUrl}
                              sku={row.globalSku}
                              onOpen={() => onOpenProductEdit(row, "media")}
                            />
                          </td>
                          <td className="px-3 py-2.5">
                            {(() => {
                              const readinessFlags = miaApprovedReadinessFlags({
                                miaApproved: Boolean(row.miaApproved),
                                aluminumMsrpValue: row.aluminumMsrpValue ?? null,
                                aluminumMsrpLabel: row.aluminumMsrp ?? null,
                                katanaVariantId: row.katanaVariantId ?? null,
                                katanaMatchedSku: row.katanaMatchedSku ?? null,
                              });
                              const missingStorefront = [
                                ...(row.aluminumMsrp || row.aluminumMsrpValue ? [] : ["price"]),
                                ...(freightBadge === "Ready" ? [] : ["freight_dims"]),
                              ];
                              const openConflicts = openConflictSkus.has(
                                row.globalSku.toUpperCase(),
                              )
                                ? 1
                                : 0;
                              const state = miaApprovedState({
                                miaApproved: row.miaApproved ?? false,
                                missingStorefront,
                                openConflicts,
                              });
                              const missingReasons = [
                                ...(missingStorefront.includes("price") ? ["missing Aluminum MSRP"] : []),
                                ...(missingStorefront.includes("freight_dims") ? ["missing freight dims/weight"] : []),
                                ...(openConflicts > 0 ? ["open price/SKU conflict in Needs Review"] : []),
                              ];
                              const badgeInfo = miaApprovedBadge({
                                state,
                                missingStorefrontCount: missingStorefront.length,
                                openConflicts,
                              });
                              const label = badgeInfo.label;
                              const className =
                                state === "green"
                                  ? "bg-emerald-50 border border-emerald-300 text-emerald-900"
                                  : state === "amber"
                                    ? "bg-amber-50 border border-amber-300 text-amber-950"
                                    : "bg-slate-100 border border-slate-300 text-slate-800 hover:bg-slate-200";
                              return (
                                <div className="flex flex-wrap items-center gap-1">
                                  <button
                                    type="button"
                                    data-testid={`mia-toggle-${row.globalSku}`}
                                    title={
                                      missingReasons.length > 0
                                        ? `Needs attention: ${missingReasons.join(", ")}`
                                        : state === "green"
                                          ? "Mia Approved & ready for storefront"
                                          : "Click to mark Mia Approved"
                                    }
                                    onClick={async () => {
                                      if (badgeInfo.jumpToNeedsReview) {
                                        goTab("needs_review");
                                        return;
                                      }
                                      const next = !row.miaApproved;
                                      const result = await toggleMiaApproval(row.globalSku, next, embedToken, row.id);
                                      if (!result.ok) {
                                        onToast(result.error);
                                        return;
                                      }
                                      onListingsChange(
                                        listings.map((l) =>
                                          l.id === row.id
                                            ? {
                                                ...l,
                                                miaApproved: next,
                                                miaApprovedAt: result.approvedAt,
                                              }
                                            : l,
                                        ),
                                      );
                                    }}
                                    className={`rounded-full px-2.5 py-1 text-xs font-medium ${className}`}
                                  >
                                    {label}
                                  </button>
                                  {readinessFlags.map((flag) => (
                                    <span
                                      key={flag}
                                      data-testid={`mia-flag-${flag === "Needs Price" ? "needs-price" : "unlinked"}-${row.globalSku}`}
                                      className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-950"
                                    >
                                      {flag}
                                    </span>
                                  ))}
                                </div>
                              );
                            })()}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex flex-col items-start gap-1.5">
                              {(() => {
                                const commerceBadge = storefrontCommerceBadge({
                                  launchPhase: row.launchPhase,
                                  heroImageUrl: row.imageUrl,
                                });
                                return (
                                  <span
                                    data-testid={`storefront-commerce-badge-${row.globalSku}`}
                                    data-badge={commerceBadge}
                                    className={`rounded-full border px-2 py-0.5 text-[9px] font-bold tracking-wide ${COMMERCE_BADGE_CLASS[commerceBadge]}`}
                                  >
                                    {STOREFRONT_COMMERCE_BADGE_LABELS[commerceBadge]}
                                  </span>
                                );
                              })()}
                              <div className="flex flex-wrap gap-1.5">
                                <button
                                  type="button"
                                  data-testid={`toggle-phase1-${row.globalSku}`}
                                  title={
                                    isPhase1Launch(row.launchPhase)
                                      ? "Remove from Phase 1 Launch (move to Later Phase)"
                                      : "Assign to Phase 1 Launch"
                                  }
                                  onClick={async () => {
                                    const result = await toggleListingLaunchPhaseAction({
                                      globalSku: row.globalSku,
                                      listingId: row.id,
                                      embedToken,
                                    });
                                    if (!result.ok) {
                                      onToast(result.error);
                                      return;
                                    }
                                    onListingsChange(
                                      listings.map((l) =>
                                        l.id === row.id
                                          ? { ...l, launchPhase: result.launchPhase }
                                          : l,
                                      ),
                                    );
                                    onToast(
                                      `${row.globalSku} → ${launchPhaseLabel(result.launchPhase)}`,
                                    );
                                  }}
                                  className={`rounded-full px-2.5 py-1 text-[10px] font-semibold border ${
                                    isPhase1Launch(row.launchPhase)
                                      ? "border-emerald-400 bg-emerald-50 text-emerald-900"
                                      : "border-slate-300 bg-white text-slate-700 hover:border-slate-400"
                                  }`}
                                >
                                  {launchPhaseLabel(row.launchPhase)}
                                </button>
                                <button
                                  type="button"
                                  data-testid={`edit-details-${row.globalSku}`}
                                  onClick={() => onOpenProductEdit(row)}
                                  className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:border-slate-400"
                                >
                                  Edit Details
                                </button>
                                <HubWooRowSyncControls
                                  globalSku={row.globalSku}
                                  onToast={onToast}
                                  compact
                                  wooSyncStatus={row.wooSyncStatus}
                                  attributes={row.attributes ?? null}
                                  onOpenProductEdit={() => onOpenProductEdit(row)}
                                />
                                <button
                                  type="button"
                                  data-testid={`archive-product-${row.globalSku}`}
                                  onClick={() =>
                                    setArchiveTarget({
                                      kind: "product",
                                      sku: row.globalSku,
                                      productName: row.productName,
                                      listingId: row.id,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-rose-50 border border-rose-300 px-2.5 py-1 text-xs font-semibold text-rose-900 hover:bg-rose-100"
                                >
                                  <Archive className="h-3 w-3" />
                                  Archive
                                </button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {readinessFilter === "archived" ? (
              <div
                className="overflow-x-auto rounded-2xl border border-slate-200 bg-white"
                data-testid="portal-archived-products"
              >
                <table className="min-w-full text-left text-sm">
                  <thead className="bg-slate-50 text-[10px] uppercase tracking-wide text-slate-700">
                    <tr>
                      <th className="px-3 py-2.5">Product</th>
                      <th className="px-3 py-2.5">SKU</th>
                      <th className="px-3 py-2.5">Archived</th>
                      <th className="px-3 py-2.5" />
                    </tr>
                  </thead>
                  <tbody>
                    {archivedProducts.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="px-3 py-8 text-center text-slate-700">
                          No archived products.
                        </td>
                      </tr>
                    ) : (
                      archivedProducts.map((p) => (
                        <tr key={p.id} className="border-t border-slate-100 text-slate-700">
                          <td className="px-3 py-2.5">{p.productName}</td>
                          <td className="px-3 py-2.5 font-mono text-xs text-slate-700">
                            {p.globalSku}
                          </td>
                          <td className="px-3 py-2.5 text-xs text-slate-700">
                            {formatPortalTimestamp(p.archivedAt)}
                          </td>
                          <td className="px-3 py-2.5">
                            <button
                              type="button"
                              data-testid={`restore-product-${p.globalSku}`}
                              onClick={() => {
                                setStagedChanges((prev) => [
                                  ...prev.filter(
                                    (c) =>
                                      !(c.kind === "restore_product" && c.listingId === p.id),
                                  ),
                                  {
                                    id: `restore_product:${p.id}:${Date.now()}`,
                                    kind: "restore_product",
                                    sku: p.globalSku,
                                    listingId: p.id,
                                    label: p.productName,
                                    stagedAt: new Date().toISOString(),
                                  },
                                ]);
                                onToast(`Staged restore for ${p.globalSku}`);
                              }}
                              className="rounded-lg border border-emerald-300 bg-emerald-50 border border-emerald-300 px-2.5 py-1 text-xs font-semibold text-emerald-900"
                            >
                              Restore
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>
        ) : null}

        {workspace === "sync" && tab === "stack_health" ? (
          <div className="mt-6 space-y-6 px-5" data-testid="portal-panel-stack-health">
            <div
              className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3"
              data-testid="stack-health-system-tools-banner"
            >
              <p className="text-xs font-bold uppercase tracking-wide text-amber-950">
                System Tools · Stack &amp; Ledger Health
              </p>
              <p className="mt-1 text-xs text-amber-950/90">
                Live stack lamps, Katana/QBO/Woo lane health, and Arizona GAAP ledger seeding. Woo
                staging push and harvest stay on WooCommerce Sync.
              </p>
            </div>
            {!isPartnerLinkSession ? (
              <div
                className="rounded-2xl border border-slate-200 bg-white p-5"
                data-testid="stack-health-strip-panel"
              >
                <h2 className="text-sm font-semibold text-slate-900">Executive Stack Health</h2>
                <p className="mt-1 text-xs text-slate-600">
                  Probe each integration lane. Modes are read-only here — never flipped from this
                  panel.
                </p>
                <div className="mt-4">
                  <ExecutiveStackHealthStrip
                    onToast={onToast}
                    initialLayers={sanitizedInitialStackLayers}
                  />
                </div>
              </div>
            ) : null}
            {!isPartnerLinkSession ? (
              <div
                className="rounded-xl border border-slate-200 bg-white p-4"
                data-testid="stack-health-gaap-card"
              >
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Arizona GAAP Ledger
                </p>
                <h3 className="mt-1 text-sm font-semibold text-slate-900">
                  Seed Live Arizona QBO GAAP Chart of Accounts
                </h3>
                <p className="mt-1 max-w-xl text-xs text-slate-600">
                  Additive CoA seed only. Does not flip ledger modes or delete paid orders.
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="stack-health-seed-arizona-gaap-btn"
                    disabled={gaapSeedBusy}
                    onClick={async () => {
                      if (
                        !confirmLiveAction(
                          "Seed Live Arizona QBO GAAP CoA",
                          "Adds the Arizona GAAP chart of accounts to the live QuickBooks company (additive only).",
                        )
                      )
                        return;
                      setGaapSeedBusy(true);
                      setGaapSeedNote(null);
                      const res = await seedArizonaGaapLedgerAction(embedToken);
                      setGaapSeedBusy(false);
                      if (!res.ok) {
                        setGaapSeedNote(res.error);
                        onToast(res.error);
                        return;
                      }
                      const note = `Seeded ${res.companyName} (${res.realmId}) · created ${res.createdAccountKeys.length} accounts`;
                      setGaapSeedNote(note);
                      onToast(note);
                    }}
                    className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {gaapSeedBusy ? "Seeding Arizona GAAP…" : "Seed Live Arizona QBO GAAP CoA"}
                  </button>
                  {gaapSeedNote ? (
                    <span className="text-xs text-slate-600" data-testid="stack-health-gaap-seed-note">
                      {gaapSeedNote}
                    </span>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {workspace === "sync" && tab === "sync" ? (
          <div className="mt-6 space-y-6" data-testid="portal-panel-sync">
            {/* Phase 8: safe, read-only tools first. */}
            <section
              className="rounded-2xl border border-emerald-200 bg-white p-4 shadow-xs"
              data-testid="sync-safe-actions"
              aria-label="Safe tools"
            >
              <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-emerald-800">Safe tools · read, download &amp; preview</p>
              <p className="mt-0.5 text-xs text-slate-600">Nothing here changes the live store or the books.</p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <a
                  href={
                    partnerToken
                      ? `/api/partner/primeview-handoff/shipping-plugin?token=${encodeURIComponent(partnerToken)}`
                      : embedToken
                        ? `/api/partner/primeview-handoff/shipping-plugin?embedToken=${encodeURIComponent(embedToken)}`
                        : "/api/partner/primeview-handoff/shipping-plugin"
                  }
                  data-testid="sync-safe-download-plugin"
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden />
                  {`Download ccpatio-hub-shipping.zip (v${HUB_SHIPPING_PLUGIN_VERSION})`}
                </a>
                <button
                  type="button"
                  data-testid="sync-safe-pull-copy"
                  onClick={() => setHarvestDiffOpen(true)}
                  className="inline-flex min-h-9 items-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                >
                  Pull Copy, Photos &amp; 3D (preview first)
                </button>
                <button
                  type="button"
                  data-testid="sync-safe-test-woo"
                  onClick={async () => {
                    const result = await runWooProbe();
                    onToast(result.ok ? `Connected to ${result.host}` : result.reason);
                  }}
                  className="inline-flex min-h-9 items-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                >
                  Test Woo Connection
                </button>
                <a
                  href={downloadUrls?.csv ?? "#"}
                  data-testid="sync-safe-download-csv"
                  className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden />
                  Catalog CSV
                </a>
                <a
                  href={downloadUrls?.productsJson ?? "#"}
                  data-testid="sync-safe-download-json"
                  className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden />
                  Products JSON
                </a>
              </div>
            </section>

            {/* Phase 8: live mutations live apart, collapsed, each behind an explicit confirm. */}
            <LiveProductionActionsZone>
                <ActionGuideTooltip
                  stepBadge="Step 4"
                  what="Pushes all 32 certified Sunbrella, Ultraleather, Dekton, and Powder Coat swatches + physical repeat scales to WooCommerce."
                  when="After Store Readiness Audit passes and whenever finish swatches or repeat scales change."
                  expected="Updates WooCommerce ACF swatch metadata across certified products without touching Brizy/Astra design."
                >
                  <button
                    type="button"
                    data-testid="push-swatches-staging"
                    disabled={stagingBusy !== null}
                    onClick={() => {
                      if (
                        !confirmLiveAction(
                          "Push 32 Swatches & Scales to WooCommerce",
                          "Opens the push check for all 32 certified finishes and their repeat scales on the connected store.",
                        )
                      )
                        return;
                      const activeHost =
                        wooConnConfig?.host ||
                        (wooProbe.state === "ok" ? wooProbe.host : null);
                      const env = classifyWooTargetEnvironment(activeHost);
                      setPushDestination(env === "Unknown" ? "Staging" : env);
                      setPushTypedConfirmation("");
                      setPushPreflight({ kind: "swatches_scales" });
                      setPushPreflightSummary(
                        buildMutationPreflightSummary({
                          kind: "staging_push",
                          affectedCount: ECOMMERCE_32_FINISH_COUNT,
                          sampleIds: ECOMMERCE_32_FINISHES.slice(0, 8).map(
                            (f) => f.sku,
                          ),
                          activeHost,
                          destinations: [
                            "WooCommerce · 32 certified finishes / swatch scales",
                          ],
                        }),
                      );
                    }}
                    className="rounded-xl border border-amber-300 bg-amber-50 border border-amber-300 px-3 py-1.5 text-xs font-semibold text-amber-950 disabled:opacity-50"
                  >
                    {stagingBusy === "swatches_scales" ? (
                      <Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" />
                    ) : null}
                    Push 32 Swatches &amp; Scales to WooCommerce
                  </button>
                </ActionGuideTooltip>
                <ActionGuideTooltip
                  stepBadge="Step 4"
                  what="Pushes all Mia-approved aluminum Variable & Simple products, prices, variations, and build dimensions to WooCommerce in safe chunks."
                  when="After Step 3 Auto-Configure succeeds and you are ready to update the live WooCommerce catalog."
                  expected="Creates or updates certified WooCommerce products/variations and shows the synced family count."
                >
                  <button
                    type="button"
                    data-testid="push-catalog-staging"
                    disabled={stagingBusy !== null}
                    onClick={() => {
                      if (
                        !confirmLiveAction(
                          "Push Certified Catalog to WooCommerce",
                          "Opens the push check for every Mia-approved product in the current website group on the connected store.",
                        )
                      )
                        return;
                      const activeHost =
                        wooConnConfig?.host ||
                        (wooProbe.state === "ok" ? wooProbe.host : null);
                      const env = classifyWooTargetEnvironment(activeHost);
                      const pushScope = pushPhaseScopeFor(launchPhaseScope);
                      const certified = filterByLaunchPhaseScope(
                        listings
                          .filter((l) => l.miaApproved)
                          .map((l) => ({
                            ...l,
                            launchPhase: l.launchPhase ?? "later",
                          })),
                        pushScope,
                      );
                      setPushDestination(env === "Unknown" ? "Staging" : env);
                      setPushTypedConfirmation("");
                      setPushPreflight({ kind: "certified_catalog" });
                      setPushPreflightSummary(
                        buildMutationPreflightSummary({
                          kind: "certified_catalog_push",
                          affectedCount: certified.length || approvedShown,
                          sampleIds: certified
                            .map((l) => l.globalSku)
                            .filter(Boolean)
                            .slice(0, 8),
                          activeHost,
                          destinations: [
                            pushScope === "phase1_only"
                              ? "WooCommerce · Mia-approved Phase 1 Launch"
                              : "WooCommerce · Mia-approved certified catalog",
                          ],
                        }),
                      );
                    }}
                    className="rounded-xl border border-amber-300 bg-amber-50 border border-amber-300 px-3 py-1.5 text-xs font-semibold text-amber-950 disabled:opacity-50"
                  >
                    {stagingBusy === "certified_catalog" ? (
                      <Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" />
                    ) : null}
                    Push Certified Catalog to WooCommerce
                  </button>
                </ActionGuideTooltip>
              {!isPartnerLinkSession ? (
                <>
                      <button
                        type="button"
                        data-testid="seed-arizona-gaap-btn"
                        disabled={gaapSeedBusy}
                        onClick={async () => {
                          if (
                            !confirmLiveAction(
                              "Seed Live Arizona QBO GAAP CoA",
                              "Adds the Arizona GAAP chart of accounts to the live QuickBooks company (additive only).",
                            )
                          )
                            return;
                          setGaapSeedBusy(true);
                          setGaapSeedNote(null);
                          const res = await seedArizonaGaapLedgerAction(embedToken);
                          setGaapSeedBusy(false);
                          if (!res.ok) {
                            setGaapSeedNote(res.error);
                            onToast(res.error);
                            return;
                          }
                          const note = `Seeded ${res.companyName} (${res.realmId}) · created ${res.createdAccountKeys.length} accounts`;
                          setGaapSeedNote(note);
                          onToast(note);
                        }}
                        className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                      >
                        {gaapSeedBusy ? "Seeding Arizona GAAP…" : "Seed Live Arizona QBO GAAP CoA"}
                      </button>
                      {gaapSeedNote ? (
                        <span className="text-xs text-slate-600" data-testid="gaap-seed-note">
                          {gaapSeedNote}
                        </span>
                      ) : null}
                </>
              ) : null}
            </LiveProductionActionsZone>

            <div
              className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3"
              data-testid="sync-system-tools-banner"
            >
              <p className="text-xs font-bold uppercase tracking-wide text-amber-950">
                System Tools · WooCommerce Sync
              </p>
              <p className="mt-1 text-xs text-amber-950/90">
                Staging push, Woo probe, and shipping testers live here — keep them out of daily
                Catalog work so live storefront data stays protected. Stack lamps live under Stack
                &amp; Ledger Health.
              </p>
            </div>
            <WebsitePageCleanupPanel />
            {/* ───── Partner Link & Certified Access Control (GHL Operators Only) ───── */}
            {!isPartnerLinkSession ? (
              <section
                className="rounded-2xl border border-slate-200 bg-white p-5"
                data-testid="partner-link-control-card"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-700">
                      <Shield className="h-4 w-4 text-slate-700" />
                      Partner Link &amp; Certified Access Control
                    </h2>
                    <p className="mt-1 text-xs text-slate-700">
                      Same tokenized link already emailed to PrimeView. Requires work-email check-in against the allowlist below.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <ActionGuideTooltip
                      what="Copies the exact tokenized /partner/primeview-handoff?token=... link already emailed to PrimeView."
                      when="When sharing or re-sending the direct Partner Portal link to Yardi or John."
                      expected="Copies the full URL to your clipboard without requiring a GoHighLevel login."
                    >
                      <button
                        type="button"
                        data-testid="copy-partner-handoff-link"
                        onClick={async () => {
                          let url = partnerHandoffUrl;
                          if (!url) {
                            const link = await getPrimeviewPartnerHandoffLink(embedToken);
                            if (!link.ok) {
                              onToast(link.error);
                              return;
                            }
                            url = link.url;
                            setPartnerHandoffUrl(url);
                          }
                          try {
                            await navigator.clipboard.writeText(url);
                            onToast("Partner Handoff link copied");
                          } catch {
                            onToast("Clipboard blocked — copy URL manually");
                          }
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        Copy Partner Handoff Link
                      </button>
                    </ActionGuideTooltip>
                    <ActionGuideTooltip
                      what="Instantly pauses or restores PrimeView's tokenized Partner Portal link without changing the URL."
                      when="To lock external partner access after handoff, or re-open it when PrimeView needs access."
                      expected="Toggles Partner Link Access between Active (open to allowlisted emails) and Locked (blocked immediately)."
                    >
                      <button
                        type="button"
                        data-testid="partner-link-kill-switch"
                        disabled={policySaving}
                        onClick={async () => {
                          const nextEnabled = !(partnerPolicy?.enabled ?? true);
                          setPolicySaving(true);
                          const res = await savePartnerPortalPolicyAction({
                            enabled: nextEnabled,
                            allowedDomains: domainsInput,
                            allowedEmails: emailsInput,
                            embedToken,
                          });
                          setPolicySaving(false);
                          if (!res.ok) {
                            onToast(res.error);
                            return;
                          }
                          setPartnerPolicy(res.policy);
                          onToast(
                            res.policy.enabled
                              ? "Partner Link Access: Active"
                              : "Partner Link Access: Locked",
                          );
                        }}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold disabled:opacity-50 ${
                          (partnerPolicy?.enabled ?? true)
                            ? "border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
                            : "border-rose-300 bg-rose-50 text-rose-900 hover:bg-rose-100"
                        }`}
                      >
                        <Lock className="h-3.5 w-3.5" />
                        {(partnerPolicy?.enabled ?? true)
                          ? "Partner Link: Active"
                          : "Partner Link: Locked"}
                      </button>
                    </ActionGuideTooltip>
                  </div>
                </div>
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-700">
                    Allowed Work Domains (comma-separated)
                    <input
                      type="text"
                      value={domainsInput}
                      onChange={(e) => setDomainsInput(e.target.value)}
                      data-testid="partner-allowed-domains-input"
                      placeholder="primeview.com, ccpatio.com"
                      className={`mt-1 block w-full rounded-lg px-2.5 py-1.5 font-mono text-xs ${FINISH_INPUT}`}
                    />
                  </label>
                  <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-700">
                    Extra Allowed Individual Emails (comma-separated)
                    {/* Phase 8 (O-6): individual addresses stay out of the page until someone opens the editor. */}
                    {allowedEmailsEditing ? (
                      <input
                        type="text"
                        value={emailsInput}
                        onChange={(e) => setEmailsInput(e.target.value)}
                        data-testid="partner-allowed-emails-input"
                        placeholder="name at partner domain, comma-separated"
                        autoFocus
                        className={`mt-1 block w-full rounded-lg px-2.5 py-1.5 font-mono text-xs ${FINISH_INPUT}`}
                      />
                    ) : (
                      <button
                        type="button"
                        data-testid="partner-allowed-emails-reveal"
                        onClick={() => setAllowedEmailsEditing(true)}
                        className="mt-1 flex w-full items-center justify-between rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-left text-xs font-normal normal-case tracking-normal text-slate-800 hover:bg-slate-50"
                      >
                        <span>
                          {(() => {
                            const n = emailsInput.split(/[,\s]+/).filter(Boolean).length;
                            return n === 0 ? "No individual emails" : `${n} individual email${n === 1 ? "" : "s"} on the list`;
                          })()}
                        </span>
                        <span className="font-semibold text-slate-900">Show &amp; edit</span>
                      </button>
                    )}
                  </label>
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-600">
                    Anyone outside these domains/emails is blocked at the Certified Partner Check-In gate.
                  </span>
                  <ActionGuideTooltip
                    what="Saves the approved work domains and individual email exceptions for the Partner Portal Check-In gate."
                    when="After adding a partner domain or individual email (such as John's external email)."
                    expected="Updates the certified allowlist immediately and writes an undoable entry to Activity Log."
                  >
                    <button
                      type="button"
                      data-testid="save-partner-policy-btn"
                      disabled={policySaving}
                      onClick={async () => {
                        setPolicySaving(true);
                        const res = await savePartnerPortalPolicyAction({
                          enabled: partnerPolicy?.enabled ?? true,
                          allowedDomains: domainsInput,
                          allowedEmails: emailsInput,
                          embedToken,
                        });
                        setPolicySaving(false);
                        if (!res.ok) {
                          onToast(res.error);
                          return;
                        }
                        setPartnerPolicy(res.policy);
                        setDomainsInput(res.policy.allowedDomains.join(", "));
                        setEmailsInput(res.policy.allowedEmails.join(", "));
                        onToast("Partner allowlist saved");
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      {policySaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                      Save Access Policy
                    </button>
                  </ActionGuideTooltip>
                </div>
              </section>
            ) : null}

            {/* ───── Connection & Store Audit Status ───── */}
            <section
              className="rounded-2xl border border-slate-200 bg-slate-50 p-4"
              data-testid="woo-connection-store-audit-status"
            >
              <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-700">
                Connection &amp; Store Audit Status
              </h2>
              <dl className="mt-3 grid gap-3 sm:grid-cols-3">
                <div>
                  <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                    Connection source / host
                  </dt>
                  <dd
                    className="mt-1 text-xs font-medium text-slate-900"
                    data-testid="woo-audit-source-host"
                  >
                    {wooConnLoading
                      ? "Checking…"
                      : wooConnAuthError
                        ? "Auth error"
                        : wooConnConfig?.source === "portal_saved"
                          ? "Portal Saved"
                          : wooConnConfig?.source === "env_default"
                            ? "Env Default"
                            : wooProbe.state === "ok"
                              ? "Connected"
                              : "Not Connected"}
                    {" · "}
                    {wooProbe.state === "ok"
                      ? wooProbe.host
                      : wooUrlInput.trim() || wooConnConfig?.baseUrl || "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                    Key status
                  </dt>
                  <dd
                    className="mt-1 text-xs font-medium text-slate-900"
                    data-testid="woo-audit-key-status"
                    title={
                      wooKeyInput.trim() || wooSecretInput.trim()
                        ? "Form has unsaved key/secret — click Save & Connect before probing"
                        : undefined
                    }
                  >
                    {!wooConnConfig
                      ? "Checking keys…"
                      : wooConnConfig.hasSecret || wooConnConfig.maskedConsumerKey
                        ? `Present · ${wooConnConfig.maskedConsumerKey ?? "ck_••••"}`
                        : wooConnConfig.baseUrl || wooUrlInput.trim()
                          ? "URL only — keys missing (Save key + secret)"
                          : "Missing Consumer Key / Secret"}
                    {" · "}
                    {wooProbe.state === "ok"
                      ? "Live OK"
                      : wooProbe.state === "probing"
                        ? "Probing…"
                        : "Action Required"}
                    {wooKeyInput.trim() || wooSecretInput.trim()
                      ? " · Unsaved form values"
                      : null}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                    Readiness count
                  </dt>
                  <dd
                    className="mt-1 text-xs font-medium text-slate-900"
                    data-testid="woo-audit-readiness-count"
                    title={
                      assets.length < ECOMMERCE_32_FINISH_COUNT
                        ? `Active finish assets ${assets.length}/${ECOMMERCE_32_FINISH_COUNT}${
                            archivedAssets.length
                              ? ` · ${archivedAssets.length} archived`
                              : ""
                          }`
                        : undefined
                    }
                  >
                    {assetsLoading && assets.length === 0
                      ? `…/${ECOMMERCE_32_FINISH_COUNT} finishes`
                      : `${assets.length}/${ECOMMERCE_32_FINISH_COUNT} finishes`}
                    {assets.length > 0 &&
                    assets.length < ECOMMERCE_32_FINISH_COUNT
                      ? ` · ${ECOMMERCE_32_FINISH_COUNT - assets.length} missing`
                      : ""}
                    {" · "}
                    {purchasableSkuCount ?? listings.length} purchasable SKUs ·{" "}
                    {`plugin v${HUB_SHIPPING_PLUGIN_VERSION}`}
                  </dd>
                </div>
              </dl>
            </section>

            {/* ───── One-click connection + tagged TEST-SMOKE check (Phase D) ───── */}
            <section
              className="rounded-2xl border border-slate-200 bg-white p-5"
              data-testid="hub-connection-test-order-card"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-700">
                    <Shield className="h-4 w-4 text-slate-700" />
                    Connection &amp; Test Order Check
                  </h2>
                  <p className="mt-1 max-w-2xl text-xs text-slate-700">
                    Admin/operator only. Read-only store + webhook + Hub Approved price floor check, then an optional
                    tagged <code className="font-mono text-[11px]">TEST-SMOKE-…</code> dry-run that never
                    posts unpaid orders to live QBO or flips ledger modes. Pre-flight readiness never
                    mutates <code className="font-mono text-[11px]">DOWNSTREAM_MUTATIONS</code> or
                    ledger modes.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    data-testid="hub-test-order-target-url"
                    className="rounded-full border border-slate-300 bg-slate-50 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-slate-800"
                  >
                    {connectionCheckResult?.targetStoreUrl ||
                      testOrderCheckResult?.targetStoreUrl ||
                      (wooProbe.state === "ok" ? `https://${wooProbe.host}` : null) ||
                      wooUrlInput.trim() ||
                      wooConnConfig?.baseUrl ||
                      "Store URL unset"}
                  </span>
                  <span
                    data-testid="hub-test-order-ledger-badge"
                    className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-950"
                  >
                    WOO=
                    {connectionCheckResult?.ledgerModes.WOO_LEDGER_MODE ||
                      testOrderCheckResult?.ledgerModesAfter.WOO_LEDGER_MODE ||
                      "Not checked yet"}
                    {" · "}QBO=
                    {connectionCheckResult?.ledgerModes.QBO_LEDGER_MODE ||
                      testOrderCheckResult?.ledgerModesAfter.QBO_LEDGER_MODE ||
                      "Not checked yet"}
                  </span>
                </div>
              </div>

              {(() => {
                const readiness: LaunchPreflightReadiness | null =
                  connectionCheckResult?.preflightReadiness ?? null;
                const ledger =
                  readiness?.ledgerModes ??
                  connectionCheckResult?.ledgerModes ??
                  testOrderCheckResult?.ledgerModesAfter ??
                  null;
                const modeBadges = readiness?.modeBadges ??
                  (ledger
                    ? [
                        {
                          id: "downstream",
                          label: "DOWNSTREAM_MUTATIONS",
                          value: ledger.DOWNSTREAM_MUTATIONS,
                        },
                        {
                          id: "woo",
                          label: "WOO_LEDGER_MODE",
                          value: ledger.WOO_LEDGER_MODE,
                        },
                        {
                          id: "qbo",
                          label: "QBO_LEDGER_MODE",
                          value: ledger.QBO_LEDGER_MODE,
                        },
                        {
                          id: "clover",
                          label: "CLOVER_LEDGER_MODE",
                          value: ledger.CLOVER_LEDGER_MODE,
                        },
                      ]
                    : [
                        { id: "downstream", label: "DOWNSTREAM_MUTATIONS", value: "Not checked yet" },
                        { id: "woo", label: "WOO_LEDGER_MODE", value: "Not checked yet" },
                        { id: "qbo", label: "QBO_LEDGER_MODE", value: "Not checked yet" },
                        { id: "clover", label: "CLOVER_LEDGER_MODE", value: "Not checked yet" },
                      ]);
                const storeUrl =
                  readiness?.storeUrl ||
                  connectionCheckResult?.targetStoreUrl ||
                  testOrderCheckResult?.targetStoreUrl ||
                  (wooProbe.state === "ok" ? `https://${wooProbe.host}` : null) ||
                  wooUrlInput.trim() ||
                  wooConnConfig?.baseUrl ||
                  null;
                return (
                  <div
                    className="mt-4 rounded-xl border border-slate-200 bg-slate-50/80 px-3 py-3"
                    data-testid="hub-preflight-readiness"
                    data-overall-ready={readiness?.overallReady ? "true" : "false"}
                  >
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Pre-flight launch readiness{" "}
                      <span className="font-normal normal-case text-slate-600">
                        (read-only · no mode flips)
                      </span>
                    </p>
                    <dl className="mt-2 grid gap-2 sm:grid-cols-2">
                      <div>
                        <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-600">
                          Store URL
                        </dt>
                        <dd
                          data-testid="hub-preflight-store-url"
                          className="mt-0.5 font-mono text-xs font-semibold text-slate-800"
                        >
                          {storeUrl || "Store URL unset"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-600">
                          Webhook config
                        </dt>
                        <dd
                          data-testid="hub-preflight-webhook-status"
                          className="mt-0.5 text-xs font-semibold text-slate-800"
                        >
                          {readiness
                            ? readiness.webhookConfigured
                              ? readiness.webhookReachable
                                ? "Configured · reachable"
                                : "Configured · reachability pending/fail"
                              : "Not configured"
                            : "Run Connection Check"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-600">
                          QBO sync
                        </dt>
                        <dd
                          data-testid="hub-preflight-qbo-status"
                          className="mt-0.5 text-xs font-semibold text-slate-800"
                          data-state={readiness?.qboSync.state ?? "unknown"}
                        >
                          {readiness
                            ? `${readiness.qboSync.state} — ${readiness.qboSync.detail}`
                            : "Run Connection Check"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-600">
                          Katana sync
                        </dt>
                        <dd
                          data-testid="hub-preflight-katana-status"
                          className="mt-0.5 text-xs font-semibold text-slate-800"
                          data-state={readiness?.katanaSync.state ?? "unknown"}
                        >
                          {readiness
                            ? `${readiness.katanaSync.state} — ${readiness.katanaSync.detail}`
                            : "Run Connection Check"}
                        </dd>
                      </div>
                    </dl>
                    <div
                      className="mt-3 flex flex-wrap gap-1.5"
                      data-testid="hub-preflight-mode-badges"
                    >
                      {modeBadges.map((badge) => (
                        <span
                          key={badge.id}
                          data-testid={`hub-preflight-mode-${badge.id}`}
                          className="rounded-full border border-slate-300 bg-white px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-800"
                        >
                          {badge.label}={badge.value}
                        </span>
                      ))}
                    </div>
                    {readiness?.summary ? (
                      <p
                        data-testid="hub-preflight-summary"
                        className="mt-2 text-[11px] leading-relaxed text-slate-600"
                      >
                        {readiness.summary}
                      </p>
                    ) : null}
                  </div>
                );
              })()}

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <ActionGuideTooltip
                  what="Runs a read-only check of the active Woo store URL, REST auth, webhook reachability, FIN-BRV-ARM-SOF-72X34 Hub Approved price floors, and current ledger mode flags."
                  when="Before a cutover or whenever Sync & Health looks wrong — never flips modes."
                  expected="Shows a pass/fail checklist and writes a non-undoable Activity Log entry."
                >
                  <button
                    type="button"
                    data-testid="hub-run-connection-check-btn"
                    disabled={connectionCheckBusy || isPartnerLinkSession}
                    onClick={async () => {
                      setConnectionCheckBusy(true);
                      setConnectionCheckError(null);
                      const res = await runHubConnectionCheckAction(embedToken);
                      setConnectionCheckBusy(false);
                      if (!res.ok) {
                        setConnectionCheckResult(null);
                        setConnectionCheckError(res.error);
                        onToast(res.error);
                        return;
                      }
                      setConnectionCheckResult(res.result);
                      onToast(
                        res.result.overallPass
                          ? "Connection check passed"
                          : "Connection check found issues",
                      );
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {connectionCheckBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : null}
                    Run Connection Check
                  </button>
                </ActionGuideTooltip>
                <ActionGuideTooltip
                  what="Runs a tagged TEST-SMOKE dry-run: parse webhook payload, Hub SKU lookup, finish/spec resolution, and Hub Approved price floor integrity — no live Woo/QBO posts."
                  when="After Connection Check is green, or to prove Path B intake without placing a real cart order."
                  expected="Pass/fail checklist + portal_audit_log before/after; ledger modes and FIN-BRV floors stay unchanged."
                >
                  <button
                    type="button"
                    data-testid="hub-run-test-order-check-btn"
                    disabled={testOrderCheckBusy || isPartnerLinkSession}
                    onClick={async () => {
                      setTestOrderCheckBusy(true);
                      setTestOrderCheckError(null);
                      const res = await runTaggedTestOrderCheckAction(embedToken);
                      setTestOrderCheckBusy(false);
                      if (!res.ok) {
                        setTestOrderCheckResult(null);
                        setTestOrderCheckError(res.error);
                        onToast(res.error);
                        return;
                      }
                      setTestOrderCheckResult(res.result);
                      onToast(
                        res.result.overallPass
                          ? `${res.result.marker} passed`
                          : `${res.result.marker} failed`,
                      );
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {testOrderCheckBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : null}
                    Run Test Order Check
                  </button>
                </ActionGuideTooltip>
              </div>

              {connectionCheckError ? (
                <p
                  className="mt-3 text-xs font-medium text-rose-800"
                  data-testid="hub-connection-check-error"
                >
                  {connectionCheckError}
                </p>
              ) : null}
              {testOrderCheckError ? (
                <p
                  className="mt-3 text-xs font-medium text-rose-800"
                  data-testid="hub-test-order-check-error"
                >
                  {testOrderCheckError}
                </p>
              ) : null}

              {connectionCheckResult ? (
                <div className="mt-4" data-testid="hub-connection-check-checklist">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Connection check ·{" "}
                    <span
                      data-testid="hub-connection-check-overall"
                      className={
                        connectionCheckResult.overallPass ? "text-emerald-800" : "text-rose-800"
                      }
                    >
                      {connectionCheckResult.overallPass ? "PASS" : "FAIL"}
                    </span>
                  </p>
                  <ul className="mt-2 space-y-1.5">
                    {connectionCheckResult.steps.map((step: ChecklistStep) => (
                      <li
                        key={step.id}
                        data-testid={`hub-connection-step-${step.id}`}
                        data-status={step.status}
                        className="flex gap-2 text-xs text-slate-800"
                      >
                        <span className="w-12 shrink-0 font-semibold uppercase">
                          {step.status}
                        </span>
                        <span>
                          <span className="font-medium">{step.label}</span>
                          <span className="mt-0.5 block text-slate-600">{step.detail}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {testOrderCheckResult ? (
                <div className="mt-4" data-testid="hub-test-order-check-checklist">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Tagged test order ·{" "}
                    <span data-testid="hub-test-order-marker" className="font-mono text-slate-800">
                      {testOrderCheckResult.marker}
                    </span>{" "}
                    ·{" "}
                    <span
                      data-testid="hub-test-order-check-overall"
                      className={
                        testOrderCheckResult.overallPass ? "text-emerald-800" : "text-rose-800"
                      }
                    >
                      {testOrderCheckResult.overallPass ? "PASS" : "FAIL"}
                    </span>
                  </p>
                  <ul className="mt-2 space-y-1.5">
                    {testOrderCheckResult.steps.map((step: ChecklistStep) => (
                      <li
                        key={step.id}
                        data-testid={`hub-test-order-step-${step.id}`}
                        data-status={step.status}
                        className="flex gap-2 text-xs text-slate-800"
                      >
                        <span className="w-12 shrink-0 font-semibold uppercase">
                          {step.status}
                        </span>
                        <span>
                          <span className="font-medium">{step.label}</span>
                          <span className="mt-0.5 block text-slate-600">{step.detail}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </section>

            {/* ───── One-click simulated paid Woo pipeline proof (Phase P) ───── */}
            <section
              className="rounded-2xl border border-slate-200 bg-white p-5"
              data-testid="hub-pipeline-proof-card"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-700">
                    <Shield className="h-4 w-4 text-slate-700" />
                    Simulated Paid Pipeline Proof
                  </h2>
                  <p className="mt-1 max-w-2xl text-xs text-slate-700">
                    Admin/operator only. Builds a paid{" "}
                    <code className="font-mono text-[11px]">TEST-SMOKE-…</code> /{" "}
                    <code className="font-mono text-[11px]">DO NOT BUILD</code> Woo payload
                    (canary <code className="font-mono text-[11px]">FIN-*</code> + shipping) and
                    runs it through the real Hub webhook ingress. Surfaces fail-closed modes so
                    you know whether Katana / QBO / GHL writes are dry-run or live. Never flips
                    modes.
                  </p>
                </div>
              </div>

              <div
                className="mt-4 flex flex-wrap gap-1.5"
                data-testid="hub-pipeline-proof-mode-badges"
              >
                {(
                  simulatedProofResult?.modeBadges ?? [
                    {
                      id: "order_pipeline",
                      label: "ORDER_PIPELINE_MODE",
                      value: "Not checked yet",
                      liveRisk: false,
                    },
                    {
                      id: "woo_ledger",
                      label: "WOO_LEDGER_MODE",
                      value: "Not checked yet",
                      liveRisk: false,
                    },
                    {
                      id: "qbo_ledger",
                      label: "QBO_LEDGER_MODE",
                      value: "Not checked yet",
                      liveRisk: false,
                    },
                    {
                      id: "ghl_ecom",
                      label: "GHL_ECOM_SYNC_MODE",
                      value: "Not checked yet",
                      liveRisk: false,
                    },
                  ]
                ).map((badge) => (
                  <span
                    key={badge.id}
                    data-testid={`hub-pipeline-proof-mode-${badge.id}`}
                    className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                      badge.liveRisk
                        ? "border-amber-400 bg-amber-50 text-amber-950"
                        : "border-slate-300 bg-white text-slate-800"
                    }`}
                  >
                    {badge.label}={badge.value}
                  </span>
                ))}
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <ActionGuideTooltip
                  what="Posts a simulated paid TEST-SMOKE Woo order through /api/webhooks/woocommerce (HMAC + SKU/floors), then reads incoming_webhooks / saga_runs / mirrors for a single-screen proof."
                  when="After Connection + unpaid Test Order Check are green, and before a real cart smoke — especially when proving Path B without polluting live controllers."
                  expected="Pass/fail steps + mode badges + purge reference. Modes and FIN-BRV floors stay unchanged. Hub deletes never remove QBO/Katana rows."
                >
                  <button
                    type="button"
                    data-testid="hub-run-simulated-woo-proof-btn"
                    disabled={simulatedProofBusy || isPartnerLinkSession}
                    onClick={async () => {
                      setSimulatedProofBusy(true);
                      setSimulatedProofError(null);
                      const res = await runSimulatedWooOrderProofAction(embedToken);
                      setSimulatedProofBusy(false);
                      if (!res.ok) {
                        setSimulatedProofResult(null);
                        setSimulatedProofError(res.error);
                        onToast(res.error);
                        return;
                      }
                      setSimulatedProofResult(res.result);
                      onToast(
                        res.result.overallPass
                          ? `${res.result.marker} pipeline proof passed`
                          : `${res.result.marker} pipeline proof failed`,
                      );
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {simulatedProofBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : null}
                    Run Simulated Paid Pipeline Proof
                  </button>
                </ActionGuideTooltip>
              </div>

              {simulatedProofError ? (
                <p
                  className="mt-3 text-xs font-medium text-rose-800"
                  data-testid="hub-pipeline-proof-error"
                >
                  {simulatedProofError}
                </p>
              ) : null}

              {simulatedProofResult ? (
                <div className="mt-4 space-y-4" data-testid="hub-pipeline-proof-panel">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Simulated paid proof ·{" "}
                    <span
                      data-testid="hub-pipeline-proof-marker"
                      className="font-mono text-slate-800"
                    >
                      {simulatedProofResult.marker}
                    </span>{" "}
                    · woo=
                    <span
                      data-testid="hub-pipeline-proof-woo-order-id"
                      className="font-mono text-slate-800"
                    >
                      {simulatedProofResult.wooOrderId}
                    </span>{" "}
                    ·{" "}
                    <span
                      data-testid="hub-pipeline-proof-overall"
                      className={
                        simulatedProofResult.overallPass
                          ? "text-emerald-800"
                          : "text-rose-800"
                      }
                    >
                      {simulatedProofResult.overallPass ? "PASS" : "FAIL"}
                    </span>
                  </p>

                  <ul
                    className="space-y-1.5"
                    data-testid="hub-pipeline-proof-lanes"
                  >
                    {simulatedProofResult.pipelineLanes.map((lane) => (
                      <li
                        key={lane.id}
                        data-testid={`hub-pipeline-proof-lane-${lane.id}`}
                        data-status={lane.status}
                        className="flex gap-2 text-xs text-slate-800"
                      >
                        <span className="w-12 shrink-0 font-semibold uppercase">
                          {lane.status}
                        </span>
                        <span>
                          <span className="font-medium">{lane.label}</span>
                          <span className="mt-0.5 block text-slate-600">{lane.detail}</span>
                          {lane.referencedId ? (
                            <span className="mt-0.5 block font-mono text-[10px] text-slate-500">
                              id={lane.referencedId}
                            </span>
                          ) : null}
                        </span>
                      </li>
                    ))}
                  </ul>

                  <ul className="space-y-1.5" data-testid="hub-pipeline-proof-checklist">
                    {simulatedProofResult.steps.map((step: ChecklistStep) => (
                      <li
                        key={step.id}
                        data-testid={`hub-pipeline-proof-step-${step.id}`}
                        data-status={step.status}
                        className="flex gap-2 text-xs text-slate-800"
                      >
                        <span className="w-12 shrink-0 font-semibold uppercase">
                          {step.status}
                        </span>
                        <span>
                          <span className="font-medium">{step.label}</span>
                          <span className="mt-0.5 block text-slate-600">{step.detail}</span>
                        </span>
                      </li>
                    ))}
                  </ul>

                  <div
                    className="rounded-xl border border-amber-300 bg-amber-50/80 px-3 py-3"
                    data-testid="hub-pipeline-proof-purge-reference"
                    data-live-risk={
                      simulatedProofResult.purgeReference.liveModeRisk
                        ? "true"
                        : "false"
                    }
                  >
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-950">
                      Manual purge reference
                    </p>
                    <p
                      className="mt-1 text-xs leading-relaxed text-amber-950"
                      data-testid="hub-pipeline-proof-purge-warning"
                    >
                      {simulatedProofResult.purgeReference.warning}
                    </p>
                    <ul className="mt-2 space-y-1 text-xs text-amber-950">
                      {simulatedProofResult.purgeReference.externalControllers.map(
                        (ctrl) => (
                          <li key={ctrl.system}>
                            <span className="font-semibold">{ctrl.system}:</span> {ctrl.note}
                            {ctrl.id ? (
                              <span className="mt-0.5 block font-mono text-[10px]">
                                id={ctrl.id}
                              </span>
                            ) : null}
                          </li>
                        ),
                      )}
                    </ul>
                  </div>
                </div>
              ) : null}
            </section>

            {/* ───── Encrypted In-Portal WooCommerce Store Connector ───── */}
            <section
              className="rounded-2xl border border-[#CBD5E1] bg-white p-5 shadow-xs"
              data-testid="woo-connect-store-card"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-700">
                    <KeyRound className="h-4 w-4 text-slate-700" />
                    Connect WooCommerce Store
                  </h2>
                  <p className="mt-1 text-xs text-slate-700">
                    In WordPress, go to{" "}
                    <strong className="font-semibold text-slate-900">
                      WP Admin → WooCommerce → Settings → Advanced → REST API → Add key
                    </strong>
                    , set Permissions to <strong className="font-semibold text-slate-900">Read/Write</strong>, and paste the Consumer Key &amp; Secret below.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    data-testid="woo-connect-source-badge"
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                      wooConnLoading
                        ? "border-slate-300 bg-slate-50 text-slate-700"
                        : wooConnConfig?.source === "portal_saved" ||
                            (wooConnConfig?.source === "env_default" && wooProbe.state === "ok")
                          ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                          : wooConnConfig?.source === "env_default"
                            ? "border-sky-300 bg-sky-50 text-sky-900"
                            : wooConnAuthError
                              ? "border-rose-300 bg-rose-50 text-rose-900"
                              : "border-amber-300 bg-amber-50 text-amber-950"
                    }`}
                  >
                    {wooConnLoading
                      ? "Checking…"
                      : wooConnAuthError
                        ? wooConnAuthError
                        : wooConnConfig?.source === "portal_saved"
                          ? `Portal Saved · ${wooConnConfig.maskedConsumerKey ?? "ck_••••"}`
                          : wooConnConfig?.source === "env_default"
                            ? `Env Default · ${wooConnConfig.maskedConsumerKey ?? "ck_••••"}`
                            : wooProbe.state === "ok"
                              ? "Connected"
                              : "Not Connected Yet"}
                  </span>
                  <span
                    data-testid="woo-live-badge"
                    data-woo-probe={wooProbe.state}
                    className={`rounded-full px-3 py-1 text-xs font-semibold ${
                      wooProbe.state === "ok"
                        ? "bg-emerald-50 border border-emerald-300 text-emerald-900"
                        : wooProbe.state === "probing"
                          ? "bg-amber-50 border border-amber-300 text-amber-950"
                          : "bg-rose-50 border border-rose-300 text-rose-900 "
                    }`}
                  >
                    {wooProbe.state === "ok"
                      ? `Connected · ${wooProbe.host}`
                      : wooProbe.state === "probing"
                        ? "Checking Woo…"
                        : `Action Required — ${
                            wooProbe.httpStatus ? `HTTP ${wooProbe.httpStatus} · ` : ""
                          }${wooProbe.reason}`}
                  </span>
                </div>
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-3">
                <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-700">
                  WooCommerce Store URL
                  <input
                    type="url"
                    value={wooUrlInput}
                    onChange={(e) => setWooUrlInput(e.target.value)}
                    disabled={isPartnerLinkSession}
                    readOnly={isPartnerLinkSession}
                    placeholder="https://ccpatio.com"
                    data-testid="woo-connect-url"
                    className={`mt-1 block w-full rounded-lg px-2.5 py-2 font-mono text-xs ${FINISH_INPUT} ${
                      isPartnerLinkSession ? "cursor-not-allowed bg-slate-100 text-slate-600" : ""
                    }`}
                  />
                </label>
                <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-700">
                  REST Consumer Key (ck_...)
                  <input
                    type="text"
                    value={wooKeyInput}
                    onChange={(e) => setWooKeyInput(e.target.value)}
                    disabled={isPartnerLinkSession}
                    readOnly={isPartnerLinkSession}
                    placeholder={
                      wooConnConfig?.source !== "unconfigured" &&
                      wooConnConfig?.maskedConsumerKey
                        ? wooConnConfig.maskedConsumerKey
                        : "ck_..."
                    }
                    data-testid="woo-connect-key"
                    autoComplete="off"
                    className={`mt-1 block w-full rounded-lg px-2.5 py-2 font-mono text-xs ${FINISH_INPUT} ${
                      isPartnerLinkSession ? "cursor-not-allowed bg-slate-100 text-slate-600" : ""
                    }`}
                  />
                </label>
                <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-700">
                  REST Consumer Secret (cs_...)
                  <input
                    type="password"
                    value={wooSecretInput}
                    onChange={(e) => setWooSecretInput(e.target.value)}
                    disabled={isPartnerLinkSession}
                    readOnly={isPartnerLinkSession}
                    placeholder={
                      wooConnConfig?.source !== "unconfigured" &&
                      wooConnConfig?.hasSecret
                        ? "cs_••••••••••••"
                        : "cs_..."
                    }
                    data-testid="woo-connect-secret"
                    autoComplete="new-password"
                    className={`mt-1 block w-full rounded-lg px-2.5 py-2 font-mono text-xs ${FINISH_INPUT} ${
                      isPartnerLinkSession ? "cursor-not-allowed bg-slate-100 text-slate-600" : ""
                    }`}
                  />
                </label>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <ActionGuideTooltip
                  what="Encrypts your WooCommerce Store URL, Consumer Key, and Consumer Secret with AES-256-GCM and immediately tests the live REST API."
                  when="First-time store connection or whenever you rotate WooCommerce REST API keys in WordPress."
                  expected="Saves encrypted credentials in Hub, masks the key preview, and updates the live status pill to Connected."
                >
                  <button
                    type="button"
                    data-testid="woo-connect-save-btn"
                    disabled={wooConnectSaving || isPartnerLinkSession}
                    onClick={async () => {
                      if (isPartnerLinkSession) return;
                      setWooConnectSaving(true);
                      setWooConnectNotice(null);
                      const res = await saveWooConnectionConfigAction({
                        baseUrl: wooUrlInput,
                        consumerKey: wooKeyInput,
                        consumerSecret: wooSecretInput,
                        embedToken,
                      });
                      setWooConnectSaving(false);
                      if (!res.ok) {
                        setWooConnectNotice(res.error);
                        onToast(res.error);
                        return;
                      }
                      setWooConnConfig(res.config);
                      setWooKeyInput("");
                      setWooSecretInput("");
                      // Supersede any in-flight probe so it cannot overwrite this fresh result.
                      wooProbeRequestRef.current += 1;
                      wooProbeInFlightRef.current = false;
                      if (res.probe.ok) {
                        setWooProbe({ state: "ok", host: res.probe.host });
                        const okMsg = `Connected to ${res.probe.host} (encrypted keys saved)`;
                        setWooConnectNotice(okMsg);
                        onToast(okMsg);
                      } else {
                        setWooProbe({
                          state: "failed",
                          reason: res.probe.reason,
                          httpStatus: res.probe.httpStatus,
                        });
                        setWooConnectNotice(res.probe.reason);
                        onToast(res.probe.reason);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {wooConnectSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                    Save &amp; Connect WooCommerce
                  </button>
                </ActionGuideTooltip>
                {isPartnerLinkSession ? (
                  <span className="text-[12px] text-slate-500">
                    Admin-only: Store connection &amp; Production switching are managed by CC Patio Admins.
                  </span>
                ) : null}
                {wooConnectNotice ? (
                  <span
                    className="text-xs font-medium text-slate-700"
                    data-testid="woo-connect-notice"
                  >
                    {wooConnectNotice}
                  </span>
                ) : null}
              </div>
            </section>

            <div className="mb-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="open-woo-harvest-diff-modal"
                onClick={() => setHarvestDiffOpen(true)}
                className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-950"
              >
                Pull Copy, Photos &amp; 3D from WooCommerce…
              </button>
            </div>
            <WooHarvestDiffModal
              open={harvestDiffOpen}
              onClose={() => setHarvestDiffOpen(false)}
              embedToken={embedToken}
              onToast={onToast}
              onApplied={(updated) => {
                // Phase 5.1: show the freshly filled Hub fields immediately.
                if (updated > 0) onRetryListings?.();
              }}
            />
            {!isPartnerLinkSession ? (
              <div
                className="mb-4 rounded-xl border border-slate-200 bg-white p-4"
                data-testid="solana-beach-pickup-policy-card"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Showroom Pickup Policy
                    </p>
                    <h3 className="mt-1 text-sm font-semibold text-slate-900">
                      Solana Beach Showroom Pickup (312 S. Cedros Ave)
                    </h3>
                    <p className="mt-1 max-w-xl text-xs text-slate-600">
                      Default off. When disabled, checkout quotes FedEx LTL + Scottsdale
                      pickup only. Solana Beach orders always stay off Arizona QBO books.
                    </p>
                  </div>
                  <ActionGuideTooltip
                    what="Toggles whether WooCommerce checkout may offer $0 Solana Beach showroom pickup."
                    when="Only when Solana Beach is actively taking e-commerce pickup orders."
                    expected="Persists allowSolanaBeachPickup and immediately changes /api/shipping/quote rates."
                  >
                    <button
                      type="button"
                      data-testid="solana-beach-pickup-toggle"
                      disabled={shippingPickupSaving}
                      onClick={async () => {
                        const next = !(shippingPickupPolicy?.allowSolanaBeachPickup ?? false);
                        setShippingPickupSaving(true);
                        const res = await saveShippingPickupPolicyAction({
                          allowSolanaBeachPickup: next,
                          embedToken,
                        });
                        setShippingPickupSaving(false);
                        if (!res.ok) {
                          onToast(res.error);
                          return;
                        }
                        setShippingPickupPolicy(res.policy);
                        onToast(
                          res.policy.allowSolanaBeachPickup
                            ? "Solana Beach Pickup: Enabled"
                            : "Solana Beach Pickup: Disabled",
                        );
                      }}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold disabled:opacity-50 ${
                        shippingPickupPolicy?.allowSolanaBeachPickup
                          ? "border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
                          : "border-slate-300 bg-slate-50 text-slate-800 hover:bg-slate-100"
                      }`}
                    >
                      {shippingPickupPolicy?.allowSolanaBeachPickup
                        ? "Solana Pickup: On"
                        : "Solana Pickup: Off"}
                    </button>
                  </ActionGuideTooltip>
                </div>
              </div>
            ) : null}
            <ShippingTaxjarConsole
              testIdPrefix="portal-shipping-taxjar"
              partnerToken={partnerToken}
              embedToken={embedToken}
              allowHarvest3d={!isPartnerLinkSession}
              pluginHref={
                partnerToken
                  ? `/api/partner/primeview-handoff/shipping-plugin?token=${encodeURIComponent(partnerToken)}`
                  : embedToken
                    ? `/api/partner/primeview-handoff/shipping-plugin?embedToken=${encodeURIComponent(embedToken)}`
                    : "/api/partner/primeview-handoff/shipping-plugin"
              }
              skus={quoteTesterSkus}
            />

            <section className="rounded-2xl border border-[#CBD5E1] bg-white p-5 shadow-xs">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-700">
                1-click artifacts
              </h2>
              <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
                <ActionGuideTooltip
                  what="Downloads the live WooCommerce CSV of all certified aluminum products, variations, pricing, and dimensions."
                  when="If you want to inspect or import the certified product catalog via WooCommerce's CSV importer."
                  expected="Downloads primeview-certified CSV directly from Hub Catalog."
                >
                  <a
                    href={downloadUrls?.csv ?? "#"}
                    data-testid="download-woo-csv"
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-3 text-sm font-semibold text-white hover:bg-slate-800"
                  >
                    <Download className="h-4 w-4" />
                    Download Live WooCommerce CSV
                  </a>
                </ActionGuideTooltip>
                <ActionGuideTooltip
                  what="Downloads the full Certified Aluminum Products payload as structured Woo REST JSON."
                  when="When PrimeView developers want exact JSON payloads for custom Woo/ACF tooling."
                  expected="Downloads primeview-certified-107-products.json."
                >
                  <a
                    href={downloadUrls?.productsJson ?? "#"}
                    data-testid="download-products-json"
                    className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <Download className="h-4 w-4" />
                    Certified Products (.json)
                  </a>
                </ActionGuideTooltip>
                <ActionGuideTooltip
                  what="Downloads the Technical Handoff Spec (.md) detailing SKUs, APF finish groups, shipping, and TaxJar rules."
                  when="When sharing architecture & integration documentation with PrimeView engineering."
                  expected="Downloads PRIMEVIEW_CERTIFIED_HANDOFF_SPEC.md."
                >
                  <a
                    href={downloadUrls?.spec ?? "#"}
                    data-testid="download-handoff-spec"
                    className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <Download className="h-4 w-4" />
                    Download Live Technical Handoff Spec (.md)
                  </a>
                </ActionGuideTooltip>
                <ActionGuideTooltip
                  what="Downloads the 32 Certified Finishes manifest (.json) with repeat scales, hex codes, and 2048px texture URLs."
                  when="When configuring 3D material textures or finish selectors in WooCommerce."
                  expected="Downloads primeview-certified-32-finishes.json."
                >
                  <a
                    href={downloadUrls?.swatches ?? "#"}
                    data-testid="download-finishes-json"
                    className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <Download className="h-4 w-4" />
                    Download {ECOMMERCE_32_FINISH_COUNT} Active Finishes Manifest (.json)
                  </a>
                </ActionGuideTooltip>
                <ActionGuideTooltip
                  what="Downloads the 32 Certified Finishes spreadsheet (.csv) with repeat measurements and swatch URLs."
                  when="When reviewing finishes in Excel / Google Sheets or importing tabular finish metadata."
                  expected="Downloads primeview-certified-32-finishes.csv."
                >
                  <a
                    href={downloadUrls?.finishesCsv ?? "#"}
                    data-testid="download-finishes-csv"
                    className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <Download className="h-4 w-4" />
                    32 Finishes (.csv)
                  </a>
                </ActionGuideTooltip>
              </div>
            </section>

            <section className="rounded-2xl border border-[#CBD5E1] bg-white p-5 shadow-xs">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-700">
                WooCommerce Store Sync
              </h2>
              <p className="mt-1 font-mono text-sm text-amber-950">
                {wooConnConfig?.host || (wooProbe.state === "ok" ? wooProbe.host : "Store not connected")}
              </p>
              <p
                className="mt-2 text-[11px] text-slate-700"
                data-testid="staging-guardrail-note"
              >
                {stagingGuardrail.label}
              </p>
              <p
                className="mt-1 text-[11px] font-semibold text-amber-950"
                data-testid="certified-gate-note"
              >
                Certified-only gate: only Certified finishes and Mia-approved products are pushed to
                WooCommerce. Items still in Intake never sync. If the store blocks inbound Hub calls, run{" "}
                <span className="underline">WP Admin → WooCommerce → CC Patio Hub Sync → Pull &amp; Sync</span>{" "}
                {`(ccpatio-hub-shipping.zip v${HUB_SHIPPING_PLUGIN_VERSION}).`}
              </p>
              <div className="relative mt-3 max-w-md">
                <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                  Dry-run product SKU
                  <input
                    value={syncSkuQuery || syncSku}
                    onChange={(e) => {
                      setSyncSkuQuery(e.target.value);
                      setSyncSku("");
                      setSyncSkuOpen(true);
                    }}
                    onFocus={() => setSyncSkuOpen(true)}
                    placeholder="Search by title or SKU…"
                    data-testid="sync-sku-combobox"
                    role="combobox"
                    aria-expanded={syncSkuOpen}
                    aria-controls="sync-sku-combobox-list"
                    className={`mt-0.5 block w-full rounded px-2 py-1.5 font-mono text-xs ${FINISH_INPUT}`}
                  />
                </label>
                {syncSkuOpen ? (
                  <ul
                    id="sync-sku-combobox-list"
                    role="listbox"
                    data-testid="sync-sku-combobox-list"
                    className="absolute z-30 mt-1 max-h-56 w-full overflow-auto rounded-lg border border-slate-200 bg-white py-1 text-slate-900 shadow-lg"
                  >
                    {syncSkuOptions.length === 0 ? (
                      <li className="px-3 py-2 text-[11px] text-slate-700">No matching products.</li>
                    ) : (
                      syncSkuOptions.map((o) => (
                        <li key={o.sku} role="option" aria-selected={syncSku === o.sku}>
                          <button
                            type="button"
                            className="flex w-full flex-col px-3 py-1.5 text-left hover:bg-amber-100"
                            onClick={() => {
                              setSyncSku(o.sku);
                              setSyncSkuQuery("");
                              setSyncSkuOpen(false);
                            }}
                          >
                            <span className="font-mono text-[11px] text-slate-700">{o.sku}</span>
                            <span className="text-[10px] text-slate-700">{o.label}</span>
                          </button>
                        </li>
                      ))
                    )}
                  </ul>
                ) : null}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {wooProbe.state === "failed" && !wooConfigured && wooBadgeLabel ? (
                  <span className="text-[10px] text-slate-700">{wooBadgeLabel}</span>
                ) : null}
                <ActionGuideTooltip
                  what="Performs a live read-only GET call to your WooCommerce REST API to confirm authentication and JSON health."
                  when="After updating REST keys, installing plugins, or troubleshooting a failed sync."
                  expected="Updates the status badge to Connected (200) or reports the exact HTTP 401/403/500 diagnosis."
                >
                  <button
                    type="button"
                    data-testid="test-woo-connection"
                    onClick={async () => {
                      const result = await runWooProbe();
                      onToast(result.ok ? `Connected to ${result.host}` : result.reason);
                    }}
                    className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700"
                  >
                    Test Woo Connection
                  </button>
                </ActionGuideTooltip>
                <ActionGuideTooltip
                  what="Generates a clean, secret-redacted diagnostic report (CCP-DIAG-WOO) with live HTTP status and troubleshooting steps."
                  when="If WordPress returns HTTP 401, 403, or 500 and you need to send exact evidence to engineering."
                  expected="Copies the full formatted diagnostic report to your clipboard."
                >
                  <button
                    type="button"
                    data-testid="copy-woo-diagnostic-primeview"
                    onClick={async () => {
                      const res = await buildWooDiagnosticReportAction(embedToken);
                      if (!res.ok) {
                        onToast(res.error);
                        return;
                      }
                      try {
                        await navigator.clipboard.writeText(res.report);
                        onToast("Woo diagnostic copied for PrimeView");
                      } catch {
                        onToast("Could not copy diagnostic — clipboard blocked");
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    Copy Diagnostic Report for PrimeView
                  </button>
                </ActionGuideTooltip>
                <ActionGuideTooltip
                  what="Builds and displays the exact JSON payload Hub would send to WooCommerce for the selected SKU without writing anything."
                  when="When inspecting attributes, prices, or 3D meta fields for a specific product before pushing."
                  expected="Renders the full read-only Woo REST JSON payload preview below."
                >
                  <button
                    type="button"
                    data-testid="dry-run-payload"
                    onClick={async () => {
                      const sample = syncSku || listings[0]?.globalSku;
                      if (!sample) {
                        onToast("No Phase 1 rows loaded yet.");
                        return;
                      }
                      const preview = await dryRunWooPushForSku(sample, embedToken);
                      if (!preview.ok) {
                        onToast(preview.error);
                        return;
                      }
                      setDryRunJson(JSON.stringify(preview.preview, null, 2));
                    }}
                    className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700"
                  >
                    Dry Run Payload Preview
                  </button>
                </ActionGuideTooltip>
              </div>
              {stagingNote ? (
                <p className="mt-2 text-xs text-emerald-900" data-testid="staging-push-result">
                  {stagingNote}
                </p>
              ) : null}
              {dryRunJson ? (
                <pre className="mt-3 max-h-64 overflow-auto rounded-xl bg-slate-50 p-3 text-[11px] text-slate-700 ring-1 ring-slate-200">
                  {dryRunJson}
                </pre>
              ) : null}
              <div className="mt-4">
                <label className="text-[11px] font-semibold uppercase tracking-wide text-slate-700">
                  Production webhook URL
                </label>
                <div className="mt-1 flex gap-2">
                  <input
                    readOnly
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    data-testid="webhook-url-box"
                    className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-700"
                  />
                  <ActionGuideTooltip
                    what="Copies Hub's production WooCommerce order webhook endpoint URL."
                    when="When configuring or verifying WooCommerce order webhooks manually in WordPress."
                    expected="Copies https://hub.ccpatio.com/api/webhooks/woocommerce to your clipboard."
                  >
                    <button
                      type="button"
                      onClick={async () => {
                        await navigator.clipboard.writeText(webhookUrl);
                        onToast("Webhook URL copied");
                      }}
                      className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      Copy
                    </button>
                  </ActionGuideTooltip>
                </div>
              </div>
            </section>

            {/* Product media upload removed — use Tab 1 Intake & Media Studio */}
          </div>
        ) : null}
      </div>
      <ArchiveImpactModal
        open={archiveTarget !== null}
        target={archiveTarget}
        onCancel={() => setArchiveTarget(null)}
        onConfirm={() => {
          if (!archiveTarget) return;
          if (archiveTarget.kind === "finish") {
            stageArchiveFinish(archiveTarget.sku, archiveTarget.displayName);
          } else if (archiveTarget.kind === "product" && archiveTarget.listingId) {
            stageArchiveProduct(
              archiveTarget.listingId,
              archiveTarget.sku,
              archiveTarget.productName,
            );
          }
          setArchiveTarget(null);
        }}
      />
      <PendingCommitBar
        changes={stagedChanges}
        committing={committing}
        onCommit={() => void commitStagedChanges()}
        onDiscard={() => setStagedChanges([])}
      />
      <NewStorefrontProductModal
        open={mintOpen}
        onClose={() => setMintOpen(false)}
        onToast={onToast}
        onCreated={() => {
          onListingsChange([...listings]);
          goWorkspaceTab("catalog", "products");
          setTab3View("all" as "all" | "certified" | "needs_attention" | "families" | "mia_resolution");
        }}
      />
      <AddFamilyVariantModal
        open={addVariantFamily !== null}
        family={addVariantFamily}
        listings={listings}
        onClose={() => {
          setAddVariantFamily(null);
          setFamilyActionBanner((prev) =>
            prev?.text.startsWith("Opening Add Size")
              ? { tone: "ok", text: "Add Size / Arm / Left-Right closed." }
              : prev,
          );
        }}
        onToast={onToast}
        onCreated={() => {
          // Refresh the family card in place: reload listings, stay on Website Families.
          onRetryListings?.();
          goWorkspaceTab("catalog", "products");
          setTab3View("families");
          setFamilyActionBanner({
            tone: "ok",
            text: "Size / Arm / Left-Right created — family refreshed.",
          });
          setAddVariantFamily(null);
        }}
      />
      {sectionalBuilderOpen ? (
        <SectionalBundleBuilderModal
          open={sectionalBuilderOpen}
          onClose={() => {
            setSectionalBuilderOpen(false);
            setSectionalBuilderTargetSku(null);
          }}
          listings={listings}
          initialTargetSku={sectionalBuilderTargetSku}
          embedToken={embedToken}
          onToast={onToast}
          onSaved={({ targetSku, config, effectiveMsrp }) => {
            onListingsChange(
              listings.map((item) =>
                item.globalSku.toUpperCase() === targetSku.toUpperCase()
                  ? {
                      ...item,
                      sectionalBundle: config,
                      ...(effectiveMsrp != null
                        ? {
                            aluminumMsrpValue: effectiveMsrp,
                            aluminumMsrp: `$${effectiveMsrp.toFixed(2)}`,
                          }
                        : {}),
                    }
                  : item,
              ),
            );
            onRetryListings?.();
          }}
        />
      ) : null}
      <FreightDimsCensusPanel
        open={censusPanelOpen}
        onClose={() => setCensusPanelOpen(false)}
        storefrontMissingSkus={censusMissingSkus}
        rawSnapshotMissingCount={censusRawMissingCount}
        onOpenSku={(sku) => {
          const hit = listings.find(
            (l) => l.globalSku === sku || l.wooSku === sku,
          );
          if (hit) {
            setCensusPanelOpen(false);
            onOpenProductEdit(hit, "freight");
          }
        }}
      />
      <LeadTimeStudioModal
        open={leadTimeStudioOpen}
        onClose={() => setLeadTimeStudioOpen(false)}
        embedToken={embedToken}
        onToast={onToast}
        catalog={leadTimeCatalog}
      />
      <HubInteractiveTourModal
        open={tourOpen}
        onClose={() => setTourOpen(false)}
        stats={tourStats}
        onTakeMeThere={(destination: TourDestination) => {
          switch (destination) {
            case "explorer":
              goWorkspaceTab("catalog", "products");
              break;
            case "photo-studio":
              goWorkspaceTab("studio3d", "intake");
              break;
            case "storefront-preview":
              goWorkspaceTab("catalog", "layout_preview");
              break;
            case "lead-time-studio":
              setLeadTimeStudioOpen(true);
              break;
            case "mia-certification":
              goWorkspaceTab("catalog", "products");
              setExplorerLens("ready_to_certify");
              break;
            case "search-feeds":
              goWorkspaceTab("sync", "sync");
              break;
            case "phone-app":
              // Partners are always refused on /m (403), so do not send them there.
              if (isPartnerLinkSession) {
                onToast("The phone app is for CC Patio staff only.");
                break;
              }
              if (typeof window !== "undefined") window.open("/m", "_blank", "noopener");
              break;
          }
        }}
      />
      {!isPartnerLinkSession ? (
        <ActivityUndoDrawer
          open={activityDrawerOpen}
          onClose={() => setActivityDrawerOpen(false)}
          onToast={onToast}
        />
      ) : null}
      {lightboxAsset ? (
        <FullResImageLightbox
          open
          onClose={() => setLightboxAsset(null)}
          sku={lightboxAsset.sku}
          displayName={lightboxAsset.displayName}
          category={lightboxAsset.finishCategory}
          apfGroup={apfTargetGroupForFamily(ecommerceFinishBySku(lightboxAsset.sku)?.family ?? "sunbrella")}
          sourceProvenance={
            lightboxAsset.sourceType === "studio_photo"
              ? `Studio Photo · ${
                  lightboxAsset.sourceFilename && !/\bunknown\b/i.test(lightboxAsset.sourceFilename)
                    ? lightboxAsset.sourceFilename
                    : `${lightboxAsset.sku}.jpg`
                }`
              : lightboxAsset.sourceType === "synthetic_fallback"
                ? "Synthetic Fallback"
                : `Studio Photo · ${lightboxAsset.sku}.jpg`
          }
          repeatScale={formatFinishRepeatScaleLabel({
            sku: lightboxAsset.sku,
            textureScale: lightboxAsset.sampleWidthIn,
            patternRepeatWIn: lightboxAsset.patternRepeatWIn,
            patternRepeatHIn: lightboxAsset.patternRepeatHIn,
            sampleWidthIn: lightboxAsset.sampleWidthIn,
            sampleHeightIn: lightboxAsset.sampleHeightIn,
          })}
          sha256={lightboxAsset.textureSha256 ?? null}
          thumbUrl={lightboxAsset.swatchThumbUrl}
          fullResUrl={lightboxAsset.texture2kUrl}
          hasPrev={assets.findIndex((a) => a.sku === lightboxAsset.sku) > 0}
          hasNext={
            assets.findIndex((a) => a.sku === lightboxAsset.sku) >= 0 &&
            assets.findIndex((a) => a.sku === lightboxAsset.sku) < assets.length - 1
          }
          onPrev={() => {
            const i = assets.findIndex((a) => a.sku === lightboxAsset.sku);
            if (i > 0) setLightboxAsset(assets[i - 1]!);
          }}
          onNext={() => {
            const i = assets.findIndex((a) => a.sku === lightboxAsset.sku);
            if (i >= 0 && i < assets.length - 1) setLightboxAsset(assets[i + 1]!);
          }}
          onReplace={(slot) => {
            const resolvedSlot: StagedMediaReplaceSlot =
              slot === "poster" ? "texture_2k" : slot;
            const source =
              lightboxAsset.texture2kUrl || lightboxAsset.swatchThumbUrl;
            setStagedReplace({
              sku: lightboxAsset.sku,
              slot: resolvedSlot === "thumb" ? "thumb" : "texture_2k",
              kind: "finish_swatch",
              currentUrl:
                resolvedSlot === "thumb"
                  ? lightboxAsset.swatchThumbUrl
                  : lightboxAsset.texture2kUrl,
              currentThumbUrl: lightboxAsset.swatchThumbUrl,
              sourceUrl: source,
              // Operator chooses disk vs Load existing — do not auto-fetch (CORS / race).
              preferLoadExisting: false,
              displayName: lightboxAsset.displayName,
              finishCategory: lightboxAsset.finishCategory,
              filename: lightboxAsset.sourceFilename,
              sha256: lightboxAsset.textureSha256,
              initialFile: null,
            });
          }}
        />
      ) : null}
      {productLightbox ? (
        <FullResImageLightbox
          open
          onClose={() => setProductLightbox(null)}
          sku={productLightbox.sku}
          displayName={productLightbox.title}
          category="Product Photo"
          apfGroup={productLightbox.collection}
          sourceProvenance={`Product Gallery · ${productLightbox.sku}`}
          repeatScale="Product Photo"
          sha256={null}
          thumbUrl={productLightbox.imageUrl}
          fullResUrl={productLightbox.imageUrl}
          isProductPhoto
          onReplace={() => {
            setStagedReplace({
              sku: productLightbox.sku,
              slot: "poster",
              kind: "product_3d",
              currentUrl: productLightbox.imageUrl,
              currentThumbUrl: productLightbox.imageUrl,
              sourceUrl: productLightbox.imageUrl,
              preferLoadExisting: Boolean(productLightbox.imageUrl),
              displayName: productLightbox.title,
              initialFile: null,
              wooSku: productLightbox.sku,
            });
          }}
        />
      ) : null}
      {stagedReplace ? (
        <StagedMediaReplacePanel
          open
          sku={stagedReplace.sku}
          slot={stagedReplace.slot}
          kind={stagedReplace.kind}
          currentUrl={stagedReplace.currentUrl}
          currentThumbUrl={stagedReplace.currentThumbUrl}
          sourceUrl={stagedReplace.sourceUrl}
          preferLoadExisting={stagedReplace.preferLoadExisting}
          finishCategory={stagedReplace.finishCategory}
          currentMeta={{
            displayName: stagedReplace.displayName,
            filename: stagedReplace.filename,
            sha256: stagedReplace.sha256,
          }}
          embedToken={embedToken}
          initialFile={stagedReplace.initialFile}
          wooSku={stagedReplace.wooSku}
          onClose={() => setStagedReplace(null)}
          onSuccess={(result) => {
            void loadAssets();
            if (stagedReplace.kind === "product_3d" && stagedReplace.slot === "poster") {
              const skuKey = stagedReplace.sku.trim().toUpperCase();
              onListingsChange(
                listings.map((l) => {
                  const rowSku = (l.wooSku || l.globalSku || "").trim().toUpperCase();
                  const global = (l.globalSku || "").trim().toUpperCase();
                  if (rowSku !== skuKey && global !== skuKey) return l;
                  return {
                    ...l,
                    imageUrl: result.publicUrl,
                    model3dPosterUrl: result.publicUrl,
                  };
                }),
              );
              onRetryListings?.();
            }
            onToast(
              `Replaced ${stagedReplace.slot} for ${stagedReplace.sku} (Hub + studio; Woo cache-bust ready)`,
            );
            setStagedReplace(null);
            setLightboxAsset(null);
            setProductLightbox(null);
          }}
        />
      ) : null}
      {photoPickerSku ? (
        <LineItemPhotoPicker
          open
          globalSku={photoPickerSku}
          wooSku={
            listings.find((l) => l.globalSku === photoPickerSku)?.wooSku ?? photoPickerSku
          }
          currentImageUrl={
            (() => {
              const row = listings.find((l) => l.globalSku === photoPickerSku);
              return (
                row?.imageUrl ||
                row?.galleryImageUrls?.[0] ||
                row?.model3dPosterUrl ||
                null
              );
            })()
          }
          onClose={() => setPhotoPickerSku(null)}
          onToast={onToast}
          onUploadNew={(file) => {
            const row = listings.find((l) => l.globalSku === photoPickerSku);
            const current =
              row?.imageUrl ||
              row?.galleryImageUrls?.[0] ||
              row?.model3dPosterUrl ||
              null;
            setStagedReplace({
              sku: photoPickerSku,
              slot: "poster",
              kind: "product_3d",
              currentUrl: current,
              currentThumbUrl: current,
              sourceUrl: current,
              preferLoadExisting: false,
              displayName: row?.storefrontDisplayTitle || row?.productName || photoPickerSku,
              initialFile: file ?? null,
              wooSku: row?.wooSku || photoPickerSku,
            });
            setPhotoPickerSku(null);
          }}
          onTuneCrop={(sourceUrl) => {
            const row = listings.find((l) => l.globalSku === photoPickerSku);
            const current =
              sourceUrl ||
              row?.imageUrl ||
              row?.galleryImageUrls?.[0] ||
              row?.model3dPosterUrl ||
              null;
            setStagedReplace({
              sku: photoPickerSku,
              slot: "poster",
              kind: "product_3d",
              currentUrl: current,
              currentThumbUrl: current,
              sourceUrl: current,
              preferLoadExisting: Boolean(current),
              displayName: row?.storefrontDisplayTitle || row?.productName || photoPickerSku,
              initialFile: null,
              wooSku: row?.wooSku || photoPickerSku,
            });
            setPhotoPickerSku(null);
          }}
          onPrimaryChanged={(nextUrl) => {
            const skuKey = photoPickerSku.trim().toUpperCase();
            onListingsChange(
              listings.map((l) => {
                const rowSku = (l.wooSku || l.globalSku || "").trim().toUpperCase();
                const global = (l.globalSku || "").trim().toUpperCase();
                if (rowSku !== skuKey && global !== skuKey) return l;
                return {
                  ...l,
                  imageUrl: nextUrl,
                  model3dPosterUrl: nextUrl,
                };
              }),
            );
            onRetryListings?.();
          }}
        />
      ) : null}

      <PreflightSummaryModal
        open={Boolean(pushPreflight && pushPreflightSummary)}
        summary={pushPreflightSummary}
        selectedDestination={pushDestination}
        onDestinationChange={setPushDestination}
        typedConfirmation={pushTypedConfirmation}
        onTypedConfirmationChange={setPushTypedConfirmation}
        requireTargetLock
        partnerStagingOnly={isPartnerLinkSession}
        confirmLabel="Confirm Push"
        busy={stagingBusy !== null || syncingFamilyKey !== null}
        onCancel={() => {
          setPushPreflight(null);
          setPushPreflightSummary(null);
        }}
        onConfirm={() => {
          void (async () => {
            if (!pushPreflight) return;
            const destination = pushDestination;
            const typed = pushTypedConfirmation;
            const intent = pushPreflight;
            setPushPreflight(null);
            setPushPreflightSummary(null);

            if (intent.kind === "family_sku" && intent.family && intent.sku) {
              setSyncingFamilyKey(intent.family.familyKey);
              setFamilyActionBanner({
                tone: "ok",
                text: `Syncing ${intent.family.familyTitle} to WooCommerce…`,
              });
              try {
                const res = await runPortalStagingPush({
                  kind: "certified_catalog",
                  mode: "sku",
                  sku: intent.sku,
                  confirmLiveCatalogPush: true,
                  confirmPreflight: true,
                  selectedDestination: destination,
                  typedEnvironmentConfirmation: typed,
                  overwrite_legacy_media: true,
                  embedToken,
                });
                const msg = res.ok
                  ? `Family sync ${res.simulated ? "simulated" : "queued"} · ${intent.family.familyTitle}`
                  : sanitizeSyncPortalError(res.error);
                setFamilyActionBanner({
                  tone: res.ok ? "ok" : "error",
                  text: msg,
                });
                onToast(msg);
              } catch (err) {
                const msg = sanitizeSyncPortalError(err);
                setFamilyActionBanner({ tone: "error", text: msg });
                onToast(msg);
              } finally {
                setSyncingFamilyKey(null);
              }
              return;
            }

            if (intent.kind === "swatches_scales") {
              setStagingBusy("swatches_scales");
              let cursor: number | null = 0;
              let lastOk: Awaited<ReturnType<typeof runPortalStagingPush>> | null =
                null;
              let wrote = 0;
              while (cursor != null) {
                const res = await runPortalStagingPush({
                  kind: "swatches_scales",
                  mode: "finishes",
                  confirmLiveCatalogPush: true,
                  confirmPreflight: true,
                  selectedDestination: destination,
                  typedEnvironmentConfirmation: typed,
                  overwrite_legacy_media: true,
                  embedToken,
                  cursor,
                  limit: 15,
                });
                lastOk = res;
                if (!res.ok) {
                  setStagingBusy(null);
                  onToast(sanitizeSyncPortalError(res.error));
                  return;
                }
                wrote += res.summary.updatedWooProductIds ?? 0;
                if (res.summary.finishesMessage) {
                  setStagingNote(res.summary.finishesMessage);
                }
                cursor =
                  typeof res.summary.nextCursor === "number"
                    ? res.summary.nextCursor
                    : null;
              }
              setStagingBusy(null);
              const msg =
                lastOk?.ok && lastOk.summary.finishesMessage
                  ? lastOk.summary.finishesMessage
                  : lastOk?.ok && lastOk.simulated
                    ? `Simulation OK · ${lastOk.guardrail} · finishes ${lastOk.readiness.finishes}/32`
                    : `Live swatch push · ${wrote} FIN-* products · finishes ${lastOk?.ok ? lastOk.readiness.finishes : "?"}/32`;
              setStagingNote(msg);
              setDryRunJson(
                JSON.stringify(
                  lastOk?.ok ? (lastOk.preview ?? lastOk) : lastOk,
                  null,
                  2,
                ),
              );
              onToast(msg);
              return;
            }

            setStagingBusy("certified_catalog");
            const PULL_SYNC_HINT =
              `Full-catalog syncs: WP Admin → WooCommerce → CC Patio Hub Sync → Pull & Sync (v${HUB_SHIPPING_PLUGIN_VERSION}).`;
            const CHUNK_TIMEOUT_MS = 90_000;
            type StagingPushJson = {
              ok?: boolean;
              error?: string;
              simulated?: boolean;
              guardrail?: string;
              summary?: {
                nextCursor?: number | null;
                totalFamilies?: number;
                completedFamilies?: number;
                mutationMode?: string;
                updatedWooProductIds?: number;
              };
              preview?: unknown;
            };
            let cursor: number | null = 0;
            let lastOk: StagingPushJson | null = null;
            let totalFamilies = 0;
            let wrote = 0;
            try {
              while (cursor != null) {
                const ac = new AbortController();
                const timer = setTimeout(() => ac.abort(), CHUNK_TIMEOUT_MS);
                let res: Response;
                let json: StagingPushJson;
                try {
                  res = await fetch("/api/ecommerce/portal-staging-push", {
                    method: "POST",
                    headers: {
                      "Content-Type": "application/json",
                      ...(embedToken
                        ? { "X-CCPatio-Embed-Token": embedToken }
                        : {}),
                    },
                    signal: ac.signal,
                    body: JSON.stringify({
                      kind: "certified_catalog",
                      mode: "catalog",
                      phaseScope: launchPhaseScope,
                      confirmLiveCatalogPush: true,
                      confirmPreflight: true,
                      selectedDestination: destination,
                      typedEnvironmentConfirmation: typed,
                      overwrite_legacy_media: true,
                      preserveWpImages: false,
                      cursor,
                      limit: 8,
                    }),
                  });
                  const raw = await res.text();
                  try {
                    json = JSON.parse(raw) as StagingPushJson;
                  } catch {
                    const hint =
                      res.status === 504
                        ? `Gateway timeout (504). ${PULL_SYNC_HINT}`
                        : `Non-JSON response (HTTP ${res.status}). ${PULL_SYNC_HINT}`;
                    setStagingBusy(null);
                    setStagingNote(hint);
                    onToast(hint);
                    return;
                  }
                } catch (err) {
                  const aborted =
                    (err instanceof DOMException && err.name === "AbortError") ||
                    (err instanceof Error && err.name === "AbortError");
                  const hint = aborted
                    ? `Push timed out after ${CHUNK_TIMEOUT_MS / 1000}s. ${PULL_SYNC_HINT}`
                    : sanitizeSyncPortalError(err);
                  setStagingBusy(null);
                  setStagingNote(hint);
                  onToast(hint);
                  return;
                } finally {
                  clearTimeout(timer);
                }
                lastOk = json;
                if (!json.ok || res.status === 504) {
                  setStagingBusy(null);
                  const hint =
                    res.status === 504
                      ? `Gateway timeout (504). ${PULL_SYNC_HINT}`
                      : sanitizeSyncPortalError(json.error || `HTTP ${res.status}`);
                  setStagingNote(hint);
                  onToast(hint);
                  return;
                }
                totalFamilies = json.summary?.totalFamilies ?? totalFamilies;
                wrote += json.summary?.updatedWooProductIds ?? 0;
                cursor =
                  typeof json.summary?.nextCursor === "number"
                    ? json.summary.nextCursor
                    : null;
                setStagingNote(
                  `Pushing certified families ${json.summary?.completedFamilies ?? 0} / ${json.summary?.totalFamilies ?? totalFamilies}...`,
                );
              }
              setStagingBusy(null);
              const summary = lastOk?.ok
                ? ` · ${lastOk.summary?.totalFamilies ?? totalFamilies} families · ${lastOk.summary?.mutationMode ?? ""} · wrote ${wrote} woo ids`
                : "";
              const msg = lastOk?.ok
                ? lastOk.simulated
                  ? `Simulation OK · ${lastOk.guardrail ?? ""}${summary}`
                  : `Live certified catalog push complete${summary}`
                : "Catalog push failed";
              setStagingNote(msg);
              setDryRunJson(JSON.stringify(lastOk?.preview ?? lastOk, null, 2));
              onToast(msg);
            } catch (err) {
              setStagingBusy(null);
              const hint = `${sanitizeSyncPortalError(err)} ${PULL_SYNC_HINT}`;
              setStagingNote(hint);
              onToast(hint);
            }
          })();
        }}
      />
    </div>
  );
}
