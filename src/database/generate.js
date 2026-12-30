import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tables } from './schema/tables.js';
import { dictionaries } from './schema/dict-seed.js';

const root = dirname(fileURLToPath(import.meta.url));
const utc = new Date().toISOString().slice(0, 19).replace('T', ' ');
const today = utc.slice(0, 10);
const monthStart = `${today.slice(0, 7)}-01`;
const monthEndDate = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).toISOString().slice(0, 10);
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;

function schemaFor(client) {
  const statements = client === 'sqlite' ? ['PRAGMA foreign_keys = ON;'] : [];
  statements.push(client === 'sqlite'
    ? `CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);`
    : `CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(32) PRIMARY KEY, applied_at DATETIME NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;`);
  for (const [name, definition] of Object.entries(tables)) {
    const body = client === 'sqlite' ? definition.sqlite : definition.sql;
    const suffix = client === 'mysql' ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' : '';
    statements.push(`CREATE TABLE IF NOT EXISTS ${name} (${body})${suffix};`);
  }
  const indexes = [
    ['idx_purchase_orders_status_date', 'purchase_orders(status, order_date)'],
    ['idx_sales_orders_status_date', 'sales_orders(status, order_date)'],
    ['idx_production_orders_status_date', 'production_orders(status, order_date)'],
    ['idx_inventory_transactions_item_date', 'inventory_transactions(item_id, created_at)'],
    ['idx_vouchers_date', 'vouchers(voucher_date)'],
    ['idx_voucher_lines_account', 'voucher_lines(account_code, created_at)'],
  ];
  for (const [name, target] of indexes) statements.push(client === 'sqlite'
    ? `CREATE INDEX IF NOT EXISTS ${name} ON ${target};`
    : `CREATE INDEX ${name} ON ${target};`);
  return statements;
}

function dictionarySql(client) {
  const statements = [];
  for (const [type, values] of Object.entries(dictionaries)) {
    const typeConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE name=VALUES(name)' : 'ON CONFLICT(code) DO NOTHING';
    statements.push(`INSERT INTO dictionary_types (code, name, created_at, updated_at) VALUES (${quote(type)}, ${quote(type)}, ${quote(utc)}, ${quote(utc)}) ${typeConflict};`);
    for (const [index, [code, name]] of values.entries()) {
      if (client === 'mysql') {
        statements.push(`INSERT INTO dictionary_items (type_code, code, name, sort_order, created_at, updated_at) VALUES (${quote(type)}, ${quote(code)}, ${quote(name)}, ${index + 1}, ${quote(utc)}, ${quote(utc)}) ON DUPLICATE KEY UPDATE name=VALUES(name);`);
      } else {
        statements.push(`INSERT INTO dictionary_items (type_code, code, name, sort_order, created_at, updated_at) VALUES (${quote(type)}, ${quote(code)}, ${quote(name)}, ${index + 1}, ${quote(utc)}, ${quote(utc)}) ON CONFLICT(type_code, code) DO NOTHING;`);
      }
    }
  }
  return statements;
}

function demoSql(client) {
  const statements = [
    `INSERT INTO warehouses (id, code, name, active_flag, created_at, updated_at) VALUES (1, 'MAIN', '主仓库', 1, '${utc}', '${utc}');`,
    `INSERT INTO suppliers (id, code, name, active_flag, created_at, updated_at) VALUES (1, 'SUP-001', '示例供应商', 1, '${utc}', '${utc}');`,
    `INSERT INTO customers (id, code, name, active_flag, created_at, updated_at) VALUES (1, 'CUS-001', '示例客户', 1, '${utc}', '${utc}');`,
    `INSERT INTO items (id, code, name, item_type, unit, standard_cost_cents, active_flag, created_at, updated_at) VALUES (1, 'RM-ALU', '铝型材', 'RAW', '件', 500, 1, '${utc}', '${utc}'), (2, 'FG-UNIT', '装配组件', 'FINISHED', '件', 1500, 1, '${utc}', '${utc}');`,
    `INSERT INTO bills_of_material (id, code, output_item_id, active_flag, created_at, updated_at) VALUES (1, 'BOM-FG-UNIT', 2, 1, '${utc}', '${utc}');`,
    `INSERT INTO bill_of_material_lines (id, bom_id, component_item_id, quantity_per_unit, created_at, updated_at) VALUES (1, 1, 1, 2, '${utc}', '${utc}');`,
    `INSERT INTO inventory_balances (id, item_id, warehouse_id, quantity, average_cost_cents, created_at, updated_at) VALUES (1, 1, 1, 50, 500, '${utc}', '${utc}'), (2, 2, 1, 10, 1500, '${utc}', '${utc}');`,
    `INSERT INTO accounting_events (id, event_type, source_type, source_id, amount_cents, status, occurred_at, created_at, updated_at) VALUES (1, 'OPENING_BALANCE', 'SYSTEM', 1, 40000, 'POSTED', '${utc}', '${utc}', '${utc}');`,
    `INSERT INTO accounting_periods (id, period_code, start_date, end_date, status, created_at, updated_at) VALUES (1, '${today.slice(0, 7)}', '${monthStart}', '${monthEndDate}', 'OPEN', '${utc}', '${utc}');`,
    `INSERT INTO vouchers (id, voucher_no, event_id, voucher_date, summary, status, created_at, updated_at) VALUES (1, 'JV-OPENING-0001', 1, '${today}', '演示期初库存', 'POSTED', '${utc}', '${utc}');`,
    `INSERT INTO voucher_lines (id, voucher_id, line_no, account_code, account_name, debit_cents, credit_cents, source_type, source_id, created_at) VALUES (1, 1, 1, '1405', '库存商品', 40000, 0, 'SYSTEM', 1, '${utc}'), (2, 1, 2, '3001', '实收资本/期初权益', 0, 40000, 'SYSTEM', 1, '${utc}');`,
  ];
  const mappings = [
    ['PURCHASE_RECEIPT', 1, '1405', '库存商品', 'DEBIT'], ['PURCHASE_RECEIPT', 2, '2202', '应付暂估', 'CREDIT'],
    ['SALES_SHIPMENT', 1, '5001', '主营业务成本', 'DEBIT'], ['SALES_SHIPMENT', 2, '1405', '库存商品', 'CREDIT'],
    ['SALES_INVOICE', 1, '1122', '应收账款', 'DEBIT'], ['SALES_INVOICE', 2, '6001', '主营业务收入', 'CREDIT'],
    ['PRODUCTION_ISSUE', 1, '5002', '生产成本-材料', 'DEBIT'], ['PRODUCTION_ISSUE', 2, '1405', '库存商品', 'CREDIT'],
    ['PRODUCTION_RECEIPT', 1, '1405', '库存商品', 'DEBIT'], ['PRODUCTION_RECEIPT', 2, '5002', '生产成本-材料', 'CREDIT'],
    ['ADJUSTMENT_IN', 1, '1405', '库存商品', 'DEBIT'], ['ADJUSTMENT_IN', 2, '5301', '库存盘盈', 'CREDIT'],
    ['ADJUSTMENT_OUT', 1, '5302', '库存盘亏', 'DEBIT'], ['ADJUSTMENT_OUT', 2, '1405', '库存商品', 'CREDIT'],
  ];
  for (const [event, line, code, name, side] of mappings) {
    const conflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE account_name=VALUES(account_name)' : 'ON CONFLICT(event_type, line_no) DO NOTHING';
    statements.push(`INSERT INTO account_mappings (event_type, line_no, account_code, account_name, side, created_at, updated_at) VALUES ('${event}', ${line}, '${code}', '${name}', '${side}', '${utc}', '${utc}') ${conflict};`);
  }
  return statements;
}

async function output(client) {
  const dir = join(root, client);
  await mkdir(join(dir, 'migrations'), { recursive: true });
  const schema = schemaFor(client);
  const seedDict = dictionarySql(client);
  const demo = demoSql(client);
  await writeFile(join(dir, 'init.sql'), `${schema.join('\n')}\n${seedDict.join('\n')}\nINSERT INTO schema_migrations (version, applied_at) VALUES ('V001', '${utc}');\n`, 'utf8');
  await writeFile(join(dir, 'seed-dict.sql'), `${seedDict.join('\n')}\n`, 'utf8');
  await writeFile(join(dir, 'seed-demo.sql'), `${demo.join('\n')}\n`, 'utf8');
  await writeFile(join(dir, 'migrations', 'V001__init.sql'), `${schema.join('\n')}\n${seedDict.join('\n')}\n`, 'utf8');
}

await Promise.all(['sqlite', 'mysql'].map(output));
console.log('Generated SQLite and MySQL schema, migrations, dictionary seeds, and demo data.');
