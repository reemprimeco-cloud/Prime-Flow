import { describe, expect, it } from "vitest";

import { extractDriverLocation, extractWalletAlert } from "./payload";

describe("extractDriverLocation", () => {
  it("reads a nested location with latitude/longitude", () => {
    expect(extractDriverLocation({ code: "d1", location: { latitude: 29.3, longitude: 48.0 } })).toEqual({
      deliveryCode: "d1",
      latitude: 29.3,
      longitude: 48.0,
    });
  });

  it("reads driver.location with lat/lng strings and a deliveryCode", () => {
    expect(
      extractDriverLocation({ deliveryCode: "d2", driver: { name: "N", location: { lat: "29.1", lng: "47.9" } } })
    ).toEqual({ deliveryCode: "d2", latitude: 29.1, longitude: 47.9 });
  });

  it("reads flat coordinates", () => {
    expect(extractDriverLocation({ code: "d3", latitude: 1, longitude: 2 })).toEqual({
      deliveryCode: "d3",
      latitude: 1,
      longitude: 2,
    });
  });

  it("returns null without usable coordinates", () => {
    expect(extractDriverLocation({ code: "d4" })).toBeNull();
    expect(extractDriverLocation({ latitude: 200, longitude: 10 })).toBeNull();
    expect(extractDriverLocation("nope")).toBeNull();
  });

  it("allows a missing delivery code (test pings)", () => {
    expect(extractDriverLocation({ location: { latitude: 29, longitude: 48 } })?.deliveryCode).toBeNull();
  });
});

describe("extractWalletAlert", () => {
  it("reads balance and currency from flat or nested payloads", () => {
    expect(extractWalletAlert({ balance: 2.5, currency: "KWD" })).toEqual({ balance: 2.5, currency: "KWD", warningLevel: null });
    expect(extractWalletAlert({ wallet: { balance: "1.250" } })).toEqual({ balance: 1.25, currency: null, warningLevel: null });
  });

  it("reads Armada's real wallet payload", () => {
    expect(extractWalletAlert({ balance: 2, currency: "KWD", warning_balance_level: 10 })).toEqual({
      balance: 2,
      currency: "KWD",
      warningLevel: 10,
    });
  });

  it("returns nulls for an unknown shape", () => {
    expect(extractWalletAlert({ hello: "world" })).toEqual({ balance: null, currency: null, warningLevel: null });
    expect(extractWalletAlert(null)).toEqual({ balance: null, currency: null, warningLevel: null });
  });
});
