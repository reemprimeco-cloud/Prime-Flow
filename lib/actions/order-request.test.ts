import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockIsDemoMode, mockBroadcast, mockRevalidatePath, mockSendPushToAdmins } = vi.hoisted(() => ({
  mockIsDemoMode: vi.fn(() => false),
  mockBroadcast: vi.fn(async () => {}),
  mockRevalidatePath: vi.fn(),
  mockSendPushToAdmins: vi.fn<(message: { title: string; body: string; url?: string }) => Promise<void>>(async () => {}),
}));

vi.mock("@/lib/demo/mode", () => ({ isDemoMode: mockIsDemoMode }));
vi.mock("next/cache", () => ({ revalidatePath: mockRevalidatePath }));
vi.mock("@/lib/realtime/channels", () => ({
  broadcast: mockBroadcast,
  CHANNELS: { production: "production", quoteRequests: "quote-requests" },
}));
vi.mock("@/lib/push/server", () => ({ sendPushToAdmins: mockSendPushToAdmins }));
// Outside a request there's no `after()`; the real helper falls back to running inline, which is what we want here.
vi.mock("@/lib/utils/after-response", () => ({
  runAfterResponse: async (_label: string, task: () => Promise<unknown>) => {
    await task();
  },
}));

type Response = { data: unknown; error: unknown };
let tableResponses: Record<string, Response[]> = {};
let tableCallCounts: Record<string, number> = {};
let insertsByTable: Record<string, unknown[]> = {};
let uploads: { bucket: string; path: string }[] = [];
let uploadError: { message: string } | null = null;

function resetSupabaseMock(responses: Record<string, Response[]>) {
  tableResponses = responses;
  tableCallCounts = {};
  insertsByTable = {};
  uploads = [];
  uploadError = null;
}

function makeBuilder(table: string, result: Response) {
  const builder: Record<string, unknown> = {
    insert: (value: unknown) => {
      (insertsByTable[table] ??= []).push(value);
      return builder;
    },
    select: () => builder,
    single: () => builder,
    then: (resolve: (v: Response) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject),
  };
  return builder;
}

vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      const queue = tableResponses[table] ?? [];
      const idx = tableCallCounts[table] ?? 0;
      tableCallCounts[table] = idx + 1;
      return makeBuilder(table, queue[idx] ?? { data: null, error: null });
    },
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string) => {
          if (uploadError) return { error: uploadError };
          uploads.push({ bucket, path });
          return { error: null };
        },
      }),
    },
  }),
}));

import { submitOrderRequest } from "@/lib/actions/order-request";

const ITEM = { product: "business_card", size: "9×5.5 سم", quantity: 500, notes: "لامنيشن" };

function minimalRequestFormData(): FormData {
  const fd = new FormData();
  fd.set("customerName", "Ahmad almodhayan");
  fd.set("customerMobile", "+96555011111");
  fd.set("fulfillmentType", "pickup");
  fd.set("deliveryDate", "");
  fd.set("deliveryTime", "");
  fd.set("items", JSON.stringify([ITEM]));
  return fd;
}

const savedRequest = { data: { id: "req-1", request_seq: 104 }, error: null };

beforeEach(() => {
  vi.clearAllMocks();
  mockIsDemoMode.mockReturnValue(false);
  resetSupabaseMock({});
});

describe("submitOrderRequest", () => {
  it("saves a quote request — never an order — and returns its number", async () => {
    resetSupabaseMock({ quote_requests: [savedRequest] });

    const result = await submitOrderRequest(minimalRequestFormData());

    expect(result).toEqual({ requestNumber: "Q-104" });
    expect(insertsByTable.orders).toBeUndefined();
    expect(insertsByTable.order_status_history).toBeUndefined();
    expect(insertsByTable.quote_requests[0]).toEqual(
      expect.objectContaining({
        customer_name: "Ahmad almodhayan",
        customer_mobile: "+96555011111",
        fulfillment_type: "pickup",
        preferred_date: null,
        preferred_time: null,
        items: [{ product: "business_card", size: "9×5.5 سم", quantity: 500, notes: "لامنيشن" }],
      })
    );
  });

  it("stores only the four item fields — no paper, no gsm", async () => {
    resetSupabaseMock({ quote_requests: [savedRequest] });
    const fd = minimalRequestFormData();
    fd.set("items", JSON.stringify([{ ...ITEM, paper: "300gsm", paperSize: "A4" }]));

    await submitOrderRequest(fd);

    const stored = (insertsByTable.quote_requests[0] as { items: Record<string, unknown>[] }).items[0];
    expect(Object.keys(stored).sort()).toEqual(["notes", "product", "quantity", "size"]);
  });

  it("keeps the preferred date and time when the customer gives them", async () => {
    resetSupabaseMock({ quote_requests: [savedRequest] });
    const fd = minimalRequestFormData();
    fd.set("deliveryDate", "2026-09-10");
    fd.set("deliveryTime", "14:00");

    await submitOrderRequest(fd);

    expect(insertsByTable.quote_requests[0]).toEqual(
      expect.objectContaining({ preferred_date: "2026-09-10", preferred_time: "14:00" })
    );
  });

  it("tells the admins by push and refreshes the quote-requests page — and nothing else", async () => {
    resetSupabaseMock({ quote_requests: [savedRequest] });
    const fd = minimalRequestFormData();
    fd.set(
      "items",
      JSON.stringify([ITEM, { product: "sticker_uv", size: "5×5 سم", quantity: 100, notes: "" }])
    );

    await submitOrderRequest(fd);

    expect(mockSendPushToAdmins).toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringContaining("Q-104"),
        body: expect.stringContaining("Ahmad almodhayan"),
        url: "/quote-requests",
      })
    );
    expect(mockSendPushToAdmins.mock.calls[0][0].body).toContain("+1");
    expect(mockBroadcast).toHaveBeenCalledTimes(1);
    expect(mockBroadcast).toHaveBeenCalledWith("quote-requests", "quote_request.created", { requestId: "req-1" });
    expect(mockRevalidatePath).toHaveBeenCalledWith("/quote-requests");
  });

  it("uploads attachments under the request and records them", async () => {
    resetSupabaseMock({ quote_requests: [savedRequest], quote_request_files: [{ data: null, error: null }] });
    const fd = minimalRequestFormData();
    fd.append("designFiles", new File(["%PDF"], "logo.pdf", { type: "application/pdf" }));
    fd.append("productImages", new File(["x"], "ref photo.png", { type: "image/png" }));

    await submitOrderRequest(fd);

    expect(uploads.map((u) => u.bucket).sort()).toEqual(["design-files", "product-images"]);
    expect(uploads.every((u) => u.path.startsWith("quote-requests/"))).toBe(true);
    const rows = insertsByTable.quote_request_files[0] as { file_type: string; file_name: string }[];
    expect(rows.map((r) => r.file_type).sort()).toEqual(["design_file", "product_image"]);
    expect(rows.map((r) => r.file_name).sort()).toEqual(["logo.pdf", "ref photo.png"]);
  });

  it("saves nothing when an upload fails, so a retry can't create a duplicate", async () => {
    resetSupabaseMock({ quote_requests: [savedRequest] });
    uploadError = { message: "bucket unavailable" };
    const fd = minimalRequestFormData();
    fd.append("designFiles", new File(["%PDF"], "logo.pdf", { type: "application/pdf" }));

    await expect(submitOrderRequest(fd)).rejects.toThrow("bucket unavailable");
    expect(insertsByTable.quote_requests).toBeUndefined();
    expect(mockSendPushToAdmins).not.toHaveBeenCalled();
  });

  it("rejects an unsupported attachment type", async () => {
    const fd = minimalRequestFormData();
    fd.append("designFiles", new File(["x"], "virus.exe", { type: "application/x-msdownload" }));

    await expect(submitOrderRequest(fd)).rejects.toThrow("supported file type");
    expect(insertsByTable.quote_requests).toBeUndefined();
  });

  it("rejects invalid submissions before touching the database", async () => {
    const fd = minimalRequestFormData();
    fd.delete("customerName");

    await expect(submitOrderRequest(fd)).rejects.toThrow();
    expect(insertsByTable.quote_requests).toBeUndefined();
    expect(mockSendPushToAdmins).not.toHaveBeenCalled();
  });

  it("rejects a product that isn't on the list", async () => {
    const fd = minimalRequestFormData();
    fd.set("items", JSON.stringify([{ ...ITEM, product: "Coffee Cup Sleeves" }]));

    await expect(submitOrderRequest(fd)).rejects.toThrow();
    expect(insertsByTable.quote_requests).toBeUndefined();
  });

  // Any country's number is accepted (see lib/validation/order-request.test.ts);
  // only something that can't be a phone number is turned away.
  it("rejects a mobile number that can't be a phone number", async () => {
    const fd = minimalRequestFormData();
    fd.set("customerMobile", "123");

    await expect(submitOrderRequest(fd)).rejects.toThrow("5000 1111");
    expect(insertsByTable.quote_requests).toBeUndefined();
  });

  it("requires the structured Kuwait address when delivery is chosen", async () => {
    const fd = minimalRequestFormData();
    fd.set("fulfillmentType", "delivery");

    await expect(submitOrderRequest(fd)).rejects.toThrow();
    expect(insertsByTable.quote_requests).toBeUndefined();
  });

  it("accepts and persists the structured address for a delivery request", async () => {
    resetSupabaseMock({ quote_requests: [savedRequest] });
    const fd = minimalRequestFormData();
    fd.set("fulfillmentType", "delivery");
    fd.set("deliveryArea", "Salmiya");
    fd.set("deliveryBlock", "5");
    fd.set("deliveryStreet", "Salem Al-Mubarak St");
    fd.set("deliveryBuildingNumber", "12");

    await submitOrderRequest(fd);

    expect(insertsByTable.quote_requests[0]).toEqual(
      expect.objectContaining({
        fulfillment_type: "delivery",
        delivery_area: "Salmiya",
        delivery_block: "5",
        delivery_street: "Salem Al-Mubarak St",
        delivery_building_number: "12",
      })
    );
  });

  it("blocks writes in demo mode", async () => {
    mockIsDemoMode.mockReturnValue(true);
    await expect(submitOrderRequest(minimalRequestFormData())).rejects.toThrow("read-only demo");
  });

  it("surfaces the database error message when the insert fails", async () => {
    resetSupabaseMock({ quote_requests: [{ data: null, error: { message: "relation does not exist" } }] });

    await expect(submitOrderRequest(minimalRequestFormData())).rejects.toThrow("relation does not exist");
    expect(mockSendPushToAdmins).not.toHaveBeenCalled();
  });
});
