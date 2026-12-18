import { eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { qbo_auth_tokens } from "@/server/db/schema";
import { canPostToQbo } from "@/server/pipeline/ledger-mode";
import { QBO_REQUEST_ID_MAX_LENGTH } from "@/server/sre/idempotency";
import {
  getSanitizedQboConfig,
  stripEnvQuotes,
} from "@/server/integrations/qbo/oauth";
import {
  buildQboCustomerIdentityHints,
  classifyQboCustomerFault,
  classifyQboDocNumberFault,
  decideQboDisplayNameMatch,
  escapeQboSqlLiteral,
  pickActiveQboEmailMatch,
  qboDisambiguatedDisplayNames,
  qboStableShortKey,
  sanitizeQboDisplayName,
  type QboCustomerRow,
} from "@/server/ledger/customer-deposit";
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
export function getQboTokenId(
  env: QboEnvironment = getQboEnvironment(),
): boolean {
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
    throw new Error(
      `Missing QBO Realm ID for environment "${qboEnv}" in database`,
    );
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

  const clearingAccountId = stripEnvQuotes(
    process.env.QBO_GATEWAY_CLEARING_ACCOUNT_ID,
  );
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

/** No-op retained for call-site compatibility after Phase 0 env-only deposit resolution. */
export function clearQboAccountCache(): void {
  // Deposit accounts are no longer cached from Chart of Accounts discovery.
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
        typeof a.FullyQualifiedName === "string"
          ? a.FullyQualifiedName.trim()
          : null,
      accountType:
        typeof a.AccountType === "string" ? a.AccountType.trim() : null,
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
  const rows = Array.isArray(res?.QueryResponse?.Class)
    ? res.QueryResponse.Class
    : [];
  return rows
    .filter((c) => typeof c?.Id === "string" && /^\d+$/.test(c.Id.trim()))
    .map((c) => ({
      id: c.Id!.trim(),
      name: typeof c.Name === "string" ? c.Name.trim() : "",
      fullyQualifiedName:
        typeof c.FullyQualifiedName === "string"
          ? c.FullyQualifiedName.trim()
          : null,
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

/**
 * Phase 0 ringfence: deposit/clearing accounts are env-only and fail closed.
 * Chart-of-accounts name matching (Undeposited Funds / Customer Deposits) is
 * intentionally removed so ledger workers cannot invent GL accounts.
 * `accounts` is retained for call-site compatibility and ignored.
 */
export function pickDepositAccountsFromChart(
  accounts: readonly QboAccountSummary[],
  env: Record<string, string | undefined> = process.env,
): {
  clearingAccountId: string | null;
  clearingAccountName: string | null;
  customerDepositsAccountId: string | null;
  customerDepositsAccountName: string | null;
} {
  void accounts;
  const envClearing = stripEnvQuotes(env.QBO_GATEWAY_CLEARING_ACCOUNT_ID);
  const envDeposits = stripEnvQuotes(env.QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID);

  const clearingAccountId = /^\d+$/.test(envClearing) ? envClearing : null;
  const customerDepositsAccountId = /^\d+$/.test(envDeposits)
    ? envDeposits
    : null;

  return {
    clearingAccountId,
    clearingAccountName: clearingAccountId
      ? "env:QBO_GATEWAY_CLEARING_ACCOUNT_ID"
      : null,
    customerDepositsAccountId,
    customerDepositsAccountName: customerDepositsAccountId
      ? "env:QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID"
      : null,
  };
}

/**
 * Resolves clearing + Customer Deposits account ids from env only (fail closed).
 * Never auto-discovers Undeposited Funds (or any other account) by name from QBO.
 */
export async function resolveQboDepositAccounts(
  env: Record<string, string | undefined> = process.env,
): Promise<{
  clearingAccountId: string | null;
  clearingAccountName: string | null;
  customerDepositsAccountId: string | null;
  customerDepositsAccountName: string | null;
}> {
  return pickDepositAccountsFromChart([], env);
}

export type FindOrCreateQboCustomerInput = {
  email: string;
  displayName?: string | null;
  givenName?: string | null;
  familyName?: string | null;
  phone?: string | null;
  billingAddress?: {
    line1?: string | null;
    line2?: string | null;
    city?: string | null;
    state?: string | null;
    postalCode?: string | null;
    country?: string | null;
  } | null;
  zip5?: string | null;
  streetNumber?: string | null;
  /** Woo order id or Clover id; feeds the Error 6240 disambiguator. */
  sourceId?: string | number | null;
};

export type QboCustomerResolution = {
  id: string;
  displayName: string;
  matchedBy?: "email" | "display_name" | "created";
  disambiguated?: boolean;
};

export type QboCustomerDeps = {
  query: (soql: string) => Promise<QboCustomerRow[]>;
  create: (
    body: Record<string, unknown>,
  ) => Promise<{ Id?: string; DisplayName?: string } | null | undefined>;
};

/**
 * QBO query language rejects nested address objects in SELECT (QueryValidationError:
 * "Property BillAddr not found for Entity"). Identity matching still works from
 * Id / DisplayName / PrimaryPhone / PrimaryEmailAddr; ZIP+street disambiguation
 * degrades closed when BillAddr is absent on the query row.
 */
const QBO_CUSTOMER_SELECT =
  "SELECT Id, Active, DisplayName, PrimaryPhone, PrimaryEmailAddr FROM Customer";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function buildQboCustomerCreateBody(
  displayName: string,
  email: string,
  input: FindOrCreateQboCustomerInput,
  phone10: string | null,
): Record<string, unknown> {
  const addr = input.billingAddress;
  const billAddr = addr
    ? Object.fromEntries(
        Object.entries({
          Line1: addr.line1?.trim(),
          Line2: addr.line2?.trim(),
          City: addr.city?.trim(),
          CountrySubDivisionCode: addr.state?.trim(),
          PostalCode: addr.postalCode?.trim(),
          Country: addr.country?.trim(),
        }).filter(([, value]) => Boolean(value)),
      )
    : {};
  return {
    DisplayName: displayName,
    ...(input.givenName?.trim()
      ? { GivenName: input.givenName.trim().slice(0, 100) }
      : {}),
    ...(input.familyName?.trim()
      ? { FamilyName: input.familyName.trim().slice(0, 100) }
      : {}),
    PrimaryEmailAddr: { Address: email },
    ...(phone10 ? { PrimaryPhone: { FreeFormNumber: phone10 } } : {}),
    ...(Object.keys(billAddr).length > 0 ? { BillAddr: billAddr } : {}),
  };
}

/**
 * Look-Ahead 4.1 resolution order (QBO I/O injected):
 *  1. ACTIVE customer by email (never an inactive one: Error 610).
 *  2. `Active IN (true, false)` DisplayName match, reused only when active AND phone or
 *     ZIP + street number agree.
 *  3. Create. A 6240 / 610 / 4000 fault moves to the next disambiguated DisplayName, so a
 *     name collision (inactive customer, Vendor, Employee, namesake) never halts the deposit.
 */
export async function resolveQboCustomer(
  input: FindOrCreateQboCustomerInput,
  deps: QboCustomerDeps,
): Promise<QboCustomerResolution> {
  const cleanEmail = input.email.trim().toLowerCase();
  if (!cleanEmail) {
    throw new QboConfigError(
      "Customer email is required for QBO customer resolution.",
    );
  }
  const hints = buildQboCustomerIdentityHints(input);

  // A 4000 parse fault on a lookup is inconclusive, not fatal: the POST arbitrates.
  const lookup = async (soql: string): Promise<QboCustomerRow[] | null> => {
    try {
      return await deps.query(soql);
    } catch (error) {
      if (classifyQboCustomerFault(errorMessage(error)) === "query_parse")
        return null;
      throw error;
    }
  };

  const byEmail = await lookup(
    `${QBO_CUSTOMER_SELECT} WHERE Active IN (true, false) AND PrimaryEmailAddr = '${escapeQboSqlLiteral(cleanEmail)}' MAXRESULTS 10`,
  );
  const emailHit = pickActiveQboEmailMatch(byEmail);
  if (emailHit) {
    return {
      id: emailHit.Id.trim(),
      displayName: emailHit.DisplayName?.trim() || cleanEmail,
      matchedBy: "email",
      disambiguated: false,
    };
  }

  const cleanName =
    sanitizeQboDisplayName(input.displayName) ||
    sanitizeQboDisplayName(
      [input.givenName, input.familyName].filter(Boolean).join(" "),
    ) ||
    sanitizeQboDisplayName(cleanEmail);
  const byName = await lookup(
    `${QBO_CUSTOMER_SELECT} WHERE Active IN (true, false) AND DisplayName = '${escapeQboSqlLiteral(cleanName)}' MAXRESULTS 10`,
  );
  const decision = byName
    ? decideQboDisplayNameMatch(byName, hints, cleanName)
    : ({ action: "create", reason: "no_rows" } as const);
  if (decision.action === "reuse") {
    return {
      id: decision.id,
      displayName: decision.displayName,
      matchedBy: "display_name",
      disambiguated: false,
    };
  }

  const fallbacks = qboDisambiguatedDisplayNames({
    cleanName,
    zip5: hints.zip5,
    sourceId: input.sourceId,
    fallbackKey: qboStableShortKey(cleanEmail),
  });
  // Zero Customer rows can still collide with a Vendor/Employee: try the clean name first and
  // let a 6240 move on. An inactive or distinct namesake goes straight to a disambiguator.
  const candidates =
    decision.reason === "no_rows" ? [cleanName, ...fallbacks] : fallbacks;

  let lastFault: unknown = null;
  for (const name of candidates) {
    let created: { Id?: string; DisplayName?: string } | null | undefined;
    try {
      created = await deps.create(
        buildQboCustomerCreateBody(name, cleanEmail, input, hints.phone10),
      );
    } catch (error) {
      if (classifyQboCustomerFault(errorMessage(error)) === null) throw error;
      lastFault = error;
      continue;
    }
    const createdId = created?.Id?.trim() ?? "";
    if (!/^\d+$/.test(createdId)) {
      throw new Error("QBO Customer create returned no numeric Id.");
    }
    return {
      id: createdId,
      displayName: created?.DisplayName?.trim() || name,
      matchedBy: "created",
      disambiguated: name !== cleanName,
    };
  }
  throw new Error(
    `QBO Customer create collided on every disambiguated DisplayName for "${cleanName}": ${errorMessage(lastFault).slice(0, 200)}`,
  );
}

export async function findOrCreateQboCustomer(
  input: FindOrCreateQboCustomerInput,
): Promise<QboCustomerResolution> {
  if (!input.email.trim()) {
    throw new QboConfigError(
      "Customer email is required for QBO customer resolution.",
    );
  }
  const realmId = await getActiveRealmId();
  const base = `/v3/company/${encodeURIComponent(realmId)}`;
  return resolveQboCustomer(input, {
    async query(soql) {
      const res = (await qboFetch(
        `${base}/query?query=${encodeURIComponent(soql)}&minorversion=75`,
        { method: "GET" },
      )) as { QueryResponse?: { Customer?: QboCustomerRow[] } };
      const rows = Array.isArray(res?.QueryResponse?.Customer)
        ? res.QueryResponse.Customer
        : [];
      // Query language cannot SELECT nested BillAddr; hydrate via GET for ZIP/street match.
      const hydrated: QboCustomerRow[] = [];
      for (const row of rows) {
        const id = typeof row?.Id === "string" ? row.Id.trim() : "";
        if (!/^\d+$/.test(id)) {
          hydrated.push(row);
          continue;
        }
        try {
          const full = (await qboFetch(
            `${base}/customer/${encodeURIComponent(id)}?minorversion=75`,
            { method: "GET" },
          )) as { Customer?: QboCustomerRow };
          hydrated.push(full.Customer ? { ...row, ...full.Customer } : row);
        } catch {
          hydrated.push(row);
        }
      }
      return hydrated;
    },
    async create(body) {
      const res = (await qboFetch(`${base}/customer?minorversion=75`, {
        method: "POST",
        body: JSON.stringify(body),
      })) as { Customer?: { Id?: string; DisplayName?: string } };
      return res?.Customer ?? null;
    },
  });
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

export type QboJournalEntryMatch = { id: string; docNumber: string | null };

/** `SELECT ... WHERE DocNumber IN (...)` over every candidate; earlier candidates win. */
export function buildQboJournalEntryDocNumbersQuery(
  docNumbers: readonly string[],
): string | null {
  const clean = [
    ...new Set(docNumbers.map((d) => String(d ?? "").trim()).filter(Boolean)),
  ];
  if (clean.length === 0) return null;
  const list = clean.map((d) => `'${escapeQboSqlLiteral(d)}'`).join(", ");
  return `SELECT Id, DocNumber FROM JournalEntry WHERE DocNumber IN (${list}) MAXRESULTS ${Math.min(50, clean.length * 5)}`;
}

/** Picks the match for the earliest candidate (new scheme before legacy). */
export function pickQboJournalEntryByCandidates(
  rows: ReadonlyArray<{ Id?: string; DocNumber?: string }> | null | undefined,
  docNumbers: readonly string[],
): QboJournalEntryMatch | null {
  const usable = (rows ?? []).filter(
    (j) => typeof j?.Id === "string" && /^\d+$/.test(j.Id.trim()),
  );
  for (const doc of docNumbers) {
    const hit = usable.find((j) => j.DocNumber === doc.trim());
    if (hit?.Id) return { id: hit.Id.trim(), docNumber: hit.DocNumber ?? null };
  }
  const first = usable[0];
  return first?.Id
    ? {
        id: first.Id.trim(),
        docNumber: typeof first.DocNumber === "string" ? first.DocNumber : null,
      }
    : null;
}

/** Layer 2 idempotency: one SOQL across the new + legacy DocNumbers. */
export async function findQboJournalEntryByDocNumbers(
  docNumbers: readonly string[],
): Promise<QboJournalEntryMatch | null> {
  const query = buildQboJournalEntryDocNumbersQuery(docNumbers);
  if (!query) return null;
  const realmId = await getActiveRealmId();
  const res = (await qboFetch(
    `/v3/company/${encodeURIComponent(realmId)}/query?query=${encodeURIComponent(query)}&minorversion=75`,
    { method: "GET" },
  )) as {
    QueryResponse?: {
      JournalEntry?: Array<{ Id?: string; DocNumber?: string }>;
    };
  };
  return pickQboJournalEntryByCandidates(
    res?.QueryResponse?.JournalEntry,
    docNumbers,
  );
}

/**
 * Layer 3: on QBO Error 6140 (Duplicate Document Number) re-query and adopt the existing Id.
 * Returns null for any other error (the caller rethrows) or when the re-query finds nothing.
 */
export async function recoverQboDuplicateDocNumber(
  error: unknown,
  docNumbers: readonly string[],
  find: (
    docNumbers: readonly string[],
  ) => Promise<QboJournalEntryMatch | null> = findQboJournalEntryByDocNumbers,
): Promise<QboJournalEntryMatch | null> {
  if (classifyQboDocNumberFault(errorMessage(error)) !== "duplicate_doc_number")
    return null;
  return find(docNumbers);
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
    docNumber:
      typeof res?.JournalEntry?.DocNumber === "string"
        ? res.JournalEntry.DocNumber
        : null,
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
  qboAccountId?: string | null;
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

export type QboPurchaseSummary = {
  id: string;
  docNumber: string | null;
  entityId: string | null;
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
      displayName:
        typeof vendor.DisplayName === "string" ? vendor.DisplayName : null,
      active: vendor.Active !== false,
      currency:
        typeof vendor.CurrencyRef?.value === "string"
          ? vendor.CurrencyRef.value
          : null,
    };
  } catch (error) {
    if (
      error instanceof QboApiError &&
      (error.status === 404 ||
        (error.status === 400 &&
          /(?:\b610\b|Object Not Found)/i.test(error.message)))
    ) {
      return null;
    }
    throw error;
  }
}

/**
 * Queries QBO for an existing Bill matching `DocNumber` before POSTing (§VI R-7.2).
 */
export async function findQboBillsByDocNumber(
  docNumber: string,
): Promise<QboBillSummary[]> {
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

  const rows = Array.isArray(res?.QueryResponse?.Bill)
    ? res.QueryResponse.Bill
    : [];
  return rows
    .filter((b) => typeof b.Id === "string" && b.Id.trim().length > 0)
    .map((b) => ({
      id: String(b.Id),
      docNumber: typeof b.DocNumber === "string" ? b.DocNumber : null,
      vendorId:
        typeof b.VendorRef?.value === "string" ? b.VendorRef.value : null,
      totalCents: Math.round(Number(b.TotalAmt ?? 0) * 100),
    }));
}

/**
 * Queries QBO for an existing Purchase (Expense / Check / CreditCard) matching `DocNumber`
 * before POSTing a Vendor Bill (PR-03 collision guard).
 */
export async function findQboPurchasesByDocNumber(
  docNumber: string,
): Promise<QboPurchaseSummary[]> {
  const clean = docNumber.trim();
  if (!clean) return [];
  const realmId = await getActiveRealmId();
  const escaped = clean.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const query = `SELECT Id, DocNumber, TotalAmt, EntityRef FROM Purchase WHERE DocNumber = '${escaped}' MAXRESULTS 5`;
  const res = (await qboFetch(
    `/v3/company/${realmId}/query?query=${encodeURIComponent(query)}&minorversion=75`,
    { method: "GET" },
  )) as {
    QueryResponse?: {
      Purchase?: Array<{
        Id?: string;
        DocNumber?: string;
        TotalAmt?: number | string;
        EntityRef?: { value?: string };
      }>;
    };
  };

  const rows = Array.isArray(res?.QueryResponse?.Purchase)
    ? res.QueryResponse.Purchase
    : [];
  return rows
    .filter((p) => typeof p.Id === "string" && p.Id.trim().length > 0)
    .map((p) => ({
      id: String(p.Id),
      docNumber: typeof p.DocNumber === "string" ? p.DocNumber : null,
      entityId:
        typeof p.EntityRef?.value === "string" ? p.EntityRef.value : null,
      totalCents: Math.round(Number(p.TotalAmt ?? 0) * 100),
    }));
}

export async function fetchQboBillById(
  billId: string,
): Promise<QboBillSummary | null> {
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
      vendorId:
        typeof bill.VendorRef?.value === "string" ? bill.VendorRef.value : null,
      totalCents: Math.round(Number(bill.TotalAmt ?? 0) * 100),
    };
  } catch (error) {
    if (
      error instanceof QboApiError &&
      (error.status === 404 ||
        (error.status === 400 &&
          /(?:\b610\b|Object Not Found)/i.test(error.message)))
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
      vendorId:
        typeof credit.VendorRef?.value === "string"
          ? credit.VendorRef.value
          : null,
      totalCents: Math.round(Number(credit.TotalAmt ?? 0) * 100),
    };
  } catch (error) {
    if (
      error instanceof QboApiError &&
      (error.status === 404 ||
        (error.status === 400 &&
          /(?:\b610\b|Object Not Found)/i.test(error.message)))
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

  const { getQboBillLaneMode, resolveKatanaPoBillExpenseAccountId } =
    await import("@/server/katana/po-receipt-ledger");
  if (getQboBillLaneMode(process.env) !== "live") {
    throw new Error(
      "QBO_BILL_LANE_MODE=log: refusing to POST Bill to QuickBooks (fail-closed bill lane containment).",
    );
  }

  const vendorId = input.qboVendorId.trim();
  if (!/^[1-9]\d{0,11}$/.test(vendorId)) {
    throw new QboConfigError(
      "qboVendorId must be a positive numeric QuickBooks Vendor Id.",
    );
  }

  let accountId: string;
  try {
    accountId = resolveKatanaPoBillExpenseAccountId(
      vendorId,
      process.env,
      input.qboAccountId,
    );
  } catch (error) {
    throw new QboConfigError(
      error instanceof Error
        ? error.message
        : "Katana PO bill expense account could not be resolved.",
    );
  }
  if (!/^\d+$/.test(accountId)) {
    throw new QboConfigError(
      "Resolved Katana PO bill AccountRef must be a numeric QuickBooks Account Id.",
    );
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
