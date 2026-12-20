import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockPush } = vi.hoisted(() => ({ mockPush: vi.fn(async () => {}) }));
vi.mock("@/lib/push/server", () => ({ sendPushToAdmins: mockPush }));

let matchedOrder: { id: string } | null = null;
let updates: unknown[] = [];
let inserts: unknown[] = [];

vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      const builder: Record<string, unknown> = {
        update: (row: unknown) => {
          updates.push({ table, row });
          return builder;
        },
        insert: async (row: unknown) => {
          inserts.push({ table, row });
          return { error: null };
        },
        eq: () => builder,
        select: () => builder,
        maybeSingle: async () => ({ data: matchedOrder, error: null }),
      };
      return builder;
    },
  }),
}));

import { POST as orderPOST } from "./route";
import { POST as driverPOST } from "./driver/route";
import { POST as walletPOST } from "./wallet/route";

function req(url: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(url, { method: "POST", headers, body: JSON.stringify(body) });
}

describe("Armada driver + wallet webhooks", () => {
  beforeEach(() => {
    process.env.ARMADA_WEBHOOK_KEY = "webhook_key_123";
    matchedOrder = null;
    updates = [];
    inserts = [];
    mockPush.mockClear();
  });

  it("rejects a missing or wrong key", async () => {
    expect((await driverPOST(req("http://x/driver", {}))).status).toBe(401);
    expect((await walletPOST(req("http://x/wallet?key=nope", {}))).status).toBe(401);
  });

  it("is 403 when the key isn't configured", async () => {
    delete process.env.ARMADA_WEBHOOK_KEY;
    expect((await driverPOST(req("http://x/driver?key=a", {}))).status).toBe(403);
  });

  it("stores the driver position on the matched order (key in the query)", async () => {
    matchedOrder = { id: "o1" };
    const res = await driverPOST(
      req("http://x/driver?key=webhook_key_123", { code: "d1", location: { latitude: 29.3, longitude: 48 } })
    );
    expect(res.status).toBe(200);
    expect(updates).toHaveLength(1);
    expect((updates[0] as { row: Record<string, unknown> }).row).toMatchObject({
      armada_driver_latitude: 29.3,
      armada_driver_longitude: 48,
    });
    expect(inserts).toHaveLength(0);
  });

  it("accepts the key in the Authorization header too", async () => {
    matchedOrder = { id: "o1" };
    const res = await driverPOST(
      req("http://x/driver", { code: "d1", latitude: 1, longitude: 2 }, { authorization: "webhook_key_123" })
    );
    expect(res.status).toBe(200);
  });

  it("logs an unmatched driver payload (e.g. the dashboard test) and still answers 200", async () => {
    const res = await driverPOST(req("http://x/driver?key=webhook_key_123", { hello: "world" }));
    expect(res.status).toBe(200);
    expect(inserts).toHaveLength(1);
    expect((inserts[0] as { row: { kind: string } }).row.kind).toBe("driver");
  });

  it("order-update webhook accepts the key in the query too (dashboard delivery test) and rejects without it", async () => {
    expect((await orderPOST(req("http://x/armada", { code: "d1", orderStatus: "en_route" }))).status).toBe(401);
    const res = await orderPOST(req("http://x/armada?key=webhook_key_123", { code: "d1", orderStatus: "en_route" }));
    expect(res.status).toBe(200);
  });

  it("an order-update payload without code/status is acknowledged with 200, not 400", async () => {
    const res = await orderPOST(req("http://x/armada?key=webhook_key_123", { something: "else" }));
    expect(res.status).toBe(200);
  });

  it("accepts `status` in place of `orderStatus`", async () => {
    const res = await orderPOST(req("http://x/armada?key=webhook_key_123", { code: "TEST123", status: "en_route" }));
    expect(res.status).toBe(200);
  });

  it("pushes to admins on a wallet alert and logs it", async () => {
    const res = await walletPOST(req("http://x/wallet?key=webhook_key_123", { balance: 2.5, currency: "KWD" }));
    expect(res.status).toBe(200);
    expect(mockPush).toHaveBeenCalledOnce();
    expect((mockPush.mock.calls[0] as unknown as [{ body: string }])[0].body).toContain("2.5 KWD");
    expect(inserts).toHaveLength(1);
  });
});
