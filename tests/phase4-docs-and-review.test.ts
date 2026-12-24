/**
 * Phase 4: Docs Center (0097, two shelves, `/docs/specs/<slug>` streaming) and the catalog review
 * deck (`/m/review`, `/api/m/review/decide`). docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §4.6 AC-4.1–AC-4.8.
 *
 * Offline only: fake DB, injected storage fetcher, real sharp + jsPDF, minted QA tokens.
 * Zero literal staff/partner emails: identities come from the tracked constants; the outside
 * partner uses the reserved `.invalid` TLD.
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { getTableColumns } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/* ------------------------------------------------------------------ fake DB */

type Op = {
  kind: "select" | "insert" | "update" | "delete" | "execute";
  /** Raw `db.execute(sql\`...\`)` statement (Stage 4: the legacy core-column insert path). */
  query?: unknown;
  table: string | null;
  columns: string[] | null;
  values?: Record<string, unknown>;
  set?: Record<string, unknown>;
};

const dbMock = vi.hoisted(() => {
  const ops: Op[] = [];
  const state: { handler: (op: Op) => unknown[] } = { handler: () => [] };
  const tableName = (t: unknown): string | null => {
    if (!t || typeof t !== "object") return null;
    const name = (t as Record<symbol, unknown>)[Symbol.for("drizzle:Name")];
    return typeof name === "string" ? name : null;
  };
  const makeChain = (op: Op) => {
    const c: Record<string, unknown> = {};
    for (const m of ["leftJoin", "innerJoin", "where", "limit", "orderBy", "groupBy", "onConflictDoNothing", "onConflictDoUpdate"]) {
      c[m] = () => c;
    }
    c.from = (t: unknown) => {
      op.table = tableName(t);
      return c;
    };
    c.values = (v: Record<string, unknown>) => {
      op.values = v;
      return c;
    };
    c.set = (s: Record<string, unknown>) => {
      op.set = s;
      return c;
    };
    c.returning = (proj?: Record<string, unknown>) => {
      if (proj && !op.columns) op.columns = Object.keys(proj);
      return c;
    };
    c.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve()
        .then(() => {
          ops.push(op);
          return state.handler(op);
        })
        .then(resolve, reject);
    return c;
  };
  const db: Record<string, unknown> = {
    select: (proj?: Record<string, unknown>) =>
      makeChain({ kind: "select", table: null, columns: proj ? Object.keys(proj) : null }),
    insert: (t: unknown) => makeChain({ kind: "insert", table: tableName(t), columns: null }),
    update: (t: unknown) => makeChain({ kind: "update", table: tableName(t), columns: null }),
    delete: (t: unknown) => makeChain({ kind: "delete", table: tableName(t), columns: null }),
    execute: async (query: unknown) => {
      const op: Op = { kind: "execute", table: null, columns: null, query };
      ops.push(op);
      return state.handler(op);
    },
  };
  db.transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(db);
  return { ops, state, db };
});

vi.mock("@/server/db/client", () => ({ getDb: () => dbMock.db, closeDb: async () => undefined }));

const authMock = vi.hoisted(() => ({
  impl: null as null | ((real: (...a: unknown[]) => Promise<unknown>, pathname: string, opts: unknown) => Promise<unknown>),
  result: null as unknown,
}));
vi.mock("@/server/staff/m-route-auth", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/staff/m-route-auth")>();
  return {
    ...real,
    requireMobileStaff: async (pathname: string, opts: unknown) =>
      authMock.impl
        ? authMock.impl(real.requireMobileStaff as never, pathname, opts)
        : authMock.result,
  };
});

const storageMock = vi.hoisted(() => ({
  heroPng: null as Buffer | null,
  signedUploads: [] as Array<{ bucket: string; path: string }>,
  signedDownloads: 0,
}));
vi.mock("@/lib/supabase-storage", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/supabase-storage")>();
  return {
    ...real,
    getVaultStorage: () => ({
      download: async () => (storageMock.heroPng ? { bytes: new Uint8Array(storageMock.heroPng) } : { error: "missing" }),
    }),
    createAssetSignedUpload: async (input: { bucket: string; path: string }) => {
      storageMock.signedUploads.push(input);
      return { signedUrl: `https://storage.example.invalid/upload/${input.path}`, token: "t", path: input.path };
    },
    createAssetSignedDownload: async () => {
      storageMock.signedDownloads += 1;
      return null;
    },
  };
});

const pimMock = vi.hoisted(() => ({ email: "" }));
vi.mock("@/lib/pim-audit", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/pim-audit")>();
  return {
    ...real,
    getPimSession: async () => ({ email: pimMock.email, name: "QA", ghl_role: null }),
    isEmbedPrincipal: () => false,
  };
});

const harvestMock = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@/server/ecommerce/three-way-harvest-store", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/ecommerce/three-way-harvest-store")>();
  return { ...real, loadCachedHarvestTruth: () => harvestMock.value };
});

/* ------------------------------------------------------------------ imports under test */

import { proxy } from "@/proxy";
import { findInternalBrandLeak } from "@/lib/brand/anvil-config";
import { isPartnerPrincipalForInternalRoutes, isPartnerRestrictedInternalPath } from "@/lib/internal-route-guard";
import { findBannedUiJargon, M_COPY } from "@/lib/m/m-copy";
import * as schemaModule from "@/server/db/schema";
import {
  collection_document_exclusions,
  CUSTOMER_DOC_CORE_COLUMNS,
  ecommerce_customer_documents,
} from "@/server/db/schema";
import { expectedSchemaColumns } from "@/server/db/schema-drift";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle as drizzleProxy } from "drizzle-orm/pg-proxy";
import {
  buildDocStreamResponse,
  collectionDocsPickerMode,
  customerDocumentStorageBucket,
  docsCenterSchemaState,
  insertCustomerDocumentCoreRow,
  isDocsSchemaDriftError,
  loadDocsShelves,
  publishCustomerDocument,
  resetDocsCenterSchemaCacheForTests,
  resolvePublishedSpecBySlug,
  sanitizeRangeHeader,
  setDocObjectFetcherForTests,
  type DocObjectRequest,
} from "@/server/docs/unified-docs-service";
import {
  buildMobileDraftDocumentValues,
  buildCustomerSpecSlug,
  CUSTOMER_DOCUMENT_0097_COLUMN_NAMES,
  CUSTOMER_DOCUMENT_CORE_COLUMN_NAMES,
  isValidCustomerSpecSlug,
  planCustomerSpecPublicKey,
} from "@/server/ecommerce/customer-documents";
import {
  BATCH_ELIGIBLE,
  buildReviewQueue,
  classifySizeMismatch,
  decideReviewCard,
  parseDimsText,
  pendingReviewCount,
  priceGapKind,
  PRICE_ROUNDING_MAX_GAP,
  proposalLengthOk,
  REVIEW_BUCKETS,
  REVIEW_DECISION_ACTION_TYPE,
  reviewDeckWritesMode,
  siteTruthFromHarvest,
  summarizeBuckets,
  undoReviewBatch,
  type HubReviewRow,
  type ReviewCard,
  type SiteTruth,
} from "@/server/ecommerce/catalog-review-queue";
import { ECOMMERCE_CATALOG_APPROVER_EMAILS } from "@/server/ecommerce/ecommerce-32-finish-roster";
import { findForbiddenPriceKeys } from "@/server/ecommerce/three-way-catalog-truth";
import {
  assertTearSheetDimsNotCrated,
  buildTearSheetDimensionParts,
  generateTearSheetPdf,
  TearSheetCrateDimsError,
} from "@/server/pim/tear-sheet";
import { HUB_STAFF_BOOTSTRAP_EXEC_ADMINS } from "@/server/staff/roles";
import { mintStaffSessionCookie } from "@/server/staff/session-cookie";
import { STANDALONE_STAFF_SESSION_COOKIE } from "@/server/staff/staff-auth";
import { GET as specGet, HEAD as specHead } from "@/app/docs/specs/[slug]/route";
import { GET as privateGet } from "@/app/api/m/docs/private/[docId]/[filename]/route";
import { POST as docsPost } from "@/app/api/m/docs/customer/route";
import { POST as decidePost } from "@/app/api/m/review/decide/route";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const HUB = "https://hub.ccpatio.com";

const internalApprovers = ECOMMERCE_CATALOG_APPROVER_EMAILS.filter((e) => !isPartnerPrincipalForInternalRoutes({ email: e }));
const partnerApprovers = ECOMMERCE_CATALOG_APPROVER_EMAILS.filter((e) => isPartnerPrincipalForInternalRoutes({ email: e }));
const internalStaffEmail =
  HUB_STAFF_BOOTSTRAP_EXEC_ADMINS.map((a) => a.email).find((e) => e.endsWith("@ccpatio.com")) ?? "";
const OUTSIDE_EMAIL = "outside-partner@example.invalid";
// Runtime-only, nonexistent mailbox on the internal domain (derived, never a literal address).
const NON_APPROVER_INTERNAL_EMAIL = `qa-not-an-approver-${Date.now()}@${internalStaffEmail.split("@")[1] ?? "example.invalid"}`;

const DOC_ID = "0b0e4f57-3a9c-4d51-9a77-5f1d2c3b4a59";
const LISTING_ID = "5e2b8c1d-7f3a-4b6e-8d9c-0a1b2c3d4e5f";
const BATCH_ID = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

function staffResult(email: string, features: string[] = ["docs", "review"]) {
  return {
    ok: true,
    staff: {
      staffId: "staff-qa",
      email,
      displayName: "QA Staff",
      role: "showroom_cs",
      canApproveCatalog: ECOMMERCE_CATALOG_APPROVER_EMAILS.includes(email as never) && !isPartnerPrincipalForInternalRoutes({ email }),
      features,
      accessPath: "ghl",
      isSuperAdmin: false,
    },
  };
}

function pgError(code: string, message: string) {
  return Object.assign(new Error("Failed query"), { cause: Object.assign(new Error(message), { code }) });
}

function jsonReq(url: string, body: unknown, extraHeaders: Record<string, string> = {}) {
  const text = JSON.stringify(body);
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)), ...extraHeaders },
    body: text,
  });
}

const PDF_BYTES = Buffer.from("%PDF-1.4\n% qa fixture\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n", "latin1");

function fakeFetcher(calls: DocObjectRequest[]) {
  return async (req: DocObjectRequest): Promise<Response> => {
    calls.push(req);
    const m = req.range ? /^bytes=(\d*)-(\d*)$/.exec(req.range) : null;
    const common = { "content-type": "application/octet-stream", etag: '"qa-etag"', "x-upstream-secret": "storage.supabase.co/raw" };
    if (m) {
      const start = Number(m[1] || 0);
      const end = m[2] ? Number(m[2]) : PDF_BYTES.length - 1;
      if (start >= PDF_BYTES.length) {
        return new Response(null, { status: 416, headers: { ...common, "content-range": `bytes */${PDF_BYTES.length}` } });
      }
      const chunk = PDF_BYTES.subarray(start, end + 1);
      return new Response(req.method === "HEAD" ? null : chunk, {
        status: 206,
        headers: { ...common, "content-length": String(chunk.length), "content-range": `bytes ${start}-${end}/${PDF_BYTES.length}` },
      });
    }
    return new Response(req.method === "HEAD" ? null : PDF_BYTES, {
      status: 200,
      headers: { ...common, "content-length": String(PDF_BYTES.length), "accept-ranges": "bytes" },
    });
  };
}

function expectNoStorageLeak(res: Response, bodyText = "") {
  expect(res.headers.get("location")).toBeNull();
  const headerDump = [...res.headers.entries()].map(([k, v]) => `${k}: ${v}`).join("\n");
  for (const text of [headerDump, bodyText]) {
    expect(text).not.toMatch(/supabase\.co/i);
    expect(text).not.toMatch(/\/storage\/v1\/object/i);
    expect(text).not.toMatch(/customer-specs\//);
  }
}

beforeAll(async () => {
  vi.stubEnv("PIM_SESSION_SECRET", "phase4-docs-review-test-secret-0123456789abcdef012345");
  vi.stubEnv("GHL_EMBED_SECRET", "phase4-docs-review-embed-key-fedcba9876543210");
  vi.stubEnv("MOBILE_APP_SHELL_ENABLED", "1");
  storageMock.heroPng = await sharp({ create: { width: 1300, height: 1300, channels: 3, background: "#cccccc" } })
    .png()
    .toBuffer();
});
afterAll(() => {
  vi.unstubAllEnvs();
});
beforeEach(() => {
  dbMock.ops.length = 0;
  dbMock.state.handler = () => [];
  authMock.impl = null;
  authMock.result = null;
  harvestMock.value = null;
  storageMock.signedUploads.length = 0;
  storageMock.signedDownloads = 0;
  resetDocsCenterSchemaCacheForTests();
  setDocObjectFetcherForTests(null);
  vi.stubEnv("QA_EGRESS_BLOCK", "");
  vi.stubEnv("COLLECTION_DOCS_PICKER", "");
  vi.stubEnv("REVIEW_DECK_WRITES", "");
  vi.stubEnv("CATALOG_PUBLISH_MODE", "log");
  vi.stubEnv("WOO_CATALOG_PUBLISH_MODE", "log");
});
afterEach(() => {
  vi.restoreAllMocks();
});

/* ================================================================== AC-4.1 tear sheet */

describe("AC-4.1 / AC-4.8: tear sheet prints net furniture size and the CC Patio brand only", () => {
  const netInput = {
    globalSku: "QA-NET-CHAIR",
    legacyLength: '40"',
    legacyDepth: '40"',
    legacyHeight: '46"',
    armHeight: null,
    sitHeight: null,
    naFields: [],
    overallWidthIn: "36",
    overallDepthIn: "36",
    overallHeightIn: "42",
    diameterIn: null,
    shipLengthIn: "40",
    shipWidthIn: "40",
    shipHeightIn: "46",
    freightAutoDerived: true,
  };

  it("buildTearSheetDimensionParts uses the build size, never the crate size", () => {
    const out = buildTearSheetDimensionParts(netInput);
    expect(out.rendered).toEqual([36, 36, 42]);
    expect(out.parts.join(" ")).toContain('36"');
    expect(out.parts.join(" ")).not.toContain('40"');
    expect(out.parts.join(" ")).not.toContain('46"');
  });

  it("assertTearSheetDimsNotCrated throws when rendered equals crated while crated differs from net", () => {
    expect(() =>
      assertTearSheetDimsNotCrated({
        globalSku: "QA",
        rendered: [40, 40, 46],
        crated: [40, 40, 46],
        net: [36, 36, 42],
        basis: "net",
      }),
    ).toThrow(TearSheetCrateDimsError);
    expect(() =>
      assertTearSheetDimsNotCrated({ globalSku: "QA", rendered: [36, 36, 42], crated: [40, 40, 46], net: [36, 36, 42], basis: "crated" }),
    ).not.toThrow();
    // Crated basis with no build size: printing the crate size is still refused.
    expect(() =>
      assertTearSheetDimsNotCrated({ globalSku: "QA", rendered: [40, 40, 46], crated: [40, 40, 46], net: null, basis: "crated" }),
    ).toThrow(TearSheetCrateDimsError);
  });

  function tearSheetDb(fgc: Record<string, unknown>) {
    dbMock.state.handler = (op) => {
      if (op.kind !== "select") return [];
      switch (op.table) {
        case "sku_mappings":
          return [{ global_sku: "QA-NET-CHAIR", product_origin: "in_house" }];
        case "finished_goods_catalog":
          return [fgc];
        case "ecommerce_listings":
          return [
            {
              id: LISTING_ID,
              global_sku: "QA-NET-CHAIR",
              product_name: "Harbor Lounge Chair",
              collection_label: "Harbor",
              marketing_description: "<p>A deep-seated lounge chair for long afternoons.</p>",
              steel_msrp: "1200",
              aluminum_msrp: "1500",
            },
          ];
        case "product_assets":
          return [{ kind: "primary_image", is_current: true, storage_path: "qa/hero.png" }];
        case "catalog_ship_profiles":
          return [{ lengthIn: "40", widthIn: "40", heightIn: "46", freightAutoDerived: true }];
        default:
          return [];
      }
    };
  }

  function pdfText(dataUri: string): string {
    const b64 = dataUri.slice(dataUri.indexOf(",") + 1);
    const raw = Buffer.from(b64, "base64").toString("latin1");
    return [...raw.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)].map((m) => m[1]).join(" ");
  }

  it("generateTearSheetPdf renders net dims, the CC Patio brand line, and zero internal brand leaks", async () => {
    expect(internalStaffEmail).not.toBe("");
    pimMock.email = internalStaffEmail;
    tearSheetDb({
      global_sku: "QA-NET-CHAIR",
      length: '40"',
      depth: '40"',
      height: '46"',
      arm_height: null,
      sit_height: null,
      na_fields: [],
      overall_width_in: "36",
      overall_depth_in: "36",
      overall_height_in: "42",
      diameter_in: null,
      warranty_term_months: 12,
    });
    const out = await generateTearSheetPdf("QA-NET-CHAIR");
    expect(out.omitted).toEqual([]);
    expect(out.pdf).toMatch(/^data:application\/pdf/);
    const text = pdfText(out.pdf!).replace(/\s+/g, " ");
    expect(text).toContain("CC Patio");
    expect(text).toMatch(/Width 36"/);
    expect(text).not.toMatch(/Width\s+40"/);
    expect(text).not.toMatch(/Height\s+46"/);
    expect(findInternalBrandLeak(text)).toEqual([]);
  });

  it("generateTearSheetPdf refuses to print the crate size when only crate-sized values exist", async () => {
    pimMock.email = internalStaffEmail;
    tearSheetDb({
      global_sku: "QA-NET-CHAIR",
      length: '40"',
      depth: '40"',
      height: '46"',
      arm_height: null,
      sit_height: null,
      na_fields: [],
      overall_width_in: null,
      overall_depth_in: null,
      overall_height_in: null,
      diameter_in: null,
      warranty_term_months: null,
    });
    // freight_auto_derived crate → legacy crate values are stripped to net, never printed raw.
    const out = await generateTearSheetPdf("QA-NET-CHAIR");
    const text = pdfText(out.pdf!).replace(/\s+/g, " ");
    expect(text).toMatch(/Width 36"/);
    expect(text).toMatch(/Height 42"/);
    expect(text).not.toMatch(/Width 40"|Height 46"/);
  });

  it("customer-facing modules never import the internal brand config and carry zero brand leaks", () => {
    for (const rel of [
      "src/server/pim/tear-sheet.ts",
      "src/server/ecommerce/customer-documents.ts",
      "src/server/docs/unified-docs-service.ts",
      "src/app/docs/specs/[slug]/route.ts",
    ]) {
      const src = read(rel);
      expect(src, rel).not.toMatch(/brand\/anvil-config/);
      expect(findInternalBrandLeak(src), rel).toEqual([]);
    }
    expect(read("src/server/pim/tear-sheet.ts")).toMatch(/TEAR_SHEET_BRAND_LINE = "CC Patio/);
  });
});

/* ================================================================== AC-4.2 / AC-4.3 0097 + fallbacks */

describe("AC-4.3: 0097 migration shape, journal idx 99, and pre-0097 fallbacks", () => {
  const sql = read("src/server/db/migrations/0097_docs_center_collections_and_versions.sql");

  it("0097 is additive only and matches §4.4", () => {
    for (const col of ["slug", "version_number", "supersedes_doc_id", "collection_label", "storage_bucket"]) {
      expect(sql).toMatch(new RegExp(`ADD COLUMN IF NOT EXISTS "${col}"`));
    }
    expect(sql).toMatch(/"version_number" integer NOT NULL DEFAULT 1/);
    expect(sql).toMatch(/"storage_bucket" text NOT NULL DEFAULT 'product-documents'/);
    expect(sql).toMatch(/ecommerce_customer_documents_storage_bucket_chk/);
    expect(sql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS "ecommerce_customer_documents_slug_uidx"/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS "collection_document_exclusions"/);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    const code = sql.replace(/--.*$/gm, "");
    expect(code).not.toMatch(/\bDROP\b/i);
    expect(code).not.toMatch(/\bGRANT\b/i);
    expect(code).not.toMatch(/ALTER\s+TYPE/i);
    expect(sql).not.toMatch(/\r/);
  });

  it("is journaled at idx 99 right after 0096", () => {
    const journal = JSON.parse(read("src/server/db/migrations/meta/_journal.json")) as {
      entries: Array<{ idx: number; when: number; tag: string; version: string; breakpoints: boolean }>;
    };
    const at = journal.entries.findIndex((e) => e.tag === "0097_docs_center_collections_and_versions");
    expect(at).toBeGreaterThan(0);
    const entry = journal.entries[at]!;
    const prev = journal.entries[at - 1]!;
    expect(prev.tag).toBe("0096_staff_invites_and_feature_grants");
    expect(entry.idx).toBe(99);
    expect(entry.idx).toBe(prev.idx + 1);
    expect(entry.when).toBeGreaterThan(prev.when);
    expect(entry.version).toBe("7");
    expect(entry.breakpoints).toBe(true);
  });

  it("R1: ONE Drizzle model of ecommerce_customer_documents (0071 + 0097 columns); the drift tool sees exactly that", () => {
    // Stage 3 exported a second pgTable over the same physical table; `expectedSchemaColumns`
    // keys by table name, so one definition silently masked the other in `db:drift:live`.
    const sameTable = Object.entries(schemaModule).filter(
      ([, v]) => v && typeof v === "object" && (v as Record<symbol, unknown>)[Symbol.for("drizzle:Name")] === "ecommerce_customer_documents",
    );
    expect(sameTable.map(([k]) => k)).toEqual(["ecommerce_customer_documents"]);
    const all = [...CUSTOMER_DOCUMENT_CORE_COLUMN_NAMES, ...CUSTOMER_DOCUMENT_0097_COLUMN_NAMES].sort();
    expect(Object.values(getTableColumns(ecommerce_customer_documents)).map((c) => c.name).sort()).toEqual(all);
    expect([...(expectedSchemaColumns(schemaModule as never).get("ecommerce_customer_documents") ?? [])].sort()).toEqual(all);
    expect(expectedSchemaColumns(schemaModule as never).get("collection_document_exclusions")?.sort()).toEqual(
      ["created_at", "doc_id", "excluded_by_staff_id", "global_sku", "reason"].sort(),
    );
    // The legacy projection is exactly the 14 columns of 0071.
    expect(Object.values(CUSTOMER_DOC_CORE_COLUMNS).map((c) => c.name).sort()).toEqual([...CUSTOMER_DOCUMENT_CORE_COLUMN_NAMES].sort());
    expect(Object.values(getTableColumns(collection_document_exclusions)).map((c) => c.name).sort()).toEqual(
      ["created_at", "doc_id", "excluded_by_staff_id", "global_sku", "reason"].sort(),
    );
    const schemaSrc = read("src/server/db/schema.ts");
    expect(schemaSrc.match(/pgTable\(\s*"ecommerce_customer_documents"/g)).toHaveLength(1);
    expect(schemaSrc).not.toMatch(/ecommerce_customer_documents_docs_center/);
  });

  it("R1: real Drizzle SQL — bare select/returning/insert name 0097 columns, so legacy paths use the core projection", () => {
    const proxyDb = drizzleProxy(async () => ({ rows: [] }));
    const t = ecommerce_customer_documents;
    // The trap (why the projection is required before 0097 is applied).
    expect(proxyDb.select().from(t).toSQL().sql).toMatch(/"slug"/);
    expect(proxyDb.insert(t).values({ title: "x", document_type: "other", storage_path: "p", original_filename: "a.pdf" }).toSQL().sql).toMatch(/"storage_bucket"/);
    // The safe forms name only 0071 columns.
    for (const q of [
      proxyDb.select(CUSTOMER_DOC_CORE_COLUMNS).from(t).toSQL().sql,
      proxyDb.update(t).set({ title: "y", updated_at: new Date() }).returning(CUSTOMER_DOC_CORE_COLUMNS).toSQL().sql,
    ]) {
      for (const col of CUSTOMER_DOCUMENT_0097_COLUMN_NAMES) expect(q).not.toContain(`"${col}"`);
    }
  });

  it("R1: the desktop insert path names zero 0097 columns and reads back through the core projection", async () => {
    dbMock.state.handler = (op) =>
      op.kind === "select" && op.table === "ecommerce_customer_documents"
        ? [{ id: DOC_ID, title: "Harbor Care", created_at: new Date(0), updated_at: new Date(0) }]
        : [];
    const saved = await insertCustomerDocumentCoreRow(dbMock.db as never, {
      id: DOC_ID,
      title: "Harbor Care",
      documentType: "care_guide",
      storagePath: `customer-docs/${DOC_ID}/care.pdf`,
      originalFilename: "care.pdf",
      contentType: "application/pdf",
      byteSize: 100,
      sortOrder: 0,
      isPublished: true,
      applicableTags: ["harbor"],
      applicableCategories: [],
      createdBy: null,
    });
    expect(saved?.id).toBe(DOC_ID);
    const exec = dbMock.ops.find((o) => o.kind === "execute");
    const q = new PgDialect().sqlToQuery(exec!.query as never);
    expect(q.sql).toMatch(/insert into ecommerce_customer_documents/);
    for (const col of CUSTOMER_DOCUMENT_0097_COLUMN_NAMES) expect(q.sql).not.toMatch(new RegExp(`\\b${col}\\b`));
    expect(q.params).toContain(true);
    const readBack = dbMock.ops.find((o) => o.kind === "select");
    expect(readBack?.columns?.sort()).toEqual([...CUSTOMER_DOCUMENT_CORE_COLUMN_NAMES].sort());
  });

  it("R1: no caller anywhere in src does a bare select / bare returning / full-model insert on the table outside the probed /m draft insert", () => {
    const srcFiles: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.tsx?$/.test(e.name)) srcFiles.push(full);
      }
    };
    walk(path.join(ROOT, "src"));
    const users = srcFiles
      // Every file that queries the table (string mentions such as error sanitizers do not count).
      .filter((f) =>
        /(?:\.from|\.insert|\.update)\(ecommerce_customer_documents\)|= ecommerce_customer_documents;|pgTable\(\s*"ecommerce_customer_documents"/.test(
          fs.readFileSync(f, "utf8"),
        ),
      )
      .map((f) => path.relative(ROOT, f).split(path.sep).join("/"))
      .sort();
    expect(users).toEqual([
      "src/app/api/ecommerce/customer-documents/[id]/download/route.ts",
      "src/app/embed/admin/master-catalog/actions.ts",
      "src/server/db/schema.ts",
      "src/server/docs/unified-docs-service.ts",
      "src/server/ecommerce/woo-pull-feed.ts",
    ]);
    for (const rel of users.filter((u) => u !== "src/server/db/schema.ts")) {
      const src = read(rel).replace(/\r\n/g, "\n");
      expect(src, rel).not.toMatch(/\.select\(\)\s*\.from\(ecommerce_customer_documents\)/);
      // Every update/insert of the table returns an explicit projection.
      for (const m of src.matchAll(/\.(?:update|insert)\((?:ecommerce_customer_documents|t)\)[\s\S]*?(?:;\n|\n\s*\n)/g)) {
        expect(m[0], rel).not.toMatch(/\.returning\(\)/);
      }
      if (rel !== "src/server/docs/unified-docs-service.ts") {
        expect(src, rel).not.toMatch(/\.insert\(ecommerce_customer_documents\)/);
      }
    }
    expect(read("src/app/embed/admin/master-catalog/actions.ts")).toMatch(/\.returning\(CUSTOMER_DOC_CORE_COLUMNS\)/);
    expect(read("src/app/embed/admin/master-catalog/actions.ts")).toMatch(/insertCustomerDocumentCoreRow\(db, \{/);
    expect(read("src/server/ecommerce/woo-pull-feed.ts").match(/\.select\(CUSTOMER_DOC_CORE_COLUMNS\)/g)).toHaveLength(2);
    // The only full-model insert is the /m draft insert, reached only after the probe says `ready`.
    const svc = read("src/server/docs/unified-docs-service.ts");
    expect(svc.match(/\.insert\(t\)/g)).toHaveLength(1);
    const route = read("src/app/api/m/docs/customer/route.ts");
    expect(route.indexOf('schemaState !== "ready"')).toBeLessThan(route.indexOf("insertMobileDraftDocument({"));
    expect(svc).not.toMatch(/\.select\(\)\s*\.from\(/);
    expect(svc).not.toMatch(/\.returning\(\)/);
    expect(svc).not.toMatch(/db\.transaction\(/);
    // Every DB select statement in the service is bounded with LIMIT.
    const statements = svc.split(/;\s*\n/).filter((s) => /\.select\(/.test(s) && /\.from\(/.test(s));
    expect(statements.length).toBeGreaterThan(8);
    for (const s of statements) expect(s, s.slice(0, 120)).toMatch(/\.limit\(/);
  });

  it("42703 and 42P01 (directly or as a cause) classify as schema drift; other errors do not", () => {
    expect(isDocsSchemaDriftError(pgError("42703", 'column "slug" does not exist'))).toBe(true);
    expect(isDocsSchemaDriftError(pgError("42P01", 'relation "collection_document_exclusions" does not exist'))).toBe(true);
    expect(isDocsSchemaDriftError(Object.assign(new Error("x"), { code: "42703" }))).toBe(true);
    expect(isDocsSchemaDriftError(pgError("23505", "duplicate key"))).toBe(false);
  });

  it("probe: pending_migration is cached for 60 s, ready is cached forever, other errors throw", async () => {
    let calls = 0;
    dbMock.state.handler = (op) => {
      calls += 1;
      if (op.columns?.includes("slug")) throw pgError("42703", 'column "slug" does not exist');
      return [];
    };
    const db = dbMock.db as never;
    expect(await docsCenterSchemaState(db, { nowMs: 1_000 })).toBe("pending_migration");
    expect(await docsCenterSchemaState(db, { nowMs: 30_000 })).toBe("pending_migration");
    expect(calls).toBe(1);
    dbMock.state.handler = () => [];
    expect(await docsCenterSchemaState(db, { nowMs: 62_000 })).toBe("ready");
    dbMock.state.handler = () => {
      throw pgError("42703", "x");
    };
    expect(await docsCenterSchemaState(db, { nowMs: 9_999_999 })).toBe("ready");

    resetDocsCenterSchemaCacheForTests();
    dbMock.state.handler = (op) => {
      if (op.table === "collection_document_exclusions") throw pgError("42P01", "relation does not exist");
      return [];
    };
    expect(await docsCenterSchemaState(db, { nowMs: 1 })).toBe("pending_migration");

    resetDocsCenterSchemaCacheForTests();
    dbMock.state.handler = () => {
      throw new Error("connection reset");
    };
    await expect(docsCenterSchemaState(db, { nowMs: 1 })).rejects.toThrow("connection reset");
  });

  it("pre-0097 shelves read only 0071 columns, never name a 0097 column, and never 500", async () => {
    dbMock.state.handler = (op) => {
      if (op.table === "ecommerce_customer_documents" && op.columns?.some((c) => ["slug", "version_number", "collection_label", "storage_bucket", "supersedes_doc_id"].includes(c))) {
        throw pgError("42703", "column does not exist");
      }
      if (op.table === "collection_document_exclusions") throw pgError("42P01", "relation does not exist");
      if (op.table === "ecommerce_customer_documents") {
        return [{ id: DOC_ID, title: "Care guide", document_type: "care_guide", original_filename: "care.pdf", is_published: true }];
      }
      if (op.table === "product_assets") {
        return [{ id: "11111111-2222-4333-8444-555555555555", globalSku: "QA-1", kind: "shop_drawing", originalFilename: "d.pdf", revision: 2 }];
      }
      if (op.table === "ecommerce_listings") return [{ label: "Harbor", n: 12 }];
      return [];
    };
    const shelves = await loadDocsShelves();
    expect(shelves.status).toBe("pending_migration");
    expect(shelves.customer.map((i) => i.title)).toEqual(["Care guide"]);
    expect(shelves.customer[0]!.sharePath).toBeNull();
    expect(shelves.shop.map((i) => i.kindLabel)).toEqual(["Shop drawing"]);
    expect(shelves.collections).toEqual([{ label: "Harbor", appliesTo: 12 }]);
    const docSelects = dbMock.ops.filter((o) => o.table === "ecommerce_customer_documents" && !o.columns?.includes("slug"));
    expect(docSelects.length).toBeGreaterThan(0);
    for (const op of docSelects) {
      expect(op.columns).not.toBeNull();
      for (const col of op.columns ?? []) expect(["id", "title", "document_type", "original_filename", "is_published"]).toContain(col);
    }
    expect(dbMock.ops.some((o) => o.table === "collection_document_exclusions" && o.kind === "select" && o.columns?.includes("n"))).toBe(false);
  });

  it("drafts are explicit: is_published false, private bucket, version 1, no Woo feed scope", () => {
    const values = buildMobileDraftDocumentValues({
      documentId: DOC_ID,
      title: "Harbor Care Guide",
      documentType: "care_guide",
      storagePath: `customer-docs/${DOC_ID}/care.pdf`,
      originalFilename: "care.pdf",
      byteSize: 1234,
      collectionLabel: "Harbor",
      createdBy: null,
    });
    expect(values.is_published).toBe(false);
    expect(values.storage_bucket).toBe("product-documents");
    expect(values.version_number).toBe(1);
    expect(values.applicable_tags).toEqual([]);
    expect(values.applicable_categories).toEqual([]);
    expect(isValidCustomerSpecSlug(values.slug)).toBe(true);
    expect(buildCustomerSpecSlug("Harbor Care Guide", DOC_ID)).toBe("harbor-care-guide-0b0e4f57");
  });
});

/* ================================================================== AC-4.2 streaming */

describe("AC-4.2: /docs/specs/[slug] streams bytes (200/206/404) with zero storage URL leaks", () => {
  const publishedRow = { id: DOC_ID, storagePath: `customer-specs/${DOC_ID}/${"a".repeat(32)}/care.pdf`, storageBucket: "product-specs", filename: "care.pdf" };
  const ctx = (slug: string) => ({ params: Promise.resolve({ slug }) });

  beforeEach(() => {
    dbMock.state.handler = (op) =>
      op.table === "ecommerce_customer_documents" && op.columns?.includes("storageBucket") ? [publishedRow] : [];
  });

  it("GET 200: application/pdf inline, allow-listed headers, public cache, no Location", async () => {
    const calls: DocObjectRequest[] = [];
    setDocObjectFetcherForTests(fakeFetcher(calls));
    const res = await specGet(new Request(`${HUB}/docs/specs/harbor-care-guide-0b0e4f57`), ctx("harbor-care-guide-0b0e4f57"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toBe('inline; filename="care.pdf"');
    expect(res.headers.get("cache-control")).toBe("public, s-maxage=3600, stale-while-revalidate=86400");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-upstream-secret")).toBeNull();
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.equals(PDF_BYTES)).toBe(true);
    expectNoStorageLeak(res, body.toString("latin1"));
    expect(calls).toEqual([{ bucket: "product-specs", path: publishedRow.storagePath, method: "GET", range: null, ifRange: null }]);
  });

  it("GET 206 with Range, HEAD without a body, 416 passthrough", async () => {
    setDocObjectFetcherForTests(fakeFetcher([]));
    const partial = await specGet(
      new Request(`${HUB}/docs/specs/harbor-care-guide-0b0e4f57`, { headers: { range: "bytes=0-7" } }),
      ctx("harbor-care-guide-0b0e4f57"),
    );
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-range")).toBe(`bytes 0-7/${PDF_BYTES.length}`);
    expect(Buffer.from(await partial.arrayBuffer()).toString("latin1")).toBe("%PDF-1.4");
    expectNoStorageLeak(partial);

    const head = await specHead(new Request(`${HUB}/docs/specs/harbor-care-guide-0b0e4f57`, { method: "HEAD" }), ctx("harbor-care-guide-0b0e4f57"));
    expect(head.status).toBe(200);
    expect((await head.arrayBuffer()).byteLength).toBe(0);

    const beyond = await specGet(
      new Request(`${HUB}/docs/specs/harbor-care-guide-0b0e4f57`, { headers: { range: "bytes=9999-" } }),
      ctx("harbor-care-guide-0b0e4f57"),
    );
    expect(beyond.status).toBe(416);
    expect(sanitizeRangeHeader("bytes=0-1, 5-6")).toBeNull();
    expect(sanitizeRangeHeader("bytes=-")).toBeNull();
  });

  it("404 for invalid slugs (zero DB reads), unknown slugs, drafts, and a pre-0097 database", async () => {
    setDocObjectFetcherForTests(fakeFetcher([]));
    const invalid = await specGet(new Request(`${HUB}/docs/specs/..%2F..%2Fetc`), ctx("..%2F..%2Fetc"));
    expect(invalid.status).toBe(404);
    expect(dbMock.ops.length).toBe(0);
    expectNoStorageLeak(invalid, await invalid.text());

    dbMock.state.handler = () => [];
    const unknown = await specGet(new Request(`${HUB}/docs/specs/nope-00000000`), ctx("nope-00000000"));
    expect(unknown.status).toBe(404);
    expectNoStorageLeak(unknown, await unknown.text());

    dbMock.state.handler = () => {
      throw pgError("42703", 'column "slug" does not exist');
    };
    const pre = await specGet(new Request(`${HUB}/docs/specs/harbor-care-guide-0b0e4f57`), ctx("harbor-care-guide-0b0e4f57"));
    expect(pre.status).toBe(404);
    expect(await resolvePublishedSpecBySlug("harbor-care-guide-0b0e4f57")).toBeNull();
  });

  it("QA egress block answers 503 before any signed URL is minted", async () => {
    vi.stubEnv("QA_EGRESS_BLOCK", "1");
    const res = await specGet(new Request(`${HUB}/docs/specs/harbor-care-guide-0b0e4f57`), ctx("harbor-care-guide-0b0e4f57"));
    expect(res.status).toBe(503);
    expect(storageMock.signedDownloads).toBe(0);
    expectNoStorageLeak(res, await res.text());
  });

  it("non-2xx upstream never leaks: buildDocStreamResponse returns null for 302/500", () => {
    for (const status of [302, 500]) {
      const upstream = new Response(null, { status, headers: { location: "https://x.supabase.co/storage/v1/object/public/product-specs/customer-specs/a" } });
      expect(buildDocStreamResponse(upstream, { method: "GET", filename: "a.pdf", cacheControl: "no-store" })).toBeNull();
    }
  });

  it("private viewer: partner 403, staff 200 with private no-store", async () => {
    setDocObjectFetcherForTests(fakeFetcher([]));
    const pctx = { params: Promise.resolve({ docId: DOC_ID, filename: "care.pdf" }) };
    authMock.result = { ok: false, status: 403, reason: "partner_isolated" };
    const denied = await privateGet(new Request(`${HUB}/api/m/docs/private/${DOC_ID}/care.pdf`), pctx);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ ok: false, error: "partner_isolated" });

    authMock.result = staffResult(internalApprovers[0]!);
    dbMock.state.handler = (op) => {
      if (op.table === "ecommerce_customer_documents" && op.columns?.includes("storageBucket")) {
        return [{ storagePath: `customer-docs/${DOC_ID}/care.pdf`, storageBucket: "product-documents", filename: "care.pdf" }];
      }
      return [];
    };
    const ok = await privateGet(new Request(`${HUB}/api/m/docs/private/${DOC_ID}/care.pdf`), pctx);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("private, no-store");
    expectNoStorageLeak(ok);
  });
});

/* ================================================================== Docs writes */

describe("AC-4.3 / AC-4.6: Docs Center writes — pending_migration, readonly 423, editors only, CAS publish", () => {
  const url = `${HUB}/api/m/docs/customer`;

  it("pre-0097: 503 pending_migration with the plain-English banner", async () => {
    authMock.result = staffResult(internalApprovers[0]!);
    vi.stubEnv("COLLECTION_DOCS_PICKER", "on");
    dbMock.state.handler = (op) => {
      if (op.columns?.includes("slug")) throw pgError("42703", "column does not exist");
      return [];
    };
    const res = await docsPost(jsonReq(url, { action: "sign-upload", filename: "a.pdf", byteSize: 10 }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      ok: false,
      status: "pending_migration",
      error: "pending_migration",
      message: M_COPY.migrationPending,
    });
  });

  it("COLLECTION_DOCS_PICKER readonly (default) → 423, even for editors", async () => {
    authMock.result = staffResult(internalApprovers[0]!);
    expect(collectionDocsPickerMode({})).toBe("readonly");
    expect(collectionDocsPickerMode({ COLLECTION_DOCS_PICKER: " ON " })).toBe("on");
    const res = await docsPost(jsonReq(url, { action: "sign-upload", filename: "a.pdf", byteSize: 10 }));
    expect(res.status).toBe(423);
    expect((await res.json()).message).toBe(M_COPY.docsPickerPaused);
  });

  it("partners 403 first; non-editors 403; QA egress 503 before any signed URL; editor gets a private-bucket URL", async () => {
    vi.stubEnv("COLLECTION_DOCS_PICKER", "on");
    authMock.result = { ok: false, status: 403, reason: "partner_isolated" };
    expect((await docsPost(jsonReq(url, { action: "sign-upload" }))).status).toBe(403);

    authMock.result = staffResult(NON_APPROVER_INTERNAL_EMAIL);
    const nonEditor = await docsPost(jsonReq(url, { action: "sign-upload", filename: "a.pdf", byteSize: 10 }));
    expect(nonEditor.status).toBe(403);
    expect((await nonEditor.json()).message).toBe(M_COPY.docsErrorEditorRequired);

    authMock.result = staffResult(internalApprovers[0]!);
    vi.stubEnv("QA_EGRESS_BLOCK", "1");
    const blocked = await docsPost(jsonReq(url, { action: "sign-upload", filename: "a.pdf", byteSize: 10 }));
    expect(blocked.status).toBe(503);
    expect(storageMock.signedUploads).toEqual([]);

    vi.stubEnv("QA_EGRESS_BLOCK", "");
    const ok = await docsPost(jsonReq(url, { action: "sign-upload", filename: "care.pdf", byteSize: 10 }));
    expect(ok.status).toBe(200);
    expect(storageMock.signedUploads).toHaveLength(1);
    expect(storageMock.signedUploads[0]!.bucket).toBe("product-documents");
    expect(storageMock.signedUploads[0]!.path).toMatch(/^customer-docs\/[0-9a-f-]{36}\/care\.pdf$/);

    const big = await docsPost(jsonReq(url, { action: "sign-upload", filename: "care.pdf", byteSize: 26 * 1024 * 1024 }));
    expect(big.status).toBe(413);
    const notPdf = await docsPost(jsonReq(url, { action: "sign-upload", filename: "care.exe", byteSize: 10 }));
    expect(notPdf.status).toBe(415);
  });

  it("create-draft inserts is_published:false into the private bucket and returns explicit columns", async () => {
    vi.stubEnv("COLLECTION_DOCS_PICKER", "on");
    authMock.result = staffResult(internalApprovers[0]!);
    dbMock.state.handler = (op) => (op.kind === "insert" ? [{ id: DOC_ID, slug: "harbor-care-0b0e4f57", versionNumber: 1 }] : []);
    const res = await docsPost(
      jsonReq(url, {
        action: "create-draft",
        documentId: DOC_ID,
        storagePath: `customer-docs/${DOC_ID}/care.pdf`,
        filename: "care.pdf",
        byteSize: 100,
        title: "Harbor Care",
        documentType: "care_guide",
        collectionLabel: null,
      }),
    );
    expect(res.status).toBe(200);
    const insert = dbMock.ops.find((o) => o.kind === "insert");
    expect(insert?.table).toBe("ecommerce_customer_documents");
    expect(insert?.values?.is_published).toBe(false);
    expect(insert?.values?.storage_bucket).toBe("product-documents");
    expect(insert?.columns).toEqual(["id", "slug", "versionNumber"]);

    const mismatch = await docsPost(
      jsonReq(url, { action: "create-draft", documentId: DOC_ID, storagePath: "customer-docs/other/care.pdf", filename: "care.pdf", byteSize: 100, title: "x", documentType: "care_guide" }),
    );
    expect(mismatch.status).toBe(422);
  });

  it("publish copies to product-specs under a 128-bit key with CAS on version_number (409 + cleanup)", async () => {
    const draft = { id: DOC_ID, storagePath: `customer-docs/${DOC_ID}/care.pdf`, storageBucket: "product-documents", filename: "care.pdf", versionNumber: 1, isPublished: false };
    const copies: Array<Record<string, string>> = [];
    const removed: string[] = [];
    let updateRows: unknown[] = [];
    dbMock.state.handler = (op) => (op.kind === "select" ? [draft] : op.kind === "update" ? updateRows : []);
    const deps = {
      copyObject: async (i: { fromBucket: string; fromPath: string; toBucket: string; toPath: string }) => {
        copies.push(i);
      },
      removeObject: async (_b: string, p: string) => {
        removed.push(p);
      },
      random128Hex: () => "f".repeat(32),
    };
    updateRows = [];
    const lost = await publishCustomerDocument({ documentId: DOC_ID, expectedVersion: 1 }, deps);
    expect(lost).toEqual({ status: "conflict", currentVersion: null });
    expect(removed).toEqual([`customer-specs/${DOC_ID}/${"f".repeat(32)}/care.pdf`]);

    updateRows = [{ id: DOC_ID, slug: "harbor-care-0b0e4f57", versionNumber: 2 }];
    const won = await publishCustomerDocument({ documentId: DOC_ID, expectedVersion: 1 }, deps);
    expect(won).toEqual({ status: "published", id: DOC_ID, slug: "harbor-care-0b0e4f57", versionNumber: 2 });
    expect(copies.at(-1)).toEqual({
      fromBucket: "product-documents",
      fromPath: draft.storagePath,
      toBucket: "product-specs",
      toPath: `customer-specs/${DOC_ID}/${"f".repeat(32)}/care.pdf`,
    });
    const update = dbMock.ops.filter((o) => o.kind === "update").at(-1)!;
    expect(update.set?.is_published).toBe(true);
    expect(update.set?.storage_bucket).toBe("product-specs");

    const stale = await publishCustomerDocument({ documentId: DOC_ID, expectedVersion: 3 }, deps);
    expect(stale.status).toBe("conflict");
    expect(planCustomerSpecPublicKey({ documentId: DOC_ID, filename: "a.pdf", random128Hex: "short" }).ok).toBe(false);
  });

  it("R4: publishing a slug-less draft (desktop-created; 0097 backfills nothing) fills its share slug", async () => {
    const draft = { id: DOC_ID, title: "Harbor Care Guide", slug: null, storagePath: `customer-docs/${DOC_ID}/care.pdf`, storageBucket: "product-documents", filename: "care.pdf", versionNumber: 1, isPublished: false };
    dbMock.state.handler = (op) =>
      op.kind === "select" ? [draft] : op.kind === "update" ? [{ id: DOC_ID, slug: "harbor-care-guide-0b0e4f57", versionNumber: 2 }] : [];
    const out = await publishCustomerDocument(
      { documentId: DOC_ID, expectedVersion: 1 },
      { copyObject: async () => undefined, removeObject: async () => undefined, random128Hex: () => "e".repeat(32) },
    );
    expect(out).toMatchObject({ status: "published", slug: "harbor-care-guide-0b0e4f57" });
    const update = dbMock.ops.find((o) => o.kind === "update")!;
    const slugSql = new PgDialect().sqlToQuery(update.set!.slug as never);
    expect(slugSql.sql).toMatch(/coalesce\("ecommerce_customer_documents"\."slug", \$1\)/);
    expect(slugSql.params).toEqual(["harbor-care-guide-0b0e4f57"]);
    expect(isValidCustomerSpecSlug(String(slugSql.params[0]))).toBe(true);
    // An existing slug is kept (coalesce keeps the stored value; the fallback equals it).
    dbMock.ops.length = 0;
    dbMock.state.handler = (op) =>
      op.kind === "select" ? [{ ...draft, slug: "kept-slug-123" }] : op.kind === "update" ? [{ id: DOC_ID, slug: "kept-slug-123", versionNumber: 2 }] : [];
    await publishCustomerDocument({ documentId: DOC_ID, expectedVersion: 1 }, { copyObject: async () => undefined, random128Hex: () => "e".repeat(32) });
    expect(new PgDialect().sqlToQuery(dbMock.ops.find((o) => o.kind === "update")!.set!.slug as never).params).toEqual(["kept-slug-123"]);
  });

  it("R5: the legacy Woo download route signs from the row's bucket after 0097, and names no 0097 column before it", async () => {
    // Pre-0097: the probe fails on the 0097 columns → product-documents, no further 0097 read.
    dbMock.state.handler = (op) => {
      if (op.columns?.includes("slug") || op.columns?.includes("storageBucket")) throw pgError("42703", "column does not exist");
      return [];
    };
    expect(await customerDocumentStorageBucket(DOC_ID)).toBe("product-documents");
    expect(dbMock.ops.filter((o) => o.columns?.includes("storageBucket"))).toEqual([]);
    // After 0097: a document published from /m lives in product-specs.
    resetDocsCenterSchemaCacheForTests();
    dbMock.state.handler = (op) => (op.columns?.includes("storageBucket") ? [{ storageBucket: "product-specs" }] : []);
    expect(await customerDocumentStorageBucket(DOC_ID)).toBe("product-specs");
    dbMock.state.handler = (op) => (op.columns?.includes("storageBucket") ? [{ storageBucket: "product-documents" }] : []);
    expect(await customerDocumentStorageBucket(DOC_ID)).toBe("product-documents");
    const route = read("src/app/api/ecommerce/customer-documents/[id]/download/route.ts");
    expect(route).toMatch(/const bucket = await customerDocumentStorageBucket\(row\.id\);/);
    expect(route).not.toMatch(/PRODUCT_DOCUMENTS_BUCKET,\s*\n\s*row\.storagePath/);
  });
});

/* ================================================================== AC-4.4 queue */

function hubRow(over: Partial<HubReviewRow> = {}): HubReviewRow {
  return {
    listingId: LISTING_ID,
    globalSku: "QA-SEO-1",
    wooSku: null,
    productName: "Harbor Lounge Chair",
    storefrontDisplayTitle: "Harbor Lounge Chair",
    slug: "harbor-lounge-chair",
    collectionLabel: "Harbor",
    drawingSection: "Lounge Chairs",
    productArchetype: null,
    marketingDescription: "<p>A deep-seated lounge chair with a powder-coated frame and quick-dry cushions for long afternoons.</p>",
    seoDescription: "Harbor Lounge Chair from the Harbor collection, a deep-seated outdoor lounge chair...",
    aluminumMsrp: "1500",
    operatorLockedFields: [],
    overallWidthIn: "36",
    overallDepthIn: "36",
    overallHeightIn: "42",
    diameterIn: null,
    legacyLength: null,
    legacyDepth: null,
    legacyHeight: null,
    shipLengthIn: "40",
    shipWidthIn: "40",
    shipHeightIn: "46",
    freightAutoDerived: true,
    ...over,
  };
}

const noSite: SiteTruth = { items: new Map(), seoMetaAvailable: false, generatedAt: null };

describe("AC-4.4: review queue buckets from existing helpers and the committed harvest snapshot", () => {
  it("bucket set, BATCH_ELIGIBLE set, and the price rounding boundary", () => {
    expect(REVIEW_BUCKETS).toHaveLength(11);
    expect([...BATCH_ELIGIBLE].sort()).toEqual(["dims_crate_plus4", "dims_site_crate", "price_rounding", "seo_hub_truncated", "seo_woo_blank"]);
    expect(PRICE_ROUNDING_MAX_GAP).toBe(28);
    expect(priceGapKind(1000, 1028)).toBe("rounding");
    expect(priceGapKind(1000, 1090)).toBe("major");
    expect(priceGapKind(1000, 1000.004)).toBe("none");
    expect(classifySizeMismatch([40, 40, 42], [36, 36, 42])).toBe("dims_crate_plus4");
    expect(classifySizeMismatch([36, 36, 46], [36, 36, 42])).toBe("dims_height_plus4");
    expect(classifySizeMismatch([36, 30, 42], [36, 36, 42])).toBe("dims_typo");
    expect(classifySizeMismatch([36, 36, 42], [36, 36, 42])).toBeNull();
    expect(parseDimsText('36.00" W × 36.00" D × 42.00" H')).toEqual([36, 36, 42]);
  });

  it("Hub SEO card: proposal from generateCleanSeoMetadata, 120–155 chars, no '...', operator lock flagged", () => {
    const q = buildReviewQueue({ hubRows: [hubRow(), hubRow({ globalSku: "QA-SEO-2", listingId: "x", operatorLockedFields: ["seo_description"] })], site: noSite });
    const [a, b] = q.cards.seo_hub_truncated;
    expect(a!.cardId).toBe("seo_hub_truncated:QA-SEO-1:seo_description");
    expect(typeof a!.proposed).toBe("string");
    expect(proposalLengthOk(a!.proposed)).toBe(true);
    expect(String(a!.proposed)).not.toMatch(/\.\.\.$|…$/);
    expect(a!.casToken).toMatch(/^[0-9a-f]{64}$/);
    expect(a!.operatorLocked).toBe(false);
    expect(b!.operatorLocked).toBe(true);
    expect(q.available.seo_woo_blank).toBe(false);
    expect(q.available.seo_woo_ellipsis).toBe(false);
    // No website prices in the harvest: price-gap lists wait for the website check (never falsely
    // empty). Blank Hub MSRP is a Hub fact and is always available (Stage 4 R2).
    expect(q.available.price_major).toBe(false);
    expect(q.available.msrp_blank_aluminum).toBe(true);
  });

  it("decided cards (same cardId + casToken) leave the queue; a changed value brings the card back", () => {
    const first = buildReviewQueue({ hubRows: [hubRow()], site: noSite }).cards.seo_hub_truncated[0]!;
    const decided = new Set([`${first.cardId}|${first.casToken}`]);
    expect(buildReviewQueue({ hubRows: [hubRow()], site: noSite, decidedKeys: decided }).cards.seo_hub_truncated).toHaveLength(0);
    const changed = buildReviewQueue({ hubRows: [hubRow({ seoDescription: "Something else entirely, cut off..." })], site: noSite, decidedKeys: decided });
    expect(changed.cards.seo_hub_truncated).toHaveLength(1);
  });

  it("committed snapshot parity: every dimension conflict lands in exactly one size bucket; counts match the summary", () => {
    const snapshot = JSON.parse(read("src/server/ecommerce/snapshots/three-way-harvest.snapshot.json")) as {
      tab2Conflicts: Array<{ globalSku: string; field: string; hubValue: unknown; liveValue: unknown; stagingValue: unknown }>;
      generatedAt: string;
    };
    const site = siteTruthFromHarvest(snapshot as never);
    expect(site.seoMetaAvailable).toBe(false);
    expect(site.generatedAt).toBe(snapshot.generatedAt);

    const dimsConflicts = snapshot.tab2Conflicts.filter((c) => c.field === "dimensions");
    expect(dimsConflicts.length).toBeGreaterThan(0);
    const bySku = new Map<string, (typeof dimsConflicts)[number]>();
    for (const c of dimsConflicts) if (!bySku.has(c.globalSku.toUpperCase())) bySku.set(c.globalSku.toUpperCase(), c);
    const hubRows: HubReviewRow[] = [];
    let expectedMismatches = 0;
    for (const [sku, c] of bySku) {
      const hub = parseDimsText(c.hubValue);
      const web = parseDimsText(c.liveValue ?? c.stagingValue);
      if (!hub || !web) continue;
      if (classifySizeMismatch(web, hub)) expectedMismatches += 1;
      hubRows.push(
        hubRow({
          globalSku: sku,
          listingId: `listing-${sku}`,
          seoDescription: null,
          aluminumMsrp: null,
          overallWidthIn: hub[0],
          overallDepthIn: hub[1],
          overallHeightIn: hub[2],
          shipLengthIn: null,
          shipWidthIn: null,
          shipHeightIn: null,
          freightAutoDerived: null,
        }),
      );
    }
    const q = buildReviewQueue({ hubRows, site });
    const sizeCards = [...q.cards.dims_crate_plus4, ...q.cards.dims_height_plus4, ...q.cards.dims_typo];
    expect(sizeCards.length).toBe(expectedMismatches);
    expect(new Set(sizeCards.map((c) => c.globalSku)).size).toBe(sizeCards.length);
    const summary = summarizeBuckets(q);
    for (const s of summary) expect(s.count).toBe(q.cards[s.bucket].length);
    expect(pendingReviewCount(summary)).toBe(
      summary.filter((s) => s.available && !s.informational).reduce((n, s) => n + s.count, 0),
    );
    // Zero price keys in any card the snapshot produces.
    for (const bucket of REVIEW_BUCKETS) for (const card of q.cards[bucket]) expect(findForbiddenPriceKeys(card)).toEqual([]);
  });

  it("website crate size and price cards from site truth", () => {
    const site: SiteTruth = {
      items: new Map([
        ["QA-SEO-1", { globalSku: "QA-SEO-1", name: null, price: 1480, dims: [40, 40, 46], bodyText: null }],
        ["QA-P-2", { globalSku: "QA-P-2", name: null, price: 1700, dims: null, bodyText: null }],
        ["QA-P-3", { globalSku: "QA-P-3", name: null, price: 900, dims: null, bodyText: null }],
      ]),
      seoMetaAvailable: false,
      generatedAt: null,
    };
    const q = buildReviewQueue({
      hubRows: [
        hubRow({ seoDescription: null }),
        hubRow({ globalSku: "QA-P-2", listingId: "l2", seoDescription: null, shipLengthIn: null, shipWidthIn: null, shipHeightIn: null }),
        hubRow({ globalSku: "QA-P-3", listingId: "l3", seoDescription: null, aluminumMsrp: null }),
      ],
      site,
    });
    expect(q.available.price_rounding).toBe(true);
    expect(q.cards.price_rounding.map((c) => c.globalSku)).toEqual(["QA-SEO-1"]);
    expect(q.cards.price_major.map((c) => c.globalSku)).toEqual(["QA-P-2"]);
    expect(q.cards.msrp_blank_aluminum.map((c) => c.globalSku)).toEqual(["QA-P-3"]);
    expect(q.cards.dims_site_crate.map((c) => c.globalSku)).toEqual(["QA-SEO-1"]);
    expect(q.cards.dims_site_crate[0]!.meta.netDims).toBe('36" × 36" × 42"');
    expect(q.cards.dims_crate_plus4.map((c) => c.globalSku)).toEqual(["QA-SEO-1"]);
    for (const c of q.cards.price_major) expect(c.field).toBe("price_check");
  });

  it("R2: blank Hub Aluminum MSRP is a Hub fact — listed from Hub rows with zero website data", () => {
    const q = buildReviewQueue({
      hubRows: [
        hubRow({ globalSku: "QA-M-1", listingId: "m1", seoDescription: null, aluminumMsrp: null, wooSku: "QA-M-1" }),
        hubRow({ globalSku: "QA-M-2", listingId: "m2", seoDescription: null, aluminumMsrp: "0", wooSku: "QA-M-2" }),
        // Inactive twin (0084) and a listing that is not on the website are not listed.
        hubRow({ globalSku: "QA-M-3", listingId: "m3", seoDescription: null, aluminumMsrp: null, wooSku: "QA-M-3", isActive: false }),
        hubRow({ globalSku: "QA-M-4", listingId: "m4", seoDescription: null, aluminumMsrp: null, wooSku: null }),
        hubRow({ globalSku: "QA-M-5", listingId: "m5", seoDescription: null, aluminumMsrp: "1500", wooSku: "QA-M-5" }),
      ],
      site: noSite,
    });
    expect(q.available.msrp_blank_aluminum).toBe(true);
    expect(q.cards.msrp_blank_aluminum.map((c) => c.globalSku)).toEqual(["QA-M-1", "QA-M-2"]);
    for (const c of q.cards.msrp_blank_aluminum) {
      expect(c.liveValue).toBeNull();
      expect(c.field).toBe("price_check");
      expect(findForbiddenPriceKeys(c)).toEqual([]);
    }
    // Website-price lists still honestly wait (the snapshot has no comparable website prices).
    expect(q.available.price_rounding).toBe(false);
    expect(q.available.price_major).toBe(false);
    const summary = summarizeBuckets(q).find((s) => s.bucket === "msrp_blank_aluminum")!;
    expect(summary).toMatchObject({ count: 2, available: true, recordOnly: true, batchEligible: false });
    expect(pendingReviewCount(summarizeBuckets(q))).toBe(2);
    // The Hub loader reads the activity flag it filters on.
    expect(read("src/server/ecommerce/catalog-review-queue.ts")).toMatch(/isActive: ecommerce_listings\.is_active/);
  });

  it("R2: committed snapshot keys are the RawHarvestJson names the queue reads (no data lost to a key mismatch)", () => {
    const snapshot = JSON.parse(read("src/server/ecommerce/snapshots/three-way-harvest.snapshot.json")) as Record<string, unknown>;
    expect(Object.keys(snapshot)).toEqual(expect.arrayContaining(["generatedAt", "tab1Families", "tab2Conflicts", "tab4Contradictions"]));
    const conflicts = snapshot.tab2Conflicts as Array<Record<string, unknown>>;
    for (const c of conflicts) expect(Object.keys(c)).toEqual(expect.arrayContaining(["globalSku", "field", "hubValue", "stagingValue", "liveValue"]));
    const site = siteTruthFromHarvest(snapshot as never);
    const dimsSkus = new Set(conflicts.filter((c) => c.field === "dimensions" && parseDimsText(c.liveValue ?? c.stagingValue)).map((c) => String(c.globalSku).toUpperCase()));
    expect([...site.items.values()].filter((i) => i.dims).length).toBe(dimsSkus.size);
    const bodySkus = new Set(conflicts.filter((c) => c.field === "marketing_description" && (c.liveValue ?? c.stagingValue)).map((c) => String(c.globalSku).toUpperCase()));
    expect([...site.items.values()].filter((i) => i.bodyText).length).toBe(bodySkus.size);
    // The snapshot carries no `readOnlyPrices` / `tab3CatalogRows`: its only price text is the
    // Store API (sale-inclusive) price inside tab4 summaries, which is not the regular price the
    // preview compares, so the two price-gap lists stay "waiting for website check".
    expect(conflicts.some((c) => c.readOnlyPrices != null)).toBe(false);
    expect(snapshot.tab3CatalogRows).toBeUndefined();
    expect([...site.items.values()].some((i) => i.price != null)).toBe(false);
  });
});

/* ================================================================== AC-4.5 decide */

function seoCard(): ReviewCard {
  return buildReviewQueue({ hubRows: [hubRow()], site: noSite }).cards.seo_hub_truncated[0]!;
}

describe("AC-4.5: decisions — BATCH_ELIGIBLE 422, zero price writes, operator lock + CAS 409, audit + undo parity", () => {
  const approver = { staffId: "s1", email: internalApprovers[0]!, displayName: "QA Approver" };

  it("batch on a non-batch bucket → 422 batch_not_allowed with zero writes", async () => {
    const writeAudit = vi.fn();
    const out = await decideReviewCard(
      { bucket: "price_major", decision: "hold", cardIds: ["price_major:A:price_check", "price_major:B:price_check"], casTokens: {} },
      approver,
      { writeAudit: writeAudit as never, loadCards: async () => [] },
    );
    expect(out).toEqual({ ok: false, status: 422, error: "batch_not_allowed" });
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("any price key anywhere in the payload → 422 price_fields_forbidden, zero DB/audit writes", async () => {
    const writeAudit = vi.fn();
    const applyHubSeo = vi.fn();
    for (const payload of [
      { bucket: "price_rounding", decision: "website_right", cardIds: ["price_rounding:A:price_check"], casTokens: {}, aluminum_msrp: 1 },
      { bucket: "price_rounding", decision: "website_right", cardIds: ["price_rounding:A:price_check"], casTokens: {}, note: "x", extra: { regularPrice: "5" } },
    ]) {
      const out = await decideReviewCard(payload, approver, { writeAudit: writeAudit as never, applyHubSeo: applyHubSeo as never });
      expect(out).toEqual({ ok: false, status: 422, error: "price_fields_forbidden" });
    }
    expect(writeAudit).not.toHaveBeenCalled();
    expect(applyHubSeo).not.toHaveBeenCalled();
    expect(dbMock.ops.filter((o) => o.kind !== "select")).toEqual([]);
  });

  it("price decisions record only: audit states carry zero price keys and no Hub write happens", async () => {
    const card: ReviewCard = {
      cardId: "price_major:QA-P-2:price_check",
      bucket: "price_major",
      globalSku: "QA-P-2",
      field: "price_check",
      before: 1500,
      proposed: null,
      liveValue: 1700,
      operatorLocked: false,
      casToken: "c".repeat(64),
      listingId: "l2",
      title: "x",
      meta: {},
    };
    const writeAudit = vi.fn(async () => ({ id: "a1" }));
    const applyHubSeo = vi.fn();
    const out = await decideReviewCard(
      { bucket: "price_major", decision: "needs_rob", cardIds: [card.cardId], casTokens: { [card.cardId]: card.casToken } },
      approver,
      { loadCards: async () => [card], writeAudit: writeAudit as never, applyHubSeo: applyHubSeo as never, newBatchId: () => BATCH_ID },
    );
    expect(out.ok).toBe(true);
    expect(applyHubSeo).not.toHaveBeenCalled();
    const entry = (writeAudit.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(findForbiddenPriceKeys(entry.beforeState)).toEqual([]);
    expect(findForbiddenPriceKeys(entry.afterState)).toEqual([]);
    expect(entry.actionType).toBe(REVIEW_DECISION_ACTION_TYPE);
  });

  it("operator-locked approve → 409 operator_locked; stale casToken → 409 cas_conflict with the fresh card", async () => {
    const card = seoCard();
    const locked = { ...card, operatorLocked: true };
    const writeAudit = vi.fn();
    const lockedOut = await decideReviewCard(
      { bucket: card.bucket, decision: "approve", cardIds: [card.cardId], casTokens: { [card.cardId]: card.casToken } },
      approver,
      { loadCards: async () => [locked], writeAudit: writeAudit as never },
    );
    expect(lockedOut).toMatchObject({ ok: false, status: 409, error: "operator_locked" });
    const stale = await decideReviewCard(
      { bucket: card.bucket, decision: "approve", cardIds: [card.cardId], casTokens: { [card.cardId]: "0".repeat(64) } },
      approver,
      { loadCards: async () => [card], writeAudit: writeAudit as never },
    );
    expect(stale).toMatchObject({ ok: false, status: 409, error: "cas_conflict" });
    expect((stale as { fresh: ReviewCard[] }).fresh[0]!.casToken).toBe(card.casToken);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("SEO approve: CAS Hub update, one audit row per card sharing a batch id, before_state restorable by undo", async () => {
    const card = seoCard();
    const writeAudit = vi.fn(async () => ({ id: "a1" }));
    const applyHubSeo = vi.fn(async () => true);
    const out = await decideReviewCard(
      { bucket: card.bucket, decision: "approve", cardIds: [card.cardId], casTokens: { [card.cardId]: card.casToken } },
      approver,
      { loadCards: async () => [card], writeAudit: writeAudit as never, applyHubSeo, newBatchId: () => BATCH_ID },
    );
    expect(out).toMatchObject({ ok: true, batchId: BATCH_ID, recorded: 1, applied: 1, preview: { mode: "practice" } });
    expect(applyHubSeo).toHaveBeenCalledWith({ listingId: LISTING_ID, before: card.before, proposed: card.proposed });
    const entry = (writeAudit.mock.calls[0] as unknown as [Record<string, unknown>])[0] as {
      beforeState: Record<string, unknown>;
      afterState: Record<string, unknown>;
      batchId: string;
      entityId: string;
      entitySku: string;
      undoable: boolean;
    };
    expect(entry.batchId).toBe(BATCH_ID);
    expect(entry.undoable).toBe(true);
    expect(entry.entityId).toBe(LISTING_ID);
    expect(entry.entitySku).toBe("QA-SEO-1");
    // Flat `seo_description` + entity id/sku is the shape undoPortalAuditEntry normalizes into restoreListings.
    expect(entry.beforeState.seo_description).toBe(card.before);
    expect(entry.afterState.seo_description).toBe(card.proposed);
    expect(read("src/server/ecommerce/portal-audit-log.ts")).toMatch(/"seo_description",/);

    const lost = await decideReviewCard(
      { bucket: card.bucket, decision: "approve", cardIds: [card.cardId], casTokens: { [card.cardId]: card.casToken } },
      approver,
      { loadCards: async () => [card], writeAudit: writeAudit as never, applyHubSeo: async () => false, newBatchId: () => BATCH_ID },
    );
    expect(lost).toMatchObject({ ok: false, status: 409, error: "cas_conflict", batchId: BATCH_ID, recorded: 0 });
  });

  it("undo goes through undoPortalAuditBatch with own-session ownership; foreign batches are refused", async () => {
    const undoBatch = vi.fn(async () => ({ ok: true as const, undone: 2 }));
    expect(await undoReviewBatch(BATCH_ID, approver, { batchIsReviewBatch: async () => true, undoBatch })).toEqual({ ok: true, status: 200, undone: 2 });
    expect(undoBatch).toHaveBeenCalledWith(BATCH_ID, expect.objectContaining({ email: approver.email }), { requireActorEmail: approver.email });
    expect(await undoReviewBatch(BATCH_ID, approver, { batchIsReviewBatch: async () => false, undoBatch })).toMatchObject({ status: 404 });
    const foreign = vi.fn(async () => ({ ok: false as const, error: "Forbidden: partners may only undo changes made from their own session.", undone: 0 }));
    expect(await undoReviewBatch(BATCH_ID, approver, { batchIsReviewBatch: async () => true, undoBatch: foreign })).toMatchObject({ status: 403, error: "not_owner" });
    expect(await undoReviewBatch("not-a-uuid", approver)).toMatchObject({ status: 422 });
  });
});

/* ================================================================== 5-approver matrix */

describe("AC-4.5: 5-approver matrix on /m — 3 internal approvers decide, 2 PrimeView approvers 403 partner_isolated", () => {
  const verified = (p: { staffId: string; email: string; displayName: string; role: string }) => ({ ...p, iat: 0, exp: Number.MAX_SAFE_INTEGER });
  const access = {
    status: "ok",
    access: { features: ["products", "capture", "docs", "review"], wouldDeny: [], accessPath: "ghl", isSuperAdmin: false, schema: "ready" },
  };

  function useRealAuth(principal: { staffId: string; email: string; displayName: string; role: string }, token: string) {
    authMock.impl = (real, pathname, opts) =>
      real(pathname, opts, {
        readTokens: async () => [token],
        hasPartnerSession: async () => false,
        resolveVerified: async () => verified(principal),
        loadAccess: async () => access,
      });
  }

  function reviewDb(writes: Op[]) {
    dbMock.state.handler = (op) => {
      if (op.kind === "select" && op.table === "ecommerce_listings" && op.columns?.includes("listingId")) return [hubRow()];
      if (op.kind === "update" && op.table === "ecommerce_listings") {
        writes.push(op);
        return [{ id: LISTING_ID }];
      }
      if (op.kind === "insert" && op.table === "portal_audit_log") {
        writes.push(op);
        return [{ id: "audit-1" }];
      }
      return [];
    };
  }

  it("the tracked approver list is 3 internal + 2 partner identities", () => {
    expect(ECOMMERCE_CATALOG_APPROVER_EMAILS).toHaveLength(5);
    expect(internalApprovers).toHaveLength(3);
    expect(partnerApprovers).toHaveLength(2);
  });

  it("internal approvers: 200 through the real Layer 2 and the decide route (Practice Mode, zero website HTTP)", async () => {
    vi.stubEnv("REVIEW_DECK_WRITES", "on");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const card = seoCard();
    for (const [i, email] of internalApprovers.entries()) {
      const principal = { staffId: `staff-int-${i}`, email, displayName: `Approver ${i}`, role: "showroom_cs" };
      useRealAuth(principal, await mintStaffSessionCookie(principal as never));
      const writes: Op[] = [];
      reviewDb(writes);
      const res = await decidePost(
        jsonReq(`${HUB}/api/m/review/decide`, {
          bucket: card.bucket,
          decision: "approve",
          cardIds: [card.cardId],
          casTokens: { [card.cardId]: card.casToken },
        }),
      );
      const body = (await res.json()) as Record<string, unknown>;
      expect(res.status, email.slice(0, 3)).toBe(200);
      expect(body.ok).toBe(true);
      expect((body.preview as { mode: string }).mode).toBe("practice");
      expect(writes.map((w) => `${w.kind}:${w.table}`)).toEqual(["update:ecommerce_listings", "insert:portal_audit_log"]);
      expect(writes[0]!.set).toHaveProperty("seo_description", card.proposed);
      expect(Object.keys(writes[0]!.set ?? {}).sort()).toEqual(["seo_description", "updated_at", "version"]);
      expect(writes[1]!.values?.action_type).toBe(REVIEW_DECISION_ACTION_TYPE);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("PrimeView approvers (and an outside partner): 403 partner_isolated on every Phase 4 route, decided before the roster", async () => {
    vi.stubEnv("REVIEW_DECK_WRITES", "on");
    for (const [i, email] of [...partnerApprovers, OUTSIDE_EMAIL].entries()) {
      const principal = { staffId: `staff-p-${i}`, email, displayName: `Partner ${i}`, role: "showroom_cs" };
      const token = await mintStaffSessionCookie(principal as never);
      useRealAuth(principal, token);
      const res = await decidePost(jsonReq(`${HUB}/api/m/review/decide`, { bucket: "seo_hub_truncated", decision: "approve", cardIds: ["x"], casTokens: {} }));
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ ok: false, error: "partner_isolated" });
      const docs = await docsPost(jsonReq(`${HUB}/api/m/docs/customer`, { action: "sign-upload" }));
      expect(docs.status).toBe(403);
      expect(dbMock.ops.filter((o) => o.kind !== "select")).toEqual([]);

      // Layer 1 proxy: 403, never a Location bounce.
      for (const p of ["/m/docs", "/m/review", "/api/m/review/decide", "/api/m/docs/customer"]) {
        expect(isPartnerRestrictedInternalPath(p), p).toBe(true);
        const r = await proxy(
          new NextRequest(`${HUB}${p}`, { headers: { cookie: `${STANDALONE_STAFF_SESSION_COOKIE}=${token}` } }),
        );
        expect(r.status, p).toBe(403);
        expect(r.headers.get("location"), p).toBeNull();
      }
    }
  });

  it("a non-approver internal staff member gets 403 not_approver (verified identity, not a client flag)", async () => {
    vi.stubEnv("REVIEW_DECK_WRITES", "on");
    authMock.result = staffResult(NON_APPROVER_INTERNAL_EMAIL);
    const card = seoCard();
    reviewDb([]);
    const res = await decidePost(
      jsonReq(`${HUB}/api/m/review/decide`, { bucket: card.bucket, decision: "approve", cardIds: [card.cardId], casTokens: { [card.cardId]: card.casToken }, canApprove: true }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ok: false, error: "not_approver", message: M_COPY.reviewNotApprover });
  });

  it("R3: the route gates decide AND undo on the verified email before 413/423 — the review tool alone never decides", async () => {
    // Readonly (default) flag: Stage 3 answered 423 to a non-approver; the approver gate now comes first.
    const spoofed = staffResult(NON_APPROVER_INTERNAL_EMAIL, ["review"]);
    (spoofed.staff as { canApproveCatalog: boolean }).canApproveCatalog = true; // a stale/forged principal flag is ignored
    authMock.result = spoofed;
    const card = seoCard();
    const readonlyRes = await decidePost(
      jsonReq(`${HUB}/api/m/review/decide`, { bucket: card.bucket, decision: "approve", cardIds: [card.cardId], casTokens: { [card.cardId]: card.casToken } }),
    );
    expect(readonlyRes.status).toBe(403);
    expect(await readonlyRes.json()).toEqual({ ok: false, error: "not_approver", message: M_COPY.reviewNotApprover });

    vi.stubEnv("REVIEW_DECK_WRITES", "on");
    const undoRes = await decidePost(jsonReq(`${HUB}/api/m/review/decide`, { action: "undo", batchId: BATCH_ID }));
    expect(undoRes.status).toBe(403);
    expect((await undoRes.json()).error).toBe("not_approver");
    const big = await decidePost(jsonReq(`${HUB}/api/m/review/decide`, { pad: "x".repeat(20000) }));
    expect(big.status).toBe(403);
    expect(dbMock.ops).toEqual([]);

    // Service layer (defense in depth): undo by a non-approver is refused before any read.
    const batchIsReviewBatch = vi.fn(async () => true);
    const undoBatch = vi.fn();
    expect(
      await undoReviewBatch(BATCH_ID, { staffId: "s", email: NON_APPROVER_INTERNAL_EMAIL, displayName: "QA" }, { batchIsReviewBatch, undoBatch: undoBatch as never }),
    ).toEqual({ ok: false, status: 403, error: "not_approver" });
    expect(batchIsReviewBatch).not.toHaveBeenCalled();
    expect(undoBatch).not.toHaveBeenCalled();

    const src = read("src/app/api/m/review/decide/route.ts");
    const iAuth = src.indexOf("if (!auth.ok) return mobileAuthErrorResponse(auth);");
    const iGate = src.indexOf("canApproveCatalogProducts({ email: verifiedEmail");
    expect(iAuth).toBeGreaterThan(0);
    expect(iGate).toBeGreaterThan(iAuth);
    expect(iGate).toBeLessThan(src.indexOf("if (oversized)"));
    expect(iGate).toBeLessThan(src.indexOf("reviewDeckWritesMode()"));
  });
});

/* ================================================================== AC-4.6 / AC-4.7 / AC-4.8 */

describe("AC-4.6 / AC-4.7 / AC-4.8: readonly 423, Practice Mode zero website HTTP, plain-English errors", () => {
  it("REVIEW_DECK_WRITES readonly (default) → 423 before any read or write", async () => {
    expect(reviewDeckWritesMode({})).toBe("readonly");
    expect(reviewDeckWritesMode({ REVIEW_DECK_WRITES: "On" })).toBe("on");
    authMock.result = staffResult(internalApprovers[0]!);
    const res = await decidePost(jsonReq(`${HUB}/api/m/review/decide`, { bucket: "seo_hub_truncated", decision: "approve", cardIds: ["x"], casTokens: {} }));
    expect(res.status).toBe(423);
    expect((await res.json()).message).toBe(M_COPY.reviewWritesPaused);
    expect(dbMock.ops).toEqual([]);
  });

  it("413 before validation for oversized bodies (auth still runs first)", async () => {
    authMock.result = { ok: false, status: 401, reason: "unauthenticated" };
    const big = jsonReq(`${HUB}/api/m/review/decide`, { pad: "x".repeat(20000) });
    expect((await decidePost(big)).status).toBe(401);
    authMock.result = staffResult(internalApprovers[0]!);
    const big2 = jsonReq(`${HUB}/api/m/review/decide`, { pad: "x".repeat(20000) });
    expect((await decidePost(big2)).status).toBe(413);
  });

  it("Practice Mode: a dims batch approve records decisions and opens zero HTTP sockets", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const site: SiteTruth = {
      items: new Map([
        ["QA-D-1", { globalSku: "QA-D-1", name: null, price: null, dims: [40, 40, 46], bodyText: null }],
        ["QA-D-2", { globalSku: "QA-D-2", name: null, price: null, dims: [40, 40, 46], bodyText: null }],
      ]),
      seoMetaAvailable: false,
      generatedAt: null,
    };
    const q = buildReviewQueue({
      hubRows: [hubRow({ globalSku: "QA-D-1", listingId: "d1", seoDescription: null }), hubRow({ globalSku: "QA-D-2", listingId: "d2", seoDescription: null })],
      site,
    });
    const cards = q.cards.dims_site_crate;
    expect(cards).toHaveLength(2);
    const writeAudit = vi.fn(async () => ({ id: "a" }));
    const out = await decideReviewCard(
      { bucket: "dims_site_crate", decision: "approve", cardIds: cards.map((c) => c.cardId), casTokens: Object.fromEntries(cards.map((c) => [c.cardId, c.casToken])) },
      { staffId: "s", email: internalApprovers[0]!, displayName: "QA" },
      { loadCards: async () => cards, writeAudit: writeAudit as never, newBatchId: () => BATCH_ID },
    );
    expect(out).toMatchObject({ ok: true, recorded: 2, applied: 0, preview: { mode: "practice" } });
    expect((out as { preview: { items: Array<{ when: string }> } }).preview.items.every((i) => i.when === "next_website_push")).toBe(true);
    expect(writeAudit).toHaveBeenCalledTimes(2);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("the review queue and decide route import no website client and never call fetch", () => {
    for (const rel of ["src/server/ecommerce/catalog-review-queue.ts", "src/app/api/m/review/decide/route.ts"]) {
      const src = read(rel);
      const imports = [...src.matchAll(/from "([^"]+)"/g)].map((m) => m[1]!);
      for (const imp of imports) expect(imp, rel).not.toMatch(/woocommerce|woo-|wordpress|\/wp-|katana|clover|qbo|ghl-/i);
      expect(src, rel).not.toMatch(/\bfetch\(/);
    }
  });

  it("server failures answer plain English and never echo raw error text", async () => {
    vi.stubEnv("REVIEW_DECK_WRITES", "on");
    authMock.result = staffResult(internalApprovers[0]!);
    dbMock.state.handler = () => {
      throw new Error('relation "secret_internal_table" does not exist at db.example.supabase.co');
    };
    const card = seoCard();
    const res = await decidePost(
      jsonReq(`${HUB}/api/m/review/decide`, { bucket: card.bucket, decision: "approve", cardIds: [card.cardId], casTokens: { [card.cardId]: card.casToken } }),
    );
    const text = await res.text();
    expect(res.status).toBe(500);
    expect(text).not.toMatch(/secret_internal_table|supabase/);
    expect(JSON.parse(text)).toEqual({ ok: false, error: "review_failed", message: M_COPY.reviewErrorGeneric });

    vi.stubEnv("COLLECTION_DOCS_PICKER", "on");
    let probe = 0;
    dbMock.state.handler = (op) => {
      if (op.kind === "select" && probe < 2) {
        probe += 1;
        return [];
      }
      throw new Error("insert failed on storage.supabase.co bucket internals");
    };
    const docs = await docsPost(
      jsonReq(`${HUB}/api/m/docs/customer`, {
        action: "create-draft",
        documentId: DOC_ID,
        storagePath: `customer-docs/${DOC_ID}/care.pdf`,
        filename: "care.pdf",
        byteSize: 100,
        title: "Harbor Care",
        documentType: "care_guide",
      }),
    );
    const docsText = await docs.text();
    expect(docs.status).toBe(500);
    expect(docsText).not.toMatch(/supabase|bucket internals/);
    expect(JSON.parse(docsText).message).toBe(M_COPY.docsErrorGeneric);
  });

  it("findBannedUiJargon is [] across M_COPY and the JSX text of every Phase 4 screen", () => {
    for (const [k, v] of Object.entries(M_COPY)) expect(findBannedUiJargon(v), k).toEqual([]);
    for (const rel of [
      "src/app/(phone)/m/docs/page.tsx",
      "src/app/(phone)/m/review/page.tsx",
      "src/app/(phone)/m/apps/page.tsx",
      "src/components/m/ReviewDiffCard.tsx",
    ]) {
      const src = read(rel);
      const jsxText = [...src.matchAll(/>([^<>{}]+)</g)].map((m) => m[1]!.trim()).filter(Boolean);
      for (const t of jsxText) expect(findBannedUiJargon(t), `${rel}: ${t}`).toEqual([]);
    }
  });

  it("Phase 4 pages keep the exact Phase 2.6 failure order and client widgets stay client-safe", () => {
    for (const [rel, route, feature] of [
      ["src/app/(phone)/m/docs/page.tsx", "/m/docs", "docs"],
      ["src/app/(phone)/m/review/page.tsx", "/m/review", "review"],
    ] as const) {
      const src = read(rel);
      expect(src).toContain(`await requireMobileStaff("${route}", { requiredFeature: "${feature}" })`);
      const i401 = src.indexOf("auth.status === 401");
      const iPartner = src.indexOf('auth.reason === "partner_isolated"');
      const iUnavailable = src.indexOf('auth.reason === "access_unavailable"');
      const iForbidden = src.indexOf("forbidden();");
      expect(i401).toBeGreaterThan(0);
      expect(i401).toBeLessThan(iPartner);
      expect(iPartner).toBeLessThan(iUnavailable);
      expect(iUnavailable).toBeLessThan(iForbidden);
      expect(src).toContain('data-m-partner-restricted="true"');
      expect(src).toContain('<span data-m-active="apps" hidden />');
    }
    const client = read("src/components/m/ReviewDiffCard.tsx");
    expect(client.startsWith('"use client";')).toBe(true);
    expect(client).not.toMatch(/from "@\/server\//);
    expect(client).not.toMatch(/internal-route-guard|localStorage|sessionStorage/);
    expect(client).not.toMatch(/window\.location\.(?:href|assign)\s*=/);
    const apps = read("src/app/(phone)/m/apps/page.tsx");
    expect(apps).toMatch(/auth\.staff\.features\.includes\("docs"\)/);
    expect(apps).toMatch(/auth\.staff\.features\.includes\("review"\)/);
    expect(apps).toMatch(/showReviewTile && auth\.staff\.canApproveCatalog/);
  });

  it("Next route files export only handlers and route config", () => {
    for (const rel of [
      "src/app/docs/specs/[slug]/route.ts",
      "src/app/api/m/docs/private/[docId]/[filename]/route.ts",
      "src/app/api/m/docs/customer/route.ts",
      "src/app/api/m/review/decide/route.ts",
    ]) {
      const names = [...read(rel).matchAll(/^export\s+(?:async\s+)?(?:function|const|let|class)\s+(\w+)/gm)].map((m) => m[1]!);
      for (const n of names) expect(["GET", "HEAD", "POST", "runtime", "dynamic", "maxDuration"], `${rel}: ${n}`).toContain(n);
    }
  });
});
