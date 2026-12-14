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
import { formatQuoteNumber, parseQuoteItems, type QuoteRequestItem } from "@/lib/quote-requests/format";
import { QUOTE_PRODUCT_KEYS } from "@/lib/quote-requests/products";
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
}

const QUOTE_REQUEST_COLUMNS =
  "id, request_seq, customer_name, customer_mobile, preferred_language, items, fulfillment_type, preferred_date, preferred_time, delivery_area, delivery_block, delivery_street, delivery_building_number, delivery_address, delivery_map_link, status, created_at";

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
// QuickBooks estimate ("Price this" → QE)
// ---------------------------------------------------------------------------

const estimateLineSchema = z.object({
  product: z.enum(QUOTE_PRODUCT_KEYS),
  description: z.string().trim().min(1).max(500),
  qty: z.number().int().positive().max(1_000_000),
  unitPrice: z.number().nonnegative().max(100_000),
  amount: z.number().nonnegative().max(10_000_000),
});

const createEstimateSchema = z.object({
  requestId: z.string().uuid(),
  lines: z.array(estimateLineSchema).min(1).max(50),
});

export type CreateQuoteEstimateResult =
  | { ok: true; estimateId: string; docNumber: string | null; total: number; customerName: string; url: string }
  | { ok: false; message: string };

/**
 * Creates a QuickBooks *Estimate* (never an invoice) for a quote request, from
 * the priced lines the "Price this" sheet sends. The customer — name and
 * mobile — comes from the saved request, not from the client. Nothing is
 * emailed: this only creates the document. Returns `{ok:false}` instead of
 * throwing, because a thrown server-action error is masked in production.
 */
export async function createQuoteEstimate(input: {
  requestId: string;
  lines: { product: string; description: string; qty: number; unitPrice: number; amount: number }[];
}): Promise<CreateQuoteEstimateResult> {
  await requireAdmin();
  if (isDemoMode()) return { ok: false, message: DEMO_WRITE_ERROR };
  const parsed = createEstimateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Invalid estimate lines." };
  if (!isQuickBooksConfigured()) return { ok: false, message: "QuickBooks isn't configured." };

  const supabase = createServiceClient();
  const { data: request, error } = await supabase
    .from("quote_requests")
    .select("request_seq, customer_name, customer_mobile")
    .eq("id", parsed.data.requestId)
    .maybeSingle();
  if (error) return { ok: false, message: error.message };
  if (!request) return { ok: false, message: "Quote request not found." };

  try {
    const displayName = qboDisplayName(request.customer_name);
    if (!displayName) return { ok: false, message: "The customer has no name." };

    // One QuickBooks item per product (so sales report per product); the
    // generic item stands in for any product whose own item isn't there.
    const fallbackName = estimateItemName();
    const fallback = await findItemByName(supabase, fallbackName);
    const itemIds = new Map<string, string>();
    for (const line of parsed.data.lines) {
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
      lines: parsed.data.lines.map(({ product, ...line }) => ({ ...line, itemId: itemIds.get(ESTIMATE_ITEM_BY_PRODUCT[product])! })),
      privateNote: `Prime Flow ${formatQuoteNumber(request.request_seq)}`,
    });

    revalidatePath("/quote-requests");
    return {
      ok: true,
      estimateId: estimate.id,
      docNumber: estimate.docNumber,
      total: estimate.total,
      customerName: displayName,
      url: `https://qbo.intuit.com/app/estimate?txnId=${encodeURIComponent(estimate.id)}`,
    };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "QuickBooks request failed." };
  }
}
