/**
 * Glue between a quote request and the pricing engine (prime-pricing-engine.ts):
 * turns a request item into an editable pricing row (product → engine inputs,
 * size/pages parsed from the customer's text, hints from the notes), runs the
 * engine over the rows, and builds the customer message and the QuickBooks
 * estimate lines from the result.
 *
 * Pure — no I/O, no "server-only" — so the "Price this" sheet runs it live in
 * the browser. It adds NO numbers or rules of its own: every price comes from
 * the engine, and the defaults below are the ones the shop specified.
 */

import {
  CONFIG,
  arabicMessage,
  assembleQuote,
  bagFlat,
  priceBooklet,
  priceBox,
  priceFixed,
  priceFlat,
  tuckBoxFlat,
  type ItemResult,
  type MaterialKey,
  type QuoteOption,
  type SheetName,
} from "@/lib/pricing/prime-pricing-engine";
import type { QuoteRequestItem } from "@/lib/quote-requests/format";
import { isQuoteProductKey, type QuoteProductKey } from "@/lib/quote-requests/products";

// ───────────────────────────── Products ─────────────────────────────

/** Names in the "Price this" sheet and on the customer's message. */
export const PRICING_PRODUCT_LABELS: Record<QuoteProductKey, string> = {
  business_card: "كروت",
  brochure_flyer: "بروشور / فلاير",
  sticker_paper: "ستيكر ورق",
  sticker_waterproof: "ستيكر ضد الماء",
  sticker_uv: "ستيكر UV",
  booklet: "كتيب",
  notebook: "دفتر ملاحظات",
  paper_bag: "كيس ورقي",
  box: "علبة",
  calendar: "تقويم",
  rollup_banner: "رول أب / بنر",
  other: "آخر",
};

/** Default material by product, as specified. Products not listed have none — the row asks for one. */
export const DEFAULT_MATERIAL: Partial<Record<QuoteProductKey, MaterialKey>> = {
  business_card: "matt350",
  brochure_flyer: "matt170",
  booklet: "matt170",
  notebook: "paper80",
  paper_bag: "fb250",
  box: "matt350",
  calendar: "matt350",
};

export const MATERIAL_LABELS: Record<MaterialKey, string> = {
  paper80: "ورق 80 جرام",
  paper100: "ورق 100 جرام",
  matt120: "مطفي 120",
  matt170: "مطفي 170",
  matt200: "مطفي 200",
  matt300: "مطفي 300",
  matt350: "مطفي 350",
  fb230: "فليب بورد 230",
  fb250: "فليب بورد 250",
  fb300: "فليب بورد 300",
  fb350: "فليب بورد 350",
  texture300: "تكستشر 300",
};

export const MATERIAL_KEYS = Object.keys(MATERIAL_LABELS) as MaterialKey[];
export const SHEET_NAMES = Object.keys(CONFIG.sheets) as SheetName[];

/**
 * How a product is priced. Booklets have their own engine function; roll-ups
 * are a fixed unit price. Stickers and "other" have no material in the engine
 * (no vinyl, no specials), so they start as a fixed unit price too — the row
 * can be switched to "flat" and given a material.
 */
export type PricingMode = "flat" | "booklet" | "fixed";

export function defaultMode(product: QuoteProductKey): PricingMode {
  switch (product) {
    case "booklet":
      return "booklet";
    case "rollup_banner":
    case "sticker_paper":
    case "sticker_waterproof":
    case "sticker_uv":
    case "other":
      return "fixed";
    default:
      return "flat";
  }
}

// ───────────────────────────── Parsing the customer's text ─────────────────────────────

const ARABIC_INDIC = /[٠-٩]/g;
const EXTENDED_ARABIC_INDIC = /[۰-۹]/g;

/** Arabic-Indic digits → English, decimal marks (٫ ,) → ".", so "٩×٥٫٥" reads as 9×5.5. */
function normalizeDigits(text: string): string {
  return text
    .replace(ARABIC_INDIC, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(EXTENDED_ARABIC_INDIC, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, ".");
}

export interface ParsedSize {
  wCm: number;
  hCm: number;
  /** A third dimension ("10x10x10" — a box); kept for display, the engine prices from the flat size. */
  depthCm?: number;
}

/** ISO sizes in cm (w × h). */
const PAPER_SIZES: Record<string, [number, number]> = {
  A3: [29.7, 42],
  A4: [21, 29.7],
  A5: [14.8, 21],
  A6: [10.5, 14.8],
};

/**
 * "10x10", "10×10", "10*10", "10x10x10", "5.5 × 9 سم", "٩×٥٫٥", "90x50 mm" → cm.
 * Numbers win over a paper size when both appear; a bare "A5" falls back to
 * the ISO size. Returns null when there is nothing to read.
 */
export function parseSize(text: string): ParsedSize | null {
  const normalized = normalizeDigits(text).replace(/,/g, ".");
  const match = normalized.match(/(\d+(?:\.\d+)?)\s*[x×*✕]\s*(\d+(?:\.\d+)?)(?:\s*[x×*✕]\s*(\d+(?:\.\d+)?))?/i);
  if (match) {
    const mm = /\d\s*(?:mm|ملم|مم)(?![a-z\u0600-\u06FF])/i.test(normalized) ? 10 : 1;
    const [w, h, d] = [match[1], match[2], match[3]].map((v) => (v === undefined ? undefined : Number(v) / mm));
    if (w && h && w > 0 && h > 0) return { wCm: round1(w), hCm: round1(h), ...(d ? { depthCm: round1(d) } : {}) };
  }
  const paper = normalized.match(/\bA([3-6])\b/i);
  if (paper) {
    const [w, h] = PAPER_SIZES[`A${paper[1]}`];
    return { wCm: w, hCm: h };
  }
  return null;
}

const round1 = (n: number) => Math.round(n * 100) / 100;

/** "24 صفحة", "24 صفحات", "24 pages", "24p" → 24. */
export function parsePages(text: string): number | null {
  const match = normalizeDigits(text).match(/(\d+)\s*(?:صفح(?:ة|ات)?|pages?|pgs?|p(?![a-z]))/i);
  const pages = match ? Number(match[1]) : NaN;
  return Number.isInteger(pages) && pages > 0 ? pages : null;
}

/** The engine only knows A5 and A4 booklets. */
export function parseBookletSize(text: string): "A5" | "A4" {
  return /\bA4\b/i.test(text) ? "A4" : "A5";
}

export interface NoteHints {
  lamSides?: 1;
  sides?: 2;
}

/** Hints only — "مطفي" / "لامنيشن" → lamination 1 side, "وجهين" → 2 sides. The user can change everything. */
export function detectHints(notes: string): NoteHints {
  const hints: NoteHints = {};
  if (/مطفي|مطفى|لامنيشن|لامينيشن|laminat/i.test(notes)) hints.lamSides = 1;
  if (/وجهين|وجهان|double[- ]?sided|2 sides/i.test(notes)) hints.sides = 2;
  return hints;
}

// ───────────────────────────── Rows ─────────────────────────────

export type CutMode = "none" | "manual" | "diecut";

/** One editable row of the sheet. Numbers are strings so a half-typed value doesn't fight the input. */
export interface PriceRow {
  id: string;
  product: QuoteProductKey;
  mode: PricingMode;
  /** The customer's size text, editable; "w × h" is read from it live. Boxes and bags use `dims` instead. */
  size: string;
  /**
   * Boxes and bags: the FINISHED size in cm, three numbers. Box (tuck): length, width, height.
   * Bag: width, gusset (depth), height. The engine derives the flat size from it.
   */
  dims: [string, string, string];
  /** Boxes and bags, advanced: the real flat size of a dieline you already have ("w × h" cm) — overrides the formula. */
  flatOverride: string;
  qty: string;
  sides: 1 | 2;
  /** "" = not chosen yet (stickers / other have no default). */
  material: MaterialKey | "";
  lamSides: 0 | 1 | 2;
  cut: CutMode;
  /** Flat charge for manual cutting; "" lets the engine use its default. */
  cutCharge: string;
  forceSheet: SheetName | "";
  forceUps: string;
  pages: string;
  bookletSize: "A5" | "A4";
  unitPrice: string;
  /** The customer's own notes — repeated on the message. */
  notes: string;
}

/** Prefills a row from a request item: product defaults, parsed size/pages, hints from the notes. */
export function buildRow(item: QuoteRequestItem, id: string): PriceRow {
  const product: QuoteProductKey = isQuoteProductKey(item.product) ? item.product : "other";
  const hints = detectHints(item.notes);
  const mode = defaultMode(product);
  return {
    id,
    product,
    mode,
    size: item.size,
    dims: dimsFromSize(item.size),
    flatOverride: "",
    qty: String(item.quantity),
    sides: hints.sides ?? 1,
    material: DEFAULT_MATERIAL[product] ?? "",
    lamSides: hints.lamSides ?? 0,
    cut: isBoxOrBag(product) ? "diecut" : "none",
    cutCharge: "",
    forceSheet: "",
    forceUps: "",
    pages: String(parsePages(`${item.size} ${item.notes}`) ?? ""),
    bookletSize: parseBookletSize(item.size),
    unitPrice: "",
    notes: item.notes,
  };
}

/** Changing the product re-applies its default mode and material (the user can still change them). */
export function withProduct(row: PriceRow, product: QuoteProductKey): PriceRow {
  return {
    ...row,
    product,
    mode: defaultMode(product),
    material: DEFAULT_MATERIAL[product] ?? "",
    cut: isBoxOrBag(product) ? "diecut" : row.cut === "diecut" ? "none" : row.cut,
  };
}

// ───────────────────────────── Running the engine ─────────────────────────────

export const MARKUP_HELP = "فاضي = يحسب من الجدول حسب الكلفة";

/** Boxes and bags are priced with `priceBox`: the customer gives the FINISHED size and the engine derives the flat size. */
export function isBoxOrBag(product: QuoteProductKey): boolean {
  return product === "box" || product === "paper_bag";
}

/** "10x10x10" → ["10", "10", "10"]; a size with fewer than three numbers leaves the rest empty for the user to fill. */
export function dimsFromSize(size: string): [string, string, string] {
  const parsed = parseSize(size);
  if (!parsed) return ["", "", ""];
  return [String(parsed.wCm), String(parsed.hCm), parsed.depthCm !== undefined ? String(parsed.depthCm) : ""];
}

/** Labels of the three finished-size fields (cm), in the order they are entered. */
export const DIM_LABELS: Record<"box" | "paper_bag", [string, string, string]> = {
  box: ["الطول", "العرض", "الارتفاع"],
  paper_bag: ["العرض", "العمق (الجانب)", "الارتفاع"],
};

function parseDims(dims: [string, string, string]): [number, number, number] | null {
  const numbers = dims.map((d) => Number(normalizeDigits(d).replace(/,/g, ".")));
  return numbers.every((n) => Number.isFinite(n) && n > 0) ? (numbers as [number, number, number]) : null;
}

const cm = (n: number) => String(Math.round(n * 100) / 100);

/** The flat (unfolded) size the engine works from for a box or bag row — from the dieline override, else the formula. */
export function derivedFlatSize(row: PriceRow): [number, number] | null {
  if (!isBoxOrBag(row.product)) return null;
  const override = row.flatOverride.trim() === "" ? null : parseSize(row.flatOverride);
  if (override) return [override.wCm, override.hCm];
  const dims = parseDims(row.dims);
  if (!dims) return null;
  return row.product === "box" ? tuckBoxFlat(...dims) : bagFlat(...dims);
}

export const flatSizeText = (flat: [number, number]) => `${cm(flat[0])}×${cm(flat[1])}`;

/** The engine's "does not fit any digital sheet" → a clear message that says what to do next. */
function fitError(engineMessage: string): string {
  const size = engineMessage.match(/Size ([\d.]+×[\d.]+) cm/)?.[1];
  return `هذا الحجم${size ? ` (${size} سم)` : ""} ما يدخل في أفراخ الديجيتال، استخدموا أوفست. أو اكتبوا المقاس المفرود، أو اختاروا الفرخ والقطع يدويًا من "متقدم".`;
}

function positiveInt(text: string): number | null {
  const n = Number(text);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function optionalNumber(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

export type RowResult = { ok: true; item: ItemResult } | { ok: false; error: string };

/** Prices one row. Never throws — a row that can't be priced says why. */
export function priceRow(row: PriceRow, markupPct?: number): RowResult {
  const label = PRICING_PRODUCT_LABELS[row.product];
  const qty = positiveInt(row.qty);
  if (qty === null) return { ok: false, error: "الكمية لازم تكون رقم صحيح أكبر من 0" };

  try {
    if (row.mode === "fixed") {
      const unit = Number(row.unitPrice);
      if (row.unitPrice.trim() === "" || !Number.isFinite(unit) || unit < 0) {
        return { ok: false, error: "اكتبوا سعر الحبة" };
      }
      return { ok: true, item: priceFixed(label, qty, unit) };
    }

    if (row.mode === "booklet") {
      const pages = positiveInt(row.pages);
      if (pages === null) return { ok: false, error: "اكتبوا عدد الصفحات" };
      return {
        ok: true,
        item: priceBooklet({
          label,
          size: row.bookletSize,
          pages,
          qty,
          ...(row.material ? { inner: row.material } : {}),
          coverLamSides: row.lamSides,
          ...(markupPct !== undefined ? { markupPct } : {}),
        }),
      };
    }

    // flat
    const forceUps = row.forceUps.trim() === "" ? undefined : positiveInt(row.forceUps);
    if (forceUps === null) return { ok: false, error: "عدد القطع في الفرخ لازم يكون رقم صحيح" };
    if (!row.material) return { ok: false, error: "اختاروا الخامة" };
    const shared = {
      label,
      qty,
      sides: row.sides,
      material: row.material,
      lamSides: row.lamSides,
      ...(row.forceSheet ? { forceSheet: row.forceSheet } : {}),
      ...(forceUps !== undefined ? { forceUps } : {}),
      ...(markupPct !== undefined ? { markupPct } : {}),
    };

    if (isBoxOrBag(row.product)) {
      // Finished size in, flat size + sheet + pieces per sheet derived by the engine (always die-cut).
      const dims = parseDims(row.dims);
      const labels = DIM_LABELS[row.product === "box" ? "box" : "paper_bag"];
      if (!dims) return { ok: false, error: `اكتبوا الأبعاد الثلاثة بالسم: ${labels.join("، ")}` };
      let flatOverride: [number, number] | undefined;
      if (row.flatOverride.trim() !== "") {
        const parsed = parseSize(row.flatOverride);
        if (!parsed) return { ok: false, error: "ما قدرت أقرأ المقاس المفرود — اكتبوه مثل 42×31" };
        flatOverride = [parsed.wCm, parsed.hCm];
      }
      return {
        ok: true,
        item: priceBox({
          ...shared,
          kind: row.product === "box" ? "tuck" : "bag",
          dims,
          ...(flatOverride ? { flatOverride } : {}),
        }),
      };
    }

    const size = parseSize(row.size);
    if (!size) return { ok: false, error: "ما قدرت أقرأ المقاس — اكتبوه مثل 10×10" };
    return {
      ok: true,
      item: priceFlat({
        ...shared,
        wCm: size.wCm,
        hCm: size.hCm,
        cut: row.cut,
        ...(row.cut === "manual" && optionalNumber(row.cutCharge) !== undefined
          ? { cutCharge: optionalNumber(row.cutCharge) }
          : {}),
      }),
    };
  } catch (error) {
    if (error instanceof Error && /does not fit any (digital )?sheet/i.test(error.message)) {
      return { ok: false, error: fitError(error.message) };
    }
    return { ok: false, error: error instanceof Error ? error.message : "تعذّر حساب السعر" };
  }
}

export interface QuoteResult {
  /** One per row, in order. */
  rows: RowResult[];
  /** Present only when every row priced. */
  options: [QuoteOption, QuoteOption] | null;
  items: ItemResult[];
}

/** Prices every row, then assembles the quote once (the payment-link fee is added once, by the engine). */
export function priceQuote(rows: PriceRow[], markupText: string): QuoteResult {
  const markup = optionalNumber(markupText);
  const results = rows.map((row) => priceRow(row, markup));
  const items = results.flatMap((r) => (r.ok ? [r.item] : []));
  const allOk = results.length > 0 && items.length === results.length;
  return { rows: results, items, options: allOk ? assembleQuote(items) : null };
}

// ───────────────────────────── Customer message ─────────────────────────────

/** "لامنيشن مطفي", "وجهين", "قص دايكت" … — what the customer is getting, never what it costs. */
export function finishingParts(row: PriceRow): string[] {
  const parts: string[] = [];
  if (row.mode === "flat" && row.sides === 2) parts.push("طباعة وجهين");
  if (row.mode !== "fixed" && row.lamSides > 0) parts.push(row.lamSides === 2 ? "لامنيشن مطفي وجهين" : "لامنيشن مطفي");
  if (row.mode === "flat" && row.cut === "manual") parts.push("قص يدوي");
  if (row.mode === "flat" && row.cut === "diecut") parts.push("قص دايكت");
  return parts;
}

function sizeLine(row: PriceRow): string {
  if (row.mode === "booklet") return `${row.bookletSize}`;
  if (row.mode === "flat" && isBoxOrBag(row.product)) {
    const dims = parseDims(row.dims);
    return dims ? `${dims.map(cm).join("×")} سم` : "";
  }
  const text = row.size.trim();
  if (!text) return "";
  return /سم|cm|مم|mm/i.test(text) || !/\d/.test(text) ? text : `${text} سم`;
}

export interface MessageRequest {
  requestNumber: string;
  customerName: string;
  fulfillmentType: "pickup" | "delivery";
}

/** The item block for each row, then the hand-over — the `details` of arabicMessage. */
export function buildMessageDetails(rows: PriceRow[], fulfillmentType: "pickup" | "delivery"): string[] {
  const details: string[] = [];
  rows.forEach((row, index) => {
    if (index > 0) details.push("");
    details.push(`*${PRICING_PRODUCT_LABELS[row.product]}*`);
    const size = sizeLine(row);
    if (size) details.push(`• المقاس: ${size}`);
    if (row.mode === "booklet" && positiveInt(row.pages)) details.push(`• عدد الصفحات: ${positiveInt(row.pages)}`);
    details.push(`• الكمية: ${positiveInt(row.qty) ?? row.qty}`);
    const finishing = finishingParts(row);
    if (finishing.length > 0) details.push(`• التشطيب: ${finishing.join("، ")}`);
    if (row.notes.trim()) details.push(`• ملاحظات: ${row.notes.trim()}`);
  });
  details.push("", `• التسليم: ${fulfillmentType === "delivery" ? "توصيل" : "استلام من المحل"}`);
  return details;
}

/** The WhatsApp-ready text for one option. Customer-facing: no cost, markup, reserve or fee. */
export function buildCustomerMessage(request: MessageRequest, rows: PriceRow[], option: QuoteOption): string {
  return arabicMessage({
    quoteNo: request.requestNumber,
    customer: request.customerName,
    details: buildMessageDetails(rows, request.fulfillmentType),
    option,
  });
}

/** wa.me link with the message pre-filled. The number is digits only, no + or spaces. */
export function whatsappLinkWithText(mobile: string, text: string): string {
  return `https://wa.me/${mobile.replace(/\D/g, "")}?text=${encodeURIComponent(text)}`;
}

// ───────────────────────────── QuickBooks estimate ─────────────────────────────

export interface EstimateLineDraft {
  /** Picks the QuickBooks item the line is booked against. */
  product: QuoteProductKey;
  description: string;
  qty: number;
  /** 6+ decimals, so qty × unit comes to the line total. */
  unitPrice: number;
  /** The engine's line total (payment-link fee already folded in). */
  amount: number;
}

/** One estimate line per item, from the chosen option — the fee is never its own line. */
export function buildEstimateLines(rows: PriceRow[], option: QuoteOption): EstimateLineDraft[] {
  return option.lines.map((line, index) => {
    const row = rows[index];
    const bits = [
      PRICING_PRODUCT_LABELS[row.product],
      row.mode === "booklet" ? `${row.bookletSize}، ${positiveInt(row.pages) ?? row.pages} صفحة` : sizeLine(row),
      ...finishingParts(row),
    ].filter(Boolean);
    return {
      product: row.product,
      description: bits.join("، "),
      qty: line.qty,
      unitPrice: exactUnitPrice(line.total, line.qty),
      amount: line.total,
    };
  });
}

/**
 * total ÷ qty to 6 decimals — more only if 6 would make qty × unit round to a
 * different 3-decimal total (a big run), so QuickBooks' own qty × unit agrees
 * with the quoted line.
 */
export function exactUnitPrice(total: number, qty: number): number {
  for (const digits of [6, 7, 8]) {
    const unit = Number((total / qty).toFixed(digits));
    if (Math.round(qty * unit * 1000) === Math.round(total * 1000)) return unit;
  }
  return Number((total / qty).toFixed(8));
}
