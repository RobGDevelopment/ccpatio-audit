/**
 * PR-03 — Owner-approved Katana supplier -> QBO vendor + expense account map loader & validator.
 *
 * Fail-closed invariants:
 *  - Missing supplier ID, unmapped supplier, malformed map row, or unapplied table (`42P01`)
 *    never throws an unhandled crash or silently falls back to unapproved data; callers park
 *    the bill row as `supplier_unmapped`.
 *  - Zero external HTTP calls (no Katana, no QBO imports).
 */

import { eq } from "drizzle-orm";
import { logStructured } from "@/lib/log/structured";
import type { MiddlewareDb } from "@/server/db/client";
import { katana_supplier_vendor_map } from "@/server/db/schema";

export const QBO_VENDOR_ID_RE = /^[1-9]\d{0,11}$/;
export const QBO_ACCOUNT_ID_RE = /^\d+$/;

export type SupplierVendorMapEntry = {
  katanaSupplierId: string;
  supplierName: string;
  qboVendorId: string;
  qboAccountId: string;
  approvedBy: string;
  approvedAt: Date;
};

export type SupplierVendorMapInputRow = {
  katanaSupplierId: string;
  supplierName: string;
  qboVendorId: string;
  qboAccountId: string;
  approvedBy: string;
};

export type SupplierVendorLookupResult =
  | { status: "mapped"; entry: SupplierVendorMapEntry }
  | { status: "unmapped"; reason: string }
  | { status: "table_unavailable"; reason: string };

export function validateSupplierVendorMapRow(
  raw: Partial<SupplierVendorMapInputRow>,
): { ok: true; row: SupplierVendorMapInputRow } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const katanaSupplierId = String(raw.katanaSupplierId ?? "").trim();
  const supplierName = String(raw.supplierName ?? "").trim();
  const qboVendorId = String(raw.qboVendorId ?? "").trim();
  const qboAccountId = String(raw.qboAccountId ?? "").trim();
  const approvedBy = String(raw.approvedBy ?? "").trim();

  if (!katanaSupplierId) {
    errors.push("katana_supplier_id is required");
  }
  if (!supplierName) {
    errors.push("supplier_name is required");
  }
  if (!QBO_VENDOR_ID_RE.test(qboVendorId)) {
    errors.push(
      `qbo_vendor_id "${qboVendorId}" must be a positive numeric QuickBooks Vendor Id (1..12 digits)`,
    );
  }
  if (!QBO_ACCOUNT_ID_RE.test(qboAccountId)) {
    errors.push(
      `qbo_account_id "${qboAccountId}" must be a numeric QuickBooks Account Id`,
    );
  }
  if (!approvedBy) {
    errors.push("approved_by is required");
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    row: {
      katanaSupplierId,
      supplierName,
      qboVendorId,
      qboAccountId,
      approvedBy,
    },
  };
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

const REQUIRED_CSV_HEADERS = [
  "katana_supplier_id",
  "supplier_name",
  "qbo_vendor_id",
  "qbo_account_id",
] as const;

export type ParsedSupplierVendorMapCsv = {
  rows: SupplierVendorMapInputRow[];
  errors: string[];
};

/**
 * Pure CSV loader/validator for owner-approved supplier map rows.
 * Required columns: `katana_supplier_id,supplier_name,qbo_vendor_id,qbo_account_id`
 * Optional column: `approved_by` (overridden when CLI `--approved-by` is supplied).
 */
export function parseSupplierVendorMapCsv(
  csvText: string,
  defaultApprovedBy: string,
): ParsedSupplierVendorMapCsv {
  const errors: string[] = [];
  const rows: SupplierVendorMapInputRow[] = [];

  const normalized = csvText.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const rawLines = normalized.split("\n");

  let headerIdx = -1;
  for (let i = 0; i < rawLines.length; i += 1) {
    const trimmed = rawLines[i]!.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    headerIdx = i;
    break;
  }

  if (headerIdx < 0) {
    return { rows: [], errors: ["CSV file is empty"] };
  }

  const headers = parseCsvLine(rawLines[headerIdx]!).map((h) => h.toLowerCase());
  const colIndex = new Map<string, number>();
  headers.forEach((name, idx) => colIndex.set(name, idx));

  for (const required of REQUIRED_CSV_HEADERS) {
    if (!colIndex.has(required)) {
      errors.push(`Missing required CSV header "${required}"`);
    }
  }
  if (errors.length > 0) {
    return { rows: [], errors };
  }

  const seenSupplierIds = new Set<string>();
  const approvedByOverride = defaultApprovedBy.trim();

  for (let i = headerIdx + 1; i < rawLines.length; i += 1) {
    const trimmed = rawLines[i]!.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const cols = parseCsvLine(rawLines[i]!);
    const get = (name: string): string => {
      const idx = colIndex.get(name);
      return idx !== undefined ? (cols[idx] ?? "").trim() : "";
    };

    const validated = validateSupplierVendorMapRow({
      katanaSupplierId: get("katana_supplier_id"),
      supplierName: get("supplier_name"),
      qboVendorId: get("qbo_vendor_id"),
      qboAccountId: get("qbo_account_id"),
      approvedBy: approvedByOverride || get("approved_by"),
    });

    if (!validated.ok) {
      errors.push(`Line ${i + 1}: ${validated.errors.join("; ")}`);
      continue;
    }

    if (seenSupplierIds.has(validated.row.katanaSupplierId)) {
      errors.push(
        `Line ${i + 1}: duplicate katana_supplier_id "${validated.row.katanaSupplierId}"`,
      );
      continue;
    }
    seenSupplierIds.add(validated.row.katanaSupplierId);
    rows.push(validated.row);
  }

  if (rows.length === 0 && errors.length === 0) {
    errors.push("CSV contains zero supplier mapping rows");
  }

  return { rows, errors };
}

function readPgErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const rec = error as { code?: unknown; cause?: unknown };
  if (typeof rec.code === "string" && rec.code) return rec.code;
  if (rec.cause && typeof rec.cause === "object") {
    const causeCode = (rec.cause as { code?: unknown }).code;
    if (typeof causeCode === "string" && causeCode) return causeCode;
  }
  return null;
}

function readPgErrorMessage(error: unknown): string {
  if (!error) return "";
  if (error instanceof Error) {
    const causeMsg =
      error.cause instanceof Error
        ? error.cause.message
        : typeof error.cause === "string"
          ? error.cause
          : "";
    return `${error.message} ${causeMsg}`.trim();
  }
  return String(error);
}

export function isSupplierMapTableMissingError(error: unknown): boolean {
  const code = readPgErrorCode(error);
  if (code === "42P01") return true;
  const msg = readPgErrorMessage(error);
  return /relation\s+["']?(?:public\.)?katana_supplier_vendor_map["']?\s+does not exist/i.test(
    msg,
  );
}

/**
 * Looks up a Katana supplier in the owner-approved `katana_supplier_vendor_map` table.
 * Live-DB safety: if migration `0091` has not yet been applied (`42P01`), returns
 * `{ status: "table_unavailable", reason }` so the lane fails closed cleanly without
 * crashing Katana webhook intake or unrelated lanes.
 */
export async function lookupSupplierVendorMapping(
  db: MiddlewareDb,
  katanaSupplierId: number | string | null | undefined,
): Promise<SupplierVendorLookupResult> {
  const key =
    katanaSupplierId === null || katanaSupplierId === undefined
      ? ""
      : String(katanaSupplierId).trim();

  if (!key) {
    return {
      status: "unmapped",
      reason: "PO has no katana_supplier_id to resolve in katana_supplier_vendor_map.",
    };
  }

  try {
    const [row] = await db
      .select()
      .from(katana_supplier_vendor_map)
      .where(eq(katana_supplier_vendor_map.katana_supplier_id, key))
      .limit(1);

    if (!row) {
      return {
        status: "unmapped",
        reason: `Katana supplier "${key}" is absent from owner-approved katana_supplier_vendor_map.`,
      };
    }

    const validated = validateSupplierVendorMapRow({
      katanaSupplierId: row.katana_supplier_id,
      supplierName: row.supplier_name,
      qboVendorId: row.qbo_vendor_id,
      qboAccountId: row.qbo_account_id,
      approvedBy: row.approved_by,
    });

    if (!validated.ok) {
      logStructured("warn", "katana-supplier-vendor-map-invalid-row", {
        katanaSupplierId: key,
        errors: validated.errors,
      });
      return {
        status: "unmapped",
        reason: `Owner-approved supplier map row for "${key}" failed validation: ${validated.errors.join("; ")}.`,
      };
    }

    return {
      status: "mapped",
      entry: {
        ...validated.row,
        approvedAt:
          row.approved_at instanceof Date
            ? row.approved_at
            : new Date(String(row.approved_at)),
      },
    };
  } catch (error) {
    if (isSupplierMapTableMissingError(error)) {
      logStructured("warn", "katana-supplier-vendor-map-table-missing", {
        katanaSupplierId: key,
        code: readPgErrorCode(error) ?? "42P01",
      });
      return {
        status: "table_unavailable",
        reason:
          "katana_supplier_vendor_map table is not yet applied (migration 0091 pending); failing closed to supplier_unmapped.",
      };
    }
    throw error;
  }
}
