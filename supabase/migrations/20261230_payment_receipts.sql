-- ====================================================================
-- SESA PAYMENT RECEIPTS TABLE (Association Fee Receipts)
-- Isolated from attendance & event tables; server-side access only.
-- ====================================================================

CREATE TABLE IF NOT EXISTS public.payment_receipts (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    prn TEXT UNIQUE NOT NULL CHECK (prn ~ '^\d{12}$'),
    full_name TEXT NOT NULL,
    transaction_id TEXT NOT NULL,
    payment_timestamp TIMESTAMPTZ,
    payment_timestamp_raw TEXT,
    fee_amount NUMERIC(10, 2) NOT NULL DEFAULT 1000.00,
    fee_type TEXT NOT NULL DEFAULT 'Association Fee',
    payment_method TEXT NOT NULL DEFAULT 'UPI / QR Code',
    payment_status TEXT NOT NULL DEFAULT 'SUCCESSFUL',
    department TEXT NOT NULL DEFAULT 'Software Engineering',
    academic_year TEXT NOT NULL DEFAULT '2026-27',
    receipt_no TEXT UNIQUE NOT NULL,
    verification_id TEXT UNIQUE NOT NULL,
    -- NULL when the source spreadsheet has no "Verified" column (receipt allowed for valid paid rows).
    -- Set to false to explicitly hide a student's receipt.
    verified BOOLEAN,
    verified_raw TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_payment_receipts_prn ON public.payment_receipts(prn);
CREATE INDEX IF NOT EXISTS idx_payment_receipts_receipt_no ON public.payment_receipts(receipt_no);
CREATE INDEX IF NOT EXISTS idx_payment_receipts_verification_id ON public.payment_receipts(verification_id);

-- Row Level Security: deny all direct client access.
-- Lookups MUST go through server-side API routes using the service role / secret key.
ALTER TABLE public.payment_receipts ENABLE ROW LEVEL SECURITY;
