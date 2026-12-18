/**
 * Pure integer-cent ASC 606 / Arizona GAAP JournalEntry builders.
 * No I/O. Money stays in safe integer cents until `toQboAmount`.
 */
import { qboRequestId } from "@/server/sre/idempotency";
import {
  qboAmountToCents,
  toQboAmount,
  type JournalEntryLine,
} from "@/server/ledger/customer-deposit";
import type { ArizonaGaapAccountRefs } from "@/server/ledger/arizona-gaap-accounts";
import type { FulfillmentCarrierMode } from "@/types/freight";

function assertAsc606Balanced(entry: Asc606JournalEntry): {
  debitCents: number;
  creditCents: number;
} {
  let debitCents = 0;
  let creditCents = 0;
  for (const row of entry.Line) {
    const cents = qboAmountToCents(row.Amount);
    if (row.JournalEntryLineDetail.PostingType === "Debit") debitCents += cents;
    else creditCents += cents;
  }
  if (debitCents <= 0 || debitCents !== creditCents) {
    throw new Error(
      `ASC606 JournalEntry is not balanced (debit ${debitCents} cents, credit ${creditCents} cents).`,
    );
  }
  return { debitCents, creditCents };
}

export const ASC606_LEGS = {
  orderCapture: "asc606_order_capture_je",
  moFinishedGoods: "asc606_mo_finished_goods_je",
  shipmentRecognition: "asc606_shipment_recognition_je",
  preShipmentRefund: "asc606_pre_shipment_refund_je",
} as const;

export type Asc606JournalEntry = {
  TxnDate: string;
  PrivateNote: string;
  DocNumber?: string;
  Line: JournalEntryLine[];
};

export type Asc606PostDecision = {
  outcome: "post";
  requestId: string;
  leg: string;
  body: Asc606JournalEntry;
  debitCents: number;
  creditCents: number;
};

export type Asc606SkipDecision = {
  outcome: "skip";
  reason: string;
};

export type Asc606Decision = Asc606PostDecision | Asc606SkipDecision;

function assertPositiveCents(cents: number, label: string): void {
  if (typeof cents !== "number" || !Number.isSafeInteger(cents) || cents <= 0) {
    throw new RangeError(`${label} must be a positive safe integer number of cents.`);
  }
}

function assertNonNegCents(cents: number, label: string): void {
  if (typeof cents !== "number" || !Number.isSafeInteger(cents) || cents < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer number of cents.`);
  }
}

function line(
  description: string,
  cents: number,
  posting: "Debit" | "Credit",
  accountId: string,
  opts?: {
    customerId?: string | null;
    classId?: string | null;
  },
): JournalEntryLine {
  const detail: JournalEntryLine["JournalEntryLineDetail"] = {
    PostingType: posting,
    AccountRef: { value: accountId },
  };
  if (opts?.customerId) {
    detail.Entity = { Type: "Customer", EntityRef: { value: opts.customerId } };
  }
  // ClassRef is supported by QBO JE lines; keep optional for factories without Classes.
  if (opts?.classId) {
    (detail as JournalEntryLine["JournalEntryLineDetail"] & {
      ClassRef?: { value: string };
    }).ClassRef = { value: opts.classId };
  }
  return {
    Description: description,
    Amount: toQboAmount(cents),
    DetailType: "JournalEntryLineDetail",
    JournalEntryLineDetail: detail,
  };
}

function finalize(
  leg: string,
  sagaKey: string,
  body: Asc606JournalEntry,
): Asc606PostDecision {
  const { debitCents, creditCents } = assertAsc606Balanced(body);
  return {
    outcome: "post",
    requestId: qboRequestId(sagaKey, leg),
    leg,
    body,
    debitCents,
    creditCents,
  };
}

/**
 * Order Capture / Deposit (Woo / Scottsdale GHL / Scottsdale Clover):
 * Debit Undeposited Funds; Credit Unearned Revenue + Sales Tax Payable.
 * Zero P&L revenue at deposit.
 */
export function buildArizonaOrderCaptureEntry(input: {
  sagaKey: string;
  txnDate: string;
  docNumber?: string;
  note: string;
  /** Merchandise + shipping cash portion (ex-tax). */
  unearnedCents: number;
  salesTaxCents: number;
  accounts: Pick<
    ArizonaGaapAccountRefs,
    "undepositedFunds" | "unearnedRevenue" | "salesTaxPayable"
  >;
  qboCustomerId?: string | null;
}): Asc606Decision {
  assertNonNegCents(input.unearnedCents, "unearnedCents");
  assertNonNegCents(input.salesTaxCents, "salesTaxCents");
  const total = input.unearnedCents + input.salesTaxCents;
  if (total <= 0) return { outcome: "skip", reason: "zero_capture_amount" };

  const lines: JournalEntryLine[] = [
    line(
      "Gateway clearing (deposit)",
      total,
      "Debit",
      input.accounts.undepositedFunds,
    ),
  ];
  if (input.unearnedCents > 0) {
    lines.push(
      line(
        "Unearned revenue / customer deposits",
        input.unearnedCents,
        "Credit",
        input.accounts.unearnedRevenue,
        { customerId: input.qboCustomerId },
      ),
    );
  }
  if (input.salesTaxCents > 0) {
    lines.push(
      line(
        "Sales tax payable",
        input.salesTaxCents,
        "Credit",
        input.accounts.salesTaxPayable,
      ),
    );
  }

  return finalize(ASC606_LEGS.orderCapture, input.sagaKey, {
    TxnDate: input.txnDate,
    PrivateNote: input.note,
    ...(input.docNumber ? { DocNumber: input.docNumber } : {}),
    Line: lines,
  });
}

/**
 * Katana MO Completion (Phoenix Factory):
 * Debit Finished Goods Inventory; Credit Inventory Asset — Raw Materials
 * for the exact manufacturing cost.
 */
export function buildKatanaMoFinishedGoodsEntry(input: {
  sagaKey: string;
  txnDate: string;
  note: string;
  manufacturingCostCents: number;
  accounts: Pick<
    ArizonaGaapAccountRefs,
    "finishedGoodsInventory" | "inventoryRawMaterials"
  >;
}): Asc606Decision {
  assertPositiveCents(input.manufacturingCostCents, "manufacturingCostCents");
  const cents = input.manufacturingCostCents;
  return finalize(ASC606_LEGS.moFinishedGoods, input.sagaKey, {
    TxnDate: input.txnDate,
    PrivateNote: input.note,
    Line: [
      line(
        "Finished goods from MO completion",
        cents,
        "Debit",
        input.accounts.finishedGoodsInventory,
      ),
      line(
        "Raw materials relieved to finished goods",
        cents,
        "Credit",
        input.accounts.inventoryRawMaterials,
      ),
    ],
  });
}

/**
 * Shipment / Delivery / Scottsdale Pickup recognition:
 *  - Reclass Customer Deposits → Product Sales (+ shipping income by carrier mode)
 *  - Debit COGS Materials; Credit Finished Goods for Katana MO cost
 *
 * PR-04: when `expectedCustomerDepositAccountId` is provided, asserts exact
 * equality against `accounts.unearnedRevenue` so an alias-matched Unearned or
 * Deferred Revenue account can never be debited.
 */
export function buildShipmentRecognitionEntry(input: {
  sagaKey: string;
  txnDate: string;
  docNumber?: string;
  note: string;
  productRevenueCents: number;
  shippingRevenueCents: number;
  manufacturingCostCents: number;
  fulfillmentCarrierMode: FulfillmentCarrierMode;
  accounts: Pick<
    ArizonaGaapAccountRefs,
    | "unearnedRevenue"
    | "productSales"
    | "shippingIncomeCarrier"
    | "factoryDeliveryTeamIncome"
    | "cogsMaterials"
    | "finishedGoodsInventory"
  >;
  /** PR-04: exact Customer Deposits QBO Account ID assertion (`QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID`). */
  expectedCustomerDepositAccountId?: string | null;
  qboCustomerId?: string | null;
  factoryDeliveryClassId?: string | null;
}): Asc606Decision {
  assertNonNegCents(input.productRevenueCents, "productRevenueCents");
  assertNonNegCents(input.shippingRevenueCents, "shippingRevenueCents");
  assertNonNegCents(input.manufacturingCostCents, "manufacturingCostCents");

  const unearnedRelease = input.productRevenueCents + input.shippingRevenueCents;
  if (unearnedRelease <= 0 && input.manufacturingCostCents <= 0) {
    return { outcome: "skip", reason: "nothing_to_recognize" };
  }

  if (unearnedRelease > 0 && input.expectedCustomerDepositAccountId !== undefined) {
    const expected = String(input.expectedCustomerDepositAccountId ?? "").trim();
    const resolved = String(input.accounts.unearnedRevenue ?? "").trim();
    if (!expected || resolved !== expected) {
      throw new Error(
        `PR-04 wrong_relief_account: shipment recognition debit account "${resolved || "unset"}" must exactly equal QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID "${expected || "unset"}".`,
      );
    }
  }

  const shippingAccount =
    input.fulfillmentCarrierMode === "FACTORY_DELIVERY_TEAM"
      ? input.accounts.factoryDeliveryTeamIncome
      : input.accounts.shippingIncomeCarrier;

  const classId =
    input.fulfillmentCarrierMode === "FACTORY_DELIVERY_TEAM"
      ? input.factoryDeliveryClassId ?? null
      : null;

  const lines: JournalEntryLine[] = [];

  if (unearnedRelease > 0) {
    lines.push(
      line(
        "Release customer deposits on delivery",
        unearnedRelease,
        "Debit",
        input.accounts.unearnedRevenue,
        { customerId: input.qboCustomerId },
      ),
    );
    if (input.productRevenueCents > 0) {
      lines.push(
        line(
          "Product sales — outdoor furniture",
          input.productRevenueCents,
          "Credit",
          input.accounts.productSales,
        ),
      );
    }
    if (input.shippingRevenueCents > 0) {
      lines.push(
        line(
          input.fulfillmentCarrierMode === "FACTORY_DELIVERY_TEAM"
            ? "Factory Delivery Team Income"
            : "Shipping & Delivery Income — Carrier",
          input.shippingRevenueCents,
          "Credit",
          shippingAccount,
          { classId },
        ),
      );
    }
  }

  if (input.manufacturingCostCents > 0) {
    lines.push(
      line(
        "COGS — materials & manufacturing",
        input.manufacturingCostCents,
        "Debit",
        input.accounts.cogsMaterials,
      ),
      line(
        "Relieve finished goods inventory",
        input.manufacturingCostCents,
        "Credit",
        input.accounts.finishedGoodsInventory,
      ),
    );
  }

  return finalize(ASC606_LEGS.shipmentRecognition, input.sagaKey, {
    TxnDate: input.txnDate,
    PrivateNote: input.note,
    ...(input.docNumber ? { DocNumber: input.docNumber } : {}),
    Line: lines,
  });
}

/**
 * Pre-shipment cancellation: reverse unearned (+ optional sales tax) against clearing.
 * Post-delivery returns use CreditMemo (handled separately by the worker).
 */
export function buildPreShipmentRefundEntry(input: {
  sagaKey: string;
  txnDate: string;
  note: string;
  unearnedCents: number;
  salesTaxCents: number;
  accounts: Pick<
    ArizonaGaapAccountRefs,
    "undepositedFunds" | "unearnedRevenue" | "salesTaxPayable"
  >;
  qboCustomerId?: string | null;
}): Asc606Decision {
  assertNonNegCents(input.unearnedCents, "unearnedCents");
  assertNonNegCents(input.salesTaxCents, "salesTaxCents");
  const total = input.unearnedCents + input.salesTaxCents;
  if (total <= 0) return { outcome: "skip", reason: "zero_refund_amount" };

  const lines: JournalEntryLine[] = [];
  if (input.unearnedCents > 0) {
    lines.push(
      line(
        "Reverse unearned revenue (pre-shipment cancel)",
        input.unearnedCents,
        "Debit",
        input.accounts.unearnedRevenue,
        { customerId: input.qboCustomerId },
      ),
    );
  }
  if (input.salesTaxCents > 0) {
    lines.push(
      line(
        "Reverse sales tax payable (pre-shipment cancel)",
        input.salesTaxCents,
        "Debit",
        input.accounts.salesTaxPayable,
      ),
    );
  }
  lines.push(
    line(
      "Refund clearing",
      total,
      "Credit",
      input.accounts.undepositedFunds,
    ),
  );

  return finalize(ASC606_LEGS.preShipmentRefund, input.sagaKey, {
    TxnDate: input.txnDate,
    PrivateNote: input.note,
    Line: lines,
  });
}

export type CreditMemoRoute = "pre_shipment_unearned" | "post_delivery_credit_memo";

/** Routes refunds: pre-shipment against Unearned; post-delivery via CreditMemo. */
export function routeRefundRecognition(input: {
  delivered: boolean;
}): CreditMemoRoute {
  return input.delivered ? "post_delivery_credit_memo" : "pre_shipment_unearned";
}
