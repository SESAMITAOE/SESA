import { NextRequest, NextResponse } from "next/server";
import { getReceiptByPrn } from "@/lib/receipts/store";
import {
  isReceiptEligible,
  isValidReceiptPrn,
  normalizeReceiptPrn,
} from "@/lib/receipts/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const prn = normalizeReceiptPrn(searchParams.get("prn"));

    if (!isValidReceiptPrn(prn)) {
      return NextResponse.json(
        { eligible: false },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    const record = await getReceiptByPrn(prn);
    const eligible = isReceiptEligible(record);

    return NextResponse.json(
      { eligible },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("Receipt status check failed:", error);
    return NextResponse.json(
      { eligible: false },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
