"use client";

import { memo } from "react";
import Image from "next/image";
import { ImageIcon, MoreVertical, Copy, Pencil, Trash2, Eye, CalendarClock, Store, Truck, ShieldAlert, FileClock, Users, CheckCircle2, MessageSquareWarning, ShieldCheck, BellRing } from "lucide-react";
import { format, parseISO } from "date-fns";

import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CountdownTimer, useCountdownColor } from "@/components/orders/countdown-timer";
import { OrderStatusBadge } from "@/components/orders/order-status-badge";
import { summarizePrintSettings } from "@/lib/print-settings";
import { EmployeeChips } from "@/components/orders/employee-chips";
import { MaterialRequestBadge } from "@/components/orders/material-request-badge";
import { StatusActions } from "@/components/orders/status-actions";
import { formatDeliveryTime } from "@/lib/utils/countdown";
import { cn } from "@/lib/utils";
import { DELAYABLE_STATUSES, isBlockedByDesignApproval } from "@/types/domain";
import type { OrderListItem } from "@/lib/actions/orders";
import type { OrderDeliveryProvider, OrderStatus } from "@/types/database.types";

const ACCENT_BORDER = {
  green: "before:bg-success",
  yellow: "before:bg-warning",
  orange: "before:bg-warning",
  red: "before:bg-destructive",
} as const;

interface OrderCardProps {
  order: OrderListItem;
  onOpen: (order: OrderListItem) => void;
  onEdit: (order: OrderListItem) => void;
  onDuplicate: (order: OrderListItem) => void;
  onDelete: (order: OrderListItem) => void;
  selected?: boolean;
  onToggleSelect?: (id: string) => void;
  /**
   * Quick actions straight on the card, so a manager doesn't have to open
   * the detail drawer for the routine moves: Start Production (new),
   * Ready for Pickup/Delivery (in progress), Picked Up / Delivered (ready).
   * Omit to hide them entirely (e.g. read-only contexts).
   */
  onQuickStatusChange?: (order: OrderListItem, status: OrderStatus, deliveryProvider?: OrderDeliveryProvider) => void;
  quickActionPending?: boolean;
  /** "Assign" quick action — opens the employee picker for this order. */
  onAssign?: (order: OrderListItem) => void;
  /**
   * "Customer approved" — shown in place of Start Production while the
   * design-approval link is out, for when the customer confirmed directly.
   */
  onMarkDesignApproved?: (order: OrderListItem) => void;
  /**
   * "Approve" — the edit form's Production Approval switch, on the card.
   * Shown in place of Start Production while the order is unapproved.
   */
  onApprove?: (order: OrderListItem) => void;
  /** "Send reminder" — re-sends the ready-for-pickup message to a customer who hasn't collected. */
  onRemind?: (order: OrderListItem) => void;
}

/** Which transitions get a button on the card, per current status. The rest stay in the drawer. */
const QUICK_TARGETS: Partial<Record<OrderStatus, OrderStatus[]>> = {
  new: ["in_progress"],
  in_progress: ["ready_pickup", "ready_delivery"],
  ready_pickup: ["collected"],
  ready_delivery: ["delivered"],
};

export const OrderCard = memo(function OrderCard({
  order,
  onOpen,
  onEdit,
  onDuplicate,
  onDelete,
  selected,
  onToggleSelect,
  onQuickStatusChange,
  quickActionPending,
  onAssign,
  onMarkDesignApproved,
  onApprove,
  onRemind,
}: OrderCardProps) {
  // Start Production would be refused while the customer's design approval
  // is outstanding, so it isn't offered; the card shows the real next step.
  const blockedByDesign = isBlockedByDesignApproval(order.status, order.designApprovalStatus);
  // An unapproved order's first step is approving it (which sends the
  // customer's confirmation); Start Production appears once that's done.
  const needsApproval = order.status === "new" && !order.approved && !!onApprove;
  const quickTargets =
    onQuickStatusChange && !blockedByDesign && !needsApproval ? QUICK_TARGETS[order.status] : undefined;
  const isInFlight = DELAYABLE_STATUSES.includes(order.status);
  const canRemind = !!onRemind && order.status === "ready_pickup" && order.whatsappEnabled;
  const countdownColor = useCountdownColor(order.deliveryDate, order.deliveryTime);

  return (
    <Card
      onClick={() => onOpen(order)}
      className={cn(
        "group relative flex cursor-pointer flex-col gap-2.5 overflow-hidden p-3.5 pl-4 before:absolute before:inset-y-0 before:left-0 before:w-1",
        "transition-shadow hover:shadow-lg hover:shadow-black/10",
        // A brand-new order's stripe says whether it can start: blue (its
        // status colour) when it's clear to start, amber while it waits on an
        // approval (yours or the customer's), red when the customer asked for
        // changes. Every other in-flight status uses the countdown colour.
        order.status === "new"
          ? order.designApprovalStatus === "changes_requested"
            ? "before:bg-destructive"
            : !order.approved || blockedByDesign
              ? "before:bg-warning"
              : "before:bg-secondary"
          : isInFlight
            ? ACCENT_BORDER[countdownColor]
            : "before:bg-border",
        selected && "ring-2 ring-secondary"
      )}
    >
      <div className="flex items-start gap-2.5">
        <button
          type="button"
          onClick={() => onOpen(order)}
          className="relative size-12 shrink-0 overflow-hidden rounded-xl border border-border bg-muted/40"
        >
          {order.thumbnailUrl ? (
            <Image src={order.thumbnailUrl} alt={order.product} fill sizes="48px" className="object-cover" />
          ) : (
            <div className="flex size-full items-center justify-center text-muted-foreground">
              <ImageIcon className="size-5" />
            </div>
          )}
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => onOpen(order)}
              className="truncate font-mono text-sm font-bold text-foreground hover:text-secondary"
            >
              {order.orderNumber}
            </button>
            <div className="flex shrink-0 items-center gap-1.5">
              {order.priority === "urgent" && <Badge variant="destructive">Urgent</Badge>}
              {onToggleSelect && (
                <Checkbox
                  checked={selected ?? false}
                  onCheckedChange={() => onToggleSelect(order.id)}
                  onClick={(e) => e.stopPropagation()}
                  aria-label={`Select order ${order.orderNumber}`}
                  // A 20px box is hard to hit with a thumb: on touch screens
                  // the tappable area extends 10px past it on every side.
                  className="relative pointer-coarse:after:absolute pointer-coarse:after:-inset-2.5"
                />
              )}
              <div onClick={(e) => e.stopPropagation()}>
                <OrderActionsMenu order={order} onOpen={onOpen} onEdit={onEdit} onDuplicate={onDuplicate} onDelete={onDelete} />
              </div>
            </div>
          </div>
          <div dir="auto" className="truncate text-left text-sm font-semibold text-foreground">
            {order.customerName}
          </div>
          <div className="truncate text-xs text-muted-foreground">
            <bdi>{order.product}</bdi>
            {order.itemCount > 0 && ` +${order.itemCount} more item${order.itemCount > 1 ? "s" : ""}`}
          </div>
        </div>
      </div>

      {/* Delivery date/time + countdown — the most operationally important
          fact on the card, so it gets top billing over spec details. */}
      <div className="flex items-center justify-between gap-2.5 rounded-xl bg-muted/40 px-3 py-2">
        <div className="flex items-center gap-1.5 text-foreground">
          <CalendarClock className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="text-xs font-bold">
            {format(parseISO(order.deliveryDate), "EEE, MMM d")} · {formatDeliveryTime(order.deliveryTime)}
          </span>
        </div>
        {isInFlight && (
          <CountdownTimer deliveryDate={order.deliveryDate} deliveryTime={order.deliveryTime} size="sm" />
        )}
      </div>

      <div className="flex flex-col gap-1 text-xs text-muted-foreground">
        <div className="flex gap-4">
          <span className="truncate">
            <span className="text-muted-foreground/70">Qty:</span> {order.quantity}
          </span>
          {order.paperSize && (
            <span className="truncate">
              <span className="text-muted-foreground/70">Size:</span> {order.paperSize}
            </span>
          )}
        </div>
        {/* Paper only exists on orders predating the form's single "Order
            details" box; finishing now carries the whole spec, so it's the
            one worth showing at a glance. */}
        {order.paper && (
          <div className="truncate">
            <span className="text-muted-foreground/70">Paper:</span> {order.paper}
          </div>
        )}
        {order.finishing && <div className="line-clamp-2">{order.finishing}</div>}
        {summarizePrintSettings(order.printSettings) && (
          <div className="truncate font-semibold">
            <span className="text-destructive">Fiery:</span> {summarizePrintSettings(order.printSettings)}
          </div>
        )}
      </div>

      <EmployeeChips employees={order.assignedEmployees} />

      <MaterialRequestBadge types={order.pendingMaterialTypes} />

      <div className="flex flex-wrap items-center gap-2">
        <OrderStatusBadge status={order.status} />
        <Badge variant="outline" className="gap-1">
          {order.fulfillmentType === "delivery" ? (
            <Truck className="size-3" />
          ) : (
            <Store className="size-3" />
          )}
          {order.fulfillmentType === "delivery" ? "Delivery" : "Pickup"}
        </Badge>
        {order.fulfillmentType === "delivery" && order.deliveryProvider === "armada" && (
          <Badge variant="muted">Armada</Badge>
        )}
        {order.status === "new" && !order.approved && (
          <Badge variant="warningSoft" className="gap-1">
            <ShieldAlert className="size-3" />
            Pending Approval
          </Badge>
        )}
        {order.status === "new" && order.designApprovalStatus === "pending" && (
          <Badge variant="warningSoft" className="gap-1">
            <FileClock className="size-3" />
            Awaiting Customer
          </Badge>
        )}
        {order.status === "new" && order.designApprovalStatus === "changes_requested" && (
          <Badge variant="destructiveSoft" className="gap-1">
            <FileClock className="size-3" />
            Design Changes Requested
          </Badge>
        )}
      </div>

      {(quickTargets || onAssign || needsApproval || canRemind || (blockedByDesign && onQuickStatusChange)) && (
        <div
          // 44px tap targets on touch screens; the compact size stays for a mouse.
          className="flex flex-wrap items-center gap-2 pointer-coarse:[&_button]:min-h-11 pointer-coarse:[&_button]:px-3.5 pointer-coarse:[&_button]:text-sm"
          onClick={(e) => e.stopPropagation()}
        >
          {needsApproval && (
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={!!quickActionPending}
              onClick={() => onApprove!(order)}
              title="Approve this order. The customer gets their confirmation and the assigned staff are notified."
            >
              <ShieldCheck className="size-3.5" />
              Approve
            </Button>
          )}
          {blockedByDesign && onQuickStatusChange && order.designApprovalStatus === "pending" && onMarkDesignApproved && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!!quickActionPending}
              onClick={() => onMarkDesignApproved(order)}
              title="Production starts once the customer approves. Use this if they approved directly, e.g. on WhatsApp."
            >
              <CheckCircle2 className="size-3.5" />
              Customer approved
            </Button>
          )}
          {blockedByDesign && onQuickStatusChange && order.designApprovalStatus === "changes_requested" && (
            <Button type="button" variant="outline" size="sm" onClick={() => onOpen(order)}>
              <MessageSquareWarning className="size-3.5" />
              Review changes
            </Button>
          )}
          {quickTargets && onQuickStatusChange && (
            <StatusActions
              status={order.status}
              fulfillmentType={order.fulfillmentType}
              isOutsourced={false}
              pending={!!quickActionPending}
              onChange={(status, provider) => onQuickStatusChange(order, status, provider)}
              only={quickTargets}
              size="sm"
              orderNumber={order.orderNumber}
            />
          )}
          {canRemind && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!!quickActionPending}
              onClick={() => onRemind!(order)}
              title="Resend the customer the 'ready for pickup' message."
              className="gap-1"
            >
              <BellRing className="size-3.5" />
              Send reminder
            </Button>
          )}
          {onAssign && (order.status === "new" || order.status === "in_progress" || order.status === "waiting_materials") && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!!quickActionPending}
              onClick={() => onAssign(order)}
              className="gap-1"
            >
              <Users className="size-3.5" />
              {order.assignedEmployees.length > 0 ? "Reassign" : "Assign"}
            </Button>
          )}
        </div>
      )}
    </Card>
  );
});

function OrderActionsMenu({
  order,
  onOpen,
  onEdit,
  onDuplicate,
  onDelete,
}: OrderCardProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          // Revealed on hover for a mouse; a touch screen has no hover, so
          // there it's always shown, at a thumb-sized 40px.
          className="size-7 shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 pointer-coarse:size-10 pointer-coarse:opacity-100"
          aria-label={`Actions for order ${order.orderNumber}`}
        >
          <MoreVertical className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => onOpen(order)}>
          <Eye className="size-4" /> Open
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onEdit(order)}>
          <Pencil className="size-4" /> Edit
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onDuplicate(order)}>
          <Copy className="size-4" /> Duplicate
        </DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onClick={() => onDelete(order)}>
          <Trash2 className="size-4" /> Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
