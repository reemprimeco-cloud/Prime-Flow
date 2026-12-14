import "server-only";

import { addDays, format } from "date-fns";

import { createServiceClient } from "@/lib/supabase/server";
import { broadcast, CHANNELS } from "@/lib/realtime/channels";
import { recordAuditLog } from "@/lib/audit/log";
import { notifyOrderCreated } from "@/lib/notifications/service";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "@/lib/notifications/constants";
import { sanitizePhoneInput } from "@/lib/utils/phone";
import { resolveExistingCustomer } from "@/lib/orders/existing-customer";
import {
  fetchCustomer,
  fetchInvoice,
  fetchPayment,
  loadTokens,
  paidInvoiceIds,
  type QboAddress,
  type QboCustomer,
  type QboInvoice,
} from "@/lib/quickbooks/client";
import { invoicePayment, isAwaitingPayment, paymentNoteLine, replacePaymentNote } from "@/lib/quickbooks/payment";

/**
 * Turns a QuickBooks invoice into an order on the board — the
 * QuickBooks counterpart of app/api/webhooks/woocommerce/route.ts, and it
 * lands the same way: `new`, `approved: false`, with `notes` spelling out
 * what the manager still has to confirm before approving. Nothing an
 * employee can act on until then. See docs/QUICKBOOKS.md.
 *
 * Every invoice is imported as soon as QuickBooks reports it, but one with
 * nothing paid yet lands `awaiting_payment`: off the production board, in
 * the dashboard's "Awaiting payment" list (the shop's call — work starts
 * once the customer pays something, a deposit included). Each later update
 * to the invoice, or a payment applied to it, refreshes the order's
 * invoice total, balance and note, and releases it onto the board on the
 * first payment. A manager can also release one by hand for a customer
 * trusted to pay later.
 */

type ServiceClient = ReturnType<typeof createServiceClient>;

export interface QuickBooksWebhookPayload {
  eventNotifications?: {
    realmId?: string;
    dataChangeEvent?: {
      entities?: { name?: string; id?: string; operation?: string }[];
    };
  }[];
}

export interface MappedOrder {
  customerName: string;
  customerMobile: string;
  whatsappEnabled: boolean;
  product: string;
  quantity: number;
  finishing: string | null;
  items: { product: string; quantity: number; finishing: string | null }[];
  fulfillmentType: "pickup" | "delivery";
  deliveryAddress: string | null;
  deliveryDate: string;
  deliveryTime: string;
  notes: string;
  invoiceTotal: number;
  invoiceBalance: number;
  /** Nothing paid yet — the order waits off the board until a payment lands. */
  awaitingPayment: boolean;
}

/** QuickBooks' built-in shipping line uses this fixed item id regardless of what the item is named. */
const SHIPPING_ITEM_ID = "SHIPPING_ITEM_ID";
const DELIVERY_TIME = "17:00";

/**
 * QuickBooks seeds every address block with the customer's name (line 1) and
 * often their phone; neither is an address. Drop them so an address that holds
 * nothing else reads as empty — and so pickup orders aren't mistaken for deliveries.
 */
function buildAddress(address: QboAddress | undefined, customerName = ""): string {
  if (!address) return "";
  const name = customerName.trim().toLowerCase();
  const isPhoneLike = (part: string) => /^[+\d][\d\s()-]{5,}$/.test(part);
  return [address.Line1, address.Line2, address.Line3, address.Line4, address.Line5, address.City, address.CountrySubDivisionCode, address.PostalCode, address.Country]
    .map((part) => part?.trim() ?? "")
    .filter((part) => part && part.toLowerCase() !== name && !isPhoneLike(part))
    .join(", ");
}

function isShippingLine(line: NonNullable<QboInvoice["Line"]>[number]): boolean {
  const item = line.SalesItemLineDetail?.ItemRef;
  if (!item) return false;
  return item.value === SHIPPING_ITEM_ID || /\b(shipping|delivery)\b/i.test(item.name ?? "");
}

/**
 * Order numbers like "#1106" written into the invoice's memo/note — the
 * convention for "this invoice is for an order that's already on the board"
 * (a website order, say), which must not be imported a second time.
 */
export function findReferencedOrderNumbers(invoice: QboInvoice): string[] {
  const text = [invoice.CustomerMemo?.value, invoice.PrivateNote].filter(Boolean).join(" ");
  return [...new Set([...text.matchAll(/#(\d{3,})/g)].map((m) => `#${m[1]}`))];
}

/** Pure mapping from invoice + customer to the order we'd insert — no I/O, so it's unit-testable on its own. */
export function mapInvoiceToOrder(invoice: QboInvoice, customer: QboCustomer | null): MappedOrder | null {
  const lines = invoice.Line ?? [];
  const productLines = lines.filter((line) => line.DetailType === "SalesItemLineDetail" && !isShippingLine(line));
  if (productLines.length === 0) return null;

  const toItem = (line: (typeof productLines)[number]) => {
    const detail = line.SalesItemLineDetail;
    // Sub-items come through as "Category:Item" (e.g. "packaging:Paper Bag");
    // the board wants the item alone.
    const product = detail?.ItemRef?.name?.split(":").pop()?.trim() || line.Description?.trim() || "QuickBooks item";
    const description = line.Description?.trim() || null;
    return {
      product,
      quantity: Math.max(1, Math.round(detail?.Qty ?? 1)),
      // The line description is where the specs get typed on the invoice
      // (size, paper, finishing) — it maps onto the order's free-text
      // "Order Details" field. Dropped when it just repeats the item name.
      finishing: description && description !== product ? description : null,
    };
  };
  const [primary, ...rest] = productLines.map(toItem);

  const rawPhone = sanitizePhoneInput(customer?.Mobile?.FreeFormNumber ?? customer?.PrimaryPhone?.FreeFormNumber ?? "");
  const docNumber = invoice.DocNumber ?? invoice.Id;
  const customerName = invoice.CustomerRef?.name?.trim() || customer?.DisplayName?.trim() || `QuickBooks Invoice #${docNumber}`;

  const hasShippingLine = lines.some(isShippingLine);
  const shipMethod = invoice.ShipMethodRef?.name ?? "";
  const shipAddress = buildAddress(invoice.ShipAddr, customerName);
  // QuickBooks copies the customer's default shipping address onto every
  // invoice, so an address alone doesn't prove it's a delivery — a shipping
  // line or a non-pickup ship method does. With neither, fall back to the
  // address being there at all; the notes tell the manager to confirm.
  const isDelivery = hasShippingLine || (shipMethod ? !/pick\s*-?\s*up|استلام/i.test(shipMethod) : shipAddress.length > 0);

  const today = format(new Date(), "yyyy-MM-dd");
  const shipDate = invoice.ShipDate && /^\d{4}-\d{2}-\d{2}$/.test(invoice.ShipDate) && invoice.ShipDate >= today ? invoice.ShipDate : null;
  const deliveryDate = shipDate ?? format(addDays(new Date(), 2), "yyyy-MM-dd");

  // The notes carry one thing: the invoice and whether it's paid. The specs
  // live in `finishing`, the memo is the template's terms, and the rest the
  // manager sees on the order itself.
  const payment = invoicePayment(invoice);
  const notes = paymentNoteLine(docNumber, payment, invoice.CurrencyRef?.value ?? "KWD");

  return {
    customerName,
    customerMobile: rawPhone || "N/A",
    whatsappEnabled: rawPhone.length >= 6,
    product: primary.product,
    quantity: primary.quantity,
    finishing: primary.finishing,
    items: rest,
    fulfillmentType: isDelivery ? "delivery" : "pickup",
    deliveryAddress: isDelivery ? shipAddress || buildAddress(customer?.ShipAddr, customerName) || buildAddress(invoice.BillAddr, customerName) || null : null,
    deliveryDate,
    deliveryTime: DELIVERY_TIME,
    notes,
    invoiceTotal: payment.total,
    invoiceBalance: payment.balance,
    awaitingPayment: isAwaitingPayment(payment),
  };
}

/**
 * One webhook delivery can carry several entities. Invoice create/update
 * imports or refreshes that invoice's order; a Payment create/update
 * refreshes every invoice it was applied to — so a payment reaches the
 * board even if QuickBooks doesn't also report the invoice as updated.
 */
export async function processQuickBooksWebhook(payload: QuickBooksWebhookPayload): Promise<void> {
  for (const notification of payload.eventNotifications ?? []) {
    const realmId = notification.realmId;
    for (const entity of notification.dataChangeEvent?.entities ?? []) {
      if (!entity.id || !realmId) continue;
      if (entity.operation !== "Create" && entity.operation !== "Update") continue;
      const supabase = createServiceClient();
      try {
        if (entity.name === "Invoice") {
          await importInvoice(supabase, realmId, entity.id);
        } else if (entity.name === "Payment") {
          const payment = await fetchPayment(supabase, entity.id);
          for (const invoiceId of payment ? paidInvoiceIds(payment) : []) {
            await importInvoice(supabase, realmId, invoiceId);
          }
        }
      } catch (error) {
        console.error(`[quickbooks] ${entity.name} ${entity.id} failed`, error);
      }
    }
  }
}

interface ImportedOrderRow {
  id: string;
  order_number: string;
  notes: string | null;
  awaiting_payment: boolean;
  invoice_total: number | null;
  invoice_balance: number | null;
}

/**
 * Brings an already-imported order's invoice state up to date: total,
 * balance and the payment line in its notes. The first payment on an order
 * still awaiting one releases it onto the board. A later refund or voided
 * payment never pulls an order back off — by then it may be in production.
 */
async function syncInvoicePayment(supabase: ServiceClient, order: ImportedOrderRow, invoice: QboInvoice): Promise<void> {
  const payment = invoicePayment(invoice);
  const docNumber = invoice.DocNumber ?? invoice.Id;
  const notes = replacePaymentNote(order.notes, paymentNoteLine(docNumber, payment, invoice.CurrencyRef?.value ?? "KWD"));
  const release = order.awaiting_payment && !isAwaitingPayment(payment);
  const unchanged =
    Number(order.invoice_total) === payment.total && Number(order.invoice_balance) === payment.balance && notes === order.notes;
  if (unchanged && !release) return;

  const { error } = await supabase
    .from("orders")
    .update({
      invoice_total: payment.total,
      invoice_balance: payment.balance,
      notes,
      ...(release ? { awaiting_payment: false } : {}),
    })
    .eq("id", order.id);
  if (error) throw new Error(error.message);

  if (release) {
    await recordAuditLog({
      actorId: null,
      actorName: "QuickBooks Import",
      action: "order_updated",
      entityType: "order",
      entityId: order.id,
      orderId: order.id,
      oldValue: { awaitingPayment: true },
      newValue: { awaitingPayment: false, paymentReceived: true, invoiceTotal: payment.total, invoiceBalance: payment.balance },
    });
    console.info(`[quickbooks] payment received on invoice ${docNumber} — ${order.order_number} is on the board`);
  }
  await broadcast(CHANNELS.production, "order.updated", { orderId: order.id });
}

export type ImportInvoiceResult =
  | { status: "imported"; orderNumber: string; awaitingPayment: boolean }
  | { status: "already_imported"; orderNumber: string }
  | { status: "skipped"; reason: string };

export async function importInvoice(supabase: ServiceClient, realmId: string, invoiceId: string): Promise<ImportInvoiceResult> {
  const tokens = await loadTokens(supabase);
  if (!tokens) {
    console.warn(`[quickbooks] webhook received but QuickBooks isn't connected — skipping invoice ${invoiceId}`);
    return { status: "skipped", reason: "QuickBooks is not connected" };
  }
  if (tokens.realmId !== realmId) {
    console.warn(`[quickbooks] ignoring webhook for a different company (${realmId})`);
    return { status: "skipped", reason: "Invoice belongs to a different QuickBooks company" };
  }

  // This invoice may already have produced an order. QuickBooks fires an
  // update for every change (sent, paid, closed, edited), so this path runs
  // far more often than a real import — and it's how a payment reaches an
  // order waiting for one.
  const { data: existing } = await supabase
    .from("orders")
    .select("id, order_number, notes, awaiting_payment, invoice_total, invoice_balance")
    .eq("source", "quickbooks")
    .eq("source_ref", invoiceId)
    .maybeSingle();

  const invoice = await fetchInvoice(supabase, invoiceId);
  if (existing) {
    if (invoice) await syncInvoicePayment(supabase, existing, invoice);
    return { status: "already_imported", orderNumber: existing.order_number };
  }
  if (!invoice) return { status: "skipped", reason: "Invoice not found in QuickBooks" };

  const referenced = findReferencedOrderNumbers(invoice);
  if (referenced.length > 0) {
    const { data: known } = await supabase.from("orders").select("order_number").in("order_number", referenced);
    if (known && known.length > 0) {
      const numbers = known.map((o) => o.order_number).join(", ");
      console.info(`[quickbooks] invoice ${invoiceId} references existing order ${numbers} — not importing`);
      return { status: "skipped", reason: `Invoice memo references existing order ${numbers}` };
    }
  }

  const customer = invoice.CustomerRef?.value ? await fetchCustomer(supabase, invoice.CustomerRef.value).catch(() => null) : null;
  const mapped = mapInvoiceToOrder(invoice, customer);
  if (!mapped) {
    console.warn(`[quickbooks] invoice ${invoiceId} has no product lines — skipping import`);
    return { status: "skipped", reason: "Invoice has no product lines" };
  }

  const { data: admins } = await supabase
    .from("employees")
    .select("id, full_name, phone")
    .eq("role", "admin")
    .eq("active", true)
    .order("created_at", { ascending: true });
  const importingAdmin = admins?.[0];
  if (!importingAdmin) {
    console.error(`[quickbooks] no active admin on file to attribute invoice ${invoiceId} to — skipping import`);
    return { status: "skipped", reason: "No active admin to attribute the order to" };
  }

  // A returning customer keeps the name already on file for their number.
  const identity = await resolveExistingCustomer(supabase, mapped.customerName, mapped.customerMobile);

  const { data: newOrder, error } = await supabase
    .from("orders")
    .insert({
      customer_name: identity.customerName,
      customer_mobile: identity.customerMobile,
      preferred_language: "en",
      whatsapp_enabled: mapped.whatsappEnabled,
      preferred_channel: "whatsapp",
      notification_preferences: { ...DEFAULT_NOTIFICATION_PREFERENCES },
      product: mapped.product,
      quantity: mapped.quantity,
      finishing: mapped.finishing,
      fulfillment_type: mapped.fulfillmentType,
      priority: "normal",
      delivery_date: mapped.deliveryDate,
      delivery_time: mapped.deliveryTime,
      delivery_address: mapped.deliveryAddress,
      notes: mapped.notes,
      approved: false,
      created_by: importingAdmin.id,
      source: "quickbooks",
      source_ref: invoiceId,
      awaiting_payment: mapped.awaitingPayment,
      invoice_total: mapped.invoiceTotal,
      invoice_balance: mapped.invoiceBalance,
    })
    .select("id, order_number")
    .single();

  if (error || !newOrder) {
    // 23505 = the unique (source, source_ref) index: a second delivery for
    // the same invoice raced past the check above. Already imported — done.
    if (error?.code === "23505") {
      const { data: raced } = await supabase.from("orders").select("order_number").eq("source", "quickbooks").eq("source_ref", invoiceId).maybeSingle();
      return { status: "already_imported", orderNumber: raced?.order_number ?? "?" };
    }
    console.error(`[quickbooks] failed to create order for invoice ${invoiceId}`, error);
    return { status: "skipped", reason: error?.message ?? "Could not create the order" };
  }

  if (mapped.items.length > 0) {
    await supabase.from("order_items").insert(
      mapped.items.map((item, index) => ({
        order_id: newOrder.id,
        product: item.product,
        quantity: item.quantity,
        finishing: item.finishing,
        sort_order: index,
      }))
    );
  }

  await supabase.from("order_status_history").insert({
    order_id: newOrder.id,
    from_status: null,
    to_status: "new",
    changed_by: importingAdmin.id,
  });

  await recordAuditLog({
    actorId: importingAdmin.id,
    actorName: "QuickBooks Import",
    action: "order_created",
    entityType: "order",
    entityId: newOrder.id,
    orderId: newOrder.id,
    newValue: { orderNumber: newOrder.order_number, source: "quickbooks", invoiceId, docNumber: invoice.DocNumber ?? null },
  });

  await notifyOrderCreated(
    {
      orderId: newOrder.id,
      orderNumber: newOrder.order_number,
      customerName: identity.customerName,
      customerMobile: identity.customerMobile,
      product: mapped.product,
      deliveryDate: mapped.deliveryDate,
      deliveryTime: mapped.deliveryTime,
      whatsappEnabled: mapped.whatsappEnabled,
      preferredChannel: "whatsapp",
      language: "en",
      notificationPreferences: DEFAULT_NOTIFICATION_PREFERENCES,
    },
    importingAdmin.id,
    "QuickBooks Import"
  );

  // No "Hi Admin, here's an update" WhatsApp/push for imports: the order
  // appears on the board (realtime broadcast below) and the admin is the one
  // invoicing in QuickBooks, so the alert only repeated what they just did.

  await broadcast(CHANNELS.production, "order.created", { orderId: newOrder.id });
  return { status: "imported", orderNumber: newOrder.order_number, awaitingPayment: mapped.awaitingPayment };
}
