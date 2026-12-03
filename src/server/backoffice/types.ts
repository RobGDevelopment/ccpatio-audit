/** Institutional YoY proforma + burn-rate types (read-only modeling). */

export const BACKOFFICE_ALLOWED_EMAIL = "rjg.cal@gmail.com";

export const MONTH_LABELS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export type MonthIndex = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;

export type RevenueChannelKey =
  | "ecommerce"
  | "showroom_mto"
  | "freight_addons"
  | "discounts_refunds"
  | "other";

export type OpexCategoryKey =
  | "payroll_benefits"
  | "occupancy"
  | "marketing_ads"
  | "software_integrations"
  | "ga"
  | "other";

export type CogsCategoryKey =
  | "aluminum_materials"
  | "sunbrella_ultraleather_dekton"
  | "direct_shop_labor"
  | "freight_in"
  | "other";

export type MonthlyActual = {
  year: number;
  month: MonthIndex;
  label: string;
  revenueByChannel: Record<RevenueChannelKey, number>;
  totalRevenue: number;
  cogsByCategory: Record<CogsCategoryKey, number>;
  totalCogs: number;
  grossMargin: number;
  grossMarginPct: number;
  opexByCategory: Record<OpexCategoryKey, number>;
  totalOpex: number;
  ebitda: number;
  netIncome: number;
  workingCapitalDelta: number;
  /** Operating cash burn/generation excluding ASC 606 customer deposit inflows. */
  operatingCashBurn: number;
  /** Unearned deposit cash inflows (liability) — excluded from free-cash burn. */
  customerDepositInflow: number;
  /** Net of operating cash only (deposits already excluded). Negative = burn. */
  netCashBurn: number;
  cashBalance: number;
  customerDepositLiability: number;
  freeCashFlow: number;
  isProforma: boolean;
};

export type BurnRateSnapshot = {
  currentMonthNetBurn: number;
  trailing3MonthAvgBurn: number;
  trailing6MonthAvgBurn: number;
  grossCashBurn: number;
  cashOnHand: number;
  customerDepositLiability: number;
  /** Months of runway from cash / avg burn; null when not burning. */
  monthsRunway: number | null;
  depositExcludedFromFreeCash: true;
};

export type ProformaAssumptions = {
  revenueGrowthRate: number;
  grossMarginPct: number;
  opexGrowthRate: number;
  workingCapitalPctOfRevenue: number;
};

export const DEFAULT_PROFORMA_ASSUMPTIONS: ProformaAssumptions = {
  revenueGrowthRate: 0.12,
  grossMarginPct: 0.42,
  opexGrowthRate: 0.08,
  workingCapitalPctOfRevenue: 0.05,
};

export type YearMatrix = {
  year: number;
  kind: "actual" | "ytd" | "proforma";
  months: MonthlyActual[];
  totals: Omit<MonthlyActual, "year" | "month" | "label" | "isProforma">;
};

export type YoYVariance = {
  yearA: number;
  yearB: number;
  revenuePct: number | null;
  cogsPct: number | null;
  opexPct: number | null;
  ebitdaPct: number | null;
  netIncomePct: number | null;
  netBurnPct: number | null;
};

export type AccountLineItem = {
  accountId?: string;
  accountName: string;
  section: "revenue" | "cogs" | "opex" | "other";
  channelOrCategory: string;
  monthly: number[]; // length 12
  annual: number;
};

export type ProformaPackage = {
  generatedAt: string;
  companyName: string | null;
  realmId: string | null;
  years: YearMatrix[];
  yoy: YoYVariance[];
  burn: BurnRateSnapshot;
  kpis: {
    ttmRevenue: number;
    grossMarginPct: number;
    monthlyNetBurn: number;
    trailing3MonthAvgBurn: number;
    trailing6MonthAvgBurn: number;
    cashOnHand: number;
    asc606DepositLiability: number;
    ebitda: number;
  };
  accountLines: AccountLineItem[];
  dataQuality: DataQualityNote[];
  assumptions: ProformaAssumptions;
};

export type DataQualityNote = {
  severity: "info" | "warn" | "critical";
  code: string;
  message: string;
};

export type QboReportColumn = {
  title: string;
  year?: number;
  month?: MonthIndex;
};

export type QboNormalizedRow = {
  group: string;
  accountName: string;
  accountId?: string;
  values: number[]; // aligned to columns
};

export type QboNormalizedReport = {
  reportName: string;
  startDate: string;
  endDate: string;
  columns: QboReportColumn[];
  rows: QboNormalizedRow[];
  fetchedAt: string;
};

export type BackofficeAccessDecision =
  | { allowed: true; email: string; aal: "aal1" | "aal2"; needsMfa: boolean; hasTotpFactor: boolean }
  | {
      allowed: false;
      reason: "unauthenticated" | "email_denied" | "aal_required";
      email: string | null;
      aal: "aal1" | "aal2" | null;
      hasTotpFactor: boolean;
    };
