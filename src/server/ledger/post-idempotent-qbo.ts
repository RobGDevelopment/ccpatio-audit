/**
 * PR #13.1 three-layer idempotent QBO JournalEntry poster.
 *
 *   Layer 1  transaction-scoped `pg_advisory_xact_lock(hashtextextended('qbo-doc:<doc>', 0))`
 *            serializes concurrent posters of the same DocNumber; an optional `saga_runs`
 *            claim (status COMPLETED + `deposit_ref = qbo_je:<id>:<doc>`) short-circuits replays.
 *   Layer 2  one SOQL `DocNumber IN (new, legacy...)` — adopt an entry posted under either scheme.
 *   Layer 3  POST with the deterministic Intuit `requestid`; on Error 6140 (Duplicate Document
 *            Number) re-query and adopt the existing Id instead of failing.
 *
 * The lock runs on `getDb()` (transaction pooler safe), NOT `getMutexDb()`: the mutex client is
 * `max: 1` and is taken by the QBO token refresh inside `qboFetch`, so holding it across the
 * POST would deadlock the first refresh.
 */
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { saga_runs } from "@/server/db/schema";
import {
  findQboJournalEntryByDocNumbers,
  postQboCustomerDepositJournalEntry,
  recoverQboDuplicateDocNumber,
  type QboJournalEntryMatch,
} from "@/server/integrations/qbo/client";
import { assertDocNumber } from "@/server/ledger/ledger-doc-numbers";
import { canPostToQbo, type LedgerLane } from "@/server/pipeline/ledger-mode";

export const QBO_DOC_LOCK_PREFIX = "qbo-doc:" as const;
export const QBO_JE_SAGA_REF_PREFIX = "qbo_je:" as const;
export const QBO_DOC_LOCK_TIMEOUT = "30s" as const;

export type QboPostLockContext = {
  readCompletedJournalId(sagaType: string, correlationKey: string, docNumbers: readonly string[]): Promise<string | null>;
  recordJournalId(sagaType: string, correlationKey: string, journalEntryId: string, docNumber: string): Promise<void>;
};

export type QboPostClaimLock = <T>(
  lockKey: string,
  fn: (ctx: QboPostLockContext | null) => Promise<T>,
) => Promise<T>;

export type IdempotentQboPostOutcome = "posted" | "adopted_saga_claim" | "adopted_existing" | "adopted_after_6140";

export type IdempotentQboPostResult = {
  journalEntryId: string;
  docNumber: string | null;
  outcome: IdempotentQboPostOutcome;
};

export type PostIdempotentQboInput = {
  /** First entry is the DocNumber written on the body; the rest are legacy aliases to adopt. */
  docNumbers: readonly string[];
  requestId: string;
  body: Record<string, unknown>;
  lane: LedgerLane;
  sagaType?: string;
  correlationKey?: string;
  findByDocNumber?: (docNumbers: readonly string[]) => Promise<QboJournalEntryMatch | null>;
  postJournal?: (
    body: Record<string, unknown>,
    options: { requestId: string },
  ) => Promise<{ journalEntryId: string; docNumber: string | null }>;
  claimLock?: QboPostClaimLock;
  env?: Record<string, string | undefined>;
};

export function encodeQboJournalSagaRef(journalEntryId: string, docNumber: string): string {
  return `${QBO_JE_SAGA_REF_PREFIX}${journalEntryId}:${docNumber}`;
}

/** `qbo_je:<id>:<doc>` -> id, only when `<doc>` is one of the candidates. */
export function decodeQboJournalSagaRef(ref: string | null | undefined, docNumbers: readonly string[]): string | null {
  const match = /^qbo_je:(\d{1,20}):(.{1,21})$/.exec(String(ref ?? ""));
  if (!match) return null;
  return docNumbers.includes(match[2]) ? match[1] : null;
}

type LockTx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

function sagaContext(tx: LockTx): QboPostLockContext {
  return {
    async readCompletedJournalId(sagaType, correlationKey, docNumbers) {
      const [row] = await tx
        .select({ status: saga_runs.status, deposit_ref: saga_runs.deposit_ref })
        .from(saga_runs)
        .where(and(eq(saga_runs.saga_type, sagaType), eq(saga_runs.correlation_key, correlationKey)))
        .limit(1);
      if (!row || row.status !== "COMPLETED") return null;
      return decodeQboJournalSagaRef(row.deposit_ref, docNumbers);
    },
    async recordJournalId(sagaType, correlationKey, journalEntryId, docNumber) {
      await tx
        .update(saga_runs)
        .set({ deposit_ref: encodeQboJournalSagaRef(journalEntryId, docNumber), updated_at: new Date() })
        .where(
          and(
            eq(saga_runs.saga_type, sagaType),
            eq(saga_runs.correlation_key, correlationKey),
            sql`(${saga_runs.deposit_ref} IS NULL OR ${saga_runs.deposit_ref} LIKE 'qbo_je:%')`,
          ),
        );
    },
  };
}

/** Default Layer 1: `pg_advisory_xact_lock` on a `getDb()` transaction. */
export const withQboDocNumberAdvisoryLock: QboPostClaimLock = async (lockKey, fn) =>
  getDb().transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('lock_timeout', ${QBO_DOC_LOCK_TIMEOUT}, true)`);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);
    return fn(sagaContext(tx));
  });

/** No lock and no saga claim (unit tests / callers already serialized by Inngest concurrency). */
export const noQboPostLock: QboPostClaimLock = async (_lockKey, fn) => fn(null);

export async function postIdempotentQboJournalOrDeposit(
  input: PostIdempotentQboInput,
): Promise<IdempotentQboPostResult> {
  const docNumbers = [...new Set(input.docNumbers.map((d) => assertDocNumber(d)))];
  if (docNumbers.length === 0) throw new Error("postIdempotentQboJournalOrDeposit requires a DocNumber.");
  const primary = docNumbers[0];
  const bodyDoc = typeof input.body.DocNumber === "string" ? input.body.DocNumber.trim() : "";
  if (bodyDoc && bodyDoc !== primary) {
    throw new Error(`JournalEntry DocNumber "${bodyDoc}" does not match the primary candidate "${primary}".`);
  }
  const body = { ...input.body, DocNumber: primary };
  const requestId = input.requestId.trim();
  if (!requestId) throw new Error("postIdempotentQboJournalOrDeposit requires a deterministic requestId.");

  const env = input.env ?? process.env;
  const find = input.findByDocNumber ?? findQboJournalEntryByDocNumbers;
  const post =
    input.postJournal ??
    (async (payload: Record<string, unknown>, options: { requestId: string }) => {
      if (!canPostToQbo(input.lane, env)) {
        throw new Error(
          `QBO ${input.lane} ledger is not live (ORDER_PIPELINE_MODE / QBO_LEDGER_KILL_SWITCH): refusing to POST ${primary}.`,
        );
      }
      return postQboCustomerDepositJournalEntry(payload, options);
    });
  const lock = input.claimLock ?? withQboDocNumberAdvisoryLock;
  const saga = input.sagaType && input.correlationKey ? { type: input.sagaType, key: input.correlationKey } : null;

  return lock(`${QBO_DOC_LOCK_PREFIX}${primary}`, async (ctx) => {
    const remember = async (result: IdempotentQboPostResult): Promise<IdempotentQboPostResult> => {
      if (ctx && saga) {
        await ctx.recordJournalId(saga.type, saga.key, result.journalEntryId, result.docNumber ?? primary);
      }
      return result;
    };

    // Layer 1: a COMPLETED saga that already recorded this document's JournalEntry id.
    if (ctx && saga) {
      const claimed = await ctx.readCompletedJournalId(saga.type, saga.key, docNumbers);
      if (claimed) return { journalEntryId: claimed, docNumber: primary, outcome: "adopted_saga_claim" };
    }

    // Layer 2: SOQL across the new + legacy DocNumbers.
    const existing = await find(docNumbers);
    if (existing?.id) {
      return remember({ journalEntryId: existing.id, docNumber: existing.docNumber, outcome: "adopted_existing" });
    }

    // Layer 3: POST; a 6140 duplicate means an earlier POST landed — adopt it.
    try {
      const posted = await post(body, { requestId });
      return remember({ journalEntryId: posted.journalEntryId, docNumber: posted.docNumber ?? primary, outcome: "posted" });
    } catch (error) {
      const adopted = await recoverQboDuplicateDocNumber(error, docNumbers, find);
      if (!adopted?.id) throw error;
      return remember({ journalEntryId: adopted.id, docNumber: adopted.docNumber, outcome: "adopted_after_6140" });
    }
  });
}
