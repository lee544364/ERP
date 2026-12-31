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

  await database.initializeDatabase();
  const migrations = await db.query('SELECT version FROM schema_migrations ORDER BY version');
  const versions = migrations.rows.map((row) => row.version);
  for (const version of ['V001', 'V002', 'V003', 'V004', 'V005', 'V006', 'V007']) assert.ok(versions.includes(version), `缺少迁移 ${version}`);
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

  const period = acceptedDate().slice(0, 7);
  const trial = await finance.getTrialBalance(period);
  assert.equal(trial.balanced, true);
});

function acceptedDate() {
  return new Date().toISOString().slice(0, 10);
}
