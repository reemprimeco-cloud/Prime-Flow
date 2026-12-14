import { beforeEach, describe, expect, it, vi } from "vitest";

const qb = vi.hoisted(() => ({
  isQuickBooksConfigured: vi.fn(() => true),
  estimateItemName: vi.fn(() => "Paper print"),
  qboDisplayName: vi.fn((name: string) => name.trim()),
  findItemByName: vi.fn<(s: unknown, name: string) => Promise<{ Id: string } | null>>(),
  findCustomerByDisplayName: vi.fn<(s: unknown, name: string) => Promise<{ Id: string } | null>>(async () => ({ Id: "c1" })),
  createCustomer: vi.fn<(s: unknown, name: string, mobile: string | null) => Promise<{ Id: string }>>(async () => ({ Id: "c-new" })),
  createEstimate: vi.fn<(s: unknown, input: Record<string, unknown>) => Promise<{ id: string; docNumber: string | null; total: number }>>(
    async () => ({ id: "e1", docNumber: "1042", total: 12.5 })
  ),
}));
const itemsInQuickBooks: Record<string, { Id: string }> = { "Paper print": { Id: "89" }, Cards: { Id: "1" }, Booklet: { Id: "7" } };

const { mockRequireAdmin, mockIsDemoMode } = vi.hoisted(() => ({
  mockRequireAdmin: vi.fn(),
  mockIsDemoMode: vi.fn(() => false),
}));
let requestRow: { data: unknown; error: unknown } = { data: null, error: null };

vi.mock("@/lib/auth/guards", () => ({ requireAdmin: mockRequireAdmin }));
vi.mock("@/lib/demo/mode", () => ({ isDemoMode: mockIsDemoMode }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/realtime/channels", () => ({ broadcast: vi.fn(), CHANNELS: { quoteRequests: "quote-requests" } }));
vi.mock("@/lib/actions/orders", () => ({ signUrls: vi.fn() }));
vi.mock("@/lib/quickbooks/client", () => qb);
vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => requestRow }) }),
    }),
  }),
}));

import { createQuoteEstimate } from "@/lib/actions/quote-requests";

const REQUEST_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const lines = [{ product: "business_card", description: "كروت، 10x10 سم", qty: 50, unitPrice: 0.07524, amount: 3.762 }];

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireAdmin.mockResolvedValue({ employeeId: "admin-1", role: "admin" });
  mockIsDemoMode.mockReturnValue(false);
  qb.isQuickBooksConfigured.mockReturnValue(true);
  qb.findItemByName.mockImplementation(async (_s, name) => itemsInQuickBooks[name] ?? null);
  requestRow = { data: { request_seq: 101, customer_name: "Sara Ali", customer_mobile: "+96550001111" }, error: null };
});

describe("createQuoteEstimate", () => {
  it("is admin-only", async () => {
    mockRequireAdmin.mockRejectedValue(new Error("Forbidden"));
    await expect(createQuoteEstimate({ requestId: REQUEST_ID, lines })).rejects.toThrow("Forbidden");
    expect(qb.createEstimate).not.toHaveBeenCalled();
  });

  it("creates one estimate for the saved customer, with the Q- number as a private note", async () => {
    const result = await createQuoteEstimate({ requestId: REQUEST_ID, lines });

    expect(result).toMatchObject({ ok: true, estimateId: "e1", docNumber: "1042", total: 12.5, customerName: "Sara Ali" });
    expect(qb.findCustomerByDisplayName).toHaveBeenCalledWith(expect.anything(), "Sara Ali");
    expect(qb.createCustomer).not.toHaveBeenCalled();
    expect(qb.createEstimate).toHaveBeenCalledTimes(1);
    expect(qb.createEstimate.mock.calls[0][1]).toEqual({
      customerId: "c1",
      lines: [{ description: "كروت، 10x10 سم", qty: 50, unitPrice: 0.07524, amount: 3.762, itemId: "1" }],
      privateNote: "Prime Flow Q-101",
    });
  });

  it("books each line on its own product's item, and falls back to the generic one", async () => {
    await createQuoteEstimate({
      requestId: REQUEST_ID,
      lines: [lines[0], { ...lines[0], product: "booklet" }, { ...lines[0], product: "calendar" }],
    });
    const booked = (qb.createEstimate.mock.calls[0][1].lines as { itemId: string }[]).map((l) => l.itemId);
    expect(booked).toEqual(["1", "7", "89"]); // Cards, Booklet, Desk Calendar missing → Paper print
  });

  it("creates the customer (with their mobile) when QuickBooks doesn't know them", async () => {
    qb.findCustomerByDisplayName.mockResolvedValueOnce(null);
    await createQuoteEstimate({ requestId: REQUEST_ID, lines });
    expect(qb.createCustomer).toHaveBeenCalledWith(expect.anything(), "Sara Ali", "+96550001111");
    expect(qb.createEstimate.mock.calls[0][1]).toMatchObject({ customerId: "c-new" });
  });

  it("explains a missing item instead of creating anything", async () => {
    qb.findItemByName.mockResolvedValue(null);
    const result = await createQuoteEstimate({ requestId: REQUEST_ID, lines });
    expect(result).toEqual({ ok: false, message: expect.stringContaining("Cards") });
    expect(qb.createEstimate).not.toHaveBeenCalled();
  });

  it("returns QuickBooks errors as a result, not a throw", async () => {
    qb.createEstimate.mockRejectedValueOnce(new Error("Business Validation Error"));
    expect(await createQuoteEstimate({ requestId: REQUEST_ID, lines })).toEqual({ ok: false, message: "Business Validation Error" });
  });

  it("refuses bad input, an unknown request, an unconfigured QuickBooks and the demo", async () => {
    expect(await createQuoteEstimate({ requestId: "nope", lines })).toMatchObject({ ok: false });
    expect(await createQuoteEstimate({ requestId: REQUEST_ID, lines: [] })).toMatchObject({ ok: false });
    expect(await createQuoteEstimate({ requestId: REQUEST_ID, lines: [{ ...lines[0], qty: 0 }] })).toMatchObject({ ok: false });

    requestRow = { data: null, error: null };
    expect(await createQuoteEstimate({ requestId: REQUEST_ID, lines })).toEqual({ ok: false, message: "Quote request not found." });

    qb.isQuickBooksConfigured.mockReturnValue(false);
    expect(await createQuoteEstimate({ requestId: REQUEST_ID, lines })).toMatchObject({ ok: false });

    qb.isQuickBooksConfigured.mockReturnValue(true);
    mockIsDemoMode.mockReturnValue(true);
    expect(await createQuoteEstimate({ requestId: REQUEST_ID, lines })).toMatchObject({ ok: false });
    expect(qb.createEstimate).not.toHaveBeenCalled();
  });
});
