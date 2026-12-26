/**
 * Read-only QBO & All-8-Integrations Go-Live Preflight (§3.4).
 *
 * Accounting checks: A-1..A-9
 * Integration probes: I-1 (incl. I-1b), I-2..I-8 (GET-only, 8000ms timeouts, zero writes)
 *
 * Usage:
 *   npx dotenv -e .env.local -- npx tsx scripts/audit/preflight-qbo-and-integrations-golive.ts [--json] [--expect-live] [--allow-warn] [--export-burn-in --from 2026-12-26 --to 2026-12-31]
 *
 * Exit codes: 0 = all checks PASS (or no FAIL checks if --allow-warn), 1 = at least one FAIL or WARN (unless --allow-warn), 2 = read-only DB assertion failed.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import {
  describeFedExFreightOperatorStatus,
  fedexFreightConfigGaps,
  isFedExFreightConfigured,
} from "../../src/lib/freight/fedex-freight";
import { readGhlConfig } from "../../src/server/ghl/private-api";
import {
  cloverApiHeaders,
  resolveCloverApiBase,
  resolveCloverBearerToken,
} from "../../src/server/integrations/clover/credentials";
import { getSanitizedQboConfig, stripEnvQuotes } from "../../src/server/integrations/qbo/oauth";
import { qboRefreshLockKeys } from "../../src/server/integrations/qbo/token-refresh";
import {
  checkLedgerPostConfig,
  getQboBillLaneMode,
  parseQboBillCutoverDate,
  resolveKatanaPoBillAccountingMode,
} from "../../src/server/katana/po-receipt-ledger";
import {
  getDepositReliefMode,
  readCustomerDepositAccountId,
  resolveDepositReliefCutoverDate,
} from "../../src/server/ledger/deposit-relief-gate";
import { parseQboLedgerCutoverAt } from "../../src/server/ledger/qbo-ledger-cutover";
import { W3D_SWATCH_REGISTRY, W3D_SUPABASE_TEXTURE_HOST } from "../../src/server/shipping/w3d-swatch-registry-v1821";
import {
  decryptWooCredentials,
  normalizeWooBaseUrl,
  WOO_CREDENTIALS_SERVICE_NAME,
} from "../../src/server/woocommerce/woo-credentials-store";
import { readCutoverWatermark } from "../../src/server/woocommerce/pull-reconciler-policy";

type CheckStatus = "PASS" | "WARN" | "FAIL";

type CheckResult = {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  meta?: Record<string, unknown>;
};

const writeLine = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

const ALLOWED_HOSTS = new Set<string>([
  "hub.ccpatio.com",
  "www.ccpatio.com",
  "ccpatio.com",
  "quickbooks.api.intuit.com",
  "sandbox-quickbooks.api.intuit.com",
  "api.katanamrp.com",
  "services.leadconnectorhq.com",
  "api.clover.com",
  "apisandbox.dev.clover.com",
  "api.resend.com",
  W3D_SUPABASE_TEXTURE_HOST,
]);

function registerConfiguredHosts(): void {
  const candidates = [
    process.env.WOOCOMMERCE_URL,
    process.env.QBO_API_URL,
    process.env.KATANA_API_BASE,
    process.env.CLOVER_API_BASE,
    process.env.CLOVER_API_URL,
    process.env.NEXT_PUBLIC_SUPABASE_URL,
  ];
  for (const raw of candidates) {
    if (!raw?.trim()) continue;
    try {
      const host = new URL(raw.trim()).hostname;
      if (host) ALLOWED_HOSTS.add(host);
    } catch {
      // ignore unparseable env URL here; specific probe reports it
    }
  }
}

const realFetch = globalThis.fetch;
function installFetchGuard(): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const isReq = typeof input === "object" && input !== null && "url" in input;
    const rawUrl = isReq ? (input as Request).url : String(input);
    const url = new URL(rawUrl);
    const method = (init?.method ?? (isReq ? (input as Request).method : "GET")).toUpperCase();
    if (method !== "GET") {
      throw new Error(`AUDIT GUARD: ${method} refused`);
    }
    if (url.protocol !== "https:") {
      throw new Error(`AUDIT GUARD: protocol ${url.protocol} refused`);
    }
    if (!ALLOWED_HOSTS.has(url.hostname)) {
      throw new Error(`AUDIT GUARD: host ${url.hostname} refused`);
    }
    return realFetch(input, init);
  }) as typeof fetch;
}

async function selfTestFetchGuard(): Promise<void> {
  const refuse = async (name: string, fn: () => Promise<unknown>): Promise<void> => {
    try {
      await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/AUDIT GUARD/.test(msg)) return;
      throw err;
    }
    throw new Error(`GUARD FAILED: ${name} was allowed`);
  };
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    await refuse(`${method} refused`, () =>
      fetch("https://hub.ccpatio.com/api/feeds/llms.txt", {
        method,
        signal: AbortSignal.timeout(8000),
      }),
    );
  }
  await refuse("unknown host refused", () =>
    fetch("https://example.com/", {
      method: "GET",
      signal: AbortSignal.timeout(8000),
    }),
  );
}

class ReadOnlyGuardError extends Error {}

function phoenixDateString(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Phoenix",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function parseCliArgs(argv: string[]): {
  json: boolean;
  expectLive: boolean;
  allowWarn: boolean;
  exportBurnIn: boolean;
  fromDate: string;
  toDate: string;
} {
  let json = false;
  let expectLive = false;
  let allowWarn = false;
  let exportBurnIn = false;
  let fromDate = "2026-12-26";
  let toDate = "2026-12-31";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") json = true;
    else if (arg === "--expect-live") expectLive = true;
    else if (arg === "--allow-warn") allowWarn = true;
    else if (arg === "--export-burn-in") exportBurnIn = true;
    else if (arg === "--from" && argv[i + 1]) {
      fromDate = argv[++i]!.trim();
    } else if (arg.startsWith("--from=")) {
      fromDate = arg.slice("--from=".length).trim();
    } else if (arg === "--to" && argv[i + 1]) {
      toDate = argv[++i]!.trim();
    } else if (arg.startsWith("--to=")) {
      toDate = arg.slice("--to=".length).trim();
    }
  }
  return { json, expectLive, allowWarn, exportBurnIn, fromDate, toDate };
}

function csvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(raw)) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

type SqlTx = postgres.TransactionSql;

type QboTokenSnapshot = {
  lockAcquired: boolean;
  env: "sandbox" | "production";
  realmId: string | null;
  accessToken: string | null;
  expiresAtIso: string | null;
  expiresWithin10Min: boolean;
};

type WooCredSnapshot = {
  baseUrl: string;
  consumerKey: string;
  consumerSecret: string;
} | null;

async function assertReadOnly(tx: SqlTx): Promise<void> {
  const rows = (await tx.unsafe("show transaction_read_only")) as Array<{
    transaction_read_only?: string;
  }>;
  if (rows[0]?.transaction_read_only !== "on") {
    throw new ReadOnlyGuardError(
      `Expected transaction_read_only = on, got ${String(rows[0]?.transaction_read_only ?? "unset")}`,
    );
  }
}

async function timedGet(
  url: string,
  headers: Record<string, string> = {},
): Promise<{ ok: boolean; status: number; latencyMs: number; bodyText: string; error?: string }> {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(8000),
    });
    const bodyText = await res.text();
    return {
      ok: res.ok,
      status: res.status,
      latencyMs: Date.now() - started,
      bodyText,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - started,
      bodyText: "",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export type QboAccountSummary = {
  id: string;
  name: string;
  accountType: string;
  accountSubType: string;
  active: boolean;
};

export type QboCoaAccountIds = {
  rawId: string;
  taxId: string;
  depId: string;
  gwId: string;
  stripeId: string;
  cloverId: string;
  feeId: string;
};

export function evaluateQboCoaIdentity(
  accounts: readonly QboAccountSummary[],
  ids: QboCoaAccountIds,
): { pass: boolean; detail: string; failures: string[] } {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const fmt = (id: string): string => {
    if (!id) return "(unset)";
    const a = byId.get(id);
    return a ? `${a.id}:${a.accountType}/${a.accountSubType}:${a.active}` : `${id}:missing:false`;
  };

  const requiredEntries: Array<[string, string]> = [
    ["QBO_RAW_MATERIALS_ASSET_ACCOUNT_ID", ids.rawId],
    ["QBO_SALES_TAX_PAYABLE_ACCOUNT_ID", ids.taxId],
    ["QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID", ids.depId],
    ["QBO_GATEWAY_CLEARING_ACCOUNT_ID", ids.gwId],
    ["QBO_STRIPE_CLEARING_ACCOUNT_ID", ids.stripeId],
    ["QBO_CLOVER_CLEARING_ACCOUNT_ID", ids.cloverId],
    ["QBO_MERCHANT_FEES_ACCOUNT_ID", ids.feeId],
  ];

  const failures: string[] = [];
  for (const [envName, id] of requiredEntries) {
    if (!id) {
      failures.push(`${envName}=unset`);
      continue;
    }
    const acct = byId.get(id);
    if (!acct || !acct.active) {
      failures.push(`${envName}=${id}_missing_or_inactive`);
    }
  }

  const rawAcct = ids.rawId ? byId.get(ids.rawId) : undefined;
  const depAcct = ids.depId ? byId.get(ids.depId) : undefined;
  if (ids.rawId && ids.taxId && ids.rawId === ids.taxId) {
    failures.push("rawId_equals_taxId");
  }
  if (rawAcct && !/asset/i.test(rawAcct.accountType)) {
    failures.push(`raw_not_asset(${rawAcct.accountType})`);
  }
  if (depAcct && !/liability/i.test(depAcct.accountType)) {
    failures.push(`deposit_not_liability(${depAcct.accountType})`);
  }

  const raw319Detail = rawAcct
    ? `${rawAcct.id}:${rawAcct.name}:${rawAcct.accountType}/${rawAcct.accountSubType}:active=${rawAcct.active}`
    : `${ids.rawId || "(unset)"}:missing`;

  const pass = failures.length === 0;
  const detail = `raw319=${raw319Detail} raw=${fmt(ids.rawId)} tax=${fmt(ids.taxId)} deposit=${fmt(ids.depId)} gateway=${fmt(ids.gwId)} stripe=${fmt(ids.stripeId)} clover=${fmt(ids.cloverId)} fees=${fmt(ids.feeId)}${failures.length ? ` failures=${failures.join(",")}` : ""}`;
  return { pass, detail, failures };
}

export type WebhookLagRow = {
  lag_min?: number | string | null;
  created_at_utc_iso?: string | null;
  date_created_gmt?: string | null;
};

/**
 * Parse a UTC timestamp string (such as WooCommerce `date_created_gmt` or an ISO-8601 UTC
 * string without offset) into epoch milliseconds, invariant to process `TZ`.
 */
export function parseUtcIsoMs(raw: string | null | undefined): number | null {
  const s = raw?.trim();
  if (!s) return null;
  const iso = s.includes("T") ? s : s.replace(" ", "T");
  const hasOffset = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso);
  const normalized = hasOffset ? iso : `${iso}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Summarize Woo webhook Action Scheduler lag in minutes in UTC, invariant to process `TZ`.
 * Prefers SQL-computed `lag_min` (`extract(epoch ...)` in UTC), falling back to explicit UTC ISO strings.
 */
export function summarizeWebhookLagMinutes(rows: readonly WebhookLagRow[]): {
  samples: number;
  lagsMin: number[];
  medianLag: number | null;
  maxLag: number | null;
} {
  const lagsMin = rows
    .map((r) => {
      if (r.lag_min !== null && r.lag_min !== undefined && r.lag_min !== "") {
        const n = typeof r.lag_min === "number" ? r.lag_min : Number(r.lag_min);
        return Number.isFinite(n) ? n : null;
      }
      const createdMs = parseUtcIsoMs(r.created_at_utc_iso);
      const gmtMs = parseUtcIsoMs(r.date_created_gmt);
      if (createdMs === null || gmtMs === null) return null;
      return (createdMs - gmtMs) / 60_000;
    })
    .filter((v): v is number => v !== null && Number.isFinite(v))
    .sort((a, b) => a - b);

  const medianLag = lagsMin.length ? lagsMin[Math.floor(lagsMin.length / 2)]! : null;
  const maxLag = lagsMin.length ? lagsMin[lagsMin.length - 1]! : null;
  return { samples: lagsMin.length, lagsMin, medianLag, maxLag };
}

export type SqlTaggedQueryRunner = (
  strings: TemplateStringsArray,
  ...values: readonly never[]
) => PromiseLike<unknown>;

/**
 * Queries the last 20 Woo `order.created` webhook rows with SQL-computed UTC lag.
 * Uses `[0-9]` and `[.]` instead of `\d` / `\.` so JS tagged-template escaping never
 * strips backslashes before Postgres evaluates the POSIX regex.
 */
export function queryWebhookLagRows(sqlTag: SqlTaggedQueryRunner): PromiseLike<unknown> {
  return sqlTag`
    select
      extract(
        epoch from (
          (created_at at time zone 'UTC') -
          case
            when (payload->>'date_created_gmt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?(Z|[+-][0-9]{2}:?[0-9]{2})?$'
            then
              case
                when (payload->>'date_created_gmt') ~ '(Z|[+-][0-9]{2}:?[0-9]{2})$'
                then (payload->>'date_created_gmt')::timestamptz
                else ((payload->>'date_created_gmt')::timestamp at time zone 'UTC')
              end
            else null
          end
        )
      ) / 60.0 as lag_min,
      to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at_utc_iso,
      payload->>'id' as woo_order_id,
      payload->>'date_created_gmt' as date_created_gmt
    from incoming_webhooks
    where source = 'woocommerce'
      and event_name like '%order.created%'
    order by created_at desc
    limit 20
  `;
}

async function runAccountingChecks(
  tx: SqlTx,
  expectLive: boolean,
  record: (r: CheckResult) => void,
): Promise<{
  qboToken: QboTokenSnapshot;
  wooCreds: WooCredSnapshot;
  sampleStorageUrl: string | null;
}> {
  await assertReadOnly(tx);

  // A-1: Env presence (names only) & non-secret config values
  const secretPresence = {
    POSTGRES_URL: Boolean(process.env.POSTGRES_URL?.trim()),
    QBO_CLIENT_ID: Boolean(process.env.QBO_CLIENT_ID?.trim()),
    QBO_CLIENT_SECRET: Boolean(process.env.QBO_CLIENT_SECRET?.trim()),
    KATANA_KEY: Boolean(
      process.env.KATANA_PERSONAL_ACCESS_TOKEN?.trim() || process.env.KATANA_API_KEY?.trim(),
    ),
    GHL_PRIVATE_INTEGRATION_TOKEN: Boolean(process.env.GHL_PRIVATE_INTEGRATION_TOKEN?.trim()),
    CLOVER_TOKEN: Boolean(resolveCloverBearerToken()),
    RESEND_API_KEY: Boolean(process.env.RESEND_API_KEY?.trim()),
    STRIPE_READ_KEY: Boolean(
      process.env.STRIPE_RESTRICTED_READ_KEY?.trim() || process.env.STRIPE_SECRET_KEY?.trim(),
    ),
  };
  const modes = {
    ORDER_PIPELINE_MODE: process.env.ORDER_PIPELINE_MODE?.trim().toLowerCase() || "log",
    CATALOG_PUBLISH_MODE: process.env.CATALOG_PUBLISH_MODE?.trim().toLowerCase() || "log",
    WOO_CATALOG_PUBLISH_MODE: process.env.WOO_CATALOG_PUBLISH_MODE?.trim().toLowerCase() || "log",
    QBO_BILL_LANE_MODE: getQboBillLaneMode(),
    QBO_BILL_CUTOVER_DATE: process.env.QBO_BILL_CUTOVER_DATE?.trim() || "(unset)",
    KATANA_PO_BILL_ACCOUNTING_MODE: resolveKatanaPoBillAccountingMode(),
    LEDGER_COMPANY_TIMEZONE: process.env.LEDGER_COMPANY_TIMEZONE?.trim() || "(unset)",
    DEPOSIT_RELIEF_MODE: getDepositReliefMode(),
    DEPOSIT_RELIEF_CUTOVER_DATE: process.env.DEPOSIT_RELIEF_CUTOVER_DATE?.trim() || "(default 2027-01-01)",
    QBO_LEDGER_KILL_SWITCH: process.env.QBO_LEDGER_KILL_SWITCH?.trim().toLowerCase() || "false",
    ALL_EO_MODE: process.env.ALL_EO_MODE?.trim().toLowerCase() || "log",
  };
  const accountIds = {
    QBO_RAW_MATERIALS_ASSET_ACCOUNT_ID: stripEnvQuotes(process.env.QBO_RAW_MATERIALS_ASSET_ACCOUNT_ID) || "(unset)",
    QBO_SALES_TAX_PAYABLE_ACCOUNT_ID: stripEnvQuotes(process.env.QBO_SALES_TAX_PAYABLE_ACCOUNT_ID) || "(unset)",
    QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: readCustomerDepositAccountId() ?? "(unset)",
    QBO_GATEWAY_CLEARING_ACCOUNT_ID: stripEnvQuotes(process.env.QBO_GATEWAY_CLEARING_ACCOUNT_ID) || "(unset)",
    QBO_STRIPE_CLEARING_ACCOUNT_ID: stripEnvQuotes(process.env.QBO_STRIPE_CLEARING_ACCOUNT_ID) || "(unset)",
    QBO_CLOVER_CLEARING_ACCOUNT_ID: stripEnvQuotes(process.env.QBO_CLOVER_CLEARING_ACCOUNT_ID) || "(unset)",
    QBO_MERCHANT_FEES_ACCOUNT_ID: stripEnvQuotes(process.env.QBO_MERCHANT_FEES_ACCOUNT_ID) || "(unset)",
  };
  const ledgerConfig = checkLedgerPostConfig();
  const missingSecrets = Object.entries(secretPresence)
    .filter(([, present]) => !present)
    .map(([name]) => name);
  const liveViolations: string[] = [];
  if (expectLive) {
    if (modes.ORDER_PIPELINE_MODE !== "live") liveViolations.push("ORDER_PIPELINE_MODE!=live");
    if (modes.QBO_BILL_LANE_MODE !== "live") liveViolations.push("QBO_BILL_LANE_MODE!=live");
    if (modes.DEPOSIT_RELIEF_MODE !== "live") liveViolations.push("DEPOSIT_RELIEF_MODE!=live");
    if (modes.QBO_LEDGER_KILL_SWITCH === "true") liveViolations.push("QBO_LEDGER_KILL_SWITCH=true");
  }
  const a1Status: CheckStatus =
    liveViolations.length > 0 || !ledgerConfig.ok
      ? "FAIL"
      : missingSecrets.length > 0
        ? "WARN"
        : "PASS";
  record({
    id: "A-1",
    label: "Env presence & non-secret config",
    status: a1Status,
    detail: `modes=${JSON.stringify(modes)} accounts=${JSON.stringify(accountIds)} missingSecrets=${missingSecrets.join(",") || "none"}${!ledgerConfig.ok ? ` ledgerCfgErr=${ledgerConfig.message}` : ""}${liveViolations.length ? ` liveBlockers=${liveViolations.join(",")}` : ""}`,
    meta: { modes, accountIds, secretPresence },
  });

  // Read QBO token state under non-blocking advisory xact lock check (never refreshes)
  const qboEnv = getSanitizedQboConfig(process.env).environment;
  const targetId = qboEnv === "production";
  const [k1, k2] = qboRefreshLockKeys(qboEnv);
  const lockRows = (await tx`
    select pg_try_advisory_xact_lock(${k1}::int, ${k2}::int) as acquired
  `) as Array<{ acquired: boolean }>;
  const lockAcquired = Boolean(lockRows[0]?.acquired);
  const tokenRows = (await tx`
    select id, realm_id, access_token, expires_at
    from qbo_auth_tokens
    where id = ${targetId}
    limit 1
  `) as Array<{
    id: boolean;
    realm_id: string | null;
    access_token: string | null;
    expires_at: Date | null;
  }>;
  const tokenRow = tokenRows[0];
  const expiresAtMs = tokenRow?.expires_at ? tokenRow.expires_at.getTime() : 0;
  const expiresWithin10Min = !expiresAtMs || expiresAtMs - Date.now() < 10 * 60 * 1000;
  const qboToken: QboTokenSnapshot = {
    lockAcquired,
    env: qboEnv,
    realmId: stripEnvQuotes(tokenRow?.realm_id ?? undefined) || null,
    accessToken: tokenRow?.access_token?.trim() || null,
    expiresAtIso: tokenRow?.expires_at ? tokenRow.expires_at.toISOString() : null,
    expiresWithin10Min,
  };

  // A-3: katana_po_bills grouped by status, park_reason, receipt year
  const billGroups = (await tx`
    select
      status,
      park_reason,
      extract(year from receipt_date)::int as receipt_year,
      count(*)::int as row_count,
      count(qbo_bill_id)::int as posted_bill_count,
      min(receipt_date)::text as min_receipt_date,
      max(receipt_date)::text as max_receipt_date
    from katana_po_bills
    group by status, park_reason, extract(year from receipt_date)
    order by row_count desc, status asc
    limit 200
  `) as Array<Record<string, unknown>>;
  const cutoverParsed = parseQboBillCutoverDate();
  let preCutoverPostedCount = 0;
  if (cutoverParsed.ok) {
    const preRows = (await tx`
      select count(*)::int as cnt
      from katana_po_bills
      where receipt_date < ${cutoverParsed.cutoverDate}::date
        and qbo_bill_id is not null
        and resolution_kind is null
      limit 1
    `) as Array<{ cnt: number }>;
    preCutoverPostedCount = Number(preRows[0]?.cnt ?? 0);
  }
  const totalBills = billGroups.reduce((sum, r) => sum + Number(r.row_count ?? 0), 0);
  record({
    id: "A-3",
    label: "katana_po_bills status/park_reason/year breakdown",
    status: preCutoverPostedCount > 0 ? "FAIL" : "PASS",
    detail: `total=${totalBills}, preCutoverUnresolvedQboBills=${preCutoverPostedCount}, groups=${JSON.stringify(billGroups)}`,
    meta: { totalBills, preCutoverPostedCount, groups: billGroups },
  });

  // A-4: UTC drift check
  let utcDriftCount = 0;
  if (cutoverParsed.ok) {
    const tz = ledgerConfig.ok ? ledgerConfig.timeZone : "America/Phoenix";
    const driftRows = (await tx`
      select id, order_no, receipt_date::text as receipt_date, created_at
      from katana_po_bills
      where receipt_date = ${cutoverParsed.cutoverDate}::date
        and created_at < ((${cutoverParsed.cutoverDate} || 'T00:00:00')::timestamp at time zone ${tz})
      limit 50
    `) as Array<Record<string, unknown>>;
    utcDriftCount = driftRows.length;
    record({
      id: "A-4",
      label: "PO bill receipt_date UTC drift check",
      status: utcDriftCount > 0 ? "FAIL" : "PASS",
      detail: `cutover=${cutoverParsed.cutoverDate}, tz=${tz}, driftRows=${utcDriftCount}`,
      meta: { utcDriftCount },
    });
  } else {
    record({
      id: "A-4",
      label: "PO bill receipt_date UTC drift check",
      status: "WARN",
      detail: cutoverParsed.reason,
    });
  }

  // A-5: Open dlq_events by function_id
  const dlqGroups = (await tx`
    select
      function_id,
      count(*)::int as open_count,
      min(created_at)::text as first_at,
      max(created_at)::text as last_at
    from dlq_events
    where status = 'open'
    group by function_id
    order by open_count desc, function_id asc
    limit 100
  `) as Array<Record<string, unknown>>;
  const openDlqTotal = dlqGroups.reduce((sum, r) => sum + Number(r.open_count ?? 0), 0);
  record({
    id: "A-5",
    label: "Open dlq_events by function_id",
    status: expectLive && openDlqTotal > 0 ? "FAIL" : openDlqTotal > 0 ? "WARN" : "PASS",
    detail: `openTotal=${openDlqTotal}, groups=${JSON.stringify(dlqGroups)}`,
    meta: { openDlqTotal, groups: dlqGroups },
  });

  // A-6: deposit_relief_entries & non-terminal 2026 saga_runs (exact count + bounded sample)
  const reliefGroups = (await tx`
    select
      status,
      hold_reason,
      count(*)::int as row_count
    from deposit_relief_entries
    group by status, hold_reason
    order by row_count desc
    limit 100
  `) as Array<Record<string, unknown>>;
  const nonTerminalSagaCountRows = (await tx`
    select count(*)::int as cnt
    from saga_runs
    where status not in ('COMPLETED', 'COMPENSATED')
      and created_at >= '2026-01-01T00:00:00Z'::timestamptz
    limit 1
  `) as Array<{ cnt: number }>;
  const nonTerminalSagaCount = Number(nonTerminalSagaCountRows[0]?.cnt ?? 0);
  const nonTerminalSagas = (await tx`
    select id, saga_type, correlation_key, status, current_step, created_at
    from saga_runs
    where status not in ('COMPLETED', 'COMPENSATED')
      and created_at >= '2026-01-01T00:00:00Z'::timestamptz
    order by created_at desc
    limit 50
  `) as Array<Record<string, unknown>>;
  record({
    id: "A-6",
    label: "deposit_relief_entries & non-terminal 2026 saga_runs",
    status: expectLive && nonTerminalSagaCount > 0 ? "FAIL" : nonTerminalSagaCount > 0 ? "WARN" : "PASS",
    detail: `reliefGroups=${JSON.stringify(reliefGroups)}, nonTerminal2026Sagas=${nonTerminalSagaCount}, sampled=${nonTerminalSagas.length}`,
    meta: { reliefGroups, nonTerminalSagaCount, sampledCount: nonTerminalSagas.length },
  });

  // A-7: Watermarks + unique indexes
  const watermark = readCutoverWatermark(process.env);
  const ledgerCutover = parseQboLedgerCutoverAt(process.env);
  const targetTables = [
    "katana_po_bills",
    "deposit_relief_entries",
    "pos_receipts",
    "dlq_events",
    "saga_runs",
    "channel_sync",
    "incoming_webhooks",
  ];
  const uniqueIdxRows = (await tx`
    select tablename, indexname
    from pg_indexes
    where schemaname = 'public'
      and indexdef ilike '%UNIQUE%'
      and tablename = any(${targetTables})
    order by tablename, indexname
    limit 100
  `) as Array<{ tablename: string; indexname: string }>;
  const watermarksPresent = watermark.minOrderId > 0 && watermark.cutoverAtMs !== null && ledgerCutover !== null;
  record({
    id: "A-7",
    label: "Woo/QBO watermarks & unique indexes",
    status: watermarksPresent && uniqueIdxRows.length >= 7 ? "PASS" : "WARN",
    detail: `WOO_LIVE_MIN_ORDER_ID=${watermark.minOrderId}, WOO_LIVE_CUTOVER_AT_ISO=${watermark.cutoverAtMs ? new Date(watermark.cutoverAtMs).toISOString() : "unset"}, QBO_LEDGER_CUTOVER_AT=${ledgerCutover ? ledgerCutover.toISOString() : "unset"}, uniqueIndexes=${uniqueIdxRows.length}`,
    meta: { uniqueIndexCount: uniqueIdxRows.length },
  });

  // A-8: Cutover instant in America/Phoenix and UTC clocks
  const billCutover = cutoverParsed.ok ? cutoverParsed.cutoverDate : "(unset)";
  const reliefCutover = resolveDepositReliefCutoverDate();
  const reliefDateStr = reliefCutover.ok ? reliefCutover.cutoverDate : "(invalid)";
  const refDate = cutoverParsed.ok ? cutoverParsed.cutoverDate : reliefDateStr;
  const phoenixInstant = /^\d{4}-\d{2}-\d{2}$/.test(refDate) ? `${refDate}T00:00:00-07:00` : "(unset)";
  const utcInstant = /^\d{4}-\d{2}-\d{2}$/.test(refDate) ? new Date(phoenixInstant).toISOString() : "(unset)";
  record({
    id: "A-8",
    label: "Cutover instant in Phoenix & UTC clocks",
    status: cutoverParsed.ok && reliefCutover.ok ? "PASS" : "WARN",
    detail: `billCutover=${billCutover}, depositReliefCutover=${reliefDateStr}, phoenix=${phoenixInstant}, utc=${utcInstant}`,
  });

  // A-9: Supplier-map coverage vs distinct unposted katana_po_bills suppliers
  const unpostedSuppliers = (await tx`
    select distinct katana_supplier_id
    from katana_po_bills
    where status not in ('posted', 'resolved_manually')
      and katana_supplier_id is not null
    order by katana_supplier_id
    limit 200
  `) as Array<{ katana_supplier_id: number }>;
  const mappedSuppliers = (await tx`
    select katana_supplier_id, supplier_name, qbo_vendor_id, qbo_account_id
    from katana_supplier_vendor_map
    order by katana_supplier_id
    limit 200
  `) as Array<{ katana_supplier_id: string }>;
  const mappedSet = new Set(mappedSuppliers.map((m) => String(m.katana_supplier_id)));
  const missingSuppliers = unpostedSuppliers
    .map((u) => String(u.katana_supplier_id))
    .filter((id) => !mappedSet.has(id));
  record({
    id: "A-9",
    label: "Supplier map coverage for unposted PO bills",
    status: expectLive && missingSuppliers.length > 0 ? "FAIL" : missingSuppliers.length > 0 ? "WARN" : "PASS",
    detail: `mapped=${mappedSuppliers.length}, unpostedDistinctSuppliers=${unpostedSuppliers.length}, missing=${missingSuppliers.length}`,
    meta: { mappedCount: mappedSuppliers.length, unpostedCount: unpostedSuppliers.length, missingCount: missingSuppliers.length },
  });

  // I-1b: Woo webhook lag (last 20 order.created rows; computed in SQL in UTC)
  const webhookLagRows = (await queryWebhookLagRows(tx)) as Array<
    WebhookLagRow & { woo_order_id: string | null }
  >;
  const { samples: lagSamples, lagsMin, medianLag, maxLag } = summarizeWebhookLagMinutes(webhookLagRows);
  record({
    id: "I-1b",
    label: "Woo webhook Action Scheduler lag (DB last 20)",
    status: medianLag === null ? "WARN" : medianLag > 5 ? "FAIL" : "PASS",
    detail:
      medianLag === null
        ? `samples=${webhookLagRows.length}, parseable=0`
        : `samples=${lagSamples}, medianMin=${medianLag.toFixed(2)}, maxMin=${maxLag!.toFixed(2)}`,
    meta: { samples: lagsMin.length, medianLag, maxLag },
  });

  // Read Woo credentials for I-1 & sample storage URL for I-8
  const wooCredRows = (await tx`
    select encrypted_token
    from vendor_credentials
    where service_name = ${WOO_CREDENTIALS_SERVICE_NAME}
    limit 1
  `) as Array<{ encrypted_token: string | null }>;
  const decryptedWoo = wooCredRows[0]?.encrypted_token
    ? decryptWooCredentials(wooCredRows[0].encrypted_token)
    : null;
  const envWooUrl = normalizeWooBaseUrl(process.env.WOOCOMMERCE_URL ?? "");
  const envWooKey = process.env.WOOCOMMERCE_CONSUMER_KEY?.trim() ?? "";
  const envWooSecret = process.env.WOOCOMMERCE_CONSUMER_SECRET?.trim() ?? "";
  const wooCreds: WooCredSnapshot =
    envWooUrl && envWooKey && envWooSecret
      ? { baseUrl: envWooUrl, consumerKey: envWooKey, consumerSecret: envWooSecret }
      : decryptedWoo
        ? {
            baseUrl: normalizeWooBaseUrl(decryptedWoo.baseUrl),
            consumerKey: decryptedWoo.consumerKey,
            consumerSecret: decryptedWoo.consumerSecret,
          }
        : null;

  const sampleImgRows = (await tx`
    select image_url
    from finished_goods_catalog
    where image_url like 'https://%'
    limit 1
  `) as Array<{ image_url: string | null }>;
  const sampleStorageUrl = sampleImgRows[0]?.image_url ?? W3D_SWATCH_REGISTRY[0]?.url ?? null;

  return { qboToken, wooCreds, sampleStorageUrl };
}

async function runHttpProbes(
  qboToken: QboTokenSnapshot,
  wooCreds: WooCredSnapshot,
  sampleStorageUrl: string | null,
  record: (r: CheckResult) => void,
): Promise<void> {
  // I-4 & A-2: QBO CompanyInfo + Chart of Accounts under token rule (never refreshes)
  const qboBase =
    stripEnvQuotes(process.env.QBO_API_URL)?.replace(/\/$/, "") ||
    (qboToken.env === "production"
      ? "https://quickbooks.api.intuit.com"
      : "https://sandbox-quickbooks.api.intuit.com");

  if (!qboToken.lockAcquired || !qboToken.accessToken || !qboToken.realmId || qboToken.expiresWithin10Min) {
    const reason = !qboToken.lockAcquired
      ? "refresh_lock_busy"
      : !qboToken.accessToken || !qboToken.realmId
        ? "token_or_realm_missing"
        : "access_token_expires_within_10m";
    record({
      id: "I-4",
      label: "QBO CompanyInfo GET",
      status: "WARN",
      detail: `skipped (${reason})`,
    });
    record({
      id: "A-2",
      label: "QBO Chart of Accounts identity",
      status: "WARN",
      detail: `skipped (${reason})`,
    });
  } else {
    const qboHeaders = {
      Authorization: `Bearer ${qboToken.accessToken}`,
      Accept: "application/json",
    };
    const infoRes = await timedGet(
      `${qboBase}/v3/company/${encodeURIComponent(qboToken.realmId)}/companyinfo/${encodeURIComponent(qboToken.realmId)}?minorversion=75`,
      qboHeaders,
    );
    record({
      id: "I-4",
      label: "QBO CompanyInfo GET",
      status: infoRes.status === 200 ? "PASS" : "FAIL",
      detail: `HTTP ${infoRes.status} (${infoRes.latencyMs}ms)${infoRes.error ? ` err=${infoRes.error}` : ""}`,
    });

    const coaQuery =
      "SELECT Id, Name, AccountType, AccountSubType, Active FROM Account WHERE Active = true MAXRESULTS 500";
    const coaRes = await timedGet(
      `${qboBase}/v3/company/${encodeURIComponent(qboToken.realmId)}/query?query=${encodeURIComponent(coaQuery)}&minorversion=75`,
      qboHeaders,
    );
    if (coaRes.status !== 200) {
      record({
        id: "A-2",
        label: "QBO Chart of Accounts identity",
        status: "FAIL",
        detail: `HTTP ${coaRes.status} (${coaRes.latencyMs}ms)`,
      });
    } else {
      let accounts: QboAccountSummary[] = [];
      try {
        const parsed = JSON.parse(coaRes.bodyText) as {
          QueryResponse?: {
            Account?: Array<{
              Id?: string;
              Name?: string;
              AccountType?: string;
              AccountSubType?: string;
              Active?: boolean;
            }>;
          };
        };
        accounts = (parsed.QueryResponse?.Account ?? [])
          .filter((a) => typeof a.Id === "string" && /^\d+$/.test(a.Id.trim()))
          .map((a) => ({
            id: a.Id!.trim(),
            name: String(a.Name ?? "").trim() || "(unnamed)",
            accountType: String(a.AccountType ?? "unknown"),
            accountSubType: String(a.AccountSubType ?? "unknown"),
            active: Boolean(a.Active),
          }));
      } catch {
        accounts = [];
      }
      const evalResult = evaluateQboCoaIdentity(accounts, {
        rawId: stripEnvQuotes(process.env.QBO_RAW_MATERIALS_ASSET_ACCOUNT_ID),
        taxId: stripEnvQuotes(process.env.QBO_SALES_TAX_PAYABLE_ACCOUNT_ID),
        depId: readCustomerDepositAccountId() ?? "",
        gwId: stripEnvQuotes(process.env.QBO_GATEWAY_CLEARING_ACCOUNT_ID),
        stripeId: stripEnvQuotes(process.env.QBO_STRIPE_CLEARING_ACCOUNT_ID),
        cloverId: stripEnvQuotes(process.env.QBO_CLOVER_CLEARING_ACCOUNT_ID),
        feeId: stripEnvQuotes(process.env.QBO_MERCHANT_FEES_ACCOUNT_ID),
      });
      record({
        id: "A-2",
        label: "QBO Chart of Accounts identity",
        status: evalResult.pass ? "PASS" : "FAIL",
        detail: evalResult.detail,
        meta: { failures: evalResult.failures },
      });
    }
  }

  // I-1: Woo system_status GET
  if (!wooCreds) {
    record({ id: "I-1", label: "Woo system_status GET", status: "FAIL", detail: "Woo credentials unavailable" });
  } else {
    try {
      const host = new URL(wooCreds.baseUrl).hostname;
      if (host) ALLOWED_HOSTS.add(host);
    } catch {
      // handled below
    }
    const auth =
      "Basic " + Buffer.from(`${wooCreds.consumerKey}:${wooCreds.consumerSecret}`).toString("base64");
    const wooRes = await timedGet(
      `${wooCreds.baseUrl}/wp-json/wc/v3/system_status?_fields=environment.version`,
      { Authorization: auth, Accept: "application/json" },
    );
    record({
      id: "I-1",
      label: "Woo system_status GET",
      status: wooRes.status === 200 ? "PASS" : "FAIL",
      detail: `HTTP ${wooRes.status} (${wooRes.latencyMs}ms)${wooRes.error ? ` err=${wooRes.error}` : ""}`,
    });
  }

  // I-2: PrimeView W3D swatch registry + shipping-plugin GET (401 is auth-gated WARN, never PASS)
  const pluginRes = await timedGet("https://hub.ccpatio.com/api/partner/primeview-handoff/shipping-plugin");
  const w3dCount = W3D_SWATCH_REGISTRY.length;
  const i2Status: CheckStatus =
    w3dCount <= 0
      ? "FAIL"
      : pluginRes.status === 200
        ? "PASS"
        : pluginRes.status === 401 || pluginRes.status === 403
          ? "WARN"
          : "FAIL";
  record({
    id: "I-2",
    label: "PrimeView W3D registry & shipping-plugin endpoint",
    status: i2Status,
    detail: `registrySwatches=${w3dCount}, shippingPluginHttp=${pluginRes.status} (${pluginRes.latencyMs}ms)`,
  });

  // I-3: FedEx LTL config/status (POST quote probe intentionally skipped)
  const fedexConfigured = isFedExFreightConfigured(process.env);
  const fedexStatus = describeFedExFreightOperatorStatus(process.env);
  const fedexGaps = fedexFreightConfigGaps(process.env);
  record({
    id: "I-3",
    label: "FedEx LTL connection status (GET-only; quote POST skipped)",
    status: fedexConfigured ? "PASS" : "WARN",
    detail: `configured=${fedexConfigured}, env=${fedexStatus.environment}, gaps=${fedexGaps.join(",") || "none"} (live POST skipped)`,
  });

  // I-5: Katana GET /purchase_orders?status=RECEIVED&limit=50
  const katanaToken =
    process.env.KATANA_PERSONAL_ACCESS_TOKEN?.trim() || process.env.KATANA_API_KEY?.trim() || "";
  const katanaBase = (process.env.KATANA_API_BASE?.trim() || "https://api.katanamrp.com/v1").replace(/\/$/, "");
  if (!katanaToken) {
    record({ id: "I-5", label: "Katana RECEIVED POs GET", status: "FAIL", detail: "Katana token unset" });
  } else {
    const kRes = await timedGet(`${katanaBase}/purchase_orders?status=RECEIVED&limit=50`, {
      Authorization: `Bearer ${katanaToken}`,
      Accept: "application/json",
    });
    let boundaryCount = 0;
    if (kRes.status === 200) {
      try {
        const parsed = JSON.parse(kRes.bodyText) as { data?: Array<{ updated_at?: string; received_date?: string }> };
        for (const po of parsed.data ?? []) {
          const ts = po.received_date ?? po.updated_at;
          if (!ts) continue;
          const phxDate = new Intl.DateTimeFormat("en-CA", {
            timeZone: "America/Phoenix",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
          }).format(new Date(ts));
          if (phxDate >= "2026-12-26" && phxDate <= "2026-12-31") boundaryCount += 1;
        }
      } catch {
        // count stays 0
      }
    }
    record({
      id: "I-5",
      label: "Katana RECEIVED POs GET",
      status: kRes.status === 200 ? "PASS" : "FAIL",
      detail: `HTTP ${kRes.status} (${kRes.latencyMs}ms), boundaryDec26_31=${boundaryCount}`,
    });
  }

  // I-6: GHL location GET
  const ghlCfg = readGhlConfig();
  if ("error" in ghlCfg) {
    record({ id: "I-6", label: "GHL location GET", status: "FAIL", detail: ghlCfg.error });
  } else {
    const gRes = await timedGet(
      `https://services.leadconnectorhq.com/locations/${encodeURIComponent(ghlCfg.locationId)}`,
      {
        Authorization: `Bearer ${ghlCfg.token}`,
        Version: "2021-07-28",
        Accept: "application/json",
      },
    );
    record({
      id: "I-6",
      label: "GHL location GET",
      status: gRes.status === 200 ? "PASS" : "FAIL",
      detail: `HTTP ${gRes.status} (${gRes.latencyMs}ms)`,
    });
  }

  // I-7: Clover merchant GET
  const cloverToken = resolveCloverBearerToken();
  const cloverMerchantId = process.env.CLOVER_MERCHANT_ID?.trim() ?? "";
  if (!cloverToken || !cloverMerchantId) {
    record({
      id: "I-7",
      label: "Clover merchant GET",
      status: "WARN",
      detail: "CLOVER_MERCHANT_ID or token unset",
    });
  } else {
    const cRes = await timedGet(
      `${resolveCloverApiBase()}/v3/merchants/${encodeURIComponent(cloverMerchantId)}`,
      cloverApiHeaders(cloverToken),
    );
    record({
      id: "I-7",
      label: "Clover merchant GET",
      status: cRes.status === 200 ? "PASS" : "FAIL",
      detail: `HTTP ${cRes.status} (${cRes.latencyMs}ms)`,
    });
  }

  // I-8: All-EO feeds, email domain status, Supabase Storage public object GET
  const llmsRes = await timedGet("https://hub.ccpatio.com/api/feeds/llms.txt");
  const xmlRes = await timedGet("https://hub.ccpatio.com/api/feeds/google-merchant.xml");
  const xmlItemCount = xmlRes.status === 200 ? (xmlRes.bodyText.match(/<item>/g) ?? []).length : 0;

  const resendKey = process.env.RESEND_API_KEY?.trim() ?? "";
  let resendDetail = "RESEND_API_KEY=unset";
  let resendOk = true;
  if (resendKey) {
    const rRes = await timedGet("https://api.resend.com/domains", {
      Authorization: `Bearer ${resendKey}`,
      Accept: "application/json",
    });
    resendDetail = `RESEND_API_KEY=set, domainsHttp=${rRes.status} (${rRes.latencyMs}ms)`;
    resendOk = rRes.status === 200 || rRes.status === 401;
  }

  let storageDetail = "no_public_url";
  let storageOk = false;
  if (sampleStorageUrl) {
    try {
      const u = new URL(sampleStorageUrl);
      if (u.hostname) ALLOWED_HOSTS.add(u.hostname);
    } catch {
      // handled in timedGet
    }
    const sRes = await timedGet(sampleStorageUrl);
    storageDetail = `storageHttp=${sRes.status} (${sRes.latencyMs}ms)`;
    storageOk = sRes.status === 200;
  }

  record({
    id: "I-8",
    label: "All-EO feeds, email status & public storage GET",
    status: llmsRes.status === 200 && xmlRes.status === 200 && resendOk && storageOk ? "PASS" : "WARN",
    detail: `llmsHttp=${llmsRes.status} (${llmsRes.latencyMs}ms), merchantHttp=${xmlRes.status} (${xmlRes.latencyMs}ms, items=${xmlItemCount}), ${resendDetail}, ${storageDetail}`,
    meta: { xmlItemCount },
  });
}

async function exportBurnInCsv(
  tx: SqlTx,
  fromDate: string,
  toDate: string,
  outDir: string,
): Promise<{ path: string; rowCount: number }> {
  await assertReadOnly(tx);
  const perpetualAccount =
    resolveKatanaPoBillAccountingMode() === "perpetual_raw_materials_319"
      ? stripEnvQuotes(process.env.QBO_RAW_MATERIALS_ASSET_ACCOUNT_ID) || "319"
      : "vendor_cogs";
  const wooClearingAccount =
    stripEnvQuotes(process.env.QBO_STRIPE_CLEARING_ACCOUNT_ID) ||
    stripEnvQuotes(process.env.QBO_GATEWAY_CLEARING_ACCOUNT_ID) ||
    "unset";
  const cloverClearingAccount =
    stripEnvQuotes(process.env.QBO_CLOVER_CLEARING_ACCOUNT_ID) ||
    stripEnvQuotes(process.env.QBO_GATEWAY_CLEARING_ACCOUNT_ID) ||
    "unset";

  const poBills = (await tx`
    select order_no, receipt_date::text as txn_date, qbo_bill_id, delta_total_cents
    from katana_po_bills
    where qbo_bill_id is not null
      and receipt_date >= ${fromDate}::date
      and receipt_date <= ${toDate}::date
    order by receipt_date asc, order_no asc
    limit 2000
  `) as Array<{ order_no: string; txn_date: string; qbo_bill_id: string; delta_total_cents: number }>;

  const reliefs = (await tx`
    select doc_number, txn_date::text as txn_date, qbo_journal_entry_id, debit_account_id, debit_cents
    from deposit_relief_entries
    where status = 'posted'
      and txn_date >= ${fromDate}::date
      and txn_date <= ${toDate}::date
    order by txn_date asc, doc_number asc
    limit 2000
  `) as Array<{
    doc_number: string;
    txn_date: string;
    qbo_journal_entry_id: string | null;
    debit_account_id: string | null;
    debit_cents: number;
  }>;

  const cloverReceipts = (await tx`
    select clover_order_id, clover_payment_id, txn_date::text as txn_date, qbo_journal_entry_id, amount_cents
    from pos_receipts
    where status = 'posted'
      and merchant_id <> 'woocommerce'
      and txn_date >= ${fromDate}::date
      and txn_date <= ${toDate}::date
    order by txn_date asc, clover_payment_id asc
    limit 2000
  `) as Array<{
    clover_order_id: string | null;
    clover_payment_id: string;
    txn_date: string;
    qbo_journal_entry_id: string | null;
    amount_cents: number | null;
  }>;

  const wooLegs = (await tx`
    select clover_order_id, clover_payment_id, txn_date::text as txn_date, qbo_journal_entry_id, amount_cents
    from pos_receipts
    where status = 'posted'
      and merchant_id = 'woocommerce'
      and txn_date >= ${fromDate}::date
      and txn_date <= ${toDate}::date
    order by txn_date asc, clover_payment_id asc
    limit 2000
  `) as Array<{
    clover_order_id: string | null;
    clover_payment_id: string;
    txn_date: string;
    qbo_journal_entry_id: string | null;
    amount_cents: number | null;
  }>;

  const rows: Array<[string, string, string, string, string, string]> = [];
  for (const b of poBills) {
    rows.push([
      "katana_po_bills",
      b.order_no,
      b.txn_date,
      b.qbo_bill_id,
      perpetualAccount,
      (b.delta_total_cents / 100).toFixed(2),
    ]);
  }
  for (const r of reliefs) {
    rows.push([
      "deposit_relief_entries",
      r.doc_number,
      r.txn_date,
      r.qbo_journal_entry_id ?? "",
      r.debit_account_id ?? "",
      (r.debit_cents / 100).toFixed(2),
    ]);
  }
  for (const c of cloverReceipts) {
    rows.push([
      "pos_receipts_clover",
      c.clover_order_id ?? `CLV-PMT-${c.clover_payment_id.slice(0, 13)}`,
      c.txn_date,
      c.qbo_journal_entry_id ?? "",
      cloverClearingAccount,
      (((c.amount_cents ?? 0) as number) / 100).toFixed(2),
    ]);
  }
  for (const w of wooLegs) {
    rows.push([
      "pos_receipts_woocommerce",
      w.clover_order_id ?? `WOO-DEP-${w.clover_payment_id}`,
      w.txn_date,
      w.qbo_journal_entry_id ?? "",
      wooClearingAccount,
      (((w.amount_cents ?? 0) as number) / 100).toFixed(2),
    ]);
  }

  const lines = [
    ["source", "DocNumber", "TxnDate", "qbo_id", "account_id", "amount"].map(csvCell).join(","),
    ...rows.map((r) => r.map(csvCell).join(",")),
  ];
  const outPath = join(outDir, "qbo-burn-in.csv");
  writeFileSync(outPath, `${lines.join("\n")}\n`, "utf8");
  return { path: outPath, rowCount: rows.length };
}

async function main(): Promise<void> {
  installFetchGuard();
  registerConfiguredHosts();
  await selfTestFetchGuard();

  const args = parseCliArgs(process.argv.slice(2));
  const dbUrl = process.env.POSTGRES_URL?.trim() ?? "";
  if (!dbUrl) {
    throw new Error("POSTGRES_URL is not configured.");
  }

  const outDir = join(
    process.cwd(),
    "_local_ops",
    "qa",
    "reconciliation",
    phoenixDateString(),
  );
  if (args.json || args.exportBurnIn) {
    mkdirSync(outDir, { recursive: true });
  }

  const results: CheckResult[] = [];
  const record = (r: CheckResult): void => {
    results.push(r);
    writeLine(`[${r.status}] ${r.id} ${r.label}: ${r.detail}`);
  };

  const sql = postgres(dbUrl, {
    max: 1,
    prepare: false,
    idle_timeout: 5,
    connect_timeout: 8,
  });

  try {
    if (args.exportBurnIn) {
      const exported = await sql.begin("read only", (tx) =>
        exportBurnInCsv(tx, args.fromDate, args.toDate, outDir),
      );
      writeLine(`Exported burn-in CSV (${exported.rowCount} rows) to ${exported.path}`);
      return;
    }

    const dbState = await sql.begin("read only", (tx) =>
      runAccountingChecks(tx, args.expectLive, record),
    );
    await runHttpProbes(dbState.qboToken, dbState.wooCreds, dbState.sampleStorageUrl, record);

    if (args.json) {
      const jsonPath = join(outDir, "preflight.json");
      writeFileSync(
        jsonPath,
        JSON.stringify(
          {
            generatedAt: new Date().toISOString(),
            expectLive: args.expectLive,
            results,
          },
          null,
          2,
        ) + "\n",
        "utf8",
      );
      writeLine(`Wrote preflight JSON to ${jsonPath}`);
    }

    const failCount = results.filter((r) => r.status === "FAIL").length;
    const warnCount = results.filter((r) => r.status === "WARN").length;
    const passCount = results.filter((r) => r.status === "PASS").length;
    writeLine(`\nSummary: ${passCount} PASS, ${warnCount} WARN, ${failCount} FAIL`);
    const shouldFail = failCount > 0 || (!args.allowWarn && warnCount > 0);
    process.exit(shouldFail ? 1 : 0);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

const isCliEntrypoint =
  !process.env.VITEST &&
  Boolean(process.argv[1]) &&
  pathToFileURL(resolve(process.argv[1]!)).href.toLowerCase() === import.meta.url.toLowerCase();

if (isCliEntrypoint) {
  main().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`preflight error: ${msg}\n`);
    process.exit(err instanceof ReadOnlyGuardError ? 2 : 1);
  });
}
