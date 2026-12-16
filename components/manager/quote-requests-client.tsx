"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { format, formatDistanceToNow } from "date-fns";
import { Calculator, Check, Copy, FileText, Loader2, MessageCircle, Paperclip, RotateCcw, Store, Truck, X } from "lucide-react";

import {
  listQuoteRequests,
  setQuoteRequestStatus,
  type QuoteRequestListItem,
} from "@/lib/actions/quote-requests";
import {
  buildQuoteRequestText,
  formatKuwaitMobile,
  whatsappChatLink,
} from "@/lib/quote-requests/format";
import { quoteProductLabel, quoteProductPaper } from "@/lib/quote-requests/products";
import { useRealtimeChannel } from "@/lib/realtime/use-realtime-channel";
import { CHANNELS } from "@/lib/realtime/constants";
import { CreateEstimateButton } from "@/components/manager/create-estimate-button";
import { PriceThisSheet } from "@/components/manager/price-this-sheet";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { QuoteRequestStatus } from "@/types/database.types";

const STATUS_LABELS: Record<QuoteRequestStatus, string> = {
  new: "New",
  quoted: "Quoted",
  invoiced: "Invoiced",
  closed: "Closed",
};

const STATUS_BADGE: Record<QuoteRequestStatus, "warning" | "default" | "success" | "muted"> = {
  new: "warning",
  quoted: "default",
  invoiced: "success",
  closed: "muted",
};

type Filter = QuoteRequestStatus | "all";
const FILTERS: Filter[] = ["new", "quoted", "invoiced", "closed", "all"];

/** Clipboard write with a fallback for browsers/contexts where the async API is blocked. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(area);
      return ok;
    } catch {
      return false;
    }
  }
}

export function QuoteRequestsClient({ initialRequests }: { initialRequests: QuoteRequestListItem[] }) {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<Filter>("new");
  const [actioningId, setActioningId] = useState<string | null>(null);

  const requestsQuery = useQuery({
    queryKey: ["quote-requests"],
    queryFn: () => listQuoteRequests(),
    initialData: initialRequests,
  });

  useRealtimeChannel(CHANNELS.quoteRequests, () => {
    queryClient.invalidateQueries({ queryKey: ["quote-requests"] });
    queryClient.invalidateQueries({ queryKey: ["quote-requests-new-count"] });
  });

  const requests = requestsQuery.data ?? initialRequests;
  const counts: Record<Filter, number> = {
    new: requests.filter((r) => r.status === "new").length,
    quoted: requests.filter((r) => r.status === "quoted").length,
    invoiced: requests.filter((r) => r.status === "invoiced").length,
    closed: requests.filter((r) => r.status === "closed").length,
    all: requests.length,
  };
  const visible = filter === "all" ? requests : requests.filter((r) => r.status === filter);

  const handleCopy = async (request: QuoteRequestListItem) => {
    const ok = await copyText(buildQuoteRequestText(request));
    if (ok) toast.success(`Copied ${request.requestNumber} — paste it to your pricer`);
    else toast.error("Couldn't copy — select the details and copy them by hand");
  };

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["quote-requests"] });
    queryClient.invalidateQueries({ queryKey: ["quote-requests-new-count"] });
  };

  const handleStatus = (request: QuoteRequestListItem, status: QuoteRequestStatus) => {
    setActioningId(request.id);
    setQuoteRequestStatus(request.id, status)
      .then(() => {
        toast.success(`${request.requestNumber} marked ${STATUS_LABELS[status].toLowerCase()}`);
        queryClient.invalidateQueries({ queryKey: ["quote-requests"] });
        queryClient.invalidateQueries({ queryKey: ["quote-requests-new-count"] });
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : "Couldn't update the request"))
      .finally(() => setActioningId(null));
  };

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Quote Requests</h1>
        <p className="text-sm text-muted-foreground">
          From the public order form. Nothing here is on the board — an order appears there once its QuickBooks
          invoice is paid.
        </p>
      </div>

      <div role="tablist" aria-label="Filter by status" className="flex flex-wrap gap-2">
        {FILTERS.map((value) => {
          const selected = filter === value;
          return (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setFilter(value)}
              className={cn(
                "inline-flex min-h-10 items-center gap-2 rounded-full border px-4 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                selected
                  ? "border-secondary bg-secondary text-secondary-foreground"
                  : "border-border bg-card text-muted-foreground hover:text-foreground"
              )}
            >
              {value === "all" ? "All" : STATUS_LABELS[value]}
              <span
                className={cn(
                  "inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-bold tabular-nums",
                  selected
                    ? "bg-secondary-foreground/20"
                    : value === "new" && counts.new > 0
                      ? "bg-warning text-warning-foreground"
                      : "bg-muted"
                )}
              >
                {counts[value]}
              </span>
            </button>
          );
        })}
      </div>

      {visible.length === 0 ? (
        <Card className="flex flex-col items-center gap-3 px-6 py-16 text-center">
          <div className="flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
            <FileText className="size-6" />
          </div>
          <div>
            <p className="font-semibold text-foreground">
              {filter === "all" ? "No quote requests yet" : `No ${STATUS_LABELS[filter as QuoteRequestStatus].toLowerCase()} requests`}
            </p>
            <p className="text-sm text-muted-foreground">
              When a customer fills in the order form, it shows up here and you get a notification.
            </p>
          </div>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {visible.map((request) => (
            <QuoteRequestCard
              key={request.id}
              request={request}
              busy={actioningId === request.id}
              onCopy={() => handleCopy(request)}
              onStatus={(status) => handleStatus(request, status)}
              onChanged={refresh}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function QuoteRequestCard({
  request,
  busy,
  onCopy,
  onStatus,
  onChanged,
}: {
  request: QuoteRequestListItem;
  busy: boolean;
  onCopy: () => void;
  onStatus: (status: QuoteRequestStatus) => void;
  /** After the price is approved or an estimate is made — the list refetches. */
  onChanged: () => void;
}) {
  const [pricing, setPricing] = useState(false);
  const created = new Date(request.createdAt);
  const when = [request.preferredDate, request.preferredTime].filter(Boolean).join(" ");
  const address = [
    request.deliveryArea,
    request.deliveryBlock && `Block ${request.deliveryBlock}`,
    request.deliveryStreet,
    request.deliveryBuildingNumber && `No. ${request.deliveryBuildingNumber}`,
    request.deliveryAddress,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Card className="flex flex-col gap-4 p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-sm font-bold text-secondary">{request.requestNumber}</span>
          <Badge variant={STATUS_BADGE[request.status]}>{STATUS_LABELS[request.status]}</Badge>
        </div>
        <span
          className="shrink-0 text-xs text-muted-foreground tabular-nums"
          title={format(created, "MMM d, yyyy h:mm a")}
        >
          {formatDistanceToNow(created, { addSuffix: true })}
        </span>
      </div>

      <div>
        <p dir="auto" className="text-lg leading-tight font-bold text-foreground">
          {request.customerName}
        </p>
        <a
          href={`tel:${request.customerMobile}`}
          dir="ltr"
          className="mt-0.5 inline-block text-sm font-medium text-muted-foreground tabular-nums hover:text-foreground"
        >
          +965 {formatKuwaitMobile(request.customerMobile)}
        </a>
      </div>

      <ul className="flex flex-col gap-2">
        {request.items.map((item, index) => {
          const paper = quoteProductPaper(item.product);
          return (
            <li key={index} className="rounded-xl bg-muted/50 p-3">
              <p dir="auto" className="text-sm font-bold text-foreground">
                {request.items.length > 1 && (
                  <span dir="ltr" className="me-1.5 text-muted-foreground">
                    {index + 1}.
                  </span>
                )}
                {quoteProductLabel(item.product)}
              </p>
              <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm">
                <dt className="text-muted-foreground">Size</dt>
                <dd dir="auto" className="font-medium">
                  {item.size || "—"}
                </dd>
                <dt className="text-muted-foreground">Qty</dt>
                <dd className="font-medium tabular-nums">{item.quantity.toLocaleString("en-US")}</dd>
                {paper && (
                  <>
                    <dt className="text-muted-foreground">Paper</dt>
                    <dd dir="auto" className="font-medium">
                      {paper}
                    </dd>
                  </>
                )}
                {item.notes && (
                  <>
                    <dt className="text-muted-foreground">Notes</dt>
                    <dd dir="auto" className="font-medium whitespace-pre-wrap">
                      {item.notes}
                    </dd>
                  </>
                )}
              </dl>
            </li>
          );
        })}
      </ul>

      <div className="flex items-start gap-2 text-sm">
        {request.fulfillmentType === "delivery" ? (
          <Truck className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        ) : (
          <Store className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        )}
        <div dir="auto" className="min-w-0">
          <span className="font-medium">{request.fulfillmentType === "delivery" ? "Delivery" : "Pickup"}</span>
          {when && <span className="text-muted-foreground"> · {when}</span>}
          {request.fulfillmentType === "delivery" && address && (
            <p className="text-muted-foreground">{address}</p>
          )}
          {request.deliveryMapLink && (
            <a
              href={request.deliveryMapLink}
              target="_blank"
              rel="noopener noreferrer"
              className="text-secondary underline-offset-4 hover:underline"
            >
              Map link
            </a>
          )}
        </div>
      </div>

      {request.files.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {request.files.map((file) =>
            file.url ? (
              <a
                key={file.id}
                href={file.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium hover:bg-muted"
              >
                <Paperclip className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{file.name}</span>
              </a>
            ) : (
              <span key={file.id} className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground">
                <Paperclip className="size-3.5" aria-hidden />
                <span className="truncate">{file.name}</span>
              </span>
            )
          )}
        </div>
      )}

      {request.approvedQuote && (
        <p className="flex items-center gap-2 rounded-xl bg-success/10 px-3 py-2 text-sm font-medium text-success-foreground">
          <Check className="size-4 shrink-0 text-success" aria-hidden />
          <span>
            Approved price: <span className="font-bold tabular-nums">{request.approvedQuote.total.toFixed(3)} KWD</span>{" "}
            <span className="text-muted-foreground">(option {request.approvedQuote.option})</span>
          </span>
        </p>
      )}

      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-border pt-4">
        <Button type="button" variant="primary" size="sm" onClick={onCopy}>
          <Copy /> Copy request
        </Button>
        <Button asChild variant="outline" size="sm">
          <a href={whatsappChatLink(request.customerMobile)} target="_blank" rel="noopener noreferrer">
            <MessageCircle /> WhatsApp
          </a>
        </Button>
        {(request.status === "new" || request.status === "quoted") && (
          <Button type="button" variant="default" size="sm" onClick={() => setPricing(true)}>
            <Calculator /> Price this
          </Button>
        )}
        {request.status !== "closed" && <CreateEstimateButton request={request} onCreated={onChanged} />}

        <span className="flex-1" />

        {busy && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Saving" />}
        {request.status === "new" && (
          <>
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => onStatus("quoted")}>
              <Check /> Mark quoted
            </Button>
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => onStatus("closed")}>
              <X /> Close
            </Button>
          </>
        )}
        {request.status === "quoted" && (
          <>
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => onStatus("invoiced")}>
              <Check /> Mark invoiced
            </Button>
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => onStatus("closed")}>
              <X /> Close
            </Button>
          </>
        )}
        {request.status === "invoiced" && (
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => onStatus("quoted")}>
            <RotateCcw /> Back to quoted
          </Button>
        )}
        {request.status === "closed" && (
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => onStatus("new")}>
            <RotateCcw /> Reopen
          </Button>
        )}
      </div>
      {/* Stays mounted so a QuickBooks estimate made in this sheet isn't forgotten (and made twice) on reopen. */}
      <PriceThisSheet
        request={request}
        open={pricing}
        onOpenChange={setPricing}
        onQuoted={() => onStatus("quoted")}
        onChanged={onChanged}
      />
    </Card>
  );
}
