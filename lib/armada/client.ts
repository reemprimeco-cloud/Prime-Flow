import "server-only";
import crypto from "node:crypto";

/**
 * Armada Delivery API client.
 *
 * Env vars (see docs/ARMADA_DELIVERY.md and .env.local.example):
 *   ARMADA_API_KEY     — from Armada dashboard > Automated Ordering > your key > "Show secret"
 *   ARMADA_WEBHOOK_KEY — a random 12-32 char string YOU generate (NOT from Armada). Sent as
 *                         `order-webhook-key` on delivery creation, and echoed back by Armada
 *                         in the Authorization header of every webhook call — see
 *                         verifyArmadaWebhookKey and app/api/webhooks/armada/route.ts.
 *   ARMADA_ENV         — "production" | "staging", defaults to "production"
 *
 * Deliberately NOT stub-safe like the Twilio provider: a delivery that
 * silently no-ops would strand a real customer's order with nobody told to
 * deliver it. dispatchArmadaDelivery in lib/actions/status-transition.ts
 * catches failures from here and falls back to notifying internal delivery
 * staff instead, rather than pretending the dispatch worked.
 */

const BASE_URL: Record<"production" | "staging", string> = {
  production: "https://api.armadadelivery.com/v0",
  staging: "https://staging.api.armadadelivery.com/v0",
};

function baseUrl(): string {
  return BASE_URL[process.env.ARMADA_ENV === "staging" ? "staging" : "production"];
}

export function isArmadaConfigured(): boolean {
  return !!process.env.ARMADA_API_KEY && !!process.env.ARMADA_WEBHOOK_KEY;
}

export class ArmadaApiError extends Error {
  status?: number;
  body?: unknown;
}

async function armadaFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const apiKey = process.env.ARMADA_API_KEY;
  if (!apiKey) throw new Error("ARMADA_API_KEY is not set — Armada delivery isn't configured.");

  const res = await fetch(`${baseUrl()}${path}`, {
    ...options,
    headers: {
      Authorization: `Key ${apiKey}`,
      "Content-Type": "application/json",
      ...options.headers,
    },
  });

  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new ArmadaApiError((body as { message?: string } | null)?.message || `Armada API error (${res.status})`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body as T;
}

/**
 * Normalizes a Prime Flow customer_mobile value to E.164 for Armada, which
 * requires it. Prime Flow only sanitizes invisible formatting characters on
 * input (see lib/utils/phone.ts) — it doesn't enforce a leading "+". Since
 * the business operates in Kuwait, a number with no country code is assumed
 * local and given +965; anything already starting with "+" is passed
 * through as-is (trusting whatever country code the customer's number
 * actually carries).
 */
export function toE164KuwaitPhone(rawPhone: string): string {
  const digitsAndPlus = rawPhone.replace(/[^\d+]/g, "");
  if (digitsAndPlus.startsWith("+")) return digitsAndPlus;
  return `+965${digitsAndPlus.replace(/^0+/, "")}`;
}

/**
 * Armada rejects a delivery from a regular (merchant-level) API key unless it
 * names the branch the courier picks up from ("Regular API Key must have an
 * associated branch." -- the error all four production attempts hit).
 *
 * Resolution order: `ARMADA_BRANCH_ID` if set, otherwise the branch list
 * (`GET /branches`, covered by the key's `branch:read` permission): the single
 * branch if there is only one, else the one whose name contains
 * `ARMADA_BRANCH_NAME` (default "dajeej"). A successful lookup is cached for
 * the life of the server instance. Returns undefined when nothing resolves, so
 * the create call still goes out and Armada's own error is what gets logged.
 *
 * The list response shape and the `branchId` body field are not confirmed
 * against Armada's REST docs (unreachable from the dev environment) -- the
 * parser accepts an array or `{branches|data|results: []}` with `id`/`_id`/
 * `branchId`. One live test dispatch confirms it.
 */
let cachedBranchId: string | undefined;
/** Why the last branch lookup came up empty -- appended to a failed dispatch's error so the audit log says what was (not) sent. */
let lastBranchNote = "";

export function resetArmadaBranchCache(): void {
  cachedBranchId = undefined;
}

interface ArmadaBranchRecord {
  id?: string;
  _id?: string;
  branchId?: string;
  code?: string;
  branchCode?: string;
  name?: string;
}

function extractBranches(body: unknown): ArmadaBranchRecord[] {
  if (Array.isArray(body)) return body as ArmadaBranchRecord[];
  if (body && typeof body === "object") {
    for (const key of ["branches", "data", "results"]) {
      const value = (body as Record<string, unknown>)[key];
      if (Array.isArray(value)) return value as ArmadaBranchRecord[];
    }
  }
  return [];
}

export async function resolveArmadaBranchId(): Promise<string | undefined> {
  const fromEnv = process.env.ARMADA_BRANCH_ID?.trim();
  if (fromEnv) return fromEnv;
  if (cachedBranchId) return cachedBranchId;

  try {
    const body = await armadaFetch<unknown>("/branches", { method: "GET" });
    const branches = extractBranches(body);
    const wanted = (process.env.ARMADA_BRANCH_NAME ?? "dajeej").toLowerCase();
    const match =
      branches.length === 1 ? branches[0] : branches.find((b) => (b.name ?? "").toLowerCase().includes(wanted));
    const id = match?.id ?? match?._id ?? match?.branchId ?? match?.code ?? match?.branchCode;
    if (id) {
      cachedBranchId = String(id);
      lastBranchNote = "";
    } else {
      const keys = branches[0] ? Object.keys(branches[0]).join(",") : "none";
      lastBranchNote = `branch lookup returned ${branches.length} branch(es), no usable id (fields: ${keys})`;
    }
    return cachedBranchId;
  } catch (error) {
    const status = error instanceof ArmadaApiError ? error.status : undefined;
    lastBranchNote = `branch lookup failed${status ? ` (${status})` : ""}: ${error instanceof Error ? error.message : String(error)}`;
    return undefined;
  }
}

export interface CreateArmadaDeliveryInput {
  orderId: string;
  customerName: string;
  /** Raw Prime Flow customer_mobile — normalized to E.164 internally. */
  customerPhone: string;
  /** Required only when paymentType is "cash" — the amount the driver collects on delivery. */
  amount?: number | null;
  paymentType: "paid" | "cash";
  latitude?: number | null;
  longitude?: number | null;
  /** Best-effort single-field address fallback when no lat/lng pin and no structured address is available — see parseLatLngFromMapsLink. */
  area?: string | null;
  /**
   * Structured Kuwait address — block/street/buildingNumber — sent together
   * (all three or none). This is what Armada actually computes the
   * km-based delivery fee from, per a direct message from an Armada
   * integration engineer, quoted in docs/ARMADA_DELIVERY.md. That message
   * described WooCommerce order-meta keys (`_shipping_block` etc.) for
   * Armada's WooCommerce plugin, a different integration surface than this
   * direct REST client — the field names below are adapted to this API's
   * existing camelCase convention and a nested `shipping` object (matching
   * the `shipping.country` the engineer also specified), but haven't been
   * independently confirmed against Armada's REST API docs. Recommend one
   * live test dispatch to confirm before relying on this for real pricing.
   */
  block?: string | null;
  street?: string | null;
  buildingNumber?: string | null;
  instructions?: string | null;
}

export interface ArmadaDeliveryResult {
  /** Armada's delivery id — store on the order (armada_delivery_code) to match webhook callbacks back to it. */
  code: string;
  status: string;
  trackingLink: string | null;
  deliveryFee: number | null;
}

interface ArmadaCreateDeliveryResponse {
  code: string;
  status?: string;
  trackingLink?: string | null;
  deliveryFee?: number | null;
}

/** Creates a delivery for a Prime Flow order ready for dispatch. Throws ArmadaApiError on failure — callers decide the fallback. */
export async function createArmadaDelivery(order: CreateArmadaDeliveryInput): Promise<ArmadaDeliveryResult> {
  const webhookKey = process.env.ARMADA_WEBHOOK_KEY;
  if (!webhookKey) throw new Error("ARMADA_WEBHOOK_KEY is not set — Armada delivery isn't configured.");

  const platformData: Record<string, unknown> = {
    orderId: order.orderId,
    name: order.customerName,
    phone: toE164KuwaitPhone(order.customerPhone),
    paymentType: order.paymentType,
  };
  if (order.paymentType === "cash" && order.amount != null) platformData.amount = String(order.amount);
  if (order.instructions) platformData.instructions = order.instructions;

  if (order.block && order.street && order.buildingNumber) {
    platformData.shipping = {
      country: "Kuwait",
      block: order.block,
      street: order.street,
      buildingNumber: order.buildingNumber,
    };
    if (order.area) platformData.area = order.area;
  } else if (order.latitude != null && order.longitude != null) {
    platformData.location = { latitude: order.latitude, longitude: order.longitude };
  } else if (order.area) {
    platformData.area = order.area;
  }

  const branchId = await resolveArmadaBranchId();

  let result: ArmadaCreateDeliveryResponse;
  try {
    result = await armadaFetch<ArmadaCreateDeliveryResponse>("/deliveries", {
      method: "POST",
      headers: { "order-webhook-key": webhookKey },
      body: JSON.stringify({ platformName: "primeflow", ...(branchId ? { branchId } : {}), platformData }),
    });
  } catch (error) {
    if (error instanceof ArmadaApiError) {
      error.message = `${error.message} [branchId ${branchId ? `sent (${branchId})` : `not sent${lastBranchNote ? `: ${lastBranchNote}` : ""}`}]`;
    }
    throw error;
  }

  return {
    code: result.code,
    status: result.status ?? "pending",
    trackingLink: result.trackingLink ?? null,
    deliveryFee: result.deliveryFee ?? null,
  };
}

export async function getArmadaDelivery(code: string): Promise<unknown> {
  return armadaFetch(`/deliveries/${encodeURIComponent(code)}`, { method: "GET" });
}

/** Cancels an in-flight Armada delivery. Throws ArmadaApiError on any non-200 response. */
export async function cancelArmadaDelivery(code: string): Promise<void> {
  const apiKey = process.env.ARMADA_API_KEY;
  if (!apiKey) throw new Error("ARMADA_API_KEY is not set — Armada delivery isn't configured.");

  const res = await fetch(`${baseUrl()}/deliveries/${encodeURIComponent(code)}/cancel`, {
    method: "POST",
    headers: { Authorization: `Key ${apiKey}` },
  });
  if (res.status === 200) return;

  const body = await res.json().catch(() => null);
  const err = new ArmadaApiError((body as { message?: string } | null)?.message || `Armada cancel failed (${res.status})`);
  err.status = res.status;
  err.body = body;
  throw err;
}

/**
 * Best-effort lat/lng extraction from a pasted Google Maps link (Prime
 * Flow's `delivery_map_link` field — see 0016_order_delivery_map_link.sql).
 * Handles the two common pin-share formats (`@lat,lng,zoom` and
 * `?q=lat,lng`); returns null for a plain address-search link or a
 * shortened maps.app.goo.gl link, which can't be parsed without following
 * a redirect. Callers fall back to the free-text address in that case.
 */
export function parseLatLngFromMapsLink(mapLink: string | null | undefined): { latitude: number; longitude: number } | null {
  if (!mapLink) return null;
  const atMatch = mapLink.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  if (atMatch) return { latitude: Number(atMatch[1]), longitude: Number(atMatch[2]) };
  const qMatch = mapLink.match(/[?&]q=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  if (qMatch) return { latitude: Number(qMatch[1]), longitude: Number(qMatch[2]) };
  return null;
}

/**
 * Verifies the `Authorization` header Armada echoes back on every webhook
 * call against ARMADA_WEBHOOK_KEY (the random secret we sent them at
 * delivery-creation time — see createArmadaDelivery). Timing-safe compare,
 * same approach as the WooCommerce webhook's HMAC check
 * (app/api/webhooks/woocommerce/route.ts). Fails closed: no configured key
 * or no header both return false.
 */
export function verifyArmadaWebhookKey(headerValue: string | null): boolean {
  const expected = process.env.ARMADA_WEBHOOK_KEY;
  if (!expected || !headerValue) return false;
  const expectedBuf = Buffer.from(expected);
  const actualBuf = Buffer.from(headerValue);
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

/**
 * Auth for the driver-location and wallet webhooks. Armada only echoes the
 * `order-webhook-key` header on delivery callbacks, so for these two the key
 * can also arrive as `?key=` on the URL registered in the Armada dashboard.
 * Either one is accepted; same timing-safe compare, fails closed.
 */
export function verifyArmadaRequest(request: Request): boolean {
  const queryKey = new URL(request.url).searchParams.get("key");
  return verifyArmadaWebhookKey(request.headers.get("authorization")) || verifyArmadaWebhookKey(queryKey);
}
