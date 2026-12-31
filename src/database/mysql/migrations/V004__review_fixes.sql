ALTER TABLE sales_order_lines ADD COLUMN requested_date DATE;
ALTER TABLE sales_order_lines ADD COLUMN confirmed_date DATE;
ALTER TABLE inspection_results ADD COLUMN sample_no INT NOT NULL DEFAULT 1;
ALTER TABLE mrp_proposals ADD COLUMN feasible_flag TINYINT NOT NULL DEFAULT 1;

INSERT INTO schema_migrations (version, applied_at) VALUES ('V004', '2026-12-31 01:26:29') ON DUPLICATE KEY UPDATE version=VALUES(version);
