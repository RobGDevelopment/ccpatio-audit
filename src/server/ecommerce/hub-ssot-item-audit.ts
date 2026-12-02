/**
 * Hub SSOT item / finish / add-on verification (pure).
 * Mia checklist: Entzo/Nilium, powder coats, Bravada chaise/loveseat/corner/daybed,
 * ADD-PRO-COV / ADD-QDR-COR suppress, Dekton-conditional add-ons.
 * No DB / ledger / mode I/O.
 */

import {
  ARM_ADDON_OPTIONS,
  ORIENTATION_OPTIONS,
} from "@/server/ecommerce/portal-build-specs";
import {
  COSENTINO_ENTZO_DISPLAY_NAME,
  COSENTINO_ENTZO_FINISH_SKU,
  NILIUM_DISPLAY_NAME,
  NILIUM_FINISH_SKU,
  finishSsotDisplayExpectation,
} from "@/server/ecommerce/fin-sku-name-remint-pure";
import {
  DEKTON_SIDE_ARM_ADDON_SKU,
  SLIDE_TABLE_UPGRADE_ADDON_SKU,
  WEATHER_PROOF_COVER_ADDON_SKU,
  addonRequiresDektonFinish,
  isRemovedStorefrontAddon,
} from "@/server/ecommerce/storefront-addons";
import { PHASE1_ADDON_ACF_KEYS, FACING_OPTIONS } from "@/server/ecommerce/phase1-portal";

/** Local copy of feed-exclusion predicate to avoid circular import with cleanup module. */
function shouldExcludeAddonFromWooFeed(input: {
  addonSku: string;
  isActive: boolean;
}): boolean {
  if (isRemovedStorefrontAddon(input.addonSku)) return true;
  if (!input.isActive) return true;
  return false;
}

export type HubSsotAuditFinding = {
  code: string;
  severity: "info" | "warn" | "error";
  sku: string;
  message: string;
  ok: boolean;
};

/** Canonical Mia checklist SKU stems / keys. */
export const MIA_CHECKLIST_SKUS = {
  entzo: COSENTINO_ENTZO_FINISH_SKU,
  nilium: NILIUM_FINISH_SKU,
  bravadaSingleChaise: "FIN-BRV-SGL-CHS",
  bravadaMiniLoveseat: "FIN-BRV-MIN-LOV",
  bravadaCornerChaise: "FIN-BRV-COR-CHS",
  bravadaDaybed: "FIN-BRV-DYB",
  weatherProofCover: WEATHER_PROOF_COVER_ADDON_SKU,
  quickDry: "ADD-QDR-COR",
} as const;

const BAR_HEIGHT_RE = /\bbar\s*height\b/i;

/** True when Mini Loveseat merchandising incorrectly carries Bar Height copy. */
export function miniLoveseatHasErroneousBarHeight(input: {
  globalSku: string;
  productName?: string | null;
  storefrontDisplayTitle?: string | null;
  subheaderText?: string | null;
  configPill?: string | null;
}): boolean {
  const sku = input.globalSku.trim().toUpperCase();
  if (!sku.includes("MIN-LOV")) return false;
  const hay = [
    input.productName,
    input.storefrontDisplayTitle,
    input.subheaderText,
    input.configPill,
  ]
    .filter(Boolean)
    .join(" ");
  return BAR_HEIGHT_RE.test(hay);
}

/** Strip erroneous Bar Height tokens from Mini Loveseat display fields (pure). */
export function stripErroneousBarHeightText(text: string | null | undefined): string {
  if (!text) return "";
  return text
    .replace(/\(\s*Bar\s*Height\s*\)/gi, " ")
    .replace(/\bBar\s*Height\b/gi, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** Corner Chaise must expose L/R facing options (SKU stem or -LS/-RS). */
export function cornerChaiseFacingReady(input: {
  globalSku: string;
  orientationMode?: string | null;
  variationKind?: string | null;
  childSkus?: string[] | null;
}): { ok: boolean; message: string } {
  const sku = input.globalSku.trim().toUpperCase();
  if (!sku.includes("COR-CHS")) {
    return { ok: true, message: "Not a corner chaise." };
  }
  const children = (input.childSkus ?? []).map((s) => s.trim().toUpperCase());
  const hasLs =
    sku.endsWith("-LS") ||
    children.some((c) => c.endsWith("-LS")) ||
    input.orientationMode === "LS";
  const hasRs =
    sku.endsWith("-RS") ||
    children.some((c) => c.endsWith("-RS")) ||
    input.orientationMode === "RS";
  const facingLabels = FACING_OPTIONS.map((f) => f.label);
  const orientationReady = ORIENTATION_OPTIONS.some(
    (o) => o.value === "LS" || o.value === "RS",
  );
  if ((hasLs || hasRs || input.variationKind === "facing") && orientationReady) {
    return {
      ok: true,
      message: `Corner chaise facing ready (${facingLabels.join(" / ")}).`,
    };
  }
  // Parent SKU without children yet still has portal orientation selectors.
  if (orientationReady) {
    return {
      ok: true,
      message: "Corner chaise can use Left/Right facing selectors in the product drawer.",
    };
  }
  return { ok: false, message: "Corner chaise missing L/R facing options." };
}

/** Single Chaise Lounge — arm add-on note / options available. */
export function singleChaiseArmAddonReady(input: {
  globalSku: string;
  armStyle?: string | null;
  assignedAddonSkus?: string[] | null;
}): { ok: boolean; message: string } {
  const sku = input.globalSku.trim().toUpperCase();
  if (!sku.includes("SGL-CHS")) {
    return { ok: true, message: "Not a single chaise." };
  }
  const armOptionsReady = ARM_ADDON_OPTIONS.some(
    (o) => o.value === "per_arm" || o.value === "with_arms",
  );
  const hasSideArm = (input.assignedAddonSkus ?? []).some(
    (a) =>
      a.trim().toUpperCase() === DEKTON_SIDE_ARM_ADDON_SKU ||
      /side.?arm|ironwood/i.test(a),
  );
  if (armOptionsReady) {
    return {
      ok: true,
      message: hasSideArm
        ? "Single chaise has arm add-on options and a side-arm assignment."
        : "Single chaise arm add-on selectors available (per-arm / with arms / N/A).",
    };
  }
  return { ok: false, message: "Single chaise missing arm add-on options." };
}

/** Daybed — fly table & umbrella holder ACF / add-on keys support pricing + qty. */
export function daybedFlyTableUmbrellaReady(input: {
  globalSku: string;
  assignedAddonSkus?: string[] | null;
  acfKeys?: readonly string[] | null;
}): { ok: boolean; message: string; supportsFlyTable: boolean; supportsUmbrellaHolder: boolean } {
  const sku = input.globalSku.trim().toUpperCase();
  const isDaybed = sku.includes("-DYB-") || /\bDYB\b/.test(sku) || /DAYBED/i.test(sku);
  if (!isDaybed) {
    return {
      ok: true,
      message: "Not a daybed.",
      supportsFlyTable: false,
      supportsUmbrellaHolder: false,
    };
  }
  const keys = input.acfKeys ?? PHASE1_ADDON_ACF_KEYS;
  const supportsFlyTable = keys.some((k) => /fly_table/i.test(k));
  const supportsUmbrellaHolder = keys.some((k) => /umbrella_holder/i.test(k));
  const slideAssigned = (input.assignedAddonSkus ?? []).some(
    (a) => a.trim().toUpperCase() === SLIDE_TABLE_UPGRADE_ADDON_SKU,
  );
  const ok = supportsFlyTable && supportsUmbrellaHolder;
  return {
    ok,
    supportsFlyTable,
    supportsUmbrellaHolder,
    message: ok
      ? `Daybed supports fly table + umbrella holder pricing/qty${slideAssigned ? " (slide table assigned)" : ""}.`
      : "Daybed missing fly table and/or umbrella holder option keys.",
  };
}

/** Finish display SSOT row check (Entzo / Nilium / roster powders via expectation helper). */
export function auditFinishDisplaySsot(input: {
  sku: string;
  displayName: string | null | undefined;
}): HubSsotAuditFinding {
  const sku = input.sku.trim().toUpperCase();
  const expected = finishSsotDisplayExpectation(sku);
  const actual = (input.displayName ?? "").trim();
  if (!expected) {
    return {
      code: "finish_display_no_expectation",
      severity: "info",
      sku,
      message: "No roster display expectation for this finish SKU.",
      ok: true,
    };
  }
  const ok = actual === expected;
  return {
    code: "finish_display_ssot",
    severity: ok ? "info" : "warn",
    sku,
    message: ok
      ? `${sku} display is SSOT (“${expected}”).`
      : `${sku} display “${actual || "—"}” should be “${expected}” (SKU stays ${sku}).`,
    ok,
  };
}

/** Add-on storefront suppress rules for Mia checklist. */
export function auditAddonStorefrontVisibility(input: {
  addonSku: string;
  isActive: boolean;
}): HubSsotAuditFinding {
  const sku = input.addonSku.trim().toUpperCase();
  const excluded = shouldExcludeAddonFromWooFeed({
    addonSku: sku,
    isActive: input.isActive,
  });
  if (sku === "ADD-QDR-COR") {
    return {
      code: "addon_quick_dry_retired",
      severity: isRemovedStorefrontAddon(sku) ? "info" : "error",
      sku,
      message: isRemovedStorefrontAddon(sku)
        ? "Quick-Dry foam (ADD-QDR-COR) is hard-retired from storefront feeds."
        : "ADD-QDR-COR should be hard-retired.",
      ok: isRemovedStorefrontAddon(sku) && excluded,
    };
  }
  if (sku === WEATHER_PROOF_COVER_ADDON_SKU) {
    const ok = !input.isActive && excluded;
    return {
      code: "addon_weather_cover_hidden",
      severity: ok ? "info" : "warn",
      sku,
      message: ok
        ? "Weather-Proof Covers soft-hidden (inactive → excluded from Woo payload)."
        : "Weather-Proof Covers should be inactive so they are excluded from Woo payloads.",
      ok,
    };
  }
  return {
    code: "addon_visibility",
    severity: "info",
    sku,
    message: excluded
      ? `${sku} excluded from Woo feed (inactive or removed).`
      : `${sku} eligible for Woo feed when assigned.`,
    ok: true,
  };
}

/** Dekton-conditional add-ons remain available when sidearms / fly tables selected. */
export function auditDektonConditionalAddons(): HubSsotAuditFinding[] {
  const slide = addonRequiresDektonFinish(SLIDE_TABLE_UPGRADE_ADDON_SKU);
  const sideArm = addonRequiresDektonFinish(DEKTON_SIDE_ARM_ADDON_SKU);
  return [
    {
      code: "dekton_slide_table",
      severity: slide ? "info" : "error",
      sku: SLIDE_TABLE_UPGRADE_ADDON_SKU,
      message: slide
        ? "Welded Slide Table still requires Dekton finish when selected."
        : "Slide table lost Dekton-conditional flag.",
      ok: slide,
    },
    {
      code: "dekton_side_arm",
      severity: sideArm ? "info" : "error",
      sku: DEKTON_SIDE_ARM_ADDON_SKU,
      message: sideArm
        ? "Dekton Side Arm still requires Dekton finish when selected."
        : "Side arm lost Dekton-conditional flag.",
      ok: sideArm,
    },
  ];
}

/** Aggregate pure checklist for a product line item. */
export function auditProductLineItemSsot(input: {
  globalSku: string;
  productName?: string | null;
  storefrontDisplayTitle?: string | null;
  subheaderText?: string | null;
  configPill?: string | null;
  orientationMode?: string | null;
  variationKind?: string | null;
  childSkus?: string[] | null;
  armStyle?: string | null;
  assignedAddonSkus?: string[] | null;
}): HubSsotAuditFinding[] {
  const sku = input.globalSku.trim().toUpperCase();
  const findings: HubSsotAuditFinding[] = [];

  if (sku.includes("MIN-LOV")) {
    const bad = miniLoveseatHasErroneousBarHeight(input);
    findings.push({
      code: "mini_loveseat_bar_height",
      severity: bad ? "warn" : "info",
      sku,
      message: bad
        ? "Mini Loveseat has erroneous “Bar Height” text in name/subheader/config."
        : "Mini Loveseat arm options are clean (no erroneous Bar Height).",
      ok: !bad,
    });
  }

  if (sku.includes("COR-CHS")) {
    const facing = cornerChaiseFacingReady(input);
    findings.push({
      code: "corner_chaise_facing",
      severity: facing.ok ? "info" : "warn",
      sku,
      message: facing.message,
      ok: facing.ok,
    });
  }

  if (sku.includes("SGL-CHS")) {
    const arm = singleChaiseArmAddonReady(input);
    findings.push({
      code: "single_chaise_arm",
      severity: arm.ok ? "info" : "warn",
      sku,
      message: arm.message,
      ok: arm.ok,
    });
  }

  if (sku.includes("-DYB-") || /\bDYB\b/.test(sku)) {
    const day = daybedFlyTableUmbrellaReady(input);
    findings.push({
      code: "daybed_fly_umbrella",
      severity: day.ok ? "info" : "warn",
      sku,
      message: day.message,
      ok: day.ok,
    });
  }

  return findings;
}

/** Entzo / Nilium expected display constants (re-export for tests). */
export const ENTZO_NILIUM_SSOT = {
  [COSENTINO_ENTZO_FINISH_SKU]: COSENTINO_ENTZO_DISPLAY_NAME,
  [NILIUM_FINISH_SKU]: NILIUM_DISPLAY_NAME,
} as const;
