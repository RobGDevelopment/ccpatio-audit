/**
 * PR-04 — Zero-trust unit + PGlite integration tests for ASC 606 deposit relief gating.
 *
 * Covers:
 *  - Default 2027-01-01 Phoenix cutover (including 2027-01-01T06:59:59Z -> 2026-12-31 Phoenix edge)
 *  - Env-configurable DEPOSIT_RELIEF_CUTOVER_DATE=2026-12-18 immediate live activation
 *  - Exact QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID equality (alias-matched Deferred/Unearned Revenue -> wrong_relief_account + Oh-Crap + 0 POSTs)
 *  - Origin-deposit / baseline guard (legacy pre-Hub orders without pos_receipts/saga_runs baseline park cleanly with 0 POSTs)
 *  - DEPOSIT_RELIEF_MODE=log default + master ORDER_PIPELINE_MODE/kill-switch defense in depth
 *  - Idempotency: DocNumber DEP-REL-<ref>-<shipmentId>, same shipment twice -> 1 POST
 *  - Non-blocking physical fulfillment (mirror stage always advances)
 *  - Live-DB safety: unapplied 0092 (42P01) fallback never blocks physical fulfillment
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MiddlewareDb } from "@/server/db/client";
import * as schema from "@/server/db/schema";
import {
  deposit_relief_entries,
  ecommerce_order_mirrors,
  pos_receipts,
  saga_runs,
} from "@/server/db/schema";
import {
  assertDepositReliefAllowed,
  DEFAULT_DEPOSIT_RELIEF_CUTOVER_DATE,
  depositReliefDocNumber,
  getDepositReliefMode,
  resolveDepositReliefCutoverDate,
  toPhoenixCalendarDate,
} from "@/server/ledger/deposit-relief-gate";
import {
  markEcommerceOrderPickedUp,
  recognizeEcommerceShipment,
} from "@/server/ecommerce/ecom-fulfillment-actions";

function readRepo(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}

async function applySqlMigration(pg: PGlite, relPath: string): Promise<void> {
  const raw = readRepo(relPath);
  const statements = raw
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter((s) => s.replace(/^\s*--.*$/gm, "").trim().length > 0);
  for (const stmt of statements) {
    await pg.exec(stmt);
  }
}

const BASE_PGLITE_DDL = `
CREATE TYPE "public"."saga_status" AS ENUM (
  'PENDING',
  'IN_PROGRESS',
  'AWAITING_DEPOSIT',
  'COMPLETED',
  'COMPENSATING',
  'COMPENSATED',
  'SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION'
);
CREATE TABLE IF NOT EXISTS "saga_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "saga_type" text NOT NULL,
  "correlation_key" text NOT NULL,
  "status" "saga_status" DEFAULT 'PENDING' NOT NULL,
  "current_step" text,
  "paid_at" timestamptz,
  "last_error" text,
  "release_requested_at" timestamptz,
  "release_source" text,
  "release_requested_by" text,
  "release_reason" text,
  "deposit_cents" integer,
  "deposit_ref" text,
  "deposit_recorded_at" timestamptz,
  "release_attempts" integer,
  "released_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "saga_runs_type_correlation_uidx"
  ON "saga_runs" ("saga_type", "correlation_key");
`;

const openPgs: PGlite[] = [];

afterEach(async () => {
  while (openPgs.length > 0) {
    const pg = openPgs.pop();
    if (pg) await pg.close();
  }
});

async function createPr04Db(options: { apply0092?: boolean } = {}): Promise<{
  pg: PGlite;
  db: MiddlewareDb;
}> {
  const pg = new PGlite();
  openPgs.push(pg);
  await pg.exec(BASE_PGLITE_DDL);
  await applySqlMigration(pg, "src/server/db/migrations/0056_pos_receipts.sql");
  await applySqlMigration(
    pg,
    "src/server/db/migrations/0069_ecommerce_order_mirrors.sql",
  );
  if (options.apply0092 !== false) {
    await applySqlMigration(
      pg,
      "src/server/db/migrations/0092_deposit_relief_ledger.sql",
    );
  }
  const db = drizzle(pg, { schema }) as unknown as MiddlewareDb;
  return { pg, db };
}

const LIVE_LIKE_ACCOUNTS = {
  undepositedFunds: "61",
  unearnedRevenue: "27", // Customer Deposits
  salesTaxPayable: "1150040003",
  inventoryRawMaterials: "319",
  finishedGoodsInventory: "320",
  productSales: "72", // Sales of Product Income
  shippingIncomeCarrier: "152",
  factoryDeliveryTeamIncome: "321",
  cogsMaterials: "25",
  cogsOutboundLtl: "322",
  cogsFactoryDelivery: "323",
  merchantProcessingFees: "118",
};

const LIVE_LIKE_GAAP_CONFIG = {
  realmId: "realm-live",
  accounts: LIVE_LIKE_ACCOUNTS,
  classes: { factoryDelivery: "826665" },
  seededAt: "2026-12-04T01:38:17.795Z",
};

const ACTOR = {
  confirmed: true,
  ghlUserId: "user-mia",
  ghlUserEmail: "mia@ccpatio.com",
};

const AMOUNTS = {
  productRevenueCents: 100_000,
  shippingRevenueCents: 39_500,
  manufacturingCostCents: 48_910,
  qboCustomerId: "58",
};

async function seedMirror(
  db: MiddlewareDb,
  overrides: Partial<typeof ecommerce_order_mirrors.$inferInsert> = {},
) {
  await db.insert(ecommerce_order_mirrors).values({
    woo_order_id: "30925",
    correlation_key: "path_b:30925",
    ghl_contact_id: "contact-1",
    ghl_opportunity_id: "opp-30925",
    ecommerce_stage: "qc_ready",
    fulfillment_mode: "FEDEX_LTL",
    ...overrides,
  });
}

describe("PR-04 pure deposit-relief-gate", () => {
  it("defaults cutover to 2027-01-01 and mode to log when env is unset", () => {
    expect(DEFAULT_DEPOSIT_RELIEF_CUTOVER_DATE).toBe("2027-01-01");
    expect(getDepositReliefMode({})).toBe("log");
    expect(resolveDepositReliefCutoverDate({})).toEqual({
      ok: true,
      cutoverDate: "2027-01-01",
      source: "default",
    });
  });

  it("enforces Phoenix calendar date on default 2027-01-01 cutover (timezone edge)", () => {
    const baseEnv = {
      QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "27",
      DEPOSIT_RELIEF_MODE: "live",
    };

    // 2026-12-31 Phoenix -> pre_go_live
    expect(
      assertDepositReliefAllowed({
        txnDate: "2026-12-31",
        resolvedDebitAccountId: "27",
        originDepositVerified: true,
        env: baseEnv,
      }),
    ).toMatchObject({ ok: false, reason: "pre_go_live", txnDate: "2026-12-31" });

    // 2027-01-01T06:59:59Z is still 2026-12-31 23:59:59 in America/Phoenix (UTC-7) -> pre_go_live
    expect(toPhoenixCalendarDate("2027-01-01T06:59:59Z")).toBe("2026-12-31");
    expect(
      assertDepositReliefAllowed({
        txnDate: "2027-01-01T06:59:59Z",
        resolvedDebitAccountId: "27",
        originDepositVerified: true,
        env: baseEnv,
      }),
    ).toMatchObject({ ok: false, reason: "pre_go_live", txnDate: "2026-12-31" });

    // 2027-01-01T07:00:00Z is 2027-01-01 00:00:00 in America/Phoenix -> ok
    expect(toPhoenixCalendarDate("2027-01-01T07:00:00Z")).toBe("2027-01-01");
    expect(
      assertDepositReliefAllowed({
        txnDate: "2027-01-01T07:00:00Z",
        resolvedDebitAccountId: "27",
        originDepositVerified: true,
        env: baseEnv,
      }),
    ).toEqual({
      ok: true,
      txnDate: "2027-01-01",
      cutoverDate: "2027-01-01",
      depositAccountId: "27",
    });
  });

  it("supports env-configurable 2026-12-18 cutover date and rejects invalid calendar dates", () => {
    const liveDec18Env = {
      DEPOSIT_RELIEF_CUTOVER_DATE: "2026-12-18",
      QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "27",
      DEPOSIT_RELIEF_MODE: "live",
    };

    // 2026-12-18T06:59:00Z is 2026-12-17 in Phoenix -> pre_go_live
    expect(
      assertDepositReliefAllowed({
        txnDate: "2026-12-18T06:59:00Z",
        resolvedDebitAccountId: "27",
        originDepositVerified: true,
        env: liveDec18Env,
      }),
    ).toMatchObject({
      ok: false,
      reason: "pre_go_live",
      txnDate: "2026-12-17",
      cutoverDate: "2026-12-18",
    });

    // 2026-12-18T07:00:00Z is 2026-12-18 in Phoenix -> ok
    expect(
      assertDepositReliefAllowed({
        txnDate: "2026-12-18T07:00:00Z",
        resolvedDebitAccountId: "27",
        originDepositVerified: true,
        env: liveDec18Env,
      }),
    ).toEqual({
      ok: true,
      txnDate: "2026-12-18",
      cutoverDate: "2026-12-18",
      depositAccountId: "27",
    });

    // Malformed / non-existent calendar date fails closed
    expect(
      assertDepositReliefAllowed({
        txnDate: "2027-01-05",
        resolvedDebitAccountId: "27",
        originDepositVerified: true,
        env: {
          DEPOSIT_RELIEF_CUTOVER_DATE: "2026-02-30",
          QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "27",
          DEPOSIT_RELIEF_MODE: "live",
        },
      }),
    ).toMatchObject({ ok: false, reason: "pre_go_live", cutoverDate: null });
  });

  it("enforces deposit_account_unset, wrong_relief_account, missing_origin_deposit, and log_mode in order", () => {
    // 2. deposit_account_unset
    expect(
      assertDepositReliefAllowed({
        txnDate: "2026-12-18",
        resolvedDebitAccountId: "27",
        originDepositVerified: true,
        env: {
          DEPOSIT_RELIEF_CUTOVER_DATE: "2026-12-18",
          DEPOSIT_RELIEF_MODE: "live",
        },
      }),
    ).toMatchObject({ ok: false, reason: "deposit_account_unset" });

    // 3. wrong_relief_account (Deferred Revenue 318 / Unearned Revenue 1150040019) beats log_mode & origin check
    for (const wrongAcct of ["318", "1150040019", ""]) {
      expect(
        assertDepositReliefAllowed({
          txnDate: "2026-12-18",
          resolvedDebitAccountId: wrongAcct,
          originDepositVerified: false,
          env: {
            DEPOSIT_RELIEF_CUTOVER_DATE: "2026-12-18",
            QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "27",
            DEPOSIT_RELIEF_MODE: "log",
          },
        }),
      ).toMatchObject({ ok: false, reason: "wrong_relief_account" });
    }

    // 4. missing_origin_deposit (false or omitted fails closed)
    expect(
      assertDepositReliefAllowed({
        txnDate: "2026-12-18",
        resolvedDebitAccountId: "27",
        originDepositVerified: false,
        env: {
          DEPOSIT_RELIEF_CUTOVER_DATE: "2026-12-18",
          QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "27",
          DEPOSIT_RELIEF_MODE: "live",
        },
      }),
    ).toMatchObject({ ok: false, reason: "missing_origin_deposit" });

    expect(
      assertDepositReliefAllowed({
        txnDate: "2026-12-18",
        resolvedDebitAccountId: "27",
        env: {
          DEPOSIT_RELIEF_CUTOVER_DATE: "2026-12-18",
          QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "27",
          DEPOSIT_RELIEF_MODE: "live",
        },
      }),
    ).toMatchObject({ ok: false, reason: "missing_origin_deposit" });

    // 5. log_mode
    expect(
      assertDepositReliefAllowed({
        txnDate: "2026-12-18",
        resolvedDebitAccountId: "27",
        originDepositVerified: true,
        env: {
          DEPOSIT_RELIEF_CUTOVER_DATE: "2026-12-18",
          QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "27",
          DEPOSIT_RELIEF_MODE: "log",
        },
      }),
    ).toMatchObject({ ok: false, reason: "log_mode" });
  });

  it("builds deterministic DEP-REL DocNumbers capped at 21 QBO characters", () => {
    expect(
      depositReliefDocNumber({ wooOrderId: "30925", shipmentId: "1" }),
    ).toBe("DEP-REL-30925-1");
    expect(
      depositReliefDocNumber({ quoteRef: "GHL99", shipmentId: "S2" }),
    ).toBe("DEP-REL-GHL99-S2");
    const longDoc1 = depositReliefDocNumber({
      quoteRef: "GHL-OPPORTUNITY-99887766",
      shipmentId: "BOL-999111222",
    });
    const longDoc2 = depositReliefDocNumber({
      quoteRef: "GHL-OPPORTUNITY-99887766",
      shipmentId: "BOL-999111223",
    });
    expect(longDoc1.length).toBeLessThanOrEqual(21);
    expect(longDoc1.startsWith("DEP-REL-")).toBe(true);
    expect(longDoc1).not.toBe(longDoc2);
  });
});

describe("PR-04 PGlite fulfillment orchestration + origin-deposit guard + idempotency", () => {
  it("parks legacy pre-Hub order (no origin deposit baseline) cleanly with 0 QBO POSTs and still advances physical fulfillment", async () => {
    const { db } = await createPr04Db();
    await seedMirror(db, { woo_order_id: "30100", correlation_key: "path_b:30100" });

    const postJe = vi.fn();
    const findExisting = vi.fn(async () => null);
    const alert = vi.fn();

    const result = await recognizeEcommerceShipment({
      wooOrderId: "30100",
      targetStage: "delivered",
      actor: ACTOR,
      amounts: AMOUNTS,
      shipmentId: "S1",
      deps: {
        db,
        loadGaapConfig: async () => LIVE_LIKE_GAAP_CONFIG,
        postJournalEntry: postJe,
        findExistingByDocNumber: findExisting,
        alert,
        now: () => new Date("2026-12-18T18:00:00Z"), // 2026-12-18 Phoenix
        env: {
          ORDER_PIPELINE_MODE: "live",
          DEPOSIT_RELIEF_MODE: "live",
          DEPOSIT_RELIEF_CUTOVER_DATE: "2026-12-18",
          QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "27",
        },
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.mirror.ecommerce_stage).toBe("delivered");
    expect(result.qbo).toMatchObject({
      outcome: "held",
      reason: "missing_origin_deposit",
      message: "ledger held: missing_origin_deposit",
      docNumber: "DEP-REL-30100-S1",
      persisted: true,
    });
    expect(postJe).not.toHaveBeenCalled();
    expect(findExisting).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();

    const rows = await db
      .select()
      .from(deposit_relief_entries)
      .where(eq(deposit_relief_entries.doc_number, "DEP-REL-30100-S1"));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe("held");
    expect(rows[0]?.hold_reason).toBe("missing_origin_deposit");
    expect(rows[0]?.qbo_journal_entry_id).toBeNull();
  });

  it("raises Oh-Crap alert, persists held wrong_relief_account, and makes 0 QBO POSTs when config resolves Deferred Revenue (318)", async () => {
    const { db } = await createPr04Db();
    await seedMirror(db, {
      woo_order_id: "30200",
      correlation_key: "path_b:30200",
      fulfillment_mode: "SCOTTSDALE_PICKUP",
    });

    const postJe = vi.fn();
    const alert = vi.fn(async () => ({
      ok: true as const,
      emailed: true,
      resolutionUrl: "https://hub.ccpatio.com/admin/quarantine",
    }));

    const result = await markEcommerceOrderPickedUp({
      wooOrderId: "30200",
      actor: ACTOR,
      amounts: { ...AMOUNTS, shippingRevenueCents: 0 },
      deps: {
        db,
        loadGaapConfig: async () => ({
          ...LIVE_LIKE_GAAP_CONFIG,
          accounts: {
            ...LIVE_LIKE_ACCOUNTS,
            unearnedRevenue: "318", // Alias-matched Deferred Revenue!
          },
        }),
        postJournalEntry: postJe,
        alert,
        now: () => new Date("2026-12-18T18:00:00Z"),
        env: {
          ORDER_PIPELINE_MODE: "live",
          DEPOSIT_RELIEF_MODE: "live",
          DEPOSIT_RELIEF_CUTOVER_DATE: "2026-12-18",
          QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "27",
        },
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.mirror.ecommerce_stage).toBe("delivered");
    expect(result.qbo).toMatchObject({
      outcome: "held",
      reason: "wrong_relief_account",
      message: "ledger held: wrong_relief_account",
      persisted: true,
    });
    expect(postJe).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: "validation_failed",
        source: "qbo",
        externalId: "DEP-REL-30200-1",
      }),
    );

    const rows = await db
      .select()
      .from(deposit_relief_entries)
      .where(eq(deposit_relief_entries.doc_number, "DEP-REL-30200-1"));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe("held");
    expect(rows[0]?.hold_reason).toBe("wrong_relief_account");
    expect(rows[0]?.debit_account_id).toBe("318");
  });

  it("posts exactly 1 JE debiting Customer Deposits (27) on 2026-12-18+ live with verified pos_receipts deposit, and replays idempotently", async () => {
    const { db } = await createPr04Db();
    await seedMirror(db, {
      woo_order_id: "30925",
      correlation_key: "path_b:30925",
      fulfillment_mode: "FEDEX_LTL",
      ecommerce_stage: "qc_ready",
    });
    // Verified Hub-recorded deposit baseline in pos_receipts
    await db.insert(pos_receipts).values({
      merchant_id: "woo",
      clover_payment_id: "pi_live_30925",
      clover_order_id: "WOO-30925",
      quote_ref: "GHL-WOO-30925",
      customer_email: "buyer@example.com",
      qbo_customer_id: "58",
      status: "posted",
      amount_cents: 139_500,
      currency: "USD",
      qbo_doc_type: "JournalEntry",
      qbo_request_id: "req-woo-30925",
      qbo_journal_entry_id: "JE-DEP-30925",
      posted_at: new Date("2026-12-18T15:00:00Z"),
    });

    const postedDocs = new Map<string, string>();
    const findExisting = vi.fn(async (docNumber: string) => {
      const id = postedDocs.get(docNumber);
      return id ? { id, docNumber } : null;
    });
    const postJe = vi.fn(async (body: Record<string, unknown>) => {
      const doc = String(body.DocNumber);
      const id = `JE-REL-${postedDocs.size + 1}`;
      postedDocs.set(doc, id);
      return { journalEntryId: id, docNumber: doc };
    });

    const liveEnv = {
      ORDER_PIPELINE_MODE: "live",
      DEPOSIT_RELIEF_MODE: "live",
      DEPOSIT_RELIEF_CUTOVER_DATE: "2026-12-18",
      QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "27",
    };

    // First recognition (dispatched)
    const first = await recognizeEcommerceShipment({
      wooOrderId: "30925",
      targetStage: "dispatched",
      actor: ACTOR,
      amounts: AMOUNTS,
      shipmentId: "SHP1",
      deps: {
        db,
        loadGaapConfig: async () => LIVE_LIKE_GAAP_CONFIG,
        findExistingByDocNumber: findExisting,
        postJournalEntry: postJe,
        now: () => new Date("2026-12-18T19:00:00Z"),
        env: liveEnv,
      },
    });

    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.qbo.outcome).toBe("posted");
    if (first.qbo.outcome !== "posted") return;
    expect(first.qbo.docNumber).toBe("DEP-REL-30925-SHP1");
    expect(first.qbo.journalEntryId).toBe("JE-REL-1");
    expect(postJe).toHaveBeenCalledTimes(1);

    // Assert debit line targets ONLY Customer Deposits (27) and credit targets Product Sales (72)
    const postedBody = postJe.mock.calls[0]?.[0] as {
      DocNumber: string;
      TxnDate: string;
      Line: Array<{
        JournalEntryLineDetail: {
          PostingType: string;
          AccountRef: { value: string };
        };
      }>;
    };
    expect(postedBody.DocNumber).toBe("DEP-REL-30925-SHP1");
    expect(postedBody.TxnDate).toBe("2026-12-18");
    const depositDebitLines = postedBody.Line.filter(
      (l) =>
        l.JournalEntryLineDetail.PostingType === "Debit" &&
        l.JournalEntryLineDetail.AccountRef.value === "27",
    );
    expect(depositDebitLines).toHaveLength(1);
    expect(
      postedBody.Line.some(
        (l) =>
          l.JournalEntryLineDetail.AccountRef.value === "318" ||
          l.JournalEntryLineDetail.AccountRef.value === "1150040019",
      ),
    ).toBe(false);

    // Second recognition for the same shipment (delivered) -> idempotent hit, STILL 1 POST total
    const second = await recognizeEcommerceShipment({
      wooOrderId: "30925",
      targetStage: "delivered",
      actor: ACTOR,
      amounts: AMOUNTS,
      shipmentId: "SHP1",
      deps: {
        db,
        loadGaapConfig: async () => LIVE_LIKE_GAAP_CONFIG,
        findExistingByDocNumber: findExisting,
        postJournalEntry: postJe,
        now: () => new Date("2026-12-18T20:00:00Z"),
        env: liveEnv,
      },
    });

    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.qbo.outcome).toBe("idempotent_hit");
    expect(postJe).toHaveBeenCalledTimes(1);

    const rows = await db
      .select()
      .from(deposit_relief_entries)
      .where(eq(deposit_relief_entries.doc_number, "DEP-REL-30925-SHP1"));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.qbo_journal_entry_id).toBe("JE-REL-1");
    expect(rows[0]?.origin_deposit_ref).toContain("JE-DEP-30925");
  });

  it("accepts completed woo_order_deposit saga_runs baseline and respects DEPOSIT_RELIEF_MODE=log + master kill switch", async () => {
    const { db } = await createPr04Db();
    await seedMirror(db, {
      woo_order_id: "30999",
      correlation_key: "path_b:30999",
      fulfillment_mode: "FEDEX_LTL",
      ecommerce_stage: "qc_ready",
    });
    await db.insert(saga_runs).values({
      saga_type: "woo_order_deposit",
      correlation_key: "woo:30999",
      status: "COMPLETED",
      current_step: "ledger_posted_to_qbo",
      deposit_ref: "qbo_je:7788:WOO-DEP-30999",
    });

    const postJe = vi.fn();

    // Case A: DEPOSIT_RELIEF_MODE=log (default) -> held as log_mode, 0 POSTs
    const logRes = await recognizeEcommerceShipment({
      wooOrderId: "30999",
      targetStage: "dispatched",
      actor: ACTOR,
      amounts: AMOUNTS,
      shipmentId: "1",
      deps: {
        db,
        loadGaapConfig: async () => LIVE_LIKE_GAAP_CONFIG,
        postJournalEntry: postJe,
        now: () => new Date("2026-12-18T19:00:00Z"),
        env: {
          ORDER_PIPELINE_MODE: "live",
          DEPOSIT_RELIEF_CUTOVER_DATE: "2026-12-18",
          QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "27",
          // DEPOSIT_RELIEF_MODE omitted -> defaults to log
        },
      },
    });
    expect(logRes.ok).toBe(true);
    if (!logRes.ok) return;
    expect(logRes.qbo).toMatchObject({
      outcome: "held",
      reason: "log_mode",
      message: "ledger held: log_mode",
    });
    expect(postJe).not.toHaveBeenCalled();

    // Case B: DEPOSIT_RELIEF_MODE=live, but QBO_LEDGER_KILL_SWITCH=true -> held as qbo_lane_not_live, 0 POSTs
    const killRes = await recognizeEcommerceShipment({
      wooOrderId: "30999",
      targetStage: "delivered",
      actor: ACTOR,
      amounts: AMOUNTS,
      shipmentId: "1",
      deps: {
        db,
        loadGaapConfig: async () => LIVE_LIKE_GAAP_CONFIG,
        postJournalEntry: postJe,
        now: () => new Date("2026-12-18T20:00:00Z"),
        env: {
          ORDER_PIPELINE_MODE: "live",
          QBO_LEDGER_KILL_SWITCH: "true",
          DEPOSIT_RELIEF_MODE: "live",
          DEPOSIT_RELIEF_CUTOVER_DATE: "2026-12-18",
          QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "27",
        },
      },
    });
    expect(killRes.ok).toBe(true);
    if (!killRes.ok) return;
    expect(killRes.qbo).toMatchObject({
      outcome: "held",
      reason: "qbo_lane_not_live",
      message: "ledger held: qbo_lane_not_live",
    });
    expect(postJe).not.toHaveBeenCalled();
  });

  it("Live-DB safety: unapplied 0092 table (42P01) falls back gracefully without blocking physical fulfillment", async () => {
    const { db } = await createPr04Db({ apply0092: false });
    await seedMirror(db, {
      woo_order_id: "30555",
      correlation_key: "path_b:30555",
      fulfillment_mode: "SCOTTSDALE_PICKUP",
    });

    const postJe = vi.fn();
    const res = await markEcommerceOrderPickedUp({
      wooOrderId: "30555",
      actor: ACTOR,
      amounts: { ...AMOUNTS, shippingRevenueCents: 0 },
      deps: {
        db,
        loadGaapConfig: async () => LIVE_LIKE_GAAP_CONFIG,
        postJournalEntry: postJe,
        now: () => new Date("2026-12-18T19:00:00Z"),
        env: {
          ORDER_PIPELINE_MODE: "live",
          DEPOSIT_RELIEF_MODE: "log",
          DEPOSIT_RELIEF_CUTOVER_DATE: "2026-12-18",
          QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "27",
        },
      },
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.mirror.ecommerce_stage).toBe("delivered");
    expect(res.qbo).toMatchObject({
      outcome: "held",
      persisted: false,
    });
    expect(postJe).not.toHaveBeenCalled();
  });

  it("a held (log_mode) delivered attempt never overwrites the posted dispatched row", async () => {
    const { db } = await createPr04Db();
    await seedMirror(db, { woo_order_id: "31003", correlation_key: "path_b:31003" });
    await db.insert(saga_runs).values({
      saga_type: "woo_order_deposit",
      correlation_key: "woo:31003",
      status: "COMPLETED",
      current_step: "ledger_posted_to_qbo",
      deposit_ref: "qbo_je:9003:WOO-DEP-31003",
    });
    const postJe = vi.fn(async (body: Record<string, unknown>) => ({
      journalEntryId: "JE-REL-31003",
      docNumber: String(body.DocNumber),
    }));
    const base = {
      ORDER_PIPELINE_MODE: "live",
      DEPOSIT_RELIEF_CUTOVER_DATE: "2026-12-18",
      QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "27",
    };
    const mk = (env: Record<string, string>) => ({
      db,
      loadGaapConfig: async () => LIVE_LIKE_GAAP_CONFIG,
      findExistingByDocNumber: vi.fn(async () => null),
      postJournalEntry: postJe,
      now: () => new Date("2026-12-18T19:00:00Z"),
      env,
    });
    await recognizeEcommerceShipment({
      wooOrderId: "31003",
      targetStage: "dispatched",
      actor: ACTOR,
      amounts: AMOUNTS,
      deps: mk({ ...base, DEPOSIT_RELIEF_MODE: "live" }),
    });
    const held = await recognizeEcommerceShipment({
      wooOrderId: "31003",
      targetStage: "delivered",
      actor: ACTOR,
      amounts: AMOUNTS,
      deps: mk({ ...base, DEPOSIT_RELIEF_MODE: "log" }),
    });
    expect(held.ok && held.qbo.outcome).toBe("held");
    expect(postJe).toHaveBeenCalledTimes(1);
    const rows = await db
      .select()
      .from(deposit_relief_entries)
      .where(eq(deposit_relief_entries.doc_number, "DEP-REL-31003-1"));
    expect(rows[0]?.status).toBe("posted");
    expect(rows[0]?.qbo_journal_entry_id).toBe("JE-REL-31003");
  });

  it("dispatched + delivered with different tracking/BOL share one DocNumber (1 POST)", async () => {
    const { db } = await createPr04Db();
    await seedMirror(db, { woo_order_id: "31001", correlation_key: "path_b:31001" });
    await db.insert(saga_runs).values({
      saga_type: "woo_order_deposit",
      correlation_key: "woo:31001",
      status: "COMPLETED",
      current_step: "ledger_posted_to_qbo",
      deposit_ref: "qbo_je:9001:WOO-DEP-31001",
    });
    const postedDocs = new Map<string, string>();
    const findExisting = vi.fn(async (docNumber: string) => {
      const id = postedDocs.get(docNumber);
      return id ? { id, docNumber } : null;
    });
    const postJe = vi.fn(async (body: Record<string, unknown>) => {
      const doc = String(body.DocNumber);
      postedDocs.set(doc, "JE-REL-31001");
      return { journalEntryId: "JE-REL-31001", docNumber: doc };
    });
    const liveEnv = {
      ORDER_PIPELINE_MODE: "live",
      DEPOSIT_RELIEF_MODE: "live",
      DEPOSIT_RELIEF_CUTOVER_DATE: "2026-12-18",
      QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "27",
    };
    const deps = (env: Record<string, string>) => ({
      db,
      loadGaapConfig: async () => LIVE_LIKE_GAAP_CONFIG,
      findExistingByDocNumber: findExisting,
      postJournalEntry: postJe,
      now: () => new Date("2026-12-18T19:00:00Z"),
      env,
    });

    const dispatched = await recognizeEcommerceShipment({
      wooOrderId: "31001",
      targetStage: "dispatched",
      actor: ACTOR,
      amounts: AMOUNTS,
      trackingOrBol: "FEDEX-TRK-AAA",
      deps: deps(liveEnv),
    });
    const delivered = await recognizeEcommerceShipment({
      wooOrderId: "31001",
      targetStage: "delivered",
      actor: ACTOR,
      amounts: AMOUNTS,
      trackingOrBol: "BOL-BBB",
      deps: deps(liveEnv),
    });
    expect(dispatched.ok && dispatched.qbo.outcome).toBe("posted");
    expect(delivered.ok && delivered.qbo.outcome).toBe("idempotent_hit");
    expect(postJe).toHaveBeenCalledTimes(1);
    expect(postedDocs.has("DEP-REL-31001-1")).toBe(true);

    const rows = await db
      .select()
      .from(deposit_relief_entries)
      .where(eq(deposit_relief_entries.doc_number, "DEP-REL-31001-1"));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe("posted");
    expect(rows[0]?.qbo_journal_entry_id).toBe("JE-REL-31001");
  });

  it("adopts a legacy ASC606-WOO-<id> recognition JE instead of re-posting relief", async () => {
    const { db } = await createPr04Db();
    await seedMirror(db, { woo_order_id: "31002", correlation_key: "path_b:31002" });
    await db.insert(saga_runs).values({
      saga_type: "woo_order_deposit",
      correlation_key: "woo:31002",
      status: "COMPLETED",
      current_step: "ledger_posted_to_qbo",
      deposit_ref: "qbo_je:9002:WOO-DEP-31002",
    });
    const findExisting = vi.fn(async (docNumber: string) =>
      docNumber === "ASC606-WOO-31002" ? { id: "JE-LEGACY-1", docNumber } : null,
    );
    const postJe = vi.fn();
    const res = await recognizeEcommerceShipment({
      wooOrderId: "31002",
      targetStage: "delivered",
      actor: ACTOR,
      amounts: AMOUNTS,
      deps: {
        db,
        loadGaapConfig: async () => LIVE_LIKE_GAAP_CONFIG,
        findExistingByDocNumber: findExisting,
        postJournalEntry: postJe,
        now: () => new Date("2026-12-18T19:00:00Z"),
        env: {
          ORDER_PIPELINE_MODE: "live",
          DEPOSIT_RELIEF_MODE: "live",
          DEPOSIT_RELIEF_CUTOVER_DATE: "2026-12-18",
          QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "27",
        },
      },
    });
    expect(res.ok && res.qbo.outcome).toBe("idempotent_hit");
    expect(postJe).not.toHaveBeenCalled();
  });

  it("migration 0092 enables RLS, revokes anon/authenticated, and is registered at idx 94 in _journal.json", () => {
    const sql0092 = readRepo(
      "src/server/db/migrations/0092_deposit_relief_ledger.sql",
    );
    expect(sql0092).toContain(
      'CREATE TABLE IF NOT EXISTS "deposit_relief_entries"',
    );
    expect(sql0092).toContain(
      'ALTER TABLE "deposit_relief_entries" ENABLE ROW LEVEL SECURITY;',
    );
    expect(sql0092).toContain(
      'REVOKE ALL ON TABLE "deposit_relief_entries" FROM anon, authenticated;',
    );
    expect(sql0092).toContain("deposit_relief_entries_doc_number_uidx");

    const journal = JSON.parse(
      readRepo("src/server/db/migrations/meta/_journal.json"),
    ) as {
      entries: Array<{ idx: number; tag: string; version: string; when: number }>;
    };
    const entry = journal.entries.find(
      (e) => e.tag === "0092_deposit_relief_ledger",
    );
    expect(entry).toBeDefined();
    expect(entry?.idx).toBe(94);
    expect(entry?.version).toBe("7");
  });
});
