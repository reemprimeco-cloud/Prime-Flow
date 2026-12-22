import crypto from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { rows } = vi.hoisted(() => ({ rows: { current: [] as { new_value: unknown }[] } }));
vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: () => {
    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: () => builder,
      in: () => builder,
      then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: rows.current, error: null }).then(resolve),
    };
    return { from: () => builder };
  },
}));

import { notifyStoreOfStatus } from "@/lib/store/status-notice";

const SECRET = "shared-secret";
const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

beforeEach(() => {
  rows.current = [{ new_value: { source: "woocommerce", wooOrderId: 10514 } }];
  fetchMock.mockReset().mockImplementation(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("WOOCOMMERCE_STORE_HOST", "primekw.net");
  vi.stubEnv("WOOCOMMERCE_WEBHOOK_SECRET", SECRET);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("notifyStoreOfStatus", () => {
  it.each([
    ["ready_pickup", "ready_pickup"],
    ["ready_delivery", "ready_delivery"],
    ["collected", "done"],
    ["delivered", "done"],
    ["completed", "closed"],
  ] as const)("sends %s as a signed %s notice", async (status, sent) => {
    await notifyStoreOfStatus(["o1"], status);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://primekw.net/pf/order-status");
    const body = init.body as string;
    expect(JSON.parse(body)).toMatchObject({ order: 10514, status: sent, sentAt: expect.any(Number) });
    expect((init.headers as Record<string, string>)["x-prime-flow-signature"]).toBe(
      crypto.createHmac("sha256", SECRET).update(`status.${body}`).digest("base64")
    );
  });

  it("says nothing for steps the store doesn't track, or orders that aren't from the store", async () => {
    await notifyStoreOfStatus(["o1"], "in_progress");
    await notifyStoreOfStatus(["o1"], "ready_internal_pickup");
    rows.current = [];
    await notifyStoreOfStatus(["o1"], "ready_pickup");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does nothing until the store host and secret are set", async () => {
    vi.stubEnv("WOOCOMMERCE_STORE_HOST", "");
    await notifyStoreOfStatus(["o1"], "ready_pickup");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("tries again when the store is briefly down, and never throws", async () => {
    fetchMock.mockRejectedValueOnce(new Error("network")).mockResolvedValueOnce(new Response("", { status: 503 }));
    const recovered = notifyStoreOfStatus(["o1"], "ready_pickup");
    await vi.runAllTimersAsync();
    await recovered;
    expect(fetchMock).toHaveBeenCalledTimes(3);
    fetchMock.mockReset().mockRejectedValue(new Error("down"));
    const lost = notifyStoreOfStatus(["o1"], "ready_pickup");
    await vi.runAllTimersAsync();
    await expect(lost).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("accepts that the store doesn't know an old order", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 404 }));
    await notifyStoreOfStatus(["o1"], "ready_pickup");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
