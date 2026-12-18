import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { NonRetriableError } from "inngest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSeedCliArgs } from "../scripts/ops/seed-supplier-vendor-map";
import {
  runPostKatanaPoBill,
  runRedriveKatanaPoBill,
  type PoBillPostStepLike,
  type QboPostDeps,
} from "@/inngest/katana-po-bill-post";
import {
  runSyncKatanaPoReceived,
  type HydratedKatanaPo,
  type PoReceivedStepLike,
} from "@/inngest/katana-po-received";
import type { MiddlewareDb } from "@/server/db/client";
import * as schema from "@/server/db/schema";
import {
  katana_po_bills,
  katana_supplier_vendor_map,
} from "@/server/db/schema";
import {
  evaluateBillCutoverDate,
  getQboBillLaneMode,
  receiptFingerprint,
  resolveKatanaPoBillExpenseAccountId,
  type PoReceiptRow,
} from "@/server/katana/po-receipt-ledger";
import {
  lookupSupplierVendorMapping,
  parseSupplierVendorMapCsv,
} from "@/server/katana/supplier-vendor-map";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const BASE_PGLITE_DDL = `
  CREATE TYPE "order_intake_status" AS ENUM ('received', 'approved', 'pushed', 'failed', 'rejected');
  CREATE TYPE "saga_status" AS ENUM (
    'PENDING',
    'IN_PROGRESS',
    'COMPLETED',
    'COMPENSATING',
    'COMPENSATED',
    'SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION',
    'AWAITING_DEPOSIT'
  );
  CREATE TABLE "order_intake" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "ghl_opportunity_id" text NOT NULL UNIQUE,
    "status" "order_intake_status" DEFAULT 'received' NOT NULL,
    "raw_payload" jsonb NOT NULL,
    "created_at" timestamp DEFAULT now() NOT NULL,
    "updated_at" timestamp DEFAULT now() NOT NULL
  );
  CREATE TABLE "custom_build_jobs" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "client_slug" text NOT NULL,
    "display_name" text NOT NULL,
    "ghl_opportunity_id" text UNIQUE,
    "created_by" text NOT NULL,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT now() NOT NULL
  );
  CREATE TABLE "saga_runs" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "saga_type" text NOT NULL,
    "correlation_key" text NOT NULL,
    "status" "saga_status" DEFAULT 'PENDING' NOT NULL,
    "current_step" text,
    "paid_at" timestamp with time zone,
    "last_error" text,
    "release_requested_at" timestamp with time zone,
    "release_source" text,
    "release_requested_by" text,
    "release_reason" text,
    "deposit_cents" integer,
    "deposit_ref" text,
    "deposit_recorded_at" timestamp with time zone,
    "release_attempts" integer,
    "released_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT now() NOT NULL
  );
  CREATE UNIQUE INDEX "saga_runs_type_correlation_uidx" ON "saga_runs" ("saga_type", "correlation_key");
  CREATE TABLE "dlq_events" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "run_id" text NOT NULL UNIQUE,
    "function_id" text NOT NULL,
    "event_name" text NOT NULL,
    "error_message" text NOT NULL,
    "original_event" jsonb NOT NULL,
    "alert_sent" boolean DEFAULT false NOT NULL,
    "alert_attempts" integer DEFAULT 0 NOT NULL,
    "alert_last_error" text,
    "alert_next_at" timestamp with time zone,
    "status" text DEFAULT 'open' NOT NULL,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT now() NOT NULL
  );
`;

async function applySqlMigration(pg: PGlite, rel: string) {
  const migrationSql = read(rel);
  const statements = migrationSql
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter((s) => s.replace(/^\s*--.*$/gm, "").trim().length > 0);
  for (const stmt of statements) {
    await pg.exec(stmt);
  }
}

async function createPr03Db(options: { apply0091?: boolean } = {}): Promise<{
  pg: PGlite;
  db: MiddlewareDb;
}> {
  const pg = new PGlite();
  await pg.exec(BASE_PGLITE_DDL);
  await applySqlMigration(
    pg,
    "src/server/db/migrations/0057_katana_reverse_flow.sql",
  );
  if (options.apply0091 !== false) {
    await applySqlMigration(
      pg,
      "src/server/db/migrations/0091_bill_lane_cutover_and_supplier_map.sql",
    );
  }
  const db = drizzle(pg, { schema }) as unknown as MiddlewareDb;
  return { pg, db };
}

function makeStep(): {
  step: PoReceivedStepLike & PoBillPostStepLike;
  sentEvents: Array<{ id?: string; name: string; data: Record<string, unknown> }>;
} {
  const sentEvents: Array<{ id?: string; name: string; data: Record<string, unknown> }> = [];
  const step: PoReceivedStepLike & PoBillPostStepLike = {
    run: async (_id, fn) => fn(),
    sendEvent: async (_id, payload) => {
      sentEvents.push(payload);
      return { ids: [payload.id ?? "evt"] };
    },
  };
  return { step, sentEvents };
}

function makeFakeQbo(overrides: Partial<QboPostDeps> = {}) {
  const postedCalls: Array<Parameters<QboPostDeps["createVendorBill"]>[0]> = [];
  const deps: QboPostDeps = {
    fetchVendorById: vi.fn(async (id: string) => ({
      id,
      displayName: "Industrial Metal Supply Co",
      active: true,
      currency: "USD",
    })),
    findBillsByDocNumber: vi.fn(async () => []),
    findPurchasesByDocNumber: vi.fn(async () => []),
    createVendorBill: vi.fn(async (input) => {
      postedCalls.push(input);
      const cents = input.lines.reduce(
        (s: number, l: { amountCents: number }) => s + l.amountCents,
        0,
      );
      return {
        billId: `QBO-BILL-${postedCalls.length}`,
        vendorId: input.qboVendorId,
        totalDollars: (cents / 100).toFixed(2),
      };
    }),
    fetchBillById: vi.fn(async () => null),
    fetchVendorCreditById: vi.fn(async () => null),
    ...overrides,
  };
  return { deps, postedCalls };
}

function makePo(params: {
  katanaPoId: number;
  orderNo: string;
  supplierId: number | null;
  receivedDateIso: string;
  qty?: number;
  priceCents?: number;
}): HydratedKatanaPo {
  const rows: PoReceiptRow[] = [
    {
      rowId: params.katanaPoId * 10 + 1,
      sku: "RM-ALUM-2X2",
      description: "Aluminum Square Tube 2x2",
      receivedQtyCumulative: params.qty ?? 5,
      pricePerUnitCents: params.priceCents ?? 2500,
      receivedDateIso: params.receivedDateIso,
    },
  ];
  return {
    katanaPoId: params.katanaPoId,
    orderNo: params.orderNo,
    currency: "USD",
    poCreatedAtIso: params.receivedDateIso,
    rows,
    fingerprint: receiptFingerprint(params.katanaPoId, rows),
    supplierId: params.supplierId,
    supplierName: params.supplierId ? "Industrial Metal Supply Co" : null,
    // Supplier tagging in Katana is frozen — vendor resolution comes from katana_supplier_vendor_map.
    qboVendorId: null,
    vendorRefError: params.supplierId ? "vendor_qbo_id_missing" : "supplier_missing",
  };
}

describe("PR-03 pure helpers: lane mode, cutover date, expense account map, CSV parser & CLI args", () => {
  it("getQboBillLaneMode fails closed to log for unset, blank, and non-live values", () => {
    expect(getQboBillLaneMode({})).toBe("log");
    expect(getQboBillLaneMode({ QBO_BILL_LANE_MODE: "" })).toBe("log");
    expect(getQboBillLaneMode({ QBO_BILL_LANE_MODE: "log" })).toBe("log");
    expect(getQboBillLaneMode({ QBO_BILL_LANE_MODE: "true" })).toBe("log");
    expect(getQboBillLaneMode({ QBO_BILL_LANE_MODE: "LIVE " })).toBe("live");
  });

  it("evaluateBillCutoverDate fails closed when QBO_BILL_CUTOVER_DATE is unset, malformed, or after receipt_date", () => {
    expect(evaluateBillCutoverDate("2026-11-01", {})).toMatchObject({ ok: false });
    expect(
      evaluateBillCutoverDate("2026-11-01", { QBO_BILL_CUTOVER_DATE: "not-a-date" }),
    ).toMatchObject({ ok: false });
    expect(
      evaluateBillCutoverDate("2026-11-01", { QBO_BILL_CUTOVER_DATE: "2026-02-30" }),
    ).toMatchObject({ ok: false });
    expect(
      evaluateBillCutoverDate("2026-10-31", { QBO_BILL_CUTOVER_DATE: "2026-11-01" }),
    ).toMatchObject({ ok: false });
    expect(
      evaluateBillCutoverDate(null, { QBO_BILL_CUTOVER_DATE: "2026-11-01" }),
    ).toMatchObject({ ok: false });
    expect(
      evaluateBillCutoverDate("2026-11-01", { QBO_BILL_CUTOVER_DATE: "2026-11-01" }),
    ).toEqual({
      ok: true,
      cutoverDate: "2026-11-01",
      receiptDate: "2026-11-01",
    });
  });

  it("resolveKatanaPoBillExpenseAccountId reads supplier map account first, keeps 218 fallback, and respects perpetual 319", () => {
    expect(resolveKatanaPoBillExpenseAccountId("9999", {}, "214")).toBe("214");
    expect(resolveKatanaPoBillExpenseAccountId("200", {}, "219")).toBe("219");
    expect(resolveKatanaPoBillExpenseAccountId("9999", {})).toBe("218");
    expect(
      resolveKatanaPoBillExpenseAccountId(
        "9999",
        {
          KATANA_PO_BILL_ACCOUNTING_MODE: "perpetual_raw_materials_319",
          QBO_RAW_MATERIALS_ASSET_ACCOUNT_ID: "319",
        },
        "214",
      ),
    ).toBe("319");
  });

  it("parseSupplierVendorMapCsv validates headers, IDs, duplicates, and seed CLI defaults strictly to dry-run", () => {
    const csv = [
      "katana_supplier_id,supplier_name,qbo_vendor_id,qbo_account_id",
      '1001,"Industrial Metal Supply Co",1192,214',
      "1002,Just Foam Inc.,200,222",
    ].join("\n");
    const parsed = parseSupplierVendorMapCsv(csv, "RobG");
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toEqual({
      katanaSupplierId: "1001",
      supplierName: "Industrial Metal Supply Co",
      qboVendorId: "1192",
      qboAccountId: "214",
      approvedBy: "RobG",
    });

    const badCsv = [
      "katana_supplier_id,supplier_name,qbo_vendor_id,qbo_account_id",
      "1001,Vendor A,0,214",
      "1001,Vendor Dup,1192,abc",
    ].join("\n");
    const bad = parseSupplierVendorMapCsv(badCsv, "RobG");
    expect(bad.errors.length).toBeGreaterThanOrEqual(2);

    expect(parseSeedCliArgs(["--csv", "map.csv"])).toMatchObject({
      csvPath: "map.csv",
      apply: false,
    });
    expect(
      parseSeedCliArgs(["--csv=map.csv", "--apply", "--dry-run", "--approved-by=RobG"]),
    ).toMatchObject({
      apply: false,
    });
    expect(
      parseSeedCliArgs(["--csv=map.csv", "--apply", "--approved-by=RobG"]),
    ).toMatchObject({
      csvPath: "map.csv",
      apply: true,
      approvedBy: "RobG",
    });
  });
});

describe("PR-03 vendor bill lane: strict fail-closed order, Purchase collision, supplier map, log mode, idempotency", () => {
  let pg: PGlite;
  let db: MiddlewareDb;

  const BASE_LIVE_ENV: Record<string, string> = {
    ORDER_PIPELINE_MODE: "live",
    QBO_LEDGER_MODE: "live",
    QBO_BILL_CUTOVER_DATE: "2026-11-01",
    QBO_BILL_LANE_MODE: "live",
    LEDGER_COMPANY_TIMEZONE: "America/Phoenix",
  };

  beforeEach(async () => {
    const created = await createPr03Db({ apply0091: true });
    pg = created.pg;
    db = created.db;
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await pg.close();
  });

  async function seedMappedSupplier(
    katanaSupplierId = "5001",
    qboVendorId = "1192",
    qboAccountId = "214",
  ) {
    await db.insert(katana_supplier_vendor_map).values({
      katana_supplier_id: katanaSupplierId,
      supplier_name: "Industrial Metal Supply Co",
      qbo_vendor_id: qboVendorId,
      qbo_account_id: qboAccountId,
      approved_by: "RobGDevelopment",
    });
  }

  it("Gate (1) pre_cutover wins over unmapped supplier, Purchase collision, and log mode (0 QBO calls)", async () => {
    const po = makePo({
      katanaPoId: 101,
      orderNo: "PO-2026-0101",
      supplierId: 9999, // unmapped!
      receivedDateIso: "2026-10-31T18:00:00.000Z", // before 2026-11-01
    });
    const env = { ...BASE_LIVE_ENV, QBO_BILL_LANE_MODE: "log" };
    const s = makeStep();
    const rec = await runSyncKatanaPoReceived(
      { event: { data: { purchaseOrderId: po.katanaPoId } }, step: s.step },
      { getDb: () => db, fetchPo: async () => po, env },
    );

    expect(rec).toMatchObject({
      ok: true,
      parked: true,
      parkReason: "pre_cutover",
    });
    expect(s.sentEvents).toHaveLength(0);

    const [row] = await db
      .select()
      .from(katana_po_bills)
      .where(eq(katana_po_bills.katana_po_id, po.katanaPoId));
    expect(row?.status).toBe("requires_manual_intervention");
    expect(row?.park_reason).toBe("pre_cutover");
  });

  it("Gate (1) unset QBO_BILL_CUTOVER_DATE parks pre_cutover in both received and bill-post handlers (0 QBO calls)", async () => {
    const po = makePo({
      katanaPoId: 102,
      orderNo: "PO-2026-0102",
      supplierId: 5001,
      receivedDateIso: "2026-11-10T18:00:00.000Z",
    });
    await seedMappedSupplier("5001");

    const envNoCutover = {
      ORDER_PIPELINE_MODE: "live",
      QBO_LEDGER_MODE: "live",
      QBO_BILL_LANE_MODE: "live",
      LEDGER_COMPANY_TIMEZONE: "America/Phoenix",
    };

    const s1 = makeStep();
    const rec = await runSyncKatanaPoReceived(
      { event: { data: { purchaseOrderId: po.katanaPoId } }, step: s1.step },
      { getDb: () => db, fetchPo: async () => po, env: envNoCutover },
    );
    expect(rec).toMatchObject({ ok: true, parked: true, parkReason: "pre_cutover" });
    expect(s1.sentEvents).toHaveLength(0);

    // Also test direct runPostKatanaPoBill enforcement on a pending row when cutover is unset.
    const poDirect = makePo({
      katanaPoId: 103,
      orderNo: "PO-2026-0103",
      supplierId: 5001,
      receivedDateIso: "2026-11-10T18:00:00.000Z",
    });
    const s2 = makeStep();
    await runSyncKatanaPoReceived(
      { event: { data: { purchaseOrderId: poDirect.katanaPoId } }, step: s2.step },
      { getDb: () => db, fetchPo: async () => poDirect, env: BASE_LIVE_ENV },
    );
    const { deps: qbo, postedCalls } = makeFakeQbo();
    const directRes = await runPostKatanaPoBill(
      { event: { data: s2.sentEvents[0]!.data }, step: s2.step },
      { getDb: () => db, qbo, env: envNoCutover },
    );
    expect(directRes).toMatchObject({ ok: true, parked: true, parkReason: "pre_cutover" });
    expect(qbo.fetchVendorById).not.toHaveBeenCalled();
    expect(qbo.findBillsByDocNumber).not.toHaveBeenCalled();
    expect(qbo.findPurchasesByDocNumber).not.toHaveBeenCalled();
    expect(postedCalls).toHaveLength(0);
  });

  it("Gate (2) supplier_unmapped wins over Purchase collision and log mode (0 QBO calls, 0 POSTs)", async () => {
    const po = makePo({
      katanaPoId: 201,
      orderNo: "PO-2026-0201",
      supplierId: 8888, // not in katana_supplier_vendor_map
      receivedDateIso: "2026-11-10T18:00:00.000Z",
    });
    const env = { ...BASE_LIVE_ENV, QBO_BILL_LANE_MODE: "log" };
    const s = makeStep();
    await runSyncKatanaPoReceived(
      { event: { data: { purchaseOrderId: po.katanaPoId } }, step: s.step },
      { getDb: () => db, fetchPo: async () => po, env },
    );

    const { deps: qbo, postedCalls } = makeFakeQbo({
      findPurchasesByDocNumber: vi.fn(async (doc) => [
        { id: "PUR-1", docNumber: doc, entityId: "1192", totalCents: 12500 },
      ]),
    });

    await expect(
      runPostKatanaPoBill(
        { event: { data: s.sentEvents[0]!.data }, step: s.step },
        { getDb: () => db, qbo, env },
      ),
    ).rejects.toThrow(NonRetriableError);

    expect(qbo.fetchVendorById).not.toHaveBeenCalled();
    expect(qbo.findPurchasesByDocNumber).not.toHaveBeenCalled();
    expect(postedCalls).toHaveLength(0);

    const [row] = await db
      .select()
      .from(katana_po_bills)
      .where(eq(katana_po_bills.katana_po_id, po.katanaPoId));
    expect(row?.status).toBe("requires_manual_intervention");
    expect(row?.park_reason).toBe("supplier_unmapped");
  });

  it("Live-DB safety: unapplied katana_supplier_vendor_map table (42P01) fails closed cleanly without crashing intake", async () => {
    const unmigrated = await createPr03Db({ apply0091: false });
    try {
      const lookup = await lookupSupplierVendorMapping(unmigrated.db, 5001);
      expect(lookup.status).toBe("table_unavailable");

      const po = makePo({
        katanaPoId: 202,
        orderNo: "PO-2026-0202",
        supplierId: 5001,
        receivedDateIso: "2026-11-10T18:00:00.000Z",
      });
      const s = makeStep();
      const rec = await runSyncKatanaPoReceived(
        { event: { data: { purchaseOrderId: po.katanaPoId } }, step: s.step },
        { getDb: () => unmigrated.db, fetchPo: async () => po, env: BASE_LIVE_ENV },
      );
      expect(rec).toMatchObject({ ok: true, queued: true });

      const { deps: qbo, postedCalls } = makeFakeQbo();
      await expect(
        runPostKatanaPoBill(
          { event: { data: s.sentEvents[0]!.data }, step: s.step },
          { getDb: () => unmigrated.db, qbo, env: BASE_LIVE_ENV },
        ),
      ).rejects.toThrow(NonRetriableError);

      expect(postedCalls).toHaveLength(0);
      expect(qbo.fetchVendorById).not.toHaveBeenCalled();

      // Even before migration 0091 widens the CHECK constraint, row is safely parked (fallback config_missing with [supplier_unmapped] detail).
      const [row] = await unmigrated.db
        .select()
        .from(katana_po_bills)
        .where(eq(katana_po_bills.katana_po_id, po.katanaPoId));
      expect(row?.status).toBe("requires_manual_intervention");
      expect(row?.last_error).toContain("supplier_unmapped");
    } finally {
      await unmigrated.pg.close();
    }
  });

  it("Gate (3) Purchase collision wins over log mode and parks purchase_collision with 0 QBO POSTs", async () => {
    await seedMappedSupplier("5001", "1192", "214");
    const po = makePo({
      katanaPoId: 301,
      orderNo: "PO-2026-0301",
      supplierId: 5001,
      receivedDateIso: "2026-11-12T18:00:00.000Z",
    });
    const env = { ...BASE_LIVE_ENV, QBO_BILL_LANE_MODE: "log" };
    const s = makeStep();
    await runSyncKatanaPoReceived(
      { event: { data: { purchaseOrderId: po.katanaPoId } }, step: s.step },
      { getDb: () => db, fetchPo: async () => po, env },
    );

    const { deps: qbo, postedCalls } = makeFakeQbo({
      findPurchasesByDocNumber: vi.fn(async (doc) => [
        { id: "PUR-909", docNumber: doc, entityId: "1192", totalCents: 12500 },
      ]),
    });

    await expect(
      runPostKatanaPoBill(
        { event: { data: s.sentEvents[0]!.data }, step: s.step },
        { getDb: () => db, qbo, env },
      ),
    ).rejects.toThrow(NonRetriableError);

    expect(qbo.findPurchasesByDocNumber).toHaveBeenCalledWith("PO-2026-0301");
    expect(postedCalls).toHaveLength(0);

    const [row] = await db
      .select()
      .from(katana_po_bills)
      .where(eq(katana_po_bills.katana_po_id, po.katanaPoId));
    expect(row?.status).toBe("requires_manual_intervention");
    expect(row?.park_reason).toBe("purchase_collision");
  });

  it("Gate (3) Bill collision parks qbo_bill_mismatch with 0 QBO POSTs", async () => {
    await seedMappedSupplier("5001", "1192", "214");
    const po = makePo({
      katanaPoId: 302,
      orderNo: "PO-2026-0302",
      supplierId: 5001,
      receivedDateIso: "2026-11-12T18:00:00.000Z",
    });
    const s = makeStep();
    await runSyncKatanaPoReceived(
      { event: { data: { purchaseOrderId: po.katanaPoId } }, step: s.step },
      { getDb: () => db, fetchPo: async () => po, env: BASE_LIVE_ENV },
    );

    const { deps: qbo, postedCalls } = makeFakeQbo({
      findBillsByDocNumber: vi.fn(async (doc) => [
        { id: "BILL-MANUAL-1", docNumber: doc, vendorId: "1192", totalCents: 99999 },
      ]),
    });

    await expect(
      runPostKatanaPoBill(
        { event: { data: s.sentEvents[0]!.data }, step: s.step },
        { getDb: () => db, qbo, env: BASE_LIVE_ENV },
      ),
    ).rejects.toThrow(NonRetriableError);

    expect(postedCalls).toHaveLength(0);
    const [row] = await db
      .select()
      .from(katana_po_bills)
      .where(eq(katana_po_bills.katana_po_id, po.katanaPoId));
    expect(row?.park_reason).toBe("qbo_bill_mismatch");
  });

  it("Gate (4) QBO_BILL_LANE_MODE=log (and unset default) parks lane_log_mode with 0 QBO POSTs; redrive in live posts 1 Bill", async () => {
    await seedMappedSupplier("5001", "1192", "214");
    const po = makePo({
      katanaPoId: 401,
      orderNo: "PO-2026-0401",
      supplierId: 5001,
      receivedDateIso: "2026-11-15T18:00:00.000Z",
    });
    const logEnv = {
      ORDER_PIPELINE_MODE: "live",
      QBO_LEDGER_MODE: "live",
      QBO_BILL_CUTOVER_DATE: "2026-11-01",
      // QBO_BILL_LANE_MODE intentionally omitted -> defaults to "log"
      LEDGER_COMPANY_TIMEZONE: "America/Phoenix",
    };

    const s1 = makeStep();
    await runSyncKatanaPoReceived(
      { event: { data: { purchaseOrderId: po.katanaPoId } }, step: s1.step },
      { getDb: () => db, fetchPo: async () => po, env: logEnv },
    );

    const { deps: qbo, postedCalls } = makeFakeQbo();
    const parked = await runPostKatanaPoBill(
      { event: { data: s1.sentEvents[0]!.data }, step: s1.step },
      { getDb: () => db, qbo, env: logEnv },
    );
    expect(parked).toMatchObject({
      ok: true,
      parked: true,
      parkReason: "lane_log_mode",
    });
    expect(postedCalls).toHaveLength(0);

    const [rowParked] = await db
      .select()
      .from(katana_po_bills)
      .where(eq(katana_po_bills.katana_po_id, po.katanaPoId));
    expect(rowParked?.status).toBe("requires_manual_intervention");
    expect(rowParked?.park_reason).toBe("lane_log_mode");

    // Re-evaluate parked row via redrive once QBO_BILL_LANE_MODE=live -> 1 POST with mapped vendor + account!
    const sRedrive = makeStep();
    const reopened = await runRedriveKatanaPoBill(
      {
        event: {
          data: {
            billRowId: rowParked!.id,
            katanaPoId: po.katanaPoId,
            expectedRedriveCount: 0,
            operator: "RobGDevelopment",
          },
        },
        step: sRedrive.step,
      },
      { getDb: () => db },
    );
    expect(reopened).toEqual({ ok: true, reopened: true, redriveSeq: 1 });

    const liveRes = await runPostKatanaPoBill(
      { event: { data: sRedrive.sentEvents[0]!.data }, step: sRedrive.step },
      { getDb: () => db, qbo, env: BASE_LIVE_ENV },
    );
    expect(liveRes).toMatchObject({
      ok: true,
      posted: true,
      qboVendorId: "1192",
      qboAccountId: "214",
    });
    expect(postedCalls).toHaveLength(1);
    expect(postedCalls[0]).toMatchObject({
      qboVendorId: "1192",
      qboAccountId: "214",
      docNumber: "PO-2026-0401",
    });
  });

  it("Gate (5) mapped live post succeeds with 1 POST and idempotent replay gives 1 row and 1 POST", async () => {
    await seedMappedSupplier("5001", "1192", "214");
    const po = makePo({
      katanaPoId: 501,
      orderNo: "PO-2026-0501",
      supplierId: 5001,
      receivedDateIso: "2026-11-20T18:00:00.000Z",
    });

    const { deps: qbo, postedCalls } = makeFakeQbo();

    // First receipt delivery
    const s1 = makeStep();
    const r1 = await runSyncKatanaPoReceived(
      { event: { data: { purchaseOrderId: po.katanaPoId } }, step: s1.step },
      { getDb: () => db, fetchPo: async () => po, env: BASE_LIVE_ENV },
    );
    expect(r1).toMatchObject({ ok: true, mode: "live", queued: true });
    expect(s1.sentEvents).toHaveLength(1);

    const p1 = await runPostKatanaPoBill(
      { event: { data: s1.sentEvents[0]!.data }, step: s1.step },
      { getDb: () => db, qbo, env: BASE_LIVE_ENV },
    );
    expect(p1).toMatchObject({
      ok: true,
      posted: true,
      qboBillId: "QBO-BILL-1",
      qboVendorId: "1192",
      qboAccountId: "214",
    });

    // Second (duplicate) receipt delivery + duplicate bill-post event
    const s2 = makeStep();
    const r2 = await runSyncKatanaPoReceived(
      { event: { data: { purchaseOrderId: po.katanaPoId } }, step: s2.step },
      { getDb: () => db, fetchPo: async () => po, env: BASE_LIVE_ENV },
    );
    expect(r2).toMatchObject({ ok: true, duplicate: true, status: "posted" });
    expect(s2.sentEvents).toHaveLength(0);

    const p2 = await runPostKatanaPoBill(
      { event: { data: s1.sentEvents[0]!.data }, step: s2.step },
      { getDb: () => db, qbo, env: BASE_LIVE_ENV },
    );
    expect(p2).toMatchObject({ ok: true, duplicate: true, qboBillId: "QBO-BILL-1" });

    const rows = await db
      .select()
      .from(katana_po_bills)
      .where(eq(katana_po_bills.katana_po_id, po.katanaPoId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe("posted");
    expect(rows[0]?.qbo_vendor_id).toBe("1192");
    expect(postedCalls).toHaveLength(1);
  });
});

describe("PR-03 QBO client defense-in-depth: createQboVendorBillFromKatanaPo refuses outside QBO_BILL_LANE_MODE=live", () => {
  const ORIGINAL_ORDER = process.env.ORDER_PIPELINE_MODE;
  const ORIGINAL_KILL = process.env.QBO_LEDGER_KILL_SWITCH;
  const ORIGINAL_BILL_LANE = process.env.QBO_BILL_LANE_MODE;

  afterEach(() => {
    if (ORIGINAL_ORDER === undefined) delete process.env.ORDER_PIPELINE_MODE;
    else process.env.ORDER_PIPELINE_MODE = ORIGINAL_ORDER;
    if (ORIGINAL_KILL === undefined) delete process.env.QBO_LEDGER_KILL_SWITCH;
    else process.env.QBO_LEDGER_KILL_SWITCH = ORIGINAL_KILL;
    if (ORIGINAL_BILL_LANE === undefined) delete process.env.QBO_BILL_LANE_MODE;
    else process.env.QBO_BILL_LANE_MODE = ORIGINAL_BILL_LANE;
    vi.restoreAllMocks();
  });

  it("refuses to POST Bill when QBO_BILL_LANE_MODE is unset/log even while ORDER_PIPELINE_MODE=live", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    process.env.ORDER_PIPELINE_MODE = "live";
    delete process.env.QBO_LEDGER_KILL_SWITCH;
    delete process.env.QBO_BILL_LANE_MODE;

    const { createQboVendorBillFromKatanaPo } = await import(
      "@/server/integrations/qbo/client"
    );

    await expect(
      createQboVendorBillFromKatanaPo({
        katanaPoId: 999,
        orderNo: "PO-TEST-999",
        qboVendorId: "1192",
        qboAccountId: "214",
        requestId: "req-pr03-log-guard",
        docNumber: "PO-TEST-999",
        txnDate: "2026-11-20",
        lines: [
          {
            sku: "RM-TEST",
            description: "Test Material",
            billedQtyDelta: 1,
            pricePerUnitCents: 1000,
            amountCents: 1000,
          },
        ],
      }),
    ).rejects.toThrow(/QBO_BILL_LANE_MODE=log/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
