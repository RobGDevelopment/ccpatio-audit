/**
 * Shared Piece Type / Archetype registry for Filename Helper and + New Product.
 * Pure TypeScript — no I/O.
 */

import type { ProductArchetype } from "@/server/ecommerce/build-dims";
import type { SurfaceProfile } from "@/server/ecommerce/portal-readiness";

export type PieceTypeDef = {
  code: string;
  label: string;
  /** Default mint archetype for + New Product. */
  defaultArchetype: ProductArchetype;
  /** Default surface profile when minting from this piece. */
  defaultSurfaceProfile: SurfaceProfile;
  /** Hint for freight classing (LTL outdoor seating vs tabletop). */
  freightHint: "ltl_seating" | "ltl_table" | "parcel_accessory" | "special";
};

/** Custom piece codes: AAA or AAA-BBB (uppercase). */
export const CUSTOM_PIECE_CODE_RE = /^[A-Z]{3}(-[A-Z]{3})?$/;

export const CUSTOM_PIECE_CODE_OPTION = "__CUSTOM__" as const;

/**
 * Canonical outdoor patio piece types for FIN-* minting / SketchUp filenames.
 * Multi-token codes (ARM-SOF, DIN-BTH) are first-class.
 */
export const PIECE_TYPE_CATALOG: readonly PieceTypeDef[] = [
  // Sofas / sectionals
  {
    code: "ARM-SOF",
    label: "Armless Sofa",
    defaultArchetype: "sectional",
    defaultSurfaceProfile: "Cushion + Frame",
    freightHint: "ltl_seating",
  },
  {
    code: "LOV-SOF",
    label: "Loveseat",
    defaultArchetype: "seating",
    defaultSurfaceProfile: "Cushion + Frame",
    freightHint: "ltl_seating",
  },
  {
    code: "COR-SOF",
    label: "Corner Sofa",
    defaultArchetype: "sectional",
    defaultSurfaceProfile: "Cushion + Frame",
    freightHint: "ltl_seating",
  },
  {
    code: "SOF",
    label: "Sofa",
    defaultArchetype: "seating",
    defaultSurfaceProfile: "Cushion + Frame",
    freightHint: "ltl_seating",
  },
  // Dining
  {
    code: "DIN-BTH",
    label: "Dining Booth",
    /** Dining booth = outdoor seating family (cushion + frame, LTL). */
    defaultArchetype: "seating",
    defaultSurfaceProfile: "Cushion + Frame",
    freightHint: "ltl_seating",
  },
  {
    code: "DIN-BNC",
    label: "Dining Bench",
    defaultArchetype: "seating",
    defaultSurfaceProfile: "Cushion + Frame",
    freightHint: "ltl_seating",
  },
  {
    code: "DIN-TAB",
    label: "Dining Table",
    defaultArchetype: "table",
    defaultSurfaceProfile: "Dekton Tabletop + Frame",
    freightHint: "ltl_table",
  },
  {
    code: "DIN-TBL",
    label: "Dining Table (alt)",
    defaultArchetype: "table",
    defaultSurfaceProfile: "Dekton Tabletop + Frame",
    freightHint: "ltl_table",
  },
  {
    code: "DIN-CHA",
    label: "Dining Chair",
    defaultArchetype: "seating",
    defaultSurfaceProfile: "Cushion + Frame",
    freightHint: "ltl_seating",
  },
  // Tables
  {
    code: "TAB",
    label: "Table",
    defaultArchetype: "table",
    defaultSurfaceProfile: "Dekton Tabletop + Frame",
    freightHint: "ltl_table",
  },
  {
    code: "COF-TAB",
    label: "Coffee Table",
    defaultArchetype: "table",
    defaultSurfaceProfile: "Dekton Tabletop + Frame",
    freightHint: "ltl_table",
  },
  {
    code: "SID-TAB",
    label: "Side Table",
    defaultArchetype: "table",
    defaultSurfaceProfile: "Dekton Tabletop + Frame",
    freightHint: "ltl_table",
  },
  // Seating pieces
  {
    code: "CHA",
    label: "Chair",
    defaultArchetype: "seating",
    defaultSurfaceProfile: "Cushion + Frame",
    freightHint: "ltl_seating",
  },
  {
    code: "OTT",
    label: "Ottoman",
    defaultArchetype: "seating",
    defaultSurfaceProfile: "Cushion + Frame",
    freightHint: "ltl_seating",
  },
  {
    code: "CHS",
    label: "Chaise",
    defaultArchetype: "lounger",
    defaultSurfaceProfile: "Cushion + Frame",
    freightHint: "ltl_seating",
  },
  {
    code: "SWG",
    label: "Swing",
    defaultArchetype: "seating",
    defaultSurfaceProfile: "Cushion + Frame",
    freightHint: "ltl_seating",
  },
  {
    code: "BST",
    label: "Barstool",
    defaultArchetype: "seating",
    defaultSurfaceProfile: "Cushion + Frame",
    freightHint: "ltl_seating",
  },
  {
    code: "DAY",
    label: "Daybed",
    defaultArchetype: "daybed",
    defaultSurfaceProfile: "Cushion + Pillow + Frame",
    freightHint: "ltl_seating",
  },
  {
    code: "LNG",
    label: "Lounger",
    defaultArchetype: "lounger",
    defaultSurfaceProfile: "Cushion + Frame",
    freightHint: "ltl_seating",
  },
] as const;

/** Resolve Hub ProductArchetype for a piece code (defaults to seating). */
export function resolvePieceArchetype(code: string): ProductArchetype {
  return pieceTypeByCode(code)?.defaultArchetype ?? "seating";
}

export function pieceTypeByCode(code: string): PieceTypeDef | null {
  const upper = code.trim().toUpperCase();
  return PIECE_TYPE_CATALOG.find((p) => p.code === upper) ?? null;
}

export function validateCustomPieceCode(raw: string):
  | { ok: true; code: string }
  | { ok: false; error: string } {
  const code = raw.trim().toUpperCase();
  if (!CUSTOM_PIECE_CODE_RE.test(code)) {
    return {
      ok: false,
      error:
        'Custom piece code must match AAA or AAA-BBB (e.g. "DIN-BTH", "BNC").',
    };
  }
  return { ok: true, code };
}

/** Dropdown rows for Filename Helper / New Product (code + label). */
export const FILENAME_HELPER_PRODUCT_TYPES = PIECE_TYPE_CATALOG.map((p) => ({
  code: p.code,
  label: p.label,
}));

export function defaultSurfaceForPiece(code: string): SurfaceProfile {
  return (
    pieceTypeByCode(code)?.defaultSurfaceProfile ?? "Cushion + Frame"
  );
}
