import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tables, columnAdditions } from './schema/tables.js';
import { dictionaries } from './schema/dict-seed.js';

const root = dirname(fileURLToPath(import.meta.url));
const utc = new Date().toISOString().slice(0, 19).replace('T', ' ');
const today = utc.slice(0, 10);
const monthStart = `${today.slice(0, 7)}-01`;
const monthEndDate = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).toISOString().slice(0, 10);
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;

const CURRENT_VERSION = 'V011';

function tableBodyWithAdditions(name, definition, client, version) {
  let body = client === 'sqlite' ? definition.sqlite : definition.sql;
  for (const [columnVersion, additions] of Object.entries(columnAdditions)) {
    if (columnVersion > version) continue;
    for (const addition of additions) {
      if (addition.table !== name) continue;
      const present = new RegExp(`(?:^|[(,\\s])${addition.column}(?:\\s|,|$)`).test(body);
      if (present) continue;
      const columnSql = client === 'sqlite' ? addition.sqlite : addition.sql;
      const constraintIndex = body.search(/,\s*(?:UNIQUE\s*\(|FOREIGN KEY\s*\(|PRIMARY KEY\s*\()/i);
      if (constraintIndex === -1) body = `${body}, ${addition.column} ${columnSql}`;
      else body = `${body.slice(0, constraintIndex)}, ${addition.column} ${columnSql}${body.slice(constraintIndex)}`;
    }
  }
  return body;
}

function schemaFor(client, version = CURRENT_VERSION, minVersion = 'V001') {
  const statements = client === 'sqlite' ? ['PRAGMA foreign_keys = ON;'] : [];
  statements.push(client === 'sqlite'
    ? `CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);`
    : `CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(32) PRIMARY KEY, applied_at DATETIME NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;`);
  for (const [name, definition] of Object.entries(tables)) {
    const since = definition.since ?? 'V001';
    if (since > version || since < minVersion) continue;
    const body = tableBodyWithAdditions(name, definition, client, version);
    const suffix = client === 'mysql' ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' : '';
    statements.push(`CREATE TABLE IF NOT EXISTS ${name} (${body})${suffix};`);
  }
  const indexes = [
    ['V001', 'idx_purchase_orders_status_date', 'purchase_orders(status, order_date)'],
    ['V001', 'idx_sales_orders_status_date', 'sales_orders(status, order_date)'],
    ['V001', 'idx_production_orders_status_date', 'production_orders(status, order_date)'],
    ['V001', 'idx_inventory_transactions_item_date', 'inventory_transactions(item_id, created_at)'],
    ['V001', 'idx_vouchers_date', 'vouchers(voucher_date)'],
    ['V001', 'idx_voucher_lines_account', 'voucher_lines(account_code, created_at)'],
    ['V002', 'idx_account_balances_period', 'account_period_balances(period_code, account_code)'],
    ['V002', 'idx_subledger_party_status', 'subledger_items(party_type, party_id, status)'],
    ['V002', 'idx_voucher_dimension_type', 'voucher_dimensions(dimension_type, dimension_id)'],
    ['V002', 'idx_production_confirmations_order', 'production_confirmations(production_order_id, confirmation_date)'],
    ['V003', 'idx_inspection_lots_status', 'inspection_lots(status, item_id)'],
    ['V003', 'idx_inspection_results_lot', 'inspection_results(lot_id, characteristic_id)'],
    ['V003', 'idx_mrp_elements_run_item', 'mrp_elements(run_id, item_id, warehouse_id)'],
    ['V003', 'idx_mrp_proposals_run_status', 'mrp_proposals(run_id, status)'],
    ['V003', 'idx_mrp_traces_run_item', 'mrp_bucket_traces(run_id, item_id, warehouse_id, bucket_date)'],
    ['V003', 'idx_purchase_requisitions_status', 'purchase_requisitions(status, required_date)'],
    ['V003', 'idx_pir_item_date', 'planned_independent_requirements(item_id, requirement_date)'],
    ['V005', 'idx_purchase_invoices_supplier_no', 'purchase_invoices(supplier_id, supplier_invoice_no)'],
    ['V005', 'idx_purchase_quotes_rfq', 'purchase_quotes(rfq_id, supplier_id)'],
    ['V005', 'idx_purchase_contract_lines_contract', 'purchase_contract_lines(contract_id, item_id)'],
    ['V005', 'idx_purchase_invoice_holds_status', 'purchase_invoice_holds(status, purchase_order_id)'],
    ['V005', 'idx_sales_price_conditions_item', 'sales_price_conditions(item_id, customer_id, active_flag)'],
    ['V005', 'idx_sales_return_lines_order_line', 'sales_return_lines(sales_order_line_id)'],
    ['V005', 'idx_sales_returns_order', 'sales_returns(sales_order_id)'],
    ['V005', 'idx_quality_capas_ncr', 'quality_capas(ncr_id, status)'],
    ['V005', 'idx_quality_capa_actions_capa', 'quality_capa_actions(capa_id, status)'],
    ['V005', 'idx_purchase_requisition_conversions_pr', 'purchase_requisition_conversions(requisition_id)'],
    ['V006', 'uniq_purchase_invoices_supplier_invoice', 'purchase_invoices(supplier_id, supplier_invoice_no)', true],
    ['V006', 'idx_cash_documents_refund_of', 'cash_documents(refund_of_id)'],
    ['V006', 'idx_credit_memo_allocations_memo', 'credit_memo_allocations(credit_memo_id)'],
    ['V007', 'idx_warehouse_tasks_status', 'warehouse_tasks(warehouse_id, status, task_type)'],
    ['V007', 'idx_inventory_batches_item', 'inventory_batches(item_id, warehouse_id, expiry_date)'],
    ['V007', 'idx_stock_transfers_status', 'stock_transfers(from_warehouse_id, to_warehouse_id, status)'],
    ['V007', 'uniq_atp_reservations_line', 'atp_reservations(sales_order_line_id)', true],
    ['V007', 'idx_production_operations_order', 'production_operations(production_order_id, sequence_no)'],
    ['V007', 'idx_production_material_issues_order', 'production_material_issues(production_order_id, item_id)'],
    ['V007', 'idx_demand_forecasts_item', 'demand_forecasts(item_id, warehouse_id, forecast_date)'],
    ['V007', 'idx_supplier_returns_supplier', 'supplier_returns(supplier_id, return_date)'],
    ['V007', 'idx_exchange_rates_pair', 'exchange_rates(from_currency, to_currency, effective_date)'],
    ['V007', 'idx_payment_proposals_status', 'payment_proposals(status, supplier_id)'],
    ['V007', 'idx_payment_proposal_lines_proposal', 'payment_proposal_lines(proposal_id, subledger_item_id)'],
    ['V007', 'idx_bank_statement_lines_statement', 'bank_statement_lines(statement_id, match_status)'],
    ['V007', 'idx_approval_requests_status', 'approval_requests(status, reference_type, reference_id)'],
    ['V007', 'idx_audit_logs_created', 'audit_logs(created_at, actor)'],
    ['V007', 'uniq_master_data_versions', 'master_data_versions(entity_type, entity_id, version_no)', true],
    ['V008', 'idx_item_sources_item', 'item_sources(item_id, warehouse_id, priority)'],
    ['V008', 'idx_approval_steps_request', 'approval_steps(request_id, step_no)'],
    ['V008', 'idx_ledger_rules_source', 'ledger_rules(source_ledger_id, target_ledger_id)'],
    ['V008', 'idx_subcontract_orders_status', 'subcontract_orders(status, supplier_id)'],
    ['V008', 'uniq_approval_policies_type_step', 'approval_policies(request_type, step_no)', true],
    ['V008', 'uniq_fx_revaluations_period', 'fx_revaluations(period_code, currency_code)', true],
    ['V008', 'idx_packages_order', 'packages(sales_order_id, status)'],
    ['V008', 'idx_purchase_invoice_reversals_invoice', 'purchase_invoice_reversals(invoice_id)'],
    ['V009', 'idx_approval_delegations_delegate', 'approval_delegations(delegate_username, active_flag)'],
    ['V009', 'idx_purchase_invoice_reversal_lines_reversal', 'purchase_invoice_reversal_lines(reversal_id)'],
    ['V009', 'idx_subcontract_returns_order', 'subcontract_returns(order_id)'],
    ['V009', 'idx_shipments_package', 'shipments(package_id)'],
    ['V009', 'idx_vouchers_company_date', 'vouchers(company_id, voucher_date)'],
    ['V009', 'idx_items_company', 'items(company_id)'],
    ['V009', 'idx_purchase_orders_company', 'purchase_orders(company_id)'],
    ['V009', 'idx_sales_orders_company', 'sales_orders(company_id)'],
    ['V010', 'uniq_setup_matrices', 'setup_matrices(work_center_id, from_group, to_group)', true],
    ['V010', 'uniq_subcontract_price_tiers', 'subcontract_price_tiers(supplier_id, item_id, min_quantity)', true],
    ['V010', 'idx_load_plans_status', 'load_plans(status, departure_date)'],
    ['V010', 'uniq_shipment_packages', 'shipment_packages(shipment_id, package_id)', true],
    ['V010', 'idx_shipment_tracking_events_shipment', 'shipment_tracking_events(shipment_id, event_time)'],
    ['V010', 'idx_field_permission_policies_entity', 'field_permission_policies(entity_type)'],
    ['V010', 'idx_audit_archives_range', 'audit_archives(from_id, to_id)'],
    ['V010', 'idx_supplier_claims_supplier', 'supplier_claims(supplier_id, status)'],
    ['V010', 'idx_purchase_orders_org', 'purchase_orders(org_unit_id)'],
    ['V010', 'idx_sales_orders_org', 'sales_orders(org_unit_id)'],
    ['V010', 'idx_production_orders_org', 'production_orders(org_unit_id)'],
    ['V011', 'idx_work_orders_status', 'work_orders(status, planned_start_date)'],
    ['V011', 'idx_work_orders_production', 'work_orders(production_order_id)'],
    ['V011', 'idx_work_orders_parent', 'work_orders(parent_work_order_id)'],
    ['V011', 'idx_wo_operations_status', 'work_order_operations(work_order_id, status)'],
    ['V011', 'uniq_wo_reports_idem', 'work_order_reports(idempotency_key)', true],
    ['V011', 'idx_wo_reports_wo', 'work_order_reports(work_order_id, report_date)'],
    ['V011', 'idx_wo_issues_wo', 'work_order_issues(work_order_id)'],
    ['V011', 'uniq_wo_costs_wo', 'work_order_costs(work_order_id)', true],
    ['V011', 'idx_wo_receipts_wo', 'work_order_receipts(work_order_id)'],
    ['V011', 'idx_wo_dispositions_wo', 'work_order_dispositions(work_order_id, disposition_type)'],
  ];
  for (const [indexVersion, name, target, unique = false] of indexes) {
    if (indexVersion > version || indexVersion < minVersion) continue;
    const uniqueKeyword = unique ? 'UNIQUE ' : '';
    statements.push(client === 'sqlite'
    ? `CREATE ${uniqueKeyword}INDEX IF NOT EXISTS ${name} ON ${target};`
    : `CREATE ${uniqueKeyword}INDEX ${name} ON ${target};`);
  }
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

function configurationSql(client) {
  const statements = [];
  const accounts = [
    ['1002', '银行存款', 'ASSET', 'DEBIT', 'NONE', 0], ['1122', '应收账款', 'ASSET', 'DEBIT', 'CUSTOMER', 1],
    ['1405', '库存商品', 'ASSET', 'DEBIT', 'NONE', 0], ['1408', '生产成本-WIP资产', 'ASSET', 'DEBIT', 'NONE', 0],
    ['2202', '应付暂估/收货发票差异', 'LIABILITY', 'CREDIT', 'NONE', 0], ['2203', '应付账款', 'LIABILITY', 'CREDIT', 'SUPPLIER', 1],
    ['3001', '期初权益', 'EQUITY', 'CREDIT', 'NONE', 0], ['5001', '主营业务成本', 'EXPENSE', 'DEBIT', 'NONE', 0],
    ['5002', '生产订单在制成本', 'EXPENSE', 'DEBIT', 'NONE', 0], ['5101', '生产订单差异', 'EXPENSE', 'DEBIT', 'NONE', 0],
    ['5108', '在制品变动', 'REVENUE', 'CREDIT', 'NONE', 0], ['5201', '作业活动分摊', 'EXPENSE', 'DEBIT', 'NONE', 0],
    ['5301', '库存盘盈', 'REVENUE', 'CREDIT', 'NONE', 0], ['5302', '库存盘亏', 'EXPENSE', 'DEBIT', 'NONE', 0],
    ['6001', '主营业务收入', 'REVENUE', 'CREDIT', 'NONE', 0], ['6101', '直接人工', 'EXPENSE', 'DEBIT', 'NONE', 0],
    ['6201', '制造费用', 'EXPENSE', 'DEBIT', 'NONE', 0], ['6401', '管理费用', 'EXPENSE', 'DEBIT', 'NONE', 0],
  ];
  for (const [account, name, type, normal, control, openItem] of accounts) {
    const conflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE account_name=VALUES(account_name)' : 'ON CONFLICT(account_code) DO NOTHING';
    statements.push(`INSERT INTO gl_accounts (account_code, account_name, account_type, normal_balance, control_type, open_item_flag, active_flag, created_at, updated_at) VALUES ('${account}', '${name}', '${type}', '${normal}', '${control}', ${openItem}, 1, '${utc}', '${utc}') ${conflict};`);
  }
  const documentTypes = [
    ['SA', '手工总账凭证', 'MANUAL_JOURNAL'], ['WE', '采购收货', 'PURCHASE_RECEIPT'], ['KR', '采购发票', 'PURCHASE_INVOICE'],
    ['WN', '销售发货', 'SALES_SHIPMENT'], ['DR', '销售发票', 'SALES_INVOICE'], ['GI', '生产领料', 'PRODUCTION_ISSUE'],
    ['GR', '生产完工入库', 'PRODUCTION_RECEIPT'], ['CO', '生产作业报工', 'PRODUCTION_ACTIVITY'], ['DZ', '客户收款', 'CUSTOMER_RECEIPT'],
    ['KZ', '供应商付款', 'SUPPLIER_PAYMENT'], ['WI', '库存盘盈调整', 'ADJUSTMENT_IN'], ['WO', '库存盘亏调整', 'ADJUSTMENT_OUT'],
    ['AA', '成本中心分摊', 'COST_ALLOCATION'], ['WIP', '在制品结转', 'WIP_SETTLEMENT'], ['UV', '生产订单差异结算', 'PRODUCTION_VARIANCE'],
  ];
  for (const [code, name, event] of documentTypes) {
    const conflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE document_type_name=VALUES(document_type_name)' : 'ON CONFLICT(event_type) DO NOTHING';
    statements.push(`INSERT INTO finance_document_types (document_type_code, document_type_name, event_type, active_flag, created_at, updated_at) VALUES ('${code}', '${name}', '${event}', 1, '${utc}', '${utc}') ${conflict};`);
  }
  const costCenters = [
    ['CC-MFG', '制造中心'], ['CC-SHARED', '共享服务中心'], ['CC-SALES', '销售中心'], ['CC-ADMIN', '管理中心'],
  ];
  for (const [code, name] of costCenters) {
    const conflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE cost_center_name=VALUES(cost_center_name)' : 'ON CONFLICT(cost_center_code) DO NOTHING';
    statements.push(`INSERT INTO cost_centers (cost_center_code, cost_center_name, valid_from, active_flag, created_at, updated_at) VALUES ('${code}', '${name}', '${monthStart}', 1, '${utc}', '${utc}') ${conflict};`);
  }
  statements.push(`INSERT INTO work_centers (work_center_code, work_center_name, cost_center_id, labor_rate_cents_per_hour, overhead_rate_cents_per_hour, active_flag, created_at, updated_at) SELECT 'WC-ASM', '装配工位', id, 2400, 1200, 1, '${utc}', '${utc}' FROM cost_centers WHERE cost_center_code='CC-MFG' ${client === 'mysql' ? "ON DUPLICATE KEY UPDATE work_center_name=VALUES(work_center_name)" : 'ON CONFLICT(work_center_code) DO NOTHING'};`);
  statements.push(`INSERT INTO product_routings (output_item_id, operation_code, operation_name, work_center_id, sequence_no, standard_minutes_per_unit, active_flag, created_at, updated_at) SELECT i.id, 'ASM-10', '装配与测试', w.id, 10, 30, 1, '${utc}', '${utc}' FROM items i JOIN work_centers w ON w.work_center_code='WC-ASM' WHERE i.code='FG-UNIT' ${client === 'mysql' ? 'ON DUPLICATE KEY UPDATE operation_name=VALUES(operation_name)' : 'ON CONFLICT(output_item_id, operation_code) DO NOTHING'};`);
  const allocationRules = [['ALLOC-SHARED-MFG', 'CC-SHARED', 'CC-MFG', 7000], ['ALLOC-SHARED-SALES', 'CC-SHARED', 'CC-SALES', 2000], ['ALLOC-SHARED-ADMIN', 'CC-SHARED', 'CC-ADMIN', 1000]];
  for (const [code, sender, receiver, percent] of allocationRules) {
    statements.push(`INSERT INTO cost_allocation_rules (rule_code, sender_cost_center_id, receiver_cost_center_id, allocation_basis, allocation_percent_basis_points, active_flag, created_at, updated_at) SELECT '${code}', s.id, r.id, 'AMOUNT', ${percent}, 1, '${utc}', '${utc}' FROM cost_centers s CROSS JOIN cost_centers r WHERE s.cost_center_code='${sender}' AND r.cost_center_code='${receiver}' ${client === 'mysql' ? 'ON DUPLICATE KEY UPDATE allocation_percent_basis_points=VALUES(allocation_percent_basis_points)' : 'ON CONFLICT(rule_code) DO NOTHING'};`);
  }
  return [...statements, ...configurationSqlV3(client), ...configurationSqlV5(client), ...configurationSqlV7(client), ...configurationSqlV8(client), ...configurationSqlV9(client), ...configurationSqlV10(client), ...configurationSqlV11(client)];
}

function configurationSqlV11(client) {
  const statements = [];
  const docConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE document_type_name=VALUES(document_type_name)' : 'ON CONFLICT(event_type) DO NOTHING';
  const documentTypes = [
    ['WV', '工单结转差异', 'WORK_ORDER_VARIANCE'],
  ];
  for (const [code, name, event] of documentTypes) {
    statements.push(`INSERT INTO finance_document_types (document_type_code, document_type_name, event_type, active_flag, created_at, updated_at) VALUES ('${code}', '${name}', '${event}', 1, '${utc}', '${utc}') ${docConflict};`);
  }
  return statements;
}

function configurationSqlV7(client) {
  const statements = [];
  const accountConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE account_name=VALUES(account_name)' : 'ON CONFLICT(account_code) DO NOTHING';
  statements.push(`INSERT INTO gl_accounts (account_code, account_name, account_type, normal_balance, control_type, open_item_flag, active_flag, created_at, updated_at) VALUES ('1406', '在途物资', 'ASSET', 'DEBIT', 'NONE', 0, 1, '${utc}', '${utc}') ${accountConflict};`);
  const mappingConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE account_name=VALUES(account_name)' : 'ON CONFLICT(event_type, line_no) DO NOTHING';
  const mappings = [
    ['WAREHOUSE_ISSUE', 1, '5001', '主营业务成本', 'DEBIT'], ['WAREHOUSE_ISSUE', 2, '1405', '库存商品', 'CREDIT'],
    ['STOCK_TRANSFER_OUT', 1, '1406', '在途物资', 'DEBIT'], ['STOCK_TRANSFER_OUT', 2, '1405', '库存商品', 'CREDIT'],
    ['STOCK_TRANSFER_IN', 1, '1405', '库存商品', 'DEBIT'], ['STOCK_TRANSFER_IN', 2, '1406', '在途物资', 'CREDIT'],
    ['PRODUCTION_RETURN', 1, '1405', '库存商品', 'DEBIT'], ['PRODUCTION_RETURN', 2, '5002', '生产订单在制成本', 'CREDIT'],
    ['PRODUCTION_SCRAP', 1, '5303', '质量报废损失', 'DEBIT'], ['PRODUCTION_SCRAP', 2, '1405', '库存商品', 'CREDIT'],
    ['PURCHASE_RETURN', 1, '2203', '应付账款', 'DEBIT'], ['PURCHASE_RETURN', 2, '1405', '库存商品', 'CREDIT'],
  ];
  for (const [event, line, code, name, side] of mappings) {
    statements.push(`INSERT INTO account_mappings (event_type, line_no, account_code, account_name, side, created_at, updated_at) VALUES ('${event}', ${line}, '${code}', '${name}', '${side}', '${utc}', '${utc}') ${mappingConflict};`);
  }
  const docConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE document_type_name=VALUES(document_type_name)' : 'ON CONFLICT(event_type) DO NOTHING';
  const documentTypes = [
    ['WT', '仓储出库', 'WAREHOUSE_ISSUE'],
    ['TO', '调拨出库', 'STOCK_TRANSFER_OUT'],
    ['TI', '调拨入库', 'STOCK_TRANSFER_IN'],
    ['PR', '生产退料', 'PRODUCTION_RETURN'],
    ['PS', '生产报废', 'PRODUCTION_SCRAP'],
    ['SR', '退供应商', 'PURCHASE_RETURN'],
  ];
  for (const [code, name, event] of documentTypes) {
    statements.push(`INSERT INTO finance_document_types (document_type_code, document_type_name, event_type, active_flag, created_at, updated_at) VALUES ('${code}', '${name}', '${event}', 1, '${utc}', '${utc}') ${docConflict};`);
  }

  // Finance deepening: fixed assets, output VAT, depreciation and period adjustments.
  const extraAccounts = [
    ['1601', '固定资产', 'ASSET', 'DEBIT', 'NONE', 0],
    ['1602', '累计折旧', 'ASSET', 'CREDIT', 'NONE', 0],
    ['2222', '应交税费-销项税额', 'LIABILITY', 'CREDIT', 'NONE', 0],
    ['6602', '折旧费用', 'EXPENSE', 'DEBIT', 'NONE', 0],
    ['6403', '税金及附加', 'EXPENSE', 'DEBIT', 'NONE', 0],
  ];
  for (const [account, name, type, normal, control, openItem] of extraAccounts) {
    statements.push(`INSERT INTO gl_accounts (account_code, account_name, account_type, normal_balance, control_type, open_item_flag, active_flag, created_at, updated_at) VALUES ('${account}', '${name}', '${type}', '${normal}', '${control}', ${openItem}, 1, '${utc}', '${utc}') ${accountConflict};`);
  }
  for (const [code, name, event] of [['DP', '折旧计提', 'DEPRECIATION'], ['AD', '期间调整', 'PERIOD_ADJUSTMENT']]) {
    statements.push(`INSERT INTO finance_document_types (document_type_code, document_type_name, event_type, active_flag, created_at, updated_at) VALUES ('${code}', '${name}', '${event}', 1, '${utc}', '${utc}') ${docConflict};`);
  }

  // Master data: base company, ledgers, currencies and exchange rates.
  const companyConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE name=VALUES(name)' : 'ON CONFLICT(id) DO NOTHING';
  statements.push(`INSERT INTO companies (id, code, name, base_currency_code, active_flag, created_at, updated_at) VALUES (1, 'C001', '示例集团', 'CNY', 1, '${utc}', '${utc}') ${companyConflict};`);
  const ledgerConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE name=VALUES(name)' : 'ON CONFLICT(id) DO NOTHING';
  statements.push(`INSERT INTO ledgers (id, code, name, company_id, currency_code, ledger_type, active_flag, created_at, updated_at) VALUES (1, 'PRIMARY', '主账簿', 1, 'CNY', 'PRIMARY', 1, '${utc}', '${utc}') ${ledgerConflict};`);
  statements.push(`INSERT INTO ledgers (id, code, name, company_id, currency_code, ledger_type, active_flag, created_at, updated_at) VALUES (2, 'TAX', '税务台账', 1, 'CNY', 'SECONDARY', 1, '${utc}', '${utc}') ${ledgerConflict};`);
  const currencyConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE name=VALUES(name)' : 'ON CONFLICT(code) DO NOTHING';
  for (const [code, name, symbol, decimals, isBase] of [['CNY', '人民币', '¥', 2, 1], ['USD', '美元', '$', 2, 0], ['EUR', '欧元', '€', 2, 0]]) {
    statements.push(`INSERT INTO currencies (code, name, symbol, decimal_places, is_base, active_flag, created_at, updated_at) VALUES ('${code}', '${name}', '${symbol}', ${decimals}, ${isBase}, 1, '${utc}', '${utc}') ${currencyConflict};`);
  }
  const rateConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE rate=VALUES(rate)' : 'ON CONFLICT(from_currency, to_currency, effective_date) DO NOTHING';
  for (const [from, to, rate] of [['USD', 'CNY', '7.200000'], ['EUR', 'CNY', '7.800000']]) {
    statements.push(`INSERT INTO exchange_rates (from_currency, to_currency, rate, effective_date, created_by, created_at) VALUES ('${from}', '${to}', ${rate}, '${today}', 'system', '${utc}') ${rateConflict};`);
  }

  // Tax codes (output VAT posts to 2222, input VAT to 2221).
  const taxConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE rate_percent=VALUES(rate_percent)' : 'ON CONFLICT(code) DO NOTHING';
  for (const [code, name, taxType, rate, account] of [
    ['VAT13', '增值税销项 13%', 'OUTPUT', 13, '2222'],
    ['VAT9', '增值税销项 9%', 'OUTPUT', 9, '2222'],
    ['INPUT13', '增值税进项 13%', 'INPUT', 13, '2221'],
    ['INPUT9', '增值税进项 9%', 'INPUT', 9, '2221'],
  ]) {
    statements.push(`INSERT INTO tax_codes (code, name, tax_type, rate_percent, tax_account_code, active_flag, created_at, updated_at) VALUES ('${code}', '${name}', '${taxType}', ${rate}, '${account}', 1, '${utc}', '${utc}') ${taxConflict};`);
  }

  // Roles and demo API users for RBAC and maker-checker approval.
  const roleConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE permissions_json=VALUES(permissions_json)' : 'ON CONFLICT(code) DO NOTHING';
  const roles = [
    ['ADMIN', '系统管理员', ['*']],
    ['ACCOUNTANT', '财务会计', ['finance:*', 'report:*', 'cash:*', 'platform:read']],
    ['WAREHOUSE', '仓储主管', ['warehouse:*', 'inventory:*', 'report:read']],
    ['PLANNER', '计划与生产', ['mrp:*', 'production:*', 'warehouse:read', 'report:read']],
    ['AUDITOR', '审计员', ['report:*', 'platform:read', 'audit:read']],
  ];
  for (const [code, name, permissions] of roles) {
    statements.push(`INSERT INTO roles (code, name, permissions_json, active_flag, created_at, updated_at) VALUES ('${code}', '${name}', ${quote(JSON.stringify(permissions))}, 1, '${utc}', '${utc}') ${roleConflict};`);
  }
  const userConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE role_code=VALUES(role_code)' : 'ON CONFLICT(username) DO NOTHING';
  for (const [username, displayName, role, token] of [
    ['admin', '系统管理员', 'ADMIN', 'adm-token-v060'],
    ['accountant', '财务会计', 'ACCOUNTANT', 'acc-token-v060'],
    ['warehouse', '仓储主管', 'WAREHOUSE', 'wh-token-v060'],
    ['planner', '计划员', 'PLANNER', 'pln-token-v060'],
    ['auditor', '审计员', 'AUDITOR', 'aud-token-v060'],
  ]) {
    statements.push(`INSERT INTO app_users (username, display_name, role_code, api_token, active_flag, created_at, updated_at) VALUES ('${username}', '${displayName}', '${role}', '${token}', 1, '${utc}', '${utc}') ${userConflict};`);
  }
  return statements;
}

function configurationSqlV8(client) {
  const statements = [];
  const accountConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE account_name=VALUES(account_name)' : 'ON CONFLICT(account_code) DO NOTHING';
  const accounts = [
    ['6604', '汇兑损益', 'EXPENSE', 'DEBIT', 'NONE', 0],
    ['2223', '应交税费-进项税额转出', 'LIABILITY', 'CREDIT', 'NONE', 0],
  ];
  for (const [account, name, type, normal, control, openItem] of accounts) {
    statements.push(`INSERT INTO gl_accounts (account_code, account_name, account_type, normal_balance, control_type, open_item_flag, active_flag, created_at, updated_at) VALUES ('${account}', '${name}', '${type}', '${normal}', '${control}', ${openItem}, 1, '${utc}', '${utc}') ${accountConflict};`);
  }
  const mappingConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE account_name=VALUES(account_name)' : 'ON CONFLICT(event_type, line_no) DO NOTHING';
  const mappings = [
    ['SUBCONTRACT_ISSUE', 1, '1408', '生产成本-WIP资产', 'DEBIT'], ['SUBCONTRACT_ISSUE', 2, '1405', '库存商品', 'CREDIT'],
  ];
  for (const [event, line, code, name, side] of mappings) {
    statements.push(`INSERT INTO account_mappings (event_type, line_no, account_code, account_name, side, created_at, updated_at) VALUES ('${event}', ${line}, '${code}', '${name}', '${side}', '${utc}', '${utc}') ${mappingConflict};`);
  }
  const docConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE document_type_name=VALUES(document_type_name)' : 'ON CONFLICT(event_type) DO NOTHING';
  const documentTypes = [
    ['FX', '汇兑重估', 'FX_REVALUATION'],
    ['SU', '外协发料', 'SUBCONTRACT_ISSUE'],
    ['SF', '外协收货', 'SUBCONTRACT_RECEIPT'],
    ['RE', '退供应商进项转出', 'PURCHASE_RETURN_TAX'],
  ];
  for (const [code, name, event] of documentTypes) {
    statements.push(`INSERT INTO finance_document_types (document_type_code, document_type_name, event_type, active_flag, created_at, updated_at) VALUES ('${code}', '${name}', '${event}', 1, '${utc}', '${utc}') ${docConflict};`);
  }
  return statements;
}

function configurationSqlV9(client) {
  const statements = [];
  const accountConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE account_name=VALUES(account_name)' : 'ON CONFLICT(account_code) DO NOTHING';
  const accounts = [
    ['1603', '固定资产减值准备', 'ASSET', 'CREDIT', 'NONE', 0],
    ['2224', '应交税费-附加税费', 'LIABILITY', 'CREDIT', 'NONE', 0],
    ['4001', '资本公积-其他资本公积', 'EQUITY', 'CREDIT', 'NONE', 0],
    ['6701', '资产减值损失', 'EXPENSE', 'DEBIT', 'NONE', 0],
    ['2225', '应交税费-应交企业所得税', 'LIABILITY', 'CREDIT', 'NONE', 0],
    ['6801', '所得税费用', 'EXPENSE', 'DEBIT', 'NONE', 0],
  ];
  for (const [account, name, type, normal, control, openItem] of accounts) {
    statements.push(`INSERT INTO gl_accounts (account_code, account_name, account_type, normal_balance, control_type, open_item_flag, active_flag, created_at, updated_at) VALUES ('${account}', '${name}', '${type}', '${normal}', '${control}', ${openItem}, 1, '${utc}', '${utc}') ${accountConflict};`);
  }
  const mappingConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE account_name=VALUES(account_name)' : 'ON CONFLICT(event_type, line_no) DO NOTHING';
  const mappings = [
    ['SUBCONTRACT_RETURN', 1, '1405', '库存商品', 'DEBIT'], ['SUBCONTRACT_RETURN', 2, '1408', '生产成本-WIP资产', 'CREDIT'],
    ['SUBCONTRACT_SETTLEMENT', 1, '5101', '生产订单差异', 'DEBIT'], ['SUBCONTRACT_SETTLEMENT', 2, '1408', '生产成本-WIP资产', 'CREDIT'],
    ['ASSET_IMPAIRMENT', 1, '6701', '资产减值损失', 'DEBIT'], ['ASSET_IMPAIRMENT', 2, '1603', '固定资产减值准备', 'CREDIT'],
  ];
  for (const [event, line, code, name, side] of mappings) {
    statements.push(`INSERT INTO account_mappings (event_type, line_no, account_code, account_name, side, created_at, updated_at) VALUES ('${event}', ${line}, '${code}', '${name}', '${side}', '${utc}', '${utc}') ${mappingConflict};`);
  }
  const docConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE document_type_name=VALUES(document_type_name)' : 'ON CONFLICT(event_type) DO NOTHING';
  const documentTypes = [
    ['CR', '外协退料', 'SUBCONTRACT_RETURN'],
    ['SV', '外协差异结算', 'SUBCONTRACT_SETTLEMENT'],
    ['IM', '资产减值', 'ASSET_IMPAIRMENT'],
    ['RV', '资产重估', 'ASSET_REVALUATION'],
    ['ST', '附加税计提', 'SURTAX_ACCRUAL'],
    ['IT', '所得税计提', 'INCOME_TAX_ACCRUAL'],
  ];
  for (const [code, name, event] of documentTypes) {
    statements.push(`INSERT INTO finance_document_types (document_type_code, document_type_name, event_type, active_flag, created_at, updated_at) VALUES ('${code}', '${name}', '${event}', 1, '${utc}', '${utc}') ${docConflict};`);
  }
  for (const [code, name] of [['GRP-STD', '标准物料组'], ['GRP-FAST', '快周转物料组']]) {
    const groupConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE name=VALUES(name)' : 'ON CONFLICT(code) DO NOTHING';
    statements.push(`INSERT INTO item_groups (code, name, time_fence_days, active_flag, created_at, updated_at) VALUES ('${code}', '${name}', 0, 1, '${utc}', '${utc}') ${groupConflict};`);
  }
  return statements;
}

function configurationSqlV10(client) {
  const statements = [];
  const accountConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE account_name=VALUES(account_name)' : 'ON CONFLICT(account_code) DO NOTHING';
  const accounts = [
    ['6601', '销售费用', 'EXPENSE', 'DEBIT', 'NONE', 0],
    ['1811', '递延所得税资产', 'ASSET', 'DEBIT', 'NONE', 0],
    ['2226', '递延所得税负债', 'LIABILITY', 'CREDIT', 'NONE', 0],
  ];
  for (const [account, name, type, normal, control, openItem] of accounts) {
    statements.push(`INSERT INTO gl_accounts (account_code, account_name, account_type, normal_balance, control_type, open_item_flag, active_flag, created_at, updated_at) VALUES ('${account}', '${name}', '${type}', '${normal}', '${control}', ${openItem}, 1, '${utc}', '${utc}') ${accountConflict};`);
  }
  const docConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE document_type_name=VALUES(document_type_name)' : 'ON CONFLICT(event_type) DO NOTHING';
  const documentTypes = [
    ['LF', '运费结算', 'FREIGHT_SETTLEMENT'],
    ['DT', '递延所得税', 'DEFERRED_TAX_ACCRUAL'],
  ];
  for (const [code, name, event] of documentTypes) {
    statements.push(`INSERT INTO finance_document_types (document_type_code, document_type_name, event_type, active_flag, created_at, updated_at) VALUES ('${code}', '${name}', '${event}', 1, '${utc}', '${utc}') ${docConflict};`);
  }
  const policyConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE read_permission=VALUES(read_permission), write_permission=VALUES(write_permission)' : 'ON CONFLICT(entity_type, field_name) DO NOTHING';
  const fieldPolicies = [
    ['customers', 'credit_limit_cents', 'creditLimit', 'field:customers.creditLimit', 'field:customers.creditLimit'],
    ['customers', 'discount_percent', 'discountPercent', 'field:customers.discount', 'field:customers.discount'],
    ['suppliers', 'tax_code_id', 'taxCodeId', 'field:suppliers.taxCode', 'field:suppliers.taxCode'],
    ['suppliers', 'payment_days', 'paymentDays', 'field:suppliers.paymentDays', 'field:suppliers.paymentDays'],
  ];
  for (const [entity, field, inputField, readPermission, writePermission] of fieldPolicies) {
    statements.push(`INSERT INTO field_permission_policies (entity_type, field_name, input_field, read_permission, write_permission, active_flag, created_at, updated_at) VALUES ('${entity}', '${field}', '${inputField}', '${readPermission}', '${writePermission}', 1, '${utc}', '${utc}') ${policyConflict};`);
  }
  return statements;
}

function configurationSqlV5(client) {
  const statements = [];
  const accountConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE account_name=VALUES(account_name)' : 'ON CONFLICT(account_code) DO NOTHING';
  const accounts = [
    ['2204', '采购价格差异', 'EXPENSE', 'DEBIT', 'NONE', 0],
    ['2205', '预收账款', 'LIABILITY', 'CREDIT', 'NONE', 0],
    ['1123', '预付账款', 'ASSET', 'DEBIT', 'NONE', 0],
    ['2221', '应交税费-进项税额', 'ASSET', 'DEBIT', 'NONE', 0],
    ['6603', '财务费用-现金折扣', 'EXPENSE', 'DEBIT', 'NONE', 0],
  ];
  for (const [account, name, type, normal, control, openItem] of accounts) {
    statements.push(`INSERT INTO gl_accounts (account_code, account_name, account_type, normal_balance, control_type, open_item_flag, active_flag, created_at, updated_at) VALUES ('${account}', '${name}', '${type}', '${normal}', '${control}', ${openItem}, 1, '${utc}', '${utc}') ${accountConflict};`);
  }
  const docConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE document_type_name=VALUES(document_type_name)' : 'ON CONFLICT(event_type) DO NOTHING';
  const documentTypes = [
    ['DG', '销售贷项/退货', 'SALES_CREDIT_MEMO'],
    ['RA', '收付款核销', 'CASH_APPLICATION'],
    ['RF', '收付款退款', 'CASH_REFUND'],
    ['RT', '销售退货成本', 'SALES_RETURN_COST'],
  ];
  for (const [code, name, event] of documentTypes) {
    statements.push(`INSERT INTO finance_document_types (document_type_code, document_type_name, event_type, active_flag, created_at, updated_at) VALUES ('${code}', '${name}', '${event}', 1, '${utc}', '${utc}') ${docConflict};`);
  }
  return statements;
}

function configurationSqlV3(client) {
  const statements = [];
  const accountConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE account_name=VALUES(account_name)' : 'ON CONFLICT(account_code) DO NOTHING';
  statements.push(`INSERT INTO gl_accounts (account_code, account_name, account_type, normal_balance, control_type, open_item_flag, active_flag, created_at, updated_at) VALUES ('5303', '质量报废损失', 'EXPENSE', 'DEBIT', 'NONE', 0, 1, '${utc}', '${utc}') ${accountConflict};`);
  const mappingConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE account_name=VALUES(account_name)' : 'ON CONFLICT(event_type, line_no) DO NOTHING';
  statements.push(`INSERT INTO account_mappings (event_type, line_no, account_code, account_name, side, created_at, updated_at) VALUES ('QUALITY_SCRAP', 1, '5303', '质量报废损失', 'DEBIT', '${utc}', '${utc}') ${mappingConflict};`);
  statements.push(`INSERT INTO account_mappings (event_type, line_no, account_code, account_name, side, created_at, updated_at) VALUES ('QUALITY_SCRAP', 2, '1405', '库存商品', 'CREDIT', '${utc}', '${utc}') ${mappingConflict};`);
  const docConflict = client === 'mysql' ? 'ON DUPLICATE KEY UPDATE document_type_name=VALUES(document_type_name)' : 'ON CONFLICT(event_type) DO NOTHING';
  statements.push(`INSERT INTO finance_document_types (document_type_code, document_type_name, event_type, active_flag, created_at, updated_at) VALUES ('QS', '质量报废', 'QUALITY_SCRAP', 1, '${utc}', '${utc}') ${docConflict};`);
  return statements;
}

function v3ItemDefaultsSql() {
  return [
    `UPDATE items SET procurement_type='MAKE', lead_time_days=1 WHERE code='FG-UNIT' AND procurement_type='PURCHASE' AND lead_time_days=0;`,
    `UPDATE items SET lead_time_days=2 WHERE code='RM-ALU' AND lead_time_days=0;`,
  ];
}

async function output(client) {
  const dir = join(root, client);
  await mkdir(join(dir, 'migrations'), { recursive: true });
  const schema = schemaFor(client, CURRENT_VERSION);
  const v7Schema = schemaFor(client, 'V007', 'V007').filter((statement) => !statement.startsWith('PRAGMA') && !statement.includes('schema_migrations'));
  const v7Alter = columnAdditions.V007.map((item) => `ALTER TABLE ${item.table} ADD COLUMN ${item.column} ${client === 'sqlite' ? item.sqlite : item.sql};`);
  const v8Schema = schemaFor(client, 'V008', 'V008').filter((statement) => !statement.startsWith('PRAGMA') && !statement.includes('schema_migrations'));
  const v8Alter = columnAdditions.V008.map((item) => `ALTER TABLE ${item.table} ADD COLUMN ${item.column} ${client === 'sqlite' ? item.sqlite : item.sql};`);
  const v9Schema = schemaFor(client, 'V009', 'V009').filter((statement) => !statement.startsWith('PRAGMA') && !statement.includes('schema_migrations'));
  const v9Alter = columnAdditions.V009.map((item) => `ALTER TABLE ${item.table} ADD COLUMN ${item.column} ${client === 'sqlite' ? item.sqlite : item.sql};`);
  const v10Schema = schemaFor(client, 'V010', 'V010').filter((statement) => !statement.startsWith('PRAGMA') && !statement.includes('schema_migrations'));
  const v10Alter = columnAdditions.V010.map((item) => `ALTER TABLE ${item.table} ADD COLUMN ${item.column} ${client === 'sqlite' ? item.sqlite : item.sql};`);
  const v11Schema = schemaFor(client, 'V011', 'V011').filter((statement) => !statement.startsWith('PRAGMA') && !statement.includes('schema_migrations'));
  const v11Alter = (columnAdditions.V011 ?? []).map((item) => `ALTER TABLE ${item.table} ADD COLUMN ${item.column} ${client === 'sqlite' ? item.sqlite : item.sql};`);
  const seedDict = dictionarySql(client);
  const demo = demoSql(client);
  const config = configurationSql(client);
  const v3Defaults = v3ItemDefaultsSql();
  const insertVersion = (version) => `INSERT INTO schema_migrations (version, applied_at) VALUES ('${version}', '${utc}') ${client === 'mysql' ? 'ON DUPLICATE KEY UPDATE version=VALUES(version)' : 'ON CONFLICT(version) DO NOTHING'};`;
  await writeFile(join(dir, 'init.sql'), `${schema.join('\n')}\n${seedDict.join('\n')}\n${demo.join('\n')}\n${config.join('\n')}\n${v3Defaults.join('\n')}\n${insertVersion('V001')}\n${insertVersion('V002')}\n${insertVersion('V003')}\n${insertVersion('V004')}\n${insertVersion('V005')}\n${insertVersion('V006')}\n${insertVersion('V007')}\n${insertVersion('V008')}\n${insertVersion('V009')}\n${insertVersion('V010')}\n${insertVersion('V011')}\n`, 'utf8');
  await writeFile(join(dir, 'seed-dict.sql'), `${seedDict.join('\n')}\n`, 'utf8');
  await writeFile(join(dir, 'seed-demo.sql'), `${demo.join('\n')}\n`, 'utf8');
  await writeFile(join(dir, 'seed-config.sql'), `${config.join('\n')}\n`, 'utf8');
  // Published migrations V001-V009 are immutable and intentionally not regenerated; only V010 is emitted.
  await writeFile(join(dir, 'migrations', 'V007__warehouse_shopfloor_mrp.sql'), `${v7Alter.join('\n')}\n${v7Schema.join('\n')}\n${insertVersion('V007')}\n`, 'utf8');
  await writeFile(join(dir, 'migrations', 'V008__deepening_v070.sql'), `${v8Alter.join('\n')}\n${v8Schema.join('\n')}\n${insertVersion('V008')}\n`, 'utf8');
  await writeFile(join(dir, 'migrations', 'V009__deepening_v080.sql'), `${v9Alter.join('\n')}\n${v9Schema.join('\n')}\n${insertVersion('V009')}\n`, 'utf8');
  await writeFile(join(dir, 'migrations', 'V010__boundary_v081.sql'), `${v10Alter.join('\n')}\n${v10Schema.join('\n')}\n${insertVersion('V010')}\n`, 'utf8');
  await writeFile(join(dir, 'migrations', 'V011__work_order_v082.sql'), `${v11Alter.join('\n')}\n${v11Schema.join('\n')}\n${insertVersion('V011')}\n`, 'utf8');
}

await Promise.all(['sqlite', 'mysql'].map(output));
console.log('Generated SQLite and MySQL schema, migrations, dictionary seeds, and demo data.');
