import "server-only";
import fs from "fs";
import path from "path";
import { PDFDocument, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import type { PaymentReceiptRecord } from "./types";
import { formatDateTimeIST, formatRupeeAmount } from "./validation";

const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const MARGIN_X = 40;
const CONTENT_WIDTH = A4_WIDTH - MARGIN_X * 2; // 515.28

const COLORS = {
  navy: rgb(19 / 255, 41 / 255, 75 / 255),
  darkText: rgb(31 / 255, 41 / 255, 55 / 255),
  slate: rgb(91 / 255, 103 / 255, 120 / 255),
  sectionBg: rgb(232 / 255, 238 / 255, 245 / 255),
  subtleBg: rgb(243 / 255, 246 / 255, 250 / 255),
  border: rgb(203 / 255, 213 / 255, 225 / 255),
  success: rgb(21 / 255, 128 / 255, 61 / 255),
  white: rgb(1, 1, 1),
};

const FONT_REGULAR_PATH = path.join(process.cwd(), "src", "assets", "fonts", "NotoSans-Regular.ttf");
const FONT_BOLD_PATH = path.join(process.cwd(), "src", "assets", "fonts", "NotoSans-Bold.ttf");

const SESA_LOGO_CANDIDATES = [
  path.join(process.cwd(), "src", "assets", "logos", "sesa-logo.png"),
  path.join(process.cwd(), "public", "sesa-logo.png"),
  path.join(process.cwd(), "public", "sesa_logo_white.png"),
];

const COLLEGE_LOGO_CANDIDATES = [
  path.join(process.cwd(), "src", "assets", "logos", "college-logo.png"),
  path.join(process.cwd(), "src", "assets", "logos", "college-logo.jpg"),
  path.join(process.cwd(), "src", "assets", "logos", "mitaoe-logo.png"),
  path.join(process.cwd(), "public", "college-logo.png"),
  path.join(process.cwd(), "public", "college-logo.jpg"),
  path.join(process.cwd(), "public", "mitaoe-logo.png"),
  path.join(process.cwd(), "public", "mitaoe-logo.jpg"),
];

let cachedRegularFont: Uint8Array | null = null;
let cachedBoldFont: Uint8Array | null = null;

function getFontBytes(): { regular: Uint8Array; bold: Uint8Array } {
  if (!cachedRegularFont) {
    cachedRegularFont = fs.readFileSync(FONT_REGULAR_PATH);
  }
  if (!cachedBoldFont) {
    cachedBoldFont = fs.readFileSync(FONT_BOLD_PATH);
  }
  return { regular: cachedRegularFont, bold: cachedBoldFont };
}

async function tryEmbedLogo(
  pdfDoc: PDFDocument,
  candidates: string[]
): Promise<PDFImage | null> {
  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const bytes = fs.readFileSync(filePath);
      const ext = path.extname(filePath).toLowerCase();
      if (ext === ".jpg" || ext === ".jpeg") {
        return await pdfDoc.embedJpg(bytes);
      }
      if (ext === ".png") {
        return await pdfDoc.embedPng(bytes);
      }
    } catch (err) {
      console.warn(`[receipt-pdf] Could not embed logo "${filePath}":`, err);
    }
  }
  return null;
}

/**
 * Word-wraps text to fit maxWidth, breaking overly long unbroken tokens
 * (such as long UPI/UTR transaction references) cleanly by character.
 */
function wrapText(text: string, font: PDFFont, fontSize: number, maxWidth: number): string[] {
  const clean = String(text ?? "").trim();
  if (!clean) return [""];

  const paragraphs = clean.split(/\r?\n/);
  const lines: string[] = [];

  const pushWrappedToken = (token: string): string => {
    let chunk = "";
    for (const ch of token) {
      const candidate = chunk + ch;
      if (chunk && font.widthOfTextAtSize(candidate, fontSize) > maxWidth) {
        lines.push(chunk);
        chunk = ch;
      } else {
        chunk = candidate;
      }
    }
    return chunk;
  };

  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }

    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        current = candidate;
      } else {
        if (current) {
          lines.push(current);
          current = "";
        }
        if (font.widthOfTextAtSize(word, fontSize) <= maxWidth) {
          current = word;
        } else {
          current = pushWrappedToken(word);
        }
      }
    }
    if (current) lines.push(current);
  }

  return lines.length > 0 ? lines : [""];
}

function drawCenteredText(
  page: PDFPage,
  text: string,
  y: number,
  centerX: number,
  font: PDFFont,
  size: number,
  color = COLORS.darkText
) {
  const width = font.widthOfTextAtSize(text, size);
  page.drawText(text, {
    x: centerX - width / 2,
    y,
    size,
    font,
    color,
  });
}

function drawLogoBox(
  page: PDFPage,
  x: number,
  yBottom: number,
  boxWidth: number,
  boxHeight: number,
  image: PDFImage | null,
  fallbackLines: string[],
  fontBold: PDFFont,
  align: "left" | "center" | "right" = "center"
) {
  if (image) {
    const scaled = image.scaleToFit(boxWidth - 4, boxHeight - 6);
    const imgX =
      align === "left"
        ? x
        : align === "right"
          ? x + boxWidth - scaled.width
          : x + (boxWidth - scaled.width) / 2;
    const imgY = yBottom + (boxHeight - scaled.height) / 2;
    page.drawImage(image, {
      x: imgX,
      y: imgY,
      width: scaled.width,
      height: scaled.height,
    });
    return;
  }

  // Bordered placeholder box matching the format template
  page.drawRectangle({
    x,
    y: yBottom,
    width: boxWidth,
    height: boxHeight,
    color: COLORS.subtleBg,
    borderColor: COLORS.border,
    borderWidth: 0.75,
  });

  const size = 8.5;
  const lineHeight = 11;
  const totalHeight = fallbackLines.length * lineHeight;
  let textY = yBottom + (boxHeight + totalHeight) / 2 - size;
  for (const line of fallbackLines) {
    drawCenteredText(page, line, textY, x + boxWidth / 2, fontBold, size, COLORS.slate);
    textY -= lineHeight;
  }
}

interface TableCellSpec {
  text: string;
  font: PDFFont;
  size: number;
  color: ReturnType<typeof rgb>;
}

/**
 * Generates an A4 single-page Association Fee Receipt PDF matching the approved SESA format.
 */
export async function generateReceiptPdf(
  record: PaymentReceiptRecord,
  generatedAt: Date = new Date()
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);

  const { regular, bold } = getFontBytes();
  const fontRegular = await pdfDoc.embedFont(regular, { subset: true });
  const fontBold = await pdfDoc.embedFont(bold, { subset: true });

  const sesaLogo = await tryEmbedLogo(pdfDoc, SESA_LOGO_CANDIDATES);
  const collegeLogo = await tryEmbedLogo(pdfDoc, COLLEGE_LOGO_CANDIDATES);

  pdfDoc.setTitle(`SESA Association Fee Receipt - ${record.prn}`);
  pdfDoc.setAuthor("Software Engineering Student Association (SESA), MITAOE");
  pdfDoc.setSubject(`Association Fee Receipt ${record.receipt_no}`);
  pdfDoc.setCreationDate(generatedAt);

  const page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  const centerX = A4_WIDTH / 2;

  // ------------------------------------------------------------------
  // 1. HEADER: Left SESA logo, centred org text, right College logo
  // ------------------------------------------------------------------
  let cursorY = A4_HEIGHT - 44;
  const logoHeight = 68;
  const logoBottomY = cursorY - logoHeight;

  drawLogoBox(
    page,
    MARGIN_X,
    logoBottomY,
    logoHeight,
    logoHeight,
    sesaLogo,
    ["SESA", "LOGO"],
    fontBold,
    "left"
  );

  // Give wide horizontal college logos (e.g., MIT | Academy of Engineering)
  // proper width so the wordmark remains crisp and legible.
  const collegeBoxWidth = collegeLogo ? 124 : logoHeight;
  drawLogoBox(
    page,
    A4_WIDTH - MARGIN_X - collegeBoxWidth,
    logoBottomY,
    collegeBoxWidth,
    logoHeight,
    collegeLogo,
    ["COLLEGE", "LOGO"],
    fontBold,
    "right"
  );

  // Centred institute & association lines between the logos
  drawCenteredText(page, "SESA", logoBottomY + 51, centerX, fontBold, 17, COLORS.navy);
  drawCenteredText(
    page,
    "Software Engineering Student Association",
    logoBottomY + 35,
    centerX,
    fontBold,
    10,
    COLORS.darkText
  );
  drawCenteredText(
    page,
    "MIT Academy of Engineering",
    logoBottomY + 21,
    centerX,
    fontRegular,
    9,
    COLORS.slate
  );
  drawCenteredText(
    page,
    "Alandi, Pune, Maharashtra",
    logoBottomY + 8,
    centerX,
    fontRegular,
    9,
    COLORS.slate
  );

  cursorY = logoBottomY - 18;

  // ------------------------------------------------------------------
  // 2. TITLE BANNER
  // ------------------------------------------------------------------
  const bannerHeight = 52;
  const bannerBottomY = cursorY - bannerHeight;

  page.drawRectangle({
    x: MARGIN_X,
    y: bannerBottomY,
    width: CONTENT_WIDTH,
    height: bannerHeight,
    color: COLORS.subtleBg,
    borderColor: COLORS.border,
    borderWidth: 0.75,
  });

  drawCenteredText(
    page,
    "ASSOCIATION FEE RECEIPT",
    bannerBottomY + 28,
    centerX,
    fontBold,
    14,
    COLORS.navy
  );

  // Mixed-weight subtitle: Receipt No.: SESA-2026-0001 | Academic Year: 2026-27
  const subParts = [
    { text: "Receipt No.: ", font: fontRegular, color: COLORS.slate },
    { text: record.receipt_no, font: fontBold, color: COLORS.darkText },
    { text: "  |  Academic Year: ", font: fontRegular, color: COLORS.slate },
    { text: record.academic_year || "2026-27", font: fontBold, color: COLORS.darkText },
  ];
  const subSize = 8.8;
  const subTotalWidth = subParts.reduce(
    (sum, part) => sum + part.font.widthOfTextAtSize(part.text, subSize),
    0
  );
  let subX = centerX - subTotalWidth / 2;
  for (const part of subParts) {
    page.drawText(part.text, {
      x: subX,
      y: bannerBottomY + 12,
      size: subSize,
      font: part.font,
      color: part.color,
    });
    subX += part.font.widthOfTextAtSize(part.text, subSize);
  }

  cursorY = bannerBottomY - 16;

  // Helper to draw a structured 4-column info table (2 label/value pairs per row)
  const colWidths = [94, 168.64, 92, 160.64];
  const drawInfoTable = (sectionTitle: string, rows: [TableCellSpec, TableCellSpec, TableCellSpec, TableCellSpec][]) => {
    const headerHeight = 25;
    const headerBottom = cursorY - headerHeight;

    page.drawRectangle({
      x: MARGIN_X,
      y: headerBottom,
      width: CONTENT_WIDTH,
      height: headerHeight,
      color: COLORS.sectionBg,
      borderColor: COLORS.border,
      borderWidth: 0.75,
    });

    page.drawText(sectionTitle, {
      x: MARGIN_X + 10,
      y: headerBottom + 8.5,
      size: 9,
      font: fontBold,
      color: COLORS.navy,
    });

    cursorY = headerBottom;

    const padX = 10;
    const padY = 8;
    const lineHeight = 12.5;

    for (const rowCells of rows) {
      const wrappedCols = rowCells.map((cell, idx) =>
        wrapText(cell.text, cell.font, cell.size, colWidths[idx] - padX * 2)
      );
      const maxLines = Math.max(...wrappedCols.map((lines) => lines.length));
      const rowHeight = Math.max(28, padY * 2 + maxLines * lineHeight);
      const rowBottom = cursorY - rowHeight;

      page.drawRectangle({
        x: MARGIN_X,
        y: rowBottom,
        width: CONTENT_WIDTH,
        height: rowHeight,
        color: COLORS.white,
        borderColor: COLORS.border,
        borderWidth: 0.75,
      });

      let colX = MARGIN_X;
      for (let i = 0; i < 4; i++) {
        const cell = rowCells[i];
        const lines = wrappedCols[i];
        const textBlockHeight = lines.length * lineHeight;
        // Vertically center text block within the row cell
        let lineY =
          rowBottom + (rowHeight + textBlockHeight) / 2 - cell.size - 1.2;

        for (const line of lines) {
          page.drawText(line, {
            x: colX + padX,
            y: lineY,
            size: cell.size,
            font: cell.font,
            color: cell.color,
          });
          lineY -= lineHeight;
        }
        colX += colWidths[i];
      }

      cursorY = rowBottom;
    }

    cursorY -= 16;
  };

  // ------------------------------------------------------------------
  // 3. STUDENT INFORMATION
  // ------------------------------------------------------------------
  const labelStyle = { font: fontRegular, size: 8.6, color: COLORS.slate };
  const valueStyle = { font: fontBold, size: 8.8, color: COLORS.darkText };

  drawInfoTable("STUDENT INFORMATION", [
    [
      { text: "Student Name", ...labelStyle },
      { text: record.full_name, ...valueStyle },
      { text: "PRN", ...labelStyle },
      { text: record.prn, ...valueStyle },
    ],
    [
      { text: "Department", ...labelStyle },
      { text: record.department || "Software Engineering", ...valueStyle },
      { text: "Academic Year", ...labelStyle },
      { text: record.academic_year || "2026-27", ...valueStyle },
    ],
  ]);

  // ------------------------------------------------------------------
  // 4. PAYMENT INFORMATION
  // ------------------------------------------------------------------
  const formattedAmount = formatRupeeAmount(Number(record.fee_amount ?? 1000));
  const paymentDateStr = formatDateTimeIST(
    record.payment_timestamp,
    record.payment_timestamp_raw
  );

  drawInfoTable("PAYMENT INFORMATION", [
    [
      { text: "Fee Type", ...labelStyle },
      { text: record.fee_type || "Association Fee", ...valueStyle },
      { text: "Payment Status", ...labelStyle },
      {
        text: String(record.payment_status || "SUCCESSFUL").toUpperCase(),
        font: fontBold,
        size: 8.8,
        color: COLORS.success,
      },
    ],
    [
      { text: "Amount Paid", ...labelStyle },
      { text: formattedAmount, ...valueStyle },
      { text: "Payment Method", ...labelStyle },
      { text: record.payment_method || "UPI / QR Code", ...valueStyle },
    ],
    [
      { text: "Transaction ID", ...labelStyle },
      { text: record.transaction_id, font: fontRegular, size: 8.3, color: COLORS.darkText },
      { text: "Date & Time", ...labelStyle },
      { text: paymentDateStr, ...valueStyle },
    ],
  ]);

  // ------------------------------------------------------------------
  // 5. AMOUNT RECEIVED HIGHLIGHT BAR
  // ------------------------------------------------------------------
  const totalHeight = 40;
  const totalBottom = cursorY - totalHeight;

  page.drawRectangle({
    x: MARGIN_X,
    y: totalBottom,
    width: CONTENT_WIDTH,
    height: totalHeight,
    color: COLORS.subtleBg,
    borderColor: COLORS.border,
    borderWidth: 0.75,
  });

  page.drawText("AMOUNT RECEIVED", {
    x: MARGIN_X + 12,
    y: totalBottom + 15.5,
    size: 9.2,
    font: fontBold,
    color: COLORS.slate,
  });

  const amountBigSize = 15.5;
  const amountBigWidth = fontBold.widthOfTextAtSize(formattedAmount, amountBigSize);
  page.drawText(formattedAmount, {
    x: A4_WIDTH - MARGIN_X - 12 - amountBigWidth,
    y: totalBottom + 13.5,
    size: amountBigSize,
    font: fontBold,
    color: COLORS.navy,
  });

  cursorY = totalBottom - 16;

  // ------------------------------------------------------------------
  // 6. FOOTER BOX (Metadata + Confirmation + Disclaimer)
  // ------------------------------------------------------------------
  const generatedStr = formatDateTimeIST(generatedAt);
  const footerHeight = 68;
  const footerBottom = cursorY - footerHeight;

  page.drawRectangle({
    x: MARGIN_X,
    y: footerBottom,
    width: CONTENT_WIDTH,
    height: footerHeight,
    color: COLORS.white,
    borderColor: COLORS.border,
    borderWidth: 0.75,
  });

  const metaY = footerBottom + 48;
  const metaSize = 7.9;
  let metaX = MARGIN_X + 10;
  const metaParts = [
    { text: "Receipt generated: ", font: fontBold, color: COLORS.darkText },
    { text: generatedStr, font: fontRegular, color: COLORS.slate },
    { text: "    Verification ID: ", font: fontBold, color: COLORS.darkText },
    { text: record.verification_id, font: fontRegular, color: COLORS.slate },
  ];
  for (const part of metaParts) {
    page.drawText(part.text, {
      x: metaX,
      y: metaY,
      size: metaSize,
      font: part.font,
      color: part.color,
    });
    metaX += part.font.widthOfTextAtSize(part.text, metaSize);
  }

  const noteText =
    "This receipt confirms that the association fee shown above has been recorded as successfully received by SESA. Please retain it for your records.";
  const noteSize = 7.05;
  const noteLines = wrapText(noteText, fontRegular, noteSize, CONTENT_WIDTH - 20);
  let noteY = footerBottom + 31;
  for (const line of noteLines) {
    page.drawText(line, {
      x: MARGIN_X + 10,
      y: noteY,
      size: noteSize,
      font: fontRegular,
      color: COLORS.slate,
    });
    noteY -= 10;
  }

  drawCenteredText(
    page,
    "Computer-generated receipt. No physical signature is required.",
    footerBottom + 10,
    centerX,
    fontBold,
    7.8,
    COLORS.darkText
  );

  return pdfDoc.save();
}
