/**
 * FedEx Freight LTL client (OAuth 2.0 + Rate Freight).
 *
 * There is NO fallback table here. When the integration is not configured, or FedEx does
 * not answer with a price we can read, this module throws a typed {@link FedExFreightError}
 * and the caller omits FedEx from the quote. A fabricated rate is never returned.
 *
 * Spec: Shipping/FedEx_Auth_Rate_Blueprint.md, Shipping/FedEx_Developer.md, and the live
 * FedEx Freight Developer Portal (developer.fedexfreight.com):
 *   POST {auth}/am/oauth2/access_token       form: grant_type, client_id, client_secret, scope=fxf-api
 *        sandbox    https://auth-qa.fedexfreight.com/am/oauth2/access_token
 *        production https://auth.fedexfreight.com/am/oauth2/access_token
 *   Keys come from the FedEx FREIGHT developer portal. They are NOT Unified Platform keys:
 *   apis.fedex.com/oauth/token refuses them with HTTP 401.
 *   Rate hosts (canonical):
 *        sandbox    https://api-preprod.ltl.tech  …/fxfgw-preprod/rate/getRateQuote
 *        production https://api.ltl.tech          …/fxfgw/rate/getRateQuote
 *   Legacy aliases `https://apis.fedex.com` and `https://apis.fedexfreight.com` still signal
 *   production for OAuth routing and are rewritten to `https://api.ltl.tech` for the rate call.
 *
 * Error text from FedEx is never copied into an Error message or a log line. The only
 * provider data that survives is the HTTP status and `errors[].code` tokens.
 */
import { randomUUID } from "node:crypto";
import { LTL_FREIGHT_CLASSES } from "@/lib/logistics-profile";
import { logError } from "@/lib/log/structured";
import { lookupUsZipPlace } from "@/lib/freight/us-zip-lookup";

export const FEDEX_FREIGHT_SANDBOX_AUTH_URL =
  "https://auth-qa.fedexfreight.com/am/oauth2/access_token";
/** FedEx Freight production OAuth. Freight-portal keys only; never the Unified apis.fedex.com/oauth/token. */
export const FEDEX_FREIGHT_PRODUCTION_AUTH_URL =
  "https://auth.fedexfreight.com/am/oauth2/access_token";
/** The `scope` the Freight gateway requires on every token request, sandbox and production. */
export const FEDEX_FREIGHT_OAUTH_SCOPE = "fxf-api";
/** Canonical production rate gateway (Freight Developer Portal). */
export const FEDEX_FREIGHT_CANONICAL_PRODUCTION_API_BASE = "https://api.ltl.tech";
/** Canonical sandbox / preprod rate gateway. */
export const FEDEX_FREIGHT_CANONICAL_SANDBOX_API_BASE = "https://api-preprod.ltl.tech";
/** Production rate path (fxfgw). Prefer {@link resolveFedExFreightRatePath}. */
export const FEDEX_FREIGHT_RATE_PATH = "/fxf-external-rate-auth0/fxfgw/rate/getRateQuote";
/** Sandbox / preprod rate path (fxfgw-preprod). */
export const FEDEX_FREIGHT_RATE_PATH_SANDBOX =
  "/fxf-external-rate-auth0/fxfgw-preprod/rate/getRateQuote";
export const FEDEX_FREIGHT_DEFAULT_SERVICE = "FEDEX_FREIGHT_ECONOMY";
export const FEDEX_FREIGHT_CARRIER_NAME = "FedEx Freight";
export const FEDEX_FREIGHT_CARRIER_CODE = "FEDEX_FREIGHT";
/** FedEx Freight Priority SCAC used by the LTL Rates `carrierCodes` filter. */
export const FEDEX_FREIGHT_CARRIER_CODE_PRIORITY = "FXFE";
/** FedEx Freight Economy SCAC used by the LTL Rates `carrierCodes` filter. */
export const FEDEX_FREIGHT_CARRIER_CODE_ECONOMY = "FXNL";
/**
 * FedEx Freight Integrator portal `x-client-id` (NOT the OAuth client UUID).
 * Override with `FEDEX_X_CLIENT_ID`. Required on every LTL Rates / Pickup / Ship / Track call.
 */
export const FEDEX_FREIGHT_DEFAULT_X_CLIENT_ID = "46ORD19ZL-HXSJJ-FXFCUST-NNEZM";
/** Production account for CC Patio Hub. Billing remittance: 15037 N Scottsdale Rd, Scottsdale, AZ 85254. */
export const FEDEX_FREIGHT_DEFAULT_ACCOUNT_NUMBER = "202244217";
/**
 * Shipper address registered to Freight account `202244217` (Phoenix factory dock).
 * Live API returns `SHIPPER.ADDRESS.MISMATCH` for Scottsdale 85254/85260 — the Freight
 * shipper profile is Phoenix `85043`. Override via `FEDEX_SHIPPER_*` env vars if FedEx
 * re-registers the account.
 */
export const FEDEX_FREIGHT_DEFAULT_SHIPPER = {
  streetLines: ["PHOENIX FACTORY"] as string[],
  city: "PHOENIX",
  stateOrProvinceCode: "AZ",
  postalCode: "85043",
  countryCode: "US" as const,
  residential: false,
};

const TOKEN_SKEW_MS = 60_000;
const AUTH_TIMEOUT_MS = 15_000;
const RATE_TIMEOUT_MS = 30_000;

export type FedExFreightErrorCode =
  | "NOT_CONFIGURED"
  | "BAD_REQUEST"
  | "AUTH_FAILED"
  | "RATE_FAILED"
  | "BAD_RESPONSE"
  /** HTTP 200 carrying a carrier ERROR alert / unserviceable body (no usable price). */
  | "CARRIER_REFUSED"
  | "TIMEOUT";

/** `code` is a stable token (the logger records it); `message` is always static text. */
export class FedExFreightError extends Error {
  readonly code: FedExFreightErrorCode;
  readonly status: number | null;
  /** `errors[].code` tokens from FedEx, never free text. */
  readonly providerCodes: string[];

  constructor(
    code: FedExFreightErrorCode,
    message: string,
    options: { status?: number | null; providerCodes?: string[] } = {},
  ) {
    super(message);
    this.name = "FedExFreightError";
    this.code = code;
    this.status = options.status ?? null;
    this.providerCodes = options.providerCodes ?? [];
  }
}

export class FedExFreightNotConfiguredError extends FedExFreightError {
  /** Environment variable NAMES that are missing. Never values. */
  readonly missing: string[];

  constructor(missing: string[]) {
    super("NOT_CONFIGURED", `FedEx Freight is not configured (${missing.join(", ")}).`);
    this.name = "FedExFreightNotConfiguredError";
    this.missing = missing;
  }
}

export type FedExFreightShipperAddress = {
  streetLines: string[];
  city: string;
  stateOrProvinceCode: string;
  postalCode: string;
  countryCode: "US";
  residential: boolean;
};

export type FedExFreightConfig = {
  clientId: string;
  clientSecret: string;
  environment: FedExFreightEnvironment;
  authUrl: string;
  apiBase: string;
  accountNumber: string;
  serviceType: string;
  /**
   * Freight Integrator `x-client-id` header value (portal app id). Distinct from OAuth `client_id`.
   */
  xClientId: string;
  /** Account-registered shipper / billing address (must match FedEx Freight account profile). */
  shipper: FedExFreightShipperAddress;
};

type Env = Record<string, string | undefined>;

function pick(env: Env, ...names: string[]): string {
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return "";
}

export type FedExFreightEnvironment = "sandbox" | "production";

/**
 * Hosts that select the Freight PRODUCTION OAuth host.
 * Includes the canonical `api.ltl.tech` gateway plus legacy aliases operators still have in env.
 */
const PRODUCTION_API_HOSTS: ReadonlySet<string> = new Set([
  "api.ltl.tech",
  "apis.fedex.com",
  "apis.fedexfreight.com",
]);
/** Explicit sandbox / preprod Freight + Unified hosts. */
const SANDBOX_API_HOSTS: ReadonlySet<string> = new Set([
  "api-preprod.ltl.tech",
  "apis-sandbox.fedex.com",
]);
/** Legacy Unified / alias hosts rewritten onto the canonical Freight rate gateway. */
const LEGACY_PRODUCTION_API_HOSTS: ReadonlySet<string> = new Set([
  "apis.fedex.com",
  "apis.fedexfreight.com",
]);
/** `apis-sandbox.fedex.com`, `*-qa.*`, `*.qa.*`, `*sandbox*`, `*preprod*`. */
const SANDBOX_HOST_PATTERN = /sandbox|preprod|(^|[.-])qa([.-]|$)/;

/** What the API host says about the environment, or null when the host is not a known FedEx host. */
function environmentOfApiHost(apiBase: string): FedExFreightEnvironment | null {
  let host: string;
  try {
    host = new URL(apiBase).hostname.toLowerCase();
  } catch (error) {
    // assertHttps reports an unparseable base with a proper error; here it just means "unknown".
    void error;
    return null;
  }
  if (PRODUCTION_API_HOSTS.has(host)) return "production";
  if (SANDBOX_API_HOSTS.has(host)) return "sandbox";
  if (SANDBOX_HOST_PATTERN.test(host)) return "sandbox";
  return null;
}

/**
 * Rewrites legacy Unified / alias bases onto the canonical Freight LTL gateway while leaving
 * custom test hosts (`rates.example.test`) and already-canonical bases untouched.
 */
export function normalizeFedExFreightApiBase(
  apiBase: string,
  environment: FedExFreightEnvironment,
): string {
  const httpsBase = assertHttps(apiBase, "FEDEX_FREIGHT_API_BASE");
  let host: string;
  try {
    host = new URL(httpsBase).hostname.toLowerCase();
  } catch {
    return httpsBase;
  }
  if (LEGACY_PRODUCTION_API_HOSTS.has(host) || host === "api.ltl.tech") {
    return FEDEX_FREIGHT_CANONICAL_PRODUCTION_API_BASE;
  }
  if (host === "api-preprod.ltl.tech" || host === "apis-sandbox.fedex.com") {
    return FEDEX_FREIGHT_CANONICAL_SANDBOX_API_BASE;
  }
  // Unknown custom hosts keep their configured origin (unit tests, local fakes).
  if (environment === "production" && PRODUCTION_API_HOSTS.has(host)) {
    return FEDEX_FREIGHT_CANONICAL_PRODUCTION_API_BASE;
  }
  return httpsBase;
}

/** Production uses `fxfgw`; sandbox / preprod uses `fxfgw-preprod`. */
export function resolveFedExFreightRatePath(
  environment: FedExFreightEnvironment,
): string {
  return environment === "production"
    ? FEDEX_FREIGHT_RATE_PATH
    : FEDEX_FREIGHT_RATE_PATH_SANDBOX;
}

/**
 * Decides sandbox vs production so credentials can never reach the wrong OAuth host.
 *   1. FEDEX_FREIGHT_ENV or FEDEX_ENVIRONMENT ("production" | "sandbox") when set.
 *   2. Otherwise the FEDEX_FREIGHT_API_BASE host: api.ltl.tech / apis.fedex.com /
 *      apis.fedexfreight.com → production; api-preprod.ltl.tech / sandbox hosts → sandbox.
 *   3. Otherwise sandbox.
 * `conflict` is true when the explicit env contradicts the API host (for example
 * `sandbox` with apis.fedex.com); {@link readFedExFreightConfig} refuses to run in that state.
 */
function detectEnvironment(env: Env): { environment: FedExFreightEnvironment; conflict: boolean } {
  const raw = pick(env, "FEDEX_FREIGHT_ENV", "FEDEX_ENVIRONMENT").toLowerCase();
  const explicit: FedExFreightEnvironment | null =
    raw === "production" || raw === "sandbox" ? raw : null;
  const fromHost = environmentOfApiHost(resolveConfiguredApiBase(env));
  return {
    environment: explicit ?? fromHost ?? "sandbox",
    conflict: explicit !== null && fromHost !== null && explicit !== fromHost,
  };
}

/**
 * Rate-gateway origin. Prefer `FEDEX_FREIGHT_API_BASE`; when absent, derive from the explicit
 * environment so `FEDEX_ENVIRONMENT=production` alone is enough (defaults to apis.fedex.com /
 * apis-sandbox.fedex.com, which normalize onto the canonical LTL hosts).
 */
function resolveConfiguredApiBase(env: Env): string {
  const explicit = pick(env, "FEDEX_FREIGHT_API_BASE");
  if (explicit) return explicit;
  const raw = pick(env, "FEDEX_FREIGHT_ENV", "FEDEX_ENVIRONMENT").toLowerCase();
  if (raw === "production") return "https://apis.fedex.com";
  if (raw === "sandbox") return "https://apis-sandbox.fedex.com";
  return "";
}

/** Freight Integrator `x-client-id` (portal app id), not the OAuth client UUID. */
export function resolveFedExFreightXClientId(env: Env = process.env): string {
  return pick(env, "FEDEX_X_CLIENT_ID") || FEDEX_FREIGHT_DEFAULT_X_CLIENT_ID;
}

/** Account-registered shipper address (env overrides or CC Patio Hub Scottsdale default). */
export function resolveFedExFreightShipper(env: Env = process.env): FedExFreightShipperAddress {
  const street = pick(env, "FEDEX_SHIPPER_STREET") || FEDEX_FREIGHT_DEFAULT_SHIPPER.streetLines[0]!;
  return {
    streetLines: [street],
    city: (pick(env, "FEDEX_SHIPPER_CITY") || FEDEX_FREIGHT_DEFAULT_SHIPPER.city).toUpperCase(),
    stateOrProvinceCode: (
      pick(env, "FEDEX_SHIPPER_STATE") || FEDEX_FREIGHT_DEFAULT_SHIPPER.stateOrProvinceCode
    ).toUpperCase(),
    postalCode: pick(env, "FEDEX_SHIPPER_POSTAL_CODE") || FEDEX_FREIGHT_DEFAULT_SHIPPER.postalCode,
    countryCode: "US",
    residential: false,
  };
}

/** Account number: `FEDEX_FREIGHT_ACCOUNT_NUMBER` or alias `FEDEX_ACCOUNT_NUMBER`. */
export function resolveFedExFreightAccountNumber(env: Env = process.env): string {
  return pick(env, "FEDEX_FREIGHT_ACCOUNT_NUMBER", "FEDEX_ACCOUNT_NUMBER");
}

/** Headers required on every outbound Freight LTL API call (Rates / Pickup / Ship / Track). */
export function fedexFreightApiHeaders(args: {
  accessToken: string;
  xClientId: string;
  transactionId?: string;
}): Record<string, string> {
  return {
    authorization: `Bearer ${args.accessToken}`,
    "x-client-id": args.xClientId,
    "x-locale": "en_US",
    "x-customer-transaction-id": args.transactionId ?? randomUUID(),
    "content-type": "application/json",
    accept: "application/json",
  };
}

export function resolveFedExFreightEnvironment(env: Env = process.env): FedExFreightEnvironment {
  return detectEnvironment(env).environment;
}

/** Explicit FEDEX_FREIGHT_AUTH_URL, else the auth host for the resolved environment. */
export function resolveFedExFreightAuthUrl(env: Env = process.env): string {
  const explicit = pick(env, "FEDEX_FREIGHT_AUTH_URL");
  if (explicit) return assertHttps(explicit, "FEDEX_FREIGHT_AUTH_URL");
  return resolveFedExFreightEnvironment(env) === "production"
    ? FEDEX_FREIGHT_PRODUCTION_AUTH_URL
    : FEDEX_FREIGHT_SANDBOX_AUTH_URL;
}

/**
 * OAuth client pair. `FEDEX_CLIENT_ID` / `FEDEX_CLIENT_SECRET` are the names to use for every
 * environment. `FEDEX_FREIGHT_CLIENT_*` is accepted as an alias. The old `FEDEX_SANDBOX_CLIENT_*`
 * pair is read ONLY while the environment is sandbox, so a sandbox-named key can never be
 * sent to the production OAuth host by accident.
 */
export function fedexFreightClientCredentials(env: Env = process.env): {
  clientId: string;
  clientSecret: string;
} {
  const legacy = resolveFedExFreightEnvironment(env) === "sandbox";
  return {
    clientId: pick(
      env,
      "FEDEX_CLIENT_ID",
      "FEDEX_FREIGHT_CLIENT_ID",
      ...(legacy ? ["FEDEX_SANDBOX_CLIENT_ID"] : []),
    ),
    clientSecret: pick(
      env,
      "FEDEX_CLIENT_SECRET",
      "FEDEX_FREIGHT_CLIENT_SECRET",
      ...(legacy ? ["FEDEX_SANDBOX_CLIENT_SECRET"] : []),
    ),
  };
}

/** Names of required settings that are absent. Empty array means ready. */
export function fedexFreightConfigGaps(env: Env = process.env): string[] {
  const gaps: string[] = [];
  const { clientId, clientSecret } = fedexFreightClientCredentials(env);
  if (!clientId) gaps.push("FEDEX_CLIENT_ID");
  if (!clientSecret) gaps.push("FEDEX_CLIENT_SECRET");
  // API base may be derived from FEDEX_ENVIRONMENT / FEDEX_FREIGHT_ENV when unset.
  if (!resolveConfiguredApiBase(env)) gaps.push("FEDEX_FREIGHT_API_BASE");
  // Account has a production default (202244217); only gap when that would be wrong for sandbox
  // without an explicit override — still require an explicit number so operators confirm the account.
  if (!pick(env, "FEDEX_FREIGHT_ACCOUNT_NUMBER", "FEDEX_ACCOUNT_NUMBER")) {
    gaps.push("FEDEX_ACCOUNT_NUMBER");
  }
  return gaps;
}

export function isFedExFreightConfigured(env: Env = process.env): boolean {
  return fedexFreightConfigGaps(env).length === 0;
}

/**
 * Non-secret operator badge for the shipping console: sandbox vs production path
 * plus whether credentials are present. Never returns secret values.
 */
export function describeFedExFreightOperatorStatus(env: Env = process.env): {
  environment: FedExFreightEnvironment;
  configured: boolean;
  shipperPostalCode: string;
} {
  const configAttempt = (() => {
    try {
      return readFedExFreightConfig(env);
    } catch {
      return null;
    }
  })();
  return {
    environment: resolveFedExFreightEnvironment(env),
    configured: isFedExFreightConfigured(env),
    shipperPostalCode:
      configAttempt?.shipper.postalCode || FEDEX_FREIGHT_DEFAULT_SHIPPER.postalCode,
  };
}

function assertHttps(url: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch (error) {
    // The URL text is operator-supplied config; name the setting, not the value.
    void error;
    throw new FedExFreightError("NOT_CONFIGURED", `${label} is not a valid URL.`);
  }
  if (parsed.protocol !== "https:") {
    throw new FedExFreightError("NOT_CONFIGURED", `${label} must use https.`);
  }
  return parsed.toString().replace(/\/+$/, "");
}

export function readFedExFreightConfig(env: Env = process.env): FedExFreightConfig {
  const gaps = fedexFreightConfigGaps(env);
  if (gaps.length > 0) throw new FedExFreightNotConfiguredError(gaps);

  const detected = detectEnvironment(env);
  if (detected.conflict) {
    throw new FedExFreightError(
      "NOT_CONFIGURED",
      "FEDEX_FREIGHT_ENV / FEDEX_ENVIRONMENT contradicts the FEDEX_FREIGHT_API_BASE host. Fix one so credentials go to the right OAuth host.",
    );
  }
  const authUrl = resolveFedExFreightAuthUrl(env);
  const accountNumber = resolveFedExFreightAccountNumber(env);
  if (!/^[A-Za-z0-9]{1,9}$/.test(accountNumber)) {
    throw new FedExFreightError(
      "NOT_CONFIGURED",
      "FEDEX_ACCOUNT_NUMBER / FEDEX_FREIGHT_ACCOUNT_NUMBER must be 1 to 9 letters or digits.",
    );
  }
  const apiBaseRaw = resolveConfiguredApiBase(env);
  return {
    ...fedexFreightClientCredentials(env),
    environment: detected.environment,
    authUrl,
    apiBase: normalizeFedExFreightApiBase(apiBaseRaw, detected.environment),
    accountNumber,
    serviceType: pick(env, "FEDEX_FREIGHT_SERVICE_TYPE") || FEDEX_FREIGHT_DEFAULT_SERVICE,
    xClientId: resolveFedExFreightXClientId(env),
    shipper: resolveFedExFreightShipper(env),
  };
}

// ---------------------------------------------------------------------------
// OAuth token cache
// ---------------------------------------------------------------------------

type CachedToken = { key: string; token: string; expiresAtMs: number };
let tokenCache: CachedToken | null = null;
let tokenInFlight: { key: string; promise: Promise<string> } | null = null;

export function resetFedExTokenCache(): void {
  tokenCache = null;
  tokenInFlight = null;
}

export type FedExDeps = {
  fetch?: typeof fetch;
  /** Epoch ms. */
  now?: () => number;
  env?: Env;
};

function isAbortLike(error: unknown): boolean {
  return (
    error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")
  );
}

/** The Freight token request body. `scope=fxf-api` is always sent: the Freight gateway requires it. */
export function tokenRequestBody(
  config: Pick<FedExFreightConfig, "clientId" | "clientSecret">,
): string {
  return new URLSearchParams({
    grant_type: "client_credentials",
    client_id: config.clientId,
    client_secret: config.clientSecret,
    scope: FEDEX_FREIGHT_OAUTH_SCOPE,
  }).toString();
}

async function requestToken(
  config: FedExFreightConfig,
  doFetch: typeof fetch,
  nowMs: number,
): Promise<CachedToken> {
  const key = `${config.authUrl}|${config.clientId}`;
  let response: Response;
  try {
    response = await doFetch(config.authUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: tokenRequestBody(config),
      signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
    });
  } catch (error) {
    if (isAbortLike(error)) {
      throw new FedExFreightError("TIMEOUT", "FedEx Freight sign-in timed out.");
    }
    throw new FedExFreightError("AUTH_FAILED", "FedEx Freight sign-in could not reach FedEx.");
  }
  if (!response.ok) {
    throw new FedExFreightError(
      "AUTH_FAILED",
      `FedEx Freight sign-in was refused (HTTP ${response.status}).`,
      { status: response.status, providerCodes: await providerCodesFrom(response) },
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    void error;
    throw new FedExFreightError("AUTH_FAILED", "FedEx Freight sign-in returned a non-JSON body.", {
      status: response.status,
    });
  }
  const record = (body ?? {}) as Record<string, unknown>;
  const token = record.access_token;
  const expiresIn = Number(record.expires_in);
  if (typeof token !== "string" || !token.trim()) {
    throw new FedExFreightError("AUTH_FAILED", "FedEx Freight sign-in returned no access token.", {
      status: response.status,
    });
  }
  // The spec says 3600 s. Fall back to 10 minutes if the field is missing or odd.
  const lifetimeMs = Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn * 1000 : 600_000;
  return { key, token, expiresAtMs: nowMs + lifetimeMs };
}

/**
 * Phase 1 F6: `DISABLE_EXTERNAL_OAUTH_REFRESH=1` (local :3105 QA, CI, incident freeze) means no
 * OAuth token request may leave the process. Exported for tests.
 */
export function externalOAuthRefreshDisabled(env: Env = process.env): boolean {
  return String(env.DISABLE_EXTERNAL_OAUTH_REFRESH ?? "").trim() === "1";
}

async function getAccessToken(
  config: FedExFreightConfig,
  doFetch: typeof fetch,
  now: () => number,
  env: Env = process.env,
): Promise<string> {
  const key = `${config.authUrl}|${config.clientId}`;
  const nowMs = now();
  if (tokenCache && tokenCache.key === key && tokenCache.expiresAtMs - TOKEN_SKEW_MS > nowMs) {
    return tokenCache.token;
  }
  if (externalOAuthRefreshDisabled(env)) {
    // Fail before any POST to the FedEx auth host; callers already treat NOT_CONFIGURED as
    // "no LTL quote right now" and fall back.
    throw new FedExFreightError(
      "NOT_CONFIGURED",
      "FedEx Freight sign-in is disabled here (DISABLE_EXTERNAL_OAUTH_REFRESH=1). No token request was sent.",
    );
  }
  // The auth endpoint is limited to 5 calls per second: concurrent callers share one request.
  if (tokenInFlight && tokenInFlight.key === key) return tokenInFlight.promise;

  const promise = requestToken(config, doFetch, nowMs)
    .then((fresh) => {
      tokenCache = fresh;
      return fresh.token;
    })
    .finally(() => {
      if (tokenInFlight?.promise === promise) tokenInFlight = null;
    });
  tokenInFlight = { key, promise };
  return promise;
}

// ---------------------------------------------------------------------------
// Request mapping
// ---------------------------------------------------------------------------

const CLASS_SET = new Set<string>(LTL_FREIGHT_CLASSES);

/** "77.5" -> "CLASS_077_5", "50" -> "CLASS_050", "175" -> "CLASS_175". */
export function toFedExFreightClass(freightClass: string): string {
  const trimmed = freightClass.trim();
  if (!CLASS_SET.has(trimmed)) {
    throw new FedExFreightError("BAD_REQUEST", `Unknown NMFC class ${trimmed || "(blank)"}.`);
  }
  const [whole, fraction] = trimmed.split(".");
  const padded = whole!.padStart(3, "0");
  return fraction ? `CLASS_${padded}_${fraction}` : `CLASS_${padded}`;
}

export type FedExPostalPlace = {
  city: string;
  stateOrProvinceCode: string;
  postalCode: string;
  countryCode: "US";
  residential?: boolean;
  streetLines?: string[];
};

export type FedExRateInput = {
  originZip: string;
  destZip: string;
  /** Optional city/state — required by Freight LTL shipper/recipient schema when not resolvable from ZIP. */
  originCity?: string;
  originState?: string;
  destCity?: string;
  destState?: string;
  /** Destination residential flag (checkout default: true). */
  destResidential?: boolean;
  /**
   * Shipment-level accessorials (e.g. RESIDENTIAL_DELIVERY, LIFTGATE_DELIVERY,
   * CALL_BEFORE_DELIVERY). Omitted from the payload when empty.
   */
  specialServices?: string[];
  /** One handling unit (the collapsed skid) per entry. */
  items: Array<{
    weightLb: number;
    lengthIn: number;
    widthIn: number;
    heightIn: number;
    freightClass: string;
  }>;
};

function zip5(raw: string, label: string): string {
  const zip = raw.trim();
  if (!/^\d{5}$/.test(zip)) {
    throw new FedExFreightError("BAD_REQUEST", `${label} must be a 5-digit US ZIP.`);
  }
  return zip;
}

function positive(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new FedExFreightError("BAD_REQUEST", `${label} must be greater than 0.`);
  }
  return value;
}

function normalizeState(raw: string | undefined, label: string): string {
  const state = (raw ?? "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(state)) {
    throw new FedExFreightError("BAD_REQUEST", `${label} must be a 2-letter US state code.`);
  }
  return state;
}

function normalizeCity(raw: string | undefined, label: string): string {
  const city = (raw ?? "").trim().toUpperCase();
  if (city.length < 2 || city.length > 35) {
    throw new FedExFreightError("BAD_REQUEST", `${label} must be a city name (2–35 chars).`);
  }
  return city;
}

/**
 * Sync place from the deterministic US ZIP lookup table (exact 5-digit override ->
 * 3-digit prefix table, preserving caller city only when caller state matches ZIP state)
 * or explicit caller city/state for unassigned ZIP prefixes.
 * ZIP is always authoritative over stale checkout city/state.
 */
export function resolveFedExPostalPlaceSync(args: {
  zip: string;
  label: string;
  city?: string;
  state?: string;
  residential?: boolean;
}): FedExPostalPlace {
  const postalCode = zip5(args.zip, args.label);
  const lookedUp = lookupUsZipPlace(postalCode, {
    city: args.city,
    state: args.state,
  });
  const city = lookedUp?.city ?? (args.city?.trim() ? args.city : undefined);
  const state = lookedUp?.state ?? (args.state?.trim() ? args.state : undefined);
  return {
    city: normalizeCity(city, `${args.label} city`),
    stateOrProvinceCode: normalizeState(state, `${args.label} state`),
    postalCode,
    countryCode: "US",
    ...(args.residential !== undefined ? { residential: args.residential } : {}),
  };
}

/**
 * Resolves city/state for a US ZIP deterministically with zero external network calls.
 *
 * Uses the local US 3-digit ZIP prefix table (005–999) + curated 5-digit metro/showroom
 * overrides (eliminating external `api.zippopotam.us` runtime dependency).
 * Caller city is preserved only when caller state matches the ZIP's authoritative state.
 */
export async function resolveFedExPostalPlace(
  args: {
    zip: string;
    label: string;
    city?: string;
    state?: string;
    residential?: boolean;
  },
  _doFetch?: typeof fetch,
): Promise<FedExPostalPlace> {
  void _doFetch;
  return resolveFedExPostalPlaceSync(args);
}

function addressPayload(place: FedExPostalPlace): Record<string, unknown> {
  return {
    ...(place.streetLines && place.streetLines.length > 0
      ? { streetLines: place.streetLines }
      : {}),
    city: place.city,
    stateOrProvinceCode: place.stateOrProvinceCode,
    postalCode: place.postalCode,
    countryCode: place.countryCode,
    ...(place.residential !== undefined ? { residential: place.residential } : {}),
  };
}

/**
 * LTL Rates `carrierCodes` filter. Priority → FXFE, Economy → FXNL; unknown service types
 * rate-shop both so the gateway still has a required carrier list.
 */
export function fedexFreightCarrierCodes(serviceType: string): string[] {
  const upper = serviceType.trim().toUpperCase();
  if (upper.includes("PRIORITY")) return [FEDEX_FREIGHT_CARRIER_CODE_PRIORITY];
  if (upper.includes("ECONOMY")) return [FEDEX_FREIGHT_CARRIER_CODE_ECONOMY];
  return [FEDEX_FREIGHT_CARRIER_CODE_PRIORITY, FEDEX_FREIGHT_CARRIER_CODE_ECONOMY];
}

/**
 * Builds the Freight LTL getRateQuote body.
 * Official schema requires `shipper` / `recipient` (city + state + postal + countryCode),
 * not the legacy ZIP-only `origin` / `destination` shape (which yields ORIGIN.COUNTRY.REQUIRED).
 * `shipper` must match the Freight account profile or FedEx returns SHIPPER.ADDRESS.MISMATCH.
 */
export function buildFedExRateRequest(
  input: FedExRateInput,
  config: Pick<FedExFreightConfig, "accountNumber" | "serviceType"> &
    Partial<Pick<FedExFreightConfig, "shipper">>,
  places?: { shipper: FedExPostalPlace; recipient: FedExPostalPlace },
): Record<string, unknown> {
  if (input.items.length === 0) {
    throw new FedExFreightError("BAD_REQUEST", "A FedEx Freight rate needs at least one item.");
  }
  const accountShipper = config.shipper ?? FEDEX_FREIGHT_DEFAULT_SHIPPER;
  const shipper: FedExPostalPlace = places?.shipper ?? {
    city: accountShipper.city,
    stateOrProvinceCode: accountShipper.stateOrProvinceCode,
    postalCode: accountShipper.postalCode,
    countryCode: "US",
    residential: false,
    streetLines: accountShipper.streetLines,
  };
  const recipient =
    places?.recipient ??
    resolveFedExPostalPlaceSync({
      zip: input.destZip,
      label: "Destination",
      city: input.destCity,
      state: input.destState,
      residential: input.destResidential ?? true,
    });

  const lines = input.items.map((item, index) => {
    const where = `Item ${index + 1}`;
    const weight = Math.ceil(positive(item.weightLb, `${where} weight`) * 10) / 10;
    return {
      weight: { value: weight, units: "LB" },
      dimensions: {
        length: Math.ceil(positive(item.lengthIn, `${where} length`)),
        width: Math.ceil(positive(item.widthIn, `${where} width`)),
        height: Math.ceil(positive(item.heightIn, `${where} height`)),
        units: "IN",
      },
      freightClass: toFedExFreightClass(item.freightClass),
      subPackagingType: "PALLET",
    };
  });
  const totalWeight = Math.round(lines.reduce((sum, line) => sum + line.weight.value, 0) * 10) / 10;
  const shipperAddress = addressPayload(shipper);

  return {
    accountNumber: { value: config.accountNumber },
    rateRequestControlParameters: { returnTransitTimes: true },
    freightRequestedShipment: {
      serviceType: config.serviceType,
      packagingType: "YOUR_PACKAGING",
      totalWeight: { value: totalWeight, units: "LB" },
      shipper: { address: shipperAddress },
      recipient: { address: addressPayload(recipient) },
      ...(input.specialServices && input.specialServices.length > 0
        ? {
            freightShipmentSpecialServices: {
              specialServiceTypes: [...new Set(input.specialServices)],
            },
          }
        : {}),
      shippingChargesPayment: {
        paymentType: "SENDER",
        payor: {
          responsibleParty: {
            accountNumber: { value: config.accountNumber },
          },
        },
      },
      freightShipmentDetail: {
        role: "SHIPPER",
        accountNumber: { value: config.accountNumber },
        fedExFreightBillingContactAndAddress: {
          address: {
            streetLines: accountShipper.streetLines,
            city: accountShipper.city,
            stateOrProvinceCode: accountShipper.stateOrProvinceCode,
            postalCode: accountShipper.postalCode,
            countryCode: "US",
          },
        },
        lineItem: lines.map((line, index) => ({
          id: `hu-${index + 1}`,
          freightClass: line.freightClass,
          handlingUnits: 1,
          pieces: 1,
          subPackagingType: "PALLET",
          weight: line.weight,
          dimensions: line.dimensions,
        })),
      },
      rateRequestType: ["ACCOUNT", "LIST"],
      requestedPackageLineItems: lines.map((line, index) => ({
        ...line,
        associatedFreightLineItems: [{ id: `hu-${index + 1}` }],
      })),
    },
    carrierCodes: fedexFreightCarrierCodes(config.serviceType),
  };
}

// ---------------------------------------------------------------------------
// Response parsing (defensive: the response schema is only partly documented)
// ---------------------------------------------------------------------------

export type FedExFreightRate = {
  serviceType: string;
  serviceName: string | null;
  /** All-in USD total FedEx quoted for the shipment. */
  totalUsd: number;
  transitDays: number | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function toMoney(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value === "string" && /^\d+(\.\d+)?$/.test(value.trim())) return Number(value);
  if (isRecord(value)) return toMoney(value.amount ?? value.value);
  return null;
}

const WORD_DAYS: Record<string, number> = {
  ONE_DAY: 1,
  TWO_DAYS: 2,
  THREE_DAYS: 3,
  FOUR_DAYS: 4,
  FIVE_DAYS: 5,
  SIX_DAYS: 6,
  SEVEN_DAYS: 7,
  EIGHT_DAYS: 8,
  NINE_DAYS: 9,
  TEN_DAYS: 10,
};

function toDays(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? Math.ceil(value) : null;
  if (typeof value === "string") {
    const word = WORD_DAYS[value.trim().toUpperCase()];
    if (word) return word;
    if (/^\d+$/.test(value.trim())) return toDays(Number(value));
  }
  return null;
}

function transitDaysOf(reply: Record<string, unknown>): number | null {
  const commit = isRecord(reply.commit) ? reply.commit : null;
  if (!commit) return toDays(reply.transitDays);
  const nested = isRecord(commit.transitDays) ? commit.transitDays : null;
  return (
    toDays(commit.transitDays) ??
    toDays(nested?.maximumTransitTime) ??
    toDays(nested?.minimumTransitTime) ??
    toDays(nested?.description) ??
    toDays(commit.maximumTransitTime) ??
    toDays(commit.minimumTransitTime)
  );
}

function chargeOf(detail: Record<string, unknown>): number | null {
  const shipment = isRecord(detail.shipmentRateDetail) ? detail.shipmentRateDetail : {};
  const candidates = [
    detail.totalNetCharge,
    detail.totalNetFedExCharge,
    shipment.totalNetCharge,
    shipment.totalNetFedExCharge,
  ];
  for (const candidate of candidates) {
    const money = toMoney(candidate);
    if (money !== null) return money;
  }
  return null;
}

function currencyOk(detail: Record<string, unknown>): boolean {
  const shipment = isRecord(detail.shipmentRateDetail) ? detail.shipmentRateDetail : {};
  const currency = detail.currency ?? shipment.currency;
  return currency === undefined || currency === null || String(currency).toUpperCase() === "USD";
}

const CARRIER_REFUSAL_CODE = /UNSERVICEABLE|POSTALCODE|POSTAL\.CODE|EMBARGO|DIMENSIONS?\.EXCEEDED|NOT\.SERVICEABLE|SERVICE\.NOT/i;

/**
 * Carrier refusal tokens on an HTTP 200 body: `output.alerts[]` with
 * `alertType: "ERROR"`, top-level `errors[]`, or unserviceable alert codes.
 * Returns [] when the body carries no refusal signal.
 */
export function fedexCarrierRefusalCodes(body: unknown): string[] {
  if (!isRecord(body)) return [];
  const output = isRecord(body.output) ? body.output : null;
  const codes: string[] = [];
  let refused = false;
  const alerts = output && Array.isArray(output.alerts) ? output.alerts : [];
  for (const alert of alerts) {
    if (!isRecord(alert)) continue;
    const code = typeof alert.code === "string" ? alert.code : "";
    const isError = String(alert.alertType ?? "").toUpperCase() === "ERROR";
    if (isError || CARRIER_REFUSAL_CODE.test(code)) {
      refused = true;
      if (code && PROVIDER_CODE.test(code) && codes.length < 5) codes.push(code);
    }
  }
  const errors = Array.isArray(body.errors) ? body.errors : [];
  for (const entry of errors) {
    refused = true;
    const code = isRecord(entry) ? entry.code : null;
    if (typeof code === "string" && PROVIDER_CODE.test(code) && codes.length < 5) codes.push(code);
  }
  if (refused && codes.length === 0) codes.push("ERROR");
  return refused ? codes : [];
}

/** Returns every readable price, cheapest first. Throws BAD_RESPONSE when there is none. */
export function parseFedExRateResponse(body: unknown, status = 200): FedExFreightRate[] {
  const output = isRecord(body) && isRecord(body.output) ? body.output : null;
  const replies = output && Array.isArray(output.rateReplyDetails) ? output.rateReplyDetails : null;
  if (!replies) {
    const refusal = fedexCarrierRefusalCodes(body);
    if (refusal.length > 0) {
      throw new FedExFreightError("CARRIER_REFUSED", "FedEx Freight refused the shipment.", {
        status,
        providerCodes: refusal,
      });
    }
    throw new FedExFreightError("BAD_RESPONSE", "FedEx Freight returned no rate details.", {
      status,
    });
  }

  const rates: FedExFreightRate[] = [];
  for (const reply of replies) {
    if (!isRecord(reply)) continue;
    const details = Array.isArray(reply.ratedShipmentDetails)
      ? reply.ratedShipmentDetails
      : [reply];
    let best: number | null = null;
    for (const detail of details) {
      if (!isRecord(detail) || !currencyOk(detail)) continue;
      const charge = chargeOf(detail);
      if (charge !== null && (best === null || charge < best)) best = charge;
    }
    if (best === null || best <= 0) continue;
    rates.push({
      serviceType: typeof reply.serviceType === "string" ? reply.serviceType : "UNKNOWN",
      serviceName: typeof reply.serviceName === "string" ? reply.serviceName : null,
      totalUsd: Math.round((best + Number.EPSILON) * 100) / 100,
      transitDays: transitDaysOf(reply),
    });
  }

  if (rates.length === 0) {
    const refusal = fedexCarrierRefusalCodes(body);
    if (refusal.length > 0) {
      throw new FedExFreightError("CARRIER_REFUSED", "FedEx Freight refused the shipment.", {
        status,
        providerCodes: refusal,
      });
    }
    throw new FedExFreightError("BAD_RESPONSE", "FedEx Freight returned no usable price.", {
      status,
    });
  }
  return rates.sort((a, b) => a.totalUsd - b.totalUsd);
}

const PROVIDER_CODE = /^[A-Za-z0-9_.-]{1,64}$/;

async function providerCodesFrom(response: Response): Promise<string[]> {
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    // An unreadable error body only costs detail (the HTTP status is on the thrown error). Say so.
    logError("fedex-freight-error-body-unreadable", error, { status: response.status });
    return [];
  }
  const errors = isRecord(body) && Array.isArray(body.errors) ? body.errors : [];
  const codes: string[] = [];
  for (const entry of errors) {
    const code = isRecord(entry) ? entry.code : null;
    if (typeof code === "string" && PROVIDER_CODE.test(code) && codes.length < 5) codes.push(code);
  }
  // The Freight OAuth server answers with an RFC 6749 token (`invalid_client`, `invalid_scope`, ...).
  // Only that short token is kept; `error_description` is free text and is never read.
  const oauthError = isRecord(body) ? body.error : null;
  if (typeof oauthError === "string" && PROVIDER_CODE.test(oauthError) && codes.length < 5) {
    codes.push(oauthError);
  }
  return codes;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Non-secret operator summary for auth / account / endpoint failures.
 * Never includes secrets, tokens, or FedEx free-text descriptions — only stable codes.
 */
export function describeFedExFreightFailure(error: unknown): {
  stage: "oauth" | "rate" | "config" | "timeout" | "parse" | "unknown";
  code: string;
  providerCodes: string[];
  httpStatus: number | null;
  summary: string;
} {
  if (error instanceof FedExFreightNotConfiguredError) {
    return {
      stage: "config",
      code: error.code,
      providerCodes: [],
      httpStatus: null,
      summary: `Unconfigured · missing ${error.missing.join(", ")}`,
    };
  }
  if (error instanceof FedExFreightError) {
    const codes = error.providerCodes;
    const joined = codes.length > 0 ? codes.join(",") : null;
    if (error.code === "AUTH_FAILED" || codes.includes("invalid_client")) {
      return {
        stage: "oauth",
        code: error.code,
        providerCodes: codes,
        httpStatus: error.status,
        summary: joined
          ? `OAuth blocker · ${joined}`
          : `OAuth blocker · AUTH_FAILED${error.status != null ? ` (HTTP ${error.status})` : ""}`,
      };
    }
    if (codes.some((c) => /NOT\.AUTHORIZED/i.test(c))) {
      return {
        stage: "rate",
        code: error.code,
        providerCodes: codes,
        httpStatus: error.status,
        summary: `Account linkage · ${joined}`,
      };
    }
    if (error.code === "TIMEOUT") {
      return {
        stage: "timeout",
        code: error.code,
        providerCodes: codes,
        httpStatus: error.status,
        summary: "Timeout · FedEx Freight did not answer in time",
      };
    }
    if (error.code === "CARRIER_REFUSED") {
      return {
        stage: "rate",
        code: error.code,
        providerCodes: codes,
        httpStatus: error.status,
        summary: `Carrier refused · ${joined ?? "ERROR"}`,
      };
    }
    if (error.code === "BAD_RESPONSE") {
      return {
        stage: "parse",
        code: error.code,
        providerCodes: codes,
        httpStatus: error.status,
        summary: `Payload/format · BAD_RESPONSE${error.status != null ? ` (HTTP ${error.status})` : ""}`,
      };
    }
    return {
      stage: "rate",
      code: error.code,
      providerCodes: codes,
      httpStatus: error.status,
      summary: joined
        ? `Rate API · ${joined}${error.status != null ? ` (HTTP ${error.status})` : ""}`
        : `Rate API · ${error.code}${error.status != null ? ` (HTTP ${error.status})` : ""}`,
    };
  }
  const msg = error instanceof Error ? error.message : "";
  if (/invalid_client/i.test(msg)) {
    return {
      stage: "oauth",
      code: "AUTH_FAILED",
      providerCodes: ["invalid_client"],
      httpStatus: null,
      summary: "OAuth blocker · invalid_client",
    };
  }
  return {
    stage: "unknown",
    code: "RATE_FAILED",
    providerCodes: [],
    httpStatus: null,
    summary: "Rate API · unexpected failure",
  };
}

/** Every FedEx Freight price for the shipment, cheapest first. Throws a typed error on any failure. */
export async function getFedExFreightRates(
  input: FedExRateInput,
  deps: FedExDeps = {},
): Promise<FedExFreightRate[]> {
  const config = readFedExFreightConfig(deps.env ?? process.env);
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  // Shipper must be the Freight account profile address (SHIPPER.ADDRESS.MISMATCH otherwise).
  const shipper: FedExPostalPlace = {
    city: config.shipper.city,
    stateOrProvinceCode: config.shipper.stateOrProvinceCode,
    postalCode: config.shipper.postalCode,
    countryCode: "US",
    residential: false,
    streetLines: config.shipper.streetLines,
  };
  const recipient = await resolveFedExPostalPlace(
    {
      zip: input.destZip,
      label: "Destination",
      city: input.destCity,
      state: input.destState,
      residential: input.destResidential ?? true,
    },
    doFetch,
  );
  const payload = JSON.stringify(
    buildFedExRateRequest(input, config, { shipper, recipient }),
  );
  const ratePath = resolveFedExFreightRatePath(config.environment);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const token = await getAccessToken(config, doFetch, now, deps.env ?? process.env);
    let response: Response;
    try {
      response = await doFetch(`${config.apiBase}${ratePath}`, {
        method: "POST",
        headers: fedexFreightApiHeaders({
          accessToken: token,
          xClientId: config.xClientId,
        }),
        body: payload,
        signal: AbortSignal.timeout(RATE_TIMEOUT_MS),
      });
    } catch (error) {
      if (isAbortLike(error)) {
        throw new FedExFreightError("TIMEOUT", "FedEx Freight rating timed out.");
      }
      throw new FedExFreightError("RATE_FAILED", "FedEx Freight rating could not reach FedEx.");
    }

    // A 401 means the cached token expired early or was revoked: sign in again, once.
    if (response.status === 401) {
      resetFedExTokenCache();
      if (attempt === 0) continue;
      throw new FedExFreightError("AUTH_FAILED", "FedEx Freight rejected a fresh token.", {
        status: 401,
        providerCodes: await providerCodesFrom(response),
      });
    }
    if (!response.ok) {
      throw new FedExFreightError(
        "RATE_FAILED",
        `FedEx Freight rating was refused (HTTP ${response.status}).`,
        { status: response.status, providerCodes: await providerCodesFrom(response) },
      );
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      void error;
      throw new FedExFreightError("BAD_RESPONSE", "FedEx Freight returned a non-JSON body.", {
        status: response.status,
      });
    }
    return parseFedExRateResponse(body, response.status);
  }

  // Unreachable: the second pass always returns or throws above. Kept so the type checker agrees.
  throw new FedExFreightError("AUTH_FAILED", "FedEx Freight rejected a fresh token.", {
    status: 401,
  });
}

export type FedExFreightQuote = {
  carrier: string;
  rate: number;
  days: number | null;
  serviceType: string;
};

/** The single cheapest FedEx Freight option. */
export async function getFedExFreightQuote(
  input: FedExRateInput,
  deps: FedExDeps = {},
): Promise<FedExFreightQuote> {
  const [cheapest] = await getFedExFreightRates(input, deps);
  if (!cheapest) {
    throw new FedExFreightError("BAD_RESPONSE", "FedEx Freight returned no usable price.");
  }
  return {
    carrier: FEDEX_FREIGHT_CARRIER_NAME,
    rate: cheapest.totalUsd,
    days: cheapest.transitDays,
    serviceType: cheapest.serviceType,
  };
}
