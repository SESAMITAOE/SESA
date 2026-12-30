import type { PaymentReceiptRecord } from "./types";

const TWELVE_DIGIT_PRN_RE = /^\d{12}$/;

/**
 * Normalizes a PRN by trimming whitespace (without fixing invalid values).
 */
export function normalizeReceiptPrn(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

/**
 * Strict PRN validation: exactly 12 numeric digits.
 */
export function isValidReceiptPrn(prn: string): boolean {
  return TWELVE_DIGIT_PRN_RE.test(prn.trim());
}

/**
 * Determines whether a stored payment receipt record is eligible for download.
 * - Must have a valid 12-digit PRN
 * - Must have a non-empty transaction ID that is not a UPI ID (no "@")
 * - Must have payment_status === "SUCCESSFUL" (case-insensitive)
 * - In production: strictly requires verified === true
 * - In local testing (non-production): allows verified === true OR verified === null
 *   (when the "Verified" column is absent in the source spreadsheet).
 */
export function isReceiptEligible(
  record: PaymentReceiptRecord | null | undefined,
  isProduction: boolean = process.env.NODE_ENV === "production"
): boolean {
  if (!record) return false;
  if (!isValidReceiptPrn(record.prn)) return false;

  const txnId = (record.transaction_id || "").trim();
  if (!txnId || txnId.includes("@")) return false;

  if (String(record.payment_status || "").toUpperCase() !== "SUCCESSFUL") {
    return false;
  }

  if (isProduction) {
    return record.verified === true;
  }

  // Local testing: allow verified=true or missing Verified column (verified=null).
  // Still deny explicit verified=false.
  return record.verified === true || record.verified === null;
}

/**
 * Formats a Date or ISO timestamp into `DD/MM/YYYY, HH:MM` in IST (Asia/Kolkata, 24-hour).
 */
export function formatDateTimeIST(
  dateInput: Date | string | null | undefined,
  rawFallback?: string | null
): string {
  let date: Date | null = null;

  if (dateInput instanceof Date && !Number.isNaN(dateInput.getTime())) {
    date = dateInput;
  } else if (typeof dateInput === "string" && dateInput.trim()) {
    const parsed = new Date(dateInput);
    if (!Number.isNaN(parsed.getTime())) {
      date = parsed;
    }
  }

  if (!date) {
    return rawFallback?.trim() || "N/A";
  }

  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || "00";
  const hour = get("hour") === "24" ? "00" : get("hour");

  return `${get("day")}/${get("month")}/${get("year")}, ${hour}:${get("minute")}`;
}

/**
 * Formats a numeric amount with exactly 2 decimal places prefixed by ₹.
 */
export function formatRupeeAmount(amount: number): string {
  const num = Number.isFinite(amount) ? amount : 1000;
  return `₹${num.toFixed(2)}`;
}
