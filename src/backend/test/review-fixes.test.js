import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let temporaryDirectory;
let db;
let closeDatabase;
let initializeDatabase;
let operations;
let sales;
let finance;
let purchasing;
let quality;

const today = () => new Date().toISOString().slice(0, 10);
const addDays = (value, days) => {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

let sequence = 0;
const nextCode = (prefix) => `${prefix}-${++sequence}`;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-review-fixes-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  sales = await import('../src/sales.js');
  finance = await import('../src/finance.js');
  purchasing = await import('../src/purchasing.js');
  quality = await import('../src/quality.js');
  await initializeDatabase();
});

after(async () => {
  await closeDatabase();
  await rm(temporaryDirectory, { recursive: true, force: true });
});

async function createFinishedItem(code, standardCost = 10) {
  return operations.createMaster('items', { code, name: `成品${code}`, itemType: 'FINISHED', unit: '件', standardCost });
}

async function createRawItem(code, standardCost = 10) {
  return operations.createMaster('items', { code, name: `原料${code}`, itemType: 'RAW', unit: '件', standardCost });
}

async function createWarehouse(code) {
  return operations.createMaster('warehouses', { code, name: `仓库${code}` });
}

async function createCustomer(code, { creditLimit = 0, paymentDays = 30 } = {}) {
  return operations.createMaster('customers', { code, name: `客户${code}`, creditLimit, paymentDays });
}

async function createSupplier(code, paymentDays = 30) {
  return operations.createMaster('suppliers', { code, name: `供应商${code}`, paymentDays });
}

async function stockIn(itemId, warehouseId, quantity, unitPrice, options = {}) {
  const orderId = await operations.createPurchaseOrder({
    supplierId: 1, warehouseId, expectedDate: today(), lines: [{ itemId, quantity, unitPrice }],
  });
  await operations.receivePurchaseOrder(orderId, null, options);
  return orderId;
}

async function rejectsWith(promise, expectedStatus, expectedCode, messagePattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, expectedCode, `期望业务错误码 ${expectedCode}，实际 ${error.code}: ${error.message}`);
    assert.equal(error.status, expectedStatus);
    if (messagePattern) assert.match(error.message, messagePattern);
    return true;
  });
}

function countOf(rows) {
  return Number(rows[0].count ?? 0);
}

// ---- #1 ATP only counts unrestricted stock --------------------------------------------------------------

test('#1 ATP only counts unrestricted stock and excludes quality and blocked inventory', async () => {
  const itemId = await createFinishedItem(nextCode('FG-ATP'), 10);
  const warehouseId = await createWarehouse(nextCode('WH-ATP'));
  await quality.createInspectionPlan({
    planCode: nextCode('IP-ATP'), planName: 'ATP 检验计划', itemId, effectiveFrom: addDays(today(), -1),
    characteristics: [{ code: 'DIM', name: '尺寸', lowerLimit: 9, upperLimit: 11, sampleSize: 1 }],
  });
  const firstOrderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, expectedDate: today(), lines: [{ itemId, quantity: 10, unitPrice: 10 }] });
  const receipt = await operations.receivePurchaseOrder(firstOrderId);
  assert.equal(receipt.inspectionLots.length, 1);
  const firstLotId = receipt.inspectionLots[0].lotId;
  let balance = (await db.query('SELECT quantity, quality_quantity, blocked_quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=?', [itemId, warehouseId])).rows[0];
  assert.equal(Number(balance.quantity), 0);
  assert.equal(Number(balance.quality_quantity), 10);
  assert.equal(Number(balance.blocked_quantity), 0);

  // All 10 units are still in inspection: ATP must not promise them.
  let atp = await sales.getAtp({ itemId, warehouseId, date: today(), horizonDays: 1 });
  assert.equal(atp.onHand, 0);
  assert.equal(atp.atp, 0);

  const firstLot = await quality.getInspectionLot(firstLotId);
  await quality.recordInspectionResult(firstLotId, { characteristicId: Number(firstLot.characteristics[0].id), measuredValue: 10 });
  await quality.decideInspectionLot(firstLotId, { decision: 'ACCEPT', reason: 'ATP 检查合格放行' });
  atp = await sales.getAtp({ itemId, warehouseId, date: today(), horizonDays: 1 });
  assert.equal(atp.onHand, 10);
  assert.equal(atp.atp, 10);

  // A rejected lot moves to blocked stock and still must not be counted in ATP.
  const secondOrderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, expectedDate: today(), lines: [{ itemId, quantity: 4, unitPrice: 10 }] });
  const secondReceipt = await operations.receivePurchaseOrder(secondOrderId);
  const secondLotId = secondReceipt.inspectionLots[0].lotId;
  atp = await sales.getAtp({ itemId, warehouseId, date: today(), horizonDays: 1 });
  assert.equal(atp.onHand, 10, '质检库存不计入 ATP 现存量');
  assert.equal(atp.atp, 10);
  const secondLot = await quality.getInspectionLot(secondLotId);
  await quality.recordInspectionResult(secondLotId, { characteristicId: Number(secondLot.characteristics[0].id), measuredValue: 50 });
  await quality.decideInspectionLot(secondLotId, { decision: 'REJECT', reason: '尺寸不合格' });
  balance = (await db.query('SELECT quantity, quality_quantity, blocked_quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=?', [itemId, warehouseId])).rows[0];
  assert.equal(Number(balance.quantity), 10);
  assert.equal(Number(balance.quality_quantity), 0);
  assert.equal(Number(balance.blocked_quantity), 4);
  atp = await sales.getAtp({ itemId, warehouseId, date: today(), horizonDays: 1 });
  assert.equal(atp.onHand, 10, '冻结库存不计入 ATP 现存量');
  assert.equal(atp.atp, 10);
});

// ---- #2 credit exposure includes shipped but uninvoiced value ---------------------------------------------

test('#2 credit exposure keeps shipped-but-uninvoiced orders until invoiced', async () => {
  const itemId = await createFinishedItem(nextCode('FG-CR2'), 8);
  const warehouseId = await createWarehouse(nextCode('WH-CR2'));
  const customerId = await createCustomer(nextCode('CUS-CR2'), { creditLimit: 100, paymentDays: 30 });
  await stockIn(itemId, warehouseId, 10, 8);

  const order1 = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 4, unitPrice: 20 }] });
  const created = (await db.query('SELECT credit_status FROM sales_orders WHERE id=?', [order1])).rows[0];
  assert.equal(created.credit_status, 'OK');
  let credit = await sales.getCreditOverview(customerId);
  assert.equal(credit.openArCents, 0);
  assert.equal(credit.orderExposureCents, 8000);
  assert.equal(credit.shippedUninvoicedCents, 0);
  assert.equal(credit.totalExposureCents, 8000);
  assert.equal(credit.availableCents, 2000);

  await operations.deliverSalesOrder(order1);
  credit = await sales.getCreditOverview(customerId);
  assert.equal(credit.openArCents, 0);
  assert.equal(credit.orderExposureCents, 0, '已全部发货后未发货敞口为零');
  assert.equal(credit.shippedUninvoicedCents, 8000, '已发货未开票金额必须继续占用信用敞口');
  assert.equal(credit.totalExposureCents, 8000);
  assert.equal(credit.availableCents, 2000);

  // 3000 new order + 8000 shipped-uninvoiced = 11000 > 10000 limit: must be held.
  const order2 = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 3, unitPrice: 10 }] });
  const held = (await db.query('SELECT credit_status FROM sales_orders WHERE id=?', [order2])).rows[0];
  assert.equal(held.credit_status, 'HOLD');
  credit = await sales.getCreditOverview(customerId);
  assert.equal(credit.shippedUninvoicedCents, 8000);
  assert.equal(credit.orderExposureCents, 3000);
  assert.equal(credit.totalExposureCents, 11000);

  await operations.invoiceSalesOrder(order1);
  credit = await sales.getCreditOverview(customerId);
  assert.equal(credit.openArCents, 8000);
  assert.equal(credit.shippedUninvoicedCents, 0, '开票后已发未开票转为应收账款');
  assert.equal(credit.orderExposureCents, 3000);
  assert.equal(credit.totalExposureCents, 11000, '发货到开票的敞口连续且不下降');

  // Exact credit-limit boundary is allowed; one cent above is held.
  const boundaryCustomer = await createCustomer(nextCode('CUS-CRB'), { creditLimit: 100, paymentDays: 30 });
  const boundaryOrder = await operations.createSalesOrder({ customerId: boundaryCustomer, warehouseId, lines: [{ itemId, quantity: 5, unitPrice: 20 }] });
  assert.equal((await db.query('SELECT credit_status FROM sales_orders WHERE id=?', [boundaryOrder])).rows[0].credit_status, 'OK');
  await operations.deliverSalesOrder(boundaryOrder);
  credit = await sales.getCreditOverview(boundaryCustomer);
  assert.equal(credit.shippedUninvoicedCents, 10000);
  assert.equal(credit.availableCents, 0);
  const overByOneCent = await operations.createSalesOrder({ customerId: boundaryCustomer, warehouseId, lines: [{ itemId, quantity: 1, unitPrice: 0.01 }] });
  assert.equal((await db.query('SELECT credit_status FROM sales_orders WHERE id=?', [overByOneCent])).rows[0].credit_status, 'HOLD');
});

// ---- #3 duplicate subledger lines and aggregate amount boundaries -----------------------------------------

test('#3 cash documents reject duplicate subledger lines and enforce aggregate amount limits', async () => {
  const itemId = await createFinishedItem(nextCode('FG-DUP'), 8);
  const warehouseId = await createWarehouse(nextCode('WH-DUP'));
  const customerId = await createCustomer(nextCode('CUS-DUP'));
  await stockIn(itemId, warehouseId, 10, 8);

  const order1 = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 5, unitPrice: 20 }] });
  await operations.deliverSalesOrder(order1);
  const invoice1 = await operations.invoiceSalesOrder(order1);
  const invoice1Id = (await db.query('SELECT id FROM sales_invoices WHERE invoice_no=?', [invoice1.invoiceNo])).rows[0].id;
  const ar1 = (await db.query("SELECT id FROM subledger_items WHERE party_type='CUSTOMER' AND party_id=? AND document_id=?", [customerId, invoice1Id])).rows[0].id;
  const order2 = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 2, unitPrice: 20 }] });
  await operations.deliverSalesOrder(order2);
  const invoice2 = await operations.invoiceSalesOrder(order2);
  const invoice2Id = (await db.query('SELECT id FROM sales_invoices WHERE invoice_no=?', [invoice2.invoiceNo])).rows[0].id;
  const ar2 = (await db.query("SELECT id FROM subledger_items WHERE party_type='CUSTOMER' AND party_id=? AND document_id=?", [customerId, invoice2Id])).rows[0].id;

  const cashCountBefore = countOf((await db.query('SELECT COUNT(*) AS count FROM cash_documents')).rows);
  const base = { direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerId, bankAccountCode: '1002' };
  // Two lines for the same AR item whose sum exactly equals the open amount are still rejected as duplicates.
  await rejectsWith(finance.createCashDocument({ ...base, items: [{ subledgerItemId: Number(ar1), amount: 50 }, { subledgerItemId: Number(ar1), amount: 50 }] }), 400, 'DUPLICATE_SUBLEDGER_ITEM', /重复/);
  // ... and when the duplicate lines would exceed the open amount, the duplicate error is still stable.
  await rejectsWith(finance.createCashDocument({ ...base, items: [{ subledgerItemId: Number(ar1), amount: 60 }, { subledgerItemId: Number(ar1), amount: 60 }] }), 400, 'DUPLICATE_SUBLEDGER_ITEM', /重复/);
  assert.equal(countOf((await db.query('SELECT COUNT(*) AS count FROM cash_documents')).rows), cashCountBefore);
  assert.equal(Number((await db.query('SELECT open_amount_cents FROM subledger_items WHERE id=?', [ar1])).rows[0].open_amount_cents), 10000);

  const deposit = await finance.createCashDocument({ ...base, unappliedAmount: 50, remark: '预收用于核销边界测试' });
  assert.equal(deposit.unappliedCents, 5000);

  // Duplicate lines are rejected before any balance is touched.
  await rejectsWith(finance.applyUnappliedCash(deposit.cashDocumentId, { items: [{ subledgerItemId: Number(ar1), amount: 10 }, { subledgerItemId: Number(ar1), amount: 10 }] }), 400, 'DUPLICATE_SUBLEDGER_ITEM', /重复/);
  // Distinct items whose aggregate exceeds the unapplied balance are rejected.
  await rejectsWith(finance.applyUnappliedCash(deposit.cashDocumentId, { items: [{ subledgerItemId: Number(ar1), amount: 30 }, { subledgerItemId: Number(ar2), amount: 25 }] }), 400, 'UNAPPLIED_AMOUNT_INSUFFICIENT', /超过未分配余额/);
  assert.equal(Number((await db.query('SELECT unapplied_amount_cents FROM cash_documents WHERE id=?', [deposit.cashDocumentId])).rows[0].unapplied_amount_cents), 5000);
  assert.equal(Number((await db.query('SELECT open_amount_cents FROM subledger_items WHERE id=?', [ar1])).rows[0].open_amount_cents), 10000);
  assert.equal(Number((await db.query('SELECT open_amount_cents FROM subledger_items WHERE id=?', [ar2])).rows[0].open_amount_cents), 4000);

  // Exact aggregate boundary (3000 + 2000 = 5000) succeeds.
  const applied = await finance.applyUnappliedCash(deposit.cashDocumentId, { items: [{ subledgerItemId: Number(ar1), amount: 30 }, { subledgerItemId: Number(ar2), amount: 20 }] });
  assert.equal(applied.appliedCents, 5000);
  assert.equal(applied.remainingUnappliedCents, 0);
  assert.equal(Number((await db.query('SELECT open_amount_cents, status FROM subledger_items WHERE id=?', [ar1])).rows[0].open_amount_cents), 7000);
  assert.equal((await db.query('SELECT status FROM subledger_items WHERE id=?', [ar1])).rows[0].status, 'PARTIAL');
  assert.equal(Number((await db.query('SELECT open_amount_cents, status FROM subledger_items WHERE id=?', [ar2])).rows[0].open_amount_cents), 2000);
  assert.equal((await db.query('SELECT status FROM subledger_items WHERE id=?', [ar2])).rows[0].status, 'PARTIAL');
  assert.equal((await db.query('SELECT status FROM cash_documents WHERE id=?', [deposit.cashDocumentId])).rows[0].status, 'APPLIED');
});

// ---- #4 cumulative partial refunds -----------------------------------------------------------------------

test('#4 partial refunds accumulate and derive status from cumulative refunds and refundable balance', async () => {
  const customerId = await createCustomer(nextCode('CUS-RFD'));
  const base = { direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerId, bankAccountCode: '1002' };
  const deposit = await finance.createCashDocument({ ...base, unappliedAmount: 100, remark: '预收全额退款测试' });
  assert.equal(deposit.unappliedCents, 10000);

  const first = await finance.refundUnappliedCash(deposit.cashDocumentId, { amount: 30 });
  assert.ok(first.refundDocumentNo.startsWith('RFD-'));
  assert.equal(first.refundOfId, deposit.cashDocumentId);
  assert.equal(first.originalCashDocumentNo, deposit.cashDocumentNo);
  assert.equal(first.amountCents, 3000);
  assert.equal(first.refundedTotalCents, 3000);
  assert.equal(first.remainingUnappliedCents, 7000);
  assert.equal(first.originalStatus, 'POSTED');
  const refundRow = (await db.query('SELECT direction, status, amount_cents, unapplied_amount_cents, refunded_amount_cents, refund_of_id, cash_document_no FROM cash_documents WHERE id=?', [first.refundDocumentId])).rows[0];
  assert.equal(refundRow.direction, 'REFUND');
  assert.equal(refundRow.status, 'POSTED');
  assert.equal(Number(refundRow.amount_cents), 3000);
  assert.equal(Number(refundRow.unapplied_amount_cents), 0);
  assert.equal(Number(refundRow.refunded_amount_cents), 0);
  assert.equal(Number(refundRow.refund_of_id), Number(deposit.cashDocumentId));
  assert.match(refundRow.cash_document_no, /^RFD-/);

  await rejectsWith(finance.refundUnappliedCash(deposit.cashDocumentId, { amount: 71 }), 409, 'UNAPPLIED_AMOUNT_INSUFFICIENT', /超过未分配余额/);
  const second = await finance.refundUnappliedCash(deposit.cashDocumentId, { amount: 30 });
  assert.equal(second.refundedTotalCents, 6000);
  assert.equal(second.remainingUnappliedCents, 4000);
  assert.equal(second.originalStatus, 'POSTED', '累计退款 60 未退清前不能标记退款完成');
  let original = (await db.query('SELECT unapplied_amount_cents, refunded_amount_cents, status FROM cash_documents WHERE id=?', [deposit.cashDocumentId])).rows[0];
  assert.equal(Number(original.unapplied_amount_cents), 4000);
  assert.equal(Number(original.refunded_amount_cents), 6000);
  assert.equal(original.status, 'POSTED');

  const third = await finance.refundUnappliedCash(deposit.cashDocumentId, { amount: 40 });
  assert.equal(third.refundedTotalCents, 10000);
  assert.equal(third.remainingUnappliedCents, 0);
  assert.equal(third.originalStatus, 'REFUNDED');
  original = (await db.query('SELECT unapplied_amount_cents, refunded_amount_cents, status FROM cash_documents WHERE id=?', [deposit.cashDocumentId])).rows[0];
  assert.equal(Number(original.unapplied_amount_cents), 0);
  assert.equal(Number(original.refunded_amount_cents), 10000);
  assert.equal(original.status, 'REFUNDED');
  await rejectsWith(finance.refundUnappliedCash(deposit.cashDocumentId, { amount: 1 }), 409, 'UNAPPLIED_AMOUNT_INSUFFICIENT', /超过未分配余额/);
  assert.equal(countOf((await db.query('SELECT COUNT(*) AS count FROM cash_documents WHERE direction=\'REFUND\' AND refund_of_id=?', [deposit.cashDocumentId])).rows), 3);

  // A receipt that was partly applied and partly refunded ends as APPLIED, not REFUNDED.
  const itemId = await createFinishedItem(nextCode('FG-RFD'), 8);
  const warehouseId = await createWarehouse(nextCode('WH-RFD'));
  await stockIn(itemId, warehouseId, 2, 8);
  const orderId = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 2, unitPrice: 20 }] });
  await operations.deliverSalesOrder(orderId);
  const invoice = await operations.invoiceSalesOrder(orderId);
  const invoiceId = (await db.query('SELECT id FROM sales_invoices WHERE invoice_no=?', [invoice.invoiceNo])).rows[0].id;
  const arId = (await db.query("SELECT id FROM subledger_items WHERE party_type='CUSTOMER' AND party_id=? AND document_id=?", [customerId, invoiceId])).rows[0].id;
  const mixed = await finance.createCashDocument({ ...base, items: [{ subledgerItemId: Number(arId), amount: 30 }], unappliedAmount: 70, remark: '部分核销部分预收' });
  assert.equal(mixed.amountCents, 10000);
  assert.equal(mixed.unappliedCents, 7000);
  const mixedRefund = await finance.refundUnappliedCash(mixed.cashDocumentId, { amount: 70 });
  assert.equal(mixedRefund.remainingUnappliedCents, 0);
  assert.equal(mixedRefund.refundedTotalCents, 7000);
  assert.equal(mixedRefund.originalStatus, 'APPLIED');
  const mixedRow = (await db.query('SELECT status, unapplied_amount_cents, refunded_amount_cents FROM cash_documents WHERE id=?', [mixed.cashDocumentId])).rows[0];
  assert.equal(mixedRow.status, 'APPLIED');
  assert.equal(Number(mixedRow.unapplied_amount_cents), 0);
  assert.equal(Number(mixedRow.refunded_amount_cents), 7000);
  const trial = await finance.getTrialBalance();
  assert.equal(trial.balanced, true);
});

// ---- #5 credit memo allocations ---------------------------------------------------------------------------

test('#5 credit memo settles the original invoice first and records explicit allocations for the rest', async () => {
  const itemId = await createFinishedItem(nextCode('FG-CM'), 8);
  const warehouseId = await createWarehouse(nextCode('WH-CM'));
  const customerA = await createCustomer(nextCode('CUS-CMA'));
  const customerB = await createCustomer(nextCode('CUS-CMB'));
  await stockIn(itemId, warehouseId, 20, 8);

  const sell = async (customerId, quantity, unitPrice) => {
    const orderId = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity, unitPrice }] });
    await operations.deliverSalesOrder(orderId);
    const invoice = await operations.invoiceSalesOrder(orderId);
    const invoiceId = Number((await db.query('SELECT id FROM sales_invoices WHERE invoice_no=?', [invoice.invoiceNo])).rows[0].id);
    const arId = Number((await db.query("SELECT id FROM subledger_items WHERE party_type='CUSTOMER' AND party_id=? AND document_id=?", [customerId, invoiceId])).rows[0].id);
    const lineId = Number((await db.query('SELECT id FROM sales_order_lines WHERE order_id=?', [orderId])).rows[0].id);
    return { orderId, invoiceId, invoiceNo: invoice.invoiceNo, arId, lineId };
  };

  const o1 = await sell(customerA, 10, 20);
  await finance.createCashDocument({ direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerA, bankAccountCode: '1002', items: [{ subledgerItemId: o1.arId, amount: 150 }] });
  const o2 = await sell(customerA, 2, 20);
  await finance.createCashDocument({ direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerA, bankAccountCode: '1002', items: [{ subledgerItemId: o2.arId, amount: 35 }] });
  const o3 = await sell(customerA, 3, 20);
  const oB = await sell(customerB, 1, 20);
  assert.equal(Number((await db.query('SELECT open_amount_cents FROM subledger_items WHERE id=?', [o1.arId])).rows[0].open_amount_cents), 5000);
  assert.equal(Number((await db.query('SELECT open_amount_cents FROM subledger_items WHERE id=?', [o2.arId])).rows[0].open_amount_cents), 500);
  assert.equal(Number((await db.query('SELECT open_amount_cents FROM subledger_items WHERE id=?', [o3.arId])).rows[0].open_amount_cents), 6000);

  const salesReturn = await sales.createSalesReturn({ salesOrderId: o1.orderId, lines: [{ lineId: o1.lineId, quantity: 4 }], reason: '质量退货' });
  assert.equal(salesReturn.totalValueCents, 8000);

  const memoCount = async (returnId) => countOf((await db.query('SELECT COUNT(*) AS count FROM sales_credit_memos WHERE return_id=?', [returnId])).rows);
  // Invalid explicit allocations roll back cleanly.
  await rejectsWith(sales.createSalesCreditMemo(salesReturn.returnId, { allocations: [{ subledgerItemId: o3.arId, amount: 10 }, { subledgerItemId: o3.arId, amount: 10 }] }), 400, 'DUPLICATE_ALLOCATION_ITEM', /重复/);
  await rejectsWith(sales.createSalesCreditMemo(salesReturn.returnId, { allocations: [{ subledgerItemId: o3.arId, amount: 35 }] }), 400, 'CREDIT_MEMO_ALLOCATION_EXCEEDS', /余额/);
  await rejectsWith(sales.createSalesCreditMemo(salesReturn.returnId, { allocations: [{ subledgerItemId: o2.arId, amount: 10 }] }), 409, 'ALLOCATION_EXCEEDS_OPEN', /不能超过未清金额/);
  await rejectsWith(sales.createSalesCreditMemo(salesReturn.returnId, { allocations: [{ subledgerItemId: oB.arId, amount: 10 }] }), 400, 'SUBLEDGER_ITEM_NOT_OPEN', /不属于该客户/);
  await rejectsWith(sales.createSalesCreditMemo(salesReturn.returnId, { allocations: [{ subledgerItemId: 999999, amount: 10 }] }), 400, 'SUBLEDGER_ITEM_NOT_OPEN', /不存在/);
  await rejectsWith(sales.createSalesCreditMemo(salesReturn.returnId, { allocations: [{ subledgerItemId: o3.arId, amount: 0 }] }), 400, 'INVALID_ALLOCATION_AMOUNT', /必须大于零/);
  // The original invoice AR is already fully settled by priority allocation, so it cannot be selected again.
  await rejectsWith(sales.createSalesCreditMemo(salesReturn.returnId, { allocations: [{ subledgerItemId: o1.arId, amount: 10 }] }), 400, 'SUBLEDGER_ITEM_NOT_OPEN', /已清账/);
  assert.equal(await memoCount(salesReturn.returnId), 0);
  assert.equal(Number((await db.query('SELECT open_amount_cents FROM subledger_items WHERE id=?', [o1.arId])).rows[0].open_amount_cents), 5000);
  assert.equal(Number((await db.query('SELECT open_amount_cents FROM subledger_items WHERE id=?', [o3.arId])).rows[0].open_amount_cents), 6000);

  // Original invoice covers 5000 of the 8000 memo; the remaining 3000 is explicitly allocated to invoice 3's AR.
  const memo1 = await sales.createSalesCreditMemo(salesReturn.returnId, { allocations: [{ subledgerItemId: o3.arId, amount: 30 }] });
  assert.equal(memo1.amountCents, 8000);
  assert.equal(memo1.appliedCents, 8000);
  assert.equal(memo1.unappliedCents, 0);
  assert.equal(memo1.status, 'APPLIED');
  assert.deepEqual(memo1.allocations, [
    { subledgerItemId: o1.arId, salesInvoiceId: o1.invoiceId, amountCents: 5000, source: 'ORIGINAL_INVOICE' },
    { subledgerItemId: o3.arId, salesInvoiceId: o3.invoiceId, amountCents: 3000, source: 'USER_SELECTED' },
  ]);
  const rows1 = (await db.query('SELECT subledger_item_id, sales_invoice_id, allocation_source, amount_cents FROM credit_memo_allocations WHERE credit_memo_id=? ORDER BY id', [memo1.memoId])).rows;
  assert.deepEqual(rows1.map((row) => [Number(row.subledger_item_id), Number(row.sales_invoice_id), row.allocation_source, Number(row.amount_cents)]), [
    [o1.arId, o1.invoiceId, 'ORIGINAL_INVOICE', 5000],
    [o3.arId, o3.invoiceId, 'USER_SELECTED', 3000],
  ]);
  assert.equal((await db.query('SELECT status, open_amount_cents FROM subledger_items WHERE id=?', [o1.arId])).rows[0].status, 'CLEARED');
  assert.equal(Number((await db.query('SELECT open_amount_cents FROM subledger_items WHERE id=?', [o3.arId])).rows[0].open_amount_cents), 3000);
  assert.equal(Number((await db.query('SELECT open_amount_cents FROM subledger_items WHERE id=?', [o2.arId])).rows[0].open_amount_cents), 500);

  // Second return: original invoice is already cleared and no explicit allocation is given, so the memo stays open.
  const secondReturn = await sales.createSalesReturn({ salesOrderId: o1.orderId, lines: [{ lineId: o1.lineId, quantity: 2 }], reason: '二次退货' });
  const memo2 = await sales.createSalesCreditMemo(secondReturn.returnId, {});
  assert.equal(memo2.amountCents, 4000);
  assert.equal(memo2.appliedCents, 0);
  assert.equal(memo2.unappliedCents, 4000);
  assert.equal(memo2.status, 'OPEN');
  assert.deepEqual(memo2.allocations, []);
  assert.equal(Number((await db.query('SELECT open_amount_cents FROM subledger_items WHERE id=?', [o3.arId])).rows[0].open_amount_cents), 3000, '未指定分配时不能挪用其他应收');

  // Third return with a partial explicit allocation keeps the rest unapplied.
  const thirdReturn = await sales.createSalesReturn({ salesOrderId: o1.orderId, lines: [{ lineId: o1.lineId, quantity: 1 }], reason: '三次退货' });
  const memo3 = await sales.createSalesCreditMemo(thirdReturn.returnId, { allocations: [{ subledgerItemId: o3.arId, amount: 15 }] });
  assert.equal(memo3.amountCents, 2000);
  assert.equal(memo3.appliedCents, 1500);
  assert.equal(memo3.unappliedCents, 500);
  assert.equal(memo3.status, 'PARTIAL');
  assert.deepEqual(memo3.allocations, [{ subledgerItemId: o3.arId, salesInvoiceId: o3.invoiceId, amountCents: 1500, source: 'USER_SELECTED' }]);
  assert.equal(Number((await db.query('SELECT open_amount_cents FROM subledger_items WHERE id=?', [o3.arId])).rows[0].open_amount_cents), 1500);

  const listed = await sales.listCreditMemos();
  const listed1 = listed.find((row) => Number(row.id) === Number(memo1.memoId));
  assert.equal(listed1.allocations.length, 2);
  assert.equal(listed1.allocations[0].invoice_no, o1.invoiceNo);
  assert.equal(listed1.allocations[0].allocation_source, 'ORIGINAL_INVOICE');
  assert.equal(listed1.allocations[1].invoice_no, o3.invoiceNo);
  assert.equal(listed1.allocations[1].allocation_source, 'USER_SELECTED');
  const listed2 = listed.find((row) => Number(row.id) === Number(memo2.memoId));
  assert.equal(listed2.allocations.length, 0);
  const listed3 = listed.find((row) => Number(row.id) === Number(memo3.memoId));
  assert.equal(listed3.allocations.length, 1);
  assert.equal(listed3.allocations[0].invoice_no, o3.invoiceNo);
});

// ---- #6 inspection plan selected by business date ---------------------------------------------------------

const planCharacteristics = [{ code: 'DIM', name: '尺寸', lowerLimit: 9, upperLimit: 11, sampleSize: 1 }];

async function createTwoVersions(itemId, prefix) {
  const v1 = await quality.createInspectionPlan({
    planCode: nextCode(`${prefix}-1`), planName: '版本一', itemId, effectiveFrom: addDays(today(), -20), characteristics: planCharacteristics,
  });
  const v2 = await quality.createInspectionPlan({
    planCode: nextCode(`${prefix}-2`), planName: '版本二', itemId, effectiveFrom: addDays(today(), -5), characteristics: planCharacteristics,
  });
  assert.equal(v1.version, 1);
  assert.equal(v2.version, 2);
  return { v1, v2, beforeSwitch: addDays(today(), -10), onSwitch: addDays(today(), -5), afterSwitch: addDays(today(), -2), beforeAnyPlan: addDays(today(), -25) };
}

test('#6a goods receipt uses its business date to select the effective inspection plan', async () => {
  const itemId = await createFinishedItem(nextCode('FG-BDR'), 10);
  const warehouseId = await createWarehouse(nextCode('WH-BDR'));
  const versions = await createTwoVersions(itemId, 'IP-BDR');

  const po1 = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, expectedDate: today(), lines: [{ itemId, quantity: 2, unitPrice: 10 }] });
  const receipt1 = await operations.receivePurchaseOrder(po1, null, { date: versions.beforeSwitch });
  const lot1 = (await db.query('SELECT plan_id, business_date FROM inspection_lots WHERE id=?', [receipt1.inspectionLots[0].lotId])).rows[0];
  assert.equal(Number(lot1.plan_id), Number(versions.v1.id));
  assert.equal(String(lot1.business_date).slice(0, 10), versions.beforeSwitch);

  const po2 = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, expectedDate: today(), lines: [{ itemId, quantity: 2, unitPrice: 10 }] });
  const receipt2 = await operations.receivePurchaseOrder(po2, null, { date: versions.afterSwitch });
  const lot2 = (await db.query('SELECT plan_id, business_date FROM inspection_lots WHERE id=?', [receipt2.inspectionLots[0].lotId])).rows[0];
  assert.equal(Number(lot2.plan_id), Number(versions.v2.id));
  assert.equal(String(lot2.business_date).slice(0, 10), versions.afterSwitch);

  const po3 = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, expectedDate: today(), lines: [{ itemId, quantity: 1, unitPrice: 10 }] });
  await rejectsWith(operations.receivePurchaseOrder(po3, null, { date: '2026-02-30' }), 400, 'INVALID_RECEIPT_DATE', /日期无效/);
  assert.equal((await db.query('SELECT status FROM purchase_orders WHERE id=?', [po3])).rows[0].status, 'OPEN');
  assert.equal(countOf((await db.query('SELECT COUNT(*) AS count FROM purchase_receipts WHERE purchase_order_id=?', [po3])).rows), 0);

  const po4 = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, expectedDate: today(), lines: [{ itemId, quantity: 1, unitPrice: 10 }] });
  await rejectsWith(operations.receivePurchaseOrder(po4, null, { date: versions.beforeAnyPlan }), 409, 'INSPECTION_PLAN_MISSING', /未配置有效的检验计划/);
  assert.equal((await db.query('SELECT status FROM purchase_orders WHERE id=?', [po4])).rows[0].status, 'OPEN');
  assert.equal((await db.query('SELECT received_quantity FROM purchase_order_lines WHERE order_id=?', [po4])).rows[0].received_quantity, 0);
});

test('#6b production completion uses its business date to select the effective inspection plan', async () => {
  const itemId = await createFinishedItem(nextCode('FG-BDP'), 10);
  const versions = await createTwoVersions(itemId, 'IP-BDP');
  await operations.createMaster('boms', { code: nextCode('BOM-BDP'), outputItemId: itemId, lines: [{ itemId: 1, quantityPerUnit: 1 }] });

  const runCompletion = async (date) => {
    const orderId = await operations.createProductionOrder({ outputItemId: itemId, warehouseId: 1, quantity: 1 });
    await operations.issueProductionOrder(orderId);
    const completed = await operations.completeProductionOrder(orderId, { date });
    assert.equal(completed.completionDate, date);
    assert.ok(completed.inspectionLot?.lotId > 0);
    return (await db.query('SELECT plan_id, business_date FROM inspection_lots WHERE id=?', [completed.inspectionLot.lotId])).rows[0];
  };

  const lot1 = await runCompletion(versions.beforeSwitch);
  assert.equal(Number(lot1.plan_id), Number(versions.v1.id));
  assert.equal(String(lot1.business_date).slice(0, 10), versions.beforeSwitch);
  const lot2 = await runCompletion(versions.afterSwitch);
  assert.equal(Number(lot2.plan_id), Number(versions.v2.id));
  assert.equal(String(lot2.business_date).slice(0, 10), versions.afterSwitch);

  const invalidOrderId = await operations.createProductionOrder({ outputItemId: itemId, warehouseId: 1, quantity: 1 });
  await operations.issueProductionOrder(invalidOrderId);
  const lotCountBefore = countOf((await db.query('SELECT COUNT(*) AS count FROM inspection_lots')).rows);
  await rejectsWith(operations.completeProductionOrder(invalidOrderId, { date: '2026-13-01' }), 400, 'INVALID_COMPLETION_DATE', /日期无效/);
  assert.equal((await db.query('SELECT status FROM production_orders WHERE id=?', [invalidOrderId])).rows[0].status, 'IN_PROGRESS');
  assert.equal(countOf((await db.query('SELECT COUNT(*) AS count FROM inspection_lots')).rows), lotCountBefore);
});

test('#6c sales return uses its business date to select the effective inspection plan', async () => {
  const itemId = await createFinishedItem(nextCode('FG-BDS'), 10);
  const warehouseId = await createWarehouse(nextCode('WH-BDS'));
  const customerId = await createCustomer(nextCode('CUS-BDS'));
  // Stock is received before the inspection plan exists so initial delivery is unrestricted.
  await stockIn(itemId, warehouseId, 5, 8);
  const versions = await createTwoVersions(itemId, 'IP-BDS');
  const orderId = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 5, unitPrice: 20 }] });
  await operations.deliverSalesOrder(orderId);
  await operations.invoiceSalesOrder(orderId);
  const lineId = Number((await db.query('SELECT id FROM sales_order_lines WHERE order_id=?', [orderId])).rows[0].id);

  const firstReturn = await sales.createSalesReturn({ salesOrderId: orderId, lines: [{ lineId, quantity: 1 }], reason: '退货一', returnDate: versions.beforeSwitch });
  assert.equal(firstReturn.returnDate, versions.beforeSwitch);
  assert.equal(firstReturn.inspectionLots.length, 1);
  const returnRow1 = (await db.query('SELECT return_date FROM sales_returns WHERE id=?', [firstReturn.returnId])).rows[0];
  assert.equal(String(returnRow1.return_date).slice(0, 10), versions.beforeSwitch);
  const lot1 = (await db.query('SELECT plan_id, business_date FROM inspection_lots WHERE id=?', [firstReturn.inspectionLots[0].lotId])).rows[0];
  assert.equal(Number(lot1.plan_id), Number(versions.v1.id));
  assert.equal(String(lot1.business_date).slice(0, 10), versions.beforeSwitch);

  const secondReturn = await sales.createSalesReturn({ salesOrderId: orderId, lines: [{ lineId, quantity: 1 }], reason: '退货二', returnDate: versions.afterSwitch });
  assert.equal(secondReturn.returnDate, versions.afterSwitch);
  const lot2 = (await db.query('SELECT plan_id, business_date FROM inspection_lots WHERE id=?', [secondReturn.inspectionLots[0].lotId])).rows[0];
  assert.equal(Number(lot2.plan_id), Number(versions.v2.id));
  assert.equal(String(lot2.business_date).slice(0, 10), versions.afterSwitch);

  await rejectsWith(sales.createSalesReturn({ salesOrderId: orderId, lines: [{ lineId, quantity: 1 }], reason: '非法日期', returnDate: '2026-02-30' }), 400, 'INVALID_RETURN_DATE', /日期无效/);
  assert.equal(countOf((await db.query('SELECT COUNT(*) AS count FROM sales_returns WHERE sales_order_id=?', [orderId])).rows), 2);
});

// ---- #7 duplicate item lines consume ATP sequentially ------------------------------------------------------

test('#7 duplicate item lines in one sales order consume ATP sequentially', async () => {
  const warehouseId = await createWarehouse(nextCode('WH-ATPD'));
  const customerId = await createCustomer(nextCode('CUS-ATPD'));
  const itemA = await createFinishedItem(nextCode('FG-ATPA'), 8);
  const itemB = await createFinishedItem(nextCode('FG-ATPB'), 8);
  await stockIn(itemA, warehouseId, 10, 8);
  await stockIn(itemB, warehouseId, 10, 8);

  const orderA = await operations.createSalesOrder({
    customerId, warehouseId,
    lines: [
      { itemId: itemA, quantity: 6, unitPrice: 10, requestedDate: today() },
      { itemId: itemA, quantity: 6, unitPrice: 10, requestedDate: today() },
    ],
  });
  const linesA = (await sales.listSalesOrderLines(orderA)).lines;
  assert.equal(linesA.length, 2);
  assert.equal(linesA[0].atp_status, 'FULL');
  assert.equal(Number(linesA[0].atp_confirmed_quantity), 6);
  assert.equal(linesA[1].atp_status, 'PARTIAL');
  assert.equal(Number(linesA[1].atp_confirmed_quantity), 4, '第二行只能确认剩余 4 件，不能重复确认同一库存');
  const atpA = await sales.getAtp({ itemId: itemA, warehouseId, date: today(), horizonDays: 1 });
  assert.equal(atpA.demandBefore, 12);
  assert.equal(atpA.atp, -2);

  const orderB = await operations.createSalesOrder({
    customerId, warehouseId,
    lines: [
      { itemId: itemB, quantity: 5, unitPrice: 10, requestedDate: today() },
      { itemId: itemB, quantity: 5, unitPrice: 10, requestedDate: today() },
      { itemId: itemB, quantity: 5, unitPrice: 10, requestedDate: today() },
    ],
  });
  const linesB = (await sales.listSalesOrderLines(orderB)).lines;
  assert.deepEqual(linesB.map((line) => [line.atp_status, Number(line.atp_confirmed_quantity)]), [['FULL', 5], ['FULL', 5], ['NONE', 0]]);
});

// ---- #8 concurrency and duplicate submission protection ----------------------------------------------------

test('#8a concurrent duplicate purchase invoice submission posts only once', async () => {
  const itemId = await createRawItem(nextCode('RM-CI'), 10);
  const warehouseId = await createWarehouse(nextCode('WH-CI'));
  const supplierId = await createSupplier(nextCode('SUP-CI'));
  const orderId = await operations.createPurchaseOrder({ supplierId, warehouseId, lines: [{ itemId, quantity: 5, unitPrice: 10 }] });
  const lineId = Number((await db.query('SELECT id FROM purchase_order_lines WHERE order_id=?', [orderId])).rows[0].id);
  await operations.receivePurchaseOrder(orderId, [{ lineId, quantity: 5 }]);
  const supplierInvoiceNo = nextCode('CONC-INV');
  const payload = { purchaseOrderId: orderId, supplierInvoiceNo, taxRate: 13, lines: [{ lineId, quantity: 5, unitPrice: 10 }] };

  const results = await Promise.allSettled([purchasing.createPurchaseInvoice(payload), purchasing.createPurchaseInvoice(payload)]);
  const fulfilled = results.filter((result) => result.status === 'fulfilled');
  const rejected = results.filter((result) => result.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.code, 'DUPLICATE_SUPPLIER_INVOICE');
  assert.equal(rejected[0].reason.status, 409);
  assert.equal(countOf((await db.query('SELECT COUNT(*) AS count FROM purchase_invoices WHERE supplier_invoice_no=?', [supplierInvoiceNo])).rows), 1);
  const invoiceId = (await db.query('SELECT id FROM purchase_invoices WHERE supplier_invoice_no=?', [supplierInvoiceNo])).rows[0].id;
  assert.equal(countOf((await db.query("SELECT COUNT(*) AS count FROM subledger_items WHERE document_type_code='KR' AND document_id=?", [invoiceId])).rows), 1);
  await rejectsWith(purchasing.createPurchaseInvoice(payload), 409, 'DUPLICATE_SUPPLIER_INVOICE', /已过账/);
  const trial = await finance.getTrialBalance();
  assert.equal(trial.balanced, true);
});

test('#8b concurrent invoice hold decisions post or reject at most once', async () => {
  const itemId = await createRawItem(nextCode('RM-CH'), 10);
  const warehouseId = await createWarehouse(nextCode('WH-CH'));
  const supplierId = await createSupplier(nextCode('SUP-CH'));
  const prepareFrozen = async (supplierInvoiceNo) => {
    const orderId = await operations.createPurchaseOrder({ supplierId, warehouseId, lines: [{ itemId, quantity: 5, unitPrice: 10 }] });
    const lineId = Number((await db.query('SELECT id FROM purchase_order_lines WHERE order_id=?', [orderId])).rows[0].id);
    await operations.receivePurchaseOrder(orderId, [{ lineId, quantity: 5 }]);
    const frozen = await purchasing.createPurchaseInvoice({ purchaseOrderId: orderId, supplierInvoiceNo, lines: [{ lineId, quantity: 5, unitPrice: 12 }] });
    assert.equal(frozen.status, 'FROZEN');
    return frozen.holdId;
  };

  const approveInvoiceNo = nextCode('HOLD-AP');
  const approveHoldId = await prepareFrozen(approveInvoiceNo);
  const approveResults = await Promise.allSettled([
    purchasing.approvePurchaseInvoiceHold(approveHoldId, { note: '并发审批 A' }),
    purchasing.approvePurchaseInvoiceHold(approveHoldId, { note: '并发审批 B' }),
  ]);
  assert.equal(approveResults.filter((result) => result.status === 'fulfilled').length, 1);
  const approveRejected = approveResults.filter((result) => result.status === 'rejected');
  assert.equal(approveRejected.length, 1);
  assert.equal(approveRejected[0].reason.code, 'INVOICE_HOLD_NOT_FROZEN');
  assert.equal(approveRejected[0].reason.status, 409);
  assert.equal(countOf((await db.query('SELECT COUNT(*) AS count FROM purchase_invoices WHERE supplier_invoice_no=?', [approveInvoiceNo])).rows), 1);
  assert.equal((await db.query('SELECT status FROM purchase_invoice_holds WHERE id=?', [approveHoldId])).rows[0].status, 'APPROVED');

  const rejectInvoiceNo = nextCode('HOLD-RJ');
  const rejectHoldId = await prepareFrozen(rejectInvoiceNo);
  const rejectResults = await Promise.allSettled([
    purchasing.rejectPurchaseInvoiceHold(rejectHoldId, { reason: '并发驳回 A' }),
    purchasing.rejectPurchaseInvoiceHold(rejectHoldId, { reason: '并发驳回 B' }),
  ]);
  assert.equal(rejectResults.filter((result) => result.status === 'fulfilled').length, 1);
  const rejectRejected = rejectResults.filter((result) => result.status === 'rejected');
  assert.equal(rejectRejected.length, 1);
  assert.equal(rejectRejected[0].reason.code, 'INVOICE_HOLD_NOT_FROZEN');
  assert.equal(countOf((await db.query('SELECT COUNT(*) AS count FROM purchase_invoices WHERE supplier_invoice_no=?', [rejectInvoiceNo])).rows), 0);
  assert.equal((await db.query('SELECT status FROM purchase_invoice_holds WHERE id=?', [rejectHoldId])).rows[0].status, 'REJECTED');

  const raceInvoiceNo = nextCode('HOLD-RACE');
  const raceHoldId = await prepareFrozen(raceInvoiceNo);
  const raceResults = await Promise.allSettled([
    purchasing.approvePurchaseInvoiceHold(raceHoldId, { note: '并发抢占审批' }),
    purchasing.rejectPurchaseInvoiceHold(raceHoldId, { reason: '并发抢占驳回' }),
  ]);
  assert.equal(raceResults.filter((result) => result.status === 'fulfilled').length, 1);
  const raceRejected = raceResults.filter((result) => result.status === 'rejected');
  assert.equal(raceRejected.length, 1);
  assert.equal(raceRejected[0].reason.code, 'INVOICE_HOLD_NOT_FROZEN');
  const raceHold = (await db.query('SELECT status FROM purchase_invoice_holds WHERE id=?', [raceHoldId])).rows[0];
  assert.ok(['APPROVED', 'REJECTED'].includes(raceHold.status));
  const raceInvoiceCount = countOf((await db.query('SELECT COUNT(*) AS count FROM purchase_invoices WHERE supplier_invoice_no=?', [raceInvoiceNo])).rows);
  assert.equal(raceInvoiceCount, raceHold.status === 'APPROVED' ? 1 : 0);
});

test('#8c concurrent RFQ award and contract call-offs cannot duplicate orders or exceed limits', async () => {
  const itemId = await createRawItem(nextCode('RM-CR'), 10);
  const warehouseId = await createWarehouse(nextCode('WH-CR'));
  const supplierA = await createSupplier(nextCode('SUP-CRA'));
  const supplierB = await createSupplier(nextCode('SUP-CRB'));
  const countPurchaseOrders = async () => countOf((await db.query('SELECT COUNT(*) AS count FROM purchase_orders')).rows);

  const rfq = await purchasing.createRfq({ itemId, warehouseId, quantity: 3, requiredDate: addDays(today(), 5) });
  const quoteA = await purchasing.addQuote(rfq.id, { supplierId: supplierA, unitPrice: 10 });
  const quoteB = await purchasing.addQuote(rfq.id, { supplierId: supplierB, unitPrice: 9 });
  const orderCountBefore = await countPurchaseOrders();
  const awardResults = await Promise.allSettled([
    purchasing.awardQuote(rfq.id, { quoteId: quoteA.id, createOrder: true }),
    purchasing.awardQuote(rfq.id, { quoteId: quoteB.id, createOrder: true }),
  ]);
  const awarded = awardResults.filter((result) => result.status === 'fulfilled');
  const awardRejected = awardResults.filter((result) => result.status === 'rejected');
  assert.equal(awarded.length, 1);
  assert.equal(awardRejected.length, 1);
  assert.equal(awardRejected[0].reason.code, 'RFQ_NOT_OPEN');
  assert.equal(awardRejected[0].reason.status, 409);
  assert.equal(await countPurchaseOrders(), orderCountBefore + 1);
  const rfqRow = (await db.query('SELECT status, awarded_quote_id, purchase_order_id FROM purchase_rfqs WHERE id=?', [rfq.id])).rows[0];
  assert.equal(rfqRow.status, 'AWARDED');
  assert.equal(Number(rfqRow.awarded_quote_id), Number(awarded[0].value.awardedQuoteId));
  assert.ok(rfqRow.purchase_order_id);
  const quotes = (await db.query('SELECT status FROM purchase_quotes WHERE rfq_id=?', [rfq.id])).rows;
  assert.deepEqual(quotes.map((quote) => quote.status).sort(), ['AWARDED', 'REJECTED']);

  const contract = await purchasing.createContract({
    supplierId: supplierA, startDate: addDays(today(), -1), endDate: addDays(today(), 30),
    lines: [{ itemId, unitPrice: 5, maxQuantity: 10 }],
  });
  const contractLineId = Number((await db.query('SELECT id FROM purchase_contract_lines WHERE contract_id=?', [contract.id])).rows[0].id);
  const callPayload = { warehouseId, lines: [{ contractLineId, quantity: 6 }] };
  const callCountBefore = await countPurchaseOrders();
  const callResults = await Promise.allSettled([
    purchasing.createPurchaseOrderFromContract(contract.id, callPayload),
    purchasing.createPurchaseOrderFromContract(contract.id, callPayload),
  ]);
  const called = callResults.filter((result) => result.status === 'fulfilled');
  const callRejected = callResults.filter((result) => result.status === 'rejected');
  assert.equal(called.length, 1);
  assert.equal(callRejected.length, 1);
  assert.equal(callRejected[0].reason.code, 'CONTRACT_QUANTITY_EXCEEDED');
  assert.equal(callRejected[0].reason.status, 409);
  assert.equal(await countPurchaseOrders(), callCountBefore + 1);
  let lineRow = (await db.query('SELECT max_quantity, called_quantity FROM purchase_contract_lines WHERE id=?', [contractLineId])).rows[0];
  assert.equal(Number(lineRow.called_quantity), 6);
  assert.equal((await db.query('SELECT status FROM purchase_contracts WHERE id=?', [contract.id])).rows[0].status, 'ACTIVE');

  const remaining = await purchasing.createPurchaseOrderFromContract(contract.id, { warehouseId, lines: [{ contractLineId, quantity: 4 }] });
  assert.equal(remaining.contractStatus, 'EXHAUSTED');
  lineRow = (await db.query('SELECT max_quantity, called_quantity FROM purchase_contract_lines WHERE id=?', [contractLineId])).rows[0];
  assert.equal(Number(lineRow.called_quantity), 10);
  assert.equal((await db.query('SELECT status FROM purchase_contracts WHERE id=?', [contract.id])).rows[0].status, 'EXHAUSTED');
  await rejectsWith(purchasing.createPurchaseOrderFromContract(contract.id, { warehouseId, lines: [{ contractLineId, quantity: 1 }] }), 409, 'CONTRACT_EXHAUSTED', /已执行完毕|不可用/);
  assert.equal(await countPurchaseOrders(), callCountBefore + 2);
});

test('#8d concurrent cash clearing, unapplied application and refunds never double-clear', async () => {
  const itemId = await createFinishedItem(nextCode('FG-CC'), 8);
  const warehouseId = await createWarehouse(nextCode('WH-CC'));
  const customerId = await createCustomer(nextCode('CUS-CC'));
  await stockIn(itemId, warehouseId, 15, 8);

  const sell = async (quantity, unitPrice) => {
    const orderId = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity, unitPrice }] });
    await operations.deliverSalesOrder(orderId);
    const invoice = await operations.invoiceSalesOrder(orderId);
    const invoiceId = (await db.query('SELECT id FROM sales_invoices WHERE invoice_no=?', [invoice.invoiceNo])).rows[0].id;
    return Number((await db.query("SELECT id FROM subledger_items WHERE party_type='CUSTOMER' AND party_id=? AND document_id=?", [customerId, invoiceId])).rows[0].id);
  };
  const ar1 = await sell(5, 20);
  const ar2 = await sell(1, 20);
  const ar3 = await sell(5, 20);
  const base = { direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerId, bankAccountCode: '1002' };

  // Two concurrent receipts each trying to clear 6000 of a 10000 AR item: only one may succeed.
  const receiptResults = await Promise.allSettled([
    finance.createCashDocument({ ...base, items: [{ subledgerItemId: ar1, amount: 60 }] }),
    finance.createCashDocument({ ...base, items: [{ subledgerItemId: ar1, amount: 60 }] }),
  ]);
  assert.equal(receiptResults.filter((result) => result.status === 'fulfilled').length, 1);
  const receiptRejected = receiptResults.filter((result) => result.status === 'rejected');
  assert.equal(receiptRejected.length, 1);
  assert.equal(receiptRejected[0].reason.code, 'CLEARING_AMOUNT_INVALID');
  assert.equal(receiptRejected[0].reason.status, 400);
  assert.equal(Number((await db.query('SELECT open_amount_cents, status FROM subledger_items WHERE id=?', [ar1])).rows[0].open_amount_cents), 4000);
  assert.equal((await db.query('SELECT status FROM subledger_items WHERE id=?', [ar1])).rows[0].status, 'PARTIAL');
  assert.equal(countOf((await db.query('SELECT COUNT(*) AS count FROM subledger_clearings WHERE subledger_item_id=?', [ar1])).rows), 1);
  assert.equal(Number((await db.query('SELECT SUM(amount_cents) AS sum FROM subledger_clearings WHERE subledger_item_id=?', [ar1])).rows[0].sum), 6000);

  // Two different unapplied receipts concurrently applied to the same AR item.
  const deposit1 = await finance.createCashDocument({ ...base, unappliedAmount: 70 });
  const deposit2 = await finance.createCashDocument({ ...base, unappliedAmount: 70 });
  const applyResults = await Promise.allSettled([
    finance.applyUnappliedCash(deposit1.cashDocumentId, { items: [{ subledgerItemId: ar3, amount: 60 }] }),
    finance.applyUnappliedCash(deposit2.cashDocumentId, { items: [{ subledgerItemId: ar3, amount: 60 }] }),
  ]);
  assert.equal(applyResults.filter((result) => result.status === 'fulfilled').length, 1);
  const applyRejected = applyResults.filter((result) => result.status === 'rejected');
  assert.equal(applyRejected.length, 1);
  assert.equal(applyRejected[0].reason.code, 'CLEARING_AMOUNT_INVALID');
  assert.equal(Number((await db.query('SELECT open_amount_cents FROM subledger_items WHERE id=?', [ar3])).rows[0].open_amount_cents), 4000);
  assert.equal(countOf((await db.query('SELECT COUNT(*) AS count FROM subledger_clearings WHERE subledger_item_id=?', [ar3])).rows), 1);
  assert.equal(Number((await db.query('SELECT SUM(unapplied_amount_cents) AS sum FROM cash_documents WHERE id IN (?,?)', [deposit1.cashDocumentId, deposit2.cashDocumentId])).rows[0].sum), 8000);

  // Two concurrent applications of the same unapplied receipt to the same item.
  const deposit3 = await finance.createCashDocument({ ...base, unappliedAmount: 30 });
  const duplicateApplyResults = await Promise.allSettled([
    finance.applyUnappliedCash(deposit3.cashDocumentId, { items: [{ subledgerItemId: ar1, amount: 10 }] }),
    finance.applyUnappliedCash(deposit3.cashDocumentId, { items: [{ subledgerItemId: ar1, amount: 10 }] }),
  ]);
  assert.equal(duplicateApplyResults.filter((result) => result.status === 'fulfilled').length, 1);
  const duplicateApplyRejected = duplicateApplyResults.filter((result) => result.status === 'rejected');
  assert.equal(duplicateApplyRejected.length, 1);
  assert.equal(duplicateApplyRejected[0].reason.code, 'CASH_ALREADY_APPLIED_TO_ITEM');
  assert.equal(duplicateApplyRejected[0].reason.status, 409);
  assert.equal(Number((await db.query('SELECT open_amount_cents FROM subledger_items WHERE id=?', [ar1])).rows[0].open_amount_cents), 3000);
  assert.equal(countOf((await db.query('SELECT COUNT(*) AS count FROM subledger_clearings WHERE cash_document_id=?', [deposit3.cashDocumentId])).rows), 1);
  assert.equal(Number((await db.query('SELECT unapplied_amount_cents FROM cash_documents WHERE id=?', [deposit3.cashDocumentId])).rows[0].unapplied_amount_cents), 2000);

  // Two concurrent refunds of the same unapplied receipt.
  const deposit4 = await finance.createCashDocument({ ...base, unappliedAmount: 50 });
  const refundResults = await Promise.allSettled([
    finance.refundUnappliedCash(deposit4.cashDocumentId, { amount: 30 }),
    finance.refundUnappliedCash(deposit4.cashDocumentId, { amount: 30 }),
  ]);
  assert.equal(refundResults.filter((result) => result.status === 'fulfilled').length, 1);
  const refundRejected = refundResults.filter((result) => result.status === 'rejected');
  assert.equal(refundRejected.length, 1);
  assert.equal(refundRejected[0].reason.code, 'UNAPPLIED_AMOUNT_INSUFFICIENT');
  assert.equal(refundRejected[0].reason.status, 409);
  const deposit4Row = (await db.query('SELECT unapplied_amount_cents, refunded_amount_cents, status FROM cash_documents WHERE id=?', [deposit4.cashDocumentId])).rows[0];
  assert.equal(Number(deposit4Row.unapplied_amount_cents), 2000);
  assert.equal(Number(deposit4Row.refunded_amount_cents), 3000);
  assert.equal(deposit4Row.status, 'POSTED');
  assert.equal(countOf((await db.query("SELECT COUNT(*) AS count FROM cash_documents WHERE direction='REFUND' AND refund_of_id=?", [deposit4.cashDocumentId])).rows), 1);
  assert.equal(Number((await db.query('SELECT open_amount_cents FROM subledger_items WHERE id=?', [ar2])).rows[0].open_amount_cents), 2000);
  const trial = await finance.getTrialBalance();
  assert.equal(trial.balanced, true);
});

// ---- #9 boundary validation before persistence -------------------------------------------------------------

function expectValidationError(parse, schema, payload, field, messagePattern) {
  assert.throws(() => parse(schema, payload), (error) => {
    assert.equal(error.status, 400);
    assert.equal(error.code, 'VALIDATION_ERROR');
    const issue = error.details.find((entry) => entry.field === field || String(entry.field).startsWith(`${field}.`));
    assert.ok(issue, `期望字段 ${field} 校验失败，实际 ${JSON.stringify(error.details)}`);
    if (messagePattern) assert.match(issue.message, messagePattern);
    return true;
  });
}

test('#9 numeric and date boundary validation rejects illegal values before persistence', async () => {
  const itemId = await createRawItem(nextCode('RM-BND'), 10);
  const warehouseId = await createWarehouse(nextCode('WH-BND'));
  const supplierId = await createSupplier(nextCode('SUP-BND'));
  const customerId = await createCustomer(nextCode('CUS-BND'));

  const orderId = await operations.createPurchaseOrder({ supplierId, warehouseId, lines: [{ itemId, quantity: 5, unitPrice: 10 }] });
  const lineId = Number((await db.query('SELECT id FROM purchase_order_lines WHERE order_id=?', [orderId])).rows[0].id);
  await operations.receivePurchaseOrder(orderId, [{ lineId, quantity: 5 }]);
  const invoiceBase = { purchaseOrderId: orderId, lines: [{ lineId, quantity: 1, unitPrice: 10 }] };
  const invoiceCountBefore = countOf((await db.query('SELECT COUNT(*) AS count FROM purchase_invoices')).rows);
  const holdCountBefore = countOf((await db.query('SELECT COUNT(*) AS count FROM purchase_invoice_holds')).rows);

  await rejectsWith(purchasing.createPurchaseInvoice({ ...invoiceBase, taxRate: -1 }), 400, 'INVALID_TAX_RATE', /税率/);
  await rejectsWith(purchasing.createPurchaseInvoice({ ...invoiceBase, taxRate: 100.01 }), 400, 'INVALID_TAX_RATE', /税率/);
  await rejectsWith(purchasing.createPurchaseInvoice({ ...invoiceBase, taxRate: Number.NaN }), 400, 'INVALID_TAX_RATE', /税率/);
  await rejectsWith(purchasing.createPurchaseInvoice({ ...invoiceBase, taxRate: 'abc' }), 400, 'INVALID_TAX_RATE', /税率/);
  await rejectsWith(purchasing.createPurchaseInvoice({ ...invoiceBase, tolerancePercent: -1 }), 400, 'INVALID_TOLERANCE_PERCENT', /容差/);
  await rejectsWith(purchasing.createPurchaseInvoice({ ...invoiceBase, tolerancePercent: 101 }), 400, 'INVALID_TOLERANCE_PERCENT', /容差/);
  await rejectsWith(purchasing.createPurchaseInvoice({ ...invoiceBase, invoiceDate: '2026-02-30' }), 400, 'INVALID_INVOICE_DATE', /日期无效/);
  await rejectsWith(purchasing.createPurchaseInvoice({ ...invoiceBase, invoiceDate: '2026-13-01' }), 400, 'INVALID_INVOICE_DATE', /日期无效/);
  await rejectsWith(purchasing.createPurchaseInvoice({ ...invoiceBase, supplierInvoiceNo: 123 }), 400, 'INVALID_SUPPLIER_INVOICE_NO', /供应商发票号/);
  await rejectsWith(purchasing.createPurchaseInvoice({ ...invoiceBase, supplierInvoiceNo: 'X'.repeat(65) }), 400, 'INVALID_SUPPLIER_INVOICE_NO', /供应商发票号/);
  await rejectsWith(purchasing.createPurchaseInvoice({ purchaseOrderId: orderId, lines: [{ lineId, quantity: 1, unitPrice: -1 }] }), 400, 'INVALID_UNIT_PRICE', /发票单价/);
  await rejectsWith(purchasing.createPurchaseInvoice({ purchaseOrderId: orderId, lines: [{ lineId, quantity: 1, unitPrice: Number.NaN }] }), 400, 'INVALID_UNIT_PRICE', /发票单价/);
  assert.equal(countOf((await db.query('SELECT COUNT(*) AS count FROM purchase_invoices')).rows), invoiceCountBefore);
  assert.equal(countOf((await db.query('SELECT COUNT(*) AS count FROM purchase_invoice_holds')).rows), holdCountBefore);
  assert.equal(countOf((await db.query('SELECT COUNT(*) AS count FROM purchase_invoice_lines WHERE purchase_order_line_id=?', [lineId])).rows), 0);

  // Inclusive upper boundaries (taxRate 100 / tolerancePercent 0 / equal price) are accepted.
  const secondOrder = await operations.createPurchaseOrder({ supplierId, warehouseId, lines: [{ itemId, quantity: 1, unitPrice: 10 }] });
  const secondLineId = Number((await db.query('SELECT id FROM purchase_order_lines WHERE order_id=?', [secondOrder])).rows[0].id);
  await operations.receivePurchaseOrder(secondOrder, [{ lineId: secondLineId, quantity: 1 }]);
  const boundaryInvoice = await purchasing.createPurchaseInvoice({
    purchaseOrderId: secondOrder, supplierInvoiceNo: nextCode('BND-INV'), taxRate: 100, tolerancePercent: 0,
    invoiceDate: today(), lines: [{ lineId: secondLineId, quantity: 1, unitPrice: 10 }],
  });
  assert.equal(boundaryInvoice.status, 'POSTED');
  assert.equal(boundaryInvoice.subtotalCents, 1000);
  assert.equal(boundaryInvoice.taxAmountCents, 1000);
  assert.equal(boundaryInvoice.amountCents, 2000);

  // Sales price condition numeric/date boundaries.
  const priceConditionCountBefore = countOf((await db.query('SELECT COUNT(*) AS count FROM sales_price_conditions')).rows);
  await rejectsWith(sales.createSalesPriceCondition({ itemId, unitPrice: 10, validFrom: '2026-02-30' }), 400, 'INVALID_PRICE_DATE', /日期无效/);
  await rejectsWith(sales.createSalesPriceCondition({ itemId, unitPrice: 10, validTo: '2026-13-01' }), 400, 'INVALID_PRICE_DATE', /日期无效/);
  await rejectsWith(sales.createSalesPriceCondition({ itemId, unitPrice: 10, validFrom: '2026-12-10', validTo: '2026-12-09' }), 400, 'INVALID_PRICE_PERIOD', /不能早于生效日期/);
  await rejectsWith(sales.createSalesPriceCondition({ itemId, unitPrice: -1 }), 400, 'INVALID_UNIT_PRICE', /销售单价/);
  await rejectsWith(sales.createSalesPriceCondition({ itemId, unitPrice: Number.NaN }), 400, 'INVALID_UNIT_PRICE', /销售单价/);
  await rejectsWith(sales.createSalesPriceCondition({ itemId, unitPrice: 10, minQuantity: -1 }), 400, 'INVALID_MIN_QUANTITY', /最小数量/);
  assert.equal(countOf((await db.query('SELECT COUNT(*) AS count FROM sales_price_conditions')).rows), priceConditionCountBefore);
  const boundaryCondition = await sales.createSalesPriceCondition({ itemId, unitPrice: 0, minQuantity: 0, validFrom: today(), validTo: today() });
  assert.ok(boundaryCondition.id > 0);
  assert.equal(Number((await db.query('SELECT unit_price_cents FROM sales_price_conditions WHERE id=?', [boundaryCondition.id])).rows[0].unit_price_cents), 0);

  // RFQ quote and contract date boundaries.
  await rejectsWith(purchasing.createRfq({ itemId, warehouseId, quantity: 1, requiredDate: '2026-02-30' }), 400, 'INVALID_RFQ_DATE', /日期无效/);
  const rfq = await purchasing.createRfq({ itemId, warehouseId, quantity: 1, requiredDate: today() });
  await rejectsWith(purchasing.addQuote(rfq.id, { supplierId, unitPrice: 5, validUntil: '2026-13-01' }), 400, 'INVALID_QUOTE_DATE', /YYYY-MM-DD/);
  const contractCountBefore = countOf((await db.query('SELECT COUNT(*) AS count FROM purchase_contracts')).rows);
  await rejectsWith(purchasing.createContract({ supplierId, startDate: '2026-02-30', endDate: today(), lines: [{ itemId, unitPrice: 5, maxQuantity: 1 }] }), 400, 'INVALID_CONTRACT_DATE', /日期无效/);
  await rejectsWith(purchasing.createContract({ supplierId, startDate: today(), endDate: '2026-13-01', lines: [{ itemId, unitPrice: 5, maxQuantity: 1 }] }), 400, 'INVALID_CONTRACT_DATE', /日期无效/);
  await rejectsWith(purchasing.createContract({ supplierId, startDate: today(), endDate: addDays(today(), -1), lines: [{ itemId, unitPrice: 5, maxQuantity: 1 }] }), 400, 'INVALID_CONTRACT_PERIOD', /不能早于开始日期/);
  await rejectsWith(purchasing.createContract({ supplierId, startDate: today(), endDate: addDays(today(), 5), lines: [{ itemId, unitPrice: -1, maxQuantity: 1 }] }), 400, 'INVALID_UNIT_PRICE', /合同单价/);
  await rejectsWith(purchasing.createContract({ supplierId, startDate: today(), endDate: addDays(today(), 5), lines: [{ itemId, unitPrice: Number.NaN, maxQuantity: 1 }] }), 400, 'INVALID_UNIT_PRICE', /合同单价/);
  assert.equal(countOf((await db.query('SELECT COUNT(*) AS count FROM purchase_contracts')).rows), contractCountBefore);

  // Cash document and unapplied application/refund date boundaries.
  const cashBase = { direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerId, bankAccountCode: '1002' };
  const cashCountBefore = countOf((await db.query('SELECT COUNT(*) AS count FROM cash_documents')).rows);
  await rejectsWith(finance.createCashDocument({ ...cashBase, unappliedAmount: 10, transactionDate: '2026-02-30' }), 400, 'INVALID_TRANSACTION_DATE', /日期无效/);
  await rejectsWith(finance.createCashDocument({ ...cashBase, unappliedAmount: -1 }), 400, 'CASH_AMOUNT_INVALID', /不能为负数/);
  assert.equal(countOf((await db.query('SELECT COUNT(*) AS count FROM cash_documents')).rows), cashCountBefore);
  const deposit = await finance.createCashDocument({ ...cashBase, unappliedAmount: 10 });
  await rejectsWith(finance.applyUnappliedCash(deposit.cashDocumentId, { transactionDate: '2026-02-30', items: [{ subledgerItemId: 999999, amount: 1 }] }), 400, 'INVALID_TRANSACTION_DATE', /日期无效/);
  await rejectsWith(finance.refundUnappliedCash(deposit.cashDocumentId, { amount: 1, transactionDate: '2026-13-01' }), 400, 'INVALID_TRANSACTION_DATE', /日期无效/);
  assert.equal(Number((await db.query('SELECT unapplied_amount_cents FROM cash_documents WHERE id=?', [deposit.cashDocumentId])).rows[0].unapplied_amount_cents), 1000);

  // HTTP-facing zod schemas reject the same illegal values with stable 400 VALIDATION_ERROR.
  const { parse, orderSchemas } = await import('../src/validation.js');
  expectValidationError(parse, orderSchemas.purchaseInvoice, { purchaseOrderId: 1, taxRate: 101 }, 'taxRate');
  expectValidationError(parse, orderSchemas.purchaseInvoice, { purchaseOrderId: 1, tolerancePercent: -1 }, 'tolerancePercent');
  expectValidationError(parse, orderSchemas.purchaseInvoice, { purchaseOrderId: 1, invoiceDate: '2026-02-30' }, 'invoiceDate', /日期无效/);
  expectValidationError(parse, orderSchemas.purchaseInvoice, { purchaseOrderId: 1, supplierInvoiceNo: 'X'.repeat(65) }, 'supplierInvoiceNo');
  expectValidationError(parse, orderSchemas.priceCondition, { itemId: 1, unitPrice: -1 }, 'unitPrice');
  expectValidationError(parse, orderSchemas.priceCondition, { itemId: 1, unitPrice: 10, validFrom: '2026-02-30' }, 'validFrom', /日期无效/);
  expectValidationError(parse, orderSchemas.priceCondition, { itemId: 1, unitPrice: 10, validFrom: '2026-12-10', validTo: '2026-12-09' }, 'validTo', /不能早于生效日期/);
  expectValidationError(parse, orderSchemas.cashDocument, { ...cashBase, unappliedAmount: 10, transactionDate: '2026-02-30' }, 'transactionDate', /日期无效/);
  expectValidationError(parse, orderSchemas.productionComplete, { date: '2026-02-30' }, 'date', /日期无效/);
  expectValidationError(parse, orderSchemas.execution, { date: '2026-13-01' }, 'date', /日期无效/);
  expectValidationError(parse, orderSchemas.salesReturn, { salesOrderId: 1, reason: '测试', lines: [{ lineId: 1, quantity: 1 }], returnDate: '2026-02-30' }, 'returnDate', /日期无效/);
  expectValidationError(parse, orderSchemas.quote, { supplierId: 1, unitPrice: 5, validUntil: '2026-02-30' }, 'validUntil', /日期无效/);
  expectValidationError(parse, orderSchemas.creditMemo, { allocations: [{ subledgerItemId: 1, amount: -1 }] }, 'allocations.0.amount');
  expectValidationError(parse, orderSchemas.contract, { supplierId: 1, startDate: today(), endDate: addDays(today(), -1), lines: [{ itemId: 1, unitPrice: 5, maxQuantity: 1 }] }, 'endDate', /不能早于开始日期/);
  assert.equal(parse(orderSchemas.purchaseInvoice, { purchaseOrderId: 1, taxRate: 0, tolerancePercent: 100, invoiceDate: today() }).taxRate, 0);
  assert.equal(parse(orderSchemas.priceCondition, { itemId: 1, unitPrice: 1000000, validFrom: today(), validTo: today() }).unitPrice, 1000000);
});
