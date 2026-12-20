import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ENV_KEYS = ["ARMADA_API_KEY", "ARMADA_WEBHOOK_KEY", "ARMADA_ENV", "ARMADA_BRANCH_ID", "ARMADA_BRANCH_NAME"] as const;

describe("createArmadaDelivery — address handling", () => {
  let originalEnv: Record<string, string | undefined>;
  let fetchMock: ReturnType<typeof vi.fn>;
  let branchesResponse: { ok: boolean; status: number; json: () => Promise<unknown> };

  beforeEach(() => {
    originalEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    process.env.ARMADA_API_KEY = "key_test";
    process.env.ARMADA_WEBHOOK_KEY = "webhook_key_test";
    delete process.env.ARMADA_ENV;
    delete process.env.ARMADA_BRANCH_ID;
    delete process.env.ARMADA_BRANCH_NAME;

    branchesResponse = { ok: true, status: 200, json: async () => [] };
    fetchMock = vi.fn(async (url: string) =>
      url.endsWith("/branches")
        ? branchesResponse
        : {
            ok: true,
            status: 200,
            json: async () => ({ code: "del_1", status: "pending", trackingLink: "https://track", deliveryFee: 1.5 }),
          }
    );
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
    vi.unstubAllGlobals();
  });

  async function resetBranchCache() {
    (await import("./client")).resetArmadaBranchCache();
  }

  function lastRequestBody(): Record<string, unknown> {
    const call = fetchMock.mock.calls.find(([url]) => (url as string).endsWith("/deliveries")) as [string, RequestInit];
    return JSON.parse(call[1].body as string);
  }

  it("sends the structured Kuwait address as a nested shipping object when block/street/buildingNumber are all present", async () => {
    const { createArmadaDelivery } = await import("./client");

    await createArmadaDelivery({
      orderId: "order-1",
      customerName: "Ahmad Al-Sayed",
      customerPhone: "+96555011111",
      paymentType: "paid",
      area: "Salmiya",
      block: "5",
      street: "Salem Al-Mubarak St",
      buildingNumber: "12",
      latitude: 29.3, // present but should be ignored in favor of structured address
      longitude: 48.0,
    });

    const body = lastRequestBody();
    expect(body.platformData).toEqual(
      expect.objectContaining({
        shipping: { country: "Kuwait", block: "5", street: "Salem Al-Mubarak St", buildingNumber: "12" },
        area: "Salmiya",
      })
    );
    expect(body.platformData).not.toHaveProperty("location");
  });

  it("falls back to a lat/lng pin when the structured address is incomplete", async () => {
    const { createArmadaDelivery } = await import("./client");

    await createArmadaDelivery({
      orderId: "order-1",
      customerName: "Ahmad Al-Sayed",
      customerPhone: "+96555011111",
      paymentType: "paid",
      block: "5",
      street: null, // incomplete — structured address shouldn't fire
      buildingNumber: "12",
      latitude: 29.3,
      longitude: 48.0,
    });

    const body = lastRequestBody();
    expect(body.platformData).toEqual(expect.objectContaining({ location: { latitude: 29.3, longitude: 48.0 } }));
    expect(body.platformData).not.toHaveProperty("shipping");
  });

  it("falls back to the free-text area when neither structured address nor a pin is available", async () => {
    const { createArmadaDelivery } = await import("./client");

    await createArmadaDelivery({
      orderId: "order-1",
      customerName: "Ahmad Al-Sayed",
      customerPhone: "+96555011111",
      paymentType: "paid",
      area: "Block 5, Street 10, House 12, Salmiya",
    });

    const body = lastRequestBody();
    expect(body.platformData).toEqual(
      expect.objectContaining({ area: "Block 5, Street 10, House 12, Salmiya" })
    );
    expect(body.platformData).not.toHaveProperty("shipping");
    expect(body.platformData).not.toHaveProperty("location");
  });
  const baseOrder = { orderId: "order-1", customerName: "A", customerPhone: "+96555011111", paymentType: "paid" as const, area: "x" };

  it("sends ARMADA_BRANCH_ID as branchId and skips the branch lookup", async () => {
    await resetBranchCache();
    process.env.ARMADA_BRANCH_ID = "br_env";
    const { createArmadaDelivery } = await import("./client");
    await createArmadaDelivery(baseOrder);
    expect(lastRequestBody().branchId).toBe("br_env");
    expect(fetchMock.mock.calls.some(([url]) => (url as string).endsWith("/branches"))).toBe(false);
  });

  it("looks the branch up by name when no id is configured", async () => {
    await resetBranchCache();
    branchesResponse = {
      ok: true,
      status: 200,
      json: async () => ({ data: [{ id: "br_a", name: "Other" }, { id: "br_dajeej", name: "PRIME PRINTING CO - Dajeej" }] }),
    };
    const { createArmadaDelivery } = await import("./client");
    await createArmadaDelivery(baseOrder);
    expect(lastRequestBody().branchId).toBe("br_dajeej");
  });

  it("uses the only branch when the account has exactly one", async () => {
    await resetBranchCache();
    branchesResponse = { ok: true, status: 200, json: async () => [{ _id: "br_only", name: "Whatever" }] };
    const { createArmadaDelivery } = await import("./client");
    await createArmadaDelivery(baseOrder);
    expect(lastRequestBody().branchId).toBe("br_only");
  });

  it("still sends the delivery without a branchId when the lookup fails", async () => {
    await resetBranchCache();
    branchesResponse = { ok: false, status: 403, json: async () => ({ message: "no" }) };
    const { createArmadaDelivery } = await import("./client");
    await createArmadaDelivery(baseOrder);
    expect(lastRequestBody()).not.toHaveProperty("branchId");
  });
});
