import type { QuoteProductKey } from "@/lib/quote-requests/products";

/**
 * The QuickBooks item (matched by its Name) each product's estimate line is
 * booked against, so sales still report per product. Names are the shop's
 * existing items. A product whose item can't be found in QuickBooks falls back
 * to the generic one (`estimateItemName()` — "Paper print" by default).
 */
export const ESTIMATE_ITEM_BY_PRODUCT: Record<QuoteProductKey, string> = {
  business_card: "Cards",
  brochure_flyer: "Brochure",
  sticker_paper: "Paper Sticker",
  sticker_waterproof: "Vinyl Stickers WaterProof",
  sticker_uv: "UV DTF Sticker",
  booklet: "Booklet",
  notebook: "Note Book",
  paper_bag: "Paper Bag",
  box: "Box",
  calendar: "Desk Calendar",
  rollup_banner: "Roll up Banner",
  other: "Paper print",
};
