/**
 * Encrypted in-portal WooCommerce REST API credential store backed by `vendor_credentials`
 * (`service_name = 'woocommerce_rest'`, `updated_by = null`).
 * Uses AES-256-GCM (`node:crypto`) so PrimeView/Mia/Rob can connect or rotate Woo keys
 * inside the portal without touching `.env*`.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { eq, isNotNull } from "drizzle-orm";
import {
  deriveDomainSeparatedHex,
  firstNonEmpty,
  SECRET_DOMAIN_VENDOR_CREDS,
} from "@/lib/secret-domains";
import { getDb } from "@/server/db/client";
import { channel_sync, sku_mappings, vendor_credentials } from "@/server/db/schema";

export const WOO_CREDENTIALS_SERVICE_NAME = "woocommerce_rest";
const CIPHER_PREFIX = "aes256gcm:v1";
const DB_CACHE_TTL_MS = 5_000;

export type WooStoredCredentials = {
  baseUrl: string;
  consumerKey: string;
  consumerSecret: string;
  updatedByEmail: string | null;
  updatedAt: string;
  hostSwitched?: boolean;
  previousHost?: string | null;
  nextHost?: string | null;
};

export type MaskedWooConnectionStatus = {
  configured: boolean;
  source: "portal_saved" | "env_default" | "unconfigured";
  baseUrl: string;
  host: string | null;
  maskedConsumerKey: string | null;
  hasSecret: boolean;
  updatedAt: string | null;
  updatedByEmail: string | null;
};

let cachedDbCredentials: WooStoredCredentials | null = null;
let cachedAtMs = 0;

export function clearWooCredentialsCache(): void {
  cachedDbCredentials = null;
  cachedAtMs = 0;
}

export function setCachedWooCredentialsOverrideForTest(
  creds: WooStoredCredentials | null,
): void {
  cachedDbCredentials = creds;
  cachedAtMs = creds ? Date.now() : 0;
}

export function getCachedWooCredentialsOverride(): WooStoredCredentials | null {
  if (!cachedDbCredentials) return null;
  if (!cachedDbCredentials.baseUrl || !cachedDbCredentials.consumerKey || !cachedDbCredentials.consumerSecret) {
    return null;
  }
  return cachedDbCredentials;
}

/**
 * Normalize Woo store URL to a clean origin (+ optional subdirectory install path).
 * Strips accidental `/wp-json/...`, `/wp-admin/...`, `/wc/v3/...`, trailing slashes,
 * and whitespace so REST probes never hit WC 404 from a pasted admin/REST URL.
 */
export function normalizeWooBaseUrl(rawUrl: string): string {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) return "";
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(withProto);
    let path = (u.pathname || "/")
      .replace(/\/wp-json(?:\/.*)?$/i, "")
      .replace(/\/wp-admin(?:\/.*)?$/i, "")
      .replace(/\/wc\/v[0-9]+(?:\/.*)?$/i, "")
      .replace(/\/index\.php$/i, "")
      .replace(/\/+$/, "");
    if (/\/(wp-content|wp-includes)(?:\/|$)/i.test(path)) {
      path = "";
    }
    const origin = `${u.protocol}//${u.host}`.replace(/\/+$/, "");
    return path && path !== "/" ? `${origin}${path}` : origin;
  } catch {
    return withProto
      .replace(/\/wp-json(?:\/.*)?$/i, "")
      .replace(/\/wp-admin(?:\/.*)?$/i, "")
      .replace(/\/wc\/v[0-9]+(?:\/.*)?$/i, "")
      .replace(/\/+$/, "");
  }
}

export function maskWooConsumerKey(key: string | null | undefined): string | null {
  const clean = (key ?? "").trim();
  if (!clean) return null;
  const tail = clean.length >= 4 ? clean.slice(-4) : clean;
  const prefix = /^ck_/i.test(clean)
    ? "ck_"
    : /^cs_/i.test(clean)
      ? "cs_"
      : clean.slice(0, Math.min(2, clean.length));
  return `${prefix}••••${tail}`;
}

/**
 * Prefer VENDOR_CREDENTIALS_KEY for new envelopes. Never prefer the raw GHL
 * URL embed key — use an HKDF subkey / ENCRYPTION_KEY as rotation fallback.
 */
export function resolveWooEncryptionPassphrase(
  env: NodeJS.Dict<string> = process.env,
): string {
  const dedicated = firstNonEmpty(env.VENDOR_CREDENTIALS_KEY, env.ENCRYPTION_KEY);
  if (dedicated) return dedicated;
  const embed = firstNonEmpty(env.GHL_EMBED_SECRET);
  if (embed) {
    return deriveDomainSeparatedHex(embed, SECRET_DOMAIN_VENDOR_CREDS);
  }
  const service = firstNonEmpty(env.SUPABASE_SERVICE_ROLE_KEY);
  if (service) return service;
  throw new Error(
    "Missing encryption key (VENDOR_CREDENTIALS_KEY / ENCRYPTION_KEY required; GHL_EMBED_SECRET HKDF fallback only).",
  );
}

/** Passphrases tried on decrypt during key rotation (dedicated → HKDF → legacy raw). */
export function resolveWooDecryptPassphrases(
  env: NodeJS.Dict<string> = process.env,
): string[] {
  const secrets: string[] = [];
  const push = (value: string) => {
    if (value && !secrets.includes(value)) secrets.push(value);
  };
  push(firstNonEmpty(env.VENDOR_CREDENTIALS_KEY));
  push(firstNonEmpty(env.ENCRYPTION_KEY));
  const embed = firstNonEmpty(env.GHL_EMBED_SECRET);
  if (embed) {
    push(deriveDomainSeparatedHex(embed, SECRET_DOMAIN_VENDOR_CREDS));
    // Legacy envelopes encrypted with the raw embed secret before domain separation.
    push(embed);
  }
  push(firstNonEmpty(env.SUPABASE_SERVICE_ROLE_KEY));
  return secrets;
}

function deriveAes256Key(passphrase: string): Buffer {
  return createHash("sha256").update(passphrase, "utf8").digest();
}

export function encryptWooCredentials(
  creds: WooStoredCredentials,
  passphrase: string = resolveWooEncryptionPassphrase(),
): string {
  const key = deriveAes256Key(passphrase);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const plaintext = JSON.stringify({
    baseUrl: normalizeWooBaseUrl(creds.baseUrl),
    consumerKey: creds.consumerKey.trim(),
    consumerSecret: creds.consumerSecret.trim(),
    updatedByEmail: creds.updatedByEmail ?? null,
    updatedAt: creds.updatedAt || new Date().toISOString(),
  });
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${CIPHER_PREFIX}:${iv.toString("base64")}:${tag.toString("base64")}:${ciphertext.toString("base64")}`;
}

function decryptWooCredentialsWithPassphrase(
  envelope: string,
  passphrase: string,
): WooStoredCredentials | null {
  const parts = (envelope ?? "").trim().split(":");
  if (parts.length !== 5) return null;
  const [alg, ver, ivB64, tagB64, dataB64] = parts;
  if (`${alg}:${ver}` !== CIPHER_PREFIX || !ivB64 || !tagB64 || !dataB64) return null;
  try {
    const key = deriveAes256Key(passphrase);
    const iv = Buffer.from(ivB64, "base64");
    const tag = Buffer.from(tagB64, "base64");
    const data = Buffer.from(dataB64, "base64");
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const json = Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
    const parsed = JSON.parse(json) as Partial<WooStoredCredentials>;
    const baseUrl = normalizeWooBaseUrl(parsed.baseUrl ?? "");
    const consumerKey = (parsed.consumerKey ?? "").trim();
    const consumerSecret = (parsed.consumerSecret ?? "").trim();
    if (!baseUrl || !consumerKey || !consumerSecret) return null;
    return {
      baseUrl,
      consumerKey,
      consumerSecret,
      updatedByEmail:
        typeof parsed.updatedByEmail === "string" ? parsed.updatedByEmail : null,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
    };
  } catch {
    return null;
  }
}

export function decryptWooCredentials(
  envelope: string,
  passphrase?: string | string[],
): WooStoredCredentials | null {
  const secrets = Array.isArray(passphrase)
    ? passphrase
    : passphrase
      ? [passphrase]
      : resolveWooDecryptPassphrases();
  for (const candidate of secrets) {
    if (!candidate) continue;
    const decoded = decryptWooCredentialsWithPassphrase(envelope, candidate);
    if (decoded) return decoded;
  }
  return null;
}

export async function loadWooCredentialsFromDbDirect(): Promise<WooStoredCredentials | null> {
  if (!process.env.POSTGRES_URL?.trim()) return null;
  try {
    const db = getDb();
    const [row] = await db
      .select({ encrypted_token: vendor_credentials.encrypted_token })
      .from(vendor_credentials)
      .where(eq(vendor_credentials.service_name, WOO_CREDENTIALS_SERVICE_NAME))
      .limit(1);
    if (!row?.encrypted_token) return null;
    return decryptWooCredentials(row.encrypted_token);
  } catch {
    return null;
  }
}

/**
 * Hydrate in-process 5s TTL cache from `vendor_credentials` so `resolveWooConnection()`
 * remains synchronous for all existing callers while preferring portal-saved DB keys.
 * Skipped when `POSTGRES_URL` is unset or under `process.env.VITEST` unless `force: true`.
 */
export async function hydrateWooConnectionFromDb(opts?: {
  force?: boolean;
}): Promise<WooStoredCredentials | null> {
  if (!opts?.force) {
    if (!process.env.POSTGRES_URL?.trim() || process.env.VITEST === "true") {
      return cachedDbCredentials;
    }
    if (Date.now() - cachedAtMs < DB_CACHE_TTL_MS && cachedAtMs > 0) {
      return cachedDbCredentials;
    }
  }
  const loaded = await loadWooCredentialsFromDbDirect();
  cachedDbCredentials = loaded;
  cachedAtMs = Date.now();
  return loaded;
}

export function normalizeWooHostname(rawUrlOrHost: string | null | undefined): string | null {
  const trimmed = (rawUrlOrHost ?? "").trim();
  if (!trimmed) return null;
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const host = new URL(withProto).host.trim().toLowerCase().replace(/^www\./, "");
    return host || null;
  } catch {
    const cleaned = trimmed
      .replace(/^https?:\/\//i, "")
      .split("/")[0]
      ?.trim()
      .toLowerCase()
      .replace(/^www\./, "");
    return cleaned || null;
  }
}

export function detectWooHostSwitch(
  previousUrlOrHost: string | null | undefined,
  nextUrlOrHost: string | null | undefined,
): { switched: boolean; previousHost: string | null; nextHost: string | null } {
  const previousHost = normalizeWooHostname(previousUrlOrHost);
  const nextHost = normalizeWooHostname(nextUrlOrHost);
  return {
    switched: Boolean(previousHost && nextHost && previousHost !== nextHost),
    previousHost,
    nextHost,
  };
}

export async function resetWooStoreMappingsOnHostSwitch(
  dbClient: Pick<ReturnType<typeof getDb>, "update" | "delete"> = getDb(),
): Promise<void> {
  await dbClient
    .update(sku_mappings)
    .set({ woo_product_id: null, updated_at: new Date() })
    .where(isNotNull(sku_mappings.woo_product_id));
  await dbClient
    .delete(channel_sync)
    .where(eq(channel_sync.channel, "woocommerce"));
}

export async function saveWooCredentialsToDb(input: {
  baseUrl: string;
  consumerKey: string;
  consumerSecret: string;
  updatedByEmail?: string | null;
}): Promise<WooStoredCredentials> {
  const baseUrl = normalizeWooBaseUrl(input.baseUrl);
  const consumerKey = input.consumerKey.trim();
  const consumerSecret = input.consumerSecret.trim();
  if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
    throw new Error("Enter a valid WooCommerce Store URL (e.g. https://ccpatio.com).");
  }
  if (!consumerKey) {
    throw new Error("REST Consumer Key (ck_...) is required.");
  }
  if (!consumerSecret) {
    throw new Error("REST Consumer Secret (cs_...) is required.");
  }
  const existingDbCreds = await loadWooCredentialsFromDbDirect();
  const previousBaseUrl =
    existingDbCreds?.baseUrl ||
    cachedDbCredentials?.baseUrl ||
    normalizeWooBaseUrl(process.env.WOOCOMMERCE_URL ?? "");
  const hostSwitch = detectWooHostSwitch(previousBaseUrl, baseUrl);

  const creds: WooStoredCredentials = {
    baseUrl,
    consumerKey,
    consumerSecret,
    updatedByEmail: input.updatedByEmail?.trim().toLowerCase() || null,
    updatedAt: new Date().toISOString(),
  };
  const encrypted = encryptWooCredentials(creds);
  const db = getDb();
  // updated_by is a nullable UUID FK to user_roles.id — NEVER write an email string into updated_by.
  await db
    .insert(vendor_credentials)
    .values({
      service_name: WOO_CREDENTIALS_SERVICE_NAME,
      encrypted_token: encrypted,
      updated_by: null,
    })
    .onConflictDoUpdate({
      target: vendor_credentials.service_name,
      set: {
        encrypted_token: encrypted,
        updated_by: null,
        updated_at: new Date(),
      },
    });
  if (hostSwitch.switched) {
    await resetWooStoreMappingsOnHostSwitch(db);
  }
  cachedDbCredentials = creds;
  cachedAtMs = Date.now();
  return {
    ...creds,
    hostSwitched: hostSwitch.switched,
    previousHost: hostSwitch.previousHost,
    nextHost: hostSwitch.nextHost,
  };
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).host || null;
  } catch {
    return url || null;
  }
}

export async function getMaskedWooConnectionStatus(): Promise<MaskedWooConnectionStatus> {
  const dbCreds = await hydrateWooConnectionFromDb();
  if (dbCreds) {
    return {
      configured: true,
      source: "portal_saved",
      baseUrl: dbCreds.baseUrl,
      host: hostOf(dbCreds.baseUrl),
      maskedConsumerKey: maskWooConsumerKey(dbCreds.consumerKey),
      hasSecret: Boolean(dbCreds.consumerSecret),
      updatedAt: dbCreds.updatedAt || null,
      updatedByEmail: dbCreds.updatedByEmail ?? null,
    };
  }
  const envUrl = normalizeWooBaseUrl(process.env.WOOCOMMERCE_URL ?? "");
  const envKey = (process.env.WOOCOMMERCE_CONSUMER_KEY ?? "").trim();
  const envSecret = (process.env.WOOCOMMERCE_CONSUMER_SECRET ?? "").trim();
  if (envUrl && envKey && envSecret) {
    return {
      configured: true,
      source: "env_default",
      baseUrl: envUrl,
      host: hostOf(envUrl),
      maskedConsumerKey: maskWooConsumerKey(envKey),
      hasSecret: true,
      updatedAt: null,
      updatedByEmail: null,
    };
  }
  return {
    configured: false,
    source: "unconfigured",
    baseUrl: envUrl,
    host: envUrl ? hostOf(envUrl) : null,
    maskedConsumerKey: null,
    hasSecret: false,
    updatedAt: null,
    updatedByEmail: null,
  };
}
