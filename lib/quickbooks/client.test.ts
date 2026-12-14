import crypto from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

let tokenRow: Record<string, unknown> | null = null;
const upserts: Record<string, unknown>[] = [];

vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: tokenRow, error: null }) }) }),
      upsert: async (row: Record<string, unknown>) => {
        upserts.push(row);
        return { error: null };
      },
    }),
  }),
}));

import { createServiceClient } from "@/lib/supabase/server";
import {
  buildAuthorizeUrl,
  createCustomer,
  createEstimate,
  fetchInvoice,
  findCustomerByDisplayName,
  getValidAccessToken,
  qboDisplayName,
  verifyWebhookSignature,
} from "@/lib/quickbooks/client";

const originalFetch = globalThis.fetch;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.QUICKBOOKS_CLIENT_ID = "client-id";
  process.env.QUICKBOOKS_CLIENT_SECRET = "client-secret";
  delete process.env.QUICKBOOKS_ENV;
  tokenRow = null;
  upserts.length = 0;
  globalThis.fetch = originalFetch;
});

describe("verifyWebhookSignature", () => {
  it("accepts Intuit's base64 HMAC-SHA256 of the raw body", () => {
    const body = '{"eventNotifications":[]}';
    const sig = crypto.createHmac("sha256", "verifier").update(body, "utf8").digest("base64");
    expect(verifyWebhookSignature(body, sig, "verifier")).toBe(true);
  });

  it("rejects a missing or wrong signature", () => {
    expect(verifyWebhookSignature("{}", null, "verifier")).toBe(false);
    expect(verifyWebhookSignature("{}", "nope", "verifier")).toBe(false);
  });
});

describe("buildAuthorizeUrl", () => {
  it("points at Intuit with the accounting scope, redirect URI and state", () => {
    const url = new URL(buildAuthorizeUrl("https://flow.example/api/integrations/quickbooks/callback", "abc"));
    expect(url.origin + url.pathname).toBe("https://appcenter.intuit.com/connect/oauth2");
    expect(url.searchParams.get("client_id")).toBe("client-id");
    expect(url.searchParams.get("scope")).toBe("com.intuit.quickbooks.accounting");
    expect(url.searchParams.get("redirect_uri")).toBe("https://flow.example/api/integrations/quickbooks/callback");
    expect(url.searchParams.get("state")).toBe("abc");
  });
});

describe("getValidAccessToken", () => {
  const future = (ms: number) => new Date(Date.now() + ms).toISOString();

  it("throws when QuickBooks was never connected", async () => {
    await expect(getValidAccessToken(createServiceClient())).rejects.toThrow("isn't connected");
  });

  it("returns the stored token while it's still fresh", async () => {
    tokenRow = { realm_id: "123", access_token: "fresh", refresh_token: "r", access_expires_at: future(30 * 60_000), refresh_expires_at: future(86_400_000) };
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(getValidAccessToken(createServiceClient())).resolves.toEqual({ accessToken: "fresh", realmId: "123" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refreshes an expiring token and persists the rotated pair", async () => {
    tokenRow = { realm_id: "123", access_token: "stale", refresh_token: "old-refresh", access_expires_at: future(30_000), refresh_expires_at: future(86_400_000) };
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600, x_refresh_token_expires_in: 8_726_400 }), { status: 200 })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(getValidAccessToken(createServiceClient())).resolves.toEqual({ accessToken: "new-access", realmId: "123" });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer");
    expect(String(init.body)).toContain("grant_type=refresh_token");
    expect(String(init.body)).toContain("refresh_token=old-refresh");
    expect(upserts[0]).toMatchObject({ provider: "quickbooks", realm_id: "123", access_token: "new-access", refresh_token: "new-refresh" });
  });

  it("throws when the refresh token itself has lapsed", async () => {
    tokenRow = { realm_id: "123", access_token: "x", refresh_token: "r", access_expires_at: future(30 * 60_000), refresh_expires_at: future(-1000) };
    await expect(getValidAccessToken(createServiceClient())).rejects.toThrow("expired");
  });
});

describe("fetchInvoice", () => {
  it("reads the invoice from the company's API with the bearer token, and maps 404 to null", async () => {
    tokenRow = { realm_id: "123", access_token: "tok", refresh_token: "r", access_expires_at: new Date(Date.now() + 3_600_000).toISOString(), refresh_expires_at: new Date(Date.now() + 86_400_000).toISOString() };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ Invoice: { Id: "9", Balance: 0 } }), { status: 200 }))
      .mockResolvedValueOnce(new Response("", { status: 404 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(fetchInvoice(createServiceClient(), "9")).resolves.toEqual({ Id: "9", Balance: 0 });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://quickbooks.api.intuit.com/v3/company/123/invoice/9?minorversion=75");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok");

    await expect(fetchInvoice(createServiceClient(), "missing")).resolves.toBeNull();
  });
});

describe("estimates (writes)", () => {
  const connected = () => {
    tokenRow = {
      realm_id: "123",
      access_token: "good-token",
      refresh_token: "r",
      access_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      refresh_expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    };
  };

  it("posts an Estimate with one sales line per item and never asks QuickBooks to email it", async () => {
    connected();
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ Estimate: { Id: "55", DocNumber: "1042", TotalAmt: 3.762 } }), { status: 200 })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const estimate = await createEstimate(createServiceClient(), {
      customerId: "c1",
      itemId: "89",
      privateNote: "Prime Flow Q-101",
      lines: [{ description: "كروت", qty: 50, unitPrice: 0.07524, amount: 3.762 }],
    });

    expect(estimate).toEqual({ id: "55", docNumber: "1042", total: 3.762 });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/v3/company/123/estimate?minorversion=75");
    expect(url).not.toContain("/send");
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body as string);
    expect(body).toEqual({
      CustomerRef: { value: "c1" },
      PrivateNote: "Prime Flow Q-101",
      Line: [
        {
          DetailType: "SalesItemLineDetail",
          Description: "كروت",
          Amount: 3.762,
          SalesItemLineDetail: { ItemRef: { value: "89" }, Qty: 50, UnitPrice: 0.07524 },
        },
      ],
    });
    expect(body).not.toHaveProperty("BillEmail");
    expect(body).not.toHaveProperty("EmailStatus");
  });

  it("surfaces a QuickBooks fault as an error with its detail", async () => {
    connected();
    globalThis.fetch = vi.fn(
      async () => new Response(JSON.stringify({ Fault: { Error: [{ Message: "Validation", Detail: "Customer is inactive" }] } }), { status: 400 })
    ) as unknown as typeof fetch;
    await expect(
      createEstimate(createServiceClient(), { customerId: "c1", itemId: "89", privateNote: "", lines: [] })
    ).rejects.toThrow("Customer is inactive");
  });

  it("escapes quotes when looking a customer up and sends the mobile when creating one", async () => {
    connected();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ QueryResponse: {} }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ Customer: { Id: "9", DisplayName: "O'Neil" } }), { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    expect(await findCustomerByDisplayName(createServiceClient(), "O'Neil")).toBeNull();
    const [queryUrl] = fetchMock.mock.calls[0] as unknown as [string];
    expect(decodeURIComponent(queryUrl)).toContain("DisplayName = 'O\\'Neil'");

    await createCustomer(createServiceClient(), "O'Neil", "+96550001111");
    const [, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ DisplayName: "O'Neil", Mobile: { FreeFormNumber: "+96550001111" } });
  });

  it("keeps display names legal for QuickBooks", () => {
    expect(qboDisplayName("  Sara: Ali  ")).toBe("Sara- Ali");
    expect(qboDisplayName("x".repeat(150))).toHaveLength(100);
  });
});
