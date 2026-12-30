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
};
