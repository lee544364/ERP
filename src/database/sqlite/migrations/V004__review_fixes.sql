ALTER TABLE sales_order_lines ADD COLUMN requested_date TEXT;
ALTER TABLE sales_order_lines ADD COLUMN confirmed_date TEXT;
ALTER TABLE inspection_results ADD COLUMN sample_no INTEGER NOT NULL DEFAULT 1;
ALTER TABLE mrp_proposals ADD COLUMN feasible_flag INTEGER NOT NULL DEFAULT 1;

INSERT INTO schema_migrations (version, applied_at) VALUES ('V004', '2026-12-31 01:26:29') ON CONFLICT(version) DO NOTHING;
