"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { requireAdmin } from "@/lib/auth/guards";
import { createServiceClient } from "@/lib/supabase/server";
import { broadcast, CHANNELS } from "@/lib/realtime/channels";
import { isDemoMode } from "@/lib/demo/mode";
import { getDemoQuoteRequests } from "@/lib/demo/data";
import { signUrls } from "@/lib/actions/orders";
import { ESTIMATE_ITEM_BY_PRODUCT } from "@/lib/quote-requests/estimate-items";
import { formatQuoteNumber, parseQuoteItems, quickBooksEstimateUrl, type QuoteRequestItem } from "@/lib/quote-requests/format";
import { QUOTE_PRODUCT_KEYS, type QuoteProductKey } from "@/lib/quote-requests/products";
import {
  createCustomer,
  createEstimate,
  estimateItemName,
  findCustomerByDisplayName,
  findItemByName,
  isQuickBooksConfigured,
  qboDisplayName,
} from "@/lib/quickbooks/client";
import type { OrderFileType, QuoteRequestStatus } from "@/types/database.types";

const DEMO_WRITE_ERROR = "This is a read-only demo — writes are disabled.";

export interface QuoteRequestFile {
  id: string;
  name: string;
  fileType: OrderFileType;
  /** Short-lived signed URL; null when the file couldn't be signed. */
  url: string | null;
}

export interface QuoteRequestListItem {
  id: string;
  requestNumber: string;
  customerName: string;
  customerMobile: string;
  preferredLanguage: "ar" | "en";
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
  status: QuoteRequestStatus;
  createdAt: string;
  files: QuoteRequestFile[];
  /** The price the manager approved in "Price this"; null until then. */
  approvedQuote: ApprovedQuote | null;
  /** The QuickBooks estimate made from it; null until created. */
  estimate: QuoteRequestEstimate | null;
}

export interface ApprovedQuoteLine {
  product: QuoteProductKey;
  description: string;
  qty: number;
  unitPrice: number;
  amount: number;
}

export interface ApprovedQuote {
  option: "A" | "B";
  total: number;
  lines: ApprovedQuoteLine[];
}

export interface QuoteRequestEstimate {
  id: string;
  docNumber: string | null;
  url: string;
}


const QUOTE_REQUEST_COLUMNS =
  "id, request_seq, customer_name, customer_mobile, preferred_language, items, fulfillment_type, preferred_date, preferred_time, delivery_area, delivery_block, delivery_street, delivery_building_number, delivery_address, delivery_map_link, status, created_at, approved_quote, qb_estimate_id, qb_estimate_number";

/** Newest first. Closed requests stay (a customer can come back); the page filters by status. */
export async function listQuoteRequests(): Promise<QuoteRequestListItem[]> {
  await requireAdmin();
  if (isDemoMode()) return getDemoQuoteRequests();
  const supabase = createServiceClient();

  const { data: requests, error } = await supabase
    .from("quote_requests")
    .select(QUOTE_REQUEST_COLUMNS)
    .order("created_at", { ascending: false })
    .limit(300);
  if (error) throw new Error(error.message);
  if (!requests || requests.length === 0) return [];

  const { data: files } = await supabase
    .from("quote_request_files")
    .select("id, quote_request_id, file_type, storage_path, file_name")
    .in(
      "quote_request_id",
      requests.map((r) => r.id)
    );

  const [imageUrls, designUrls] = await Promise.all([
    signUrls(
      supabase,
      "product-images",
      (files ?? []).filter((f) => f.file_type === "product_image").map((f) => f.storage_path)
    ),
    signUrls(
      supabase,
      "design-files",
      (files ?? []).filter((f) => f.file_type === "design_file").map((f) => f.storage_path)
    ),
  ]);

  return requests.map((r) => ({
    id: r.id,
    requestNumber: formatQuoteNumber(r.request_seq),
    customerName: r.customer_name,
    customerMobile: r.customer_mobile,
    preferredLanguage: r.preferred_language,
    items: parseQuoteItems(r.items),
    fulfillmentType: r.fulfillment_type,
    preferredDate: r.preferred_date,
    preferredTime: r.preferred_time,
    deliveryArea: r.delivery_area,
    deliveryBlock: r.delivery_block,
    deliveryStreet: r.delivery_street,
    deliveryBuildingNumber: r.delivery_building_number,
    deliveryAddress: r.delivery_address,
    deliveryMapLink: r.delivery_map_link,
    status: r.status,
    createdAt: r.created_at,
    approvedQuote: parseApprovedQuote(r.approved_quote),
    estimate: r.qb_estimate_id
      ? { id: r.qb_estimate_id, docNumber: r.qb_estimate_number, url: quickBooksEstimateUrl(r.qb_estimate_id) }
      : null,
    files: (files ?? [])
      .filter((f) => f.quote_request_id === r.id)
      .map((f) => ({
        id: f.id,
        name: f.file_name,
        fileType: f.file_type,
        url: (f.file_type === "product_image" ? imageUrls : designUrls).get(f.storage_path) ?? null,
      })),
  }));
}

/** How many requests are still waiting for a price — the badge on the nav. */
export async function countNewQuoteRequests(): Promise<number> {
  await requireAdmin();
  if (isDemoMode()) return getDemoQuoteRequests().filter((r) => r.status === "new").length;
  const supabase = createServiceClient();
  const { count, error } = await supabase
    .from("quote_requests")
    .select("id", { count: "exact", head: true })
    .eq("status", "new");
  if (error) return 0;
  return count ?? 0;
}

/**
 * Moves a request along: new → quoted → invoiced, or closed (no answer /
 * declined), and back again. Purely the manager's own bookkeeping — it does
 * not create an order or touch QuickBooks; the order reaches the board from
 * the paid invoice.
 */
export async function setQuoteRequestStatus(requestId: string, status: QuoteRequestStatus): Promise<void> {
  const session = await requireAdmin();
  if (isDemoMode()) throw new Error(DEMO_WRITE_ERROR);
  const supabase = createServiceClient();

  const { data, error } = await supabase
    .from("quote_requests")
    .update({
      status,
      // "new" means nobody has handled it (again) — clear who did.
      handled_by: status === "new" ? null : session.employeeId,
      handled_at: status === "new" ? null : new Date().toISOString(),
    })
    .eq("id", requestId)
    .select("id");
  if (error) throw new Error(error.message);
  if (!data || data.length === 0) throw new Error("Quote request not found");

  await broadcast(CHANNELS.quoteRequests, "quote_request.updated", { requestId });
  revalidatePath("/quote-requests");
}

// ---------------------------------------------------------------------------
// Approved price + QuickBooks estimate ("Price this" → QE)
// ---------------------------------------------------------------------------

const estimateLineSchema = z.object({
  product: z.enum(QUOTE_PRODUCT_KEYS),
  description: z.string().trim().min(1).max(500),
  qty: z.number().int().positive().max(1_000_000),
  unitPrice: z.number().nonnegative().max(100_000),
  amount: z.number().nonnegative().max(10_000_000),
});

const approvedQuoteSchema = z.object({
  option: z.enum(["A", "B"]),
  total: z.number().nonnegative().max(10_000_000),
  lines: z.array(estimateLineSchema).min(1).max(50),
});

const approveQuoteSchema = z.object({
  requestId: z.string().uuid(),
  quote: approvedQuoteSchema,
});

/** Reads the stored jsonb back into a typed quote; anything malformed counts as "not approved". */
function parseApprovedQuote(value: unknown): ApprovedQuote | null {
  const parsed = approvedQuoteSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export type ApproveQuotePriceResult = { ok: true } | { ok: false; message: string };

/**
 * Saves the price the manager approved in "Price this" on the request (and
 * moves a New request to Quoted). It touches nothing in QuickBooks — the
 * estimate is a separate, explicit tap (`createQuoteEstimate`) made from
 * exactly these saved lines. Refused once an estimate exists: that document
 * is in QuickBooks now and a different price here would no longer match it.
 */
export async function approveQuotePrice(input: {
  requestId: string;
  quote: { option: "A" | "B"; total: number; lines: ApprovedQuoteLine[] };
}): Promise<ApproveQuotePriceResult> {
  const session = await requireAdmin();
  if (isDemoMode()) return { ok: false, message: DEMO_WRITE_ERROR };
  const parsed = approveQuoteSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Invalid price." };

  const supabase = createServiceClient();
  const { data: request, error } = await supabase
    .from("quote_requests")
    .select("status, qb_estimate_id")
    .eq("id", parsed.data.requestId)
    .maybeSingle();
  if (error) return { ok: false, message: error.message };
  if (!request) return { ok: false, message: "Quote request not found." };
  if (request.qb_estimate_id) {
    return { ok: false, message: "A QuickBooks estimate already exists for this request — change the price there." };
  }

  const { error: updateError } = await supabase
    .from("quote_requests")
    .update({
      approved_quote: parsed.data.quote,
      ...(request.status === "new"
        ? { status: "quoted" as const, handled_by: session.employeeId, handled_at: new Date().toISOString() }
        : {}),
    })
    .eq("id", parsed.data.requestId);
  if (updateError) return { ok: false, message: updateError.message };

  await broadcast(CHANNELS.quoteRequests, "quote_request.updated", { requestId: parsed.data.requestId });
  revalidatePath("/quote-requests");
  return { ok: true };
}

export type CreateQuoteEstimateResult =
  | {
      ok: true;
      estimateId: string;
      docNumber: string | null;
      total: number;
      customerName: string;
      url: string;
      /** True when the estimate already existed and nothing new was created. */
      existing?: boolean;
    }
  | { ok: false; message: string };

/**
 * Creates a QuickBooks *Estimate* (never an invoice) for a quote request from
 * the price the manager approved (`approveQuotePrice`) — it never takes lines
 * from the client, so an estimate can't be made from a price nobody approved.
 * The customer — name and mobile — comes from the saved request. Nothing is
 * emailed: this only creates the document, and its id is stored on the request
 * so a second tap returns the same estimate instead of making another.
 * Returns `{ok:false}` instead of throwing, because a thrown server-action
 * error is masked in production.
 */
export async function createQuoteEstimate(input: { requestId: string }): Promise<CreateQuoteEstimateResult> {
  await requireAdmin();
  if (isDemoMode()) return { ok: false, message: DEMO_WRITE_ERROR };
  const requestId = z.string().uuid().safeParse(input?.requestId);
  if (!requestId.success) return { ok: false, message: "Invalid request." };
  if (!isQuickBooksConfigured()) return { ok: false, message: "QuickBooks isn't configured." };

  const supabase = createServiceClient();
  const { data: request, error } = await supabase
    .from("quote_requests")
    .select("request_seq, customer_name, customer_mobile, approved_quote, qb_estimate_id, qb_estimate_number")
    .eq("id", requestId.data)
    .maybeSingle();
  if (error) return { ok: false, message: error.message };
  if (!request) return { ok: false, message: "Quote request not found." };

  if (request.qb_estimate_id) {
    const saved = parseApprovedQuote(request.approved_quote);
    return {
      ok: true,
      estimateId: request.qb_estimate_id,
      docNumber: request.qb_estimate_number,
      total: saved?.total ?? 0,
      customerName: request.customer_name,
      url: quickBooksEstimateUrl(request.qb_estimate_id),
      existing: true,
    };
  }

  const quote = parseApprovedQuote(request.approved_quote);
  if (!quote) return { ok: false, message: "Approve the price first (Price this → Approve price)." };

  try {
    const displayName = qboDisplayName(request.customer_name);
    if (!displayName) return { ok: false, message: "The customer has no name." };

    // One QuickBooks item per product (so sales report per product); the
    // generic item stands in for any product whose own item isn't there.
    const fallbackName = estimateItemName();
    const fallback = await findItemByName(supabase, fallbackName);
    const itemIds = new Map<string, string>();
    for (const line of quote.lines) {
      const wanted = ESTIMATE_ITEM_BY_PRODUCT[line.product];
      if (itemIds.has(wanted)) continue;
      const found = wanted === fallbackName ? fallback : await findItemByName(supabase, wanted);
      const id = (found ?? fallback)?.Id;
      if (!id) {
        return { ok: false, message: `QuickBooks has no active item named “${wanted}” or “${fallbackName}”. Create one as a Service, then try again.` };
      }
      itemIds.set(wanted, id);
    }

    const customer =
      (await findCustomerByDisplayName(supabase, displayName)) ??
      (await createCustomer(supabase, displayName, request.customer_mobile));

    const estimate = await createEstimate(supabase, {
      customerId: customer.Id,
      lines: quote.lines.map(({ product, ...line }) => ({ ...line, itemId: itemIds.get(ESTIMATE_ITEM_BY_PRODUCT[product])! })),
      privateNote: `Prime Flow ${formatQuoteNumber(request.request_seq)}`,
    });

    // Remember it. If this write fails the estimate still exists in
    // QuickBooks, so say so rather than pretend nothing happened.
    const { error: saveError } = await supabase
      .from("quote_requests")
      .update({ qb_estimate_id: estimate.id, qb_estimate_number: estimate.docNumber })
      .eq("id", requestId.data);
    if (saveError) console.error(`[quote-requests] estimate ${estimate.id} created but not saved on the request`, saveError);

    await broadcast(CHANNELS.quoteRequests, "quote_request.updated", { requestId: requestId.data });
    revalidatePath("/quote-requests");
    return {
      ok: true,
      estimateId: estimate.id,
      docNumber: estimate.docNumber,
      total: estimate.total,
      customerName: displayName,
      url: quickBooksEstimateUrl(estimate.id),
    };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "QuickBooks request failed." };
  }
}
