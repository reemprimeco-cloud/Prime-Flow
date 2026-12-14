/**
 * Folds Arabic-Indic (٠-٩) and Persian (۰-۹) digits to ASCII 0-9, and the
 * Arabic decimal/thousands separators (٫ ٬) to "." / ",". Customers on an
 * Arabic keyboard type numbers this way; everything downstream (phone links,
 * Armada, QuickBooks, number parsing) wants plain digits, so the public form
 * converts instead of rejecting.
 */
export function toLatinDigits(value: string): string {
  return value
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, ".")
    .replace(/٬/g, ",");
}
