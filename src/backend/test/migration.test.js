import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-migration-'));
process.env.DB_FILE = join(temporaryDirectory, 'upgrade.db');
const { db, initializeDatabase, closeDatabase } = await import('../src/db.js');

async function runSqlFile(path) {
  const sql = await readFile(resolve(path), 'utf8');
  for (const statement of sql.split(';').map((part) => part.trim()).filter(Boolean)) await db.query(statement);
}

test('V001 database upgrades to latest schema without losing transactions and seeds FI/CO, QM, MRP and review fixes', async () => {
  try {
    await runSqlFile('../database/sqlite/migrations/V001__init.sql');
    await runSqlFile('../database/sqlite/seed-demo.sql');
    await db.query("INSERT INTO schema_migrations (version, applied_at) VALUES ('V001', '2026-12-30 00:00:00')");
    await initializeDatabase();

    const migrations = await db.query('SELECT version FROM schema_migrations ORDER BY version');
    assert.deepEqual(migrations.rows.map((row) => row.version), ['V001', 'V002', 'V003', 'V004', 'V005', 'V006', 'V007', 'V008', 'V009', 'V010', 'V011']);
    const accounts = await db.query('SELECT COUNT(*) AS count FROM gl_accounts');
    assert.ok(Number(accounts.rows[0].count) >= 19);
    const balance = await db.query("SELECT debit_cents, credit_cents FROM account_period_balances WHERE account_code='1405' AND period_code='2026-12'");
    assert.equal(Number(balance.rows[0].debit_cents), 40000);
    assert.equal(Number(balance.rows[0].credit_cents), 0);
    const stock = await db.query('SELECT quantity, quality_quantity, blocked_quantity FROM inventory_balances WHERE item_id=1 AND warehouse_id=1');
    assert.equal(Number(stock.rows[0].quantity), 50);
    assert.equal(Number(stock.rows[0].quality_quantity), 0);
    assert.equal(Number(stock.rows[0].blocked_quantity), 0);
    const item = await db.query("SELECT procurement_type, lead_time_days, inspection_required FROM items WHERE code='FG-UNIT'");
    assert.equal(item.rows[0].procurement_type, 'MAKE');
    assert.equal(Number(item.rows[0].lead_time_days), 1);
    const tables = await db.query("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('inspection_lots','mrp_runs','mrp_proposals','purchase_requisitions') ORDER BY name");
    assert.equal(tables.rows.length, 4);
    const scrapMapping = await db.query("SELECT COUNT(*) AS count FROM account_mappings WHERE event_type='QUALITY_SCRAP'");
    assert.equal(Number(scrapMapping.rows[0].count), 2);
    const salesColumns = (await db.query('PRAGMA table_info(sales_order_lines)')).rows.map((row) => row.name);
    assert.ok(salesColumns.includes('requested_date'));
    assert.ok(salesColumns.includes('confirmed_date'));
    const resultColumns = (await db.query('PRAGMA table_info(inspection_results)')).rows.map((row) => row.name);
    assert.ok(resultColumns.includes('sample_no'));
    const proposalColumns = (await db.query('PRAGMA table_info(mrp_proposals)')).rows.map((row) => row.name);
    assert.ok(proposalColumns.includes('feasible_flag'));
    const v5Tables = await db.query("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('purchase_invoice_holds','purchase_rfqs','purchase_quotes','purchase_contracts','purchase_contract_lines','purchase_requisition_conversions','sales_price_conditions','sales_returns','sales_return_lines','sales_credit_memos','credit_memo_allocations','quality_capas','quality_capa_actions') ORDER BY name");
    assert.equal(v5Tables.rows.length, 13);
    const v5OrderColumns = (await db.query('PRAGMA table_info(sales_orders)')).rows.map((row) => row.name);
    assert.ok(v5OrderColumns.includes('credit_status'));
    assert.ok(v5OrderColumns.includes('credit_reason'));
    const v5LineColumns = (await db.query('PRAGMA table_info(sales_order_lines)')).rows.map((row) => row.name);
    for (const column of ['returned_quantity', 'atp_status', 'atp_confirmed_quantity', 'price_source']) assert.ok(v5LineColumns.includes(column));
    const v5InvoiceColumns = (await db.query('PRAGMA table_info(purchase_invoices)')).rows.map((row) => row.name);
    for (const column of ['supplier_invoice_no', 'subtotal_cents', 'tax_rate', 'tax_amount_cents', 'price_variance_cents']) assert.ok(v5InvoiceColumns.includes(column));
    const v5Accounts = await db.query("SELECT COUNT(*) AS count FROM gl_accounts WHERE account_code IN ('2204','2205','1123','2221','6603')");
    assert.equal(Number(v5Accounts.rows[0].count), 5);
    const v5DocTypes = await db.query("SELECT COUNT(*) AS count FROM finance_document_types WHERE document_type_code IN ('DG','RA','RF','RT')");
    assert.equal(Number(v5DocTypes.rows[0].count), 4);
    const v6CashColumns = (await db.query('PRAGMA table_info(cash_documents)')).rows.map((row) => row.name);
    for (const column of ['refunded_amount_cents', 'refund_of_id']) assert.ok(v6CashColumns.includes(column));
    const v6LotColumns = (await db.query('PRAGMA table_info(inspection_lots)')).rows.map((row) => row.name);
    assert.ok(v6LotColumns.includes('business_date'));
    const v6AllocColumns = (await db.query('PRAGMA table_info(credit_memo_allocations)')).rows.map((row) => row.name);
    for (const column of ['sales_invoice_id', 'allocation_source']) assert.ok(v6AllocColumns.includes(column));
    const v6Indexes = (await db.query("SELECT name, sql FROM sqlite_master WHERE type='index' AND name IN ('uniq_purchase_invoices_supplier_invoice','idx_cash_documents_refund_of','idx_credit_memo_allocations_memo') ORDER BY name")).rows;
    assert.equal(v6Indexes.length, 3);
    assert.match(v6Indexes.find((row) => row.name === 'uniq_purchase_invoices_supplier_invoice').sql, /UNIQUE/i);

    const v7Tables = await db.query("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('warehouse_locations','warehouse_waves','warehouse_tasks','inventory_batches','stock_transfers','cycle_counts','stock_serials','production_operations','production_material_issues','production_scraps','work_calendar','demand_forecasts','atp_reservations','supplier_returns','supplier_return_lines','companies','org_units','ledgers','currencies','exchange_rates','tax_codes','payment_proposals','payment_proposal_lines','bank_statements','bank_statement_lines','fixed_assets','app_users','roles','approval_requests','audit_logs','master_data_versions') ORDER BY name");
    assert.equal(v7Tables.rows.length, 31);
    const v7ItemColumns = (await db.query('PRAGMA table_info(items)')).rows.map((row) => row.name);
    for (const column of ['serial_tracked', 'source_warehouse_id']) assert.ok(v7ItemColumns.includes(column));
    const v7VoucherColumns = (await db.query('PRAGMA table_info(vouchers)')).rows.map((row) => row.name);
    for (const column of ['ledger_id', 'company_id']) assert.ok(v7VoucherColumns.includes(column));
    const v7InvoiceColumns = (await db.query('PRAGMA table_info(sales_invoices)')).rows.map((row) => row.name);
    for (const column of ['subtotal_cents', 'tax_rate', 'tax_amount_cents', 'tax_code_id']) assert.ok(v7InvoiceColumns.includes(column));
    const v7PartyColumns = (await db.query('PRAGMA table_info(customers)')).rows.map((row) => row.name);
    for (const column of ['tax_code_id', 'discount_percent', 'discount_days']) assert.ok(v7PartyColumns.includes(column));
    const v7Indexes = (await db.query("SELECT name, sql FROM sqlite_master WHERE type='index' AND name IN ('idx_exchange_rates_pair','idx_payment_proposals_status','uniq_master_data_versions','idx_audit_logs_created') ORDER BY name")).rows;
    assert.equal(v7Indexes.length, 4);
    assert.match(v7Indexes.find((row) => row.name === 'uniq_master_data_versions').sql, /UNIQUE/i);
    const v7Accounts = await db.query("SELECT COUNT(*) AS count FROM gl_accounts WHERE account_code IN ('1601','1602','2222','6602','6403')");
    assert.equal(Number(v7Accounts.rows[0].count), 5);
    const v7DocTypes = await db.query("SELECT COUNT(*) AS count FROM finance_document_types WHERE document_type_code IN ('DP','AD')");
    assert.equal(Number(v7DocTypes.rows[0].count), 2);
    const v7Seeds = await db.query('SELECT (SELECT COUNT(*) FROM companies) AS companies, (SELECT COUNT(*) FROM ledgers) AS ledgers, (SELECT COUNT(*) FROM currencies) AS currencies, (SELECT COUNT(*) FROM roles) AS roles, (SELECT COUNT(*) FROM app_users) AS users');
    assert.ok(Number(v7Seeds.rows[0].companies) >= 1);
    assert.ok(Number(v7Seeds.rows[0].ledgers) >= 2);
    assert.ok(Number(v7Seeds.rows[0].currencies) >= 3);
    assert.ok(Number(v7Seeds.rows[0].roles) >= 5);
    assert.ok(Number(v7Seeds.rows[0].users) >= 5);

    // ---- V008 (v0.7.0): 11 new tables, 34 new columns, unique indexes, accounts and voucher types ----
    const v8TableNames = ['item_sources','approval_policies','approval_steps','ledger_rules','subcontract_orders','subcontract_order_components','subcontract_receipts','fx_revaluations','purchase_invoice_reversals','packages','package_lines'];
    const v8Tables = await db.query(`SELECT name FROM sqlite_master WHERE type='table' AND name IN (${v8TableNames.map((n) => `'${n}'`).join(',')}) ORDER BY name`);
    assert.equal(v8Tables.rows.length, 11);
    const v8Columns = [
      ['items', ['time_fence_days', 'tax_code_id']],
      ['purchase_orders', ['currency_code', 'exchange_rate', 'company_id']],
      ['sales_orders', ['currency_code', 'exchange_rate', 'company_id']],
      ['production_orders', ['company_id']],
      ['vouchers', ['source_voucher_id']],
      ['purchase_invoices', ['currency_code', 'exchange_rate', 'foreign_amount_cents']],
      ['sales_invoices', ['currency_code', 'exchange_rate', 'foreign_amount_cents']],
      ['sales_invoice_lines', ['tax_code_id', 'tax_rate', 'tax_amount_cents']],
      ['subledger_items', ['exchange_rate']],
      ['mrp_runs', ['forecast_consumption_strategy', 'finite_capacity']],
      ['production_operations', ['scheduled_start_date', 'scheduled_end_date', 'scheduled_minutes']],
      ['approval_requests', ['current_step', 'total_steps']],
      ['app_users', ['company_id', 'data_scope']],
      ['supplier_returns', ['purchase_invoice_id', 'replacement_order_id']],
      ['tax_codes', ['effective_from', 'effective_to']],
      ['demand_forecasts', ['forecast_version']],
    ];
    for (const [table, columns] of v8Columns) {
      const actual = (await db.query(`PRAGMA table_info(${table})`)).rows.map((row) => row.name);
      for (const column of columns) assert.ok(actual.includes(column), `缺少 V008 列 ${table}.${column}`);
    }
    const v8Indexes = (await db.query("SELECT name, sql FROM sqlite_master WHERE type='index' AND name IN ('idx_item_sources_item','idx_approval_steps_request','idx_ledger_rules_source','idx_subcontract_orders_status','uniq_approval_policies_type_step','uniq_fx_revaluations_period','idx_packages_order','idx_purchase_invoice_reversals_invoice') ORDER BY name")).rows;
    assert.equal(v8Indexes.length, 8);
    assert.match(v8Indexes.find((row) => row.name === 'uniq_approval_policies_type_step').sql, /UNIQUE/i);
    assert.match(v8Indexes.find((row) => row.name === 'uniq_fx_revaluations_period').sql, /UNIQUE/i);
    const v8Accounts = await db.query("SELECT COUNT(*) AS count FROM gl_accounts WHERE account_code IN ('6604','2223')");
    assert.equal(Number(v8Accounts.rows[0].count), 2);
    const v8DocTypes = await db.query("SELECT COUNT(*) AS count FROM finance_document_types WHERE document_type_code IN ('FX','SU','SF','RE')");
    assert.equal(Number(v8DocTypes.rows[0].count), 4);
    const v8Mapping = await db.query("SELECT COUNT(*) AS count FROM account_mappings WHERE event_type='SUBCONTRACT_ISSUE'");
    assert.ok(Number(v8Mapping.rows[0].count) >= 2);
    const v8Ledgers = await db.query('SELECT COUNT(*) AS count FROM ledgers');
    assert.ok(Number(v8Ledgers.rows[0].count) >= 2);

    // ---- V009 (v0.8.0): 5 new tables, 42 new columns, 8 indexes, accounts, voucher types and mappings ----
    const v9Tables = await db.query("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('item_groups','approval_delegations','purchase_invoice_reversal_lines','subcontract_returns','shipments') ORDER BY name");
    assert.equal(v9Tables.rows.length, 5);
    const v9Columns = [
      ['warehouse_tasks', ['pick_sequence']],
      ['items', ['item_group_id', 'forecast_consumption_days', 'company_id']],
      ['customers', ['company_id']],
      ['suppliers', ['company_id']],
      ['warehouses', ['company_id']],
      ['bills_of_material', ['company_id']],
      ['product_routings', ['setup_minutes', 'parallel_machines']],
      ['production_operations', ['schedule_locked']],
      ['subcontract_orders', ['settled_flag', 'settled_variance_cents', 'short_closed']],
      ['subcontract_order_components', ['returned_quantity']],
      ['subcontract_receipts', ['inspection_lot_id']],
      ['purchase_invoice_lines', ['tax_code_id', 'tax_rate', 'tax_amount_cents', 'subtotal_cents']],
      ['purchase_invoice_reversals', ['reversal_date', 'red_invoice_no']],
      ['supplier_return_lines', ['reversed_quantity']],
      ['supplier_returns', ['replacement_status', 'replacement_received_quantity']],
      ['approval_policies', ['parallel_group', 'approval_mode', 'condition_json', 'escalate_after_hours', 'escalate_role_code']],
      ['approval_steps', ['parallel_group', 'approval_mode', 'delegated_from', 'escalated_flag']],
      ['app_users', ['org_unit_id']],
      ['item_sources', ['min_transfer_quantity', 'transfer_multiple']],
      ['purchase_orders', ['approval_status']],
      ['sales_orders', ['approval_status']],
      ['fixed_assets', ['impairment_cents', 'revaluation_reserve_cents', 'revalued_cost_cents']],
    ];
    for (const [table, columns] of v9Columns) {
      const actual = (await db.query(`PRAGMA table_info(${table})`)).rows.map((row) => row.name);
      for (const column of columns) assert.ok(actual.includes(column), `缺少 V009 列 ${table}.${column}`);
    }
    const v9Indexes = await db.query("SELECT name, sql FROM sqlite_master WHERE type='index' AND name IN ('idx_approval_delegations_delegate','idx_purchase_invoice_reversal_lines_reversal','idx_subcontract_returns_order','idx_shipments_package','idx_vouchers_company_date','idx_items_company','idx_purchase_orders_company','idx_sales_orders_company') ORDER BY name");
    assert.equal(v9Indexes.rows.length, 8);
    const v9Accounts = await db.query("SELECT COUNT(*) AS count FROM gl_accounts WHERE account_code IN ('1603','2224','4001','6701','2225','6801')");
    assert.equal(Number(v9Accounts.rows[0].count), 6);
    const v9DocTypes = await db.query("SELECT COUNT(*) AS count FROM finance_document_types WHERE document_type_code IN ('CR','SV','IM','RV','ST','IT')");
    assert.equal(Number(v9DocTypes.rows[0].count), 6);
    const v9Mappings = await db.query("SELECT COUNT(DISTINCT event_type) AS count FROM account_mappings WHERE event_type IN ('SUBCONTRACT_RETURN','SUBCONTRACT_SETTLEMENT','ASSET_IMPAIRMENT')");
    assert.equal(Number(v9Mappings.rows[0].count), 3);
    const v9Groups = await db.query('SELECT COUNT(*) AS count FROM item_groups');
    assert.ok(Number(v9Groups.rows[0].count) >= 2);

    // ---- V010 (v0.8.1): 8 new tables, boundary columns, 11 indexes, accounts, voucher types and field policies ----
    const v10TableNames = ['setup_matrices','subcontract_price_tiers','load_plans','shipment_packages','shipment_tracking_events','field_permission_policies','audit_archives','supplier_claims'];
    const v10Tables = await db.query(`SELECT name FROM sqlite_master WHERE type='table' AND name IN (${v10TableNames.map((n) => `'${n}'`).join(',')}) ORDER BY name`);
    assert.equal(v10Tables.rows.length, 8);
    const v10Columns = [
      ['warehouse_locations', ['zone_code', 'pick_order', 'capacity']],
      ['warehouse_waves', ['strategy']],
      ['items', ['setup_group']],
      ['subcontract_orders', ['loss_rate_percent']],
      ['subcontract_order_components', ['loss_quantity']],
      ['companies', ['ownership_percent']],
      ['purchase_orders', ['org_unit_id']],
      ['sales_orders', ['org_unit_id']],
      ['production_orders', ['org_unit_id', 'approval_status']],
      ['production_operations', ['machine_no']],
      ['item_sources', ['transfer_transit_days', 'max_transfer_per_day']],
      ['purchase_invoice_reversals', ['status', 'tax_adjustment_cents', 'voided_at', 'void_voucher_id', 'void_reason', 'updated_at']],
      ['supplier_return_lines', ['replaced_quantity']],
      ['shipments', ['load_plan_id', 'freight_cost_cents', 'freight_settled_flag']],
      ['audit_logs', ['prev_hash', 'entry_hash']],
      ['fixed_assets', ['revaluation_date', 'accumulated_at_revaluation_cents']],
      ['mrp_proposals', ['priority', 'queue_seq']],
    ];
    for (const [table, columns] of v10Columns) {
      const actual = (await db.query(`PRAGMA table_info(${table})`)).rows.map((row) => row.name);
      for (const column of columns) assert.ok(actual.includes(column), `缺少 V010 列 ${table}.${column}`);
    }
    const v10Indexes = (await db.query("SELECT name, sql FROM sqlite_master WHERE type='index' AND name IN ('uniq_setup_matrices','uniq_subcontract_price_tiers','idx_load_plans_status','uniq_shipment_packages','idx_shipment_tracking_events_shipment','idx_field_permission_policies_entity','idx_audit_archives_range','idx_supplier_claims_supplier','idx_purchase_orders_org','idx_sales_orders_org','idx_production_orders_org') ORDER BY name")).rows;
    assert.equal(v10Indexes.length, 11);
    assert.match(v10Indexes.find((row) => row.name === 'uniq_setup_matrices').sql, /UNIQUE/i);
    assert.match(v10Indexes.find((row) => row.name === 'uniq_subcontract_price_tiers').sql, /UNIQUE/i);
    assert.match(v10Indexes.find((row) => row.name === 'uniq_shipment_packages').sql, /UNIQUE/i);
    const v10Accounts = await db.query("SELECT COUNT(*) AS count FROM gl_accounts WHERE account_code IN ('6601','1811','2226')");
    assert.equal(Number(v10Accounts.rows[0].count), 3);
    const v10DocTypes = await db.query("SELECT COUNT(*) AS count FROM finance_document_types WHERE document_type_code IN ('LF','DT')");
    assert.equal(Number(v10DocTypes.rows[0].count), 2);
    const v10Policies = await db.query('SELECT COUNT(*) AS count FROM field_permission_policies');
    assert.equal(Number(v10Policies.rows[0].count), 4);
    // ---- V011 (v0.8.2): work order management — 9 tables, 10 indexes (2 unique), document type WV ----
    const v11TableNames = ['work_orders', 'work_order_operations', 'work_order_components', 'work_order_reports', 'work_order_issues', 'work_order_status_logs', 'work_order_dispositions', 'work_order_receipts', 'work_order_costs'];
    const v11Tables = await db.query(`SELECT name FROM sqlite_master WHERE type='table' AND name IN (${v11TableNames.map((n) => `'${n}'`).join(',')}) ORDER BY name`);
    assert.equal(v11Tables.rows.length, 9);
    const v11Indexes = (await db.query("SELECT name, sql FROM sqlite_master WHERE type='index' AND name IN ('idx_work_orders_status','idx_work_orders_production','idx_work_orders_parent','idx_wo_operations_status','uniq_wo_reports_idem','idx_wo_reports_wo','idx_wo_issues_wo','uniq_wo_costs_wo','idx_wo_receipts_wo','idx_wo_dispositions_wo') ORDER BY name")).rows;
    assert.equal(v11Indexes.length, 10);
    assert.match(v11Indexes.find((row) => row.name === 'uniq_wo_reports_idem').sql, /UNIQUE/i);
    assert.match(v11Indexes.find((row) => row.name === 'uniq_wo_costs_wo').sql, /UNIQUE/i);
    const workOrderColumns = (await db.query('PRAGMA table_info(work_orders)')).rows.map((row) => row.name);
    for (const column of ['work_order_no', 'production_order_id', 'source_type', 'parent_work_order_id', 'status', 'bom_snapshot', 'routing_snapshot', 'release_force_flag', 'short_close_reason']) {
      assert.ok(workOrderColumns.includes(column), `缺少 V011 列 work_orders.${column}`);
    }
    const v11DocTypes = await db.query("SELECT COUNT(*) AS count FROM finance_document_types WHERE document_type_code IN ('WV')");
    assert.equal(Number(v11DocTypes.rows[0].count), 1);
  } finally {
    await closeDatabase();
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});
