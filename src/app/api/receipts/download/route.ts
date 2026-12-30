import { NextRequest, NextResponse } from "next/server";
import { getReceiptByPrn } from "@/lib/receipts/store";
import {
  isReceiptEligible,
  isValidReceiptPrn,
  normalizeReceiptPrn,
} from "@/lib/receipts/validation";
import { generateReceiptPdf } from "@/lib/receipts/pdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const prn = normalizeReceiptPrn(searchParams.get("prn"));

    if (!isValidReceiptPrn(prn)) {
      return NextResponse.json(
        { error: "Invalid PRN. Please enter a valid 12-digit PRN." },
        { status: 400 }
      );
    }

    const record = await getReceiptByPrn(prn);

    if (!record || !isReceiptEligible(record)) {
      return NextResponse.json(
        { error: "No verified receipt is available for this PRN." },
        { status: 404 }
      );
    }

    const pdfBytes = await generateReceiptPdf(record);
    const filename = `SESA-Receipt-${record.prn}.pdf`;

    return new NextResponse(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store, no-cache, must-revalidate",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("Receipt PDF generation failed:", error);
    return NextResponse.json(
      { error: "Unable to generate receipt PDF. Please try again later." },
      { status: 500 }
    );
  }
}
