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

/** Plain-English live-write warning for Apply Choices & Sync This Item. */
export function hubWooLiveSyncConfirmMessage(input: {
  globalSku: string;
  isChildVariation: boolean;
  parentAnchorSku: string | null;
  liveWrite: boolean;
}): string | null {
  if (!input.liveWrite) return null;
  if (input.isChildVariation) {
    const anchor = input.parentAnchorSku ?? "the parent product";
    return `Live website writes are on. Syncing ${input.globalSku} will update this child variation only. The shared website address name stays with ${anchor} and will not be overwritten. Continue?`;
  }
  return `Live website writes are on. Applying your choices will update the live website listing for ${input.globalSku}. Continue?`;
}
