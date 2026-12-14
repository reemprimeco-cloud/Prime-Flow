import { describe, expect, it } from "vitest";
import { assembleQuote, bagFlat, priceBox, priceFlat } from "@/lib/pricing/prime-pricing-engine";
import {
  DEFAULT_MATERIAL,
  buildCustomerMessage,
  buildEstimateLines,
  buildRow,
  defaultMode,
  derivedFlatSize,
  detectHints,
  exactUnitPrice,
  parsePages,
  parseSize,
  priceQuote,
  priceRow,
  whatsappLinkWithText,
  withProduct,
  type PriceRow,
} from "@/lib/pricing/price-this";
import type { QuoteRequestItem } from "@/lib/quote-requests/format";

const item = (over: Partial<QuoteRequestItem>): QuoteRequestItem => ({
  product: "business_card",
  size: "10x10",
  quantity: 50,
  notes: "",
  ...over,
});

describe("parseSize", () => {
  it.each([
    ["10x10", { wCm: 10, hCm: 10 }],
    ["10×10", { wCm: 10, hCm: 10 }],
    ["10*10", { wCm: 10, hCm: 10 }],
    ["10 X 10", { wCm: 10, hCm: 10 }],
    ["5.5 x 9 سم", { wCm: 5.5, hCm: 9 }],
    ["5,5×9", { wCm: 5.5, hCm: 9 }],
    ["٩×٥٫٥", { wCm: 9, hCm: 5.5 }],
    ["10x10x10", { wCm: 10, hCm: 10, depthCm: 10 }],
    ["10×15×5", { wCm: 10, hCm: 15, depthCm: 5 }],
    ["90x50 mm", { wCm: 9, hCm: 5 }],
    ["90×50 مم", { wCm: 9, hCm: 5 }],
  ])("reads %s", (text, expected) => {
    expect(parseSize(text)).toEqual(expected);
  });

  it("falls back to an ISO size, but numbers win over it", () => {
    expect(parseSize("A5")).toEqual({ wCm: 14.8, hCm: 21 });
    expect(parseSize("a4")).toEqual({ wCm: 21, hCm: 29.7 });
    expect(parseSize("A5 (10x20)")).toEqual({ wCm: 10, hCm: 20 });
  });

  it("returns null when there is no size", () => {
    expect(parseSize("")).toBeNull();
    expect(parseSize("حجم وسط")).toBeNull();
    expect(parseSize("0x0")).toBeNull();
  });
});

describe("parsePages / detectHints", () => {
  it("reads page counts in Arabic and English", () => {
    expect(parsePages("24 صفحة")).toBe(24);
    expect(parsePages("٣٢ صفحات")).toBe(32);
    expect(parsePages("A5 24 pages")).toBe(24);
    expect(parsePages("40p")).toBe(40);
    expect(parsePages("A5 كتيب")).toBeNull();
  });

  it("only hints — lamination and two sides", () => {
    expect(detectHints("ابي مطفي")).toEqual({ lamSides: 1 });
    expect(detectHints("لامنيشن مع وجهين")).toEqual({ lamSides: 1, sides: 2 });
    expect(detectHints("طباعة وجهين")).toEqual({ sides: 2 });
    expect(detectHints("بدون ملاحظات")).toEqual({});
  });
});

describe("product → engine mapping", () => {
  it("uses the specified default materials", () => {
    expect(DEFAULT_MATERIAL).toEqual({
      business_card: "matt350",
      brochure_flyer: "matt170",
      booklet: "matt170",
      notebook: "paper80",
      paper_bag: "fb250",
      box: "matt350",
      calendar: "matt350",
    });
  });

  it("picks the pricing mode per product", () => {
    expect(defaultMode("business_card")).toBe("flat");
    expect(defaultMode("box")).toBe("flat");
    expect(defaultMode("booklet")).toBe("booklet");
    expect(defaultMode("rollup_banner")).toBe("fixed");
    expect(defaultMode("sticker_uv")).toBe("fixed");
    expect(defaultMode("other")).toBe("fixed");
  });

  it("prefills a row from the request", () => {
    const row = buildRow(item({ notes: "مطفي وجهين" }), "r1");
    expect(row).toMatchObject({
      product: "business_card",
      mode: "flat",
      size: "10x10",
      qty: "50",
      sides: 2,
      material: "matt350",
      lamSides: 1,
      cut: "none",
    });
  });

  it("reads pages and A4 for a booklet", () => {
    const row = buildRow(item({ product: "booklet", size: "A4", quantity: 100, notes: "24 صفحة" }), "r1");
    expect(row).toMatchObject({ mode: "booklet", material: "matt170", pages: "24", bookletSize: "A4" });
    expect(buildRow(item({ product: "booklet", size: "A5" }), "r2").bookletSize).toBe("A5");
  });

  it("treats an unknown product as other", () => {
    expect(buildRow(item({ product: "mystery" }), "r1")).toMatchObject({ product: "other", mode: "fixed", material: "" });
  });

  it("re-applies the defaults when the product changes", () => {
    const row = withProduct(buildRow(item({}), "r1"), "paper_bag");
    expect(row).toMatchObject({ product: "paper_bag", mode: "flat", material: "fb250" });
    expect(withProduct(row, "rollup_banner")).toMatchObject({ mode: "fixed", material: "" });
  });
});

describe("priceRow", () => {
  const flat = (over: Partial<PriceRow> = {}): PriceRow => ({ ...buildRow(item({}), "r1"), ...over });

  it("prices a flat row exactly like the engine does", () => {
    const row = flat({ cut: "manual", cutCharge: "2" });
    const result = priceRow(row, 200);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const direct = priceFlat({
      label: "كروت",
      wCm: 10,
      hCm: 10,
      qty: 50,
      sides: 1,
      material: "matt350",
      cut: "manual",
      cutCharge: 2,
      markupPct: 200,
    });
    expect(result.item).toEqual(direct);
    expect(assembleQuote([result.item])[0].total).toBeCloseTo(3.762, 3);
  });

  it("uses the tiers when no markup is given", () => {
    const result = priceRow(flat());
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.item.options[0].markupPct).toBeGreaterThan(0);
  });

  it("prices a fixed row from the unit price", () => {
    const row = buildRow(item({ product: "rollup_banner", size: "85x200", quantity: 5 }), "r1");
    expect(priceRow(row)).toEqual({ ok: false, error: "اكتبوا سعر الحبة" });
    const result = priceRow({ ...row, unitPrice: "10" });
    expect(result.ok && result.item.options[0].sellExFee).toBe(50);
  });

  it("prices a booklet and asks for pages when missing", () => {
    const row = buildRow(item({ product: "booklet", size: "A5", quantity: 150 }), "r1");
    expect(priceRow(row)).toEqual({ ok: false, error: "اكتبوا عدد الصفحات" });
    const result = priceRow({ ...row, pages: "31" }, 50);
    expect(result.ok && result.item.internal.cost).toBeCloseTo(129.9, 3);
  });

  it("says why a row can't be priced", () => {
    expect(priceRow(flat({ qty: "0" }))).toMatchObject({ ok: false });
    expect(priceRow(flat({ size: "حجم وسط" }))).toEqual({ ok: false, error: "ما قدرت أقرأ المقاس — اكتبوه مثل 10×10" });
    expect(priceRow(flat({ material: "" }))).toEqual({ ok: false, error: "اختاروا الخامة" });
    expect(priceRow(flat({ forceUps: "2.5" }))).toMatchObject({ ok: false });
  });

  it("explains a size that fits no digital sheet, and lets the sheet be forced", () => {
    const tooBig = flat({ size: "200x200", qty: "10" });
    const failed = priceRow(tooBig);
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error).toContain("ما يدخل في أفراخ الديجيتال");
      expect(failed.error).toContain("أوفست");
      expect(failed.error).toContain("200×200");
    }

    const rescued = priceRow({ ...tooBig, forceSheet: "K48", forceUps: "1" });
    expect(rescued.ok).toBe(true);
    if (rescued.ok) expect(rescued.item.internal.sheet).toBe("K48");
  });

});

describe("boxes and bags — priceBox from the finished size", () => {
  const box = (over: Partial<PriceRow> = {}): PriceRow => ({
    ...buildRow(item({ product: "box", size: "10x10x10", quantity: 100 }), "r1"),
    ...over,
  });
  const bag = (over: Partial<PriceRow> = {}): PriceRow => ({
    ...buildRow(item({ product: "paper_bag", size: "10x5x14", quantity: 50 }), "r1"),
    ...over,
  });

  it("prefills the three finished-size fields and die-cuts by default", () => {
    expect(box()).toMatchObject({ dims: ["10", "10", "10"], cut: "diecut", material: "matt350", flatOverride: "" });
    expect(bag()).toMatchObject({ dims: ["10", "5", "14"], cut: "diecut", material: "fb250" });
    expect(buildRow(item({ product: "box", size: "10x10" }), "r").dims).toEqual(["10", "10", ""]);
    expect(withProduct(buildRow(item({}), "r"), "box").cut).toBe("diecut");
    expect(withProduct(box(), "business_card").cut).toBe("none");
  });

  it("the golden box case, with no sheet or pieces given: K48, 1 up, 120% → 57.890", () => {
    const result = priceRow({ ...box(), lamSides: 1 }, 120);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.item.internal).toMatchObject({ sheet: "K48", ups: 1 });
    expect(result.item.internal.cost).toBeCloseTo(26.2, 3);
    expect(result.item.internal.notes[0]).toBe("flat size 41.5×31.0 cm");
    expect(assembleQuote([result.item])[0].total).toBeCloseTo(57.89, 3);
  });

  it("is exactly priceBox", () => {
    const result = priceRow({ ...box(), lamSides: 1 }, 120);
    expect(result.ok && result.item).toEqual(
      priceBox({ label: "علبة", kind: "tuck", dims: [10, 10, 10], qty: 100, sides: 1, material: "matt350", lamSides: 1, markupPct: 120 })
    );
  });

  it("derives a bag's flat size from width × gusset × height", () => {
    expect(derivedFlatSize(bag())).toEqual(bagFlat(10, 5, 14));
    expect(derivedFlatSize(bag())).toEqual([32, 20.5]);
    expect(derivedFlatSize(box())).toEqual([41.5, 31]);
    expect(derivedFlatSize(buildRow(item({}), "r"))).toBeNull();
    expect(priceRow({ ...bag(), lamSides: 1 })).toMatchObject({ ok: true });
  });

  it("the dieline override replaces the formula", () => {
    const row = box({ flatOverride: "20x15" });
    expect(derivedFlatSize(row)).toEqual([20, 15]);
    const result = priceRow(row);
    expect(result.ok && result.item.internal.notes[0]).toBe("flat size 20.0×15.0 cm");
  });

  it("asks for all three finished dimensions", () => {
    const result = priceRow(box({ dims: ["10", "10", ""] }));
    expect(result).toEqual({ ok: false, error: expect.stringContaining("الطول، العرض، الارتفاع") });
    expect(priceRow(bag({ dims: ["10", "", "14"] }))).toEqual({ ok: false, error: expect.stringContaining("العمق (الجانب)") });
    expect(priceRow(box({ flatOverride: "؟؟" }))).toMatchObject({ ok: false });
  });

  it("a big bag can't go digital: clear warning that says offset, never a wrong price", () => {
    const result = priceRow(bag({ dims: ["26", "10", "33"], qty: "50" }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("ما يدخل في أفراخ الديجيتال، استخدموا أوفست");
    expect(result.error).toContain("74×42");
  });

  it("lets the sheet and pieces be forced as the way out", () => {
    const row = bag({ dims: ["26", "10", "33"], qty: "50", forceSheet: "K70", forceUps: "1" });
    const result = priceRow(row);
    expect(result.ok && result.item.internal).toMatchObject({ sheet: "K70", ups: 1 });
  });

  it("writes the finished size on the customer message", () => {
    const rows = [{ ...box(), lamSides: 1 as const }];
    const quote = priceQuote(rows, "");
    const text = buildCustomerMessage(
      { requestNumber: "Q-101", customerName: "ريم", fulfillmentType: "pickup" },
      rows,
      quote.options![0]
    );
    expect(text).toContain("• المقاس: 10×10×10 سم");
    expect(text).toContain("قص دايكت");
    expect(text).not.toMatch(/flat|مفرود/);
  });
});

describe("priceQuote", () => {
  it("assembles one quote with the fee added once", () => {
    const rows = [
      buildRow(item({ product: "booklet", size: "A5", quantity: 90, notes: "32 صفحة" }), "a"),
      { ...buildRow(item({ product: "rollup_banner", size: "85x200", quantity: 5 }), "b"), unitPrice: "10" },
    ];
    const quote = priceQuote(rows, "40");
    expect(quote.options).not.toBeNull();
    const [a] = quote.options!;
    const sum = quote.items.reduce((s, it) => s + it.options[0].sellExFee, 0);
    expect(a.total).toBeCloseTo(sum + 0.25, 3);
  });

  it("gives no options while any row is unpriced", () => {
    const rows = [buildRow(item({}), "a"), buildRow(item({ product: "other" }), "b")];
    const quote = priceQuote(rows, "");
    expect(quote.options).toBeNull();
    expect(quote.rows.map((r) => r.ok)).toEqual([true, false]);
  });

  it("ignores a bad markup and uses the tiers", () => {
    const rows = [buildRow(item({}), "a")];
    expect(priceQuote(rows, "abc").options![0].total).toBe(priceQuote(rows, "").options![0].total);
  });
});

describe("customer message", () => {
  const request = { requestNumber: "Q-101", customerName: "سارة", fulfillmentType: "pickup" as const };
  const rows = [buildRow(item({ notes: "مطفي وجهين" }), "a")];
  const quote = priceQuote(rows, "");
  const message = buildCustomerMessage(request, rows, quote.options![0]);

  it("has the details, price and footer", () => {
    expect(message).toContain("*عرض سعر Q-101*");
    expect(message).toContain("مرحبا سارة");
    expect(message).toContain("• المقاس: 10x10 سم");
    expect(message).toContain("• الكمية: 50");
    expect(message).toContain("لامنيشن مطفي");
    expect(message).toContain("طباعة وجهين");
    expect(message).toContain("• التسليم: استلام من المحل");
    expect(message).toContain(`*السعر الإجمالي: ${quote.options![0].total.toFixed(3)} د.ك*`);
    expect(message.trimEnd().endsWith("_www.primekw.net_")).toBe(true);
  });

  it("never shows cost, markup, reserve, fee or the other option", () => {
    expect(message).not.toMatch(/cost|markup|reserve|0\.250|تكلفة|ربح|رسوم|خيار/i);
    expect(message).not.toContain(quote.options![1].total.toFixed(3) + " د.ك*");
  });

  it("uses English digits only", () => {
    expect(message).not.toMatch(/[٠-٩]/);
  });

  it("says delivery when it is a delivery", () => {
    const text = buildCustomerMessage({ ...request, fulfillmentType: "delivery" }, rows, quote.options![0]);
    expect(text).toContain("• التسليم: توصيل");
  });
});

describe("estimate lines", () => {
  it("makes one line per item with the real qty and the engine's total", () => {
    const rows = [
      buildRow(item({ quantity: 3 }), "a"),
      { ...buildRow(item({ product: "rollup_banner", size: "85x200", quantity: 4 }), "b"), unitPrice: "12.5" },
    ];
    const quote = priceQuote(rows, "");
    const option = quote.options![0];
    const lines = buildEstimateLines(rows, option);
    expect(lines).toHaveLength(2);
    expect(lines.map((l) => l.qty)).toEqual([3, 4]);
    expect(lines.reduce((s, l) => s + l.amount, 0)).toBeCloseTo(option.total, 3);
    for (const line of lines) {
      expect(line.qty * line.unitPrice).toBeCloseTo(line.amount, 3);
      expect(line.description).not.toMatch(/0\.250|fee/i);
    }
    expect(lines[0].description).toContain("كروت");
    expect(lines.map((l) => l.product)).toEqual(["business_card", "rollup_banner"]);
  });
});

describe("whatsappLinkWithText", () => {
  it("strips +, spaces and dashes from the number and encodes the text", () => {
    expect(whatsappLinkWithText("+965 5000-1234", "مرحبا\nسعر")).toBe(
      `https://wa.me/96550001234?text=${encodeURIComponent("مرحبا\nسعر")}`,
    );
  });
});

describe("exactUnitPrice", () => {
  it("is total ÷ qty to 6 decimals, and qty × unit agrees with the total", () => {
    expect(exactUnitPrice(3.762, 50)).toBe(0.07524);
    for (const [total, qty] of [[1234.567, 7919], [0.251, 3], [57.89, 100]] as const) {
      const unit = exactUnitPrice(total, qty);
      expect(Math.round(qty * unit * 1000)).toBe(Math.round(total * 1000));
    }
  });
});
