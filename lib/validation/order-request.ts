import { z } from "zod";

import { isQuoteProductKey, type QuoteProductKey } from "@/lib/quote-requests/products";
import { phoneKey, sanitizePhoneInput } from "@/lib/utils/phone";

interface ValidationMessages {
  nameRequired: string;
  mobileInvalid: string;
  productRequired: string;
  sizeRequired: string;
  wholeNumbers: string;
  positive: string;
  otherNeedsNotes: string;
  areaRequired: string;
  blockRequired: string;
  streetRequired: string;
  buildingRequired: string;
}

export type OrderRequestLanguage = "ar" | "en";

const MESSAGES: Record<OrderRequestLanguage, ValidationMessages> = {
  en: {
    nameRequired: "Your name is required",
    mobileInvalid: "Enter your 8-digit Kuwait mobile number, e.g. 5000 1111",
    productRequired: "Choose a product",
    sizeRequired: "Size is required — write “don't know” if you're not sure",
    wholeNumbers: "Whole numbers only",
    positive: "Must be greater than 0",
    otherNeedsNotes: "Describe what you need in the notes",
    areaRequired: "Area is required for delivery",
    blockRequired: "Block is required for delivery",
    streetRequired: "Street is required for delivery",
    buildingRequired: "Building number is required for delivery",
  },
  ar: {
    nameRequired: "الاسم مطلوب",
    mobileInvalid: "اكتبوا رقم الجوال الكويتي من 8 أرقام، مثال: 5000 1111",
    productRequired: "اختاروا المنتج",
    sizeRequired: "المقاس مطلوب — اكتبوا «ما أعرف» لو مو متأكدين",
    wholeNumbers: "أرقام صحيحة فقط",
    positive: "لازم يكون أكبر من 0",
    otherNeedsNotes: "اكتبوا وصف الطلب في الملاحظات",
    areaRequired: "المنطقة مطلوبة للتوصيل",
    blockRequired: "القطعة مطلوبة للتوصيل",
    streetRequired: "الشارع مطلوب للتوصيل",
    buildingRequired: "رقم المبنى مطلوب للتوصيل",
  },
};

/**
 * One line of the request: exactly the four things the customer is asked —
 * product (from the list), size, quantity, notes. Paper and gsm are never
 * asked; they're decided from the product (lib/quote-requests/products.ts).
 */
function buildItemSchema(m: ValidationMessages) {
  return z
    .object({
      product: z
        .string()
        .refine(isQuoteProductKey, m.productRequired)
        .transform((value) => value as QuoteProductKey),
      size: z.string().trim().min(1, m.sizeRequired).max(100),
      quantity: z.coerce.number().int(m.wholeNumbers).positive(m.positive),
      notes: z.string().trim().max(1000).optional().or(z.literal("")),
    })
    .superRefine((item, ctx) => {
      // "Something else" has no product to price from — the description is
      // all the shop has to go on.
      if (item.product === "other" && !item.notes) {
        ctx.addIssue({ code: "custom", path: ["notes"], message: m.otherNeedsNotes });
      }
    });
}

/**
 * The public request form's fields. The customer fills in who they are, one
 * or more items, and how they want it handed over; the shop prices it and
 * answers with a quote (lib/actions/order-request.ts saves it as a quote
 * request — never as an order).
 *
 * Takes a language so validation messages match whichever half of the
 * bilingual form the customer is looking at — English error text under an
 * Arabic form reads as broken, not just untranslated.
 */
export function createOrderRequestSchema(lang: OrderRequestLanguage) {
  const m = MESSAGES[lang];
  return z
    .object({
      customerName: z.string().trim().min(1, m.nameRequired).max(200),
      // Always stored as +965 and exactly 8 digits — the shop messages this
      // number back on WhatsApp, which needs E.164 to reach anyone. The
      // customer can type it however a phone keyboard gives it — "5000
      // 1111", "+965 5000 1111", "0096550001111", Arabic-Indic digits — and
      // phoneKey reduces it to the local 8 digits; anything that doesn't come
      // out as exactly 8 digits is rejected rather than guessed at, which is
      // what once let bad input through as an unreachable number.
      customerMobile: z
        .string()
        .trim()
        .max(30)
        .transform((val) => {
          const local = phoneKey(sanitizePhoneInput(val));
          return /^\d{8}$/.test(local) ? `+965${local}` : val;
        })
        .refine((val) => /^\+965\d{8}$/.test(val), m.mobileInvalid),
      items: z.array(buildItemSchema(m)).min(1, m.productRequired),
      fulfillmentType: z.enum(["pickup", "delivery"]),
      // Optional preferences — left blank, the shop agrees a time with the
      // customer when it sends the quote.
      deliveryDate: z.string().optional().or(z.literal("")),
      deliveryTime: z.string().optional().or(z.literal("")),
      deliveryAddress: z.string().trim().max(500).optional().or(z.literal("")),
      deliveryMapLink: z.string().trim().max(1000).optional().or(z.literal("")),
      // Structured Kuwait address — required (below) when fulfillmentType is
      // "delivery". This is what Armada actually prices delivery from
      // (area/block/street/building, not the free-text address above), per a
      // direct confirmation from an Armada integration engineer — see
      // lib/armada/client.ts and docs/ARMADA_DELIVERY.md.
      deliveryArea: z.string().trim().max(100).optional().or(z.literal("")),
      deliveryBlock: z.string().trim().max(30).optional().or(z.literal("")),
      deliveryStreet: z.string().trim().max(200).optional().or(z.literal("")),
      deliveryBuildingNumber: z.string().trim().max(30).optional().or(z.literal("")),
    })
    .superRefine((data, ctx) => {
      if (data.fulfillmentType !== "delivery") return;
      if (!data.deliveryArea) ctx.addIssue({ code: "custom", path: ["deliveryArea"], message: m.areaRequired });
      if (!data.deliveryBlock) ctx.addIssue({ code: "custom", path: ["deliveryBlock"], message: m.blockRequired });
      if (!data.deliveryStreet) ctx.addIssue({ code: "custom", path: ["deliveryStreet"], message: m.streetRequired });
      if (!data.deliveryBuildingNumber)
        ctx.addIssue({ code: "custom", path: ["deliveryBuildingNumber"], message: m.buildingRequired });
    });
}

/** English-message schema — the shape/type reference, and what the server action falls back to validating with when no language is submitted. */
export const orderRequestSchema = createOrderRequestSchema("en");

export type OrderRequestInput = z.infer<typeof orderRequestSchema>;
