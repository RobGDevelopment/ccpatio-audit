/**
 * Inventory (Katana stock row) → Hub media / canonical name / certification resolver.
 * Pure: no DB or network. `loadInventoryMediaContext` (separate module) feeds it.
 *
 * Finish matching priority:
 *   1. exact canonical finish asset SKU
 *   2. cross-prefix (STN-DKT↔DKT, ULT-/FAB-UL-↔FAB ultraleather, PWD roster aliases)
 *   3. sku_aliases table (alias → canonical, and reverse)
 *   4. vendor / mill numeric codes (finish_assets.source_filename, finish_intake.vendor_sku)
 *      found in the Katana name or SKU
 *   5. normalized finish display name vs roster + finish_assets.display_name
 *      (exact cleaned-token equality; Ultraleather ≠ Sunbrella)
 *
 * FIN-* / RTL-* furniture:
 *   1. exact catalog / listing / product_assets image
 *   2. legacy image already on the row (WP URLs)
 *   3. Website Family sibling that HAS an image (same family key)
 *
 * Finishes (FAB/PWD/DKT/…): certified finish thumb/texture ranks AHEAD OF stale catalog images.
 */

import {
  ECOMMERCE_32_FINISHES,
  ecommerceFinishBySku,
  isActiveEcommerceFinishAsset,
  isEcommerce32FinishSku,
  isLegacyShowroomFinishSku,
  resolveEcommerceFinishSku,
  type EcommerceFinishCategory,
  type EcommerceFinishDefinition,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  bridgeDektonSku,
  finishSkuLookupKeys,
} from "@/server/ecommerce/katana-ssot-bridge";
import { storefrontDisplayTitle } from "@/server/ecommerce/portal-readiness";
import { websiteFamilyKeyFor } from "@/server/ecommerce/website-families";

export type InventoryMediaInput = {
  sku: string;
  variantId?: number | null;
  name?: string;
  imageUrl?: string | null;
};

export type InventoryMediaResult = {
  imageUrl: string | null;
  fullResImageUrl: string | null;
  name?: string;
  vendorMillCode?: string | null;
  ecommerceCertified: boolean;
  /** How the finish / family / catalog match was made (diagnostics + backfill script). */
  matchKey?: string;
  matchKind?: "explicit_match" | "exact" | "heuristic";
};

export type ExplicitKatanaMatchInput = {
  hubSku: string;
  katanaVariantId: number | null;
  katanaMatchedSku: string | null;
  katanaMatchedName?: string | null;
  katanaMatchLocked?: boolean;
};

export type FinishMediaRecord = {
  sku: string;
  displayName: string;
  category?: EcommerceFinishCategory | null;
  thumb: string | null;
  texture: string | null;
  sourceFilename: string | null;
  uploadedBy: string | null;
};

export type InventoryMediaListing = {
  globalSku: string;
  wooSku: string | null;
  productName: string;
  storefrontDisplayTitle: string | null;
  katanaVariantId: number | null;
  /** finished_goods_catalog.image_url for this listing (when set). */
  catalogImageUrl: string | null;
  /** Mia Phase 1 approval flag; omitted in legacy unit fixtures (defaults true when omitted). */
  miaApproved?: boolean;
};

export type InventoryMediaContextInput = {
  catalog: Array<{ sku: string; imageUrl: string | null; seoTitle: string | null }>;
  /** product_assets primary images already resolved to public URLs. */
  productAssetUrls: Array<{ sku: string; url: string }>;
  finishes: FinishMediaRecord[];
  /** finish_intake rows with a vendor_sku (mill code) bound to a canonical SKU. */
  intakeVendorSkus: Array<{ canonicalSku: string; vendorSku: string }>;
  skuAliases: Array<{ alias: string; canonical: string }>;
  listings: InventoryMediaListing[];
  explicitMatches?: ExplicitKatanaMatchInput[];
  /** Active ecommerce_storefront_addons SKUs / matched Katana SKUs. */
  activeAddonSkus?: string[];
  /** Active ecommerce_storefront_addons katana_variant_id values. */
  activeAddonVariantIds?: number[];
};

type CatalogEntry = { imageUrl?: string; name?: string };
type NameEntry = {
  sku: string;
  category: EcommerceFinishCategory;
  tokens: string[];
  ultraleather: boolean;
};

export type InventoryMediaContext = {
  catalogBySku: Map<string, CatalogEntry>;
  finishBySku: Map<string, FinishMediaRecord>;
  finishByKey: Map<string, FinishMediaRecord>;
  finishByMillCode: Map<string, FinishMediaRecord>;
  legacyFinishBySku: Map<string, FinishMediaRecord>;
  nameIndex: NameEntry[];
  aliasToCanonical: Map<string, string>;
  canonicalToAliases: Map<string, string[]>;
  listingBySku: Map<string, InventoryMediaListing>;
  listingByVariant: Map<number, InventoryMediaListing>;
  familyKeyByListingSku: Map<string, string>;
  familyImageByKey: Map<string, { url: string; sku: string }>;
  explicitMatchByVariant: Map<number, ExplicitKatanaMatchInput>;
  explicitMatchByKatanaSku: Map<string, ExplicitKatanaMatchInput>;
  activeAddonSkus: Set<string>;
  activeAddonVariantIds: Set<number>;
};

/** Spec regex for mill codes embedded in Katana names/SKUs. */
export const MILL_CODE_REGEX = /\b\d{3,5}[-–]?\d{0,4}\b/g;
/** Lenient form for studio filenames like `Fabrics/PV205084.JPG` (no word boundary before digits). */
const FILE_MILL_CODE_REGEX = /\d{3,}(?:[-–]\d{1,4})?/g;

/** Industrial shop primers / chemicals — never match retail storefront finishes. */
const INDUSTRIAL_RE = /\b(?:PRIMER|EPOXY|AEROSOL|TOUCH[- ]?UP|CATALYST|THINNER)\b/i;

/** Benign boilerplate stripped before exact name-token equality. */
const NAME_BOILERPLATE = new Set([
  "powder",
  "coat",
  "dekton",
  "stone",
  "slab",
  "sunbrella",
  "ultraleather",
  "fabric",
  "aluminum",
  "frame",
]);

function normalizeMillCode(raw: string): string {
  return raw.replace(/[^0-9]/g, "");
}

export function extractMillCodes(text: string | null | undefined, lenient = false): string[] {
  if (!text) return [];
  const re = new RegExp((lenient ? FILE_MILL_CODE_REGEX : MILL_CODE_REGEX).source, "g");
  const out = new Set<string>();
  for (const m of text.matchAll(re)) {
    const code = normalizeMillCode(m[0]);
    if (code.length >= 3) out.add(code);
  }
  return [...out];
}

function nameTokens(raw: string): string[] {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

/** Strip boilerplate + dimension/thickness/mill tokens for exact equality matching. */
export function cleanFinishNameTokens(raw: string): string[] {
  return nameTokens(raw).filter((t) => {
    if (NAME_BOILERPLATE.has(t)) return false;
    // Dimension / thickness: 1.2, 2.0, 12mm, 20mm, 54in, 54
    if (/^\d+(?:\.\d+)?(?:mm|cm|in|")?$/.test(t)) return false;
    // Numeric mill codes (3+ digits, optional dash segment already split)
    if (/^\d{3,}$/.test(t)) return false;
    return true;
  });
}

function isUltraleatherSkuOrName(sku: string, name: string): boolean {
  const upper = sku.trim().toUpperCase();
  if (/^(?:ULT|FAB-UL)-/.test(upper)) return true;
  if (/-ULT$/.test(upper)) return true;
  if (/\bultraleather\b/i.test(name)) return true;
  const def = ecommerceFinishBySku(resolveEcommerceFinishSku(upper) ?? upper);
  return def?.family === "ultraleather";
}

function isIndustrialFinish(sku: string, name: string): boolean {
  return INDUSTRIAL_RE.test(sku) || INDUSTRIAL_RE.test(name);
}

/** Finish category implied by an inventory SKU prefix; null = not a finish-like SKU. */
export function finishCategoryFromSkuPrefix(rawSku: string): EcommerceFinishCategory | null {
  const upper = rawSku.trim().toUpperCase();
  if (/^(?:FAB|ULT)-/.test(upper)) return "fabric";
  if (upper.startsWith("PWD-")) return "powder";
  if (/^(?:STN-DKT|DKT|DEC|D)-/.test(upper)) return "dekton";
  return null;
}

function isFurnitureSku(upper: string): boolean {
  return upper.startsWith("FIN-") || upper.startsWith("RTL-");
}

export function buildInventoryMediaContext(
  input: InventoryMediaContextInput,
): InventoryMediaContext {
  const catalogBySku = new Map<string, CatalogEntry>();
  for (const row of input.catalog) {
    const key = row.sku.trim().toUpperCase();
    const url = row.imageUrl?.trim();
    const prev = catalogBySku.get(key) ?? {};
    if (url) prev.imageUrl = url;
    if (row.seoTitle?.trim()) {
      prev.name = storefrontDisplayTitle(row.seoTitle) || row.seoTitle;
    }
    catalogBySku.set(key, prev);
  }
  for (const asset of input.productAssetUrls) {
    const key = asset.sku.trim().toUpperCase();
    const prev = catalogBySku.get(key) ?? {};
    if (!prev.imageUrl && asset.url) {
      prev.imageUrl = asset.url;
      catalogBySku.set(key, prev);
    }
  }

  const finishBySku = new Map<string, FinishMediaRecord>();
  const finishByKey = new Map<string, FinishMediaRecord>();
  const finishByMillCode = new Map<string, FinishMediaRecord>();
  const legacyFinishBySku = new Map<string, FinishMediaRecord>();
  const activeFinishes: FinishMediaRecord[] = [];
  for (const f of input.finishes) {
    const upperSku = f.sku.trim().toUpperCase();
    const resolvedCanonical = resolveEcommerceFinishSku(upperSku) ?? upperSku;
    if (!isActiveEcommerceFinishAsset({ sku: f.sku, uploaded_by: f.uploadedBy }) || !isEcommerce32FinishSku(resolvedCanonical)) {
      legacyFinishBySku.set(upperSku, f);
      continue;
    }
    activeFinishes.push(f);
    finishBySku.set(upperSku, f);
    for (const k of finishSkuLookupKeys(f.sku)) {
      if (!finishByKey.has(k)) finishByKey.set(k, f);
    }
    for (const code of extractMillCodes(f.sourceFilename, true)) {
      if (!finishByMillCode.has(code)) finishByMillCode.set(code, f);
    }
  }
  for (const v of input.intakeVendorSkus) {
    const target = finishByKey.get(v.canonicalSku.trim().toUpperCase());
    if (!target) continue;
    for (const code of extractMillCodes(v.vendorSku, true)) {
      if (!finishByMillCode.has(code)) finishByMillCode.set(code, target);
    }
  }

  // Name index: roster display names + active finish_assets display names.
  const nameIndex: NameEntry[] = [];
  const seenNames = new Set<string>();
  const pushName = (
    display: string,
    sku: string,
    category: EcommerceFinishCategory,
    ultraleather: boolean,
  ) => {
    const tokens = cleanFinishNameTokens(display);
    if (tokens.length === 0) return;
    const key = `${category}:${ultraleather ? "ult" : "std"}:${tokens.join(" ")}`;
    if (seenNames.has(key)) return;
    seenNames.add(key);
    nameIndex.push({ sku, category, tokens, ultraleather });
  };
  for (const def of ECOMMERCE_32_FINISHES) {
    pushName(def.displayName, def.sku, def.category, def.family === "ultraleather");
  }
  for (const f of activeFinishes) {
    const def = ecommerceFinishBySku(resolveEcommerceFinishSku(f.sku) ?? f.sku);
    const category = f.category ?? def?.category ?? finishCategoryFromSkuPrefix(f.sku);
    if (category) {
      pushName(
        f.displayName,
        f.sku,
        category,
        isUltraleatherSkuOrName(f.sku, f.displayName) || def?.family === "ultraleather",
      );
    }
  }
  // Longest names first so "Black Moor" beats "Black".
  nameIndex.sort((a, b) => b.tokens.length - a.tokens.length);

  const aliasToCanonical = new Map<string, string>();
  const canonicalToAliases = new Map<string, string[]>();
  for (const a of input.skuAliases) {
    const alias = a.alias.trim().toUpperCase();
    const canonical = a.canonical.trim().toUpperCase();
    if (!alias || !canonical) continue;
    aliasToCanonical.set(alias, canonical);
    const list = canonicalToAliases.get(canonical) ?? [];
    list.push(alias);
    canonicalToAliases.set(canonical, list);
  }

  const listingBySku = new Map<string, InventoryMediaListing>();
  const listingByVariant = new Map<number, InventoryMediaListing>();
  const familyKeyByListingSku = new Map<string, string>();
  const familyImageByKey = new Map<string, { url: string; sku: string }>();
  const sortedListings = [...input.listings].sort((a, b) => a.globalSku.localeCompare(b.globalSku));
  for (const l of sortedListings) {
    const globalUpper = l.globalSku.trim().toUpperCase();
    listingBySku.set(globalUpper, l);
    if (l.wooSku) listingBySku.set(l.wooSku.trim().toUpperCase(), l);
    if (l.katanaVariantId != null) listingByVariant.set(l.katanaVariantId, l);
    const familyKey = websiteFamilyKeyFor({
      globalSku: l.globalSku,
      productName: l.productName,
      storefrontDisplayTitle: l.storefrontDisplayTitle,
    });
    familyKeyByListingSku.set(globalUpper, familyKey);
    if (l.wooSku) familyKeyByListingSku.set(l.wooSku.trim().toUpperCase(), familyKey);
    const url = (l.catalogImageUrl ?? catalogBySku.get(globalUpper)?.imageUrl ?? "").trim();
    if (url && !familyImageByKey.has(familyKey)) {
      familyImageByKey.set(familyKey, { url, sku: l.globalSku });
    }
  }

  const explicitMatchByVariant = new Map<number, ExplicitKatanaMatchInput>();
  const explicitMatchByKatanaSku = new Map<string, ExplicitKatanaMatchInput>();
  for (const m of input.explicitMatches ?? []) {
    const hasExplicitLock = m.katanaMatchLocked === true || Boolean(m.katanaMatchedSku?.trim());
    if (!hasExplicitLock || m.katanaMatchLocked === false) continue;
    const hubSku = m.hubSku.trim().toUpperCase();
    if (!hubSku) continue;
    const normalized: ExplicitKatanaMatchInput = {
      hubSku,
      katanaVariantId: m.katanaVariantId ?? null,
      katanaMatchedSku: m.katanaMatchedSku?.trim().toUpperCase() || null,
      katanaMatchedName: m.katanaMatchedName?.trim() || null,
      katanaMatchLocked: true,
    };
    if (normalized.katanaVariantId != null) {
      explicitMatchByVariant.set(normalized.katanaVariantId, normalized);
    }
    if (normalized.katanaMatchedSku) {
      explicitMatchByKatanaSku.set(normalized.katanaMatchedSku, normalized);
    }
  }

  const activeAddonSkus = new Set<string>(
    (input.activeAddonSkus ?? []).map((s) => s.trim().toUpperCase()).filter(Boolean),
  );
  const activeAddonVariantIds = new Set<number>(
    (input.activeAddonVariantIds ?? []).filter((id) => Number.isFinite(id) && id > 0),
  );

  return {
    catalogBySku,
    finishBySku,
    finishByKey,
    finishByMillCode,
    legacyFinishBySku,
    nameIndex,
    aliasToCanonical,
    canonicalToAliases,
    listingBySku,
    listingByVariant,
    familyKeyByListingSku,
    familyImageByKey,
    explicitMatchByVariant,
    explicitMatchByKatanaSku,
    activeAddonSkus,
    activeAddonVariantIds,
  };
}

function isCanonical32Finish(sku: string | null | undefined): boolean {
  if (!sku) return false;
  const upper = sku.trim().toUpperCase();
  if (isEcommerce32FinishSku(upper)) return true;
  const resolved = resolveEcommerceFinishSku(upper);
  return Boolean(resolved && isEcommerce32FinishSku(resolved));
}

function isCertifiedListing(listing: InventoryMediaListing | undefined): boolean {
  return Boolean(listing && listing.miaApproved !== false);
}

type FinishMatch = {
  finish?: FinishMediaRecord;
  def?: EcommerceFinishDefinition | null;
  via: string;
};

function firstFinishByKeys(
  ctx: InventoryMediaContext,
  keys: Iterable<string>,
): FinishMediaRecord | undefined {
  for (const k of keys) {
    const hit = ctx.finishByKey.get(k);
    if (hit) return hit;
  }
  return undefined;
}

function matchFinish(
  upper: string,
  name: string,
  ctx: InventoryMediaContext,
  bridged: string | null,
): FinishMatch | null {
  // Retired / legacy showroom finishes keep their own identity — never alias to retail.
  if (isLegacyShowroomFinishSku(upper)) return null;

  // Industrial primers/chemicals never match retail storefront finishes.
  if (isIndustrialFinish(upper, name)) return null;

  // 1. Exact canonical SKU.
  const exact = ctx.finishBySku.get(upper);
  if (exact) return { finish: exact, def: ecommerceFinishBySku(exact.sku), via: `exact:${upper}` };

  // 2. Cross-prefix / roster alias keys.
  const keys = new Set(finishSkuLookupKeys(upper));
  if (bridged) for (const k of finishSkuLookupKeys(bridged)) keys.add(k);
  const cross = firstFinishByKeys(ctx, keys);
  if (cross) {
    return { finish: cross, def: ecommerceFinishBySku(cross.sku) ?? (bridged ? ecommerceFinishBySku(bridged) : null), via: `prefix:${cross.sku}` };
  }

  // 3. sku_aliases (forward and reverse).
  const canonical = ctx.aliasToCanonical.get(upper);
  const aliasKeys = new Set<string>();
  if (canonical) for (const k of finishSkuLookupKeys(canonical)) aliasKeys.add(k);
  for (const rev of ctx.canonicalToAliases.get(upper) ?? []) {
    for (const k of finishSkuLookupKeys(rev)) aliasKeys.add(k);
  }
  if (aliasKeys.size > 0) {
    const viaAlias = firstFinishByKeys(ctx, aliasKeys);
    if (viaAlias) {
      return { finish: viaAlias, def: ecommerceFinishBySku(viaAlias.sku), via: `sku_alias:${canonical ?? upper}` };
    }
    const aliasDefSku = canonical ? bridgeDektonSku(canonical) : null;
    if (aliasDefSku) {
      return { def: ecommerceFinishBySku(aliasDefSku), via: `sku_alias_roster:${aliasDefSku}` };
    }
  }

  const category = finishCategoryFromSkuPrefix(upper);
  if (!category) return null;

  // 4. Vendor / mill numeric codes in the Katana name or SKU.
  const codes = [...extractMillCodes(name), ...extractMillCodes(upper)];
  for (const code of codes) {
    const hit = ctx.finishByMillCode.get(code);
    if (hit) {
      return { finish: hit, def: ecommerceFinishBySku(hit.sku), via: `mill:${code}` };
    }
  }

  // 5. Exact cleaned-token equality (category + Ultraleather/Sunbrella must agree).
  // NEVER loose substring containsSequence on 1-word names.
  const cleaned = cleanFinishNameTokens(name);
  if (cleaned.length > 0) {
    const stockUltraleather = isUltraleatherSkuOrName(upper, name);
    const cleanedKey = cleaned.join(" ");
    for (const entry of ctx.nameIndex) {
      if (entry.category !== category) continue;
      if (category === "fabric" && entry.ultraleather !== stockUltraleather) continue;
      if (cleanedKey !== entry.tokens.join(" ")) continue;
      const finish = firstFinishByKeys(ctx, finishSkuLookupKeys(entry.sku));
      return {
        finish,
        def: ecommerceFinishBySku(resolveEcommerceFinishSku(entry.sku) ?? entry.sku),
        via: `name:${entry.tokens.join("-")}`,
      };
    }
  }
  return null;
}

export function resolveInventoryMedia(
  input: InventoryMediaInput,
  ctx: InventoryMediaContext,
): InventoryMediaResult {
  const upper = input.sku.trim().toUpperCase();
  const inputName = input.name ?? "";

  // Step 0: Priority-0 explicit Katana match (katana_variant_id / katana_matched_sku)
  const explicit =
    (input.variantId != null ? ctx.explicitMatchByVariant.get(input.variantId) : undefined) ??
    ctx.explicitMatchByKatanaSku.get(upper);
  if (explicit) {
    const hubUpper = explicit.hubSku.trim().toUpperCase();
    const bridgedExplicit = bridgeDektonSku(hubUpper) ?? resolveEcommerceFinishSku(hubUpper);
    const finishKeys = new Set(finishSkuLookupKeys(hubUpper));
    if (bridgedExplicit) {
      for (const k of finishSkuLookupKeys(bridgedExplicit)) finishKeys.add(k);
    }
    const explicitFinish =
      ctx.finishBySku.get(hubUpper) ?? firstFinishByKeys(ctx, finishKeys);
    const explicitDef =
      (explicitFinish ? ecommerceFinishBySku(explicitFinish.sku) : null) ??
      (bridgedExplicit ? ecommerceFinishBySku(bridgedExplicit) : ecommerceFinishBySku(hubUpper));
    const explicitListing = ctx.listingBySku.get(hubUpper);
    const explicitCatalog =
      ctx.catalogBySku.get(hubUpper) ??
      (bridgedExplicit ? ctx.catalogBySku.get(bridgedExplicit) : undefined);

    let siblingImage: string | null = null;
    if (!explicitFinish && !explicitCatalog?.imageUrl && !explicitListing?.catalogImageUrl) {
      const fKey = ctx.familyKeyByListingSku.get(hubUpper);
      const sib = fKey ? ctx.familyImageByKey.get(fKey) : undefined;
      if (sib) siblingImage = sib.url;
    }

    const finishThumb = explicitFinish?.thumb?.trim() || explicitFinish?.texture?.trim() || null;
    const productImg =
      explicitListing?.catalogImageUrl?.trim() ||
      explicitCatalog?.imageUrl?.trim() ||
      siblingImage ||
      input.imageUrl?.trim() ||
      null;
    const thumb = isFurnitureSku(hubUpper)
      ? productImg || finishThumb
      : finishThumb || productImg;
    const fullRes =
      (isFurnitureSku(hubUpper)
        ? productImg || explicitFinish?.texture?.trim() || thumb
        : explicitFinish?.texture?.trim() || productImg || thumb) ?? null;

    const canonicalName =
      (explicitFinish?.displayName?.trim()
        ? storefrontDisplayTitle(explicitFinish.displayName) || explicitFinish.displayName
        : null) ||
      (explicitListing?.storefrontDisplayTitle?.trim()
        ? explicitListing.storefrontDisplayTitle.trim()
        : explicitListing?.productName
          ? storefrontDisplayTitle(explicitListing.productName) || explicitListing.productName
          : null) ||
      explicitDef?.displayName ||
      explicitCatalog?.name ||
      explicit.katanaMatchedName ||
      (inputName ? storefrontDisplayTitle(inputName) || inputName : undefined);

    return {
      imageUrl: thumb,
      fullResImageUrl: fullRes,
      name: canonicalName,
      vendorMillCode:
        explicitFinish?.sourceFilename?.trim() || (explicitDef ? explicitDef.sku : null) || null,
      ecommerceCertified: Boolean(
        isCanonical32Finish(hubUpper) ||
          isCanonical32Finish(bridgedExplicit) ||
          isCanonical32Finish(explicitFinish?.sku) ||
          isCanonical32Finish(explicitDef?.sku) ||
          isCertifiedListing(explicitListing) ||
          ctx.activeAddonSkus.has(hubUpper) ||
          ctx.activeAddonSkus.has(upper) ||
          (input.variantId != null && ctx.activeAddonVariantIds.has(input.variantId)),
      ),
      matchKey: `explicit_match:${hubUpper}`,
      matchKind: "explicit_match",
    };
  }

  const listing =
    (input.variantId != null ? ctx.listingByVariant.get(input.variantId) : undefined) ??
    ctx.listingBySku.get(upper);

  const catalog =
    ctx.catalogBySku.get(upper) ??
    (listing ? ctx.catalogBySku.get(listing.globalSku.trim().toUpperCase()) : undefined);

  const legacyFinish = ctx.legacyFinishBySku.get(upper);
  const legacyFinishThumb = legacyFinish?.thumb?.trim() || legacyFinish?.texture?.trim() || null;
  const legacyFinishTexture = legacyFinish?.texture?.trim() || legacyFinishThumb;
  const ownImage = catalog?.imageUrl || legacyFinishThumb || input.imageUrl?.trim() || null;

  // Legacy showroom finishes: keep real showroom name + own photo only — never certify.
  if (isLegacyShowroomFinishSku(upper)) {
    return {
      imageUrl: ownImage,
      fullResImageUrl: legacyFinishTexture ?? ownImage,
      name: catalog?.name || (inputName ? storefrontDisplayTitle(inputName) || inputName : undefined),
      vendorMillCode: null,
      ecommerceCertified: false,
      matchKey: ownImage ? `catalog:${upper}` : undefined,
    };
  }

  // Industrial primers/chemicals: own image only, never retail finish bridge.
  if (isIndustrialFinish(upper, inputName)) {
    return {
      imageUrl: ownImage,
      fullResImageUrl: ownImage,
      name: catalog?.name || (inputName ? storefrontDisplayTitle(inputName) || inputName : undefined),
      vendorMillCode: null,
      ecommerceCertified: false,
      matchKey: ownImage ? `catalog:${upper}` : undefined,
    };
  }

  const bridged = bridgeDektonSku(upper) ?? resolveEcommerceFinishSku(upper);
  const match = matchFinish(upper, inputName, ctx, bridged);
  const finish = match?.finish;
  const def =
    match?.def ?? (bridged ? ecommerceFinishBySku(bridged) : ecommerceFinishBySku(upper));

  const bridgedCatalog = bridged ? ctx.catalogBySku.get(bridged) : undefined;
  const resolvedCatalog = catalog ?? bridgedCatalog;

  let matchKey = match?.via;
  if (!matchKey && resolvedCatalog?.imageUrl) matchKey = `catalog:${upper}`;

  const resolvedOwnImage =
    resolvedCatalog?.imageUrl || legacyFinishThumb || input.imageUrl?.trim() || null;

  // Website Family sibling inheritance — only for furniture rows with no image of their own.
  let siblingImage: string | null = null;
  if (!resolvedOwnImage && !finish && (isFurnitureSku(upper) || listing)) {
    const familyKey =
      ctx.familyKeyByListingSku.get(upper) ??
      (listing ? ctx.familyKeyByListingSku.get(listing.globalSku.trim().toUpperCase()) : undefined) ??
      (inputName
        ? websiteFamilyKeyFor({ globalSku: upper, productName: inputName })
        : undefined);
    const sibling = familyKey ? ctx.familyImageByKey.get(familyKey) : undefined;
    if (sibling && sibling.sku.trim().toUpperCase() !== upper) {
      siblingImage = sibling.url;
      matchKey = `family:${familyKey}`;
    }
  }

  const finishImage = finish?.thumb?.trim() || finish?.texture?.trim() || null;
  // Certified swatch beats stale catalog image on finishes; furniture keeps ownImage first.
  const thumb = isFurnitureSku(upper)
    ? resolvedOwnImage || finishImage || siblingImage || null
    : finishImage || resolvedOwnImage || siblingImage || null;
  const fullRes =
    finish?.texture?.trim() || resolvedCatalog?.imageUrl || legacyFinishTexture || thumb;

  const canonicalName =
    (finish?.displayName?.trim()
      ? storefrontDisplayTitle(finish.displayName) || finish.displayName
      : null) ||
    (listing?.storefrontDisplayTitle?.trim()
      ? listing.storefrontDisplayTitle.trim()
      : listing?.productName
        ? storefrontDisplayTitle(listing.productName) || listing.productName
        : null) ||
    def?.displayName ||
    resolvedCatalog?.name ||
    (inputName ? storefrontDisplayTitle(inputName) || inputName : undefined);

  const vendorMillCode = finish?.sourceFilename?.trim() || (def ? def.sku : null) || null;

  const ecommerceCertified = Boolean(
    isCanonical32Finish(finish?.sku) ||
      isCanonical32Finish(def?.sku) ||
      isCanonical32Finish(bridged) ||
      isCanonical32Finish(upper) ||
      isCertifiedListing(listing) ||
      ctx.activeAddonSkus.has(upper) ||
      (input.variantId != null && ctx.activeAddonVariantIds.has(input.variantId)),
  );

  return {
    imageUrl: thumb,
    fullResImageUrl: fullRes ?? null,
    name: canonicalName,
    vendorMillCode,
    ecommerceCertified,
    matchKey,
  };
}
