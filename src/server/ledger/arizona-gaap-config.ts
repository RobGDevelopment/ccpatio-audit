/**
 * Persists Arizona QBO GAAP AccountRef IDs in Hub (`vendor_credentials`).
 * Never writes `.env*` — AccountRefs live in Supabase only.
 */
import { eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { vendor_credentials } from "@/server/db/schema";
import {
  emptyArizonaGaapAccountRefs,
  type ArizonaGaapAccountKey,
  type ArizonaGaapAccountRefs,
  type ArizonaGaapLedgerConfig,
} from "@/server/ledger/arizona-gaap-accounts";

export const ARIZONA_GAAP_LEDGER_CONFIG_SERVICE = "arizona_qbo_gaap_ledger_config";

let configOverrideForTest: ArizonaGaapLedgerConfig | null = null;

export function setArizonaGaapLedgerConfigOverrideForTest(
  config: ArizonaGaapLedgerConfig | null,
): void {
  configOverrideForTest = config ? structuredClone(config) : null;
}

function isNumericId(value: unknown): value is string {
  return typeof value === "string" && /^\d{1,20}$/.test(value.trim());
}

export function parseArizonaGaapLedgerConfig(
  raw: string | null | undefined,
): ArizonaGaapLedgerConfig | null {
  if (!raw?.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ArizonaGaapLedgerConfig>;
    if (!parsed || typeof parsed !== "object") return null;
    const realmId = typeof parsed.realmId === "string" ? parsed.realmId.trim() : "";
    if (!realmId) return null;
    const accounts = emptyArizonaGaapAccountRefs();
    const src = (parsed.accounts ?? {}) as Partial<ArizonaGaapAccountRefs>;
    for (const key of Object.keys(accounts) as ArizonaGaapAccountKey[]) {
      const id = src[key];
      if (isNumericId(id)) accounts[key] = id.trim();
    }
    return {
      realmId,
      accounts,
      classes: {
        factoryDelivery: isNumericId(parsed.classes?.factoryDelivery)
          ? parsed.classes!.factoryDelivery!.trim()
          : null,
      },
      seededAt: typeof parsed.seededAt === "string" ? parsed.seededAt : "",
    };
  } catch {
    return null;
  }
}

export async function loadArizonaGaapLedgerConfig(): Promise<ArizonaGaapLedgerConfig | null> {
  if (configOverrideForTest) return structuredClone(configOverrideForTest);
  const db = getDb();
  const [row] = await db
    .select({ encrypted_token: vendor_credentials.encrypted_token })
    .from(vendor_credentials)
    .where(eq(vendor_credentials.service_name, ARIZONA_GAAP_LEDGER_CONFIG_SERVICE))
    .limit(1);
  return parseArizonaGaapLedgerConfig(row?.encrypted_token);
}

export async function saveArizonaGaapLedgerConfig(
  config: ArizonaGaapLedgerConfig,
): Promise<ArizonaGaapLedgerConfig> {
  const payload = JSON.stringify(config);
  const db = getDb();
  const existing = await db
    .select({ id: vendor_credentials.id })
    .from(vendor_credentials)
    .where(eq(vendor_credentials.service_name, ARIZONA_GAAP_LEDGER_CONFIG_SERVICE))
    .limit(1);
  if (existing[0]?.id) {
    await db
      .update(vendor_credentials)
      .set({
        encrypted_token: payload,
        updated_at: new Date(),
        updated_by: null,
      })
      .where(eq(vendor_credentials.id, existing[0].id));
  } else {
    await db.insert(vendor_credentials).values({
      service_name: ARIZONA_GAAP_LEDGER_CONFIG_SERVICE,
      encrypted_token: payload,
      updated_by: null,
    });
  }
  if (configOverrideForTest) {
    configOverrideForTest = structuredClone(config);
  }
  return config;
}

export function arizonaGaapAccountsComplete(
  accounts: ArizonaGaapAccountRefs,
): boolean {
  return (Object.keys(accounts) as ArizonaGaapAccountKey[]).every((key) =>
    isNumericId(accounts[key]),
  );
}
