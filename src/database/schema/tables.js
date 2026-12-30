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
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, code VARCHAR(32) NOT NULL UNIQUE, name VARCHAR(128) NOT NULL, item_type VARCHAR(16) NOT NULL, unit VARCHAR(16) NOT NULL, standard_cost_cents BIGINT NOT NULL DEFAULT 0, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, item_type TEXT NOT NULL, unit TEXT NOT NULL, standard_cost_cents INTEGER NOT NULL DEFAULT 0, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  customers: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, code VARCHAR(32) NOT NULL UNIQUE, name VARCHAR(128) NOT NULL, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
  },
  suppliers: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, code VARCHAR(32) NOT NULL UNIQUE, name VARCHAR(128) NOT NULL, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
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
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, order_no VARCHAR(32) NOT NULL UNIQUE, supplier_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, status VARCHAR(16) NOT NULL, order_date DATE NOT NULL, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(supplier_id) REFERENCES suppliers(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, order_no TEXT NOT NULL UNIQUE, supplier_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, status TEXT NOT NULL, order_date TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(supplier_id) REFERENCES suppliers(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  purchase_order_lines: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, order_id BIGINT NOT NULL, item_id BIGINT NOT NULL, ordered_quantity DECIMAL(18,3) NOT NULL, received_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, unit_price_cents BIGINT NOT NULL, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(order_id) REFERENCES purchase_orders(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, item_id INTEGER NOT NULL, ordered_quantity NUMERIC NOT NULL, received_quantity NUMERIC NOT NULL DEFAULT 0, unit_price_cents INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(order_id) REFERENCES purchase_orders(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
  },
  sales_orders: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, order_no VARCHAR(32) NOT NULL UNIQUE, customer_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, status VARCHAR(16) NOT NULL, order_date DATE NOT NULL, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(customer_id) REFERENCES customers(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, order_no TEXT NOT NULL UNIQUE, customer_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, status TEXT NOT NULL, order_date TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(customer_id) REFERENCES customers(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  sales_order_lines: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, order_id BIGINT NOT NULL, item_id BIGINT NOT NULL, ordered_quantity DECIMAL(18,3) NOT NULL, shipped_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, unit_price_cents BIGINT NOT NULL, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(order_id) REFERENCES sales_orders(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, item_id INTEGER NOT NULL, ordered_quantity NUMERIC NOT NULL, shipped_quantity NUMERIC NOT NULL DEFAULT 0, unit_price_cents INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(order_id) REFERENCES sales_orders(id), FOREIGN KEY(item_id) REFERENCES items(id)`,
  },
  production_orders: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, order_no VARCHAR(32) NOT NULL UNIQUE, output_item_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, planned_quantity DECIMAL(18,3) NOT NULL, issued_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, issued_cost_cents BIGINT NOT NULL DEFAULT 0, completed_quantity DECIMAL(18,3) NOT NULL DEFAULT 0, status VARCHAR(16) NOT NULL, order_date DATE NOT NULL, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(output_item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, order_no TEXT NOT NULL UNIQUE, output_item_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, planned_quantity NUMERIC NOT NULL, issued_quantity NUMERIC NOT NULL DEFAULT 0, issued_cost_cents INTEGER NOT NULL DEFAULT 0, completed_quantity NUMERIC NOT NULL DEFAULT 0, status TEXT NOT NULL, order_date TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(output_item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  inventory_balances: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, item_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, quantity DECIMAL(18,3) NOT NULL DEFAULT 0, average_cost_cents BIGINT NOT NULL DEFAULT 0, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(item_id, warehouse_id), FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, quantity NUMERIC NOT NULL DEFAULT 0, average_cost_cents INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(item_id, warehouse_id), FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
  },
  inventory_transactions: {
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, event_type VARCHAR(32) NOT NULL, item_id BIGINT NOT NULL, warehouse_id BIGINT NOT NULL, quantity DECIMAL(18,3) NOT NULL, unit_cost_cents BIGINT NOT NULL, source_type VARCHAR(32) NOT NULL, source_id BIGINT NOT NULL, created_at DATETIME NOT NULL, FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, event_type TEXT NOT NULL, item_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, quantity NUMERIC NOT NULL, unit_cost_cents INTEGER NOT NULL, source_type TEXT NOT NULL, source_id INTEGER NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(item_id) REFERENCES items(id), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)`,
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
    sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, voucher_no VARCHAR(32) NOT NULL UNIQUE, event_id BIGINT NOT NULL UNIQUE, voucher_date DATE NOT NULL, summary VARCHAR(255) NOT NULL, status VARCHAR(16) NOT NULL, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(event_id) REFERENCES accounting_events(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, voucher_no TEXT NOT NULL UNIQUE, event_id INTEGER NOT NULL UNIQUE, voucher_date TEXT NOT NULL, summary TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(event_id) REFERENCES accounting_events(id)`,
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
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, work_center_code VARCHAR(32) NOT NULL UNIQUE, work_center_name VARCHAR(128) NOT NULL, cost_center_id BIGINT NOT NULL, labor_rate_cents_per_hour BIGINT NOT NULL DEFAULT 0, overhead_rate_cents_per_hour BIGINT NOT NULL DEFAULT 0, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, FOREIGN KEY(cost_center_id) REFERENCES cost_centers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, work_center_code TEXT NOT NULL UNIQUE, work_center_name TEXT NOT NULL, cost_center_id INTEGER NOT NULL, labor_rate_cents_per_hour INTEGER NOT NULL DEFAULT 0, overhead_rate_cents_per_hour INTEGER NOT NULL DEFAULT 0, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(cost_center_id) REFERENCES cost_centers(id)`,
  },
  product_routings: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, output_item_id BIGINT NOT NULL, operation_code VARCHAR(32) NOT NULL, operation_name VARCHAR(128) NOT NULL, work_center_id BIGINT NOT NULL, sequence_no INT NOT NULL, standard_minutes_per_unit DECIMAL(12,3) NOT NULL, active_flag TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(output_item_id, operation_code), FOREIGN KEY(output_item_id) REFERENCES items(id), FOREIGN KEY(work_center_id) REFERENCES work_centers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, output_item_id INTEGER NOT NULL, operation_code TEXT NOT NULL, operation_name TEXT NOT NULL, work_center_id INTEGER NOT NULL, sequence_no INTEGER NOT NULL, standard_minutes_per_unit NUMERIC NOT NULL, active_flag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(output_item_id, operation_code), FOREIGN KEY(output_item_id) REFERENCES items(id), FOREIGN KEY(work_center_id) REFERENCES work_centers(id)`,
  },
  production_confirmations: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, production_order_id BIGINT NOT NULL, routing_id BIGINT NOT NULL, confirmation_no VARCHAR(32) NOT NULL UNIQUE, confirmed_quantity DECIMAL(18,3) NOT NULL, labor_minutes DECIMAL(18,3) NOT NULL, labor_cost_cents BIGINT NOT NULL, overhead_cost_cents BIGINT NOT NULL, voucher_id BIGINT NOT NULL, confirmation_date DATE NOT NULL, created_at DATETIME NOT NULL, FOREIGN KEY(production_order_id) REFERENCES production_orders(id), FOREIGN KEY(routing_id) REFERENCES product_routings(id), FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, production_order_id INTEGER NOT NULL, routing_id INTEGER NOT NULL, confirmation_no TEXT NOT NULL UNIQUE, confirmed_quantity NUMERIC NOT NULL, labor_minutes NUMERIC NOT NULL, labor_cost_cents INTEGER NOT NULL, overhead_cost_cents INTEGER NOT NULL, voucher_id INTEGER NOT NULL, confirmation_date TEXT NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(production_order_id) REFERENCES production_orders(id), FOREIGN KEY(routing_id) REFERENCES product_routings(id), FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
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
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, invoice_no VARCHAR(32) NOT NULL UNIQUE, supplier_id BIGINT NOT NULL, purchase_order_id BIGINT NOT NULL, invoice_date DATE NOT NULL, amount_cents BIGINT NOT NULL, voucher_id BIGINT NOT NULL, status VARCHAR(16) NOT NULL, created_at DATETIME NOT NULL, FOREIGN KEY(supplier_id) REFERENCES suppliers(id), FOREIGN KEY(purchase_order_id) REFERENCES purchase_orders(id), FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_no TEXT NOT NULL UNIQUE, supplier_id INTEGER NOT NULL, purchase_order_id INTEGER NOT NULL, invoice_date TEXT NOT NULL, amount_cents INTEGER NOT NULL, voucher_id INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(supplier_id) REFERENCES suppliers(id), FOREIGN KEY(purchase_order_id) REFERENCES purchase_orders(id), FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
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
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, invoice_no VARCHAR(32) NOT NULL UNIQUE, customer_id BIGINT NOT NULL, sales_order_id BIGINT NOT NULL, invoice_date DATE NOT NULL, amount_cents BIGINT NOT NULL, voucher_id BIGINT NOT NULL, status VARCHAR(16) NOT NULL, created_at DATETIME NOT NULL, FOREIGN KEY(customer_id) REFERENCES customers(id), FOREIGN KEY(sales_order_id) REFERENCES sales_orders(id), FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_no TEXT NOT NULL UNIQUE, customer_id INTEGER NOT NULL, sales_order_id INTEGER NOT NULL, invoice_date TEXT NOT NULL, amount_cents INTEGER NOT NULL, voucher_id INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(customer_id) REFERENCES customers(id), FOREIGN KEY(sales_order_id) REFERENCES sales_orders(id), FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
  },
  sales_invoice_lines: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, invoice_id BIGINT NOT NULL, sales_order_line_id BIGINT NOT NULL, invoiced_quantity DECIMAL(18,3) NOT NULL, unit_price_cents BIGINT NOT NULL, created_at DATETIME NOT NULL, FOREIGN KEY(invoice_id) REFERENCES sales_invoices(id), FOREIGN KEY(sales_order_line_id) REFERENCES sales_order_lines(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id INTEGER NOT NULL, sales_order_line_id INTEGER NOT NULL, invoiced_quantity NUMERIC NOT NULL, unit_price_cents INTEGER NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(invoice_id) REFERENCES sales_invoices(id), FOREIGN KEY(sales_order_line_id) REFERENCES sales_order_lines(id)`,
  },
  subledger_items: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, party_type VARCHAR(16) NOT NULL, party_id BIGINT NOT NULL, document_type_code VARCHAR(16) NOT NULL, document_id BIGINT NOT NULL, voucher_id BIGINT NOT NULL, currency_code VARCHAR(3) NOT NULL DEFAULT 'CNY', original_amount_cents BIGINT NOT NULL, open_amount_cents BIGINT NOT NULL, due_date DATE NOT NULL, status VARCHAR(16) NOT NULL, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(party_type, document_type_code, document_id), FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, party_type TEXT NOT NULL, party_id INTEGER NOT NULL, document_type_code TEXT NOT NULL, document_id INTEGER NOT NULL, voucher_id INTEGER NOT NULL, currency_code TEXT NOT NULL DEFAULT 'CNY', original_amount_cents INTEGER NOT NULL, open_amount_cents INTEGER NOT NULL, due_date TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(party_type, document_type_code, document_id), FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
  },
  cash_documents: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, cash_document_no VARCHAR(32) NOT NULL UNIQUE, direction VARCHAR(16) NOT NULL, party_type VARCHAR(16) NOT NULL, party_id BIGINT NOT NULL, bank_account_code VARCHAR(32) NOT NULL, amount_cents BIGINT NOT NULL, transaction_date DATE NOT NULL, voucher_id BIGINT NOT NULL, status VARCHAR(16) NOT NULL, created_at DATETIME NOT NULL, FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, cash_document_no TEXT NOT NULL UNIQUE, direction TEXT NOT NULL, party_type TEXT NOT NULL, party_id INTEGER NOT NULL, bank_account_code TEXT NOT NULL, amount_cents INTEGER NOT NULL, transaction_date TEXT NOT NULL, voucher_id INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(voucher_id) REFERENCES vouchers(id)`,
  },
  subledger_clearings: {
    since: 'V002', sql: `id BIGINT PRIMARY KEY AUTO_INCREMENT, cash_document_id BIGINT NOT NULL, subledger_item_id BIGINT NOT NULL, amount_cents BIGINT NOT NULL, created_at DATETIME NOT NULL, UNIQUE(cash_document_id, subledger_item_id), FOREIGN KEY(cash_document_id) REFERENCES cash_documents(id), FOREIGN KEY(subledger_item_id) REFERENCES subledger_items(id)`,
    sqlite: `id INTEGER PRIMARY KEY AUTOINCREMENT, cash_document_id INTEGER NOT NULL, subledger_item_id INTEGER NOT NULL, amount_cents INTEGER NOT NULL, created_at TEXT NOT NULL, UNIQUE(cash_document_id, subledger_item_id), FOREIGN KEY(cash_document_id) REFERENCES cash_documents(id), FOREIGN KEY(subledger_item_id) REFERENCES subledger_items(id)`,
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
};
