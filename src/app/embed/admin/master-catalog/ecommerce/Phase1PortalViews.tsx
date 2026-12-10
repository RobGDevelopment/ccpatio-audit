"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { Loader2, X } from "lucide-react";
import {
  PHASE1_LAUNCH_BANNER,
  PHASE1_VIEW_LABELS,
  shippingClassFromLb,
  type Phase1PortalView,
} from "@/server/ecommerce/phase1-portal";
import {
  classifyFramePolicy,
  framePolicyBadge,
} from "@/server/ecommerce/alu10-pricing";
import {
  needsMiaSpotCheck,
  readPriceReviewFlag,
  suggestedNearest5,
  PRICE_REVIEW_MISSING,
  PRICE_REVIEW_ODD,
  viewer3dHref,
} from "@/server/ecommerce/two-tab-portal";
import { attributesHaveOpenQcNotes } from "@/server/ecommerce/line-item-qc-notepad-pure";
import {
  isRemovedStorefrontAddon,
  STOREFRONT_ADDON_ARCHETYPES,
  STOREFRONT_ADDON_PRICING_MODES,
  WEATHER_PROOF_COVER_ADDON_SKU,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import type { EcommerceListing } from "../actions";
import type { WooSyncStatus } from "@/server/woocommerce/woo-catalog-sync";
import type {
  WooFieldChoice,
  WooHubDiffField,
  WooHubRowDiscrepancy,
} from "@/server/ecommerce/woo-row-discrepancy";
import { WOO_HUB_TEXT_BACKFILL_FIELDS } from "@/server/ecommerce/woo-hub-comparison-fields-pure";
import { buildHubWooSmartGuidance } from "@/server/ecommerce/hub-woo-smart-guidance";
import {
  buildHubWooSyncFeedback,
  formatHubWooExtraFieldsDisplay,
  formatHubWooMediaFileDisplay,
  HUB_WOO_ALL_VARIATIONS_SUMMARY,
  hubWooLiveSyncConfirmMessage,
  managedOnParentBadgeLabel,
  resolveCategorySyncProtection,
  resolveFamilySyncAnchorSku,
  resolveHubWooChildVariationContext,
  shouldManageChildSyncOnParent,
  type HubWooSyncFeedback,
} from "@/server/ecommerce/hub-woo-child-variation-pure";
import { uploadEmbedAsset } from "./SwatchesFinishesDrawer";
import { listStorefrontAddonsAction } from "../actions";
import {
  createStorefrontAddonAction,
  importWebsiteUpgradesToHubAction,
  previewWooHubRowDiscrepancyAction,
  removeStorefrontAddonAction,
  resolveAndSyncHubWooFamilyAction,
  resolveAndSyncHubWooRowAction,
  setProductAddonAssignmentAction,
  setStorefrontAddonActiveAction,
  toggleListingLaunchPhaseAction,
  updateStorefrontAddonAction,
} from "./actions";

const HubWooInlineAddonsModalPanel = dynamic(
  () => import("@/components/ecommerce/HubWooInlineAddonsModalPanel"),
  { ssr: false },
);
import {
  isPhase1Launch,
  launchPhaseLabel,
} from "@/server/ecommerce/launch-phase";
import {
  isImageDiffField,
  looksLikeImageUrl,
  splitGallerySummary,
} from "@/lib/photo-picker-candidates";
import {
  fieldSyncPresentation,
  liveEcommerceSyncPresentation,
} from "@/lib/ecommerce-sync-status";

/** Full, untruncated Hub/Woo field text for the discrepancy modal. */
function formatDiffValueFull(
  v: string | number | null,
  field?: WooHubDiffField,
  side: "hub" | "woo" = "hub",
): string {
  if (field === "model_3d_usdz_url") {
    return formatHubWooMediaFileDisplay(v, "phone_ar", side);
  }
  if (field === "model_3d_glb_url") {
    return formatHubWooMediaFileDisplay(v, "preview_3d", side);
  }
  if (field === "acf_meta_summary") {
    return formatHubWooExtraFieldsDisplay(v, side);
  }
  if (v == null || v === "") return "—";
  if (typeof v === "number") return `$${v.toFixed(2)}`;
  return String(v);
}

function isCodeLikeDiffField(field: WooHubDiffField): boolean {
  return field === "sku" || field === "slug";
}

/** Image thumbnails for Hub vs Woo — never render N/A when a Hub/Woo image URL exists. */
function DiffImageSide({
  side,
  value,
  globalSku,
  field,
  onZoom,
}: {
  side: "hub" | "woo" | "live";
  value: string | number | null;
  globalSku: string;
  field: string;
  onZoom?: (url: string, label: string) => void;
}) {
  const urls =
    field === "gallery_images"
      ? splitGallerySummary(value)
      : looksLikeImageUrl(value)
        ? [String(value)]
        : [];
  if (urls.length === 0) {
    return (
      <p
        className="text-[12px] text-slate-500"
        data-testid={`hub-woo-${side}-empty-${globalSku}-${field}`}
      >
        —
      </p>
    );
  }
  return (
    <div
      className="flex flex-wrap gap-2"
      data-testid={`hub-woo-${side}-thumbs-${globalSku}-${field}`}
    >
      {urls.map((url, idx) => (
        <button
          key={`${side}-${idx}-${url}`}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (onZoom) {
              onZoom(url, `${side === "hub" ? "Hub" : side === "live" ? "Live Website" : "Website"} photo ${idx + 1}`);
            } else if (typeof window !== "undefined") {
              window.open(url, "_blank", "noopener,noreferrer");
            }
          }}
          className="group relative block h-20 w-20 overflow-hidden rounded-lg border border-slate-200 bg-slate-50 transition hover:border-emerald-400"
          title="Click to zoom photo"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={url}
            alt={`${side} ${field} ${idx + 1}`}
            className="h-full w-full object-cover transition group-hover:scale-105"
            data-testid={`hub-woo-${side}-img-${globalSku}-${field}-${idx}`}
          />
        </button>
      ))}
    </div>
  );
}

function formatHubPriceCalm(v: string | number | null | undefined): string {
  if (v == null || v === "") return "Not set";
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  return `$${n.toLocaleString("en-US", {
    minimumFractionDigits: n % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

function resolveOptionDraftValue(
  f: WooHubRowDiscrepancy["fields"][number],
  choice: WooFieldChoice,
): string {
  if (choice === "accept_live") {
    return String(f.recommendedValue ?? f.liveValue ?? f.wooValue ?? "").trim();
  }
  if (choice === "accept_woo") {
    return String(
      (f.shouldGlowRecommend && f.recommendedChoice === "accept_woo"
        ? f.recommendedValue
        : null) ??
        f.wooValue ??
        f.recommendedValue ??
        "",
    ).trim();
  }
  if (choice === "custom") {
    return String(f.recommendedValue ?? f.hubValue ?? "").trim();
  }
  return String(f.hubValue ?? "").trim();
}

/**
 * Per-row Hub vs Woo discrepancy + Sync This Item for live catalog calls.
 * Opens a large full-text modal (not a row-constrained popup).
 */
export function HubWooRowSyncControls({
  globalSku,
  onToast,
  compact = false,
  wooSyncStatus,
  onOpenProductEdit,
  onListRefresh,
  attributes = null,
  initialFocusVariationSku = null,
}: {
  globalSku: string;
  onToast?: (msg: string) => void;
  compact?: boolean;
  /** Precomputed listing sync status for green/red badge before modal opens. */
  wooSyncStatus?: WooSyncStatus;
  /** Opens the existing product Edit Details drawer for this SKU. */
  onOpenProductEdit?: () => void;
  /** Optional parent roster refresh after a successful Hub↔Woo sync. */
  onListRefresh?: () => void | Promise<void>;
  /** sku_mappings.attributes — used to detect child size/orientation rows. */
  attributes?: Record<string, unknown> | null;
  /** When opening parent modal from a child row, pre-select that variation. */
  initialFocusVariationSku?: string | null;
}) {
  const { embedToken } = useEmbedSession();
  const childCtx = useMemo(
    () =>
      resolveHubWooChildVariationContext({
        globalSku,
        attributes,
      }),
    [attributes, globalSku],
  );
  const manageOnParent = shouldManageChildSyncOnParent(childCtx);
  const familyAnchorSku = useMemo(
    () =>
      resolveFamilySyncAnchorSku({
        globalSku,
        attributes,
      }),
    [attributes, globalSku],
  );
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [inlineAddonsOpen, setInlineAddonsOpen] = useState(false);
  const [importingUpgrades, setImportingUpgrades] = useState(false);
  const [inlineAddonsBanner, setInlineAddonsBanner] = useState<string | null>(
    null,
  );
  const [filterMode, setFilterMode] = useState<"differences" | "all">(
    "differences",
  );
  const [syncFeedback, setSyncFeedback] = useState<HubWooSyncFeedback | null>(
    null,
  );
  const [modalSku, setModalSku] = useState(globalSku);
  const [selectedVariationSku, setSelectedVariationSku] = useState<string>(
    initialFocusVariationSku?.trim().toUpperCase() ||
      HUB_WOO_ALL_VARIATIONS_SUMMARY,
  );
  const [discrepancy, setDiscrepancy] = useState<WooHubRowDiscrepancy | null>(
    null,
  );
  const [choices, setChoices] = useState<
    Partial<Record<WooHubDiffField, WooFieldChoice>>
  >({});
  const [draftValues, setDraftValues] = useState<
    Partial<Record<WooHubDiffField, string>>
  >({});
  const [dirtyInlineFields, setDirtyInlineFields] = useState<
    Partial<Record<WooHubDiffField, boolean>>
  >({});
  const [newGalleryUrlByField, setNewGalleryUrlByField] = useState<string>("");
  const [zoomPhoto, setZoomPhoto] = useState<{ url: string; label: string } | null>(
    null,
  );
  const [savingHubOnly, setSavingHubOnly] = useState(false);

  // Synchronous ref mirrors prevent stale closure submissions on rapid edits/syncs (P1-5)
  const discrepancyRef = useRef<WooHubRowDiscrepancy | null>(null);
  const choicesRef = useRef<Partial<Record<WooHubDiffField, WooFieldChoice>>>({});
  const draftValuesRef = useRef<Partial<Record<WooHubDiffField, string>>>({});
  const dirtyInlineFieldsRef = useRef<Partial<Record<WooHubDiffField, boolean>>>({});

  discrepancyRef.current = discrepancy;
  choicesRef.current = choices;
  draftValuesRef.current = draftValues;
  dirtyInlineFieldsRef.current = dirtyInlineFields;

  // P2-2: Escape closes photo lightbox first (capture phase + stopPropagation) before parent modal
  useEffect(() => {
    if (!zoomPhoto) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setZoomPhoto(null);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [zoomPhoto]);

  const loadPreview = useCallback(async (opts?: {
    preserveFeedback?: boolean;
    sku?: string;
    focusVariationSku?: string | null;
  }) => {
    const previewSku = (opts?.sku ?? familyAnchorSku ?? globalSku)
      .trim()
      .toUpperCase();
    setLoading(true);
    if (!opts?.preserveFeedback) {
      setSyncFeedback(null);
    }
    const res = await previewWooHubRowDiscrepancyAction({
      globalSku: previewSku,
      embedToken,
    }).catch(() => null);
    setLoading(false);
    if (!res?.ok) {
      onToast?.(
        res && "error" in res ? res.error : "Failed to load Hub vs Woo preview",
      );
      return;
    }
    discrepancyRef.current = res.discrepancy;
    setModalSku(previewSku);
    setDiscrepancy(res.discrepancy);
    const focus =
      (opts?.focusVariationSku ?? initialFocusVariationSku ?? "")
        .trim()
        .toUpperCase() || null;
    if (
      focus &&
      res.discrepancy.showVariationDropdown &&
      res.discrepancy.variationDropdownOptions.some((o) => o.value === focus)
    ) {
      setSelectedVariationSku(focus);
    } else if (res.discrepancy.showVariationDropdown) {
      setSelectedVariationSku(HUB_WOO_ALL_VARIATIONS_SUMMARY);
    } else {
      setSelectedVariationSku(HUB_WOO_ALL_VARIATIONS_SUMMARY);
    }
    setFilterMode(res.discrepancy.diffCount > 0 ? "differences" : "all");
    const nextChoices: Partial<Record<WooHubDiffField, WooFieldChoice>> = {};
    const nextDrafts: Partial<Record<WooHubDiffField, string>> = {};
    for (const f of res.discrepancy.fields) {
      let initialChoice: WooFieldChoice = f.defaultChoice;
      if (f.shouldGlowRecommend && !f.adminPriceOnly && !f.operatorLocked) {
        if (f.recommendedChoice === "accept_live") {
          initialChoice = f.liveDiffersFromWoo ? "accept_live" : "accept_woo";
        } else if (f.recommendedChoice === "accept_woo" && f.acceptAllowed) {
          initialChoice = "accept_woo";
        } else if (f.recommendedChoice === "brand_default") {
          initialChoice = "custom";
        }
      }
      nextChoices[f.field] = initialChoice;
      if (f.inlineEditable) {
        nextDrafts[f.field] =
          f.shouldGlowRecommend && f.recommendedValue != null
            ? f.recommendedValue
            : resolveOptionDraftValue(f, initialChoice);
      }
    }
    choicesRef.current = nextChoices;
    draftValuesRef.current = nextDrafts;
    dirtyInlineFieldsRef.current = {};
    setChoices(nextChoices);
    setDraftValues(nextDrafts);
    setDirtyInlineFields({});
    setOpen(true);
  }, [
    embedToken,
    familyAnchorSku,
    globalSku,
    initialFocusVariationSku,
    onToast,
  ]);

  const handleSelectFieldChoice = useCallback(
    (f: WooHubRowDiscrepancy["fields"][number], nextChoice: WooFieldChoice) => {
      choicesRef.current = { ...choicesRef.current, [f.field]: nextChoice };
      setChoices((prev) => ({ ...prev, [f.field]: nextChoice }));
      if (!f.inlineEditable) return;
      // Protect user-typed inline edits: don't silently overwrite dirty drafts on radio click.
      setDirtyInlineFields((dirtyPrev) => {
        if (dirtyPrev[f.field]) {
          return dirtyPrev;
        }
        const nextVal = resolveOptionDraftValue(f, nextChoice);
        draftValuesRef.current = { ...draftValuesRef.current, [f.field]: nextVal };
        setDraftValues((draftPrev) => ({
          ...draftPrev,
          [f.field]: nextVal,
        }));
        return dirtyPrev;
      });
    },
    [],
  );

  const handleResetInlineField = useCallback(
    (f: WooHubRowDiscrepancy["fields"][number]) => {
      const activeChoice = choicesRef.current[f.field] ?? f.defaultChoice;
      const nextVal = resolveOptionDraftValue(f, activeChoice);
      dirtyInlineFieldsRef.current = { ...dirtyInlineFieldsRef.current, [f.field]: false };
      draftValuesRef.current = { ...draftValuesRef.current, [f.field]: nextVal };
      setDirtyInlineFields((prev) => ({ ...prev, [f.field]: false }));
      setDraftValues((prev) => ({
        ...prev,
        [f.field]: nextVal,
      }));
    },
    [],
  );

  const closeModal = useCallback(() => {
    setOpen(false);
    setInlineAddonsOpen(false);
    setZoomPhoto(null);
  }, []);

  const handleOpenProductDrawer = useCallback(() => {
    setOpen(false);
    setInlineAddonsOpen(false);
    if (onOpenProductEdit) {
      onOpenProductEdit();
      return;
    }
    if (typeof document !== "undefined") {
      const btn = document.querySelector<HTMLButtonElement>(
        `[data-testid="edit-details-${globalSku}"]`,
      );
      btn?.click();
    }
  }, [globalSku, onOpenProductEdit]);

  const handleQuickImportWebsiteUpgrades = useCallback(async () => {
    const rawExtras = discrepancy?.woo?.acfMetaSummary ?? null;
    if (!rawExtras) return;
    setImportingUpgrades(true);
    setInlineAddonsBanner(null);
    const res = await importWebsiteUpgradesToHubAction({
      sku: globalSku,
      websiteExtraFields: rawExtras,
      embedToken,
      cachedWoo: discrepancy?.woo ?? null,
    }).catch(() => null);
    setImportingUpgrades(false);
    if (!res?.ok) {
      const err =
        res && "error" in res
          ? res.error
          : "Could not add website upgrades to Hub right now.";
      onToast?.(err);
      return;
    }
    if (res.discrepancy) setDiscrepancy(res.discrepancy);
    const banner = "Saved in Hub — ready to sync to website";
    setInlineAddonsBanner(banner);
    onToast?.(banner);
  }, [discrepancy?.woo, embedToken, globalSku, onToast]);

  const runSync = useCallback(
    async (options?: { saveHubOnly?: boolean }) => {
      const saveHubOnly = Boolean(options?.saveHubOnly);
      // Read latest synchronous state from refs so rapid edits before clicking never submit stale closures (P1-5)
      const latestDiscrepancy = discrepancyRef.current;
      const latestChoices = choicesRef.current;
      const latestDrafts = draftValuesRef.current;
      const latestDirty = dirtyInlineFieldsRef.current;

      const categoryProtection = resolveCategorySyncProtection(
        latestChoices.category_attributes === "keep_hub" ? "keep_hub" : "accept_woo",
      );
      if (!saveHubOnly) {
        const confirmMsg =
          hubWooLiveSyncConfirmMessage({
            globalSku,
            isChildVariation: latestDiscrepancy?.isChildVariation ?? false,
            parentAnchorSku: latestDiscrepancy?.parentAnchorSku ?? null,
            liveWrite: latestDiscrepancy?.liveWriteActive ?? false,
            overrideWebsiteCategories: categoryProtection.overrideCategories,
          }) ??
          (latestDiscrepancy?.slugOwnedByParent
            ? `This is a child size / orientation row. The shared website address name stays with ${latestDiscrepancy.parentAnchorSku ?? "the parent product"} and will not be overwritten. Continue syncing ${globalSku}?`
            : null);
        if (confirmMsg && typeof window !== "undefined") {
          const ok = window.confirm(confirmMsg);
          if (!ok) return;
        }
      }
      // Child rows: force Website Address Name to stay with the parent (never push override).
      // Website Categories & Options: default to Use Website ("accept_woo") unless explicitly changed.
      // Prices are Admin-only in Hub — always keep_hub here.
      const safeChoices: Partial<Record<WooHubDiffField, WooFieldChoice>> = {
        ...latestChoices,
        aluminum_msrp: "keep_hub",
        sale_price: "keep_hub",
        category_attributes: categoryProtection.effectiveChoice,
      };
      if (latestDiscrepancy?.slugOwnedByParent) {
        safeChoices.slug = "keep_hub";
      }

      // Collect non-price inline-edited or pre-filled working draft values
      const customValues: Partial<Record<WooHubDiffField, string>> = {};
      for (const f of latestDiscrepancy?.fields ?? []) {
        if (!f.inlineEditable || f.adminPriceOnly) continue;
        const draft = latestDrafts[f.field];
        if (draft == null) continue;
        const trimmed = draft.trim();
        const isDirty = Boolean(latestDirty[f.field]);
        const chosen = safeChoices[f.field] ?? f.defaultChoice;
        if (
          isDirty ||
          chosen === "custom" ||
          chosen === "accept_live" ||
          (chosen === "accept_woo" && trimmed !== String(f.hubValue ?? "").trim())
        ) {
          if (trimmed) {
            customValues[f.field] = trimmed;
            if (isDirty) {
              safeChoices[f.field] = "custom";
            }
          }
        }
      }

      if (saveHubOnly) {
        setSavingHubOnly(true);
      } else {
        setSyncing(true);
      }
      setSyncFeedback(null);
      const syncTargetSku = (modalSku || familyAnchorSku || globalSku)
        .trim()
        .toUpperCase();
      const focusSku =
        selectedVariationSku !== HUB_WOO_ALL_VARIATIONS_SUMMARY
          ? selectedVariationSku
          : globalSku !== syncTargetSku
            ? globalSku
            : null;
      const useFamilySync =
        Boolean(latestDiscrepancy?.showVariationDropdown) ||
        Boolean(latestDiscrepancy?.isChildVariation) ||
        manageOnParent ||
        syncTargetSku !== globalSku;
      const res = await (useFamilySync
        ? resolveAndSyncHubWooFamilyAction({
            globalSku: syncTargetSku,
            focusVariationSku: focusSku,
            fieldChoices: safeChoices,
            customValues,
            saveHubOnly,
            embedToken,
          })
        : resolveAndSyncHubWooRowAction({
            globalSku: syncTargetSku,
            fieldChoices: safeChoices,
            customValues,
            saveHubOnly,
            embedToken,
          })
      ).catch((err: unknown) => ({
        ok: false as const,
        error:
          err instanceof Error && err.message
            ? err.message
            : "Network error while saving this item.",
      }));
      setSyncing(false);
      setSavingHubOnly(false);
      if (!res?.ok) {
        const feedback = buildHubWooSyncFeedback({
          globalSku: syncTargetSku,
          ok: false,
          error: res && "error" in res ? res.error : "Sync failed",
        });
        setSyncFeedback(feedback);
        onToast?.(feedback.toastText);
        return;
      }
      if (saveHubOnly) {
        const count = res.appliedFields.length;
        const msg =
          count > 0
            ? `Saved ${count} field${count === 1 ? "" : "s"} to Hub (1-click Undo available in Activity Log).`
            : "Hub is already up to date with your selected choices.";
        setSyncFeedback({
          tone: "success",
          title: "Saved to Hub",
          detail: msg,
          toastText: msg,
        });
        onToast?.(msg);
        // Refresh field pills immediately so Hub-only saves flip green without reopening.
        await loadPreview({
          preserveFeedback: true,
          sku: syncTargetSku,
          focusVariationSku: focusSku,
        });
        if (onListRefresh) {
          await onListRefresh();
        }
        return;
      }
      const feedback = buildHubWooSyncFeedback({
        globalSku: syncTargetSku,
        ok: true,
        appliedFields: res.appliedFields,
        pushed: res.pushed,
        dryRun: res.dryRun,
        liveWriteActive: res.liveWriteActive ?? latestDiscrepancy?.liveWriteActive,
        preservedWebsiteCategories:
          res.preservedWebsiteCategories ??
          categoryProtection.preserveWebsiteCategories,
        pushError: res.pushError ?? null,
      });
      setSyncFeedback(feedback);
      onToast?.(feedback.toastText);
      // Re-diff immediately after sync so green/red field pills match live state.
      await loadPreview({
        preserveFeedback: true,
        sku: syncTargetSku,
        focusVariationSku: focusSku,
      });
      if (onListRefresh) {
        await onListRefresh();
      }
    },
    [
      embedToken,
      familyAnchorSku,
      globalSku,
      loadPreview,
      manageOnParent,
      modalSku,
      onListRefresh,
      onToast,
      selectedVariationSku,
    ],
  );

  const diffCount = discrepancy?.diffCount ?? 0;
  const selectedVariation =
    discrepancy?.showVariationDropdown &&
    selectedVariationSku !== HUB_WOO_ALL_VARIATIONS_SUMMARY
      ? discrepancy.variationDropdownOptions.find(
          (o) => o.value === selectedVariationSku,
        ) ?? null
      : null;
  const selectedVariationRow =
    selectedVariation?.sku && discrepancy?.variations
      ? discrepancy.variations.find(
          (v) =>
            (v.hubSku ?? "").toUpperCase() === selectedVariation.sku ||
            (v.wooSku ?? "").toUpperCase() === selectedVariation.sku,
        ) ?? null
      : null;
  const selectedWooVariation =
    selectedVariation?.sku && discrepancy?.woo?.variations
      ? discrepancy.woo.variations.find(
          (v) => (v.sku || "").toUpperCase() === selectedVariation.sku,
        ) ?? null
      : null;
  const rowSync = manageOnParent
    ? {
        tone: "neutral" as const,
        label: "Managed on Parent",
        title: managedOnParentBadgeLabel(childCtx.parentAnchorSku),
        state: "live_synced" as const,
        pillClass: "border-indigo-300 bg-indigo-50 text-indigo-900",
        dotClass: "bg-indigo-500",
      }
    : discrepancy
      ? liveEcommerceSyncPresentation(
          discrepancy.woo ? (diffCount > 0 ? "dirty" : "synced") : "never",
          {
            fieldDiffers: diffCount > 0,
            wooMissing: !discrepancy.woo,
          },
        )
      : liveEcommerceSyncPresentation(wooSyncStatus);
  const SHARED_PARENT_FIELDS = new Set<WooHubDiffField>([
    "storefront_display_title",
    "slug",
    "marketing_description",
    "seo_description",
    "image_url",
    "gallery_images",
    "stock_status",
    "category_attributes",
  ]);
  const VARIATION_OWNED_FIELDS = new Set<WooHubDiffField>([
    "aluminum_msrp",
    "sale_price",
    "sku",
    "dimensions_summary",
    "variations",
  ]);
  const visibleFields =
    discrepancy?.fields.filter((f) => {
      if (
        discrepancy.showVariationDropdown &&
        selectedVariation &&
        VARIATION_OWNED_FIELDS.has(f.field) &&
        !SHARED_PARENT_FIELDS.has(f.field)
      ) {
        // Variation-owned fields are rendered in the dropdown detail panel.
        return false;
      }
      return (
        f.differs ||
        f.shouldGlowRecommend ||
        f.field === "aluminum_msrp" ||
        f.field === "sale_price" ||
        f.field === "construction_details" ||
        f.field === "warranty_summary" ||
        f.field === "seo_title" ||
        f.field === "subheader_text" ||
        // Always surface copy/text when either side has content so empty Hub +
        // filled Woo (Use Woo backfill) is never hidden from the modal.
        (WOO_HUB_TEXT_BACKFILL_FIELDS.has(f.field) &&
          (f.hubValue != null ||
            f.wooValue != null ||
            f.liveValue != null ||
            f.recommendedValue != null)) ||
        (f.field === "dimensions_summary" &&
          (f.hubValue != null || f.wooValue != null)) ||
        (f.field === "category_attributes" &&
          (f.hubValue != null || f.wooValue != null)) ||
        (f.field === "acf_meta_summary" && f.wooValue != null) ||
        ((f.field === "model_3d_glb_url" || f.field === "model_3d_usdz_url") &&
          (f.hubValue != null || f.wooValue != null)) ||
        (isImageDiffField(f.field) &&
          (f.hubValue != null || f.wooValue != null || f.liveValue != null))
      );
    }) ?? [];
  const differingFields = visibleFields.filter((f) => f.differs || f.shouldGlowRecommend);
  const matchingFields = visibleFields.filter((f) => !f.differs && !f.shouldGlowRecommend);
  const showingDiffsOnly =
    filterMode === "differences" && differingFields.length > 0;
  const displayedFields = showingDiffsOnly ? differingFields : visibleFields;
  const buyerOptionSections = discrepancy
    ? (discrepancy.buyerOptions?.sections ?? [])
    : [];
  const buyerOptionDiffCount = buyerOptionSections.filter((s) => s.differs).length;
  const displayedBuyerOptions =
    filterMode === "differences" && buyerOptionDiffCount > 0
      ? buyerOptionSections.filter((s) => s.differs)
      : buyerOptionSections;
  const accordionSections = discrepancy
    ? (discrepancy.accordionSections?.sections ?? [])
    : [];
  const accordionDiffCount = accordionSections.filter((s) => s.differs).length;
  const displayedAccordions =
    filterMode === "differences" && accordionDiffCount > 0
      ? accordionSections.filter((s) => s.differs)
      : accordionSections;
  const upgradeSummary = discrepancy?.extraFieldUpgradeSummary;
  const hasUnimportedWebsiteUpgrades = Boolean(
    upgradeSummary &&
      (upgradeSummary.missingInHub.length > 0 ||
        upgradeSummary.priceMismatches.length > 0),
  );

  const applyBulkChoice = useCallback(
    (choice: WooFieldChoice) => {
      if (!discrepancy) return;
      const next: Partial<Record<WooHubDiffField, WooFieldChoice>> = { ...choices };
      for (const f of discrepancy.fields) {
        if (!f.differs && f.field !== "aluminum_msrp" && f.field !== "category_attributes") {
          continue;
        }
        // Keep Website Categories & Options on Use Website during bulk "Use Hub (all)"
        // so operators must explicitly choose to overwrite website categories.
        if (choice === "keep_hub" && f.field === "category_attributes") {
          next[f.field] = "accept_woo";
          continue;
        }
        if (choice === "accept_woo" && !f.acceptAllowed) {
          next[f.field] = "keep_hub";
          continue;
        }
        next[f.field] = choice;
      }
      choicesRef.current = next;
      setChoices(next);
    },
    [choices, discrepancy],
  );

  return (
    <div className="relative flex flex-col items-stretch gap-1" data-testid={`hub-woo-diff-${globalSku}`}>
      <div className="flex flex-wrap items-center gap-1">
        <span
          data-testid={`ecom-sync-status-${globalSku}`}
          data-sync-state={rowSync.state}
          data-managed-on-parent={manageOnParent ? "true" : "false"}
          title={rowSync.title}
          className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[9px] font-semibold ${rowSync.pillClass}`}
        >
          <span className={`inline-block h-1.5 w-1.5 rounded-full ${rowSync.dotClass}`} />
          {rowSync.label}
        </span>
        {manageOnParent ? (
          <button
            type="button"
            data-testid={`managed-on-parent-${globalSku}`}
            data-parent-anchor={childCtx.parentAnchorSku ?? familyAnchorSku}
            onClick={(e) => {
              e.stopPropagation();
              if (open) {
                closeModal();
                return;
              }
              void loadPreview({
                sku: familyAnchorSku,
                focusVariationSku: globalSku,
              });
            }}
            disabled={loading}
            className="rounded-lg border border-indigo-300 bg-indigo-50 px-2 py-1 text-[10px] font-semibold text-indigo-950 hover:bg-indigo-100 disabled:opacity-50"
            title={managedOnParentBadgeLabel(childCtx.parentAnchorSku)}
          >
            {loading ? "Loading…" : open ? "Hide Parent" : "Managed on Parent"}
          </button>
        ) : (
          <>
            <button
              type="button"
              data-testid={`hub-woo-diff-toggle-${globalSku}`}
              onClick={(e) => {
                e.stopPropagation();
                if (open) {
                  closeModal();
                  return;
                }
                void loadPreview({ sku: familyAnchorSku });
              }}
              disabled={loading}
              className={`rounded-lg border px-2 py-1 text-[10px] font-semibold ${
                diffCount > 0 && open
                  ? "border-rose-400 bg-rose-50 text-rose-950"
                  : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50"
              } disabled:opacity-50`}
            >
              {loading ? "Loading…" : open ? "Hide Diff" : "Hub vs Woo"}
            </button>
            <button
              type="button"
              data-testid={`sync-this-item-${globalSku}`}
              onClick={(e) => {
                e.stopPropagation();
                void (async () => {
                  if (!discrepancyRef.current) {
                    await loadPreview({ sku: familyAnchorSku });
                  }
                  await runSync();
                })();
              }}
              disabled={syncing}
              className="rounded-lg bg-slate-900 px-2 py-1 text-[10px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {syncing ? "Syncing…" : compact ? "Sync" : "Sync This Item"}
            </button>
          </>
        )}
      </div>
      {!open && syncFeedback ? (
        <div
          data-testid={`hub-woo-row-sync-feedback-${globalSku}`}
          data-tone={syncFeedback.tone}
          role={syncFeedback.tone === "error" ? "alert" : "status"}
          className={`flex items-start justify-between gap-2 rounded-lg border px-2 py-1 text-[10px] leading-snug ${
            syncFeedback.tone === "success"
              ? "border-emerald-300 bg-emerald-50 text-emerald-950"
              : syncFeedback.tone === "warning"
                ? "border-amber-300 bg-amber-50 text-amber-950"
                : "border-rose-300 bg-rose-50 text-rose-950"
          }`}
        >
          <span className="min-w-0">
            <strong className="font-semibold">{syncFeedback.title}:</strong>{" "}
            {syncFeedback.detail}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setSyncFeedback(null);
            }}
            aria-label="Dismiss sync notice"
            className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ) : null}
      {open && discrepancy ? (
        <>
        <div
          data-testid={`hub-woo-diff-panel-${modalSku || globalSku}`}
          className="fixed inset-0 z-[45] flex items-center justify-center bg-slate-900/45 p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Hub vs Woo discrepancy for ${modalSku || globalSku}`}
          onClick={(e) => {
            e.stopPropagation();
            if (e.target === e.currentTarget) closeModal();
          }}
        >
          <div
            className="flex max-h-[88vh] w-[95vw] max-w-6xl flex-col overflow-hidden rounded-2xl border border-[#CBD5E1] bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-[#CBD5E1] bg-[#F1F5F9] px-5 py-3.5">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[15px] font-semibold text-slate-900">
                    Hub vs Woo — {modalSku || globalSku}
                  </h2>
                  <span
                    data-testid={`hub-woo-modal-sync-${modalSku || globalSku}`}
                    data-sync-state={
                      diffCount > 0 ? "out_of_sync" : "live_synced"
                    }
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                      diffCount > 0
                        ? "border-rose-400 bg-rose-50 text-rose-900"
                        : "border-emerald-400 bg-emerald-50 text-emerald-900"
                    }`}
                  >
                    <span
                      className={`inline-block h-1.5 w-1.5 rounded-full ${
                        diffCount > 0 ? "bg-rose-500" : "bg-emerald-500"
                      }`}
                    />
                    {diffCount > 0 ? "Out of Sync" : "Live / Synced"}
                  </span>
                  {discrepancy.productShapeLabel ? (
                    <span
                      data-testid={`hub-woo-product-shape-${modalSku || globalSku}`}
                      data-shape={discrepancy.productShape}
                      className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-medium text-slate-700"
                    >
                      {discrepancy.productShapeLabel}
                    </span>
                  ) : null}
                  {manageOnParent || discrepancy.isChildVariation ? (
                    <span
                      data-testid={`hub-woo-child-variation-${globalSku}`}
                      data-parent-anchor={
                        discrepancy.parentAnchorSku ?? familyAnchorSku ?? ""
                      }
                      className="inline-flex items-center rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-900"
                    >
                      Managed on Parent
                      {discrepancy.parentAnchorSku || familyAnchorSku
                        ? ` · ${discrepancy.parentAnchorSku ?? familyAnchorSku}`
                        : ""}
                    </span>
                  ) : null}
                </div>
                <p className="mt-1 text-[12px] text-slate-600">
                  {diffCount > 0
                    ? `${diffCount} item${diffCount === 1 ? "" : "s"} out of sync · ${matchingFields.length} matching. Shared website fields sync on the parent; size variations use the selector below. Price defaults to Use Hub. Website Categories & Options defaults to Use Website so featured and catalog pages stay intact.`
                    : `All actionable items match between Hub and the website${
                        discrepancy.showVariationDropdown
                          ? " across this size family"
                          : ""
                      }.`}
                </p>
                {discrepancy.showVariationDropdown ? (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <label
                      htmlFor={`hub-woo-variation-select-${modalSku || globalSku}`}
                      className="text-[11px] font-semibold uppercase tracking-wide text-slate-600"
                    >
                      Size / Variation
                    </label>
                    <select
                      id={`hub-woo-variation-select-${modalSku || globalSku}`}
                      data-testid={`hub-woo-variation-select-${modalSku || globalSku}`}
                      value={selectedVariationSku}
                      onChange={(e) => setSelectedVariationSku(e.target.value)}
                      className="max-w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-[12px] font-medium text-slate-900"
                    >
                      {discrepancy.variationDropdownOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                          {opt.status !== "summary" && opt.status !== "match"
                            ? ` (${opt.status.replace("_", " ")})`
                            : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setInlineAddonsOpen(true)}
                  data-testid={`hub-woo-open-inline-addons-${globalSku}`}
                  className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold ${
                    inlineAddonsOpen
                      ? "border-indigo-600 bg-indigo-600 text-white"
                      : "border-indigo-200 bg-indigo-50 text-indigo-900 hover:bg-indigo-100"
                  }`}
                >
                  Edit Hub Add-Ons
                </button>
                <button
                  type="button"
                  onClick={handleOpenProductDrawer}
                  data-testid={`hub-woo-open-product-drawer-${globalSku}`}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Edit Full Product in Hub
                </button>
                <button
                  type="button"
                  onClick={closeModal}
                  className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
                  aria-label="Close Hub vs Woo diff"
                  data-testid={`hub-woo-diff-close-${globalSku}`}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 space-y-2.5 overflow-auto bg-[#F3F2EE] px-5 py-3.5">
              {inlineAddonsBanner && !inlineAddonsOpen ? (
                <div
                  data-testid={`hub-woo-inline-addons-banner-${globalSku}`}
                  role="status"
                  className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[12px] font-medium text-emerald-950"
                >
                  {inlineAddonsBanner}
                </div>
              ) : null}
              {!discrepancy.woo ? (
                <div className="rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-[12px] text-slate-500 shadow-2xs">
                  Not connected to a Staging Website listing yet — you can still review pre-filled recommendations, edit inline, and click <strong>Save to Hub Only</strong>.
                </div>
              ) : null}
              <>
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#CBD5E1] bg-white px-3 py-2 shadow-2xs">
                    <div
                      className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5"
                      role="group"
                      aria-label="Filter compared items"
                      data-testid={`hub-woo-filter-toggle-${globalSku}`}
                    >
                      <button
                        type="button"
                        data-testid={`hub-woo-filter-diffs-${globalSku}`}
                        aria-pressed={filterMode === "differences"}
                        onClick={() => setFilterMode("differences")}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                          filterMode === "differences"
                            ? "bg-white text-slate-900 shadow-xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        Differences only ({differingFields.length})
                      </button>
                      <button
                        type="button"
                        data-testid={`hub-woo-filter-all-${globalSku}`}
                        aria-pressed={filterMode === "all"}
                        onClick={() => setFilterMode("all")}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                          filterMode === "all"
                            ? "bg-white text-slate-900 shadow-xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        All items ({visibleFields.length})
                      </button>
                    </div>
                    <div
                      className="flex flex-wrap items-center gap-1.5"
                      data-testid={`hub-woo-bulk-actions-${globalSku}`}
                    >
                      <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-600">
                        Fast select
                      </span>
                      <button
                        type="button"
                        data-testid={`hub-woo-use-hub-all-${globalSku}`}
                        onClick={() => applyBulkChoice("keep_hub")}
                        className="rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-900 hover:bg-emerald-100"
                      >
                        Use Hub (all)
                      </button>
                      <button
                        type="button"
                        data-testid={`hub-woo-use-woo-all-${globalSku}`}
                        onClick={() => applyBulkChoice("accept_woo")}
                        className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-900 hover:bg-indigo-100"
                      >
                        Use Woo (allowed)
                      </button>
                    </div>
                  </div>

                  {discrepancy.priceConflict ? (
                    <p
                      data-testid={`hub-woo-price-conflict-${globalSku}`}
                      className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] font-medium text-amber-950"
                    >
                      <strong className="font-semibold">Price conflict:</strong>{" "}
                      Hub approved price kept by default
                      {discrepancy.priceConflictReason
                        ? ` — ${discrepancy.priceConflictReason}`
                        : ""}
                    </p>
                  ) : null}

                  {discrepancy.parentSlugNotice ? (
                    <div
                      data-testid={`hub-woo-parent-slug-notice-${globalSku}`}
                      className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-950"
                    >
                      <p className="font-semibold">Website address locked to parent</p>
                      <p className="mt-0.5 text-[11.5px]">{discrepancy.parentSlugNotice}</p>
                    </div>
                  ) : null}

                  {discrepancy.liveWriteActive ? (
                    <div
                      data-testid={`hub-woo-live-write-warning-${globalSku}`}
                      className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-950"
                    >
                      <p className="font-semibold">Live website writes are on</p>
                      <p className="mt-0.5 text-[11.5px]">
                        Apply Choices &amp; Sync This Item will update the live website
                        listing. Child size / orientation rows still cannot change the
                        shared website address name owned by the parent product.
                      </p>
                    </div>
                  ) : null}

                  {(discrepancy.duplicateStandaloneWooPages?.length ?? 0) > 0 ? (
                    <div
                      data-testid={`hub-woo-duplicate-simples-${globalSku}`}
                      className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-950"
                    >
                      <p className="font-semibold">
                        Duplicate standalone website page(s) — archive/redirect after Variable push
                      </p>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4 font-mono text-[11px]">
                        {discrepancy.duplicateStandaloneWooPages.map((d) => (
                          <li key={`${d.sku}-${d.wooProductId ?? "x"}`}>
                            {d.sku}
                            {d.wooProductId != null ? ` (#${d.wooProductId})` : ""}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  <ul className="space-y-2">
                    {displayedFields.map((f) => {
                      const choice = choices[f.field] ?? f.defaultChoice;
                      const fieldSync = fieldSyncPresentation(f.differs);
                      const imageField = isImageDiffField(f.field);
                      const codeField = isCodeLikeDiffField(f.field);
                      const guidance = buildHubWooSmartGuidance({
                        field: f.field,
                        acceptAllowed: f.acceptAllowed,
                        ssotProtected: f.ssotProtected,
                        differs: f.differs,
                        hubValue: f.hubValue,
                        wooValue: f.wooValue,
                      });
                      const showChoices =
                        f.differs ||
                        f.field === "aluminum_msrp" ||
                        f.field === "category_attributes";
                      const recommendBadgeClass =
                        guidance.recommended === "woo"
                          ? "border-indigo-200 bg-indigo-50 text-indigo-900"
                          : "border-emerald-200 bg-emerald-50 text-emerald-900";
                      const hubDisplay = formatDiffValueFull(
                        f.hubValue,
                        f.field,
                        "hub",
                      );
                      const wooDisplay = formatDiffValueFull(
                        f.wooValue,
                        f.field,
                        "woo",
                      );

                      if (!f.differs && !f.shouldGlowRecommend && f.field !== "subheader_text") {
                        const previewText = f.adminPriceOnly
                          ? `Hub Price: ${formatHubPriceCalm(f.hubValue)} (Admin Only)`
                          : imageField
                            ? "Photos match"
                            : hubDisplay.replace(/\s+/g, " ");
                        return (
                          <li
                            key={f.field}
                            data-testid={`hub-woo-field-${globalSku}-${f.field}`}
                            data-sync-state={fieldSync.state}
                            data-compact-match="true"
                            className="rounded-lg border border-[#CBD5E1] bg-white shadow-2xs"
                          >
                            <details className="group">
                              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 hover:bg-slate-50/80">
                                <div className="flex min-w-0 flex-wrap items-center gap-2">
                                  <span className="text-[12.5px] font-semibold text-slate-800">
                                    {guidance.plainLabel}
                                  </span>
                                  <span
                                    data-testid={`hub-woo-field-sync-${globalSku}-${f.field}`}
                                    data-sync-state={fieldSync.state}
                                    className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[9.5px] font-semibold ${fieldSync.pillClass}`}
                                  >
                                    <span
                                      className={`inline-block h-1.5 w-1.5 rounded-full ${fieldSync.dotClass}`}
                                    />
                                    Live / Synced
                                  </span>
                                  <span className="max-w-md truncate text-[11px] text-slate-500">
                                    {previewText}
                                  </span>
                                </div>
                                <span className="shrink-0 text-[10.5px] font-medium text-slate-600 group-open:hidden">
                                  Details
                                </span>
                                <span className="hidden shrink-0 text-[10.5px] font-medium text-slate-500 group-open:inline">
                                  Hide
                                </span>
                              </summary>
                              <div className="space-y-2 border-t border-slate-100 px-3 py-2.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span
                                    data-testid={`hub-woo-recommend-${globalSku}-${f.field}`}
                                    data-recommended={guidance.recommended}
                                    className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${recommendBadgeClass}`}
                                  >
                                    {guidance.recommendedBadge}
                                  </span>
                                  {f.ssotProtected ? (
                                    <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-900">
                                      Hub-owned price / code
                                    </span>
                                  ) : null}
                                </div>
                                <div className="grid gap-2 md:grid-cols-2">
                                  <div className="rounded-md border border-slate-200/80 bg-slate-50/50 px-2.5 py-2">
                                    <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                                      Hub
                                    </p>
                                    {imageField ? (
                                      <DiffImageSide
                                        side="hub"
                                        value={f.hubValue}
                                        globalSku={globalSku}
                                        field={f.field}
                                      />
                                    ) : (
                                      <div
                                        className={`whitespace-pre-wrap break-words text-[12px] leading-relaxed text-slate-800 ${
                                          codeField ? "font-mono" : ""
                                        }`}
                                        data-testid={`hub-woo-hub-value-${globalSku}-${f.field}`}
                                      >
                                        {hubDisplay}
                                      </div>
                                    )}
                                  </div>
                                  <div className="rounded-md border border-slate-200/80 bg-slate-50/50 px-2.5 py-2">
                                    <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                                      Website
                                    </p>
                                    {imageField ? (
                                      <DiffImageSide
                                        side="woo"
                                        value={f.wooValue}
                                        globalSku={globalSku}
                                        field={f.field}
                                      />
                                    ) : (
                                      <div
                                        className={`whitespace-pre-wrap break-words text-[12px] leading-relaxed text-slate-800 ${
                                          codeField ? "font-mono" : ""
                                        }`}
                                        data-testid={`hub-woo-woo-value-${globalSku}-${f.field}`}
                                      >
                                        {wooDisplay}
                                      </div>
                                    )}
                                  </div>
                                </div>
                                <div
                                  data-testid={`hub-woo-guidance-${globalSku}-${f.field}`}
                                  className="rounded-md bg-slate-50 px-2.5 py-1.5 text-[11px] leading-relaxed text-slate-600"
                                >
                                  <p>
                                    <span className="font-semibold text-slate-700">
                                      Why it&apos;s recommended:{" "}
                                    </span>
                                    {guidance.whyRecommended}
                                  </p>
                                  <p className="mt-0.5">
                                    <span className="font-semibold text-slate-700">
                                      If you pick the other option:{" "}
                                    </span>
                                    {guidance.otherOptionConsequence}
                                  </p>
                                </div>
                                {guidance.warningBanner ? (
                                  <div
                                    data-testid={`hub-woo-category-warning-${globalSku}-${f.field}`}
                                    className={`rounded-md border px-2.5 py-2 text-[11.5px] leading-relaxed ${
                                      choice === "keep_hub"
                                        ? "border-rose-300 bg-rose-50 font-medium text-rose-950"
                                        : "border-amber-200 bg-amber-50 text-amber-950"
                                    }`}
                                  >
                                    {guidance.warningBanner}
                                  </div>
                                ) : null}
                                {f.field === "acf_meta_summary" ? (
                                  <div className="flex flex-wrap items-center gap-2 pt-1">
                                    {upgradeSummary?.statusNote ? (
                                      <span
                                        data-testid={`hub-woo-upgrades-matched-${globalSku}`}
                                        className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-900"
                                      >
                                        {upgradeSummary.statusNote}
                                      </span>
                                    ) : null}
                                    <button
                                      type="button"
                                      onClick={() => setInlineAddonsOpen(true)}
                                      data-testid={`hub-woo-card-edit-addons-${globalSku}-extra-fields-match`}
                                      className="rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-900 hover:bg-indigo-100"
                                    >
                                      Edit Hub Add-Ons
                                    </button>
                                    {hasUnimportedWebsiteUpgrades ? (
                                      <button
                                        type="button"
                                        disabled={importingUpgrades}
                                        onClick={() =>
                                          void handleQuickImportWebsiteUpgrades()
                                        }
                                        data-testid={`hub-woo-import-website-upgrades-${globalSku}-extra-fields-match`}
                                        className="rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50"
                                      >
                                        {importingUpgrades
                                          ? "Adding Upgrades…"
                                          : "Add Website Upgrades to Hub"}
                                      </button>
                                    ) : null}
                                  </div>
                                ) : null}
                                {showChoices ? (
                                  <div className="flex flex-col gap-1.5 pt-1">
                                    <div className="flex flex-wrap gap-4">
                                      <label className="flex items-center gap-1.5 text-[12px] font-medium text-slate-800">
                                        <input
                                          type="radio"
                                          name={`choice-${globalSku}-${f.field}`}
                                          data-testid={`keep-hub-${globalSku}-${f.field}`}
                                          checked={choice === "keep_hub"}
                                          onChange={() => {
                                            choicesRef.current = {
                                              ...choicesRef.current,
                                              [f.field]: "keep_hub",
                                            };
                                            setChoices((prev) => ({
                                              ...prev,
                                              [f.field]: "keep_hub",
                                            }));
                                          }}
                                        />
                                        Use Hub
                                      </label>
                                      <label
                                        className={`flex items-center gap-1.5 text-[12px] font-medium ${
                                          f.acceptAllowed
                                            ? "text-slate-800"
                                            : "text-slate-600"
                                        }`}
                                      >
                                        <input
                                          type="radio"
                                          name={`choice-${globalSku}-${f.field}`}
                                          data-testid={`accept-woo-${globalSku}-${f.field}`}
                                          disabled={!f.acceptAllowed}
                                          checked={choice === "accept_woo"}
                                          onChange={() => {
                                            choicesRef.current = {
                                              ...choicesRef.current,
                                              [f.field]: "accept_woo",
                                            };
                                            setChoices((prev) => ({
                                              ...prev,
                                              [f.field]: "accept_woo",
                                            }));
                                          }}
                                        />
                                        Use Website
                                      </label>
                                    </div>
                                    {!f.acceptAllowed &&
                                    guidance.useWooDisabledReason ? (
                                      <p
                                        data-testid={`hub-woo-disabled-reason-${globalSku}-${f.field}`}
                                        className="text-[11px] font-medium text-amber-900"
                                      >
                                        Why Use Website is turned off:{" "}
                                        {guidance.useWooDisabledReason}
                                      </p>
                                    ) : null}
                                  </div>
                                ) : null}
                              </div>
                            </details>
                          </li>
                        );
                      }

                      const liveDisplay =
                        f.liveValue != null
                          ? formatDiffValueFull(f.liveValue, f.field, "woo")
                          : "—";
                      const showThirdLiveColumn = Boolean(f.liveDiffersFromWoo && f.liveValue != null);
                      const websiteChoiceLabel = showThirdLiveColumn ? "Use Staging" : "Use Website";
                      const isRecommendedSelected =
                        Boolean(f.shouldGlowRecommend) &&
                        ((f.recommendedChoice === "accept_live" &&
                          (choice === "accept_live" || (!showThirdLiveColumn && choice === "accept_woo"))) ||
                          (f.recommendedChoice === "accept_woo" && choice === "accept_woo") ||
                          (f.recommendedChoice === "brand_default" && choice === "custom"));
                      const hubCardGlow =
                        Boolean(f.shouldGlowRecommend) &&
                        f.recommendedChoice === "keep_hub" &&
                        choice === "keep_hub";
                      const wooCardGlow =
                        isRecommendedSelected &&
                        (f.recommendedChoice === "accept_woo" ||
                          (f.recommendedChoice === "accept_live" && !showThirdLiveColumn));
                      const liveCardGlow =
                        isRecommendedSelected &&
                        f.recommendedChoice === "accept_live" &&
                        showThirdLiveColumn;
                      const draftBoxGlow =
                        isRecommendedSelected && f.recommendedChoice === "brand_default";
                      const isDirty = Boolean(dirtyInlineFields[f.field]);
                      const draftVal = draftValues[f.field] ?? resolveOptionDraftValue(f, choice);
                      const isMultilineField =
                        f.field === "marketing_description" ||
                        f.field === "construction_details" ||
                        f.field === "warranty_summary" ||
                        f.field === "seo_description";

                      // Calm Read-Only Admin-Locked Price row
                      if (f.adminPriceOnly) {
                        const websitePriceText =
                          f.wooValue != null ? formatHubPriceCalm(f.wooValue) : null;
                        const livePriceText =
                          f.liveValue != null ? formatHubPriceCalm(f.liveValue) : null;
                        return (
                          <li
                            key={f.field}
                            data-testid={`hub-woo-field-${globalSku}-${f.field}`}
                            data-sync-state={fieldSync.state}
                            className="rounded-lg border border-[#CBD5E1] bg-white p-3 shadow-xs"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[13px] font-semibold text-slate-900">
                                  {guidance.plainLabel}
                                </span>
                                <span
                                  data-testid={`hub-woo-field-sync-${globalSku}-${f.field}`}
                                  data-sync-state={fieldSync.state}
                                  className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-700"
                                >
                                  Admin Only
                                </span>
                                <span
                                  data-testid={`hub-woo-recommend-${globalSku}-${f.field}`}
                                  data-recommended="hub"
                                  className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-900"
                                >
                                  Hub Price Kept
                                </span>
                              </div>
                              <span
                                data-testid={`hub-woo-hub-value-${globalSku}-${f.field}`}
                                className="text-[13px] font-semibold text-slate-900"
                              >
                                Hub Price: {formatHubPriceCalm(f.hubValue)} (Admin Only)
                              </span>
                            </div>
                            <p
                              data-testid={`hub-woo-woo-value-${globalSku}-${f.field}`}
                              className="mt-1.5 text-[12px] text-slate-600"
                            >
                              {websitePriceText && f.differs
                                ? `Website currently shows ${websitePriceText} — syncing updates Website to match Hub.`
                                : livePriceText && livePriceText !== formatHubPriceCalm(f.hubValue)
                                  ? `Live website currently shows ${livePriceText} — syncing updates Website to match Hub.`
                                  : "Website matches the approved Hub price."}
                            </p>
                          </li>
                        );
                      }

                      return (
                        <li
                          key={f.field}
                          data-testid={`hub-woo-field-${globalSku}-${f.field}`}
                          data-sync-state={fieldSync.state}
                          className={`rounded-xl border bg-white p-3.5 shadow-xs ${
                            !f.differs && !f.shouldGlowRecommend
                              ? "border-[#CBD5E1]"
                              : f.shouldGlowRecommend && isRecommendedSelected
                                ? "border-emerald-300/80"
                                : "border-rose-200/90 border-l-4 border-l-rose-400"
                          }`}
                        >
                          <div className="mb-2 flex flex-wrap items-center gap-2">
                            <span className="text-[13px] font-semibold text-slate-900">
                              {guidance.plainLabel}
                            </span>
                            <span
                              data-testid={`hub-woo-field-sync-${globalSku}-${f.field}`}
                              data-sync-state={fieldSync.state}
                              className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[9.5px] font-semibold ${fieldSync.pillClass}`}
                            >
                              <span
                                className={`inline-block h-1.5 w-1.5 rounded-full ${fieldSync.dotClass}`}
                              />
                              {!f.differs && !f.shouldGlowRecommend
                                ? "Live / Synced"
                                : f.shouldGlowRecommend
                                  ? "Pre-Filled Recommendation"
                                  : "Out of Sync"}
                            </span>
                            <span
                              data-testid={`hub-woo-recommend-${globalSku}-${f.field}`}
                              data-recommended={guidance.recommended}
                              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${recommendBadgeClass}`}
                            >
                              {f.shouldGlowRecommend && f.recommendedChoice !== "keep_hub"
                                ? f.recommendedChoice === "accept_live"
                                  ? "Recommended: Live Website"
                                  : f.recommendedChoice === "brand_default"
                                    ? "Recommended: Smart Pre-Fill"
                                    : "Recommended: Website"
                                : guidance.recommendedBadge}
                            </span>
                            {f.cleanedNotice ? (
                              <span
                                data-testid={`hub-woo-cleaned-${globalSku}-${f.field}`}
                                className="rounded-full border border-emerald-200 bg-emerald-50/80 px-2 py-0.5 text-[10px] font-medium text-emerald-800"
                              >
                                {f.cleanedNotice}
                              </span>
                            ) : null}
                            {f.operatorLocked ? (
                              <span className="rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-700">
                                Locked in Hub
                              </span>
                            ) : null}
                            {f.needsFriendlyName ? (
                              <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                                Needs Friendly Name
                              </span>
                            ) : null}
                            {f.ssotProtected ? (
                              <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-900">
                                Hub-owned code
                              </span>
                            ) : null}
                          </div>

                          {f.recommendedReason ? (
                            <p
                              data-testid={`hub-woo-micro-reason-${globalSku}-${f.field}`}
                              className="mb-2 text-[11.5px] font-medium text-emerald-900/90"
                            >
                              {f.recommendedReason}
                            </p>
                          ) : null}

                          <div
                            className={`grid gap-2.5 ${
                              showThirdLiveColumn ? "md:grid-cols-3" : "md:grid-cols-2"
                            }`}
                          >
                            <div
                              data-testid={`hub-woo-card-hub-${globalSku}-${f.field}`}
                              data-glow={hubCardGlow ? "true" : "false"}
                              className={`rounded-lg px-2.5 py-2 ${
                                hubCardGlow
                                  ? "cc-recommend-beam"
                                  : "border border-[#CBD5E1] bg-[#F8FAFC]"
                              }`}
                            >
                              <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                                Hub
                              </p>
                              {imageField ? (
                                <DiffImageSide
                                  side="hub"
                                  value={f.hubValue}
                                  globalSku={globalSku}
                                  field={f.field}
                                  onZoom={(url, label) => setZoomPhoto({ url, label })}
                                />
                              ) : (
                                <div
                                  className={`whitespace-pre-wrap break-words text-[12px] leading-relaxed text-slate-800 ${
                                    codeField ? "font-mono" : ""
                                  }`}
                                  data-testid={`hub-woo-hub-value-${globalSku}-${f.field}`}
                                >
                                  {hubDisplay}
                                </div>
                              )}
                            </div>

                            <div
                              data-testid={`hub-woo-card-woo-${globalSku}-${f.field}`}
                              data-glow={wooCardGlow ? "true" : "false"}
                              className={`rounded-lg px-2.5 py-2 ${
                                wooCardGlow
                                  ? "cc-recommend-beam"
                                  : "border border-[#CBD5E1] bg-[#F8FAFC]"
                              }`}
                            >
                              <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                                {showThirdLiveColumn ? "Staging Website" : "Website"}
                              </p>
                              {imageField ? (
                                <DiffImageSide
                                  side="woo"
                                  value={f.wooValue ?? (!showThirdLiveColumn ? f.liveValue ?? null : null)}
                                  globalSku={globalSku}
                                  field={f.field}
                                  onZoom={(url, label) => setZoomPhoto({ url, label })}
                                />
                              ) : (
                                <div
                                  className={`whitespace-pre-wrap break-words text-[12px] leading-relaxed text-slate-800 ${
                                    codeField ? "font-mono" : ""
                                  }`}
                                  data-testid={`hub-woo-woo-value-${globalSku}-${f.field}`}
                                >
                                  {wooDisplay !== "—"
                                    ? wooDisplay
                                    : !showThirdLiveColumn && liveDisplay !== "—"
                                      ? liveDisplay
                                      : "—"}
                                </div>
                              )}
                            </div>

                            {showThirdLiveColumn ? (
                              <div
                                data-testid={`hub-woo-card-live-${globalSku}-${f.field}`}
                                data-glow={liveCardGlow ? "true" : "false"}
                                className={`rounded-lg px-2.5 py-2 ${
                                  liveCardGlow
                                    ? "cc-recommend-beam"
                                    : "border border-[#CBD5E1] bg-[#F8FAFC]"
                                }`}
                              >
                                <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-emerald-800">
                                  Live Website (ccpatio.com)
                                </p>
                                {imageField ? (
                                  <DiffImageSide
                                    side="live"
                                    value={f.liveValue ?? null}
                                    globalSku={globalSku}
                                    field={f.field}
                                    onZoom={(url, label) => setZoomPhoto({ url, label })}
                                  />
                                ) : (
                                  <div
                                    className={`whitespace-pre-wrap break-words text-[12px] leading-relaxed text-slate-800 ${
                                      codeField ? "font-mono" : ""
                                    }`}
                                    data-testid={`hub-woo-live-value-${globalSku}-${f.field}`}
                                  >
                                    {liveDisplay}
                                  </div>
                                )}
                              </div>
                            ) : null}
                          </div>

                          {/* Inline editor before approving & syncing */}
                          {f.inlineEditable ? (
                            <div
                              data-testid={`hub-woo-inline-wrap-${globalSku}-${f.field}`}
                              data-glow={draftBoxGlow ? "true" : "false"}
                              className={`mt-2.5 rounded-lg p-2.5 ${
                                draftBoxGlow
                                  ? "cc-recommend-beam border-l-[3px] border-l-emerald-500"
                                  : "border border-[#CBD5E1] border-l-[3px] border-l-slate-400 bg-[#F8FAFC] shadow-inner"
                              }`}
                            >
                              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                                <span className="text-[11px] font-semibold text-slate-700">
                                  Working Draft (edit inline before saving or syncing)
                                  {f.field === "seo_title" ? (
                                    <span className="ml-2 font-normal text-slate-500">
                                      ({draftVal.length}/60 characters)
                                    </span>
                                  ) : null}
                                </span>
                                <div className="flex items-center gap-2">
                                  {isDirty ? (
                                    <>
                                      <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                                        Edited inline
                                      </span>
                                      <button
                                        type="button"
                                        data-testid={`hub-woo-reset-inline-${globalSku}-${f.field}`}
                                        onClick={() => handleResetInlineField(f)}
                                        className="rounded-md border border-slate-300 bg-white px-2 py-0.5 text-[10.5px] font-semibold text-slate-700 hover:bg-slate-50"
                                      >
                                        Reset to Selected
                                      </button>
                                    </>
                                  ) : null}
                                </div>
                              </div>

                              {f.field === "gallery_images" ? (
                                <div className="space-y-2">
                                  <div className="flex flex-wrap gap-2">
                                    {splitGallerySummary(draftVal).map((url, idx, arr) => (
                                      <div
                                        key={`draft-gal-${idx}-${url}`}
                                        className="flex flex-col items-center gap-1 rounded-lg border border-slate-200 bg-white p-1"
                                      >
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setZoomPhoto({
                                              url,
                                              label: `Gallery photo ${idx + 1}`,
                                            })
                                          }
                                          className="h-16 w-16 overflow-hidden rounded-md bg-slate-50"
                                        >
                                          {/* eslint-disable-next-line @next/next/no-img-element */}
                                          <img
                                            src={url}
                                            alt={`Gallery ${idx + 1}`}
                                            className="h-full w-full object-cover"
                                          />
                                        </button>
                                        <div className="flex items-center gap-1">
                                          <button
                                            type="button"
                                            disabled={idx === 0}
                                            title="Move left"
                                            onClick={() => {
                                              const next = [...arr];
                                              [next[idx - 1], next[idx]] = [
                                                next[idx],
                                                next[idx - 1],
                                              ];
                                              const joined = next.join("\n");
                                              dirtyInlineFieldsRef.current = {
                                                ...dirtyInlineFieldsRef.current,
                                                gallery_images: true,
                                              };
                                              draftValuesRef.current = {
                                                ...draftValuesRef.current,
                                                gallery_images: joined,
                                              };
                                              setDirtyInlineFields((p) => ({
                                                ...p,
                                                gallery_images: true,
                                              }));
                                              setDraftValues((p) => ({
                                                ...p,
                                                gallery_images: joined,
                                              }));
                                            }}
                                            className="rounded border border-slate-200 px-1 text-[10px] text-slate-600 disabled:opacity-30"
                                          >
                                            ←
                                          </button>
                                          <button
                                            type="button"
                                            disabled={idx === arr.length - 1}
                                            title="Move right"
                                            onClick={() => {
                                              const next = [...arr];
                                              [next[idx + 1], next[idx]] = [
                                                next[idx],
                                                next[idx + 1],
                                              ];
                                              const joined = next.join("\n");
                                              dirtyInlineFieldsRef.current = {
                                                ...dirtyInlineFieldsRef.current,
                                                gallery_images: true,
                                              };
                                              draftValuesRef.current = {
                                                ...draftValuesRef.current,
                                                gallery_images: joined,
                                              };
                                              setDirtyInlineFields((p) => ({
                                                ...p,
                                                gallery_images: true,
                                              }));
                                              setDraftValues((p) => ({
                                                ...p,
                                                gallery_images: joined,
                                              }));
                                            }}
                                            className="rounded border border-slate-200 px-1 text-[10px] text-slate-600 disabled:opacity-30"
                                          >
                                            →
                                          </button>
                                          <button
                                            type="button"
                                            title="Remove photo"
                                            onClick={() => {
                                              const next = arr.filter((_, i) => i !== idx);
                                              const joined = next.join("\n");
                                              dirtyInlineFieldsRef.current = {
                                                ...dirtyInlineFieldsRef.current,
                                                gallery_images: true,
                                              };
                                              draftValuesRef.current = {
                                                ...draftValuesRef.current,
                                                gallery_images: joined,
                                              };
                                              setDirtyInlineFields((p) => ({
                                                ...p,
                                                gallery_images: true,
                                              }));
                                              setDraftValues((p) => ({
                                                ...p,
                                                gallery_images: joined,
                                              }));
                                            }}
                                            className="rounded border border-rose-200 bg-rose-50 px-1 text-[10px] font-semibold text-rose-700"
                                          >
                                            ×
                                          </button>
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                  <div className="flex gap-1.5">
                                    <input
                                      type="url"
                                      value={newGalleryUrlByField}
                                      onChange={(e) => setNewGalleryUrlByField(e.target.value)}
                                      placeholder="Paste extra photo link (https://...)"
                                      className="h-8 flex-1 rounded-md border border-slate-300 bg-white px-2.5 text-[12px] text-slate-900"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const u = newGalleryUrlByField.trim();
                                        if (!u) return;
                                        const next = [...splitGallerySummary(draftVal), u];
                                        const joined = next.join("\n");
                                        dirtyInlineFieldsRef.current = {
                                          ...dirtyInlineFieldsRef.current,
                                          gallery_images: true,
                                        };
                                        draftValuesRef.current = {
                                          ...draftValuesRef.current,
                                          gallery_images: joined,
                                        };
                                        setDirtyInlineFields((p) => ({
                                          ...p,
                                          gallery_images: true,
                                        }));
                                        setDraftValues((p) => ({
                                          ...p,
                                          gallery_images: joined,
                                        }));
                                        setNewGalleryUrlByField("");
                                      }}
                                      className="rounded-md border border-slate-300 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                                    >
                                      + Add Photo
                                    </button>
                                  </div>
                                </div>
                              ) : isMultilineField ? (
                                <textarea
                                  rows={f.field === "marketing_description" ? 4 : 2}
                                  data-testid={`hub-woo-inline-edit-${globalSku}-${f.field}`}
                                  value={draftVal}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    dirtyInlineFieldsRef.current = { ...dirtyInlineFieldsRef.current, [f.field]: true };
                                    draftValuesRef.current = { ...draftValuesRef.current, [f.field]: val };
                                    setDirtyInlineFields((p) => ({ ...p, [f.field]: true }));
                                    setDraftValues((p) => ({
                                      ...p,
                                      [f.field]: val,
                                    }));
                                  }}
                                  placeholder={`Enter ${guidance.plainLabel.toLowerCase()}…`}
                                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[12px] leading-relaxed text-slate-900 focus:border-emerald-500 focus:outline-none"
                                />
                              ) : (
                                <input
                                  type="text"
                                  data-testid={`hub-woo-inline-edit-${globalSku}-${f.field}`}
                                  value={draftVal}
                                  maxLength={f.field === "seo_title" ? 60 : undefined}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    dirtyInlineFieldsRef.current = { ...dirtyInlineFieldsRef.current, [f.field]: true };
                                    draftValuesRef.current = { ...draftValuesRef.current, [f.field]: val };
                                    setDirtyInlineFields((p) => ({ ...p, [f.field]: true }));
                                    setDraftValues((p) => ({
                                      ...p,
                                      [f.field]: val,
                                    }));
                                  }}
                                  placeholder={
                                    f.needsFriendlyName
                                      ? "Enter a friendly customer-facing product name…"
                                      : `Enter ${guidance.plainLabel.toLowerCase()}…`
                                  }
                                  className="h-8 w-full rounded-md border border-slate-300 bg-white px-2.5 text-[12px] text-slate-900 focus:border-emerald-500 focus:outline-none"
                                />
                              )}
                            </div>
                          ) : null}

                          <details
                            data-testid={`hub-woo-guidance-${globalSku}-${f.field}`}
                            className="mt-2 rounded-md border border-slate-200/70 bg-slate-50/70 px-2.5 py-1.5 text-[11px] leading-relaxed text-slate-600"
                          >
                            <summary className="cursor-pointer list-none text-slate-700">
                              <span className="font-semibold text-slate-800">
                                Why it&apos;s recommended:{" "}
                              </span>
                              {guidance.whyRecommended}{" "}
                              <span className="ml-1 text-[10.5px] font-medium text-slate-600 underline">
                                What if I pick the other option?
                              </span>
                            </summary>
                            <p className="mt-1 border-t border-slate-200/60 pt-1">
                              <span className="font-semibold text-slate-800">
                                If you pick the other option:{" "}
                              </span>
                              {guidance.otherOptionConsequence}
                            </p>
                          </details>

                          {guidance.warningBanner ? (
                            <div
                              data-testid={`hub-woo-category-warning-${globalSku}-${f.field}`}
                              className={`mt-2 rounded-md border px-2.5 py-2 text-[11.5px] leading-relaxed ${
                                choice === "keep_hub"
                                  ? "border-rose-300 bg-rose-50 font-medium text-rose-950"
                                  : "border-amber-200 bg-amber-50 text-amber-950"
                              }`}
                            >
                              {guidance.warningBanner}
                            </div>
                          ) : null}

                          {f.field === "acf_meta_summary" ? (
                            <div className="mt-2 flex flex-wrap items-center gap-2">
                              {upgradeSummary?.statusNote ? (
                                <span
                                  data-testid={`hub-woo-upgrades-matched-${globalSku}`}
                                  className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-900"
                                >
                                  {upgradeSummary.statusNote}
                                </span>
                              ) : null}
                              <button
                                type="button"
                                onClick={() => setInlineAddonsOpen(true)}
                                data-testid={`hub-woo-card-edit-addons-${globalSku}-extra-fields`}
                                className="rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-900 hover:bg-indigo-100"
                              >
                                Edit Hub Add-Ons
                              </button>
                              {hasUnimportedWebsiteUpgrades ? (
                                <button
                                  type="button"
                                  disabled={importingUpgrades}
                                  onClick={() =>
                                    void handleQuickImportWebsiteUpgrades()
                                  }
                                  data-testid={`hub-woo-import-website-upgrades-${globalSku}-extra-fields`}
                                  className="rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50"
                                >
                                  {importingUpgrades
                                    ? "Adding Upgrades…"
                                    : "Add Website Upgrades to Hub"}
                                </button>
                              ) : null}
                            </div>
                          ) : null}

                          {showChoices || f.shouldGlowRecommend ? (
                            <div className="mt-2.5 flex flex-col gap-1.5">
                              <div className="flex flex-wrap gap-4">
                                <label className="flex items-center gap-1.5 text-[12px] font-medium text-slate-800">
                                  <input
                                    type="radio"
                                    name={`choice-${globalSku}-${f.field}`}
                                    data-testid={`keep-hub-${globalSku}-${f.field}`}
                                    checked={choice === "keep_hub"}
                                    onChange={() => handleSelectFieldChoice(f, "keep_hub")}
                                  />
                                  Use Hub
                                </label>
                                <label
                                  className={`flex items-center gap-1.5 text-[12px] font-medium ${
                                    f.acceptAllowed
                                      ? "text-slate-800"
                                      : "text-slate-600"
                                  }`}
                                >
                                  <input
                                    type="radio"
                                    name={`choice-${globalSku}-${f.field}`}
                                    data-testid={`accept-woo-${globalSku}-${f.field}`}
                                    disabled={!f.acceptAllowed}
                                    checked={choice === "accept_woo"}
                                    onChange={() => handleSelectFieldChoice(f, "accept_woo")}
                                  />
                                  {websiteChoiceLabel}
                                </label>
                                {showThirdLiveColumn ? (
                                  <label className="flex items-center gap-1.5 text-[12px] font-medium text-emerald-900">
                                    <input
                                      type="radio"
                                      name={`choice-${globalSku}-${f.field}`}
                                      data-testid={`accept-live-${globalSku}-${f.field}`}
                                      checked={choice === "accept_live"}
                                      onChange={() => handleSelectFieldChoice(f, "accept_live")}
                                    />
                                    Use Live Website (ccpatio.com)
                                  </label>
                                ) : null}
                                {f.recommendedChoice === "brand_default" ? (
                                  <label className="flex items-center gap-1.5 text-[12px] font-medium text-emerald-900">
                                    <input
                                      type="radio"
                                      name={`choice-${globalSku}-${f.field}`}
                                      data-testid={`accept-default-${globalSku}-${f.field}`}
                                      checked={choice === "custom"}
                                      onChange={() => handleSelectFieldChoice(f, "custom")}
                                    />
                                    Use Smart Pre-Fill
                                  </label>
                                ) : null}
                              </div>
                              {isDirty ? (
                                <p className="text-[11px] text-amber-800">
                                  Keeping your typed text — click <strong>Reset to Selected</strong> above if you want to discard manual edits.
                                </p>
                              ) : null}
                              {!f.acceptAllowed &&
                              guidance.useWooDisabledReason ? (
                                <p
                                  data-testid={`hub-woo-disabled-reason-${globalSku}-${f.field}`}
                                  className="text-[11px] font-medium text-amber-900"
                                >
                                  Why {websiteChoiceLabel} is turned off:{" "}
                                  {guidance.useWooDisabledReason}
                                </p>
                              ) : null}
                              {guidance.useHubDisabledReason ? (
                                <p
                                  data-testid={`hub-woo-hub-disabled-reason-${globalSku}-${f.field}`}
                                  className="text-[11px] font-medium text-amber-900"
                                >
                                  Why Use Hub is turned off:{" "}
                                  {guidance.useHubDisabledReason}
                                </p>
                              ) : null}
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>

                  {showingDiffsOnly && matchingFields.length > 0 ? (
                    <div className="flex items-center justify-between rounded-lg border border-dashed border-slate-200 bg-white/70 px-3 py-2 text-[11.5px] text-slate-600">
                      <span>
                        {matchingFields.length} matching item
                        {matchingFields.length === 1 ? "" : "s"} hidden to keep
                        scanning fast.
                      </span>
                      <button
                        type="button"
                        data-testid={`hub-woo-show-matching-${globalSku}`}
                        onClick={() => setFilterMode("all")}
                        className="font-semibold text-slate-800 underline hover:text-slate-950"
                      >
                        Show all {visibleFields.length} items
                      </button>
                    </div>
                  ) : null}

                  {selectedVariation && selectedVariationRow ? (
                    <div
                      data-testid={`hub-woo-variation-detail-${modalSku || globalSku}`}
                      className="overflow-hidden rounded-lg border border-indigo-200 bg-indigo-50/40 shadow-xs"
                    >
                      <div className="border-b border-indigo-200 bg-indigo-50 px-3.5 py-2">
                        <p className="text-[12.5px] font-semibold text-indigo-950">
                          Variation fields · {selectedVariation.label}
                        </p>
                        <p className="text-[11px] text-indigo-900/80">
                          Shared parent fields above stay the same for every size.
                          Sync pushes the parent listing plus all dirty variations together.
                        </p>
                      </div>
                      <dl className="grid gap-2 px-3.5 py-2.5 text-[11.5px] md:grid-cols-2">
                        <div className="rounded-md border border-slate-200 bg-white px-2.5 py-2">
                          <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                            Variation Price
                          </dt>
                          <dd className="mt-0.5 font-mono text-slate-900">
                            {selectedWooVariation?.regularPrice != null
                              ? `$${selectedWooVariation.regularPrice.toFixed(2)}`
                              : "—"}
                          </dd>
                        </div>
                        <div className="rounded-md border border-slate-200 bg-white px-2.5 py-2">
                          <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                            SKU mapping (woo_variation_id)
                          </dt>
                          <dd className="mt-0.5 font-mono text-slate-900">
                            {selectedVariation.sku ?? "—"}
                            {selectedVariation.wooVariationId != null
                              ? ` · #${selectedVariation.wooVariationId}`
                              : ""}
                          </dd>
                        </div>
                        <div className="rounded-md border border-slate-200 bg-white px-2.5 py-2">
                          <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                            Dimensions / Size
                          </dt>
                          <dd className="mt-0.5 text-slate-900">
                            Hub: {selectedVariationRow.hubSizeLabel ?? "—"}
                            <br />
                            Website: {selectedVariationRow.wooSizeLabel ?? "—"}
                          </dd>
                        </div>
                        <div className="rounded-md border border-slate-200 bg-white px-2.5 py-2">
                          <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                            Variation match status
                          </dt>
                          <dd className="mt-0.5 font-semibold uppercase tracking-wide text-slate-700">
                            {selectedVariationRow.status.replace("_", " ")}
                          </dd>
                        </div>
                      </dl>
                    </div>
                  ) : null}

                  {(discrepancy.variations?.length ?? 0) > 0 &&
                  (discrepancy.showVariationDropdown ||
                    (discrepancy.variationDiffCount ?? 0) > 0) ? (
                    <details
                      open={
                        (discrepancy.variationDiffCount ?? 0) > 0 ||
                        selectedVariationSku === HUB_WOO_ALL_VARIATIONS_SUMMARY
                      }
                      data-testid={`hub-woo-variations-${modalSku || globalSku}`}
                      className="overflow-hidden rounded-lg border border-[#CBD5E1] bg-white shadow-xs"
                    >
                      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 border-b border-[#CBD5E1] bg-[#F1F5F9] px-3.5 py-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[12.5px] font-semibold text-slate-900">
                            Size Variations
                          </span>
                          {(discrepancy.variationDiffCount ?? 0) > 0 ? (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                              {discrepancy.variationDiffCount} differ
                            </span>
                          ) : (
                            <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                              Match ({discrepancy.variations.length})
                            </span>
                          )}
                        </div>
                        <span className="text-[12px] font-medium text-slate-500">
                          Toggle
                        </span>
                      </summary>
                      <div className="px-3.5 py-2.5">
                        <ul className="space-y-1">
                          {discrepancy.variations.map((v, idx) => (
                            <li
                              key={`${v.hubSku ?? "h"}-${v.wooSku ?? "w"}-${idx}`}
                              data-testid={`hub-woo-variation-row-${modalSku || globalSku}-${idx}`}
                              data-status={v.status}
                              className="grid gap-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-1.5 text-[11px] md:grid-cols-3"
                            >
                              <span className="font-mono text-slate-800">
                                Hub: {v.hubSku ?? "—"}
                                {v.hubSizeLabel ? ` · ${v.hubSizeLabel}` : ""}
                              </span>
                              <span className="font-mono text-slate-800">
                                Website: {v.wooSku ?? "—"}
                                {v.wooSizeLabel ? ` · ${v.wooSizeLabel}` : ""}
                              </span>
                              <span className="font-semibold uppercase tracking-wide text-slate-600">
                                {v.status.replace("_", " ")}
                              </span>
                            </li>
                          ))}
                        </ul>
                        <p className="mt-1.5 text-[12px] text-slate-500">
                          Use Hub + Sync pushes Hub sizes to the website as one
                          parent update plus a variations batch. Use Website
                          records the website size set for undo; update Hub sizes
                          from Edit Details when needed.
                        </p>
                      </div>
                    </details>
                  ) : null}

                  {buyerOptionSections.length > 0 ? (
                    <details
                      open={
                        buyerOptionDiffCount > 0 && filterMode === "all"
                      }
                      data-testid={`hub-woo-buyer-options-${globalSku}`}
                      className="overflow-hidden rounded-lg border border-[#CBD5E1] bg-white shadow-xs"
                    >
                      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 border-b border-[#CBD5E1] bg-[#F1F5F9] px-3.5 py-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[12.5px] font-semibold text-slate-900">
                            Buyer selection options
                          </span>
                          {buyerOptionDiffCount > 0 ? (
                            <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800">
                              {buyerOptionDiffCount} differ
                            </span>
                          ) : (
                            <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                              All match ({buyerOptionSections.length})
                            </span>
                          )}
                        </div>
                        <span className="text-[12px] font-medium text-slate-500">
                          Frame colors, fabrics &amp; add-ons
                        </span>
                      </summary>
                      <ul className="space-y-2 px-3.5 py-2.5">
                        {displayedBuyerOptions.map((section) => (
                          <li
                            key={section.title}
                            data-testid={`hub-woo-buyer-option-${globalSku}`}
                            data-section={section.title}
                            className={`rounded-md border px-2.5 py-2 ${
                              section.differs
                                ? "border-rose-200/80 bg-rose-50/25"
                                : "border-slate-100 bg-slate-50/60"
                            }`}
                          >
                            <div className="mb-1 flex flex-wrap items-center gap-2">
                              <span className="text-[12px] font-semibold text-slate-900">
                                {section.title}
                              </span>
                              <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-900">
                                {section.recommendation}
                              </span>
                              {section.title === "Optional add-ons" ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => setInlineAddonsOpen(true)}
                                    data-testid={`hub-woo-card-edit-addons-${globalSku}-buyer-options`}
                                    className="rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10.5px] font-semibold text-indigo-900 hover:bg-indigo-100"
                                  >
                                    Edit Hub Add-Ons
                                  </button>
                                  {hasUnimportedWebsiteUpgrades ? (
                                    <button
                                      type="button"
                                      disabled={importingUpgrades}
                                      onClick={() =>
                                        void handleQuickImportWebsiteUpgrades()
                                      }
                                      data-testid={`hub-woo-import-website-upgrades-${globalSku}-buyer-options`}
                                      className="rounded-md border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50"
                                    >
                                      {importingUpgrades
                                        ? "Adding Upgrades…"
                                        : "Add Website Upgrades to Hub"}
                                    </button>
                                  ) : null}
                                </>
                              ) : null}
                            </div>
                            <p className="mb-1.5 text-[11px] text-slate-600">
                              {section.whyRecommended}
                            </p>
                            <div className="grid gap-2 md:grid-cols-2">
                              <div className="whitespace-pre-wrap break-words rounded border border-slate-200/80 bg-white px-2.5 py-2 text-[11.5px] leading-relaxed text-slate-800">
                                <span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-600">
                                  Hub
                                </span>
                                {section.hubValue}
                              </div>
                              <div className="whitespace-pre-wrap break-words rounded border border-slate-200/80 bg-white px-2.5 py-2 text-[11.5px] leading-relaxed text-slate-800">
                                <span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-600">
                                  Website
                                </span>
                                {section.wooValue}
                              </div>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}

                  {accordionSections.length > 0 ? (
                    <details
                      data-testid={`hub-woo-accordions-${globalSku}`}
                      className="overflow-hidden rounded-lg border border-[#CBD5E1] bg-white shadow-xs"
                    >
                      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 border-b border-[#CBD5E1] bg-[#F1F5F9] px-3.5 py-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[12.5px] font-semibold text-slate-900">
                            Bottom expandable sections
                          </span>
                          {accordionDiffCount > 0 ? (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                              {accordionDiffCount} to review
                            </span>
                          ) : (
                            <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                              All match ({accordionSections.length})
                            </span>
                          )}
                        </div>
                        <span className="text-[12px] font-medium text-slate-500">
                          Product Details, Care, Frames, Fabrics &amp; Dekton
                        </span>
                      </summary>
                      <ul className="space-y-1.5 px-3.5 py-2.5">
                        {displayedAccordions.map((section) => (
                          <details
                            key={section.title}
                            data-testid={`hub-woo-accordion-${globalSku}`}
                            data-section={section.title}
                            className={`rounded-md border px-2.5 py-1.5 ${
                              section.differs
                                ? "border-rose-200/80 bg-rose-50/25"
                                : "border-slate-100 bg-slate-50/60"
                            }`}
                          >
                            <summary className="cursor-pointer list-none">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[12px] font-semibold text-slate-900">
                                  {section.title}
                                </span>
                                <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-900">
                                  {section.recommendation}
                                </span>
                              </div>
                            </summary>
                            <p className="mt-1.5 text-[11px] text-slate-600">
                              {section.whyRecommended}
                            </p>
                            <div className="mt-1.5 grid gap-2 md:grid-cols-2">
                              <div className="whitespace-pre-wrap break-words rounded border border-slate-200/80 bg-white px-2.5 py-2 text-[11.5px] leading-relaxed text-slate-800">
                                <span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-600">
                                  Hub
                                </span>
                                {section.hubValue}
                              </div>
                              <div className="whitespace-pre-wrap break-words rounded border border-slate-200/80 bg-white px-2.5 py-2 text-[11.5px] leading-relaxed text-slate-800">
                                <span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-600">
                                  Website
                                </span>
                                {section.wooValue}
                              </div>
                            </div>
                          </details>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                </>
            </div>

            {syncFeedback ? (
              <div
                data-testid={`hub-woo-sync-feedback-${globalSku}`}
                data-tone={syncFeedback.tone}
                role={syncFeedback.tone === "error" ? "alert" : "status"}
                className={`border-t px-5 py-3 text-[12px] leading-relaxed ${
                  syncFeedback.tone === "success"
                    ? "border-emerald-200 bg-emerald-50 text-emerald-950"
                    : syncFeedback.tone === "warning"
                      ? "border-amber-200 bg-amber-50 text-amber-950"
                      : "border-rose-200 bg-rose-50 text-rose-950"
                }`}
              >
                <p className="font-semibold">{syncFeedback.title}</p>
                <p className="mt-0.5 text-[11.5px]">{syncFeedback.detail}</p>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[#CBD5E1] bg-[#F1F5F9] px-5 py-3">
              <button
                type="button"
                onClick={closeModal}
                data-testid={`hub-woo-modal-cancel-${globalSku}`}
                className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                {syncFeedback?.tone === "success" ? "Done" : "Cancel"}
              </button>
              <button
                type="button"
                data-testid={`save-hub-only-${globalSku}`}
                disabled={savingHubOnly || syncing}
                onClick={() => void runSync({ saveHubOnly: true })}
                className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
              >
                {savingHubOnly ? "Saving to Hub…" : "Save to Hub Only"}
              </button>
              {discrepancy.woo ? (
                <button
                  type="button"
                  data-testid={`sync-this-item-apply-${globalSku}`}
                  disabled={syncing || savingHubOnly}
                  onClick={() => void runSync({ saveHubOnly: false })}
                  className="rounded-xl bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                >
                  {syncing
                    ? "Applying & Syncing…"
                    : syncFeedback?.tone === "error" ||
                        syncFeedback?.tone === "warning"
                      ? "Retry Sync to Website"
                      : "Apply Choices & Sync to Website"}
                </button>
              ) : null}
            </div>
          </div>
        </div>
        {zoomPhoto ? (
          <div
            data-testid={`hub-woo-photo-lightbox-${globalSku}`}
            className="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-3 bg-slate-900/80 p-4"
            role="dialog"
            aria-modal="true"
            aria-label={zoomPhoto.label}
            onClick={() => setZoomPhoto(null)}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={zoomPhoto.url}
              alt={zoomPhoto.label}
              className="max-h-[82vh] max-w-[90vw] rounded-xl border border-white/20 bg-white object-contain shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            />
            <div className="flex items-center gap-3 text-xs text-white/90">
              <span>{zoomPhoto.label}</span>
              <button
                type="button"
                onClick={() => setZoomPhoto(null)}
                className="rounded-lg border border-white/30 bg-white/10 px-3 py-1 font-semibold text-white hover:bg-white/20"
              >
                Close
              </button>
            </div>
          </div>
        ) : null}
        {inlineAddonsOpen ? (
          <HubWooInlineAddonsModalPanel
            globalSku={globalSku}
            embedToken={embedToken}
            websiteExtraFields={discrepancy.woo?.acfMetaSummary ?? null}
            cachedWoo={discrepancy.woo}
            hasMissingWebsiteUpgrades={hasUnimportedWebsiteUpgrades}
            importingWebsiteUpgrades={importingUpgrades}
            onQuickImportWebsiteUpgrades={handleQuickImportWebsiteUpgrades}
            onDiscrepancyUpdated={(nextDisc, msg) => {
              setDiscrepancy(nextDisc);
              setInlineAddonsBanner(msg);
            }}
            onClose={() => setInlineAddonsOpen(false)}
            onToast={onToast}
          />
        ) : null}
        </>
      ) : null}
    </div>
  );
}

/** Compact 3D status: Preview 3D / AR when a .glb is stored, else Attach / Stage Media. */
const GuidedAssetUploadModal = dynamic(
  () => import("@/components/upload/GuidedAssetUploadModal"),
  { ssr: false },
);

export function Model3dCell({
  glbUrl,
  sku,
  onOpen,
  onAttached,
  onToast,
}: {
  glbUrl?: string | null;
  sku: string;
  onOpen?: () => void;
  /** Fired after a successful one-click .glb attach (SKU pre-filled from the row). */
  onAttached?: (sku: string) => void;
  onToast?: (msg: string) => void;
}) {
  const { embedToken } = useEmbedSession();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [guidedOpen, setGuidedOpen] = useState(false);

  async function attachGlb(file: File, sourceFiles?: File[]) {
    const lower = file.name.toLowerCase();
    if (!/\.glb$/.test(lower) && !lower.endsWith(".gltf")) {
      onToast?.("Choose a .glb file.");
      return;
    }
    if (lower.endsWith(".gltf")) {
      onToast?.("Upload a binary .glb (not .gltf).");
      return;
    }
    // Surgical: wrap human-readable .glb names onto the row SKU without a dead-end reject.
    const uploadFile =
      /^FIN-/i.test(file.name) || file.name.toUpperCase().startsWith(`${sku.toUpperCase()}.`)
        ? file
        : new File([file], `${sku}.glb`, {
            type: file.type || "model/gltf-binary",
          });
    setUploading(true);
    const res = await uploadEmbedAsset({
      embedToken,
      kind: "product_3d",
      slot: "glb",
      sku,
      file: uploadFile,
    });
    if (res.ok && sourceFiles?.length) {
      for (const srcFile of sourceFiles) {
        await uploadEmbedAsset({ embedToken, kind: "product_3d", slot: "source", sku, file: srcFile });
      }
    }
    setUploading(false);
    if (!res.ok) {
      onToast?.(res.error);
      return;
    }
    onToast?.(`${sku}: Interactive 3D Model attached`);
    onAttached?.(sku);
  }

  const attachControl = (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setGuidedOpen(true);
        }}
        disabled={uploading}
        title={`Guided 3D Upload (.obj or Interactive 3D) for ${sku}`}
        data-testid={`model-3d-attach-glb-${sku}`}
        className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border border-sky-500 bg-white px-2.5 py-1 text-[10px] font-bold text-sky-900 hover:bg-sky-50 disabled:opacity-50"
      >
        {uploading ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
        Attach / Upload .GLB
      </button>
      <input
        ref={inputRef}
        type="file"
        accept=".glb,model/gltf-binary"
        className="hidden"
        data-testid={`model-3d-attach-input-${sku}`}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void attachGlb(f);
        }}
      />
      {guidedOpen ? (
        <GuidedAssetUploadModal
          open
          onClose={() => setGuidedOpen(false)}
          productCode={sku}
          initialCategory="studio_3d_model"
          onConfirmUpload={async (result) => {
            if (result.category === "studio_3d_model") {
              await attachGlb(result.primaryFile, result.sourceFiles);
            } else if (result.category === "phone_ar_preview") {
              const res = await uploadEmbedAsset({ embedToken, kind: "product_3d", slot: "usdz", sku, file: result.primaryFile });
              onToast?.(res.ok ? `${sku}: Phone AR Preview File attached` : res.error);
              if (res.ok) onAttached?.(sku);
            } else if (result.category === "product_image") {
              const res = await uploadEmbedAsset({ embedToken, kind: "product_3d", slot: "poster", sku, file: result.primaryFile });
              onToast?.(res.ok ? `${sku}: Product photo attached` : res.error);
              if (res.ok) onAttached?.(sku);
            }
          }}
        />
      ) : null}
    </>
  );

  if (glbUrl) {
    return (
      <div className="flex flex-col items-start gap-1" data-testid={`model-3d-cell-${sku}`}>
        <a
          href={viewer3dHref(sku)}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          data-testid={`preview-3d-ar-${sku}`}
          className="whitespace-nowrap rounded-full border border-sky-400 bg-sky-50 px-2.5 py-1 text-[10px] font-bold text-sky-900 hover:bg-sky-100"
          title="Open photoreal 3D / AR viewer"
        >
          Preview 3D / AR
        </a>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpen?.();
          }}
          disabled={!onOpen}
          title="3D model uploaded — click to manage files"
          data-testid={`model-3d-ready-${sku}`}
          className="cursor-pointer whitespace-nowrap rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[10px] font-bold text-emerald-800 hover:bg-emerald-100"
        >
          3D .GLB Ready
        </button>
        {attachControl}
      </div>
    );
  }
  return (
    <div className="flex flex-col items-start gap-1" data-testid={`model-3d-cell-${sku}`}>
      {attachControl}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onOpen?.();
        }}
        disabled={!onOpen}
        title="Open 3D & Gallery Studio for this product"
        data-testid={`model-3d-add-${sku}`}
        className="cursor-pointer whitespace-nowrap rounded-full border border-dashed border-slate-400 bg-white px-2.5 py-1 text-[10px] font-semibold text-slate-700 hover:border-slate-900 hover:bg-slate-50 hover:text-slate-900"
      >
        + Stage Media / 3D
      </button>
    </div>
  );
}

export type Phase1Listing = EcommerceListing & {
  miaApproved?: boolean;
  miaApprovedAt?: string | null;
  wooSyncStatus?: WooSyncStatus;
  attributes?: Record<string, unknown> | null;
  /** Storefront launch cohort from ecommerce_listings.launch_phase. */
  launchPhase?: "phase_1" | "later" | string | null;
};

const VIEW_KEYS: Phase1PortalView[] = [
  "phase1_parents",
  "phase1_flat",
  "finishes_addons",
  "all_hub",
];

function wooDotClass(status: WooSyncStatus | undefined): string {
  return liveEcommerceSyncPresentation(status).dotClass;
}

function wooTitle(status: WooSyncStatus | undefined): string {
  return liveEcommerceSyncPresentation(status).title;
}

export function Phase1ViewSwitcher({
  view,
  onChange,
  approvedCount,
  totalSow,
}: {
  view: Phase1PortalView;
  onChange: (view: Phase1PortalView) => void;
  approvedCount: number;
  totalSow: number;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
        {PHASE1_LAUNCH_BANNER}
      </span>
      <span className="ml-auto rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800">
        Approved: {approvedCount} / {totalSow || 102}
      </span>
      <div className="flex w-full flex-wrap gap-2">
        {VIEW_KEYS.map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => onChange(key)}
            className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-all ${
              view === key
                ? "border-sky-600 bg-sky-600 text-white"
                : "border-slate-200 bg-white text-slate-600 hover:border-sky-300"
            }`}
          >
            {PHASE1_VIEW_LABELS[key]}
          </button>
        ))}
      </div>
    </div>
  );
}

export function Phase1FlatGrid({
  listings,
  onToggleMia,
  onPush,
  onSaveAluPrice,
  onRoundNearest5,
  onOpen3d,
  onToast,
  onLaunchPhaseChange,
  spotCheckOnly = false,
  qcNotesOnly = false,
  openQcSkus,
}: {
  listings: Phase1Listing[];
  onToggleMia: (sku: string, approved: boolean) => void;
  /** @deprecated Prefer Sync This Item — kept for callers that still pass Push. */
  onPush?: (sku: string) => void;
  onSaveAluPrice?: (listingId: string, price: string) => void;
  onRoundNearest5?: (listingId: string) => void;
  onOpen3d?: (sku: string, productName: string) => void;
  onToast?: (msg: string) => void;
  onLaunchPhaseChange?: (
    listingId: string,
    launchPhase: "phase_1" | "later",
  ) => void;
  spotCheckOnly?: boolean;
  /** When true, only rows with open Line-Item QC notes. */
  qcNotesOnly?: boolean;
  /** Uppercase SKUs known to have open QC notes (from staff_notes). */
  openQcSkus?: ReadonlySet<string>;
}) {
  void onPush;
  const [expanded, setExpanded] = useState<string | null>(null);
  const [draftPrices, setDraftPrices] = useState<Record<string, string>>({});
  const sorted = useMemo(() => {
    let filtered = spotCheckOnly
      ? listings.filter((l) =>
          needsMiaSpotCheck({
            globalSku: l.globalSku,
            attributes: l.attributes,
            wooSku: l.wooSku,
          }),
        )
      : listings;
    if (qcNotesOnly) {
      filtered = filtered.filter((l) => {
        const sku = l.globalSku.trim().toUpperCase();
        if (openQcSkus?.has(sku)) return true;
        return attributesHaveOpenQcNotes(l.attributes);
      });
    }
    return [...filtered].sort(
      (a, b) => a.sheetOrder - b.sheetOrder || a.globalSku.localeCompare(b.globalSku),
    );
  }, [listings, spotCheckOnly, qcNotesOnly, openQcSkus]);

  if (sorted.length === 0) {
    return (
      <div
        data-testid="phase1-flat-empty"
        className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-10 text-center"
      >
        <p className="text-sm font-semibold text-slate-900">
          {qcNotesOnly
            ? "No open QC notes in this view"
            : spotCheckOnly
              ? "No Mia spot-check rows in this view"
              : "No catalog rows to show"}
        </p>
        <p className="mt-2 text-xs text-slate-600">
          {qcNotesOnly
            ? "Clear the Open QC Notes filter or add a note inside Edit Details."
            : spotCheckOnly
              ? "Clear the Mia spot-check filter or open Edit Details on a parent SKU to review family, size, arm, and L/R pricing."
              : "Switch Phase 1 views, clear filters, or open Edit Details to confirm variation and aluminum website pricing."}
        </p>
      </div>
    );
  }

  return (
    <div className="overflow-auto rounded-2xl border border-slate-200 bg-white">
      <table className="min-w-full text-left text-xs">
        <thead className="sticky top-0 bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
          <tr>
            <th className="px-2 py-2">#</th>
            <th className="px-2 py-2">Collection</th>
            <th className="px-2 py-2">Product & Size</th>
            <th className="px-2 py-2">Woo SKU</th>
            <th className="px-2 py-2">Frame / Pricing Rule</th>
            <th className="px-2 py-2">Website Price (Aluminum)</th>
            <th className="px-2 py-2">Sale</th>
            <th className="px-2 py-2">Dims</th>
            <th className="px-2 py-2">Weight</th>
            <th className="px-2 py-2">Mia</th>
            <th className="px-2 py-2">Woo</th>
            <th className="px-2 py-2">3D</th>
            <th className="px-2 py-2" />
          </tr>
        </thead>
        <tbody>
          {sorted.map((row, idx) => {
            const weight = row.hubWeight ? Number(row.hubWeight) : 0;
            const ship = shippingClassFromLb(Number.isFinite(weight) ? weight : 0);
            const dims = [row.hubLength, row.hubDepth, row.hubHeight]
              .filter(Boolean)
              .join(" × ");
            const policy = classifyFramePolicy({
              globalSku: row.globalSku,
              isThirdParty: Boolean(row.thirdParty),
              attributes: row.attributes,
            });
            const aluVal = row.aluminumMsrpValue ?? row.msrpValue;
            const flag = readPriceReviewFlag(row.attributes);
            const needsCheck = needsMiaSpotCheck({
              globalSku: row.globalSku,
              attributes: row.attributes,
              wooSku: row.wooSku,
            });
            const hasOpenQc =
              openQcSkus?.has(row.globalSku.trim().toUpperCase()) ||
              attributesHaveOpenQcNotes(row.attributes);
            const draft =
              draftPrices[row.id] ??
              (aluVal != null ? aluVal.toFixed(2) : "");
            const steelTip =
              row.msrpValue != null
                ? `Steel MSRP (reference only): $${row.msrpValue.toFixed(2)} — disregard for website`
                : "Steel MSRP unavailable";
            return (
              <tr
                key={row.id}
                className={`border-t border-slate-100 hover:bg-slate-50/80 ${
                  needsCheck ? "bg-amber-50/70" : ""
                }`}
                data-testid={`live-row-${row.globalSku}`}
                data-price-review={flag ?? undefined}
                data-has-qc-note={hasOpenQc ? "true" : undefined}
              >
                <td className="px-2 py-2 tabular-nums text-slate-600">{idx + 1}</td>
                <td className="px-2 py-2 text-slate-600">{row.collectionLabel}</td>
                <td className="px-2 py-2 font-medium text-slate-800">
                  <button
                    type="button"
                    className="text-left hover:underline"
                    onClick={() => setExpanded(expanded === row.id ? null : row.id)}
                    title={steelTip}
                  >
                    {row.productName}
                  </button>
                  {flag === PRICE_REVIEW_MISSING ? (
                    <span className="ml-2 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800">
                      Missing from Mia PDF
                    </span>
                  ) : null}
                  {flag === PRICE_REVIEW_ODD ? (
                    <span
                      className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900"
                      title="Mia PDF raw price vs rounded $0/$5 website figure"
                    >
                      {(() => {
                        const raw =
                          typeof row.attributes?.mia_pdf_raw_price === "number"
                            ? row.attributes.mia_pdf_raw_price
                            : typeof row.attributes?.mia_pdf_price === "number"
                              ? row.attributes.mia_pdf_price
                              : null;
                        // Prefer Mia's manual $0/$5 target when stamped; else nearest-$5 of raw.
                        const stamped =
                          typeof row.attributes?.mia_pdf_suggested_price === "number"
                            ? row.attributes.mia_pdf_suggested_price
                            : null;
                        const rounded =
                          stamped ??
                          (raw != null ? suggestedNearest5(Number(raw)) : null) ??
                          (aluVal != null ? suggestedNearest5(aluVal) : null);
                        if (raw != null && rounded != null) {
                          return `Odd $ in PDF — raw $${Number(raw).toLocaleString("en-US")} → round $${Number(rounded).toLocaleString("en-US")}`;
                        }
                        return "Odd $ in PDF — Needs Mia Spot-Check";
                      })()}
                    </span>
                  ) : null}
                  {hasOpenQc ? (
                    <span
                      className="ml-2 inline-flex items-center rounded-full border border-sky-300 bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-900"
                      title="Open Line-Item QC note(s) — open Edit Details to review"
                      data-testid={`live-row-qc-note-${row.globalSku}`}
                    >
                      QC note
                    </span>
                  ) : null}
                  {expanded === row.id ? (
                    <p
                      className="mt-1 text-[10px] text-slate-500"
                      title={steelTip}
                      data-testid={`phase1-variation-clarity-${row.globalSku}`}
                    >
                      {row.thirdParty ? "Resale" : "Make"} · ship {ship}
                      {row.collectionLabel ? ` · Family ${row.collectionLabel}` : ""}
                      {row.hubArmHeight ? ` · Arm ${row.hubArmHeight}` : ""}
                      {row.hubSitHeight ? ` · Seat ${row.hubSitHeight}` : ""}
                      {aluVal != null
                        ? ` · Aluminum website $${aluVal.toFixed(2)}`
                        : " · Aluminum website price missing"}
                      {row.msrpValue != null
                        ? ` · Steel ref $${row.msrpValue.toFixed(2)}`
                        : ""}
                    </p>
                  ) : null}
                </td>
                <td className="px-2 py-2 font-mono text-[11px]">{row.globalSku}</td>
                <td className="px-2 py-2">
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                    {framePolicyBadge(policy)}
                  </span>
                </td>
                <td className="px-2 py-2">
                  <div className="flex items-center gap-1">
                    {onSaveAluPrice ? (
                      <input
                        className={`w-28 rounded border px-1.5 py-1 font-mono text-[12px] font-semibold text-slate-900 ${
                          needsCheck ? "border-amber-400 bg-amber-50" : "border-slate-300"
                        }`}
                        value={draft}
                        onChange={(e) =>
                          setDraftPrices((prev) => ({ ...prev, [row.id]: e.target.value }))
                        }
                        onBlur={() => {
                          if (draft && draft !== (aluVal != null ? aluVal.toFixed(2) : "")) {
                            onSaveAluPrice(row.id, draft);
                          }
                        }}
                        aria-label={`Website Price (Aluminum) for ${row.globalSku}`}
                        title={steelTip}
                        data-testid={`website-price-${row.globalSku}`}
                      />
                    ) : (
                      <span
                        className="font-semibold tabular-nums text-slate-900"
                        title={steelTip}
                      >
                        {row.aluminumMsrp ?? row.msrp}
                      </span>
                    )}
                    {flag === PRICE_REVIEW_ODD && onRoundNearest5 && aluVal != null ? (
                      <button
                        type="button"
                        data-testid={`round-nearest5-${row.globalSku}`}
                        onClick={() => onRoundNearest5(row.id)}
                        className="rounded border border-amber-400 bg-white px-1.5 py-1 text-[10px] font-semibold text-amber-900 hover:bg-amber-100"
                        title={`Round to $${suggestedNearest5(aluVal).toFixed(0)}`}
                      >
                        Round to Nearest $5
                      </button>
                    ) : null}
                  </div>
                </td>
                <td className="px-2 py-2">{row.salePrice ?? "—"}</td>
                <td className="px-2 py-2">{dims || "—"}</td>
                <td className="px-2 py-2">{row.hubWeight ? `${row.hubWeight} lb` : "—"}</td>
                <td className="px-2 py-2">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(row.miaApproved)}
                    onClick={() => onToggleMia(row.globalSku, !row.miaApproved)}
                    className={`h-5 w-9 rounded-full p-0.5 ${
                      row.miaApproved ? "bg-emerald-600" : "bg-slate-200"
                    }`}
                    title="Mia Approved"
                  >
                    <span
                      className={`block h-4 w-4 rounded-full bg-white transition ${
                        row.miaApproved ? "translate-x-4" : ""
                      }`}
                    />
                  </button>
                </td>
                <td className="px-2 py-2">
                  <span
                    title={wooTitle(row.wooSyncStatus)}
                    data-testid={`phase1-ecom-sync-${row.globalSku}`}
                    data-sync-state={liveEcommerceSyncPresentation(row.wooSyncStatus).state}
                    className={`inline-block h-3 w-3 rounded-full ${wooDotClass(row.wooSyncStatus)}`}
                  />
                </td>
                <td className="px-2 py-2">
                  <Model3dCell
                    glbUrl={row.model3dGlbUrl}
                    sku={row.wooSku}
                    onOpen={onOpen3d ? () => onOpen3d(row.wooSku, row.productName) : undefined}
                  />
                </td>
                <td className="px-2 py-2">
                  <div className="flex flex-col items-start gap-1">
                    <button
                      type="button"
                      data-testid={`toggle-phase1-${row.globalSku}`}
                      title={
                        isPhase1Launch(row.launchPhase)
                          ? "Remove from Phase 1 Launch"
                          : "Assign to Phase 1 Launch"
                      }
                      onClick={async () => {
                        const result = await toggleListingLaunchPhaseAction({
                          globalSku: row.globalSku,
                          listingId: row.id,
                        });
                        if (!result.ok) {
                          onToast?.(result.error);
                          return;
                        }
                        onLaunchPhaseChange?.(row.id, result.launchPhase);
                        onToast?.(
                          `${row.globalSku} → ${launchPhaseLabel(result.launchPhase)}`,
                        );
                      }}
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold border ${
                        isPhase1Launch(row.launchPhase)
                          ? "border-emerald-400 bg-emerald-50 text-emerald-900"
                          : "border-slate-300 bg-white text-slate-700"
                      }`}
                    >
                      {launchPhaseLabel(row.launchPhase)}
                    </button>
                    <details
                      className="w-full"
                      data-testid={`phase1-row-advanced-${row.globalSku}`}
                    >
                      <summary className="cursor-pointer text-[10px] font-semibold text-slate-600">
                        Advanced / Hub vs Woo
                      </summary>
                      <div className="mt-1">
                        <HubWooRowSyncControls
                          globalSku={row.globalSku}
                          onToast={onToast}
                          compact
                          wooSyncStatus={row.wooSyncStatus}
                          attributes={row.attributes ?? null}
                        />
                      </div>
                    </details>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Hub add-on create / remove / assign panel for Mia & CC Patio ops.
 * Distinct from Finish FAB/PWD/DKT workflows — pillows/covers/upgrades only.
 * Every mutation is audited via ecommerce/actions.ts → portal_audit_log.
 */
export function Phase1AddonsManager({
  listings = [],
  onToast,
}: {
  listings?: Array<Pick<Phase1Listing, "id" | "globalSku" | "productName" | "assignedAddons">>;
  onToast?: (msg: string) => void;
}) {
  const { embedToken } = useEmbedSession();
  const [addons, setAddons] = useState<StorefrontAddonView[]>([]);
  const [loading, setLoading] = useState(false);
  const [busySku, setBusySku] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [newSku, setNewSku] = useState("");
  const [newName, setNewName] = useState("");
  const [newPrice, setNewPrice] = useState("0");
  const [newDesc, setNewDesc] = useState("");
  const [newMode, setNewMode] = useState<"flat" | "per_arm">("flat");
  const [newImage, setNewImage] = useState("");
  const [newGlb, setNewGlb] = useState("");
  const [newUsdz, setNewUsdz] = useState("");
  const [newArchs, setNewArchs] = useState<string[]>(["seating"]);
  const [assignSku, setAssignSku] = useState("");
  const [assignAddonSkus, setAssignAddonSkus] = useState<string[]>([]);
  const [editSku, setEditSku] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<{
    displayName: string;
    description: string;
    priceDelta: string;
    pricingMode: "flat" | "per_arm";
    applicableArchetypes: string[];
    imageUrl: string;
    model3dGlbUrl: string;
    model3dUsdzUrl: string;
    isActive: boolean;
  } | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    const res = await listStorefrontAddonsAction(embedToken).catch(() => null);
    setLoading(false);
    if (res?.ok) setAddons(res.addons);
  }, [embedToken]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const activeAddons = addons.filter(
    (a) => a.isActive && !isRemovedStorefrontAddon(a.addonSku),
  );
  const visibleAddons = addons.filter((a) => !isRemovedStorefrontAddon(a.addonSku));

  function openEdit(addon: StorefrontAddonView) {
    setEditSku(addon.addonSku);
    setEditDraft({
      displayName: addon.displayName,
      description: addon.description,
      priceDelta: addon.priceDelta.toFixed(2),
      pricingMode: addon.pricingMode === "per_arm" ? "per_arm" : "flat",
      applicableArchetypes: [...addon.applicableArchetypes],
      imageUrl: addon.imageUrl ?? "",
      model3dGlbUrl: addon.model3dGlbUrl ?? "",
      model3dUsdzUrl: addon.model3dUsdzUrl ?? "",
      isActive: addon.isActive,
    });
  }

  function toggleAssignAddon(sku: string) {
    setAssignAddonSkus((prev) =>
      prev.includes(sku) ? prev.filter((s) => s !== sku) : [...prev, sku],
    );
  }

  return (
    <section
      data-testid="phase1-addons-manager"
      className="overflow-hidden rounded-2xl border border-[#CBD5E1] bg-white shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#CBD5E1] bg-[#F1F5F9] px-4 py-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            Storefront Add-Ons — Create / Edit / Remove / Assign
          </h3>
          <p className="mt-0.5 text-[12px] text-slate-500">
            Separate from Finishes (FAB / PWD / DKT). Only Hub-assigned add-ons
            push to WooCommerce (`_ccpatio_addons_exclusive`). Edit image + 3D
            URLs here; every change is undoable in Activity Log.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            data-testid="phase1-addons-refresh"
            onClick={() => void refresh()}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
          >
            {loading ? "Loading…" : "Refresh"}
          </button>
          <button
            type="button"
            data-testid="phase1-addons-new-toggle"
            onClick={() => setNewOpen((v) => !v)}
            className="rounded-lg bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-slate-800"
          >
            {newOpen ? "Cancel" : "+ New Add-On"}
          </button>
        </div>
      </div>

      <div className="space-y-4 p-4">

      {newOpen ? (
        <div
          data-testid="phase1-addons-create-form"
          className="grid gap-2 rounded-xl border border-sky-200 bg-sky-50/40 p-3 sm:grid-cols-2"
        >
          <label className="text-[10px] font-semibold uppercase text-slate-700">
            Add-On SKU
            <input
              value={newSku}
              onChange={(e) => setNewSku(e.target.value.toUpperCase())}
              placeholder="ADD-NEW-OPT"
              data-testid="phase1-addons-new-sku"
              className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs"
            />
          </label>
          <label className="text-[10px] font-semibold uppercase text-slate-700">
            Display name
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              data-testid="phase1-addons-new-name"
              className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
            />
          </label>
          <label className="text-[10px] font-semibold uppercase text-slate-700">
            Price delta ($)
            <input
              value={newPrice}
              onChange={(e) => setNewPrice(e.target.value)}
              inputMode="decimal"
              data-testid="phase1-addons-new-price"
              className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs"
            />
          </label>
          <label className="text-[10px] font-semibold uppercase text-slate-700">
            Pricing mode
            <select
              value={newMode}
              onChange={(e) =>
                setNewMode(e.target.value === "per_arm" ? "per_arm" : "flat")
              }
              data-testid="phase1-addons-new-pricing-mode"
              className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
            >
              {STOREFRONT_ADDON_PRICING_MODES.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          <label className="text-[10px] font-semibold uppercase text-slate-700 sm:col-span-2">
            Helper text
            <input
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              data-testid="phase1-addons-new-desc"
              className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
            />
          </label>
          <label className="text-[10px] font-semibold uppercase text-slate-700">
            Image URL
            <input
              value={newImage}
              onChange={(e) => setNewImage(e.target.value)}
              data-testid="phase1-addons-new-image"
              placeholder="https://…"
              className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="text-[10px] font-semibold uppercase text-slate-700">
            3D .glb URL
            <input
              value={newGlb}
              onChange={(e) => setNewGlb(e.target.value)}
              data-testid="phase1-addons-new-glb"
              placeholder="https://….glb"
              className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="text-[10px] font-semibold uppercase text-slate-700 sm:col-span-2">
            AR .usdz URL
            <input
              value={newUsdz}
              onChange={(e) => setNewUsdz(e.target.value)}
              data-testid="phase1-addons-new-usdz"
              placeholder="https://….usdz"
              className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1.5 font-mono text-[11px]"
            />
          </label>
          <div className="sm:col-span-2">
            <p className="text-[10px] font-semibold uppercase text-slate-700">Archetypes</p>
            <div className="mt-1 flex flex-wrap gap-2">
              {STOREFRONT_ADDON_ARCHETYPES.map((arch) => {
                const on = newArchs.includes(arch);
                return (
                  <button
                    key={arch}
                    type="button"
                    data-testid={`phase1-addons-new-arch-${arch}`}
                    onClick={() =>
                      setNewArchs((prev) =>
                        on ? prev.filter((a) => a !== arch) : [...prev, arch],
                      )
                    }
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                      on
                        ? "border-sky-600 bg-sky-600 text-white"
                        : "border-slate-300 bg-white text-slate-700"
                    }`}
                  >
                    {arch}
                  </button>
                );
              })}
            </div>
          </div>
          <button
            type="button"
            data-testid="phase1-addons-create-submit"
            disabled={busySku === "__create__"}
            onClick={() => {
              void (async () => {
                setBusySku("__create__");
                const res = await createStorefrontAddonAction({
                  addonSku: newSku,
                  displayName: newName,
                  description: newDesc,
                  priceDelta: newPrice,
                  applicableArchetypes: newArchs,
                  pricingMode: newMode,
                  imageUrl: newImage || null,
                  model3dGlbUrl: newGlb || null,
                  model3dUsdzUrl: newUsdz || null,
                  embedToken,
                });
                setBusySku(null);
                if (!res.ok) {
                  onToast?.(res.error);
                  return;
                }
                setAddons((prev) => {
                  const without = prev.filter((a) => a.addonSku !== res.addon.addonSku);
                  return [...without, res.addon].sort(
                    (a, b) => a.sortOrder - b.sortOrder || a.addonSku.localeCompare(b.addonSku),
                  );
                });
                setNewOpen(false);
                setNewSku("");
                setNewName("");
                setNewPrice("0");
                setNewDesc("");
                setNewImage("");
                setNewGlb("");
                setNewUsdz("");
                onToast?.(`Created add-on ${res.addon.addonSku}`);
              })();
            }}
            className="rounded-lg bg-emerald-700 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 sm:col-span-2"
          >
            {busySku === "__create__" ? "Creating…" : "Create Add-On"}
          </button>
        </div>
      ) : null}

      <div className="overflow-auto rounded-xl border border-slate-200">
        <table className="min-w-full text-left text-xs">
          <thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
            <tr>
              <th className="px-2 py-2">SKU</th>
              <th className="px-2 py-2">Name</th>
              <th className="px-2 py-2">Price</th>
              <th className="px-2 py-2">Active</th>
              <th className="px-2 py-2">Media</th>
              <th className="px-2 py-2">Archetypes</th>
              <th className="px-2 py-2" />
            </tr>
          </thead>
          <tbody>
            {visibleAddons.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                  No storefront add-ons yet.
                </td>
              </tr>
            ) : (
              visibleAddons.map((addon) => (
                <tr
                  key={addon.addonSku}
                  data-testid={`phase1-addon-row-${addon.addonSku}`}
                  className={`border-t border-slate-100 ${addon.isActive ? "" : "bg-slate-50/80 opacity-80"}`}
                >
                  <td className="px-2 py-2 font-mono text-[11px]">{addon.addonSku}</td>
                  <td className="px-2 py-2 font-medium text-slate-800">{addon.displayName}</td>
                  <td className="px-2 py-2 font-mono">
                    +${addon.priceDelta.toFixed(2)}
                    {addon.pricingMode === "per_arm" ? " /arm" : ""}
                  </td>
                  <td className="px-2 py-2">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={addon.isActive}
                      data-testid={`phase1-addon-active-toggle-${addon.addonSku}`}
                      disabled={busySku === `__active__${addon.addonSku}`}
                      onClick={() => {
                        void (async () => {
                          setBusySku(`__active__${addon.addonSku}`);
                          const res = await setStorefrontAddonActiveAction({
                            addonSku: addon.addonSku,
                            isActive: !addon.isActive,
                            embedToken,
                          });
                          setBusySku(null);
                          if (!res.ok) {
                            onToast?.(res.error);
                            return;
                          }
                          setAddons((prev) =>
                            prev.map((a) =>
                              a.addonSku === addon.addonSku ? res.addon : a,
                            ),
                          );
                          onToast?.(
                            res.addon.isActive
                              ? `Activated ${addon.addonSku}`
                              : `Deactivated ${addon.addonSku} (hidden from Woo)`,
                          );
                        })();
                      }}
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        addon.isActive
                          ? "bg-emerald-100 text-emerald-900"
                          : "bg-slate-200 text-slate-700"
                      }`}
                    >
                      {addon.isActive ? "Active" : "Hidden"}
                    </button>
                  </td>
                  <td className="px-2 py-2 text-[10px] text-slate-600">
                    {addon.imageUrl ? "img" : "—"}
                    {addon.model3dGlbUrl ? " · glb" : ""}
                    {addon.model3dUsdzUrl ? " · usdz" : ""}
                  </td>
                  <td className="px-2 py-2 text-slate-600">
                    {addon.applicableArchetypes.join(", ") || "—"}
                  </td>
                  <td className="px-2 py-2 text-right">
                    <div className="flex flex-wrap justify-end gap-1">
                      <button
                        type="button"
                        data-testid={`phase1-addon-edit-${addon.addonSku}`}
                        onClick={() => openEdit(addon)}
                        className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold text-slate-800 hover:bg-slate-50"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        data-testid={`phase1-addon-remove-${addon.addonSku}`}
                        disabled={busySku === addon.addonSku}
                        onClick={() => {
                          void (async () => {
                            if (
                              !window.confirm(
                                `Remove add-on ${addon.addonSku}? It will be deactivated and unassigned from all products (undoable in Activity Log).`,
                              )
                            ) {
                              return;
                            }
                            setBusySku(addon.addonSku);
                            const res = await removeStorefrontAddonAction({
                              addonSku: addon.addonSku,
                              embedToken,
                            });
                            setBusySku(null);
                            if (!res.ok) {
                              onToast?.(res.error);
                              return;
                            }
                            setAddons((prev) =>
                              prev.map((a) =>
                                a.addonSku === addon.addonSku ? res.addon : a,
                              ),
                            );
                            onToast?.(
                              `Removed ${addon.addonSku} (unassigned from ${res.unassignedCount} product(s))`,
                            );
                          })();
                        }}
                        className="rounded-lg border border-rose-300 bg-white px-2 py-1 text-[10px] font-semibold text-rose-800 hover:bg-rose-50 disabled:opacity-50"
                      >
                        {busySku === addon.addonSku ? "Removing…" : "Remove"}
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {editSku && editDraft ? (
        <div
          data-testid={`phase1-addon-edit-form-${editSku}`}
          className="grid gap-2 rounded-xl border border-emerald-200 bg-emerald-50/40 p-3 sm:grid-cols-2"
        >
          <p className="sm:col-span-2 text-[11px] font-semibold text-slate-800">
            Edit {editSku}{" "}
            <span className="font-normal text-slate-500">(SKU immutable)</span>
          </p>
          <label className="sm:col-span-2 flex items-center gap-2 text-[11px] font-semibold text-slate-800">
            <input
              type="checkbox"
              checked={editDraft.isActive}
              onChange={(e) =>
                setEditDraft((d) => (d ? { ...d, isActive: e.target.checked } : d))
              }
              data-testid={`phase1-addon-edit-active-${editSku}`}
            />
            Active on storefront (included in Woo `_ccpatio_addons_json` when assigned)
          </label>
          <label className="text-[10px] font-semibold uppercase text-slate-700">
            Display name
            <input
              value={editDraft.displayName}
              onChange={(e) =>
                setEditDraft((d) => (d ? { ...d, displayName: e.target.value } : d))
              }
              data-testid={`phase1-addon-edit-name-${editSku}`}
              className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
            />
          </label>
          <label className="text-[10px] font-semibold uppercase text-slate-700">
            Price delta ($)
            <input
              value={editDraft.priceDelta}
              onChange={(e) =>
                setEditDraft((d) => (d ? { ...d, priceDelta: e.target.value } : d))
              }
              data-testid={`phase1-addon-edit-price-${editSku}`}
              className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs"
            />
          </label>
          <label className="text-[10px] font-semibold uppercase text-slate-700">
            Pricing mode
            <select
              value={editDraft.pricingMode}
              onChange={(e) =>
                setEditDraft((d) =>
                  d
                    ? {
                        ...d,
                        pricingMode:
                          e.target.value === "per_arm" ? "per_arm" : "flat",
                      }
                    : d,
                )
              }
              data-testid={`phase1-addon-edit-pricing-mode-${editSku}`}
              className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
            >
              {STOREFRONT_ADDON_PRICING_MODES.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          <label className="text-[10px] font-semibold uppercase text-slate-700">
            Description
            <input
              value={editDraft.description}
              onChange={(e) =>
                setEditDraft((d) => (d ? { ...d, description: e.target.value } : d))
              }
              data-testid={`phase1-addon-edit-desc-${editSku}`}
              className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
            />
          </label>
          <label className="text-[10px] font-semibold uppercase text-slate-700">
            Image URL
            <input
              value={editDraft.imageUrl}
              onChange={(e) =>
                setEditDraft((d) => (d ? { ...d, imageUrl: e.target.value } : d))
              }
              data-testid={`phase1-addon-edit-image-${editSku}`}
              className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="text-[10px] font-semibold uppercase text-slate-700">
            3D .glb URL
            <input
              value={editDraft.model3dGlbUrl}
              onChange={(e) =>
                setEditDraft((d) =>
                  d ? { ...d, model3dGlbUrl: e.target.value } : d,
                )
              }
              data-testid={`phase1-addon-edit-glb-${editSku}`}
              className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="text-[10px] font-semibold uppercase text-slate-700 sm:col-span-2">
            AR .usdz URL
            <input
              value={editDraft.model3dUsdzUrl}
              onChange={(e) =>
                setEditDraft((d) =>
                  d ? { ...d, model3dUsdzUrl: e.target.value } : d,
                )
              }
              data-testid={`phase1-addon-edit-usdz-${editSku}`}
              className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1.5 font-mono text-[11px]"
            />
          </label>
          <div className="sm:col-span-2">
            <p className="text-[10px] font-semibold uppercase text-slate-700">Archetypes</p>
            <div className="mt-1 flex flex-wrap gap-2">
              {STOREFRONT_ADDON_ARCHETYPES.map((arch) => {
                const on = editDraft.applicableArchetypes.includes(arch);
                return (
                  <button
                    key={arch}
                    type="button"
                    data-testid={`phase1-addon-edit-arch-${editSku}-${arch}`}
                    onClick={() =>
                      setEditDraft((d) =>
                        d
                          ? {
                              ...d,
                              applicableArchetypes: on
                                ? d.applicableArchetypes.filter((a) => a !== arch)
                                : [...d.applicableArchetypes, arch],
                            }
                          : d,
                      )
                    }
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                      on
                        ? "border-emerald-700 bg-emerald-700 text-white"
                        : "border-slate-300 bg-white text-slate-700"
                    }`}
                  >
                    {arch}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="flex gap-2 sm:col-span-2">
            <button
              type="button"
              data-testid={`phase1-addon-edit-save-${editSku}`}
              disabled={busySku === `__edit__${editSku}`}
              onClick={() => {
                void (async () => {
                  if (!editDraft || !editSku) return;
                  setBusySku(`__edit__${editSku}`);
                  const res = await updateStorefrontAddonAction({
                    addonSku: editSku,
                    displayName: editDraft.displayName,
                    description: editDraft.description,
                    priceDelta: editDraft.priceDelta,
                    pricingMode: editDraft.pricingMode,
                    applicableArchetypes: editDraft.applicableArchetypes,
                    imageUrl: editDraft.imageUrl || null,
                    model3dGlbUrl: editDraft.model3dGlbUrl || null,
                    model3dUsdzUrl: editDraft.model3dUsdzUrl || null,
                    isActive: editDraft.isActive,
                    embedToken,
                  });
                  setBusySku(null);
                  if (!res.ok) {
                    onToast?.(res.error);
                    return;
                  }
                  setAddons((prev) =>
                    prev.map((a) => (a.addonSku === editSku ? res.addon : a)),
                  );
                  setEditSku(null);
                  setEditDraft(null);
                  onToast?.(`Saved add-on ${res.addon.addonSku}`);
                })();
              }}
              className="rounded-lg bg-emerald-700 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              Save Changes
            </button>
            <button
              type="button"
              data-testid={`phase1-addon-edit-cancel-${editSku}`}
              onClick={() => {
                setEditSku(null);
                setEditDraft(null);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-700"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      <div
        data-testid="phase1-addons-assign-panel"
        className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3"
      >
        <p className="text-[11px] text-slate-600">
          Assign with a single multi-select control (checkboxes). No dropdown + checkbox
          conflict — select one or more active add-ons, then Assign / Unassign.
        </p>
        <label className="text-[10px] font-semibold uppercase text-slate-700">
          Product FIN-*
          <input
            list="phase1-addon-assign-skus"
            value={assignSku}
            onChange={(e) => setAssignSku(e.target.value.toUpperCase())}
            data-testid="phase1-addons-assign-sku"
            className="mt-0.5 w-full max-w-md rounded border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs"
          />
          <datalist id="phase1-addon-assign-skus">
            {listings.map((l) => (
              <option key={l.id} value={l.globalSku}>
                {l.productName}
              </option>
            ))}
          </datalist>
        </label>
        {(() => {
          const target = listings.find(
            (l) => l.globalSku.toUpperCase() === assignSku.trim().toUpperCase(),
          );
          const cover = target?.assignedAddons?.find(
            (e) => e.addonSku.toUpperCase() === WEATHER_PROOF_COVER_ADDON_SKU,
          );
          if (!cover || (cover.priceOverride == null && !cover.options?.length)) return null;
          return (
            <p
              data-testid="phase1-addons-staged-cover"
              className="rounded border border-amber-200 bg-amber-50/60 px-2 py-1 text-[11px] text-slate-700"
            >
              <span className="font-mono">{WEATHER_PROOF_COVER_ADDON_SKU}</span>{" "}
              {cover.enabled ? "on" : "staged · off"}
              {cover.priceOverride != null ? ` · +$${cover.priceOverride.toFixed(2)}` : ""}
              {cover.options?.length
                ? ` · ${cover.requiredChoiceLabel ?? "Choice"}: ${cover.options.join(" / ")}`
                : ""}
              {cover.qboItemSku ? ` · ${cover.qboItemSku}` : ""} — Assign / Unassign keeps
              this staged price and color choices.
            </p>
          );
        })()}
        <div
          data-testid="phase1-addons-assign-multiselect"
          className="grid max-h-48 gap-1 overflow-auto rounded-lg border border-slate-200 bg-white p-2 sm:grid-cols-2"
        >
          {activeAddons.length === 0 ? (
            <p className="col-span-full px-1 py-2 text-[11px] text-slate-500">
              No active add-ons available to assign.
            </p>
          ) : (
            activeAddons.map((a) => {
              const checked = assignAddonSkus.includes(a.addonSku);
              return (
                <label
                  key={a.addonSku}
                  className="flex cursor-pointer items-start gap-2 rounded px-1.5 py-1 text-[11px] text-slate-800 hover:bg-slate-50"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleAssignAddon(a.addonSku)}
                    data-testid={`phase1-addons-assign-check-${a.addonSku}`}
                    className="mt-0.5"
                  />
                  <span>
                    <span className="font-mono text-[10px]">{a.addonSku}</span>
                    <span className="block text-slate-600">{a.displayName}</span>
                  </span>
                </label>
              );
            })
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="phase1-addons-assign-select-all"
            onClick={() => setAssignAddonSkus(activeAddons.map((a) => a.addonSku))}
            className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold text-slate-700"
          >
            Select All
          </button>
          <button
            type="button"
            data-testid="phase1-addons-assign-clear"
            onClick={() => setAssignAddonSkus([])}
            className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold text-slate-700"
          >
            Clear
          </button>
          <button
            type="button"
            data-testid="phase1-addons-assign-btn"
            disabled={busySku === "__assign__" || assignAddonSkus.length === 0}
            onClick={() => {
              void (async () => {
                if (!assignSku.trim() || assignAddonSkus.length === 0) {
                  onToast?.("Select a product SKU and at least one add-on.");
                  return;
                }
                setBusySku("__assign__");
                const failures: string[] = [];
                for (const addonSku of assignAddonSkus) {
                  const res = await setProductAddonAssignmentAction({
                    globalSku: assignSku,
                    addonSku,
                    enabled: true,
                    embedToken,
                  });
                  if (!res.ok) failures.push(`${addonSku}: ${res.error}`);
                }
                setBusySku(null);
                if (failures.length) {
                  onToast?.(failures.join("; "));
                  return;
                }
                onToast?.(
                  `Assigned ${assignAddonSkus.length} add-on(s) → ${assignSku.trim().toUpperCase()}`,
                );
              })();
            }}
            className="rounded-lg bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
          >
            Assign Selected
          </button>
          <button
            type="button"
            data-testid="phase1-addons-unassign-btn"
            disabled={busySku === "__unassign__" || assignAddonSkus.length === 0}
            onClick={() => {
              void (async () => {
                if (!assignSku.trim() || assignAddonSkus.length === 0) {
                  onToast?.("Select a product SKU and at least one add-on.");
                  return;
                }
                setBusySku("__unassign__");
                const failures: string[] = [];
                for (const addonSku of assignAddonSkus) {
                  const res = await setProductAddonAssignmentAction({
                    globalSku: assignSku,
                    addonSku,
                    enabled: false,
                    embedToken,
                  });
                  if (!res.ok) failures.push(`${addonSku}: ${res.error}`);
                }
                setBusySku(null);
                if (failures.length) {
                  onToast?.(failures.join("; "));
                  return;
                }
                onToast?.(
                  `Unassigned ${assignAddonSkus.length} add-on(s) from ${assignSku.trim().toUpperCase()}`,
                );
              })();
            }}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 disabled:opacity-50"
          >
            Unassign Selected
          </button>
        </div>
      </div>
      </div>
    </section>
  );
}

export { wooDotClass, wooTitle };
