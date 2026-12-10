/**
 * READ-ONLY probe: QBO Account 236 (Merchant Account Receivable) balance + recent refs.
 * Never POSTs. Always closes the DB pool and uses a 90s .unref() watchdog.
 */
import { eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { qbo_auth_tokens } from "@/server/db/schema";
import {
  getQboBaseUrl,
  getQboEnvironment,
  getQboTokenId,
} from "@/server/integrations/qbo/client";
import { stripEnvQuotes } from "@/server/integrations/qbo/oauth";
import {
  createDefaultQboFetchDeps,
  qboFetchWithRefresh,
} from "@/server/integrations/qbo/token-refresh";

async function main() {
  const db = getDb();
  const closable = db as unknown as {
    $client?: { end?: () => Promise<void> };
    end?: () => Promise<void>;
  };
  const sqlEnd = async (): Promise<void> => {
    if (typeof closable.$client?.end === "function") await closable.$client.end();
    else if (typeof closable.end === "function") await closable.end();
  };

  const endTimer = setTimeout(() => {
    void sqlEnd().finally(() => process.exit(2));
  }, 90_000);
  endTimer.unref?.();

  try {
    const env = getQboEnvironment();
    const targetId = getQboTokenId(env);
    const deps = createDefaultQboFetchDeps({
      env,
      targetId,
      baseUrl: getQboBaseUrl(),
    });
    let [row] = await db
      .select({ realm_id: qbo_auth_tokens.realm_id })
      .from(qbo_auth_tokens)
      .where(eq(qbo_auth_tokens.id, targetId));
    if (!row?.realm_id) {
      [row] = await db
        .select({ realm_id: qbo_auth_tokens.realm_id })
        .from(qbo_auth_tokens)
        .where(eq(qbo_auth_tokens.id, true));
    }
    const realmId = stripEnvQuotes(row?.realm_id ?? undefined);
    if (!realmId) throw new Error("Missing QBO realm");

    const q1 = "SELECT Id, Name, CurrentBalance, Active FROM Account WHERE Id = '236'";
    const accountRes = (await qboFetchWithRefresh(
      `/v3/company/${encodeURIComponent(realmId)}/query?query=${encodeURIComponent(q1)}&minorversion=75`,
      { method: "GET" },
      deps,
    )) as { QueryResponse?: { Account?: Array<Record<string, unknown>> } };
    const account = accountRes?.QueryResponse?.Account?.[0] ?? null;
    console.log("ACCOUNT_236=" + JSON.stringify(account));

    // QBO query language cannot filter JE/Deposit by Line.AccountRef. Pull a recent page and
    // filter client-side, plus a GeneralLedger report scoped to Account 236 when available.
    const q2 = "SELECT Id, TxnDate, DocNumber, PrivateNote, Line FROM JournalEntry MAXRESULTS 20";
    try {
      const jeRes = (await qboFetchWithRefresh(
        `/v3/company/${encodeURIComponent(realmId)}/query?query=${encodeURIComponent(q2)}&minorversion=75`,
        { method: "GET" },
        deps,
      )) as { QueryResponse?: { JournalEntry?: Array<Record<string, unknown>> } };
      const jes = (jeRes?.QueryResponse?.JournalEntry ?? []).filter((je) => {
        const lines = Array.isArray(je.Line) ? je.Line : [];
        return lines.some((line) => {
          const row = line as {
            JournalEntryLineDetail?: { AccountRef?: { value?: string } };
          };
          return row?.JournalEntryLineDetail?.AccountRef?.value === "236";
        });
      });
      console.log("JE_REFS_COUNT=" + jes.length);
      for (const je of jes.slice(0, 5)) {
        console.log(
          "JE=" +
            JSON.stringify({
              Id: je.Id,
              TxnDate: je.TxnDate,
              DocNumber: je.DocNumber,
              PrivateNote: String(je.PrivateNote ?? "").slice(0, 120),
            }),
        );
      }
    } catch (e) {
      console.log(
        "JE_QUERY_ERROR=" + (e instanceof Error ? e.message : String(e)).slice(0, 300),
      );
    }

    const q3 = "SELECT Id, TxnDate, DocNumber, PrivateNote, Line FROM Deposit MAXRESULTS 20";
    try {
      const depRes = (await qboFetchWithRefresh(
        `/v3/company/${encodeURIComponent(realmId)}/query?query=${encodeURIComponent(q3)}&minorversion=75`,
        { method: "GET" },
        deps,
      )) as { QueryResponse?: { Deposit?: Array<Record<string, unknown>> } };
      const depsRows = (depRes?.QueryResponse?.Deposit ?? []).filter((d) => {
        const lines = Array.isArray(d.Line) ? d.Line : [];
        return lines.some((line) => {
          const row = line as {
            DepositLineDetail?: { AccountRef?: { value?: string } };
            JournalEntryLineDetail?: { AccountRef?: { value?: string } };
          };
          return (
            row?.DepositLineDetail?.AccountRef?.value === "236" ||
            row?.JournalEntryLineDetail?.AccountRef?.value === "236"
          );
        });
      });
      console.log("DEPOSIT_REFS_COUNT=" + depsRows.length);
      for (const d of depsRows.slice(0, 5)) {
        console.log(
          "DEPOSIT=" +
            JSON.stringify({
              Id: d.Id,
              TxnDate: d.TxnDate,
              DocNumber: d.DocNumber,
              PrivateNote: String(d.PrivateNote ?? "").slice(0, 120),
            }),
        );
      }
    } catch (e) {
      console.log(
        "DEPOSIT_QUERY_ERROR=" + (e instanceof Error ? e.message : String(e)).slice(0, 300),
      );
    }

    try {
      const today = new Date().toISOString().slice(0, 10);
      const start = "2024-01-01";
      const glPath =
        `/v3/company/${encodeURIComponent(realmId)}/reports/GeneralLedger` +
        `?account=236&start_date=${start}&end_date=${today}&minorversion=75`;
      const gl = (await qboFetchWithRefresh(glPath, { method: "GET" }, deps)) as {
        Rows?: { Row?: unknown[] };
      };
      const rowCount = Array.isArray(gl?.Rows?.Row) ? gl.Rows.Row.length : 0;
      console.log("GL_236_ROW_COUNT=" + rowCount);
    } catch (e) {
      console.log(
        "GL_QUERY_ERROR=" + (e instanceof Error ? e.message : String(e)).slice(0, 300),
      );
    }
  } finally {
    clearTimeout(endTimer);
    await sqlEnd();
  }
}

main().catch(async (err) => {
  console.error(err);
  process.exitCode = 1;
});
