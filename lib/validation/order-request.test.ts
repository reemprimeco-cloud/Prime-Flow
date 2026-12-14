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

  it("accepts a leading trunk 0 and Arabic digits mixed with it", () => {
    expect(mobile("050001111")).toBe("+96550001111");
    expect(mobile("٠٥٠٠٠١١١١")).toBe("+96550001111");
  });

  it("accepts Arabic-Indic digits in quantity and the delivery address, stored as plain digits", () => {
    const result = parse({
      items: [{ ...item, quantity: "١٠٠٠" }],
      fulfillmentType: "delivery",
      deliveryArea: "السالمية",
      deliveryBlock: "٥",
      deliveryStreet: "شارع ١٢",
      deliveryBuildingNumber: "٣٤",
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.items[0].quantity).toBe(1000);
    expect(result.data.deliveryBlock).toBe("5");
    expect(result.data.deliveryStreet).toBe("شارع 12");
    expect(result.data.deliveryBuildingNumber).toBe("34");
  });

  it("strips invisible marks pasted from WhatsApp", () => {
    expect(mobile("‪+965 5000 1111‬")).toBe("+96550001111");
  });

  it("accepts numbers from other countries, with digits converted to ASCII", () => {
    expect(mobile("+971 50 123 4567")).toBe("+971501234567");
    expect(mobile("00971501234567")).toBe("+971501234567");
    expect(mobile("+٩٧١ ٥٠ ١٢٣ ٤٥٦٧")).toBe("+971501234567");
    expect(mobile("+44 7911 123456")).toBe("+447911123456");
    expect(mobile("+86 138 0013 8000")).toBe("+8613800138000");
    expect(mobile("+91 98765 43210")).toBe("+919876543210");
    expect(mobile("+966 55 123 4567")).toBe("+966551234567");
  });

  it("keeps a number with no country code as its digits instead of guessing a country", () => {
    expect(mobile("0501234567")).toBe("0501234567");
    expect(mobile("٠٥٠١٢٣٤٥٦٧")).toBe("0501234567");
  });

  it("rejects only what can't be a phone number", () => {
    expect(mobile("123")).toBeNull();
    expect(mobile("N/A")).toBeNull();
    expect(mobile("+1234567890123456")).toBeNull();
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
