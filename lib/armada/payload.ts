/**
 * Tolerant readers for Armada's driver-location and wallet webhooks.
 *
 * Armada's docs for these two payloads weren't reachable when this was
 * written, so each reader accepts the plausible spellings (flat or nested,
 * `latitude`/`lat`, ...) and returns null when it finds nothing, rather than
 * guessing. Unmatched payloads are kept in `armada_webhook_events` so the
 * real shape can be checked after "Send driver test" / "Send wallet test".
 */

type Dict = Record<string, unknown>;

function asDict(value: unknown): Dict | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Dict) : null;
}

function num(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function str(value: unknown): string | null {
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  if (typeof value === "number") return String(value);
  return null;
}

function firstOf(sources: Array<Dict | null>, keys: string[]): unknown {
  for (const source of sources) {
    if (!source) continue;
    for (const key of keys) {
      if (source[key] !== undefined && source[key] !== null) return source[key];
    }
  }
  return undefined;
}

export interface DriverLocationUpdate {
  deliveryCode: string | null;
  latitude: number;
  longitude: number;
}

/** Delivery code + coordinates from a driver-location callback, or null if no usable coordinates. */
export function extractDriverLocation(payload: unknown): DriverLocationUpdate | null {
  const root = asDict(payload);
  if (!root) return null;
  const driver = asDict(root.driver);
  const sources = [root, driver, asDict(root.data), asDict(root.delivery)];

  const locationSources = [
    ...sources.map((s) => asDict(s?.location)),
    ...sources.map((s) => asDict(s?.driverLocation)),
    ...sources.map((s) => asDict(s?.coordinates)),
    ...sources,
  ];
  const latitude = num(firstOf(locationSources, ["latitude", "lat"]));
  const longitude = num(firstOf(locationSources, ["longitude", "lng", "lon", "long"]));
  if (latitude == null || longitude == null) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;

  const deliveryCode = str(firstOf(sources, ["code", "deliveryCode", "delivery_code", "orderCode", "deliveryId"]));
  return { deliveryCode, latitude, longitude };
}

export interface WalletAlert {
  balance: number | null;
  currency: string | null;
  /** The threshold configured in the Armada dashboard (`warning_balance_level`). */
  warningLevel: number | null;
}

/** Balance (and currency, if present) from a wallet-low-balance callback; both null when the shape is unknown. */
export function extractWalletAlert(payload: unknown): WalletAlert {
  const root = asDict(payload);
  const wallet = asDict(root?.wallet);
  const sources = [root, wallet, asDict(root?.data)];
  return {
    balance: num(firstOf(sources, ["balance", "walletBalance", "currentBalance", "amount"])),
    currency: str(firstOf(sources, ["currency", "currencyCode"])),
    warningLevel: num(firstOf(sources, ["warning_balance_level", "warningBalanceLevel", "threshold"])),
  };
}
