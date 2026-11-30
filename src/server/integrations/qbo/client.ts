import { eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { qbo_auth_tokens } from "@/server/db/schema";
import { canPostToQbo } from "@/server/pipeline/ledger-mode";
import { QBO_REQUEST_ID_MAX_LENGTH } from "@/server/sre/idempotency";
import { getSanitizedQboConfig, stripEnvQuotes } from "@/server/integrations/qbo/oauth";
import {
  QboApiError,
  createDefaultQboFetchDeps,
  qboFetchWithRefresh,
} from "./token-refresh";

export type QboEnvironment = "sandbox" | "production";

export class QboConfigError extends Error {
  readonly code = "QBO_CONFIG_ERROR";
  constructor(message: string) {
    super(message);
    this.name = "QboConfigError";
  }
}

/**
 * Returns the active QBO environment strictly from QBO_ENVIRONMENT,
 * completely decoupled from NODE_ENV. Strips whitespace/quotes/CRLF.
 */
export function getQboEnvironment(): QboEnvironment {
  return getSanitizedQboConfig(process.env).environment;
}

/**
 * Maps QBO_ENVIRONMENT to the correct Intuit API base URL.
 * Never checks NODE_ENV.
 */
export function getQboBaseUrl(): string {
  const apiUrl = stripEnvQuotes(process.env.QBO_API_URL);
  if (apiUrl) {
    return apiUrl.replace(/\/$/, "");
  }
  return getQboEnvironment() === "production"
    ? "https://quickbooks.api.intuit.com"
    : "https://sandbox-quickbooks.api.intuit.com";
}

/**
 * Maps the QBO environment to the corresponding row ID in qbo_auth_tokens.
 * production -> true
 * sandbox -> false
 */
export function getQboTokenId(env: QboEnvironment = getQboEnvironment()): boolean {
  return env === "production";
}

/**
 * Executes a fetch against the Intuit QuickBooks Online API.
 * Token refresh is serialized per environment with a Postgres advisory lock and is
 * double-checked, see ./token-refresh.ts (Phase 9 Task 4).
 */
async function qboFetch(endpoint: string, options: RequestInit = {}) {
  const qboEnv = getQboEnvironment();
  return qboFetchWithRefresh(
    endpoint,
    options,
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

export async function pushToQBO(
  salesReceiptPayload: Record<string, unknown>,
  options?: { requestId?: string },
) {
  // Defense in depth (§I.3): requires both master QBO_LEDGER_MODE and CLOVER_LEDGER_MODE to be live.
  if (!canPostToQbo("clover")) {
    throw new Error(
      "Clover/QBO ledger mode is log: refusing to POST to QuickBooks (fail-closed ledger containment).",
    );
  }

  const clearingAccountId = stripEnvQuotes(process.env.QBO_GATEWAY_CLEARING_ACCOUNT_ID);
  if (!/^\d+$/.test(clearingAccountId)) {
    throw new QboConfigError(
      "QBO_GATEWAY_CLEARING_ACCOUNT_ID must be configured to a numeric QuickBooks Account Id.",
    );
  }

  salesReceiptPayload.DepositToAccountRef = {
    value: clearingAccountId,
  };

  const realmId = await getActiveRealmId();
  const rid = options?.requestId?.trim();
  const params = new URLSearchParams({ minorversion: "75" });
  if (rid) params.set("requestid", rid);
  const endpoint = `/v3/company/${encodeURIComponent(realmId)}/salesreceipt?${params.toString()}`;

  return await qboFetch(endpoint, {
    method: "POST",
    body: JSON.stringify(salesReceiptPayload),
  });
}

export type QboAccountSummary = {
  id: string;
  name: string;
  fullyQualifiedName: string | null;
  accountType: string | null;
  accountSubType: string | null;
  active: boolean;
};

let cachedDepositAccounts: {
  at: number;
  clearingAccountId: string | null;
  customerDepositsAccountId: string | null;
  clearingAccountName: string | null;
  customerDepositsAccountName: string | null;
} | null = null;

const ACCOUNT_CACHE_TTL_MS = 10 * 60 * 1000;

export function clearQboAccountCache(): void {
  cachedDepositAccounts = null;
}

export async function fetchQboCompanyInfo(): Promise<{
  realmId: string;
  companyName: string;
  legalName: string | null;
}> {
  const realmId = await getActiveRealmId();
  const res = (await qboFetch(
    `/v3/company/${encodeURIComponent(realmId)}/companyinfo/${encodeURIComponent(realmId)}?minorversion=75`,
    { method: "GET" },
  )) as {
    CompanyInfo?: {
      CompanyName?: string;
      LegalName?: string;
    };
  };
  return {
    realmId,
    companyName: res?.CompanyInfo?.CompanyName?.trim() || "QuickBooks Company",
    legalName: res?.CompanyInfo?.LegalName?.trim() || null,
  };
}

export async function fetchQboChartOfAccounts(): Promise<QboAccountSummary[]> {
  const realmId = await getActiveRealmId();
  const query =
    "SELECT Id, Name, FullyQualifiedName, AccountType, AccountSubType, Active FROM Account WHERE Active = true MAXRESULTS 500";
  const res = (await qboFetch(
    `/v3/company/${encodeURIComponent(realmId)}/query?query=${encodeURIComponent(query)}&minorversion=75`,
    { method: "GET" },
  )) as {
    QueryResponse?: {
      Account?: Array<{
        Id?: string;
        Name?: string;
        FullyQualifiedName?: string;
        AccountType?: string;
        AccountSubType?: string;
        Active?: boolean;
      }>;
    };
  };
  const rows = Array.isArray(res?.QueryResponse?.Account)
    ? res.QueryResponse.Account
    : [];
  return rows
    .filter((a) => typeof a?.Id === "string" && /^\d+$/.test(a.Id.trim()))
    .map((a) => ({
      id: a.Id!.trim(),
      name: typeof a.Name === "string" ? a.Name.trim() : "",
      fullyQualifiedName:
        typeof a.FullyQualifiedName === "string" ? a.FullyQualifiedName.trim() : null,
      accountType: typeof a.AccountType === "string" ? a.AccountType.trim() : null,
      accountSubType:
        typeof a.AccountSubType === "string" ? a.AccountSubType.trim() : null,
      active: a.Active !== false,
    }));
}

export type QboClassSummary = {
  id: string;
  name: string;
  fullyQualifiedName: string | null;
  active: boolean;
};

/** Read-only Class query (for Factory Delivery P&L tagging). */
export async function fetchQboClasses(): Promise<QboClassSummary[]> {
  const realmId = await getActiveRealmId();
  const query =
    "SELECT Id, Name, FullyQualifiedName, Active FROM Class WHERE Active = true MAXRESULTS 200";
  const res = (await qboFetch(
    `/v3/company/${encodeURIComponent(realmId)}/query?query=${encodeURIComponent(query)}&minorversion=75`,
    { method: "GET" },
  )) as {
    QueryResponse?: {
      Class?: Array<{
        Id?: string;
        Name?: string;
        FullyQualifiedName?: string;
        Active?: boolean;
      }>;
    };
  };
  const rows = Array.isArray(res?.QueryResponse?.Class) ? res.QueryResponse.Class : [];
  return rows
    .filter((c) => typeof c?.Id === "string" && /^\d+$/.test(c.Id.trim()))
    .map((c) => ({
      id: c.Id!.trim(),
      name: typeof c.Name === "string" ? c.Name.trim() : "",
      fullyQualifiedName:
        typeof c.FullyQualifiedName === "string" ? c.FullyQualifiedName.trim() : null,
      active: c.Active !== false,
    }));
}

/**
 * Create a QBO Account. Idempotent callers must match-or-create; this only POSTs.
 * Read/create is allowed even when ledger mode is log (CoA seed does not post capital events).
 */
export async function createQboAccount(input: {
  name: string;
  accountType: string;
  accountSubType: string;
}): Promise<QboAccountSummary> {
  const name = input.name.trim();
  if (!name) throw new QboConfigError("Account Name is required.");
  const realmId = await getActiveRealmId();
  const res = (await qboFetch(
    `/v3/company/${encodeURIComponent(realmId)}/account?minorversion=75`,
    {
      method: "POST",
      body: JSON.stringify({
        Name: name.slice(0, 100),
        AccountType: input.accountType,
        AccountSubType: input.accountSubType,
      }),
    },
  )) as {
    Account?: {
      Id?: string;
      Name?: string;
      FullyQualifiedName?: string;
      AccountType?: string;
      AccountSubType?: string;
      Active?: boolean;
    };
  };
  const id = res?.Account?.Id?.trim() ?? "";
  if (!/^\d+$/.test(id)) {
    throw new Error(`QBO Account create returned no numeric Id for "${name}".`);
  }
  return {
    id,
    name: res.Account?.Name?.trim() || name,
    fullyQualifiedName: res.Account?.FullyQualifiedName?.trim() || null,
    accountType: res.Account?.AccountType?.trim() || input.accountType,
    accountSubType: res.Account?.AccountSubType?.trim() || input.accountSubType,
    active: res.Account?.Active !== false,
  };
}

/** Create a Class when tracking is enabled and the named class is missing. */
export async function createQboClass(name: string): Promise<QboClassSummary> {
  const clean = name.trim();
  if (!clean) throw new QboConfigError("Class Name is required.");
  const realmId = await getActiveRealmId();
  const res = (await qboFetch(
    `/v3/company/${encodeURIComponent(realmId)}/class?minorversion=75`,
    {
      method: "POST",
      body: JSON.stringify({ Name: clean.slice(0, 100) }),
    },
  )) as {
    Class?: {
      Id?: string;
      Name?: string;
      FullyQualifiedName?: string;
      Active?: boolean;
    };
  };
  const id = res?.Class?.Id?.trim() ?? "";
  if (!/^\d+$/.test(id)) {
    throw new Error(`QBO Class create returned no numeric Id for "${clean}".`);
  }
  return {
    id,
    name: res.Class?.Name?.trim() || clean,
    fullyQualifiedName: res.Class?.FullyQualifiedName?.trim() || null,
    active: res.Class?.Active !== false,
  };
}

export function pickDepositAccountsFromChart(
  accounts: readonly QboAccountSummary[],
  env: Record<string, string | undefined> = process.env,
): {
  clearingAccountId: string | null;
  clearingAccountName: string | null;
  customerDepositsAccountId: string | null;
  customerDepositsAccountName: string | null;
} {
  const envClearing = stripEnvQuotes(env.QBO_GATEWAY_CLEARING_ACCOUNT_ID);
  const envDeposits = stripEnvQuotes(env.QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID);

  let clearingAccountId: string | null = /^\d+$/.test(envClearing) ? envClearing : null;
  let clearingAccountName: string | null = clearingAccountId ? "env:QBO_GATEWAY_CLEARING_ACCOUNT_ID" : null;

  if (!clearingAccountId) {
    const undeposited =
      accounts.find(
        (a) =>
          (a.accountSubType ?? "").toLowerCase() === "undepositedfunds" ||
          /^(undeposited funds|payments to deposit)$/i.test(a.name),
      ) ??
      accounts.find((a) =>
        /\b(undeposited|payments to deposit|gateway clearing|merchant clearing|stripe clearing|clover clearing)\b/i.test(
          `${a.name} ${a.fullyQualifiedName ?? ""}`,
        ),
      );
    if (undeposited) {
      clearingAccountId = undeposited.id;
      clearingAccountName = undeposited.name;
    }
  }

  let customerDepositsAccountId: string | null = /^\d+$/.test(envDeposits)
    ? envDeposits
    : null;
  let customerDepositsAccountName: string | null = customerDepositsAccountId
    ? "env:QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID"
    : null;

  if (!customerDepositsAccountId) {
    const liabilityCandidates = accounts.filter((a) =>
      /liability/i.test(a.accountType ?? ""),
    );
    const depositAcc =
      liabilityCandidates.find((a) =>
        /\b(customer deposits?|unearned revenue|deferred revenue|customer prepayments?|retainers?)\b/i.test(
          `${a.name} ${a.fullyQualifiedName ?? ""}`,
        ),
      ) ??
      accounts.find((a) =>
        /\b(customer deposits?|unearned revenue|deferred revenue)\b/i.test(
          `${a.name} ${a.fullyQualifiedName ?? ""}`,
        ),
      ) ??
      liabilityCandidates.find((a) =>
        /othercurrentliabilities|trustaccounts/i.test(a.accountSubType ?? ""),
      );
    if (depositAcc && depositAcc.id !== clearingAccountId) {
      customerDepositsAccountId = depositAcc.id;
      customerDepositsAccountName = depositAcc.name;
    }
  }

  return {
    clearingAccountId,
    clearingAccountName,
    customerDepositsAccountId,
    customerDepositsAccountName,
  };
}

export async function resolveQboDepositAccounts(
  env: Record<string, string | undefined> = process.env,
): Promise<{
  clearingAccountId: string | null;
  clearingAccountName: string | null;
  customerDepositsAccountId: string | null;
  customerDepositsAccountName: string | null;
}> {
  const envClearing = stripEnvQuotes(env.QBO_GATEWAY_CLEARING_ACCOUNT_ID);
  const envDeposits = stripEnvQuotes(env.QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID);
  if (/^\d+$/.test(envClearing) && /^\d+$/.test(envDeposits) && envClearing !== envDeposits) {
    return {
      clearingAccountId: envClearing,
      clearingAccountName: "env:QBO_GATEWAY_CLEARING_ACCOUNT_ID",
      customerDepositsAccountId: envDeposits,
      customerDepositsAccountName: "env:QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID",
    };
  }

  const now = Date.now();
  if (
    cachedDepositAccounts &&
    now - cachedDepositAccounts.at < ACCOUNT_CACHE_TTL_MS &&
    !env.QBO_GATEWAY_CLEARING_ACCOUNT_ID &&
    !env.QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID
  ) {
    return cachedDepositAccounts;
  }

  const chart = await fetchQboChartOfAccounts();
  const picked = pickDepositAccountsFromChart(chart, env);
  cachedDepositAccounts = {
    at: now,
    ...picked,
  };
  return picked;
}

export async function findOrCreateQboCustomer(input: {
  email: string;
  displayName?: string | null;
  givenName?: string | null;
  familyName?: string | null;
}): Promise<{ id: string; displayName: string }> {
  const cleanEmail = input.email.trim().toLowerCase();
  if (!cleanEmail) {
    throw new QboConfigError("Customer email is required for QBO customer resolution.");
  }
  const realmId = await getActiveRealmId();
  const escapedEmail = cleanEmail.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const byEmailQuery = `SELECT Id, DisplayName, PrimaryEmailAddr FROM Customer WHERE PrimaryEmailAddr = '${escapedEmail}' MAXRESULTS 5`;
  const byEmailRes = (await qboFetch(
    `/v3/company/${encodeURIComponent(realmId)}/query?query=${encodeURIComponent(byEmailQuery)}&minorversion=75`,
    { method: "GET" },
  )) as {
    QueryResponse?: { Customer?: Array<{ Id?: string; DisplayName?: string }> };
  };
  const existingEmail = byEmailRes?.QueryResponse?.Customer?.[0];
  if (existingEmail?.Id && /^\d+$/.test(existingEmail.Id.trim())) {
    return {
      id: existingEmail.Id.trim(),
      displayName: existingEmail.DisplayName?.trim() || cleanEmail,
    };
  }

  const baseDisplay =
    (input.displayName ?? "").trim() ||
    [input.givenName, input.familyName].filter(Boolean).join(" ").trim() ||
    cleanEmail;
  const safeDisplay = baseDisplay.replace(/[:\r\n\t]+/g, " ").trim().slice(0, 95) || cleanEmail;
  const escapedDisplay = safeDisplay.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const byNameQuery = `SELECT Id, DisplayName FROM Customer WHERE DisplayName = '${escapedDisplay}' MAXRESULTS 5`;
  const byNameRes = (await qboFetch(
    `/v3/company/${encodeURIComponent(realmId)}/query?query=${encodeURIComponent(byNameQuery)}&minorversion=75`,
    { method: "GET" },
  )) as {
    QueryResponse?: { Customer?: Array<{ Id?: string; DisplayName?: string }> };
  };
  const existingByName = byNameRes?.QueryResponse?.Customer?.[0];
  if (existingByName?.Id && /^\d+$/.test(existingByName.Id.trim())) {
    return {
      id: existingByName.Id.trim(),
      displayName: existingByName.DisplayName?.trim() || safeDisplay,
    };
  }

  const created = (await qboFetch(
    `/v3/company/${encodeURIComponent(realmId)}/customer?minorversion=75`,
    {
      method: "POST",
      body: JSON.stringify({
        DisplayName: safeDisplay,
        ...(input.givenName?.trim() ? { GivenName: input.givenName.trim().slice(0, 100) } : {}),
        ...(input.familyName?.trim() ? { FamilyName: input.familyName.trim().slice(0, 100) } : {}),
        PrimaryEmailAddr: { Address: cleanEmail },
      }),
    },
  )) as { Customer?: { Id?: string; DisplayName?: string } };

  const createdId = created?.Customer?.Id?.trim() ?? "";
  if (!/^\d+$/.test(createdId)) {
    throw new Error("QBO Customer create returned no numeric Id.");
  }
  return {
    id: createdId,
    displayName: created?.Customer?.DisplayName?.trim() || safeDisplay,
  };
}

export async function findQboJournalEntryByDocNumber(
  docNumber: string,
): Promise<{ id: string; docNumber: string | null } | null> {
  const clean = docNumber.trim();
  if (!clean) return null;
  const realmId = await getActiveRealmId();
  const escaped = clean.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const query = `SELECT Id, DocNumber FROM JournalEntry WHERE DocNumber = '${escaped}' MAXRESULTS 5`;
  const res = (await qboFetch(
    `/v3/company/${encodeURIComponent(realmId)}/query?query=${encodeURIComponent(query)}&minorversion=75`,
    { method: "GET" },
  )) as {
    QueryResponse?: {
      JournalEntry?: Array<{ Id?: string; DocNumber?: string }>;
    };
  };
  const first = res?.QueryResponse?.JournalEntry?.find(
    (j) => typeof j?.Id === "string" && /^\d+$/.test(j.Id.trim()),
  );
  if (!first?.Id) return null;
  return {
    id: first.Id.trim(),
    docNumber: typeof first.DocNumber === "string" ? first.DocNumber : null,
  };
}

export async function postQboCustomerDepositJournalEntry(
  payload: Record<string, unknown>,
  options: { requestId: string },
): Promise<{ journalEntryId: string; docNumber: string | null }> {
  if (!canPostToQbo("woo") && !canPostToQbo("clover")) {
    throw new Error(
      "QBO/Woo ledger mode is log: refusing to POST JournalEntry to QuickBooks (fail-closed ledger containment).",
    );
  }
  const realmId = await getActiveRealmId();
  const rid = options.requestId.trim();
  const params = new URLSearchParams({ minorversion: "75" });
  if (rid) params.set("requestid", rid);
  const res = (await qboFetch(
    `/v3/company/${encodeURIComponent(realmId)}/journalentry?${params.toString()}`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  )) as { JournalEntry?: { Id?: string; DocNumber?: string } };
  const id = res?.JournalEntry?.Id?.trim() ?? "";
  if (!/^\d+$/.test(id)) {
    throw new Error("QBO JournalEntry create returned no numeric Id.");
  }
  return {
    journalEntryId: id,
    docNumber: typeof res?.JournalEntry?.DocNumber === "string" ? res.JournalEntry.DocNumber : null,
  };
}

export interface KatanaPoBillLineInput {
  sku: string;
  description: string;
  billedQtyDelta: number;
  pricePerUnitCents: number;
  amountCents: number;
}

export interface CreateQboVendorBillInput {
  katanaPoId: number;
  orderNo: string;
  qboVendorId: string;
  requestId: string;
  docNumber: string;
  txnDate: string;
  lines: readonly KatanaPoBillLineInput[];
}

export type QboVendorRecord = {
  id: string;
  displayName: string | null;
  active: boolean;
  currency: string | null;
};

export type QboBillSummary = {
  id: string;
  docNumber: string | null;
  vendorId: string | null;
  totalCents: number;
};

export type QboVendorCreditSummary = {
  id: string;
  vendorId: string | null;
  totalCents: number;
};

/**
 * Validates a Katana-supplied QBO Vendor Id via `GET /vendor/{id}` (§VII S-2.5).
 * Never searches by name and never creates vendors.
 */
export async function fetchQboVendorById(
  qboVendorId: string,
): Promise<QboVendorRecord | null> {
  const id = qboVendorId.trim();
  if (!/^[1-9]\d{0,11}$/.test(id)) {
    throw new QboConfigError(`Invalid QBO Vendor Id format: "${qboVendorId}"`);
  }
  const realmId = await getActiveRealmId();
  try {
    const res = (await qboFetch(
      `/v3/company/${realmId}/vendor/${encodeURIComponent(id)}?minorversion=75`,
      { method: "GET" },
    )) as {
      Vendor?: {
        Id?: string;
        DisplayName?: string;
        Active?: boolean;
        CurrencyRef?: { value?: string };
      };
    };
    const vendor = res?.Vendor;
    if (!vendor?.Id) return null;
    return {
      id: String(vendor.Id),
      displayName: typeof vendor.DisplayName === "string" ? vendor.DisplayName : null,
      active: vendor.Active !== false,
      currency:
        typeof vendor.CurrencyRef?.value === "string" ? vendor.CurrencyRef.value : null,
    };
  } catch (error) {
    if (
      error instanceof QboApiError &&
      (error.status === 404 ||
        (error.status === 400 && /(?:\b610\b|Object Not Found)/i.test(error.message)))
    ) {
      return null;
    }
    throw error;
  }
}

/**
 * Queries QBO for an existing Bill matching `DocNumber` before POSTing (§VI R-7.2).
 */
export async function findQboBillsByDocNumber(docNumber: string): Promise<QboBillSummary[]> {
  const clean = docNumber.trim();
  if (!clean) return [];
  const realmId = await getActiveRealmId();
  const escaped = clean.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const query = `SELECT Id, DocNumber, TotalAmt, VendorRef FROM Bill WHERE DocNumber = '${escaped}' MAXRESULTS 5`;
  const res = (await qboFetch(
    `/v3/company/${realmId}/query?query=${encodeURIComponent(query)}&minorversion=75`,
    { method: "GET" },
  )) as {
    QueryResponse?: {
      Bill?: Array<{
        Id?: string;
        DocNumber?: string;
        TotalAmt?: number | string;
        VendorRef?: { value?: string };
      }>;
    };
  };

  const rows = Array.isArray(res?.QueryResponse?.Bill) ? res.QueryResponse.Bill : [];
  return rows
    .filter((b) => typeof b.Id === "string" && b.Id.trim().length > 0)
    .map((b) => ({
      id: String(b.Id),
      docNumber: typeof b.DocNumber === "string" ? b.DocNumber : null,
      vendorId: typeof b.VendorRef?.value === "string" ? b.VendorRef.value : null,
      totalCents: Math.round(Number(b.TotalAmt ?? 0) * 100),
    }));
}

export async function fetchQboBillById(billId: string): Promise<QboBillSummary | null> {
  const id = billId.trim();
  if (!id) return null;
  const realmId = await getActiveRealmId();
  try {
    const res = (await qboFetch(
      `/v3/company/${realmId}/bill/${encodeURIComponent(id)}?minorversion=75`,
      { method: "GET" },
    )) as {
      Bill?: {
        Id?: string;
        DocNumber?: string;
        TotalAmt?: number | string;
        VendorRef?: { value?: string };
      };
    };
    const bill = res?.Bill;
    if (!bill?.Id) return null;
    return {
      id: String(bill.Id),
      docNumber: typeof bill.DocNumber === "string" ? bill.DocNumber : null,
      vendorId: typeof bill.VendorRef?.value === "string" ? bill.VendorRef.value : null,
      totalCents: Math.round(Number(bill.TotalAmt ?? 0) * 100),
    };
  } catch (error) {
    if (
      error instanceof QboApiError &&
      (error.status === 404 ||
        (error.status === 400 && /(?:\b610\b|Object Not Found)/i.test(error.message)))
    ) {
      return null;
    }
    throw error;
  }
}

export async function fetchQboVendorCreditById(
  creditId: string,
): Promise<QboVendorCreditSummary | null> {
  const id = creditId.trim();
  if (!id) return null;
  const realmId = await getActiveRealmId();
  try {
    const res = (await qboFetch(
      `/v3/company/${realmId}/vendorcredit/${encodeURIComponent(id)}?minorversion=75`,
      { method: "GET" },
    )) as {
      VendorCredit?: {
        Id?: string;
        TotalAmt?: number | string;
        VendorRef?: { value?: string };
      };
    };
    const credit = res?.VendorCredit;
    if (!credit?.Id) return null;
    return {
      id: String(credit.Id),
      vendorId: typeof credit.VendorRef?.value === "string" ? credit.VendorRef.value : null,
      totalCents: Math.round(Number(credit.TotalAmt ?? 0) * 100),
    };
  } catch (error) {
    if (
      error instanceof QboApiError &&
      (error.status === 404 ||
        (error.status === 400 && /(?:\b610\b|Object Not Found)/i.test(error.message)))
    ) {
      return null;
    }
    throw error;
  }
}

/**
 * Creates an Accounts Payable (A/P) Vendor Bill in QBO for a Katana PO receipt delta (§15.2a, §VI R-6, §VII S-2).
 */
export async function createQboVendorBillFromKatanaPo(
  input: CreateQboVendorBillInput,
): Promise<{ billId: string; vendorId: string; totalDollars: string }> {
  if (!canPostToQbo("qbo")) {
    throw new Error(
      "QBO_LEDGER_MODE=log: refusing to POST Bill to QuickBooks (fail-closed ledger containment).",
    );
  }

  const accountId = process.env.QBO_RAW_MATERIALS_ASSET_ACCOUNT_ID?.trim() ?? "";
  if (!/^\d+$/.test(accountId)) {
    throw new QboConfigError(
      "QBO_RAW_MATERIALS_ASSET_ACCOUNT_ID must be configured to a numeric QuickBooks Account Id.",
    );
  }

  const vendorId = input.qboVendorId.trim();
  if (!/^[1-9]\d{0,11}$/.test(vendorId)) {
    throw new QboConfigError("qboVendorId must be a positive numeric QuickBooks Vendor Id.");
  }

  const requestId = input.requestId.trim();
  if (!requestId || requestId.length > QBO_REQUEST_ID_MAX_LENGTH) {
    throw new QboConfigError(
      `requestId must be 1..${QBO_REQUEST_ID_MAX_LENGTH} characters.`,
    );
  }

  const docNumber = input.docNumber.trim();
  if (!docNumber || docNumber.length > 21) {
    throw new QboConfigError("docNumber must be 1..21 characters.");
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.txnDate)) {
    throw new QboConfigError("txnDate must be a YYYY-MM-DD calendar date.");
  }

  const realmId = await getActiveRealmId();

  const qboLines = input.lines.map((line, idx) => ({
    Id: String(idx + 1),
    Amount: Number((line.amountCents / 100).toFixed(2)),
    Description: `${line.sku ? `[${line.sku}] ` : ""}${line.description} (Qty: ${line.billedQtyDelta} @ $${(line.pricePerUnitCents / 100).toFixed(2)})`,
    DetailType: "AccountBasedExpenseLineDetail",
    AccountBasedExpenseLineDetail: {
      AccountRef: { value: accountId },
      BillableStatus: "NotBillable",
    },
  }));

  const totalCents = input.lines.reduce((acc, l) => acc + l.amountCents, 0);

  const billPayload = {
    VendorRef: { value: vendorId },
    DocNumber: docNumber,
    TxnDate: input.txnDate,
    PrivateNote: `Automated from Katana MRP PO ${input.orderNo} (Katana ID #${input.katanaPoId})`,
    Line: qboLines,
  };

  const response = (await qboFetch(
    `/v3/company/${realmId}/bill?requestid=${encodeURIComponent(requestId)}&minorversion=75`,
    {
      method: "POST",
      body: JSON.stringify(billPayload),
    },
  )) as { Bill?: { Id?: string } };

  const createdBillId = response?.Bill?.Id?.trim();
  if (!createdBillId) {
    throw new Error("QBO Bill create returned no Id");
  }

  return {
    billId: createdBillId,
    vendorId,
    totalDollars: (totalCents / 100).toFixed(2),
  };
}
