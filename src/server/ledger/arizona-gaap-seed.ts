/**
 * Seed missing Arizona GAAP accounts against the live connected QBO company,
 * then persist AccountRef IDs in Hub ledger config (vendor_credentials).
 * Does NOT modify .env* files.
 */
import {
  ARIZONA_GAAP_ACCOUNTS,
  FACTORY_DELIVERY_CLASS_NAME,
  emptyArizonaGaapAccountRefs,
  matchAccountSpec,
  type ArizonaGaapAccountKey,
  type ArizonaGaapAccountRefs,
  type ArizonaGaapLedgerConfig,
} from "@/server/ledger/arizona-gaap-accounts";
import {
  arizonaGaapAccountsComplete,
  loadArizonaGaapLedgerConfig,
  saveArizonaGaapLedgerConfig,
} from "@/server/ledger/arizona-gaap-config";
import {
  createQboAccount,
  createQboClass,
  fetchQboChartOfAccounts,
  fetchQboClasses,
  fetchQboCompanyInfo,
  type QboAccountSummary,
  type QboClassSummary,
} from "@/server/integrations/qbo/client";

export type ArizonaGaapSeedResult = {
  realmId: string;
  companyName: string;
  accounts: ArizonaGaapAccountRefs;
  createdAccountKeys: ArizonaGaapAccountKey[];
  reusedAccountKeys: ArizonaGaapAccountKey[];
  factoryDeliveryClassId: string | null;
  createdFactoryDeliveryClass: boolean;
  config: ArizonaGaapLedgerConfig;
};

export type ArizonaGaapSeedDeps = {
  companyInfo: typeof fetchQboCompanyInfo;
  chart: typeof fetchQboChartOfAccounts;
  classes: typeof fetchQboClasses;
  createAccount: typeof createQboAccount;
  createClass: typeof createQboClass;
  loadConfig: typeof loadArizonaGaapLedgerConfig;
  saveConfig: typeof saveArizonaGaapLedgerConfig;
  /** When false, never POST Account/Class — match-only (safe for dry runs). */
  createMissing?: boolean;
};

const defaultDeps: ArizonaGaapSeedDeps = {
  companyInfo: fetchQboCompanyInfo,
  chart: fetchQboChartOfAccounts,
  classes: fetchQboClasses,
  createAccount: createQboAccount,
  createClass: createQboClass,
  loadConfig: loadArizonaGaapLedgerConfig,
  saveConfig: saveArizonaGaapLedgerConfig,
  createMissing: true,
};

async function ensureClass(
  deps: ArizonaGaapSeedDeps,
  classes: QboClassSummary[],
): Promise<{ id: string | null; created: boolean }> {
  const existing =
    classes.find(
      (c) => c.name.trim().toLowerCase() === FACTORY_DELIVERY_CLASS_NAME.toLowerCase(),
    ) ??
    classes.find((c) =>
      `${c.name} ${c.fullyQualifiedName ?? ""}`
        .toLowerCase()
        .includes("factory delivery"),
    );
  if (existing) return { id: existing.id, created: false };
  if (deps.createMissing === false) return { id: null, created: false };
  try {
    const created = await deps.createClass(FACTORY_DELIVERY_CLASS_NAME);
    return { id: created.id, created: true };
  } catch {
    // Class tracking may be disabled on the company — soft-fail.
    return { id: null, created: false };
  }
}

/**
 * Query live CoA + Classes, create any missing GAAP accounts, persist Hub config.
 */
export async function seedArizonaGaapChartOfAccounts(
  deps: Partial<ArizonaGaapSeedDeps> = {},
): Promise<ArizonaGaapSeedResult> {
  const d: ArizonaGaapSeedDeps = { ...defaultDeps, ...deps };
  const info = await d.companyInfo();
  let chart = await d.chart();
  const classRows = await d.classes();

  const accounts = emptyArizonaGaapAccountRefs();
  const createdAccountKeys: ArizonaGaapAccountKey[] = [];
  const reusedAccountKeys: ArizonaGaapAccountKey[] = [];

  const prior = await d.loadConfig();
  if (prior?.realmId === info.realmId) {
    for (const key of Object.keys(accounts) as ArizonaGaapAccountKey[]) {
      const priorId = prior.accounts[key];
      if (/^\d{1,20}$/.test(priorId)) accounts[key] = priorId;
    }
  }

  for (const spec of ARIZONA_GAAP_ACCOUNTS) {
    if (/^\d{1,20}$/.test(accounts[spec.key])) {
      // Prefer live match to confirm prior id still exists; keep prior if gone.
      const live = chart.find((a) => a.id === accounts[spec.key]);
      if (live) {
        reusedAccountKeys.push(spec.key);
        continue;
      }
    }

    const matched = matchAccountSpec(chart, spec);
    if (matched) {
      accounts[spec.key] = matched.id;
      reusedAccountKeys.push(spec.key);
      continue;
    }

    if (d.createMissing === false) {
      continue;
    }

    const created = await d.createAccount({
      name: spec.name,
      accountType: spec.accountType,
      accountSubType: spec.accountSubType,
    });
    accounts[spec.key] = created.id;
    createdAccountKeys.push(spec.key);
    chart = [...chart, created];
  }

  const classResult = await ensureClass(d, classRows);

  const config: ArizonaGaapLedgerConfig = {
    realmId: info.realmId,
    accounts,
    classes: { factoryDelivery: classResult.id },
    seededAt: new Date().toISOString(),
  };

  if (!arizonaGaapAccountsComplete(accounts) && d.createMissing !== false) {
    const missing = (Object.keys(accounts) as ArizonaGaapAccountKey[]).filter(
      (k) => !/^\d{1,20}$/.test(accounts[k]),
    );
    throw new Error(
      `Arizona GAAP seed incomplete; missing AccountRef for: ${missing.join(", ")}`,
    );
  }

  const saved = await d.saveConfig(config);

  return {
    realmId: info.realmId,
    companyName: info.companyName,
    accounts: saved.accounts,
    createdAccountKeys,
    reusedAccountKeys,
    factoryDeliveryClassId: classResult.id,
    createdFactoryDeliveryClass: classResult.created,
    config: saved,
  };
}

/** Pure helper for tests: resolve refs from an in-memory chart without I/O. */
export function resolveArizonaGaapAccountsFromChart(
  chart: readonly {
    id: string;
    name: string;
    fullyQualifiedName?: string | null;
  }[],
): {
  accounts: ArizonaGaapAccountRefs;
  missing: ArizonaGaapAccountKey[];
} {
  const accounts = emptyArizonaGaapAccountRefs();
  const missing: ArizonaGaapAccountKey[] = [];
  for (const spec of ARIZONA_GAAP_ACCOUNTS) {
    const matched = matchAccountSpec(chart, spec);
    if (matched) accounts[spec.key] = matched.id;
    else missing.push(spec.key);
  }
  return { accounts, missing };
}
