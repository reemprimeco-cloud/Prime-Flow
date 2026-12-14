import { describe, expect, it } from "vitest";

import { invoicePayment, isAwaitingPayment, paymentNoteLine, replacePaymentNote } from "./payment";

describe("invoicePayment", () => {
  it("reads paid, partly paid and unpaid from total and balance", () => {
    expect(invoicePayment({ TotalAmt: 238, Balance: 0 }).state).toBe("paid");
    expect(invoicePayment({ TotalAmt: 238, Balance: 119 }).state).toBe("partial");
    expect(invoicePayment({ TotalAmt: 238, Balance: 238 }).state).toBe("unpaid");
  });

  it("treats a missing balance as nothing paid, and a zero-total invoice as paid", () => {
    expect(invoicePayment({ TotalAmt: 50 })).toEqual({ total: 50, balance: 50, state: "unpaid" });
    expect(invoicePayment({ TotalAmt: 0, Balance: 0 }).state).toBe("paid");
  });
});

describe("isAwaitingPayment", () => {
  it("holds an order back only while nothing at all has been paid", () => {
    expect(isAwaitingPayment(invoicePayment({ TotalAmt: 238, Balance: 238 }))).toBe(true);
    expect(isAwaitingPayment(invoicePayment({ TotalAmt: 238, Balance: 200 }))).toBe(false); // a deposit is enough
    expect(isAwaitingPayment(invoicePayment({ TotalAmt: 238, Balance: 0 }))).toBe(false);
    expect(isAwaitingPayment(invoicePayment({ TotalAmt: 0, Balance: 0 }))).toBe(false);
  });
});

describe("payment note", () => {
  it("states the invoice's payment in one line", () => {
    expect(paymentNoteLine("2881", invoicePayment({ TotalAmt: 238, Balance: 238 }))).toBe(
      "QuickBooks invoice #2881: NOT PAID — balance KWD 238"
    );
    expect(paymentNoteLine("2881", invoicePayment({ TotalAmt: 238, Balance: 119 }))).toBe(
      "QuickBooks invoice #2881: PARTLY PAID — balance KWD 119"
    );
    expect(paymentNoteLine("2881", invoicePayment({ TotalAmt: 238, Balance: 0 }))).toBe("QuickBooks invoice #2881: PAID");
  });

  it("replaces only the invoice line, keeping what a manager wrote", () => {
    const notes = "Rush — customer collects at 5\nQuickBooks invoice #2881: NOT PAID — balance KWD 238\nCall before printing";
    expect(replacePaymentNote(notes, "QuickBooks invoice #2881: PAID")).toBe(
      "Rush — customer collects at 5\nQuickBooks invoice #2881: PAID\nCall before printing"
    );
  });

  it("adds the line when the notes don't have one", () => {
    expect(replacePaymentNote(null, "QuickBooks invoice #1: PAID")).toBe("QuickBooks invoice #1: PAID");
    expect(replacePaymentNote("Gift wrap", "QuickBooks invoice #1: PAID")).toBe("QuickBooks invoice #1: PAID\nGift wrap");
  });
});
