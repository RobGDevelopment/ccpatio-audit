/**
 * Phase B1 / pipe-hardening: the finish contract between Primeview (WooCommerce) and the hub.
 *
 * Accepted finish slots (operator decision D2 + Dekton table tops):
 *
 *   fabric       FAB-*   upholstered items
 *   powder_coat  PWD-*   powder-coated frames
 *   frame        MET-*   MET-ALUM (storefront Aluminum-only; MET-STEEL quarantined on web Make)
 *   dekton       DKT-*   table/daybed/swing Dekton tops (swaps RM-DKT-GENERIC-SLAB)
 *
 * Aliases (accepted as the slot): `fabric_sku` → fabric, `frame_material` → frame.
 * Pure module: no I/O, no DB. Hub checks live in `sku-resolver.ts`.
 */

export const MET_ALUM_SKU = "MET-ALUM";
export const MET_STEEL_SKU = "MET-STEEL";

export const FINISH_SLOTS = ["fabric", "powder_coat", "frame", "dekton"] as const;
export type FinishSlot = (typeof FINISH_SLOTS)[number];

export type FinishRule = {
  /** Required `<PREFIX>-` of the finish SKU (the segment before the first dash). */
  requiredPrefix: string;
  /**
   * Generic placeholder recipe row in Katana that the customer's SKU replaces on the MO tree.
   * `null` means B1 cannot swap a recipe row for this slot (attribute-only until provisioned).
   */
  placeholderSku: string | null;
};

/**
 * `frame` has no Katana placeholder yet (no `RM-FRAME-GENERIC` is provisioned). The swap is
 * automatic once a recipe contains this SKU; until then the frame is validated, written to the
 * SO row attributes / additional_info, and NOT swapped on the MO.
 */
export const FRAME_PLACEHOLDER_SKU = "RM-FRAME-GENERIC";

export const DEKTON_PLACEHOLDER_SKU = "RM-DKT-GENERIC-SLAB";

export const FINISH_RULES: Readonly<Record<FinishSlot, FinishRule>> = {
  fabric: { requiredPrefix: "FAB", placeholderSku: "RM-FAB-GENERIC" },
  powder_coat: { requiredPrefix: "PWD", placeholderSku: "RM-PWD-GENERIC" },
  frame: { requiredPrefix: "MET", placeholderSku: FRAME_PLACEHOLDER_SKU },
  dekton: { requiredPrefix: "DKT", placeholderSku: DEKTON_PLACEHOLDER_SKU },
};

/**
 * Accepted aliases for finish slots — canonical ACF keys PLUS human APF
 * (`wc-product-fields`) labels PrimeView may send in `line_items[].meta_data`.
 */
export const FINISH_KEY_ALIASES: Readonly<Record<string, FinishSlot>> = {
  fabric_sku: "fabric",
  frame_material: "frame",
  // Canonical Hub APF guard meta (stamped by ccpatio-hub-shipping checkout hook).
  // Leading underscores are stripped by normalizeFinishKey → ccpatio_*_sku.
  // ccpatio_frame_sku is slotted by SKU prefix in line-specs (PWD→powder_coat, MET→frame).
  ccpatio_cushion_sku: "fabric",
  ccpatio_tabletop_sku: "dekton",
  // Human APF fabric labels
  select_fabric: "fabric",
  choose_fabric: "fabric",
  fabric_swatch: "fabric",
  cushion_fabric: "fabric",
  "cushion-fabric": "fabric",
  cushion: "fabric",
  premium_sunbrella_fabrics: "fabric",
  premium_ultraleather_fabrics: "fabric",
  sunbrella_fabrics: "fabric",
  ultraleather_fabrics: "fabric",
  // Human APF powder labels
  select_powder_coat: "powder_coat",
  choose_powder_coat: "powder_coat",
  powder_coat_finish: "powder_coat",
  powder_finish: "powder_coat",
  "powder-coated_frames": "powder_coat",
  powder_coated_frames: "powder_coat",
  select_finish: "powder_coat",
  powder: "powder_coat",
  "powder-coat": "powder_coat",
  powdercoat: "powder_coat",
  // Human APF frame labels
  select_frame: "frame",
  select_frame_type: "frame",
  choose_frame: "frame",
  frame_type: "frame",
  "frame-type": "frame",
  metal: "frame",
  // Human APF dekton / tabletop labels
  select_dekton: "dekton",
  choose_dekton: "dekton",
  tabletop: "dekton",
  dekton_top: "dekton",
  "dekton-top": "dekton",
};

/** Placeholder SKUs B1 knows how to bind. Any other `RM-*-GENERIC` in a recipe is unsupported. */
export const SUPPORTED_PLACEHOLDER_SKUS: ReadonlySet<string> = new Set(
  FINISH_SLOTS.map((slot) => FINISH_RULES[slot].placeholderSku).filter(
    (sku): sku is string => sku !== null,
  ),
);

export function isGenericPlaceholderSku(sku: string): boolean {
  return /^RM-.*-GENERIC/.test(sku);
}

/**
 * Corner Sofa / Corner Chaise facing attributes from WooCommerce.
 * Facing is encoded in the variation SKU (`-LS` / `-RS`); these meta keys must never
 * quarantine as unknown finish selectors.
 */
export const FACING_META_KEYS: ReadonlySet<string> = new Set([
  "facing",
  "select_facing",
  "select-facing",
]);

/**
 * Keys that SELECT A PHYSICAL MATERIAL under a name B1 does not accept. Silently dropping them
 * would build the wrong item, so an order carrying one is quarantined with the hint below.
 * Keys that are not here and are not a finish slot are ignored (they do not pick a material).
 *
 * Human APF fabric/powder/frame labels live in FINISH_KEY_ALIASES (accepted), not here.
 */
const REJECTED_FINISH_KEYS: Readonly<Record<string, string>> = {
  stone: "(not supported)",
  shade: "(not supported)",
  umbrella: "(not supported)",
  scolaro: "(not supported)",
  furniture: "(not supported)",
  tenjam: "(not supported)",
  finished_good: "(not supported)",
  "finished-good": "(not supported)",
  firepit: "(not supported)",
  pillow: "(pillow fabrics are deferred)",
  pillow_fabric: "(pillow fabrics are deferred)",
  "pillow-fabric": "(pillow fabrics are deferred)",
};

/**
 * Embedded Hub finish SKU inside a human display string.
 * Negative lookbehind/lookahead + decimal support ensures `STN-DKT-AUR1.2` is matched
 * in full and never truncated mid-token to `DKT-AUR1`.
 */
export const EMBEDDED_FINISH_SKU_RE =
  /(?<![A-Z0-9-])((?:STN-DKT|FAB|PWD|DEC|MET|DKT|ULT|D)-[A-Z0-9]+(?:-[A-Z0-9.]+)*(?:\.[0-9]+(?:CM)?)?)(?![A-Z0-9.-])/i;

/**
 * Canonical 32 e-commerce finishes + legacy Phase 1 fabric display-name → Hub SKU.
 */
export const PHASE1_FABRIC_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  // 16 Canonical Sunbrella Fabrics
  "FAB-CAN-WHI": "Canvas White",
  "FAB-CAN-BLA": "Canvas Black",
  "FAB-CAN-HEN": "Canvas Henna",
  "FAB-CAN-NAV": "Canvas Navy",
  "FAB-RIT-NEC": "Ritsy Nectar",
  "FAB-RIT-ROS": "Ritsy Rosemary",
  "FAB-MET-CLO": "Metamorphic Cloud",
  "FAB-HER-PAP": "Heritage Papyrus",
  "FAB-CAB-CLA": "Cabana Classic",
  "FAB-SHE-LIN": "Shelter Linen",
  "FAB-POS-SAP": "Posh Sapphire",
  "FAB-CRU-ASH": "Crush Ash",
  "FAB-DUM-STU": "Dumont Stucco",
  "FAB-RUE-COS": "Rue Coastal",
  "FAB-PRE-FAW": "Precise Fawn",
  "FAB-KIN-SIL": "Kindle Silk",
  // 4 Canonical Ultraleather Fabrics
  "FAB-BEA-ULT": "Beacon",
  "FAB-SNO-CAP": "Snowcap",
  "FAB-BLA-MOO": "Black Moor",
  "FAB-SAV-ULT": "Savanna",
  // Legacy Phase 1 showroom fabric labels (backward compatibility)
  "FAB-ACT-ASH": "Action Ash",
  "FAB-ACT-STO": "Action Stone",
  "FAB-ADA-IND": "Adaptation Indigo",
  "FAB-ADA-STO": "Adaptation Stone",
  "FAB-AGR-IND": "Agra Indigo",
  "FAB-ARI-DEW": "Ariana Dew",
  "FAB-ARR-CAR": "Array Caribbean",
  "FAB-ARR-DUN": "Array Dune",
  "FAB-ARR-CAL": "Array Calypso",
  "FAB-ASC-SPA": "Ascend Spa",
  "FAB-ASC-TRO": "Ascend Tropical",
  "FAB-ASS-SAN": "Assemble Sand",
  "FAB-ASS-IITEA": "Assemble II Teak",
  "FAB-AUT-PEB": "Authentic Pebble",
  "FAB-BER-TUX": "Berenson Tuxedo",
  "FAB-BLE-IND": "Blend Indigo",
  "FAB-BLE-LIN": "Blend Linen",
  "FAB-BLE-SAN": "Blend Sand",
  "FAB-BLI-ALO": "Bliss Aloe",
  "FAB-BLI-DEW": "Bliss Dew",
  "FAB-BLI-GUA": "Bliss Guava",
  "FAB-BLI-LIN": "Bliss Linen",
  "FAB-BLI-SAN": "Bliss Sand",
};

/** Canonical 6 powder-coat display-name → Hub SKU (+ legacy factory aliases). */
export const PHASE1_POWDER_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  "PWD-BLACK": "Black",
  "PWD-WHITE": "White",
  "PWD-OIL-RUB-BRONZE": "Bronze",
  "PWD-LITE-BEIGE": "Beige",
  "PWD-BONE": "Bone",
  "PWD-FANUC-GRAY": "Gray",
  "PWD-WILD-RICE": "Wild Rice",
};

/** Canonical 6 Dekton tabletop display-name → Hub SKU. */
export const CANONICAL_DEKTON_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  "DKT-ALDEM": "Aldem",
  "DKT-EDORA": "Entzo",
  "DKT-AURA": "Aura",
  "DKT-LUMINA": "Lumina",
  "DKT-NILIUM": "Nilium",
  "DKT-STRATO": "Strato",
};

const CANONICAL_FINISH_ALIASES: Readonly<Record<string, string>> = {
  // Ultraleather aliases
  "FAB-BEA-BEA": "FAB-BEA-ULT",
  "ULT-BEACON": "FAB-BEA-ULT",
  "ULT-BEA": "FAB-BEA-ULT",
  "FAB-UL-BEA": "FAB-BEA-ULT",
  "FAB-UL-BEACON": "FAB-BEA-ULT",
  "ULT-SNOWCAP": "FAB-SNO-CAP",
  "ULT-SNO": "FAB-SNO-CAP",
  "FAB-UL-SNO": "FAB-SNO-CAP",
  "FAB-UL-SNOWCAP": "FAB-SNO-CAP",
  "FAB-SNO-ULT": "FAB-SNO-CAP",
  "ULT-BLACK-MOOR": "FAB-BLA-MOO",
  "ULT-BLACKMOOR": "FAB-BLA-MOO",
  "ULT-BLA": "FAB-BLA-MOO",
  "FAB-UL-BLA": "FAB-BLA-MOO",
  "FAB-UL-BLACKMOOR": "FAB-BLA-MOO",
  "FAB-BLA-ULT": "FAB-BLA-MOO",
  "ULT-SAVANNA": "FAB-SAV-ULT",
  "ULT-SAV": "FAB-SAV-ULT",
  "FAB-UL-SAV": "FAB-SAV-ULT",
  "FAB-UL-SAVANNA": "FAB-SAV-ULT",
  "FAB-SAV-SAV": "FAB-SAV-ULT",
  // Dekton aliases (including STN-DKT-*.1.2 / *.2.0 slab SKUs)
  "DEC-ALDEM": "DKT-ALDEM",
  "D-ALDEM-1.2CM": "DKT-ALDEM",
  "D-ALDEM-2CM": "DKT-ALDEM",
  "STN-DKT-ALDEM": "DKT-ALDEM",
  "STN-DKT-ALD": "DKT-ALDEM",
  "STN-DKT-ALD1.2": "DKT-ALDEM",
  "STN-DKT-ALD2.0": "DKT-ALDEM",
  "DKT-ENTZO": "DKT-EDORA",
  "DEC-EDORA": "DKT-EDORA",
  "DEC-ENTZO": "DKT-EDORA",
  "D-EDORA-1.2CM": "DKT-EDORA",
  "D-EDORA-2CM": "DKT-EDORA",
  "D-ENTZO-1.2CM": "DKT-EDORA",
  "D-ENTZO-2CM": "DKT-EDORA",
  // Full Cosentino/showroom slab SKUs (dekton-master-map) + truncated STN-DKT-EDO* bridges
  "STN-DKT-EDORA": "DKT-EDORA",
  "STN-DKT-ENTZO": "DKT-EDORA",
  "STN-DKT-EDO": "DKT-EDORA",
  "STN-DKT-ENT": "DKT-EDORA",
  "STN-DKT-EDO1.2": "DKT-EDORA",
  "STN-DKT-EDO2.0": "DKT-EDORA",
  "STN-DKT-ENT1.2": "DKT-EDORA",
  "STN-DKT-ENT2.0": "DKT-EDORA",
  "DEC-AURA": "DKT-AURA",
  "D-AURA-1.2CM": "DKT-AURA",
  "D-AURA-2CM": "DKT-AURA",
  "STN-DKT-AURA": "DKT-AURA",
  "STN-DKT-AUR": "DKT-AURA",
  "STN-DKT-AUR1.2": "DKT-AURA",
  "STN-DKT-AUR2.0": "DKT-AURA",
  "DEC-LUMINA": "DKT-LUMINA",
  "D-LUMINA-1.2CM": "DKT-LUMINA",
  "D-LUMINA-2CM": "DKT-LUMINA",
  "STN-DKT-LUMINA": "DKT-LUMINA",
  "STN-DKT-LUM": "DKT-LUMINA",
  "STN-DKT-LUM1.2": "DKT-LUMINA",
  "STN-DKT-LUM2.0": "DKT-LUMINA",
  "DEC-NILIUM": "DKT-NILIUM",
  "D-NILIUM-1.2CM": "DKT-NILIUM",
  "D-NILIUM-2CM": "DKT-NILIUM",
  "STN-DKT-NILIUM": "DKT-NILIUM",
  "STN-DKT-NIL": "DKT-NILIUM",
  "STN-DKT-NIL1.2": "DKT-NILIUM",
  "STN-DKT-NIL2.0": "DKT-NILIUM",
  "DEC-STRATO": "DKT-STRATO",
  "D-STRATO-1.2CM": "DKT-STRATO",
  "D-STRATO-2CM": "DKT-STRATO",
  "STN-DKT-STRATO": "DKT-STRATO",
  "STN-DKT-STR": "DKT-STRATO",
  "STN-DKT-STR1.2": "DKT-STRATO",
  "STN-DKT-STR2.0": "DKT-STRATO",
  // Powder aliases
  "PWD-BEIGE": "PWD-LITE-BEIGE",
};

export function canonicalizeFinishSkuForDedupe(sku: string): string {
  const upper = normalizeSku(sku);
  if (upper === "PWD-WILD-RICE") return "PWD-WHITE";
  return CANONICAL_FINISH_ALIASES[upper] ?? upper;
}

const POWDER_RESERVED_SHORT_WORDS = new Set([
  "white",
  "black",
  "bronze",
  "beige",
  "bone",
  "gray",
  "grey",
]);

const FABRIC_NAME_INDEX: ReadonlyMap<string, string> = (() => {
  const m = new Map<string, string>();
  for (const [sku, label] of Object.entries(PHASE1_FABRIC_DISPLAY_NAMES)) {
    m.set(label.toLowerCase(), sku);
    const short = label.split(/\s+/).pop()?.toLowerCase();
    // Never map bare powder-coat color names ("white", "black", etc.) onto fabrics!
    if (short && short.length >= 3 && !POWDER_RESERVED_SHORT_WORDS.has(short) && !m.has(short)) {
      m.set(short, sku);
    }
    const tail = sku.split("-").pop();
    if (tail && tail.length >= 3) {
      const pretty =
        tail === "ASH"
          ? "ash"
          : tail === "STO"
            ? "stone"
            : tail.toLowerCase();
      if (!POWDER_RESERVED_SHORT_WORDS.has(pretty) && !m.has(pretty)) {
        m.set(pretty, sku);
      }
    }
  }
  m.set("beacon ultraleather", "FAB-BEA-ULT");
  m.set("snowcap ultraleather", "FAB-SNO-CAP");
  m.set("black moor ultraleather", "FAB-BLA-MOO");
  m.set("savanna ultraleather", "FAB-SAV-ULT");
  // WAPF grade-marked + spelling variants (live canary P1s on www.ccpatio.com).
  m.set("crush ash (c)", "FAB-CRU-ASH");
  m.set("dumont stucco (p)", "FAB-DUM-STU");
  m.set("posh sapphire (p)", "FAB-POS-SAP");
  m.set("snow cap", "FAB-SNO-CAP");
  m.set("snow cap ultraleather", "FAB-SNO-CAP");
  // Precise Fawn grade / collection labels (Mia 2026-12-10 swatch + WAPF).
  m.set("precise fawn", "FAB-PRE-FAW");
  m.set("precise fawn (a)", "FAB-PRE-FAW");
  m.set("precise fawn (b)", "FAB-PRE-FAW");
  m.set("precise fawn (c)", "FAB-PRE-FAW");
  m.set("precise fawn (d)", "FAB-PRE-FAW");
  m.set("precise fawn (e)", "FAB-PRE-FAW");
  m.set("precise fawn (f)", "FAB-PRE-FAW");
  m.set("precise fawn (p)", "FAB-PRE-FAW");
  m.set("sunbrella precise fawn", "FAB-PRE-FAW");
  m.set("sunbrella precise fawn (c)", "FAB-PRE-FAW");
  m.set("sunbrella precise fawn (p)", "FAB-PRE-FAW");
  // Explicit short nicknames used in legacy APF tests. Bare "canvas" is NOT mapped: it names a
  // Sunbrella family (White / Black / Henna / Navy), never one colour (see isBareCanvasFabricValue).
  m.set("ash", "FAB-ACT-ASH");
  return m;
})();

const POWDER_NAME_INDEX: ReadonlyMap<string, string> = (() => {
  const m = new Map<string, string>();
  for (const [sku, label] of Object.entries(PHASE1_POWDER_DISPLAY_NAMES)) {
    m.set(label.toLowerCase(), sku);
    m.set(`matte ${label.toLowerCase()}`, sku);
    m.set(`${label.toLowerCase()} powder`, sku);
    m.set(`${label.toLowerCase()} powder coat`, sku);
  }
  m.set("matte black", "PWD-BLACK");
  m.set("black", "PWD-BLACK");
  m.set("white", "PWD-WHITE");
  m.set("matte white", "PWD-WHITE");
  m.set("oil rubbed bronze", "PWD-OIL-RUB-BRONZE");
  m.set("oil rub bronze", "PWD-OIL-RUB-BRONZE");
  m.set("lite beige", "PWD-LITE-BEIGE");
  m.set("light beige", "PWD-LITE-BEIGE");
  m.set("fanuc gray", "PWD-FANUC-GRAY");
  m.set("fanuc grey", "PWD-FANUC-GRAY");
  m.set("grey", "PWD-FANUC-GRAY");
  return m;
})();

const DEKTON_NAME_INDEX: ReadonlyMap<string, string> = (() => {
  const m = new Map<string, string>();
  for (const [sku, label] of Object.entries(CANONICAL_DEKTON_DISPLAY_NAMES)) {
    m.set(label.toLowerCase(), sku);
    m.set(`dekton ${label.toLowerCase()}`, sku);
  }
  m.set("edora", "DKT-EDORA");
  m.set("dekton edora", "DKT-EDORA");
  m.set("entzo", "DKT-EDORA");
  m.set("dekton entzo", "DKT-EDORA");
  m.set("nilium", "DKT-NILIUM");
  m.set("dekton nilium", "DKT-NILIUM");
  m.set("aura 15", "DKT-AURA");
  m.set("dekton aura 15", "DKT-AURA");
  return m;
})();

/**
 * Strip WooCommerce / Advanced Product Fields price-delta suffixes:
 * `"Black (+$0.00)"` → `"Black"`, `"Yes (+$100.00)"` → `"Yes"`,
 * `"Dekton Sidearm (+$300.00)"` → `"Dekton Sidearm"`.
 */
export function stripApfPriceSuffix(raw: string): string {
  return raw
    .replace(/\s*\(\s*\+?\s*\$?\s*[\d,]+(?:\.\d{1,2})?\s*\)\s*$/i, "")
    .replace(/\s*\+\s*\$\s*[\d,]+(?:\.\d{1,2})?\s*$/i, "")
    .trim();
}

/**
 * Strip WAPF grade / collection markers that are NOT price deltas:
 * `"Crush Ash (C)"` → `"Crush Ash"`, `"Dumont Stucco (P)"` → `"Dumont Stucco"`,
 * `"Snow Cap"` spelling variants stay intact (handled by FABRIC_NAME_INDEX aliases).
 * Only strips a single trailing parenthetical of 1–3 letters (C/P/G/…) so price
 * suffixes continue to go through `stripApfPriceSuffix` first.
 */
export function stripWapfGradeMarker(raw: string): string {
  return raw.replace(/\s*\(\s*[A-Za-z]{1,3}\s*\)\s*$/g, "").trim();
}

/**
 * Resolve a finish meta value to a Hub SKU:
 * 1. bare Hub SKU (`FAB-ACT-ASH`)
 * 2. embedded parenthetical/hyphenated (`Canvas (FAB-ACT-ASH)`, `Matte Black - PWD-BLACK`)
 * 3. exact case-insensitive Phase 1 display name (after APF `(+$X.XX)` strip)
 */
export function resolveFinishValueToSku(
  raw: string,
  slotHint?: FinishSlot,
): string {
  const trimmed = stripWapfGradeMarker(stripApfPriceSuffix(raw.trim()));
  if (!trimmed) return "";
  const upper = normalizeSku(trimmed);
  if (CANONICAL_FINISH_ALIASES[upper]) {
    return CANONICAL_FINISH_ALIASES[upper]!;
  }
  const embedded = trimmed.match(EMBEDDED_FINISH_SKU_RE);
  if (embedded?.[1]) {
    const embUpper = normalizeSku(embedded[1]);
    return CANONICAL_FINISH_ALIASES[embUpper] ?? embUpper;
  }

  if (/^(STN-DKT|FAB|PWD|MET|DKT|DEC|ULT)-[A-Z0-9.-]+$/.test(upper)) {
    return CANONICAL_FINISH_ALIASES[upper] ?? upper;
  }

  // Frame human labels (Aluminum / Steel)
  if (!slotHint || slotHint === "frame") {
    const frame = normalizeFrameMaterialValue(trimmed);
    if (frame === MET_ALUM_SKU || frame === MET_STEEL_SKU) return frame;
  }

  const lower = trimmed.toLowerCase().replace(/\s+/g, " ").trim();
  // Also try the pre-strip raw lower (keeps explicit "(C)" / "(P)" index hits).
  const rawLower = stripApfPriceSuffix(raw.trim()).toLowerCase().replace(/\s+/g, " ").trim();
  if (slotHint === "powder_coat") {
    const pwd = POWDER_NAME_INDEX.get(lower);
    if (pwd) return pwd;
  }
  if (slotHint === "dekton") {
    const dkt = DEKTON_NAME_INDEX.get(lower);
    if (dkt) return dkt;
  }
  if (slotHint === "fabric") {
    const fab = FABRIC_NAME_INDEX.get(rawLower) ?? FABRIC_NAME_INDEX.get(lower);
    if (fab) return fab;
  }
  if (!slotHint) {
    const pwd = POWDER_NAME_INDEX.get(lower);
    if (pwd) return pwd;
    const dkt = DEKTON_NAME_INDEX.get(lower);
    if (dkt) return dkt;
    const fab = FABRIC_NAME_INDEX.get(rawLower) ?? FABRIC_NAME_INDEX.get(lower);
    if (fab) return fab;
  }
  return upper;
}

/**
 * Lowercase, trim, strip WooCommerce attribute prefixes (`attribute_`, `pa_`) repeatedly and a
 * leading underscore. Spaces become underscores so human APF labels (`Select Fabric`) normalize
 * cleanly; hyphens are preserved and aliased explicitly (`powder-coat` → powder_coat slot).
 */
export function normalizeFinishKey(raw: string): string {
  let key = stripApfPriceSuffix(raw.trim())
    .replace(/[®™]/g, "")
    .toLowerCase()
    .replace(/\s+/g, "_");
  // Strip nested Woo prefixes cleanly: attribute_pa_fabric → fabric, pa_attribute_frame → frame.
  let prev = "";
  while (key !== prev) {
    prev = key;
    key = key.replace(/^attribute_/, "").replace(/^pa_/, "").replace(/^_/, "");
  }
  return key;
}

/**
 * Benign WAPF conditional tier-selector radio values emitted on custom sofa
 * products (e.g. Bravada Armless Sofa #27660: `Fabric: "Premium Sunbrella®"` and
 * `Pillow: "Premium Sunbrella®"`). These choose the swatch group UI, not a SKU.
 */
export function isWapfFinishTierLabel(raw: string): boolean {
  const cleaned = stripApfPriceSuffix(raw.trim())
    .replace(/[®™]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return /^(?:premium\s+)?(?:sunbrella|ultraleather)(?:\s+fabrics?)?$/i.test(cleaned);
}

/**
 * Wave 3B guard: a fabric value of just "Canvas" (or "Sunbrella Canvas") names the whole
 * Canvas family and cannot pick one colour. It must quarantine, never default to a SKU.
 */
export function isBareCanvasFabricValue(raw: string): boolean {
  const cleaned = stripApfPriceSuffix(raw.trim())
    .replace(/[®™]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return /^(?:sunbrella\s+)?canvas(?:\s+fabrics?)?$/i.test(cleaned);
}

/**
 * Material-selecting words in a customer-visible WAPF / APF field label. A label carrying one
 * that is not an accepted finish slot would otherwise be silently dropped (wrong build).
 */
const WAPF_MATERIAL_LABEL_RE =
  /(?:^|_)(?:fabrics?|cushions?|upholstery|powder|powdercoat|dekton|tabletop|sunbrella|ultraleather)(?:_|$)/;

/** Unmapped required WAPF material selector (quarantine), given an `ignored` key class. */
export function isUnmappedWapfMaterialKey(rawKey: string): boolean {
  if (rawKey.trim().startsWith("_")) return false;
  const key = normalizeFinishKey(rawKey);
  if (!key || FACING_META_KEYS.has(key)) return false;
  if (/(?:_json|_ids?|_url|_image|_price|_hash)$/.test(key)) return false;
  return WAPF_MATERIAL_LABEL_RE.test(key);
}

/**
 * WAPF duplicate swatch display keys emitted twice on products that have both a
 * primary cushion fabric swatch and a secondary throw-pillow swatch under the same label.
 */
export const WAPF_DISPLAY_FABRIC_SWATCH_KEYS: ReadonlySet<string> = new Set([
  "premium_sunbrella_fabrics",
  "premium_ultraleather_fabrics",
  "sunbrella_fabrics",
  "ultraleather_fabrics",
]);

/** Prefer Woo `display_key` when present; fall back to `key`. */
export function metaKeyFromEntry(entry: {
  key?: unknown;
  display_key?: unknown;
}): string {
  const display =
    typeof entry.display_key === "string" ? entry.display_key.trim() : "";
  if (display) return display;
  return typeof entry.key === "string" ? entry.key : "";
}

/** Prefer Woo `display_value` when present; fall back to `value`, then strip APF price. */
export function metaValueFromEntry(entry: {
  value?: unknown;
  display_value?: unknown;
}): string {
  const display =
    typeof entry.display_value === "string" ? entry.display_value.trim() : "";
  if (display) return stripApfPriceSuffix(display);
  if (typeof entry.value === "string") return stripApfPriceSuffix(entry.value.trim());
  if (typeof entry.value === "number" && Number.isFinite(entry.value)) {
    return String(entry.value);
  }
  if (typeof entry.value === "boolean") return entry.value ? "1" : "0";
  return "";
}

export type FinishKeyClass =
  | { kind: "slot"; slot: FinishSlot }
  | { kind: "rejected"; normalizedKey: string; use: string }
  | { kind: "ignored" };

export function classifyFinishKey(rawKey: string): FinishKeyClass {
  const key = normalizeFinishKey(rawKey);
  if ((FINISH_SLOTS as readonly string[]).includes(key)) {
    return { kind: "slot", slot: key as FinishSlot };
  }
  const alias = FINISH_KEY_ALIASES[key];
  if (alias !== undefined) return { kind: "slot", slot: alias };
  // Facing dropdown meta (attribute_pa_select-facing → select-facing) is informational.
  if (FACING_META_KEYS.has(key)) return { kind: "ignored" };
  const use = REJECTED_FINISH_KEYS[key];
  if (use !== undefined) return { kind: "rejected", normalizedKey: key, use };
  return { kind: "ignored" };
}

export function normalizeSku(value: string): string {
  return value.trim().toUpperCase();
}

export function skuPrefix(sku: string): string {
  const dash = sku.indexOf("-");
  return dash === -1 ? sku : sku.slice(0, dash);
}

/**
 * Map human / ACF frame labels onto Hub MET-* SKUs.
 * "Aluminum" / "Aluminium" → MET-ALUM; "Steel" → MET-STEEL.
 */
export function normalizeFrameMaterialValue(raw: string): string {
  const n = normalizeSku(raw).replace(/\s+/g, "-");
  if (
    n === "ALUMINUM" ||
    n === "ALUMINIUM" ||
    n === "ALU" ||
    n === "MET-ALUM" ||
    n === "MET-ALUMINUM" ||
    n === "MET-ALUMINIUM"
  ) {
    return MET_ALUM_SKU;
  }
  if (n === "STEEL" || n === "MET-STEEL" || n === "MET-STEEL-FRAME") {
    return MET_STEEL_SKU;
  }
  return n;
}

export function isSteelFrameMaterial(raw: string): boolean {
  return normalizeFrameMaterialValue(raw) === MET_STEEL_SKU;
}

export function isAluminumFrameMaterial(raw: string): boolean {
  return normalizeFrameMaterialValue(raw) === MET_ALUM_SKU;
}
