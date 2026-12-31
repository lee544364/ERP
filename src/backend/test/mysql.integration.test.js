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
  const purchasing = await import('../src/purchasing.js');
  const sales = await import('../src/sales.js');

  await database.initializeDatabase();
  const migrations = await db.query('SELECT version FROM schema_migrations ORDER BY version');
  const versions = migrations.rows.map((row) => row.version);
  for (const version of ['V001', 'V002', 'V003', 'V004', 'V005', 'V006']) assert.ok(versions.includes(version), `缺少迁移 ${version}`);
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

  const period = acceptedDate().slice(0, 7);
  const trial = await finance.getTrialBalance(period);
  assert.equal(trial.balanced, true);
});

function acceptedDate() {
  return new Date().toISOString().slice(0, 10);
}
