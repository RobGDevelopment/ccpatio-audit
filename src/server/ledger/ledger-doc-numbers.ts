/**
 * PR #13.1 QBO DocNumber scheme (PURE: no I/O, no env, no clock).
 *
 *   Woo deposit   WOO-DEP-<wooOrderId>        legacy: WOO-<wooOrderId>
 *   Woo fee       WOO-FEE-<wooOrderId>        legacy: WOO-<wooOrderId>-FEE
 *   Woo refund    WOO-RFD-<wooRefundId>
 *   Clover sale   CLV-PMT-<paymentId[0..13]>
 *   Clover refund CLV-RFD-<refundOrVoidId[0..13]>
 *
 * QBO caps DocNumber at 21 characters. Every builder asserts that instead of silently
 * truncating a Woo id (two orders must never collapse onto one DocNumber). Clover ids are
 * 13-char alphanumerics; anything longer is cut to 13 so the prefix always fits.
 * The `*Candidates` helpers list the new DocNumber first, then the pre-#13.1 one, so the
 * Layer-2 SOQL preflight adopts entries posted under either scheme.
 */

export const QBO_DOC_NUMBER_MAX = 21;
export const CLOVER_DOC_ID_MAX = 13;

export const LEDGER_DOC_PREFIX = {
  wooDeposit: "WOO-DEP-",
  wooFee: "WOO-FEE-",
  wooRefund: "WOO-RFD-",
  cloverPayment: "CLV-PMT-",
  cloverRefund: "CLV-RFD-",
} as const;

export class LedgerDocNumberError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LedgerDocNumberError";
  }
}

/** Throws when the DocNumber is empty or longer than QBO's 21 characters. Returns it trimmed. */
export function assertDocNumber(doc: string): string {
  const clean = typeof doc === "string" ? doc.trim() : "";
  if (clean.length === 0) throw new LedgerDocNumberError("DocNumber is empty.");
  if (clean.length > QBO_DOC_NUMBER_MAX) {
    throw new LedgerDocNumberError(`DocNumber "${clean}" is ${clean.length} chars (QBO max ${QBO_DOC_NUMBER_MAX}).`);
  }
  return clean;
}

function wooId(raw: string | number, label: string): string {
  const id = String(raw ?? "").trim();
  if (!/^\d{1,20}$/.test(id)) throw new LedgerDocNumberError(`${label} "${id}" must be a numeric Woo id.`);
  return id;
}

function cloverId(raw: string, label: string): string {
  const bare = String(raw ?? "")
    .trim()
    .replace(/^[PR]:/, "")
    .replace(/[^A-Za-z0-9]/g, "");
  if (!bare) throw new LedgerDocNumberError(`${label} is empty.`);
  return bare.slice(0, CLOVER_DOC_ID_MAX);
}

export function wooDepositDocNumber(wooOrderId: string | number): string {
  return assertDocNumber(`${LEDGER_DOC_PREFIX.wooDeposit}${wooId(wooOrderId, "wooOrderId")}`);
}

export function wooFeeDocNumber(wooOrderId: string | number): string {
  return assertDocNumber(`${LEDGER_DOC_PREFIX.wooFee}${wooId(wooOrderId, "wooOrderId")}`);
}

export function wooRefundDocNumber(wooRefundId: string | number): string {
  return assertDocNumber(`${LEDGER_DOC_PREFIX.wooRefund}${wooId(wooRefundId, "wooRefundId")}`);
}

export function cloverPaymentDocNumber(paymentId: string): string {
  return assertDocNumber(`${LEDGER_DOC_PREFIX.cloverPayment}${cloverId(paymentId, "Clover paymentId")}`);
}

export function cloverRefundDocNumber(refundOrVoidId: string): string {
  return assertDocNumber(`${LEDGER_DOC_PREFIX.cloverRefund}${cloverId(refundOrVoidId, "Clover refund/void id")}`);
}

/** `['WOO-DEP-<id>', 'WOO-<id>']` — new scheme first, legacy deposit DocNumber second. */
export function wooDepositDocNumberCandidates(wooOrderId: string | number): string[] {
  const id = wooId(wooOrderId, "wooOrderId");
  return [wooDepositDocNumber(id), assertDocNumber(`WOO-${id}`)];
}

/** `['WOO-FEE-<id>', 'WOO-<id>-FEE']` — new scheme first, legacy fee DocNumber second. */
export function wooFeeDocNumberCandidates(wooOrderId: string | number): string[] {
  const id = wooId(wooOrderId, "wooOrderId");
  return [wooFeeDocNumber(id), assertDocNumber(`WOO-${id}-FEE`)];
}

/** Woo order id from a new (`WOO-DEP-<id>`) or legacy (`WOO-<id>`) deposit DocNumber, else null. */
export function parseWooOrderIdFromDocNumber(doc: string): string | null {
  const match = /^WOO-(?:DEP-)?(\d{1,20})$/.exec(String(doc ?? "").trim());
  return match ? match[1] : null;
}
