import { NextResponse } from "next/server";

import { createServiceClient } from "@/lib/supabase/server";
import { verifyArmadaRequest } from "@/lib/armada/client";
import { extractWalletAlert } from "@/lib/armada/payload";
import { sendPushToAdmins } from "@/lib/push/server";
import type { Json } from "@/types/database.types";

/**
 * POST /api/webhooks/armada/wallet?key=<ARMADA_WEBHOOK_KEY>
 *
 * Armada dashboard > Automated Ordering > your key > "Wallet low balance
 * webhook". Armada calls it when the wallet drops under the threshold set
 * there. Every call pushes a notification to the admins (a missed top-up
 * means Armada stops accepting deliveries) and is logged to
 * armada_webhook_events. See docs/ARMADA_DELIVERY.md.
 */
export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!process.env.ARMADA_WEBHOOK_KEY) {
    return NextResponse.json({ error: "Armada webhook not configured" }, { status: 403 });
  }
  if (!verifyArmadaRequest(request)) {
    return NextResponse.json({ error: "invalid webhook key" }, { status: 401 });
  }

  let payload: unknown = null;
  try {
    payload = await request.json();
  } catch {
    // Body is informational only -- the alert itself is the point.
  }

  const supabase = createServiceClient();
  await supabase.from("armada_webhook_events").insert({ kind: "wallet", matched: true, payload: payload as Json });

  const { balance, currency, warningLevel } = extractWalletAlert(payload);
  const unit = currency ? ` ${currency}` : "";
  const amount =
    balance != null ? ` Balance: ${balance}${unit}${warningLevel != null ? ` (alert level ${warningLevel}${unit})` : ""}.` : "";
  await sendPushToAdmins({
    title: "Armada wallet is low",
    body: `Top up your Armada wallet so deliveries keep going out.${amount}`,
    url: "/dashboard",
    tag: "armada-wallet-low",
  });

  return NextResponse.json({ received: true });
}
