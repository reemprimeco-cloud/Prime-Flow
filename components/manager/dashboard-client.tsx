"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import dynamic from "next/dynamic";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useQueryState, parseAsInteger } from "nuqs";
import { toast } from "sonner";
import { ChevronLeft, ChevronRight, PackageOpen, Plus, RotateCw, WifiOff } from "lucide-react";

import { markDesignApprovedManually } from "@/lib/actions/design-approval";
import {
  approveOrder,
  releaseAwaitingPayment,
  sendPickupReminder,
  deleteOrder,
  duplicateOrder,
  getDashboardBoard,
  getDashboardStats,
  getOrderDetail,
  getOrders,
  updateOrderStatus,
  type DashboardBoardResult,
  type DashboardStats,
  type OrderDetail,
  type OrderFilters,
  type OrderListItem,
  type OrderListResult,
} from "@/lib/actions/orders";
import { DEFAULT_ORDERS_PAGE_SIZE } from "@/lib/orders/constants";
import type { EmployeeListItem } from "@/lib/actions/employees";
import { useRealtimeChannel } from "@/lib/realtime/use-realtime-channel";
import { CHANNELS } from "@/lib/realtime/constants";
import { StatusStrip, type StatusStripKey } from "@/components/manager/status-strip";
import { AttentionPanel } from "@/components/manager/attention-panel";
import { AwaitingPaymentPanel } from "@/components/manager/awaiting-payment-panel";
import { OrderFilters as OrderFiltersBar } from "@/components/manager/order-filters";
import { ViewToggle, type OrderView } from "@/components/manager/view-toggle";
import { OrderCard } from "@/components/orders/order-card";
import { QuickAssignDialog } from "@/components/orders/quick-assign-dialog";
import { OrderListView } from "@/components/orders/order-list-view";
import { DashboardBoard } from "@/components/manager/dashboard-board";
import { BulkActionsBar } from "@/components/manager/bulk-actions-bar";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ORDER_STATUS_LABELS } from "@/types/domain";
import type { OrderDeliveryProvider, OrderStatus } from "@/types/database.types";

// Both dialogs carry real weight (RHF + Zod + file upload UI) and stay
// hidden until the user opens them — no reason to ship that JS on first paint.
const OrderForm = dynamic(() => import("@/components/orders/order-form").then((m) => m.OrderForm), { ssr: false });
const OrderDetailDrawer = dynamic(
  () => import("@/components/orders/order-detail-drawer").then((m) => m.OrderDetailDrawer),
  { ssr: false }
);

/** How long a card's Approve can be undone before the customer's confirmation goes out. */
const APPROVE_UNDO_MS = 5000;

interface DashboardClientProps {
  /** e.g. "Good afternoon, Reem" — rendered as the page title. */
  greeting: string;
  /** e.g. "Monday, 19 October 2026". */
  dateLabel: string;
  initialStats: DashboardStats;
  /** Null when the page was opened on the board view — the list loads on toggle. */
  initialOrdersResult: OrderListResult | null;
  /** Null when the page was opened on the list/card view — the board loads on toggle. */
  initialBoard: DashboardBoardResult | null;
  employees: EmployeeListItem[];
}

export function DashboardClient({
  greeting,
  dateLabel,
  initialStats,
  initialOrdersResult,
  initialBoard,
  employees,
}: DashboardClientProps) {
  const queryClient = useQueryClient();

  const [search] = useQueryState("q", { defaultValue: "" });
  const [status, setStatus] = useQueryState("status", { defaultValue: "all" });
  const [employeeId] = useQueryState("employee", { defaultValue: "all" });
  const [priority] = useQueryState("priority", { defaultValue: "all" });
  const [deliveryDate] = useQueryState("date", { defaultValue: "" });
  const [viewParam, setViewParam] = useQueryState("view", { defaultValue: "board" });
  const view: OrderView = viewParam === "list" ? "list" : viewParam === "card" ? "card" : "board";
  const setView = (next: OrderView) => setViewParam(next === "board" ? null : next);
  const [orderParam, setOrderParam] = useQueryState("order");
  const [page, setPage] = useQueryState("page", parseAsInteger.withDefault(1));

  const filters: OrderFilters = {
    search,
    status: status as OrderFilters["status"],
    employeeId,
    priority: priority as OrderFilters["priority"],
    deliveryDate,
    page,
    pageSize: DEFAULT_ORDERS_PAGE_SIZE,
  };
  const isDefaultFilters =
    !search && status === "all" && employeeId === "all" && priority === "all" && !deliveryDate;

  // Any real filter change invalidates the current page — otherwise
  // "page 3" of a brand-new, narrower filter could just be empty even
  // though matching orders exist on page 1.
  const filterSignature = `${search}|${status}|${employeeId}|${priority}|${deliveryDate}`;
  const previousSignature = useRef(filterSignature);
  useEffect(() => {
    if (previousSignature.current !== filterSignature) {
      previousSignature.current = filterSignature;
      if (page !== 1) setPage(1);
    }
  }, [filterSignature, page, setPage]);

  const ordersQuery = useQuery({
    queryKey: ["orders", filters],
    queryFn: () => getOrders(filters),
    initialData: isDefaultFilters && page === 1 ? initialOrdersResult ?? undefined : undefined,
    enabled: view !== "board",
  });

  // Board view groups by status itself, so it ignores the `status` filter
  // (there's no single status to filter to) and isn't paginated — it's
  // meant to show the whole live floor at once. See getDashboardBoard.
  const boardFilters = { search, employeeId, priority: priority as OrderFilters["priority"], deliveryDate };
  const isDefaultBoardFilters = !search && employeeId === "all" && priority === "all" && !deliveryDate;
  const boardQuery = useQuery({
    queryKey: ["board", boardFilters],
    queryFn: () => getDashboardBoard(boardFilters),
    initialData: isDefaultBoardFilters ? initialBoard ?? undefined : undefined,
    enabled: view === "board",
  });

  const statsQuery = useQuery({
    queryKey: ["stats"],
    queryFn: () => getDashboardStats(),
    initialData: initialStats,
  });

  useRealtimeChannel(CHANNELS.production, () => {
    queryClient.invalidateQueries({ queryKey: ["orders"] });
    queryClient.invalidateQueries({ queryKey: ["board"] });
    queryClient.invalidateQueries({ queryKey: ["stats"] });
    queryClient.invalidateQueries({ queryKey: ["order"] });
  });
  useRealtimeChannel(CHANNELS.materialRequests, () => {
    queryClient.invalidateQueries({ queryKey: ["orders"] });
    queryClient.invalidateQueries({ queryKey: ["order"] });
  });

  const [formOpen, setFormOpen] = useState(false);
  const [editingOrder, setEditingOrder] = useState<OrderDetail | null>(null);
  const [detailOrderId, setDetailOrderId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<OrderListItem | null>(null);
  const [isDeleting, startDeleteTransition] = useTransition();
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [quickActionPendingId, setQuickActionPendingId] = useState<string | null>(null);
  const [assignTarget, setAssignTarget] = useState<OrderListItem | null>(null);
  const [designApproveTarget, setDesignApproveTarget] = useState<OrderListItem | null>(null);
  const [remindTarget, setRemindTarget] = useState<OrderListItem | null>(null);
  const [isReminding, startRemindTransition] = useTransition();
  const [isDesignApproving, startDesignApproveTransition] = useTransition();

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // Deep link from Global Search (?order=ID) — open the drawer once, then
  // drop the param so it doesn't reopen on back/forward navigation.
  useEffect(() => {
    if (orderParam) {
      setDetailOrderId(orderParam);
      setDetailOpen(true);
      setOrderParam(null);
    }
  }, [orderParam, setOrderParam]);

  const refreshLists = () => {
    queryClient.invalidateQueries({ queryKey: ["orders"] });
    queryClient.invalidateQueries({ queryKey: ["board"] });
    queryClient.invalidateQueries({ queryKey: ["stats"] });
  };

  const handleOpen = useCallback((order: OrderListItem) => {
    setDetailOrderId(order.id);
    setDetailOpen(true);
  }, []);

  // Quick status actions directly on a card (Start Production, Ready for
  // Pickup/Delivery, Picked Up, Delivered) — the routine moves without
  // opening the full detail drawer. Admin-only path (updateOrderStatus),
  // not gated the way the employee's equivalent action is.
  //
  // Optimistic: the card jumps to its new column the moment it's clicked,
  // and only snaps back (with the server's reason) if the change is refused.
  const handleQuickStatusChange = useCallback(
    (order: OrderListItem, status: OrderStatus, deliveryProvider?: OrderDeliveryProvider) => {
      setQuickActionPendingId(order.id);
      const snapshots = queryClient.getQueriesData<DashboardBoardResult>({ queryKey: ["board"] });
      queryClient.setQueriesData<DashboardBoardResult>({ queryKey: ["board"] }, (board) =>
        board ? moveOnBoard(board, order, status, deliveryProvider) : board
      );
      updateOrderStatus(order.id, status, deliveryProvider)
        .then(() => {
          toast.success(`${order.orderNumber} → ${ORDER_STATUS_LABELS[status]}`);
          refreshLists();
        })
        .catch((error) => {
          for (const [key, data] of snapshots) queryClient.setQueryData(key, data);
          toast.error(error instanceof Error ? error.message : "Failed to update order");
        })
        .finally(() => setQuickActionPendingId(null));
    },
    // refreshLists closes over queryClient, which is stable — safe to omit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  // Status strip: on the board, jump to that stage (or to Needs attention
  // for Late); in the list/card views, filter to that status instead.
  const handleStripSelect = (key: StatusStripKey) => {
    const scrollTo = (id: string) =>
      document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
    if (key === "late") {
      if (view !== "board") setView("board");
      requestAnimationFrame(() => scrollTo("needs-attention"));
      return;
    }
    if (view === "board") {
      scrollTo(`board-${key}`);
      return;
    }
    const statusByKey: Record<Exclude<StatusStripKey, "late">, OrderStatus> = {
      new: "new",
      inProgress: "in_progress",
      waitingMaterials: "waiting_materials",
      readyPickup: "ready_pickup",
      readyDelivery: "ready_delivery",
    };
    setStatus(statusByKey[key]);
  };

  /** Optimistically patch one order wherever it sits on the board; returns an undo. */
  const patchBoardOrder = (orderId: string, patch: Partial<OrderListItem>) => {
    const snapshots = queryClient.getQueriesData<DashboardBoardResult>({ queryKey: ["board"] });
    queryClient.setQueriesData<DashboardBoardResult>({ queryKey: ["board"] }, (current) => {
      if (!current) return current;
      const update = (orders: OrderListItem[]) => orders.map((o) => (o.id === orderId ? { ...o, ...patch } : o));
      return {
        new: update(current.new),
        inProgress: update(current.inProgress),
        waitingMaterials: update(current.waitingMaterials),
        readyPickup: update(current.readyPickup),
        readyDelivery: update(current.readyDelivery),
        deliveredToday: update(current.deliveredToday),
        awaitingPayment: update(current.awaitingPayment),
      };
    });
    return () => {
      for (const [key, data] of snapshots) queryClient.setQueryData(key, data);
    };
  };

  // "Approve" on a card — same as the edit form's Production Approval switch.
  // Approving sends the customer a WhatsApp, which can't be unsent, so the
  // card flips at once but the server call waits APPROVE_UNDO_MS behind an
  // Undo. Each pending approval's commit lives here so it can be flushed early.
  const pendingApprovals = useRef(new Map<string, () => void>());

  // "Show on board" for an unpaid QuickBooks order: it moves to New at once,
  // and back if the server refuses.
  const [releasingId, setReleasingId] = useState<string | null>(null);
  const handleRelease = (order: OrderListItem) => {
    setReleasingId(order.id);
    const snapshots = queryClient.getQueriesData<DashboardBoardResult>({ queryKey: ["board"] });
    queryClient.setQueriesData<DashboardBoardResult>({ queryKey: ["board"] }, (current) =>
      current
        ? {
            ...current,
            awaitingPayment: current.awaitingPayment.filter((o) => o.id !== order.id),
            new: [{ ...order, awaitingPayment: false }, ...current.new],
          }
        : current
    );
    releaseAwaitingPayment(order.id)
      .then(() => {
        toast.success(`${order.orderNumber} is on the board`);
        refreshLists();
      })
      .catch((error) => {
        for (const [key, data] of snapshots) queryClient.setQueryData(key, data);
        toast.error(error instanceof Error ? error.message : "Couldn't move the order to the board");
      })
      .finally(() => setReleasingId(null));
  };

  const handleApprove = (order: OrderListItem) => {
    patchBoardOrder(order.id, { approved: true });
    let settled = false;
    const settle = () => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      pendingApprovals.current.delete(order.id);
      return true;
    };
    const commit = () => {
      if (!settle()) return;
      approveOrder(order.id)
        .then(() => refreshLists())
        .catch((error) => {
          patchBoardOrder(order.id, { approved: false });
          toast.error(
            `${order.orderNumber} wasn't approved: ${error instanceof Error ? error.message : "something went wrong"}`
          );
        });
    };
    const timer = setTimeout(commit, APPROVE_UNDO_MS);
    pendingApprovals.current.set(order.id, commit);

    toast.success(`${order.orderNumber} approved`, {
      description: order.whatsappEnabled
        ? `The confirmation goes to ${order.customerName} in ${APPROVE_UNDO_MS / 1000} seconds.`
        : `The assigned staff are notified in ${APPROVE_UNDO_MS / 1000} seconds.`,
      duration: APPROVE_UNDO_MS,
      action: {
        label: "Undo",
        onClick: () => {
          if (settle()) patchBoardOrder(order.id, { approved: false });
        },
      },
    });
  };

  // Never lose a tap: if the tab is hidden or closed, or the dashboard
  // unmounts, approvals still waiting out their Undo window go now.
  useEffect(() => {
    const pending = pendingApprovals.current;
    const flush = () => {
      for (const commit of [...pending.values()]) commit();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);

  // "Customer approved" on a card — the drawer's manual design approval.
  const confirmDesignApproved = () => {
    if (!designApproveTarget) return;
    const target = designApproveTarget;
    startDesignApproveTransition(async () => {
      try {
        await markDesignApprovedManually(target.id);
        toast.success(`${target.orderNumber}: design marked approved — production can start`);
        setDesignApproveTarget(null);
        refreshLists();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Failed to mark the design as approved");
      }
    });
  };

  // "Send reminder" on a ready-for-pickup card — same message as when it was marked ready.
  const confirmRemind = () => {
    if (!remindTarget) return;
    const target = remindTarget;
    startRemindTransition(async () => {
      const result = await sendPickupReminder(target.id).catch(() => ({
        sent: false as const,
        reason: "Couldn't reach the server — try again",
      }));
      if (result.sent) toast.success(`Pickup reminder sent to ${result.customerName}`);
      else toast.error(result.reason);
      setRemindTarget(null);
    });
  };

  const handleNewOrder = () => {
    setEditingOrder(null);
    setFormOpen(true);
  };

  const handleEditFromCard = useCallback(async (order: OrderListItem) => {
    try {
      const detail = await getOrderDetail(order.id);
      setEditingOrder(detail);
      setFormOpen(true);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to load order");
    }
  }, []);

  const handleEditFromDrawer = async () => {
    if (!detailOrderId) return;
    try {
      const detail = await getOrderDetail(detailOrderId);
      setDetailOpen(false);
      setEditingOrder(detail);
      setFormOpen(true);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to load order");
    }
  };

  const handleDuplicate = useCallback((order: OrderListItem) => {
    setDuplicatingId(order.id);
    duplicateOrder(order.id)
      .then(() => {
        toast.success(`${order.orderNumber} duplicated — check the delivery date & time`);
        queryClient.invalidateQueries({ queryKey: ["orders"] });
        queryClient.invalidateQueries({ queryKey: ["stats"] });
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : "Failed to duplicate order"))
      .finally(() => setDuplicatingId(null));
  }, [queryClient]);

  const confirmDelete = () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    startDeleteTransition(async () => {
      try {
        await deleteOrder(target.id);
        toast.success(`${target.orderNumber} deleted`);
        setDeleteTarget(null);
        refreshLists();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Failed to delete order");
      }
    });
  };

  const ordersResult =
    ordersQuery.data ?? { items: [] as OrderListItem[], totalCount: 0, page, pageSize: DEFAULT_ORDERS_PAGE_SIZE };
  const orders = ordersResult.items;
  const totalPages = Math.max(1, Math.ceil(ordersResult.totalCount / ordersResult.pageSize));

  const board: DashboardBoardResult =
    boardQuery.data ?? {
      new: [],
      inProgress: [],
      waitingMaterials: [],
      readyPickup: [],
      readyDelivery: [],
      deliveredToday: [],
      awaitingPayment: [],
    };
  const boardIsEmpty = Object.values(board).every((section) => section.length === 0);

  return (
    <div className="flex flex-col gap-6">
      {/* Header: who/when on the left, the page's one primary action on the right. */}
      <header className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="truncate text-xl font-bold tracking-tight sm:text-2xl">{greeting}</h1>
          <p className="text-sm text-muted-foreground">{dateLabel}</p>
        </div>
        <Button variant="primary" onClick={handleNewOrder} className="shrink-0">
          <Plus />
          New Order
        </Button>
      </header>

      <StatusStrip
        stats={statsQuery.data}
        isLoading={statsQuery.isFetching && !statsQuery.data}
        onSelect={handleStripSelect}
      />

      <OrderFiltersBar
        employees={employees}
        hideStatus={view === "board"}
        trailing={<ViewToggle view={view} onChange={setView} />}
      />

      {view === "board" && !boardQuery.isLoading && !boardIsEmpty && (
        <AttentionPanel board={board} onOpen={handleOpen} />
      )}

      {view === "board" && (
        <AwaitingPaymentPanel
          orders={board.awaitingPayment}
          onOpen={handleOpen}
          onRelease={handleRelease}
          releasingId={releasingId}
        />
      )}

      <BulkActionsBar
        selectedIds={[...selectedIds]}
        employees={employees}
        onClear={() => setSelectedIds(new Set())}
        onDone={() => {
          setSelectedIds(new Set());
          refreshLists();
        }}
      />

      {view === "board" ? (
        boardQuery.isLoading ? (
          <SkeletonGrid />
        ) : boardQuery.isError && !boardQuery.data ? (
          <LoadError error={boardQuery.error} onRetry={() => boardQuery.refetch()} retrying={boardQuery.isFetching} />
        ) : boardIsEmpty ? (
          <EmptyState hasFilters={!isDefaultBoardFilters} onNewOrder={handleNewOrder} />
        ) : (
          <DashboardBoard
            board={board}
            onOpen={handleOpen}
            onEdit={handleEditFromCard}
            onDuplicate={handleDuplicate}
            onDelete={setDeleteTarget}
            onQuickStatusChange={handleQuickStatusChange}
            quickActionPendingId={quickActionPendingId}
            onAssign={setAssignTarget}
            onApprove={handleApprove}
            onMarkDesignApproved={setDesignApproveTarget}
            onRemind={setRemindTarget}
            selectedIds={selectedIds}
            onToggleSelect={toggleSelect}
          />
        )
      ) : ordersQuery.isLoading ? (
        <SkeletonGrid />
      ) : ordersQuery.isError && !ordersQuery.data ? (
        <LoadError error={ordersQuery.error} onRetry={() => ordersQuery.refetch()} retrying={ordersQuery.isFetching} />
      ) : orders.length === 0 ? (
        <EmptyState hasFilters={!isDefaultFilters} onNewOrder={handleNewOrder} />
      ) : view === "list" ? (
        <OrderListView
          orders={orders}
          onOpen={handleOpen}
          onEdit={handleEditFromCard}
          onDuplicate={handleDuplicate}
          onDelete={setDeleteTarget}
          selectedIds={selectedIds}
          onToggleSelect={toggleSelect}
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {orders.map((order) => (
            <OrderCard
              key={order.id}
              order={order}
              onOpen={handleOpen}
              onEdit={handleEditFromCard}
              onDuplicate={handleDuplicate}
              onDelete={setDeleteTarget}
              selected={selectedIds.has(order.id)}
              onToggleSelect={toggleSelect}
              onQuickStatusChange={handleQuickStatusChange}
              quickActionPending={quickActionPendingId === order.id}
              onAssign={setAssignTarget}
              onApprove={handleApprove}
              onMarkDesignApproved={setDesignApproveTarget}
            />
          ))}
        </div>
      )}

      {view !== "board" && orders.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            {(page - 1) * ordersResult.pageSize + 1}–{(page - 1) * ordersResult.pageSize + orders.length} of{" "}
            {ordersResult.totalCount}
          </p>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={page <= 1}
              onClick={() => setPage(page - 1)}
            >
              <ChevronLeft className="size-4" /> Previous
            </Button>
            <span className="text-sm text-muted-foreground">
              Page {page} of {totalPages}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={page >= totalPages}
              onClick={() => setPage(page + 1)}
            >
              Next <ChevronRight className="size-4" />
            </Button>
          </div>
        </div>
      )}

      <OrderForm
        open={formOpen}
        onOpenChange={setFormOpen}
        order={editingOrder}
        employees={employees}
        onSaved={refreshLists}
      />

      <ConfirmDialog
        open={!!designApproveTarget}
        onOpenChange={(open) => !open && setDesignApproveTarget(null)}
        title={`Mark ${designApproveTarget?.orderNumber ?? "the"} design as approved?`}
        description="Use this when the customer confirmed the design to you directly (e.g. on WhatsApp) instead of through the link. It's recorded under your name, and Start Production is unblocked."
        confirmLabel="Mark approved"
        destructive={false}
        pending={isDesignApproving}
        onConfirm={confirmDesignApproved}
      />

      <ConfirmDialog
        open={!!remindTarget}
        onOpenChange={(open) => !open && setRemindTarget(null)}
        title={`Send ${remindTarget?.customerName ?? "the customer"} a pickup reminder?`}
        description={
          remindTarget
            ? `Resends the WhatsApp saying ${remindTarget.orderNumber} is ready for pickup.`
            : ""
        }
        confirmLabel="Send reminder"
        destructive={false}
        pending={isReminding}
        onConfirm={confirmRemind}
      />

      <QuickAssignDialog
        order={assignTarget}
        employees={employees}
        onOpenChange={(open) => !open && setAssignTarget(null)}
        onSaved={refreshLists}
      />

      <OrderDetailDrawer
        orderId={detailOrderId}
        open={detailOpen}
        onOpenChange={setDetailOpen}
        onEdit={handleEditFromDrawer}
      />

      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title="Delete this order?"
        description={
          deleteTarget
            ? `This permanently deletes ${deleteTarget.orderNumber} and its uploaded files. This can't be undone.`
            : ""
        }
        confirmLabel="Delete Order"
        pending={isDeleting}
        onConfirm={confirmDelete}
      />

      {duplicatingId && (
        <span className="sr-only" role="status">
          Duplicating order…
        </span>
      )}
    </div>
  );
}

function SkeletonGrid() {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
      {Array.from({ length: 8 }).map((_, i) => (
        <Card key={i} className="h-[172px] animate-pulse bg-card/60" />
      ))}
    </div>
  );
}

/**
 * A failed load must never read as "no orders" — that's the one lie a
 * production board can't tell. Shows what went wrong and a way to retry.
 */
function LoadError({ error, onRetry, retrying }: { error: unknown; onRetry: () => void; retrying: boolean }) {
  const detail = error instanceof Error && error.message ? error.message : null;
  return (
    <Card role="alert" className="flex flex-col items-center justify-center gap-3 px-6 py-14 text-center">
      <div className="flex size-12 items-center justify-center rounded-2xl bg-destructive/10 text-red-700">
        <WifiOff className="size-6" />
      </div>
      <div className="flex flex-col gap-1">
        <p className="font-semibold text-foreground">Couldn&apos;t load orders</p>
        <p className="max-w-md text-sm text-muted-foreground">
          The board isn&apos;t showing anything because loading failed, not because there are no orders. Check the
          connection and try again.
        </p>
        {detail && <p className="text-xs text-muted-foreground">Details: {detail}</p>}
      </div>
      <Button type="button" variant="outline" onClick={onRetry} disabled={retrying}>
        <RotateCw className={retrying ? "animate-spin" : undefined} />
        Try again
      </Button>
    </Card>
  );
}

function EmptyState({ hasFilters, onNewOrder }: { hasFilters: boolean; onNewOrder: () => void }) {
  return (
    <Card className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
      <div className="flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
        <PackageOpen className="size-6" />
      </div>
      <div>
        <p className="font-semibold text-foreground">
          {hasFilters ? "No orders match your filters" : "No orders yet"}
        </p>
        <p className="text-sm text-muted-foreground">
          {hasFilters ? "Try clearing a filter or search term." : "Create the first production order to get started."}
        </p>
      </div>
      {!hasFilters && (
        <button
          type="button"
          onClick={onNewOrder}
          className="mt-1 text-sm font-semibold text-secondary hover:underline"
        >
          + New Order
        </button>
      )}
    </Card>
  );
}

/** Board column a status lands in — mirrors getDashboardBoard's grouping. */
const BOARD_COLUMN_FOR_STATUS: Partial<Record<OrderStatus, keyof DashboardBoardResult>> = {
  new: "new",
  in_progress: "inProgress",
  ready_internal_pickup: "inProgress",
  waiting_materials: "waitingMaterials",
  ready_pickup: "readyPickup",
  ready_delivery: "readyDelivery",
  collected: "deliveredToday",
  delivered: "deliveredToday",
};

/** The optimistic board after `order` moves to `status`: out of every column, into its new one (top of the list). */
function moveOnBoard(
  board: DashboardBoardResult,
  order: OrderListItem,
  status: OrderStatus,
  deliveryProvider?: OrderDeliveryProvider
): DashboardBoardResult {
  const without = (orders: OrderListItem[]) => orders.filter((o) => o.id !== order.id);
  const next: DashboardBoardResult = {
    new: without(board.new),
    inProgress: without(board.inProgress),
    waitingMaterials: without(board.waitingMaterials),
    readyPickup: without(board.readyPickup),
    readyDelivery: without(board.readyDelivery),
    deliveredToday: without(board.deliveredToday),
    awaitingPayment: board.awaitingPayment,
  };
  const column = BOARD_COLUMN_FOR_STATUS[status];
  if (column) {
    const moved: OrderListItem = { ...order, status, deliveryProvider: deliveryProvider ?? order.deliveryProvider };
    next[column] = [moved, ...next[column]];
  }
  return next;
}
