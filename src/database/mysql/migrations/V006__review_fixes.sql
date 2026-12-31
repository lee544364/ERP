ALTER TABLE cash_documents ADD COLUMN refunded_amount_cents BIGINT NOT NULL DEFAULT 0;
ALTER TABLE cash_documents ADD COLUMN refund_of_id BIGINT;
ALTER TABLE inspection_lots ADD COLUMN business_date DATE;
ALTER TABLE credit_memo_allocations ADD COLUMN sales_invoice_id BIGINT;
ALTER TABLE credit_memo_allocations ADD COLUMN allocation_source VARCHAR(24) NOT NULL DEFAULT 'ORIGINAL_INVOICE';
CREATE UNIQUE INDEX uniq_purchase_invoices_supplier_invoice ON purchase_invoices(supplier_id, supplier_invoice_no);
CREATE INDEX idx_cash_documents_refund_of ON cash_documents(refund_of_id);
CREATE INDEX idx_credit_memo_allocations_memo ON credit_memo_allocations(credit_memo_id);
INSERT INTO schema_migrations (version, applied_at) VALUES ('V006', '2026-12-31 02:14:58') ON DUPLICATE KEY UPDATE version=VALUES(version);
