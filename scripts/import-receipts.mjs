import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import nextEnv from "@next/env";
import XLSX from "xlsx";
import { createClient } from "@supabase/supabase-js";

nextEnv.loadEnvConfig(process.cwd());

const DEFAULT_SHEET = "Form Responses 1";
const DEFAULT_RECEIPT_YEAR = "2026";
const DEFAULT_ACADEMIC_YEAR = "2026-27";
const DEFAULT_DEPARTMENT = "Software Engineering";
const DEFAULT_FEE_TYPE = "Association Fee";
const DEFAULT_FEE_AMOUNT = 1000.0;
const DEFAULT_PAYMENT_METHOD = "UPI / QR Code";
const DEFAULT_PAYMENT_STATUS = "SUCCESSFUL";
const LOCAL_STORE_PATH = path.join(process.cwd(), ".data", "payment_receipts.json");

const REQUIRED_HEADERS = {
  timestamp: "Timestamp",
  fullName: "Full Name",
  prn: "Permanent Registration Number (PRN)",
  transactionId: "Transaction ID",
};
const OPTIONAL_VERIFIED_HEADER = "Verified";

function parseArgs(argv) {
  const args = argv.slice(2);
  let filePath = null;
  let sheetName = DEFAULT_SHEET;
  let store = "supabase";
  let dryRun = false;
  let receiptYear = DEFAULT_RECEIPT_YEAR;
  let academicYear = DEFAULT_ACADEMIC_YEAR;

  for (const arg of args) {
    if (arg.startsWith("--sheet=")) {
      sheetName = arg.slice("--sheet=".length).replace(/^["']|["']$/g, "");
    } else if (arg.startsWith("--store=")) {
      store = arg.slice("--store=".length).trim().toLowerCase();
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg.startsWith("--year=")) {
      receiptYear = arg.slice("--year=".length).trim();
    } else if (arg.startsWith("--academic-year=")) {
      academicYear = arg.slice("--academic-year=".length).trim();
    } else if (arg === "--help" || arg === "-h") {
      printUsage();
      process.exit(0);
    } else if (!filePath) {
      filePath = arg;
    } else {
      console.error(`Unknown argument: ${arg}`);
      printUsage();
      process.exit(1);
    }
  }

  if (!filePath) {
    console.error("Error: Missing path to .xlsx file.");
    printUsage();
    process.exit(1);
  }

  if (!["supabase", "local"].includes(store)) {
    console.error(`Error: Invalid --store="${store}". Use "supabase" or "local".`);
    process.exit(1);
  }

  return { filePath: path.resolve(filePath), sheetName, store, dryRun, receiptYear, academicYear };
}

function printUsage() {
  console.log(`
Usage:
  node scripts/import-receipts.mjs <path-to-xlsx> [options]

Options:
  --sheet="Form Responses 1"   Sheet name to import (default: "Form Responses 1")
  --store=supabase|local       Target store (default: supabase)
  --year=2026                  Receipt number year prefix (default: 2026)
  --academic-year=2026-27      Academic year printed on receipt (default: 2026-27)
  --dry-run                    Validate and print report without writing data
`);
}

function normHeader(value) {
  return String(value ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/**
 * Safely reads any worksheet cell as exact text without scientific notation.
 * Preserves leading zeros when formatted text is available.
 */
function readCellAsText(cell) {
  if (!cell) return "";
  if (cell.t === "s") return String(cell.v ?? "").trim();
  if (cell.t === "n") {
    const formatted = cell.w !== undefined ? String(cell.w).trim() : "";
    if (formatted && !/[eE]/.test(formatted) && !/\.0+$/.test(formatted)) {
      return formatted;
    }
    if (Number.isFinite(cell.v) && Number.isInteger(cell.v) && Math.abs(cell.v) < Number.MAX_SAFE_INTEGER) {
      return cell.v.toFixed(0);
    }
    return formatted || String(cell.v ?? "").trim();
  }
  if (cell.t === "b") return cell.v ? "TRUE" : "FALSE";
  if (cell.w !== undefined) return String(cell.w).trim();
  return String(cell.v ?? "").trim();
}

/**
 * Parses Google Form Timestamp (Excel serial number or US M/D/YYYY H:MM:SS string)
 * interpreting wall-clock time as IST (+05:30).
 */
function parseTimestamp(cell) {
  if (!cell) return { iso: null, raw: "" };
  const raw = readCellAsText(cell);

  if (cell.t === "n" && typeof cell.v === "number") {
    const parsed = XLSX.SSF.parse_date_code(cell.v);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      const y = String(parsed.y).padStart(4, "0");
      const m = String(parsed.m).padStart(2, "0");
      const d = String(parsed.d).padStart(2, "0");
      const hh = String(parsed.H ?? 0).padStart(2, "0");
      const mm = String(parsed.M ?? 0).padStart(2, "0");
      const ss = String(Math.floor(parsed.S ?? 0)).padStart(2, "0");
      const iso = `${y}-${m}-${d}T${hh}:${mm}:${ss}+05:30`;
      const dt = new Date(iso);
      if (!Number.isNaN(dt.getTime())) {
        return { iso: dt.toISOString(), raw: raw || `${d}/${m}/${y}, ${hh}:${mm}` };
      }
    }
  }

  if (!raw) return { iso: null, raw: "" };

  // Google Forms standard export: M/D/YYYY H:MM:SS (24h)
  const usMatch = raw.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?)?$/i
  );
  if (usMatch) {
    let [, m, d, y, hh = "0", mm = "0", ss = "0", ampm] = usMatch;
    let hourNum = Number(hh);
    if (ampm) {
      const upper = ampm.toUpperCase();
      if (upper === "PM" && hourNum < 12) hourNum += 12;
      if (upper === "AM" && hourNum === 12) hourNum = 0;
    }
    const isoCandidate = `${y}-${String(Number(m)).padStart(2, "0")}-${String(Number(d)).padStart(2, "0")}T${String(hourNum).padStart(2, "0")}:${String(Number(mm)).padStart(2, "0")}:${String(Number(ss)).padStart(2, "0")}+05:30`;
    const dt = new Date(isoCandidate);
    if (!Number.isNaN(dt.getTime())) {
      return { iso: dt.toISOString(), raw };
    }
  }

  const fallback = new Date(raw);
  if (!Number.isNaN(fallback.getTime())) {
    return { iso: fallback.toISOString(), raw };
  }

  return { iso: null, raw };
}

/**
 * Checks a trimmed Transaction ID for issues WITHOUT silently fixing it.
 */
function inspectTransactionId(txnId) {
  const flags = [];
  let skip = false;

  if (!txnId) {
    flags.push("EMPTY_TXN_ID");
    return { flags, skip: true };
  }

  if (txnId.includes("@")) {
    flags.push("UPI_ID_NOT_TXN_ID");
    return { flags, skip: true };
  }

  // Extract candidate ID tokens (8+ alphanumeric/hyphen chars containing at least 3 digits)
  const rawTokens = txnId.match(/[A-Za-z0-9][A-Za-z0-9-]{7,}/g) || [];
  const idTokens = rawTokens.filter((tok) => (tok.match(/\d/g) || []).length >= 3);

  const hasMultiSeparator = /[;,\n|/]|\band\b/i.test(txnId);
  if (idTokens.length >= 2 || (hasMultiSeparator && idTokens.length >= 2)) {
    flags.push("MULTIPLE_TXN_IDS");
  }

  // Extra text around an ID (spaces, labels like UTR:, Transaction, Rs, parentheses, etc.)
  const isSingleCleanToken = /^[A-Za-z0-9-]+$/.test(txnId);
  if (!isSingleCleanToken) {
    flags.push("EXTRA_TEXT_AROUND_ID");
  }

  // Informational: non-standard format (not a 12-digit UTR and not PhonePe T-prefixed 20-26 char ID)
  if (
    isSingleCleanToken &&
    !/^\d{12}$/.test(txnId) &&
    !/^T\d{18,26}$/.test(txnId)
  ) {
    flags.push("NON_STANDARD_REF");
  }

  return { flags, skip };
}

function parseVerifiedValue(raw, columnExists) {
  if (!columnExists) {
    return { verified: null, verified_raw: null };
  }
  const trimmed = String(raw ?? "").trim();
  const lower = trimmed.toLowerCase();
  const isYes = lower === "yes" || lower === "y" || lower === "true" || lower === "1";
  return {
    verified: isYes,
    verified_raw: trimmed,
  };
}

function formatReceiptNo(year, seq) {
  return `SESA-${year}-${String(seq).padStart(4, "0")}`;
}

function generateUniqueVerificationId(existingIds) {
  for (let i = 0; i < 100; i++) {
    const id = crypto.randomBytes(6).toString("hex").toUpperCase();
    if (!existingIds.has(id)) {
      existingIds.add(id);
      return id;
    }
  }
  throw new Error("Could not generate a unique verification ID");
}

function loadExistingFromLocal() {
  if (!fs.existsSync(LOCAL_STORE_PATH)) return [];
  const raw = fs.readFileSync(LOCAL_STORE_PATH, "utf-8");
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : parsed.receipts ?? [];
}

function saveToLocal(records) {
  const dir = path.dirname(LOCAL_STORE_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    LOCAL_STORE_PATH,
    JSON.stringify({ updated_at: new Date().toISOString(), receipts: records }, null, 2),
    "utf-8"
  );
}

function getSupabaseClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY in environment (.env.local)."
    );
  }
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

async function loadExistingFromSupabase(supabase) {
  const all = [];
  const pageSize = 1000;
  let from = 0;
  while (true) {
    const { data, error } = await supabase
      .from("payment_receipts")
      .select("*")
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`Failed loading existing receipts from Supabase: ${error.message}`);
    if (!data || data.length === 0) break;
    all.push(...data);
    if (data.length < pageSize) break;
    from += pageSize;
  }
  return all;
}

async function main() {
  const opts = parseArgs(process.argv);

  if (!fs.existsSync(opts.filePath)) {
    console.error(`Error: File not found: ${opts.filePath}`);
    process.exit(1);
  }

  console.log(`\nReading workbook: ${opts.filePath}`);
  console.log(`Target sheet:     "${opts.sheetName}"`);
  console.log(`Target store:     ${opts.store}${opts.dryRun ? " (DRY RUN — no writes)" : ""}`);

  const workbook = XLSX.readFile(opts.filePath, {
    cellDates: false,
    cellNF: true,
    cellText: true,
  });

  if (!workbook.SheetNames.includes(opts.sheetName)) {
    console.error(
      `Error: Sheet "${opts.sheetName}" not found. Available sheets: ${workbook.SheetNames.join(", ")}`
    );
    process.exit(1);
  }

  const ws = workbook.Sheets[opts.sheetName];
  const ref = ws["!ref"];
  if (!ref) {
    console.error(`Error: Sheet "${opts.sheetName}" is empty.`);
    process.exit(1);
  }

  const range = XLSX.utils.decode_range(ref);

  // Map header names from row 1
  const headerCols = new Map();
  for (let c = range.s.c; c <= range.e.c; c++) {
    const addr = XLSX.utils.encode_cell({ r: range.s.r, c });
    const text = readCellAsText(ws[addr]);
    if (text) headerCols.set(normHeader(text), c);
  }

  const colIdx = {
    timestamp: headerCols.get(normHeader(REQUIRED_HEADERS.timestamp)),
    fullName: headerCols.get(normHeader(REQUIRED_HEADERS.fullName)),
    prn: headerCols.get(normHeader(REQUIRED_HEADERS.prn)),
    transactionId: headerCols.get(normHeader(REQUIRED_HEADERS.transactionId)),
    verified: headerCols.get(normHeader(OPTIONAL_VERIFIED_HEADER)),
  };

  const missingHeaders = Object.entries({
    [REQUIRED_HEADERS.timestamp]: colIdx.timestamp,
    [REQUIRED_HEADERS.fullName]: colIdx.fullName,
    [REQUIRED_HEADERS.prn]: colIdx.prn,
    [REQUIRED_HEADERS.transactionId]: colIdx.transactionId,
  })
    .filter(([, idx]) => idx === undefined)
    .map(([name]) => name);

  if (missingHeaders.length > 0) {
    console.error(`Error: Missing required column(s): ${missingHeaders.join(", ")}`);
    process.exit(1);
  }

  const hasVerifiedColumn = colIdx.verified !== undefined;
  if (!hasVerifiedColumn) {
    console.log(
      `\n[WARNING] Column "${OPTIONAL_VERIFIED_HEADER}" is NOT present in this sheet.\n` +
        `          Imported rows will have verified = null (allowed in local testing ONLY; blocked in production).`
    );
  }

  // Note: Email and Screenshot link columns are intentionally NOT read or stored.
  const report = {
    totalRows: 0,
    invalidPrn: [],
    missingName: [],
    upiIdRows: [],
    emptyTxnId: [],
    duplicatePrn: [],
    duplicateTxnId: [],
    multipleTxnIds: [],
    extraTextAroundId: [],
    nonStandardRef: [],
  };

  const seenPrn = new Map(); // prn -> { row, name }
  const seenTxn = new Map(); // txnId -> Array<{ row, prn, name }>
  const validRows = [];

  for (let r = range.s.r + 1; r <= range.e.r; r++) {
    const excelRow = r + 1;
    const tsCell = ws[XLSX.utils.encode_cell({ r, c: colIdx.timestamp })];
    const nameCell = ws[XLSX.utils.encode_cell({ r, c: colIdx.fullName })];
    const prnCell = ws[XLSX.utils.encode_cell({ r, c: colIdx.prn })];
    const txnCell = ws[XLSX.utils.encode_cell({ r, c: colIdx.transactionId })];
    const verCell = hasVerifiedColumn
      ? ws[XLSX.utils.encode_cell({ r, c: colIdx.verified })]
      : undefined;

    const fullName = readCellAsText(nameCell);
    const prn = readCellAsText(prnCell);
    const txnId = readCellAsText(txnCell);
    const { iso: paymentTimestamp, raw: paymentTimestampRaw } = parseTimestamp(tsCell);
    const { verified, verified_raw } = parseVerifiedValue(readCellAsText(verCell), hasVerifiedColumn);

    // Skip completely empty trailing rows
    if (!fullName && !prn && !txnId && !paymentTimestampRaw) continue;

    report.totalRows++;

    // 1. PRN validation: strictly 12 digits
    if (!/^\d{12}$/.test(prn)) {
      report.invalidPrn.push({ row: excelRow, prn: prn || "(blank)", name: fullName || "(blank)" });
      continue;
    }

    // 2. Full name check
    if (!fullName) {
      report.missingName.push({ row: excelRow, prn });
      continue;
    }

    // 3. Transaction ID inspection (do NOT silently fix)
    const txnCheck = inspectTransactionId(txnId);
    if (txnCheck.flags.includes("EMPTY_TXN_ID")) {
      report.emptyTxnId.push({ row: excelRow, prn, name: fullName });
      continue;
    }
    if (txnCheck.flags.includes("UPI_ID_NOT_TXN_ID")) {
      report.upiIdRows.push({ row: excelRow, prn, name: fullName, value: txnId });
      continue;
    }

    // 4. Duplicate PRN check (keep first valid record, report subsequent)
    if (seenPrn.has(prn)) {
      const first = seenPrn.get(prn);
      report.duplicatePrn.push({
        row: excelRow,
        keptRow: first.row,
        prn,
        name: fullName,
      });
      continue;
    }
    seenPrn.set(prn, { row: excelRow, name: fullName });

    // 5. Track non-fatal flags (keep row as-is, do NOT silently fix)
    if (txnCheck.flags.includes("MULTIPLE_TXN_IDS")) {
      report.multipleTxnIds.push({ row: excelRow, prn, name: fullName, value: txnId });
    }
    if (txnCheck.flags.includes("EXTRA_TEXT_AROUND_ID")) {
      report.extraTextAroundId.push({ row: excelRow, prn, name: fullName, value: txnId });
    }
    if (txnCheck.flags.includes("NON_STANDARD_REF")) {
      report.nonStandardRef.push({ row: excelRow, prn, name: fullName, value: txnId });
    }

    // 6. Track duplicate Transaction ID across PRNs
    const txnKey = txnId.toLowerCase();
    if (!seenTxn.has(txnKey)) seenTxn.set(txnKey, []);
    seenTxn.get(txnKey).push({ row: excelRow, prn, name: fullName, value: txnId });

    validRows.push({
      row: excelRow,
      prn,
      full_name: fullName,
      transaction_id: txnId,
      payment_timestamp: paymentTimestamp,
      payment_timestamp_raw: paymentTimestampRaw || null,
      verified,
      verified_raw,
    });
  }

  for (const [, occurrences] of seenTxn.entries()) {
    if (occurrences.length > 1) {
      report.duplicateTxnId.push(occurrences);
    }
  }

  // Load existing records (to preserve receipt_no and verification_id on re-import)
  let supabase = null;
  let existingRecords = [];
  if (!opts.dryRun) {
    if (opts.store === "supabase") {
      supabase = getSupabaseClient();
      existingRecords = await loadExistingFromSupabase(supabase);
    } else {
      existingRecords = loadExistingFromLocal();
    }
  } else if (opts.store === "local" && fs.existsSync(LOCAL_STORE_PATH)) {
    existingRecords = loadExistingFromLocal();
  }

  const existingByPrn = new Map(existingRecords.map((r) => [String(r.prn).trim(), r]));
  const existingVerificationIds = new Set(
    existingRecords.map((r) => r.verification_id).filter(Boolean)
  );

  const receiptSeqRe = new RegExp(`^SESA-${opts.receiptYear}-(\\d+)$`);
  let maxSeq = 0;
  for (const r of existingRecords) {
    const match = String(r.receipt_no || "").match(receiptSeqRe);
    if (match) {
      const n = Number(match[1]);
      if (n > maxSeq) maxSeq = n;
    }
  }

  const now = new Date().toISOString();
  let insertedCount = 0;
  let updatedCount = 0;
  const upserts = [];

  for (const row of validRows) {
    const existing = existingByPrn.get(row.prn);
    if (existing) {
      updatedCount++;
      upserts.push({
        id: existing.id,
        prn: row.prn,
        full_name: row.full_name,
        transaction_id: row.transaction_id,
        payment_timestamp: row.payment_timestamp,
        payment_timestamp_raw: row.payment_timestamp_raw,
        fee_amount: existing.fee_amount ?? DEFAULT_FEE_AMOUNT,
        fee_type: existing.fee_type ?? DEFAULT_FEE_TYPE,
        payment_method: existing.payment_method ?? DEFAULT_PAYMENT_METHOD,
        payment_status: existing.payment_status ?? DEFAULT_PAYMENT_STATUS,
        department: existing.department ?? DEFAULT_DEPARTMENT,
        academic_year: existing.academic_year ?? opts.academicYear,
        // Immutable identifiers preserved on re-import:
        receipt_no: existing.receipt_no,
        verification_id: existing.verification_id,
        verified: row.verified,
        verified_raw: row.verified_raw,
        created_at: existing.created_at || now,
        updated_at: now,
      });
    } else {
      insertedCount++;
      maxSeq++;
      upserts.push({
        id: crypto.randomUUID(),
        prn: row.prn,
        full_name: row.full_name,
        transaction_id: row.transaction_id,
        payment_timestamp: row.payment_timestamp,
        payment_timestamp_raw: row.payment_timestamp_raw,
        fee_amount: DEFAULT_FEE_AMOUNT,
        fee_type: DEFAULT_FEE_TYPE,
        payment_method: DEFAULT_PAYMENT_METHOD,
        payment_status: DEFAULT_PAYMENT_STATUS,
        department: DEFAULT_DEPARTMENT,
        academic_year: opts.academicYear,
        receipt_no: formatReceiptNo(opts.receiptYear, maxSeq),
        verification_id: generateUniqueVerificationId(existingVerificationIds),
        verified: row.verified,
        verified_raw: row.verified_raw,
        created_at: now,
        updated_at: now,
      });
    }
  }

  // Persist records
  if (!opts.dryRun && upserts.length > 0) {
    if (opts.store === "supabase") {
      const batchSize = 200;
      for (let i = 0; i < upserts.length; i += batchSize) {
        const batch = upserts.slice(i, i + batchSize);
        const { error } = await supabase
          .from("payment_receipts")
          .upsert(batch, { onConflict: "prn" });
        if (error) {
          throw new Error(`Supabase upsert failed on batch ${i / batchSize + 1}: ${error.message}`);
        }
      }
    } else {
      const mergedMap = new Map(existingRecords.map((r) => [String(r.prn).trim(), r]));
      for (const rec of upserts) {
        mergedMap.set(rec.prn, rec);
      }
      saveToLocal(Array.from(mergedMap.values()));
    }
  }

  // Print detailed report
  console.log("\n=== IMPORT SUMMARY ===");
  console.log(`Total data rows scanned: ${report.totalRows}`);
  console.log(`Valid rows ready/saved:  ${validRows.length}`);
  console.log(`  - New records:         ${insertedCount}`);
  console.log(`  - Updated records:     ${updatedCount}`);
  console.log(
    `Verified column present: ${hasVerifiedColumn ? "YES" : "NO (local testing only)"}`
  );
  if (hasVerifiedColumn) {
    const yesCount = validRows.filter((r) => r.verified === true).length;
    console.log(`  - Verified = yes:      ${yesCount}`);
    console.log(`  - Verified != yes:     ${validRows.length - yesCount}`);
  }

  const printSection = (title, items, fmt) => {
    console.log(`\n--- ${title} (${items.length}) ---`);
    if (items.length === 0) {
      console.log("  None");
      return;
    }
    for (const item of items) {
      console.log(`  ${fmt(item)}`);
    }
  };

  printSection("SKIPPED: Invalid PRN (not 12 digits)", report.invalidPrn, (x) =>
    `Row ${x.row}: PRN="${x.prn}" | Name="${x.name}"`
  );
  printSection("SKIPPED: Missing Full Name", report.missingName, (x) =>
    `Row ${x.row}: PRN=${x.prn}`
  );
  printSection("SKIPPED: UPI ID entered as Transaction ID", report.upiIdRows, (x) =>
    `Row ${x.row}: PRN=${x.prn} | Name="${x.name}" | Value="${x.value}"`
  );
  printSection("SKIPPED: Empty Transaction ID", report.emptyTxnId, (x) =>
    `Row ${x.row}: PRN=${x.prn} | Name="${x.name}"`
  );
  printSection("SKIPPED (kept first): Duplicate PRN", report.duplicatePrn, (x) =>
    `Row ${x.row} (duplicate of Row ${x.keptRow}): PRN=${x.prn} | Name="${x.name}"`
  );
  printSection("FLAGGED (not skipped): Duplicate Transaction ID", report.duplicateTxnId, (group) =>
    `Value="${group[0].value}" -> ${group.map((g) => `Row ${g.row} (PRN ${g.prn})`).join(", ")}`
  );
  printSection("FLAGGED (not fixed): Two Transaction IDs in one cell", report.multipleTxnIds, (x) =>
    `Row ${x.row}: PRN=${x.prn} | Name="${x.name}" | Value="${x.value}"`
  );
  printSection("FLAGGED (not fixed): Extra text around Transaction ID", report.extraTextAroundId, (x) =>
    `Row ${x.row}: PRN=${x.prn} | Name="${x.name}" | Value="${x.value}"`
  );
  printSection("INFO (not skipped): Non-standard app reference ID", report.nonStandardRef, (x) =>
    `Row ${x.row}: PRN=${x.prn} | Name="${x.name}" | Value="${x.value}"`
  );

  console.log(
    opts.dryRun
      ? "\nDry run complete. No records were written.\n"
      : `\nImport complete (${opts.store === "supabase" ? "Supabase payment_receipts" : LOCAL_STORE_PATH}).\n`
  );
}

main().catch((err) => {
  console.error("\nImport failed:", err.message || err);
  process.exit(1);
});
