/**
 * Read-only QuickBooks Online Reports API helpers for institutional proforma.
 * Never POSTs entities or journals — GET /reports/* only.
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
import type {
  MonthIndex,
  QboNormalizedReport,
  QboReportColumn,
} from "@/server/backoffice/types";

async function qboReadFetch(endpoint: string): Promise<unknown> {
  const qboEnv = getQboEnvironment();
  return qboFetchWithRefresh(
    endpoint,
    { method: "GET" },
    createDefaultQboFetchDeps({
      env: qboEnv,
      targetId: getQboTokenId(qboEnv),
      baseUrl: getQboBaseUrl(),
    }),
  );
}

async function getActiveRealmId(): Promise<string> {
  const db = getDb();
  const qboEnv = getQboEnvironment();
  const targetId = getQboTokenId(qboEnv);
  let [tokenRow] = await db
    .select({ realm_id: qbo_auth_tokens.realm_id })
    .from(qbo_auth_tokens)
    .where(eq(qbo_auth_tokens.id, targetId));

  if (!tokenRow?.realm_id && !targetId) {
    const [legacyRow] = await db
      .select({ realm_id: qbo_auth_tokens.realm_id })
      .from(qbo_auth_tokens)
      .where(eq(qbo_auth_tokens.id, true));
    tokenRow = legacyRow;
  }

  const cleanRealm = stripEnvQuotes(tokenRow?.realm_id ?? undefined);
  if (!cleanRealm) {
    throw new Error(`Missing QBO Realm ID for environment "${qboEnv}" in database`);
  }
  return cleanRealm;
}

type RawReport = {
  Header?: {
    ReportName?: string;
    StartPeriod?: string;
    EndPeriod?: string;
    Time?: string;
  };
  Columns?: {
    Column?: Array<{
      ColTitle?: string;
      ColType?: string;
      MetaData?: Array<{ Name?: string; Value?: string }>;
    }>;
  };
  Rows?: { Row?: RawRow[] };
};

type RawRow = {
  type?: string;
  group?: string;
  Header?: { ColData?: Array<{ value?: string; id?: string }> };
  ColData?: Array<{ value?: string; id?: string }>;
  Rows?: { Row?: RawRow[] };
  Summary?: { ColData?: Array<{ value?: string; id?: string }> };
};

const MONTH_NAME_TO_INDEX: Record<string, MonthIndex> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function parseColumnTitle(title: string): Pick<QboReportColumn, "year" | "month"> {
  const clean = title.trim();
  // "Jan 2024" / "January 2024"
  const m1 = clean.match(/^([A-Za-z]+)\s+(\d{4})$/);
  if (m1) {
    const month = MONTH_NAME_TO_INDEX[m1[1]!.toLowerCase()];
    const year = Number(m1[2]);
    if (month && year) return { year, month };
  }
  // "Jan 31, 2024" / "January 31, 2024"
  const m1b = clean.match(/^([A-Za-z]+)\s+\d{1,2},?\s+(\d{4})$/);
  if (m1b) {
    const month = MONTH_NAME_TO_INDEX[m1b[1]!.toLowerCase()];
    const year = Number(m1b[2]);
    if (month && year) return { year, month };
  }
  // "As of Jan 31, 2024"
  const mAsOf = clean.match(/as of\s+([A-Za-z]+)\s+\d{1,2},?\s+(\d{4})/i);
  if (mAsOf) {
    const month = MONTH_NAME_TO_INDEX[mAsOf[1]!.toLowerCase()];
    const year = Number(mAsOf[2]);
    if (month && year) return { year, month };
  }
  // "2024-01" / "2024-01-31"
  const m2 = clean.match(/^(\d{4})-(\d{2})/);
  if (m2) {
    return {
      year: Number(m2[1]),
      month: Number(m2[2]) as MonthIndex,
    };
  }
  // "01/31/2024" / "1/31/2024"
  const m3 = clean.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m3) {
    return {
      year: Number(m3[3]),
      month: Number(m3[1]) as MonthIndex,
    };
  }
  return {};
}

function flattenRows(
  rows: RawRow[] | undefined,
  groupPath: string,
  out: QboNormalizedReport["rows"],
): void {
  if (!Array.isArray(rows)) return;
  for (const row of rows) {
    const headerName = row.Header?.ColData?.[0]?.value?.trim();
    const nextGroup = headerName
      ? groupPath
        ? `${groupPath} > ${headerName}`
        : headerName
      : groupPath;

    if (Array.isArray(row.ColData) && row.ColData.length > 0) {
      const accountName = row.ColData[0]?.value?.trim() ?? "";
      const accountId = row.ColData[0]?.id?.trim();
      if (accountName) {
        out.push({
          group: groupPath || row.group || "",
          accountName,
          accountId: accountId || undefined,
          values: row.ColData.map((c) => {
            const n = Number(String(c.value ?? "").replace(/,/g, ""));
            return Number.isFinite(n) ? n : 0;
          }),
        });
      }
    }

    if (row.Rows?.Row) {
      flattenRows(row.Rows.Row, nextGroup || groupPath, out);
    }
  }
}

export function normalizeQboReport(raw: RawReport): QboNormalizedReport {
  const rawCols = raw.Columns?.Column ?? [];
  const columns: QboReportColumn[] = rawCols.map((c) => {
    const title = (c.ColTitle ?? c.ColType ?? "").trim() || "Account";
    return { title, ...parseColumnTitle(title) };
  });

  const rows: QboNormalizedReport["rows"] = [];
  flattenRows(raw.Rows?.Row, "", rows);

  return {
    reportName: raw.Header?.ReportName ?? "Report",
    startDate: raw.Header?.StartPeriod ?? "",
    endDate: raw.Header?.EndPeriod ?? "",
    columns,
    rows,
    fetchedAt: raw.Header?.Time ?? new Date().toISOString(),
  };
}

function reportQuery(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
}

export async function fetchQboProfitAndLossByMonth(input: {
  startDate: string;
  endDate: string;
}): Promise<QboNormalizedReport> {
  const realmId = await getActiveRealmId();
  const qs = reportQuery({
    start_date: input.startDate,
    end_date: input.endDate,
    summarize_column_by: "Month",
    accounting_method: "Accrual",
    minorversion: "75",
  });
  const raw = (await qboReadFetch(
    `/v3/company/${encodeURIComponent(realmId)}/reports/ProfitAndLoss?${qs}`,
  )) as RawReport;
  return normalizeQboReport(raw);
}

export async function fetchQboBalanceSheetByMonth(input: {
  startDate: string;
  endDate: string;
}): Promise<QboNormalizedReport> {
  const realmId = await getActiveRealmId();
  // Balance Sheet summarize by month uses date range + summarize_column_by
  const qs = reportQuery({
    start_date: input.startDate,
    end_date: input.endDate,
    summarize_column_by: "Month",
    minorversion: "75",
  });
  const raw = (await qboReadFetch(
    `/v3/company/${encodeURIComponent(realmId)}/reports/BalanceSheet?${qs}`,
  )) as RawReport;
  return normalizeQboReport(raw);
}

export async function fetchQboCashFlowByMonth(input: {
  startDate: string;
  endDate: string;
}): Promise<QboNormalizedReport> {
  const realmId = await getActiveRealmId();
  const qs = reportQuery({
    start_date: input.startDate,
    end_date: input.endDate,
    summarize_column_by: "Month",
    minorversion: "75",
  });
  const raw = (await qboReadFetch(
    `/v3/company/${encodeURIComponent(realmId)}/reports/CashFlow?${qs}`,
  )) as RawReport;
  return normalizeQboReport(raw);
}

export type QboTokenReadiness = {
  environment: string;
  realmId: string | null;
  hasAccessToken: boolean;
  hasRefreshToken: boolean;
  expiresAt: string | null;
};

export async function readQboTokenReadiness(): Promise<QboTokenReadiness> {
  const qboEnv = getQboEnvironment();
  const targetId = getQboTokenId(qboEnv);
  const [row] = await getDb()
    .select({
      realm_id: qbo_auth_tokens.realm_id,
      access_token: qbo_auth_tokens.access_token,
      refresh_token: qbo_auth_tokens.refresh_token,
      expires_at: qbo_auth_tokens.expires_at,
    })
    .from(qbo_auth_tokens)
    .where(eq(qbo_auth_tokens.id, targetId))
    .limit(1);

  return {
    environment: qboEnv,
    realmId: stripEnvQuotes(row?.realm_id ?? undefined) || null,
    hasAccessToken: Boolean(stripEnvQuotes(row?.access_token ?? undefined)),
    hasRefreshToken: Boolean(stripEnvQuotes(row?.refresh_token ?? undefined)),
    expiresAt: row?.expires_at ? new Date(row.expires_at).toISOString() : null,
  };
}
