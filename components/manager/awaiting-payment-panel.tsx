"use client";

import { useState } from "react";
import { ChevronDown, Eye, Loader2, Wallet } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { OrderListItem } from "@/lib/actions/orders";

interface AwaitingPaymentPanelProps {
  orders: OrderListItem[];
  onOpen: (order: OrderListItem) => void;
  onRelease: (order: OrderListItem) => void;
  releasingId: string | null;
}

function formatAmount(amount: number | null): string {
  if (amount == null) return "";
  return `KWD ${Number.isInteger(amount) ? amount : amount.toFixed(3).replace(/0+$/, "")}`;
}

/**
 * QuickBooks invoices with nothing paid yet. They stay off the production
 * board — no one starts work on them — and join New on their own when
 * QuickBooks reports a payment (a deposit is enough). "Show on board" is
 * for a customer trusted to pay later. Collapsed by default so the board
 * stays about production; the count keeps them from being forgotten.
 */
export function AwaitingPaymentPanel({ orders, onOpen, onRelease, releasingId }: AwaitingPaymentPanelProps) {
  const [open, setOpen] = useState(false);
  if (orders.length === 0) return null;

  return (
    <section aria-labelledby="awaiting-payment-title" className="rounded-2xl border border-border bg-card shadow-sm">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex min-h-14 w-full items-center gap-3 rounded-2xl px-4 py-3 text-left hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground">
          <Wallet className="size-5" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span id="awaiting-payment-title" className="block text-base font-bold text-foreground">
            Awaiting payment
            <span className="ml-2 inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-muted px-2 text-sm font-bold tabular-nums">
              {orders.length}
            </span>
          </span>
          <span className="block text-sm text-muted-foreground">
            QuickBooks invoices with nothing paid yet. They join the board when a payment comes in.
          </span>
        </span>
        <ChevronDown
          className={cn("size-5 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
          aria-hidden
        />
      </button>

      {open && (
        <ul className="border-t border-border">
          {orders.map((order) => (
            <li
              key={order.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-4 py-3 last:border-b-0"
            >
              {/* Phone: the order on its own line, amount and action below; sm+: one row. */}
              <button
                type="button"
                onClick={() => onOpen(order)}
                className="min-w-0 basis-full truncate rounded-lg text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:basis-0 sm:flex-1"
              >
                <span className="font-mono font-bold text-foreground">{order.orderNumber}</span>
                <span className="text-muted-foreground"> · </span>
                <bdi className="font-semibold text-foreground">{order.customerName}</bdi>
                <span className="text-muted-foreground">
                  {" · "}
                  <bdi>{order.product}</bdi>
                </span>
              </button>
              <div className="flex w-full items-center justify-between gap-4 sm:w-auto sm:justify-end">
                {order.invoiceBalance != null && (
                  <span className="text-sm font-semibold whitespace-nowrap text-amber-800 tabular-nums">
                    Due {formatAmount(order.invoiceBalance)}
                  </span>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={releasingId === order.id}
                  onClick={() => onRelease(order)}
                  className="pointer-coarse:min-h-11"
                >
                  {releasingId === order.id ? <Loader2 className="animate-spin" /> : <Eye />}
                  Show on board
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
