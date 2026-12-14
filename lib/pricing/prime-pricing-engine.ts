/**
 * Prime Printing — Digital pricing engine (KWD, 3 decimals)
 * Pure functions, no dependencies. All numbers live in CONFIG so they can be edited without touching logic.
 *
 * Rules encoded:
 *  - Cost = sheets × (material + print + machine reserve + overhead + lamination + diecut) [+ trim]
 *  - Markup tier is chosen from the job cost; Option B = half of Option A. An explicit markup overrides the tier.
 *  - Payment-link fee 0.250 is added ONCE per quote, folded into the price (never a separate line).
 *  - Manual cutting is a flat charge (min 5 KD unless overridden), added after markup.
 *  - Booklets: machine reserve is a flat 0.200 per booklet (not per sheet).
 *  - K70 is avoided unless nothing else fits.
 */

export type SheetName = "A4" | "K23" | "K35" | "A3" | "K48" | "K70";
export type MaterialKey =
  | "paper80" | "paper100"
  | "matt120" | "matt170" | "matt200" | "matt300" | "matt350"
  | "fb230" | "fb250" | "fb300" | "fb350" | "texture300";

export const CONFIG = {
  fee: 0.25,
  overhead: 0.01,
  lamPerSide: 0.035,
  diecut: 0.1,
  trim: 0.02,
  // Flat (unfolded) size assumptions, cm. Approximate standard dielines; edit if your real dieline differs.
  box: { glue: 1.5, tuck: 1.0 },
  bag: { glue: 2, topFold: 4 },
  manualCutPerSheet: 0.05,
  manualCutMin: 5,
  bookletReserve: 0.2,
  staple: 0.05,
  // Printable area (cm), CMYK print cost per side, machine reserve per side
  sheets: {
    A4: { w: 19, h: 27.7, cmyk: 0.02, reserve: 0.02 },
    K23: { w: 31, h: 21, cmyk: 0.02, reserve: 0.024 },
    K35: { w: 31, h: 33, cmyk: 0.02, reserve: 0.037 },
    A3: { w: 27.7, h: 40, cmyk: 0.03, reserve: 0.04 },
    K48: { w: 31, h: 46, cmyk: 0.03, reserve: 0.051 },
    K70: { w: 31, h: 68, cmyk: 0.06, reserve: 0.074 },
  } as Record<SheetName, { w: number; h: number; cmyk: number; reserve: number }>,
  // Material cost per sheet
  material: {
    paper80:    { A3: 0.005, A4: 0.003, K23: 0.003, K35: 0.003, K48: 0.005, K70: 0.007 },
    paper100:   { A3: 0.007, A4: 0.005, K23: 0.005, K35: 0.005, K48: 0.007, K70: 0.01 },
    matt120:    { A3: 0.01,  A4: 0.005, K23: 0.005, K35: 0.005, K48: 0.01,  K70: 0.02 },
    matt170:    { A3: 0.015, A4: 0.007, K23: 0.007, K35: 0.007, K48: 0.015, K70: 0.03 },
    matt200:    { A3: 0.02,  A4: 0.01,  K23: 0.01,  K35: 0.01,  K48: 0.02,  K70: 0.035 },
    matt300:    { A3: 0.03,  A4: 0.015, K23: 0.015, K35: 0.015, K48: 0.03,  K70: 0.036 },
    matt350:    { A3: 0.036, A4: 0.017, K23: 0.017, K35: 0.017, K48: 0.036, K70: 0.05 },
    fb230:      { A3: 0.02,  A4: 0.01,  K23: 0.01,  K35: 0.01,  K48: 0.02,  K70: 0.025 },
    fb250:      { A3: 0.02,  A4: 0.01,  K23: 0.01,  K35: 0.01,  K48: 0.02,  K70: 0.025 },
    fb300:      { A3: 0.025, A4: 0.015, K23: 0.015, K35: 0.015, K48: 0.025, K70: 0.03 },
    fb350:      { A3: 0.025, A4: 0.02,  K23: 0.02,  K35: 0.02,  K48: 0.025, K70: 0.05 },
    texture300: { A3: 0.1,   A4: 0.035, K23: 0.035, K35: 0.035, K48: 0.1,   K70: 0.035 },
  } as Record<MaterialKey, Record<SheetName, number>>,
  // Markup tiers on job cost (KWD). Option A = markupA, Option B = markupA / 2.
  // EDIT THESE after the trial period.
  tiers: [
    { upTo: 5, markupA: 200 },
    { upTo: 20, markupA: 150 },
    { upTo: 100, markupA: 100 },
    { upTo: 300, markupA: 80 },
    { upTo: Infinity, markupA: 60 },
  ],
};

const r3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;

export function nestUps(iw: number, ih: number, sheet: SheetName): number {
  const { w, h } = CONFIG.sheets[sheet];
  const a = Math.floor(w / iw) * Math.floor(h / ih);
  const b = Math.floor(w / ih) * Math.floor(h / iw);
  return Math.max(a, b);
}

export function tierMarkup(cost: number): number {
  return CONFIG.tiers.find((t) => cost <= t.upTo)!.markupA;
}

export interface OptionPrice {
  markupPct: number;
  /** Sell price WITHOUT the payment-link fee (the fee is added once per quote) */
  sellExFee: number;
}

export interface ItemResult {
  label: string;
  qty: number;
  /** Internal only — never show to the customer */
  internal: { cost: number; sheet?: string; ups?: number; sheets?: number; notes: string[] };
  options: [OptionPrice, OptionPrice];
}

function makeOptions(cost: number, extra: number, markupPct?: number, markupB?: number): [OptionPrice, OptionPrice] {
  const a = markupPct ?? tierMarkup(cost);
  const b = markupB ?? a / 2;
  return [
    { markupPct: a, sellExFee: r3(cost * (1 + a / 100) + extra) },
    { markupPct: b, sellExFee: r3(cost * (1 + b / 100) + extra) },
  ];
}

// ───────────────────────── Flat items (cards, flyers, stickers, box sheets…) ─────────────────────────

export interface FlatInput {
  label: string;
  wCm: number;
  hCm: number;
  qty: number;
  sides: 1 | 2;
  material: MaterialKey;
  lamSides?: 0 | 1 | 2;
  cut?: "manual" | "diecut" | "none";
  /** Flat charge for manual cutting; default max(sheets × 0.050, 5) */
  cutCharge?: number;
  /** Force a sheet / pieces per sheet (e.g. a box dieline you already know fits) */
  forceSheet?: SheetName;
  forceUps?: number;
  markupPct?: number;
  markupB?: number;
}

export function priceFlat(i: FlatInput): ItemResult {
  const lam = i.lamSides ?? 0;
  const cut = i.cut ?? "none";
  const names = Object.keys(CONFIG.sheets) as SheetName[];
  const candidates = i.forceSheet ? [i.forceSheet] : names;

  const evals = candidates
    .map((s) => {
      const ups = i.forceUps ?? nestUps(i.wCm, i.hCm, s);
      if (ups < 1) return null;
      const sheets = Math.ceil(i.qty / ups);
      const sh = CONFIG.sheets[s];
      const perSheet =
        CONFIG.material[i.material][s] +
        (sh.cmyk + sh.reserve) * i.sides +
        CONFIG.overhead +
        lam * CONFIG.lamPerSide +
        (cut === "diecut" ? CONFIG.diecut : 0);
      return { s, ups, sheets, cost: sheets * perSheet };
    })
    .filter(Boolean) as { s: SheetName; ups: number; sheets: number; cost: number }[];

  if (!evals.length)
    throw new Error(
      `Size ${i.wCm}×${i.hCm} cm does not fit any digital sheet (largest printable is ${CONFIG.sheets.K70.w}×${CONFIG.sheets.K70.h} cm). Use offset or enter the sheet manually.`
    );
  const notK70 = evals.filter((e) => e.s !== "K70");
  const pool = notK70.length ? notK70 : evals;
  const best = pool.reduce((m, e) => (e.cost < m.cost ? e : m));

  const notes: string[] = [];
  if (best.s === "K70") notes.push("K70 used — nothing else fits");
  const cutCharge =
    cut === "manual" ? i.cutCharge ?? Math.max(best.sheets * CONFIG.manualCutPerSheet, CONFIG.manualCutMin) : 0;
  if (cut === "manual") notes.push(`manual cutting ${cutCharge.toFixed(3)} (flat, not marked up)`);

  const cost = r3(best.cost);
  return {
    label: i.label,
    qty: i.qty,
    internal: { cost, sheet: best.s, ups: best.ups, sheets: best.sheets, notes },
    options: makeOptions(cost, cutCharge, i.markupPct, i.markupB),
  };
}

// ───────────────────────── Boxes & bags: customer gives finished size, we derive the flat size ─────────────────────────

/**
 * Straight tuck-end box (علبة غطاء مدسوس), finished L × W × H (cm):
 *   flat width  = 2(L+W) + glue flap
 *   flat height = H + 2W + tuck
 */
export function tuckBoxFlat(L: number, W: number, H: number): [number, number] {
  return [2 * (L + W) + CONFIG.box.glue, H + 2 * W + CONFIG.box.tuck];
}

/**
 * Paper bag with side gussets, finished width × gusset (depth) × height (cm):
 *   flat width  = 2(width + gusset) + glue
 *   flat height = height + gusset/2 + top fold
 */
export function bagFlat(width: number, gusset: number, height: number): [number, number] {
  return [2 * (width + gusset) + CONFIG.bag.glue, height + gusset / 2 + CONFIG.bag.topFold];
}

export interface BoxInput extends Omit<FlatInput, "wCm" | "hCm" | "cut"> {
  kind: "tuck" | "bag";
  /** Finished size in cm. tuck: L,W,H. bag: width, gusset, height. */
  dims: [number, number, number];
  /** Optional: if you know the real flat size of your dieline, enter it and it overrides the formula. */
  flatOverride?: [number, number];
}

/** Boxes and bags are always die-cut. Sheet and pieces per sheet are chosen automatically. */
export function priceBox(i: BoxInput): ItemResult {
  const [fw, fh] = i.flatOverride ?? (i.kind === "tuck" ? tuckBoxFlat(...i.dims) : bagFlat(...i.dims));
  const res = priceFlat({ ...i, wCm: fw, hCm: fh, cut: "diecut" });
  res.internal.notes.unshift(`flat size ${fw.toFixed(1)}×${fh.toFixed(1)} cm`);
  return res;
}

// ───────────────────────── Booklets (saddle stitch) ─────────────────────────

export interface BookletInput {
  label: string;
  size: "A5" | "A4";
  pages: number; // rounded up to a multiple of 4
  qty: number;
  inner?: MaterialKey; // default matt170
  cover?: MaterialKey; // default = same as inner
  coverLamSides?: 0 | 1 | 2;
  markupPct?: number;
  markupB?: number;
}

export function priceBooklet(i: BookletInput): ItemResult {
  const pages = Math.ceil(i.pages / 4) * 4;
  const sheetCount = pages / 4; // each folded sheet carries 4 pages
  // A5 booklet: printed on A4 sheet then edges trimmed. A4 booklet: spread on K48.
  const sheet: SheetName = i.size === "A5" ? "A4" : "K48";
  const trim = i.size === "A5" ? CONFIG.trim : 0;
  const sh = CONFIG.sheets[sheet];
  const inner = i.inner ?? "matt170";
  const cover = i.cover ?? inner;
  const base = (m: MaterialKey) => CONFIG.material[m][sheet] + sh.cmyk * 2 + CONFIG.overhead + trim;
  const coverSheet = base(cover) + (i.coverLamSides ?? 0) * CONFIG.lamPerSide;
  const perBook = (sheetCount - 1) * base(inner) + coverSheet + CONFIG.staple + CONFIG.bookletReserve;
  const cost = r3(perBook * i.qty);
  const notes = [`${pages} pages = ${sheetCount} sheets ${sheet}`, `per booklet cost ${perBook.toFixed(3)}`];
  if (pages !== i.pages) notes.push(`pages rounded ${i.pages} → ${pages}`);
  return {
    label: i.label,
    qty: i.qty,
    internal: { cost, sheet, sheets: sheetCount * i.qty, notes },
    options: makeOptions(cost, 0, i.markupPct, i.markupB),
  };
}

// ───────────────────────── Fixed-price items (roll up, etc.) ─────────────────────────

export function priceFixed(label: string, qty: number, unit: number): ItemResult {
  const total = r3(qty * unit);
  const same: OptionPrice = { markupPct: 0, sellExFee: total };
  return { label, qty, internal: { cost: total, notes: ["fixed price"] }, options: [same, same] };
}

// ───────────────────────── Quote assembly ─────────────────────────

export interface QuoteLine {
  label: string;
  qty: number;
  unit: number;
  total: number;
}
export interface QuoteOption {
  name: "A" | "B";
  total: number;
  lines: QuoteLine[];
}

/** Adds the 0.250 payment-link fee ONCE, folded into the largest line. */
export function assembleQuote(items: ItemResult[]): [QuoteOption, QuoteOption] {
  const build = (idx: 0 | 1, name: "A" | "B"): QuoteOption => {
    const totals = items.map((it) => it.options[idx].sellExFee);
    const biggest = totals.indexOf(Math.max(...totals));
    const lines = items.map((it, k) => {
      const total = r3(totals[k] + (k === biggest ? CONFIG.fee : 0));
      return { label: it.label, qty: it.qty, unit: r3(total / it.qty), total };
    });
    return { name, total: r3(lines.reduce((s, l) => s + l.total, 0)), lines };
  };
  return [build(0, "A"), build(1, "B")];
}

// ───────────────────────── Customer message (Arabic, WhatsApp-ready) ─────────────────────────

/** Customer-facing: no cost, markup, reserve or fee shown. */
export function arabicMessage(o: {
  quoteNo: string;
  customer: string;
  details: string[]; // e.g. ["علبة ورقية", "• المقاس: 10×10×10 سم", ...]
  option: QuoteOption;
  includeProofNote?: boolean;
}): string {
  const single = o.option.lines.length === 1;
  const lines = single
    ? o.option.lines[0].qty > 1
      ? `*سعر الحبة: ${o.option.lines[0].unit.toFixed(3)} د.ك*`
      : ""
    : o.option.lines
        .map((l) => `• ${l.label}: ${l.total.toFixed(3)} د.ك` + (l.qty > 1 ? ` (${l.unit.toFixed(3)} للحبة)` : ""))
        .join("\n");
  return [
    `*عرض سعر ${o.quoteNo}*`,
    `مرحبا ${o.customer}`,
    "",
    ...o.details,
    "",
    lines,
    `*السعر الإجمالي: ${o.option.total.toFixed(3)} د.ك*`,
    "",
    o.includeProofNote === false ? "" : "يشمل السعر بروفة واحدة وتعديل واحد قبل الاعتماد.",
    "",
    "_www.primekw.net_",
  ]
    .filter((x, i, a) => !(x === "" && a[i - 1] === ""))
    .join("\n");
}
