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
let procurement;
let purchasing;

const today = () => new Date().toISOString().slice(0, 10);
const addDays = (value, days) => {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-purchasing-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  procurement = await import('../src/procurement.js');
  purchasing = await import('../src/purchasing.js');
  await initializeDatabase();
});

after(async () => {
  await closeDatabase();
  await rm(temporaryDirectory, { recursive: true, force: true });
});

async function createSupplier(code, paymentDays = 30) {
  return operations.createMaster('suppliers', { code, name: `供应商${code}`, paymentDays });
}

async function createRawItem(code, standardCost = 10) {
  return operations.createMaster('items', { code, name: `原料${code}`, itemType: 'RAW', unit: '件', standardCost });
}

async function createWarehouse(code) {
  return operations.createMaster('warehouses', { code, name: `仓库${code}` });
}

test('purchase requisition requires approval, supports rejection and partial conversion', async () => {
  const itemId = await createRawItem('RM-PR', 5);
  const warehouseId = await createWarehouse('WH-PR');
  const supplierId = await createSupplier('SUP-PR');

  const created = await procurement.createPurchaseRequisition({ itemId, warehouseId, quantity: 10, estimatedPrice: 5 });
  assert.equal(created.approvalStatus, 'PENDING');
  let listed = await procurement.listRequisitions({ approvalStatus: 'PENDING' });
  const pending = listed.find((row) => Number(row.id) === Number(created.id));
  assert.equal(pending.remaining_quantity, 10);
  assert.equal(Number(pending.conversion_count), 0);

  await assert.rejects(procurement.convertRequisitionToPurchaseOrder(created.id, { supplierId }), /尚未审批通过/);
  const approval = await procurement.approveRequisition(created.id, { approvedBy: '采购主管' });
  assert.equal(approval.approvalStatus, 'APPROVED');
  const repeated = await procurement.approveRequisition(created.id, {});
  assert.equal(repeated.existing, true);

  const partial = await procurement.convertRequisitionToPurchaseOrder(created.id, { supplierId, unitPrice: 6, quantity: 4 });
  assert.equal(partial.status, 'PARTIAL');
  assert.equal(partial.quantity, 4);
  assert.equal(partial.remainingQuantity, 6);
  assert.equal(partial.amountCents, 2400);
  const line = (await db.query('SELECT ordered_quantity, unit_price_cents FROM purchase_order_lines WHERE order_id=?', [partial.orderId])).rows[0];
  assert.equal(Number(line.ordered_quantity), 4);
  assert.equal(Number(line.unit_price_cents), 600);
  const conversions = await db.query('SELECT quantity FROM purchase_requisition_conversions WHERE requisition_id=?', [created.id]);
  assert.equal(conversions.rows.length, 1);
  assert.equal(Number(conversions.rows[0].quantity), 4);

  await assert.rejects(procurement.convertRequisitionToPurchaseOrder(created.id, { supplierId, quantity: 7 }), /不能超过未转数量/);
  const remaining = await procurement.convertRequisitionToPurchaseOrder(created.id, { supplierId });
  assert.equal(remaining.status, 'CONVERTED');
  assert.equal(remaining.quantity, 6);
  assert.equal(remaining.remainingQuantity, 0);
  await assert.rejects(procurement.convertRequisitionToPurchaseOrder(created.id, { supplierId }), /已转换为采购订单/);
  await assert.rejects(procurement.rejectRequisition(created.id), /已转采购订单|只有待审批/);

  const rejectedPr = await procurement.createPurchaseRequisition({ itemId, warehouseId, quantity: 3, estimatedPrice: 5 });
  const rejected = await procurement.rejectRequisition(rejectedPr.id, { reason: '预算不足' });
  assert.equal(rejected.approvalStatus, 'REJECTED');
  assert.equal(rejected.status, 'CANCELLED');
  await assert.rejects(procurement.approveRequisition(rejectedPr.id), /已取消|已被驳回/);
  await assert.rejects(procurement.rejectRequisition(rejectedPr.id), /只有待审批/);
});

test('purchase invoice performs three-way match, posts tax and price variance, and blocks duplicates', async () => {
  const itemId = await createRawItem('RM-INV', 10);
  const warehouseId = await createWarehouse('WH-INV');
  const supplierId = await createSupplier('SUP-INV', 15);
  const orderId = await operations.createPurchaseOrder({ supplierId, warehouseId, lines: [{ itemId, quantity: 10, unitPrice: 10 }] });
  const orderLine = (await db.query('SELECT id FROM purchase_order_lines WHERE order_id=?', [orderId])).rows[0];
  await operations.receivePurchaseOrder(orderId, [{ lineId: Number(orderLine.id), quantity: 10 }]);

  // Invoice price 10.10 vs PO price 10.00 = 1% variance, inside the default 2% tolerance.
  const invoice = await purchasing.createPurchaseInvoice({
    purchaseOrderId: orderId, supplierInvoiceNo: 'SUP-INV-0001', taxRate: 13,
    lines: [{ lineId: Number(orderLine.id), quantity: 10, unitPrice: 10.1 }],
  });
  assert.equal(invoice.status, 'POSTED');
  assert.equal(invoice.subtotalCents, 10100);
  assert.equal(invoice.taxAmountCents, 1313);
  assert.equal(invoice.priceVarianceCents, 100);
  assert.equal(invoice.amountCents, 11413);
  assert.equal(invoice.dueDate, addDays(today(), 15));

  // Invoice record carries the full three-way match breakdown.
  const invoiceRow = (await db.query('SELECT * FROM purchase_invoices WHERE id=?', [invoice.invoiceId])).rows[0];
  assert.equal(Number(invoiceRow.subtotal_cents), 10100);
  assert.equal(Number(invoiceRow.tax_rate), 13);
  assert.equal(Number(invoiceRow.tax_amount_cents), 1313);
  assert.equal(Number(invoiceRow.price_variance_cents), 100);
  assert.equal(Number(invoiceRow.amount_cents), 11413);
  assert.equal(invoiceRow.status, 'POSTED');
  const lines = (await db.query('SELECT vl.account_code, vl.debit_cents, vl.credit_cents FROM voucher_lines vl WHERE vl.voucher_id=? ORDER BY vl.line_no', [invoiceRow.voucher_id])).rows;
  const byAccount = Object.fromEntries(lines.map((line) => [line.account_code, [Number(line.debit_cents), Number(line.credit_cents)]]));
  assert.deepEqual(byAccount, {
    2202: [10000, 0],
    2204: [100, 0],
    2221: [1313, 0],
    2203: [0, 11413],
  });
  const subledger = (await db.query("SELECT * FROM subledger_items WHERE party_type='SUPPLIER' AND document_id=? AND document_type_code='KR'", [invoice.invoiceId])).rows[0];
  assert.equal(Number(subledger.original_amount_cents), 11413);
  assert.equal(subledger.due_date, addDays(today(), 15));

  await assert.rejects(purchasing.createPurchaseInvoice({ purchaseOrderId: orderId, supplierInvoiceNo: 'SUP-INV-0001', lines: [{ lineId: Number(orderLine.id), quantity: 1 }] }), /已过账/);
  await assert.rejects(purchasing.createPurchaseInvoice({ purchaseOrderId: orderId, lines: [{ lineId: Number(orderLine.id), quantity: 1 }] }), /不能超过已收货未开票数量/);
  await assert.rejects(purchasing.createPurchaseInvoice({ purchaseOrderId: orderId }), /没有已收货且未开票数量/);

  const invoices = await purchasing.listPurchaseInvoices();
  assert.ok(invoices.some((row) => Number(row.id) === Number(invoice.invoiceId)));
});

test('price variance above tolerance is frozen for approval, can be posted or rejected, and keeps duplicate protection', async () => {
  const itemId = await createRawItem('RM-HOLD', 10);
  const warehouseId = await createWarehouse('WH-HOLD');
  const supplierId = await createSupplier('SUP-HOLD', 30);

  const orderId = await operations.createPurchaseOrder({ supplierId, warehouseId, lines: [{ itemId, quantity: 5, unitPrice: 10 }] });
  const orderLine = (await db.query('SELECT id FROM purchase_order_lines WHERE order_id=?', [orderId])).rows[0];
  await operations.receivePurchaseOrder(orderId, [{ lineId: Number(orderLine.id), quantity: 5 }]);

  const frozen = await purchasing.createPurchaseInvoice({
    purchaseOrderId: orderId, supplierInvoiceNo: 'HOLD-0001', taxRate: 0,
    lines: [{ lineId: Number(orderLine.id), quantity: 5, unitPrice: 12 }],
  });
  assert.equal(frozen.status, 'FROZEN');
  assert.ok(frozen.holdId > 0);
  assert.match(frozen.freezeReason, /超过容差/);
  assert.equal((await db.query('SELECT COUNT(*) AS count FROM purchase_invoices WHERE supplier_invoice_no=?', ['HOLD-0001'])).rows[0].count, 0);
  assert.equal((await db.query("SELECT COUNT(*) AS count FROM accounting_events WHERE event_type='PURCHASE_INVOICE' AND source_id IN (SELECT id FROM purchase_invoices WHERE supplier_invoice_no='HOLD-0001')")).rows[0].count, 0);
  await assert.rejects(purchasing.createPurchaseInvoice({ purchaseOrderId: orderId, supplierInvoiceNo: 'HOLD-0001', lines: [{ lineId: Number(orderLine.id), quantity: 5, unitPrice: 12 }] }), /冻结待审批队列/);
  await assert.rejects(purchasing.invoicePurchaseOrder(orderId, [{ lineId: Number(orderLine.id), quantity: 5, unitPrice: 12 }]), /超过容差/);

  const holds = await purchasing.listPurchaseInvoiceHolds({ status: 'FROZEN' });
  const listedHold = holds.find((hold) => Number(hold.id) === Number(frozen.holdId));
  assert.ok(listedHold);
  assert.equal(listedHold.lines.length, 1);

  const approved = await purchasing.approvePurchaseInvoiceHold(frozen.holdId, { note: '价格上调已获批准', approvedBy: '采购总监' });
  assert.equal(approved.status, 'POSTED');
  assert.equal(approved.amountCents, 6000);
  assert.equal(approved.priceVarianceCents, 1000);
  const invoiceRow = (await db.query('SELECT * FROM purchase_invoices WHERE id=?', [approved.invoiceId])).rows[0];
  assert.equal(invoiceRow.supplier_invoice_no, 'HOLD-0001');
  const voucherLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [invoiceRow.voucher_id])).rows;
  const byAccount = Object.fromEntries(voucherLines.map((line) => [line.account_code, [Number(line.debit_cents), Number(line.credit_cents)]]));
  assert.deepEqual(byAccount, { 2202: [5000, 0], 2204: [1000, 0], 2203: [0, 6000] });
  const holdAfter = (await db.query('SELECT status, invoice_id, decision_note FROM purchase_invoice_holds WHERE id=?', [frozen.holdId])).rows[0];
  assert.equal(holdAfter.status, 'APPROVED');
  assert.equal(Number(holdAfter.invoice_id), Number(approved.invoiceId));
  await assert.rejects(purchasing.approvePurchaseInvoiceHold(frozen.holdId), /已处理/);
  await assert.rejects(purchasing.rejectPurchaseInvoiceHold(frozen.holdId), /已处理/);

  const orderId2 = await operations.createPurchaseOrder({ supplierId, warehouseId, lines: [{ itemId, quantity: 4, unitPrice: 10 }] });
  const orderLine2 = (await db.query('SELECT id FROM purchase_order_lines WHERE order_id=?', [orderId2])).rows[0];
  await operations.receivePurchaseOrder(orderId2, [{ lineId: Number(orderLine2.id), quantity: 4 }]);
  const frozen2 = await purchasing.createPurchaseInvoice({ purchaseOrderId: orderId2, supplierInvoiceNo: 'HOLD-0002', lines: [{ lineId: Number(orderLine2.id), quantity: 4, unitPrice: 15 }] });
  assert.equal(frozen2.status, 'FROZEN');
  const rejected = await purchasing.rejectPurchaseInvoiceHold(frozen2.holdId, { reason: '供应商擅自涨价，退回重开' });
  assert.equal(rejected.status, 'REJECTED');
  assert.equal((await db.query('SELECT COUNT(*) AS count FROM purchase_invoices WHERE supplier_invoice_no=?', ['HOLD-0002'])).rows[0].count, 0);
  assert.equal((await db.query('SELECT COUNT(*) AS count FROM purchase_invoice_holds WHERE id=?', [frozen2.holdId])).rows[0].count, 1);
  await assert.rejects(purchasing.approvePurchaseInvoiceHold(frozen2.holdId), /已处理/);
  // Once rejected, the same vendor invoice number can be submitted again.
  const retried = await purchasing.createPurchaseInvoice({ purchaseOrderId: orderId2, supplierInvoiceNo: 'HOLD-0002', lines: [{ lineId: Number(orderLine2.id), quantity: 4, unitPrice: 10.5 }] });
  assert.equal(retried.status, 'FROZEN');
});

test('RFQ collects quotes, blocks duplicate quotes and awards the winner into a purchase order', async () => {
  const itemId = await createRawItem('RM-RFQ', 10);
  const warehouseId = await createWarehouse('WH-RFQ');
  const supplierA = await createSupplier('SUP-RFQ-A');
  const supplierB = await createSupplier('SUP-RFQ-B');
  const requiredDate = addDays(today(), 7);

  const rfq = await purchasing.createRfq({ itemId, warehouseId, quantity: 8, requiredDate, remark: '年度框架外询价' });
  assert.equal(rfq.status, 'OPEN');
  const quoteA = await purchasing.addQuote(rfq.id, { supplierId: supplierA, unitPrice: 10.2, leadTimeDays: 5 });
  const quoteB = await purchasing.addQuote(rfq.id, { supplierId: supplierB, unitPrice: 9.5, leadTimeDays: 4 });
  await assert.rejects(purchasing.addQuote(rfq.id, { supplierId: supplierA, unitPrice: 9.9 }), /不能重复提交/);

  const awarded = await purchasing.awardQuote(rfq.id, { quoteId: quoteB.id, reason: '价格与交期最优', createOrder: true });
  assert.equal(awarded.status, 'AWARDED');
  assert.equal(awarded.awardedQuoteId, Number(quoteB.id));
  assert.ok(awarded.orderId > 0);
  assert.ok(awarded.orderNo.startsWith('PO-'));
  const order = (await db.query('SELECT * FROM purchase_orders WHERE id=?', [awarded.orderId])).rows[0];
  assert.equal(Number(order.supplier_id), Number(supplierB));
  assert.equal(order.expected_date, requiredDate);
  const orderLine = (await db.query('SELECT * FROM purchase_order_lines WHERE order_id=?', [awarded.orderId])).rows[0];
  assert.equal(Number(orderLine.ordered_quantity), 8);
  assert.equal(Number(orderLine.unit_price_cents), 950);

  const quotes = (await db.query('SELECT id, status FROM purchase_quotes WHERE rfq_id=?', [rfq.id])).rows;
  const statusById = Object.fromEntries(quotes.map((quote) => [Number(quote.id), quote.status]));
  assert.equal(statusById[Number(quoteA.id)], 'REJECTED');
  assert.equal(statusById[Number(quoteB.id)], 'AWARDED');
  const listed = await purchasing.listRfqs();
  const rfqRow = listed.find((row) => Number(row.id) === Number(rfq.id));
  assert.equal(rfqRow.quotes.length, 2);
  assert.equal(Number(rfqRow.purchase_order_id), Number(awarded.orderId));

  await assert.rejects(purchasing.addQuote(rfq.id, { supplierId: supplierA, unitPrice: 8 }), /已授标或关闭/);
  await assert.rejects(purchasing.awardQuote(rfq.id, { quoteId: quoteA.id }), /已授标或关闭/);
  const rfq2 = await purchasing.createRfq({ itemId, warehouseId, quantity: 2 });
  const quote2 = await purchasing.addQuote(rfq2.id, { supplierId: supplierA, unitPrice: 9 });
  await purchasing.awardQuote(rfq2.id, { quoteId: quote2.id, createOrder: false });
  await assert.rejects(purchasing.awardQuote(rfq2.id, { quoteId: quote2.id }), /已授标或关闭/);
});

test('purchase contract enforces validity and call-off quantity limits', async () => {
  const itemId = await createRawItem('RM-CTR', 10);
  const warehouseId = await createWarehouse('WH-CTR');
  const supplierId = await createSupplier('SUP-CTR');
  const startDate = addDays(today(), -5);
  const endDate = addDays(today(), 30);

  const contract = await purchasing.createContract({
    supplierId, startDate, endDate, remark: '年度供货协议',
    lines: [{ itemId, unitPrice: 20, maxQuantity: 10 }],
  });
  assert.equal(contract.status, 'ACTIVE');
  assert.equal(contract.totalAmountCents, 20000);
  const listed = await purchasing.listContracts();
  const listedContract = listed.find((row) => Number(row.id) === Number(contract.id));
  assert.equal(listedContract.lines.length, 1);
  assert.equal(Number(listedContract.lines[0].remaining_quantity), 10);
  const contractLineId = Number(listedContract.lines[0].id);

  const first = await purchasing.createPurchaseOrderFromContract(contract.id, { warehouseId, lines: [{ contractLineId, quantity: 4 }] });
  assert.equal(first.amountCents, 8000);
  assert.equal(first.contractStatus, 'ACTIVE');
  const po = (await db.query('SELECT contract_id FROM purchase_orders WHERE id=?', [first.orderId])).rows[0];
  assert.equal(Number(po.contract_id), Number(contract.id));
  const poLine = (await db.query('SELECT ordered_quantity, unit_price_cents FROM purchase_order_lines WHERE order_id=?', [first.orderId])).rows[0];
  assert.equal(Number(poLine.ordered_quantity), 4);
  assert.equal(Number(poLine.unit_price_cents), 2000);

  await assert.rejects(purchasing.createPurchaseOrderFromContract(contract.id, { warehouseId, lines: [{ contractLineId, quantity: 7 }] }), /剩余可调用数量为 6/);
  const second = await purchasing.createPurchaseOrderFromContract(contract.id, { warehouseId, lines: [{ contractLineId, quantity: 6 }] });
  assert.equal(second.contractStatus, 'EXHAUSTED');
  assert.equal(second.amountCents, 12000);
  const called = (await db.query('SELECT called_quantity FROM purchase_contract_lines WHERE id=?', [contractLineId])).rows[0];
  assert.equal(Number(called.called_quantity), 10);
  const contractRow = (await db.query('SELECT status, called_amount_cents FROM purchase_contracts WHERE id=?', [contract.id])).rows[0];
  assert.equal(contractRow.status, 'EXHAUSTED');
  assert.equal(Number(contractRow.called_amount_cents), 20000);
  await assert.rejects(purchasing.createPurchaseOrderFromContract(contract.id, { warehouseId, lines: [{ contractLineId, quantity: 1 }] }), /执行完毕或不可用/);

  const expired = await purchasing.createContract({ supplierId, startDate: addDays(today(), -10), endDate: addDays(today(), -1), lines: [{ itemId, unitPrice: 20, maxQuantity: 5 }] });
  const expiredLine = (await db.query('SELECT id FROM purchase_contract_lines WHERE contract_id=?', [expired.id])).rows[0];
  await assert.rejects(purchasing.createPurchaseOrderFromContract(expired.id, { warehouseId, lines: [{ contractLineId: Number(expiredLine.id), quantity: 1 }] }), /已过期/);

  const future = await purchasing.createContract({ supplierId, startDate: addDays(today(), 1), endDate: addDays(today(), 20), lines: [{ itemId, unitPrice: 20, maxQuantity: 5 }] });
  const futureLine = (await db.query('SELECT id FROM purchase_contract_lines WHERE contract_id=?', [future.id])).rows[0];
  await assert.rejects(purchasing.createPurchaseOrderFromContract(future.id, { warehouseId, lines: [{ contractLineId: Number(futureLine.id), quantity: 1 }] }), /尚未到生效日期/);
  await assert.rejects(purchasing.createContract({ supplierId, startDate: endDate, endDate: startDate, lines: [{ itemId, unitPrice: 20, maxQuantity: 5 }] }), /不能早于开始日期/);
  await assert.rejects(purchasing.createContract({ supplierId, startDate, endDate, lines: [{ itemId, unitPrice: 20, maxQuantity: 5 }, { itemId, unitPrice: 21, maxQuantity: 5 }] }), /不能重复出现/);
});
