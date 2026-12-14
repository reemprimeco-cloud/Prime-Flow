"use server";

import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";

import { createServiceClient } from "@/lib/supabase/server";
import { broadcast, CHANNELS } from "@/lib/realtime/channels";
import { isDemoMode } from "@/lib/demo/mode";
import { sendPushToAdmins } from "@/lib/push/server";
import { runAfterResponse } from "@/lib/utils/after-response";
import { createOrderRequestSchema, type OrderRequestLanguage } from "@/lib/validation/order-request";
import { formatQuoteNumber } from "@/lib/quote-requests/format";
import { quoteProductLabel } from "@/lib/quote-requests/products";
import { isAllowedUpload, MAX_FILE_SIZE_BYTES } from "@/lib/files/constants";

const DEMO_WRITE_ERROR = "This is a read-only demo — writes are disabled.";

/**
 * PUBLIC — no auth, meant to be linked from a WhatsApp Business auto-reply
 * (Meta's own canned-message/quick-reply feature on the WhatsApp Business
 * App, unrelated to this app's Twilio integration) so a customer can ask for
 * a price themselves.
 *
 * This saves a QUOTE REQUEST — never an order. It does not touch the board,
 * the dashboard stats, the TV, or any customer/employee notification. The
 * manager is the only one told (a push to every admin); she prices it, sends
 * the quote, and the order reaches the board later, through the QuickBooks
 * invoice once it's paid (lib/quickbooks/import.ts). Nothing about price is
 * shown to the customer here — the confirmation just says a quote will
 * follow on WhatsApp.
 *
 * Files are uploaded before the row is inserted (under an id minted here),
 * so a failed upload leaves nothing behind and the customer's retry can't
 * create a duplicate request.
 */
export async function submitOrderRequest(formData: FormData): Promise<{ requestNumber: string }> {
  if (isDemoMode()) throw new Error(DEMO_WRITE_ERROR);

  const rawItems = formData.get("items");
  let items: unknown = [];
  if (typeof rawItems === "string" && rawItems.length > 0) {
    try {
      items = JSON.parse(rawItems);
    } catch {
      // fall through with an empty array — rejected by the schema below
    }
  }

  const language: OrderRequestLanguage = formData.get("preferredLanguage") === "en" ? "en" : "ar";
  const parsed = createOrderRequestSchema(language).safeParse({
    customerName: formData.get("customerName"),
    customerMobile: formData.get("customerMobile"),
    items,
    fulfillmentType: formData.get("fulfillmentType"),
    deliveryDate: formData.get("deliveryDate"),
    deliveryTime: formData.get("deliveryTime"),
    deliveryAddress: formData.get("deliveryAddress") || undefined,
    deliveryMapLink: formData.get("deliveryMapLink") || undefined,
    deliveryArea: formData.get("deliveryArea") || undefined,
    deliveryBlock: formData.get("deliveryBlock") || undefined,
    deliveryStreet: formData.get("deliveryStreet") || undefined,
    deliveryBuildingNumber: formData.get("deliveryBuildingNumber") || undefined,
  });
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Invalid order request");
  }
  const input = parsed.data;

  const supabase = createServiceClient();
  const requestId = randomUUID();
  const uploaded = await uploadRequestFiles(supabase, requestId, formData);

  const { data: request, error } = await supabase
    .from("quote_requests")
    .insert({
      id: requestId,
      customer_name: input.customerName,
      customer_mobile: input.customerMobile,
      preferred_language: language,
      items: input.items.map((item) => ({
        product: item.product,
        size: item.size,
        quantity: item.quantity,
        notes: item.notes || "",
      })),
      fulfillment_type: input.fulfillmentType,
      preferred_date: input.deliveryDate || null,
      preferred_time: input.deliveryTime || null,
      delivery_area: input.deliveryArea || null,
      delivery_block: input.deliveryBlock || null,
      delivery_street: input.deliveryStreet || null,
      delivery_building_number: input.deliveryBuildingNumber || null,
      delivery_address: input.deliveryAddress || null,
      delivery_map_link: input.deliveryMapLink || null,
    })
    .select("id, request_seq")
    .single();
  if (error || !request) throw new Error(error?.message ?? "Failed to submit request");

  if (uploaded.length > 0) {
    const { error: filesError } = await supabase.from("quote_request_files").insert(
      uploaded.map((file) => ({
        quote_request_id: request.id,
        file_type: file.fileType,
        storage_path: file.path,
        file_name: file.name,
      }))
    );
    if (filesError) throw new Error(filesError.message);
  }

  const requestNumber = formatQuoteNumber(request.request_seq);

  // The manager's push and the realtime refresh run after the response, so
  // the customer isn't kept waiting on a push service. Both swallow their
  // own errors — a failed notification must never fail a saved request.
  await runAfterResponse(`quote request ${requestNumber}`, async () => {
    const first = input.items[0];
    const extra = input.items.length > 1 ? ` +${input.items.length - 1}` : "";
    await sendPushToAdmins({
      title: `طلب تسعير جديد ${requestNumber}`,
      body: `${input.customerName} — ${quoteProductLabel(first.product)}${extra}`,
      url: "/quote-requests",
      tag: "quote-request",
    });
    await broadcast(CHANNELS.quoteRequests, "quote_request.created", { requestId: request.id });
  });
  revalidatePath("/quote-requests");

  return { requestNumber };
}

interface UploadedRequestFile {
  fileType: "product_image" | "design_file";
  path: string;
  name: string;
}

/**
 * Photos go to the product-images bucket and everything else to design-files
 * — the same split orders use — under `quote-requests/<request id>/`.
 */
async function uploadRequestFiles(
  supabase: ReturnType<typeof createServiceClient>,
  requestId: string,
  formData: FormData
): Promise<UploadedRequestFile[]> {
  const images = formData.getAll("productImages").filter((f): f is File => f instanceof File && f.size > 0);
  const designs = formData.getAll("designFiles").filter((f): f is File => f instanceof File && f.size > 0);

  const jobs = [
    ...images.map((file) => ({ file, bucket: "product-images" as const, fileType: "product_image" as const, kind: "image" as const })),
    ...designs.map((file) => ({ file, bucket: "design-files" as const, fileType: "design_file" as const, kind: "design" as const })),
  ];

  return Promise.all(
    jobs.map(async ({ file, bucket, fileType, kind }) => {
      if (file.size > MAX_FILE_SIZE_BYTES) {
        throw new Error(`${file.name} is larger than ${Math.round(MAX_FILE_SIZE_BYTES / 1024 / 1024)}MB`);
      }
      if (!isAllowedUpload(file, kind)) {
        throw new Error(`${file.name} isn't a supported file type.`);
      }
      const safeName = file.name.replace(/[^a-zA-Z0-9.\-_]/g, "_");
      const path = `quote-requests/${requestId}/${Date.now()}-${safeName}`;
      const { error } = await supabase.storage
        .from(bucket)
        .upload(path, file, { contentType: file.type || "application/octet-stream" });
      if (error) throw new Error(error.message);
      return { fileType, path, name: file.name };
    })
  );
}
