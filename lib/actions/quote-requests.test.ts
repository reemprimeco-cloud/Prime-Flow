import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRequireAdmin, mockIsDemoMode, mockBroadcast, mockRevalidatePath, mockSignUrls } = vi.hoisted(() => ({
  mockRequireAdmin: vi.fn(),
  mockIsDemoMode: vi.fn(() => false),
  mockBroadcast: vi.fn(async () => {}),
  mockRevalidatePath: vi.fn(),
  mockSignUrls: vi.fn<(supabase: unknown, bucket: string, paths: string[]) => Promise<Map<string, string>>>(async () => new Map()),
}));

vi.mock("@/lib/auth/guards", () => ({ requireAdmin: mockRequireAdmin }));
vi.mock("@/lib/demo/mode", () => ({ isDemoMode: mockIsDemoMode }));
vi.mock("next/cache", () => ({ revalidatePath: mockRevalidatePath }));
vi.mock("@/lib/realtime/channels", () => ({
  broadcast: mockBroadcast,
  CHANNELS: { quoteRequests: "quote-requests" },
}));
vi.mock("@/lib/actions/orders", () => ({ signUrls: mockSignUrls }));

type Response = { data: unknown; error: unknown; count?: number | null };
let responses: Record<string, Response[]> = {};
let callCounts: Record<string, number> = {};
let updates: unknown[] = [];

function makeBuilder(result: Response) {
  const builder: Record<string, unknown> = {
    select: () => builder,
    order: () => builder,
    limit: () => builder,
    in: () => builder,
    eq: () => builder,
    update: (value: unknown) => {
      updates.push(value);
      return builder;
    },
    then: (resolve: (v: Response) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject),
  };
  return builder;
}

vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      const idx = callCounts[table] ?? 0;
      callCounts[table] = idx + 1;
      return makeBuilder((responses[table] ?? [])[idx] ?? { data: null, error: null });
    },
  }),
}));

import { countNewQuoteRequests, listQuoteRequests, setQuoteRequestStatus } from "@/lib/actions/quote-requests";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireAdmin.mockResolvedValue({ employeeId: "admin-1", fullName: "Reem", role: "admin" });
  mockIsDemoMode.mockReturnValue(false);
  responses = {};
  callCounts = {};
  updates = [];
});

const row = {
  id: "req-1",
  request_seq: 105,
  customer_name: "Sara",
  customer_mobile: "+96550001111",
  preferred_language: "ar",
  items: [{ product: "box", size: "10×10×5 سم", quantity: 100, notes: "" }],
  fulfillment_type: "pickup",
  preferred_date: null,
  preferred_time: null,
  delivery_area: null,
  delivery_block: null,
  delivery_street: null,
  delivery_building_number: null,
  delivery_address: null,
  delivery_map_link: null,
  status: "new",
  created_at: "2026-09-01T10:00:00Z",
};

describe("listQuoteRequests", () => {
  it("is admin-only", async () => {
    mockRequireAdmin.mockRejectedValue(new Error("Forbidden"));
    await expect(listQuoteRequests()).rejects.toThrow("Forbidden");
  });

  it("maps rows to list items with the Q- number and signed file links", async () => {
    responses = {
      quote_requests: [{ data: [row], error: null }],
      quote_request_files: [
        {
          data: [
            { id: "f1", quote_request_id: "req-1", file_type: "design_file", storage_path: "quote-requests/req-1/a.pdf", file_name: "a.pdf" },
          ],
          error: null,
        },
      ],
    };
    mockSignUrls.mockImplementation(async (_s: unknown, bucket: string) =>
      bucket === "design-files" ? new Map([["quote-requests/req-1/a.pdf", "https://signed/a.pdf"]]) : new Map()
    );

    const [item] = await listQuoteRequests();

    expect(item).toEqual(
      expect.objectContaining({
        id: "req-1",
        requestNumber: "Q-105",
        customerName: "Sara",
        status: "new",
        items: [{ product: "box", size: "10×10×5 سم", quantity: 100, notes: "" }],
      })
    );
    expect(item.files).toEqual([{ id: "f1", name: "a.pdf", fileType: "design_file", url: "https://signed/a.pdf" }]);
  });

  it("returns an empty list without asking for files", async () => {
    responses = { quote_requests: [{ data: [], error: null }] };
    expect(await listQuoteRequests()).toEqual([]);
    expect(callCounts.quote_request_files).toBeUndefined();
  });
});

describe("countNewQuoteRequests", () => {
  it("counts the new ones", async () => {
    responses = { quote_requests: [{ data: null, error: null, count: 3 }] };
    expect(await countNewQuoteRequests()).toBe(3);
  });

  it("returns 0 rather than failing the whole layout when the table can't be read", async () => {
    responses = { quote_requests: [{ data: null, error: { message: "relation does not exist" }, count: null }] };
    expect(await countNewQuoteRequests()).toBe(0);
  });
});

describe("setQuoteRequestStatus", () => {
  it("records who handled it and when, then refreshes everyone", async () => {
    responses = { quote_requests: [{ data: [{ id: "req-1" }], error: null }] };

    await setQuoteRequestStatus("req-1", "quoted");

    expect(updates[0]).toEqual(
      expect.objectContaining({ status: "quoted", handled_by: "admin-1", handled_at: expect.any(String) })
    );
    expect(mockBroadcast).toHaveBeenCalledWith("quote-requests", "quote_request.updated", { requestId: "req-1" });
    expect(mockRevalidatePath).toHaveBeenCalledWith("/quote-requests");
  });

  it("clears the handler when a request is reopened as new", async () => {
    responses = { quote_requests: [{ data: [{ id: "req-1" }], error: null }] };

    await setQuoteRequestStatus("req-1", "new");

    expect(updates[0]).toEqual({ status: "new", handled_by: null, handled_at: null });
  });

  it("fails for a request that doesn't exist", async () => {
    responses = { quote_requests: [{ data: [], error: null }] };
    await expect(setQuoteRequestStatus("nope", "closed")).rejects.toThrow("not found");
    expect(mockBroadcast).not.toHaveBeenCalled();
  });

  it("blocks writes in demo mode", async () => {
    mockIsDemoMode.mockReturnValue(true);
    await expect(setQuoteRequestStatus("req-1", "closed")).rejects.toThrow("read-only demo");
  });
});
