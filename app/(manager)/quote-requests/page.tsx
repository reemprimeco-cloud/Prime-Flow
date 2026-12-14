import type { Metadata } from "next";

import { requireAdmin } from "@/lib/auth/guards";
import { listQuoteRequests } from "@/lib/actions/quote-requests";
import { QuoteRequestsClient } from "@/components/manager/quote-requests-client";

export const metadata: Metadata = {
  title: "Quote Requests — Prime Production Board",
};

export const dynamic = "force-dynamic";

export default async function QuoteRequestsPage() {
  await requireAdmin();
  const requests = await listQuoteRequests();

  return <QuoteRequestsClient initialRequests={requests} />;
}
