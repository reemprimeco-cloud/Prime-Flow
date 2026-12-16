"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ExternalLink, FileText, Loader2, TriangleAlert } from "lucide-react";

import { createQuoteEstimate, type QuoteRequestListItem } from "@/lib/actions/quote-requests";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const kwd = (n: number) => n.toFixed(3);

/**
 * The "Create estimate in QB" button on a quote request's card. It appears
 * once a price has been approved in "Price this", asks to confirm (an estimate
 * is a real document in QuickBooks), and afterwards becomes a link to it —
 * the estimate is stored on the request, so it can't be made twice.
 * Never an invoice, never emailed.
 */
export function CreateEstimateButton({ request, onCreated }: { request: QuoteRequestListItem; onCreated: () => void }) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { approvedQuote, estimate } = request;

  if (estimate) {
    return (
      <Button asChild variant="outline" size="sm">
        <a href={estimate.url} target="_blank" rel="noopener noreferrer">
          <ExternalLink /> QB estimate{estimate.docNumber ? ` #${estimate.docNumber}` : ""}
        </a>
      </Button>
    );
  }
  if (!approvedQuote) return null;

  const create = async () => {
    setCreating(true);
    setError(null);
    try {
      const result = await createQuoteEstimate({ requestId: request.id });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setConfirmOpen(false);
      toast.success(`QuickBooks estimate${result.docNumber ? ` #${result.docNumber}` : ""} created for ${request.requestNumber}`);
      onCreated();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't create the estimate");
    } finally {
      setCreating(false);
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="primary"
        size="sm"
        onClick={() => {
          setError(null);
          setConfirmOpen(true);
        }}
      >
        <FileText /> Create estimate in QB
      </Button>

      <Dialog open={confirmOpen} onOpenChange={(next) => !creating && setConfirmOpen(next)}>
        <DialogContent className="max-w-sm" showCloseButton={false}>
          <DialogHeader className="text-start">
            <DialogTitle>Create the QuickBooks estimate?</DialogTitle>
            <DialogDescription>An estimate, not an invoice — QuickBooks won&apos;t email it to the customer.</DialogDescription>
          </DialogHeader>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-xl bg-muted/40 p-3 text-sm">
            <dt className="text-muted-foreground">Customer</dt>
            <dd dir="auto" className="font-semibold">{request.customerName}</dd>
            <dt className="text-muted-foreground">Approved price</dt>
            <dd className="font-semibold">Option {approvedQuote.option}</dd>
            <dt className="text-muted-foreground">Total</dt>
            <dd className="font-bold tabular-nums">{kwd(approvedQuote.total)} KWD</dd>
          </dl>
          {error && (
            <p role="alert" className="flex items-start gap-2 rounded-xl bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span dir="auto">{error}</span>
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="min-h-11" disabled={creating} onClick={() => setConfirmOpen(false)}>
              Cancel
            </Button>
            <Button type="button" variant="primary" className="min-h-11" disabled={creating} onClick={create}>
              {creating && <Loader2 className="animate-spin" />} Create
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
