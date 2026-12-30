export const RECEIPT_DEFAULTS = {
  RECEIPT_YEAR: "2026",
  ACADEMIC_YEAR: "2026-27",
  DEPARTMENT: "Software Engineering",
  FEE_TYPE: "Association Fee",
  FEE_AMOUNT: 1000.0,
  PAYMENT_METHOD: "UPI / QR Code",
  PAYMENT_STATUS: "SUCCESSFUL",
} as const;

export interface PaymentReceiptRecord {
  id: string;
  prn: string;
  full_name: string;
  transaction_id: string;
  payment_timestamp: string | null;
  payment_timestamp_raw: string | null;
  fee_amount: number;
  fee_type: string;
  payment_method: string;
  payment_status: string;
  department: string;
  academic_year: string;
  receipt_no: string;
  verification_id: string;
  verified: boolean | null;
  verified_raw: string | null;
  created_at: string;
  updated_at: string;
}
