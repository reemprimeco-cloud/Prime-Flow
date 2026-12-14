import { describe, expect, it } from "vitest";

import { createOrderRequestSchema } from "./order-request";

const item = { product: "business_card", size: "9×5.5 سم", quantity: 100, notes: "" };
const base = { customerName: "Sara", items: [item], fulfillmentType: "pickup" as const };

function mobile(value: string) {
  const result = createOrderRequestSchema("ar").safeParse({ ...base, customerMobile: value });
  return result.success ? result.data.customerMobile : null;
}

function parse(overrides: Record<string, unknown>, lang: "ar" | "en" = "ar") {
  return createOrderRequestSchema(lang).safeParse({ ...base, customerMobile: "5000 1111", ...overrides });
}

describe("order request mobile number", () => {
  it("accepts every way a phone keyboard gives a Kuwait number, stored as +965 and 8 digits", () => {
    for (const typed of ["50001111", "5000 1111", "+965 5000 1111", "+96550001111", "0096550001111", "965-5000-1111"]) {
      expect(mobile(typed)).toBe("+96550001111");
    }
  });

  it("accepts Arabic-Indic digits", () => {
    expect(mobile("٥٠٠٠١١١١")).toBe("+96550001111");
    expect(mobile("+٩٦٥ ٥٠٠٠ ١١١١")).toBe("+96550001111");
  });

  it("strips invisible marks pasted from WhatsApp", () => {
    expect(mobile("‪+965 5000 1111‬")).toBe("+96550001111");
  });

  it("rejects a number that isn't 8 digits after the country code", () => {
    expect(mobile("5000111")).toBeNull();
    expect(mobile("500011112")).toBeNull();
    expect(mobile("+971501234567")).toBeNull();
    expect(mobile("")).toBeNull();
  });
});

describe("order request items", () => {
  it("accepts the four fields — product from the list, size, quantity, optional notes", () => {
    const result = parse({});
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.items).toEqual([{ product: "business_card", size: "9×5.5 سم", quantity: 100, notes: "" }]);
    }
  });

  it("never asks for paper — a stray paper field is ignored, not stored", () => {
    const result = parse({ items: [{ ...item, paper: "300gsm", paperSize: "A4" }] });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.items[0]).not.toHaveProperty("paper");
  });

  it("rejects a product that isn't on the list", () => {
    expect(parse({ items: [{ ...item, product: "Coffee Cup Sleeves" }] }).success).toBe(false);
    expect(parse({ items: [{ ...item, product: "" }] }).success).toBe(false);
  });

  it("requires a size and a positive whole quantity", () => {
    expect(parse({ items: [{ ...item, size: "  " }] }).success).toBe(false);
    expect(parse({ items: [{ ...item, quantity: 0 }] }).success).toBe(false);
    expect(parse({ items: [{ ...item, quantity: 2.5 }] }).success).toBe(false);
    expect(parse({ items: [{ ...item, quantity: "250" }] }).success).toBe(true);
  });

  it("needs at least one item", () => {
    expect(parse({ items: [] }).success).toBe(false);
  });

  it("makes notes mandatory only for 'something else'", () => {
    expect(parse({ items: [{ ...item, product: "other", notes: "" }] }).success).toBe(false);
    expect(parse({ items: [{ ...item, product: "other", notes: "gold foil tags" }] }).success).toBe(true);
    expect(parse({ items: [{ ...item, product: "box", notes: "" }] }).success).toBe(true);
  });

  it("answers in the language of the form half the customer is on", () => {
    const ar = parse({ items: [{ ...item, size: "" }] }, "ar");
    const en = parse({ items: [{ ...item, size: "" }] }, "en");
    expect(!ar.success && ar.error.issues[0].message).toMatch(/المقاس/);
    expect(!en.success && en.error.issues[0].message).toMatch(/Size/);
  });
});

describe("order request delivery", () => {
  it("requires the structured Kuwait address for delivery, not for pickup", () => {
    expect(parse({ fulfillmentType: "delivery" }).success).toBe(false);
    expect(
      parse({
        fulfillmentType: "delivery",
        deliveryArea: "Salmiya",
        deliveryBlock: "5",
        deliveryStreet: "Salem Al-Mubarak St",
        deliveryBuildingNumber: "12",
      }).success
    ).toBe(true);
    expect(parse({ fulfillmentType: "pickup" }).success).toBe(true);
  });

  it("treats the preferred date and time as optional", () => {
    expect(parse({ deliveryDate: "", deliveryTime: "" }).success).toBe(true);
  });
});
