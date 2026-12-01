/**
 * Phase B1 / pipe-hardening: dynamic SKU authority for WooCommerce orders.
 *
 * Every SKU on an order is checked against the LIVE hub database (`sku_mappings`,
 * `finished_goods_catalog`, `ecommerce_listings`, `product_bom`, `sku_aliases`,
 * `third_party_sources`). Lookups are batched and injectable so the pure rules are
 * testable without a database.
 *
 * Pipe-hardening upgrades:
 *   - `sku_aliases` pre-resolution (alias_sku → canonical_sku) before Hub authority
 *   - `^FRM-` frame recognition + Dekton slot (`RM-DKT-GENERIC-SLAB` / `dekton` meta)
 *   - structured ACF add-on resolution (mapped SKU → SO line; unmapped → quarantine)
 *   - `third_party_sources` resale: empty BOM allowed; MO/finish-bind skipped downstream
 */
import { eq, getTableName, inArray, sql, type AnyColumn } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { getDb } from "@/server/db/client";
import { explodeBomTree } from "@/server/db/queries/bom";
import {
  ecommerce_listings,
  ecommerce_storefront_addons,
  finished_goods_catalog,
  katana_showroom_snapshot,
  sku_aliases,
  sku_mappings,
  third_party_sources,
} from "@/server/db/schema";
import {
  finishSkuLookupKeys,
} from "@/server/ecommerce/katana-ssot-bridge";
import {
  isEcommerce32FinishSku,
  resolveEcommerceFinishSku,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  classifyFramePolicy,
  FRAME_POLICY_ALU10,
  FRAME_POLICY_NOT_APPLICABLE,
  STEEL_DISCONTINUED_REASON,
} from "@/server/ecommerce/alu10-pricing";
import {
  FINISH_RULES,
  FINISH_SLOTS,
  FRAME_PLACEHOLDER_SKU,
  isGenericPlaceholderSku,
  isSteelFrameMaterial,
  MET_ALUM_SKU,
  normalizeFrameMaterialValue,
  normalizeSku,
  skuPrefix,
  SUPPORTED_PLACEHOLDER_SKUS,
  type FinishSlot,
} from "./finish-keys";
import type { SkuIngressIssue, WooOrderWebhook } from "./ingress.schema";
import {
  ACF_ADDON_DEFAULT_SKUS,
  extractWooLineSpecs,
  type WooLineAddon,
  type WooLineSpec,
} from "./line-specs";
import {
  isProvisionalShell,
  PROVISIONAL_RECIPE,
} from "@/server/ecommerce/provisional-shell";
import { loadHubSkuRoster } from "@/server/ecommerce/hub-sku-roster";
import {
  guardDownstreamDispatch,
  isAmbiguousGenericFinStem,
  normalizeAndResolveSku,
  resolveInboundProductToHubSku,
} from "@/server/ecommerce/measurement-aware-sku-normalizer";

export type SkuRecord = {
  sku: string;
  itemType: string;
  isActive: boolean;
  syncToWoo: boolean;
  katanaVariantId: number | null;
  katanaMatchedSku?: string | null;
  katanaMatchedName?: string | null;
  attributes: Record<string, unknown>;
  hasCatalogRow: boolean;
  hasActiveListing: boolean;
  isStorefrontAddon?: boolean;
};

export type ResolvedAddon = {
  key: string;
  sku: string;
  variantId: number | null;
  katanaMatchedSku?: string | null;
  katanaMatchedName?: string | null;
  quantity?: number;
  label?: string | null;
  mode?: "so_line" | "attribute_only";
};

export type WooResolveDeps = {
  /** Batched `sku_mappings` lookup. Keys are upper-case SKUs; unknown SKUs are absent. */
  lookupSkus(skus: string[]): Promise<Map<string, SkuRecord>>;
  /** Every descendant child SKU in `product_bom` under a finished good (empty = no recipe). */
  recipeSkus(finishedGoodSku: string): Promise<string[]>;
  /**
   * Map alias SKUs → canonical Hub SKUs (`sku_aliases`). Missing keys stay as-sent.
   * Optional for legacy fakes; live deps always provide it.
   */
  resolveAliases?(skus: string[]): Promise<Map<string, string>>;
  /** True when a `third_party_sources` row exists for the canonical SKU (resale / no MO). */
  isThirdParty?(sku: string): Promise<boolean>;
  /** Optional fallback finish Katana variant resolver (wired by hubResolveDeps). */
  resolveFinishVariantId?(sku: string): Promise<number | null>;
};

export type ResolvedFinish = {
  slot: FinishSlot;
  sku: string;
  variantId: number | null;
  katanaMatchedSku?: string | null;
  katanaMatchedName?: string | null;
  /** Generic recipe row the finish replaces. */
  placeholderSku: string | null;
  genericVariantId: number | null;
  /** `swap` = replace the placeholder row on the MO tree; `attribute_only` = recorded, no MO write. */
  mode: "swap" | "attribute_only";
};

export type ResolvedWooLine = {
  spec: WooLineSpec;
  baseVariantId: number | null;
  katanaMatchedSku?: string | null;
  katanaMatchedName?: string | null;
  finishes: ResolvedFinish[];
  /** Mapped ACF add-ons that become extra Katana SO rows. */
  addons: ResolvedAddon[];
  /** Resale: `third_party_sources` present — create SO, skip MO + finish binding. */
  skipMo: boolean;
  /**
   * Make SKU with `attributes.bom_status = provisional_shell` and an empty
   * `product_bom` tree — resolves against RM-FAB-GENERIC / RM-PWD-GENERIC
   * instead of quarantining.
   */
  provisionalShell: boolean;
};

export type WooResolution =
  | { ok: true; lines: ResolvedWooLine[] }
  | { ok: false; issues: SkuIngressIssue[] };

export type ResolveOptions = {
  /**
   * Live saga: every FINISH that will be bound on a Katana MO (and its generic placeholder) must
   * carry a `katana_variant_id`. The base SKU is exempt: the Katana SO writer resolves it via
   * `sku_mappings` and then a Katana variant lookup. Ingress validation leaves this false so a
   * not-yet-synced variant does not bounce the webhook.
   */
  requireKatanaIds: boolean;
};

/** Legacy FRAME segment OR modular `FRM-*` children (Star Leg / Waterfall frames). */
const FRAME_SEGMENT = /(^|-)FRAME(-|$)/;
const FRM_PREFIX = /^FRM-/;

export function isFrameBearingSku(sku: string): boolean {
  const upper = sku.trim().toUpperCase();
  return FRAME_SEGMENT.test(upper) || FRM_PREFIX.test(upper);
}

/** Slots a recipe offers, derived from its descendant SKUs. */
export type RecipeSlots = {
  fabric: boolean;
  powder_coat: boolean;
  frame: boolean;
  dekton: boolean;
  frameSwappable: boolean;
  /**
   * Powder row to swap on the MO tree: prefer `RM-PWD-GENERIC`, else the first hardcoded
   * `PWD-*` Ready-Make component (66 legacy recipes). `null` when no powder slot.
   */
  powderPlaceholderSku: string | null;
  unsupportedPlaceholders: string[];
};

/** First hardcoded `PWD-*` recipe row (excludes `RM-PWD-GENERIC`). */
export function findHardcodedPowderSku(recipe: readonly string[]): string | null {
  for (const raw of recipe) {
    const sku = raw.trim().toUpperCase();
    if (/^PWD-/.test(sku)) return sku;
  }
  return null;
}

export function deriveRecipeSlots(recipe: readonly string[]): RecipeSlots {
  const set = new Set(recipe.map((sku) => sku.trim().toUpperCase()));
  const frameSwappable = set.has(FRAME_PLACEHOLDER_SKU);
  const powderGeneric = FINISH_RULES.powder_coat.placeholderSku ?? "";
  const hasPowderGeneric = Boolean(powderGeneric && set.has(powderGeneric));
  const hardcodedPowder = findHardcodedPowderSku([...set]);
  return {
    fabric: set.has(FINISH_RULES.fabric.placeholderSku ?? ""),
    powder_coat: hasPowderGeneric || hardcodedPowder !== null,
    frame: frameSwappable || [...set].some((sku) => isFrameBearingSku(sku)),
    dekton: set.has(FINISH_RULES.dekton.placeholderSku ?? ""),
    frameSwappable,
    powderPlaceholderSku: hasPowderGeneric
      ? powderGeneric
      : hardcodedPowder,
    unsupportedPlaceholders: [...set].filter(
      (sku) => isGenericPlaceholderSku(sku) && !SUPPORTED_PLACEHOLDER_SKUS.has(sku),
    ),
  };
}

export function isWebSellable(record: Pick<SkuRecord, "sku" | "attributes">): boolean {
  if (record.attributes?.web_sellable === false) return false;
  return record.attributes?.web_sellable === true || isEcommerce32FinishSku(record.sku);
}

function webSellable(record: SkuRecord): boolean {
  return isWebSellable(record);
}

export async function resolveWooOrder(
  order: WooOrderWebhook,
  deps: WooResolveDeps,
  options: ResolveOptions,
): Promise<WooResolution> {
  const { specs, issues } = extractWooLineSpecs(order);
  const aliasCache = new Map<string, string>();

  // Pre-resolve every line SKU (and finish SKUs) through sku_aliases before Hub authority.
  const aliasNeedles = new Set<string>();
  for (const spec of specs) {
    aliasNeedles.add(spec.sku);
    for (const sku of Object.values(spec.finishes)) if (sku) aliasNeedles.add(sku);
    for (const addon of spec.addons) if (addon.sku) aliasNeedles.add(addon.sku);
  }
  if (deps.resolveAliases && aliasNeedles.size > 0) {
    const map = await deps.resolveAliases([...aliasNeedles]);
    for (const [alias, canonical] of map) aliasCache.set(alias, canonical);
  }

  const rewritten: WooLineSpec[] = specs.map((spec) => {
    const finishes: WooLineSpec["finishes"] = {};
    for (const slot of FINISH_SLOTS) {
      const raw = spec.finishes[slot];
      if (!raw) continue;
      const aliased = aliasCache.get(raw) ?? raw;
      finishes[slot] =
        slot === "frame" ? normalizeFrameMaterialValue(aliased) : aliased;
    }
    const addons: WooLineAddon[] = spec.addons.map((a) => {
      // Truthy ACF checkboxes may arrive as sku:null; map through defaults before Hub lookup.
      const mapped =
        a.sku ??
        (ACF_ADDON_DEFAULT_SKUS[a.key]
          ? normalizeSku(ACF_ADDON_DEFAULT_SKUS[a.key]!)
          : null);
      if (!mapped) return { ...a, sku: null };
      const canonical = aliasCache.get(mapped) ?? mapped;
      return { ...a, sku: canonical };
    });
    return {
      ...spec,
      sku: aliasCache.get(spec.sku) ?? spec.sku,
      finishes,
      addons,
    };
  });

  const wanted = new Set<string>();
  for (const spec of rewritten) {
    wanted.add(spec.sku);
    for (const sku of Object.values(spec.finishes)) if (sku) wanted.add(sku);
    for (const addon of spec.addons) if (addon.sku) wanted.add(addon.sku);
  }
  for (const slot of FINISH_SLOTS) {
    const placeholder = FINISH_RULES[slot].placeholderSku;
    if (placeholder) wanted.add(placeholder);
  }
  // Aluminum-only storefront may default missing frame meta to MET-ALUM.
  wanted.add(MET_ALUM_SKU);
  const records = await deps.lookupSkus([...wanted]);

  const recipeCache = new Map<string, RecipeSlots | "empty">();
  const tpsCache = new Map<string, boolean>();
  const lines: ResolvedWooLine[] = [];

  const isResale = async (sku: string): Promise<boolean> => {
    if (tpsCache.has(sku)) return tpsCache.get(sku)!;
    const flag = deps.isThirdParty ? await deps.isThirdParty(sku) : false;
    tpsCache.set(sku, flag);
    return flag;
  };

  for (const spec of rewritten) {
    const skuPath = `line_items.${spec.index}.sku`;
    const base = records.get(spec.sku);
    const lineIssuesBefore = issues.length;
    let baseOk = false;
    const skipMo = await isResale(spec.sku);

    // Collision fail-safe: bare FIN-*-MIS / FIN-*-CHA never enter Katana / factory.
    if (isAmbiguousGenericFinStem(spec.sku)) {
      const blocked = normalizeAndResolveSku({
        externalSku: spec.sku,
        title: spec.sku,
      });
      const gate = guardDownstreamDispatch(blocked, "katana");
      if (!gate.allowed) {
        issues.push({
          path: skuPath,
          message: `SKU ${spec.sku} quarantined by measurement-aware collision guard: ${gate.reason}`,
        });
      }
    }

    if (!base) {
      issues.push({ path: skuPath, message: `SKU ${spec.sku} is not in the hub (sku_mappings).` });
    } else if (!base.isActive) {
      issues.push({ path: skuPath, message: `SKU ${spec.sku} is inactive in the hub.` });
    } else if (base.itemType !== "finished_good") {
      issues.push({
        path: skuPath,
        message: `SKU ${spec.sku} is item_type "${base.itemType}", not a finished_good.`,
      });
    } else if (!base.hasCatalogRow) {
      issues.push({
        path: skuPath,
        message: `SKU ${spec.sku} has no finished_goods_catalog row.`,
      });
    } else if (!base.syncToWoo && !base.hasActiveListing) {
      issues.push({
        path: skuPath,
        message: `SKU ${spec.sku} is not approved for web sales (sync_to_woo is false and there is no active ecommerce listing).`,
      });
    } else {
      baseOk = true;
    }

    let slots: RecipeSlots | null = null;
    let provisionalShell = false;
    if (baseOk && !skipMo) {
      let cached = recipeCache.get(spec.sku);
      if (cached === undefined) {
        const recipe = await deps.recipeSkus(spec.sku);
        cached = recipe.length === 0 ? "empty" : deriveRecipeSlots(recipe);
        recipeCache.set(spec.sku, cached);
      }
      if (cached === "empty" && base && isProvisionalShell(base.attributes)) {
        provisionalShell = true;
        cached = deriveRecipeSlots([...PROVISIONAL_RECIPE]);
        recipeCache.set(spec.sku, cached);
        const extra = await deps.lookupSkus([...PROVISIONAL_RECIPE]);
        for (const [k, v] of extra) records.set(k, v);
      }
      if (cached === "empty") {
        issues.push({
          path: skuPath,
          message: `SKU ${spec.sku} has no recipe in the hub (product_bom is empty); it cannot be manufactured.`,
        });
      } else if (cached.unsupportedPlaceholders.length > 0) {
        issues.push({
          path: skuPath,
          message: `SKU ${spec.sku} recipe contains placeholder(s) Phase B1 cannot bind: ${cached.unsupportedPlaceholders.join(", ")}.`,
        });
      } else {
        slots = cached;
        // Hardcoded Ready-Make powder rows need their katana_variant_id for swaps.
        const powderPh = slots.powderPlaceholderSku;
        if (powderPh && !records.has(powderPh)) {
          const extra = await deps.lookupSkus([powderPh]);
          for (const [k, v] of extra) records.set(k, v);
        }
      }
    }

    const finishes: ResolvedFinish[] = [];
    if (!skipMo) {
      const framePolicy = classifyFramePolicy({
        globalSku: spec.sku,
        isThirdParty: skipMo,
        attributes: base?.attributes ?? null,
      });

      for (const slot of FINISH_SLOTS) {
        let chosen = spec.finishes[slot];
        const finishPath = `line_items.${spec.index}.finishes.${slot}`;
        const rule = FINISH_RULES[slot];

        // Aluminum-only web Make: omit frame → MET-ALUM; explicit Steel → quarantine.
        if (slot === "frame" && slots?.frame) {
          if (framePolicy === FRAME_POLICY_NOT_APPLICABLE) {
            // Cabana pillows / non-metal Make — frame meta is ignored.
            continue;
          }
          if (chosen && isSteelFrameMaterial(chosen)) {
            if (
              framePolicy === FRAME_POLICY_ALU10 ||
              base?.attributes?.frame_policy === FRAME_POLICY_ALU10 ||
              slots.frame
            ) {
              issues.push({
                path: finishPath,
                message: `${STEEL_DISCONTINUED_REASON}: SKU ${spec.sku} is Aluminum-only on the storefront; received frame=${chosen}.`,
              });
              continue;
            }
          }
          if (!chosen) {
            chosen = MET_ALUM_SKU;
            if (!records.has(MET_ALUM_SKU)) {
              const extra = await deps.lookupSkus([MET_ALUM_SKU]);
              for (const [k, v] of extra) records.set(k, v);
            }
          }
        }

        if (slots) {
          const offered = slots[slot];
          if (!offered && chosen) {
            issues.push({
              path: finishPath,
              message: `SKU ${spec.sku} has no ${slot} slot in its recipe, but ${slot}=${chosen} was sent.`,
            });
            continue;
          }
          if (offered && !chosen) {
            issues.push({
              path: finishPath,
              message: `SKU ${spec.sku} requires a ${slot} finish. None was sent.`,
            });
            continue;
          }
        }
        if (!chosen) continue;

        const finish = records.get(chosen);
        if (!finish) {
          issues.push({ path: finishPath, message: `${slot} ${chosen} is not in the hub (sku_mappings).` });
          continue;
        }
        if (!finish.isActive) {
          issues.push({ path: finishPath, message: `${slot} ${chosen} is inactive in the hub.` });
          continue;
        }
        if (finish.itemType !== "raw_material") {
          issues.push({
            path: finishPath,
            message: `${slot} ${chosen} is item_type "${finish.itemType}", not a raw_material.`,
          });
          continue;
        }
        if (skuPrefix(chosen) !== rule.requiredPrefix) {
          issues.push({
            path: finishPath,
            message: `${slot} must be a ${rule.requiredPrefix}-* SKU. Received ${chosen}.`,
          });
          continue;
        }
        if (!webSellable(finish)) {
          issues.push({
            path: finishPath,
            message: `${slot} ${chosen} is not web_sellable (attributes.web_sellable is not true).`,
          });
          continue;
        }

        // Effective placeholder: powder prefers RM-PWD-GENERIC, else hardcoded PWD-* on Ready Makes.
        const effectivePlaceholderSku =
          slot === "powder_coat"
            ? (slots?.powderPlaceholderSku ?? null)
            : slot === "frame"
              ? slots?.frameSwappable
                ? FRAME_PLACEHOLDER_SKU
                : null
              : rule.placeholderSku;

        // Identical selection vs hardcoded powder (or generic already bound) → no MO write.
        const identicalToPlaceholder =
          effectivePlaceholderSku !== null && chosen === effectivePlaceholderSku;
        const swappable = effectivePlaceholderSku !== null && !identicalToPlaceholder;
        const placeholderRecord = effectivePlaceholderSku
          ? records.get(effectivePlaceholderSku)
          : undefined;
        const genericVariantId = placeholderRecord?.katanaVariantId ?? null;

        // Resolve missing katana_variant_id via injectable resolver (Hub deps only)
        let effectiveFinishVariantId = finish.katanaVariantId;
        if (
          options.requireKatanaIds &&
          swappable &&
          effectiveFinishVariantId === null &&
          deps.resolveFinishVariantId
        ) {
          const resolved = await deps.resolveFinishVariantId(chosen);
          if (resolved !== null) {
            effectiveFinishVariantId = resolved;
          }
        }

        if (options.requireKatanaIds) {
          // Attribute-only finishes (e.g. MET-ALUM frame directive when the BOM has
          // no RM-FRAME-GENERIC / metal swap slot) stamp SO notes only — never fail
          // strict mode for missing katana_variant_id on non-substituting slots.
          if (swappable) {
            if (effectiveFinishVariantId === null) {
              issues.push({
                path: finishPath,
                message: `Finish ${chosen} has no katana_variant_id (checked sku_mappings/sku_aliases/finishSkuLookupKeys/katana_showroom_snapshot); order will be quarantined.`,
              });
              continue;
            }
            if (genericVariantId === null) {
              issues.push({
                path: finishPath,
                message: `Placeholder ${effectivePlaceholderSku} has no katana_variant_id in the hub; ${slot} cannot be swapped.`,
              });
              continue;
            }
          }
        }

        finishes.push({
          slot,
          sku: chosen,
          variantId: effectiveFinishVariantId,
          ...(finish.katanaMatchedSku ? { katanaMatchedSku: finish.katanaMatchedSku } : {}),
          ...(finish.katanaMatchedName ? { katanaMatchedName: finish.katanaMatchedName } : {}),
          placeholderSku: swappable ? effectivePlaceholderSku : null,
          genericVariantId: swappable ? genericVariantId : null,
          mode: swappable ? "swap" : "attribute_only",
        });
      }
    }

    const expandedAddons: Array<ResolvedAddon & { fromStorefrontAddonsJson?: boolean }> = [];
    const directiveAddons: ResolvedAddon[] = [];
    for (const addon of spec.addons) {
      const addonPath = `line_items.${spec.index}.addons.${addon.key}`;
      if (!addon.sku) {
        issues.push({
          path: addonPath,
          message: `Add-on "${addon.key}" is selected but has no mapped add-on SKU. Send the add-on SKU in meta_data (not only "1").`,
        });
        continue;
      }
      const rec = records.get(addon.sku);
      const effectiveQty = (addon.quantity ?? 1) * spec.quantity;

      if (addon.fromStorefrontAddonsJson) {
        // Storefront v1.4.0 Add-Ons: physical add-ons with katanaVariantId become Katana SO rows;
        // virtual/upgrade add-ons (or unlinked covers/bases) attach as attribute_only directives
        // so paid customer orders NEVER quarantine.
        if (rec && !rec.isActive) {
          issues.push({ path: addonPath, message: `Add-on SKU ${addon.sku} is inactive in the hub.` });
          continue;
        }
        const effectiveVariantId = rec?.katanaVariantId ?? addon.katanaVariantId ?? null;
        const isVirtualService = rec?.itemType === "service";
        if (effectiveVariantId !== null && !isVirtualService) {
          expandedAddons.push({
            key: addon.key,
            sku: addon.sku,
            variantId: effectiveVariantId,
            ...(rec?.katanaMatchedSku ? { katanaMatchedSku: rec.katanaMatchedSku } : {}),
            ...(rec?.katanaMatchedName ? { katanaMatchedName: rec.katanaMatchedName } : {}),
            quantity: effectiveQty,
            label: addon.label ?? rec?.katanaMatchedName ?? null,
            mode: "so_line",
            fromStorefrontAddonsJson: true,
          });
        } else {
          directiveAddons.push({
            key: addon.key,
            sku: addon.sku,
            variantId: null,
            ...(rec?.katanaMatchedSku ? { katanaMatchedSku: rec.katanaMatchedSku } : {}),
            ...(rec?.katanaMatchedName ? { katanaMatchedName: rec.katanaMatchedName } : {}),
            quantity: effectiveQty,
            label: addon.label ?? rec?.katanaMatchedName ?? addon.rawValue,
            mode: "attribute_only",
          });
        }
        continue;
      }

      if (!rec) {
        issues.push({
          path: addonPath,
          message: `Add-on "${addon.key}" SKU ${addon.sku} is not in the hub (sku_mappings).`,
        });
        continue;
      }
      if (!rec.isActive) {
        issues.push({ path: addonPath, message: `Add-on SKU ${addon.sku} is inactive in the hub.` });
        continue;
      }
      if (rec.itemType !== "finished_good") {
        issues.push({
          path: addonPath,
          message: `Add-on SKU ${addon.sku} is item_type "${rec.itemType}", not a finished_good.`,
        });
        continue;
      }
      expandedAddons.push({
        key: addon.key,
        sku: addon.sku,
        variantId: rec.katanaVariantId,
        ...(rec.katanaMatchedSku ? { katanaMatchedSku: rec.katanaMatchedSku } : {}),
        ...(rec.katanaMatchedName ? { katanaMatchedName: rec.katanaMatchedName } : {}),
        quantity: effectiveQty,
        label: addon.label ?? null,
        mode: "so_line",
      });
    }

    if (issues.length === lineIssuesBefore) {
      const parentFabric = finishes.find((f) => f.slot === "fabric") ?? null;
      // Parent line (physical add-ons expand below; virtual/unlinked stay as attribute_only directives).
      lines.push({
        spec: { ...spec, addons: [] },
        baseVariantId: base?.katanaVariantId ?? null,
        ...(base?.katanaMatchedSku ? { katanaMatchedSku: base.katanaMatchedSku } : {}),
        ...(base?.katanaMatchedName ? { katanaMatchedName: base.katanaMatchedName } : {}),
        finishes,
        addons: directiveAddons,
        skipMo,
        provisionalShell,
      });
      // Append physical add-ons as extra resolved lines (Katana SO rows).
      for (const addon of expandedAddons) {
        const addonSkipMo = await isResale(addon.sku);
        const isThrowPillow =
          /^FIN-(SQB|LMB|CAB)-/i.test(addon.sku) || /\bpillow\b/i.test(addon.label ?? "");
        let inheritedFabricFinishes: ResolvedFinish[] = [];
        if (isThrowPillow && parentFabric) {
          let addonHasFabricPlaceholder = false;
          if (!addonSkipMo) {
            let addonCached = recipeCache.get(addon.sku);
            if (addonCached === undefined) {
              const addonRecipe = await deps.recipeSkus(addon.sku);
              addonCached =
                addonRecipe.length === 0 ? "empty" : deriveRecipeSlots(addonRecipe);
              recipeCache.set(addon.sku, addonCached);
            }
            addonHasFabricPlaceholder =
              addonCached === "empty" ? true : addonCached.fabric;
          }
          const genericFabVariantId =
            records.get(FINISH_RULES.fabric.placeholderSku ?? "RM-FAB-GENERIC")
              ?.katanaVariantId ??
            parentFabric.genericVariantId ??
            null;
          const canSwapPillowFabric =
            !addonSkipMo &&
            addonHasFabricPlaceholder &&
            (!options.requireKatanaIds ||
              (parentFabric.variantId !== null && genericFabVariantId !== null));
          inheritedFabricFinishes = [
            {
              slot: "fabric",
              sku: parentFabric.sku,
              variantId: parentFabric.variantId,
              ...(parentFabric.katanaMatchedSku
                ? { katanaMatchedSku: parentFabric.katanaMatchedSku }
                : {}),
              ...(parentFabric.katanaMatchedName
                ? { katanaMatchedName: parentFabric.katanaMatchedName }
                : {}),
              placeholderSku: canSwapPillowFabric
                ? FINISH_RULES.fabric.placeholderSku
                : null,
              genericVariantId: canSwapPillowFabric ? genericFabVariantId : null,
              mode: canSwapPillowFabric ? "swap" : "attribute_only",
            },
          ];
        }
        lines.push({
          spec: {
            index: spec.index,
            wooLineItemId: spec.wooLineItemId,
            sku: addon.sku,
            quantity: addon.quantity ?? spec.quantity,
            finishes: isThrowPillow && parentFabric ? { fabric: parentFabric.sku } : {},
            addons: [],
            addonKey: addon.key,
          },
          baseVariantId: addon.variantId,
          ...(addon.katanaMatchedSku ? { katanaMatchedSku: addon.katanaMatchedSku } : {}),
          ...(addon.katanaMatchedName ? { katanaMatchedName: addon.katanaMatchedName } : {}),
          finishes: inheritedFabricFinishes,
          addons: [
            {
              key: addon.key,
              sku: addon.sku,
              variantId: addon.variantId,
              ...(addon.katanaMatchedSku ? { katanaMatchedSku: addon.katanaMatchedSku } : {}),
              ...(addon.katanaMatchedName ? { katanaMatchedName: addon.katanaMatchedName } : {}),
              quantity: addon.quantity ?? spec.quantity,
              label: addon.label ?? null,
              mode: "so_line",
            },
          ],
          skipMo: addonSkipMo,
          provisionalShell: false,
        });
      }
    }
  }

  return issues.length > 0 ? { ok: false, issues } : { ok: true, lines };
}

// ---------------------------------------------------------------------------
// Live database dependencies
// ---------------------------------------------------------------------------

/** `"table"."column"`, always qualified (see the correlation note in `lookupSkusFromHub`). */
function qualified(table: PgTable, column: AnyColumn) {
  return sql.raw(`"${getTableName(table)}"."${column.name}"`);
}

function isUndefinedColumn42703(error: unknown): boolean {
  let cur: unknown = error;
  for (let depth = 0; depth < 4 && cur && typeof cur === "object"; depth += 1) {
    if ((cur as { code?: unknown }).code === "42703") return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

export async function lookupSkusFromHub(skus: string[]): Promise<Map<string, SkuRecord>> {
  const out = new Map<string, SkuRecord>();
  if (skus.length === 0) return out;
  const db = getDb();

  let rows: Array<{
    sku: string;
    itemType: string;
    isActive: boolean;
    syncToWoo: boolean;
    katanaVariantId: number | null;
    katanaMatchedSku: string | null;
    katanaMatchedName: string | null;
    attributes: Record<string, unknown>;
    hasCatalogRow: boolean;
    hasActiveListing: boolean;
  }> = [];

  let hasExplicitMatchCols = true;
  try {
    rows = await db
      .select({
        sku: sku_mappings.global_sku,
        itemType: sku_mappings.item_type,
        isActive: sku_mappings.is_active,
        syncToWoo: sku_mappings.sync_to_woo,
        katanaVariantId: sku_mappings.katana_variant_id,
        katanaMatchedSku: sku_mappings.katana_matched_sku,
        katanaMatchedName: sku_mappings.katana_matched_name,
        attributes: sku_mappings.attributes,
        // Columns are qualified explicitly: in a single-table select Drizzle renders interpolated
        // columns UNQUALIFIED, which would turn the correlation into `global_sku = global_sku` on
        // the inner table (always true). Proven against real Postgres in woo-sku-resolver-pglite.
        hasCatalogRow: sql<boolean>`exists (select 1 from ${finished_goods_catalog} where ${qualified(finished_goods_catalog, finished_goods_catalog.global_sku)} = ${qualified(sku_mappings, sku_mappings.global_sku)})`,
        hasActiveListing: sql<boolean>`exists (select 1 from ${ecommerce_listings} where ${qualified(ecommerce_listings, ecommerce_listings.global_sku)} = ${qualified(sku_mappings, sku_mappings.global_sku)} and ${qualified(ecommerce_listings, ecommerce_listings.archived_at)} is null)`,
      })
      .from(sku_mappings)
      .where(inArray(sku_mappings.global_sku, skus));
  } catch (error: unknown) {
    if (!isUndefinedColumn42703(error)) throw error;
    hasExplicitMatchCols = false;
    const baseRows = await db
      .select({
        sku: sku_mappings.global_sku,
        itemType: sku_mappings.item_type,
        isActive: sku_mappings.is_active,
        syncToWoo: sku_mappings.sync_to_woo,
        katanaVariantId: sku_mappings.katana_variant_id,
        attributes: sku_mappings.attributes,
        hasCatalogRow: sql<boolean>`exists (select 1 from ${finished_goods_catalog} where ${qualified(finished_goods_catalog, finished_goods_catalog.global_sku)} = ${qualified(sku_mappings, sku_mappings.global_sku)})`,
        hasActiveListing: sql<boolean>`exists (select 1 from ${ecommerce_listings} where ${qualified(ecommerce_listings, ecommerce_listings.global_sku)} = ${qualified(sku_mappings, sku_mappings.global_sku)} and ${qualified(ecommerce_listings, ecommerce_listings.archived_at)} is null)`,
      })
      .from(sku_mappings)
      .where(inArray(sku_mappings.global_sku, skus));
    rows = baseRows.map((r) => ({ ...r, katanaMatchedSku: null, katanaMatchedName: null }));
  }

  // Fallback: probe katana_matched_sku for any requested SKU not directly matched by global_sku
  if (hasExplicitMatchCols) {
    const foundUpper = new Set(rows.map((r) => r.sku.toUpperCase()));
    const missing = skus.filter((s) => !foundUpper.has(s.toUpperCase()));
    if (missing.length > 0) {
      const matchedRows = await db
        .select({
          sku: sku_mappings.global_sku,
          itemType: sku_mappings.item_type,
          isActive: sku_mappings.is_active,
          syncToWoo: sku_mappings.sync_to_woo,
          katanaVariantId: sku_mappings.katana_variant_id,
          katanaMatchedSku: sku_mappings.katana_matched_sku,
          katanaMatchedName: sku_mappings.katana_matched_name,
          attributes: sku_mappings.attributes,
          hasCatalogRow: sql<boolean>`exists (select 1 from ${finished_goods_catalog} where ${qualified(finished_goods_catalog, finished_goods_catalog.global_sku)} = ${qualified(sku_mappings, sku_mappings.global_sku)})`,
          hasActiveListing: sql<boolean>`exists (select 1 from ${ecommerce_listings} where ${qualified(ecommerce_listings, ecommerce_listings.global_sku)} = ${qualified(sku_mappings, sku_mappings.global_sku)} and ${qualified(ecommerce_listings, ecommerce_listings.archived_at)} is null)`,
        })
        .from(sku_mappings)
        .where(inArray(sku_mappings.katana_matched_sku, missing));
      for (const mr of matchedRows) {
        if (mr.katanaMatchedSku) {
          out.set(mr.katanaMatchedSku.toUpperCase(), {
            sku: mr.sku,
            itemType: mr.itemType,
            isActive: mr.isActive,
            syncToWoo: mr.syncToWoo,
            katanaVariantId: mr.katanaVariantId ?? null,
            katanaMatchedSku: mr.katanaMatchedSku ?? null,
            katanaMatchedName: mr.katanaMatchedName ?? null,
            attributes: (mr.attributes ?? {}) as Record<string, unknown>,
            hasCatalogRow: Boolean(mr.hasCatalogRow),
            hasActiveListing: Boolean(mr.hasActiveListing),
          });
        }
      }
    }
  }

  // Collect DKT-* SKUs that need variant enrichment
  const dktNeedingVariant: string[] = [];

  for (const row of rows) {
    const record: SkuRecord = {
      sku: row.sku,
      itemType: row.itemType,
      isActive: row.isActive,
      syncToWoo: row.syncToWoo,
      katanaVariantId: row.katanaVariantId ?? null,
      katanaMatchedSku: row.katanaMatchedSku ?? null,
      katanaMatchedName: row.katanaMatchedName ?? null,
      attributes: (row.attributes ?? {}) as Record<string, unknown>,
      hasCatalogRow: Boolean(row.hasCatalogRow),
      hasActiveListing: Boolean(row.hasActiveListing),
    };
    out.set(row.sku.toUpperCase(), record);
    // Track DKT-* raw_materials with null variant for post-enrichment
    if (
      record.katanaVariantId === null &&
      record.itemType === "raw_material" &&
      row.sku.toUpperCase().startsWith("DKT-")
    ) {
      dktNeedingVariant.push(row.sku.toUpperCase());
    }
  }

  // Post-enrich DKT-* records from preferred slab via finishSkuLookupKeys
  for (const dktSku of dktNeedingVariant) {
    const variantId = await resolveFinishKatanaVariantId(dktSku);
    if (variantId !== null) {
      const rec = out.get(dktSku);
      if (rec) rec.katanaVariantId = variantId;
    }
  }

  // Merge ecommerce_storefront_addons so add-ons always resolve cleanly with Katana match IDs.
  try {
    const addonRows = await db
      .select({
        addonSku: ecommerce_storefront_addons.addon_sku,
        displayName: ecommerce_storefront_addons.display_name,
        isActive: ecommerce_storefront_addons.is_active,
        katanaVariantId: ecommerce_storefront_addons.katana_variant_id,
        katanaMatchedSku: ecommerce_storefront_addons.katana_matched_sku,
        katanaMatchedName: ecommerce_storefront_addons.katana_matched_name,
      })
      .from(ecommerce_storefront_addons)
      .where(inArray(ecommerce_storefront_addons.addon_sku, skus));

    for (const a of addonRows) {
      const key = a.addonSku.trim().toUpperCase();
      const existing = out.get(key);
      if (existing) {
        existing.isStorefrontAddon = true;
        if (existing.katanaVariantId == null && a.katanaVariantId != null) {
          existing.katanaVariantId = Number(a.katanaVariantId);
        }
        if (!existing.katanaMatchedSku && a.katanaMatchedSku) {
          existing.katanaMatchedSku = a.katanaMatchedSku;
        }
        if (!existing.katanaMatchedName && a.katanaMatchedName) {
          existing.katanaMatchedName = a.katanaMatchedName;
        }
      } else {
        out.set(key, {
          sku: key,
          itemType: key === "ADD-QDR-COR" ? "service" : "finished_good",
          isActive: a.isActive,
          syncToWoo: false,
          katanaVariantId: a.katanaVariantId != null ? Number(a.katanaVariantId) : null,
          katanaMatchedSku: a.katanaMatchedSku ?? null,
          katanaMatchedName: a.katanaMatchedName ?? a.displayName,
          attributes: { web_sellable: true, storefront_addon: true },
          hasCatalogRow: false,
          hasActiveListing: false,
          isStorefrontAddon: true,
        });
      }
    }
  } catch (error: unknown) {
    // Minimal PGlite test schemas may not include ecommerce_storefront_addons (42P01).
    const code =
      (error as { code?: unknown; cause?: { code?: unknown } })?.code ??
      (error as { cause?: { code?: unknown } })?.cause?.code;
    if (code !== "42P01" && !isUndefinedColumn42703(error)) {
      throw error;
    }
  }

  return out;
}

export async function recipeSkusFromHub(finishedGoodSku: string): Promise<string[]> {
  const rows = await explodeBomTree(finishedGoodSku);
  return rows.map((row) => row.child_sku);
}

export async function resolveAliasesFromHub(skus: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (skus.length === 0) return out;
  const db = getDb();
  const rows = await db
    .select({
      alias: sku_aliases.alias_sku,
      canonical: sku_aliases.canonical_sku,
    })
    .from(sku_aliases)
    .where(inArray(sku_aliases.alias_sku, skus));
  for (const row of rows) {
    out.set(row.alias.toUpperCase(), row.canonical.toUpperCase());
  }
  // Roster-aware fallback: for any unresolved SKU, try the ecommerce finish roster
  // so STN-DKT-AUR1.2 → DKT-AURA even before the alias row is seeded.
  for (const sku of skus) {
    const upper = sku.trim().toUpperCase();
    if (out.has(upper)) continue;
    const resolved = resolveEcommerceFinishSku(upper);
    if (resolved && resolved !== upper) {
      out.set(upper, resolved);
    }
  }

  // Measurement-aware FIN-* / Yardi alias fallback against Hub roster.
  // Maps external/woo SKUs onto canonical Hub FIN-* without minting duplicates.
  const unresolved = skus
    .map((s) => s.trim().toUpperCase())
    .filter((s) => s && !out.has(s));
  if (unresolved.length > 0) {
    try {
      const roster = await loadHubSkuRoster();
      for (const external of unresolved) {
        const hit = resolveInboundProductToHubSku(
          { externalSku: external, title: external },
          roster,
        );
        if (
          !hit.quarantine &&
          hit.hubSku &&
          hit.hubSku !== external &&
          (hit.result.action === "alias" || hit.result.action === "reuse")
        ) {
          out.set(external, hit.hubSku);
        }
      }
    } catch {
      // Alias enrichment is best-effort; hubResolveDeps still works without it.
    }
  }
  return out;
}

/**
 * Resolve a Katana variant ID for a finish SKU by probing sku_mappings and
 * katana_showroom_snapshot via the full set of finishSkuLookupKeys. Prefers
 * 1.2cm slab thickness unless `preferThickness` says otherwise or the input
 * SKU explicitly contains "2.0".
 */
export async function resolveFinishKatanaVariantId(
  sku: string,
  opts?: { preferThickness?: "1.2" | "2.0" },
): Promise<number | null> {
  const upper = sku.trim().toUpperCase();
  const keys = finishSkuLookupKeys(upper);
  if (keys.length === 0) return null;

  const prefer20 = opts?.preferThickness === "2.0" || upper.includes("2.0");
  const db = getDb();

  // 0. Priority-0 explicit match directly on sku_mappings for the requested SKU
  try {
    const [direct] = await db
      .select({
        variantId: sku_mappings.katana_variant_id,
        matchedSku: sku_mappings.katana_matched_sku,
        locked: sku_mappings.katana_match_locked,
      })
      .from(sku_mappings)
      .where(eq(sku_mappings.global_sku, upper))
      .limit(1);
    if (direct?.variantId != null && (direct.locked || direct.matchedSku)) {
      return direct.variantId;
    }
    if (direct?.matchedSku) {
      const [snapDirect] = await db
        .select({ variantId: katana_showroom_snapshot.variant_id })
        .from(katana_showroom_snapshot)
        .where(eq(katana_showroom_snapshot.sku, direct.matchedSku))
        .limit(1);
      if (snapDirect?.variantId != null) return snapDirect.variantId;
    }
  } catch (error: unknown) {
    if (!isUndefinedColumn42703(error)) throw error;
  }

  // 1. sku_mappings lookup
  const mappingRows = await db
    .select({ sku: sku_mappings.global_sku, variantId: sku_mappings.katana_variant_id })
    .from(sku_mappings)
    .where(inArray(sku_mappings.global_sku, keys));

  const mappingHits = mappingRows.filter((r) => r.variantId != null);
  if (mappingHits.length > 0) {
    const preferred = pickByThickness(mappingHits, prefer20);
    if (preferred) return preferred.variantId;
    return mappingHits[0]!.variantId;
  }

  // 2. katana_showroom_snapshot fallback
  const snapRows = await db
    .select({ sku: katana_showroom_snapshot.sku, variantId: katana_showroom_snapshot.variant_id })
    .from(katana_showroom_snapshot)
    .where(inArray(katana_showroom_snapshot.sku, keys));

  const snapHits = snapRows.filter((r) => r.variantId != null);
  if (snapHits.length > 0) {
    const preferred = pickByThickness(snapHits, prefer20);
    if (preferred) return preferred.variantId;
    return snapHits[0]!.variantId;
  }

  return null;
}

/** Pick a row matching the preferred thickness suffix. */
function pickByThickness<T extends { sku: string; variantId: number | null }>(
  rows: T[],
  prefer20: boolean,
): T | null {
  const suffix = prefer20 ? "2.0" : "1.2";
  return rows.find((r) => r.sku.endsWith(suffix)) ?? null;
}

export async function isThirdPartyFromHub(sku: string): Promise<boolean> {
  const db = getDb();
  const [row] = await db
    .select({ sku: third_party_sources.global_sku })
    .from(third_party_sources)
    .where(eq(third_party_sources.global_sku, sku))
    .limit(1);
  return Boolean(row);
}

export function hubResolveDeps(): WooResolveDeps {
  return {
    lookupSkus: lookupSkusFromHub,
    recipeSkus: recipeSkusFromHub,
    resolveAliases: resolveAliasesFromHub,
    isThirdParty: isThirdPartyFromHub,
    resolveFinishVariantId: resolveFinishKatanaVariantId,
  };
}
