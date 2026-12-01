/**
 * CAD three-hash lineage helpers (Phase B).
 * - source_sha256: raw uploaded bytes (stored as cad_asset_revisions.file_sha256)
 * - geometry_digest: RFC 8785 digest of sorted quantized (1/64 in) part measurements
 * - bom_digest: RFC 8785 digest of canonical sorted BOM lines + extractor_version
 *
 * Pure module — no DB / network / ledger-mode I/O.
 */

import { createHash } from "node:crypto";

export const CAD_EXTRACTOR_VERSION = "cad-cutlist-v1";
export const CAD_STOCK_TABLE_VERSION = "stocked-sections-v1";
export const BOM_STALE_REASON_DIMENSIONS_CHANGED_WITHOUT_CAD =
  "dimensions_changed_without_cad" as const;

const QUANTUM_IN = 1 / 64;

export type GeometryPartMeasurement = {
  nodeName?: string | null;
  path?: string[] | null;
  partClass: string;
  longPointIn?: number | null;
  shortPointIn?: number | null;
  miterDegA?: number | null;
  miterDegB?: number | null;
  sectionMajorIn?: number | null;
  sectionMinorIn?: number | null;
  stockCode?: string | null;
  mirrored?: boolean | null;
  provenance?: string | null;
};

export type CadBomLineCanonical = {
  lineOrder: number;
  partClass: string;
  stockCode: string | null;
  materialName: string | null;
  quantity: number;
  unit: string;
  longPointIn: number | null;
  shortPointIn: number | null;
  miterDegA: number | null;
  miterDegB: number | null;
  miterFace: string | null;
  handedness: string | null;
  notes: string | null;
  reviewRequired: boolean;
  flags: Record<string, unknown>;
};

/** Quantize inches to 1/64" so float noise / camera re-exports do not drift digests. */
export function quantizeInch64(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  return Math.round(value / QUANTUM_IN) * QUANTUM_IN;
}

/**
 * RFC 8785 JSON Canonicalization Scheme (JCS) subset for plain JSON values.
 * Object keys sorted by UTF-16 code units; no insignificant whitespace.
 */
export function canonicalizeRfc8785(value: unknown): string {
  return serializeJcs(value);
}

export function sha256HexOfCanonicalJson(value: unknown): string {
  return createHash("sha256").update(canonicalizeRfc8785(value), "utf8").digest("hex");
}

/** source_sha256 of raw uploaded bytes. */
export function computeSourceSha256(bytes: ArrayBuffer | Uint8Array | Buffer): string {
  const buf = Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes);
  return createHash("sha256").update(buf).digest("hex");
}

export function buildGeometryDigestPayload(
  parts: readonly GeometryPartMeasurement[],
): Record<string, unknown> {
  const normalized = parts.map((p, idx) => {
    const pathKey = Array.isArray(p.path) ? p.path.join("/") : "";
    return {
      sortKey: `${pathKey}\0${p.nodeName ?? ""}\0${idx}`,
      nodeName: p.nodeName ?? null,
      path: Array.isArray(p.path) ? [...p.path] : [],
      partClass: p.partClass,
      longPointIn: quantizeInch64(p.longPointIn),
      shortPointIn: quantizeInch64(p.shortPointIn),
      miterDegA: quantizeInch64(p.miterDegA),
      miterDegB: quantizeInch64(p.miterDegB),
      sectionMajorIn: quantizeInch64(p.sectionMajorIn),
      sectionMinorIn: quantizeInch64(p.sectionMinorIn),
      stockCode: p.stockCode ?? null,
      mirrored: Boolean(p.mirrored),
      provenance: p.provenance ?? null,
    };
  });
  normalized.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
  return {
    quantumIn: QUANTUM_IN,
    parts: normalized.map(({ sortKey: _s, ...rest }) => rest),
  };
}

export function computeGeometryDigest(
  parts: readonly GeometryPartMeasurement[],
): string {
  return sha256HexOfCanonicalJson(buildGeometryDigestPayload(parts));
}

export function buildBomDigestPayload(input: {
  lines: readonly CadBomLineCanonical[];
  extractorVersion?: string | null;
  stockTableVersion?: string | null;
}): Record<string, unknown> {
  const lines = [...input.lines]
    .map((line) => ({
      lineOrder: line.lineOrder,
      partClass: line.partClass,
      stockCode: line.stockCode,
      materialName: line.materialName,
      quantity: line.quantity,
      unit: line.unit,
      longPointIn: quantizeInch64(line.longPointIn),
      shortPointIn: quantizeInch64(line.shortPointIn),
      miterDegA: quantizeInch64(line.miterDegA),
      miterDegB: quantizeInch64(line.miterDegB),
      miterFace: line.miterFace,
      handedness: line.handedness,
      notes: line.notes,
      reviewRequired: Boolean(line.reviewRequired),
      flags: canonicalizeFlags(line.flags),
    }))
    .sort((a, b) => {
      if (a.lineOrder !== b.lineOrder) return a.lineOrder - b.lineOrder;
      const ak = `${a.partClass}|${a.stockCode ?? ""}|${a.longPointIn ?? ""}`;
      const bk = `${b.partClass}|${b.stockCode ?? ""}|${b.longPointIn ?? ""}`;
      return ak < bk ? -1 : ak > bk ? 1 : 0;
    });

  return {
    extractorVersion: input.extractorVersion ?? CAD_EXTRACTOR_VERSION,
    stockTableVersion: input.stockTableVersion ?? CAD_STOCK_TABLE_VERSION,
    lines,
  };
}

export function computeBomDigest(input: {
  lines: readonly CadBomLineCanonical[];
  extractorVersion?: string | null;
  stockTableVersion?: string | null;
}): string {
  return sha256HexOfCanonicalJson(buildBomDigestPayload(input));
}

export function computeLineDigest(line: Omit<CadBomLineCanonical, "lineOrder"> & {
  lineOrder?: number;
}): string {
  return sha256HexOfCanonicalJson({
    partClass: line.partClass,
    stockCode: line.stockCode,
    materialName: line.materialName,
    quantity: line.quantity,
    unit: line.unit,
    longPointIn: quantizeInch64(line.longPointIn),
    shortPointIn: quantizeInch64(line.shortPointIn),
    miterDegA: quantizeInch64(line.miterDegA),
    miterDegB: quantizeInch64(line.miterDegB),
    miterFace: line.miterFace,
    handedness: line.handedness,
    notes: line.notes,
    reviewRequired: Boolean(line.reviewRequired),
    flags: canonicalizeFlags(line.flags),
  });
}

/** Map Phase A InstanceHit-like rows into flat BOM line payloads. */
export function bomLinesFromGeometryParts(
  parts: readonly GeometryPartMeasurement[],
  opts?: { materialName?: string | null },
): CadBomLineCanonical[] {
  const materialName = opts?.materialName ?? null;
  return parts.map((p, idx) => {
    const reviewRequired =
      p.partClass === "unknown_review" ||
      p.provenance === "needs_review" ||
      p.partClass === "organic_cushion";
    const line: CadBomLineCanonical = {
      lineOrder: idx,
      partClass: p.partClass,
      stockCode: p.stockCode ?? null,
      materialName,
      quantity: 1,
      unit: "ea",
      longPointIn: quantizeInch64(p.longPointIn),
      shortPointIn: quantizeInch64(p.shortPointIn),
      miterDegA: quantizeInch64(p.miterDegA),
      miterDegB: quantizeInch64(p.miterDegB),
      miterFace: null,
      handedness: p.mirrored ? "mirrored" : "standard",
      notes: p.nodeName ?? null,
      reviewRequired,
      flags: {
        provenance: p.provenance ?? null,
        path: Array.isArray(p.path) ? p.path : [],
      },
    };
    return line;
  });
}

export function bomLinesFromExtractedJson(
  extracted: Record<string, unknown> | null | undefined,
): CadBomLineCanonical[] {
  if (!extracted || typeof extracted !== "object") return [];
  const rawLines = Array.isArray(extracted.lines)
    ? extracted.lines
    : Array.isArray(extracted.cutList)
      ? extracted.cutList
      : Array.isArray(extracted.cut_list)
        ? extracted.cut_list
        : [];

  const out: CadBomLineCanonical[] = [];
  rawLines.forEach((row, idx) => {
    if (!row || typeof row !== "object") return;
    const r = row as Record<string, unknown>;
    const partClass = String(
      r.partClass ?? r.part_class ?? r.classification ?? r.profile ?? "unknown_review",
    );
    const quantityRaw = Number(r.quantity ?? r.qtyEa ?? r.qty ?? 1);
    const line: CadBomLineCanonical = {
      lineOrder: Number.isFinite(Number(r.lineOrder ?? r.line_order ?? r.line_index))
        ? Number(r.lineOrder ?? r.line_order ?? r.line_index)
        : idx,
      partClass,
      stockCode:
        typeof r.stockCode === "string"
          ? r.stockCode
          : typeof r.stock_code === "string"
            ? r.stock_code
            : typeof r.profileCode === "string"
              ? r.profileCode
              : null,
      materialName:
        typeof r.materialName === "string"
          ? r.materialName
          : typeof r.material === "string"
            ? r.material
            : null,
      quantity: Number.isFinite(quantityRaw) && quantityRaw > 0 ? quantityRaw : 1,
      unit: typeof r.unit === "string" && r.unit.trim() ? r.unit : "ea",
      longPointIn: quantizeInch64(
        numOrNull(r.longPointIn ?? r.long_point_in ?? r.lengthIn ?? r.length),
      ),
      shortPointIn: quantizeInch64(numOrNull(r.shortPointIn ?? r.short_point_in)),
      miterDegA: quantizeInch64(
        numOrNull(r.miterDegA ?? r.miter_deg_a ?? r.end_a_deg ?? r.endA),
      ),
      miterDegB: quantizeInch64(
        numOrNull(r.miterDegB ?? r.miter_deg_b ?? r.end_b_deg ?? r.endB),
      ),
      miterFace: typeof r.miterFace === "string" ? r.miterFace : typeof r.miter_face === "string" ? r.miter_face : null,
      handedness:
        typeof r.handedness === "string"
          ? r.handedness
          : typeof r.mirrored_hand === "string"
            ? r.mirrored_hand
            : r.mirrored === true
              ? "mirrored"
              : "standard",
      notes: typeof r.notes === "string" ? r.notes : typeof r.sourceName === "string" ? r.sourceName : null,
      reviewRequired: Boolean(r.reviewRequired ?? r.review_required ?? partClass === "unknown_review"),
      flags: typeof r.flags === "object" && r.flags && !Array.isArray(r.flags)
        ? (r.flags as Record<string, unknown>)
        : {},
    };
    out.push(line);
  });
  return out;
}

export type DigestBoundApprovalInput = {
  revisionBomStatus: "pending" | "approved" | "rejected";
  revisionBomDigest: string | null | undefined;
  reviewedBomDigest: string | null | undefined;
  /** When a newer revision superseded this one. */
  supersededByNewerRevision?: boolean;
  extractedBomPresent?: boolean;
};

/**
 * Digest-bound BOM approval gate. Rejects stale digests / superseded revisions.
 */
export function evaluateDigestBoundBomApproval(
  input: DigestBoundApprovalInput,
): { ok: true } | { ok: false; code: "conflict" | "invalid"; reason: string } {
  if (input.revisionBomStatus === "approved") {
    return {
      ok: false,
      code: "invalid",
      reason: "Cut list / BOM already approved for this revision (immutable).",
    };
  }
  if (input.revisionBomStatus === "rejected") {
    return {
      ok: false,
      code: "invalid",
      reason: "Cut list / BOM was rejected — upload a new revision first.",
    };
  }
  if (input.extractedBomPresent === false) {
    return {
      ok: false,
      code: "invalid",
      reason: "No extracted aluminum tube cut list is staged yet for this revision.",
    };
  }
  const expected = normalizeDigest(input.revisionBomDigest);
  const reviewed = normalizeDigest(input.reviewedBomDigest);
  if (!reviewed) {
    return {
      ok: false,
      code: "invalid",
      reason: "BOM approval requires the reviewed bom_digest.",
    };
  }
  if (!expected) {
    return {
      ok: false,
      code: "conflict",
      reason:
        "Revision has no bom_digest — re-extract the cut list before approving.",
    };
  }
  if (expected !== reviewed) {
    return {
      ok: false,
      code: "conflict",
      reason:
        "BOM digest conflict: the cut list changed since review (or a newer revision superseded it). Re-open the review queue and approve the current bom_digest.",
    };
  }
  if (input.supersededByNewerRevision) {
    return {
      ok: false,
      code: "conflict",
      reason:
        "This revision was superseded by a newer CAD upload. Approve the latest revision instead.",
    };
  }
  return { ok: true };
}

export function shouldMarkBomStaleOnDimensionEdit(input: {
  dimensionsChanged: boolean;
  hasActiveApprovedBom: boolean;
  matchingNewCadGeometryDigest?: string | null;
}): boolean {
  if (!input.dimensionsChanged || !input.hasActiveApprovedBom) return false;
  // A matching fresh CAD geometry digest means geometry was re-verified with the dims.
  if (input.matchingNewCadGeometryDigest && input.matchingNewCadGeometryDigest.trim()) {
    return false;
  }
  return true;
}

export function buildStaleBomAuditTransition(input: {
  revisionId: string;
  canonicalSku: string;
  beforeStale: boolean;
  beforeReason: string | null;
  afterReason?: string;
}): {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  reason: string;
} {
  const reason = input.afterReason ?? BOM_STALE_REASON_DIMENSIONS_CHANGED_WITHOUT_CAD;
  return {
    reason,
    before: {
      cad_asset_revision: {
        id: input.revisionId,
        canonical_sku: input.canonicalSku,
        bom_stale: input.beforeStale,
        bom_stale_reason: input.beforeReason,
      },
    },
    after: {
      cad_asset_revision: {
        id: input.revisionId,
        canonical_sku: input.canonicalSku,
        bom_stale: true,
        bom_stale_reason: reason,
      },
    },
  };
}

export function buildKatanaDigestTransition(input: {
  revisionId: string;
  canonicalSku: string;
  beforePushed: string | null;
  beforeReadback: string | null;
  pushedDigest: string;
  readbackDigest: string;
}): {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
} {
  return {
    before: {
      cad_asset_revision: {
        id: input.revisionId,
        canonical_sku: input.canonicalSku,
        katana_pushed_digest: input.beforePushed,
        katana_readback_digest: input.beforeReadback,
      },
    },
    after: {
      cad_asset_revision: {
        id: input.revisionId,
        canonical_sku: input.canonicalSku,
        katana_pushed_digest: input.pushedDigest,
        katana_readback_digest: input.readbackDigest,
      },
    },
  };
}

function normalizeDigest(value: string | null | undefined): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/^sha256:/i, "");
}

function numOrNull(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function canonicalizeFlags(flags: Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!flags || typeof flags !== "object") return {};
  const keys = Object.keys(flags).sort();
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = flags[k] ?? null;
  return out;
}

function serializeJcs(value: unknown): string {
  if (value === null) return "null";
  if (value === true) return "true";
  if (value === false) return "false";
  const t = typeof value;
  if (t === "number") {
    if (!Number.isFinite(value as number)) {
      throw new TypeError("RFC 8785 rejects NaN/Infinity");
    }
    // ES Number.toString rules; normalize -0 → 0
    const n = Object.is(value, -0) ? 0 : (value as number);
    return String(n);
  }
  if (t === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => serializeJcs(v ?? null)).join(",")}]`;
  }
  if (t === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const body = keys
      .filter((k) => obj[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${serializeJcs(obj[k] ?? null)}`)
      .join(",");
    return `{${body}}`;
  }
  throw new TypeError(`RFC 8785 unsupported type: ${t}`);
}
