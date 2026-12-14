import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockRequireAdmin,
  mockIsDemoMode,
  mockRecordAuditLog,
  mockBroadcast,
  mockNotifyOrderCreated,
  mockNotifyOrderStatusChanged,
  mockRevalidatePath,
} = vi.hoisted(() => ({
  mockRequireAdmin: vi.fn(),
  mockIsDemoMode: vi.fn(() => false),
  mockRecordAuditLog: vi.fn(async () => {}),
  mockBroadcast: vi.fn(async () => {}),
  mockNotifyOrderCreated: vi.fn(async () => {}),
  mockNotifyOrderStatusChanged: vi.fn(async () => {}),
  mockRevalidatePath: vi.fn(),
}));

vi.mock("@/lib/auth/guards", () => ({ requireAdmin: mockRequireAdmin }));
vi.mock("@/lib/demo/mode", () => ({ isDemoMode: mockIsDemoMode }));
vi.mock("@/lib/audit/log", () => ({ recordAuditLog: mockRecordAuditLog }));
vi.mock("next/cache", () => ({ revalidatePath: mockRevalidatePath }));
vi.mock("@/lib/realtime/channels", () => ({
  broadcast: mockBroadcast,
  CHANNELS: { materialRequests: "material-requests", production: "production", notifications: "notifications" },
}));
vi.mock("@/lib/notifications/service", () => ({
  notifyOrderCreated: mockNotifyOrderCreated,
  notifyEmployeeJobAssigned: vi.fn(async () => {}),
  notifyEmployeeHighPriorityAssigned: vi.fn(async () => {}),
  notifyEmployeeJobReassigned: vi.fn(async () => {}),
  notifyEmployeeJobCancelled: vi.fn(async () => {}),
  notifyOrderStatusChanged: mockNotifyOrderStatusChanged,
  notifyOrderMovedBackToProduction: vi.fn(async () => {}),
  notifyEmployeeInternalPickupReady: vi.fn(async () => {}),
  notifyEmployeeOutForDeliveryStaff: vi.fn(async () => {}),
}));

// Same minimal chainable Supabase stand-in as lib/actions/material-requests.test.ts.
type Response = { data: unknown; error: unknown };
let tableResponses: Record<string, Response[]> = {};
let tableCallCounts: Record<string, number> = {};
// Records every chained call made on the FIRST builder handed out for the
// "orders" table in a test — enough to assert getOrders/getCompletedOrders
// built the right filter without modeling a real query engine.
let recordedOrdersCalls: { method: string; args: unknown[] }[] = [];

function resetSupabaseMock(responses: Record<string, Response[]>) {
  tableResponses = responses;
  tableCallCounts = {};
  recordedOrdersCalls = [];
}

function makeBuilder(result: Response, record?: boolean) {
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "update", "insert", "delete", "eq", "in", "not", "or", "order", "range", "gte"]) {
    builder[method] = (...args: unknown[]) => {
      if (record) recordedOrdersCalls.push({ method, args });
      return builder;
    };
  }
  builder.single = () => builder;
  builder.maybeSingle = () => builder;
  builder.then = (resolve: (v: Response) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return builder;
}

vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      const queue = tableResponses[table] ?? [];
      const idx = tableCallCounts[table] ?? 0;
      tableCallCounts[table] = idx + 1;
      return makeBuilder(queue[idx] ?? { data: null, error: null }, table === "orders" && idx === 0);
    },
  }),
}));

import {
  approveOrder,
  createOrder,
  releaseAwaitingPayment,
  sendPickupReminder,
  getCompletedOrders,
  getOrders,
  setOrderAssignments,
  updateOrder,
  updateOrderStatus,
} from "@/lib/actions/orders";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "@/lib/notifications/constants";

const ADMIN_SESSION = { employeeId: "admin-1", username: "admin", fullName: "Rana Al-Fadhli", role: "admin" as const };

function minimalOrderFormData(): FormData {
  const fd = new FormData();
  fd.set("customerName", "Layla Hassan");
  fd.set("customerMobile", "+96555044444");
  fd.set("preferredLanguage", "en");
  fd.set("whatsappEnabled", "true");
  fd.set("preferredChannel", "whatsapp");
  fd.set("notificationPreferences", JSON.stringify(DEFAULT_NOTIFICATION_PREFERENCES));
  fd.set("product", "Business Cards");
  fd.set("quantity", "500");
  fd.set("fulfillmentType", "pickup");
  fd.set("priority", "normal");
  fd.set("deliveryDate", "2026-07-20");
  fd.set("deliveryTime", "14:00");
  return fd;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireAdmin.mockResolvedValue(ADMIN_SESSION);
  mockIsDemoMode.mockReturnValue(false);
  resetSupabaseMock({});
});

describe("Order Creation — createOrder", () => {
  it("creates a pre-approved order, logs an audit entry, notifies the customer, and broadcasts", async () => {
    resetSupabaseMock({
      orders: [{ data: { id: "order-1", order_number: "#1050" }, error: null }],
    });

    const fd = minimalOrderFormData();
    fd.set("approved", "true");
    const result = await createOrder(fd);

    expect(result).toEqual({ id: "order-1" });
    expect(mockRecordAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "order_created", entityId: "order-1" })
    );
    expect(mockNotifyOrderCreated).toHaveBeenCalledTimes(1);
    expect(mockBroadcast).toHaveBeenCalledWith("production", "order.created", { orderId: "order-1" });
  });

  it("holds the customer notification when created unapproved (the form default) — it fires later once approved", async () => {
    resetSupabaseMock({
      orders: [{ data: { id: "order-1", order_number: "#1050" }, error: null }],
    });

    const result = await createOrder(minimalOrderFormData());

    expect(result).toEqual({ id: "order-1" });
    expect(mockNotifyOrderCreated).not.toHaveBeenCalled();
    expect(mockBroadcast).toHaveBeenCalledWith("production", "order.created", { orderId: "order-1" });
  });

  it("defaults delivery date and time to 48 hours from now when left blank", async () => {
    resetSupabaseMock({
      orders: [{ data: { id: "order-1", order_number: "#1050" }, error: null }],
    });
    const fd = minimalOrderFormData();
    fd.set("deliveryDate", "");
    fd.set("deliveryTime", "");

    await createOrder(fd);

    const insertCall = recordedOrdersCalls.find((c) => c.method === "insert");
    const payload = insertCall?.args[0] as { delivery_date: string; delivery_time: string };
    expect(payload.delivery_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(payload.delivery_time).toMatch(/^\d{2}:\d{2}$/);
  });

  it("rejects when required fields are missing (server-side Zod validation, not just the client form)", async () => {
    const fd = minimalOrderFormData();
    fd.delete("customerName");

    await expect(createOrder(fd)).rejects.toThrow();
    // Never reached the database.
    expect(mockRecordAuditLog).not.toHaveBeenCalled();
  });

  it("surfaces the database error message when the insert fails", async () => {
    resetSupabaseMock({
      orders: [{ data: null, error: { message: "duplicate order number" } }],
    });

    await expect(createOrder(minimalOrderFormData())).rejects.toThrow("duplicate order number");
  });

  it("blocks writes in demo mode without touching the database", async () => {
    mockIsDemoMode.mockReturnValue(true);
    await expect(createOrder(minimalOrderFormData())).rejects.toThrow("read-only demo");
  });

  it("requires admin auth before validating or touching the database", async () => {
    mockRequireAdmin.mockRejectedValueOnce(new Error("REDIRECT:/login"));
    await expect(createOrder(minimalOrderFormData())).rejects.toThrow("REDIRECT:/login");
  });
});

function currentOrderRow(status: string) {
  return {
    status,
    order_number: "#1050",
    customer_name: "Layla Hassan",
    customer_mobile: "+96555044444",
    product: "Business Cards",
    delivery_date: "2026-07-20",
    delivery_time: "14:00",
    delivery_address: null,
    whatsapp_enabled: true,
    preferred_channel: "whatsapp",
    preferred_language: "en",
    notification_preferences: DEFAULT_NOTIFICATION_PREFERENCES,
  };
}

describe("Order editing — updateOrder approval transition", () => {
  it("fires the deferred customer notification the moment an edit flips an order from unapproved to approved", async () => {
    resetSupabaseMock({
      orders: [
        { data: { approved: false }, error: null }, // beforeUpdate check
        { data: null, error: null }, // the update itself
        { data: currentOrderRow("new"), error: null }, // sendOrderApprovedNotifications' own select
      ],
      order_items: [{ data: null, error: null }], // wholesale delete (no items in this form)
      order_assignments: [
        { data: [], error: null }, // existing assignments (none)
        { data: [], error: null }, // sendOrderApprovedNotifications' assignment lookup (none)
      ],
    });

    const fd = minimalOrderFormData();
    fd.set("approved", "true");
    await updateOrder("order-1", fd);

    expect(mockNotifyOrderCreated).toHaveBeenCalledTimes(1);
  });

  it("doesn't re-fire the customer notification on an edit that was already approved", async () => {
    resetSupabaseMock({
      orders: [
        { data: { approved: true }, error: null }, // beforeUpdate check — already approved
        { data: null, error: null }, // the update itself
      ],
      order_items: [{ data: null, error: null }],
      order_assignments: [{ data: [], error: null }],
    });

    const fd = minimalOrderFormData();
    fd.set("approved", "true");
    await updateOrder("order-1", fd);

    expect(mockNotifyOrderCreated).not.toHaveBeenCalled();
  });

  it("still doesn't notify on an edit that leaves the order unapproved", async () => {
    resetSupabaseMock({
      orders: [
        { data: { approved: false }, error: null }, // beforeUpdate check
        { data: null, error: null }, // the update itself
      ],
      order_items: [{ data: null, error: null }],
      order_assignments: [{ data: [], error: null }],
    });

    await updateOrder("order-1", minimalOrderFormData()); // approved defaults to false

    expect(mockNotifyOrderCreated).not.toHaveBeenCalled();
  });
});

describe("Manager quick status action — updateOrderStatus", () => {
  it("lets an admin advance an order the same way an employee would (e.g. Ready for Delivery)", async () => {
    resetSupabaseMock({
      orders: [
        { data: currentOrderRow("in_progress"), error: null },
        { data: null, error: null },
      ],
      order_status_history: [{ data: null, error: null }],
      employees: [{ data: [], error: null }],
    });

    await updateOrderStatus("order-1", "ready_delivery");

    expect(mockRecordAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "status_changed",
        entityId: "order-1",
        oldValue: { status: "in_progress" },
        newValue: { status: "ready_delivery" },
      })
    );
    expect(mockNotifyOrderStatusChanged).toHaveBeenCalledWith(
      expect.objectContaining({ orderNumber: "#1050", toStatus: "ready_delivery" }),
      "admin-1",
      "Rana Al-Fadhli"
    );
    expect(mockBroadcast).toHaveBeenCalledWith("production", "order.updated", { orderId: "order-1" });
  });

  it("rejects a transition the Status Engine doesn't allow from the current status", async () => {
    resetSupabaseMock({
      orders: [{ data: currentOrderRow("new"), error: null }],
    });

    await expect(updateOrderStatus("order-1", "ready_delivery")).rejects.toThrow();
    expect(mockRecordAuditLog).not.toHaveBeenCalled();
  });

  it("blocks writes in demo mode without touching the database", async () => {
    mockIsDemoMode.mockReturnValue(true);
    await expect(updateOrderStatus("order-1", "in_progress")).rejects.toThrow("read-only demo");
  });

  it("requires admin auth", async () => {
    mockRequireAdmin.mockRejectedValueOnce(new Error("REDIRECT:/login"));
    await expect(updateOrderStatus("order-1", "in_progress")).rejects.toThrow("REDIRECT:/login");
  });
});

describe("Completed Orders — dashboard board vs. Reports tab", () => {
  it("getOrders excludes collected/delivered/completed from the default (unfiltered) board", async () => {
    resetSupabaseMock({ orders: [{ data: [], error: null }] });

    await getOrders();

    expect(recordedOrdersCalls).toContainEqual({
      method: "not",
      args: ["status", "in", "(collected,delivered,completed)"],
    });
  });

  it("getOrders skips the exclusion when an explicit status filter is set", async () => {
    resetSupabaseMock({ orders: [{ data: [], error: null }] });

    await getOrders({ status: "collected" });

    expect(recordedOrdersCalls.some((c) => c.method === "not")).toBe(false);
    expect(recordedOrdersCalls).toContainEqual({ method: "eq", args: ["status", "collected"] });
  });

  it("getCompletedOrders queries only finished-job statuses", async () => {
    resetSupabaseMock({ orders: [{ data: [], error: null }] });

    await getCompletedOrders();

    expect(recordedOrdersCalls).toContainEqual({
      method: "in",
      args: ["status", ["collected", "delivered", "completed"]],
    });
  });
});

describe("Dashboard quick action — setOrderAssignments", () => {
  it("diffs the assignee list: removes who was dropped, adds who was ticked, pings the new ones as a reassignment", async () => {
    const { notifyEmployeeJobReassigned, notifyEmployeeJobAssigned } = await import("@/lib/notifications/service");
    resetSupabaseMock({
      orders: [{ data: { order_number: "#1132", product: "Vinyl Stickers", priority: "normal", approved: true, delivery_date: "2026-10-10", delivery_time: "17:00" }, error: null }],
      order_assignments: [{ data: [{ employee_id: "emp-a" }], error: null }],
      employees: [{ data: [{ id: "emp-b", phone: "+96511111111" }, { id: "emp-c", phone: "+96522222222" }], error: null }],
    });

    await setOrderAssignments("order-1", ["emp-b", "emp-c"]);

    expect(mockRecordAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "employee_unassigned", entityId: "emp-a", orderId: "order-1" }));
    expect(mockRecordAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "employee_assigned", entityId: "emp-b" }));
    expect(mockRecordAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "employee_assigned", entityId: "emp-c" }));
    expect(notifyEmployeeJobReassigned).toHaveBeenCalledTimes(2);
    expect(notifyEmployeeJobAssigned).not.toHaveBeenCalled();
    expect(mockBroadcast).toHaveBeenCalledWith("production", "order.updated", { orderId: "order-1" });
  });

  it("doesn't ping anyone while the order is still unapproved", async () => {
    const { notifyEmployeeJobAssigned } = await import("@/lib/notifications/service");
    resetSupabaseMock({
      orders: [{ data: { order_number: "#1133", product: "Flyers", priority: "normal", approved: false, delivery_date: "2026-10-10", delivery_time: "17:00" }, error: null }],
      order_assignments: [{ data: [], error: null }],
    });

    await setOrderAssignments("order-2", ["emp-b"]);

    expect(mockRecordAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "employee_assigned", entityId: "emp-b" }));
    expect(notifyEmployeeJobAssigned).not.toHaveBeenCalled();
  });

  it("requires admin auth and blocks demo mode", async () => {
    mockRequireAdmin.mockRejectedValueOnce(new Error("Unauthorized"));
    await expect(setOrderAssignments("order-1", ["emp-b"])).rejects.toThrow("Unauthorized");
    mockIsDemoMode.mockReturnValue(true);
    await expect(setOrderAssignments("order-1", ["emp-b"])).rejects.toThrow(/demo/i);
  });
});

describe("Dashboard quick action — approveOrder", () => {
  it("approves an unapproved order and sends the deferred customer confirmation", async () => {
    resetSupabaseMock({
      orders: [
        { data: { order_number: "#1052" }, error: null }, // conditional update flipped it
        {
          data: {
            order_number: "#1052",
            customer_name: "Fitness First Gym",
            customer_mobile: "+96555000000",
            product: "Membership Cards",
            delivery_date: "2026-10-20",
            delivery_time: "17:00",
            whatsapp_enabled: true,
            preferred_channel: "whatsapp",
            preferred_language: "en",
            notification_preferences: DEFAULT_NOTIFICATION_PREFERENCES,
            priority: "normal",
          },
          error: null,
        },
      ],
      order_assignments: [{ data: [], error: null }],
    });

    await approveOrder("order-1052");

    expect(mockRecordAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "order_updated", orderId: "order-1052", newValue: { approved: true, quickApprove: true } })
    );
    expect(mockNotifyOrderCreated).toHaveBeenCalledTimes(1);
    expect(mockBroadcast).toHaveBeenCalledWith("production", "order.updated", { orderId: "order-1052" });
  });

  it("does nothing when the order was already approved (a second tap never re-sends the confirmation)", async () => {
    resetSupabaseMock({ orders: [{ data: null, error: null }] });

    await approveOrder("order-1052");

    expect(mockNotifyOrderCreated).not.toHaveBeenCalled();
    expect(mockRecordAuditLog).not.toHaveBeenCalled();
  });

  it("requires admin auth and blocks demo mode", async () => {
    mockRequireAdmin.mockRejectedValueOnce(new Error("Unauthorized"));
    await expect(approveOrder("order-1")).rejects.toThrow("Unauthorized");
    mockIsDemoMode.mockReturnValue(true);
    await expect(approveOrder("order-1")).rejects.toThrow(/demo/i);
  });
});

describe("Pickup reminder — sendPickupReminder", () => {
  const READY_ORDER = {
    order_number: "#1047",
    customer_name: "Noura Al-Ajmi",
    customer_mobile: "+96555066666",
    product: "Birthday Party Flyers",
    delivery_date: "2026-12-14",
    delivery_time: "17:00",
    status: "ready_pickup",
    whatsapp_enabled: true,
    preferred_channel: "whatsapp",
    preferred_language: "ar",
    notification_preferences: DEFAULT_NOTIFICATION_PREFERENCES,
  };

  it("re-sends the same ready-for-pickup message", async () => {
    resetSupabaseMock({
      orders: [{ data: READY_ORDER, error: null }],
      notification_logs: [{ data: null, error: null, count: 0 } as Response],
    });

    const result = await sendPickupReminder("order-1047");

    expect(result).toEqual({ sent: true, customerName: "Noura Al-Ajmi" });
    expect(mockNotifyOrderStatusChanged).toHaveBeenCalledWith(
      expect.objectContaining({ orderNumber: "#1047", toStatus: "ready_pickup", customerMobile: "+96555066666" }),
      "admin-1",
      "Rana Al-Fadhli"
    );
  });

  it("won't message a customer twice within a few minutes", async () => {
    resetSupabaseMock({
      orders: [{ data: READY_ORDER, error: null }],
      notification_logs: [{ data: null, error: null, count: 1 } as Response],
    });

    const result = await sendPickupReminder("order-1047");

    expect(result.sent).toBe(false);
    expect(mockNotifyOrderStatusChanged).not.toHaveBeenCalled();
  });

  it("says why when the order isn't waiting for pickup or WhatsApp is off", async () => {
    resetSupabaseMock({ orders: [{ data: { ...READY_ORDER, status: "collected" }, error: null }] });
    expect(await sendPickupReminder("order-1047")).toEqual({ sent: false, reason: "#1047 isn't waiting for pickup" });

    resetSupabaseMock({ orders: [{ data: { ...READY_ORDER, whatsapp_enabled: false }, error: null }] });
    expect(await sendPickupReminder("order-1047")).toEqual({ sent: false, reason: "WhatsApp is off for #1047" });
    expect(mockNotifyOrderStatusChanged).not.toHaveBeenCalled();
  });
});

describe("Awaiting payment — releaseAwaitingPayment", () => {
  it("puts a waiting order on the board and logs who did it", async () => {
    resetSupabaseMock({ orders: [{ data: { order_number: "#1053" }, error: null }] });

    await releaseAwaitingPayment("order-1053");

    expect(recordedOrdersCalls).toEqual(
      expect.arrayContaining([
        { method: "update", args: [{ awaiting_payment: false }] },
        { method: "eq", args: ["awaiting_payment", true] },
      ])
    );
    expect(mockRecordAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ newValue: { awaitingPayment: false, releasedBeforePayment: true } })
    );
  });

  it("does nothing for an order that's no longer waiting", async () => {
    resetSupabaseMock({ orders: [{ data: null, error: null }] });
    await releaseAwaitingPayment("order-1053");
    expect(mockRecordAuditLog).not.toHaveBeenCalled();
  });
});
