import assert from "node:assert/strict";
import { priceFlat, priceBooklet, priceFixed, assembleQuote, arabicMessage, tierMarkup } from "./prime-pricing-engine";

const eq = (a: number, b: number, msg: string) => assert.equal(a.toFixed(3), b.toFixed(3), msg);

// 1) Nama cards: 10x10, 50 pcs, 350 gsm matt, 1 side, manual cutting 2 KD, markup 200% → 3.762
{
  const it = priceFlat({ label: "كروت", wCm: 10, hCm: 10, qty: 50, sides: 1, material: "matt350", cut: "manual", cutCharge: 2, markupPct: 200 });
  assert.equal(it.internal.sheet, "K35");
  assert.equal(it.internal.sheets, 6);
  eq(it.internal.cost, 0.504, "cards cost");
  const [A] = assembleQuote([it]);
  eq(A.total, 3.762, "cards total");
}

// 2) Box on K48 (1 up), 100 pcs, matt350, 1 side, lamination 1 side, diecut, markup 120% → 57.890
{
  const it = priceFlat({ label: "علبة", wCm: 10, hCm: 10, qty: 100, sides: 1, material: "matt350", lamSides: 1, cut: "diecut", forceSheet: "K48", forceUps: 1, markupPct: 120 });
  eq(it.internal.cost, 26.2, "box cost");
  eq(assembleQuote([it])[0].total, 57.89, "box total");
}

// 3) A5 booklet 31 pages → 32, qty 150, markup 50% → 195.100
{
  const it = priceBooklet({ label: "كتيب A5", size: "A5", pages: 31, qty: 150, markupPct: 50 });
  eq(it.internal.cost, 129.9, "booklet cost");
  eq(assembleQuote([it])[0].total, 195.1, "booklet total");
}

// 4) Two items: fee added once only (booklet 451.960 style check: fee on the largest line)
{
  const b = priceBooklet({ label: "كتيب", size: "A5", pages: 32, qty: 90, markupPct: 40 });
  const r = priceFixed("رول أب 85×200", 5, 10);
  const [A] = assembleQuote([b, r]);
  const sumEx = b.options[0].sellExFee + r.options[0].sellExFee;
  eq(A.total, sumEx + 0.25, "fee once");
  assert.equal(A.lines[1].total, 50); // fee not put on the small line
}

// 5) Tiers
assert.equal(tierMarkup(3), 200);
assert.equal(tierMarkup(26.2), 100);
assert.equal(tierMarkup(129.9), 80);
assert.equal(tierMarkup(900), 60);

// 6) Option B is half of option A by default
{
  const it = priceFlat({ label: "فلاير", wCm: 21, hCm: 14.8, qty: 200, sides: 2, material: "matt170" });
  const [A, B] = it.options;
  assert.equal(B.markupPct, A.markupPct / 2);
  console.log("flyer A5 x200 →", it.internal, A, B);
}

// 7) Message sample
{
  const it = priceFlat({ label: "علبة ورقية", wCm: 10, hCm: 10, qty: 100, sides: 1, material: "matt350", lamSides: 1, cut: "diecut", forceSheet: "K48", forceUps: 1, markupPct: 120 });
  const [A] = assembleQuote([it]);
  console.log("\n" + arabicMessage({ quoteNo: "Q-101", customer: "ريم", details: ["*علبة ورقية*", "• المقاس: 10×10×10 سم", "• الكمية: 100 علبة", "• التشطيب: لامنيشن مطفي"], option: A }));
}

console.log("\nALL TESTS PASSED");
