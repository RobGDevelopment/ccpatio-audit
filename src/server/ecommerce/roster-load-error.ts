/**
 * Operator-readable errors for the E-Commerce roster load on
 * `/embed/admin/master-catalog`.
 *
 * Pure module (no server imports): the Server Action uses
 * `describeRosterLoadFailure`, the client uses `rosterTransportErrorMessage`.
 *
 * Why this exists: when the roster Server Action throws, a production build
 * redacts the message and the client only sees
 * "Minified React error #441; visit https://react.dev/errors/441 ...", which is
 * what operators were shown during the 2026-12-01 outage. The action now
 * returns a structured failure, and anything that still reaches the client as a
 * thrown error is mapped to plain language here. The raw error is always
 * logged, never dropped.
 */

export type RosterLoadFailureCode =
  | "schema_drift"
  | "unauthorized"
  | "database_unavailable"
  | "unknown";

export type RosterLoadFailure = {
  code: RosterLoadFailureCode;
  /** Safe to show an operator. Contains no SQL, parameters or stack. */
  error: string;
};

/** Postgres: undefined_column, undefined_table. */
const SCHEMA_DRIFT_PG_CODES = new Set(["42703", "42P01"]);

/** Connection-level failures from postgres.js, Node sockets and Postgres itself. */
const CONNECTION_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "CONNECT_TIMEOUT",
  "CONNECTION_CLOSED",
  "CONNECTION_ENDED",
  "CONNECTION_DESTROYED",
  "53300", // too_many_connections
  "57P01", // admin_shutdown
  "57P03", // cannot_connect_now
]);

type ErrorLink = { code: string | null; message: string };

/** Walk `error.cause` (Drizzle wraps the Postgres error as the cause). */
function errorChain(err: unknown): ErrorLink[] {
  const chain: ErrorLink[] = [];
  const seen = new Set<unknown>();
  let current: unknown = err;
  while (current != null && !seen.has(current) && chain.length < 6) {
    seen.add(current);
    if (typeof current === "string") {
      chain.push({ code: null, message: current });
      break;
    }
    if (typeof current !== "object") break;
    const record = current as { code?: unknown; message?: unknown; cause?: unknown };
    chain.push({
      code: typeof record.code === "string" ? record.code : null,
      message: typeof record.message === "string" ? record.message : "",
    });
    current = record.cause;
  }
  return chain;
}

/**
 * Pull the object name out of a Postgres "does not exist" message, e.g.
 * `column "back_height" does not exist` or
 * `column ecommerce_listings.launch_phase does not exist`.
 * Returns only identifier characters, so nothing else from the message leaks.
 */
function missingObjectLabel(message: string): string | null {
  const match = message.match(
    /\b(column|relation)\s+"?([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)"?(?:\s+of relation\s+"?([A-Za-z_][A-Za-z0-9_]*)"?)?\s+does not exist/i,
  );
  if (!match) return null;
  const kind = match[1].toLowerCase() === "relation" ? "table" : "column";
  const name = match[3] ? `${match[3]}.${match[2]}` : match[2];
  return `${kind} ${name.slice(0, 80)}`;
}

/** Classify a server-side roster load failure. */
export function describeRosterLoadFailure(err: unknown): RosterLoadFailure {
  const chain = errorChain(err);

  const drift = chain.find((link) => link.code && SCHEMA_DRIFT_PG_CODES.has(link.code));
  if (drift) {
    const label = missingObjectLabel(drift.message);
    return {
      code: "schema_drift",
      error:
        `The Hub database is missing something this version needs` +
        `${label ? ` (${label})` : ""}. ` +
        `A database migration has not been applied. Retry will not fix this. ` +
        `Send this message to the developer.`,
    };
  }

  if (chain.some((link) => /unauthorized/i.test(link.message))) {
    return {
      code: "unauthorized",
      error:
        "Your Hub session has expired or is not authorized. Reload this page from GoHighLevel, then try again.",
    };
  }

  if (chain.some((link) => link.code && (CONNECTION_CODES.has(link.code) || link.code.startsWith("08")))) {
    return {
      code: "database_unavailable",
      error: "The Hub could not reach its database. This is usually temporary. Click Retry.",
    };
  }

  return {
    code: "unknown",
    error:
      "The server hit an unexpected error. Click Retry. If it keeps failing, tell the developer what time it happened.",
  };
}

/**
 * Plain-language text for an error thrown by the roster Server Action call
 * itself (network drop, HTTP 500, or a deploy that replaced the action).
 * Never echoes the raw message, which in production is a redacted React code.
 */
export function rosterTransportErrorMessage(err: unknown): string {
  const message =
    err instanceof Error ? err.message : typeof err === "string" ? err : "";

  if (/failed to find server action|was not found on the server/i.test(message)) {
    return "The Hub was just updated. Reload this page to get the new version.";
  }
  if (/failed to fetch|networkerror|load failed|network request failed|fetch failed/i.test(message)) {
    return "Could not reach the Hub. Check your connection, then click Retry.";
  }
  if (/unauthorized/i.test(message)) {
    return "Your Hub session has expired or is not authorized. Reload this page from GoHighLevel, then try again.";
  }
  return "The server could not complete the request. Click Retry. If it keeps failing, tell the developer what time it happened.";
}
