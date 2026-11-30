/**
 * Arizona QBO GAAP Chart of Accounts catalog (ASC 606 / manufacturing).
 * Names are the canonical match keys used when seeding / resolving AccountRef IDs.
 */

export type ArizonaGaapAccountKey =
  | "unearnedRevenue"
  | "salesTaxPayable"
  | "undepositedFunds"
  | "inventoryRawMaterials"
  | "finishedGoodsInventory"
  | "productSales"
  | "shippingIncomeCarrier"
  | "factoryDeliveryTeamIncome"
  | "cogsMaterials"
  | "cogsOutboundLtl"
  | "cogsFactoryDelivery"
  | "merchantProcessingFees";

export type ArizonaGaapAccountSpec = {
  key: ArizonaGaapAccountKey;
  name: string;
  /** QBO Account.AccountType */
  accountType: string;
  /** QBO Account.AccountSubType */
  accountSubType: string;
  /** Alternate names accepted when matching an existing live CoA row. */
  aliases: readonly string[];
};

export const ARIZONA_GAAP_ACCOUNTS: readonly ArizonaGaapAccountSpec[] = [
  {
    key: "unearnedRevenue",
    name: "Unearned Revenue / Customer Deposits",
    accountType: "Other Current Liability",
    accountSubType: "OtherCurrentLiabilities",
    aliases: ["Customer Deposits", "Unearned Revenue", "Deferred Revenue"],
  },
  {
    key: "salesTaxPayable",
    name: "Sales Tax Payable",
    accountType: "Other Current Liability",
    accountSubType: "OtherCurrentLiabilities",
    aliases: ["Sales Tax Payable", "Arizona Sales Tax Payable"],
  },
  {
    key: "undepositedFunds",
    name: "Undeposited Funds (Clearing)",
    accountType: "Other Current Asset",
    accountSubType: "UndepositedFunds",
    aliases: ["Undeposited Funds", "Payments to Deposit"],
  },
  {
    key: "inventoryRawMaterials",
    name: "Inventory Asset — Raw Materials",
    accountType: "Other Current Asset",
    accountSubType: "Inventory",
    aliases: ["Inventory Asset - Raw Materials", "Raw Materials Inventory"],
  },
  {
    key: "finishedGoodsInventory",
    name: "Finished Goods Inventory",
    accountType: "Other Current Asset",
    accountSubType: "Inventory",
    aliases: ["Finished Goods", "Inventory Asset — Finished Goods"],
  },
  {
    key: "productSales",
    name: "Product Sales — Outdoor Furniture",
    accountType: "Income",
    accountSubType: "SalesOfProductIncome",
    aliases: ["Sales of Product Income", "Product Sales"],
  },
  {
    key: "shippingIncomeCarrier",
    name: "Shipping & Delivery Income — Carrier",
    accountType: "Income",
    accountSubType: "ServiceFeeIncome",
    aliases: ["Freight Income", "Shipping Income", "Delivery Income"],
  },
  {
    key: "factoryDeliveryTeamIncome",
    name: "Factory Delivery Team Income",
    accountType: "Income",
    accountSubType: "ServiceFeeIncome",
    aliases: ["Factory Delivery Income", "Fleet Delivery Income"],
  },
  {
    key: "cogsMaterials",
    name: "COGS — Materials & Manufacturing",
    accountType: "Cost of Goods Sold",
    accountSubType: "SuppliesMaterialsCogs",
    aliases: ["Cost of Goods Sold", "COGS Materials"],
  },
  {
    key: "cogsOutboundLtl",
    name: "COGS — Outbound LTL Freight",
    accountType: "Cost of Goods Sold",
    accountSubType: "ShippingFreightDeliveryCos",
    aliases: ["COGS Freight", "Outbound LTL Freight"],
  },
  {
    key: "cogsFactoryDelivery",
    name: "COGS — Factory Delivery Team",
    accountType: "Cost of Goods Sold",
    accountSubType: "OtherCostsOfServiceCos",
    aliases: ["COGS Factory Delivery", "Fleet Delivery COGS"],
  },
  {
    key: "merchantProcessingFees",
    name: "Merchant Processing Fees",
    accountType: "Expense",
    accountSubType: "BankCharges",
    aliases: ["Merchant Fees", "Payment Processing Fees"],
  },
] as const;

export const FACTORY_DELIVERY_CLASS_NAME = "Factory Delivery";

export type ArizonaGaapAccountRefs = Record<ArizonaGaapAccountKey, string>;

export type ArizonaGaapLedgerConfig = {
  realmId: string;
  accounts: ArizonaGaapAccountRefs;
  classes: {
    factoryDelivery: string | null;
  };
  seededAt: string;
};

export function emptyArizonaGaapAccountRefs(): ArizonaGaapAccountRefs {
  return {
    unearnedRevenue: "",
    salesTaxPayable: "",
    undepositedFunds: "",
    inventoryRawMaterials: "",
    finishedGoodsInventory: "",
    productSales: "",
    shippingIncomeCarrier: "",
    factoryDeliveryTeamIncome: "",
    cogsMaterials: "",
    cogsOutboundLtl: "",
    cogsFactoryDelivery: "",
    merchantProcessingFees: "",
  };
}

export function normalizeAccountName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[—–−]/g, "-")
    .replace(/\s+/g, " ");
}

export function matchAccountSpec(
  accounts: readonly { id: string; name: string; fullyQualifiedName?: string | null }[],
  spec: ArizonaGaapAccountSpec,
): { id: string; name: string } | null {
  const targets = [spec.name, ...spec.aliases].map(normalizeAccountName);
  for (const account of accounts) {
    const candidates = [account.name, account.fullyQualifiedName ?? ""]
      .filter(Boolean)
      .map(normalizeAccountName);
    if (candidates.some((c) => targets.includes(c))) {
      return { id: account.id, name: account.name };
    }
  }
  // Fuzzy contains for long FQN paths
  for (const account of accounts) {
    const hay = normalizeAccountName(
      `${account.name} ${account.fullyQualifiedName ?? ""}`,
    );
    if (targets.some((t) => t.length >= 8 && hay.includes(t))) {
      return { id: account.id, name: account.name };
    }
  }
  return null;
}
