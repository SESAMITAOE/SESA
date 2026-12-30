import "server-only";
import fs from "fs";
import path from "path";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import type { PaymentReceiptRecord } from "./types";
import { normalizeReceiptPrn } from "./validation";

const LOCAL_RECEIPTS_FILE = path.join(process.cwd(), ".data", "payment_receipts.json");

interface LocalReceiptsFile {
  updated_at?: string;
  receipts: PaymentReceiptRecord[];
}

function readLocalReceiptByPrn(prn: string): PaymentReceiptRecord | null {
  try {
    if (!fs.existsSync(LOCAL_RECEIPTS_FILE)) return null;
    const raw = fs.readFileSync(LOCAL_RECEIPTS_FILE, "utf-8");
    const parsed = JSON.parse(raw) as LocalReceiptsFile | PaymentReceiptRecord[];
    const list = Array.isArray(parsed) ? parsed : parsed.receipts ?? [];
    const match = list.find((r) => normalizeReceiptPrn(r.prn) === prn);
    return match ?? null;
  } catch (err) {
    console.error("Failed reading local payment receipts store:", err);
    return null;
  }
}

/**
 * Fetches a SINGLE payment receipt record by exact 12-digit PRN (server-side only).
 * - In production, ALWAYS queries Supabase (never falls back to local JSON).
 * - In local dev/testing, uses `.data/payment_receipts.json` when RECEIPTS_STORE=local,
 *   or if Supabase is unreachable/missing the table.
 */
export async function getReceiptByPrn(prn: string): Promise<PaymentReceiptRecord | null> {
  const norm = normalizeReceiptPrn(prn);
  if (!norm) return null;

  const isProd = process.env.NODE_ENV === "production";
  const forceLocal = !isProd && process.env.RECEIPTS_STORE === "local";

  if (forceLocal) {
    return readLocalReceiptByPrn(norm);
  }

  try {
    const { data, error } = await supabaseAdmin
      .from("payment_receipts")
      .select("*")
      .eq("prn", norm)
      .maybeSingle();

    if (error) {
      if (!isProd) {
        const localHit = readLocalReceiptByPrn(norm);
        if (localHit || fs.existsSync(LOCAL_RECEIPTS_FILE)) {
          console.warn(
            `[receipts] Supabase lookup failed (${error.message}); using local .data/payment_receipts.json for dev testing.`
          );
          return localHit;
        }
      }
      throw new Error(`Supabase receipt lookup failed: ${error.message}`);
    }

    return (data as PaymentReceiptRecord | null) ?? null;
  } catch (err) {
    if (!isProd && fs.existsSync(LOCAL_RECEIPTS_FILE)) {
      console.warn(
        `[receipts] Supabase unreachable; using local .data/payment_receipts.json for dev testing.`
      );
      return readLocalReceiptByPrn(norm);
    }
    throw err;
  }
}
