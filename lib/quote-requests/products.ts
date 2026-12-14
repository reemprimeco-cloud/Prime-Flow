/**
 * The product list on the public request form (/order-request), plus what
 * the shop knows about each one that the customer is never asked: the paper.
 * No "server-only" import — the form (client) and the manager page / server
 * actions all read this one table.
 */

export const QUOTE_PRODUCT_KEYS = [
  "business_card",
  "brochure_flyer",
  "sticker_paper",
  "sticker_waterproof",
  "sticker_uv",
  "booklet",
  "notebook",
  "paper_bag",
  "box",
  "calendar",
  "rollup_banner",
  "other",
] as const;

export type QuoteProductKey = (typeof QUOTE_PRODUCT_KEYS)[number];

interface Bilingual {
  ar: string;
  en: string;
}

export interface QuoteProductInfo {
  label: Bilingual;
  /** Shown as the size field's placeholder ("مثال: …") for this product. */
  sizeExample: Bilingual;
  /** Decided internally from the product. Staff-only; null when there is no standard. */
  paper: Bilingual | null;
}

export const QUOTE_PRODUCTS: Record<QuoteProductKey, QuoteProductInfo> = {
  business_card: {
    label: { ar: "كروت (بزنس كارد)", en: "Business cards" },
    sizeExample: { ar: "9×5.5 سم", en: "9×5.5 cm" },
    paper: { ar: "300-350 جرام", en: "300–350 gsm" },
  },
  brochure_flyer: {
    label: { ar: "بروشور / فلاير", en: "Brochure / flyer" },
    sizeExample: { ar: "A5 أو 21×10 سم", en: "A5 or 21×10 cm" },
    paper: { ar: "170 جرام", en: "170 gsm" },
  },
  sticker_paper: {
    label: { ar: "ستيكر ورق عادي", en: "Paper sticker" },
    sizeExample: { ar: "5×5 سم", en: "5×5 cm" },
    paper: { ar: "ستيكر ورق عادي", en: "Plain paper sticker" },
  },
  sticker_waterproof: {
    label: { ar: "ستيكر ضد الماء", en: "Waterproof sticker" },
    sizeExample: { ar: "5×5 سم", en: "5×5 cm" },
    paper: { ar: "ستيكر ضد الماء", en: "Waterproof sticker" },
  },
  sticker_uv: {
    label: { ar: "ستيكر UV", en: "UV sticker" },
    sizeExample: { ar: "5×5 سم", en: "5×5 cm" },
    paper: { ar: "ستيكر UV", en: "UV sticker" },
  },
  booklet: {
    label: { ar: "كتيب", en: "Booklet" },
    sizeExample: { ar: "A5، 24 صفحة", en: "A5, 24 pages" },
    paper: { ar: "170 جرام", en: "170 gsm" },
  },
  notebook: {
    label: { ar: "دفتر ملاحظات", en: "Notepad" },
    sizeExample: { ar: "A5", en: "A5" },
    paper: { ar: "80 جرام", en: "80 gsm" },
  },
  paper_bag: {
    label: { ar: "كيس ورقي", en: "Paper bag" },
    sizeExample: { ar: "25×30×10 سم", en: "25×30×10 cm" },
    paper: { ar: "250 جرام", en: "250 gsm" },
  },
  box: {
    label: { ar: "علبة", en: "Box" },
    sizeExample: { ar: "10×10×5 سم", en: "10×10×5 cm" },
    paper: { ar: "300-350 جرام", en: "300–350 gsm" },
  },
  calendar: {
    label: { ar: "تقويم", en: "Calendar" },
    sizeExample: { ar: "A4 أو 30×40 سم", en: "A4 or 30×40 cm" },
    paper: { ar: "350 جرام", en: "350 gsm" },
  },
  rollup_banner: {
    label: { ar: "رول أب / بنر", en: "Roll-up / banner" },
    sizeExample: { ar: "85×200 سم", en: "85×200 cm" },
    paper: { ar: "خامة قياسية", en: "Standard material" },
  },
  other: {
    label: { ar: "شي ثاني (اكتب وصفه في الملاحظات)", en: "Something else (describe it in the notes)" },
    sizeExample: { ar: "اكتب المقاس لو تعرفه", en: "Write the size if you know it" },
    paper: null,
  },
};

export function isQuoteProductKey(value: unknown): value is QuoteProductKey {
  return typeof value === "string" && (QUOTE_PRODUCT_KEYS as readonly string[]).includes(value);
}

/** Label for a stored product key; falls back to the raw value for a key this build doesn't know. */
export function quoteProductLabel(product: string, lang: "ar" | "en" = "ar"): string {
  return isQuoteProductKey(product) ? QUOTE_PRODUCTS[product].label[lang] : product;
}

/** Internal paper for a stored product key — staff-facing only. */
export function quoteProductPaper(product: string, lang: "ar" | "en" = "ar"): string | null {
  return isQuoteProductKey(product) ? (QUOTE_PRODUCTS[product].paper?.[lang] ?? null) : null;
}
