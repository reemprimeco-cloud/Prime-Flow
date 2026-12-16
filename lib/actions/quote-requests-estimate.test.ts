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
let updates: Record<string, unknown>[] = [];
let updateError: unknown = null;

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
      update: (values: Record<string, unknown>) => ({
        eq: async () => {
          updates.push(values);
          return { error: updateError };
        },
      }),
    }),
  }),
}));

import { approveQuotePrice, createQuoteEstimate } from "@/lib/actions/quote-requests";

const REQUEST_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const lines = [{ product: "business_card", description: "كروت، 10x10 سم", qty: 50, unitPrice: 0.07524, amount: 3.762 }];
const approvedQuote = { option: "A", total: 3.762, lines };
const savedRequest = (overrides: Record<string, unknown> = {}) => ({
  request_seq: 101,
  customer_name: "Sara Ali",
  customer_mobile: "+96550001111",
  status: "quoted",
  approved_quote: approvedQuote,
  qb_estimate_id: null,
  qb_estimate_number: null,
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireAdmin.mockResolvedValue({ employeeId: "admin-1", role: "admin" });
  mockIsDemoMode.mockReturnValue(false);
  qb.isQuickBooksConfigured.mockReturnValue(true);
  qb.findItemByName.mockImplementation(async (_s, name) => itemsInQuickBooks[name] ?? null);
  requestRow = { data: savedRequest(), error: null };
  updates = [];
  updateError = null;
});

describe("approveQuotePrice", () => {
  it("is admin-only", async () => {
    mockRequireAdmin.mockRejectedValue(new Error("Forbidden"));
    await expect(approveQuotePrice({ requestId: REQUEST_ID, quote: approvedQuote as never })).rejects.toThrow("Forbidden");
    expect(updates).toEqual([]);
  });

  it("saves the approved price on the request without touching QuickBooks", async () => {
    expect(await approveQuotePrice({ requestId: REQUEST_ID, quote: approvedQuote as never })).toEqual({ ok: true });
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ approved_quote: approvedQuote });
    expect(qb.createEstimate).not.toHaveBeenCalled();
  });

  it("moves a New request to Quoted, and leaves any other status alone", async () => {
    requestRow = { data: savedRequest({ status: "new" }), error: null };
    await approveQuotePrice({ requestId: REQUEST_ID, quote: approvedQuote as never });
    expect(updates[0]).toMatchObject({ status: "quoted", handled_by: "admin-1" });

    updates = [];
    requestRow = { data: savedRequest({ status: "invoiced" }), error: null };
    await approveQuotePrice({ requestId: REQUEST_ID, quote: approvedQuote as never });
    expect(updates[0]).not.toHaveProperty("status");
  });

  it("refuses a different price once the estimate exists in QuickBooks", async () => {
    requestRow = { data: savedRequest({ qb_estimate_id: "e9" }), error: null };
    const result = await approveQuotePrice({ requestId: REQUEST_ID, quote: approvedQuote as never });
    expect(result).toMatchObject({ ok: false });
    expect(updates).toEqual([]);
  });

  it("refuses bad input and the demo", async () => {
    expect(await approveQuotePrice({ requestId: "nope", quote: approvedQuote as never })).toMatchObject({ ok: false });
    expect(await approveQuotePrice({ requestId: REQUEST_ID, quote: { ...approvedQuote, lines: [] } as never })).toMatchObject({ ok: false });
    expect(await approveQuotePrice({ requestId: REQUEST_ID, quote: { ...approvedQuote, option: "C" } as never })).toMatchObject({ ok: false });
    mockIsDemoMode.mockReturnValue(true);
    expect(await approveQuotePrice({ requestId: REQUEST_ID, quote: approvedQuote as never })).toMatchObject({ ok: false });
    expect(updates).toEqual([]);
  });
});

describe("createQuoteEstimate", () => {
  it("is admin-only", async () => {
    mockRequireAdmin.mockRejectedValue(new Error("Forbidden"));
    await expect(createQuoteEstimate({ requestId: REQUEST_ID })).rejects.toThrow("Forbidden");
    expect(qb.createEstimate).not.toHaveBeenCalled();
  });

  it("creates one estimate from the APPROVED price, and stores its id on the request", async () => {
    const result = await createQuoteEstimate({ requestId: REQUEST_ID });

    expect(result).toMatchObject({ ok: true, estimateId: "e1", docNumber: "1042", total: 12.5, customerName: "Sara Ali" });
    expect(qb.findCustomerByDisplayName).toHaveBeenCalledWith(expect.anything(), "Sara Ali");
    expect(qb.createCustomer).not.toHaveBeenCalled();
    expect(qb.createEstimate).toHaveBeenCalledTimes(1);
    expect(qb.createEstimate.mock.calls[0][1]).toEqual({
      customerId: "c1",
      lines: [{ description: "كروت، 10x10 سم", qty: 50, unitPrice: 0.07524, amount: 3.762, itemId: "1" }],
      privateNote: "Prime Flow Q-101",
    });
    expect(updates).toEqual([{ qb_estimate_id: "e1", qb_estimate_number: "1042" }]);
  });

  it("won't create one before a price is approved", async () => {
    requestRow = { data: savedRequest({ approved_quote: null }), error: null };
    expect(await createQuoteEstimate({ requestId: REQUEST_ID })).toMatchObject({ ok: false, message: expect.stringContaining("Approve") });
    expect(qb.createEstimate).not.toHaveBeenCalled();
  });

  it("a second tap returns the existing estimate instead of making another", async () => {
    requestRow = { data: savedRequest({ qb_estimate_id: "e7", qb_estimate_number: "1040" }), error: null };
    const result = await createQuoteEstimate({ requestId: REQUEST_ID });

    expect(result).toMatchObject({ ok: true, estimateId: "e7", docNumber: "1040", existing: true });
    expect(qb.createEstimate).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });

  it("still reports success when the estimate was made but couldn't be saved on the request", async () => {
    updateError = { message: "db down" };
    expect(await createQuoteEstimate({ requestId: REQUEST_ID })).toMatchObject({ ok: true, estimateId: "e1" });
  });

  it("books each line on its own product's item, and falls back to the generic one", async () => {
    requestRow = {
      data: savedRequest({
        approved_quote: { ...approvedQuote, lines: [lines[0], { ...lines[0], product: "booklet" }, { ...lines[0], product: "calendar" }] },
      }),
      error: null,
    };
    await createQuoteEstimate({ requestId: REQUEST_ID });
    const booked = (qb.createEstimate.mock.calls[0][1].lines as { itemId: string }[]).map((l) => l.itemId);
    expect(booked).toEqual(["1", "7", "89"]); // Cards, Booklet, Desk Calendar missing → Paper print
  });

  it("creates the customer (with their mobile) when QuickBooks doesn't know them", async () => {
    qb.findCustomerByDisplayName.mockResolvedValueOnce(null);
    await createQuoteEstimate({ requestId: REQUEST_ID });
    expect(qb.createCustomer).toHaveBeenCalledWith(expect.anything(), "Sara Ali", "+96550001111");
    expect(qb.createEstimate.mock.calls[0][1]).toMatchObject({ customerId: "c-new" });
  });

  it("explains a missing item instead of creating anything", async () => {
    qb.findItemByName.mockResolvedValue(null);
    const result = await createQuoteEstimate({ requestId: REQUEST_ID });
    expect(result).toEqual({ ok: false, message: expect.stringContaining("Cards") });
    expect(qb.createEstimate).not.toHaveBeenCalled();
  });

  it("returns QuickBooks errors as a result, not a throw, and saves nothing", async () => {
    qb.createEstimate.mockRejectedValueOnce(new Error("Business Validation Error"));
    expect(await createQuoteEstimate({ requestId: REQUEST_ID })).toEqual({ ok: false, message: "Business Validation Error" });
    expect(updates).toEqual([]);
  });

  it("refuses bad input, an unknown request, an unconfigured QuickBooks and the demo", async () => {
    expect(await createQuoteEstimate({ requestId: "nope" })).toMatchObject({ ok: false });

    requestRow = { data: null, error: null };
    expect(await createQuoteEstimate({ requestId: REQUEST_ID })).toEqual({ ok: false, message: "Quote request not found." });

    requestRow = { data: savedRequest(), error: null };
    qb.isQuickBooksConfigured.mockReturnValue(false);
    expect(await createQuoteEstimate({ requestId: REQUEST_ID })).toMatchObject({ ok: false });

    qb.isQuickBooksConfigured.mockReturnValue(true);
    mockIsDemoMode.mockReturnValue(true);
    expect(await createQuoteEstimate({ requestId: REQUEST_ID })).toMatchObject({ ok: false });
    expect(qb.createEstimate).not.toHaveBeenCalled();
  });
});
