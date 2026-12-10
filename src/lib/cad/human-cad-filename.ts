/**
 * Infer collection / piece type / clean title from human-readable CAD filenames
 * like "Bravada Dining Booth.glb". Pure — no I/O.
 */

import {
  FILENAME_HELPER_COLLECTIONS,
} from "@/server/ecommerce/sketchup-filename-minter";
import {
  PIECE_TYPE_CATALOG,
  type PieceTypeDef,
} from "@/server/ecommerce/piece-type-registry";

const METERS_TO_INCHES = 39.3701;

export type HumanCadInference = {
  sourceFilename: string;
  extension: "glb" | "skp" | "dae" | "unknown";
  stem: string;
  cleanStorefrontTitle: string;
  collectionCode: string | null;
  collectionLabel: string | null;
  pieceTypeCode: string | null;
  pieceTypeLabel: string | null;
  confidence: "high" | "medium" | "low";
};

function basenameOnly(filename: string): string {
  const cleaned = filename.replace(/\\/g, "/").trim();
  const slash = cleaned.lastIndexOf("/");
  return slash >= 0 ? cleaned.slice(slash + 1) : cleaned;
}

function stemAndExt(filename: string): { stem: string; extension: HumanCadInference["extension"] } {
  const base = basenameOnly(filename);
  const m = /\.(glb|skp|dae)$/i.exec(base);
  if (!m) {
    return { stem: base.replace(/\.[^.]+$/, ""), extension: "unknown" };
  }
  return {
    stem: base.slice(0, -m[0].length),
    extension: m[1]!.toLowerCase() as HumanCadInference["extension"],
  };
}

/** Title-case words for storefront display. */
export function toCleanStorefrontTitle(stem: string): string {
  return stem
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

function matchCollection(hay: string): { code: string; label: string } | null {
  const upper = hay.toUpperCase();
  // Prefer longer labels first (Waterfall before Water)
  const sorted = [...FILENAME_HELPER_COLLECTIONS].sort(
    (a, b) => b.label.length - a.label.length,
  );
  for (const c of sorted) {
    if (c.code === "ALL") continue;
    const labelBits = c.label.toUpperCase().split(/\s*\/\s*|\s+/);
    if (upper.includes(c.code)) {
      return { code: c.code, label: c.label.split(" / ")[0]! };
    }
    for (const bit of labelBits) {
      if (bit.length >= 3 && upper.includes(bit)) {
        return { code: c.code, label: c.label.split(" / ")[0]! };
      }
    }
  }
  return null;
}

function matchPieceType(hay: string): PieceTypeDef | null {
  const upper = hay.toUpperCase();
  // Prefer longer / multi-word labels
  const sorted = [...PIECE_TYPE_CATALOG].sort(
    (a, b) => b.label.length - a.label.length,
  );
  for (const p of sorted) {
    if (upper.includes(p.code.replace(/-/g, "")) || upper.includes(p.code)) {
      return p;
    }
    if (upper.includes(p.label.toUpperCase())) {
      return p;
    }
  }
  // Soft keyword aliases
  if (/\bDINING\s+BOOTH\b|\bBOOTH\b/.test(upper)) {
    return PIECE_TYPE_CATALOG.find((p) => p.code === "DIN-BTH") ?? null;
  }
  if (/\bDINING\s+BENCH\b|\bBENCH\b/.test(upper)) {
    return PIECE_TYPE_CATALOG.find((p) => p.code === "DIN-BNC") ?? null;
  }
  if (/\bDINING\s+TABLE\b/.test(upper)) {
    return PIECE_TYPE_CATALOG.find((p) => p.code === "DIN-TAB") ?? null;
  }
  if (/\bDINING\s+CHAIR\b/.test(upper)) {
    return PIECE_TYPE_CATALOG.find((p) => p.code === "DIN-CHA") ?? null;
  }
  return null;
}

export function inferHumanCadFilename(rawFilename: string): HumanCadInference {
  const sourceFilename = basenameOnly(rawFilename);
  const { stem, extension } = stemAndExt(sourceFilename);
  const title = toCleanStorefrontTitle(stem);
  const col = matchCollection(stem);
  const piece = matchPieceType(stem);

  let confidence: HumanCadInference["confidence"] = "low";
  if (col && piece) confidence = "high";
  else if (col || piece) confidence = "medium";

  return {
    sourceFilename,
    extension,
    stem,
    cleanStorefrontTitle: title,
    collectionCode: col?.code ?? null,
    collectionLabel: col?.label ?? null,
    pieceTypeCode: piece?.code ?? null,
    pieceTypeLabel: piece?.label ?? null,
    confidence,
  };
}

export function buildFinSkuFilename(input: {
  collectionCode: string;
  pieceTypeCode: string;
  widthIn: number;
  depthIn: number;
  extension?: "glb" | "skp" | "dae";
}): string {
  const col = input.collectionCode.trim().toUpperCase();
  const typ = input.pieceTypeCode.trim().toUpperCase();
  const w = Math.round(input.widthIn);
  const d = Math.round(input.depthIn);
  const ext = (input.extension ?? "glb").toLowerCase();
  return `FIN-${col}-${typ}-${w}X${d}.${ext}`;
}

export function metersToRoundedInches(meters: number): number {
  return Math.max(1, Math.round(meters * METERS_TO_INCHES));
}

export { METERS_TO_INCHES };
