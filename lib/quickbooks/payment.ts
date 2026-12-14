import type { QboInvoice } from "@/lib/quickbooks/client";

export type InvoicePaymentState = "paid" | "partial" | "unpaid";

export interface InvoicePayment {
  total: number;
  balance: number;
  state: InvoicePaymentState;
}

/**
 * Where an invoice stands, from its TotalAmt and Balance. An invoice with
 * nothing to pay (a zero total) counts as paid — there's nothing to wait for.
 */
export function invoicePayment(invoice: Pick<QboInvoice, "TotalAmt" | "Balance">): InvoicePayment {
  const total = invoice.TotalAmt ?? 0;
  const balance = invoice.Balance ?? total;
  const state: InvoicePaymentState = balance <= 0 ? "paid" : balance < total ? "partial" : "unpaid";
  return { total, balance, state };
}

/**
 * An imported order waits off the production board until the customer has
 * paid something — any payment, a deposit included, puts it on the board.
 */
export function isAwaitingPayment(payment: InvoicePayment): boolean {
  return payment.state === "unpaid" && payment.total > 0;
}

/** The order's one-line note about its invoice, e.g. "QuickBooks invoice #2881: PARTLY PAID — balance KWD 119". */
export function paymentNoteLine(docNumber: string, payment: InvoicePayment, currency = "KWD"): string {
  const state =
    payment.state === "paid"
      ? "PAID"
      : payment.state === "partial"
        ? `PARTLY PAID — balance ${currency} ${payment.balance}`
        : `NOT PAID — balance ${currency} ${payment.balance}`;
  return `QuickBooks invoice #${docNumber}: ${state}`;
}

const PAYMENT_LINE = /^QuickBooks invoice #[^\n]*$/m;

/**
 * Swaps the invoice line in an order's notes for an updated one, leaving
 * anything a manager added around it alone. Notes with no invoice line get
 * it prepended.
 */
export function replacePaymentNote(notes: string | null, line: string): string {
  if (!notes?.trim()) return line;
  return PAYMENT_LINE.test(notes) ? notes.replace(PAYMENT_LINE, line) : `${line}\n${notes}`;
}
