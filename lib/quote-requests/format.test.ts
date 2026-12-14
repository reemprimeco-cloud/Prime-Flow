import { describe, expect, it } from "vitest";

import {
  buildQuoteRequestText,
  formatKuwaitMobile,
  formatQuoteNumber,
  parseQuoteItems,
  whatsappChatLink,
  type QuoteRequestFields,
} from "./format";
import { QUOTE_PRODUCT_KEYS, QUOTE_PRODUCTS, quoteProductLabel, quoteProductPaper } from "./products";

const request: QuoteRequestFields = {
  requestNumber: "Q-103",
  customerName: "نورة الصباح",
  customerMobile: "+96599001122",
  items: [
    { product: "business_card", size: "9×5.5 سم", quantity: 500, notes: "لامنيشن مات، وجهين" },
    { product: "sticker_waterproof", size: "5×5 سم", quantity: 200, notes: "" },
  ],
  fulfillmentType: "pickup",
  preferredDate: null,
  preferredTime: null,
  deliveryArea: null,
  deliveryBlock: null,
  deliveryStreet: null,
  deliveryBuildingNumber: null,
  deliveryAddress: null,
  deliveryMapLink: null,
};

describe("product catalogue", () => {
  it("has the twelve products, in the shop's order", () => {
    expect(QUOTE_PRODUCT_KEYS).toHaveLength(12);
    expect(QUOTE_PRODUCT_KEYS[0]).toBe("business_card");
    expect(QUOTE_PRODUCT_KEYS[11]).toBe("other");
  });

  it("decides the paper from the product", () => {
    const paper = (key: (typeof QUOTE_PRODUCT_KEYS)[number]) => QUOTE_PRODUCTS[key].paper?.en;
    expect(paper("business_card")).toBe("300–350 gsm");
    expect(paper("brochure_flyer")).toBe("170 gsm");
    expect(paper("booklet")).toBe("170 gsm");
    expect(paper("notebook")).toBe("80 gsm");
    expect(paper("paper_bag")).toBe("250 gsm");
    expect(paper("box")).toBe("300–350 gsm");
    expect(paper("calendar")).toBe("350 gsm");
    expect(paper("rollup_banner")).toBe("Standard material");
    expect(QUOTE_PRODUCTS.other.paper).toBeNull();
  });

  it("names the sticker material by the sticker type chosen", () => {
    expect(quoteProductPaper("sticker_paper")).toBe("ستيكر ورق عادي");
    expect(quoteProductPaper("sticker_waterproof")).toBe("ستيكر ضد الماء");
    expect(quoteProductPaper("sticker_uv")).toBe("ستيكر UV");
  });

  it("gives every product a size example in both languages", () => {
    for (const key of QUOTE_PRODUCT_KEYS) {
      expect(QUOTE_PRODUCTS[key].sizeExample.ar).not.toBe("");
      expect(QUOTE_PRODUCTS[key].sizeExample.en).not.toBe("");
    }
    expect(QUOTE_PRODUCTS.business_card.sizeExample.ar).toBe("9×5.5 سم");
  });

  it("falls back to the raw value for a product key it doesn't know", () => {
    expect(quoteProductLabel("legacy thing")).toBe("legacy thing");
    expect(quoteProductPaper("legacy thing")).toBeNull();
  });
});

describe("buildQuoteRequestText", () => {
  it("copies the whole request — name, mobile, every item with its paper, and the hand-over", () => {
    expect(buildQuoteRequestText(request)).toBe(
      [
        "طلب تسعير Q-103",
        "",
        "الاسم: نورة الصباح",
        "الجوال: +96599001122",
        "",
        "الصنف 1: كروت (بزنس كارد)",
        "  المقاس: 9×5.5 سم",
        "  الكمية: 500",
        "  الورق: 300-350 جرام",
        "  ملاحظات/إضافات: لامنيشن مات، وجهين",
        "الصنف 2: ستيكر ضد الماء",
        "  المقاس: 5×5 سم",
        "  الكمية: 200",
        "  الورق: ستيكر ضد الماء",
        "",
        "التسليم: استلام من المحل",
      ].join("\n")
    );
  });

  it("includes the delivery address, map link and preferred time", () => {
    const text = buildQuoteRequestText({
      ...request,
      fulfillmentType: "delivery",
      preferredDate: "2026-09-10",
      preferredTime: "16:00",
      deliveryArea: "السالمية",
      deliveryBlock: "5",
      deliveryStreet: "شارع سالم المبارك",
      deliveryBuildingNumber: "12",
      deliveryAddress: "شقة 4",
      deliveryMapLink: "https://maps.app.goo.gl/x",
    });
    expect(text).toContain("التسليم: توصيل");
    expect(text).toContain("العنوان: المنطقة السالمية، قطعة 5، الشارع شارع سالم المبارك، مبنى/منزل 12 — شقة 4");
    expect(text).toContain("رابط الموقع: https://maps.app.goo.gl/x");
    expect(text).toContain("الموعد المفضل: 2026-09-10 16:00");
  });

  it("leaves the paper line out for 'something else'", () => {
    const text = buildQuoteRequestText({
      ...request,
      items: [{ product: "other", size: "ما أعرف", quantity: 50, notes: "بطاقات هدايا" }],
    });
    expect(text).not.toContain("الورق");
    expect(text).toContain("ملاحظات/إضافات: بطاقات هدايا");
  });
});

describe("helpers", () => {
  it("formats the request number", () => {
    expect(formatQuoteNumber(101)).toBe("Q-101");
  });

  it("links straight to the customer's WhatsApp chat", () => {
    expect(whatsappChatLink("+96599001122")).toBe("https://wa.me/96599001122");
  });

  it("spaces a Kuwait mobile like it's said aloud", () => {
    expect(formatKuwaitMobile("+96550001111")).toBe("5000 1111");
    expect(formatKuwaitMobile("+971501234567")).toBe("+971501234567");
  });

  it("keeps only well-formed stored items", () => {
    expect(
      parseQuoteItems([
        { product: "box", size: "10×10", quantity: 5, notes: "x" },
        { size: "no product" },
        null,
        { product: "calendar", quantity: "30" },
      ])
    ).toEqual([
      { product: "box", size: "10×10", quantity: 5, notes: "x" },
      { product: "calendar", size: "", quantity: 30, notes: "" },
    ]);
    expect(parseQuoteItems("nope")).toEqual([]);
  });
});
