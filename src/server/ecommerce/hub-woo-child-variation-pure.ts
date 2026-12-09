/**
 * Hub vs Woo helpers for left/right orientation children and parent-owned
 * website address names. Plain-English display only — no live mode flips.
 */

import {
  facingSuffix,
  stripFacingSuffix,
} from "@/server/ecommerce/grouped-sku-resolve";
import {
  parseWooSizeFamilyMembership,
  type WooSizeFamilyMembership,
} from "@/server/ecommerce/woo-size-family-membership-pure";

export type HubWooChildVariationContext = {
  /** True for -LS / -RS orientation rows or explicit size-variation membership. */
  isChildVariation: boolean;
  /** True when SKU ends with -LS or -RS. */
  isFacingChild: boolean;
  /** Anchor / parent product code that owns the shared website address name. */
  parentAnchorSku: string | null;
  /** Shared website address name is owned by the parent, not this child row. */
  slugOwnedByParent: boolean;
};

/** Catalog child rows sync from the parent Hub vs Woo modal — never independently. */
export function shouldManageChildSyncOnParent(
  ctx: Pick<HubWooChildVariationContext, "isChildVariation">,
): boolean {
  return Boolean(ctx.isChildVariation);
}

/** Operator-facing badge when Sync / Hub vs Woo is suppressed on a child row. */
export function managedOnParentBadgeLabel(parentAnchorSku: string | null): string {
  const anchor = parentAnchorSku?.trim();
  return anchor ? `Managed on Parent · ${anchor}` : "Managed on Parent";
}

/**
 * Resolve the SKU that owns Hub↔Woo family sync (parent/anchor for children,
 * otherwise the row itself).
 */
export function resolveFamilySyncAnchorSku(input: {
  globalSku: string;
  attributes?: Record<string, unknown> | null;
  membership?: WooSizeFamilyMembership | null;
  explicitAnchorSku?: string | null;
}): string {
  const sku = (input.globalSku ?? "").trim().toUpperCase();
  const ctx = resolveHubWooChildVariationContext(input);
  if (ctx.isChildVariation && ctx.parentAnchorSku) {
    return ctx.parentAnchorSku;
  }
  return sku;
}

/** Dropdown sentinel for the parent Hub vs Woo size/variation selector. */
export const HUB_WOO_ALL_VARIATIONS_SUMMARY = "__all_variations_summary__";

export type HubWooVariationDropdownOption = {
  value: string;
  label: string;
  sku: string | null;
  sizeLabel: string | null;
  wooVariationId: number | null;
  status: "match" | "changed" | "hub_only" | "woo_only" | "summary";
};

/**
 * Build Size / Variation dropdown options for multi-size parent modals.
 * Always leads with "All Variations Summary".
 */
export function buildParentVariationDropdownOptions(
  rows: ReadonlyArray<{
    hubSku?: string | null;
    wooSku?: string | null;
    hubSizeLabel?: string | null;
    wooSizeLabel?: string | null;
    status?: "match" | "changed" | "hub_only" | "woo_only";
    wooVariationId?: number | null;
  }>,
): HubWooVariationDropdownOption[] {
  const options: HubWooVariationDropdownOption[] = [
    {
      value: HUB_WOO_ALL_VARIATIONS_SUMMARY,
      label: "All Variations Summary",
      sku: null,
      sizeLabel: null,
      wooVariationId: null,
      status: "summary",
    },
  ];
  const seen = new Set<string>();
  for (const row of rows) {
    const sku = (row.hubSku || row.wooSku || "").trim().toUpperCase();
    if (!sku || seen.has(sku)) continue;
    seen.add(sku);
    const size = (row.hubSizeLabel || row.wooSizeLabel || "").trim();
    options.push({
      value: sku,
      label: size ? `${sku} · ${size}` : sku,
      sku,
      sizeLabel: size || null,
      wooVariationId: row.wooVariationId ?? null,
      status: row.status ?? "match",
    });
  }
  return options;
}

/**
 * Parent catalog row is In Sync only when shared parent fields AND every
 * active child variation row match (rolled-up family dirty status).
 */
export function rollupFamilySyncIsClean(input: {
  parentActionableDiffCount: number;
  variationDiffCount: number;
  isChildVariation?: boolean;
}): boolean {
  if (input.isChildVariation) return true;
  return (
    (input.parentActionableDiffCount ?? 0) <= 0 &&
    (input.variationDiffCount ?? 0) <= 0
  );
}

/**
 * Resolve whether a Hub vs Woo row is a child variation whose parent owns the
 * shared website address name.
 */
export function resolveHubWooChildVariationContext(input: {
  globalSku: string;
  attributes?: Record<string, unknown> | null;
  membership?: WooSizeFamilyMembership | null;
  /** Explicit size-family anchor when known (woo_size_anchor_sku). */
  explicitAnchorSku?: string | null;
}): HubWooChildVariationContext {
  const sku = (input.globalSku ?? "").trim().toUpperCase();
  const membership =
    input.membership ?? parseWooSizeFamilyMembership(input.attributes);
  const isFacingChild = facingSuffix(sku) != null;
  const isChildVariation = isFacingChild || membership.wooSizeVariationOf;

  const explicit =
    typeof input.explicitAnchorSku === "string" &&
    input.explicitAnchorSku.trim()
      ? input.explicitAnchorSku.trim().toUpperCase()
      : membership.wooSizeAnchorSku;

  let parentAnchorSku: string | null = null;
  if (isChildVariation) {
    parentAnchorSku =
      explicit && explicit !== sku
        ? explicit
        : isFacingChild
          ? stripFacingSuffix(sku)
          : membership.wooSizeAnchorSku;
    if (parentAnchorSku === sku) {
      parentAnchorSku = isFacingChild ? stripFacingSuffix(sku) : parentAnchorSku;
    }
  }

  return {
    isChildVariation,
    isFacingChild,
    parentAnchorSku: parentAnchorSku && parentAnchorSku.length ? parentAnchorSku : null,
    slugOwnedByParent: isChildVariation,
  };
}

/** Operator-facing note when Website Address Name is owned by the parent. */
export function parentOwnedSlugNotice(parentAnchorSku: string | null): string {
  const anchor = parentAnchorSku?.trim() || "the parent product";
  return `This is a child size / orientation row. The shared website address name is owned by ${anchor} — it cannot be changed from this child row.`;
}

/**
 * Plain-English Hub vs Woo media summary — never shows raw storage links or
 * file-type jargon in the comparison modal.
 */
export function formatHubWooMediaFileDisplay(
  url: string | number | null | undefined,
  kind: "phone_ar" | "preview_3d",
  side: "hub" | "woo" = "hub",
): string {
  if (url == null || url === "") return "Not staged";
  const raw = String(url).trim();
  if (!raw || raw === "—" || /^not staged$/i.test(raw)) return "Not staged";

  let filename = raw;
  try {
    const parsed = new URL(raw);
    const parts = parsed.pathname.split("/").filter(Boolean);
    filename = parts[parts.length - 1] ?? raw;
  } catch {
    const parts = raw.split(/[/?#]/).filter(Boolean);
    filename = parts[parts.length - 1] ?? raw;
  }

  try {
    filename = decodeURIComponent(filename);
  } catch {
    // keep raw filename segment
  }

  const cleanName = filename
    .replace(/\.(usdz|glb|gltf|zip|bin)(\?.*)?$/i, "")
    .replace(/[_+]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const status =
    side === "woo"
      ? "Staged on website (Ready)"
      : "Staged in Hub Studio (Ready)";
  const assetLabel =
    kind === "phone_ar" ? "Phone AR preview" : "3D preview";

  if (!cleanName) return `${status} · ${assetLabel}`;
  return `${status} · ${assetLabel}: ${cleanName}`;
}

/** True when a string looks like a raw storage / CDN media URL. */
export function looksLikeRawMediaStorageUrl(value: string | null | undefined): boolean {
  if (!value) return false;
  const s = value.trim();
  if (!/^https?:\/\//i.test(s)) return false;
  return /\.(usdz|glb|gltf)(\?|$)/i.test(s) || /supabase\.co\/storage/i.test(s);
}

/**
 * Guard Apply Choices & Sync: child rows must never push a Website Address Name
 * override onto the shared parent product.
 */
export function blockChildSlugSyncChoice(input: {
  field: string;
  isChildVariation: boolean;
  slugOwnedByParent: boolean;
}): { blocked: boolean; reason: string | null } {
  if (input.field !== "slug") return { blocked: false, reason: null };
  if (!input.isChildVariation && !input.slugOwnedByParent) {
    return { blocked: false, reason: null };
  }
  return {
    blocked: true,
    reason:
      "Child size / orientation rows cannot change the shared website address name. Open the parent product to review that address.",
  };
}

export type WebsiteCategorySyncProtection = {
  /** Effective choice after defaulting omitted choices to Use Website ("accept_woo"). */
  effectiveChoice: "keep_hub" | "accept_woo";
  /** True when existing website categories must be preserved untouched during sync. */
  preserveWebsiteCategories: boolean;
  /** True ONLY when the operator explicitly selected Use Hub ("keep_hub"). */
  overrideCategories: boolean;
};

/**
 * Website Categories & Options defaults to Use Website ("accept_woo") so
 * featured pages and main catalog pages on the website never lose products.
 * Only an explicit "keep_hub" choice opts into overriding website categories.
 */
export function resolveCategorySyncProtection(
  choice: "keep_hub" | "accept_woo" | null | undefined,
): WebsiteCategorySyncProtection {
  if (choice === "keep_hub") {
    return {
      effectiveChoice: "keep_hub",
      preserveWebsiteCategories: false,
      overrideCategories: true,
    };
  }
  return {
    effectiveChoice: "accept_woo",
    preserveWebsiteCategories: true,
    overrideCategories: false,
  };
}

/** Plain-English live-write warning for Apply Choices & Sync This Item. */
export function hubWooLiveSyncConfirmMessage(input: {
  globalSku: string;
  isChildVariation: boolean;
  parentAnchorSku: string | null;
  liveWrite: boolean;
  overrideWebsiteCategories?: boolean;
}): string | null {
  const categoryWarning = input.overrideWebsiteCategories
    ? "Warning: you chose Use Hub for Website Categories & Options. Overwriting website categories can hide this product from featured pages and main catalog pages."
    : null;
  if (!input.liveWrite) {
    return categoryWarning
      ? `${categoryWarning} Continue syncing ${input.globalSku}?`
      : null;
  }
  if (input.isChildVariation) {
    const anchor = input.parentAnchorSku ?? "the parent product";
    const base = `Live website writes are on. Syncing ${input.globalSku} will update this child variation only. The shared website address name stays with ${anchor} and will not be overwritten.`;
    return categoryWarning ? `${base} ${categoryWarning} Continue?` : `${base} Continue?`;
  }
  const base = `Live website writes are on. Applying your choices will update the live website listing for ${input.globalSku}.`;
  return categoryWarning ? `${base} ${categoryWarning} Continue?` : `${base} Continue?`;
}

const EXTRA_FIELD_PLAIN_LABELS: Record<
  string,
  { label: string; kind: "media" | "configured" | "price" | "text" }
> = {
  acf_3d_model_glb_url: {
    label: "3D preview file link on website",
    kind: "media",
  },
  _ccpatio_glb_url: {
    label: "3D preview file link on website",
    kind: "media",
  },
  acf_3d_model_usdz_url: {
    label: "Phone AR preview file link on website",
    kind: "media",
  },
  _ccpatio_usdz_url: {
    label: "Phone AR preview file link on website",
    kind: "media",
  },
  acf_fabric_swatches_json: {
    label: "Fabric color swatches on website",
    kind: "configured",
  },
  acf_powder_swatches_json: {
    label: "Frame color swatches on website",
    kind: "configured",
  },
  acf_dekton_swatches_json: {
    label: "Stone top color swatches on website",
    kind: "configured",
  },
  _ccpatio_addons_json: {
    label: "Optional add-ons on website",
    kind: "configured",
  },
  _ccpatio_surface_profile: {
    label: "Product finish type on website",
    kind: "text",
  },
  ironwood_price: {
    label: "Ironwood upgrade price on website",
    kind: "price",
  },
  dekton_sidearm_price: {
    label: "Stone sidearm upgrade price on website",
    kind: "price",
  },
  arms_price: {
    label: "Arm upgrade price on website",
    kind: "price",
  },
  casters_price: {
    label: "Casters upgrade price on website",
    kind: "price",
  },
  fly_tables_price: {
    label: "Fly tables upgrade price on website",
    kind: "price",
  },
  umbrella_holder_price: {
    label: "Umbrella holder upgrade price on website",
    kind: "price",
  },
};

function stripExtraFieldJargon(text: string): string {
  return text
    .replace(/\.(glb|usdz|gltf|json)\b/gi, "")
    .replace(/\b(acf|ssot|json|api|payload|schema|glb|usdz)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function formatExtraFieldPrice(rawVal: string): string {
  const cleaned = rawVal.replace(/[^0-9.-]/g, "");
  const num = Number(cleaned);
  if (cleaned !== "" && Number.isFinite(num)) {
    return `$${num.toFixed(2)}`;
  }
  return stripExtraFieldJargon(rawVal) || "Configured";
}

function humanizeUnknownExtraKey(rawKey: string): string {
  const cleaned = rawKey
    .replace(/^_?ccpatio_/i, "")
    .replace(/^acf_/i, "")
    .replace(/_(json|url)$/i, "")
    .replace(/_/g, " ");
  const plain = stripExtraFieldJargon(cleaned);
  if (!plain) return "Extra website detail";
  const titled = plain.charAt(0).toUpperCase() + plain.slice(1);
  return /on website$/i.test(titled) ? titled : `${titled} on website`;
}

/**
 * Plain-English formatter for Website Extra Fields (read-only).
 * Replaces raw field keys (e.g. acf_3d_model_glb_url=...), raw URLs, and
 * file extensions with clean operator-readable lines.
 */
export function formatHubWooExtraFieldsDisplay(
  rawSummary: string | number | null | undefined,
  side: "hub" | "woo" = "woo",
): string {
  if (rawSummary == null || rawSummary === "") {
    return side === "hub"
      ? "Managed in Hub (swatches, add-ons & 3D studio)"
      : "None listed on website";
  }
  const text = String(rawSummary).trim();
  if (!text || text === "—") {
    return side === "hub"
      ? "Managed in Hub (swatches, add-ons & 3D studio)"
      : "None listed on website";
  }

  // Already-formatted plain-English multi-line Hub summary (no raw key=value pairs).
  if (side === "hub" && !text.includes("=")) {
    const plainLines = text
      .split(/\r?\n/)
      .map((l) => stripExtraFieldJargon(l))
      .filter((l) => Boolean(l) && !/^https?:\/\//i.test(l));
    return plainLines.length > 0
      ? plainLines.join("\n")
      : "Managed in Hub (swatches, add-ons & 3D studio)";
  }

  const segments = text
    .split(/\s*;\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  const lines: string[] = [];
  const seen = new Set<string>();

  for (const segment of segments) {
    const eqIdx = segment.indexOf("=");
    if (eqIdx === -1) {
      const cleaned = stripExtraFieldJargon(segment);
      if (cleaned && !/^https?:\/\//i.test(cleaned)) {
        lines.push(cleaned);
      }
      continue;
    }

    const rawKey = segment.slice(0, eqIdx).trim();
    const rawVal = segment.slice(eqIdx + 1).trim();
    const spec = EXTRA_FIELD_PLAIN_LABELS[rawKey];

    let line: string;
    if (spec) {
      if (spec.kind === "media") {
        const status =
          !rawVal || rawVal === "—" || /^not staged$/i.test(rawVal)
            ? "Not staged"
            : "Staged on website (Ready)";
        line = `${spec.label}: ${status}`;
      } else if (spec.kind === "configured") {
        line = `${spec.label}: Configured`;
      } else if (spec.kind === "price") {
        line = `${spec.label}: ${formatExtraFieldPrice(rawVal)}`;
      } else {
        const cleanedVal = stripExtraFieldJargon(rawVal) || "Configured";
        line = `${spec.label}: ${cleanedVal}`;
      }
    } else {
      const label = humanizeUnknownExtraKey(rawKey);
      let val: string;
      if (
        !rawVal ||
        rawVal === "[set]" ||
        rawVal.startsWith("[") ||
        rawVal.startsWith("{")
      ) {
        val = "Configured";
      } else if (
        /^https?:\/\//i.test(rawVal) ||
        /\.(glb|usdz|gltf)(\b|$)/i.test(rawVal)
      ) {
        val = "Staged on website (Ready)";
      } else {
        val = stripExtraFieldJargon(rawVal) || "Configured";
      }
      line = `${label}: ${val}`;
    }

    if (!seen.has(line)) {
      seen.add(line);
      lines.push(line);
    }
  }

  if (lines.length === 0) {
    return side === "hub"
      ? "Managed in Hub (swatches, add-ons & 3D studio)"
      : "None listed on website";
  }
  return lines.join("\n");
}

const SYNC_FEEDBACK_FIELD_LABELS: Record<string, string> = {
  aluminum_msrp: "Website Price",
  sale_price: "Sale Price",
  storefront_display_title: "Product Title on Website",
  marketing_description: "Full Product Story",
  seo_description: "Short Product Blurb",
  subheader_text: "Product Subtitle / Size Line",
  image_url: "Main Product Photo",
  gallery_images: "Extra Product Photos",
  sku: "Product Code",
  stock_status: "For Sale Status",
  category_attributes: "Website Categories & Options",
  dimensions_summary: "Product Sizes & Weight",
  model_3d_glb_url: "3D Preview File",
  model_3d_usdz_url: "Phone AR Preview File",
  product_video_url: "Product Video Link",
  acf_meta_summary: "Website Extra Fields",
  slug: "Website Address Name",
  variations: "Product Sizes (Size Menu)",
};

export type HubWooSyncFeedbackTone = "success" | "warning" | "error";

export type HubWooSyncFeedback = {
  tone: HubWooSyncFeedbackTone;
  title: string;
  detail: string;
  toastText: string;
};

/**
 * Plain-English confirmation or error message after clicking
 * "Apply Choices & Sync This Item".
 */
export function buildHubWooSyncFeedback(input: {
  globalSku: string;
  ok: boolean;
  appliedFields?: string[] | null;
  pushed?: boolean;
  dryRun?: boolean;
  liveWriteActive?: boolean;
  preservedWebsiteCategories?: boolean;
  pushError?: string | null;
  error?: string | null;
}): HubWooSyncFeedback {
  const sku = input.globalSku.trim() || "this item";
  if (!input.ok) {
    const reason =
      (input.error ?? "").trim() ||
      "The website sync could not be completed. Please try again.";
    const title = "Could not apply choices or sync this item";
    return {
      tone: "error",
      title,
      detail: `${sku}: ${reason}`,
      toastText: `${title} (${sku}): ${reason}`,
    };
  }

  const appliedLabels = (input.appliedFields ?? [])
    .map((key) => SYNC_FEEDBACK_FIELD_LABELS[key] ?? humanizeUnknownExtraKey(key))
    .filter(Boolean);

  const choicesSummary =
    appliedLabels.length > 0
      ? `Applied from website to Hub: ${appliedLabels.join(", ")}.`
      : "Kept Hub values as the main product record.";
  const categoryNote = input.preservedWebsiteCategories
    ? " Existing website categories were kept intact."
    : "";

  if (!input.pushed) {
    const errText =
      (input.pushError ?? "").trim() ||
      "Website did not confirm the update.";
    const title = "Hub choices saved — website sync did not finish";
    const detail = `${choicesSummary}${categoryNote} Website update failed for ${sku}: ${errText}`;
    return {
      tone: "warning",
      title,
      detail,
      toastText: `${title} (${sku}): ${errText}`,
    };
  }

  if (input.dryRun) {
    const title = "Choices saved — website sync logged (not pushed live)";
    const detail = `${choicesSummary}${categoryNote} Website writes are in preview/log mode for ${sku}, so this sync was logged rather than pushed live.`;
    return {
      tone: "success",
      title,
      detail,
      toastText: `${title} (${sku}). ${choicesSummary}${categoryNote}`,
    };
  }

  const title = input.liveWriteActive
    ? "Choices applied & synced to live website"
    : "Choices applied & synced to website";
  const deliveryNote = input.liveWriteActive
    ? `Live website listing updated for ${sku}.`
    : `Website listing updated for ${sku}.`;
  const detail = `${choicesSummary}${categoryNote} ${deliveryNote}`;
  return {
    tone: "success",
    title,
    detail,
    toastText: `${title} (${sku}). ${choicesSummary}${categoryNote}`,
  };
}
