/**
 * PR #20 — surgical `_wapf_fieldgroup` sanitizer for Hub → Woo sync.
 * Preserves 3D-bound finish swatches; strips coastal copy; prunes duplicate
 * WAPF add-on checkboxes when Hub owns `_ccpatio_addons_json`; injects
 * Headrest Fabric swatches on chaise families (Pillow clone pattern).
 */

export type WapfChoice = {
  slug?: string;
  label?: string;
  selected?: boolean;
  disabled?: boolean;
  options?: unknown[];
  pricing_type?: string;
  pricing_amount?: number;
  attachment?: number;
  [k: string]: unknown;
};

export type WapfField = {
  id?: string;
  label?: string;
  type?: string;
  description?: string | null;
  class?: string | null;
  required?: boolean;
  conditionals?: unknown[];
  options?: { choices?: WapfChoice[]; [k: string]: unknown };
  pricing?: { type?: string; amount?: number; enabled?: boolean };
  [k: string]: unknown;
};

export type WapfFieldGroup = {
  id?: string;
  fields?: WapfField[];
  [k: string]: unknown;
};

const COASTAL_RE =
  /15\s*miles\s+of\s+the\s+Coast|Aluminum\s+frame\s+recommended/i;

const ADDON_LABEL_RE = /^add-?ons?$/i;
const ADDON_ITEM_RE =
  /\b(fly\s+table|ironwood|arms|casters|dekton\s+sidearm)(\s+quantity)?\b/i;

const FINISH_KEEP_RE =
  /powder[- ]?coated\s+frames?|fabric|cushion|pillow|sunbrella|ultraleather|headrest\s+fabric|available\s+finishes/i;

const HEADREST_RADIO_ID = "hrf_radio";
const HEADREST_SUN_ID = "hrf_sun";
const HEADREST_ULTRA_ID = "hrf_ultra";
const HEADREST_SUN_SLUG = "hrf_sunbrella";
const HEADREST_ULTRA_SLUG = "hrf_ultraleather";

export function stripCoastalFromWapfDescription(
  description: string | null | undefined,
): string {
  const raw = String(description ?? "");
  if (!raw) return "";
  if (!COASTAL_RE.test(raw)) return raw.trim();
  return raw
    .replace(
      /Aluminum\s+frame\s+recommended[^.]*\.?/gi,
      "",
    )
    .replace(/15\s*miles\s+of\s+the\s+Coast[^.]*\.?/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function isFinishOrSwatchWapfField(field: WapfField): boolean {
  const label = String(field.label ?? "");
  const cls = String(field.class ?? "");
  if (/w3d-target-(frame|cushion|pillows?|fabric)/i.test(cls)) return true;
  if (FINISH_KEEP_RE.test(label)) return true;
  if (field.type === "image-swatch") return true;
  return false;
}

export function isLegacyDuplicateAddonWapfField(field: WapfField): boolean {
  const label = String(field.label ?? "").trim();
  if (!label) return false;
  if (isFinishOrSwatchWapfField(field) && !ADDON_ITEM_RE.test(label)) {
    return false;
  }
  if (ADDON_LABEL_RE.test(label)) return true;
  if (ADDON_ITEM_RE.test(label)) return true;
  return false;
}

function cloneDeep<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function findRadioSwatchTriple(
  fields: WapfField[],
  radioLabelRe: RegExp,
  preferredClassRe?: RegExp,
): {
  radio: WapfField | null;
  sun: WapfField | null;
  ultra: WapfField | null;
} {
  let radio: WapfField | null = null;
  let sun: WapfField | null = null;
  let ultra: WapfField | null = null;
  for (const f of fields) {
    const label = String(f.label ?? "").trim();
    if (radioLabelRe.test(label) && f.type === "radio") {
      radio = f;
      break;
    }
  }
  if (!radio) return { radio: null, sun: null, ultra: null };
  const radioId = String(radio.id ?? "");
  for (const f of fields) {
    const label = String(f.label ?? "");
    const cond = JSON.stringify(f.conditionals ?? []);
    const cls = String(f.class ?? "");
    const boundToRadio =
      (radioId.length > 0 && cond.includes(radioId)) ||
      (preferredClassRe ? preferredClassRe.test(cls) : false) ||
      /w3d-target-(pillows?|cushion|fabric)/i.test(cls);
    if (
      /Premium\s+Sunbrella/i.test(label) &&
      f.type === "image-swatch" &&
      boundToRadio
    ) {
      if (!sun || (radioId && cond.includes(radioId))) sun = f;
    }
    if (
      /Premium\s+Ultraleather/i.test(label) &&
      f.type === "image-swatch" &&
      boundToRadio
    ) {
      if (!ultra || (radioId && cond.includes(radioId))) ultra = f;
    }
  }
  return { radio, sun, ultra };
}

/**
 * Prefer Pillow's 3-field radio+swatch pattern; fall back to Cushion / Fabric
 * (e.g. #27703 Single Chaise has Cushion only — no Pillow group).
 */
function findHeadrestTemplateFields(fields: WapfField[]): {
  radio: WapfField | null;
  sun: WapfField | null;
  ultra: WapfField | null;
} {
  const pillow = findRadioSwatchTriple(fields, /^pillow$/i, /w3d-target-pillows/i);
  if (pillow.radio && pillow.sun && pillow.ultra) return pillow;
  const cushion = findRadioSwatchTriple(
    fields,
    /^cushion$/i,
    /w3d-target-cushion/i,
  );
  if (cushion.radio && cushion.sun && cushion.ultra) return cushion;
  return findRadioSwatchTriple(fields, /^fabric$/i, /w3d-target-(cushion|fabric)/i);
}

/** CRITICAL: never copy Cushion Ultraleather +3% surcharge onto Headrest Fabric. */
function zeroHeadrestPricing(field: WapfField): void {
  field.pricing = {
    ...(typeof field.pricing === "object" && field.pricing ? field.pricing : {}),
    enabled: false,
    amount: 0,
  };
  const choices = field.options?.choices;
  if (!Array.isArray(choices)) return;
  field.options = {
    ...(field.options ?? {}),
    choices: choices.map((c) => ({
      ...c,
      pricing_type: "none",
      pricing_amount: 0,
      disabled: false,
    })),
  };
}

function remapSwatchChoiceSlugs(
  choices: WapfChoice[] | undefined,
  prefix: string,
): WapfChoice[] {
  return (choices ?? []).map((c, i) => {
    const base = String(c.slug ?? i).replace(/[^a-z0-9]/gi, "").slice(0, 8) || String(i);
    return {
      ...c,
      slug: `${prefix}_${base}`,
      pricing_type: "none",
      pricing_amount: 0,
    };
  });
}

function hasHeadrestFabricFields(fields: WapfField[]): boolean {
  return fields.some((f) => /^headrest\s+fabric$/i.test(String(f.label ?? "").trim()));
}

/**
 * Clone Pillow (fallback: Cushion / Fabric) 3-field radio+swatch pattern into
 * Headrest Fabric. Idempotent: updates existing Headrest Fabric fields in place.
 * Pricing is always zeroed so Cushion Ultraleather +3% never lands on Headrest.
 */
export function injectHeadrestFabricSwatches(
  group: WapfFieldGroup,
): { group: WapfFieldGroup; injected: boolean; updated: boolean } {
  const fields = Array.isArray(group.fields) ? [...group.fields] : [];
  const template = findHeadrestTemplateFields(fields);
  if (!template.radio || !template.sun || !template.ultra) {
    return { group, injected: false, updated: false };
  }

  const buildHeadrestTriple = (): WapfField[] => {
    const radio = cloneDeep(template.radio!);
    radio.id = HEADREST_RADIO_ID;
    radio.label = "Headrest Fabric";
    radio.class = "w3d-target-pillows";
    radio.description = null;
    radio.conditionals = [];
    const choices = (radio.options?.choices ?? []).map((c, i) => {
      const next = { ...c };
      if (i === 0) {
        next.slug = HEADREST_SUN_SLUG;
        next.label = "Premium Sunbrella®";
      } else if (i === 1) {
        next.slug = HEADREST_ULTRA_SLUG;
        next.label = "Premium Ultraleather®";
      } else {
        next.slug = `hrf_choice_${i}_${String(c.slug ?? i).slice(0, 6)}`;
      }
      next.pricing_type = "none";
      next.pricing_amount = 0;
      return next;
    });
    radio.options = { ...(radio.options ?? {}), choices };
    zeroHeadrestPricing(radio);

    const sun = cloneDeep(template.sun!);
    sun.id = HEADREST_SUN_ID;
    sun.label = "Premium Sunbrella® Fabrics";
    sun.class = "w3d-target-pillows";
    sun.options = {
      ...(sun.options ?? {}),
      choices: remapSwatchChoiceSlugs(sun.options?.choices, "hrf_s"),
    };
    sun.conditionals = [
      {
        rules: [
          {
            condition: "==",
            value: HEADREST_SUN_SLUG,
            field: HEADREST_RADIO_ID,
            generated: false,
          },
        ],
      },
    ];
    zeroHeadrestPricing(sun);

    const ultra = cloneDeep(template.ultra!);
    ultra.id = HEADREST_ULTRA_ID;
    ultra.label = "Premium Ultraleather® Fabrics";
    ultra.class = "w3d-target-pillows";
    ultra.options = {
      ...(ultra.options ?? {}),
      choices: remapSwatchChoiceSlugs(ultra.options?.choices, "hrf_u"),
    };
    ultra.conditionals = [
      {
        rules: [
          {
            condition: "==",
            value: HEADREST_ULTRA_SLUG,
            field: HEADREST_RADIO_ID,
            generated: false,
          },
        ],
      },
    ];
    zeroHeadrestPricing(ultra);

    return [radio, sun, ultra];
  };

  if (hasHeadrestFabricFields(fields)) {
    // Replace existing Headrest Fabric triple in-place (never duplicate).
    const next: WapfField[] = [];
    let replaced = false;
    let skipUntilAfterSwatches = false;
    for (let i = 0; i < fields.length; i += 1) {
      const f = fields[i]!;
      const label = String(f.label ?? "").trim();
      if (/^headrest\s+fabric$/i.test(label) && !replaced) {
        next.push(...buildHeadrestTriple());
        replaced = true;
        skipUntilAfterSwatches = true;
        continue;
      }
      if (skipUntilAfterSwatches) {
        // Skip the previous headrest sun/ultra companions once.
        if (
          /Premium\s+(Sunbrella|Ultraleather)/i.test(label) &&
          f.type === "image-swatch"
        ) {
          continue;
        }
        skipUntilAfterSwatches = false;
      }
      next.push(f);
    }
    return {
      group: { ...group, fields: next },
      injected: false,
      updated: replaced,
    };
  }

  // Insert after Cushion/Fabric block when possible; else append.
  const triple = buildHeadrestTriple();
  let insertAt = fields.length;
  for (let i = fields.length - 1; i >= 0; i -= 1) {
    const label = String(fields[i]!.label ?? "");
    if (/^cushion$/i.test(label) || /^fabric$/i.test(label) || /Premium\s+Ultraleather/i.test(label)) {
      insertAt = i + 1;
      // Keep walking to land after the last fabric/cushion companion.
      continue;
    }
    if (insertAt !== fields.length) break;
  }
  const next = [...fields.slice(0, insertAt), ...triple, ...fields.slice(insertAt)];
  return { group: { ...group, fields: next }, injected: true, updated: false };
}

export type SanitizeWapfOptions = {
  /** When true, prune legacy duplicate add-on checkbox/qty WAPF fields. */
  hubManagesAddonsJson?: boolean;
  /** When true, inject/update Headrest Fabric swatch triple from Pillow. */
  injectHeadrestFabric?: boolean;
};

export type SanitizeWapfResult = {
  group: WapfFieldGroup;
  changed: boolean;
  coastalStripped: number;
  addonsPruned: number;
  headrestInjected: boolean;
  headrestUpdated: boolean;
  preservedFinishLabels: string[];
};

export function sanitizeWapfFieldGroup(
  input: WapfFieldGroup | null | undefined,
  options: SanitizeWapfOptions = {},
): SanitizeWapfResult {
  if (!input || typeof input !== "object") {
    return {
      group: { fields: [] },
      changed: false,
      coastalStripped: 0,
      addonsPruned: 0,
      headrestInjected: false,
      headrestUpdated: false,
      preservedFinishLabels: [],
    };
  }

  let group = cloneDeep(input);
  let coastalStripped = 0;
  let addonsPruned = 0;
  const preservedFinishLabels: string[] = [];

  const fields = Array.isArray(group.fields) ? group.fields : [];
  const nextFields: WapfField[] = [];
  for (const field of fields) {
    const next = { ...field };
    const before = String(next.description ?? "");
    const stripped = stripCoastalFromWapfDescription(before);
    if (stripped !== before.trim() || (before && stripped !== before)) {
      if (COASTAL_RE.test(before) || before !== stripped) {
        coastalStripped += 1;
        next.description = stripped || null;
      }
    }

    if (
      options.hubManagesAddonsJson &&
      isLegacyDuplicateAddonWapfField(next)
    ) {
      addonsPruned += 1;
      continue;
    }

    if (isFinishOrSwatchWapfField(next)) {
      preservedFinishLabels.push(String(next.label ?? ""));
    }
    nextFields.push(next);
  }
  group = { ...group, fields: nextFields };

  let headrestInjected = false;
  let headrestUpdated = false;
  if (options.injectHeadrestFabric) {
    const hr = injectHeadrestFabricSwatches(group);
    group = hr.group;
    headrestInjected = hr.injected;
    headrestUpdated = hr.updated;
  }

  const changed =
    coastalStripped > 0 ||
    addonsPruned > 0 ||
    headrestInjected ||
    headrestUpdated;

  return {
    group,
    changed,
    coastalStripped,
    addonsPruned,
    headrestInjected,
    headrestUpdated,
    preservedFinishLabels,
  };
}

export function isChaiseFamilyForHeadrest(input: {
  globalSku?: string | null;
  productName?: string | null;
}): boolean {
  const sku = String(input.globalSku ?? "").toUpperCase();
  const name = String(input.productName ?? "");
  if (/(SGL-CHS|DOU-CHS|TRA-.*CHS)/.test(sku)) return true;
  if (/chaise/i.test(name)) return true;
  return false;
}

/** Extract fields array from Woo meta value (object or serialized-like). */
export function normalizeWapfGroupPayload(raw: unknown): WapfFieldGroup | null {
  if (raw == null) return null;
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object") return null;
  const obj = value as WapfFieldGroup;
  if (!Array.isArray(obj.fields)) {
    // Some payloads nest fields under value.fields
    return { ...obj, fields: [] };
  }
  return obj;
}
