/**
 * Phase 0a — Website Push Lock (docs/PHONE_FIRST_APP_BUILD_PLAN.md §2 Trap 3, F5).
 *
 * One gate for every WooCommerce catalog write (product PUT/POST/DELETE, variation batch,
 * MDM upsert). Writes are allowed only when ALL of these hold:
 *   - CATALOG_PUBLISH_MODE === "live"
 *   - WOO_CATALOG_PUBLISH_MODE === "live"
 *   - QA_EGRESS_BLOCK !== "1"   (the isolated :3105 QA server can never publish)
 *
 * Anything else is "practice": callers return a Practice result before any network I/O and
 * write no `channel_sync` success rows. Unset / garbage values fail closed to practice.
 *
 * Deliberately does NOT read `getLedgerMode("woo")` / WOO_LEDGER_MODE / DOWNSTREAM_MUTATIONS:
 * those govern the order ledger, not the storefront catalog.
 */

export type CatalogWriteDecision =
  | { allowed: true; mode: "live"; reasons: [] }
  | { allowed: false; mode: "practice"; reasons: CatalogPracticeReason[] };

export type CatalogPracticeReason =
  | "CATALOG_PUBLISH_MODE_NOT_LIVE"
  | "WOO_CATALOG_PUBLISH_MODE_NOT_LIVE"
  | "QA_EGRESS_BLOCK";

/** Plain-English message shown when a publish is refused in Practice mode. */
export const CATALOG_PRACTICE_MESSAGE =
  "Practice mode: website publishing is locked, so nothing was sent to the website. " +
  "An owner must set both catalog publish switches to live to publish.";

type EnvLike = Record<string, string | undefined>;

function isLive(raw: string | undefined): boolean {
  return raw?.trim().toLowerCase() === "live";
}

/** Returns the catalog write decision. Pure: reads only the three switches. */
export function assertCatalogWriteAllowed(env: EnvLike = process.env): CatalogWriteDecision {
  const reasons: CatalogPracticeReason[] = [];
  if (!isLive(env.CATALOG_PUBLISH_MODE)) reasons.push("CATALOG_PUBLISH_MODE_NOT_LIVE");
  if (!isLive(env.WOO_CATALOG_PUBLISH_MODE)) reasons.push("WOO_CATALOG_PUBLISH_MODE_NOT_LIVE");
  if (env.QA_EGRESS_BLOCK?.trim() === "1") reasons.push("QA_EGRESS_BLOCK");
  if (reasons.length === 0) return { allowed: true, mode: "live", reasons: [] };
  return { allowed: false, mode: "practice", reasons };
}

/** Thrown by the HTTP chokepoints when a catalog write is attempted in Practice mode. */
export class CatalogPracticeModeError extends Error {
  readonly practice = true as const;
  readonly reasons: CatalogPracticeReason[];

  constructor(context: string, reasons: CatalogPracticeReason[]) {
    super(`${CATALOG_PRACTICE_MESSAGE} (${context}; ${reasons.join(", ")})`);
    this.name = "CatalogPracticeModeError";
    this.reasons = reasons;
  }
}

/** True for HTTP methods that change WooCommerce data. */
export function isMutatingHttpMethod(method: string | undefined): boolean {
  const m = (method ?? "GET").trim().toUpperCase();
  return m !== "GET" && m !== "HEAD" && m !== "OPTIONS";
}

/**
 * True when a `/wp-json/wc/v3` path is a catalog product resource (products, variations,
 * variation batch, product attributes/terms/categories). Store settings, shipping zones,
 * orders and webhooks are out of scope for the catalog lock.
 */
export function isWooCatalogProductPath(pathname: string): boolean {
  const path = pathname.split("?")[0]?.trim().toLowerCase() ?? "";
  return path === "/products" || path.startsWith("/products/");
}

/**
 * HTTP chokepoint guard: throws CatalogPracticeModeError for a mutating catalog request
 * in Practice mode. GETs always pass (reads are safe and needed for previews).
 */
export function guardWooCatalogHttpWrite(
  pathname: string,
  method: string | undefined,
  env: EnvLike = process.env,
): void {
  if (!isMutatingHttpMethod(method) || !isWooCatalogProductPath(pathname)) return;
  const decision = assertCatalogWriteAllowed(env);
  if (!decision.allowed) {
    throw new CatalogPracticeModeError(
      `${(method ?? "GET").toUpperCase()} ${pathname.split("?")[0]}`,
      decision.reasons,
    );
  }
}
