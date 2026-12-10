/**
 * READ-ONLY QuickBooks Online Item query for weatherproof furniture covers
 * (Wave 3A `ADD-PRO-COV` staging). Issues GET `/query` only — never POSTs to QBO.
 *
 * Kept separate from `client.ts` so the cover staging path never widens the
 * ledger client's surface; it reuses the shared mutex-serialized token refresh.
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
  type QboFetchDeps,
} from "@/server/integrations/qbo/token-refresh";

export type QboCoverItem = {
  id: string;
  name: string;
  sku: string | null;
  description: string | null;
  unitPrice: number | null;
  active: boolean;
  type: string | null;
};

const PAGE_SIZE = 1000;
const MAX_PAGES = 20;

/** Cover-ish Item (name / SKU / description mentions a cover). */
export function isCoverLikeItem(item: Pick<QboCoverItem, "name" | "sku" | "description">): boolean {
  const hay = `${item.name} ${item.sku ?? ""} ${item.description ?? ""}`;
  return /\bcovers?\b|\bCOV-|protective/i.test(hay);
}

function toItem(raw: Record<string, unknown>): QboCoverItem | null {
  const id = typeof raw.Id === "string" ? raw.Id.trim() : "";
  if (!/^\d+$/.test(id)) return null;
  const price = Number(raw.UnitPrice);
  return {
    id,
    name: typeof raw.Name === "string" ? raw.Name.trim() : "",
    sku: typeof raw.Sku === "string" && raw.Sku.trim() ? raw.Sku.trim() : null,
    description:
      typeof raw.Description === "string" && raw.Description.trim() ? raw.Description.trim() : null,
    unitPrice: Number.isFinite(price) ? Math.round(price * 100) / 100 : null,
    active: raw.Active !== false,
    type: typeof raw.Type === "string" ? raw.Type : null,
  };
}

async function readRealmId(): Promise<string> {
  const env = getQboEnvironment();
  const targetId = getQboTokenId(env);
  const db = getDb();
  let [row] = await db
    .select({ realm_id: qbo_auth_tokens.realm_id })
    .from(qbo_auth_tokens)
    .where(eq(qbo_auth_tokens.id, targetId));
  if (!row?.realm_id && !targetId) {
    [row] = await db
      .select({ realm_id: qbo_auth_tokens.realm_id })
      .from(qbo_auth_tokens)
      .where(eq(qbo_auth_tokens.id, true));
  }
  const realm = stripEnvQuotes(row?.realm_id ?? undefined);
  if (!realm) throw new Error(`Missing QBO Realm ID for environment "${env}".`);
  return realm;
}

/** Every cover-like QBO Item (paged GET `/query`; read-only). */
export async function fetchQboCoverItemsReadOnly(deps?: QboFetchDeps): Promise<QboCoverItem[]> {
  const env = getQboEnvironment();
  const fetchDeps =
    deps ??
    createDefaultQboFetchDeps({ env, targetId: getQboTokenId(env), baseUrl: getQboBaseUrl() });
  const realmId = await readRealmId();
  const out: QboCoverItem[] = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const query = `SELECT * FROM Item STARTPOSITION ${page * PAGE_SIZE + 1} MAXRESULTS ${PAGE_SIZE}`;
    const res = (await qboFetchWithRefresh(
      `/v3/company/${encodeURIComponent(realmId)}/query?query=${encodeURIComponent(query)}&minorversion=75`,
      { method: "GET" },
      fetchDeps,
    )) as { QueryResponse?: { Item?: Array<Record<string, unknown>> } };
    const rows = Array.isArray(res?.QueryResponse?.Item) ? res.QueryResponse.Item : [];
    for (const raw of rows) {
      const item = toItem(raw);
      if (item && isCoverLikeItem(item)) out.push(item);
    }
    if (rows.length < PAGE_SIZE) break;
  }
  return out;
}
