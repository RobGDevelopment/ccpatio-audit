"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { ChevronDown, ChevronRight, Loader2, Lock, Save, UploadCloud, X } from "lucide-react";
import type { UploadAssetCategory } from "@/lib/upload-intake/intake-inspector-pure";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import {
  confirmCustomerDocumentUploadAction,
  getProduct3dSlots,
  listCustomerDocumentsForProductAction,
  listStorefrontAddonsAction,
  presignCustomerDocumentUploadAction,
  remintFinSkuFromDimsAction,
  remintFinSkuFromProductNameAction,
  savePortalProductDetail,
  saveProduct3dMaterialSlots,
  saveStorefrontAddonAction,
  setCustomerDocumentProductAssignmentAction,
  updateCustomerDocumentAction,
  type CustomerDocumentRecord,
  type PortalProductDetail,
  type Product3dSlots,
} from "../actions";
import {
  removeProductGalleryImageAction,
  reorderProductGalleryImagesAction,
  setProductPrimaryImageAction,
} from "./actions";
import { moveGalleryUrl } from "@/server/ecommerce/gallery-curation-pure";
import ComparisonApprovalPanel from "./ComparisonApprovalPanel";
import { LeadTimeDrawerControl } from "./LeadTimeStudioModal";
import {
  disambiguateSiblingVariationLabels,
  formatConsumerVariationLabel,
} from "@/server/ecommerce/woo-variation-label-pure";
import { proposeFinSkuFromBuildDims } from "@/server/ecommerce/fin-sku-dim-remint-pure";
import { proposeFinSkuFromProductName } from "@/server/ecommerce/fin-sku-name-remint-pure";
import { normalizeSizeChildDisplayTitle } from "@/server/ecommerce/title-clean";
import { normalizeModel3dUrl } from "@/server/ecommerce/two-tab-portal";
import {
  STOREFRONT_COMMERCE_BADGE_LABELS,
  storefrontCommerceBadge,
} from "@/server/ecommerce/launch-phase";
import {
  formatSectionalSetBadge,
  type SectionalBundleConfig,
} from "@/server/ecommerce/sectional-bundle-pure";
import type { SectionalBuilderListingOption } from "@/components/ecommerce/SectionalBundleBuilderModal";

const SectionalBundleBuilderModal = dynamic(
  () => import("@/components/ecommerce/SectionalBundleBuilderModal"),
  { ssr: false },
);
import {
  WEATHER_PROOF_COVER_ADDON_SKU,
  HEADREST_FABRIC_ADDON_SKU,
  IRONWOOD_REQUIRES_ARMS_ADDON_SKUS,
  compareStorefrontAddonSkus,
  computeDefaultAssignedAddons,
  formatAddonPriceLabel,
  isRemovedStorefrontAddon,
  moveAssignedAddonEntry,
  sortAssignedAddonEntries,
  type AssignedAddonEntry,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";
import {
  HUB_MANAGED_BADGE,
  HUB_MANAGED_PILLOW_FABRIC_BADGE,
} from "@/server/ecommerce/drawer-live-woo-hydrate-pure";
import { isThrowPillowAddonSku } from "@/server/ecommerce/pillow-fabric-config-pure";
import {
  CUSTOMER_DOCUMENT_TYPE_LABELS,
  CUSTOMER_DOCUMENT_TYPES,
  type CustomerDocumentType,
} from "@/server/ecommerce/customer-documents";
import {
  SURFACE_PROFILE_OPTIONS,
  freightDimsBadge,
  type SurfaceProfile,
} from "@/server/ecommerce/portal-readiness";
import { syncDiameterRadius } from "@/server/ecommerce/build-dims";
import {
  fieldIsNa,
  toggleNaFieldList,
} from "@/server/ecommerce/portal-build-specs";
import {
  isFreightWeightOperatorLocked,
  recalculateFreightFromBuildDimensions,
} from "@/server/ecommerce/portal-merchandising";
import { DropButton, uploadEmbedAsset } from "./SwatchesFinishesDrawer";
import StagedMediaReplacePanel from "./StagedMediaReplacePanel";
import LineItemPhotoPicker from "./LineItemPhotoPicker";
import LineItemQcNotepad from "./LineItemQcNotepad";
import KatanaMatchPicker from "./KatanaMatchPicker";
import FullResImageLightbox from "./FullResImageLightbox";

const GuidedAssetUploadModal = dynamic(
  () => import("@/components/upload/GuidedAssetUploadModal"),
  { ssr: false },
);

export type PortalDrawerFocus =
  | "general"
  | "freight"
  | "dims"
  | "media"
  | "surface"
  | "title"
  | "katana"
  | "addons"
  | "documents";

/** Row data already in memory on the roster — seeds the drawer for a 0ms first paint. */
export type PortalDrawerInitialListing = {
  id?: string;
  globalSku: string;
  wooSku?: string | null;
  productName: string;
  storefrontDisplayTitle?: string | null;
  aluminumMsrp?: string | null;
  aluminumMsrpValue?: number | null;
  marketingDescription?: string | null;
  hubLength?: string | null;
  hubDepth?: string | null;
  hubHeight?: string | null;
  hubWeight?: string | null;
  hubArmHeight?: string | null;
  hubSitHeight?: string | null;
  hubNaFields?: string[];
  seatHeightIn?: string | null;
  backHeightIn?: string | null;
  armHeightIn?: string | null;
  tableHeightIn?: string | null;
  imageUrl?: string | null;
  galleryImageUrls?: string[];
  model3dGlbUrl?: string | null;
  model3dUsdzUrl?: string | null;
  model3dPosterUrl?: string | null;
  katanaVariantId?: number | null;
  katanaMatchedSku?: string | null;
  katanaMatchedName?: string | null;
  katanaMatchLocked?: boolean;
  miaApproved?: boolean;
  assignedAddons?: AssignedAddonEntry[];
  sectionalBundle?: SectionalBundleConfig | null;
  launchPhase?: string | null;
};

const MATERIAL_SLOTS = [
  { key: "frame_finish", label: "Frame Powder Coat" },
  { key: "cushion_fabric", label: "Cushion Fabric" },
  { key: "table_top", label: "Tabletop Stone (Dekton)" },
  { key: "accent_accents", label: "Accent / Welt" },
] as const;

type SlotKey = (typeof MATERIAL_SLOTS)[number]["key"];

type Props = {
  sku: string;
  listingId?: string | null;
  open: boolean;
  onClose: () => void;
  onToast: (msg: string) => void;
  onSaved?: () => void;
  focusSection?: PortalDrawerFocus;
  /** Roster row used to paint the form instantly while the full detail hydrates. */
  initialListing?: PortalDrawerInitialListing | null;
  /** Full catalog roster for picking included pieces in the Sectional Set Builder. */
  allListings?: SectionalBuilderListingOption[];
  storefrontAddons?: StorefrontAddonView[];
  /** True only for authenticated Hub Admin / SuperAdmin (P2-1). */
  canEditPrices?: boolean;
  /** Phase 5.1: PrimeView partner session — family add-on apply defaults OFF. */
  partnerSession?: boolean;
};

const PILL_READY =
  "rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-900";
const PILL_AMBER =
  "rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-950";
const PILL_INFO =
  "rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-800";
const SECTION_CLASS = "rounded-xl border border-[#CBD5E1] bg-white p-4 shadow-xs";
const SECTION_CARD_CLASS =
  "overflow-hidden rounded-xl border border-[#CBD5E1] bg-white shadow-xs";
const SECTION_HEADER_BAR =
  "flex items-center justify-between gap-2 border-b border-[#CBD5E1] bg-[#F1F5F9] px-4 py-2.5";
const LABEL_CLASS = "text-[11px] font-semibold uppercase tracking-wide text-slate-700";
const SMALL_LABEL_CLASS = "text-[10px] font-semibold uppercase text-slate-700";

type DrawerSectionKey = "description" | "addons" | "freight" | "media";

function CollapsibleDrawerSection({
  sectionKey,
  title,
  open,
  onToggle,
  badge,
  testId,
  sectionRef,
  children,
}: {
  sectionKey: DrawerSectionKey;
  title: string;
  open: boolean;
  onToggle: (key: DrawerSectionKey) => void;
  badge?: ReactNode;
  testId: string;
  sectionRef?: React.RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  return (
    <section
      ref={sectionRef as React.RefObject<HTMLElement>}
      className={SECTION_CARD_CLASS}
      data-testid={testId}
      data-section-key={sectionKey}
      data-collapsed={open ? "false" : "true"}
    >
      <button
        type="button"
        data-testid={`${testId}-toggle`}
        aria-expanded={open}
        onClick={() => onToggle(sectionKey)}
        className={`flex w-full items-center justify-between gap-2 bg-[#F1F5F9] px-4 py-2.5 text-left transition-colors hover:bg-slate-200/70 ${
          open ? "border-b border-[#CBD5E1]" : ""
        }`}
      >
        <span className="flex min-w-0 items-center gap-2">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-600" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-600" />
          )}
          <h3 className={LABEL_CLASS}>{title}</h3>
        </span>
        {badge ? <span className="shrink-0">{badge}</span> : null}
      </button>
      {open ? <div className="p-4">{children}</div> : null}
    </section>
  );
}

function numericText(v: string | null | undefined): string {
  if (!v) return "";
  const m = String(v).match(/[0-9]+(?:\.[0-9]+)?/);
  return m ? m[0] : "";
}

function numOrNull(v: string | null | undefined): number | null {
  const t = numericText(v);
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function msrpFromListing(l: PortalDrawerInitialListing | null | undefined): string {
  if (!l) return "";
  if (l.aluminumMsrpValue != null) return String(l.aluminumMsrpValue);
  return l.aluminumMsrp?.replace(/[^0-9.]/g, "") ?? "";
}

/** Seed freight weight & crate L×W×H from the roster row at 0ms so Ready badges never flash Missing Dims. */
export function seedFreightFromListing(
  l: PortalDrawerInitialListing | null | undefined,
): { weightLb: string; lengthIn: string; widthIn: string; heightIn: string } {
  return {
    weightLb: numericText(l?.hubWeight),
    lengthIn: numericText(l?.hubLength),
    widthIn: numericText(l?.hubDepth),
    heightIn: numericText(l?.hubHeight),
  };
}

/** Strip simple HTML paragraph/break wrappers so operators edit clean human prose instead of `<p>` tags. */
export function cleanDescriptionHtmlForEditor(raw: string | null | undefined): string {
  if (!raw) return "";
  const normalized = String(raw)
    .replace(/\r\n/g, "\n")
    .replace(/<\/p>\s*<p[^>]*>/gi, "\n\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?p[^>]*>/gi, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .trim();
  return normalized;
}

/** PortalProductDetail-compatible placeholder; `listingId` stays empty until the real detail lands. */
function buildSeedDetail(
  sku: string,
  l: PortalDrawerInitialListing | null | undefined,
): PortalProductDetail | null {
  if (!l) return null;
  return {
    listingId: "",
    parentSku: l.globalSku || sku,
    childSkus: [],
    requestedSku: sku,
    factoryName: l.productName,
    storefrontTitle: l.storefrontDisplayTitle?.trim() || l.productName,
    description: cleanDescriptionHtmlForEditor(l.marketingDescription),
    shortDescription: "",
    subheaderText: "",
    aluminumMsrp: l.aluminumMsrp ?? null,
    aluminumMsrpValue: l.aluminumMsrpValue ?? null,
    storedAluminumMsrp: null,
    surfaceProfile: "Cushion + Frame",
    preserveWpGallery: true,
    freight: seedFreightFromListing(l),
    stackable: true,
    media: { imageUrl: l.imageUrl ?? null, model3dGlbUrl: l.model3dGlbUrl ?? null },
    spotCheckNote: null,
    miaApproved: l.miaApproved ?? false,
    productArchetype: "seating",
    freightAutoDerived: false,
    operatorLockedFields: [],
    configPill: null,
    assignedAddons: l.assignedAddons ?? [],
    wooSizeVariationOf: false,
    wooSizeParentKey: null,
    wooSizeAnchorSku: null,
    suggestedSizeParentKey: null,
    sizeFamilySiblingSkus: [],
    // Always seed buildDims so operators can enter missing dims (never hide the section).
    buildDims: {
      overallWidthIn: numOrNull(l.hubLength),
      overallDepthIn: numOrNull(l.hubDepth),
      overallHeightIn: numOrNull(l.hubHeight),
      netWeightLbs: numOrNull(l.hubWeight),
      diameterIn: null,
      radiusIn: null,
      seatHeightIn: numOrNull(l.seatHeightIn ?? l.hubSitHeight),
      backHeightIn: numOrNull(l.backHeightIn),
      armHeightIn: numOrNull(l.armHeightIn ?? l.hubArmHeight),
      tableHeightIn: numOrNull(l.tableHeightIn),
    },
  };
}

/**
 * Metal-white Product & 3D drawer for the Executive Control Center.
 * Paints instantly from the roster row (`initialListing`), then hydrates from
 * /api/ecommerce/portal-product with embed token headers (cross-origin iframe safe).
 */
export default function PortalProductDrawer({
  sku,
  listingId,
  open,
  onClose,
  onToast,
  onSaved,
  focusSection,
  initialListing,
  allListings,
  storefrontAddons,
  canEditPrices = false,
  partnerSession = false,
}: Props) {
  const { embedFetch, embedToken } = useEmbedSession();
  const [sectionalBuilderOpen, setSectionalBuilderOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<PortalProductDetail | null>(null);
  const [slots, setSlots] = useState<Product3dSlots | null>(null);
  const [catalogAddons, setCatalogAddons] = useState<StorefrontAddonView[]>(
    () => storefrontAddons ?? [],
  );
  const [assignedAddons, setAssignedAddons] = useState<AssignedAddonEntry[]>(
    () => initialListing?.assignedAddons ?? [],
  );
  // Phase 5.1: partners opt in to family-wide add-on apply; internal operators keep it on.
  const [applyFamilyAddons, setApplyFamilyAddons] = useState(() => !partnerSession);
  const [title, setTitle] = useState(
    () => initialListing?.storefrontDisplayTitle?.trim() || initialListing?.productName || "",
  );
  const [description, setDescription] = useState(() =>
    cleanDescriptionHtmlForEditor(initialListing?.marketingDescription),
  );
  const [shortDescription, setShortDescription] = useState("");
  const [subheaderText, setSubheaderText] = useState("");
  // Price-locked sessions submit the stored column verbatim, never the canonical fallback.
  const [aluminumMsrp, setAluminumMsrp] = useState(() =>
    canEditPrices ? msrpFromListing(initialListing) : "",
  );
  const [surfaceProfile, setSurfaceProfile] = useState<SurfaceProfile>("Cushion + Frame");
  const [preserveWp, setPreserveWp] = useState(true);
  const [applyFamilyTitle, setApplyFamilyTitle] = useState(true);
  const [wooSizeVariationOf, setWooSizeVariationOf] = useState(false);
  const [wooSizeParentKey, setWooSizeParentKey] = useState("");
  const [wooSizeAnchorSku, setWooSizeAnchorSku] = useState("");
  const [weightLb, setWeightLb] = useState(() => seedFreightFromListing(initialListing).weightLb);
  const [lengthIn, setLengthIn] = useState(() => seedFreightFromListing(initialListing).lengthIn);
  const [widthIn, setWidthIn] = useState(() => seedFreightFromListing(initialListing).widthIn);
  const [heightIn, setHeightIn] = useState(() => seedFreightFromListing(initialListing).heightIn);
  /** Local auto-derive flag — cleared when Mia manually edits shipping weight. */
  const [freightAutoDerived, setFreightAutoDerived] = useState(false);
  const [weightManuallyLocked, setWeightManuallyLocked] = useState(false);
  const [stackable, setStackable] = useState(true);
  const [addonDrafts, setAddonDrafts] = useState<
    Record<string, { displayName: string; description: string }>
  >({});
  const [addonSaveBusy, setAddonSaveBusy] = useState<string | null>(null);
  const [bdWidth, setBdWidth] = useState(() => numericText(initialListing?.hubLength));
  const [bdDepth, setBdDepth] = useState(() => numericText(initialListing?.hubDepth));
  const [bdHeight, setBdHeight] = useState(() => numericText(initialListing?.hubHeight));
  const [bdDiameter, setBdDiameter] = useState("");
  const [bdRadius, setBdRadius] = useState("");
  const [bdWeight, setBdWeight] = useState(() => numericText(initialListing?.hubWeight));
  const [bdSeatHeight, setBdSeatHeight] = useState(() =>
    numericText(initialListing?.seatHeightIn ?? initialListing?.hubSitHeight),
  );
  const [bdBackHeight, setBdBackHeight] = useState(() =>
    numericText(initialListing?.backHeightIn),
  );
  const [bdArmHeight, setBdArmHeight] = useState(() =>
    numericText(initialListing?.armHeightIn ?? initialListing?.hubArmHeight),
  );
  const [bdTableHeight, setBdTableHeight] = useState(() =>
    numericText(initialListing?.tableHeightIn),
  );
  const [naFields, setNaFields] = useState<string[]>(() => initialListing?.hubNaFields ?? []);
  const [uploadBusy, setUploadBusy] = useState<"glb" | "usdz" | null>(null);
  /** Pasted model URLs; null = untouched (input shows the stored URL, save leaves it alone). */
  const [glbUrlDraft, setGlbUrlDraft] = useState<string | null>(null);
  const [usdzUrlDraft, setUsdzUrlDraft] = useState<string | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const [stagedPhotoReplace, setStagedPhotoReplace] = useState<{
    initialFile: File | null;
  } | null>(null);
  const [photoPickerOpen, setPhotoPickerOpen] = useState(false);
  const [guidedUpload, setGuidedUpload] = useState<{
    open: boolean;
    category?: UploadAssetCategory;
  }>({ open: false });
  const [materialTags, setMaterialTags] = useState<Set<SlotKey>>(new Set());
  const [productLightboxUrl, setProductLightboxUrl] = useState<string | null>(null);
  const [heroUrlLocal, setHeroUrlLocal] = useState<string | null>(
    () => initialListing?.imageUrl ?? initialListing?.model3dPosterUrl ?? null,
  );
  const [galleryUrlsLocal, setGalleryUrlsLocal] = useState<string[]>(
    () => initialListing?.galleryImageUrls ?? [],
  );
  const [heroUrlDraft, setHeroUrlDraft] = useState(
    () => initialListing?.imageUrl ?? initialListing?.model3dPosterUrl ?? "",
  );
  const [heroBusy, setHeroBusy] = useState(false);
  const [customerDocs, setCustomerDocs] = useState<CustomerDocumentRecord[]>([]);
  const [docUploadBusy, setDocUploadBusy] = useState(false);
  const [docTitle, setDocTitle] = useState("");
  const [docType, setDocType] = useState<CustomerDocumentType>("mounting_specs");
  const [docAssignBusyId, setDocAssignBusyId] = useState<string | null>(null);
  const [openSections, setOpenSections] = useState<Record<DrawerSectionKey, boolean>>(() => ({
    description: focusSection === "title" || focusSection === "general" || !focusSection,
    addons: focusSection === "addons",
    freight: focusSection === "freight" || focusSection === "dims",
    media: focusSection === "media",
  }));

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const katanaRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const addonsRef = useRef<HTMLElement>(null);
  const descriptionRef = useRef<HTMLElement>(null);
  const documentsRef = useRef<HTMLElement>(null);
  const surfaceRef = useRef<HTMLSelectElement>(null);
  const freightRef = useRef<HTMLElement>(null);
  const mediaRef = useRef<HTMLElement>(null);
  const mediaPostHydrateScrolledRef = useRef<string | null>(null);

  function toggleSection(key: DrawerSectionKey) {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  function expandSection(key: DrawerSectionKey) {
    setOpenSections((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  }

  // Latest roster row without making it an effect dependency (list refreshes must not refetch).
  const initialListingRef = useRef(initialListing);
  initialListingRef.current = initialListing;
  // Fields the operator already edited — background hydration never clobbers these.
  const touchedRef = useRef<Set<string>>(new Set());
  const seededSkuRef = useRef<string | null>(initialListing ? sku : null);

  function touch<T>(key: string, setter: (v: T) => void) {
    return (v: T) => {
      touchedRef.current.add(key);
      setter(v);
    };
  }

  useEffect(() => {
    if (!open || !sku) return;
    let cancelled = false;

    // Seed instantly (never blank the form) when the SKU changed since the last seed.
    if (seededSkuRef.current !== sku) {
      seededSkuRef.current = sku;
      touchedRef.current = new Set();
      mediaPostHydrateScrolledRef.current = null;
      const l = initialListingRef.current;
      const seededFreight = seedFreightFromListing(l);
      setTitle(l?.storefrontDisplayTitle?.trim() || l?.productName || "");
      setDescription(cleanDescriptionHtmlForEditor(l?.marketingDescription));
      setShortDescription("");
      setStackable(true);
      setAddonDrafts({});
      setAluminumMsrp(canEditPrices ? msrpFromListing(l) : "");
      setSurfaceProfile("Cushion + Frame");
      setBdWidth(numericText(l?.hubLength));
      setBdDepth(numericText(l?.hubDepth));
      setBdHeight(numericText(l?.hubHeight));
      setBdWeight(numericText(l?.hubWeight));
      setBdDiameter("");
      setBdRadius("");
      setWeightLb(seededFreight.weightLb);
      setLengthIn(seededFreight.lengthIn);
      setWidthIn(seededFreight.widthIn);
      setHeightIn(seededFreight.heightIn);
      setFreightAutoDerived(false);
      setWeightManuallyLocked(false);
      setMaterialTags(new Set());
      setAssignedAddons(l?.assignedAddons ?? []);
      setCustomerDocs([]);
      setDocTitle("");
      setDocType("mounting_specs");
      setDetail(null);
      setSlots(null);
      setGlbUrlDraft(null);
      setUsdzUrlDraft(null);
      const seedHero = l?.imageUrl ?? l?.model3dPosterUrl ?? null;
      setHeroUrlLocal(seedHero);
      setHeroUrlDraft(seedHero ?? "");
      setGalleryUrlsLocal(l?.galleryImageUrls ?? []);
    }

    if (storefrontAddons && storefrontAddons.length > 0) {
      setCatalogAddons(storefrontAddons);
    }

    setLoading(true);
    setError(null);

    const merge = <T,>(key: string, setter: (v: T) => void, value: T) => {
      if (!touchedRef.current.has(key)) setter(value);
    };

    void (async () => {
      try {
        const qs = new URLSearchParams({ sku });
        if (listingId) qs.set("listingId", listingId);
        const [res, slotsRes, addonsRes, docsRes] = await Promise.all([
          embedFetch(`/api/ecommerce/portal-product?${qs.toString()}`),
          getProduct3dSlots(sku, embedToken),
          storefrontAddons && storefrontAddons.length > 0
            ? Promise.resolve(null)
            : listStorefrontAddonsAction(embedToken).catch(() => null),
          listCustomerDocumentsForProductAction({
            globalSku: sku,
            embedToken,
          }).catch(() => null),
        ]);
        if (addonsRes && addonsRes.ok && !cancelled) {
          setCatalogAddons(addonsRes.addons);
          if (!touchedRef.current.has("addonDrafts")) {
            const drafts: Record<string, { displayName: string; description: string }> = {};
            for (const a of addonsRes.addons) {
              drafts[a.addonSku] = {
                displayName: a.displayName,
                description: a.description,
              };
            }
            setAddonDrafts(drafts);
          }
        }
        if (docsRes && docsRes.ok && !cancelled) {
          setCustomerDocs(docsRes.documents);
        }
        const json = (await res.json()) as
          | { ok: true; detail: PortalProductDetail }
          | { ok: false; error: string };
        if (cancelled) return;
        if (!res.ok || !json.ok) {
          setError(
            !json.ok
              ? json.error
              : `Failed to load ${sku} detail: HTTP ${res.status}`,
          );
          setLoading(false);
          return;
        }
        const d = json.detail;
        const fallbackFreight = seedFreightFromListing(initialListingRef.current);
        setDetail(d);
        merge("title", setTitle, d.storefrontTitle);
        merge("description", setDescription, cleanDescriptionHtmlForEditor(d.description));
        merge("shortDescription", setShortDescription, d.shortDescription ?? "");
        merge("subheaderText", setSubheaderText, d.subheaderText ?? "");
        merge("stackable", setStackable, d.stackable !== false);
        merge(
          "msrp",
          setAluminumMsrp,
          !canEditPrices
            ? d.storedAluminumMsrp ?? ""
            : d.aluminumMsrpValue != null
              ? String(d.aluminumMsrpValue)
              : d.aluminumMsrp?.replace(/[^0-9.]/g, "") ?? "",
        );
        merge("surface", setSurfaceProfile, d.surfaceProfile);
        merge("preserveWp", setPreserveWp, d.preserveWpGallery);
        merge("assignedAddons", setAssignedAddons, d.assignedAddons ?? []);
        merge("wooSizeVariationOf", setWooSizeVariationOf, Boolean(d.wooSizeVariationOf));
        merge(
          "wooSizeParentKey",
          setWooSizeParentKey,
          d.wooSizeParentKey || d.suggestedSizeParentKey || "",
        );
        merge("wooSizeAnchorSku", setWooSizeAnchorSku, d.wooSizeAnchorSku || "");
        merge("weightLb", setWeightLb, d.freight.weightLb || fallbackFreight.weightLb);
        merge("lengthIn", setLengthIn, d.freight.lengthIn || fallbackFreight.lengthIn);
        merge("widthIn", setWidthIn, d.freight.widthIn || fallbackFreight.widthIn);
        merge("heightIn", setHeightIn, d.freight.heightIn || fallbackFreight.heightIn);
        if (!touchedRef.current.has("weightLb")) {
          const opWeightLocked = isFreightWeightOperatorLocked(
            d.operatorLockedFields,
          );
          const hasManualWeight =
            d.freightAutoDerived !== true && Boolean(d.freight.weightLb?.trim());
          setWeightManuallyLocked(opWeightLocked || hasManualWeight);
          setFreightAutoDerived(d.freightAutoDerived === true && !opWeightLocked);
        }
        if (d.buildDims) {
          const bd = d.buildDims;
          merge("bdWidth", setBdWidth, bd.overallWidthIn != null ? String(bd.overallWidthIn) : "");
          merge("bdDepth", setBdDepth, bd.overallDepthIn != null ? String(bd.overallDepthIn) : "");
          merge("bdHeight", setBdHeight, bd.overallHeightIn != null ? String(bd.overallHeightIn) : "");
          merge("bdDiameter", setBdDiameter, bd.diameterIn != null ? String(bd.diameterIn) : "");
          merge("bdRadius", setBdRadius, bd.radiusIn != null ? String(bd.radiusIn) : "");
          merge("bdWeight", setBdWeight, bd.netWeightLbs != null ? String(bd.netWeightLbs) : "");
          merge("bdSeatHeight", setBdSeatHeight, bd.seatHeightIn != null ? String(bd.seatHeightIn) : "");
          merge("bdBackHeight", setBdBackHeight, bd.backHeightIn != null ? String(bd.backHeightIn) : "");
          merge("bdArmHeight", setBdArmHeight, bd.armHeightIn != null ? String(bd.armHeightIn) : "");
          merge("bdTableHeight", setBdTableHeight, bd.tableHeightIn != null ? String(bd.tableHeightIn) : "");
        }
        if (slotsRes.ok) {
          setSlots(slotsRes.slots);
          const mapped = new Set<SlotKey>();
          for (const m of slotsRes.slots.materialSlots) {
            if (m.slot === "frame_metal" || m.slot === "frame_finish") mapped.add("frame_finish");
            if (m.slot === "cushion_fabric") mapped.add("cushion_fabric");
            if (m.slot === "stone_top" || m.slot === "table_top") mapped.add("table_top");
            if (m.slot === "accent_pillow" || m.slot === "accent_accents") {
              mapped.add("accent_accents");
            }
          }
          merge("materialTags", setMaterialTags, mapped);
        }
        const hydratedHero =
          slotsRes.ok
            ? slotsRes.slots.posterUrl ?? d.media.imageUrl ?? d.media.model3dPosterUrl ?? null
            : d.media.imageUrl ?? d.media.model3dPosterUrl ?? null;
        if (!touchedRef.current.has("heroImage")) {
          setHeroUrlLocal(hydratedHero);
          setHeroUrlDraft(hydratedHero ?? "");
          setGalleryUrlsLocal(
            Array.isArray(d.media.galleryImageUrls) ? d.media.galleryImageUrls : [],
          );
        }
        setLoading(false);
      } catch (err) {
        if (cancelled) return;
        setError(
          `Failed to load ${sku} detail: ${err instanceof Error ? err.message : "network error"}`,
        );
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, sku, listingId, embedFetch, embedToken, storefrontAddons, canEditPrices]);

  useEffect(() => {
    if (!open) {
      mediaPostHydrateScrolledRef.current = null;
      return;
    }
    if (focusSection === "addons") expandSection("addons");
    if (focusSection === "freight" || focusSection === "dims") expandSection("freight");
    if (focusSection === "media") expandSection("media");
    if (focusSection === "title" || focusSection === "general" || !focusSection) {
      expandSection("description");
    }
    if (!focusSection || focusSection === "general" || focusSection === "title") {
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = 0;
      }
    }
    const t = window.setTimeout(() => {
      if (!focusSection || focusSection === "general") {
        if (scrollContainerRef.current) scrollContainerRef.current.scrollTop = 0;
        return;
      }
      if (focusSection === "title") {
        if (scrollContainerRef.current) scrollContainerRef.current.scrollTop = 0;
        titleRef.current?.focus();
      }
      if (focusSection === "addons") addonsRef.current?.scrollIntoView({ block: "center" });
      if (focusSection === "documents") documentsRef.current?.scrollIntoView({ block: "center" });
      if (focusSection === "katana") katanaRef.current?.scrollIntoView({ block: "center" });
      if (focusSection === "surface") surfaceRef.current?.focus();
      if (focusSection === "freight" || focusSection === "dims") {
        freightRef.current?.scrollIntoView({ block: "center" });
      }
      if (focusSection === "media") {
        mediaRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }, 50);
    return () => window.clearTimeout(t);
  }, [open, sku, focusSection]);

  // Re-align 3D & Gallery Studio once after hydration settles in case add-on/photo heights shifted above it.
  useEffect(() => {
    if (!open || focusSection !== "media" || !detail) return;
    const key = `${sku}:${detail.listingId || detail.parentSku}`;
    if (mediaPostHydrateScrolledRef.current === key) return;
    mediaPostHydrateScrolledRef.current = key;
    const t = window.setTimeout(() => {
      mediaRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 60);
    return () => window.clearTimeout(t);
  }, [open, sku, focusSection, detail]);

  // Real-time freight L×W×H (+ weight when unlocked) as build OR packaging dims change.
  useEffect(() => {
    if (!open) return;
    // Skip until the operator edits a dim field (avoid fighting hydration).
    const buildDimTouched =
      touchedRef.current.has("bdWidth") ||
      touchedRef.current.has("bdDepth") ||
      touchedRef.current.has("bdHeight") ||
      touchedRef.current.has("bdDiameter") ||
      touchedRef.current.has("bdRadius") ||
      touchedRef.current.has("bdWeight");
    const freightDimTouched =
      touchedRef.current.has("lengthIn") ||
      touchedRef.current.has("widthIn") ||
      touchedRef.current.has("heightIn");
    if (!buildDimTouched && !freightDimTouched) return;

    const recalc = recalculateFreightFromBuildDimensions({
      overallWidthIn: numOrNull(bdWidth),
      overallDepthIn: numOrNull(bdDepth),
      overallHeightIn: numOrNull(bdHeight),
      diameterIn: numOrNull(bdDiameter),
      netWeightLbs: numOrNull(bdWeight),
      weightLocked: weightManuallyLocked,
      currentWeightLb: weightLb,
    });
    if (!recalc) return;

    // Build-dim edits may refresh crate L×W×H unless the operator overrode them.
    if (buildDimTouched) {
      if (!touchedRef.current.has("lengthIn")) setLengthIn(String(recalc.lengthIn));
      if (!touchedRef.current.has("widthIn")) setWidthIn(String(recalc.widthIn));
      if (!touchedRef.current.has("heightIn")) setHeightIn(String(recalc.heightIn));
    }
    // Weight: auto-update when unlocked; preserve when operator_locked / manual lock.
    if (!weightManuallyLocked && !touchedRef.current.has("weightLb")) {
      setWeightLb(String(recalc.weightLb));
      setFreightAutoDerived(true);
    }
  }, [
    open,
    bdWidth,
    bdDepth,
    bdHeight,
    bdDiameter,
    bdWeight,
    lengthIn,
    widthIn,
    heightIn,
    weightManuallyLocked,
    weightLb,
  ]);

  const freightRecalcPreview = useMemo(() => {
    return recalculateFreightFromBuildDimensions({
      overallWidthIn: numOrNull(bdWidth),
      overallDepthIn: numOrNull(bdDepth),
      overallHeightIn: numOrNull(bdHeight),
      diameterIn: numOrNull(bdDiameter),
      netWeightLbs: numOrNull(bdWeight),
      weightLocked: weightManuallyLocked,
      currentWeightLb: weightLb,
    });
  }, [
    bdWidth,
    bdDepth,
    bdHeight,
    bdDiameter,
    bdWeight,
    weightManuallyLocked,
    weightLb,
  ]);

  const seedDetail = useMemo(
    () => buildSeedDetail(sku, initialListing),
    [sku, initialListing],
  );

  const liveSku = (detail?.parentSku ?? sku).trim().toUpperCase();
  const remintSuggestion = useMemo(
    () =>
      proposeFinSkuFromBuildDims({
        currentSku: liveSku,
        dims: {
          overallWidthIn: numOrNull(bdWidth),
          overallDepthIn: numOrNull(bdDepth),
          diameterIn: numOrNull(bdDiameter),
        },
      }),
    [liveSku, bdWidth, bdDepth, bdDiameter],
  );
  const nameRemintSuggestion = useMemo(
    () =>
      proposeFinSkuFromProductName({
        currentSku: liveSku,
        productName: title.trim() || liveSku,
        length: bdWidth || undefined,
        depth: bdDepth || undefined,
      }),
    [liveSku, title, bdWidth, bdDepth],
  );
  const previousSkusForKatana = useMemo(() => {
    const attrs = (detail as { attributes?: Record<string, unknown> } | null)?.attributes;
    const fromAttrs = Array.isArray(attrs?.previous_skus)
      ? (attrs!.previous_skus as unknown[]).filter((s): s is string => typeof s === "string")
      : [];
    if (remintSuggestion.changed) {
      return [...fromAttrs, remintSuggestion.currentSku, remintSuggestion.suggestedSku];
    }
    if (nameRemintSuggestion.changed) {
      return [...fromAttrs, nameRemintSuggestion.currentSku, nameRemintSuggestion.suggestedSku];
    }
    return fromAttrs;
  }, [detail, remintSuggestion, nameRemintSuggestion]);
  const [reminting, setReminting] = useState(false);

  if (!open) return null;

  // Display model: real detail wins, seed fills in until it arrives.
  const view: PortalProductDetail | null = detail ?? seedDetail;
  const hydrating = loading && !detail;

  const dimsBadge = freightDimsBadge({
    weightLb,
    lengthIn,
    widthIn,
    heightIn,
  });

  const hasVariations = (view?.childSkus?.length ?? 0) > 0;
  // NEVER hide Build Dimensions when dims start empty — operators must enter missing dims.
  const showBuildDims = true;
  const glbUrl = slots?.glbUrl ?? view?.media.model3dGlbUrl ?? initialListing?.model3dGlbUrl ?? null;
  const usdzUrl = slots?.usdzUrl ?? initialListing?.model3dUsdzUrl ?? null;

  /** Phase 5.1: SKU every hero / gallery photo action writes to. */
  function photoTargetSku(): string {
    return (detail?.parentSku ?? view?.parentSku ?? sku).trim().toUpperCase();
  }

  /** Promote one photo to the WooCommerce Featured hero (drawer + storefront preview). */
  async function promoteHeroImage(nextUrl: string) {
    const targetSku = photoTargetSku();
    if (!targetSku || !nextUrl.trim()) return;
    setHeroBusy(true);
    touchedRef.current.add("heroImage");
    const res = await setProductPrimaryImageAction({
      globalSku: targetSku,
      imageUrl: nextUrl.trim(),
      embedToken,
    }).catch(() => null);
    setHeroBusy(false);
    if (!res?.ok) {
      onToast(
        res && "error" in res
          ? res.error
          : "Failed to set Woo Featured hero image",
      );
      return;
    }
    setHeroUrlLocal(res.imageUrl);
    setHeroUrlDraft(res.imageUrl);
    setGalleryUrlsLocal(res.galleryUrls);
    if (targetSku) {
      const refreshed = await getProduct3dSlots(targetSku, embedToken);
      if (refreshed.ok) setSlots(refreshed.slots);
    }
    onToast(`Hero set for ${targetSku} (excluded from secondary gallery)`);
    onSaved?.();
  }

  /** Delete one hero / gallery photo from the storefront preview thumbnails. */
  async function deletePhotoFromPreview(url: string) {
    const targetSku = photoTargetSku();
    if (!targetSku || !url.trim()) return;
    const currentHero = heroUrlLocal ?? view?.media.imageUrl ?? initialListing?.imageUrl ?? null;
    setHeroBusy(true);
    try {
      const res = await removeProductGalleryImageAction({
        globalSku: targetSku,
        imageUrl: url,
        isHero: currentHero != null && currentHero.trim().toLowerCase() === url.trim().toLowerCase(),
        embedToken,
      });
      if (!res.ok) {
        onToast(res.error);
        return;
      }
      setGalleryUrlsLocal(res.galleryUrls);
      setHeroUrlLocal(res.imageUrl);
      setHeroUrlDraft(res.imageUrl ?? "");
      onSaved?.();
    } catch {
      onToast("Could not delete that photo right now. Please try again.");
    } finally {
      setHeroBusy(false);
    }
  }

  /** Phase 5.1: move one gallery photo left / right and persist the new order. */
  async function moveGalleryPhoto(url: string, direction: "left" | "right") {
    const targetSku = photoTargetSku();
    const before = galleryUrlsLocal;
    const next = moveGalleryUrl(before, url, direction);
    if (!targetSku || next.every((u, i) => u === before[i])) return;
    setGalleryUrlsLocal(next);
    setHeroBusy(true);
    try {
      const res = await reorderProductGalleryImagesAction({
        sku: targetSku,
        urls: next,
        embedToken,
      });
      if (!res.ok) {
        setGalleryUrlsLocal(before);
        onToast(res.error);
        return;
      }
      setGalleryUrlsLocal(res.galleryUrls);
      onSaved?.();
    } catch {
      setGalleryUrlsLocal(before);
      onToast("Could not re-order the gallery right now. Please try again.");
    } finally {
      setHeroBusy(false);
    }
  }

  /**
   * Phase 5.1: `Save Details` can never stick disabled — a thrown server action
   * or network error shows a visible toast and `finally` always clears `saving`.
   */
  async function handleSave() {
    try {
      await runSaveDetails();
    } catch {
      const msg =
        "Save failed — check your connection and try again. Your edits are still here.";
      setError(msg);
      onToast(msg);
    } finally {
      setSaving(false);
    }
  }

  async function runSaveDetails() {
    if (!detail) return;
    const glbCheck = glbUrlDraft !== null ? normalizeModel3dUrl(glbUrlDraft, "glb") : null;
    const usdzCheck = usdzUrlDraft !== null ? normalizeModel3dUrl(usdzUrlDraft, "usdz") : null;
    for (const check of [glbCheck, usdzCheck]) {
      if (check && !check.ok) {
        onToast(check.error);
        return;
      }
    }
    setSaving(true);
    const parseBd = (v: string) => { const n = Number(v); return v && Number.isFinite(n) && n > 0 ? n : null; };
    const res = await savePortalProductDetail({
      listingId: detail.listingId,
      parentSku: detail.parentSku,
      // P0-10: compare-and-set against the version this drawer loaded.
      ...(typeof detail.listingVersion === "number"
        ? { expectedVersion: detail.listingVersion }
        : {}),
      storefrontTitle: title,
      description,
      shortDescription,
      subheaderText,
      aluminumMsrp: aluminumMsrp || null,
      surfaceProfile,
      preserveWpGallery: preserveWp,
      freight: { weightLb, lengthIn, widthIn, heightIn },
      freightAutoDerived,
      weightOperatorLocked: weightManuallyLocked,
      stackable,
      applyFamilyTitle,
      assignedAddons:
        canEditPrices || touchedRef.current.has("assignedAddons") ? assignedAddons : undefined,
      applyFamilyAddons,
      wooSizeVariationOf,
      wooSizeParentKey: wooSizeVariationOf ? wooSizeParentKey.trim() || null : null,
      wooSizeAnchorSku: wooSizeVariationOf ? wooSizeAnchorSku.trim() || null : null,
      buildDims: {
        overallWidthIn: parseBd(bdWidth),
        overallDepthIn: parseBd(bdDepth),
        overallHeightIn: parseBd(bdHeight),
        netWeightLbs: parseBd(bdWeight),
        diameterIn: parseBd(bdDiameter),
        radiusIn: parseBd(bdRadius),
        seatHeightIn: fieldIsNa(naFields, "seat_height") ? null : parseBd(bdSeatHeight),
        backHeightIn: fieldIsNa(naFields, "back_height") ? null : parseBd(bdBackHeight),
        armHeightIn: fieldIsNa(naFields, "arm_height") ? null : parseBd(bdArmHeight),
        tableHeightIn: fieldIsNa(naFields, "table_height") ? null : parseBd(bdTableHeight),
      },
      ...(glbCheck?.ok ? { model3dGlbUrl: glbCheck.value } : {}),
      ...(usdzCheck?.ok ? { model3dUsdzUrl: usdzCheck.value } : {}),
      embedToken,
    });
    if (res.ok && (glbCheck || usdzCheck)) {
      setGlbUrlDraft(null);
      setUsdzUrlDraft(null);
      const refreshed = await getProduct3dSlots(sku, embedToken);
      if (refreshed.ok) setSlots(refreshed.slots);
    }
    if (res.ok) {
      const slotAlias: Record<SlotKey, string> = {
        frame_finish: "frame_finish",
        cushion_fabric: "cushion_fabric",
        table_top: "table_top",
        accent_accents: "accent_accents",
      };
      await saveProduct3dMaterialSlots(
        detail.parentSku,
        MATERIAL_SLOTS.filter((t) => materialTags.has(t.key)).map((t) => ({
          slot: slotAlias[t.key] as
            | "frame_finish"
            | "cushion_fabric"
            | "table_top"
            | "accent_accents",
          mesh_name: null,
        })),
        embedToken,
      );
    }
    setSaving(false);
    if (!res.ok) {
      if ("conflict" in res && res.conflict) setError(res.error);
      onToast(res.error);
      return;
    }
    // Later saves from this same drawer compare against the version just written.
    if (typeof res.version === "number") {
      const savedVersion = res.version;
      setDetail((prev) => (prev ? { ...prev, listingVersion: savedVersion } : prev));
    }
    const urlWarnings = [glbCheck, usdzCheck]
      .map((c) => (c?.ok ? c.warning : undefined))
      .filter(Boolean);
    onToast(
      urlWarnings.length > 0
        ? `Product details saved · ${urlWarnings.join(" ")}`
        : "Product details saved",
    );
    onSaved?.();
  }

  function cancelMeshUpload() {
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    setUploadBusy(null);
  }

  async function uploadMesh(kind: "glb" | "usdz", file: File) {
    const targetSku = detail?.parentSku ?? view?.parentSku ?? sku;
    if (!targetSku) return;
    uploadAbortRef.current?.abort();
    const ac = new AbortController();
    uploadAbortRef.current = ac;
    setUploadBusy(kind);
    try {
      const res = await uploadEmbedAsset({
        embedToken,
        kind: "product_3d",
        slot: kind,
        wooSku: targetSku,
        file,
        signal: ac.signal,
      });
      if (ac.signal.aborted) return;
      onToast(
        res.ok
          ? `.${kind} attached (Activity Log Undo does not reverse mesh — re-upload to replace)`
          : res.error,
      );
      if (res.ok) {
        const refreshed = await getProduct3dSlots(targetSku, embedToken);
        if (refreshed.ok) setSlots(refreshed.slots);
        onSaved?.();
      }
    } catch (error: unknown) {
      const aborted =
        (error instanceof DOMException && error.name === "AbortError") ||
        (error instanceof Error && error.name === "AbortError");
      if (!aborted) {
        onToast(error instanceof Error ? error.message : "Mesh upload failed");
      }
    } finally {
      if (uploadAbortRef.current === ac) uploadAbortRef.current = null;
      setUploadBusy((prev) => (prev === kind ? null : prev));
    }
  }

  function openStagedPhoto(file: File | null = null) {
    setStagedPhotoReplace({ initialFile: file });
  }

  async function uploadCustomerDocument(file: File) {
    const targetSku = (detail?.parentSku ?? view?.parentSku ?? sku).trim().toUpperCase();
    if (!targetSku) return;
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      onToast("Only PDF documents are supported.");
      return;
    }
    const title =
      docTitle.trim() ||
      file.name.replace(/\.pdf$/i, "").replace(/[_-]+/g, " ").trim() ||
      "Product document";
    setDocUploadBusy(true);
    try {
      const signed = await presignCustomerDocumentUploadAction({
        filename: file.name,
        byteSize: file.size,
        contentType: file.type || "application/pdf",
        embedToken,
      });
      if (!signed.ok) {
        onToast(signed.error);
        return;
      }
      const put = await fetch(signed.signedUrl, {
        method: "PUT",
        headers: { "content-type": signed.contentType },
        body: file,
      });
      if (!put.ok) {
        onToast(`Upload failed (HTTP ${put.status})`);
        return;
      }
      const confirmed = await confirmCustomerDocumentUploadAction({
        documentId: signed.documentId,
        storagePath: signed.path,
        title,
        documentType: docType,
        originalFilename: file.name,
        byteSize: file.size,
        isPublished: true,
        assignGlobalSkus: [targetSku],
        embedToken,
      });
      if (!confirmed.ok) {
        onToast(confirmed.error);
        return;
      }
      setCustomerDocs((prev) => {
        const without = prev.filter((d) => d.id !== confirmed.document.id);
        return [...without, confirmed.document].sort(
          (a, b) => a.sortOrder - b.sortOrder || a.title.localeCompare(b.title),
        );
      });
      setDocTitle("");
      onToast(`Document “${confirmed.document.title}” attached to ${targetSku}`);
      onSaved?.();
    } finally {
      setDocUploadBusy(false);
    }
  }

  async function toggleDocumentAssignment(doc: CustomerDocumentRecord, assigned: boolean) {
    const targetSku = (detail?.parentSku ?? view?.parentSku ?? sku).trim().toUpperCase();
    if (!targetSku) return;
    setDocAssignBusyId(doc.id);
    const res = await setCustomerDocumentProductAssignmentAction({
      documentId: doc.id,
      globalSku: targetSku,
      assigned,
      embedToken,
    });
    setDocAssignBusyId(null);
    if (!res.ok) {
      onToast(res.error);
      return;
    }
    setCustomerDocs((prev) =>
      prev.map((d) => {
        if (d.id !== doc.id) return d;
        const skus = new Set(d.assignedSkus.map((s) => s.toUpperCase()));
        if (assigned) skus.add(targetSku);
        else skus.delete(targetSku);
        return { ...d, assignedSkus: [...skus] };
      }),
    );
  }

  async function toggleDocumentPublished(doc: CustomerDocumentRecord, published: boolean) {
    setDocAssignBusyId(doc.id);
    const res = await updateCustomerDocumentAction({
      documentId: doc.id,
      isPublished: published,
      embedToken,
    });
    setDocAssignBusyId(null);
    if (!res.ok) {
      onToast(res.error);
      return;
    }
    setCustomerDocs((prev) =>
      prev.map((d) => (d.id === doc.id ? { ...d, ...res.document } : d)),
    );
  }

  const inputClass =
    "mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 focus:border-slate-500 focus:outline-none";
  const optionClass = "bg-white text-slate-900";
  const targetDocSku = (view?.parentSku ?? sku).trim().toUpperCase();

  return (
    <div className="fixed inset-0 z-50 flex justify-end" data-testid="portal-product-drawer">
      <div className="absolute inset-0 bg-slate-900/40" onClick={onClose} />
      {/* F4 mobile: below 768px every control in the drawer is a >=44px tap target. */}
      <div className="relative flex h-full w-full max-w-2xl flex-col border-l border-[#CBD5E1] bg-[#F3F2EE] text-slate-900 shadow-2xl max-md:[&_button]:min-h-11 max-md:[&_button]:min-w-11 max-md:[&_select]:min-h-11 max-md:[&_textarea]:min-h-11 max-md:[&_input:not([type=checkbox]):not([type=radio]):not([type=file])]:min-h-11 max-md:[&_label:has(input[type=checkbox])]:min-h-11">
        <header className="flex items-start justify-between gap-3 border-b border-[#CBD5E1] bg-[#F1F5F9] px-5 py-4">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-700">
              Edit Details · 3D &amp; Gallery Studio
            </p>
            <h2 className="mt-1 truncate text-lg font-semibold text-slate-900">
              {detail?.storefrontTitle || title || sku}
            </h2>
            <p className="mt-1 flex items-center gap-2 whitespace-nowrap font-mono text-[11px] text-slate-700 max-md:flex-wrap max-md:whitespace-normal max-md:break-all">
              {sku}
              {formatSectionalSetBadge(initialListing?.sectionalBundle) ? (
                <span className="inline-flex rounded-full border border-indigo-300 bg-indigo-50 px-2 py-0.5 font-sans text-[10px] font-bold text-indigo-800">
                  {formatSectionalSetBadge(initialListing?.sectionalBundle)}
                </span>
              ) : null}
              {allListings && allListings.length > 1 ? (
                <button
                  type="button"
                  data-testid="drawer-open-sectional-builder-btn"
                  onClick={() => setSectionalBuilderOpen(true)}
                  className="inline-flex items-center rounded-md border border-indigo-300 bg-indigo-50 px-2 py-0.5 font-sans text-[10px] font-semibold text-indigo-900 hover:bg-indigo-100 max-md:min-h-11 max-md:px-3 max-md:text-xs"
                >
                  {initialListing?.sectionalBundle?.isMultiPieceSet
                    ? "Edit Sectional Set"
                    : "+ Create / Edit Sectional Set"}
                </button>
              ) : null}
              {hydrating ? (
                <span
                  className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 font-sans text-[10px] font-semibold text-slate-800"
                  data-testid="portal-drawer-hydrating"
                >
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Hydrating…
                </span>
              ) : null}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full p-2 text-slate-700 hover:bg-slate-200 hover:text-slate-900 max-md:inline-flex max-md:min-h-11 max-md:min-w-11 max-md:shrink-0 max-md:items-center max-md:justify-center"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </header>

        <div
          data-testid="portal-drawer-summary-strip"
          className="flex flex-wrap items-center gap-1.5 border-b border-[#CBD5E1] bg-white px-5 py-2"
        >
          <span className={PILL_INFO} title="SKU">
            SKU {sku}
          </span>
          <span className={PILL_INFO} data-testid="portal-drawer-summary-commerce">
            {
              STOREFRONT_COMMERCE_BADGE_LABELS[
                storefrontCommerceBadge({
                  launchPhase: initialListing?.launchPhase,
                  heroImageUrl: view?.media.imageUrl ?? initialListing?.imageUrl ?? null,
                })
              ]
            }
          </span>
          <span
            className={dimsBadge === "Ready" ? PILL_READY : PILL_AMBER}
            data-testid="portal-drawer-summary-dims"
          >
            Dims {dimsBadge}
          </span>
          <span
            className={glbUrl ? PILL_READY : PILL_AMBER}
            data-testid="portal-drawer-summary-3d"
          >
            3D {glbUrl && usdzUrl ? "Ready" : glbUrl ? "GLB only" : "Not ready"}
          </span>
          <span
            className={
              (detail?.miaApproved ?? initialListing?.miaApproved)
                ? PILL_READY
                : PILL_INFO
            }
            data-testid="portal-drawer-summary-approval"
          >
            {(detail?.miaApproved ?? initialListing?.miaApproved)
              ? "Mia Approved"
              : "Approval pending"}
          </span>
        </div>

        <div
          ref={scrollContainerRef}
          data-testid="portal-drawer-scroll"
          className="min-h-0 flex-1 overflow-y-auto px-5 py-4 pb-24"
        >
          {error ? (
            <p
              className="mb-4 rounded-lg bg-rose-50 p-3 text-sm text-rose-900"
              data-testid="portal-drawer-error"
            >
              {error}
            </p>
          ) : null}
          <div className="space-y-4">
            <LeadTimeDrawerControl
              sku={sku}
              productName={initialListing?.productName ?? null}
              embedToken={embedToken}
              onToast={(m) => onToast?.(m)}
            />
            <ComparisonApprovalPanel
              parentSku={sku}
              childSkus={view?.childSkus ?? []}
              variants={(() => {
                const childSkus = view?.childSkus ?? [sku];
                const bySku = new Map(
                  (allListings ?? []).map((l) => [
                    l.globalSku.toUpperCase(),
                    l,
                  ] as const),
                );
                const inputs = childSkus.map((childSku) => {
                  const row = bySku.get(childSku.toUpperCase());
                  const isSelf = childSku.toUpperCase() === sku.toUpperCase();
                  return {
                    globalSku: childSku,
                    productName:
                      row?.productName ||
                      title ||
                      initialListing?.productName ||
                      childSku,
                    lengthIn: isSelf
                      ? initialListing?.hubLength ?? row?.hubLength
                      : row?.hubLength ?? row?.overallWidthIn,
                    widthIn: isSelf
                      ? initialListing?.hubDepth ?? row?.hubDepth
                      : row?.hubDepth ?? row?.overallDepthIn,
                    depthIn: isSelf
                      ? initialListing?.hubDepth ?? row?.hubDepth
                      : row?.hubDepth ?? row?.overallDepthIn,
                    heightIn: isSelf
                      ? initialListing?.hubHeight ?? row?.hubHeight
                      : row?.hubHeight ?? row?.overallHeightIn,
                  };
                });
                const labels = disambiguateSiblingVariationLabels(inputs);
                return childSkus.map((childSku, idx) => {
                  const row = bySku.get(childSku.toUpperCase()) as
                    | (SectionalBuilderListingOption & {
                        launchPhase?: string | null;
                        model3dGlbUrl?: string | null;
                      })
                    | undefined;
                  const isSelf = childSku.toUpperCase() === sku.toUpperCase();
                  const msrpNum = isSelf
                    ? aluminumMsrp
                      ? Number(aluminumMsrp)
                      : initialListing?.aluminumMsrpValue ??
                        (initialListing?.aluminumMsrp
                          ? Number(initialListing.aluminumMsrp)
                          : null)
                    : row?.aluminumMsrpValue ?? null;
                  const retailPrice =
                    msrpNum != null && Number.isFinite(msrpNum)
                      ? `$${msrpNum.toFixed(2)}`
                      : null;
                  const input = inputs[idx]!;
                  return {
                    globalSku: childSku,
                    label: labels.get(childSku) ?? childSku,
                    launchPhase:
                      row?.launchPhase ??
                      (isSelf
                        ? (initialListing?.launchPhase as string | undefined)
                        : undefined) ??
                      "later",
                    retailPrice,
                    model3dGlbUrl:
                      (isSelf
                        ? initialListing?.model3dGlbUrl
                        : row?.model3dGlbUrl) ??
                      row?.model3dGlbUrl ??
                      null,
                    netDimsLabel:
                      formatConsumerVariationLabel({
                        globalSku: childSku,
                        lengthIn: input.lengthIn,
                        widthIn: input.widthIn,
                        depthIn: input.depthIn,
                        heightIn: input.heightIn,
                      }) ?? null,
                  };
                });
              })()}
              hub={{
                title: title || initialListing?.productName || sku,
                retailPrice: (() => {
                  const n = aluminumMsrp
                    ? Number(aluminumMsrp)
                    : initialListing?.aluminumMsrpValue ??
                      (initialListing?.aluminumMsrp
                        ? Number(initialListing.aluminumMsrp)
                        : NaN);
                  return Number.isFinite(n) ? `$${n.toFixed(2)}` : null;
                })(),
                netDims:
                  formatConsumerVariationLabel({
                    globalSku: sku,
                    lengthIn: initialListing?.hubLength,
                    widthIn: initialListing?.hubDepth,
                    depthIn: initialListing?.hubDepth,
                    heightIn: initialListing?.hubHeight,
                  }) ?? null,
                variations: hasVariations
                  ? `${view?.childSkus.length ?? 0} variations`
                  : "Simple",
                finishProfile: surfaceProfile,
                addons:
                  sortAssignedAddonEntries(assignedAddons)
                    .filter((a) => a.enabled !== false)
                    .map((a) => a.addonSku)
                    .join(", ") || null,
                heroUrl:
                  heroUrlLocal ??
                  view?.media.imageUrl ??
                  initialListing?.imageUrl ??
                  null,
                galleryUrls: galleryUrlsLocal,
                glbLinked: Boolean(glbUrl),
              }}
              woo={null}
              miaNotes={null}
              miaStatus={
                (detail?.miaApproved ?? initialListing?.miaApproved)
                  ? "approved"
                  : "pending"
              }
              miaReviewedBy={null}
              miaReviewedAt={null}
              embedToken={embedToken}
              glbUrl={glbUrl}
              previewSwatches={[]}
              onSetHero={(url) => void promoteHeroImage(url)}
              onDeleteGallery={(url) => void deletePhotoFromPreview(url)}
              onUploadClick={() => setPhotoPickerOpen(true)}
              onMoveGallery={(url, direction) => void moveGalleryPhoto(url, direction)}
              onAddonToggled={(addonSku, enabled) => {
                // The panel already persisted the toggle; mirror it in the drawer's live
                // state so a later Save Details never reverts it.
                setAssignedAddons((prev) => {
                  const key = addonSku.toUpperCase();
                  const hit = prev.find((e) => e.addonSku.toUpperCase() === key);
                  if (hit) {
                    return prev.map((e) =>
                      e.addonSku.toUpperCase() === key ? { ...e, enabled } : e,
                    );
                  }
                  return enabled
                    ? [...prev, { addonSku, enabled: true, priceOverride: null }]
                    : prev;
                });
              }}
              previewAddons={sortAssignedAddonEntries(assignedAddons)
                .map((a) => {
                  const skuUpper = String(a.addonSku ?? "").toUpperCase();
                  const catalog = catalogAddons.find(
                    (c) => c.addonSku.toUpperCase() === skuUpper,
                  );
                  return {
                    addonSku: skuUpper,
                    label: catalog?.displayName ?? skuUpper,
                    description: catalog?.description ?? null,
                    priceDelta:
                      a.priceOverride ?? catalog?.priceDelta ?? null,
                    pricingMode: catalog?.pricingMode ?? "flat",
                    enabled: a.enabled !== false,
                    dependsOnArms:
                      IRONWOOD_REQUIRES_ARMS_ADDON_SKUS.has(skuUpper),
                    isHeadrestFabric: skuUpper === HEADREST_FABRIC_ADDON_SKU,
                    hubManaged: true,
                  };
                })}
              onToast={(msg, ok) => {
                setError(ok === false ? msg : null);
              }}
            />
            <section className={SECTION_CARD_CLASS}>
              <div className={SECTION_HEADER_BAR}>
                <h3 className={LABEL_CLASS}>Read-Only Locked SKUs</h3>
              </div>
              <div className="space-y-1.5 p-4">
                <p className="inline-flex items-center gap-1.5 whitespace-nowrap font-mono text-xs text-slate-900">
                  <Lock className="h-3 w-3" />
                  Parent: {view?.parentSku ?? sku}
                </p>
                {hasVariations
                  ? view!.childSkus.map((c) => (
                      <p
                        key={c}
                        className="whitespace-nowrap font-mono text-[11px] text-slate-700"
                      >
                        Variation: {c}
                      </p>
                    ))
                  : (
                    <p className="text-[12px] text-slate-500">
                      {detail
                        ? "Simple item — no -LS / -RS variations"
                        : "Resolving variations…"}
                    </p>
                  )}
              </div>
            </section>

            <section
              className={SECTION_CARD_CLASS}
              data-testid="portal-drawer-size-family-section"
            >
              <div className={SECTION_HEADER_BAR}>
                <h3 className={LABEL_CLASS}>Woo Size Family</h3>
              </div>
              <div className="p-4">
              <label className="flex items-start gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={wooSizeVariationOf}
                  onChange={(e) => {
                    const on = e.target.checked;
                    setWooSizeVariationOf(on);
                    if (on && !wooSizeParentKey.trim()) {
                      setWooSizeParentKey(
                        detail?.suggestedSizeParentKey ||
                          view?.suggestedSizeParentKey ||
                          "",
                      );
                    }
                  }}
                  data-testid="portal-drawer-size-variation-of-parent"
                  className="mt-0.5"
                />
                <span>
                  Size variation of a base parent product
                  <span className="mt-0.5 block text-[10px] text-slate-500">
                    Hub SKU, price floor, and Katana link stay on this size. Woo shows it under
                    one Variable product ({`{ANCHOR}-PARENT`}).
                  </span>
                </span>
              </label>
              {wooSizeVariationOf ? (
                <div className="mt-3 space-y-2">
                  <label className={`block ${LABEL_CLASS}`}>
                    Parent family key
                    <input
                      value={wooSizeParentKey}
                      onChange={(e) => setWooSizeParentKey(e.target.value)}
                      list="portal-drawer-size-parent-options"
                      data-testid="portal-drawer-size-parent-key"
                      className={inputClass}
                      placeholder='e.g. bravada coffee table'
                    />
                  </label>
                  <datalist id="portal-drawer-size-parent-options">
                    {(detail?.suggestedSizeParentKey
                      ? [detail.suggestedSizeParentKey]
                      : []
                    ).map((k) => (
                      <option key={k} value={k} />
                    ))}
                    {(detail?.sizeFamilySiblingSkus ?? []).map((s) => (
                      <option key={`sib-${s}`} value={s} />
                    ))}
                  </datalist>
                  <label className={`block ${LABEL_CLASS}`}>
                    Preferred Woo parent anchor SKU (optional)
                    <select
                      value={wooSizeAnchorSku}
                      onChange={(e) => setWooSizeAnchorSku(e.target.value)}
                      data-testid="portal-drawer-size-anchor-sku"
                      className={inputClass}
                    >
                      <option value="">Auto (first family member)</option>
                      {(detail?.sizeFamilySiblingSkus?.length
                        ? detail.sizeFamilySiblingSkus
                        : [detail?.parentSku ?? sku]
                      ).map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              ) : null}
              </div>
            </section>

            <div ref={katanaRef}>
              <KatanaMatchPicker
                hubSku={view?.parentSku ?? sku}
                hubName={detail?.storefrontTitle || title || view?.factoryName}
                aliasSkus={previousSkusForKatana}
                targetKind="product"
                variant="card"
                katanaVariantId={detail?.katanaVariantId ?? initialListing?.katanaVariantId ?? null}
                katanaMatchedSku={detail?.katanaMatchedSku ?? initialListing?.katanaMatchedSku ?? null}
                katanaMatchedName={detail?.katanaMatchedName ?? initialListing?.katanaMatchedName ?? null}
                katanaMatchLocked={Boolean(detail?.katanaMatchLocked ?? initialListing?.katanaMatchLocked)}
                onToast={onToast}
                onMatched={(next) => {
                  setDetail((prev) =>
                    prev
                      ? {
                          ...prev,
                          katanaVariantId: next.katanaVariantId,
                          katanaMatchedSku: next.katanaMatchedSku,
                          katanaMatchedName: next.katanaMatchedName,
                          katanaMatchLocked: next.katanaMatchLocked,
                        }
                      : prev,
                  );
                  onSaved?.();
                }}
              />
            </div>

            {view?.spotCheckNote ? (
              <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                {view.spotCheckNote}
              </p>
            ) : null}

            <LineItemQcNotepad
              globalSku={view?.parentSku ?? sku}
              entityKind="product"
              onToast={onToast}
            />

            <section className={SECTION_CLASS}>
              <label className={LABEL_CLASS}>
                Storefront Display Title
                <input
                  ref={titleRef}
                  value={title}
                  onChange={(e) => touch("title", setTitle)(e.target.value)}
                  data-testid="portal-drawer-title"
                  className={inputClass}
                />
              </label>
              {(() => {
                const sizeFix = normalizeSizeChildDisplayTitle({
                  globalSku: sku,
                  title,
                  productName: detail?.factoryName ?? initialListing?.productName,
                  widthIn: bdWidth || initialListing?.hubLength,
                  depthIn: bdDepth || initialListing?.hubDepth,
                  diameterIn: bdDiameter,
                });
                if (!sizeFix.titleHadMismatchedSize) return null;
                return (
                  <div
                    className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-950"
                    data-testid="portal-drawer-size-title-fix-banner"
                  >
                    <span>
                      Stored title shows <strong>{sizeFix.mismatchedSizeToken}</strong>, but SKU{" "}
                      <span className="font-mono">{sku}</span> is{" "}
                      <strong>{sizeFix.skuPrimarySizeIn}&quot;</strong>.
                    </span>
                    <button
                      type="button"
                      data-testid="portal-drawer-fix-size-title-btn"
                      onClick={() => {
                        touch("title", setTitle)(sizeFix.suggestedTitle);
                        onToast(`Title updated to "${sizeFix.suggestedTitle}" — click Save to persist`);
                      }}
                      className="rounded-md bg-amber-700 px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-amber-800"
                    >
                      Fix Size Title → {sizeFix.suggestedTitle}
                    </button>
                  </div>
                );
              })()}
              {nameRemintSuggestion.changed && !remintSuggestion.changed ? (
                <div
                  className="mt-3 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5"
                  data-testid="portal-drawer-name-sku-banner"
                >
                  <p className="text-[12px] font-semibold text-amber-950">
                    Suggested SKU ({nameRemintSuggestion.suggestedSku})
                  </p>
                  <p className="mt-1 text-[11px] text-amber-900">
                    Display title no longer matches {nameRemintSuggestion.currentSku}. Update SKU
                    to Match Name remints the Hub SKU, keeps the old code as an alias, marks
                    sync_to_woo, and preserves Hub pricing floors.
                  </p>
                  <button
                    type="button"
                    data-testid="portal-drawer-update-sku-to-match-name"
                    disabled={reminting || saving}
                    onClick={() => {
                      const ok = window.confirm(
                        `Update SKU ${nameRemintSuggestion.currentSku} → ${nameRemintSuggestion.suggestedSku}?\n\nThe previous SKU stays as a legacy alias for Katana/Woo/QBO. This cannot silently flip ledger modes.`,
                      );
                      if (!ok) return;
                      setReminting(true);
                      void (async () => {
                        const res = await remintFinSkuFromProductNameAction({
                          currentSku: nameRemintSuggestion.currentSku,
                          productName: title.trim(),
                          suggestedSku: nameRemintSuggestion.suggestedSku,
                          length: bdWidth || undefined,
                          depth: bdDepth || undefined,
                          embedToken,
                        });
                        setReminting(false);
                        if (!res.ok) {
                          onToast(res.error);
                          return;
                        }
                        onToast(
                          `SKU reminted ${res.fromSku} → ${res.toSku} (alias retained, website sync enabled)`,
                        );
                        onSaved?.();
                        onClose();
                      })();
                    }}
                    className="mt-2 rounded-lg bg-amber-900 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-amber-950 disabled:opacity-50"
                  >
                    {reminting ? "Updating…" : "Update SKU to Match Name"}
                  </button>
                </div>
              ) : null}
              <p className="mt-1 text-[12px] text-slate-500">
                Factory name: {view?.factoryName ?? sku}
                {" · "}Preserve acronyms BH / SH / OD / LED
              </p>
              <label className="mt-2 flex items-start gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={applyFamilyTitle}
                  onChange={(e) => setApplyFamilyTitle(e.target.checked)}
                  data-testid="portal-drawer-apply-family-title"
                  className="mt-0.5"
                />
                <span>Apply clean family title to all sibling sizes in this family</span>
              </label>
              {view?.configPill ? (
                <span className={`mt-2 inline-flex ${PILL_INFO}`}>{view.configPill}</span>
              ) : null}
              <label className={`mt-3 block ${LABEL_CLASS}`}>
                Product Subtitle / Size Line (Shown Under Title on Website)
                <input
                  value={subheaderText}
                  onChange={(e) =>
                    touch("subheaderText", setSubheaderText)(e.target.value)
                  }
                  data-testid="portal-drawer-subheader-text"
                  className={inputClass}
                  placeholder='e.g. 34" x 34" x 31" BH (Club Chair)'
                />
              </label>
              <p className="mt-1 text-[12px] text-slate-500">
                This is the line shoppers see under the product title and above the
                price on the website (for example, a size callout). Leave blank to
                keep the website&apos;s default &quot;Starting at&quot; text when
                there is no size menu. Saving here and syncing Hub → Website updates
                that exact line.
              </p>
            </section>

            <CollapsibleDrawerSection
              sectionKey="description"
              title="Customer Description"
              open={openSections.description}
              onToggle={toggleSection}
              testId="portal-drawer-customer-description"
              sectionRef={descriptionRef}
            >
              <label className={LABEL_CLASS}>
                Short Description
                <textarea
                  value={shortDescription}
                  onChange={(e) =>
                    touch("shortDescription", setShortDescription)(e.target.value)
                  }
                  rows={2}
                  data-testid="portal-drawer-short-description"
                  className={inputClass}
                  placeholder="WooCommerce short description (product card blurb)"
                />
              </label>
              <label className={`mt-3 block ${LABEL_CLASS}`}>
                Description / Copy
                <textarea
                  value={description}
                  onChange={(e) => touch("description", setDescription)(e.target.value)}
                  rows={4}
                  data-testid="portal-drawer-description"
                  className={inputClass}
                />
              </label>
            </CollapsibleDrawerSection>

            <section className={SECTION_CLASS}>
              <label className={LABEL_CLASS}>
                <span className="flex items-center justify-between gap-2">
                  <span>Aluminum Storefront MSRP</span>
                  {!canEditPrices ? (
                    <span
                      data-testid="portal-drawer-alu-msrp-admin-badge"
                      className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-[10px] font-semibold normal-case tracking-normal text-slate-700"
                    >
                      <Lock className="h-2.5 w-2.5" />
                      Admin Only
                    </span>
                  ) : null}
                </span>
                <input
                  value={aluminumMsrp}
                  onChange={(e) => {
                    if (!canEditPrices) return;
                    touch("msrp", setAluminumMsrp)(e.target.value);
                  }}
                  disabled={!canEditPrices}
                  readOnly={!canEditPrices}
                  inputMode="decimal"
                  placeholder={
                    !canEditPrices && detail?.aluminumMsrp ? detail.aluminumMsrp : "0.00"
                  }
                  data-testid="portal-drawer-alu-msrp"
                  className={`${inputClass} ${
                    !canEditPrices
                      ? "cursor-not-allowed bg-slate-100 text-slate-600"
                      : ""
                  }`}
                />
              </label>
              {!canEditPrices ? (
                <p className="mt-1 text-[12px] text-slate-500">
                  Pricing is managed by Hub Admins. All other product details remain editable.
                </p>
              ) : null}
            </section>

            <CollapsibleDrawerSection
              sectionKey="addons"
              title="Storefront Add-Ons (not Finishes)"
              open={openSections.addons}
              onToggle={toggleSection}
              testId="portal-drawer-addons"
              sectionRef={addonsRef}
              badge={
                <span className={PILL_INFO}>
                  {(assignedAddons ?? []).filter((a) => a.enabled).length} on
                </span>
              }
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-slate-600">
                  Optional customer upgrades (pillows, covers, accents) — separate from
                  Finish FAB/PWD/DKT swatches. Manage catalog rows under Finishes →
                  Storefront Add-Ons or edit prices here.
                </p>
                {(assignedAddons ?? []).some(
                  (a) => a.enabled && isThrowPillowAddonSku(a.addonSku),
                ) ? (
                  <span
                    data-testid="portal-drawer-pillow-fabric-hub-managed"
                    className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800"
                    title={HUB_MANAGED_PILLOW_FABRIC_BADGE}
                  >
                    {HUB_MANAGED_PILLOW_FABRIC_BADGE}
                  </span>
                ) : null}
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    data-testid="portal-drawer-addons-defaults"
                    onClick={() => {
                      touchedRef.current.add("assignedAddons");
                      setAssignedAddons(
                        computeDefaultAssignedAddons(
                          {
                            archetype: view?.productArchetype,
                            globalSku: view?.parentSku ?? sku,
                            productName: title || view?.factoryName,
                          },
                          catalogAddons,
                        ),
                      );
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    Apply Archetype Defaults
                  </button>
                  <button
                    type="button"
                    data-testid="portal-drawer-addons-select-all"
                    onClick={() => {
                      touchedRef.current.add("assignedAddons");
                      const bySku = new Map(
                        assignedAddons.map((e) => [e.addonSku.toUpperCase(), e]),
                      );
                      setAssignedAddons(
                        catalogAddons
                          .filter((a) => a.isActive)
                          .map((a) => ({
                            ...bySku.get(a.addonSku.toUpperCase()),
                            addonSku: a.addonSku,
                            enabled: true,
                            priceOverride: bySku.get(a.addonSku.toUpperCase())?.priceOverride ?? null,
                          })),
                      );
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    Select All
                  </button>
                  <button
                    type="button"
                    data-testid="portal-drawer-addons-clear-all"
                    onClick={() => {
                      touchedRef.current.add("assignedAddons");
                      // Phase 5.1: disable (keep overrides / staged choices / order) — never
                      // drop entries, so a partner Clear All is not an add-on price edit.
                      setAssignedAddons((prev) => prev.map((e) => ({ ...e, enabled: false })));
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    Clear All
                  </button>
                </div>
              </div>

              {(() => {
                // Phase 5.1: storefront display order for the assigned (enabled) add-ons.
                const orderedOn = sortAssignedAddonEntries(assignedAddons).filter(
                  (e) => e.enabled === true,
                );
                if (orderedOn.length === 0) return null;
                const labelFor = (s: string) =>
                  catalogAddons.find((c) => c.addonSku.toUpperCase() === s.toUpperCase())
                    ?.displayName ?? s;
                const move = (s: string, direction: "up" | "down") => {
                  touchedRef.current.add("assignedAddons");
                  setAssignedAddons((prev) => moveAssignedAddonEntry(prev, s, direction));
                };
                return (
                  <div
                    className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-2"
                    data-testid="portal-drawer-addon-order"
                  >
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-600">
                      Storefront order (top shows first on the website)
                    </p>
                    <ol className="mt-1.5 space-y-1">
                      {orderedOn.map((e, i) => (
                        <li
                          key={e.addonSku}
                          className="flex items-center justify-between gap-2 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-800"
                        >
                          <span className="min-w-0 truncate">
                            {i + 1}. {labelFor(e.addonSku)}
                          </span>
                          <span className="flex shrink-0 gap-1">
                            <button
                              type="button"
                              aria-label={`Move ${e.addonSku} up`}
                              data-testid={`portal-drawer-addon-move-up-${e.addonSku}`}
                              disabled={i === 0}
                              onClick={() => move(e.addonSku, "up")}
                              className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              aria-label={`Move ${e.addonSku} down`}
                              data-testid={`portal-drawer-addon-move-down-${e.addonSku}`}
                              disabled={i === orderedOn.length - 1}
                              onClick={() => move(e.addonSku, "down")}
                              className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                            >
                              ↓
                            </button>
                          </span>
                        </li>
                      ))}
                    </ol>
                  </div>
                );
              })()}

              {catalogAddons.filter(
                (a) => a.isActive && !isRemovedStorefrontAddon(a.addonSku),
              ).length === 0 ? (
                <p className="mt-3 text-xs text-slate-600">
                  No active storefront add-ons configured yet. Manage add-ons in Finishes → Storefront Add-Ons.
                </p>
              ) : (
                <div className="mt-3 space-y-2">
                  {catalogAddons
                    .filter((a) => a.isActive && !isRemovedStorefrontAddon(a.addonSku))
                    .slice()
                    .sort((a, b) =>
                      compareStorefrontAddonSkus(a.addonSku, b.addonSku),
                    )
                    .map((addon) => {
                      const entry = assignedAddons.find(
                        (e) => e.addonSku.toUpperCase() === addon.addonSku.toUpperCase(),
                      );
                      const isOn = Boolean(entry?.enabled);
                      const overrideStr =
                        entry?.priceOverride != null ? String(entry.priceOverride) : "";
                      const hasStagedChoice = Boolean(
                        entry?.options?.length || entry?.requiredChoiceLabel || entry?.qboItemSku,
                      );
                      const showChoiceEditor =
                        hasStagedChoice ||
                        (isOn &&
                          addon.addonSku.toUpperCase() === WEATHER_PROOF_COVER_ADDON_SKU);
                      const patchEntry = (patch: Partial<AssignedAddonEntry>) => {
                        touchedRef.current.add("assignedAddons");
                        setAssignedAddons((prev) =>
                          prev.map((x) =>
                            x.addonSku.toUpperCase() === addon.addonSku.toUpperCase()
                              ? { ...x, ...patch }
                              : x,
                          ),
                        );
                      };
                      const draft = addonDrafts[addon.addonSku] ?? {
                        displayName: addon.displayName,
                        description: addon.description,
                      };
                      const addonBusy = addonSaveBusy === addon.addonSku;
                      return (
                        <div
                          key={addon.addonSku}
                          data-testid={`portal-drawer-addon-${addon.addonSku}`}
                          className={`space-y-2 rounded-lg border px-3 py-2 ${
                            isOn
                              ? "border-emerald-300 bg-emerald-50/50"
                              : "border-slate-200 bg-white"
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2">
                              <input
                                type="checkbox"
                                checked={isOn}
                                data-testid={`portal-drawer-addon-toggle-${addon.addonSku}`}
                                onChange={(e) => {
                                  touchedRef.current.add("assignedAddons");
                                  const checked = e.target.checked;
                                  setAssignedAddons((prev) => {
                                    const filtered = prev.filter(
                                      (x) =>
                                        x.addonSku.toUpperCase() !==
                                        addon.addonSku.toUpperCase(),
                                    );
                                    // Staged cover price / Gray-Tan choices, custom +$ and order
                                    // persist while off (Phase 5.1: uncheck never drops the entry).
                                    if (!checked) {
                                      return entry
                                        ? [...filtered, { ...entry, enabled: false }]
                                        : filtered;
                                    }
                                    return [
                                      ...filtered,
                                      {
                                        ...entry,
                                        addonSku: addon.addonSku,
                                        enabled: true,
                                        priceOverride: entry?.priceOverride ?? null,
                                      },
                                    ];
                                  });
                                }}
                                className="mt-1"
                              />
                              <span className="min-w-0">
                                <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-600">
                                  <Lock className="h-3 w-3" />
                                  <span className="font-mono">{addon.addonSku}</span>
                                  <span className="font-mono text-slate-500">
                                    {formatAddonPriceLabel(
                                      addon.priceDelta,
                                      addon.pricingMode ?? "flat",
                                    )}
                                  </span>
                                  <span
                                    data-testid={`portal-drawer-addon-hub-managed-${addon.addonSku}`}
                                    className="rounded-full border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-900"
                                  >
                                    {HUB_MANAGED_BADGE}
                                  </span>
                                  <span
                                    title={
                                      addon.katanaMatchedSku || addon.katanaVariantId != null
                                        ? `Linked to Katana SKU ${addon.katanaMatchedSku ?? `#${addon.katanaVariantId}`}`
                                        : "Included on WooCommerce checkout & printed as a production note on the Katana Sales Order; link a physical SKU anytime in Finishes → Storefront Add-Ons"
                                    }
                                    className={`rounded-full border px-1.5 py-0.5 text-[9px] font-semibold ${
                                      addon.katanaVariantId != null
                                        ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                                        : "border-slate-300 bg-slate-100 text-slate-700"
                                    }`}
                                  >
                                    {addon.katanaMatchedSku
                                      ? `Katana: ${addon.katanaMatchedSku}`
                                      : addon.katanaVariantId != null
                                        ? `Katana #${addon.katanaVariantId}`
                                        : "Order Note (No Katana SKU)"}
                                  </span>
                                </span>
                              </span>
                            </label>
                            <label
                              className="flex items-center gap-1 text-[10px] font-semibold text-slate-700"
                              title={
                                canEditPrices
                                  ? "Leave blank to charge the default +$ price, or enter a custom +$ price for this product/family"
                                  : "Admin Only — add-on price overrides are locked"
                              }
                            >
                              <span>Custom +$</span>
                              <input
                                type="text"
                                inputMode="decimal"
                                placeholder={addon.priceDelta.toFixed(2)}
                                title={
                                  canEditPrices
                                    ? "Leave blank to charge the default +$ price, or enter a custom +$ price for this product/family"
                                    : "Admin Only — add-on price overrides are locked"
                                }
                                value={overrideStr}
                                disabled={(!isOn && !hasStagedChoice) || !canEditPrices}
                                readOnly={!canEditPrices}
                                data-testid={`portal-drawer-addon-override-${addon.addonSku}`}
                                onChange={(e) => {
                                  if (!canEditPrices) return;
                                  const raw = e.target.value.replace(/[^0-9.]/g, "");
                                  const parsed = raw === "" ? null : Number(raw);
                                  patchEntry({
                                    priceOverride:
                                      parsed != null && Number.isFinite(parsed) ? parsed : null,
                                  });
                                }}
                                className="w-20 rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs text-slate-900 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400"
                              />
                            </label>
                          </div>
                          {showChoiceEditor && entry ? (
                            <div
                              data-testid={`portal-drawer-addon-choice-${addon.addonSku}`}
                              className="grid gap-2 rounded border border-amber-200 bg-amber-50/50 px-2 py-1.5 sm:grid-cols-3"
                            >
                              <label className="text-[10px] font-semibold uppercase text-slate-700">
                                Required choice label
                                <input
                                  value={entry.requiredChoiceLabel ?? ""}
                                  placeholder="Cover Color"
                                  data-testid={`portal-drawer-addon-choice-label-${addon.addonSku}`}
                                  onChange={(e) =>
                                    patchEntry({ requiredChoiceLabel: e.target.value || null })
                                  }
                                  className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                                />
                              </label>
                              <div className="text-[10px] font-semibold uppercase text-slate-700">
                                Shopper options
                                <div className="mt-1 flex flex-wrap gap-1">
                                  {[...new Set(["Gray", "Tan", ...(entry.options ?? [])])].map(
                                    (opt) => {
                                      const selected = (entry.options ?? []).includes(opt);
                                      return (
                                        <button
                                          key={opt}
                                          type="button"
                                          data-testid={`portal-drawer-addon-option-${addon.addonSku}-${opt}`}
                                          aria-pressed={selected}
                                          onClick={() =>
                                            patchEntry({
                                              options: selected
                                                ? (entry.options ?? []).filter((o) => o !== opt)
                                                : [...(entry.options ?? []), opt],
                                            })
                                          }
                                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold normal-case ${
                                            selected
                                              ? "border-amber-600 bg-amber-600 text-white"
                                              : "border-slate-300 bg-white text-slate-700"
                                          }`}
                                        >
                                          {opt}
                                        </button>
                                      );
                                    },
                                  )}
                                </div>
                              </div>
                              <div className="text-[10px] text-slate-600">
                                <span className="font-semibold uppercase text-slate-700">
                                  QBO item
                                </span>
                                <span
                                  className="mt-1 block font-mono"
                                  data-testid={`portal-drawer-addon-qbo-${addon.addonSku}`}
                                >
                                  {entry.qboItemSku ?? "—"}
                                </span>
                                <span className="mt-1 block">
                                  {isOn
                                    ? "On — publishes with the next Woo sync"
                                    : "Staged · off (not on WooCommerce)"}
                                </span>
                              </div>
                            </div>
                          ) : null}
                          <div className="grid gap-2 sm:grid-cols-2">
                            <label className="text-[10px] font-semibold uppercase text-slate-700">
                              Display name
                              <input
                                value={draft.displayName}
                                data-testid={`portal-drawer-addon-name-${addon.addonSku}`}
                                onChange={(e) => {
                                  touchedRef.current.add("addonDrafts");
                                  setAddonDrafts((prev) => ({
                                    ...prev,
                                    [addon.addonSku]: {
                                      ...draft,
                                      displayName: e.target.value,
                                    },
                                  }));
                                }}
                                className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                              />
                            </label>
                            <label className="text-[10px] font-semibold uppercase text-slate-700">
                              Helper text
                              <input
                                value={draft.description}
                                data-testid={`portal-drawer-addon-desc-${addon.addonSku}`}
                                onChange={(e) => {
                                  touchedRef.current.add("addonDrafts");
                                  setAddonDrafts((prev) => ({
                                    ...prev,
                                    [addon.addonSku]: {
                                      ...draft,
                                      description: e.target.value,
                                    },
                                  }));
                                }}
                                className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                              />
                            </label>
                          </div>
                          <div className="flex justify-end">
                            <button
                              type="button"
                              disabled={addonBusy}
                              data-testid={`portal-drawer-addon-save-copy-${addon.addonSku}`}
                              onClick={() => {
                                void (async () => {
                                  setAddonSaveBusy(addon.addonSku);
                                  const res = await saveStorefrontAddonAction({
                                    addonSku: addon.addonSku,
                                    expectedAddonSku: addon.addonSku,
                                    displayName: draft.displayName,
                                    description: draft.description,
                                    priceDelta: addon.priceDelta,
                                    applicableArchetypes: addon.applicableArchetypes,
                                    isActive: addon.isActive,
                                    sortOrder: addon.sortOrder,
                                    pricingMode: addon.pricingMode,
                                    embedToken,
                                  });
                                  setAddonSaveBusy(null);
                                  if (!res.ok) {
                                    onToast(res.error);
                                    return;
                                  }
                                  setCatalogAddons((prev) =>
                                    prev.map((a) =>
                                      a.addonSku === addon.addonSku ? res.addon : a,
                                    ),
                                  );
                                  onToast(`Saved add-on copy for ${addon.addonSku}`);
                                })();
                              }}
                              className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                            >
                              {addonBusy ? "Saving…" : "Save add-on copy"}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                </div>
              )}

              <label className="mt-3 flex items-start gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={applyFamilyAddons}
                  onChange={(e) => setApplyFamilyAddons(e.target.checked)}
                  data-testid="portal-drawer-apply-family-addons"
                  className="mt-0.5"
                />
                <span>Apply Add-Ons to all sizes in this Website Family</span>
              </label>
            </CollapsibleDrawerSection>

            <section
              ref={documentsRef}
              className={SECTION_CARD_CLASS}
              data-testid="portal-drawer-documents"
            >
              <div className={SECTION_HEADER_BAR}>
                <h3 className={LABEL_CLASS}>Customer Documents (PDF downloads)</h3>
              </div>
              <div className="p-4">
                <p className="text-[12px] text-slate-500">
                  Mounting specs, FAQs/installation sheets, and care guides shown on the
                  storefront for this product only.
                </p>

              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className={SMALL_LABEL_CLASS}>
                  Title / label
                  <input
                    value={docTitle}
                    onChange={(e) => setDocTitle(e.target.value)}
                    placeholder="e.g. Mounting Specs — Solana Sofa"
                    className={inputClass}
                    data-testid="portal-drawer-doc-title"
                  />
                </label>
                <label className={SMALL_LABEL_CLASS}>
                  Document type
                  <select
                    value={docType}
                    onChange={(e) => setDocType(e.target.value as CustomerDocumentType)}
                    className={inputClass}
                    data-testid="portal-drawer-doc-type"
                  >
                    {CUSTOMER_DOCUMENT_TYPES.map((t) => (
                      <option key={t} value={t} className={optionClass}>
                        {CUSTOMER_DOCUMENT_TYPE_LABELS[t]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="mt-3">
                <DropButton
                  label={docUploadBusy ? "Uploading PDF…" : "Upload PDF & assign to this product"}
                  accept=".pdf,application/pdf"
                  busy={docUploadBusy}
                  disabled={docUploadBusy}
                  onFile={(f) => void uploadCustomerDocument(f)}
                  testId="portal-drawer-doc-upload"
                />
              </div>

              {customerDocs.length === 0 ? (
                <p className="mt-3 text-xs text-slate-600">
                  No customer documents in the library yet. Upload a PDF above to attach it to{" "}
                  <span className="font-mono">{targetDocSku}</span>.
                </p>
              ) : (
                <div className="mt-3 space-y-2">
                  {customerDocs.map((doc) => {
                    const isAssigned = doc.assignedSkus.some(
                      (s) => s.toUpperCase() === targetDocSku,
                    );
                    const busy = docAssignBusyId === doc.id;
                    return (
                      <div
                        key={doc.id}
                        data-testid={`portal-drawer-doc-${doc.id}`}
                        className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 ${
                          isAssigned
                            ? "border-emerald-300 bg-emerald-50/50"
                            : "border-slate-200 bg-white"
                        }`}
                      >
                        <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2">
                          <input
                            type="checkbox"
                            checked={isAssigned}
                            disabled={busy}
                            data-testid={`portal-drawer-doc-assign-${doc.id}`}
                            onChange={(e) =>
                              void toggleDocumentAssignment(doc, e.target.checked)
                            }
                            className="mt-1"
                          />
                          <span className="min-w-0">
                            <span className="block text-xs font-semibold text-slate-900">
                              {doc.title}
                            </span>
                            <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-600">
                              <span>
                                {CUSTOMER_DOCUMENT_TYPE_LABELS[doc.documentType] ??
                                  doc.documentType}
                              </span>
                              <span className="font-mono">{doc.originalFilename}</span>
                              {!doc.isPublished ? (
                                <span className="rounded-full border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[9px] font-semibold text-amber-950">
                                  Draft
                                </span>
                              ) : null}
                            </span>
                          </span>
                        </label>
                        <button
                          type="button"
                          disabled={busy}
                          data-testid={`portal-drawer-doc-publish-${doc.id}`}
                          onClick={() =>
                            void toggleDocumentPublished(doc, !doc.isPublished)
                          }
                          className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                        >
                          {doc.isPublished ? "Unpublish" : "Publish"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
              </div>
            </section>

            <section className={SECTION_CLASS}>
              <label className={LABEL_CLASS}>
                Surface Profile
                <select
                  ref={surfaceRef}
                  value={surfaceProfile}
                  onChange={(e) =>
                    touch("surface", setSurfaceProfile)(e.target.value as SurfaceProfile)
                  }
                  data-testid="portal-drawer-surface-profile"
                  className={inputClass}
                >
                  {SURFACE_PROFILE_OPTIONS.map((opt) => (
                    <option key={opt} value={opt} className={optionClass}>
                      {opt}
                    </option>
                  ))}
                </select>
              </label>
            </section>

            {showBuildDims ? (
              <section className={SECTION_CARD_CLASS} data-testid="portal-drawer-build-dims">
                <div className={SECTION_HEADER_BAR}>
                  <h3 className={LABEL_CLASS}>Build Dimensions</h3>
                  {detail?.freightAutoDerived ? (
                    <span className={PILL_READY}>Auto-derived from Build Dims</span>
                  ) : null}
                </div>
                <div className="p-4">
                {remintSuggestion.changed ? (
                  <div
                    className="mt-3 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5"
                    data-testid="portal-drawer-suggested-sku-banner"
                  >
                    <p className="text-[12px] font-semibold text-amber-950">
                      Suggested SKU ({remintSuggestion.suggestedSku})
                    </p>
                    <p className="mt-1 text-[11px] text-amber-900">
                      Dimensions no longer match {remintSuggestion.currentSku}
                      {remintSuggestion.sizeLabel
                        ? ` — footprint ${remintSuggestion.sizeLabel}`
                        : ""}
                      . Apply remints the Hub SKU, keeps the old code as an alias, and
                      preserves Hub pricing floors.
                    </p>
                    <button
                      type="button"
                      data-testid="portal-drawer-apply-new-sku"
                      disabled={reminting || saving}
                      onClick={() => {
                        setReminting(true);
                        void (async () => {
                          const res = await remintFinSkuFromDimsAction({
                            currentSku: remintSuggestion.currentSku,
                            suggestedSku: remintSuggestion.suggestedSku,
                            dims: {
                              overallWidthIn: numOrNull(bdWidth),
                              overallDepthIn: numOrNull(bdDepth),
                              diameterIn: numOrNull(bdDiameter),
                            },
                            embedToken,
                          });
                          setReminting(false);
                          if (!res.ok) {
                            onToast(res.error);
                            return;
                          }
                          onToast(
                            `SKU reminted ${res.fromSku} → ${res.toSku} (alias retained)`,
                          );
                          onSaved?.();
                          onClose();
                        })();
                      }}
                      className="mt-2 rounded-lg bg-amber-900 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-amber-950 disabled:opacity-50"
                    >
                      {reminting ? "Applying…" : "1-Click Apply New SKU"}
                    </button>
                  </div>
                ) : null}
                <div className="mt-3 grid grid-cols-3 gap-2">
                  <label className={SMALL_LABEL_CLASS}>
                    Width (W)
                    <input value={bdWidth} onChange={(e) => touch("bdWidth", setBdWidth)(e.target.value)} className={inputClass} data-testid="portal-drawer-bd-width" />
                  </label>
                  <label className={SMALL_LABEL_CLASS}>
                    Depth (D)
                    <input value={bdDepth} onChange={(e) => touch("bdDepth", setBdDepth)(e.target.value)} className={inputClass} data-testid="portal-drawer-bd-depth" />
                  </label>
                  <label className={SMALL_LABEL_CLASS}>
                    Height (H)
                    <input value={bdHeight} onChange={(e) => touch("bdHeight", setBdHeight)(e.target.value)} className={inputClass} data-testid="portal-drawer-bd-height" />
                  </label>
                </div>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  <label className={SMALL_LABEL_CLASS}>
                    Diameter
                    <input
                      value={bdDiameter}
                      onChange={(e) => {
                        touchedRef.current.add("bdDiameter");
                        touchedRef.current.add("bdRadius");
                        setBdDiameter(e.target.value);
                        const d = Number(e.target.value);
                        if (Number.isFinite(d) && d > 0) {
                          const synced = syncDiameterRadius({ diameterIn: d, changed: "diameter" });
                          setBdRadius(String(synced.radiusIn));
                        }
                      }}
                      className={inputClass}
                      data-testid="portal-drawer-bd-diameter"
                    />
                  </label>
                  <label className={SMALL_LABEL_CLASS}>
                    Radius
                    <input
                      value={bdRadius}
                      onChange={(e) => {
                        touchedRef.current.add("bdRadius");
                        touchedRef.current.add("bdDiameter");
                        setBdRadius(e.target.value);
                        const r = Number(e.target.value);
                        if (Number.isFinite(r) && r > 0) {
                          const synced = syncDiameterRadius({ radiusIn: r, changed: "radius" });
                          setBdDiameter(String(synced.diameterIn));
                        }
                      }}
                      className={inputClass}
                      data-testid="portal-drawer-bd-radius"
                    />
                  </label>
                  <label className={SMALL_LABEL_CLASS}>
                    Net Weight lbs
                    <input value={bdWeight} onChange={(e) => touch("bdWeight", setBdWeight)(e.target.value)} className={inputClass} data-testid="portal-drawer-bd-weight" />
                  </label>
                </div>
                <div className="mt-2 grid grid-cols-4 gap-2">
                  {(
                    [
                      ["seat_height", "Seat Height (SH)", bdSeatHeight, setBdSeatHeight, "bdSeatHeight", "portal-drawer-bd-seat-height"],
                      ["back_height", "Back Height (BH)", bdBackHeight, setBdBackHeight, "bdBackHeight", "portal-drawer-bd-back-height"],
                      ["arm_height", "Arm Height", bdArmHeight, setBdArmHeight, "bdArmHeight", "portal-drawer-bd-arm-height"],
                      ["table_height", "Table Height", bdTableHeight, setBdTableHeight, "bdTableHeight", "portal-drawer-bd-table-height"],
                    ] as const
                  ).map(([naKey, label, value, setter, touchKey, testId]) => {
                    const na = fieldIsNa(naFields, naKey);
                    return (
                      <label key={naKey} className={SMALL_LABEL_CLASS}>
                        <span className="flex items-center justify-between gap-1">
                          {label}
                          <span className="inline-flex items-center gap-1 text-[9px] font-semibold normal-case tracking-normal text-slate-600">
                            <input
                              type="checkbox"
                              checked={na}
                              data-testid={`${testId}-na`}
                              onChange={() => {
                                setNaFields((prev) => toggleNaFieldList(prev, naKey));
                                if (!na) {
                                  touchedRef.current.add(touchKey);
                                  setter("");
                                }
                              }}
                            />
                            N/A
                          </span>
                        </span>
                        <input
                          value={na ? "" : value}
                          disabled={na}
                          placeholder={na ? "N/A" : undefined}
                          onChange={(e) => touch(touchKey, setter)(e.target.value)}
                          className={inputClass}
                          data-testid={testId}
                        />
                      </label>
                    );
                  })}
                </div>
                </div>
              </section>
            ) : null}

            <CollapsibleDrawerSection
              sectionKey="freight"
              title="Freight Packaging"
              open={openSections.freight}
              onToggle={toggleSection}
              testId="portal-drawer-freight"
              sectionRef={freightRef}
              badge={
                <span
                  className={dimsBadge === "Ready" ? PILL_READY : PILL_AMBER}
                  data-testid="portal-drawer-freight-badge"
                >
                  {dimsBadge}
                </span>
              }
            >
              <div className="grid grid-cols-2 gap-2">
                <label className={SMALL_LABEL_CLASS}>
                  Weight lbs
                  <input
                    value={weightLb}
                    onChange={(e) => {
                      touchedRef.current.add("weightLb");
                      setWeightManuallyLocked(true);
                      setFreightAutoDerived(false);
                      setWeightLb(e.target.value);
                    }}
                    className={inputClass}
                    data-testid="portal-drawer-weight"
                  />
                </label>
                <label className={SMALL_LABEL_CLASS}>
                  Length in
                  <input
                    value={lengthIn}
                    onChange={(e) => {
                      touch("lengthIn", setLengthIn)(e.target.value);
                      // Dimension edits keep auto-weight live unless weight is locked.
                      if (!weightManuallyLocked) {
                        touchedRef.current.delete("weightLb");
                      }
                    }}
                    className={inputClass}
                    data-testid="portal-drawer-length"
                  />
                </label>
                <label className={SMALL_LABEL_CLASS}>
                  Width in
                  <input
                    value={widthIn}
                    onChange={(e) => {
                      touch("widthIn", setWidthIn)(e.target.value);
                      if (!weightManuallyLocked) {
                        touchedRef.current.delete("weightLb");
                      }
                    }}
                    className={inputClass}
                    data-testid="portal-drawer-width"
                  />
                </label>
                <label className={SMALL_LABEL_CLASS}>
                  Height in
                  <input
                    value={heightIn}
                    onChange={(e) => {
                      touch("heightIn", setHeightIn)(e.target.value);
                      if (!weightManuallyLocked) {
                        touchedRef.current.delete("weightLb");
                      }
                    }}
                    className={inputClass}
                    data-testid="portal-drawer-height"
                  />
                </label>
              </div>
              {weightManuallyLocked ? (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <span
                    className={PILL_AMBER}
                    data-testid="portal-drawer-weight-locked-pill"
                  >
                    Weight locked (manual)
                  </span>
                  <button
                    type="button"
                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-100"
                    data-testid="portal-drawer-recalc-weight"
                    onClick={() => {
                      const snap = recalculateFreightFromBuildDimensions({
                        overallWidthIn: numOrNull(bdWidth),
                        overallDepthIn: numOrNull(bdDepth),
                        overallHeightIn: numOrNull(bdHeight),
                        diameterIn: numOrNull(bdDiameter),
                        netWeightLbs: numOrNull(bdWeight),
                        weightLocked: true,
                        currentWeightLb: weightLb,
                        forceRecalculateWeight: true,
                      });
                      if (!snap) return;
                      touchedRef.current.delete("weightLb");
                      setWeightManuallyLocked(false);
                      setFreightAutoDerived(true);
                      setWeightLb(String(snap.weightLb));
                      if (!touchedRef.current.has("lengthIn")) {
                        setLengthIn(String(snap.lengthIn));
                      }
                      if (!touchedRef.current.has("widthIn")) {
                        setWidthIn(String(snap.widthIn));
                      }
                      if (!touchedRef.current.has("heightIn")) {
                        setHeightIn(String(snap.heightIn));
                      }
                    }}
                  >
                    Recalculate from Dimensions
                    {freightRecalcPreview
                      ? ` → ${freightRecalcPreview.calculatedWeightLb} lb`
                      : ""}
                  </button>
                </div>
              ) : freightAutoDerived ? (
                <p className="mt-2 text-[11px] text-slate-600" data-testid="portal-drawer-weight-auto">
                  Weight updates automatically from build dimensions (net + packaging tare).
                </p>
              ) : null}
              <label className="mt-3 flex items-start gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={stackable}
                  onChange={(e) => touch("stackable", setStackable)(e.target.checked)}
                  data-testid="portal-drawer-stackable"
                  className="mt-0.5"
                />
                <span>
                  Stackable on multi-item LTL skids (uncheck for non-stackable crates)
                </span>
              </label>
            </CollapsibleDrawerSection>

            <section className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className={SECTION_CLASS}>
                <p className={SMALL_LABEL_CLASS}>Legacy SKU</p>
                <p className="mt-1 whitespace-nowrap font-mono text-xs text-slate-900">
                  {(detail as { legacySku?: string | null } | null)?.legacySku ?? "—"}
                </p>
              </div>
              <div className={SECTION_CLASS}>
                <p className={SMALL_LABEL_CLASS}>Factory Approved</p>
                <p className="mt-1 text-xs text-slate-900">
                  {(detail as { factoryApproved?: boolean } | null)?.factoryApproved
                    ? "Yes"
                    : "Pending"}
                </p>
              </div>
              <div className={SECTION_CLASS}>
                <p className={SMALL_LABEL_CLASS}>View on Staging</p>
                {(detail as { stagingUrl?: string | null } | null)?.stagingUrl ? (
                  <a
                    href={(detail as { stagingUrl?: string }).stagingUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-1 inline-block text-xs font-semibold text-slate-900 underline hover:text-slate-700"
                  >
                    Open staging →
                  </a>
                ) : (
                  <p className="mt-1 text-xs text-slate-700">Not linked</p>
                )}
              </div>
            </section>

            <CollapsibleDrawerSection
              sectionKey="media"
              title="3D & Gallery Studio"
              open={openSections.media}
              onToggle={toggleSection}
              testId="portal-drawer-3d-studio"
              sectionRef={mediaRef}
              badge={
                <span className={glbUrl ? PILL_READY : PILL_AMBER}>
                  {glbUrl ? "GLB Ready" : "Missing GLB"}
                </span>
              }
            >
              <p className="mb-2 flex items-center gap-2 text-[11px] text-slate-600">
                <UploadCloud className="h-3.5 w-3.5" />
                Upload photos, .glb, and .usdz — prior URLs stay until the new pair verifies.
              </p>
              <dl className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
                <div>
                  <dt className="font-semibold text-slate-700">GLB</dt>
                  <dd className="truncate text-slate-900">{glbUrl ? "Ready" : "Missing"}</dd>
                </div>
                <div>
                  <dt className="font-semibold text-slate-700">USDZ</dt>
                  <dd className="truncate text-slate-900">{usdzUrl ? "Ready" : "Missing"}</dd>
                </div>
                <div>
                  <dt className="font-semibold text-slate-700">SHA-256</dt>
                  <dd
                    className="truncate font-mono text-slate-900"
                    data-testid="portal-drawer-sha256"
                  >
                    {slots?.sha256 ? slots.sha256 : "Pending upload"}
                  </dd>
                </div>
                <div>
                  <dt className="font-semibold text-slate-700">Size</dt>
                  <dd className="text-slate-900">
                    {slots?.fileSize != null ? `${Math.round(slots.fileSize / 1024)} KB` : "—"}
                  </dd>
                </div>
              </dl>

              {/* Guided Asset Upload Wizard launcher (.obj / Photo / 3D / AR / Spec) */}
              <div
                className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50/70 px-3 py-2"
                data-testid="portal-drawer-guided-upload-bar"
              >
                <span className="text-[11px] font-semibold text-sky-950">
                  Guided Upload Wizard (.obj + .mtl, Photo, Interactive 3D, Phone AR, Spec)
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="portal-drawer-guided-3d-btn"
                    onClick={() => setGuidedUpload({ open: true, category: "studio_3d_model" })}
                    className="rounded-lg bg-slate-900 px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-slate-800"
                  >
                    + Upload .obj / 3D
                  </button>
                  <button
                    type="button"
                    data-testid="portal-drawer-guided-image-btn"
                    onClick={() => setGuidedUpload({ open: true, category: "product_image" })}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[10px] font-semibold text-slate-800 hover:bg-slate-50"
                  >
                    + Guided Photo
                  </button>
                  <button
                    type="button"
                    data-testid="portal-drawer-guided-ar-btn"
                    onClick={() => setGuidedUpload({ open: true, category: "phone_ar_preview" })}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[10px] font-semibold text-slate-800 hover:bg-slate-50"
                  >
                    + Phone AR
                  </button>
                </div>
              </div>

              {/* Prominent upload dropzones near top of 3D & Gallery Studio */}
              <div
                className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3"
                data-testid="portal-drawer-upload-dropzones"
              >
                <div
                  data-testid="portal-drawer-photo-upload"
                  className={`flex flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-slate-300 bg-white px-3 py-3 text-center ${
                    uploadBusy !== null ? "pointer-events-none opacity-50" : ""
                  }`}
                >
                  <UploadCloud className="h-4 w-4 text-slate-700" />
                  <span className="text-xs font-semibold text-slate-900">
                    Product Photo
                  </span>
                  <span className="text-[10px] text-slate-600">
                    Woo · Hub · Katana · upload · tune · clear
                  </span>
                  <button
                    type="button"
                    data-testid="portal-drawer-photo-picker"
                    disabled={uploadBusy !== null}
                    onClick={() => setPhotoPickerOpen(true)}
                    className="mt-1 rounded-lg bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    + Photo / Manage
                  </button>
                </div>
                <div className="flex flex-col justify-center rounded-xl border-2 border-dashed border-slate-300 bg-white p-2 text-center hover:border-slate-900">
                  <DropButton
                    label="Upload 3D Model (.GLB)"
                    accept=".glb,model/gltf-binary"
                    busy={uploadBusy === "glb"}
                    disabled={uploadBusy !== null}
                    onFile={(f) => void uploadMesh("glb", f)}
                    testId="portal-drawer-glb"
                  />
                  <span className="mt-1 text-[10px] text-slate-600">Desktop &amp; Android 3D</span>
                  {uploadBusy === "glb" ? (
                    <button
                      type="button"
                      data-testid="portal-drawer-glb-cancel"
                      className="mt-1 text-[10px] font-semibold text-rose-800 underline"
                      onClick={() => cancelMeshUpload()}
                    >
                      Cancel Upload
                    </button>
                  ) : null}
                </div>
                <div className="flex flex-col justify-center rounded-xl border-2 border-dashed border-slate-300 bg-white p-2 text-center hover:border-slate-900">
                  <DropButton
                    label="Upload iOS AR (.USDZ)"
                    accept=".usdz"
                    busy={uploadBusy === "usdz"}
                    disabled={uploadBusy !== null}
                    onFile={(f) => void uploadMesh("usdz", f)}
                    testId="portal-drawer-usdz"
                  />
                  <span className="mt-1 text-[10px] text-slate-600">Apple Quick Look AR</span>
                  {uploadBusy === "usdz" ? (
                    <button
                      type="button"
                      data-testid="portal-drawer-usdz-cancel"
                      className="mt-1 text-[10px] font-semibold text-rose-800 underline"
                      onClick={() => cancelMeshUpload()}
                    >
                      Cancel Upload
                    </button>
                  ) : null}
                </div>
              </div>

              <div
                className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2"
                data-testid="portal-drawer-model-url-fields"
              >
                <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                  3D Model (.GLB URL)
                  <input
                    type="url"
                    value={glbUrlDraft ?? glbUrl ?? ""}
                    disabled={uploadBusy !== null}
                    data-testid="portal-drawer-glb-url-input"
                    onChange={(e) => setGlbUrlDraft(e.target.value)}
                    placeholder="https://….glb"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-[11px] text-slate-900"
                  />
                </label>
                <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                  AR Model (.USDZ URL)
                  <input
                    type="url"
                    value={usdzUrlDraft ?? usdzUrl ?? ""}
                    disabled={uploadBusy !== null}
                    data-testid="portal-drawer-usdz-url-input"
                    onChange={(e) => setUsdzUrlDraft(e.target.value)}
                    placeholder="https://….usdz"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-[11px] text-slate-900"
                  />
                </label>
                <p className="text-[10px] text-slate-600 sm:col-span-2">
                  Paste a hosted http(s) URL and click Save. Clear the field to remove the model.
                </p>
              </div>

              {/* Explicit Hero (Woo Featured) vs secondary Gallery */}
              {(() => {
                const primaryImg =
                  heroUrlLocal ??
                  slots?.posterUrl ??
                  view?.media.imageUrl ??
                  initialListing?.imageUrl ??
                  initialListing?.model3dPosterUrl ??
                  null;
                const gallery = galleryUrlsLocal
                  .filter((u) => Boolean(u) && u !== primaryImg);
                const targetSku = (detail?.parentSku ?? view?.parentSku ?? sku)
                  .trim()
                  .toUpperCase();

                const promoteHero = promoteHeroImage;

                return (
                  <div className="mt-3 space-y-3" data-testid="portal-drawer-hero-gallery">
                    <div
                      className="rounded-xl border border-emerald-300 bg-emerald-50/60 p-3"
                      data-testid="portal-drawer-hero-slot"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-950">
                            Primary Hero Image (WooCommerce Featured Photo)
                          </p>
                          <p className="mt-1 text-[10px] leading-snug text-emerald-900/80">
                            Synced as WooCommerce Featured Image on Pull &amp; Sync;
                            automatically excluded from secondary gallery.
                          </p>
                        </div>
                        <span className="rounded-full border border-emerald-500 bg-emerald-100 px-2 py-0.5 text-[9px] font-bold tracking-wide text-emerald-950">
                          HERO · WOO FEATURED
                        </span>
                      </div>
                      <div className="mt-2 flex flex-wrap items-start gap-3">
                        {primaryImg ? (
                          <button
                            type="button"
                            onClick={() => setProductLightboxUrl(primaryImg)}
                            className="relative overflow-hidden rounded-lg border border-emerald-400 bg-white p-1"
                            title="Inspect hero image"
                            data-testid="portal-drawer-hero-thumb"
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={primaryImg}
                              alt={`${title || sku} — Primary Hero`}
                              className="h-20 w-20 rounded object-cover"
                            />
                            <span className="absolute left-1 top-1 rounded bg-emerald-700/90 px-1 py-0.5 text-[8px] font-bold text-white">
                              HERO · WOO FEATURED
                            </span>
                          </button>
                        ) : (
                          <div className="flex h-20 w-20 items-center justify-center rounded-lg border border-dashed border-emerald-300 bg-white text-[10px] text-emerald-800">
                            No hero
                          </div>
                        )}
                        <div className="min-w-[16rem] flex-1 space-y-1.5">
                          <label className="block text-[10px] font-semibold uppercase tracking-wide text-emerald-950">
                            Hero Image URL
                            <input
                              type="url"
                              value={heroUrlDraft}
                              disabled={heroBusy}
                              data-testid="portal-drawer-hero-url-input"
                              onChange={(e) => {
                                touchedRef.current.add("heroImage");
                                setHeroUrlDraft(e.target.value);
                              }}
                              placeholder="https://www.ccpatio.com/wp-content/uploads/..."
                              className="mt-1 w-full rounded-lg border border-emerald-300 bg-white px-2 py-1.5 text-[11px] text-slate-900"
                            />
                          </label>
                          <button
                            type="button"
                            disabled={heroBusy || !heroUrlDraft.trim()}
                            data-testid="portal-drawer-hero-url-save"
                            onClick={() => void promoteHero(heroUrlDraft)}
                            className="rounded-lg bg-emerald-800 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-900 disabled:opacity-50"
                          >
                            {heroBusy ? "Saving…" : "Save Hero URL"}
                          </button>
                        </div>
                      </div>
                    </div>

                    <div data-testid="portal-drawer-gallery-thumbs">
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                        Gallery Images (Secondary Photos Only)
                      </p>
                      {gallery.length === 0 ? (
                        <p className="mt-1 text-[10px] text-slate-500">
                          No secondary gallery images (hero is excluded automatically).
                        </p>
                      ) : (
                        <div className="mt-1.5 flex flex-wrap gap-2">
                          {gallery.map((url, idx) => (
                            <div
                              key={`gallery:${idx}:${url}`}
                              className="flex flex-col items-center gap-1 rounded-lg border border-slate-300 bg-white p-1"
                            >
                              <button
                                type="button"
                                onClick={() => setProductLightboxUrl(url)}
                                className="overflow-hidden rounded hover:opacity-90"
                                title={`Inspect Gallery ${idx + 1}`}
                              >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={url}
                                  alt={`${title || sku} — Gallery ${idx + 1}`}
                                  className="h-14 w-14 rounded object-cover"
                                />
                              </button>
                              <span className="text-[9px] font-semibold text-slate-700">
                                Gallery {idx + 1}
                              </span>
                              <button
                                type="button"
                                disabled={heroBusy}
                                data-testid={`portal-drawer-set-as-hero-${idx}`}
                                onClick={() => void promoteHero(url)}
                                className="rounded border border-emerald-400 bg-emerald-50 px-1.5 py-0.5 text-[9px] font-bold text-emerald-950 hover:bg-emerald-100 disabled:opacity-50"
                              >
                                Set as Hero
                              </button>
                              <button
                                type="button"
                                disabled={heroBusy}
                                data-testid={`portal-drawer-delete-gallery-${idx}`}
                                onClick={() => {
                                  void (async () => {
                                    setHeroBusy(true);
                                    try {
                                      const res = await removeProductGalleryImageAction({
                                        globalSku: targetSku,
                                        imageUrl: url,
                                        isHero: false,
                                        embedToken,
                                      });
                                      if (!res.ok) {
                                        onToast(res.error);
                                        return;
                                      }
                                      setGalleryUrlsLocal(res.galleryUrls);
                                      setHeroUrlLocal(res.imageUrl);
                                      setHeroUrlDraft(res.imageUrl ?? "");
                                      onSaved?.();
                                    } finally {
                                      setHeroBusy(false);
                                    }
                                  })();
                                }}
                                className="rounded border border-rose-300 bg-rose-50 px-1.5 py-0.5 text-[9px] font-bold text-rose-900 hover:bg-rose-100 disabled:opacity-50"
                                title="Delete gallery image"
                              >
                                🗑️ Delete
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                    {primaryImg ? (
                      <button
                        type="button"
                        disabled={heroBusy}
                        data-testid="portal-drawer-delete-hero"
                        onClick={() => {
                          void (async () => {
                            setHeroBusy(true);
                            try {
                              const res = await removeProductGalleryImageAction({
                                globalSku: targetSku,
                                imageUrl: primaryImg,
                                isHero: true,
                                embedToken,
                              });
                              if (!res.ok) {
                                onToast(res.error);
                                return;
                              }
                              setGalleryUrlsLocal(res.galleryUrls);
                              setHeroUrlLocal(res.imageUrl);
                              setHeroUrlDraft(res.imageUrl ?? "");
                              onSaved?.();
                            } finally {
                              setHeroBusy(false);
                            }
                          })();
                        }}
                        className="mt-2 rounded border border-rose-300 bg-rose-50 px-2 py-1 text-[10px] font-bold text-rose-900 hover:bg-rose-100 disabled:opacity-50"
                      >
                        🗑️ Delete Hero
                      </button>
                    ) : null}
                  </div>
                );
              })()}

              <p className="mt-3 text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                Material Slots
              </p>
              <div className="mt-1.5 flex flex-wrap gap-2">
                {MATERIAL_SLOTS.map((slot) => {
                  const on = materialTags.has(slot.key);
                  const isTableArchetype =
                    view?.productArchetype === "table" ||
                    view?.productArchetype === "fire_table" ||
                    surfaceProfile === "Dekton Tabletop + Frame";
                  const tableDisabled = slot.key === "table_top" && !isTableArchetype && !on;
                  return (
                    <button
                      key={slot.key}
                      type="button"
                      disabled={tableDisabled}
                      title={
                        tableDisabled
                          ? "Tabletop Stone applies to table / fire table products"
                          : undefined
                      }
                      data-testid={`material-slot-${slot.key}`}
                      onClick={() => {
                        touchedRef.current.add("materialTags");
                        setMaterialTags((prev) => {
                          const next = new Set(prev);
                          if (next.has(slot.key)) next.delete(slot.key);
                          else next.add(slot.key);
                          return next;
                        });
                      }}
                      className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                        on
                          ? "border border-amber-300 bg-amber-50 text-amber-950"
                          : tableDisabled
                            ? "cursor-not-allowed border border-slate-200 bg-slate-100 text-slate-400 opacity-60"
                            : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      {slot.label}
                    </button>
                  );
                })}
              </div>

              <label className="mt-3 flex items-start gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={preserveWp}
                  onChange={(e) => touch("preserveWp", setPreserveWp)(e.target.checked)}
                  data-testid="portal-drawer-preserve-wp"
                  className="mt-0.5"
                />
                <span>
                  Preserve WP Gallery Images
                  <span className={`ml-2 ${preserveWp ? PILL_READY : PILL_INFO}`}>
                    {preserveWp ? "ON" : "OFF"}
                  </span>
                </span>
              </label>
            </CollapsibleDrawerSection>
          </div>
        </div>

        <footer className="sticky bottom-0 border-t border-[#CBD5E1] bg-[#F1F5F9] px-5 py-3">
          <button
            type="button"
            disabled={!detail || saving}
            onClick={() => void handleSave()}
            data-testid="portal-drawer-save"
            title={detail ? undefined : "Save unlocks once the live listing finishes hydrating"}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50 max-md:min-h-11"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Save Details
          </button>
        </footer>
      </div>
      {productLightboxUrl ? (
        <FullResImageLightbox
          open
          onClose={() => setProductLightboxUrl(null)}
          sku={view?.parentSku ?? sku}
          displayName={detail?.storefrontTitle || title || sku}
          category={view?.productArchetype ?? "product"}
          apfGroup={surfaceProfile}
          sourceProvenance={`Product Gallery · ${view?.parentSku ?? sku}`}
          repeatScale="Product Photo"
          sha256={null}
          thumbUrl={productLightboxUrl}
          fullResUrl={productLightboxUrl}
          isProductPhoto
          onReplace={() => {
            setProductLightboxUrl(null);
            openStagedPhoto(null);
          }}
        />
      ) : null}
      {photoPickerOpen ? (
        <LineItemPhotoPicker
          open
          globalSku={(detail?.parentSku ?? view?.parentSku ?? sku).trim().toUpperCase()}
          wooSku={detail?.parentSku ?? view?.parentSku ?? sku}
          currentImageUrl={
            slots?.posterUrl ??
            view?.media.imageUrl ??
            initialListing?.imageUrl ??
            initialListing?.model3dPosterUrl ??
            null
          }
          onClose={() => setPhotoPickerOpen(false)}
          onToast={onToast}
          onUploadNew={(file) => {
            setPhotoPickerOpen(false);
            openStagedPhoto(file ?? null);
          }}
          onTuneCrop={(sourceUrl) => {
            setPhotoPickerOpen(false);
            openStagedPhoto(null);
            // Staged panel preferLoadExisting uses currentUrl; source is already current.
            void sourceUrl;
          }}
          onPrimaryChanged={async (nextUrl, galleryUrls) => {
            touchedRef.current.add("heroImage");
            setHeroUrlLocal(nextUrl);
            setHeroUrlDraft(nextUrl ?? "");
            if (Array.isArray(galleryUrls)) setGalleryUrlsLocal(galleryUrls);
            const targetSku = detail?.parentSku ?? view?.parentSku ?? sku;
            if (targetSku) {
              const refreshed = await getProduct3dSlots(targetSku, embedToken);
              if (refreshed.ok) setSlots(refreshed.slots);
            }
            onSaved?.();
          }}
        />
      ) : null}
      {stagedPhotoReplace ? (
        <StagedMediaReplacePanel
          open
          sku={detail?.parentSku ?? view?.parentSku ?? sku}
          slot="poster"
          kind="product_3d"
          currentUrl={
            heroUrlLocal ??
            slots?.posterUrl ??
            view?.media.imageUrl ??
            initialListing?.imageUrl ??
            initialListing?.model3dPosterUrl ??
            null
          }
          currentThumbUrl={
            heroUrlLocal ??
            slots?.posterUrl ??
            view?.media.imageUrl ??
            initialListing?.imageUrl ??
            null
          }
          currentMeta={{
            displayName: detail?.storefrontTitle || title || sku,
          }}
          embedToken={embedToken}
          initialFile={stagedPhotoReplace.initialFile}
          wooSku={detail?.parentSku ?? view?.parentSku ?? sku}
          onClose={() => setStagedPhotoReplace(null)}
          onSuccess={async () => {
            const targetSku = detail?.parentSku ?? view?.parentSku ?? sku;
            setStagedPhotoReplace(null);
            if (targetSku) {
              const refreshed = await getProduct3dSlots(targetSku, embedToken);
              if (refreshed.ok) setSlots(refreshed.slots);
            }
            onToast("Product photo replaced");
            onSaved?.();
          }}
        />
      ) : null}
      {guidedUpload.open ? (
        <GuidedAssetUploadModal
          open
          onClose={() => setGuidedUpload({ open: false })}
          productLabel={detail?.storefrontTitle || title || sku}
          productCode={detail?.parentSku ?? view?.parentSku ?? sku}
          initialCategory={guidedUpload.category}
          catalogDimensions={{
            widthInches: Number(bdWidth) || undefined,
            depthInches: Number(bdDepth) || undefined,
            heightInches: Number(bdHeight) || undefined,
          }}
          onConfirmUpload={async (result) => {
            const targetSku = detail?.parentSku ?? view?.parentSku ?? sku;
            if (result.category === "studio_3d_model") {
              await uploadMesh("glb", result.primaryFile);
              if (targetSku && result.sourceFiles?.length) {
                for (const srcFile of result.sourceFiles) {
                  await uploadEmbedAsset({ embedToken, kind: "product_3d", slot: "source", wooSku: targetSku, file: srcFile });
                }
              }
            } else if (result.category === "phone_ar_preview") {
              await uploadMesh("usdz", result.primaryFile);
            } else if (result.category === "product_image") {
              openStagedPhoto(result.primaryFile);
            } else if (result.category === "spec_document") {
              await uploadCustomerDocument(result.primaryFile);
            }
          }}
        />
      ) : null}
      {sectionalBuilderOpen && allListings ? (
        <SectionalBundleBuilderModal
          open={sectionalBuilderOpen}
          onClose={() => setSectionalBuilderOpen(false)}
          listings={allListings}
          initialTargetSku={sku}
          embedToken={embedToken}
          onToast={onToast}
          onSaved={() => {
            onSaved?.();
          }}
        />
      ) : null}
    </div>
  );
}
