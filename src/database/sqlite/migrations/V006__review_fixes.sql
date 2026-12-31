ALTER TABLE cash_documents ADD COLUMN refunded_amount_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cash_documents ADD COLUMN refund_of_id INTEGER;
ALTER TABLE inspection_lots ADD COLUMN business_date TEXT;
ALTER TABLE credit_memo_allocations ADD COLUMN sales_invoice_id INTEGER;
ALTER TABLE credit_memo_allocations ADD COLUMN allocation_source TEXT NOT NULL DEFAULT 'ORIGINAL_INVOICE';
CREATE UNIQUE INDEX IF NOT EXISTS uniq_purchase_invoices_supplier_invoice ON purchase_invoices(supplier_id, supplier_invoice_no);
CREATE INDEX IF NOT EXISTS idx_cash_documents_refund_of ON cash_documents(refund_of_id);
CREATE INDEX IF NOT EXISTS idx_credit_memo_allocations_memo ON credit_memo_allocations(credit_memo_id);
INSERT INTO schema_migrations (version, applied_at) VALUES ('V006', '2026-12-31 02:14:58') ON CONFLICT(version) DO NOTHING;
