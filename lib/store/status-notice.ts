import "server-only";

import crypto from "node:crypto";

import { createServiceClient } from "@/lib/supabase/server";
import type { OrderStatus } from "@/types/database.types";

/**
 * Tells the online store (primekw.net) how far one of ITS orders is, so the
 * order moves to "Completed" there by itself. Orders that didn't come from
 * the store are skipped.
 *
 * Needs no configuration of its own: the address is WOOCOMMERCE_STORE_HOST
 * and the signature uses WOOCOMMERCE_WEBHOOK_SECRET, the same two values the
 * order import already relies on. The signed text is "status." + the exact
 * body, so an order webhook's signature can never be reused as a notice.
 *
 * Always call it from runAfterResponse: it never throws, and a store that is
 * down must not affect the status change that already happened. The store
 * ignores repeats, and a notice lost at "ready" is made good by the one sent
 * at "collected"/"delivered".
 */
type StoreStatus = "ready_pickup" | "ready_delivery" | "done" | "closed";

const STORE_STATUS: Partial<Record<OrderStatus, StoreStatus>> = {
  ready_pickup: "ready_pickup",
  ready_delivery: "ready_delivery",
  collected: "done",
  delivered: "done",
  completed: "closed",
};

const ATTEMPTS = 3;
const TIMEOUT_MS = 6_000;

async function send(url: string, secret: string, storeOrderId: number, status: StoreStatus): Promise<void> {
  let lastProblem = "";
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    if (attempt > 1) await new Promise((resolve) => setTimeout(resolve, 1_000 * (attempt - 1)));
    try {
      const body = JSON.stringify({ order: storeOrderId, status, sentAt: Date.now() });
      const signature = crypto.createHmac("sha256", secret).update(`status.${body}`, "utf8").digest("base64");
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-prime-flow-signature": signature },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.ok) return;
      // 404 = the store doesn't know this order (placed on the old store).
      if (response.status === 404) return;
      lastProblem = `HTTP ${response.status}`;
      if (response.status === 400) break; // repeating the same notice won't help
    } catch (error) {
      lastProblem = error instanceof Error ? error.message : String(error);
    }
  }
  console.error(`[store] order ${storeOrderId} "${status}" notice failed: ${lastProblem}`);
}

export async function notifyStoreOfStatus(orderIds: string[], status: OrderStatus): Promise<void> {
  const storeStatus = STORE_STATUS[status];
  const host = process.env.WOOCOMMERCE_STORE_HOST?.trim().toLowerCase();
  const secret = process.env.WOOCOMMERCE_WEBHOOK_SECRET;
  if (!storeStatus || !host || !secret || orderIds.length === 0) return;

  try {
    // The import's audit entry is where the store's own order id is kept.
    const { data, error } = await createServiceClient()
      .from("audit_logs")
      .select("new_value")
      .eq("action", "order_created")
      .eq("new_value->>source", "woocommerce")
      .in("order_id", orderIds);
    if (error) throw new Error(error.message);

    const storeOrderIds = (data ?? [])
      .map((row) => Number((row.new_value as { wooOrderId?: unknown } | null)?.wooOrderId))
      .filter((id) => Number.isSafeInteger(id) && id > 0);
    for (const id of new Set(storeOrderIds)) await send(`https://${host}/pf/order-status`, secret, id, storeStatus);
  } catch (error) {
    console.error(`[store] status notice "${status}" failed`, error);
  }
}
