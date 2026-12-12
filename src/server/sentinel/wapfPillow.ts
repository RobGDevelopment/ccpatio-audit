/**
 * Ghost WAPF "Pillow*" field-group detector (PR #43).
 * Flags products that still force a legacy WAPF Pillow radio while Hub Throw
 * Pillow add-ons already live in `_ccpatio_addons_json`.
 */

export const THROW_PILLOW_ADDON_SKU_RE =
  /pillow|PILLOW|ADDON-.*PIL|FIN-.*PIL|THR-PIL|throw.?pillow/i;

export function parseAddonsJson(raw: unknown): Array<Record<string, unknown>> {
  if (raw == null) return [];
  let value: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      value = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  return value.filter((row) => row && typeof row === "object") as Array<
    Record<string, unknown>
  >;
}

export function hasHubThrowPillowAddons(addonsJson: unknown): boolean {
  const rows = parseAddonsJson(addonsJson);
  for (const row of rows) {
    const sku = String(row.sku ?? row.addon_sku ?? row.addonSku ?? "");
    const label = String(row.label ?? row.display_name ?? row.name ?? "");
    const kind = String(row.kind ?? row.type ?? row.category ?? "");
    if (THROW_PILLOW_ADDON_SKU_RE.test(sku)) return true;
    if (/throw\s*pillow/i.test(label)) return true;
    if (/pillow/i.test(kind) && !/fabric/i.test(kind)) return true;
    if (row.throw_pillow === true || row.throwPillow === true) return true;
    if (row.pillow_fabric_config || row.pillowFabricConfig) continue; // fabric sentinel, not add-on
  }
  return false;
}

type WapfNode = Record<string, unknown>;

function collectWapfNodes(raw: unknown, out: WapfNode[] = []): WapfNode[] {
  if (raw == null) return out;
  let value: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return out;
    try {
      value = JSON.parse(trimmed);
    } catch {
      return out;
    }
  }
  if (Array.isArray(value)) {
    for (const item of value) collectWapfNodes(item, out);
    return out;
  }
  if (typeof value === "object") {
    const obj = value as WapfNode;
    out.push(obj);
    for (const child of Object.values(obj)) {
      if (child && (typeof child === "object" || Array.isArray(child))) {
        collectWapfNodes(child, out);
      }
    }
  }
  return out;
}

function labelOf(node: WapfNode): string {
  const candidates = [
    node.label,
    node.name,
    node.title,
    node.group_label,
    node.groupLabel,
    node.field_label,
    node.fieldLabel,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return c.trim();
  }
  return "";
}

/** True when a WAPF field/group is a legacy required Pillow* radio/checkbox group. */
export function hasLegacyWapfPillowGroup(wapfFieldgroup: unknown): boolean {
  const nodes = collectWapfNodes(wapfFieldgroup);
  for (const node of nodes) {
    const label = labelOf(node);
    if (!label) continue;
    // Exact-ish Pillow / Pillows group (not "Throw Pillow Fabric" Hub card)
    if (/^pillows?\b/i.test(label) && !/fabric/i.test(label) && !/throw/i.test(label)) {
      return true;
    }
    if (/^pillows?\s*\*/i.test(label)) return true;
  }
  return false;
}

export function detectDuplicateWapfPillowGroup(input: {
  addonsJson: unknown;
  wapfFieldgroup: unknown;
}): { hit: boolean; reason: string } {
  // PR #47: retired as a hard error — prefer standard_pillows_needs_confirmation.
  // Kept for backward-compatible fingerprint reads only (never emit as open block).
  const hubPillows = hasHubThrowPillowAddons(input.addonsJson);
  const legacy = hasLegacyWapfPillowGroup(input.wapfFieldgroup);
  if (hubPillows && legacy) {
    return {
      hit: true,
      reason:
        'Hub Additional Throw Pillow add-ons present in _ccpatio_addons_json AND legacy WAPF "Pillow*" field group still attached — confirm Includes Standard Pillows (0 Woo writes).',
    };
  }
  return { hit: false, reason: "" };
}

export type WapfPillowFieldMeta = {
  hit: boolean;
  optionCount: number;
  colorSwatchSquareCount: number;
  optionLabels: string[];
};

/**
 * PR #47 — Inspect live WAPF Pillow* options for missing color swatch squares.
 * Text-only radios (Sunbrella vs Ultraleather) → colorSwatchSquareCount = 0.
 */
export function collectWapfPillowFieldMeta(
  wapfFieldgroup: unknown,
): WapfPillowFieldMeta {
  const nodes = collectWapfNodes(wapfFieldgroup);
  let pillowNode: WapfNode | null = null;
  for (const node of nodes) {
    const label = labelOf(node);
    if (!label) continue;
    if (
      (/^pillows?\b/i.test(label) && !/fabric/i.test(label) && !/throw/i.test(label)) ||
      /^pillows?\s*\*/i.test(label)
    ) {
      pillowNode = node;
      break;
    }
  }
  if (!pillowNode) {
    return { hit: false, optionCount: 0, colorSwatchSquareCount: 0, optionLabels: [] };
  }

  const optionsRaw =
    pillowNode.options ??
    pillowNode.choices ??
    pillowNode.values ??
    pillowNode.choices_list ??
    [];
  const options = Array.isArray(optionsRaw) ? optionsRaw : [];
  const optionLabels: string[] = [];
  let colorSwatchSquareCount = 0;
  for (const opt of options) {
    if (!opt || typeof opt !== "object") continue;
    const o = opt as Record<string, unknown>;
    const lab = String(o.label ?? o.name ?? o.title ?? o.value ?? "").trim();
    if (lab) optionLabels.push(lab);
    const swatch =
      o.swatch ??
      o.image ??
      o.color_image ??
      o.colorImage ??
      o.swatch_image ??
      o.swatchImage ??
      o.pricing_swatch ??
      null;
    const hex = o.color ?? o.hex ?? o.colour ?? null;
    if (swatch || (typeof hex === "string" && /^#?[0-9a-f]{3,8}$/i.test(hex))) {
      colorSwatchSquareCount += 1;
    }
  }
  return {
    hit: true,
    optionCount: options.length,
    colorSwatchSquareCount,
    optionLabels,
  };
}
