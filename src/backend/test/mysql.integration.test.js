import test, { after } from 'node:test';
import assert from 'node:assert/strict';

// MySQL 8.0 integration test. Disabled by default so the regular SQLite suite stays self-contained.
// Run with: RUN_MYSQL_INTEGRATION=1 DB_NAME=erp_agent_test DB_HOST=127.0.0.1 DB_USER=root DB_PASSWORD=... npm run test:mysql
const enabled = process.env.RUN_MYSQL_INTEGRATION === '1';
const skipReason = enabled ? false : '未启用 MySQL 集成测试：需设置 RUN_MYSQL_INTEGRATION=1 并提供 MySQL 8.0 测试库（DB_NAME 必须包含 test）';

let closeDatabase;
let db;

after(async () => {
  if (closeDatabase) await closeDatabase();
});

test('MySQL 8.0 schema migration, core ERP flows, review fixes and concurrency', { skip: skipReason }, async () => {
  const databaseName = process.env.DB_NAME ?? '';
  if (!/test/i.test(databaseName)) throw new Error('MySQL 集成测试必须使用名称包含 test 的专用数据库（DB_NAME）');
  process.env.DB_CLIENT = 'mysql';
  const database = await import('../src/db.js');
  db = database.db;
  closeDatabase = database.closeDatabase;
  const operations = await import('../src/operations.js');
  const quality = await import('../src/quality.js');
  const mrp = await import('../src/mrp.js');
  const finance = await import('../src/finance.js');
  const financeDeep = await import('../src/finance-deep.js');
  const purchasing = await import('../src/purchasing.js');
  const sales = await import('../src/sales.js');
  const warehouse = await import('../src/warehouse.js');
  const production = await import('../src/production.js');
  const platform = await import('../src/platform.js');
  const financeAdvanced = await import('../src/finance-advanced.js');
  const productionAdvanced = await import('../src/production-advanced.js');
  const packing = await import('../src/packing.js');

  await database.initializeDatabase();
  const migrations = await db.query('SELECT version FROM schema_migrations ORDER BY version');
  const versions = migrations.rows.map((row) => row.version);
  for (const version of ['V001', 'V002', 'V003', 'V004', 'V005', 'V006', 'V007', 'V008', 'V009', 'V010', 'V011']) assert.ok(versions.includes(version), `缺少迁移 ${version}`);
  assert.equal(database.dbClient, 'mysql');

  // V006 schema additions (review fixes) must be present after migration.
  const v6Columns = await db.query(`SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=DATABASE() AND COLUMN_NAME IN ('refunded_amount_cents','refund_of_id','business_date','sales_invoice_id','allocation_source')`);
  const columnKeys = v6Columns.rows.map((row) => `${row.table_name}.${row.column_name}`).sort();
  assert.deepEqual(columnKeys, [
    'cash_documents.refund_of_id',
    'cash_documents.refunded_amount_cents',
    'credit_memo_allocations.allocation_source',
    'credit_memo_allocations.sales_invoice_id',
    'inspection_lots.business_date',
  ]);
  const v6UniqueIndex = await db.query(`SELECT INDEX_NAME AS index_name, NON_UNIQUE AS non_unique FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA=DATABASE() AND INDEX_NAME='uniq_purchase_invoices_supplier_invoice'`);
  assert.ok(v6UniqueIndex.rows.length >= 1, '缺少唯一索引 uniq_purchase_invoices_supplier_invoice');
  assert.ok(v6UniqueIndex.rows.every((row) => Number(row.non_unique) === 0));

  // V007 schema additions (v0.6.0): 31 new tables, 21 new columns, unique index and seeds.
  const v7Tables = [
    'warehouse_locations', 'warehouse_waves', 'warehouse_tasks', 'inventory_batches', 'stock_transfers', 'cycle_counts', 'stock_serials',
    'production_operations', 'production_material_issues', 'production_scraps', 'work_calendar', 'demand_forecasts', 'atp_reservations',
    'supplier_returns', 'supplier_return_lines', 'companies', 'org_units', 'ledgers', 'currencies', 'exchange_rates', 'tax_codes',
    'payment_proposals', 'payment_proposal_lines', 'bank_statements', 'bank_statement_lines', 'fixed_assets', 'app_users', 'roles',
    'approval_requests', 'audit_logs', 'master_data_versions',
  ];
  const v7TableRows = await db.query(
    `SELECT TABLE_NAME AS table_name FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (${v7Tables.map(() => '?').join(',')})`,
    v7Tables,
  );
  const foundV7Tables = new Set(v7TableRows.rows.map((row) => row.table_name));
  for (const table of v7Tables) assert.ok(foundV7Tables.has(table), `缺少 V007 表 ${table}`);
  const v7ColumnPairs = [
    ['items', 'serial_tracked'], ['items', 'source_warehouse_id'], ['work_centers', 'daily_capacity_minutes'], ['product_routings', 'inspection_required'],
    ['production_confirmations', 'operation_id'], ['production_confirmations', 'shift_code'], ['production_orders', 'backflushed_quantity'],
    ['mrp_runs', 'time_fence_days'], ['mrp_proposals', 'source_warehouse_id'], ['vouchers', 'ledger_id'], ['vouchers', 'company_id'],
    ['customers', 'tax_code_id'], ['customers', 'discount_percent'], ['customers', 'discount_days'],
    ['suppliers', 'tax_code_id'], ['suppliers', 'discount_percent'], ['suppliers', 'discount_days'],
    ['sales_invoices', 'subtotal_cents'], ['sales_invoices', 'tax_rate'], ['sales_invoices', 'tax_amount_cents'], ['sales_invoices', 'tax_code_id'],
  ];
  const v7ColumnRows = await db.query(
    `SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA=DATABASE() AND (TABLE_NAME, COLUMN_NAME) IN (${v7ColumnPairs.map(() => '(?,?)').join(',')})`,
    v7ColumnPairs.flat(),
  );
  const foundV7Columns = v7ColumnRows.rows.map((row) => `${row.table_name}.${row.column_name}`).sort();
  assert.deepEqual(foundV7Columns, v7ColumnPairs.map(([table, column]) => `${table}.${column}`).sort());
  const v7UniqueIndex = await db.query(`SELECT INDEX_NAME AS index_name, NON_UNIQUE AS non_unique FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA=DATABASE() AND INDEX_NAME='uniq_master_data_versions'`);
  assert.ok(v7UniqueIndex.rows.length >= 1, '缺少唯一索引 uniq_master_data_versions');
  assert.ok(v7UniqueIndex.rows.every((row) => Number(row.non_unique) === 0));
  const v7Seeds = (await db.query(`SELECT
      (SELECT COUNT(*) FROM companies WHERE code='C001') AS companies,
      (SELECT COUNT(*) FROM ledgers WHERE code='PRIMARY') AS ledgers,
      (SELECT COUNT(*) FROM currencies WHERE code IN ('CNY','USD','EUR')) AS currencies,
      (SELECT COUNT(*) FROM roles WHERE code IN ('ADMIN','ACCOUNTANT','WAREHOUSE','PLANNER','AUDITOR')) AS roles,
      (SELECT COUNT(*) FROM app_users WHERE username IN ('admin','accountant','warehouse','planner','auditor')) AS users`)).rows[0];
  assert.ok(Number(v7Seeds.companies) >= 1, '缺少公司种子数据');
  assert.ok(Number(v7Seeds.ledgers) >= 1, '缺少账簿种子数据');
  assert.ok(Number(v7Seeds.currencies) >= 3, '缺少币种种子数据');
  assert.ok(Number(v7Seeds.roles) >= 5, '缺少角色种子数据');
  assert.ok(Number(v7Seeds.users) >= 5, '缺少用户种子数据');

  // V008 schema additions (v0.7.0): 11 new tables, 34 new columns, unique indexes and seeds.
  const v8Tables = [
    'item_sources', 'approval_policies', 'approval_steps', 'ledger_rules', 'subcontract_orders', 'subcontract_order_components',
    'subcontract_receipts', 'fx_revaluations', 'purchase_invoice_reversals', 'packages', 'package_lines',
  ];
  const v8TableRows = await db.query(
    `SELECT TABLE_NAME AS table_name FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (${v8Tables.map(() => '?').join(',')})`,
    v8Tables,
  );
  const foundV8Tables = new Set(v8TableRows.rows.map((row) => row.table_name));
  for (const table of v8Tables) assert.ok(foundV8Tables.has(table), `缺少 V008 表 ${table}`);
  const v8ColumnPairs = [
    ['items', 'time_fence_days'], ['items', 'tax_code_id'],
    ['purchase_orders', 'currency_code'], ['purchase_orders', 'exchange_rate'], ['purchase_orders', 'company_id'],
    ['sales_orders', 'currency_code'], ['sales_orders', 'exchange_rate'], ['sales_orders', 'company_id'],
    ['production_orders', 'company_id'], ['vouchers', 'source_voucher_id'],
    ['purchase_invoices', 'currency_code'], ['purchase_invoices', 'exchange_rate'], ['purchase_invoices', 'foreign_amount_cents'],
    ['sales_invoices', 'currency_code'], ['sales_invoices', 'exchange_rate'], ['sales_invoices', 'foreign_amount_cents'],
    ['sales_invoice_lines', 'tax_code_id'], ['sales_invoice_lines', 'tax_rate'], ['sales_invoice_lines', 'tax_amount_cents'],
    ['subledger_items', 'exchange_rate'], ['mrp_runs', 'forecast_consumption_strategy'], ['mrp_runs', 'finite_capacity'],
    ['production_operations', 'scheduled_start_date'], ['production_operations', 'scheduled_end_date'], ['production_operations', 'scheduled_minutes'],
    ['approval_requests', 'current_step'], ['approval_requests', 'total_steps'],
    ['app_users', 'company_id'], ['app_users', 'data_scope'],
    ['supplier_returns', 'purchase_invoice_id'], ['supplier_returns', 'replacement_order_id'],
    ['tax_codes', 'effective_from'], ['tax_codes', 'effective_to'], ['demand_forecasts', 'forecast_version'],
  ];
  const v8ColumnRows = await db.query(
    `SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA=DATABASE() AND (TABLE_NAME, COLUMN_NAME) IN (${v8ColumnPairs.map(() => '(?,?)').join(',')})`,
    v8ColumnPairs.flat(),
  );
  const foundV8Columns = v8ColumnRows.rows.map((row) => `${row.table_name}.${row.column_name}`).sort();
  assert.deepEqual(foundV8Columns, v8ColumnPairs.map(([table, column]) => `${table}.${column}`).sort());
  const v8IndexNames = ['idx_item_sources_item', 'idx_approval_steps_request', 'idx_ledger_rules_source', 'idx_subcontract_orders_status',
    'uniq_approval_policies_type_step', 'uniq_fx_revaluations_period', 'idx_packages_order', 'idx_purchase_invoice_reversals_invoice'];
  const v8IndexRows = await db.query(
    `SELECT DISTINCT INDEX_NAME AS index_name, NON_UNIQUE AS non_unique FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA=DATABASE() AND INDEX_NAME IN (${v8IndexNames.map(() => '?').join(',')})`,
    v8IndexNames,
  );
  assert.equal(v8IndexRows.rows.length, v8IndexNames.length, 'V008 索引应全部存在');
  for (const uniqueName of ['uniq_approval_policies_type_step', 'uniq_fx_revaluations_period']) {
    const rows = v8IndexRows.rows.filter((row) => row.index_name === uniqueName);
    assert.ok(rows.length >= 1 && rows.every((row) => Number(row.non_unique) === 0), `索引 ${uniqueName} 必须是唯一索引`);
  }
  const v8SeedRow = (await db.query(`SELECT
      (SELECT COUNT(*) FROM gl_accounts WHERE account_code IN ('6604','2223')) AS accounts,
      (SELECT COUNT(*) FROM finance_document_types WHERE document_type_code IN ('FX','SU','SF','RE')) AS doc_types,
      (SELECT COUNT(*) FROM account_mappings WHERE event_type='SUBCONTRACT_ISSUE') AS mappings`)).rows[0];
  assert.equal(Number(v8SeedRow.accounts), 2, '缺少 V008 汇兑损益/进项转出科目');
  assert.equal(Number(v8SeedRow.doc_types), 4, '缺少 V008 凭证类型 FX/SU/SF/RE');
  assert.ok(Number(v8SeedRow.mappings) >= 2, '缺少外协发料科目映射 SUBCONTRACT_ISSUE');

  // V009 schema additions (v0.8.0): 5 new tables, 42 new columns, 8 indexes and seeds.
  const v9Tables = ['item_groups', 'approval_delegations', 'purchase_invoice_reversal_lines', 'subcontract_returns', 'shipments'];
  const v9TableRows = await db.query(
    `SELECT TABLE_NAME AS table_name FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (${v9Tables.map(() => '?').join(',')})`,
    v9Tables,
  );
  const foundV9Tables = new Set(v9TableRows.rows.map((row) => row.table_name));
  for (const table of v9Tables) assert.ok(foundV9Tables.has(table), `缺少 V009 表 ${table}`);
  const v9ColumnPairs = [
    ['warehouse_tasks', 'pick_sequence'], ['items', 'item_group_id'], ['items', 'forecast_consumption_days'], ['items', 'company_id'],
    ['customers', 'company_id'], ['suppliers', 'company_id'], ['warehouses', 'company_id'], ['bills_of_material', 'company_id'],
    ['product_routings', 'setup_minutes'], ['product_routings', 'parallel_machines'], ['production_operations', 'schedule_locked'],
    ['subcontract_orders', 'settled_flag'], ['subcontract_orders', 'settled_variance_cents'], ['subcontract_orders', 'short_closed'],
    ['subcontract_order_components', 'returned_quantity'], ['subcontract_receipts', 'inspection_lot_id'],
    ['purchase_invoice_lines', 'tax_code_id'], ['purchase_invoice_lines', 'tax_rate'], ['purchase_invoice_lines', 'tax_amount_cents'], ['purchase_invoice_lines', 'subtotal_cents'],
    ['purchase_invoice_reversals', 'reversal_date'], ['purchase_invoice_reversals', 'red_invoice_no'],
    ['supplier_return_lines', 'reversed_quantity'], ['supplier_returns', 'replacement_status'], ['supplier_returns', 'replacement_received_quantity'],
    ['approval_policies', 'parallel_group'], ['approval_policies', 'approval_mode'], ['approval_policies', 'condition_json'],
    ['approval_policies', 'escalate_after_hours'], ['approval_policies', 'escalate_role_code'],
    ['approval_steps', 'parallel_group'], ['approval_steps', 'approval_mode'], ['approval_steps', 'delegated_from'], ['approval_steps', 'escalated_flag'],
    ['app_users', 'org_unit_id'], ['item_sources', 'min_transfer_quantity'], ['item_sources', 'transfer_multiple'],
    ['purchase_orders', 'approval_status'], ['sales_orders', 'approval_status'],
    ['fixed_assets', 'impairment_cents'], ['fixed_assets', 'revaluation_reserve_cents'], ['fixed_assets', 'revalued_cost_cents'],
  ];
  const v9ColumnRows = await db.query(
    `SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA=DATABASE() AND (TABLE_NAME, COLUMN_NAME) IN (${v9ColumnPairs.map(() => '(?,?)').join(',')})`,
    v9ColumnPairs.flat(),
  );
  const foundV9Columns = v9ColumnRows.rows.map((row) => `${row.table_name}.${row.column_name}`).sort();
  assert.deepEqual(foundV9Columns, v9ColumnPairs.map(([table, column]) => `${table}.${column}`).sort());
  const v9IndexNames = ['idx_approval_delegations_delegate', 'idx_purchase_invoice_reversal_lines_reversal', 'idx_subcontract_returns_order',
    'idx_shipments_package', 'idx_vouchers_company_date', 'idx_items_company', 'idx_purchase_orders_company', 'idx_sales_orders_company'];
  const v9IndexRows = await db.query(
    `SELECT DISTINCT INDEX_NAME AS index_name FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND INDEX_NAME IN (${v9IndexNames.map(() => '?').join(',')})`,
    v9IndexNames,
  );
  assert.equal(v9IndexRows.rows.length, v9IndexNames.length, 'V009 索引应全部存在');
  const v9SeedRow = (await db.query(`SELECT
      (SELECT COUNT(*) FROM gl_accounts WHERE account_code IN ('1603','2224','4001','6701','2225','6801')) AS accounts,
      (SELECT COUNT(*) FROM finance_document_types WHERE document_type_code IN ('CR','SV','IM','RV','ST','IT')) AS doc_types,
      (SELECT COUNT(DISTINCT event_type) FROM account_mappings WHERE event_type IN ('SUBCONTRACT_RETURN','SUBCONTRACT_SETTLEMENT','ASSET_IMPAIRMENT')) AS mappings,
      (SELECT COUNT(*) FROM item_groups) AS item_groups`)).rows[0];
  assert.equal(Number(v9SeedRow.accounts), 6, '缺少 V009 科目 1603/2224/4001/6701/2225/6801');
  assert.equal(Number(v9SeedRow.doc_types), 6, '缺少 V009 凭证类型 CR/SV/IM/RV/ST/IT');
  assert.equal(Number(v9SeedRow.mappings), 3, '缺少 V009 科目映射 SUBCONTRACT_RETURN/SUBCONTRACT_SETTLEMENT/ASSET_IMPAIRMENT');
  assert.ok(Number(v9SeedRow.item_groups) >= 2, '缺少 V009 物料组种子 GRP-STD/GRP-FAST');

  // V010 schema additions (v0.8.1): 8 new tables, boundary columns, 11 indexes, accounts, voucher types and field policies.
  const v10Tables = ['setup_matrices', 'subcontract_price_tiers', 'load_plans', 'shipment_packages', 'shipment_tracking_events', 'field_permission_policies', 'audit_archives', 'supplier_claims'];
  const v10TableRows = await db.query(
    `SELECT TABLE_NAME AS table_name FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (${v10Tables.map(() => '?').join(',')})`,
    v10Tables,
  );
  const foundV10Tables = new Set(v10TableRows.rows.map((row) => row.table_name));
  for (const table of v10Tables) assert.ok(foundV10Tables.has(table), `缺少 V010 表 ${table}`);
  const v10ColumnPairs = [
    ['warehouse_locations', 'zone_code'], ['warehouse_locations', 'pick_order'], ['warehouse_locations', 'capacity'],
    ['warehouse_waves', 'strategy'], ['items', 'setup_group'], ['subcontract_orders', 'loss_rate_percent'],
    ['subcontract_order_components', 'loss_quantity'], ['companies', 'ownership_percent'],
    ['purchase_orders', 'org_unit_id'], ['sales_orders', 'org_unit_id'], ['production_orders', 'org_unit_id'], ['production_orders', 'approval_status'],
    ['production_operations', 'machine_no'], ['item_sources', 'transfer_transit_days'], ['item_sources', 'max_transfer_per_day'],
    ['purchase_invoice_reversals', 'status'], ['purchase_invoice_reversals', 'tax_adjustment_cents'], ['purchase_invoice_reversals', 'voided_at'],
    ['purchase_invoice_reversals', 'void_voucher_id'], ['purchase_invoice_reversals', 'void_reason'], ['purchase_invoice_reversals', 'updated_at'],
    ['supplier_return_lines', 'replaced_quantity'],
    ['shipments', 'load_plan_id'], ['shipments', 'freight_cost_cents'], ['shipments', 'freight_settled_flag'],
    ['audit_logs', 'prev_hash'], ['audit_logs', 'entry_hash'],
    ['fixed_assets', 'revaluation_date'], ['fixed_assets', 'accumulated_at_revaluation_cents'],
    ['mrp_proposals', 'priority'], ['mrp_proposals', 'queue_seq'],
  ];
  const v10ColumnRows = await db.query(
    `SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA=DATABASE() AND (TABLE_NAME, COLUMN_NAME) IN (${v10ColumnPairs.map(() => '(?,?)').join(',')})`,
    v10ColumnPairs.flat(),
  );
  const foundV10Columns = v10ColumnRows.rows.map((row) => `${row.table_name}.${row.column_name}`).sort();
  assert.deepEqual(foundV10Columns, v10ColumnPairs.map(([table, column]) => `${table}.${column}`).sort());
  const v10IndexNames = ['uniq_setup_matrices', 'uniq_subcontract_price_tiers', 'idx_load_plans_status', 'uniq_shipment_packages',
    'idx_shipment_tracking_events_shipment', 'idx_field_permission_policies_entity', 'idx_audit_archives_range', 'idx_supplier_claims_supplier',
    'idx_purchase_orders_org', 'idx_sales_orders_org', 'idx_production_orders_org'];
  const v10IndexRows = await db.query(
    `SELECT DISTINCT INDEX_NAME AS index_name FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND INDEX_NAME IN (${v10IndexNames.map(() => '?').join(',')})`,
    v10IndexNames,
  );
  assert.equal(v10IndexRows.rows.length, v10IndexNames.length, 'V010 索引应全部存在');
  const v10SeedRow = (await db.query(`SELECT
      (SELECT COUNT(*) FROM gl_accounts WHERE account_code IN ('6601','1811','2226')) AS accounts,
      (SELECT COUNT(*) FROM finance_document_types WHERE document_type_code IN ('LF','DT')) AS doc_types,
      (SELECT COUNT(*) FROM field_permission_policies WHERE active_flag=1) AS field_policies`)).rows[0];
  assert.equal(Number(v10SeedRow.accounts), 3, '缺少 V010 科目 6601/1811/2226');
  assert.equal(Number(v10SeedRow.doc_types), 2, '缺少 V010 凭证类型 LF/DT');
  assert.ok(Number(v10SeedRow.field_policies) >= 4, '缺少 V010 字段权限策略种子');

  // V011 schema additions (v0.8.2): work order management — 9 tables, 10 indexes (2 unique), document type WV.
  const workOrder = await import('../src/work-order.js');
  const v11Tables = ['work_orders', 'work_order_operations', 'work_order_components', 'work_order_reports', 'work_order_issues', 'work_order_status_logs', 'work_order_dispositions', 'work_order_receipts', 'work_order_costs'];
  const v11TableRows = await db.query(
    `SELECT TABLE_NAME AS table_name FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (${v11Tables.map(() => '?').join(',')})`,
    v11Tables,
  );
  assert.equal(v11TableRows.rows.length, v11Tables.length, 'V011 工单 9 张表应全部存在');
  const v11IndexNames = ['idx_work_orders_status', 'idx_work_orders_production', 'idx_work_orders_parent', 'idx_wo_operations_status',
    'uniq_wo_reports_idem', 'idx_wo_reports_wo', 'idx_wo_issues_wo', 'uniq_wo_costs_wo', 'idx_wo_receipts_wo', 'idx_wo_dispositions_wo'];
  const v11IndexRows = await db.query(
    `SELECT DISTINCT INDEX_NAME AS index_name FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND INDEX_NAME IN (${v11IndexNames.map(() => '?').join(',')})`,
    v11IndexNames,
  );
  assert.equal(v11IndexRows.rows.length, v11IndexNames.length, 'V011 索引应全部存在');
  const v11SeedRow = (await db.query(`SELECT
      (SELECT COUNT(*) FROM finance_document_types WHERE document_type_code IN ('WV')) AS doc_types,
      (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='work_orders') AS wo_table`)).rows[0];
  assert.equal(Number(v11SeedRow.doc_types), 1, '缺少 V011 凭证类型 WV（工单结转差异）');
  assert.equal(Number(v11SeedRow.wo_table), 1);

  const suffix = Date.now().toString().slice(-7);
  const warehouseId = await operations.createMaster('warehouses', { code: `W-MY-${suffix}`, name: 'MySQL 测试仓' });
  const qcItemId = await operations.createMaster('items', {
    code: `FG-MY-${suffix}`, name: 'MySQL 质检成品', itemType: 'FINISHED', unit: '件', standardCost: 20,
    procurementType: 'PURCHASE', leadTimeDays: 2,
  });
  const plan = await quality.createInspectionPlan({
    planCode: `IP-MY-${suffix}`, planName: 'MySQL 检验计划', itemId: qcItemId,
    characteristics: [{ code: 'DIM', name: '尺寸', lowerLimit: 9, upperLimit: 11, sampleSize: 2 }],
  });
  // Use existing demo supplier 1 / customer 1 seeded by demo data.
  const purchaseOrderId = await operations.createPurchaseOrder({
    supplierId: 1, warehouseId,
    lines: [{ itemId: qcItemId, quantity: 5, unitPrice: 10 }],
  });
  const receipt = await operations.receivePurchaseOrder(purchaseOrderId);
  assert.equal(receipt.inspectionLots.length, 1);
  const lotId = receipt.inspectionLots[0].lotId;
  const lot = await quality.getInspectionLot(lotId);
  const lotDates = await db.query("SELECT DATE_FORMAT(business_date, '%Y-%m-%d') AS business_date FROM inspection_lots WHERE id=?", [lotId]);
  assert.equal(lotDates.rows[0].business_date, acceptedDate(), '收货检验批应记录业务日期');
  assert.equal(Number(lot.plan_id), Number(plan.id));
  const characteristicId = Number(lot.characteristics[0].id);
  await quality.recordInspectionResult(lotId, { characteristicId, sampleNo: 1, measuredValue: 10 });
  await quality.recordInspectionResult(lotId, { characteristicId, sampleNo: 2, measuredValue: 10.5 });
  const accepted = await quality.decideInspectionLot(lotId, { decision: 'ACCEPT', reason: 'MySQL 集成测试合格' });
  assert.equal(accepted.status, 'ACCEPTED');
  const lotList = await quality.listInspectionLots();
  assert.ok(lotList.some((row) => Number(row.id) === Number(lotId)));

  const salesOrderId = await operations.createSalesOrder({
    customerId: 1, warehouseId,
    lines: [{ itemId: qcItemId, quantity: 2, unitPrice: 30, requestedDate: mrp.addDays(acceptedDate(), 4), confirmedDate: mrp.addDays(acceptedDate(), 3) }],
  });
  assert.ok(salesOrderId > 0);
  const run = await mrp.runMrp({ horizonDays: 10, warehouseId, startDate: acceptedDate(), scopeItems: [qcItemId] });
  assert.equal(run.status, 'COMPLETED');
  const detail = await mrp.getMrpRun(run.id);
  assert.ok(detail.traces.length > 0);
  const salesTrace = detail.traces.find((trace) => trace.bucket_date === mrp.addDays(acceptedDate(), 3));
  assert.ok(salesTrace, 'MRP 应使用确认交货日作为需求日期');
  assert.equal(Number(salesTrace.demand), 2);

  // ---- V006 review fixes on MySQL: validation, concurrency and new business rules ------------------------
  const rawItemId = await operations.createMaster('items', { code: `RM-MY-${suffix}`, name: 'MySQL 原料', itemType: 'RAW', unit: '件', standardCost: 10 });
  const secondSupplierId = await operations.createMaster('suppliers', { code: `SUP-MY-${suffix}`, name: 'MySQL 供应商二', paymentDays: 30 });
  const customerId = await operations.createMaster('customers', { code: `CUS-MY-${suffix}`, name: 'MySQL 信用客户', creditLimit: 100, paymentDays: 30 });

  // #9 boundary validation before persistence.
  const invoiceCountBeforeInvalid = Number((await db.query('SELECT COUNT(*) AS count FROM purchase_invoices')).rows[0].count);
  await assert.rejects(
    purchasing.createPurchaseInvoice({ purchaseOrderId, taxRate: 101 }),
    (error) => error.code === 'INVALID_TAX_RATE' && error.status === 400,
  );
  assert.equal(Number((await db.query('SELECT COUNT(*) AS count FROM purchase_invoices')).rows[0].count), invoiceCountBeforeInvalid);

  // #8a concurrent duplicate purchase invoice submission.
  const invoiceOrderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, lines: [{ itemId: rawItemId, quantity: 5, unitPrice: 10 }] });
  const invoiceLineId = Number((await db.query('SELECT id FROM purchase_order_lines WHERE order_id=?', [invoiceOrderId])).rows[0].id);
  await operations.receivePurchaseOrder(invoiceOrderId, [{ lineId: invoiceLineId, quantity: 5 }]);
  const supplierInvoiceNo = `MY-CONC-${suffix}`;
  const invoicePayload = { purchaseOrderId: invoiceOrderId, supplierInvoiceNo, taxRate: 13, lines: [{ lineId: invoiceLineId, quantity: 5, unitPrice: 10 }] };
  const invoiceResults = await Promise.allSettled([purchasing.createPurchaseInvoice(invoicePayload), purchasing.createPurchaseInvoice(invoicePayload)]);
  assert.equal(invoiceResults.filter((result) => result.status === 'fulfilled').length, 1, '并发重复采购发票仅能成功一张');
  const invoiceRejected = invoiceResults.filter((result) => result.status === 'rejected');
  assert.equal(invoiceRejected.length, 1);
  assert.equal(invoiceRejected[0].reason.code, 'DUPLICATE_SUPPLIER_INVOICE');
  assert.equal(invoiceRejected[0].reason.status, 409);
  assert.equal(Number((await db.query('SELECT COUNT(*) AS count FROM purchase_invoices WHERE supplier_invoice_no=?', [supplierInvoiceNo])).rows[0].count), 1);

  // #8b concurrent approval of the same frozen invoice.
  const holdOrderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, lines: [{ itemId: rawItemId, quantity: 5, unitPrice: 10 }] });
  const holdLineId = Number((await db.query('SELECT id FROM purchase_order_lines WHERE order_id=?', [holdOrderId])).rows[0].id);
  await operations.receivePurchaseOrder(holdOrderId, [{ lineId: holdLineId, quantity: 5 }]);
  const frozen = await purchasing.createPurchaseInvoice({
    purchaseOrderId: holdOrderId, supplierInvoiceNo: `MY-HOLD-${suffix}`,
    lines: [{ lineId: holdLineId, quantity: 5, unitPrice: 12 }],
  });
  assert.equal(frozen.status, 'FROZEN');
  const approvalResults = await Promise.allSettled([
    purchasing.approvePurchaseInvoiceHold(frozen.holdId, { note: 'MySQL 并发审批 A' }),
    purchasing.approvePurchaseInvoiceHold(frozen.holdId, { note: 'MySQL 并发审批 B' }),
  ]);
  assert.equal(approvalResults.filter((result) => result.status === 'fulfilled').length, 1, '并发审批同一冻结发票只能过账一次');
  const approvalRejected = approvalResults.filter((result) => result.status === 'rejected');
  assert.equal(approvalRejected.length, 1);
  assert.equal(approvalRejected[0].reason.code, 'INVOICE_HOLD_NOT_FROZEN');
  assert.equal(approvalRejected[0].reason.status, 409);
  assert.equal(Number((await db.query('SELECT COUNT(*) AS count FROM purchase_invoices WHERE supplier_invoice_no=?', [`MY-HOLD-${suffix}`])).rows[0].count), 1);

  // #8c concurrent RFQ award and contract call-offs.
  const rfq = await purchasing.createRfq({ itemId: rawItemId, warehouseId, quantity: 2, requiredDate: mrp.addDays(acceptedDate(), 5) });
  const quote1 = await purchasing.addQuote(rfq.id, { supplierId: 1, unitPrice: 10 });
  const quote2 = await purchasing.addQuote(rfq.id, { supplierId: secondSupplierId, unitPrice: 9 });
  const poCountBeforeAward = Number((await db.query('SELECT COUNT(*) AS count FROM purchase_orders')).rows[0].count);
  const awardResults = await Promise.allSettled([
    purchasing.awardQuote(rfq.id, { quoteId: quote1.id, createOrder: true }),
    purchasing.awardQuote(rfq.id, { quoteId: quote2.id, createOrder: true }),
  ]);
  assert.equal(awardResults.filter((result) => result.status === 'fulfilled').length, 1, '并发 RFQ 授标只能生成一张采购订单');
  const awardRejected = awardResults.filter((result) => result.status === 'rejected');
  assert.equal(awardRejected.length, 1);
  assert.equal(awardRejected[0].reason.code, 'RFQ_NOT_OPEN');
  assert.equal(awardRejected[0].reason.status, 409);
  assert.equal(Number((await db.query('SELECT COUNT(*) AS count FROM purchase_orders')).rows[0].count), poCountBeforeAward + 1);

  const contract = await purchasing.createContract({
    supplierId: 1, startDate: acceptedDate(), endDate: mrp.addDays(acceptedDate(), 30),
    lines: [{ itemId: rawItemId, unitPrice: 5, maxQuantity: 10 }],
  });
  const contractLineId = Number((await db.query('SELECT id FROM purchase_contract_lines WHERE contract_id=?', [contract.id])).rows[0].id);
  const callPayload = { warehouseId, lines: [{ contractLineId, quantity: 6 }] };
  const poCountBeforeCall = Number((await db.query('SELECT COUNT(*) AS count FROM purchase_orders')).rows[0].count);
  const callResults = await Promise.allSettled([
    purchasing.createPurchaseOrderFromContract(contract.id, callPayload),
    purchasing.createPurchaseOrderFromContract(contract.id, callPayload),
  ]);
  assert.equal(callResults.filter((result) => result.status === 'fulfilled').length, 1, '并发合同调用不能超过合同上限');
  const callRejected = callResults.filter((result) => result.status === 'rejected');
  assert.equal(callRejected.length, 1);
  assert.equal(callRejected[0].reason.code, 'CONTRACT_QUANTITY_EXCEEDED');
  assert.equal(callRejected[0].reason.status, 409);
  assert.equal(Number((await db.query('SELECT COUNT(*) AS count FROM purchase_orders')).rows[0].count), poCountBeforeCall + 1);
  assert.equal(Number((await db.query('SELECT called_quantity FROM purchase_contract_lines WHERE id=?', [contractLineId])).rows[0].called_quantity), 6);

  // #2 credit exposure, #5 credit memo allocation, #3 duplicate clearing lines, #4 refunds, #8d cash concurrency.
  const salesItemId = await operations.createMaster('items', { code: `FG-MYS-${suffix}`, name: 'MySQL 销售成品', itemType: 'FINISHED', unit: '件', standardCost: 8 });
  const stockOrderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, lines: [{ itemId: salesItemId, quantity: 10, unitPrice: 8 }] });
  await operations.receivePurchaseOrder(stockOrderId);
  const orderA = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId: salesItemId, quantity: 4, unitPrice: 20 }] });
  assert.equal((await db.query('SELECT credit_status FROM sales_orders WHERE id=?', [orderA])).rows[0].credit_status, 'OK');
  await operations.deliverSalesOrder(orderA);
  let credit = await sales.getCreditOverview(customerId);
  assert.equal(credit.shippedUninvoicedCents, 8000, '已发货未开票金额应计入信用敞口');
  assert.equal(credit.totalExposureCents, 8000);
  const orderB = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId: salesItemId, quantity: 3, unitPrice: 10 }] });
  assert.equal((await db.query('SELECT credit_status FROM sales_orders WHERE id=?', [orderB])).rows[0].credit_status, 'HOLD');
  const invoiceA = await operations.invoiceSalesOrder(orderA);
  credit = await sales.getCreditOverview(customerId);
  assert.equal(credit.openArCents, 8000);
  assert.equal(credit.shippedUninvoicedCents, 0);
  assert.equal(credit.totalExposureCents, 11000);
  const invoiceAId = Number((await db.query('SELECT id FROM sales_invoices WHERE invoice_no=?', [invoiceA.invoiceNo])).rows[0].id);
  const arA = Number((await db.query("SELECT id FROM subledger_items WHERE party_type='CUSTOMER' AND party_id=? AND document_id=?", [customerId, invoiceAId])).rows[0].id);
  const orderALineId = Number((await db.query('SELECT id FROM sales_order_lines WHERE order_id=?', [orderA])).rows[0].id);

  const salesReturn = await sales.createSalesReturn({ salesOrderId: orderA, lines: [{ lineId: orderALineId, quantity: 1 }], reason: 'MySQL 退货', returnDate: acceptedDate() });
  const memo = await sales.createSalesCreditMemo(salesReturn.returnId, {});
  assert.equal(memo.appliedCents, 2000, '贷项单应优先核销原销售发票');
  assert.deepEqual(memo.allocations, [{ subledgerItemId: arA, salesInvoiceId: invoiceAId, amountCents: 2000, source: 'ORIGINAL_INVOICE' }]);
  const memoRows = await db.query('SELECT sales_invoice_id, allocation_source, amount_cents FROM credit_memo_allocations WHERE credit_memo_id=?', [memo.memoId]);
  assert.equal(memoRows.rows.length, 1);
  assert.equal(Number(memoRows.rows[0].sales_invoice_id), invoiceAId);
  assert.equal(memoRows.rows[0].allocation_source, 'ORIGINAL_INVOICE');
  assert.equal(Number((await db.query('SELECT open_amount_cents FROM subledger_items WHERE id=?', [arA])).rows[0].open_amount_cents), 6000);

  await assert.rejects(
    finance.createCashDocument({ direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerId, bankAccountCode: '1002', items: [{ subledgerItemId: arA, amount: 10 }, { subledgerItemId: arA, amount: 10 }] }),
    (error) => error.code === 'DUPLICATE_SUBLEDGER_ITEM' && error.status === 400,
  );
  const cashBase = { direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerId, bankAccountCode: '1002' };
  const clearingResults = await Promise.allSettled([
    finance.createCashDocument({ ...cashBase, items: [{ subledgerItemId: arA, amount: 50 }] }),
    finance.createCashDocument({ ...cashBase, items: [{ subledgerItemId: arA, amount: 50 }] }),
  ]);
  assert.equal(clearingResults.filter((result) => result.status === 'fulfilled').length, 1, '并发现金核销不能重复清账');
  const clearingRejected = clearingResults.filter((result) => result.status === 'rejected');
  assert.equal(clearingRejected.length, 1);
  assert.equal(clearingRejected[0].reason.code, 'CLEARING_AMOUNT_INVALID');
  assert.equal(clearingRejected[0].reason.status, 400);
  assert.equal(Number((await db.query('SELECT open_amount_cents FROM subledger_items WHERE id=?', [arA])).rows[0].open_amount_cents), 1000);

  const deposit = await finance.createCashDocument({ ...cashBase, unappliedAmount: 50 });
  const refundResults = await Promise.allSettled([
    finance.refundUnappliedCash(deposit.cashDocumentId, { amount: 30 }),
    finance.refundUnappliedCash(deposit.cashDocumentId, { amount: 30 }),
  ]);
  assert.equal(refundResults.filter((result) => result.status === 'fulfilled').length, 1, '并发部分退款只能扣减一次未分配余额');
  const refundRejected = refundResults.filter((result) => result.status === 'rejected');
  assert.equal(refundRejected.length, 1);
  assert.equal(refundRejected[0].reason.code, 'UNAPPLIED_AMOUNT_INSUFFICIENT');
  assert.equal(refundRejected[0].reason.status, 409);
  const depositRow = (await db.query('SELECT unapplied_amount_cents, refunded_amount_cents, status FROM cash_documents WHERE id=?', [deposit.cashDocumentId])).rows[0];
  assert.equal(Number(depositRow.unapplied_amount_cents), 2000);
  assert.equal(Number(depositRow.refunded_amount_cents), 3000);
  assert.equal(depositRow.status, 'POSTED');
  const refundLinkCount = Number((await db.query("SELECT COUNT(*) AS count FROM cash_documents WHERE direction='REFUND' AND refund_of_id=?", [deposit.cashDocumentId])).rows[0].count);
  assert.equal(refundLinkCount, 1);

  // ---- V007 (v0.6.0) flows on MySQL: warehouse, production, ATP, finance deepening, platform governance and MRP ----
  const todayText = acceptedDate();
  // ATP per-order reservations.
  const orderAReservations = await sales.listAtpReservations({ salesOrderId: orderA });
  assert.equal(orderAReservations.length, 1);
  assert.equal(orderAReservations[0].status, 'CONSUMED');
  const orderBReservations = await sales.listAtpReservations({ salesOrderId: orderB });
  assert.equal(orderBReservations.length, 1);
  assert.equal(orderBReservations[0].status, 'ACTIVE');
  const atpView = await sales.getAtp({ itemId: salesItemId, warehouseId, date: todayText, horizonDays: 1 });
  assert.ok(atpView.reserved > 0, 'ATP 查询应展示已预留数量');

  // Warehouse execution: locations, putaway, FEFO pick, cycle count and serials.
  const v7WarehouseId = await operations.createMaster('warehouses', { code: `W-V7-${suffix}`, name: 'v0.6 仓库' });
  const v7WhItemId = await operations.createMaster('items', { code: `FG-V7W-${suffix}`, name: 'v0.6 仓储成品', itemType: 'FINISHED', unit: '件', standardCost: 10, serialTracked: true });
  const v7WhOrder = await operations.createPurchaseOrder({ supplierId: 1, warehouseId: v7WarehouseId, lines: [{ itemId: v7WhItemId, quantity: 20, unitPrice: 10 }] });
  await operations.receivePurchaseOrder(v7WhOrder);
  const v7LocationA = await warehouse.createLocation({ warehouseId: v7WarehouseId, code: 'A-01', name: 'A 库位' });
  const v7Putaway = await warehouse.createPutawayTask({ warehouseId: v7WarehouseId, itemId: v7WhItemId, quantity: 8, locationId: v7LocationA.id, batchNo: 'MY-B1', expiryDate: '2027-06-01' });
  await warehouse.completeWarehouseTask(v7Putaway.id);
  const v7Pick = await warehouse.createPickTask({ warehouseId: v7WarehouseId, itemId: v7WhItemId, quantity: 3, strategy: 'FEFO' });
  assert.equal(v7Pick.tasks.length, 1);
  assert.equal(v7Pick.tasks[0].batchNo, 'MY-B1');
  await warehouse.completeWarehouseTask(v7Pick.tasks[0].id);
  const v7Batches = await warehouse.listInventoryBatches({ itemId: v7WhItemId, warehouseId: v7WarehouseId });
  assert.equal(Number(v7Batches[0].quantity), 5);
  const v7Count = await warehouse.createCycleCount({ warehouseId: v7WarehouseId, itemId: v7WhItemId });
  await warehouse.recordCycleCount(v7Count.id, { countedQuantity: Number(v7Count.systemQuantity) - 1 });
  const v7CountPosted = await warehouse.postCycleCount(v7Count.id);
  assert.equal(v7CountPosted.status, 'POSTED');
  assert.ok(v7CountPosted.voucherId > 0);
  const v7Serial = await warehouse.registerSerial({ itemId: v7WhItemId, warehouseId: v7WarehouseId, serialNo: `MY-SN-${suffix}` });
  assert.equal(v7Serial.status, 'IN_STOCK');
  assert.equal((await warehouse.updateSerialStatus(v7Serial.id, 'SHIPPED')).status, 'SHIPPED');

  // Shop-floor control: routing operations, material issue and operation confirmations.
  const v7CostCenterId = Number((await db.query("SELECT id FROM cost_centers WHERE cost_center_code='CC-MFG'")).rows[0].id);
  const v7WorkCenterId = await finance.createWorkCenter({ code: `WC-V7-${suffix}`, name: 'v0.6 工作中心', costCenterId: v7CostCenterId, laborRate: 24, overheadRate: 12 });
  const v7RawId = await operations.createMaster('items', { code: `RM-V7-${suffix}`, name: 'v0.6 原料', itemType: 'RAW', unit: '件', standardCost: 10 });
  const v7RawOrder = await operations.createPurchaseOrder({ supplierId: 1, warehouseId: v7WarehouseId, lines: [{ itemId: v7RawId, quantity: 20, unitPrice: 10 }] });
  await operations.receivePurchaseOrder(v7RawOrder);
  const v7FinishedId = await operations.createMaster('items', { code: `FG-V7P-${suffix}`, name: 'v0.6 生产成品', itemType: 'FINISHED', unit: '件', standardCost: 50 });
  await operations.createMaster('boms', { code: `BOM-V7-${suffix}`, outputItemId: v7FinishedId, lines: [{ itemId: v7RawId, quantityPerUnit: 2 }] });
  const routingTimestamp = '2026-01-01 00:00:00';
  for (const [sequenceNo, operationCode] of [[10, 'OP10'], [20, 'OP20']]) {
    await db.query(
      `INSERT INTO product_routings (output_item_id, operation_code, operation_name, work_center_id, sequence_no, standard_minutes_per_unit, inspection_required, active_flag, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 30, 0, 1, ?, ?)`,
      [v7FinishedId, operationCode, `工序${operationCode}`, v7WorkCenterId, sequenceNo, routingTimestamp, routingTimestamp],
    );
  }
  const v7ProdOrderId = await operations.createProductionOrder({ outputItemId: v7FinishedId, warehouseId: v7WarehouseId, quantity: 5 });
  const v7Operations = await production.listProductionOperations(v7ProdOrderId);
  assert.equal(v7Operations.length, 2);
  const v7Issue = await production.issueProductionMaterials(v7ProdOrderId, { lines: [{ itemId: v7RawId, quantity: 10 }] });
  assert.equal(v7Issue.issuedQuantity, 10);
  const v7Op10 = await production.confirmOperation(v7Operations[0].id, { quantity: 3, shiftCode: 'DAY' });
  assert.equal(v7Op10.operationStatus, 'IN_PROGRESS');
  await assert.rejects(production.confirmOperation(v7Operations[1].id, { quantity: 5 }), (error) => error.code === 'OPERATION_SEQUENCE_VIOLATION');
  const v7Op10Remaining = await production.confirmOperation(v7Operations[0].id, { quantity: 2 });
  assert.equal(v7Op10Remaining.operationStatus, 'COMPLETED');
  const v7Op20 = await production.confirmOperation(v7Operations[1].id, { quantity: 5 });
  assert.equal(v7Op20.operationStatus, 'COMPLETED');
  const v7Production = await operations.completeProductionOrder(v7ProdOrderId);
  assert.equal(v7Production.producedQuantity, 5);
  const v7Capacity = await production.getCapacityLoad({ startDate: todayText, days: 7, warehouseId: v7WarehouseId });
  const v7CenterLoad = v7Capacity.centers.find((entry) => entry.workCenterId === Number(v7WorkCenterId));
  assert.ok(v7CenterLoad);
  assert.equal(v7CenterLoad.dailyCapacityMinutes, 480);

  // Finance deepening: currency conversion, tax codes, output tax invoice and tax summary.
  const v7Converted = await financeDeep.convertCurrency({ amount: 100, fromCurrency: 'USD', toCurrency: 'CNY', date: todayText });
  assert.equal(v7Converted.convertedCents, 72000);
  const v7TaxCodes = await financeDeep.listTaxCodes();
  const v7Vat13 = v7TaxCodes.find((entry) => entry.code === 'VAT13');
  assert.ok(v7Vat13);
  const v7Tax = await financeDeep.calculateTax({ taxCodeCode: 'VAT13', amount: 100 });
  assert.equal(v7Tax.taxCents, 1300);
  const v7CustomerId = await operations.createMaster('customers', { code: `CUS-V7-${suffix}`, name: 'v0.6 含税客户', creditLimit: 0, paymentDays: 30, taxCodeId: Number(v7Vat13.id) });
  const v7TaxItemId = await operations.createMaster('items', { code: `FG-V7T-${suffix}`, name: 'v0.6 含税成品', itemType: 'FINISHED', unit: '件', standardCost: 8 });
  const v7TaxStockOrder = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, lines: [{ itemId: v7TaxItemId, quantity: 10, unitPrice: 8 }] });
  await operations.receivePurchaseOrder(v7TaxStockOrder);
  const v7TaxSalesOrder = await operations.createSalesOrder({ customerId: v7CustomerId, warehouseId, lines: [{ itemId: v7TaxItemId, quantity: 2, unitPrice: 50 }] });
  await operations.deliverSalesOrder(v7TaxSalesOrder);
  const v7TaxInvoice = await operations.invoiceSalesOrder(v7TaxSalesOrder);
  assert.equal(v7TaxInvoice.subtotalCents, 10000);
  assert.equal(v7TaxInvoice.taxCents, 1300);
  assert.equal(v7TaxInvoice.amountCents, 11300);
  const v7TaxSummary = await financeDeep.getTaxSummary({ periodCode: todayText.slice(0, 7) });
  assert.ok(v7TaxSummary.outputTaxCents >= 1300);

  // Payment proposal with early-payment discount, maker-checker approval and execution.
  const v7SupplierId = await operations.createMaster('suppliers', { code: `SUP-V7-${suffix}`, name: 'v0.6 付款供应商', paymentDays: 30, discountPercent: 2, discountDays: 10 });
  const v7PayableOrder = await operations.createPurchaseOrder({ supplierId: v7SupplierId, warehouseId, lines: [{ itemId: v7RawId, quantity: 5, unitPrice: 10 }] });
  await operations.receivePurchaseOrder(v7PayableOrder);
  await purchasing.invoicePurchaseOrder(v7PayableOrder);
  const v7Proposal = await financeDeep.createPaymentProposal({ supplierId: v7SupplierId, includeNotDueDays: 30, bankAccountCode: '1002' }, { username: 'accountant' });
  assert.equal(v7Proposal.status, 'DRAFT');
  assert.equal(Number(v7Proposal.discount_amount_cents), 100);
  assert.equal(Number(v7Proposal.net_amount_cents), 4900);
  const v7Submitted = await financeDeep.submitPaymentProposal(v7Proposal.id, { username: 'accountant' });
  await assert.rejects(platform.decideApprovalRequest(v7Submitted.approvalId, { decision: 'APPROVE', checker: 'accountant' }), (error) => error.code === 'MAKER_CHECKER_VIOLATION');
  const v7Approved = await platform.decideApprovalRequest(v7Submitted.approvalId, { decision: 'APPROVE', checker: 'finance-manager', note: 'MySQL 集成付款审批' });
  assert.equal(v7Approved.status, 'APPROVED');
  const v7Executed = await financeDeep.executePaymentProposal(v7Proposal.id, {}, { username: 'finance-manager' });
  assert.equal(v7Executed.status, 'EXECUTED');
  assert.equal(v7Executed.paidCents, 4900);
  assert.equal(v7Executed.discountCents, 100);

  // Bank statement import and auto matching.
  const v7Receipt = await finance.createCashDocument({ direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: v7CustomerId, bankAccountCode: '1002', unappliedAmount: 500, transactionDate: todayText });
  assert.equal(v7Receipt.amountCents, 50000);
  const v7Statement = await financeDeep.importBankStatement({
    statementNo: `BS-MY-${suffix}`, bankAccountCode: '1002', statementDate: todayText,
    lines: [{ lineNo: 1, amount: 500, direction: 'CREDIT', counterpartyName: 'MySQL 客户' }],
  });
  const v7Matched = await financeDeep.autoMatchBankStatement(v7Statement.id);
  assert.equal(v7Matched.matchedCount, 1);
  assert.equal(v7Matched.remainingUnmatched, 0);
  assert.equal(v7Matched.status, 'RECONCILED');

  // Fixed assets, period adjustment, multi-ledger isolation and statutory reports.
  const v7Period = await import('../src/accounting.js').then((module) => module.currentPeriod());
  const v7PeriodCode = v7Period.period_code;
  const v7Asset = await financeDeep.createFixedAsset({ assetNo: `FA-MY-${suffix}`, name: 'MySQL 设备', category: 'EQUIPMENT', acquisitionDate: todayText, acquisitionCost: 1200, residualValue: 0, usefulLifeMonths: 12 });
  assert.equal(v7Asset.monthlyDepreciationCents, 10000);
  const v7Depreciation = await financeDeep.runDepreciation({ periodCode: v7PeriodCode });
  assert.ok(v7Depreciation.entries.some((entry) => entry.assetId === v7Asset.id && entry.amountCents === 10000));
  const v7Adjustment = await financeDeep.createPeriodAdjustment({
    reason: 'MySQL 期间调整', voucherDate: todayText, ledgerId: 1,
    lines: [{ accountCode: '6602', debit: 50 }, { accountCode: '1602', credit: 50 }],
  }, { username: 'accountant' });
  assert.equal(v7Adjustment.ledgerId, 1);
  const v7Ledger = await platform.createLedger({ code: `LED-MY-${suffix}`, name: 'MySQL 管理账簿', companyId: 1, currencyCode: 'CNY', ledgerType: 'SECONDARY' });
  await financeDeep.createPeriodAdjustment({
    reason: 'MySQL 管理口径调整', voucherDate: todayText, ledgerId: v7Ledger.id,
    lines: [{ accountCode: '6602', debit: 20 }, { accountCode: '1602', credit: 20 }],
  }, { username: 'accountant' });
  const v7LedgerTrial = await financeDeep.getLedgerTrialBalance({ periodCode: v7PeriodCode, ledgerId: v7Ledger.id });
  assert.equal(v7LedgerTrial.balanced, true);
  assert.equal(v7LedgerTrial.accounts.length, 2);
  const v7Statutory = await financeDeep.getStatutoryReports({ periodCode: v7PeriodCode, ledgerId: 1 });
  assert.equal(v7Statutory.balanceSheet.balanced, true);
  assert.equal(v7Statutory.trialBalance.balanced, true);

  // Platform governance: RBAC role/user lifecycle, approvals, audit log and master data versions.
  const v7Role = await platform.createRole({ code: `MY-R-${suffix}`, name: 'MySQL 只读角色', permissions: ['warehouse:read', 'report:read'] });
  assert.deepEqual(v7Role.permissions, ['warehouse:read', 'report:read']);
  const v7User = await platform.createUser({ username: `my-user-${suffix}`, displayName: 'MySQL 用户', roleCode: v7Role.code, apiToken: `my-token-${suffix}` });
  const v7Authenticated = await platform.authenticateToken(`my-token-${suffix}`);
  assert.equal(v7Authenticated.username, v7User.username);
  assert.ok(platform.hasPermission(v7Authenticated.permissions, 'warehouse:read'));
  assert.equal(platform.hasPermission(v7Authenticated.permissions, 'finance:write'), false);
  assert.equal((await platform.deactivateUser(v7User.id)).activeFlag, 0);
  await assert.rejects(platform.authenticateToken(`my-token-${suffix}`), (error) => error.code === 'AUTHENTICATION_FAILED' && error.status === 401);
  const v7Approval = await platform.submitApprovalRequest({ requestType: 'GENERIC', referenceType: 'TEST', referenceId: 1, title: 'MySQL 通用审批', amountCents: 100 }, { username: 'maker-a' });
  assert.equal(v7Approval.status, 'PENDING');
  const v7ApprovalDecided = await platform.decideApprovalRequest(v7Approval.id, { decision: 'APPROVE', checker: 'checker-b', note: '同意' });
  assert.equal(v7ApprovalDecided.status, 'APPROVED');
  await platform.writeAuditLog({ actor: 'mysql-test', method: 'POST', path: '/api/test', action: 'TEST_ACTION', statusCode: 201, detail: { ok: true } });
  const v7AuditLogs = await platform.listAuditLogs({ actor: 'mysql-test' });
  assert.ok(v7AuditLogs.some((entry) => entry.action === 'TEST_ACTION'));
  const v7Master = await platform.recordMasterVersion({ entityType: 'ITEM', entityId: v7WhItemId, validFrom: '2026-01-01', snapshotNote: '初始版本' }, { username: 'accountant' });
  assert.equal(v7Master.versionNo, 1);
  const v7MasterResolved = await platform.resolveMasterVersion({ entityType: 'ITEM', entityId: v7WhItemId, date: '2026-06-01' });
  assert.equal(v7MasterResolved.versionNo, 1);
  assert.equal(v7MasterResolved.snapshot.code, `FG-V7W-${suffix}`);

  // MRP deepening: work calendar, simulation and run comparison.
  const v7CalendarDate = mrp.addDays(todayText, 20);
  const v7CalendarDay = await mrp.setWorkCalendarDay({ date: v7CalendarDate, isWorkday: false, remark: 'MySQL 停电日' });
  assert.equal(v7CalendarDay.isWorkday, false);
  const v7CalendarList = await mrp.listWorkCalendar({ from: v7CalendarDate, to: v7CalendarDate });
  assert.equal(v7CalendarList.length, 1);
  const v7MrpWarehouseId = await operations.createMaster('warehouses', { code: `W-V7M-${suffix}`, name: 'v0.6 MRP 仓' });
  const v7MrpItemId = await operations.createMaster('items', { code: `RM-V7M-${suffix}`, name: 'v0.6 MRP 原料', itemType: 'RAW', unit: '件', standardCost: 5, procurementType: 'PURCHASE', leadTimeDays: 0 });
  await mrp.createPlannedIndependentRequirement({ itemId: v7MrpItemId, warehouseId: v7MrpWarehouseId, quantity: 5, requirementDate: mrp.addDays(todayText, 2) });
  const v7Simulated = await mrp.runMrp({ horizonDays: 8, warehouseId: v7MrpWarehouseId, startDate: todayText, scopeItems: [v7MrpItemId], simulate: true });
  assert.equal(v7Simulated.simulated, true);
  assert.equal(v7Simulated.id, null);
  assert.equal(v7Simulated.proposals.length, 1);
  const v7BaseRun = await mrp.runMrp({ horizonDays: 8, warehouseId: v7MrpWarehouseId, startDate: todayText, scopeItems: [v7MrpItemId], timeFenceDays: 1 });
  assert.equal(v7BaseRun.summary.proposalCount, 1);
  const v7CompareRun = await mrp.runMrp({ horizonDays: 8, warehouseId: v7MrpWarehouseId, startDate: todayText, scopeItems: [v7MrpItemId] });
  const v7Comparison = await mrp.compareMrpRuns(v7BaseRun.id, v7CompareRun.id);
  assert.equal(v7Comparison.summary.baseProposalCount, 1);
  assert.equal(v7Comparison.summary.compareProposalCount, 1);
  assert.equal(v7Comparison.summary.netQuantityDelta, 0);

  // ---- V008 (v0.7.0) flows on MySQL: FX revaluation, parallel ledgers, tax validity/multi-rate, approval matrix, data scope,
  //      packing, subcontracting, schedule, supplier return reversal, MRP multi-source/forecast/finite capacity ----
  await financeDeep.setExchangeRate({ fromCurrency: 'USD', toCurrency: 'CNY', rate: 7.0, effectiveDate: todayText });
  const v8FxItemId = await operations.createMaster('items', { code: `FG-MY8FX-${suffix}`, name: 'MySQL 外币成品', itemType: 'FINISHED', unit: '件', standardCost: 10 });
  const v8FxStockOrder = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, lines: [{ itemId: v8FxItemId, quantity: 5, unitPrice: 10 }] });
  await operations.receivePurchaseOrder(v8FxStockOrder);
  const v8FxCustomerId = await operations.createMaster('customers', { code: `CUS-MY8FX-${suffix}`, name: 'MySQL 外币客户', creditLimit: 0, paymentDays: 30 });
  const v8FxOrder = await operations.createSalesOrder({ customerId: v8FxCustomerId, warehouseId, currencyCode: 'USD', exchangeRate: 7.0, lines: [{ itemId: v8FxItemId, quantity: 5, unitPrice: 10 }] });
  await operations.deliverSalesOrder(v8FxOrder);
  const v8FxInvoice = await operations.invoiceSalesOrder(v8FxOrder);
  assert.equal(v8FxInvoice.currencyCode, 'USD');
  assert.equal(v8FxInvoice.amountCents, 5000);
  assert.equal(v8FxInvoice.foreignAmountCents, 714);
  await financeDeep.setExchangeRate({ fromCurrency: 'USD', toCurrency: 'CNY', rate: 7.5, effectiveDate: todayText });
  const v8FxReval = await financeAdvanced.runFxRevaluation({ periodCode: v7PeriodCode }, { username: 'accountant' });
  const v8UsdReval = v8FxReval.currencies.find((entry) => entry.currencyCode === 'USD');
  assert.ok(v8UsdReval, 'USD 汇兑重估结果缺失');
  assert.equal(v8UsdReval.closingRate, 7.5);
  assert.equal(v8UsdReval.receivableDiffCents, 355);
  assert.ok(v8FxReval.voucherNo);
  await assert.rejects(financeAdvanced.runFxRevaluation({ periodCode: v7PeriodCode }), (error) => error.code === 'FX_REVALUATION_EXISTS' && error.status === 409);
  assert.ok((await financeAdvanced.listFxRevaluations({ periodCode: v7PeriodCode })).some((entry) => entry.currency_code === 'USD'));

  // Parallel ledger rules mirror the purchase-invoice voucher into the secondary ledger created above.
  for (const accountCode of ['2202', '2221', '2203']) {
    await financeAdvanced.createLedgerRule({ sourceLedgerId: 1, targetLedgerId: v7Ledger.id, eventType: '*', sourceAccountCode: accountCode, targetAccountCode: accountCode });
  }
  const v8MirrorOrder = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, lines: [{ itemId: v7RawId, quantity: 4, unitPrice: 10 }] });
  await operations.receivePurchaseOrder(v8MirrorOrder);
  const v8MirrorInvoice = await purchasing.createPurchaseInvoice({ purchaseOrderId: v8MirrorOrder, taxRate: 13 });
  const v8MirrorSource = (await db.query('SELECT id FROM vouchers WHERE voucher_no=?', [v8MirrorInvoice.voucherNo])).rows[0];
  const v8MirrorVouchers = await db.query('SELECT id, ledger_id, source_voucher_id FROM vouchers WHERE source_voucher_id=?', [v8MirrorSource.id]);
  assert.equal(v8MirrorVouchers.rows.length, 1);
  assert.equal(Number(v8MirrorVouchers.rows[0].ledger_id), Number(v7Ledger.id));
  const v8MirrorLine = (await db.query(`SELECT account_code, SUM(debit_cents) AS debit, SUM(credit_cents) AS credit FROM voucher_lines
    WHERE voucher_id=? GROUP BY account_code ORDER BY account_code`, [v8MirrorVouchers.rows[0].id])).rows;
  assert.deepEqual(v8MirrorLine.map((line) => [line.account_code, Number(line.debit), Number(line.credit)]), [
    ['2202', 4000, 0], ['2203', 0, 4520], ['2221', 520, 0],
  ]);
  const v8MirrorTrial = await financeDeep.getLedgerTrialBalance({ periodCode: v7PeriodCode, ledgerId: v7Ledger.id });
  assert.equal(v8MirrorTrial.balanced, true);
  assert.equal(v8MirrorTrial.accounts.find((account) => account.accountCode === '2203').creditCents, 4520);
  await db.query('UPDATE ledger_rules SET active_flag=0');

  // Tax code effective dates and multi-rate invoice lines.
  await financeDeep.createTaxCode({ code: `VAT8F-${suffix}`, name: '未来税码', ratePercent: 13, taxType: 'OUTPUT', effectiveFrom: mrp.addDays(todayText, 3) });
  await assert.rejects(financeDeep.calculateTax({ taxCodeCode: `VAT8F-${suffix}`, amount: 100 }), (error) => error.code === 'TAX_CODE_NOT_EFFECTIVE' && error.status === 409);
  const v8TaxItemA = await operations.createMaster('items', { code: `FG-MY8TA-${suffix}`, name: 'MySQL 多税率 A', itemType: 'FINISHED', unit: '件', standardCost: 20 });
  const v8TaxItemB = await operations.createMaster('items', { code: `FG-MY8TB-${suffix}`, name: 'MySQL 多税率 B', itemType: 'FINISHED', unit: '件', standardCost: 20 });
  const v8MultiStock = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, lines: [{ itemId: v8TaxItemA, quantity: 5, unitPrice: 20 }, { itemId: v8TaxItemB, quantity: 5, unitPrice: 20 }] });
  await operations.receivePurchaseOrder(v8MultiStock);
  const v8MultiCustomer = await operations.createMaster('customers', { code: `CUS-MY8T-${suffix}`, name: 'MySQL 多税率客户', creditLimit: 0, paymentDays: 30 });
  const v8MultiOrder = await operations.createSalesOrder({ customerId: v8MultiCustomer, warehouseId, lines: [{ itemId: v8TaxItemA, quantity: 5, unitPrice: 100 }, { itemId: v8TaxItemB, quantity: 5, unitPrice: 100 }] });
  const v8MultiLines = (await db.query('SELECT id, item_id FROM sales_order_lines WHERE order_id=? ORDER BY id', [v8MultiOrder])).rows;
  await operations.deliverSalesOrder(v8MultiOrder);
  const v8MultiInvoice = await operations.invoiceSalesOrder(v8MultiOrder, v8MultiLines.map((line) => ({
    lineId: Number(line.id), quantity: 5, taxCode: Number(line.item_id) === Number(v8TaxItemA) ? 'VAT13' : 'VAT9',
  })));
  assert.equal(v8MultiInvoice.subtotalCents, 100000);
  assert.equal(v8MultiInvoice.taxCents, 11000);
  assert.equal(v8MultiInvoice.amountCents, 111000);
  const v8MultiInvoiceRow = (await db.query('SELECT id FROM sales_invoices WHERE invoice_no=?', [v8MultiInvoice.invoiceNo])).rows[0];
  const v8MultiStoredLines = (await db.query('SELECT tax_rate, tax_amount_cents FROM sales_invoice_lines WHERE invoice_id=? ORDER BY id', [v8MultiInvoiceRow.id])).rows;
  assert.deepEqual(v8MultiStoredLines.map((line) => [Number(line.tax_rate), Number(line.tax_amount_cents)]), [[13, 6500], [9, 4500]]);

  // Approval policies, multi-step role checks and company data scope.
  await platform.createApprovalPolicy({ requestType: 'V8_PAYMENT', minAmountCents: 0, stepNo: 1, requiredRoleCode: 'ACCOUNTANT' });
  await platform.createApprovalPolicy({ requestType: 'V8_PAYMENT', minAmountCents: 500000, stepNo: 2, requiredRoleCode: 'ADMIN' });
  const v8Approval = await platform.submitApprovalRequest({ requestType: 'V8_PAYMENT', referenceType: 'DOCUMENT', referenceId: 1, title: 'MySQL 多级审批', amountCents: 600000, maker: 'maker-v8' });
  assert.equal(v8Approval.totalSteps, 2);
  assert.deepEqual(v8Approval.steps.map((step) => step.status), ['PENDING', 'WAITING']);
  await assert.rejects(platform.decideApprovalRequest(v8Approval.id, { checker: 'aud-v8', decision: 'APPROVE' }, { username: 'aud-v8', roleCode: 'AUDITOR' }), (error) => error.code === 'APPROVAL_ROLE_MISMATCH' && error.status === 403);
  const v8Step1 = await platform.decideApprovalRequest(v8Approval.id, { checker: 'acc-v8', decision: 'APPROVE' }, { username: 'acc-v8', roleCode: 'ACCOUNTANT' });
  assert.equal(v8Step1.status, 'PENDING');
  assert.equal(v8Step1.nextStep, 2);
  const v8Step2 = await platform.decideApprovalRequest(v8Approval.id, { checker: 'adm-v8', decision: 'APPROVE' }, { username: 'adm-v8', roleCode: 'ADMIN' });
  assert.equal(v8Step2.status, 'APPROVED');
  const v8ApprovalDetail = await platform.getApprovalRequest(v8Approval.id);
  assert.deepEqual(v8ApprovalDetail.steps.map((step) => step.status), ['APPROVED', 'APPROVED']);
  const v8Company = await platform.createCompany({ code: `C-MY8-${suffix}`, name: 'MySQL 子公司' });
  const v8ScopedUser = await platform.createUser({ username: `my-scope-${suffix}`, roleCode: 'PLANNER', apiToken: `my-scope-token-${suffix}`, companyId: v8Company.id, dataScope: 'COMPANY' });
  assert.equal(v8ScopedUser.dataScope, 'COMPANY');
  const v8ScopedAuth = await platform.authenticateToken(`my-scope-token-${suffix}`);
  assert.equal(v8ScopedAuth.dataScope, 'COMPANY');
  assert.equal(Number(v8ScopedAuth.companyId), Number(v8Company.id));
  const v8ScopedOrder = await operations.createSalesOrder({ customerId: v8MultiCustomer, warehouseId, companyId: v8Company.id, lines: [{ itemId: v8TaxItemA, quantity: 1, unitPrice: 100 }] });
  assert.equal(Number((await db.query('SELECT company_id FROM sales_orders WHERE id=?', [v8ScopedOrder])).rows[0].company_id), Number(v8Company.id));

  // Auto warehouse tasks and packing/shipping workbench.
  const v8PackItemId = await operations.createMaster('items', { code: `FG-MY8P-${suffix}`, name: 'MySQL 包装成品', itemType: 'FINISHED', unit: '件', standardCost: 5 });
  const v8PackOrderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, lines: [{ itemId: v8PackItemId, quantity: 10, unitPrice: 5 }] });
  await operations.receivePurchaseOrder(v8PackOrderId);
  const v8ReceiptLineId = Number((await db.query('SELECT prl.id FROM purchase_receipt_lines prl JOIN purchase_receipts pr ON pr.id=prl.receipt_id WHERE pr.purchase_order_id=? ORDER BY prl.id DESC LIMIT 1', [v8PackOrderId])).rows[0].id);
  assert.equal(Number((await db.query("SELECT COUNT(*) AS count FROM warehouse_tasks WHERE task_type='PUTAWAY' AND source_type='PURCHASE_RECEIPT_LINE' AND source_id=?", [v8ReceiptLineId])).rows[0].count), 1);
  const v8PackSalesOrder = await operations.createSalesOrder({ customerId: v8MultiCustomer, warehouseId, lines: [{ itemId: v8PackItemId, quantity: 4, unitPrice: 20 }] });
  const v8PackLineId = Number((await db.query('SELECT id FROM sales_order_lines WHERE order_id=? ORDER BY id', [v8PackSalesOrder])).rows[0].id);
  assert.equal(Number((await db.query("SELECT COUNT(*) AS count FROM warehouse_tasks WHERE task_type='PICK' AND source_type='SALES_ORDER_LINE' AND source_id=?", [v8PackLineId])).rows[0].count), 1);
  const v8Package = await packing.packSalesOrder(v8PackSalesOrder, [{ lineId: v8PackLineId, quantity: 4 }]);
  assert.equal(v8Package.status, 'PACKED');
  const v8Shipment = await packing.shipPackage(v8Package.packageId);
  assert.equal(v8Shipment.status, 'SHIPPED');
  assert.equal(v8Shipment.deliveredQuantity, 4);
  assert.equal(v8Shipment.orderStatus, 'COMPLETED');
  assert.equal(Number((await db.query('SELECT quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=?', [v8PackItemId, warehouseId])).rows[0].quantity), 6);

  // Subcontracting issue/receipt and shop-floor scheduling.
  const v8SubRawId = await operations.createMaster('items', { code: `RM-MY8S-${suffix}`, name: 'MySQL 外协原料', itemType: 'RAW', unit: '件', standardCost: 10 });
  const v8SubRawOrder = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, lines: [{ itemId: v8SubRawId, quantity: 50, unitPrice: 10 }] });
  await operations.receivePurchaseOrder(v8SubRawOrder);
  const v8SubFinishedId = await operations.createMaster('items', { code: `FG-MY8S-${suffix}`, name: 'MySQL 外协成品', itemType: 'FINISHED', unit: '件', standardCost: 60 });
  await operations.createMaster('boms', { code: `BOM-MY8S-${suffix}`, outputItemId: v8SubFinishedId, lines: [{ itemId: v8SubRawId, quantityPerUnit: 2 }] });
  const v8SubOrder = await productionAdvanced.createSubcontractOrder({ supplierId: 1, itemId: v8SubFinishedId, warehouseId, quantity: 5, feeUnitPrice: 20 });
  await assert.rejects(productionAdvanced.receiveSubcontractOrder(v8SubOrder.id, { quantity: 1 }), (error) => error.code === 'SUBCONTRACT_MATERIAL_NOT_ISSUED');
  const v8SubIssue = await productionAdvanced.issueSubcontractMaterials(v8SubOrder.id);
  assert.equal(v8SubIssue.issuedCents, 10000);
  const v8SubReceipt = await productionAdvanced.receiveSubcontractOrder(v8SubOrder.id, { quantity: 5 });
  assert.equal(v8SubReceipt.materialCostCents, 10000);
  assert.equal(v8SubReceipt.feeCents, 10000);
  assert.equal(v8SubReceipt.unitCostCents, 4000);
  assert.equal(v8SubReceipt.status, 'CLOSED');
  const v8SubVoucher = (await db.query('SELECT SUM(debit_cents) AS debit, SUM(credit_cents) AS credit FROM voucher_lines WHERE voucher_id=(SELECT id FROM vouchers WHERE voucher_no=?)', [v8SubReceipt.voucherNo])).rows[0];
  assert.equal(Number(v8SubVoucher.debit), 20000);
  assert.equal(Number(v8SubVoucher.credit), 20000);
  assert.equal(Number((await db.query("SELECT COUNT(*) AS count FROM subledger_items WHERE party_type='SUPPLIER' AND document_type_code='SC' AND document_id=?", [v8SubReceipt.receiptId])).rows[0].count), 1);
  const v8ProdOrderId = await operations.createProductionOrder({ outputItemId: v7FinishedId, warehouseId: v7WarehouseId, quantity: 10 });
  const v8Schedule = await productionAdvanced.scheduleProductionOperations({ startDate: todayText, horizonDays: 10 });
  const v8Scheduled = v8Schedule.orders.find((entry) => Number(entry.orderId) === Number(v8ProdOrderId));
  assert.ok(v8Scheduled, '排程结果应包含新建生产订单');
  assert.equal(v8Scheduled.operations.length, 2);
  assert.ok(v8Scheduled.operations.every((entry) => entry.minutes === 300 && entry.scheduledStartDate && entry.scheduledEndDate));
  const v8ScheduledRows = (await db.query('SELECT scheduled_start_date, scheduled_end_date, scheduled_minutes FROM production_operations WHERE production_order_id=? ORDER BY sequence_no', [v8ProdOrderId])).rows;
  assert.equal(v8ScheduledRows.length, 2);
  assert.ok(v8ScheduledRows.every((row) => row.scheduled_start_date && row.scheduled_end_date && Number(row.scheduled_minutes) === 300));

  // Supplier return replacement order and purchase invoice red-letter reversal.
  const v8ReturnItemId = await operations.createMaster('items', { code: `FG-MY8R-${suffix}`, name: 'MySQL 退货成品', itemType: 'FINISHED', unit: '件', standardCost: 12, procurementType: 'PURCHASE', leadTimeDays: 0 });
  const v8ReturnPoId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, lines: [{ itemId: v8ReturnItemId, quantity: 10, unitPrice: 12 }] });
  await operations.receivePurchaseOrder(v8ReturnPoId);
  const v8ReturnInvoice = await purchasing.createPurchaseInvoice({ purchaseOrderId: v8ReturnPoId, taxRate: 13 });
  assert.equal(v8ReturnInvoice.amountCents, 13560);
  const v8Return = await purchasing.createSupplierReturn({ supplierId: 1, warehouseId, reason: 'MySQL 退供应商换货', purchaseInvoiceId: v8ReturnInvoice.invoiceId, replacement: true, stockStatus: 'UNRESTRICTED', lines: [{ itemId: v8ReturnItemId, quantity: 4 }] });
  assert.equal(v8Return.totalCostCents, 4800);
  assert.ok(v8Return.replacementOrderNo?.startsWith('PO-'));
  const v8Reversal = await purchasing.reverseSupplierReturnInvoice(v8Return.id);
  assert.equal(v8Reversal.subtotalCents, 4800);
  assert.equal(v8Reversal.taxCents, 624);
  assert.equal(v8Reversal.amountCents, 5424);
  assert.equal(v8Reversal.subledgerOpenCents, 8136);
  const v8ReversalVoucher = (await db.query('SELECT SUM(debit_cents) AS debit, SUM(credit_cents) AS credit FROM voucher_lines WHERE voucher_id=(SELECT id FROM vouchers WHERE voucher_no=?)', [v8Reversal.voucherNo])).rows[0];
  assert.equal(Number(v8ReversalVoucher.debit), 5424);
  assert.equal(Number(v8ReversalVoucher.credit), 5424);
  await assert.rejects(purchasing.reverseSupplierReturnInvoice(v8Return.id), (error) => error.code === 'SUPPLIER_RETURN_ALREADY_REVERSED' && error.status === 409);
  const v8TaxReturn = await financeAdvanced.getTaxReturn({ periodCode: v7PeriodCode });
  assert.ok(v8TaxReturn.output.byRate.some((entry) => entry.taxCode === 'VAT13' && entry.taxCents >= 6500));
  assert.ok(v8TaxReturn.output.byRate.some((entry) => entry.taxCode === 'VAT9' && entry.taxCents >= 4500));
  assert.ok(v8TaxReturn.reversedInputTaxCents >= 624);
  assert.equal(v8TaxReturn.netTaxPayableCents, v8TaxReturn.output.totalTaxCents - v8TaxReturn.input.totalTaxCents + v8TaxReturn.reversedInputTaxCents);

  // MRP: multi-source priority/transport lead time, forecast strategy and versions, item time fence and finite capacity.
  const v8MrpSource1 = await operations.createMaster('warehouses', { code: `W-MY8S1-${suffix}`, name: 'MySQL 来源仓 1' });
  const v8MrpSource2 = await operations.createMaster('warehouses', { code: `W-MY8S2-${suffix}`, name: 'MySQL 来源仓 2' });
  const v8MrpTarget = await operations.createMaster('warehouses', { code: `W-MY8T-${suffix}`, name: 'MySQL 需求仓' });
  const v8SourceItem = await operations.createMaster('items', { code: `RM-MY8SRC-${suffix}`, name: 'MySQL 多来源物料', itemType: 'RAW', unit: '件', standardCost: 5, procurementType: 'PURCHASE', leadTimeDays: 1 });
  await mrp.createItemSource({ itemId: v8SourceItem, warehouseId: v8MrpTarget, sourceWarehouseId: v8MrpSource2, priority: 2, transportLeadTimeDays: 1 });
  await mrp.createItemSource({ itemId: v8SourceItem, warehouseId: v8MrpTarget, sourceWarehouseId: v8MrpSource1, priority: 1, transportLeadTimeDays: 3 });
  await mrp.createPlannedIndependentRequirement({ itemId: v8SourceItem, warehouseId: v8MrpTarget, quantity: 8, requirementDate: mrp.addDays(todayText, 6) });
  const v8SourceRun = await mrp.runMrp({ horizonDays: 10, startDate: todayText, scopeItems: [v8SourceItem] });
  const v8SourceDetail = await mrp.getMrpRun(v8SourceRun.id);
  const v8Transfer = v8SourceDetail.proposals.find((proposal) => proposal.proposal_type === 'STOCK_TRANSFER');
  assert.ok(v8Transfer);
  assert.equal(Number(v8Transfer.source_warehouse_id), v8MrpSource1);
  assert.equal(String(v8Transfer.release_date).slice(0, 10), mrp.addDays(todayText, 3));
  assert.equal(String(v8Transfer.receipt_date).slice(0, 10), mrp.addDays(todayText, 6));

  const v8ForecastItem = await operations.createMaster('items', { code: `FG-MY8F-${suffix}`, name: 'MySQL 预测成品', itemType: 'FINISHED', unit: '件', standardCost: 10, procurementType: 'PURCHASE', leadTimeDays: 0 });
  const v8ForecastA = await mrp.createDemandForecast({ itemId: v8ForecastItem, warehouseId: v8MrpTarget, forecastDate: mrp.addDays(todayText, 1), quantity: 10 });
  const v8ForecastB = await mrp.createDemandForecast({ itemId: v8ForecastItem, warehouseId: v8MrpTarget, forecastDate: mrp.addDays(todayText, 6), quantity: 10 });
  await operations.createSalesOrder({ customerId: v8MultiCustomer, warehouseId: v8MrpTarget, lines: [{ itemId: v8ForecastItem, quantity: 5, unitPrice: 20, confirmedDate: mrp.addDays(todayText, 3) }] });
  const v8Forward = await mrp.runMrp({ horizonDays: 12, startDate: todayText, scopeItems: [v8ForecastItem], forecastConsumptionDays: 7, forecastConsumptionStrategy: 'FORWARD' });
  const v8ForwardConsumed = (await mrp.getMrpRun(v8Forward.id)).elements.find((element) => element.element_type === 'FORECAST_CONSUMPTION');
  assert.equal(Number(v8ForwardConsumed.source_id), v8ForecastB.id);
  const v8Nearest = await mrp.runMrp({ horizonDays: 12, startDate: todayText, scopeItems: [v8ForecastItem], forecastConsumptionDays: 7, forecastConsumptionStrategy: 'NEAREST' });
  const v8NearestConsumed = (await mrp.getMrpRun(v8Nearest.id)).elements.find((element) => element.element_type === 'FORECAST_CONSUMPTION');
  assert.equal(Number(v8NearestConsumed.source_id), v8ForecastA.id);

  const v8VersionItem = await operations.createMaster('items', { code: `FG-MY8V-${suffix}`, name: 'MySQL 预测版本成品', itemType: 'FINISHED', unit: '件', standardCost: 10, procurementType: 'PURCHASE', leadTimeDays: 0 });
  await mrp.createDemandForecast({ itemId: v8VersionItem, warehouseId: v8MrpTarget, forecastDate: mrp.addDays(todayText, 5), quantity: 7, forecastVersion: 'ROLLING' });
  await mrp.createDemandForecast({ itemId: v8VersionItem, warehouseId: v8MrpTarget, forecastDate: mrp.addDays(todayText, 5), quantity: 20 });
  const v8VersionedRun = await mrp.runMrp({ horizonDays: 10, startDate: todayText, scopeItems: [v8VersionItem], forecastVersion: 'ROLLING' });
  assert.equal(v8VersionedRun.summary.forecastDemandCount, 1);
  assert.equal(Number((await mrp.getMrpRun(v8VersionedRun.id)).proposals[0].quantity), 7);
  assert.equal((await mrp.listDemandForecasts({ status: 'OPEN', forecastVersion: 'ROLLING' })).filter((entry) => Number(entry.item_id) === Number(v8VersionItem)).length, 1);

  const v8FenceItem = await operations.createMaster('items', { code: `RM-MY8TF-${suffix}`, name: 'MySQL 时界物料', itemType: 'RAW', unit: '件', standardCost: 5, procurementType: 'PURCHASE', leadTimeDays: 0 });
  await db.query('UPDATE items SET time_fence_days=2 WHERE id=?', [v8FenceItem]);
  await mrp.createPlannedIndependentRequirement({ itemId: v8FenceItem, warehouseId: v8MrpTarget, quantity: 3, requirementDate: mrp.addDays(todayText, 1) });
  const v8FenceRun = await mrp.runMrp({ horizonDays: 10, startDate: todayText, scopeItems: [v8FenceItem] });
  assert.equal(v8FenceRun.summary.timeFenceSkippedCount, 1);
  assert.equal(v8FenceRun.summary.exceptions.INSIDE_TIME_FENCE, 1);

  const v8CapacityItem = await operations.createMaster('items', { code: `FG-MY8CAP-${suffix}`, name: 'MySQL 有限产能成品', itemType: 'FINISHED', unit: '件', standardCost: 60, procurementType: 'MAKE', leadTimeDays: 0 });
  await operations.createMaster('boms', { code: `BOM-MY8CAP-${suffix}`, outputItemId: v8CapacityItem, lines: [{ itemId: v8SubRawId, quantityPerUnit: 1 }] });
  await db.query(
    `INSERT INTO product_routings (output_item_id, operation_code, operation_name, work_center_id, sequence_no, standard_minutes_per_unit, inspection_required, active_flag, created_at, updated_at)
     VALUES (?, 'CAP10', '产能测试工序', ?, 10, 30, 0, 1, ?, ?)`,
    [v8CapacityItem, v7WorkCenterId, '2026-01-01 00:00:00', '2026-01-01 00:00:00'],
  );
  await mrp.createPlannedIndependentRequirement({ itemId: v8CapacityItem, warehouseId: v8MrpTarget, quantity: 20, requirementDate: mrp.addDays(todayText, 2) });
  const v8CapacityRun = await mrp.runMrp({ horizonDays: 10, warehouseId: v8MrpTarget, startDate: todayText, scopeItems: [v8CapacityItem], finiteCapacity: true });
  assert.ok(v8CapacityRun.summary.capacityDelayedCount >= 1, '有限产能排程应至少顺延一张生产计划');
  const v8Delayed = (await mrp.getMrpRun(v8CapacityRun.id)).proposals.find((proposal) => proposal.proposal_type === 'PLANNED_ORDER' && Number(proposal.item_id) === Number(v8CapacityItem));
  assert.ok(v8Delayed);
  assert.equal(v8Delayed.exception_code, 'CAPACITY_DELAYED');
  assert.ok(String(v8Delayed.receipt_date).slice(0, 10) > String(v8Delayed.release_date).slice(0, 10));

  // Statutory cash-flow and equity statements.
  const v8CashFlow = await financeAdvanced.getCashFlowStatement({ periodCode: v7PeriodCode });
  assert.equal(v8CashFlow.reconciles, true);
  assert.equal(v8CashFlow.operating.totalCents + v8CashFlow.investing.totalCents + v8CashFlow.financing.totalCents, v8CashFlow.netChangeCents);
  const v8Equity = await financeAdvanced.getEquityStatement({ periodCode: v7PeriodCode });
  assert.ok(v8Equity.accounts.length >= 1);
  assert.ok(v8Equity.accounts.every((account) => account.closingCents === account.openingCents + account.changeCents));
  assert.equal(v8Equity.totals.closingWithNetIncomeCents, v8Equity.totals.closingCents + v8Equity.totals.netIncomeCents);


  // ---- V009 (v0.8.0) flows on MySQL: shipments, schedule lock, subcontract returns/settlement, line-level purchase tax,
  //      partial red-letter reversal, fixed asset revaluation/impairment, tax accrual, translation reserve, consolidation,
  //      parallel approval/delegation/escalation, ORG scope/field masking, MRP item group/auto-firm/what-if ----

  // Shipment tracking: shipping a package creates a shipment record that can be marked delivered once.
  const v9ShipItem = await operations.createMaster('items', { code: `FG-MY9S-${suffix}`, name: 'MySQL 发运成品', itemType: 'FINISHED', unit: '件', standardCost: 5 });
  const v9ShipPo = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, lines: [{ itemId: v9ShipItem, quantity: 10, unitPrice: 5 }] });
  await operations.receivePurchaseOrder(v9ShipPo);
  const v9ShipCustomer = await operations.createMaster('customers', { code: `CUS-MY9S-${suffix}`, name: 'MySQL 发运客户', creditLimit: 0, paymentDays: 30 });
  const v9ShipOrder = await operations.createSalesOrder({ customerId: v9ShipCustomer, warehouseId, lines: [{ itemId: v9ShipItem, quantity: 6, unitPrice: 20 }] });
  const v9ShipLine = Number((await db.query('SELECT id FROM sales_order_lines WHERE order_id=? ORDER BY id', [v9ShipOrder])).rows[0].id);
  const v9Package = await packing.packSalesOrder(v9ShipOrder, [{ lineId: v9ShipLine, quantity: 6 }]);
  const v9Shipped = await packing.shipPackage(v9Package.packageId, { carrier: 'SF', trackingNo: 'SF-MY9' });
  assert.match(v9Shipped.shipmentNo, /^SHP-/);
  assert.equal(v9Shipped.shipmentStatus, 'SHIPPED');
  assert.equal(v9Shipped.carrier, 'SF');
  const v9Delivered = await packing.markShipmentDelivered(v9Shipped.shipmentId);
  assert.equal(v9Delivered.status, 'DELIVERED');
  await assert.rejects(packing.markShipmentDelivered(v9Shipped.shipmentId), (error) => error.code === 'SHIPMENT_NOT_IN_TRANSIT' && error.status === 409);
  assert.equal((await packing.listShipments({ packageId: v9Package.packageId })).length, 1);

  // Scheduling: setup minutes, parallel machines and locked operations.
  const v9RawId = await operations.createMaster('items', { code: `RM-MY9P-${suffix}`, name: 'MySQL 排程原料', itemType: 'RAW', unit: '件', standardCost: 5 });
  const v9FinishedId = await operations.createMaster('items', { code: `FG-MY9P-${suffix}`, name: 'MySQL 排程成品', itemType: 'FINISHED', unit: '件', standardCost: 50, procurementType: 'MAKE' });
  await operations.createMaster('boms', { code: `BOM-MY9P-${suffix}`, outputItemId: v9FinishedId, lines: [{ itemId: v9RawId, quantityPerUnit: 1 }] });
  const v9WorkCenter = await finance.createWorkCenter({ code: `WC-MY9-${suffix}`, name: 'MySQL 排程中心', costCenterId: v7CostCenterId, laborRate: 24, overheadRate: 12 });
  const v9RoutingAt = '2026-01-01 00:00:00';
  await db.query(
    `INSERT INTO product_routings (output_item_id, operation_code, operation_name, work_center_id, sequence_no, standard_minutes_per_unit, setup_minutes, parallel_machines, inspection_required, active_flag, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?)`,
    [v9FinishedId, 'OP10', '准备工序', v9WorkCenter, 10, 20, 60, 1, v9RoutingAt, v9RoutingAt],
  );
  await db.query(
    `INSERT INTO product_routings (output_item_id, operation_code, operation_name, work_center_id, sequence_no, standard_minutes_per_unit, setup_minutes, parallel_machines, inspection_required, active_flag, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?)`,
    [v9FinishedId, 'OP20', '并行工序', v9WorkCenter, 20, 30, 0, 2, v9RoutingAt, v9RoutingAt],
  );
  const v9ProdOrder = await operations.createProductionOrder({ outputItemId: v9FinishedId, warehouseId, quantity: 10, orderDate: todayText, dueDate: mrp.addDays(todayText, 5) });
  const v9Schedule = await productionAdvanced.scheduleProductionOperations({ startDate: todayText, horizonDays: 10 });
  const v9Scheduled = v9Schedule.orders.find((entry) => Number(entry.orderId) === Number(v9ProdOrder));
  assert.ok(v9Scheduled, '排程结果应包含 v0.8 生产订单');
  assert.equal(v9Scheduled.operations[0].minutes, 260, '10 件 × 20 分钟 + 60 分钟换型');
  assert.equal(v9Scheduled.operations[0].setupMinutes, 60);
  assert.equal(v9Scheduled.operations[1].parallelMachines, 2);
  assert.equal(v9Scheduled.operations[1].scheduledStartDate, todayText);
  assert.equal(v9Scheduled.operations[1].scheduledEndDate, todayText);
  const v9Op10 = (await db.query('SELECT id FROM production_operations WHERE production_order_id=? ORDER BY sequence_no', [v9ProdOrder])).rows[0];
  const v9Locked = await productionAdvanced.lockProductionOperation(v9Op10.id, true);
  assert.equal(v9Locked.locked, true);
  await db.query('UPDATE production_operations SET scheduled_start_date=?, scheduled_end_date=? WHERE id=?', [mrp.addDays(todayText, 2), mrp.addDays(todayText, 2), v9Op10.id]);
  const v9Rescheduled = await productionAdvanced.scheduleProductionOperations({ startDate: todayText, horizonDays: 10 });
  assert.ok(v9Rescheduled.lockedOperationCount >= 1);
  const v9LockedOp = v9Rescheduled.orders.find((entry) => Number(entry.orderId) === Number(v9ProdOrder)).operations.find((entry) => entry.operationCode === 'OP10');
  assert.equal(v9LockedOp.locked, true);
  assert.equal(v9LockedOp.scheduledStartDate, mrp.addDays(todayText, 2));
  assert.equal((await productionAdvanced.lockProductionOperation(v9Op10.id, false)).locked, false);

  // Subcontracting: receipt without inspection, component return, short close and variance settlement.
  const v9SubOrder = await productionAdvanced.createSubcontractOrder({ supplierId: 1, itemId: v8SubFinishedId, warehouseId, quantity: 4, feeUnitPrice: 20 });
  const v9SubIssue = await productionAdvanced.issueSubcontractMaterials(v9SubOrder.id);
  assert.equal(v9SubIssue.issuedCents, 8000);
  const v9SubReceipt = await productionAdvanced.receiveSubcontractOrder(v9SubOrder.id, { quantity: 2 });
  assert.equal(v9SubReceipt.materialCostCents, 4000);
  assert.equal(v9SubReceipt.feeCents, 4000);
  const v9SubReturn = await productionAdvanced.returnSubcontractComponents(v9SubOrder.id, { lines: [{ itemId: v8SubRawId, quantity: 1 }], remark: 'MySQL 余料退回' });
  assert.match(v9SubReturn.returnNo, /^SRT-/);
  assert.equal(v9SubReturn.totalCents, 1000);
  const v9SubComponent = (await db.query('SELECT issued_cost_cents, returned_quantity FROM subcontract_order_components WHERE order_id=?', [v9SubOrder.id])).rows[0];
  assert.equal(Number(v9SubComponent.returned_quantity), 1);
  assert.equal(Number(v9SubComponent.issued_cost_cents), 7000);
  const v9SubClosed = await productionAdvanced.closeSubcontractOrder(v9SubOrder.id);
  assert.equal(v9SubClosed.status, 'CLOSED');
  assert.equal(v9SubClosed.shortClosed, true);
  const v9SubSettled = await productionAdvanced.settleSubcontractOrder(v9SubOrder.id);
  assert.equal(v9SubSettled.settled, true);
  assert.equal(v9SubSettled.totalIssuedCents, 7000);
  assert.equal(v9SubSettled.capitalizedCents, 4000);
  assert.equal(v9SubSettled.varianceCents, 3000);
  const v9SettlementLines = (await db.query(`SELECT vl.account_code, vl.debit_cents, vl.credit_cents FROM vouchers v JOIN voucher_lines vl ON vl.voucher_id=v.id WHERE v.voucher_no=? ORDER BY vl.line_no`, [v9SubSettled.voucherNo])).rows;
  assert.deepEqual(v9SettlementLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['5101', 3000, 0],
    ['1408', 0, 3000],
  ]);
  await assert.rejects(productionAdvanced.settleSubcontractOrder(v9SubOrder.id), (error) => error.code === 'ORDER_ALREADY_SETTLED' && error.status === 409);

  // Purchase invoice line-level multi-rate input VAT, replacement tracking and partial red-letter reversal.
  const v9TaxItemA = await operations.createMaster('items', { code: `RM-MY9TA-${suffix}`, name: 'MySQL 行税 A', itemType: 'RAW', unit: '件', standardCost: 100 });
  const v9TaxItemB = await operations.createMaster('items', { code: `RM-MY9TB-${suffix}`, name: 'MySQL 行税 B', itemType: 'RAW', unit: '件', standardCost: 50 });
  const v9TaxPo = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, lines: [{ itemId: v9TaxItemA, quantity: 10, unitPrice: 100 }, { itemId: v9TaxItemB, quantity: 10, unitPrice: 50 }] });
  await operations.receivePurchaseOrder(v9TaxPo);
  const v9PoLines = (await db.query('SELECT id, item_id FROM purchase_order_lines WHERE order_id=? ORDER BY id', [v9TaxPo])).rows;
  const v9PoLineA = v9PoLines.find((line) => Number(line.item_id) === Number(v9TaxItemA));
  const v9PoLineB = v9PoLines.find((line) => Number(line.item_id) === Number(v9TaxItemB));
  await assert.rejects(purchasing.createPurchaseInvoice({ purchaseOrderId: v9TaxPo, invoiceDate: todayText, lines: [{ lineId: Number(v9PoLineA.id), quantity: 10, taxCode: 'VAT13' }] }), (error) => error.code === 'TAX_TYPE_MISMATCH' && error.status === 400);
  const v9TaxInvoice = await purchasing.createPurchaseInvoice({
    purchaseOrderId: v9TaxPo, invoiceDate: todayText,
    lines: [{ lineId: Number(v9PoLineA.id), quantity: 10, taxCode: 'INPUT13' }, { lineId: Number(v9PoLineB.id), quantity: 10, taxCode: 'INPUT9' }],
  });
  assert.equal(v9TaxInvoice.subtotalCents, 150000);
  assert.equal(v9TaxInvoice.taxAmountCents, 17500);
  assert.equal(v9TaxInvoice.amountCents, 167500);
  const v9InvoiceLines = (await db.query('SELECT tax_rate, tax_amount_cents, subtotal_cents FROM purchase_invoice_lines WHERE invoice_id=? ORDER BY id', [v9TaxInvoice.invoiceId])).rows;
  assert.deepEqual(v9InvoiceLines.map((line) => [Number(line.tax_rate), Number(line.tax_amount_cents), Number(line.subtotal_cents)]), [[13, 13000, 100000], [9, 4500, 50000]]);
  const v9InvoiceVoucher = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=(SELECT voucher_id FROM purchase_invoices WHERE id=?) ORDER BY line_no', [v9TaxInvoice.invoiceId])).rows;
  assert.equal(Number(v9InvoiceVoucher.find((line) => line.account_code === '2221').debit_cents), 17500);

  const v9Return = await purchasing.createSupplierReturn({
    supplierId: 1, warehouseId, returnDate: todayText, reason: 'MySQL 换货退回', stockStatus: 'UNRESTRICTED',
    purchaseInvoiceId: v9TaxInvoice.invoiceId, replacement: true, lines: [{ itemId: v9TaxItemA, quantity: 4 }],
  });
  assert.equal(v9Return.totalCostCents, 40000);
  const v9ReturnRow = (await db.query('SELECT replacement_status, replacement_received_quantity FROM supplier_returns WHERE id=?', [v9Return.id])).rows[0];
  assert.equal(v9ReturnRow.replacement_status, 'PENDING');
  const v9ReplacementReceipt = await operations.receivePurchaseOrder(v9Return.replacementOrderId);
  assert.equal(v9ReplacementReceipt.replacementStatus, 'RECEIVED');
  const v9ReturnAfter = (await db.query('SELECT replacement_status, replacement_received_quantity FROM supplier_returns WHERE id=?', [v9Return.id])).rows[0];
  assert.equal(v9ReturnAfter.replacement_status, 'RECEIVED');
  assert.equal(Number(v9ReturnAfter.replacement_received_quantity), 4);
  const v9ReturnLineId = Number(v9Return.lines[0].lineId);
  const v9PartialReversal = await purchasing.reverseSupplierReturnInvoice(v9Return.id, { lines: [{ supplierReturnLineId: v9ReturnLineId, quantity: 1 }], redInvoiceNo: 'RED-MY9-1', reversalDate: todayText });
  assert.equal(v9PartialReversal.subtotalCents, 10000);
  assert.equal(v9PartialReversal.taxCents, 1300);
  assert.equal(v9PartialReversal.amountCents, 11300);
  assert.equal(v9PartialReversal.redInvoiceNo, 'RED-MY9-1');
  assert.equal(v9PartialReversal.fullyReversed, false);
  assert.equal(v9PartialReversal.remainingQuantity, 3);
  await assert.rejects(purchasing.reverseSupplierReturnInvoice(v9Return.id, { lines: [{ supplierReturnLineId: v9ReturnLineId, quantity: 4 }] }), (error) => error.code === 'REVERSAL_OVER_RETURN_LINE' && error.status === 409);
  const v9RestReversal = await purchasing.reverseSupplierReturnInvoice(v9Return.id, { redInvoiceNo: 'RED-MY9-2' });
  assert.equal(v9RestReversal.fullyReversed, true);
  assert.equal(v9RestReversal.subtotalCents, 30000);
  assert.equal(v9RestReversal.taxCents, 3900);
  const v9Performance = await purchasing.getSupplierPerformance({ from: todayText, to: todayText });
  const v9SupplierScore = v9Performance.suppliers.find((entry) => Number(entry.supplierId) === 1);
  assert.ok(v9SupplierScore);
  assert.ok(v9SupplierScore.receiptCount >= 1 && v9SupplierScore.returnCount >= 1 && v9SupplierScore.reversalCount >= 2);
  assert.ok(['A', 'B', 'C', 'D'].includes(v9SupplierScore.grade));

  // Fixed assets: revaluation reserve, impairment and revised carrying amount.
  const v9Asset = await financeDeep.createFixedAsset({ assetNo: `FA-MY9-${suffix}`, name: 'MySQL 重估设备', category: 'EQUIPMENT', acquisitionDate: todayText, acquisitionCost: 2400, residualValue: 0, usefulLifeMonths: 12 });
  assert.equal(v9Asset.monthlyDepreciationCents, 20000);
  const v9Revalue = await financeDeep.revalueFixedAsset(v9Asset.id, { revaluedCost: 4800, revaluationDate: todayText });
  assert.equal(v9Revalue.gainCents, 240000);
  assert.equal(v9Revalue.revaluationReserveCents, 240000);
  const v9RevalueLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [v9Revalue.voucherId])).rows;
  assert.deepEqual(v9RevalueLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [['1601', 240000, 0], ['4001', 0, 240000]]);
  const v9Impair = await financeDeep.impairFixedAsset(v9Asset.id, { impairmentAmount: 600, impairmentDate: todayText });
  assert.equal(v9Impair.impairmentCents, 60000);
  assert.equal(v9Impair.carryingCents, 420000);
  const v9ImpairLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [v9Impair.voucherId])).rows;
  assert.deepEqual(v9ImpairLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [['6701', 60000, 0], ['1603', 0, 60000]]);
  await assert.rejects(financeDeep.impairFixedAsset(v9Asset.id, { impairmentAmount: 5000 }), (error) => error.code === 'IMPAIRMENT_OVER_CARRYING' && error.status === 409);

  // Surtax/income tax return, idempotent tax accrual, FX translation reserve and indirect cash flow.
  const v9Accounting = await import('../src/accounting.js');
  await db.transaction((tx) => v9Accounting.postJournal(tx, {
    eventType: 'CASH_FLOW_TEST', sourceType: 'V090_PROFIT', sourceId: v9Accounting.numericSourceId(), amountCents: 50000000,
    summary: 'v0.8 MySQL 盈利测试收入', date: todayText,
    journalLines: [
      { line_no: 1, account_code: '1002', account_name: '银行存款', side: 'DEBIT', amountCents: 50000000 },
      { line_no: 2, account_code: '6001', account_name: '主营业务收入', side: 'CREDIT', amountCents: 50000000 },
    ],
  }));
  const v9TaxReturn = await financeAdvanced.getTaxReturn({ periodCode: v7PeriodCode, surtaxRates: { city: 7, education: 3, localEducation: 2 }, incomeTaxRate: 25 });
  assert.equal(v9TaxReturn.surtax.totalCents, v9TaxReturn.surtax.cityCents + v9TaxReturn.surtax.educationCents + v9TaxReturn.surtax.localEducationCents);
  assert.equal(v9TaxReturn.surtax.cityCents, Math.round(v9TaxReturn.surtax.baseVatCents * 7 / 100));
  assert.ok(v9TaxReturn.incomeTax.profitBeforeTaxCents > 0);
  assert.equal(v9TaxReturn.incomeTax.incomeTaxCents, Math.round(v9TaxReturn.incomeTax.profitBeforeTaxCents * 25 / 100));
  const v9Accrual = await financeAdvanced.accruePeriodTaxes({ periodCode: v7PeriodCode, surtaxRates: { city: 7, education: 3, localEducation: 2 }, incomeTaxRate: 25 });
  assert.ok(v9Accrual.incomeTaxVoucherId, '盈利期间应生成所得税计提凭证');
  if (v9Accrual.surtax.totalCents > 0) {
    assert.ok(v9Accrual.surtaxVoucherId);
    const v9SurtaxLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [v9Accrual.surtaxVoucherId])).rows;
    assert.deepEqual(v9SurtaxLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [['6403', v9Accrual.surtax.totalCents, 0], ['2224', 0, v9Accrual.surtax.totalCents]]);
  } else {
    assert.equal(v9Accrual.surtaxVoucherId, null);
  }
  const v9IncomeTaxLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [v9Accrual.incomeTaxVoucherId])).rows;
  assert.deepEqual(v9IncomeTaxLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [['6801', v9Accrual.incomeTax.incomeTaxCents, 0], ['2225', 0, v9Accrual.incomeTax.incomeTaxCents]]);
  const v9AccrualAgain = await financeAdvanced.accruePeriodTaxes({ periodCode: v7PeriodCode, surtaxRates: { city: 7, education: 3, localEducation: 2 }, incomeTaxRate: 25 });
  assert.equal(v9AccrualAgain.surtaxVoucherId, v9Accrual.surtaxVoucherId);
  assert.equal(v9AccrualAgain.incomeTaxVoucherId, v9Accrual.incomeTaxVoucherId);
  const v9Reserve = await financeAdvanced.postTranslationReserve({ periodCode: v7PeriodCode, rates: { USD: 7.8 } });
  const v9UsdReserve = v9Reserve.currencies.find((entry) => entry.currencyCode === 'USD');
  assert.ok(v9UsdReserve, '折算差额应包含 USD 未结项');
  assert.notEqual(v9UsdReserve.netDiffCents, 0, '期末汇率 7.8 与账面 7.5 应产生折算差额');
  assert.ok(v9Reserve.voucherId);
  assert.ok(v9Reserve.voucherNo);
  const v9ReserveAgain = await financeAdvanced.postTranslationReserve({ periodCode: v7PeriodCode, rates: { USD: 7.8 } });
  assert.equal(v9ReserveAgain.voucherId, v9Reserve.voucherId);
  const v9Indirect = await financeAdvanced.getCashFlowIndirect({ periodCode: v7PeriodCode });
  assert.equal(v9Indirect.method, 'INDIRECT');
  assert.equal(v9Indirect.reconciles, true, `间接法经营现金流 ${v9Indirect.operatingCashFlowCents} 应与直接法 ${v9Indirect.directOperatingCashFlowCents} 一致`);
  const v9Consolidation = await financeAdvanced.getConsolidationReport({
    periodCode: v7PeriodCode, companyIds: [1, v8Company.id],
    eliminations: { intercompanyReceivablesCents: 1000, intercompanyPayablesCents: 1000, intercompanyRevenueCents: 5000, intercompanyExpenseCents: 4000 },
  });
  assert.equal(v9Consolidation.companyCount, 2);
  const v9Parent = v9Consolidation.companies.find((entry) => Number(entry.companyId) === 1);
  const v9Sub = v9Consolidation.companies.find((entry) => Number(entry.companyId) === Number(v8Company.id));
  assert.equal(v9Consolidation.consolidated.revenueCents, v9Parent.revenueCents + v9Sub.revenueCents - 5000);
  assert.equal(v9Consolidation.consolidated.netIncomeCents, v9Consolidation.consolidated.revenueCents - v9Consolidation.consolidated.expenseCents);
  assert.equal(v9Consolidation.consolidated.totalEquityCents, v9Consolidation.consolidated.totalAssetsCents - v9Consolidation.consolidated.totalLiabilitiesCents);

  // Platform governance: ORG scope, field masking, parallel approvals, delegation and escalation.
  const v9OrgUnit = await platform.createOrgUnit({ companyId: v8Company.id, code: `ORG-MY9-${suffix}`, name: 'MySQL 计划部' });
  const v9OrgUser = await platform.createUser({ username: `my-org-${suffix}`, roleCode: 'PLANNER', dataScope: 'ORG', orgUnitId: v9OrgUnit.id, apiToken: `my-org-token-${suffix}` });
  assert.equal(v9OrgUser.dataScope, 'ORG');
  assert.equal(Number(v9OrgUser.companyId), Number(v8Company.id));
  const v9OrgAuth = await platform.authenticateToken(`my-org-token-${suffix}`);
  const v9OrgScope = platform.resolveDataScope(v9OrgAuth, null);
  assert.equal(v9OrgScope.companyId, Number(v8Company.id));
  assert.equal(v9OrgScope.orgUnitId, Number(v9OrgUnit.id));
  const v9OrgCrossCompany = (() => { try { platform.resolveDataScope(v9OrgAuth, 1); return null; } catch (error) { return error; } })();
  assert.equal(v9OrgCrossCompany?.code, 'DATA_SCOPE_VIOLATION');
  assert.equal(v9OrgCrossCompany?.status, 403);
  const v9Masked = await platform.maskSensitiveFields({ username: 'plain', permissions: [] }, 'customers', [{ id: 1, credit_limit_cents: 500000 }]);
  assert.equal(v9Masked[0].credit_limit_cents, null);
  assert.deepEqual(v9Masked[0].maskedFields, ['credit_limit_cents']);
  const v9SupplierMasked = await platform.maskSensitiveFields({ username: 'plain', permissions: ['finance:read'] }, 'suppliers', [{ id: 1, tax_code_id: 3 }]);
  assert.equal(v9SupplierMasked[0].tax_code_id, null);
  const v9Visible = await platform.maskSensitiveFields({ username: 'fin', permissions: ['field:customers.creditLimit'] }, 'customers', [{ id: 1, credit_limit_cents: 500000 }]);
  assert.equal(v9Visible[0].credit_limit_cents, 500000);

  await platform.createApprovalPolicy({ requestType: 'V9_AND', stepNo: 1, requiredRoleCode: 'ACCOUNTANT', approvalMode: 'AND', parallelGroup: 1 });
  await platform.createApprovalPolicy({ requestType: 'V9_AND', stepNo: 2, requiredRoleCode: 'WAREHOUSE', approvalMode: 'AND', parallelGroup: 1 });
  await platform.createApprovalPolicy({ requestType: 'V9_AND', stepNo: 3, requiredRoleCode: 'ADMIN' });
  const v9AndRequest = await platform.submitApprovalRequest({ requestType: 'V9_AND', referenceType: 'TEST', referenceId: 101, title: 'MySQL 会签', amountCents: 1000, maker: 'maker-v9' });
  assert.equal(v9AndRequest.totalSteps, 3);
  assert.deepEqual(v9AndRequest.steps.map((step) => [step.stepNo, step.requiredRoleCode, step.status, step.approvalMode]), [
    [1, 'ACCOUNTANT', 'PENDING', 'AND'], [2, 'WAREHOUSE', 'PENDING', 'AND'], [3, 'ADMIN', 'WAITING', 'SINGLE'],
  ]);
  const v9AndFirst = await platform.decideApprovalRequest(v9AndRequest.id, { checker: 'acc-and', decision: 'APPROVE' }, { username: 'acc-and', roleCode: 'ACCOUNTANT' });
  assert.equal(v9AndFirst.status, 'PENDING');
  assert.equal(v9AndFirst.groupPending, true);
  const v9AndSecond = await platform.decideApprovalRequest(v9AndRequest.id, { checker: 'wh-and', decision: 'APPROVE' }, { username: 'wh-and', roleCode: 'WAREHOUSE' });
  assert.equal(v9AndSecond.nextStep, 3);
  const v9AndFinal = await platform.decideApprovalRequest(v9AndRequest.id, { checker: 'adm-and', decision: 'APPROVE' }, { username: 'adm-and', roleCode: 'ADMIN' });
  assert.equal(v9AndFinal.status, 'APPROVED');

  await platform.createApprovalPolicy({ requestType: 'V9_OR', stepNo: 1, requiredRoleCode: 'ACCOUNTANT', approvalMode: 'OR', parallelGroup: 1 });
  await platform.createApprovalPolicy({ requestType: 'V9_OR', stepNo: 2, requiredRoleCode: 'AUDITOR', approvalMode: 'OR', parallelGroup: 1 });
  const v9OrRequest = await platform.submitApprovalRequest({ requestType: 'V9_OR', referenceType: 'TEST', referenceId: 102, title: 'MySQL 或签', amountCents: 1000, maker: 'maker-v9' });
  const v9OrDecision = await platform.decideApprovalRequest(v9OrRequest.id, { checker: 'aud-or', decision: 'APPROVE' }, { username: 'aud-or', roleCode: 'AUDITOR' });
  assert.equal(v9OrDecision.status, 'APPROVED');
  const v9OrSteps = (await platform.getApprovalRequest(v9OrRequest.id)).steps;
  assert.equal(v9OrSteps.find((step) => Number(step.step_no) === 1).status, 'CANCELLED');

  await platform.createApprovalPolicy({ requestType: 'V9_COND', stepNo: 1, requiredRoleCode: 'ACCOUNTANT', condition: { any: [{ department: 'IT' }, { amountCents: { gte: 500000 } }] } });
  const v9CondMiss = await db.transaction((tx) => platform.findMatchingApprovalPolicies(tx, { requestType: 'V9_COND', amountCents: 100000, payload: { department: 'SALES' } }));
  assert.equal(v9CondMiss.length, 0);
  const v9CondHit = await db.transaction((tx) => platform.findMatchingApprovalPolicies(tx, { requestType: 'V9_COND', amountCents: 100000, payload: { department: 'IT' } }));
  assert.equal(v9CondHit.length, 1);

  await platform.createUser({ username: `aud-d9-${suffix}`, roleCode: 'AUDITOR' });
  await platform.createUser({ username: `acc-d9-${suffix}`, roleCode: 'ACCOUNTANT' });
  const v9Delegation = await platform.createApprovalDelegation({ delegatorUsername: `aud-d9-${suffix}`, delegateUsername: `acc-d9-${suffix}`, startDate: mrp.addDays(todayText, -1), endDate: mrp.addDays(todayText, 2) });
  assert.equal(v9Delegation.delegateUsername, `acc-d9-${suffix}`);
  await assert.rejects(platform.createApprovalDelegation({ delegatorUsername: `aud-d9-${suffix}`, delegateUsername: 'admin', startDate: todayText, endDate: mrp.addDays(todayText, 1) }), (error) => error.code === 'DELEGATION_OVERLAP' && error.status === 409);
  await platform.createApprovalPolicy({ requestType: 'V9_ESC', stepNo: 1, requiredRoleCode: 'AUDITOR', escalateAfterHours: 2, escalateRoleCode: 'ADMIN' });
  const v9DelegateRequest = await platform.submitApprovalRequest({ requestType: 'V9_ESC', referenceType: 'TEST', referenceId: 103, title: 'MySQL 委托审批', amountCents: 1000, maker: 'maker-v9' });
  const v9DelegateDecision = await platform.decideApprovalRequest(v9DelegateRequest.id, { checker: `acc-d9-${suffix}`, decision: 'APPROVE' }, { username: `acc-d9-${suffix}`, roleCode: 'ACCOUNTANT' });
  assert.equal(v9DelegateDecision.status, 'APPROVED');
  assert.equal(v9DelegateDecision.delegatedFrom, `aud-d9-${suffix}`);

  const v9EscalationRequest = await platform.submitApprovalRequest({ requestType: 'V9_ESC', referenceType: 'TEST', referenceId: 104, title: 'MySQL 超时升级', amountCents: 1000, maker: 'maker-v9' });
  const v9Submitted = (await db.query('SELECT submitted_at FROM approval_requests WHERE id=?', [v9EscalationRequest.id])).rows[0].submitted_at;
  const v9HoursLater = (hours) => new Date(new Date(`${String(v9Submitted).replace(' ', 'T')}Z`).getTime() + hours * 3600 * 1000).toISOString();
  assert.equal((await platform.escalateOverdueApprovals({ requestId: v9EscalationRequest.id, asOf: v9HoursLater(1) })).escalatedCount, 0);
  const v9Escalated = await platform.escalateOverdueApprovals({ requestId: v9EscalationRequest.id, asOf: v9HoursLater(3) });
  assert.equal(v9Escalated.escalatedCount, 1);
  assert.equal(v9Escalated.escalated[0].fromRole, 'AUDITOR');
  assert.equal(v9Escalated.escalated[0].toRole, 'ADMIN');
  assert.equal((await platform.escalateOverdueApprovals({ requestId: v9EscalationRequest.id, asOf: v9HoursLater(5) })).escalatedCount, 0);
  const v9EscalatedDecision = await platform.decideApprovalRequest(v9EscalationRequest.id, { checker: 'adm-esc', decision: 'APPROVE' }, { username: 'adm-esc', roleCode: 'ADMIN' });
  assert.equal(v9EscalatedDecision.status, 'APPROVED');

  // Order approval matrix gates purchase receipt until the required role approves.
  await platform.createApprovalPolicy({ requestType: 'PURCHASE_ORDER', stepNo: 1, requiredRoleCode: 'ACCOUNTANT', condition: { amountCents: { gte: 100000 } } });
  const v9BigPoItem = await operations.createMaster('items', { code: `RM-MY9AP-${suffix}`, name: 'MySQL 审批原料', itemType: 'RAW', unit: '件', standardCost: 10 });
  const v9BigPo = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, lines: [{ itemId: v9BigPoItem, quantity: 10, unitPrice: 200 }] });
  assert.equal((await db.query('SELECT approval_status FROM purchase_orders WHERE id=?', [v9BigPo])).rows[0].approval_status, 'PENDING');
  await assert.rejects(operations.receivePurchaseOrder(v9BigPo), (error) => error.code === 'ORDER_APPROVAL_PENDING' && error.status === 409);
  const v9PoApproval = (await platform.listApprovalRequests({ referenceType: 'PURCHASE_ORDER', referenceId: v9BigPo }))[0];
  await platform.decideApprovalRequest(v9PoApproval.id, { checker: 'acc-po9', decision: 'APPROVE' }, { username: 'acc-po9', roleCode: 'ACCOUNTANT' });
  assert.equal((await db.query('SELECT approval_status FROM purchase_orders WHERE id=?', [v9BigPo])).rows[0].approval_status, 'APPROVED');
  assert.equal((await operations.receivePurchaseOrder(v9BigPo)).status, 'COMPLETED');
  const v9SmallPo = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, lines: [{ itemId: v9BigPoItem, quantity: 1, unitPrice: 100 }] });
  assert.equal((await db.query('SELECT approval_status FROM purchase_orders WHERE id=?', [v9SmallPo])).rows[0].approval_status, 'NONE');

  // MRP: item-group time fence, auto-firm, forecast accuracy and what-if scenarios.
  const v9Group = await mrp.createItemGroup({ code: `GRP-MY9-${suffix}`, name: 'MySQL 时界物料组', timeFenceDays: 4 });
  assert.equal(v9Group.timeFenceDays, 4);
  await assert.rejects(mrp.createItemGroup({ code: `GRP-MY9-${suffix}`, name: '重复', timeFenceDays: 1 }), (error) => error.code === 'ITEM_GROUP_EXISTS' && error.status === 409);
  const v9GroupItem = await operations.createMaster('items', { code: `RM-MY9GF-${suffix}`, name: 'MySQL 时界组物料', itemType: 'RAW', unit: '件', standardCost: 5, itemGroupId: v9Group.id, forecastConsumptionDays: 14 });
  const v9GroupedRow = (await db.query('SELECT item_group_id, forecast_consumption_days, company_id FROM items WHERE id=?', [v9GroupItem])).rows[0];
  assert.equal(Number(v9GroupedRow.item_group_id), Number(v9Group.id));
  assert.equal(Number(v9GroupedRow.forecast_consumption_days), 14);
  assert.equal(Number(v9GroupedRow.company_id), 1);
  assert.ok((await mrp.listItemGroups()).some((entry) => Number(entry.id) === Number(v9Group.id) && Number(entry.item_count) >= 1));
  await mrp.createPlannedIndependentRequirement({ itemId: v9GroupItem, warehouseId, quantity: 5, requirementDate: mrp.addDays(todayText, 2) });
  const v9GroupRun = await mrp.runMrp({ horizonDays: 12, warehouseId, startDate: todayText, scopeItems: [v9GroupItem], timeFenceDays: 0 });
  assert.equal(v9GroupRun.summary.timeFenceSkippedCount, 1, '物料组时界 4 天冻结 D+2 需求');
  const v9GroupProposal = (await mrp.getMrpRun(v9GroupRun.id)).proposals.find((proposal) => Number(proposal.item_id) === Number(v9GroupItem));
  assert.equal(String(v9GroupProposal.release_date).slice(0, 10), mrp.addDays(todayText, 4));

  const v9FirmItem = await operations.createMaster('items', { code: `RM-MY9FM-${suffix}`, name: 'MySQL 自动确认物料', itemType: 'RAW', unit: '件', standardCost: 5 });
  await mrp.createPlannedIndependentRequirement({ itemId: v9FirmItem, warehouseId, quantity: 3, requirementDate: mrp.addDays(todayText, 1) });
  await mrp.createPlannedIndependentRequirement({ itemId: v9FirmItem, warehouseId, quantity: 4, requirementDate: mrp.addDays(todayText, 15) });
  const v9FirmRun = await mrp.runMrp({ horizonDays: 25, warehouseId, startDate: todayText, scopeItems: [v9FirmItem], autoFirmDays: 3 });
  assert.equal(v9FirmRun.summary.autoFirmedCount, 1);
  const v9FirmProposals = (await mrp.getMrpRun(v9FirmRun.id)).proposals;
  assert.equal(v9FirmProposals.find((proposal) => Number(proposal.quantity) === 3).status, 'FIRMED');
  assert.equal(v9FirmProposals.find((proposal) => Number(proposal.quantity) === 4).status, 'PROPOSED');

  const v9AccuracyItem = await operations.createMaster('items', { code: `FG-MY9AC-${suffix}`, name: 'MySQL 预测准确度成品', itemType: 'FINISHED', unit: '件', standardCost: 10, procurementType: 'PURCHASE', leadTimeDays: 0 });
  await mrp.createDemandForecast({ itemId: v9AccuracyItem, warehouseId, forecastDate: todayText, quantity: 20 });
  await operations.createSalesOrder({ customerId: v9ShipCustomer, warehouseId, lines: [{ itemId: v9AccuracyItem, quantity: 10, unitPrice: 20, confirmedDate: todayText }] });
  const v9Accuracy = await mrp.getForecastAccuracy({ from: `${todayText.slice(0, 7)}-01`, to: mrp.addDays(`${todayText.slice(0, 8)}01`, 32) });
  const v9AccuracyRow = v9Accuracy.items.find((entry) => Number(entry.itemId) === Number(v9AccuracyItem));
  assert.ok(v9AccuracyRow);
  assert.equal(v9AccuracyRow.forecastTotal, 20);
  assert.equal(v9AccuracyRow.actualTotal, 10);
  assert.equal(v9AccuracyRow.mapePercent, 100);
  assert.equal(v9AccuracyRow.accuracyPercent, 0);

  const v9RunCountBefore = Number((await db.query('SELECT COUNT(*) AS count FROM mrp_runs')).rows[0].count);
  const v9WhatIf = await mrp.runWhatIfScenarios({
    base: { horizonDays: 10, startDate: todayText, scopeItems: [v9GroupItem], warehouseId },
    scenarios: [{ name: '基线', overrides: {} }, { name: '有限产能', overrides: { finiteCapacity: true } }],
  });
  assert.equal(v9WhatIf.simulated, true);
  assert.equal(v9WhatIf.scenarioCount, 2);
  assert.deepEqual(v9WhatIf.scenarios.map((entry) => entry.name), ['基线', '有限产能']);
  assert.equal(Number((await db.query('SELECT COUNT(*) AS count FROM mrp_runs')).rows[0].count), v9RunCountBefore, 'what-if 不落库');

  // ---- V010 (v0.8.1) flows on MySQL: setup matrix, subcontract tiers, load plans/tracking, finance, platform, claims ----
  const v10SetupMatrix = await productionAdvanced.createSetupMatrix({ workCenterId: v9WorkCenter, fromGroup: 'COLOR-A', toGroup: 'COLOR-B', setupMinutes: 45 });
  assert.equal(v10SetupMatrix.setupMinutes, 45);
  const v10Matrices = await productionAdvanced.listSetupMatrices({ workCenterId: v9WorkCenter });
  assert.ok(v10Matrices.some((entry) => entry.fromGroup === 'COLOR-A' && entry.toGroup === 'COLOR-B'));
  const v10Tier = await productionAdvanced.createSubcontractPriceTier({ supplierId: 1, itemId: 1, minQuantity: 10, unitPriceCents: 500 });
  assert.equal(v10Tier.unitPriceCents, 500);
  const v10Tiers = await productionAdvanced.listSubcontractPriceTiers({ supplierId: 1, itemId: 1 });
  assert.ok(v10Tiers.some((entry) => Number(entry.minQuantity) === 10 && Number(entry.unitPriceCents) === 500));

  const v10ShipOrder = await operations.createSalesOrder({ customerId: v9ShipCustomer, warehouseId, lines: [{ itemId: v9ShipItem, quantity: 2, unitPrice: 20 }] });
  const v10ShipLine = Number((await db.query('SELECT id FROM sales_order_lines WHERE order_id=? ORDER BY id', [v10ShipOrder])).rows[0].id);
  const v10Package = await packing.packSalesOrder(v10ShipOrder, [{ lineId: v10ShipLine, quantity: 2 }]);
  const v10Shipped = await packing.shipPackage(v10Package.packageId, { carrier: 'YTO', trackingNo: 'YTO-MY10' });
  const v10LoadPlan = await packing.createLoadPlan({ carrier: '圆通', vehicleNo: '浙A88888', departureDate: todayText, shipmentIds: [v10Shipped.shipmentId] });
  assert.equal(v10LoadPlan.shipments.length, 1);
  const v10Dispatched = await packing.dispatchLoadPlan(v10LoadPlan.id);
  assert.equal(v10Dispatched.status, 'DISPATCHED');
  const v10Tracking = await packing.addShipmentTrackingEvent(v10Shipped.shipmentId, { status: 'DELIVERED', location: '客户仓库', description: 'MySQL 签收' });
  assert.equal(v10Tracking.shipmentStatus, 'DELIVERED');
  const v10Tracked = await packing.listShipmentTracking(v10Shipped.shipmentId);
  assert.ok(v10Tracked.events.some((event) => event.status === 'DELIVERED'));
  const v10Freight = await packing.settleLoadPlanFreight(v10LoadPlan.id, { freightCost: 50, date: todayText });
  assert.equal(v10Freight.freightCostCents, 5000);
  assert.match(v10Freight.voucherNo, /^JV-/);
  const v10FreightLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [v10Freight.voucherId])).rows;
  assert.deepEqual(v10FreightLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [['6601', 5000, 0], ['2202', 0, 5000]]);

  const v10Exposure = await financeAdvanced.getFxExposure({ periodCode: v7PeriodCode });
  assert.equal(v10Exposure.nonMonetary.restatedAtClosingRate, false);
  const v10Translated = await financeAdvanced.translateStatements({ periodCode: v7PeriodCode, closingRate: 7.2, averageRate: 7, historicalRate: 7.1 });
  assert.equal(v10Translated.rates.closing, 7.2);
  assert.equal(v10Translated.translationDifferenceCents, v10Translated.assetsTranslatedCents - v10Translated.liabilitiesTranslatedCents - v10Translated.equityTranslatedCents - v10Translated.netIncomeTranslatedCents);
  const v10ImpairReversal = await financeDeep.reverseFixedAssetImpairment(v9Asset.id, { reversalAmount: 100, reversalDate: todayText });
  assert.equal(v10ImpairReversal.reversalCents, 10000);
  assert.equal(v10ImpairReversal.impairmentCents, 50000);
  await assert.rejects(financeDeep.reverseFixedAssetImpairment(v9Asset.id, { reversalAmount: 999999 }), (error) => error.code === 'IMPAIRMENT_REVERSAL_EXCEEDS_IMPAIRMENT' && error.status === 409);

  const v10Return = await purchasing.createSupplierReturn({
    supplierId: 1, warehouseId, returnDate: todayText, reason: 'MySQL 税额尾差红冲', stockStatus: 'UNRESTRICTED',
    purchaseInvoiceId: v9TaxInvoice.invoiceId, lines: [{ itemId: v9TaxItemA, quantity: 1 }],
  });
  const v10TailReversal = await purchasing.reverseSupplierReturnInvoice(v10Return.id, { taxAdjustmentCents: 2, redInvoiceNo: 'RED-MY10-1', reversalDate: todayText });
  assert.equal(v10TailReversal.subtotalCents, 10000);
  assert.equal(v10TailReversal.computedTaxCents, 1300);
  assert.equal(v10TailReversal.taxCents, 1302);
  assert.equal(v10TailReversal.taxAdjustmentCents, 2);
  assert.equal(v10TailReversal.amountCents, 11302);
  const v10Voided = await purchasing.voidPurchaseInvoiceReversal(v10TailReversal.reversalId, { voidDate: todayText, reason: 'MySQL 作废红字' });
  assert.equal(v10Voided.status, 'VOIDED');
  assert.equal(v10Voided.restoredQuantity, 1);
  await assert.rejects(purchasing.voidPurchaseInvoiceReversal(v10TailReversal.reversalId), (error) => error.code === 'REVERSAL_ALREADY_VOIDED' && error.status === 409);

  const v10Claim = await purchasing.createSupplierClaim({ supplierId: 1, claimType: 'QUALITY', amountCents: 2500, reason: 'MySQL 质量索赔' }, { username: 'my-buyer' });
  assert.equal(v10Claim.status, 'OPEN');
  const v10ClaimDecision = await purchasing.decideSupplierClaim(v10Claim.id, { decision: 'APPROVE', approvedDate: todayText }, { username: 'my-manager' });
  assert.equal(v10ClaimDecision.status, 'APPROVED');
  const v10ClaimLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [v10ClaimDecision.voucherId])).rows;
  assert.deepEqual(v10ClaimLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [['2203', 2500, 0], ['6601', 0, 2500]]);

  const v10Masked = await platform.maskSensitiveFields({ username: 'plain', permissions: [] }, 'customers', [{ id: 1, credit_limit_cents: 500000 }]);
  assert.equal(v10Masked[0].credit_limit_cents, null);
  let v10WriteDenied = null;
  try { await platform.assertFieldWritePermissions({ username: 'plain', permissions: ['master:write'] }, 'customers', { creditLimit: 100 }); } catch (error) { v10WriteDenied = error; }
  assert.equal(v10WriteDenied?.code, 'FIELD_PERMISSION_DENIED');
  assert.equal(v10WriteDenied?.status, 403);
  await platform.assertFieldWritePermissions({ username: 'wild', permissions: ['field:*'] }, 'customers', { creditLimit: 100 });
  await platform.createFieldPermissionPolicy({ entityType: 'items', fieldName: 'standard_cost_cents', inputField: 'standardCost', readPermission: 'field:items.cost', writePermission: 'field:items.cost' });
  assert.ok((await platform.listFieldPermissionPolicies({ entityType: 'items' })).some((policy) => policy.fieldName === 'standard_cost_cents'));

  const v10OrgParent = await platform.createOrgUnit({ companyId: v8Company.id, code: `ORG-MY10P-${suffix}`, name: 'MySQL 制造总部' });
  const v10OrgChild = await platform.createOrgUnit({ companyId: v8Company.id, code: `ORG-MY10C-${suffix}`, name: 'MySQL 装配车间', parentId: v10OrgParent.id });
  const v10OrgOrder = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, companyId: v8Company.id, orgUnitId: v10OrgChild.id, lines: [{ itemId: v8TaxItemA ?? v9TaxItemA, quantity: 2, unitPrice: 10 }] });
  assert.equal(Number((await db.query('SELECT org_unit_id FROM purchase_orders WHERE id=?', [v10OrgOrder])).rows[0].org_unit_id), Number(v10OrgChild.id));
  const v10OrgSummary = await platform.getOrgHierarchySummary({ companyId: v8Company.id });
  const v10ParentNode = v10OrgSummary.orgUnits.find((node) => node.orgUnitId === Number(v10OrgParent.id));
  assert.ok(v10ParentNode);
  assert.ok(v10ParentNode.rollup.purchaseOrderCount >= 1, '父组织汇总包含下级组织单据');
  const v10OrgUser = await platform.createUser({ username: `my-org10-${suffix}`, roleCode: 'PLANNER', dataScope: 'ORG', orgUnitId: v10OrgParent.id, apiToken: `my-org10-token-${suffix}` });
  const v10OrgAuth = await platform.authenticateToken(`my-org10-token-${suffix}`);
  const v10OrgScope = await platform.resolveOrgScope(v10OrgAuth);
  assert.ok(v10OrgScope.orgUnitIds.includes(Number(v10OrgParent.id)));
  assert.ok(v10OrgScope.orgUnitIds.includes(Number(v10OrgChild.id)));
  assert.ok(v10OrgUser.id);

  await platform.createApprovalPolicy({ requestType: 'V10_FORMULA', stepNo: 1, requiredRoleCode: 'ADMIN', condition: { expr: 'amountCents > 1000 && contains(remark, "urgent")' } });
  await assert.rejects(platform.createApprovalPolicy({ requestType: 'V10_FORMULA_BAD', stepNo: 1, requiredRoleCode: 'ADMIN', condition: { expr: 'amountCents >' } }), (error) => error.code === 'INVALID_APPROVAL_CONDITION' && error.status === 400);
  const v10FormulaHit = await platform.submitApprovalRequest({ requestType: 'V10_FORMULA', referenceType: 'TEST', referenceId: 1001, title: 'MySQL 公式审批', amountCents: 5000, payload: { remark: 'urgent order' }, maker: 'maker-v10' });
  assert.equal(v10FormulaHit.totalSteps, 1);
  const v10FormulaMiss = await platform.submitApprovalRequest({ requestType: 'V10_FORMULA', referenceType: 'TEST', referenceId: 1002, title: 'MySQL 公式不命中', amountCents: 5000, payload: { remark: 'normal order' }, maker: 'maker-v10' });
  assert.equal(v10FormulaMiss.totalSteps, 0);

  await platform.writeAuditLog({ actor: 'my-auditor', actorRole: 'AUDITOR', method: 'POST', path: '/api/test/v10', action: 'V10_CHAIN', entityType: 'TEST', entityId: 1, statusCode: 200, detail: { ok: true } });
  await platform.writeAuditLog({ actor: 'my-auditor', actorRole: 'AUDITOR', method: 'POST', path: '/api/test/v10', action: 'V10_CHAIN', entityType: 'TEST', entityId: 2, statusCode: 200, detail: { ok: true } });
  const v10AuditMax = Number((await db.query('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs')).rows[0].max_id);
  const v10Chain = await platform.verifyAuditChain({ fromId: v10AuditMax - 1, toId: v10AuditMax });
  assert.equal(v10Chain.valid, true);
  assert.equal(v10Chain.checkedCount, 2);
  const v10Archive = await platform.archiveAuditLogs({ beforeId: v10AuditMax + 1, createdBy: 'my-auditor' });
  assert.equal(v10Archive.chainValid, true);
  assert.ok(v10Archive.entryCount >= 2);
  assert.ok((await platform.listAuditArchives()).some((entry) => entry.archive_no === v10Archive.archiveNo));

  const v10MrpItem = await operations.createMaster('items', { code: `RM-MY10TR-${suffix}`, name: 'MySQL 调拨分桶物料', itemType: 'RAW', unit: '件', standardCost: 5 });
  const v10MrpSource = await operations.createMaster('warehouses', { code: `W-MY10S-${suffix}`, name: 'MySQL 调拨来源仓' });
  const v10MrpTarget = await operations.createMaster('warehouses', { code: `W-MY10T-${suffix}`, name: 'MySQL 调拨目标仓' });
  const v10StockPo = await operations.createPurchaseOrder({ supplierId: 1, warehouseId: v10MrpSource, lines: [{ itemId: v10MrpItem, quantity: 10, unitPrice: 5 }] });
  await operations.receivePurchaseOrder(v10StockPo);
  await mrp.createItemSource({ itemId: v10MrpItem, warehouseId: v10MrpTarget, sourceWarehouseId: v10MrpSource, priority: 1, transferTransitDays: 2, maxTransferPerDay: 4 });
  await mrp.createPlannedIndependentRequirement({ itemId: v10MrpItem, warehouseId: v10MrpTarget, quantity: 10, requirementDate: mrp.addDays(todayText, 5) });
  const v10TransferRun = await mrp.runMrp({ horizonDays: 12, warehouseId: v10MrpTarget, startDate: todayText, scopeItems: [v10MrpItem] });
  assert.equal(v10TransferRun.summary.transferSplitCount, 3);
  assert.equal(v10TransferRun.summary.inTransitTransferCount, 1);
  const v10TransferProposals = (await mrp.getMrpRun(v10TransferRun.id)).proposals.filter((proposal) => proposal.proposal_type === 'STOCK_TRANSFER').sort((a, b) => String(a.receipt_date).localeCompare(String(b.receipt_date)));
  assert.deepEqual(v10TransferProposals.map((proposal) => Number(proposal.quantity)), [4, 4, 2]);
  assert.equal(String(v10TransferProposals[0].release_date).slice(0, 10), mrp.addDays(todayText, 3));

  const v10FirmItem = await operations.createMaster('items', { code: `RM-MY10FM-${suffix}`, name: 'MySQL 队列重排物料', itemType: 'RAW', unit: '件', standardCost: 5 });
  await mrp.createPlannedIndependentRequirement({ itemId: v10FirmItem, warehouseId, quantity: 3, requirementDate: mrp.addDays(todayText, 2) });
  await mrp.createPlannedIndependentRequirement({ itemId: v10FirmItem, warehouseId, quantity: 4, requirementDate: mrp.addDays(todayText, 1) });
  const v10FirmRun = await mrp.runMrp({ horizonDays: 12, warehouseId, startDate: todayText, scopeItems: [v10FirmItem], autoFirmDays: 3 });
  assert.equal(v10FirmRun.summary.autoFirmedCount, 2);
  assert.ok(v10FirmRun.summary.refirmedCount >= 2, '队列包含本次与历史已冻结建议');
  const v10Queued = (await db.query("SELECT quantity, queue_seq FROM mrp_proposals WHERE item_id=? AND status='FIRMED' ORDER BY queue_seq", [v10FirmItem])).rows;
  assert.deepEqual(v10Queued.map((row) => Number(row.quantity)), [4, 3], '队列按预计到货日排序：D+1 在前');
  assert.ok(v10Queued.every((row, index) => Number(row.queue_seq) >= 1 && (index === 0 || Number(row.queue_seq) > Number(v10Queued[index - 1].queue_seq))));

  const v10WhatIf = await mrp.runWhatIfScenarios({
    base: { horizonDays: 10, startDate: todayText, scopeItems: [v10MrpItem], warehouseId: v10MrpTarget },
    scenarios: [{ name: '基线', overrides: {} }, { name: '短周期', overrides: { horizonDays: 4 } }],
  });
  const v10Short = v10WhatIf.scenarios.find((entry) => entry.name === '短周期');
  assert.ok(v10Short.deltas.proposalCount < 0);
  assert.ok(v10Short.differenceDetails.removed.length >= 1);
  assert.ok(v10WhatIf.sensitivity.some((entry) => entry.parameter === 'horizonDays'));
  assert.ok(v10WhatIf.baseline.summary);

  // ---- V011 (v0.8.2) flows on MySQL: work order create → readiness → release → dispatch → report (backflush + idempotency) → receipt → close ----
  const woFg = await operations.createMaster('items', { code: `FG-MY11-${suffix}`, name: 'MySQL 工单成品', itemType: 'FINISHED', unit: '件', standardCost: 80 });
  const woRm = await operations.createMaster('items', { code: `RM-MY11-${suffix}`, name: 'MySQL 工单原料', itemType: 'RAW', unit: 'kg', standardCost: 4 });
  await operations.createMaster('boms', { code: `BOM-MY11-${suffix}`, outputItemId: woFg, lines: [{ itemId: woRm, quantityPerUnit: 3 }] });
  await db.query(
    `INSERT INTO product_routings (output_item_id, operation_code, operation_name, work_center_id, sequence_no, standard_minutes_per_unit, inspection_required, active_flag, created_at, updated_at)
     SELECT ?, 'MY11-10', 'MySQL 工单工序', id, 10, 20, 0, 1, NOW(), NOW() FROM work_centers WHERE work_center_code='WC-ASM'`,
    [woFg],
  );
  await operations.adjustInventory({ itemId: woRm, warehouseId: 1, direction: 'IN', quantity: 30, unitCost: 4, reason: 'MySQL 工单备料' });
  const woOrderId = await operations.createProductionOrder({ outputItemId: woFg, warehouseId: 1, quantity: 10 });
  const woActor = { username: 'mysql-admin', permissions: ['*'], roleCode: 'ADMIN' };
  const woCreated = await workOrder.createWorkOrderFromProductionOrder(woOrderId, { backflushItemIds: [woRm] }, woActor);
  assert.equal(woCreated.status, 'RELEASE_PENDING');
  const duplicateWo = await workOrder.createWorkOrderFromProductionOrder(woOrderId, {}, woActor).catch((error) => error);
  assert.equal(duplicateWo.code, 'WORK_ORDER_ALREADY_EXISTS', '同一生产订单不能重复生成工单');
  const woReleased = await workOrder.releaseWorkOrder(woCreated.id, {}, woActor);
  assert.equal(woReleased.status, 'RELEASED');
  assert.equal(woReleased.operations.length, 1);
  const woOp = woReleased.operations[0];
  const woDispatched = await workOrder.dispatchOperation(woOp.id, { machineNo: 2, assignee: 'My执行' }, woActor);
  assert.equal(woDispatched.status, 'READY');
  const woReport = await workOrder.reportOperation(woOp.id, { qualifiedQuantity: 10, idempotencyKey: `MY11-WO-${suffix}` }, woActor);
  assert.ok(woReport.voucherNo, '报工应生成人工/制费凭证');
  const woReportAgain = await workOrder.reportOperation(woOp.id, { qualifiedQuantity: 10, idempotencyKey: `MY11-WO-${suffix}` }, woActor);
  assert.equal(woReportAgain.duplicate, true, '重复报工按幂等键返回原结果');
  const woReceipt = await workOrder.createWorkOrderReceipt(woCreated.id, { quantity: 10 }, woActor);
  assert.equal(woReceipt.quantity, 10);
  const woClosed = await workOrder.settleWorkOrder(woCreated.id, woActor);
  assert.equal(woClosed.costs.materialCents, 30 * 400, '反冲领料 30 单位 × 400 分');
  assert.ok(woClosed.costs.laborCents > 0);
  const woDetail = await workOrder.getWorkOrderDetail(woCreated.id);
  assert.equal(woDetail.status, 'CLOSED');
  assert.equal(woDetail.costs.closeStatus, 'CLOSED');
  assert.equal(woDetail.output.receivedQuantity, 10);

  const period = acceptedDate().slice(0, 7);
  const trial = await finance.getTrialBalance(period);
  assert.equal(trial.balanced, true);
});

function acceptedDate() {
  return new Date().toISOString().slice(0, 10);
}
