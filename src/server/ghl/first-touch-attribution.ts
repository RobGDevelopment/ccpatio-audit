/**
 * Phase 6 first-touch attribution SHADOW pass (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md ADR-6.3).
 *
 * Reads at most `ATTRIBUTION_SHADOW_MAX_CONTACTS` recent order mirrors, then reads each linked
 * CRM contact (GET only, through the existing rate-limited helper), classifies the first touch and
 * logs the verdict in `hub_attribution_shadow_log`.
 *
 * Guarantees:
 * - NEVER writes to the CRM: only `ghlGet` is imported (a static test pins this).
 * - `ALL_EO_MODE=log` (default): classification only, ZERO database writes. Rows are inserted only
 *   when the mode is exactly `live`, and even then nothing else changes.
 * - Evidence is booleans and hostnames only: never a click-ID value, a full URL or a raw payload.
 * - Before migration 0100 is applied the table probe answers `pending_migration` (cached `limit 0`
 *   probe, resolved outside any transaction) and nothing throws.
 * - Under `QA_EGRESS_BLOCK=1` the pass returns before any socket could open.
 */
import { desc, isNotNull } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ecommerce_order_mirrors, hub_attribution_shadow_log } from "@/server/db/schema";
import { describeRosterLoadFailure } from "@/server/ecommerce/roster-load-error";
import { asGhlRecord, ghlGet } from "@/server/ghl/private-api";
import { allEoMode, type AllEoMode } from "@/server/seo/all-eo-entity-graph";

export const ATTRIBUTION_SHADOW_MAX_CONTACTS = 50;

export type FirstTouchChannel =
  | "Google Ads"
  | "Google Business Profile"
  | "AI Assistant"
  | "Google Organic"
  | "Unverified Google"
  | "Direct / Other";

export const FIRST_TOUCH_CHANNELS: readonly FirstTouchChannel[] = [
  "Google Ads",
  "Google Business Profile",
  "AI Assistant",
  "Google Organic",
  "Unverified Google",
  "Direct / Other",
];

/** Subset of the CRM contact `attributionSource` keys (read-only). */
export interface GhlAttributionSource {
  gclid?: string | null;
  gbraid?: string | null;
  wbraid?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  referrer?: string | null;
  sessionSource?: string | null;
  medium?: string | null;
}

const AI_HOSTS = [
  "chatgpt.com", // hygiene-allow
  "chat.openai.com", // hygiene-allow
  "perplexity.ai",
  "claude.ai", // hygiene-allow
  "gemini.google.com", // hygiene-allow
  "copilot.microsoft.com", // hygiene-allow
] as const;

export function safeHost(raw: string | null | undefined): string | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  try {
    const host = new URL(value.includes("://") ? value : `https://${value}`).hostname.toLowerCase();
    return host || null;
  } catch {
    return null;
  }
}

export function classifyFirstTouch(
  src: GhlAttributionSource | null,
  staffSource: string | null,
): FirstTouchChannel {
  if (src) {
    if (src.gclid || src.gbraid || src.wbraid) return "Google Ads";
    const s = (src.utmSource ?? "").toLowerCase();
    const m = (src.utmMedium ?? src.medium ?? "").toLowerCase();
    if (s === "google" && ["cpc", "ppc", "paid", "ads", "pmax"].includes(m)) return "Google Ads";
    if (/(^|[^a-z])(gbp|gmb)([^a-z]|$)/.test(s) || m === "organic_local") return "Google Business Profile";
    const host = safeHost(src.referrer);
    if (host && AI_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return "AI Assistant";
    if (host && /(^|\.)google\.[a-z.]+$/i.test(host)) return "Google Organic";
  }
  return /google/i.test(staffSource ?? "") ? "Unverified Google" : "Direct / Other";
}

/** Text that looks like personal data (an email, a phone or other long digit run, a street line). */
const PII_LIKE = /@|\d[\d\s().-]{5,}\d|\b\d{1,6}\s+[a-z]+(?:\s+[a-z]+)?\s+(?:st|street|rd|road|ave|avenue|blvd|dr|drive|ln|lane|way|ct|court)\b/i;

/**
 * A short marketing label (`google`, `cpc`, `facebook ads`). Free text that looks like personal
 * data is dropped entirely, so a contact's email, phone or street never reaches the shadow log.
 */
export function label(raw: unknown, max = 40): string | null {
  if (typeof raw !== "string") return null;
  if (PII_LIKE.test(raw)) return null;
  const clean = raw.toLowerCase().replace(/[^a-z0-9 _.-]/g, "").replace(/\s+/g, " ").trim().slice(0, max);
  return clean || null;
}

export interface AttributionEvidence {
  hasClickId: boolean;
  utmSource: string | null;
  utmMedium: string | null;
  referrerHost: string | null;
}

/** Booleans and hostnames only. */
export function buildEvidence(src: GhlAttributionSource | null): AttributionEvidence {
  return {
    hasClickId: Boolean(src?.gclid || src?.gbraid || src?.wbraid),
    utmSource: label(src?.utmSource),
    utmMedium: label(src?.utmMedium ?? src?.medium),
    referrerHost: safeHost(src?.referrer),
  };
}

/** Pulls only the allow-listed keys out of an untrusted contact payload. */
export function readAttributionSource(contact: Record<string, unknown> | null): GhlAttributionSource | null {
  const raw = asGhlRecord(contact?.attributionSource) ?? asGhlRecord(contact?.lastAttributionSource);
  if (!raw) return null;
  const str = (k: string): string | null => (typeof raw[k] === "string" ? (raw[k] as string) : null);
  return {
    gclid: str("gclid"),
    gbraid: str("gbraid"),
    wbraid: str("wbraid"),
    utmSource: str("utmSource"),
    utmMedium: str("utmMedium"),
    utmCampaign: str("utmCampaign"),
    referrer: str("referrer"),
    sessionSource: str("sessionSource"),
    medium: str("medium"),
  };
}

/* -------------------------------------------------------------------------- */
/* Pre-migration probe (cached `limit 0`, outside any transaction)            */
/* -------------------------------------------------------------------------- */

type Db = ReturnType<typeof getDb>;
export type AttributionTableState = "ready" | "pending_migration" | "unavailable";

const PENDING_RECHECK_MS = 30_000;
let probeCache: { state: "ready" | "pending_migration"; at: number } | null = null;

export function resetAttributionProbeCacheForTests(): void {
  probeCache = null;
}

export async function probeAttributionTable(db: Db, now: number = Date.now()): Promise<AttributionTableState> {
  if (probeCache?.state === "ready") return "ready";
  if (probeCache?.state === "pending_migration" && now - probeCache.at < PENDING_RECHECK_MS) {
    return "pending_migration";
  }
  try {
    await db.select({ id: hub_attribution_shadow_log.id }).from(hub_attribution_shadow_log).limit(0);
    probeCache = { state: "ready", at: now };
    return "ready";
  } catch (error) {
    if (describeRosterLoadFailure(error).code === "schema_drift") {
      probeCache = { state: "pending_migration", at: now };
      return "pending_migration";
    }
    return "unavailable";
  }
}

/* -------------------------------------------------------------------------- */
/* Shadow pass                                                                */
/* -------------------------------------------------------------------------- */

export interface MirrorRef {
  wooOrderId: string;
  ghlContactId: string;
  ghlOpportunityId: string | null;
}

export interface ShadowRow {
  ghlContactId: string;
  ghlOpportunityId: string | null;
  wooOrderId: string | null;
  staffEnteredSource: string | null;
  classifiedChannel: FirstTouchChannel;
  evidence: AttributionEvidence;
  mode: AllEoMode;
}

export type ShadowPassResult =
  | { status: "skipped_qa_egress" }
  | { status: "pending_migration" }
  | { status: "unavailable" }
  | {
      status: "ok";
      mode: AllEoMode;
      evaluated: number;
      recorded: number;
      fetchFailures: number;
      byChannel: Partial<Record<FirstTouchChannel, number>>;
    };

export type ShadowPassDeps = {
  env?: Record<string, string | undefined>;
  db?: Db;
  loadMirrors?: () => Promise<MirrorRef[]>;
  fetchContact?: (contactId: string) => Promise<Record<string, unknown> | null>;
  insertRow?: (row: ShadowRow) => Promise<void>;
  probe?: () => Promise<AttributionTableState>;
};

const CONTACT_ID_PATTERN = /^[A-Za-z0-9_-]{4,64}$/;

async function loadRecentMirrors(db: Db): Promise<MirrorRef[]> {
  const rows = await db
    .select({
      wooOrderId: ecommerce_order_mirrors.woo_order_id,
      ghlContactId: ecommerce_order_mirrors.ghl_contact_id,
      ghlOpportunityId: ecommerce_order_mirrors.ghl_opportunity_id,
    })
    .from(ecommerce_order_mirrors)
    .where(isNotNull(ecommerce_order_mirrors.ghl_contact_id))
    .orderBy(desc(ecommerce_order_mirrors.created_at))
    .limit(ATTRIBUTION_SHADOW_MAX_CONTACTS);
  return rows
    .filter((r): r is typeof r & { ghlContactId: string } => Boolean(r.ghlContactId))
    .map((r) => ({ wooOrderId: r.wooOrderId, ghlContactId: r.ghlContactId, ghlOpportunityId: r.ghlOpportunityId }));
}

async function fetchContactReadOnly(contactId: string): Promise<Record<string, unknown> | null> {
  const res = await ghlGet(`/contacts/${encodeURIComponent(contactId)}`);
  if (!res.ok) return null;
  const body = asGhlRecord(res.body);
  return asGhlRecord(body?.contact) ?? body;
}

/** Pure: a contact payload → the row that would be logged. */
export function evaluateContact(ref: MirrorRef, contact: Record<string, unknown>, mode: AllEoMode): ShadowRow {
  const src = readAttributionSource(contact);
  // Classify on the raw staff text (in memory only); store only the PII-free label.
  const staffRaw = typeof contact.source === "string" ? contact.source.slice(0, 200) : null;
  return {
    ghlContactId: ref.ghlContactId,
    ghlOpportunityId: ref.ghlOpportunityId,
    wooOrderId: ref.wooOrderId,
    staffEnteredSource: label(contact.source, 60),
    classifiedChannel: classifyFirstTouch(src, staffRaw),
    evidence: buildEvidence(src),
    mode,
  };
}

export async function recordAttributionShadow(db: Db, row: ShadowRow): Promise<void> {
  await db
    .insert(hub_attribution_shadow_log)
    .values({
      ghl_contact_id: row.ghlContactId,
      ghl_opportunity_id: row.ghlOpportunityId,
      woo_order_id: row.wooOrderId,
      staff_entered_source: row.staffEnteredSource,
      classified_channel: row.classifiedChannel,
      evidence: row.evidence as unknown as Record<string, unknown>,
      mode: row.mode,
    })
    .onConflictDoNothing();
}

export async function runAttributionShadowPass(deps: ShadowPassDeps = {}): Promise<ShadowPassResult> {
  const env = deps.env ?? process.env;
  if (env.QA_EGRESS_BLOCK === "1") return { status: "skipped_qa_egress" };
  const mode = allEoMode(env);
  try {
    let dbHandle: Db | null = deps.db ?? null;
    const db = (): Db => (dbHandle ??= getDb());
    if (mode === "live") {
      const state = await (deps.probe ?? (() => probeAttributionTable(db())))();
      if (state === "pending_migration") return { status: "pending_migration" };
      if (state !== "ready") return { status: "unavailable" };
    }
    const mirrors = (await (deps.loadMirrors ?? (() => loadRecentMirrors(db())))())
      .filter((m) => CONTACT_ID_PATTERN.test(m.ghlContactId))
      .slice(0, ATTRIBUTION_SHADOW_MAX_CONTACTS);
    const byChannel: Partial<Record<FirstTouchChannel, number>> = {};
    let recorded = 0;
    let fetchFailures = 0;
    let evaluated = 0;
    for (const ref of mirrors) {
      const contact = await (deps.fetchContact ?? fetchContactReadOnly)(ref.ghlContactId);
      if (!contact) {
        fetchFailures += 1;
        continue;
      }
      const row = evaluateContact(ref, contact, mode);
      evaluated += 1;
      byChannel[row.classifiedChannel] = (byChannel[row.classifiedChannel] ?? 0) + 1;
      if (mode === "live") {
        await (deps.insertRow ?? ((r: ShadowRow) => recordAttributionShadow(db(), r)))(row);
        recorded += 1;
      }
    }
    return { status: "ok", mode, evaluated, recorded, fetchFailures, byChannel };
  } catch (error) {
    return describeRosterLoadFailure(error).code === "schema_drift"
      ? { status: "pending_migration" }
      : { status: "unavailable" };
  }
}
