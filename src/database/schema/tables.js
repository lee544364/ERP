export const tables = {
  dictionary_types: {
    columns: 'id code name created_at updated_at',
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, code VARCHAR(64) NOT NULL UNIQUE, name VARCHAR(128) NOT NULL, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  dictionary_items: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, type_code VARCHAR(64) NOT NULL, code VARCHAR(64) NOT NULL, name VARCHAR(128) NOT NULL, sort_order INT NOT NULL DEFAULT 0, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(type_code, code)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, type_code TEXT NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(type_code, code)`,
  },
  warehouses: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, code VARCHAR(32) NOT NULL UNIQUE, name VARCHAR(128) NOT NULL, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  items: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, code VARCHAR(32) NOT NULL UNIQUE, name VARCHAR(128) NOT NULL, item_type VARCHAR(16) NOT NULL, unit VARCHAR(16) NOT NULL, standard_cost_cents BIGINT NOT NULL DEFAULT 0, procurement_type VARCHAR(16) NOT NULL DEFAULT 'PURCHASE', lead_time_days INT NOT NULL DEFAULT 0, safety_stock DECIMAL(18,3) NOT NULL DEFAULT 0, min_order_qty DECIMAL(18,3) NOT NULL DEFAULT 0, order_multiple DECIMAL(18,3) NOT NULL DEFAULT 0, fixed_order_qty DECIMAL(18,3) NOT NULL DEFAULT 0, max_order_qty DECIMAL(18,3) NOT NULL DEFAULT 0, inspection_required TINYINT NOT NULL DEFAULT 0, serial_tracked TINYINT NOT NULL DEFAULT 0, source_warehouse_id BIGINT, time_fence_days INT NOT NULL DEFAULT 0, tax_code_id BIGINT, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, item_type TEXT NOT NULL, unit TEXT NOT NULL, standard_cost_cents INTEGER NOT NULL DEFAULT 0, procurement_type TEXT NOT NULL DEFAULT 'PURCHASE', lead_time_days INTEGER NOT NULL DEFAULT 0, safety_stock NUMERIC NOT NULL DEFAULT 0, min_order_qty NUMERIC NOT NULL DEFAULT 0, order_multiple NUMERIC NOT NULL DEFAULT 0, fixed_order_qty NUMERIC NOT NULL DEFAULT 0, max_order_qty NUMERIC NOT NULL DEFAULT 0, inspection_required INTEGER NOT NULL DEFAULT 0, serial_tracked INTEGER NOT NULL DEFAULT 0, source_warehouse_id INTEGER, time_fence_days INTEGER NOT NULL DEFAULT 0, tax_code_id INTEGER, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  customers: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, code VARCHAR(32) NOT NULL UNIQUE, name VARCHAR(128) NOT NULL, credit_limit_cents BIGINT NOT NULL DEFAULT 0, payment_days INT NOT NULL DEFAULT 30, tax_code_id BIGINT, discount_percent DECIMAL(6,3) NOT NULL DEFAULT 0, discount_days INT NOT NULL DEFAULT 0, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, credit_limit_cents INTEGER NOT NULL DEFAULT 0, payment_days INTEGER NOT NULL DEFAULT 30, tax_code_id INTEGER, discount_percent NUMERIC NOT NULL DEFAULT 0, discount_days INTEGER NOT NULL DEFAULT 0, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  suppliers: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, code VARCHAR(32) NOT NULL UNIQUE, name VARCHAR(128) NOT NULL, payment_days INT NOT NULL DEFAULT 30, tax_code_id BIGINT, discount_percent DECIMAL(6,3) NOT NULL DEFAULT 0, discount_days INT NOT NULL DEFAULT 0, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, payment_days INTEGER NOT NULL DEFAULT 30, tax_code_id INTEGER, discount_percent NUMERIC NOT NULL DEFAULT 0, discount_days INTEGER NOT NULL DEFAULT 0, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  bills_of_material: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, code VARCHAR(32) NOT NULL UNIQUE, output_item_id BIGINT NOT NULL, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(output_item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, output_item_id INTEGER NOT NULL, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(output_item_id) REFERENCES items(id)`,
  },
  bill_of_material_lines: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, bom_id BIGINT NOT NULL, component_item_id BIGINT NOT NULL, quantity_per_unit DECIMAL(18,3) NOT NULL, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(bom_id, component_item_id), FOREIGN KEY(bom_id) REFERENCES bills_of_material(id), FOREIGN KEY(component_item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, bom_id INTEGER NOT NULL, component_item_id INTEGER NOT NULL, quantity_per_unit NUMERIC NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(bom_id, component_item_id), FOREIGN KEY(bom_id) REFERENCES bills_of_material(id), FOREIGN KEY(component_item_id) REFERENCES items(id)`,
  },
  purchase_orders: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, order_no VARCHAR(32) NOT NULL UNIQUE, supplier_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, status VARCHAR(16) NOT NULL, order_date DATE NOT NULL, expected_date DATE, contract_id BIGINT, currency_code VARCHAR(3) NOT NULL DEFAULT 'CNY', exchange_rate DECIMAL(18,6) NOT NULL DEFAULT 1, company_id BIGINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(supplier_id) REFERENCES suppliers(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, order_no TEXT NOT NULL UNIQUE, supplier_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, status TEXT NOT NULL, order_date TEXT NOT NULL, expected_date TEXT, contract_id INTEGER, currency_code TEXT NOT NULL DEFAULT 'CNY', exchange_rate NUMERIC NOT NULL DEFAULT 1, company_id INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(supplier_id) REFERENCES suppliers(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  purchase_order_lines: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, order_id BIGINT NOT NULL, item_id BIGINT NOT NULL, ordered_quantity DECIMAL(18,3) NOT NULL, received_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, unit_price_cents BIGINT NOT NULL, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(order_id) REFERENCES purchase_orders(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, item_id INTEGER NOT NULL, ordered_quantity NUMERIC NOT NULL, received_quantity NUMERIC NOT NULL DEFAULT 0, unit_price_cents INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(order_id) REFERENCES purchase_orders(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
  },
  sales_orders: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, order_no VARCHAR(32) NOT NULL UNIQUE, customer_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, status VARCHAR(16) NOT NULL, order_date DATE NOT NULL, credit_status VARCHAR(16) NOT NULL DEFAULT 'OK', credit_reason VARCHAR(255), credit_released_at DATETIME, currency_code VARCHAR(3) NOT NULL DEFAULT 'CNY', exchange_rate DECIMAL(18,6) NOT NULL DEFAULT 1, company_id BIGINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(customer_id) REFERENCES customers(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, order_no TEXT NOT NULL UNIQUE, customer_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, status TEXT NOT NULL, order_date TEXT NOT NULL, credit_status TEXT NOT NULL DEFAULT 'OK', credit_reason TEXT, credit_released_at TEXT, currency_code TEXT NOT NULL DEFAULT 'CNY', exchange_rate NUMERIC NOT NULL DEFAULT 1, company_id INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(customer_id) REFERENCES customers(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  sales_order_lines: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, order_id BIGINT NOT NULL, item_id BIGINT NOT NULL, ordered_quantity DECIMAL(18,3) NOT NULL, shipped_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, returned_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, unit_price_cents BIGINT NOT NULL, requested_date DATE, confirmed_date DATE, atp_status VARCHAR(16) NOT NULL DEFAULT 'FULL', atp_confirmed_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, price_source VARCHAR(16) NOT NULL DEFAULT 'MANUAL', created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(order_id) REFERENCES sales_orders(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, item_id INTEGER NOT NULL, ordered_quantity NUMERIC NOT NULL, shipped_quantity NUMERIC NOT NULL DEFAULT 0, returned_quantity NUMERIC NOT NULL DEFAULT 0, unit_price_cents INTEGER NOT NULL, requested_date TEXT, confirmed_date TEXT, atp_status TEXT NOT NULL DEFAULT 'FULL', atp_confirmed_quantity NUMERIC NOT NULL DEFAULT 0, price_source TEXT NOT NULL DEFAULT 'MANUAL', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(order_id) REFERENCES sales_orders(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
  },
  production_orders: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, order_no VARCHAR(32) NOT NULL UNIQUE, output_item_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, planned_quantity DECIMAL(18,3) NOT NULL, issued_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, issued_cost_cents BIGINT NOT NULL DEFAULT 0, completed_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, backflushed_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, status VARCHAR(16) NOT NULL, order_date DATE NOT NULL, due_date DATE, company_id BIGINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(output_item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, order_no TEXT NOT NULL UNIQUE, output_item_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, planned_quantity NUMERIC NOT NULL, issued_quantity NUMERIC NOT NULL DEFAULT 0, issued_cost_cents INTEGER NOT NULL DEFAULT 0, completed_quantity NUMERIC NOT NULL DEFAULT 0, backflushed_quantity NUMERIC NOT NULL DEFAULT 0, status TEXT NOT NULL, order_date TEXT NOT NULL, due_date TEXT, company_id INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(output_item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  inventory_balances: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, item_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, quantity DECIMAL(18,3) NOT NULL DEFAULT 0, quality_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, blocked_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, average_cost_cents BIGINT NOT NULL DEFAULT 0, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(item_id, warehouse_id), FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, quantity NUMERIC NOT NULL DEFAULT 0, quality_quantity NUMERIC NOT NULL DEFAULT 0, blocked_quantity NUMERIC NOT NULL DEFAULT 0, average_cost_cents INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(item_id, warehouse_id), FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  inventory_transactions: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, event_type VARCHAR(32) NOT NULL, item_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, quantity DECIMAL(18,3) NOT NULL, stock_status VARCHAR(16) NOT NULL DEFAULT 'UNRESTRICTED', unit_cost_cents BIGINT NOT NULL, source_type VARCHAR(32) NOT NULL, source_id BIGINT NOT NULL, created_at DATETIME NOT NULL, FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, event_type TEXT NOT NULL, item_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, quantity NUMERIC NOT NULL, stock_status TEXT NOT NULL DEFAULT 'UNRESTRICTED', unit_cost_cents INTEGER NOT NULL, source_type TEXT NOT NULL, source_id INTEGER NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  accounting_events: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, event_type VARCHAR(32) NOT NULL, source_type VARCHAR(32) NOT NULL, source_id BIGINT NOT NULL, amount_cents BIGINT NOT NULL, status VARCHAR(16) NOT NULL, occurred_at DATETIME NOT NULL, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(event_type, source_type, source_id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, event_type TEXT NOT NULL, source_type TEXT NOT NULL, source_id INTEGER NOT NULL, amount_cents INTEGER NOT NULL, status TEXT NOT NULL, occurred_at TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(event_type, source_type, source_id)`,
  },
  accounting_periods: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, period_code VARCHAR(16) NOT NULL UNIQUE, start_date DATE NOT NULL, end_date DATE NOT NULL, status VARCHAR(16) NOT NULL, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, period_code TEXT NOT NULL UNIQUE, start_date TEXT NOT NULL, end_date TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  account_mappings: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, event_type VARCHAR(32) NOT NULL, line_no INT NOT NULL, account_code VARCHAR(32) NOT NULL, account_name VARCHAR(128) NOT NULL, side VARCHAR(8) NOT NULL, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(event_type, line_no)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, event_type TEXT NOT NULL, line_no INTEGER NOT NULL, account_code TEXT NOT NULL, account_name TEXT NOT NULL, side TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(event_type, line_no)`,
  },
  vouchers: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, voucher_no VARCHAR(32) NOT NULL UNIQUE, event_id BIGINT NOT NULL UNIQUE, voucher_date DATE NOT NULL, summary VARCHAR(255) NOT NULL, status VARCHAR(16) NOT NULL, ledger_id BIGINT NOT NULL DEFAULT 1, company_id BIGINT NOT NULL DEFAULT 1, source_voucher_id BIGINT, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(event_id) REFERENCES accounting_events(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, voucher_no TEXT NOT NULL UNIQUE, event_id INTEGER NOT NULL UNIQUE, voucher_date TEXT NOT NULL, summary TEXT NOT NULL, status TEXT NOT NULL, ledger_id INTEGER NOT NULL DEFAULT 1, company_id INTEGER NOT NULL DEFAULT 1, source_voucher_id INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(event_id) REFERENCES accounting_events(id)`,
  },
  voucher_lines: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, voucher_id BIGINT NOT NULL, line_no INT NOT NULL, account_code VARCHAR(32) NOT NULL, account_name VARCHAR(128) NOT NULL, debit_cents BIGINT NOT NULL DEFAULT 0, credit_cents BIGINT NOT NULL DEFAULT 0, item_id BIGINT, warehouse_id BIGINT, source_type VARCHAR(32) NOT NULL, source_id BIGINT NOT NULL, created_at DATETIME NOT NULL, UNIQUE(voucher_id, line_no), FOREIGN KEY(voucher_id) REFERENCES vouchers(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, voucher_id INTEGER NOT NULL, line_no INTEGER NOT NULL, account_code TEXT NOT NULL, account_name TEXT NOT NULL, debit_cents INTEGER NOT NULL DEFAULT 0, credit_cents INTEGER NOT NULL DEFAULT 0, item_id INTEGER, warehouse_id INTEGER, source_type TEXT NOT NULL, source_id INTEGER NOT NULL, created_at TEXT NOT NULL, UNIQUE(voucher_id, line_no), FOREIGN KEY(voucher_id) REFERENCES vouchers(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
  },
  gl_accounts: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, account_code VARCHAR(32) NOT NULL UNIQUE, account_name VARCHAR(128) NOT NULL, account_type VARCHAR(16) NOT NULL, normal_balance VARCHAR(8) NOT NULL, parent_account_code VARCHAR(32), control_type VARCHAR(16) NOT NULL DEFAULT 'NONE', open_item_flag TINYINT NOT NULL DEFAULT 0, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, account_code TEXT NOT NULL UNIQUE, account_name TEXT NOT NULL, account_type TEXT NOT NULL, normal_balance TEXT NOT NULL, parent_account_code TEXT, control_type TEXT NOT NULL DEFAULT 'NONE', open_item_flag INTEGER NOT NULL DEFAULT 0, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  account_period_balances: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, account_code VARCHAR(32) NOT NULL, period_code VARCHAR(16) NOT NULL, opening_balance_cents BIGINT NOT NULL DEFAULT 0, debit_cents BIGINT NOT NULL DEFAULT 0, credit_cents BIGINT NOT NULL DEFAULT 0, closing_balance_cents BIGINT NOT NULL DEFAULT 0, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(account_code, period_code), FOREIGN KEY(account_code) REFERENCES gl_accounts(account_code)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, account_code TEXT NOT NULL, period_code TEXT NOT NULL, opening_balance_cents INTEGER NOT NULL DEFAULT 0, debit_cents INTEGER NOT NULL DEFAULT 0, credit_cents INTEGER NOT NULL DEFAULT 0, closing_balance_cents INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(account_code, period_code), FOREIGN KEY(account_code) REFERENCES gl_accounts(account_code)`,
  },
  finance_document_types: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, document_type_code VARCHAR(16) NOT NULL UNIQUE, document_type_name VARCHAR(64) NOT NULL, event_type VARCHAR(32) NOT NULL UNIQUE, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, document_type_code TEXT NOT NULL UNIQUE, document_type_name TEXT NOT NULL, event_type TEXT NOT NULL UNIQUE, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  finance_document_meta: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, voucher_id BIGINT NOT NULL UNIQUE, document_type_code VARCHAR(16) NOT NULL, fiscal_year INT NOT NULL, period_code VARCHAR(16) NOT NULL, reference_no VARCHAR(64), created_at DATETIME NOT NULL, FOREIGN KEY(voucher_id) REFERENCES vouchers(id), FOREIGN KEY(document_type_code) REFERENCES finance_document_types(document_type_code)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, voucher_id INTEGER NOT NULL UNIQUE, document_type_code TEXT NOT NULL, fiscal_year INTEGER NOT NULL, period_code TEXT NOT NULL, reference_no TEXT, created_at TEXT NOT NULL, FOREIGN KEY(voucher_id) REFERENCES vouchers(id), FOREIGN KEY(document_type_code) REFERENCES finance_document_types(document_type_code)`,
  },
  voucher_dimensions: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, voucher_line_id BIGINT NOT NULL, dimension_type VARCHAR(24) NOT NULL, dimension_id BIGINT NOT NULL, dimension_code VARCHAR(32) NOT NULL, dimension_name VARCHAR(128) NOT NULL, created_at DATETIME NOT NULL, UNIQUE(voucher_line_id, dimension_type), FOREIGN KEY(voucher_line_id) REFERENCES voucher_lines(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, voucher_line_id INTEGER NOT NULL, dimension_type TEXT NOT NULL, dimension_id INTEGER NOT NULL, dimension_code TEXT NOT NULL, dimension_name TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(voucher_line_id, dimension_type), FOREIGN KEY(voucher_line_id) REFERENCES voucher_lines(id)`,
  },
  cost_centers: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, cost_center_code VARCHAR(32) NOT NULL UNIQUE, cost_center_name VARCHAR(128) NOT NULL, parent_id BIGINT, manager_name VARCHAR(64), valid_from DATE NOT NULL, valid_to DATE, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(parent_id) REFERENCES cost_centers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, cost_center_code TEXT NOT NULL UNIQUE, cost_center_name TEXT NOT NULL, parent_id INTEGER, manager_name TEXT, valid_from TEXT NOT NULL, valid_to TEXT, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(parent_id) REFERENCES cost_centers(id)`,
  },
  internal_orders: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, order_code VARCHAR(32) NOT NULL UNIQUE, order_name VARCHAR(128) NOT NULL, order_type VARCHAR(24) NOT NULL, cost_center_id BIGINT, budget_cents BIGINT NOT NULL DEFAULT 0, settlement_receiver_type VARCHAR(24) NOT NULL DEFAULT 'COST_CENTER', settlement_receiver_id BIGINT, status VARCHAR(16) NOT NULL, valid_from DATE NOT NULL, valid_to DATE, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(cost_center_id) REFERENCES cost_centers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, order_code TEXT NOT NULL UNIQUE, order_name TEXT NOT NULL, order_type TEXT NOT NULL, cost_center_id INTEGER, budget_cents INTEGER NOT NULL DEFAULT 0, settlement_receiver_type TEXT NOT NULL DEFAULT 'COST_CENTER', settlement_receiver_id INTEGER, status TEXT NOT NULL, valid_from TEXT NOT NULL, valid_to TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(cost_center_id) REFERENCES cost_centers(id)`,
  },
  work_centers: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, work_center_code VARCHAR(32) NOT NULL UNIQUE, work_center_name VARCHAR(128) NOT NULL, cost_center_id BIGINT NOT NULL, labor_rate_cents_per_hour BIGINT NOT NULL DEFAULT 0, overhead_rate_cents_per_hour BIGINT NOT NULL DEFAULT 0, daily_capacity_minutes INT NOT NULL DEFAULT 480, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(cost_center_id) REFERENCES cost_centers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, work_center_code TEXT NOT NULL UNIQUE, work_center_name TEXT NOT NULL, cost_center_id INTEGER NOT NULL, labor_rate_cents_per_hour INTEGER NOT NULL DEFAULT 0, overhead_rate_cents_per_hour INTEGER NOT NULL DEFAULT 0, daily_capacity_minutes INTEGER NOT NULL DEFAULT 480, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(cost_center_id) REFERENCES cost_centers(id)`,
  },
  product_routings: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, output_item_id BIGINT NOT NULL, operation_code VARCHAR(32) NOT NULL, operation_name VARCHAR(128) NOT NULL, work_center_id BIGINT NOT NULL, sequence_no INT NOT NULL, standard_minutes_per_unit DECIMAL(12,3) NOT NULL, inspection_required TINYINT NOT NULL DEFAULT 0, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(output_item_id, operation_code), FOREIGN KEY(output_item_id) REFERENCES items(id), FOREIGN KEY(work_center_id) REFERENCES work_centers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, output_item_id INTEGER NOT NULL, operation_code TEXT NOT NULL, operation_name TEXT NOT NULL, work_center_id INTEGER NOT NULL, sequence_no INTEGER NOT NULL, standard_minutes_per_unit NUMERIC NOT NULL, inspection_required INTEGER NOT NULL DEFAULT 0, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(output_item_id, operation_code), FOREIGN KEY(output_item_id) REFERENCES items(id), FOREIGN KEY(work_center_id) REFERENCES work_centers(id)`,
  },
  production_confirmations: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, production_order_id BIGINT NOT NULL, routing_id BIGINT NOT NULL, operation_id BIGINT, shift_code VARCHAR(16) NOT NULL DEFAULT 'DAY', confirmation_no VARCHAR(32) NOT NULL UNIQUE, confirmed_quantity DECIMAL(18,3) NOT NULL, labor_minutes DECIMAL(18,3) NOT NULL, labor_cost_cents BIGINT NOT NULL, overhead_cost_cents BIGINT NOT NULL, voucher_id BIGINT NOT NULL, confirmation_date DATE NOT NULL, created_at DATETIME NOT NULL, FOREIGN KEY(production_order_id) REFERENCES production_orders(id), FOREIGN KEY(routing_id) REFERENCES product_routings(id), FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, production_order_id INTEGER NOT NULL, routing_id INTEGER NOT NULL, operation_id INTEGER, shift_code TEXT NOT NULL DEFAULT 'DAY', confirmation_no TEXT NOT NULL UNIQUE, confirmed_quantity NUMERIC NOT NULL, labor_minutes NUMERIC NOT NULL, labor_cost_cents INTEGER NOT NULL, overhead_cost_cents INTEGER NOT NULL, voucher_id INTEGER NOT NULL, confirmation_date TEXT NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(production_order_id) REFERENCES production_orders(id), FOREIGN KEY(routing_id) REFERENCES product_routings(id), FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
  },
  production_order_costs: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, production_order_id BIGINT NOT NULL UNIQUE, planned_material_cents BIGINT NOT NULL DEFAULT 0, planned_labor_cents BIGINT NOT NULL DEFAULT 0, planned_overhead_cents BIGINT NOT NULL DEFAULT 0, actual_material_cents BIGINT NOT NULL DEFAULT 0, actual_labor_cents BIGINT NOT NULL DEFAULT 0, actual_overhead_cents BIGINT NOT NULL DEFAULT 0, receipt_value_cents BIGINT NOT NULL DEFAULT 0, wip_capitalized_cents BIGINT NOT NULL DEFAULT 0, variance_cents BIGINT NOT NULL DEFAULT 0, settlement_status VARCHAR(16) NOT NULL DEFAULT 'OPEN', updated_at DATETIME NOT NULL, FOREIGN KEY(production_order_id) REFERENCES production_orders(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, production_order_id INTEGER NOT NULL UNIQUE, planned_material_cents INTEGER NOT NULL DEFAULT 0, planned_labor_cents INTEGER NOT NULL DEFAULT 0, planned_overhead_cents INTEGER NOT NULL DEFAULT 0, actual_material_cents INTEGER NOT NULL DEFAULT 0, actual_labor_cents INTEGER NOT NULL DEFAULT 0, actual_overhead_cents INTEGER NOT NULL DEFAULT 0, receipt_value_cents INTEGER NOT NULL DEFAULT 0, wip_capitalized_cents INTEGER NOT NULL DEFAULT 0, variance_cents INTEGER NOT NULL DEFAULT 0, settlement_status TEXT NOT NULL DEFAULT 'OPEN', updated_at TEXT NOT NULL, FOREIGN KEY(production_order_id) REFERENCES production_orders(id)`,
  },
  purchase_receipts: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, receipt_no VARCHAR(32) NOT NULL UNIQUE, purchase_order_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, receipt_date DATE NOT NULL, status VARCHAR(16) NOT NULL, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(purchase_order_id) REFERENCES purchase_orders(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, receipt_no TEXT NOT NULL UNIQUE, purchase_order_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, receipt_date TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(purchase_order_id) REFERENCES purchase_orders(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  purchase_receipt_lines: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, receipt_id BIGINT NOT NULL, purchase_order_line_id BIGINT NOT NULL, item_id BIGINT NOT NULL, received_quantity DECIMAL(18,3) NOT NULL, unit_cost_cents BIGINT NOT NULL, created_at DATETIME NOT NULL, FOREIGN KEY(receipt_id) REFERENCES purchase_receipts(id), FOREIGN KEY(purchase_order_line_id) REFERENCES purchase_order_lines(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, receipt_id INTEGER NOT NULL, purchase_order_line_id INTEGER NOT NULL, item_id INTEGER NOT NULL, received_quantity NUMERIC NOT NULL, unit_cost_cents INTEGER NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(receipt_id) REFERENCES purchase_receipts(id), FOREIGN KEY(purchase_order_line_id) REFERENCES purchase_order_lines(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
  },
  purchase_invoices: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, invoice_no VARCHAR(32) NOT NULL UNIQUE, supplier_id BIGINT NOT NULL, purchase_order_id BIGINT NOT NULL, supplier_invoice_no VARCHAR(64), invoice_date DATE NOT NULL, subtotal_cents BIGINT NOT NULL DEFAULT 0, tax_rate DECIMAL(6,3) NOT NULL DEFAULT 0, tax_amount_cents BIGINT NOT NULL DEFAULT 0, price_variance_cents BIGINT NOT NULL DEFAULT 0, amount_cents BIGINT NOT NULL, voucher_id BIGINT NOT NULL, status VARCHAR(16) NOT NULL, currency_code VARCHAR(3) NOT NULL DEFAULT 'CNY', exchange_rate DECIMAL(18,6) NOT NULL DEFAULT 1, foreign_amount_cents BIGINT NOT NULL DEFAULT 0, created_at DATETIME NOT NULL, FOREIGN KEY(supplier_id) REFERENCES suppliers(id), FOREIGN KEY(purchase_order_id) REFERENCES purchase_orders(id), FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_no TEXT NOT NULL UNIQUE, supplier_id INTEGER NOT NULL, purchase_order_id INTEGER NOT NULL, supplier_invoice_no TEXT, invoice_date TEXT NOT NULL, subtotal_cents INTEGER NOT NULL DEFAULT 0, tax_rate NUMERIC NOT NULL DEFAULT 0, tax_amount_cents INTEGER NOT NULL DEFAULT 0, price_variance_cents INTEGER NOT NULL DEFAULT 0, amount_cents INTEGER NOT NULL, voucher_id INTEGER NOT NULL, status TEXT NOT NULL, currency_code TEXT NOT NULL DEFAULT 'CNY', exchange_rate NUMERIC NOT NULL DEFAULT 1, foreign_amount_cents INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, FOREIGN KEY(supplier_id) REFERENCES suppliers(id), FOREIGN KEY(purchase_order_id) REFERENCES purchase_orders(id), FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
  },
  purchase_invoice_lines: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, invoice_id BIGINT NOT NULL, purchase_order_line_id BIGINT NOT NULL, invoiced_quantity DECIMAL(18,3) NOT NULL, unit_price_cents BIGINT NOT NULL, receipt_value_cents BIGINT NOT NULL, created_at DATETIME NOT NULL, FOREIGN KEY(invoice_id) REFERENCES purchase_invoices(id), FOREIGN KEY(purchase_order_line_id) REFERENCES purchase_order_lines(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id INTEGER NOT NULL, purchase_order_line_id INTEGER NOT NULL, invoiced_quantity NUMERIC NOT NULL, unit_price_cents INTEGER NOT NULL, receipt_value_cents INTEGER NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(invoice_id) REFERENCES purchase_invoices(id), FOREIGN KEY(purchase_order_line_id) REFERENCES purchase_order_lines(id)`,
  },
  sales_deliveries: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, delivery_no VARCHAR(32) NOT NULL UNIQUE, sales_order_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, delivery_date DATE NOT NULL, status VARCHAR(16) NOT NULL, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(sales_order_id) REFERENCES sales_orders(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, delivery_no TEXT NOT NULL UNIQUE, sales_order_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, delivery_date TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(sales_order_id) REFERENCES sales_orders(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  sales_delivery_lines: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, delivery_id BIGINT NOT NULL, sales_order_line_id BIGINT NOT NULL, item_id BIGINT NOT NULL, delivered_quantity DECIMAL(18,3) NOT NULL, unit_cost_cents BIGINT NOT NULL, created_at DATETIME NOT NULL, FOREIGN KEY(delivery_id) REFERENCES sales_deliveries(id), FOREIGN KEY(sales_order_line_id) REFERENCES sales_order_lines(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, delivery_id INTEGER NOT NULL, sales_order_line_id INTEGER NOT NULL, item_id INTEGER NOT NULL, delivered_quantity NUMERIC NOT NULL, unit_cost_cents INTEGER NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(delivery_id) REFERENCES sales_deliveries(id), FOREIGN KEY(sales_order_line_id) REFERENCES sales_order_lines(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
  },
  sales_invoices: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, invoice_no VARCHAR(32) NOT NULL UNIQUE, customer_id BIGINT NOT NULL, sales_order_id BIGINT NOT NULL, invoice_date DATE NOT NULL, subtotal_cents BIGINT NOT NULL DEFAULT 0, tax_rate DECIMAL(6,3) NOT NULL DEFAULT 0, tax_amount_cents BIGINT NOT NULL DEFAULT 0, tax_code_id BIGINT, amount_cents BIGINT NOT NULL, voucher_id BIGINT NOT NULL, status VARCHAR(16) NOT NULL, currency_code VARCHAR(3) NOT NULL DEFAULT 'CNY', exchange_rate DECIMAL(18,6) NOT NULL DEFAULT 1, foreign_amount_cents BIGINT NOT NULL DEFAULT 0, created_at DATETIME NOT NULL, FOREIGN KEY(customer_id) REFERENCES customers(id), FOREIGN KEY(sales_order_id) REFERENCES sales_orders(id), FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_no TEXT NOT NULL UNIQUE, customer_id INTEGER NOT NULL, sales_order_id INTEGER NOT NULL, invoice_date TEXT NOT NULL, subtotal_cents INTEGER NOT NULL DEFAULT 0, tax_rate NUMERIC NOT NULL DEFAULT 0, tax_amount_cents INTEGER NOT NULL DEFAULT 0, tax_code_id INTEGER, amount_cents INTEGER NOT NULL, voucher_id INTEGER NOT NULL, status TEXT NOT NULL, currency_code TEXT NOT NULL DEFAULT 'CNY', exchange_rate NUMERIC NOT NULL DEFAULT 1, foreign_amount_cents INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, FOREIGN KEY(customer_id) REFERENCES customers(id), FOREIGN KEY(sales_order_id) REFERENCES sales_orders(id), FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
  },
  sales_invoice_lines: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, invoice_id BIGINT NOT NULL, sales_order_line_id BIGINT NOT NULL, invoiced_quantity DECIMAL(18,3) NOT NULL, unit_price_cents BIGINT NOT NULL, tax_code_id BIGINT, tax_rate DECIMAL(6,3) NOT NULL DEFAULT 0, tax_amount_cents BIGINT NOT NULL DEFAULT 0, created_at DATETIME NOT NULL, FOREIGN KEY(invoice_id) REFERENCES sales_invoices(id), FOREIGN KEY(sales_order_line_id) REFERENCES sales_order_lines(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id INTEGER NOT NULL, sales_order_line_id INTEGER NOT NULL, invoiced_quantity NUMERIC NOT NULL, unit_price_cents INTEGER NOT NULL, tax_code_id INTEGER, tax_rate NUMERIC NOT NULL DEFAULT 0, tax_amount_cents INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, FOREIGN KEY(invoice_id) REFERENCES sales_invoices(id), FOREIGN KEY(sales_order_line_id) REFERENCES sales_order_lines(id)`,
  },
  subledger_items: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, party_type VARCHAR(16) NOT NULL, party_id BIGINT NOT NULL, document_type_code VARCHAR(16) NOT NULL, document_id BIGINT NOT NULL, voucher_id BIGINT NOT NULL, currency_code VARCHAR(3) NOT NULL DEFAULT 'CNY', original_amount_cents BIGINT NOT NULL, open_amount_cents BIGINT NOT NULL, due_date DATE NOT NULL, status VARCHAR(16) NOT NULL, exchange_rate DECIMAL(18,6) NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(party_type, document_type_code, document_id), FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, party_type TEXT NOT NULL, party_id INTEGER NOT NULL, document_type_code TEXT NOT NULL, document_id INTEGER NOT NULL, voucher_id INTEGER NOT NULL, currency_code TEXT NOT NULL DEFAULT 'CNY', original_amount_cents INTEGER NOT NULL, open_amount_cents INTEGER NOT NULL, due_date TEXT NOT NULL, status TEXT NOT NULL, exchange_rate NUMERIC NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(party_type, document_type_code, document_id), FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
  },
  cash_documents: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, cash_document_no VARCHAR(32) NOT NULL UNIQUE, direction VARCHAR(16) NOT NULL, party_type VARCHAR(16) NOT NULL, party_id BIGINT NOT NULL, bank_account_code VARCHAR(32) NOT NULL, amount_cents BIGINT NOT NULL, unapplied_amount_cents BIGINT NOT NULL DEFAULT 0, refunded_amount_cents BIGINT NOT NULL DEFAULT 0, refund_of_id BIGINT, transaction_date DATE NOT NULL, voucher_id BIGINT NOT NULL, status VARCHAR(16) NOT NULL, remark VARCHAR(255), created_at DATETIME NOT NULL, FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, cash_document_no TEXT NOT NULL UNIQUE, direction TEXT NOT NULL, party_type TEXT NOT NULL, party_id INTEGER NOT NULL, bank_account_code TEXT NOT NULL, amount_cents INTEGER NOT NULL, unapplied_amount_cents INTEGER NOT NULL DEFAULT 0, refunded_amount_cents INTEGER NOT NULL DEFAULT 0, refund_of_id INTEGER, transaction_date TEXT NOT NULL, voucher_id INTEGER NOT NULL, status TEXT NOT NULL, remark TEXT, created_at TEXT NOT NULL, FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
  },
  subledger_clearings: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, cash_document_id BIGINT NOT NULL, subledger_item_id BIGINT NOT NULL, amount_cents BIGINT NOT NULL, discount_cents BIGINT NOT NULL DEFAULT 0, created_at DATETIME NOT NULL, UNIQUE(cash_document_id, subledger_item_id), FOREIGN KEY(cash_document_id) REFERENCES cash_documents(id), FOREIGN KEY(subledger_item_id) REFERENCES subledger_items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, cash_document_id INTEGER NOT NULL, subledger_item_id INTEGER NOT NULL, amount_cents INTEGER NOT NULL, discount_cents INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, UNIQUE(cash_document_id, subledger_item_id), FOREIGN KEY(cash_document_id) REFERENCES cash_documents(id), FOREIGN KEY(subledger_item_id) REFERENCES subledger_items(id)`,
  },
  cost_allocation_rules: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, rule_code VARCHAR(32) NOT NULL UNIQUE, sender_cost_center_id BIGINT NOT NULL, receiver_cost_center_id BIGINT NOT NULL, allocation_basis VARCHAR(16) NOT NULL, allocation_percent_basis_points INT NOT NULL, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(sender_cost_center_id) REFERENCES cost_centers(id), FOREIGN KEY(receiver_cost_center_id) REFERENCES cost_centers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, rule_code TEXT NOT NULL UNIQUE, sender_cost_center_id INTEGER NOT NULL, receiver_cost_center_id INTEGER NOT NULL, allocation_basis TEXT NOT NULL, allocation_percent_basis_points INTEGER NOT NULL, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(sender_cost_center_id) REFERENCES cost_centers(id), FOREIGN KEY(receiver_cost_center_id) REFERENCES cost_centers(id)`,
  },
  cost_allocation_runs: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, run_no VARCHAR(32) NOT NULL UNIQUE, period_code VARCHAR(16) NOT NULL, status VARCHAR(16) NOT NULL, total_amount_cents BIGINT NOT NULL DEFAULT 0, created_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, run_no TEXT NOT NULL UNIQUE, period_code TEXT NOT NULL, status TEXT NOT NULL, total_amount_cents INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL`,
  },
  cost_allocation_lines: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, run_id BIGINT NOT NULL, rule_id BIGINT NOT NULL, account_code VARCHAR(32) NOT NULL, amount_cents BIGINT NOT NULL, voucher_id BIGINT NOT NULL, created_at DATETIME NOT NULL, FOREIGN KEY(run_id) REFERENCES cost_allocation_runs(id), FOREIGN KEY(rule_id) REFERENCES cost_allocation_rules(id), FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL, rule_id INTEGER NOT NULL, account_code TEXT NOT NULL, amount_cents INTEGER NOT NULL, voucher_id INTEGER NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(run_id) REFERENCES cost_allocation_runs(id), FOREIGN KEY(rule_id) REFERENCES cost_allocation_rules(id), FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
  },
  period_close_runs: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, run_no VARCHAR(32) NOT NULL UNIQUE, period_code VARCHAR(16) NOT NULL, status VARCHAR(16) NOT NULL, started_at DATETIME NOT NULL, completed_at DATETIME, created_at DATETIME NOT NULL, UNIQUE(period_code, run_no)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, run_no TEXT NOT NULL UNIQUE, period_code TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT NOT NULL, completed_at TEXT, created_at TEXT NOT NULL, UNIQUE(period_code, run_no)`,
  },
  period_close_steps: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, run_id BIGINT NOT NULL, step_code VARCHAR(32) NOT NULL, status VARCHAR(16) NOT NULL, result_json TEXT, created_at DATETIME NOT NULL, UNIQUE(run_id, step_code), FOREIGN KEY(run_id) REFERENCES period_close_runs(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL, step_code TEXT NOT NULL, status TEXT NOT NULL, result_json TEXT, created_at TEXT NOT NULL, UNIQUE(run_id, step_code), FOREIGN KEY(run_id) REFERENCES period_close_runs(id)`,
  },
  inspection_plans: {
    since: 'V003', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, plan_code VARCHAR(32) NOT NULL UNIQUE, plan_name VARCHAR(128) NOT NULL, item_id BIGINT NOT NULL, version INT NOT NULL DEFAULT 1, effective_from DATE, effective_to DATE, sampling_plan VARCHAR(16) NOT NULL DEFAULT 'FIXED', sample_percent DECIMAL(6,2) NOT NULL DEFAULT 0, review_required TINYINT NOT NULL DEFAULT 0, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, plan_code TEXT NOT NULL UNIQUE, plan_name TEXT NOT NULL, item_id INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1, effective_from TEXT, effective_to TEXT, sampling_plan TEXT NOT NULL DEFAULT 'FIXED', sample_percent NUMERIC NOT NULL DEFAULT 0, review_required INTEGER NOT NULL DEFAULT 0, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(item_id) REFERENCES items(id)`,
  },
  inspection_plan_characteristics: {
    since: 'V003', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, plan_id BIGINT NOT NULL, characteristic_code VARCHAR(32) NOT NULL, characteristic_name VARCHAR(128) NOT NULL, lower_limit DECIMAL(18,4), upper_limit DECIMAL(18,4), unit VARCHAR(16), sample_size INT NOT NULL DEFAULT 1, accept_number INT NOT NULL DEFAULT 0, sort_order INT NOT NULL DEFAULT 0, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(plan_id, characteristic_code), FOREIGN KEY(plan_id) REFERENCES inspection_plans(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, plan_id INTEGER NOT NULL, characteristic_code TEXT NOT NULL, characteristic_name TEXT NOT NULL, lower_limit NUMERIC, upper_limit NUMERIC, unit TEXT, sample_size INTEGER NOT NULL DEFAULT 1, accept_number INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(plan_id, characteristic_code), FOREIGN KEY(plan_id) REFERENCES inspection_plans(id)`,
  },
  inspection_lots: {
    since: 'V003', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, lot_no VARCHAR(32) NOT NULL UNIQUE, plan_id BIGINT NOT NULL, item_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, source_type VARCHAR(32) NOT NULL, source_id BIGINT NOT NULL, quantity DECIMAL(18,3) NOT NULL, business_date DATE, status VARCHAR(24) NOT NULL, decision VARCHAR(24), decision_reason VARCHAR(255), decided_at DATETIME, results_reviewed TINYINT NOT NULL DEFAULT 0, reviewed_by VARCHAR(64), reviewed_at DATETIME, review_note VARCHAR(255), created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(plan_id) REFERENCES inspection_plans(id), FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, lot_no TEXT NOT NULL UNIQUE, plan_id INTEGER NOT NULL, item_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, source_type TEXT NOT NULL, source_id INTEGER NOT NULL, quantity NUMERIC NOT NULL, business_date TEXT, status TEXT NOT NULL, decision TEXT, decision_reason TEXT, decided_at TEXT, results_reviewed INTEGER NOT NULL DEFAULT 0, reviewed_by TEXT, reviewed_at TEXT, review_note TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(plan_id) REFERENCES inspection_plans(id), FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  inspection_results: {
    since: 'V003', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, lot_id BIGINT NOT NULL, characteristic_id BIGINT NOT NULL, characteristic_name VARCHAR(128) NOT NULL, sample_no INT NOT NULL DEFAULT 1, measured_value DECIMAL(18,4) NOT NULL, lower_limit DECIMAL(18,4), upper_limit DECIMAL(18,4), result_status VARCHAR(16) NOT NULL, remark VARCHAR(255), recorded_at DATETIME NOT NULL, created_at DATETIME NOT NULL, FOREIGN KEY(lot_id) REFERENCES inspection_lots(id), FOREIGN KEY(characteristic_id) REFERENCES inspection_plan_characteristics(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, lot_id INTEGER NOT NULL, characteristic_id INTEGER NOT NULL, characteristic_name TEXT NOT NULL, sample_no INTEGER NOT NULL DEFAULT 1, measured_value NUMERIC NOT NULL, lower_limit NUMERIC, upper_limit NUMERIC, result_status TEXT NOT NULL, remark TEXT, recorded_at TEXT NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(lot_id) REFERENCES inspection_lots(id), FOREIGN KEY(characteristic_id) REFERENCES inspection_plan_characteristics(id)`,
  },
  quality_nonconformances: {
    since: 'V003', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, ncr_no VARCHAR(32) NOT NULL UNIQUE, lot_id BIGINT NOT NULL, item_id BIGINT NOT NULL, supplier_id BIGINT, severity VARCHAR(16) NOT NULL, disposition VARCHAR(24), description VARCHAR(255) NOT NULL, quantity DECIMAL(18,3) NOT NULL, status VARCHAR(24) NOT NULL, containment VARCHAR(255), root_cause VARCHAR(255), corrective_action VARCHAR(255), preventive_action VARCHAR(255), owner VARCHAR(64), due_date DATE, verification_result VARCHAR(255), closed_at DATETIME, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(lot_id) REFERENCES inspection_lots(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, ncr_no TEXT NOT NULL UNIQUE, lot_id INTEGER NOT NULL, item_id INTEGER NOT NULL, supplier_id INTEGER, severity TEXT NOT NULL, disposition TEXT, description TEXT NOT NULL, quantity NUMERIC NOT NULL, status TEXT NOT NULL, containment TEXT, root_cause TEXT, corrective_action TEXT, preventive_action TEXT, owner TEXT, due_date TEXT, verification_result TEXT, closed_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(lot_id) REFERENCES inspection_lots(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
  },
  purchase_requisitions: {
    since: 'V003', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, pr_no VARCHAR(32) NOT NULL UNIQUE, item_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, quantity DECIMAL(18,3) NOT NULL, converted_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, estimated_price_cents BIGINT NOT NULL DEFAULT 0, required_date DATE NOT NULL, status VARCHAR(16) NOT NULL, approval_status VARCHAR(16) NOT NULL DEFAULT 'PENDING', approved_by VARCHAR(64), approved_at DATETIME, reject_reason VARCHAR(255), source_type VARCHAR(24) NOT NULL DEFAULT 'MANUAL', source_run_id BIGINT, source_proposal_id BIGINT, converted_po_id BIGINT, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, pr_no TEXT NOT NULL UNIQUE, item_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, quantity NUMERIC NOT NULL, converted_quantity NUMERIC NOT NULL DEFAULT 0, estimated_price_cents INTEGER NOT NULL DEFAULT 0, required_date TEXT NOT NULL, status TEXT NOT NULL, approval_status TEXT NOT NULL DEFAULT 'PENDING', approved_by TEXT, approved_at TEXT, reject_reason TEXT, source_type TEXT NOT NULL DEFAULT 'MANUAL', source_run_id INTEGER, source_proposal_id INTEGER, converted_po_id INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  planned_independent_requirements: {
    since: 'V003', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, item_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, quantity DECIMAL(18,3) NOT NULL, requirement_date DATE NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'OPEN', remark VARCHAR(255), created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, quantity NUMERIC NOT NULL, requirement_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'OPEN', remark TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  mrp_runs: {
    since: 'V003', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, run_no VARCHAR(32) NOT NULL UNIQUE, horizon_start DATE NOT NULL, horizon_end DATE NOT NULL, warehouse_id BIGINT, algorithm_version VARCHAR(16) NOT NULL, input_hash VARCHAR(64) NOT NULL, status VARCHAR(16) NOT NULL, time_fence_days INT NOT NULL DEFAULT 0, summary_json TEXT, forecast_consumption_strategy VARCHAR(16) NOT NULL DEFAULT 'NEAREST', finite_capacity TINYINT NOT NULL DEFAULT 0, started_at DATETIME NOT NULL, completed_at DATETIME, created_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, run_no TEXT NOT NULL UNIQUE, horizon_start TEXT NOT NULL, horizon_end TEXT NOT NULL, warehouse_id INTEGER, algorithm_version TEXT NOT NULL, input_hash TEXT NOT NULL, status TEXT NOT NULL, time_fence_days INTEGER NOT NULL DEFAULT 0, summary_json TEXT, forecast_consumption_strategy TEXT NOT NULL DEFAULT 'NEAREST', finite_capacity INTEGER NOT NULL DEFAULT 0, started_at TEXT NOT NULL, completed_at TEXT, created_at TEXT NOT NULL`,
  },
  mrp_elements: {
    since: 'V003', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, run_id BIGINT NOT NULL, item_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, element_type VARCHAR(32) NOT NULL, direction VARCHAR(8) NOT NULL, quantity DECIMAL(18,3) NOT NULL, due_date DATE NOT NULL, source_type VARCHAR(32), source_id BIGINT, included_flag TINYINT NOT NULL DEFAULT 1, reason VARCHAR(128), created_at DATETIME NOT NULL, FOREIGN KEY(run_id) REFERENCES mrp_runs(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL, item_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, element_type TEXT NOT NULL, direction TEXT NOT NULL, quantity NUMERIC NOT NULL, due_date TEXT NOT NULL, source_type TEXT, source_id INTEGER, included_flag INTEGER NOT NULL DEFAULT 1, reason TEXT, created_at TEXT NOT NULL, FOREIGN KEY(run_id) REFERENCES mrp_runs(id)`,
  },
  mrp_proposals: {
    since: 'V003', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, run_id BIGINT NOT NULL, proposal_type VARCHAR(24) NOT NULL, item_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, source_warehouse_id BIGINT, quantity DECIMAL(18,3) NOT NULL, unit VARCHAR(16) NOT NULL, release_date DATE NOT NULL, receipt_date DATE NOT NULL, status VARCHAR(16) NOT NULL, feasible_flag TINYINT NOT NULL DEFAULT 1, exception_code VARCHAR(32), reason VARCHAR(255), covered_json TEXT, converted_document_type VARCHAR(32), converted_document_id BIGINT, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(run_id) REFERENCES mrp_runs(id), FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL, proposal_type TEXT NOT NULL, item_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, source_warehouse_id INTEGER, quantity NUMERIC NOT NULL, unit TEXT NOT NULL, release_date TEXT NOT NULL, receipt_date TEXT NOT NULL, status TEXT NOT NULL, feasible_flag INTEGER NOT NULL DEFAULT 1, exception_code TEXT, reason TEXT, covered_json TEXT, converted_document_type TEXT, converted_document_id INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(run_id) REFERENCES mrp_runs(id), FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  mrp_bucket_traces: {
    since: 'V003', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, run_id BIGINT NOT NULL, item_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, bucket_date DATE NOT NULL, demand DECIMAL(18,3) NOT NULL DEFAULT 0, supply DECIMAL(18,3) NOT NULL DEFAULT 0, available_before DECIMAL(18,3) NOT NULL DEFAULT 0, planned_receipt DECIMAL(18,3) NOT NULL DEFAULT 0, projected_available DECIMAL(18,3) NOT NULL DEFAULT 0, shortage DECIMAL(18,3) NOT NULL DEFAULT 0, created_at DATETIME NOT NULL, FOREIGN KEY(run_id) REFERENCES mrp_runs(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL, item_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, bucket_date TEXT NOT NULL, demand NUMERIC NOT NULL DEFAULT 0, supply NUMERIC NOT NULL DEFAULT 0, available_before NUMERIC NOT NULL DEFAULT 0, planned_receipt NUMERIC NOT NULL DEFAULT 0, projected_available NUMERIC NOT NULL DEFAULT 0, shortage NUMERIC NOT NULL DEFAULT 0, created_at TEXT NOT NULL, FOREIGN KEY(run_id) REFERENCES mrp_runs(id)`,
  },
  purchase_requisition_conversions: {
    since: 'V005', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, requisition_id BIGINT NOT NULL, purchase_order_id BIGINT NOT NULL, quantity DECIMAL(18,3) NOT NULL, created_at DATETIME NOT NULL, FOREIGN KEY(requisition_id) REFERENCES purchase_requisitions(id), FOREIGN KEY(purchase_order_id) REFERENCES purchase_orders(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, requisition_id INTEGER NOT NULL, purchase_order_id INTEGER NOT NULL, quantity NUMERIC NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(requisition_id) REFERENCES purchase_requisitions(id), FOREIGN KEY(purchase_order_id) REFERENCES purchase_orders(id)`,
  },
  purchase_rfqs: {
    since: 'V005', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, rfq_no VARCHAR(32) NOT NULL UNIQUE, item_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, quantity DECIMAL(18,3) NOT NULL, required_date DATE NOT NULL, status VARCHAR(16) NOT NULL, award_reason VARCHAR(255), awarded_quote_id BIGINT, purchase_order_id BIGINT, remark VARCHAR(255), created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, rfq_no TEXT NOT NULL UNIQUE, item_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, quantity NUMERIC NOT NULL, required_date TEXT NOT NULL, status TEXT NOT NULL, award_reason TEXT, awarded_quote_id INTEGER, purchase_order_id INTEGER, remark TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  purchase_quotes: {
    since: 'V005', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, rfq_id BIGINT NOT NULL, supplier_id BIGINT NOT NULL, unit_price_cents BIGINT NOT NULL, currency_code VARCHAR(3) NOT NULL DEFAULT 'CNY', lead_time_days INT NOT NULL DEFAULT 0, min_order_qty DECIMAL(18,3) NOT NULL DEFAULT 0, tax_rate DECIMAL(6,3) NOT NULL DEFAULT 0, valid_until DATE, remark VARCHAR(255), status VARCHAR(16) NOT NULL DEFAULT 'SUBMITTED', created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(rfq_id) REFERENCES purchase_rfqs(id), FOREIGN KEY(supplier_id) REFERENCES suppliers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, rfq_id INTEGER NOT NULL, supplier_id INTEGER NOT NULL, unit_price_cents INTEGER NOT NULL, currency_code TEXT NOT NULL DEFAULT 'CNY', lead_time_days INTEGER NOT NULL DEFAULT 0, min_order_qty NUMERIC NOT NULL DEFAULT 0, tax_rate NUMERIC NOT NULL DEFAULT 0, valid_until TEXT, remark TEXT, status TEXT NOT NULL DEFAULT 'SUBMITTED', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(rfq_id) REFERENCES purchase_rfqs(id), FOREIGN KEY(supplier_id) REFERENCES suppliers(id)`,
  },
  purchase_contracts: {
    since: 'V005', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, contract_no VARCHAR(32) NOT NULL UNIQUE, supplier_id BIGINT NOT NULL, start_date DATE NOT NULL, end_date DATE NOT NULL, total_amount_cents BIGINT NOT NULL DEFAULT 0, called_amount_cents BIGINT NOT NULL DEFAULT 0, status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE', remark VARCHAR(255), created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(supplier_id) REFERENCES suppliers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, contract_no TEXT NOT NULL UNIQUE, supplier_id INTEGER NOT NULL, start_date TEXT NOT NULL, end_date TEXT NOT NULL, total_amount_cents INTEGER NOT NULL DEFAULT 0, called_amount_cents INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'ACTIVE', remark TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(supplier_id) REFERENCES suppliers(id)`,
  },
  purchase_contract_lines: {
    since: 'V005', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, contract_id BIGINT NOT NULL, item_id BIGINT NOT NULL, unit_price_cents BIGINT NOT NULL, max_quantity DECIMAL(18,3) NOT NULL, called_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(contract_id, item_id), FOREIGN KEY(contract_id) REFERENCES purchase_contracts(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, contract_id INTEGER NOT NULL, item_id INTEGER NOT NULL, unit_price_cents INTEGER NOT NULL, max_quantity NUMERIC NOT NULL, called_quantity NUMERIC NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(contract_id, item_id), FOREIGN KEY(contract_id) REFERENCES purchase_contracts(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
  },
  purchase_invoice_holds: {
    since: 'V005', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, hold_no VARCHAR(32) NOT NULL UNIQUE, supplier_id BIGINT NOT NULL, purchase_order_id BIGINT NOT NULL, supplier_invoice_no VARCHAR(64) NOT NULL, invoice_date DATE NOT NULL, subtotal_cents BIGINT NOT NULL, tax_rate DECIMAL(6,3) NOT NULL DEFAULT 0, tax_amount_cents BIGINT NOT NULL DEFAULT 0, amount_cents BIGINT NOT NULL, received_value_cents BIGINT NOT NULL DEFAULT 0, price_variance_cents BIGINT NOT NULL DEFAULT 0, lines_json TEXT NOT NULL, freeze_reason VARCHAR(255) NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'FROZEN', invoice_id BIGINT, decision_note VARCHAR(255), decided_at DATETIME, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(supplier_id) REFERENCES suppliers(id), FOREIGN KEY(purchase_order_id) REFERENCES purchase_orders(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, hold_no TEXT NOT NULL UNIQUE, supplier_id INTEGER NOT NULL, purchase_order_id INTEGER NOT NULL, supplier_invoice_no TEXT NOT NULL, invoice_date TEXT NOT NULL, subtotal_cents INTEGER NOT NULL, tax_rate NUMERIC NOT NULL DEFAULT 0, tax_amount_cents INTEGER NOT NULL DEFAULT 0, amount_cents INTEGER NOT NULL, received_value_cents INTEGER NOT NULL DEFAULT 0, price_variance_cents INTEGER NOT NULL DEFAULT 0, lines_json TEXT NOT NULL, freeze_reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'FROZEN', invoice_id INTEGER, decision_note TEXT, decided_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(supplier_id) REFERENCES suppliers(id), FOREIGN KEY(purchase_order_id) REFERENCES purchase_orders(id)`,
  },
  sales_price_conditions: {
    since: 'V005', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, customer_id BIGINT, item_id BIGINT NOT NULL, min_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, unit_price_cents BIGINT NOT NULL, valid_from DATE, valid_to DATE, active_flag TINYINT NOT NULL DEFAULT 1, remark VARCHAR(255), created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(customer_id) REFERENCES customers(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER, item_id INTEGER NOT NULL, min_quantity NUMERIC NOT NULL DEFAULT 0, unit_price_cents INTEGER NOT NULL, valid_from TEXT, valid_to TEXT, active_flag INTEGER NOT NULL DEFAULT 1, remark TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(customer_id) REFERENCES customers(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
  },
  sales_returns: {
    since: 'V005', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, return_no VARCHAR(32) NOT NULL UNIQUE, sales_order_id BIGINT NOT NULL, customer_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, return_date DATE NOT NULL, reason VARCHAR(255) NOT NULL, status VARCHAR(16) NOT NULL, total_value_cents BIGINT NOT NULL DEFAULT 0, cost_value_cents BIGINT NOT NULL DEFAULT 0, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(sales_order_id) REFERENCES sales_orders(id), FOREIGN KEY(customer_id) REFERENCES customers(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, return_no TEXT NOT NULL UNIQUE, sales_order_id INTEGER NOT NULL, customer_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, return_date TEXT NOT NULL, reason TEXT NOT NULL, status TEXT NOT NULL, total_value_cents INTEGER NOT NULL DEFAULT 0, cost_value_cents INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(sales_order_id) REFERENCES sales_orders(id), FOREIGN KEY(customer_id) REFERENCES customers(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  sales_return_lines: {
    since: 'V005', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, return_id BIGINT NOT NULL, sales_order_line_id BIGINT NOT NULL, item_id BIGINT NOT NULL, returned_quantity DECIMAL(18,3) NOT NULL, unit_price_cents BIGINT NOT NULL, unit_cost_cents BIGINT NOT NULL, created_at DATETIME NOT NULL, FOREIGN KEY(return_id) REFERENCES sales_returns(id), FOREIGN KEY(sales_order_line_id) REFERENCES sales_order_lines(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, return_id INTEGER NOT NULL, sales_order_line_id INTEGER NOT NULL, item_id INTEGER NOT NULL, returned_quantity NUMERIC NOT NULL, unit_price_cents INTEGER NOT NULL, unit_cost_cents INTEGER NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(return_id) REFERENCES sales_returns(id), FOREIGN KEY(sales_order_line_id) REFERENCES sales_order_lines(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
  },
  sales_credit_memos: {
    since: 'V005', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, memo_no VARCHAR(32) NOT NULL UNIQUE, return_id BIGINT NOT NULL UNIQUE, customer_id BIGINT NOT NULL, sales_order_id BIGINT NOT NULL, memo_date DATE NOT NULL, amount_cents BIGINT NOT NULL, applied_amount_cents BIGINT NOT NULL DEFAULT 0, unapplied_amount_cents BIGINT NOT NULL DEFAULT 0, voucher_id BIGINT NOT NULL, status VARCHAR(16) NOT NULL, reason VARCHAR(255), created_at DATETIME NOT NULL, FOREIGN KEY(return_id) REFERENCES sales_returns(id), FOREIGN KEY(customer_id) REFERENCES customers(id), FOREIGN KEY(sales_order_id) REFERENCES sales_orders(id), FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, memo_no TEXT NOT NULL UNIQUE, return_id INTEGER NOT NULL UNIQUE, customer_id INTEGER NOT NULL, sales_order_id INTEGER NOT NULL, memo_date TEXT NOT NULL, amount_cents INTEGER NOT NULL, applied_amount_cents INTEGER NOT NULL DEFAULT 0, unapplied_amount_cents INTEGER NOT NULL DEFAULT 0, voucher_id INTEGER NOT NULL, status TEXT NOT NULL, reason TEXT, created_at TEXT NOT NULL, FOREIGN KEY(return_id) REFERENCES sales_returns(id), FOREIGN KEY(customer_id) REFERENCES customers(id), FOREIGN KEY(sales_order_id) REFERENCES sales_orders(id), FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
  },
  credit_memo_allocations: {
    since: 'V005', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, credit_memo_id BIGINT NOT NULL, subledger_item_id BIGINT NOT NULL, sales_invoice_id BIGINT, allocation_source VARCHAR(24) NOT NULL DEFAULT 'ORIGINAL_INVOICE', amount_cents BIGINT NOT NULL, created_at DATETIME NOT NULL, FOREIGN KEY(credit_memo_id) REFERENCES sales_credit_memos(id), FOREIGN KEY(subledger_item_id) REFERENCES subledger_items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, credit_memo_id INTEGER NOT NULL, subledger_item_id INTEGER NOT NULL, sales_invoice_id INTEGER, allocation_source TEXT NOT NULL DEFAULT 'ORIGINAL_INVOICE', amount_cents INTEGER NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(credit_memo_id) REFERENCES sales_credit_memos(id), FOREIGN KEY(subledger_item_id) REFERENCES subledger_items(id)`,
  },
  quality_capas: {
    since: 'V005', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, capa_no VARCHAR(32) NOT NULL UNIQUE, ncr_id BIGINT, capa_type VARCHAR(16) NOT NULL, title VARCHAR(255) NOT NULL, description VARCHAR(500), root_cause VARCHAR(500), owner VARCHAR(64), due_date DATE, status VARCHAR(16) NOT NULL DEFAULT 'OPEN', effectiveness_check VARCHAR(500), verified_at DATETIME, closed_at DATETIME, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(ncr_id) REFERENCES quality_nonconformances(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, capa_no TEXT NOT NULL UNIQUE, ncr_id INTEGER, capa_type TEXT NOT NULL, title TEXT NOT NULL, description TEXT, root_cause TEXT, owner TEXT, due_date TEXT, status TEXT NOT NULL DEFAULT 'OPEN', effectiveness_check TEXT, verified_at TEXT, closed_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(ncr_id) REFERENCES quality_nonconformances(id)`,
  },
  quality_capa_actions: {
    since: 'V005', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, capa_id BIGINT NOT NULL, action_description VARCHAR(500) NOT NULL, responsible VARCHAR(64), due_date DATE, status VARCHAR(16) NOT NULL DEFAULT 'OPEN', evidence VARCHAR(500), completed_at DATETIME, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(capa_id) REFERENCES quality_capas(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, capa_id INTEGER NOT NULL, action_description TEXT NOT NULL, responsible TEXT, due_date TEXT, status TEXT NOT NULL DEFAULT 'OPEN', evidence TEXT, completed_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(capa_id) REFERENCES quality_capas(id)`,
  },
  // ---- V007: warehouse execution, shop floor control and MRP deepening (v0.6.0) ----
  warehouse_locations: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, warehouse_id BIGINT NOT NULL, code VARCHAR(32) NOT NULL, name VARCHAR(128) NOT NULL, location_type VARCHAR(16) NOT NULL DEFAULT 'STORAGE', active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(warehouse_id, code), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, warehouse_id INTEGER NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL, location_type TEXT NOT NULL DEFAULT 'STORAGE', active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(warehouse_id, code), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  warehouse_waves: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, wave_no VARCHAR(32) NOT NULL UNIQUE, status VARCHAR(16) NOT NULL, remark VARCHAR(255), created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, wave_no TEXT NOT NULL UNIQUE, status TEXT NOT NULL, remark TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  warehouse_tasks: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, task_no VARCHAR(32) NOT NULL UNIQUE, task_type VARCHAR(16) NOT NULL, status VARCHAR(16) NOT NULL, warehouse_id BIGINT NOT NULL, item_id BIGINT NOT NULL, quantity DECIMAL(18,3) NOT NULL, from_location_id BIGINT, to_location_id BIGINT, batch_no VARCHAR(64), expiry_date DATE, source_type VARCHAR(32), source_id BIGINT, wave_id BIGINT, created_by VARCHAR(64), completed_at DATETIME, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(warehouse_id) REFERENCES warehouses(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, task_no TEXT NOT NULL UNIQUE, task_type TEXT NOT NULL, status TEXT NOT NULL, warehouse_id INTEGER NOT NULL, item_id INTEGER NOT NULL, quantity NUMERIC NOT NULL, from_location_id INTEGER, to_location_id INTEGER, batch_no TEXT, expiry_date TEXT, source_type TEXT, source_id INTEGER, wave_id INTEGER, created_by TEXT, completed_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(warehouse_id) REFERENCES warehouses(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
  },
  inventory_batches: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, item_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, location_id BIGINT, batch_no VARCHAR(64) NOT NULL DEFAULT '', expiry_date DATE, quantity DECIMAL(18,3) NOT NULL DEFAULT 0, quality_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, blocked_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, received_date DATE, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, location_id INTEGER, batch_no TEXT NOT NULL DEFAULT '', expiry_date TEXT, quantity NUMERIC NOT NULL DEFAULT 0, quality_quantity NUMERIC NOT NULL DEFAULT 0, blocked_quantity NUMERIC NOT NULL DEFAULT 0, received_date TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  stock_transfers: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, transfer_no VARCHAR(32) NOT NULL UNIQUE, item_id BIGINT NOT NULL, quantity DECIMAL(18,3) NOT NULL, from_warehouse_id BIGINT NOT NULL, to_warehouse_id BIGINT NOT NULL, from_location_id BIGINT, to_location_id BIGINT, batch_no VARCHAR(64), expiry_date DATE, expected_date DATE, status VARCHAR(16) NOT NULL, unit_cost_cents BIGINT NOT NULL DEFAULT 0, remark VARCHAR(255), shipped_at DATETIME, received_at DATETIME, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(from_warehouse_id) REFERENCES warehouses(id), FOREIGN KEY(to_warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, transfer_no TEXT NOT NULL UNIQUE, item_id INTEGER NOT NULL, quantity NUMERIC NOT NULL, from_warehouse_id INTEGER NOT NULL, to_warehouse_id INTEGER NOT NULL, from_location_id INTEGER, to_location_id INTEGER, batch_no TEXT, expiry_date TEXT, expected_date TEXT, status TEXT NOT NULL, unit_cost_cents INTEGER NOT NULL DEFAULT 0, remark TEXT, shipped_at TEXT, received_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(from_warehouse_id) REFERENCES warehouses(id), FOREIGN KEY(to_warehouse_id) REFERENCES warehouses(id)`,
  },
  cycle_counts: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, count_no VARCHAR(32) NOT NULL UNIQUE, warehouse_id BIGINT NOT NULL, location_id BIGINT, item_id BIGINT NOT NULL, batch_no VARCHAR(64), system_quantity DECIMAL(18,3) NOT NULL, counted_quantity DECIMAL(18,3), variance_quantity DECIMAL(18,3), status VARCHAR(16) NOT NULL, voucher_id BIGINT, posted_at DATETIME, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, count_no TEXT NOT NULL UNIQUE, warehouse_id INTEGER NOT NULL, location_id INTEGER, item_id INTEGER NOT NULL, batch_no TEXT, system_quantity NUMERIC NOT NULL, counted_quantity NUMERIC, variance_quantity NUMERIC, status TEXT NOT NULL, voucher_id INTEGER, posted_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  stock_serials: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, item_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, serial_no VARCHAR(64) NOT NULL, batch_no VARCHAR(64), status VARCHAR(16) NOT NULL DEFAULT 'IN_STOCK', created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(item_id, serial_no), FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, serial_no TEXT NOT NULL, batch_no TEXT, status TEXT NOT NULL DEFAULT 'IN_STOCK', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(item_id, serial_no), FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  production_operations: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, production_order_id BIGINT NOT NULL, routing_id BIGINT NOT NULL, sequence_no INT NOT NULL, operation_code VARCHAR(32) NOT NULL, operation_name VARCHAR(128) NOT NULL, work_center_id BIGINT NOT NULL, planned_quantity DECIMAL(18,3) NOT NULL, confirmed_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, completed_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, status VARCHAR(24) NOT NULL DEFAULT 'PENDING', shift_code VARCHAR(16) NOT NULL DEFAULT 'DAY', scheduled_start_date DATE, scheduled_end_date DATE, scheduled_minutes INT NOT NULL DEFAULT 0, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(production_order_id, routing_id), FOREIGN KEY(production_order_id) REFERENCES production_orders(id), FOREIGN KEY(routing_id) REFERENCES product_routings(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, production_order_id INTEGER NOT NULL, routing_id INTEGER NOT NULL, sequence_no INTEGER NOT NULL, operation_code TEXT NOT NULL, operation_name TEXT NOT NULL, work_center_id INTEGER NOT NULL, planned_quantity NUMERIC NOT NULL, confirmed_quantity NUMERIC NOT NULL DEFAULT 0, completed_quantity NUMERIC NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'PENDING', shift_code TEXT NOT NULL DEFAULT 'DAY', scheduled_start_date TEXT, scheduled_end_date TEXT, scheduled_minutes INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(production_order_id, routing_id), FOREIGN KEY(production_order_id) REFERENCES production_orders(id), FOREIGN KEY(routing_id) REFERENCES product_routings(id)`,
  },
  production_material_issues: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, production_order_id BIGINT NOT NULL, item_id BIGINT NOT NULL, quantity DECIMAL(18,3) NOT NULL, direction VARCHAR(8) NOT NULL, unit_cost_cents BIGINT NOT NULL, issue_date DATE NOT NULL, source_type VARCHAR(16) NOT NULL DEFAULT 'MANUAL', created_at DATETIME NOT NULL, FOREIGN KEY(production_order_id) REFERENCES production_orders(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, production_order_id INTEGER NOT NULL, item_id INTEGER NOT NULL, quantity NUMERIC NOT NULL, direction TEXT NOT NULL, unit_cost_cents INTEGER NOT NULL, issue_date TEXT NOT NULL, source_type TEXT NOT NULL DEFAULT 'MANUAL', created_at TEXT NOT NULL, FOREIGN KEY(production_order_id) REFERENCES production_orders(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
  },
  production_scraps: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, production_order_id BIGINT NOT NULL, operation_id BIGINT, item_id BIGINT NOT NULL, quantity DECIMAL(18,3) NOT NULL, reason VARCHAR(255) NOT NULL, cost_cents BIGINT NOT NULL DEFAULT 0, scrap_date DATE NOT NULL, created_at DATETIME NOT NULL, FOREIGN KEY(production_order_id) REFERENCES production_orders(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, production_order_id INTEGER NOT NULL, operation_id INTEGER, item_id INTEGER NOT NULL, quantity NUMERIC NOT NULL, reason TEXT NOT NULL, cost_cents INTEGER NOT NULL DEFAULT 0, scrap_date TEXT NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(production_order_id) REFERENCES production_orders(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
  },
  work_calendar: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, calendar_date DATE NOT NULL UNIQUE, is_workday TINYINT NOT NULL DEFAULT 1, capacity_minutes INT NOT NULL DEFAULT 0, remark VARCHAR(255), created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, calendar_date TEXT NOT NULL UNIQUE, is_workday INTEGER NOT NULL DEFAULT 1, capacity_minutes INTEGER NOT NULL DEFAULT 0, remark TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  demand_forecasts: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, item_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, forecast_date DATE NOT NULL, quantity DECIMAL(18,3) NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'OPEN', remark VARCHAR(255), forecast_version VARCHAR(32) NOT NULL DEFAULT 'BASELINE', created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, forecast_date TEXT NOT NULL, quantity NUMERIC NOT NULL, status TEXT NOT NULL DEFAULT 'OPEN', remark TEXT, forecast_version TEXT NOT NULL DEFAULT 'BASELINE', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  atp_reservations: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, sales_order_id BIGINT NOT NULL, sales_order_line_id BIGINT NOT NULL, item_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, quantity DECIMAL(18,3) NOT NULL, demand_date DATE NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE', created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(sales_order_line_id), FOREIGN KEY(sales_order_id) REFERENCES sales_orders(id), FOREIGN KEY(sales_order_line_id) REFERENCES sales_order_lines(id), FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, sales_order_id INTEGER NOT NULL, sales_order_line_id INTEGER NOT NULL, item_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, quantity NUMERIC NOT NULL, demand_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ACTIVE', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(sales_order_line_id), FOREIGN KEY(sales_order_id) REFERENCES sales_orders(id), FOREIGN KEY(sales_order_line_id) REFERENCES sales_order_lines(id), FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  supplier_returns: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, return_no VARCHAR(32) NOT NULL UNIQUE, supplier_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, inspection_lot_id BIGINT, reason VARCHAR(255) NOT NULL, return_date DATE NOT NULL, status VARCHAR(16) NOT NULL, total_cost_cents BIGINT NOT NULL DEFAULT 0, voucher_id BIGINT, purchase_invoice_id BIGINT, replacement_order_id BIGINT, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(supplier_id) REFERENCES suppliers(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, return_no TEXT NOT NULL UNIQUE, supplier_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, inspection_lot_id INTEGER, reason TEXT NOT NULL, return_date TEXT NOT NULL, status TEXT NOT NULL, total_cost_cents INTEGER NOT NULL DEFAULT 0, voucher_id INTEGER, purchase_invoice_id INTEGER, replacement_order_id INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(supplier_id) REFERENCES suppliers(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  supplier_return_lines: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, return_id BIGINT NOT NULL, item_id BIGINT NOT NULL, quantity DECIMAL(18,3) NOT NULL, unit_cost_cents BIGINT NOT NULL, batch_no VARCHAR(64), created_at DATETIME NOT NULL, FOREIGN KEY(return_id) REFERENCES supplier_returns(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, return_id INTEGER NOT NULL, item_id INTEGER NOT NULL, quantity NUMERIC NOT NULL, unit_cost_cents INTEGER NOT NULL, batch_no TEXT, created_at TEXT NOT NULL, FOREIGN KEY(return_id) REFERENCES supplier_returns(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
  },
  // ---- V007: finance deepening and platform governance (v0.6.0) ----
  companies: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, code VARCHAR(32) NOT NULL UNIQUE, name VARCHAR(128) NOT NULL, tax_no VARCHAR(64), base_currency_code VARCHAR(3) NOT NULL DEFAULT 'CNY', active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, tax_no TEXT, base_currency_code TEXT NOT NULL DEFAULT 'CNY', active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  org_units: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, company_id BIGINT NOT NULL, code VARCHAR(32) NOT NULL UNIQUE, name VARCHAR(128) NOT NULL, parent_id BIGINT, org_type VARCHAR(16) NOT NULL DEFAULT 'DEPARTMENT', active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(company_id) REFERENCES companies(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER NOT NULL, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, parent_id INTEGER, org_type TEXT NOT NULL DEFAULT 'DEPARTMENT', active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(company_id) REFERENCES companies(id)`,
  },
  ledgers: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, code VARCHAR(32) NOT NULL UNIQUE, name VARCHAR(128) NOT NULL, company_id BIGINT NOT NULL, currency_code VARCHAR(3) NOT NULL DEFAULT 'CNY', ledger_type VARCHAR(16) NOT NULL DEFAULT 'PRIMARY', active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(company_id) REFERENCES companies(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, company_id INTEGER NOT NULL, currency_code TEXT NOT NULL DEFAULT 'CNY', ledger_type TEXT NOT NULL DEFAULT 'PRIMARY', active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(company_id) REFERENCES companies(id)`,
  },
  currencies: {
    since: 'V007', sql: `code VARCHAR(3) PRIMARY KEY, name VARCHAR(64) NOT NULL, symbol VARCHAR(8), decimal_places INT NOT NULL DEFAULT 2, is_base TINYINT NOT NULL DEFAULT 0, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `code TEXT PRIMARY KEY, name TEXT NOT NULL, symbol TEXT, decimal_places INTEGER NOT NULL DEFAULT 2, is_base INTEGER NOT NULL DEFAULT 0, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  exchange_rates: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, from_currency VARCHAR(3) NOT NULL, to_currency VARCHAR(3) NOT NULL, rate DECIMAL(18,6) NOT NULL, effective_date DATE NOT NULL, created_by VARCHAR(64), created_at DATETIME NOT NULL, UNIQUE(from_currency, to_currency, effective_date)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, from_currency TEXT NOT NULL, to_currency TEXT NOT NULL, rate NUMERIC NOT NULL, effective_date TEXT NOT NULL, created_by TEXT, created_at TEXT NOT NULL, UNIQUE(from_currency, to_currency, effective_date)`,
  },
  tax_codes: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, code VARCHAR(32) NOT NULL UNIQUE, name VARCHAR(128) NOT NULL, tax_type VARCHAR(16) NOT NULL DEFAULT 'OUTPUT', rate_percent DECIMAL(6,2) NOT NULL DEFAULT 0, tax_account_code VARCHAR(16), active_flag TINYINT NOT NULL DEFAULT 1, effective_from DATE, effective_to DATE, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, tax_type TEXT NOT NULL DEFAULT 'OUTPUT', rate_percent NUMERIC NOT NULL DEFAULT 0, tax_account_code TEXT, active_flag INTEGER NOT NULL DEFAULT 1, effective_from TEXT, effective_to TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  payment_proposals: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, proposal_no VARCHAR(32) NOT NULL UNIQUE, supplier_id BIGINT NOT NULL, proposal_date DATE NOT NULL, currency_code VARCHAR(3) NOT NULL DEFAULT 'CNY', bank_account_code VARCHAR(32) NOT NULL DEFAULT '1002', status VARCHAR(16) NOT NULL DEFAULT 'DRAFT', total_amount_cents BIGINT NOT NULL DEFAULT 0, discount_amount_cents BIGINT NOT NULL DEFAULT 0, net_amount_cents BIGINT NOT NULL DEFAULT 0, created_by VARCHAR(64), approved_by VARCHAR(64), executed_at DATETIME, cash_document_id BIGINT, bank_file_name VARCHAR(128), remark VARCHAR(255), created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(supplier_id) REFERENCES suppliers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, proposal_no TEXT NOT NULL UNIQUE, supplier_id INTEGER NOT NULL, proposal_date TEXT NOT NULL, currency_code TEXT NOT NULL DEFAULT 'CNY', bank_account_code TEXT NOT NULL DEFAULT '1002', status TEXT NOT NULL DEFAULT 'DRAFT', total_amount_cents INTEGER NOT NULL DEFAULT 0, discount_amount_cents INTEGER NOT NULL DEFAULT 0, net_amount_cents INTEGER NOT NULL DEFAULT 0, created_by TEXT, approved_by TEXT, executed_at TEXT, cash_document_id INTEGER, bank_file_name TEXT, remark TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(supplier_id) REFERENCES suppliers(id)`,
  },
  payment_proposal_lines: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, proposal_id BIGINT NOT NULL, subledger_item_id BIGINT NOT NULL, invoice_due_date DATE, amount_cents BIGINT NOT NULL, discount_cents BIGINT NOT NULL DEFAULT 0, net_amount_cents BIGINT NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'INCLUDED', created_at DATETIME NOT NULL, FOREIGN KEY(proposal_id) REFERENCES payment_proposals(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, proposal_id INTEGER NOT NULL, subledger_item_id INTEGER NOT NULL, invoice_due_date TEXT, amount_cents INTEGER NOT NULL, discount_cents INTEGER NOT NULL DEFAULT 0, net_amount_cents INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'INCLUDED', created_at TEXT NOT NULL, FOREIGN KEY(proposal_id) REFERENCES payment_proposals(id)`,
  },
  bank_statements: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, statement_no VARCHAR(32) NOT NULL UNIQUE, bank_account_code VARCHAR(32) NOT NULL, statement_date DATE NOT NULL, opening_balance_cents BIGINT NOT NULL DEFAULT 0, closing_balance_cents BIGINT NOT NULL DEFAULT 0, status VARCHAR(16) NOT NULL DEFAULT 'IMPORTED', remark VARCHAR(255), created_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, statement_no TEXT NOT NULL UNIQUE, bank_account_code TEXT NOT NULL, statement_date TEXT NOT NULL, opening_balance_cents INTEGER NOT NULL DEFAULT 0, closing_balance_cents INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'IMPORTED', remark TEXT, created_at TEXT NOT NULL`,
  },
  bank_statement_lines: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, statement_id BIGINT NOT NULL, line_no INT NOT NULL, transaction_date DATE NOT NULL, amount_cents BIGINT NOT NULL, direction VARCHAR(8) NOT NULL, counterparty_name VARCHAR(128), memo VARCHAR(255), match_status VARCHAR(16) NOT NULL DEFAULT 'UNMATCHED', matched_cash_document_id BIGINT, created_at DATETIME NOT NULL, FOREIGN KEY(statement_id) REFERENCES bank_statements(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, statement_id INTEGER NOT NULL, line_no INTEGER NOT NULL, transaction_date TEXT NOT NULL, amount_cents INTEGER NOT NULL, direction TEXT NOT NULL, counterparty_name TEXT, memo TEXT, match_status TEXT NOT NULL DEFAULT 'UNMATCHED', matched_cash_document_id INTEGER, created_at TEXT NOT NULL, FOREIGN KEY(statement_id) REFERENCES bank_statements(id)`,
  },
  fixed_assets: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, asset_no VARCHAR(32) NOT NULL UNIQUE, name VARCHAR(128) NOT NULL, category VARCHAR(32) NOT NULL DEFAULT 'EQUIPMENT', company_id BIGINT NOT NULL DEFAULT 1, acquisition_date DATE NOT NULL, acquisition_cost_cents BIGINT NOT NULL, residual_value_cents BIGINT NOT NULL DEFAULT 0, useful_life_months INT NOT NULL, accumulated_depreciation_cents BIGINT NOT NULL DEFAULT 0, status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE', last_depreciation_period VARCHAR(7), created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, asset_no TEXT NOT NULL UNIQUE, name TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'EQUIPMENT', company_id INTEGER NOT NULL DEFAULT 1, acquisition_date TEXT NOT NULL, acquisition_cost_cents INTEGER NOT NULL, residual_value_cents INTEGER NOT NULL DEFAULT 0, useful_life_months INTEGER NOT NULL, accumulated_depreciation_cents INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'ACTIVE', last_depreciation_period TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  app_users: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, username VARCHAR(64) NOT NULL UNIQUE, display_name VARCHAR(64) NOT NULL, role_code VARCHAR(32) NOT NULL, api_token VARCHAR(128) NOT NULL UNIQUE, company_id BIGINT, data_scope VARCHAR(16) NOT NULL DEFAULT 'ALL', active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL, role_code TEXT NOT NULL, api_token TEXT NOT NULL UNIQUE, company_id INTEGER, data_scope TEXT NOT NULL DEFAULT 'ALL', active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  roles: {
    since: 'V007', sql: `code VARCHAR(32) PRIMARY KEY, name VARCHAR(64) NOT NULL, permissions_json TEXT NOT NULL, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `code TEXT PRIMARY KEY, name TEXT NOT NULL, permissions_json TEXT NOT NULL, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  approval_requests: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, request_type VARCHAR(32) NOT NULL, reference_type VARCHAR(32) NOT NULL, reference_id BIGINT NOT NULL, title VARCHAR(255) NOT NULL, amount_cents BIGINT NOT NULL DEFAULT 0, status VARCHAR(16) NOT NULL DEFAULT 'PENDING', maker VARCHAR(64) NOT NULL, checker VARCHAR(64), decision_note VARCHAR(255), payload_json TEXT, current_step INT NOT NULL DEFAULT 0, total_steps INT NOT NULL DEFAULT 0, submitted_at DATETIME NOT NULL, decided_at DATETIME, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, request_type TEXT NOT NULL, reference_type TEXT NOT NULL, reference_id INTEGER NOT NULL, title TEXT NOT NULL, amount_cents INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'PENDING', maker TEXT NOT NULL, checker TEXT, decision_note TEXT, payload_json TEXT, current_step INTEGER NOT NULL DEFAULT 0, total_steps INTEGER NOT NULL DEFAULT 0, submitted_at TEXT NOT NULL, decided_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  audit_logs: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, request_id VARCHAR(64), actor VARCHAR(64), actor_role VARCHAR(32), method VARCHAR(8) NOT NULL, path VARCHAR(255) NOT NULL, action VARCHAR(64), entity_type VARCHAR(32), entity_id BIGINT, status_code INT, detail_json TEXT, created_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT, actor TEXT, actor_role TEXT, method TEXT NOT NULL, path TEXT NOT NULL, action TEXT, entity_type TEXT, entity_id INTEGER, status_code INTEGER, detail_json TEXT, created_at TEXT NOT NULL`,
  },
  master_data_versions: {
    since: 'V007', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, entity_type VARCHAR(32) NOT NULL, entity_id BIGINT NOT NULL, version_no INT NOT NULL, snapshot_json TEXT NOT NULL, valid_from DATE, valid_to DATE, created_by VARCHAR(64), created_at DATETIME NOT NULL, UNIQUE(entity_type, entity_id, version_no)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, entity_type TEXT NOT NULL, entity_id INTEGER NOT NULL, version_no INTEGER NOT NULL, snapshot_json TEXT NOT NULL, valid_from TEXT, valid_to TEXT, created_by TEXT, created_at TEXT NOT NULL, UNIQUE(entity_type, entity_id, version_no)`,
  },
  // ---- V008: v0.7.0 finance/platform/production/mrp deepening ----
  item_sources: {
    since: 'V008', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, item_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, source_warehouse_id BIGINT NOT NULL, priority INT NOT NULL DEFAULT 1, transport_lead_time_days INT NOT NULL DEFAULT 0, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(item_id, warehouse_id, source_warehouse_id), FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id), FOREIGN KEY(source_warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, source_warehouse_id INTEGER NOT NULL, priority INTEGER NOT NULL DEFAULT 1, transport_lead_time_days INTEGER NOT NULL DEFAULT 0, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(item_id, warehouse_id, source_warehouse_id), FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id), FOREIGN KEY(source_warehouse_id) REFERENCES warehouses(id)`,
  },
  approval_policies: {
    since: 'V008', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, request_type VARCHAR(32) NOT NULL, min_amount_cents BIGINT NOT NULL DEFAULT 0, max_amount_cents BIGINT, step_no INT NOT NULL, required_role_code VARCHAR(32) NOT NULL, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(request_type, step_no)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, request_type TEXT NOT NULL, min_amount_cents INTEGER NOT NULL DEFAULT 0, max_amount_cents INTEGER, step_no INTEGER NOT NULL, required_role_code TEXT NOT NULL, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(request_type, step_no)`,
  },
  approval_steps: {
    since: 'V008', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, request_id BIGINT NOT NULL, step_no INT NOT NULL, required_role_code VARCHAR(32) NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'WAITING', approver VARCHAR(64), note VARCHAR(255), decided_at DATETIME, created_at DATETIME NOT NULL, UNIQUE(request_id, step_no), FOREIGN KEY(request_id) REFERENCES approval_requests(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, request_id INTEGER NOT NULL, step_no INTEGER NOT NULL, required_role_code TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'WAITING', approver TEXT, note TEXT, decided_at TEXT, created_at TEXT NOT NULL, UNIQUE(request_id, step_no), FOREIGN KEY(request_id) REFERENCES approval_requests(id)`,
  },
  ledger_rules: {
    since: 'V008', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, source_ledger_id BIGINT NOT NULL, target_ledger_id BIGINT NOT NULL, event_type VARCHAR(32) NOT NULL DEFAULT '*', source_account_code VARCHAR(32) NOT NULL, target_account_code VARCHAR(32) NOT NULL, multiplier_bp INT NOT NULL DEFAULT 10000, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(target_ledger_id, event_type, source_account_code), FOREIGN KEY(source_ledger_id) REFERENCES ledgers(id), FOREIGN KEY(target_ledger_id) REFERENCES ledgers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, source_ledger_id INTEGER NOT NULL, target_ledger_id INTEGER NOT NULL, event_type TEXT NOT NULL DEFAULT '*', source_account_code TEXT NOT NULL, target_account_code TEXT NOT NULL, multiplier_bp INTEGER NOT NULL DEFAULT 10000, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(target_ledger_id, event_type, source_account_code), FOREIGN KEY(source_ledger_id) REFERENCES ledgers(id), FOREIGN KEY(target_ledger_id) REFERENCES ledgers(id)`,
  },
  subcontract_orders: {
    since: 'V008', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, order_no VARCHAR(32) NOT NULL UNIQUE, supplier_id BIGINT NOT NULL, item_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, quantity DECIMAL(18,3) NOT NULL, received_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, fee_unit_cents BIGINT NOT NULL DEFAULT 0, status VARCHAR(16) NOT NULL DEFAULT 'OPEN', order_date DATE NOT NULL, due_date DATE, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(supplier_id) REFERENCES suppliers(id), FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, order_no TEXT NOT NULL UNIQUE, supplier_id INTEGER NOT NULL, item_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, quantity NUMERIC NOT NULL, received_quantity NUMERIC NOT NULL DEFAULT 0, fee_unit_cents INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'OPEN', order_date TEXT NOT NULL, due_date TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(supplier_id) REFERENCES suppliers(id), FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  subcontract_order_components: {
    since: 'V008', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, order_id BIGINT NOT NULL, item_id BIGINT NOT NULL, required_quantity DECIMAL(18,3) NOT NULL, issued_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, issued_cost_cents BIGINT NOT NULL DEFAULT 0, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(order_id, item_id), FOREIGN KEY(order_id) REFERENCES subcontract_orders(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, item_id INTEGER NOT NULL, required_quantity NUMERIC NOT NULL, issued_quantity NUMERIC NOT NULL DEFAULT 0, issued_cost_cents INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(order_id, item_id), FOREIGN KEY(order_id) REFERENCES subcontract_orders(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
  },
  subcontract_receipts: {
    since: 'V008', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, order_id BIGINT NOT NULL, receipt_no VARCHAR(32) NOT NULL UNIQUE, quantity DECIMAL(18,3) NOT NULL, receipt_date DATE NOT NULL, material_cost_cents BIGINT NOT NULL DEFAULT 0, fee_cents BIGINT NOT NULL DEFAULT 0, voucher_id BIGINT, created_at DATETIME NOT NULL, FOREIGN KEY(order_id) REFERENCES subcontract_orders(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, receipt_no TEXT NOT NULL UNIQUE, quantity NUMERIC NOT NULL, receipt_date TEXT NOT NULL, material_cost_cents INTEGER NOT NULL DEFAULT 0, fee_cents INTEGER NOT NULL DEFAULT 0, voucher_id INTEGER, created_at TEXT NOT NULL, FOREIGN KEY(order_id) REFERENCES subcontract_orders(id)`,
  },
  fx_revaluations: {
    since: 'V008', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, run_no VARCHAR(32) NOT NULL UNIQUE, period_code VARCHAR(16) NOT NULL, currency_code VARCHAR(3) NOT NULL, closing_rate DECIMAL(18,6) NOT NULL, receivable_diff_cents BIGINT NOT NULL DEFAULT 0, payable_diff_cents BIGINT NOT NULL DEFAULT 0, net_diff_cents BIGINT NOT NULL DEFAULT 0, voucher_id BIGINT, created_at DATETIME NOT NULL, UNIQUE(period_code, currency_code)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, run_no TEXT NOT NULL UNIQUE, period_code TEXT NOT NULL, currency_code TEXT NOT NULL, closing_rate NUMERIC NOT NULL, receivable_diff_cents INTEGER NOT NULL DEFAULT 0, payable_diff_cents INTEGER NOT NULL DEFAULT 0, net_diff_cents INTEGER NOT NULL DEFAULT 0, voucher_id INTEGER, created_at TEXT NOT NULL, UNIQUE(period_code, currency_code)`,
  },
  purchase_invoice_reversals: {
    since: 'V008', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, reversal_no VARCHAR(32) NOT NULL UNIQUE, invoice_id BIGINT NOT NULL, return_id BIGINT NOT NULL, subtotal_cents BIGINT NOT NULL DEFAULT 0, tax_cents BIGINT NOT NULL DEFAULT 0, amount_cents BIGINT NOT NULL DEFAULT 0, voucher_id BIGINT, created_at DATETIME NOT NULL, FOREIGN KEY(invoice_id) REFERENCES purchase_invoices(id), FOREIGN KEY(return_id) REFERENCES supplier_returns(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, reversal_no TEXT NOT NULL UNIQUE, invoice_id INTEGER NOT NULL, return_id INTEGER NOT NULL, subtotal_cents INTEGER NOT NULL DEFAULT 0, tax_cents INTEGER NOT NULL DEFAULT 0, amount_cents INTEGER NOT NULL DEFAULT 0, voucher_id INTEGER, created_at TEXT NOT NULL, FOREIGN KEY(invoice_id) REFERENCES purchase_invoices(id), FOREIGN KEY(return_id) REFERENCES supplier_returns(id)`,
  },
  packages: {
    since: 'V008', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, package_no VARCHAR(32) NOT NULL UNIQUE, sales_order_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, package_date DATE NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'PACKED', delivery_no VARCHAR(32), shipped_at DATETIME, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(sales_order_id) REFERENCES sales_orders(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, package_no TEXT NOT NULL UNIQUE, sales_order_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, package_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'PACKED', delivery_no TEXT, shipped_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(sales_order_id) REFERENCES sales_orders(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  package_lines: {
    since: 'V008', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, package_id BIGINT NOT NULL, sales_order_line_id BIGINT NOT NULL, item_id BIGINT NOT NULL, quantity DECIMAL(18,3) NOT NULL, created_at DATETIME NOT NULL, FOREIGN KEY(package_id) REFERENCES packages(id), FOREIGN KEY(sales_order_line_id) REFERENCES sales_order_lines(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, package_id INTEGER NOT NULL, sales_order_line_id INTEGER NOT NULL, item_id INTEGER NOT NULL, quantity NUMERIC NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(package_id) REFERENCES packages(id), FOREIGN KEY(sales_order_line_id) REFERENCES sales_order_lines(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
  },
  // ---- V009: v0.8.0 deepening III ----
  item_groups: {
    since: 'V009', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, code VARCHAR(32) NOT NULL UNIQUE, name VARCHAR(128) NOT NULL, time_fence_days INT NOT NULL DEFAULT 0, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, time_fence_days INTEGER NOT NULL DEFAULT 0, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  approval_delegations: {
    since: 'V009', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, delegator_username VARCHAR(64) NOT NULL, delegate_username VARCHAR(64) NOT NULL, start_date DATE NOT NULL, end_date DATE NOT NULL, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, delegator_username TEXT NOT NULL, delegate_username TEXT NOT NULL, start_date TEXT NOT NULL, end_date TEXT NOT NULL, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  purchase_invoice_reversal_lines: {
    since: 'V009', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, reversal_id BIGINT NOT NULL, supplier_return_line_id BIGINT NOT NULL, quantity DECIMAL(18,3) NOT NULL, subtotal_cents BIGINT NOT NULL DEFAULT 0, tax_cents BIGINT NOT NULL DEFAULT 0, amount_cents BIGINT NOT NULL DEFAULT 0, created_at DATETIME NOT NULL, FOREIGN KEY(reversal_id) REFERENCES purchase_invoice_reversals(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, reversal_id INTEGER NOT NULL, supplier_return_line_id INTEGER NOT NULL, quantity NUMERIC NOT NULL, subtotal_cents INTEGER NOT NULL DEFAULT 0, tax_cents INTEGER NOT NULL DEFAULT 0, amount_cents INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, FOREIGN KEY(reversal_id) REFERENCES purchase_invoice_reversals(id)`,
  },
  subcontract_returns: {
    since: 'V009', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, return_no VARCHAR(32) NOT NULL UNIQUE, order_id BIGINT NOT NULL, component_item_id BIGINT NOT NULL, quantity DECIMAL(18,3) NOT NULL, unit_cost_cents BIGINT NOT NULL DEFAULT 0, amount_cents BIGINT NOT NULL DEFAULT 0, return_date DATE NOT NULL, voucher_id BIGINT, remark VARCHAR(255), created_at DATETIME NOT NULL, FOREIGN KEY(order_id) REFERENCES subcontract_orders(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, return_no TEXT NOT NULL UNIQUE, order_id INTEGER NOT NULL, component_item_id INTEGER NOT NULL, quantity NUMERIC NOT NULL, unit_cost_cents INTEGER NOT NULL DEFAULT 0, amount_cents INTEGER NOT NULL DEFAULT 0, return_date TEXT NOT NULL, voucher_id INTEGER, remark TEXT, created_at TEXT NOT NULL, FOREIGN KEY(order_id) REFERENCES subcontract_orders(id)`,
  },
  shipments: {
    since: 'V009', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, shipment_no VARCHAR(32) NOT NULL UNIQUE, package_id BIGINT NOT NULL, carrier VARCHAR(64), tracking_no VARCHAR(64), status VARCHAR(16) NOT NULL DEFAULT 'SHIPPED', shipped_at DATETIME NOT NULL, delivered_at DATETIME, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(package_id) REFERENCES packages(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, shipment_no TEXT NOT NULL UNIQUE, package_id INTEGER NOT NULL, carrier TEXT, tracking_no TEXT, status TEXT NOT NULL DEFAULT 'SHIPPED', shipped_at TEXT NOT NULL, delivered_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(package_id) REFERENCES packages(id)`,
  },
  // ---- V010: v0.8.1 boundary closure ----
  setup_matrices: {
    since: 'V010', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, work_center_id BIGINT NOT NULL, from_group VARCHAR(32) NOT NULL, to_group VARCHAR(32) NOT NULL, setup_minutes INT NOT NULL DEFAULT 0, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(work_center_id, from_group, to_group), FOREIGN KEY(work_center_id) REFERENCES work_centers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, work_center_id INTEGER NOT NULL, from_group TEXT NOT NULL, to_group TEXT NOT NULL, setup_minutes INTEGER NOT NULL DEFAULT 0, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(work_center_id, from_group, to_group), FOREIGN KEY(work_center_id) REFERENCES work_centers(id)`,
  },
  subcontract_price_tiers: {
    since: 'V010', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, supplier_id BIGINT NOT NULL, item_id BIGINT NOT NULL, min_quantity DECIMAL(18,3) NOT NULL, unit_price_cents BIGINT NOT NULL, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(supplier_id, item_id, min_quantity), FOREIGN KEY(supplier_id) REFERENCES suppliers(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, supplier_id INTEGER NOT NULL, item_id INTEGER NOT NULL, min_quantity NUMERIC NOT NULL, unit_price_cents INTEGER NOT NULL, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(supplier_id, item_id, min_quantity), FOREIGN KEY(supplier_id) REFERENCES suppliers(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
  },
  load_plans: {
    since: 'V010', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, plan_no VARCHAR(32) NOT NULL UNIQUE, carrier VARCHAR(64), vehicle_no VARCHAR(32), departure_date DATE, status VARCHAR(16) NOT NULL DEFAULT 'OPEN', freight_cost_cents BIGINT NOT NULL DEFAULT 0, settled_flag TINYINT NOT NULL DEFAULT 0, settled_at DATETIME, voucher_id BIGINT, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, plan_no TEXT NOT NULL UNIQUE, carrier TEXT, vehicle_no TEXT, departure_date TEXT, status TEXT NOT NULL DEFAULT 'OPEN', freight_cost_cents INTEGER NOT NULL DEFAULT 0, settled_flag INTEGER NOT NULL DEFAULT 0, settled_at TEXT, voucher_id INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  shipment_packages: {
    since: 'V010', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, shipment_id BIGINT NOT NULL, package_id BIGINT NOT NULL, created_at DATETIME NOT NULL, UNIQUE(shipment_id, package_id), FOREIGN KEY(shipment_id) REFERENCES shipments(id), FOREIGN KEY(package_id) REFERENCES packages(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, shipment_id INTEGER NOT NULL, package_id INTEGER NOT NULL, created_at TEXT NOT NULL, UNIQUE(shipment_id, package_id), FOREIGN KEY(shipment_id) REFERENCES shipments(id), FOREIGN KEY(package_id) REFERENCES packages(id)`,
  },
  shipment_tracking_events: {
    since: 'V010', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, shipment_id BIGINT NOT NULL, event_time DATETIME NOT NULL, status VARCHAR(24) NOT NULL, location VARCHAR(128), description VARCHAR(255), created_by VARCHAR(64), created_at DATETIME NOT NULL, FOREIGN KEY(shipment_id) REFERENCES shipments(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, shipment_id INTEGER NOT NULL, event_time TEXT NOT NULL, status TEXT NOT NULL, location TEXT, description TEXT, created_by TEXT, created_at TEXT NOT NULL, FOREIGN KEY(shipment_id) REFERENCES shipments(id)`,
  },
  field_permission_policies: {
    since: 'V010', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, entity_type VARCHAR(32) NOT NULL, field_name VARCHAR(64) NOT NULL, input_field VARCHAR(64) NOT NULL, read_permission VARCHAR(64) NOT NULL, write_permission VARCHAR(64) NOT NULL, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(entity_type, field_name)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, entity_type TEXT NOT NULL, field_name TEXT NOT NULL, input_field TEXT NOT NULL, read_permission TEXT NOT NULL, write_permission TEXT NOT NULL, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(entity_type, field_name)`,
  },
  audit_archives: {
    since: 'V010', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, archive_no VARCHAR(32) NOT NULL UNIQUE, from_id BIGINT NOT NULL, to_id BIGINT NOT NULL, entry_count INT NOT NULL, first_hash VARCHAR(64), last_hash VARCHAR(64), created_by VARCHAR(64), created_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, archive_no TEXT NOT NULL UNIQUE, from_id INTEGER NOT NULL, to_id INTEGER NOT NULL, entry_count INTEGER NOT NULL, first_hash TEXT, last_hash TEXT, created_by TEXT, created_at TEXT NOT NULL`,
  },
  supplier_claims: {
    since: 'V010', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, claim_no VARCHAR(32) NOT NULL UNIQUE, supplier_id BIGINT NOT NULL, return_id BIGINT, inspection_lot_id BIGINT, claim_type VARCHAR(32) NOT NULL DEFAULT 'QUALITY', amount_cents BIGINT NOT NULL DEFAULT 0, reason VARCHAR(255) NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'OPEN', approved_by VARCHAR(64), approved_at DATETIME, created_by VARCHAR(64), voucher_id BIGINT, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(supplier_id) REFERENCES suppliers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, claim_no TEXT NOT NULL UNIQUE, supplier_id INTEGER NOT NULL, return_id INTEGER, inspection_lot_id INTEGER, claim_type TEXT NOT NULL DEFAULT 'QUALITY', amount_cents INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'OPEN', approved_by TEXT, approved_at TEXT, created_by TEXT, voucher_id INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(supplier_id) REFERENCES suppliers(id)`,
  },
  // ---- V011: v0.8.2 work order management ----
  work_orders: {
    since: 'V011', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, work_order_no VARCHAR(32) NOT NULL UNIQUE, production_order_id BIGINT, source_type VARCHAR(24) NOT NULL DEFAULT 'PRODUCTION_ORDER', parent_work_order_id BIGINT, item_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, planned_quantity DECIMAL(18,3) NOT NULL, quantity_uom VARCHAR(16) NOT NULL DEFAULT '件', planned_start_date DATE, planned_end_date DATE, due_date DATE, priority INT NOT NULL DEFAULT 5, status VARCHAR(24) NOT NULL DEFAULT 'RELEASE_PENDING', plan_version VARCHAR(24) NOT NULL DEFAULT 'V1', bom_snapshot TEXT NOT NULL, routing_snapshot TEXT NOT NULL, owner_name VARCHAR(64), short_close_reason VARCHAR(255), cancel_reason VARCHAR(255), released_by VARCHAR(64), released_at DATETIME, release_force_flag TINYINT NOT NULL DEFAULT 0, release_reason VARCHAR(255), created_by VARCHAR(64), company_id BIGINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(production_order_id) REFERENCES production_orders(id), FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, work_order_no TEXT NOT NULL UNIQUE, production_order_id INTEGER, source_type TEXT NOT NULL DEFAULT 'PRODUCTION_ORDER', parent_work_order_id INTEGER, item_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, planned_quantity NUMERIC NOT NULL, quantity_uom TEXT NOT NULL DEFAULT '件', planned_start_date TEXT, planned_end_date TEXT, due_date TEXT, priority INTEGER NOT NULL DEFAULT 5, status TEXT NOT NULL DEFAULT 'RELEASE_PENDING', plan_version TEXT NOT NULL DEFAULT 'V1', bom_snapshot TEXT NOT NULL, routing_snapshot TEXT NOT NULL, owner_name TEXT, short_close_reason TEXT, cancel_reason TEXT, released_by TEXT, released_at TEXT, release_force_flag INTEGER NOT NULL DEFAULT 0, release_reason TEXT, created_by TEXT, company_id INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(production_order_id) REFERENCES production_orders(id), FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  work_order_operations: {
    since: 'V011', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, work_order_id BIGINT NOT NULL, sequence_no INT NOT NULL, operation_code VARCHAR(32) NOT NULL, operation_name VARCHAR(128) NOT NULL, work_center_id BIGINT NOT NULL, machine_no INT, shift_code VARCHAR(16) NOT NULL DEFAULT 'DAY', assignee VARCHAR(64), planned_minutes INT NOT NULL DEFAULT 0, status VARCHAR(24) NOT NULL DEFAULT 'PENDING', inspection_required TINYINT NOT NULL DEFAULT 0, parallel_group VARCHAR(16), started_at DATETIME, completed_at DATETIME, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(work_order_id, sequence_no), FOREIGN KEY(work_order_id) REFERENCES work_orders(id), FOREIGN KEY(work_center_id) REFERENCES work_centers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, work_order_id INTEGER NOT NULL, sequence_no INTEGER NOT NULL, operation_code TEXT NOT NULL, operation_name TEXT NOT NULL, work_center_id INTEGER NOT NULL, machine_no INTEGER, shift_code TEXT NOT NULL DEFAULT 'DAY', assignee TEXT, planned_minutes INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'PENDING', inspection_required INTEGER NOT NULL DEFAULT 0, parallel_group TEXT, started_at TEXT, completed_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(work_order_id, sequence_no), FOREIGN KEY(work_order_id) REFERENCES work_orders(id), FOREIGN KEY(work_center_id) REFERENCES work_centers(id)`,
  },
  work_order_components: {
    since: 'V011', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, work_order_id BIGINT NOT NULL, item_id BIGINT NOT NULL, required_quantity DECIMAL(18,3) NOT NULL, issued_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, returned_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, backflush_flag TINYINT NOT NULL DEFAULT 0, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(work_order_id, item_id), FOREIGN KEY(work_order_id) REFERENCES work_orders(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, work_order_id INTEGER NOT NULL, item_id INTEGER NOT NULL, required_quantity NUMERIC NOT NULL, issued_quantity NUMERIC NOT NULL DEFAULT 0, returned_quantity NUMERIC NOT NULL DEFAULT 0, backflush_flag INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(work_order_id, item_id), FOREIGN KEY(work_order_id) REFERENCES work_orders(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
  },
  work_order_reports: {
    since: 'V011', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, report_no VARCHAR(32) NOT NULL UNIQUE, work_order_id BIGINT NOT NULL, operation_id BIGINT NOT NULL, report_date DATE NOT NULL, reported_by VARCHAR(64), input_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, qualified_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, scrap_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, rework_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, wip_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, labor_minutes DECIMAL(18,3) NOT NULL DEFAULT 0, machine_minutes DECIMAL(18,3) NOT NULL DEFAULT 0, downtime_code VARCHAR(24), downtime_minutes DECIMAL(18,3) NOT NULL DEFAULT 0, note VARCHAR(255), idempotency_key VARCHAR(64) UNIQUE, voucher_id BIGINT, created_at DATETIME NOT NULL, FOREIGN KEY(work_order_id) REFERENCES work_orders(id), FOREIGN KEY(operation_id) REFERENCES work_order_operations(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, report_no TEXT NOT NULL UNIQUE, work_order_id INTEGER NOT NULL, operation_id INTEGER NOT NULL, report_date TEXT NOT NULL, reported_by TEXT, input_quantity NUMERIC NOT NULL DEFAULT 0, qualified_quantity NUMERIC NOT NULL DEFAULT 0, scrap_quantity NUMERIC NOT NULL DEFAULT 0, rework_quantity NUMERIC NOT NULL DEFAULT 0, wip_quantity NUMERIC NOT NULL DEFAULT 0, labor_minutes NUMERIC NOT NULL DEFAULT 0, machine_minutes NUMERIC NOT NULL DEFAULT 0, downtime_code TEXT, downtime_minutes NUMERIC NOT NULL DEFAULT 0, note TEXT, idempotency_key TEXT UNIQUE, voucher_id INTEGER, created_at TEXT NOT NULL, FOREIGN KEY(work_order_id) REFERENCES work_orders(id), FOREIGN KEY(operation_id) REFERENCES work_order_operations(id)`,
  },
  work_order_issues: {
    since: 'V011', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, work_order_id BIGINT NOT NULL, component_id BIGINT, item_id BIGINT NOT NULL, movement_type VARCHAR(16) NOT NULL, quantity DECIMAL(18,3) NOT NULL, unit_cost_cents BIGINT NOT NULL DEFAULT 0, amount_cents BIGINT NOT NULL DEFAULT 0, issue_date DATE NOT NULL, operator VARCHAR(64), voucher_id BIGINT, source_type VARCHAR(24) NOT NULL DEFAULT 'MANUAL', created_at DATETIME NOT NULL, FOREIGN KEY(work_order_id) REFERENCES work_orders(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, work_order_id INTEGER NOT NULL, component_id INTEGER, item_id INTEGER NOT NULL, movement_type TEXT NOT NULL, quantity NUMERIC NOT NULL, unit_cost_cents INTEGER NOT NULL DEFAULT 0, amount_cents INTEGER NOT NULL DEFAULT 0, issue_date TEXT NOT NULL, operator TEXT, voucher_id INTEGER, source_type TEXT NOT NULL DEFAULT 'MANUAL', created_at TEXT NOT NULL, FOREIGN KEY(work_order_id) REFERENCES work_orders(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
  },
  work_order_status_logs: {
    since: 'V011', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, work_order_id BIGINT NOT NULL, from_status VARCHAR(24), to_status VARCHAR(24) NOT NULL, action VARCHAR(32) NOT NULL, operator VARCHAR(64), reason VARCHAR(255), check_result TEXT, force_flag TINYINT NOT NULL DEFAULT 0, created_at DATETIME NOT NULL, FOREIGN KEY(work_order_id) REFERENCES work_orders(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, work_order_id INTEGER NOT NULL, from_status TEXT, to_status TEXT NOT NULL, action TEXT NOT NULL, operator TEXT, reason TEXT, check_result TEXT, force_flag INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, FOREIGN KEY(work_order_id) REFERENCES work_orders(id)`,
  },
  work_order_dispositions: {
    since: 'V011', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, work_order_id BIGINT NOT NULL, lot_id BIGINT, operation_id BIGINT, disposition_type VARCHAR(16) NOT NULL, quantity DECIMAL(18,3) NOT NULL, reason VARCHAR(255), decided_by VARCHAR(64), decided_at DATETIME, rework_work_order_id BIGINT, created_at DATETIME NOT NULL, FOREIGN KEY(work_order_id) REFERENCES work_orders(id), FOREIGN KEY(operation_id) REFERENCES work_order_operations(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, work_order_id INTEGER NOT NULL, lot_id INTEGER, operation_id INTEGER, disposition_type TEXT NOT NULL, quantity NUMERIC NOT NULL, reason TEXT, decided_by TEXT, decided_at TEXT, rework_work_order_id INTEGER, created_at TEXT NOT NULL, FOREIGN KEY(work_order_id) REFERENCES work_orders(id), FOREIGN KEY(operation_id) REFERENCES work_order_operations(id)`,
  },
  work_order_receipts: {
    since: 'V011', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, receipt_no VARCHAR(32) NOT NULL UNIQUE, work_order_id BIGINT NOT NULL, quantity DECIMAL(18,3) NOT NULL, receipt_date DATE NOT NULL, unit_cost_cents BIGINT NOT NULL DEFAULT 0, amount_cents BIGINT NOT NULL DEFAULT 0, stock_status VARCHAR(16) NOT NULL DEFAULT 'UNRESTRICTED', voucher_id BIGINT, created_at DATETIME NOT NULL, FOREIGN KEY(work_order_id) REFERENCES work_orders(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, receipt_no TEXT NOT NULL UNIQUE, work_order_id INTEGER NOT NULL, quantity NUMERIC NOT NULL, receipt_date TEXT NOT NULL, unit_cost_cents INTEGER NOT NULL DEFAULT 0, amount_cents INTEGER NOT NULL DEFAULT 0, stock_status TEXT NOT NULL DEFAULT 'UNRESTRICTED', voucher_id INTEGER, created_at TEXT NOT NULL, FOREIGN KEY(work_order_id) REFERENCES work_orders(id)`,
  },
  work_order_costs: {
    since: 'V011', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, work_order_id BIGINT NOT NULL UNIQUE, material_cents BIGINT NOT NULL DEFAULT 0, labor_cents BIGINT NOT NULL DEFAULT 0, overhead_cents BIGINT NOT NULL DEFAULT 0, subcontract_cents BIGINT NOT NULL DEFAULT 0, rework_cents BIGINT NOT NULL DEFAULT 0, scrap_cents BIGINT NOT NULL DEFAULT 0, receipt_value_cents BIGINT NOT NULL DEFAULT 0, wip_cents BIGINT NOT NULL DEFAULT 0, variance_cents BIGINT NOT NULL DEFAULT 0, close_status VARCHAR(16) NOT NULL DEFAULT 'OPEN', close_date DATE, close_voucher_id BIGINT, updated_at DATETIME NOT NULL, FOREIGN KEY(work_order_id) REFERENCES work_orders(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, work_order_id INTEGER NOT NULL UNIQUE, material_cents INTEGER NOT NULL DEFAULT 0, labor_cents INTEGER NOT NULL DEFAULT 0, overhead_cents INTEGER NOT NULL DEFAULT 0, subcontract_cents INTEGER NOT NULL DEFAULT 0, rework_cents INTEGER NOT NULL DEFAULT 0, scrap_cents INTEGER NOT NULL DEFAULT 0, receipt_value_cents INTEGER NOT NULL DEFAULT 0, wip_cents INTEGER NOT NULL DEFAULT 0, variance_cents INTEGER NOT NULL DEFAULT 0, close_status TEXT NOT NULL DEFAULT 'OPEN', close_date TEXT, close_voucher_id INTEGER, updated_at TEXT NOT NULL, FOREIGN KEY(work_order_id) REFERENCES work_orders(id)`,
  },
};

// Columns added to existing tables after V001/V002 was published. Kept here as the single schema source
// so the generator can emit ALTER TABLE statements for both SQLite and MySQL.
export const columnAdditions = {
  V003: [
    { table: 'items', column: 'procurement_type', sql: `VARCHAR(16) NOT NULL DEFAULT 'PURCHASE'`, sqlite: `TEXT NOT NULL DEFAULT 'PURCHASE'` },
    { table: 'items', column: 'lead_time_days', sql: 'INT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'items', column: 'safety_stock', sql: 'DECIMAL(18,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'items', column: 'min_order_qty', sql: 'DECIMAL(18,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'items', column: 'order_multiple', sql: 'DECIMAL(18,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'items', column: 'fixed_order_qty', sql: 'DECIMAL(18,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'items', column: 'max_order_qty', sql: 'DECIMAL(18,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'items', column: 'inspection_required', sql: 'TINYINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'inventory_balances', column: 'quality_quantity', sql: 'DECIMAL(18,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'inventory_balances', column: 'blocked_quantity', sql: 'DECIMAL(18,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'inventory_transactions', column: 'stock_status', sql: `VARCHAR(16) NOT NULL DEFAULT 'UNRESTRICTED'`, sqlite: `TEXT NOT NULL DEFAULT 'UNRESTRICTED'` },
    { table: 'purchase_orders', column: 'expected_date', sql: 'DATE', sqlite: 'TEXT' },
    { table: 'production_orders', column: 'due_date', sql: 'DATE', sqlite: 'TEXT' },
  ],
  V004: [
    { table: 'sales_order_lines', column: 'requested_date', sql: 'DATE', sqlite: 'TEXT' },
    { table: 'sales_order_lines', column: 'confirmed_date', sql: 'DATE', sqlite: 'TEXT' },
    { table: 'inspection_results', column: 'sample_no', sql: 'INT NOT NULL DEFAULT 1', sqlite: 'INTEGER NOT NULL DEFAULT 1' },
    { table: 'mrp_proposals', column: 'feasible_flag', sql: 'TINYINT NOT NULL DEFAULT 1', sqlite: 'INTEGER NOT NULL DEFAULT 1' },
  ],
  V005: [
    { table: 'customers', column: 'credit_limit_cents', sql: 'BIGINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'customers', column: 'payment_days', sql: 'INT NOT NULL DEFAULT 30', sqlite: 'INTEGER NOT NULL DEFAULT 30' },
    { table: 'suppliers', column: 'payment_days', sql: 'INT NOT NULL DEFAULT 30', sqlite: 'INTEGER NOT NULL DEFAULT 30' },
    { table: 'purchase_orders', column: 'contract_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'purchase_requisitions', column: 'converted_quantity', sql: 'DECIMAL(18,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'purchase_requisitions', column: 'approval_status', sql: `VARCHAR(16) NOT NULL DEFAULT 'APPROVED'`, sqlite: `TEXT NOT NULL DEFAULT 'APPROVED'` },
    { table: 'purchase_requisitions', column: 'approved_by', sql: 'VARCHAR(64)', sqlite: 'TEXT' },
    { table: 'purchase_requisitions', column: 'approved_at', sql: 'DATETIME', sqlite: 'TEXT' },
    { table: 'purchase_requisitions', column: 'reject_reason', sql: 'VARCHAR(255)', sqlite: 'TEXT' },
    { table: 'purchase_invoices', column: 'supplier_invoice_no', sql: 'VARCHAR(64)', sqlite: 'TEXT' },
    { table: 'purchase_invoices', column: 'subtotal_cents', sql: 'BIGINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'purchase_invoices', column: 'tax_rate', sql: 'DECIMAL(6,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'purchase_invoices', column: 'tax_amount_cents', sql: 'BIGINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'purchase_invoices', column: 'price_variance_cents', sql: 'BIGINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'sales_orders', column: 'credit_status', sql: `VARCHAR(16) NOT NULL DEFAULT 'OK'`, sqlite: `TEXT NOT NULL DEFAULT 'OK'` },
    { table: 'sales_orders', column: 'credit_reason', sql: 'VARCHAR(255)', sqlite: 'TEXT' },
    { table: 'sales_orders', column: 'credit_released_at', sql: 'DATETIME', sqlite: 'TEXT' },
    { table: 'sales_order_lines', column: 'returned_quantity', sql: 'DECIMAL(18,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'sales_order_lines', column: 'atp_status', sql: `VARCHAR(16) NOT NULL DEFAULT 'FULL'`, sqlite: `TEXT NOT NULL DEFAULT 'FULL'` },
    { table: 'sales_order_lines', column: 'atp_confirmed_quantity', sql: 'DECIMAL(18,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'sales_order_lines', column: 'price_source', sql: `VARCHAR(16) NOT NULL DEFAULT 'MANUAL'`, sqlite: `TEXT NOT NULL DEFAULT 'MANUAL'` },
    { table: 'cash_documents', column: 'unapplied_amount_cents', sql: 'BIGINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'cash_documents', column: 'remark', sql: 'VARCHAR(255)', sqlite: 'TEXT' },
    { table: 'subledger_clearings', column: 'discount_cents', sql: 'BIGINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'inspection_plans', column: 'version', sql: 'INT NOT NULL DEFAULT 1', sqlite: 'INTEGER NOT NULL DEFAULT 1' },
    { table: 'inspection_plans', column: 'effective_from', sql: 'DATE', sqlite: 'TEXT' },
    { table: 'inspection_plans', column: 'effective_to', sql: 'DATE', sqlite: 'TEXT' },
    { table: 'inspection_plans', column: 'sampling_plan', sql: `VARCHAR(16) NOT NULL DEFAULT 'FIXED'`, sqlite: `TEXT NOT NULL DEFAULT 'FIXED'` },
    { table: 'inspection_plans', column: 'sample_percent', sql: 'DECIMAL(6,2) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'inspection_plans', column: 'review_required', sql: 'TINYINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'inspection_plan_characteristics', column: 'accept_number', sql: 'INT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'inspection_lots', column: 'results_reviewed', sql: 'TINYINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'inspection_lots', column: 'reviewed_by', sql: 'VARCHAR(64)', sqlite: 'TEXT' },
    { table: 'inspection_lots', column: 'reviewed_at', sql: 'DATETIME', sqlite: 'TEXT' },
    { table: 'inspection_lots', column: 'review_note', sql: 'VARCHAR(255)', sqlite: 'TEXT' },
    { table: 'quality_nonconformances', column: 'supplier_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'quality_nonconformances', column: 'disposition', sql: 'VARCHAR(24)', sqlite: 'TEXT' },
    { table: 'quality_nonconformances', column: 'containment', sql: 'VARCHAR(255)', sqlite: 'TEXT' },
    { table: 'quality_nonconformances', column: 'root_cause', sql: 'VARCHAR(255)', sqlite: 'TEXT' },
    { table: 'quality_nonconformances', column: 'corrective_action', sql: 'VARCHAR(255)', sqlite: 'TEXT' },
    { table: 'quality_nonconformances', column: 'preventive_action', sql: 'VARCHAR(255)', sqlite: 'TEXT' },
    { table: 'quality_nonconformances', column: 'owner', sql: 'VARCHAR(64)', sqlite: 'TEXT' },
    { table: 'quality_nonconformances', column: 'due_date', sql: 'DATE', sqlite: 'TEXT' },
    { table: 'quality_nonconformances', column: 'verification_result', sql: 'VARCHAR(255)', sqlite: 'TEXT' },
    { table: 'quality_nonconformances', column: 'closed_at', sql: 'DATETIME', sqlite: 'TEXT' },
  ],
  V006: [
    { table: 'cash_documents', column: 'refunded_amount_cents', sql: 'BIGINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'cash_documents', column: 'refund_of_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'inspection_lots', column: 'business_date', sql: 'DATE', sqlite: 'TEXT' },
    { table: 'credit_memo_allocations', column: 'sales_invoice_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'credit_memo_allocations', column: 'allocation_source', sql: `VARCHAR(24) NOT NULL DEFAULT 'ORIGINAL_INVOICE'`, sqlite: `TEXT NOT NULL DEFAULT 'ORIGINAL_INVOICE'` },
  ],
  V007: [
    { table: 'items', column: 'serial_tracked', sql: 'TINYINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'items', column: 'source_warehouse_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'work_centers', column: 'daily_capacity_minutes', sql: 'INT NOT NULL DEFAULT 480', sqlite: 'INTEGER NOT NULL DEFAULT 480' },
    { table: 'product_routings', column: 'inspection_required', sql: 'TINYINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'production_confirmations', column: 'operation_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'production_confirmations', column: 'shift_code', sql: `VARCHAR(16) NOT NULL DEFAULT 'DAY'`, sqlite: `TEXT NOT NULL DEFAULT 'DAY'` },
    { table: 'production_orders', column: 'backflushed_quantity', sql: 'DECIMAL(18,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'mrp_runs', column: 'time_fence_days', sql: 'INT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'mrp_proposals', column: 'source_warehouse_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'vouchers', column: 'ledger_id', sql: 'BIGINT NOT NULL DEFAULT 1', sqlite: 'INTEGER NOT NULL DEFAULT 1' },
    { table: 'vouchers', column: 'company_id', sql: 'BIGINT NOT NULL DEFAULT 1', sqlite: 'INTEGER NOT NULL DEFAULT 1' },
    { table: 'customers', column: 'tax_code_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'customers', column: 'discount_percent', sql: 'DECIMAL(6,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'customers', column: 'discount_days', sql: 'INT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'suppliers', column: 'tax_code_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'suppliers', column: 'discount_percent', sql: 'DECIMAL(6,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'suppliers', column: 'discount_days', sql: 'INT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'sales_invoices', column: 'subtotal_cents', sql: 'BIGINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'sales_invoices', column: 'tax_rate', sql: 'DECIMAL(6,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'sales_invoices', column: 'tax_amount_cents', sql: 'BIGINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'sales_invoices', column: 'tax_code_id', sql: 'BIGINT', sqlite: 'INTEGER' },
  ],
  V008: [
    { table: 'items', column: 'time_fence_days', sql: 'INT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'items', column: 'tax_code_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'purchase_orders', column: 'currency_code', sql: `VARCHAR(3) NOT NULL DEFAULT 'CNY'`, sqlite: `TEXT NOT NULL DEFAULT 'CNY'` },
    { table: 'purchase_orders', column: 'exchange_rate', sql: 'DECIMAL(18,6) NOT NULL DEFAULT 1', sqlite: 'NUMERIC NOT NULL DEFAULT 1' },
    { table: 'purchase_orders', column: 'company_id', sql: 'BIGINT NOT NULL DEFAULT 1', sqlite: 'INTEGER NOT NULL DEFAULT 1' },
    { table: 'sales_orders', column: 'currency_code', sql: `VARCHAR(3) NOT NULL DEFAULT 'CNY'`, sqlite: `TEXT NOT NULL DEFAULT 'CNY'` },
    { table: 'sales_orders', column: 'exchange_rate', sql: 'DECIMAL(18,6) NOT NULL DEFAULT 1', sqlite: 'NUMERIC NOT NULL DEFAULT 1' },
    { table: 'sales_orders', column: 'company_id', sql: 'BIGINT NOT NULL DEFAULT 1', sqlite: 'INTEGER NOT NULL DEFAULT 1' },
    { table: 'production_orders', column: 'company_id', sql: 'BIGINT NOT NULL DEFAULT 1', sqlite: 'INTEGER NOT NULL DEFAULT 1' },
    { table: 'vouchers', column: 'source_voucher_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'purchase_invoices', column: 'currency_code', sql: `VARCHAR(3) NOT NULL DEFAULT 'CNY'`, sqlite: `TEXT NOT NULL DEFAULT 'CNY'` },
    { table: 'purchase_invoices', column: 'exchange_rate', sql: 'DECIMAL(18,6) NOT NULL DEFAULT 1', sqlite: 'NUMERIC NOT NULL DEFAULT 1' },
    { table: 'purchase_invoices', column: 'foreign_amount_cents', sql: 'BIGINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'sales_invoices', column: 'currency_code', sql: `VARCHAR(3) NOT NULL DEFAULT 'CNY'`, sqlite: `TEXT NOT NULL DEFAULT 'CNY'` },
    { table: 'sales_invoices', column: 'exchange_rate', sql: 'DECIMAL(18,6) NOT NULL DEFAULT 1', sqlite: 'NUMERIC NOT NULL DEFAULT 1' },
    { table: 'sales_invoices', column: 'foreign_amount_cents', sql: 'BIGINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'sales_invoice_lines', column: 'tax_code_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'sales_invoice_lines', column: 'tax_rate', sql: 'DECIMAL(6,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'sales_invoice_lines', column: 'tax_amount_cents', sql: 'BIGINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'subledger_items', column: 'exchange_rate', sql: 'DECIMAL(18,6) NOT NULL DEFAULT 1', sqlite: 'NUMERIC NOT NULL DEFAULT 1' },
    { table: 'mrp_runs', column: 'forecast_consumption_strategy', sql: `VARCHAR(16) NOT NULL DEFAULT 'NEAREST'`, sqlite: `TEXT NOT NULL DEFAULT 'NEAREST'` },
    { table: 'mrp_runs', column: 'finite_capacity', sql: 'TINYINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'production_operations', column: 'scheduled_start_date', sql: 'DATE', sqlite: 'TEXT' },
    { table: 'production_operations', column: 'scheduled_end_date', sql: 'DATE', sqlite: 'TEXT' },
    { table: 'production_operations', column: 'scheduled_minutes', sql: 'INT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'approval_requests', column: 'current_step', sql: 'INT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'approval_requests', column: 'total_steps', sql: 'INT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'app_users', column: 'company_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'app_users', column: 'data_scope', sql: `VARCHAR(16) NOT NULL DEFAULT 'ALL'`, sqlite: `TEXT NOT NULL DEFAULT 'ALL'` },
    { table: 'supplier_returns', column: 'purchase_invoice_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'supplier_returns', column: 'replacement_order_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'tax_codes', column: 'effective_from', sql: 'DATE', sqlite: 'TEXT' },
    { table: 'tax_codes', column: 'effective_to', sql: 'DATE', sqlite: 'TEXT' },
    { table: 'demand_forecasts', column: 'forecast_version', sql: `VARCHAR(32) NOT NULL DEFAULT 'BASELINE'`, sqlite: `TEXT NOT NULL DEFAULT 'BASELINE'` },
  ],
  V009: [
    { table: 'warehouse_tasks', column: 'pick_sequence', sql: 'INT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'items', column: 'item_group_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'items', column: 'forecast_consumption_days', sql: 'INT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'items', column: 'company_id', sql: 'BIGINT NOT NULL DEFAULT 1', sqlite: 'INTEGER NOT NULL DEFAULT 1' },
    { table: 'customers', column: 'company_id', sql: 'BIGINT NOT NULL DEFAULT 1', sqlite: 'INTEGER NOT NULL DEFAULT 1' },
    { table: 'suppliers', column: 'company_id', sql: 'BIGINT NOT NULL DEFAULT 1', sqlite: 'INTEGER NOT NULL DEFAULT 1' },
    { table: 'warehouses', column: 'company_id', sql: 'BIGINT NOT NULL DEFAULT 1', sqlite: 'INTEGER NOT NULL DEFAULT 1' },
    { table: 'bills_of_material', column: 'company_id', sql: 'BIGINT NOT NULL DEFAULT 1', sqlite: 'INTEGER NOT NULL DEFAULT 1' },
    { table: 'product_routings', column: 'setup_minutes', sql: 'INT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'product_routings', column: 'parallel_machines', sql: 'INT NOT NULL DEFAULT 1', sqlite: 'INTEGER NOT NULL DEFAULT 1' },
    { table: 'production_operations', column: 'schedule_locked', sql: 'TINYINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'subcontract_orders', column: 'settled_flag', sql: 'TINYINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'subcontract_orders', column: 'settled_variance_cents', sql: 'BIGINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'subcontract_orders', column: 'short_closed', sql: 'TINYINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'subcontract_order_components', column: 'returned_quantity', sql: 'DECIMAL(18,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'subcontract_receipts', column: 'inspection_lot_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'purchase_invoice_lines', column: 'tax_code_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'purchase_invoice_lines', column: 'tax_rate', sql: 'DECIMAL(6,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'purchase_invoice_lines', column: 'tax_amount_cents', sql: 'BIGINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'purchase_invoice_lines', column: 'subtotal_cents', sql: 'BIGINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'purchase_invoice_reversals', column: 'reversal_date', sql: 'DATE', sqlite: 'TEXT' },
    { table: 'purchase_invoice_reversals', column: 'red_invoice_no', sql: 'VARCHAR(64)', sqlite: 'TEXT' },
    { table: 'supplier_return_lines', column: 'reversed_quantity', sql: 'DECIMAL(18,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'supplier_returns', column: 'replacement_status', sql: `VARCHAR(16) NOT NULL DEFAULT 'NONE'`, sqlite: `TEXT NOT NULL DEFAULT 'NONE'` },
    { table: 'supplier_returns', column: 'replacement_received_quantity', sql: 'DECIMAL(18,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'approval_policies', column: 'parallel_group', sql: 'INT', sqlite: 'INTEGER' },
    { table: 'approval_policies', column: 'approval_mode', sql: `VARCHAR(16) NOT NULL DEFAULT 'SINGLE'`, sqlite: `TEXT NOT NULL DEFAULT 'SINGLE'` },
    { table: 'approval_policies', column: 'condition_json', sql: 'TEXT', sqlite: 'TEXT' },
    { table: 'approval_policies', column: 'escalate_after_hours', sql: 'INT', sqlite: 'INTEGER' },
    { table: 'approval_policies', column: 'escalate_role_code', sql: 'VARCHAR(32)', sqlite: 'TEXT' },
    { table: 'approval_steps', column: 'parallel_group', sql: 'INT', sqlite: 'INTEGER' },
    { table: 'approval_steps', column: 'approval_mode', sql: `VARCHAR(16) NOT NULL DEFAULT 'SINGLE'`, sqlite: `TEXT NOT NULL DEFAULT 'SINGLE'` },
    { table: 'approval_steps', column: 'delegated_from', sql: 'VARCHAR(64)', sqlite: 'TEXT' },
    { table: 'approval_steps', column: 'escalated_flag', sql: 'TINYINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'app_users', column: 'org_unit_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'item_sources', column: 'min_transfer_quantity', sql: 'DECIMAL(18,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'item_sources', column: 'transfer_multiple', sql: 'DECIMAL(18,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'purchase_orders', column: 'approval_status', sql: `VARCHAR(16) NOT NULL DEFAULT 'NONE'`, sqlite: `TEXT NOT NULL DEFAULT 'NONE'` },
    { table: 'sales_orders', column: 'approval_status', sql: `VARCHAR(16) NOT NULL DEFAULT 'NONE'`, sqlite: `TEXT NOT NULL DEFAULT 'NONE'` },
    { table: 'fixed_assets', column: 'impairment_cents', sql: 'BIGINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'fixed_assets', column: 'revaluation_reserve_cents', sql: 'BIGINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'fixed_assets', column: 'revalued_cost_cents', sql: 'BIGINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
  ],
  V010: [
    { table: 'warehouse_locations', column: 'zone_code', sql: 'VARCHAR(16)', sqlite: 'TEXT' },
    { table: 'warehouse_locations', column: 'pick_order', sql: 'INT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'warehouse_locations', column: 'capacity', sql: 'DECIMAL(18,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'warehouse_waves', column: 'strategy', sql: `VARCHAR(16) NOT NULL DEFAULT 'LOCATION'`, sqlite: `TEXT NOT NULL DEFAULT 'LOCATION'` },
    { table: 'items', column: 'setup_group', sql: 'VARCHAR(32)', sqlite: 'TEXT' },
    { table: 'subcontract_orders', column: 'loss_rate_percent', sql: 'DECIMAL(6,2) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'subcontract_order_components', column: 'loss_quantity', sql: 'DECIMAL(18,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'companies', column: 'ownership_percent', sql: 'DECIMAL(6,2) NOT NULL DEFAULT 100', sqlite: 'NUMERIC NOT NULL DEFAULT 100' },
    { table: 'purchase_orders', column: 'org_unit_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'sales_orders', column: 'org_unit_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'production_orders', column: 'org_unit_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'production_orders', column: 'approval_status', sql: `VARCHAR(16) NOT NULL DEFAULT 'NONE'`, sqlite: `TEXT NOT NULL DEFAULT 'NONE'` },
    { table: 'production_operations', column: 'machine_no', sql: 'INT', sqlite: 'INTEGER' },
    { table: 'item_sources', column: 'transfer_transit_days', sql: 'INT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'item_sources', column: 'max_transfer_per_day', sql: 'DECIMAL(18,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'purchase_invoice_reversals', column: 'status', sql: `VARCHAR(16) NOT NULL DEFAULT 'POSTED'`, sqlite: `TEXT NOT NULL DEFAULT 'POSTED'` },
    { table: 'purchase_invoice_reversals', column: 'tax_adjustment_cents', sql: 'BIGINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'purchase_invoice_reversals', column: 'voided_at', sql: 'DATETIME', sqlite: 'TEXT' },
    { table: 'purchase_invoice_reversals', column: 'void_voucher_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'purchase_invoice_reversals', column: 'void_reason', sql: 'VARCHAR(255)', sqlite: 'TEXT' },
    { table: 'purchase_invoice_reversals', column: 'updated_at', sql: 'DATETIME', sqlite: 'TEXT' },
    { table: 'supplier_return_lines', column: 'replaced_quantity', sql: 'DECIMAL(18,3) NOT NULL DEFAULT 0', sqlite: 'NUMERIC NOT NULL DEFAULT 0' },
    { table: 'shipments', column: 'load_plan_id', sql: 'BIGINT', sqlite: 'INTEGER' },
    { table: 'shipments', column: 'freight_cost_cents', sql: 'BIGINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'shipments', column: 'freight_settled_flag', sql: 'TINYINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'audit_logs', column: 'prev_hash', sql: 'VARCHAR(64)', sqlite: 'TEXT' },
    { table: 'audit_logs', column: 'entry_hash', sql: 'VARCHAR(64)', sqlite: 'TEXT' },
    { table: 'fixed_assets', column: 'revaluation_date', sql: 'DATE', sqlite: 'TEXT' },
    { table: 'fixed_assets', column: 'accumulated_at_revaluation_cents', sql: 'BIGINT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'mrp_proposals', column: 'priority', sql: 'INT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
    { table: 'mrp_proposals', column: 'queue_seq', sql: 'INT NOT NULL DEFAULT 0', sqlite: 'INTEGER NOT NULL DEFAULT 0' },
  ],
};
