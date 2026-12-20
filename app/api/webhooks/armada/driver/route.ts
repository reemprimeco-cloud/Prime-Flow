import { NextResponse } from "next/server";

import { createServiceClient } from "@/lib/supabase/server";
import { verifyArmadaRequest } from "@/lib/armada/client";
import { extractDriverLocation } from "@/lib/armada/payload";
import type { Json } from "@/types/database.types";

/**
 * POST /api/webhooks/armada/driver?key=<ARMADA_WEBHOOK_KEY>
 *
 * Armada dashboard > Automated Ordering > your key > "Driver location
 * webhook". Fires every 15-60 s per in-flight delivery. Each call overwrites
 * the order's last known driver position (shown as a map link in the order
 * drawer). Deliberately does NOT broadcast a realtime event or write an audit
 * row -- that would be one per driver per 30 s.
 *
 * Anything that can't be matched to an order (the dashboard's "Send driver
 * test", an unknown delivery) is kept in armada_webhook_events and answered
 * with 200, so Armada doesn't retry or disable the webhook. See
 * docs/ARMADA_DELIVERY.md.
 */
export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!process.env.ARMADA_WEBHOOK_KEY) {
    return NextResponse.json({ error: "Armada webhook not configured" }, { status: 403 });
  }
  if (!verifyArmadaRequest(request)) {
    return NextResponse.json({ error: "invalid webhook key" }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const supabase = createServiceClient();
  const update = extractDriverLocation(payload);

  if (update?.deliveryCode) {
    const { data: order, error } = await supabase
      .from("orders")
      .update({
        armada_driver_latitude: update.latitude,
        armada_driver_longitude: update.longitude,
        armada_driver_location_at: new Date().toISOString(),
      })
      .eq("armada_delivery_code", update.deliveryCode)
      .select("id")
      .maybeSingle();
    if (error) {
      console.error(`[armada driver webhook] update failed for ${update.deliveryCode}`, error);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    if (order) return NextResponse.json({ received: true });
  }

  await supabase.from("armada_webhook_events").insert({ kind: "driver", matched: false, payload: payload as Json });
  return NextResponse.json({ received: true, matched: false });
}
