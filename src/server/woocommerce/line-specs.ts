/**
 * Phase B1 / pipe-hardening: extract the manufacturing spec of every line item
 * (base SKU, quantity, finishes, ACF add-ons).
 *
 * Pure: no I/O. The result is the input to `resolveWooOrder` (DB authority) and to the Katana
 * leg. Anything ambiguous is an issue, never a guess.
 */
import {
  canonicalizeFinishSkuForDedupe,
  classifyFinishKey,
  FINISH_SLOTS,
  isBareCanvasFabricValue,
  isUnmappedWapfMaterialKey,
  isWapfFinishTierLabel,
  metaKeyFromEntry,
  metaValueFromEntry,
  normalizeFinishKey,
  normalizeSku,
  resolveFinishValueToSku,
  stripApfPriceSuffix,
  WAPF_DISPLAY_FABRIC_SWATCH_KEYS,
  type FinishSlot,
} from "./finish-keys";
import type { SkuIngressIssue, WooOrderWebhook } from "./ingress.schema";

/** PrimeView ACF add-on meta keys. Truthy / `"1"` / SKU-valued → structured addons[]; `"0"` / empty ignored. */
export const ACF_ADDON_KEYS: ReadonlySet<string> = new Set([
  "arms",
  "arms_8_thick_textile-wrapped",
  "casters",
  "dekton_sidearm",
  "ironwood",
  "ironwood_arms",
  "fly_tables",
  "fly_table",
  "fly_table_13_x_30",
  "fly_table_12_x_36_welded_on_back",
  "fly_table_12_x_48_welded_on_back",
  "fly_table_15_x_30",
  "umbrella_holder",
  "umbrella_cover",
  "coated_led_weight",
  "pillow_for_loungers_w_pocket",
  "base_w_wheels",
  "base_price",
  "wheels",
  "custom_welded_fly_table",
]);

/**
 * Canonical Hub SKUs for ACF checkboxes that send `"1"` / `"yes"` / `"true"` instead of an
 * explicit FIN-* SKU. Explicit SKU values still win. Keys without a default stay `sku: null`
 * and quarantine unless the operator later provisions a mapping.
 *
 * `custom_welded_fly_table` is intentionally absent — truthy values quarantine with
 * `custom_quote_addon_requires_sales` (Contact Sales for Pricing).
 */
export const ACF_ADDON_DEFAULT_SKUS: Readonly<Record<string, string>> = {
  ironwood: "FIN-ESY-MIS-ADDIRONWOOD",
  ironwood_arms: "FIN-ESY-MIS-ADDIRONWOOD",
  umbrella_cover: "FIN-ESY-MIS-WEATHERPROOFCO",
  casters: "FIN-ESY-CHS",
  fly_tables: "FIN-OCN-TAB-34X12",
  fly_table: "FIN-OCN-TAB-34X12",
  fly_table_13_x_30: "FIN-OCN-TAB-13X30",
  fly_table_12_x_36_welded_on_back: "FIN-ESY-MIS-FLYTBL-12X36-WLD",
  fly_table_12_x_48_welded_on_back: "FIN-ESY-MIS-FLYTBL-12X48-WLD",
  fly_table_15_x_30: "FIN-ESY-MIS-FLYTBL-15X30",
  arms: "FIN-ESY-MIS-ARMS",
  "arms_8_thick_textile-wrapped": "FIN-ESY-MIS-ARMS-8TEXTILE",
  dekton_sidearm: "FIN-ESY-MIS-DKT-SIDEARM",
  umbrella_holder: "FIN-ESY-MIS-UMBHOLDER",
  coated_led_weight: "FIN-TJM-MIS-ONECOATED",
  pillow_for_loungers_w_pocket: "FIN-TJM-MIS-PILLOWLOUNGERS",
  base_w_wheels: "FIN-ESY-MIS-ZENBASE",
  base_price: "FIN-ESY-MIS-ZENBASE",
  wheels: "FIN-ESY-CHS",
};

/** Stable quarantine token for custom-quote welded fly tables. */
export const CUSTOM_QUOTE_ADDON_REASON = "custom_quote_addon_requires_sales";

export type WooLineAddon = {
  key: string;
  /** Raw meta value after trim (e.g. `"1"`, `"true"`, or an add-on SKU). */
  rawValue: string;
  /**
   * Hub add-on SKU when the meta is an explicit FIN-* value, or when a truthy checkbox maps
   * through `ACF_ADDON_DEFAULT_SKUS`. `null` only when truthy with no default (quarantine).
   */
  sku: string | null;
  quantity?: number;
  label?: string | null;
  unitPriceDelta?: number | null;
  katanaVariantId?: number | null;
  fromStorefrontAddonsJson?: boolean;
};

export type WooLineSpec = {
  /** Position in `line_items`. */
  index: number;
  /** Woo line-item id when present, else `null` (the Katana mapper falls back to the index). */
  wooLineItemId: number | null;
  /** Upper-cased, trimmed base (finished good) SKU. */
  sku: string;
  quantity: number;
  /** Upper-cased finish SKUs by slot. Absent slot = customer did not choose it. */
  finishes: Partial<Record<FinishSlot, string>>;
  /** Structured ACF add-ons (empty when none). */
  addons: WooLineAddon[];
  /**
   * When this spec is an expanded mapped ACF add-on SO row, the add-on key
   * (makes `wooLineKey` unique vs the parent line).
   */
  addonKey?: string | null;
};

export type ExtractedLineSpecs = {
  specs: WooLineSpec[];
  issues: SkuIngressIssue[];
};

function scalarValue(value: unknown): string | null {
  if (typeof value === "string") {
    const stripped = stripApfPriceSuffix(value.trim());
    return stripped || null;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "1" : "0";
  return null;
}

/** Hub-shaped SKU: at least one hyphenated segment (FIN-…, ADD-…, etc.). */
export function looksLikeAddonSku(value: string): boolean {
  return /^[A-Z0-9]+(?:-[A-Z0-9]+)+$/i.test(stripApfPriceSuffix(value.trim()));
}

function isTruthyAddonFlag(value: string, addonKey?: string): boolean {
  const v = stripApfPriceSuffix(value.trim()).toLowerCase();
  if (v === "1" || v === "true" || v === "yes" || v === "on") return true;
  // Human APF checkbox labels after price-suffix strip, e.g. "Dekton Sidearm (+$300.00)".
  if (addonKey) {
    const label = addonKey.replace(/_/g, " ").toLowerCase();
    if (v === label || v.replace(/-/g, " ") === label) return true;
  }
  return false;
}

function isFalsyAddonFlag(value: string): boolean {
  const v = stripApfPriceSuffix(value.trim()).toLowerCase();
  return v === "" || v === "0" || v === "false" || v === "no" || v === "off";
}

function normalizeAddonKey(raw: string): string {
  let key = stripApfPriceSuffix(raw.trim()).toLowerCase().replace(/\s+/g, "_");
  let prev = "";
  while (key !== prev) {
    prev = key;
    key = key.replace(/^attribute_/, "").replace(/^pa_/, "").replace(/^_/, "");
  }
  return key;
}

/** Stable key used on the Katana SO row attributes to map a row back to its Woo line. */
export function wooLineKey(
  spec: Pick<WooLineSpec, "index" | "wooLineItemId" | "addonKey">,
): string {
  const base = spec.wooLineItemId !== null ? String(spec.wooLineItemId) : `idx${spec.index}`;
  return spec.addonKey ? `${base}:addon:${spec.addonKey}` : base;
}

/**
 * Prefer Hub-native `_ccpatio_addons_selected_json` over legacy ACF checkboxes when both
 * channels appear on the same Woo line (prevents double Katana SO expansion for Ironwood etc.).
 */
export function dedupeLineAddonsPreferringStorefront(
  addons: WooLineAddon[],
  opts?: { storefrontJsonPresent?: boolean },
): WooLineAddon[] {
  const storefrontPresent =
    opts?.storefrontJsonPresent === true ||
    addons.some((a) => a.fromStorefrontAddonsJson === true);
  if (storefrontPresent) {
    // Hub stamped the native channel — drop every ACF/legacy companion on this line.
    return addons.filter((a) => a.fromStorefrontAddonsJson === true);
  }
  // No Hub JSON: still collapse duplicate SKUs that arrived twice via ACF aliases.
  const seenSku = new Set<string>();
  const out: WooLineAddon[] = [];
  for (const addon of addons) {
    const sku = (addon.sku ?? "").trim().toUpperCase();
    if (sku) {
      if (seenSku.has(sku)) continue;
      seenSku.add(sku);
    }
    out.push(addon);
  }
  return out;
}

/** Hub plugin v1.8.6 machine-canonical add-on meta (Look-Ahead 2). */
export const SELECTED_ADDONS_V2_META_KEY = "_ccpatio_selected_addons_v2";
export const PROTECTIVE_COVER_ADDON_SKU = "ADD-PRO-COV";
export const PROTECTIVE_COVER_CHOICES = ["Gray", "Tan"] as const;
export type ProtectiveCoverChoice = (typeof PROTECTIVE_COVER_CHOICES)[number];

export type SelectedAddonChoice = {
  lineIndex: number;
  wooLineItemId: number | null;
  sku: string;
  qboSku: string | null;
  choice: string;
  quantity: number;
};

function normalizeCoverChoice(raw: string): ProtectiveCoverChoice | null {
  const v = raw.trim().toLowerCase();
  if (v === "gray" || v === "grey") return "Gray";
  if (v === "tan") return "Tan";
  return null;
}

function parseSelectedAddonsV2(value: unknown): unknown[] | null {
  let parsed: unknown = value;
  if (typeof parsed === "string") {
    if (!parsed.trim()) return [];
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch {
      return null;
    }
  }
  return Array.isArray(parsed) ? parsed : null;
}

/**
 * Look-Ahead 2: `[Gray | Tan]` (and any other `choice`) selections from
 * `_ccpatio_selected_addons_v2`, per Woo line. Invalid cover colours are issues (quarantine).
 */
export function extractSelectedAddonChoices(order: WooOrderWebhook): {
  choices: SelectedAddonChoice[];
  issues: SkuIngressIssue[];
} {
  const choices: SelectedAddonChoice[] = [];
  const issues: SkuIngressIssue[] = [];
  order.line_items.forEach((item, index) => {
    item.meta_data.forEach((entry, metaIndex) => {
      if (String(entry.key ?? "").trim() !== SELECTED_ADDONS_V2_META_KEY) return;
      const path = `line_items.${index}.meta_data.${metaIndex}.value`;
      const list = parseSelectedAddonsV2(entry.value);
      if (list === null) {
        issues.push({ path, message: `${SELECTED_ADDONS_V2_META_KEY} is not a JSON array.` });
        return;
      }
      for (const raw of list) {
        if (!raw || typeof raw !== "object") continue;
        const rec = raw as Record<string, unknown>;
        const sku = typeof rec.sku === "string" ? normalizeSku(rec.sku) : "";
        const rawChoice = typeof rec.choice === "string" ? rec.choice.trim() : "";
        if (!sku || !rawChoice) continue;
        let choice = rawChoice;
        if (sku === PROTECTIVE_COVER_ADDON_SKU) {
          const cover = normalizeCoverChoice(rawChoice);
          if (!cover) {
            issues.push({
              path,
              message: `${PROTECTIVE_COVER_ADDON_SKU} cover colour "${rawChoice}" is not one of ${PROTECTIVE_COVER_CHOICES.join(" | ")}.`,
            });
            continue;
          }
          choice = cover;
        }
        choices.push({
          lineIndex: index,
          wooLineItemId: typeof item.id === "number" ? item.id : null,
          sku,
          qboSku: typeof rec.qbo_sku === "string" && rec.qbo_sku.trim() ? rec.qbo_sku.trim().toUpperCase() : null,
          choice,
          quantity: Math.max(1, Math.floor(Number(rec.qty ?? 1) || 1)),
        });
      }
    });
  });
  return { choices, issues };
}

const DEFERRED_SLOT_WORDS: ReadonlyArray<[RegExp, FinishSlot]> = [
  [/powder/, "powder_coat"],
  [/dekton|tabletop/, "dekton"],
  [/fabric|cushion|upholster|sunbrella|ultraleather/, "fabric"],
];

function slotForUnmappedKey(normalizedKey: string): FinishSlot {
  for (const [re, slot] of DEFERRED_SLOT_WORDS) if (re.test(normalizedKey)) return slot;
  return "fabric";
}

export function extractWooLineSpecs(order: WooOrderWebhook): ExtractedLineSpecs {
  const issues: SkuIngressIssue[] = [];
  const specs: WooLineSpec[] = [];

  // Finish keys belong on line items. At order level they are ambiguous (which line?).
  order.meta_data.forEach((entry, metaIndex) => {
    const key = metaKeyFromEntry(entry);
    const keyClass = classifyFinishKey(key);
    if (keyClass.kind === "ignored") return;
    issues.push({
      path: `meta_data.${metaIndex}.key`,
      message: `Finish key "${key}" is not allowed at order level. Send finishes on the line item.`,
    });
  });

  order.line_items.forEach((item, index) => {
    const finishes: Partial<Record<FinishSlot, string>> = {};
    const addons: WooLineAddon[] = [];
    let storefrontJsonPresent = false;
    /** Resolved only if no accepted key fills the slot (canonical `_ccpatio_*_sku` wins). */
    const deferred: Array<{ slot: FinishSlot; issue: SkuIngressIssue }> = [];

    item.meta_data.forEach((entry, metaIndex) => {
      const keyPath = `line_items.${index}.meta_data.${metaIndex}`;
      const resolvedKey = metaKeyFromEntry(entry);
      const addonKey = normalizeAddonKey(resolvedKey);

      if (
        resolvedKey.trim().toLowerCase() === "_ccpatio_addons_selected_json" ||
        addonKey === "ccpatio_addons_selected_json"
      ) {
        storefrontJsonPresent = true;
        let parsedList: unknown = entry.value;
        if (typeof parsedList === "string" && parsedList.trim()) {
          try {
            parsedList = JSON.parse(parsedList) as unknown;
          } catch {
            parsedList = null;
          }
        }
        if (Array.isArray(parsedList)) {
          for (const rawAddon of parsedList) {
            if (!rawAddon || typeof rawAddon !== "object") continue;
            const rec = rawAddon as Record<string, unknown>;
            const rawSku = typeof rec.addonSku === "string" ? rec.addonSku.trim() : "";
            if (!rawSku) continue;
            const normalized = normalizeSku(rawSku);
            const qty = Math.max(1, Math.floor(Number(rec.qty ?? rec.quantity ?? 1) || 1));
            const label = typeof rec.label === "string" ? rec.label.trim() || null : null;
            const unitPriceDelta =
              rec.unitPriceDelta != null && Number.isFinite(Number(rec.unitPriceDelta))
                ? Number(rec.unitPriceDelta)
                : null;
            const katanaVariantId =
              rec.katanaVariantId != null && Number.isFinite(Number(rec.katanaVariantId))
                ? Number(rec.katanaVariantId)
                : null;
            addons.push({
              key: normalized.toLowerCase(),
              rawValue: label ?? normalized,
              sku: normalized,
              quantity: qty,
              label,
              unitPriceDelta,
              katanaVariantId,
              fromStorefrontAddonsJson: true,
            });
          }
        }
        return;
      }

      if (ACF_ADDON_KEYS.has(addonKey)) {
        const raw =
          metaValueFromEntry(entry) || scalarValue(entry.value);
        if (raw === null || raw === "" || isFalsyAddonFlag(raw)) return;

        // Custom welded fly table is always a sales quote — never a silent SO line.
        if (addonKey === "custom_welded_fly_table") {
          if (isTruthyAddonFlag(raw, addonKey) || looksLikeAddonSku(raw)) {
            issues.push({
              path: `${keyPath}.value`,
              message: `Add-on "custom_welded_fly_table" requires Contact Sales for Pricing (${CUSTOM_QUOTE_ADDON_REASON}).`,
            });
          } else {
            issues.push({
              path: `${keyPath}.value`,
              message: `Add-on "${addonKey}" has an unusable value "${raw}". Send "1"/"0" or Contact Sales.`,
            });
          }
          return;
        }

        if (looksLikeAddonSku(raw)) {
          addons.push({ key: addonKey, rawValue: raw, sku: normalizeSku(raw) });
          return;
        }
        if (isTruthyAddonFlag(raw, addonKey)) {
          const defaultSku = ACF_ADDON_DEFAULT_SKUS[addonKey];
          addons.push({
            key: addonKey,
            rawValue: raw,
            sku: defaultSku ? normalizeSku(defaultSku) : null,
          });
          return;
        }
        issues.push({
          path: `${keyPath}.value`,
          message: `Add-on "${addonKey}" has an unusable value "${raw}". Send "1"/"0" or an add-on SKU.`,
        });
        return;
      }

      // Prioritize canonical Hub APF guard meta stamped by ccpatio-hub-shipping.
      const normalizedMetaKey = normalizeFinishKey(resolvedKey);
      let keyClass = classifyFinishKey(resolvedKey);
      const rawEarly = metaValueFromEntry(entry) || scalarValue(entry.value);
      // Benign WAPF conditional tier-selector radio labels on custom sofa products
      // (e.g. Bravada Armless Sofa #27660: `Fabric: "Premium Sunbrella®"`,
      // `Pillow: "Premium Sunbrella®"`) select the UI swatch tier rather than a SKU.
      // Ignore them so paid custom sofa orders are never falsely quarantined while
      // genuine retired material values (e.g. `pillow: "FAB-CAN-WHI"`) stay blocked.
      if (
        rawEarly &&
        (normalizedMetaKey === "pillow" ||
          normalizedMetaKey === "fabric" ||
          normalizedMetaKey === "cushion") &&
        isWapfFinishTierLabel(rawEarly)
      ) {
        return;
      }
      // Phase A4: Hub interactive fabric color meta → fabric slot (alongside _ccpatio_cushion_sku).
      if (
        (normalizedMetaKey === "ccpatio_fabric_sku" ||
          normalizedMetaKey === "fabric_color" ||
          addonKey === "ccpatio_fabric_sku") &&
        rawEarly
      ) {
        keyClass = { kind: "slot", slot: "fabric" };
      }
      if (normalizedMetaKey === "ccpatio_frame_sku" && rawEarly) {
        const preview = resolveFinishValueToSku(String(rawEarly), undefined);
        if (/^MET-/i.test(preview)) {
          keyClass = { kind: "slot", slot: "frame" };
        } else if (/^PWD-/i.test(preview) || preview) {
          keyClass = { kind: "slot", slot: "powder_coat" };
        }
      }

      if (keyClass.kind === "ignored") {
        if (
          rawEarly &&
          !isFalsyAddonFlag(rawEarly) &&
          !isWapfFinishTierLabel(rawEarly) &&
          isUnmappedWapfMaterialKey(resolvedKey)
        ) {
          deferred.push({
            slot: slotForUnmappedKey(normalizedMetaKey),
            issue: {
              path: `${keyPath}.key`,
              message: `Unmapped required WAPF field "${resolvedKey}" = "${rawEarly}" selects a material the hub cannot map. Quarantined for review (never silently dropped).`,
            },
          });
        }
        return;
      }

      if (keyClass.kind === "rejected") {
        issues.push({
          path: `${keyPath}.key`,
          message: `Finish key "${resolvedKey}" is not accepted. The only accepted finish keys are ${FINISH_SLOTS.join(", ")} (aliases: fabric_sku→fabric, frame_material→frame). Use: ${keyClass.use}.`,
        });
        return;
      }

      const raw = rawEarly;
      if (!raw) {
        issues.push({
          path: `${keyPath}.value`,
          message: `Finish "${keyClass.slot}" is empty. A finish value must be a hub SKU.`,
        });
        return;
      }

      if (keyClass.slot === "fabric" && isBareCanvasFabricValue(raw)) {
        deferred.push({
          slot: "fabric",
          issue: {
            path: `${keyPath}.value`,
            message: `Fabric "${raw}" is ambiguous (bare "canvas" names the whole Canvas family). Quarantined; a specific colour SKU is required.`,
          },
        });
        return;
      }

      // Accept bare Hub SKUs, embedded `(FAB-*)` / `- PWD-*`, or Phase 1 display names.
      const sku = resolveFinishValueToSku(raw, keyClass.slot);
      if (!sku) {
        issues.push({
          path: `${keyPath}.value`,
          message: `Finish "${keyClass.slot}" is empty. A finish value must be a hub SKU.`,
        });
        return;
      }
      const existing = finishes[keyClass.slot];
      if (existing !== undefined && existing !== sku) {
        const canonicalExisting = canonicalizeFinishSkuForDedupe(existing);
        const canonicalIncoming = canonicalizeFinishSkuForDedupe(sku);
        if (canonicalExisting === canonicalIncoming) {
          finishes[keyClass.slot] = canonicalExisting;
          return;
        }
        // Products with duplicate WAPF swatch labels (e.g. primary cushion + throw
        // pillow both labeled `Premium Sunbrella® Fabrics`) already resolved a primary
        // canonical fabric SKU — keep the primary cushion fabric rather than quarantining.
        if (
          keyClass.slot === "fabric" &&
          WAPF_DISPLAY_FABRIC_SWATCH_KEYS.has(normalizedMetaKey)
        ) {
          return;
        }
        issues.push({
          path: `${keyPath}.value`,
          message: `Finish "${keyClass.slot}" is given twice with different values (${existing} and ${sku}).`,
        });
        return;
      }
      finishes[keyClass.slot] = sku;
    });

    for (const { slot, issue } of deferred) {
      if (finishes[slot] === undefined) issues.push(issue);
    }

    specs.push({
      index,
      wooLineItemId: typeof item.id === "number" ? item.id : null,
      sku: normalizeSku(item.sku),
      quantity: item.quantity,
      finishes,
      addons: dedupeLineAddonsPreferringStorefront(addons, { storefrontJsonPresent }),
    });
  });

  issues.push(...extractSelectedAddonChoices(order).issues);
  return { specs, issues };
}
