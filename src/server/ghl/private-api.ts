import { logError, logStructured } from "@/lib/log/structured";

const GHL_API = "https://services.leadconnectorhq.com";
const GHL_VERSION = "2021-07-28";

/** Maximum number of attempts (initial + retries) for retryable HTTP errors (429/503). */
const GHL_MAX_ATTEMPTS = 3;
/** Base delay for exponential backoff (ms). */
const GHL_RETRY_BASE_MS = 1_000;
/** Hard ceiling on any single retry delay (ms). */
const GHL_RETRY_CEILING_MS = 30_000;

/**
 * Compute the delay before the next GHL retry.
 * Uses bounded exponential backoff with jitter, respecting a Retry-After header
 * when present. Exported for unit testing.
 *
 * @param attempt 0-based attempt index (0 = first retry)
 * @param retryAfterHeader raw Retry-After header value (seconds or HTTP-date)
 */
export function computeGhlRetryDelayMs(
  attempt: number,
  retryAfterHeader?: string | null,
): number {
  let delay = GHL_RETRY_BASE_MS * Math.pow(2, attempt);

  // Respect Retry-After header when present (integer seconds or HTTP-date).
  if (retryAfterHeader) {
    const seconds = Number(retryAfterHeader);
    if (Number.isFinite(seconds) && seconds > 0) {
      delay = Math.max(delay, seconds * 1_000);
    } else {
      const date = Date.parse(retryAfterHeader);
      if (!Number.isNaN(date)) {
        const wait = date - Date.now();
        if (wait > 0) delay = Math.max(delay, wait);
      }
    }
  }

  // Add jitter: ±25% of the computed delay.
  const jitter = delay * 0.25 * (Math.random() * 2 - 1);
  delay = Math.round(delay + jitter);

  return Math.max(0, Math.min(delay, GHL_RETRY_CEILING_MS));
}

/**
 * First path segment only (`/contacts/abc?query=jane@x.com` becomes `contacts`), so a log line
 * never carries an id, a search term or a customer email.
 */
function routeOf(path: string): string {
  const segment = path.split("?")[0]?.split("/").find((part) => part.length > 0) ?? "";
  return /^[A-Za-z0-9_-]{1,32}$/.test(segment) ? segment : "unknown";
}

export type GhlConfig = {
  token: string;
  locationId: string;
};

export function readGhlConfig(): GhlConfig | { error: string } {
  const token = process.env.GHL_PRIVATE_INTEGRATION_TOKEN?.trim() ?? "";
  const locationId = process.env.GHL_LOCATION_ID?.trim() ?? "";
  if (!token || !locationId) {
    return { error: "GoHighLevel private integration is not configured." };
  }
  return { token, locationId };
}

export function asGhlRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export type GhlResult =
  | {
      ok: true;
      body: unknown;
      locationId: string;
      /** Phase 1 F7: `X-RateLimit-Remaining` from GHL when sent (callers may pause on it). */
      rateLimitRemaining?: number | null;
    }
  | { ok: false; error: string };

/** Parse GHL's `X-RateLimit-Remaining` (or the daily variant); null when absent/odd. */
export function readGhlRateLimitRemaining(headers: Headers): number | null {
  const raw =
    headers.get("x-ratelimit-remaining") ?? headers.get("x-ratelimit-daily-remaining");
  if (raw == null || raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

async function ghlFetch(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  payload?: unknown,
): Promise<GhlResult> {
  const config = readGhlConfig();
  if ("error" in config) return { ok: false, error: config.error };

  const route = routeOf(path);

  for (let attempt = 0; attempt < GHL_MAX_ATTEMPTS; attempt++) {
    let response: Response;
    try {
      response = await fetch(`${GHL_API}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${config.token}`,
          Version: GHL_VERSION,
          Accept: "application/json",
          ...(payload !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: payload !== undefined ? JSON.stringify(payload) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      // Transport error on last attempt → give up.
      if (attempt === GHL_MAX_ATTEMPTS - 1) {
        const ref = logError("ghl-request-failed", error, { method, route });
        return { ok: false, error: `GoHighLevel request failed. Reference ${ref}.` };
      }
      // Transient transport error → retry.
      const delay = computeGhlRetryDelayMs(attempt);
      logStructured("warn", "ghl-transport-retry", { method, route, attempt, delayMs: delay });
      await new Promise((r) => setTimeout(r, delay));
      continue;
    }

    // Retryable HTTP status: 429 (rate-limited) or 503 (service unavailable).
    if ((response.status === 429 || response.status === 503) && attempt < GHL_MAX_ATTEMPTS - 1) {
      const retryAfter = response.headers.get("retry-after");
      const delay = computeGhlRetryDelayMs(attempt, retryAfter);
      logStructured("warn", "ghl-rate-limit-retry", {
        method,
        route,
        status: response.status,
        attempt,
        delayMs: delay,
        retryAfter: retryAfter ?? undefined,
      });
      await new Promise((r) => setTimeout(r, delay));
      continue;
    }

    const text = await response.text();
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text) as unknown;
      } catch (error) {
        const ref = logError("ghl-response-not-json", error, {
          method,
          route,
          status: response.status,
        });
        if (response.ok) {
          return { ok: false, error: `GoHighLevel returned an unreadable response. Reference ${ref}.` };
        }
      }
    }
    if (!response.ok) {
      logStructured("warn", "ghl-request-refused", { method, route, status: response.status });
      return { ok: false, error: `GoHighLevel returned ${response.status}.` };
    }
    const rateLimitRemaining = readGhlRateLimitRemaining(response.headers);
    return {
      ok: true,
      body,
      locationId: config.locationId,
      ...(rateLimitRemaining != null ? { rateLimitRemaining } : {}),
    };
  }

  // Should never reach here, but satisfy TypeScript.
  return { ok: false, error: "GoHighLevel request exhausted all retries." };
}

export function ghlGet(path: string): Promise<GhlResult> {
  return ghlFetch("GET", path);
}

export function ghlPost(path: string, body: unknown): Promise<GhlResult> {
  return ghlFetch("POST", path, body);
}

export function ghlPut(path: string, body: unknown): Promise<GhlResult> {
  return ghlFetch("PUT", path, body);
}

export function ghlDelete(path: string, body: unknown): Promise<GhlResult> {
  return ghlFetch("DELETE", path, body);
}

/**
 * Mirror a quote total onto the opportunity. The quote is never read back
 * from this value. Write scope is opportunities.write on the private token.
 */
export async function updateOpportunityValue(
  opportunityId: string,
  value: number,
  carrierName?: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const id = opportunityId.trim();
  if (!id) return { ok: false, error: "Opportunity id is required." };
  if (!Number.isFinite(value) || value < 0) {
    return { ok: false, error: "Opportunity value must be zero or greater." };
  }

  const loaded = await ghlGet(`/opportunities/${encodeURIComponent(id)}`);
  if (!loaded.ok) return { ok: false, error: loaded.error };
  const record = asGhlRecord(loaded.body);
  const opportunity = asGhlRecord(record?.opportunity) ?? record;
  const locationId =
    typeof opportunity?.locationId === "string" ? opportunity.locationId.trim() : "";
  if (locationId && locationId !== loaded.locationId) {
    return { ok: false, error: "That opportunity is in a different location." };
  }

  const payload: Record<string, unknown> = {
    monetaryValue: Number(value.toFixed(2)),
  };

  if (carrierName) {
    const currentName = typeof opportunity?.name === "string" ? opportunity.name : typeof opportunity?.contactName === "string" ? opportunity.contactName : "";
    const cleanName = currentName.replace(/\s*\[Quote-Frozen:.*?\]\s*/g, "");
    payload.name = `${cleanName} [Quote-Frozen: ${carrierName}]`.trim();
  }

  const updated = await ghlPut(`/opportunities/${encodeURIComponent(id)}`, payload);
  if (!updated.ok) return { ok: false, error: updated.error };
  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* Packet ghl-ecom-2 — typed Contact / Opportunity transport helpers          */
/* Domain orchestration (dedupe plan, tags, mirror upsert) lives in           */
/* `./ecom-order-upsert` to avoid a circular re-export graph.                 */
/* -------------------------------------------------------------------------- */

export type GhlContactSearchHit = {
  id: string;
  email: string | null;
  phone: string | null;
  assignedTo: string | null;
  source: string | null;
  tags: string[];
  firstName: string;
  lastName: string;
  name: string;
};

function textField(value: unknown): string {
  return typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();
}

function parseContactHit(row: Record<string, unknown>): GhlContactSearchHit | null {
  const id = textField(row.id);
  if (!id) return null;
  const tagsRaw = row.tags;
  const tags = Array.isArray(tagsRaw)
    ? tagsRaw.map((t) => textField(t)).filter(Boolean)
    : typeof tagsRaw === "string" && tagsRaw.trim()
      ? tagsRaw.split(",").map((t) => t.trim()).filter(Boolean)
      : [];
  return {
    id,
    email: textField(row.email).toLowerCase() || null,
    phone: textField(row.phone) || null,
    assignedTo: textField(row.assignedTo) || textField(row.assigned_to) || null,
    source: textField(row.source) || null,
    tags,
    firstName: textField(row.firstName) || textField(row.first_name),
    lastName: textField(row.lastName) || textField(row.last_name),
    name:
      textField(row.name) ||
      [textField(row.firstName) || textField(row.first_name), textField(row.lastName) || textField(row.last_name)]
        .filter(Boolean)
        .join(" "),
  };
}

function contactsFromBody(body: unknown): GhlContactSearchHit[] {
  const root = asGhlRecord(body);
  const list = Array.isArray(root?.contacts)
    ? root!.contacts
    : Array.isArray(body)
      ? body
      : [];
  return list
    .map((row) => {
      const rec = asGhlRecord(row);
      return rec ? parseContactHit(rec) : null;
    })
    .filter((c): c is GhlContactSearchHit => c !== null);
}

/** Search Contacts by query string (caller normalizes email / E.164). */
export async function searchGhlContactsByQuery(
  query: string,
  options?: { limit?: number },
): Promise<GhlResult & { contacts?: GhlContactSearchHit[] }> {
  const q = query.trim();
  if (!q) return { ok: true, body: { contacts: [] }, locationId: "", contacts: [] };
  const config = readGhlConfig();
  if ("error" in config) return { ok: false, error: config.error };
  const limit = options?.limit ?? 20;
  const path = `/contacts/?locationId=${encodeURIComponent(config.locationId)}&query=${encodeURIComponent(q)}&limit=${limit}`;
  const res = await ghlGet(path);
  if (!res.ok) return res;
  return { ...res, contacts: contactsFromBody(res.body) };
}

/** Create a Contact. Caller must omit assignedTo/source when preserving CRM ownership. */
export async function createGhlContactRaw(
  payload: Record<string, unknown>,
): Promise<GhlResult & { contact?: GhlContactSearchHit }> {
  const config = readGhlConfig();
  if ("error" in config) return { ok: false, error: config.error };
  const res = await ghlPost("/contacts/", { ...payload, locationId: config.locationId });
  if (!res.ok) return res;
  const root = asGhlRecord(res.body);
  const nested = asGhlRecord(root?.contact) ?? root;
  const contact = nested ? parseContactHit(nested) ?? undefined : undefined;
  return { ...res, contact };
}

/** Append tags only (never replaces the full tag set). */
export async function appendGhlContactTagsRaw(
  contactId: string,
  tags: readonly string[],
): Promise<GhlResult> {
  const id = contactId.trim();
  if (!id) return { ok: false, error: "Contact id is required." };
  if (tags.length === 0) {
    const config = readGhlConfig();
    if ("error" in config) return { ok: false, error: config.error };
    return { ok: true, body: {}, locationId: config.locationId };
  }
  return ghlPost(`/contacts/${encodeURIComponent(id)}/tags`, { tags: [...tags] });
}

/** Post an internal Contact note (showroom quote nurture uses this). */
export async function createGhlContactNoteRaw(
  contactId: string,
  body: string,
): Promise<GhlResult> {
  const id = contactId.trim();
  if (!id) return { ok: false, error: "Contact id is required." };
  return ghlPost(`/contacts/${encodeURIComponent(id)}/notes`, { body });
}

/** PUT blank contact fields only — reject ownership-sensitive keys. */
export async function updateGhlContactFieldsRaw(
  contactId: string,
  patch: Record<string, string>,
): Promise<GhlResult> {
  const id = contactId.trim();
  if (!id) return { ok: false, error: "Contact id is required." };
  if ("assignedTo" in patch || "source" in patch || "tags" in patch) {
    return { ok: false, error: "Refusing to overwrite assignedTo, source, or tags." };
  }
  return ghlPut(`/contacts/${encodeURIComponent(id)}`, patch);
}

export type GhlOpportunityUpsertPayload = {
  name: string;
  status?: string;
  pipelineId: string;
  pipelineStageId: string;
  monetaryValue: number;
  contactId: string;
  assignedTo?: string | null;
  customFields?: Array<{ id: string; field_value: string }>;
};

/** Create or update an Opportunity (E-Commerce pipeline only — caller enforces). */
export async function upsertGhlOpportunityRaw(input: {
  opportunityId?: string | null;
  payload: GhlOpportunityUpsertPayload;
}): Promise<GhlResult & { opportunityId?: string; created?: boolean }> {
  const config = readGhlConfig();
  if ("error" in config) return { ok: false, error: config.error };
  const body: Record<string, unknown> = {
    name: input.payload.name,
    status: input.payload.status ?? "open",
    pipelineId: input.payload.pipelineId,
    pipelineStageId: input.payload.pipelineStageId,
    monetaryValue: Number(input.payload.monetaryValue.toFixed(2)),
    contactId: input.payload.contactId,
    locationId: config.locationId,
  };
  if (input.payload.assignedTo?.trim()) body.assignedTo = input.payload.assignedTo.trim();
  if (input.payload.customFields?.length) body.customFields = input.payload.customFields;

  if (input.opportunityId?.trim()) {
    const id = input.opportunityId.trim();
    const updated = await ghlPut(`/opportunities/${encodeURIComponent(id)}`, body);
    if (!updated.ok) return updated;
    return { ...updated, opportunityId: id, created: false };
  }

  const created = await ghlPost("/opportunities/", body);
  if (!created.ok) return created;
  const root = asGhlRecord(created.body);
  const opp = asGhlRecord(root?.opportunity) ?? root;
  const id = textField(opp?.id);
  if (!id) return { ok: false, error: "GoHighLevel opportunity create returned no id." };
  return { ...created, opportunityId: id, created: true };
}
