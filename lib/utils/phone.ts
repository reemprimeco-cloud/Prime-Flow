import { toLatinDigits } from "@/lib/utils/digits";

/**
 * Strips invisible Unicode formatting characters (bidi embeddings/overrides/
 * isolates, zero-width marks — Unicode category Cf) from a phone number,
 * then trims. These sneak in when a number is copied from WhatsApp or an
 * iOS/Android contact card, which wrap digits in directional marks for
 * RTL-aware rendering — invisible on screen, but they break `tel:`/`wa.me`
 * links and any strict phone-format check downstream. The visible digits
 * are untouched either way.
 */
export function sanitizePhoneInput(value: string): string {
  return toLatinDigits(value.replace(/\p{Cf}/gu, "")).trim();
}

/**
 * The identity of a phone number, independent of how it was typed: digits
 * only (Arabic-Indic digits folded to ASCII), with Kuwait's country code
 * dropped — so "+965 5000 1111", "+96550001111", "0096550001111" and
 * "50001111" all give "50001111". Stored numbers mix all of these formats,
 * so two orders belong to the same customer when their keys match, not
 * their raw strings. Non-Kuwaiti numbers keep their full digits.
 */
export function phoneKey(value: string): string {
  let digits = toLatinDigits(value).replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith("965"))
    digits = digits.slice(3);
  return digits;
}

/**
 * What groups orders into one customer: the phoneKey for a real number, or
 * the raw string for a placeholder too short to be one ("N/A").
 */
export function customerKey(mobile: string): string {
  const key = phoneKey(mobile);
  return key.length >= 8 ? key : mobile;
}

/**
 * Turns whatever a customer typed into one storable number, or null when it
 * can't be a phone number at all. Digits are always converted to ASCII
 * (Arabic-Indic, Persian) — customers from the Gulf, Europe, China and India
 * all use this form, so nothing is rejected for where it's from.
 *
 * - Kuwait (8 digits, with or without +965 / 00965 / a leading 0) → "+965XXXXXXXX".
 * - Another country typed with "+" or "00" → "+<country code and number>".
 * - 11–15 bare digits are taken to already include a country code → "+<digits>".
 * - Anything else (a national-format number with no country code) is kept as
 *   its digits only — the shop sees what was typed and can ask. Never guessed
 *   into the wrong country.
 * - Fewer than 6 or more than 15 digits can't be a phone number → null.
 */
export function normalizeMobile(value: string): string | null {
  const cleaned = sanitizePhoneInput(value);
  const international = /^\+/.test(cleaned) || /^00/.test(cleaned.replace(/[^\d+]/g, ""));
  let digits = cleaned.replace(/\D/g, "");
  if (!international && /^0\d{8}$/.test(digits)) digits = digits.slice(1);
  if (international && digits.startsWith("00")) digits = digits.slice(2);
  if (digits.length < 6 || digits.length > 15) return null;

  if (!international && /^\d{8}$/.test(digits)) return `+965${digits}`;
  if (/^965\d{8}$/.test(digits)) return `+${digits}`;
  if (international || digits.length >= 11) return `+${digits}`;
  return digits;
}
