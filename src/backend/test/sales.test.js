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

const today = () => new Date().toISOString().slice(0, 10);
const addDays = (value, days) => {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-sales-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  sales = await import('../src/sales.js');
  finance = await import('../src/finance.js');
  await initializeDatabase();
});

after(async () => {
  await closeDatabase();
  await rm(temporaryDirectory, { recursive: true, force: true });
});

async function createFinishedItem(code, standardCost = 10) {
  return operations.createMaster('items', { code, name: `成品${code}`, itemType: 'FINISHED', unit: '件', standardCost });
}

async function createCustomer(code, { creditLimit = 0, paymentDays = 30 } = {}) {
  return operations.createMaster('customers', { code, name: `客户${code}`, creditLimit, paymentDays });
}

async function createWarehouse(code) {
  return operations.createMaster('warehouses', { code, name: `仓库${code}` });
}

async function stockIn(itemId, warehouseId, quantity, unitPrice) {
  const orderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, expectedDate: today(), lines: [{ itemId, quantity, unitPrice }] });
  await operations.receivePurchaseOrder(orderId);
  return orderId;
}

test('ATP considers open supply/demand and sales orders resolve price conditions and ATP status', async () => {
  const itemId = await createFinishedItem('FG-ATP', 10);
  const warehouseId = await createWarehouse('WH-ATP');
  const customerId = await createCustomer('CUS-ATP');
  await operations.createPurchaseOrder({ supplierId: 1, warehouseId, expectedDate: today(), lines: [{ itemId, quantity: 10, unitPrice: 8 }] });

  const atp = await sales.getAtp({ itemId, warehouseId, date: today(), horizonDays: 3 });
  assert.equal(atp.atp, 10);
  assert.equal(atp.onHand, 0);
  assert.equal(atp.supplyBefore, 10);
  assert.equal(atp.demandBefore, 0);
  assert.equal(atp.byDate.length, 3);
  assert.equal(atp.byDate[0].date, today());

  await assert.rejects(operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 4 }] }), /未找到有效销售价格条件/);

  const general = await sales.createSalesPriceCondition({ itemId, unitPrice: 30, minQuantity: 0, validFrom: addDays(today(), -1), validTo: addDays(today(), 10) });
  assert.ok(general.id > 0);
  const orderA = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 4 }] });
  const detailA = await sales.listSalesOrderLines(orderA);
  assert.equal(Number(detailA.lines[0].unit_price_cents), 3000);
  assert.equal(detailA.lines[0].price_source, 'CONDITION');
  assert.equal(detailA.lines[0].atp_status, 'FULL');
  assert.equal(Number(detailA.lines[0].atp_confirmed_quantity), 4);
  assert.equal(Number(detailA.lines[0].open_quantity), 4);

  await sales.createSalesPriceCondition({ itemId, customerId, unitPrice: 25, minQuantity: 5, validFrom: addDays(today(), -1), validTo: addDays(today(), 10) });
  const orderB = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 5 }] });
  const detailB = await sales.listSalesOrderLines(orderB);
  assert.equal(Number(detailB.lines[0].unit_price_cents), 2500, '客户专属且数量匹配的条件优先');
  assert.equal(detailB.lines[0].atp_status, 'FULL');
  assert.equal(Number(detailB.lines[0].atp_confirmed_quantity), 5);

  // Supply 10, demand 4 + 5 already promised, so only 1 unit can be confirmed for a new order of 10.
  const orderC = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 10 }] });
  const detailC = await sales.listSalesOrderLines(orderC);
  assert.equal(Number(detailC.lines[0].unit_price_cents), 2500);
  assert.equal(detailC.lines[0].atp_status, 'PARTIAL');
  assert.equal(Number(detailC.lines[0].atp_confirmed_quantity), 1);

  // Manual pricing bypasses conditions and is flagged as such.
  const orderD = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 1, unitPrice: 99 }] });
  const detailD = await sales.listSalesOrderLines(orderD);
  assert.equal(Number(detailD.lines[0].unit_price_cents), 9900);
  assert.equal(detailD.lines[0].price_source, 'MANUAL');

  const after = await sales.getAtp({ itemId, warehouseId, date: today(), horizonDays: 1 });
  assert.equal(after.atp, -10);
  assert.equal(after.demandBefore, 20);
  const conditions = await sales.listSalesPriceConditions();
  assert.equal(conditions.filter((condition) => Number(condition.item_id) === Number(itemId)).length, 2);
  await assert.rejects(sales.createSalesPriceCondition({ itemId, unitPrice: 10, validFrom: addDays(today(), 1), validTo: today() }), /不能早于生效日期/);
});

test('credit limit freezes new orders and delivery until a credit manager releases the hold', async () => {
  const itemId = await createFinishedItem('FG-CR', 10);
  const warehouseId = await createWarehouse('WH-CR');
  const customerId = await createCustomer('CUS-CR', { creditLimit: 50, paymentDays: 45 });
  const unlimitedCustomer = await createCustomer('CUS-UNL', { creditLimit: 0 });
  await stockIn(itemId, warehouseId, 10, 10);

  const orderId = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 2, unitPrice: 30 }] });
  const order = (await db.query('SELECT * FROM sales_orders WHERE id=?', [orderId])).rows[0];
  assert.equal(order.credit_status, 'HOLD');
  assert.match(order.credit_reason, /超出信用额度/);

  const credit = await sales.getCreditOverview(customerId);
  assert.equal(credit.limited, true);
  assert.equal(credit.creditLimitCents, 5000);
  assert.equal(credit.orderExposureCents, 6000);
  assert.equal(credit.totalExposureCents, 6000);
  assert.equal(credit.availableCents, 0);
  assert.equal(credit.paymentDays, 45);

  await assert.rejects(operations.deliverSalesOrder(orderId), /信用冻结/);
  const release = await sales.releaseCreditHold(orderId, { reason: '战略客户特批', approvedBy: '信用主管' });
  assert.equal(release.creditStatus, 'RELEASED');
  assert.match(release.reason, /批准人：信用主管/);
  const again = await sales.releaseCreditHold(orderId, {});
  assert.equal(again.existing, true);
  assert.equal(again.creditStatus, 'RELEASED');

  const delivery = await operations.deliverSalesOrder(orderId);
  assert.equal(delivery.status, 'COMPLETED');
  const invoice = await operations.invoiceSalesOrder(orderId);
  assert.equal(invoice.amountCents, 6000);
  const ar = (await db.query("SELECT * FROM subledger_items WHERE party_type='CUSTOMER' AND party_id=? AND document_id=?", [customerId, (await db.query('SELECT id FROM sales_invoices WHERE invoice_no=?', [invoice.invoiceNo])).rows[0].id])).rows[0];
  assert.equal(Number(ar.open_amount_cents), 6000);
  assert.equal(ar.due_date, addDays(today(), 45));

  // Open AR already exceeds the limit, so any new order is held as well.
  const secondOrder = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 1, unitPrice: 10 }] });
  const second = (await db.query('SELECT credit_status FROM sales_orders WHERE id=?', [secondOrder])).rows[0];
  assert.equal(second.credit_status, 'HOLD');
  await assert.rejects(sales.releaseCreditHold(999999, {}), /不存在的|销售订单不存在/);

  const freeOrder = await operations.createSalesOrder({ customerId: unlimitedCustomer, warehouseId, lines: [{ itemId, quantity: 1, unitPrice: 10 }] });
  const free = (await db.query('SELECT credit_status FROM sales_orders WHERE id=?', [freeOrder])).rows[0];
  assert.equal(free.credit_status, 'OK');
});

test('sales return restores stock at delivery cost and credit memos offset AR or stay unapplied', async () => {
  const itemId = await createFinishedItem('FG-RET', 10);
  const warehouseId = await createWarehouse('WH-RET');
  const customerId = await createCustomer('CUS-RET', { creditLimit: 0, paymentDays: 30 });
  await stockIn(itemId, warehouseId, 10, 8);

  const orderId = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 6, unitPrice: 20 }] });
  await operations.deliverSalesOrder(orderId);
  const invoice = await operations.invoiceSalesOrder(orderId);
  assert.equal(invoice.amountCents, 12000);
  const invoiceId = (await db.query('SELECT id FROM sales_invoices WHERE invoice_no=?', [invoice.invoiceNo])).rows[0].id;
  const arId = (await db.query("SELECT id FROM subledger_items WHERE party_type='CUSTOMER' AND party_id=? AND document_id=?", [customerId, invoiceId])).rows[0].id;
  const salesLine = (await db.query('SELECT id FROM sales_order_lines WHERE order_id=?', [orderId])).rows[0];

  const firstReturn = await sales.createSalesReturn({ salesOrderId: orderId, lines: [{ lineId: Number(salesLine.id), quantity: 2 }], reason: '包装破损' });
  assert.ok(firstReturn.returnNo.startsWith('RTN-'));
  assert.equal(firstReturn.totalValueCents, 4000);
  assert.equal(firstReturn.costValueCents, 1600);
  assert.deepEqual(firstReturn.inspectionLots, []);
  const detail = await sales.listSalesOrderLines(orderId);
  assert.equal(Number(detail.lines[0].returned_quantity), 2);
  assert.equal(Number(detail.lines[0].returnable_quantity), 4);
  const balance = (await db.query('SELECT quantity, quality_quantity, blocked_quantity, average_cost_cents FROM inventory_balances WHERE item_id=? AND warehouse_id=?', [itemId, warehouseId])).rows[0];
  assert.equal(Number(balance.quantity), 6);
  assert.equal(Number(balance.average_cost_cents), 800);
  const costVoucher = (await db.query(`SELECT vl.account_code, vl.debit_cents, vl.credit_cents FROM vouchers v JOIN accounting_events e ON e.id=v.event_id
    JOIN voucher_lines vl ON vl.voucher_id=v.id WHERE e.event_type='SALES_RETURN_COST' ORDER BY vl.line_no`)).rows;
  assert.deepEqual(costVoucher.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [['1405', 1600, 0], ['5001', 0, 1600]]);

  await assert.rejects(sales.createSalesReturn({ salesOrderId: orderId, lines: [{ lineId: Number(salesLine.id), quantity: 5 }], reason: '超量退货' }), /可退数量为 4/);
  await assert.rejects(sales.createSalesReturn({ salesOrderId: orderId, lines: [{ lineId: Number(salesLine.id), quantity: 1 }, { lineId: Number(salesLine.id), quantity: 1 }], reason: '重复' }), /重复/);
  await assert.rejects(sales.createSalesReturn({ salesOrderId: orderId, lines: [{ lineId: 999999, quantity: 1 }], reason: '无效行' }), /不包含行/);

  const memo = await sales.createSalesCreditMemo(firstReturn.returnId, { reason: '退货冲减应收' });
  assert.ok(memo.memoNo.startsWith('CM-'));
  assert.equal(memo.amountCents, 4000);
  assert.equal(memo.appliedCents, 4000);
  assert.equal(memo.unappliedCents, 0);
  assert.equal(memo.status, 'APPLIED');
  const arAfter = (await db.query('SELECT open_amount_cents, status FROM subledger_items WHERE id=?', [arId])).rows[0];
  assert.equal(Number(arAfter.open_amount_cents), 8000);
  assert.equal(arAfter.status, 'PARTIAL');
  const memoVoucher = (await db.query(`SELECT vl.account_code, vl.debit_cents, vl.credit_cents FROM vouchers v JOIN accounting_events e ON e.id=v.event_id
    JOIN voucher_lines vl ON vl.voucher_id=v.id WHERE e.event_type='SALES_CREDIT_MEMO' ORDER BY vl.line_no`)).rows;
  assert.deepEqual(memoVoucher.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [['6001', 4000, 0], ['1122', 0, 4000]]);
  await assert.rejects(sales.createSalesCreditMemo(firstReturn.returnId, {}), /已开具贷项单/);

  const cash = await finance.createCashDocument({ direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerId, bankAccountCode: '1002', items: [{ subledgerItemId: Number(arId), amount: 80 }] });
  assert.equal(cash.amountCents, 8000);
  assert.equal((await db.query('SELECT status FROM subledger_items WHERE id=?', [arId])).rows[0].status, 'CLEARED');

  const secondReturn = await sales.createSalesReturn({ salesOrderId: orderId, lines: [{ lineId: Number(salesLine.id), quantity: 1 }], reason: '客户换货' });
  assert.equal(secondReturn.totalValueCents, 2000);
  const secondMemo = await sales.createSalesCreditMemo(secondReturn.returnId, {});
  assert.equal(secondMemo.amountCents, 2000);
  assert.equal(secondMemo.appliedCents, 0);
  assert.equal(secondMemo.unappliedCents, 2000);
  assert.equal(secondMemo.status, 'OPEN');
  assert.equal(Number((await db.query('SELECT open_amount_cents FROM subledger_items WHERE id=?', [arId])).rows[0].open_amount_cents), 0);
  const allocations = await db.query('SELECT COUNT(*) AS count FROM credit_memo_allocations WHERE credit_memo_id=?', [memo.memoId]);
  assert.equal(Number(allocations.rows[0].count), 1);

  const returns = await sales.listSalesReturns();
  const listedReturn = returns.find((row) => Number(row.id) === Number(firstReturn.returnId));
  assert.equal(listedReturn.line_count, 1);
  assert.equal(listedReturn.lines.length, 1);
  const memos = await sales.listCreditMemos();
  assert.equal(memos.filter((row) => Number(row.customer_id) === Number(customerId)).length, 2);
});
