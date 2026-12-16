import { quoteProductLabel, quoteProductPaper } from "@/lib/quote-requests/products";

/**
 * Shared by the manager page and the server actions — no "server-only" so
 * the client can build the copy text and the WhatsApp link itself.
 */

export interface QuoteRequestItem {
  /** A key from lib/quote-requests/products.ts. */
  product: string;
  size: string;
  quantity: number;
  notes: string;
}

export interface QuoteRequestFields {
  requestNumber: string;
  customerName: string;
  customerMobile: string;
  items: QuoteRequestItem[];
  fulfillmentType: "pickup" | "delivery";
  preferredDate: string | null;
  preferredTime: string | null;
  deliveryArea: string | null;
  deliveryBlock: string | null;
  deliveryStreet: string | null;
  deliveryBuildingNumber: string | null;
  deliveryAddress: string | null;
  deliveryMapLink: string | null;
}

/** "Q-101" — the number the customer sees on the confirmation screen. */
export function formatQuoteNumber(seq: number | string): string {
  return `Q-${seq}`;
}

/** Narrows the stored jsonb back to items; anything malformed is dropped rather than shown half-broken. */
export function parseQuoteItems(value: unknown): QuoteRequestItem[] {
  if (!Array.isArray(value)) return [];
  const items: QuoteRequestItem[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    if (typeof row.product !== "string") continue;
    items.push({
      product: row.product,
      size: typeof row.size === "string" ? row.size : "",
      quantity: typeof row.quantity === "number" ? row.quantity : Number(row.quantity) || 0,
      notes: typeof row.notes === "string" ? row.notes : "",
    });
  }
  return items;
}

/** The local 8 digits of a stored +965 number, spaced like it's said aloud: "5000 1111". */
export function formatKuwaitMobile(mobile: string): string {
  const local = mobile.replace(/^\+965/, "");
  return /^\d{8}$/.test(local) ? `${local.slice(0, 4)} ${local.slice(4)}` : mobile;
}

/** Where a QuickBooks estimate opens in QuickBooks Online. */
export function quickBooksEstimateUrl(estimateId: string): string {
  return `https://qbo.intuit.com/app/estimate?txnId=${encodeURIComponent(estimateId)}`;
}

/** wa.me link to the customer's number — opens a chat with no template needed (the person sending it is staff, from their own phone). */
export function whatsappChatLink(mobile: string): string {
  return `https://wa.me/${mobile.replace(/\D/g, "")}`;
}

function addressLine(request: QuoteRequestFields): string {
  const structured = [
    request.deliveryArea && `المنطقة ${request.deliveryArea}`,
    request.deliveryBlock && `قطعة ${request.deliveryBlock}`,
    request.deliveryStreet && `الشارع ${request.deliveryStreet}`,
    request.deliveryBuildingNumber && `مبنى/منزل ${request.deliveryBuildingNumber}`,
  ].filter(Boolean);
  return [structured.join("، "), request.deliveryAddress].filter(Boolean).join(" — ");
}

/**
 * The whole request as plain text, ready to paste to whoever prices it:
 * customer name and mobile, every item with its size, quantity, the paper
 * the shop uses for that product (staff-only — the customer never sees or
 * picks it) and notes, then how the customer wants it handed over.
 */
export function buildQuoteRequestText(request: QuoteRequestFields): string {
  const lines: string[] = [`طلب تسعير ${request.requestNumber}`, "", `الاسم: ${request.customerName}`];
  lines.push(`الجوال: ${request.customerMobile}`, "");

  request.items.forEach((item, index) => {
    const paper = quoteProductPaper(item.product);
    lines.push(`الصنف ${index + 1}: ${quoteProductLabel(item.product)}`);
    if (item.size) lines.push(`  المقاس: ${item.size}`);
    lines.push(`  الكمية: ${item.quantity}`);
    if (paper) lines.push(`  الورق: ${paper}`);
    if (item.notes) lines.push(`  ملاحظات/إضافات: ${item.notes}`);
  });

  lines.push("");
  if (request.fulfillmentType === "delivery") {
    lines.push("التسليم: توصيل");
    const address = addressLine(request);
    if (address) lines.push(`العنوان: ${address}`);
    if (request.deliveryMapLink) lines.push(`رابط الموقع: ${request.deliveryMapLink}`);
  } else {
    lines.push("التسليم: استلام من المحل");
  }
  const when = [request.preferredDate, request.preferredTime].filter(Boolean).join(" ");
  if (when) lines.push(`الموعد المفضل: ${when}`);

  return lines.join("\n");
}
