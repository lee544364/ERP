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
let finance;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-cash-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  finance = await import('../src/finance.js');
  await initializeDatabase();
});

after(async () => {
  await closeDatabase();
  await rm(temporaryDirectory, { recursive: true, force: true });
});

async function voucherLines(eventType) {
  return (await db.query(`SELECT vl.account_code, vl.debit_cents, vl.credit_cents FROM vouchers v
    JOIN accounting_events e ON e.id=v.event_id JOIN voucher_lines vl ON vl.voucher_id=v.id
    WHERE e.event_type=? ORDER BY v.id, vl.line_no`, [eventType])).rows;
}

test('cash receipt applies cash discount and supports partial clearing', async () => {
  const customerId = await operations.createMaster('customers', { code: 'CUS-DISC', name: '折让客户', creditLimit: 0, paymentDays: 30 });
  const orderId = await operations.createSalesOrder({ customerId, warehouseId: 1, lines: [{ itemId: 2, quantity: 5, unitPrice: 20 }] });
  await operations.deliverSalesOrder(orderId);
  const invoice = await operations.invoiceSalesOrder(orderId);
  assert.equal(invoice.amountCents, 10000);
  const invoiceId = (await db.query('SELECT id FROM sales_invoices WHERE invoice_no=?', [invoice.invoiceNo])).rows[0].id;
  const arId = (await db.query("SELECT id FROM subledger_items WHERE party_type='CUSTOMER' AND party_id=? AND document_id=?", [customerId, invoiceId])).rows[0].id;

  await assert.rejects(finance.createCashDocument({ direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerId, bankAccountCode: '1002', items: [{ subledgerItemId: Number(arId), amount: 100, discount: 1 }] }), /不能超过未清金额/);
  await assert.rejects(finance.createCashDocument({ direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerId, bankAccountCode: '1002' }), /收付款金额必须大于零/);

  const receipt = await finance.createCashDocument({
    direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerId, bankAccountCode: '1002',
    items: [{ subledgerItemId: Number(arId), amount: 80, discount: 15 }], remark: '提前回款给予现金折扣',
  });
  assert.equal(receipt.amountCents, 8000);
  assert.equal(receipt.discountCents, 1500);
  assert.equal(receipt.unappliedCents, 0);
  const clearing = (await db.query('SELECT amount_cents, discount_cents FROM subledger_clearings WHERE cash_document_id=?', [receipt.cashDocumentId])).rows[0];
  assert.equal(Number(clearing.amount_cents), 8000);
  assert.equal(Number(clearing.discount_cents), 1500);
  const arAfter = (await db.query('SELECT open_amount_cents, status FROM subledger_items WHERE id=?', [arId])).rows[0];
  assert.equal(Number(arAfter.open_amount_cents), 500);
  assert.equal(arAfter.status, 'PARTIAL');
  const lines = await voucherLines('CUSTOMER_RECEIPT');
  assert.deepEqual(lines.slice(0, 3).map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['1002', 8000, 0],
    ['6603', 1500, 0],
    ['1122', 0, 9500],
  ]);

  const second = await finance.createCashDocument({
    direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerId, bankAccountCode: '1002',
    items: [{ subledgerItemId: Number(arId), amount: 5 }],
  });
  assert.equal(second.amountCents, 500);
  const cleared = (await db.query('SELECT open_amount_cents, status FROM subledger_items WHERE id=?', [arId])).rows[0];
  assert.equal(Number(cleared.open_amount_cents), 0);
  assert.equal(cleared.status, 'CLEARED');
  const trial = await finance.getTrialBalance();
  assert.equal(trial.balanced, true);
});

test('unapplied receipt is parked in customer advances, applied to AR later, partially refunded, and listed', async () => {
  const customerId = await operations.createMaster('customers', { code: 'CUS-UNAP', name: '预收客户', creditLimit: 0, paymentDays: 30 });
  const advances = await finance.createCashDocument({
    direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerId, bankAccountCode: '1002', unappliedAmount: 50, remark: '预收货款',
  });
  assert.equal(advances.unappliedCents, 5000);
  const advanceVoucher = (await voucherLines('CUSTOMER_RECEIPT')).find((line) => line.account_code === '2205');
  assert.equal(Number(advanceVoucher.credit_cents), 5000);

  const unappliedList = await finance.listUnappliedCash();
  const listed = unappliedList.find((row) => Number(row.id) === Number(advances.cashDocumentId));
  assert.ok(listed);
  assert.equal(Number(listed.unapplied_amount_cents), 5000);

  const orderId = await operations.createSalesOrder({ customerId, warehouseId: 1, lines: [{ itemId: 2, quantity: 2, unitPrice: 25 }] });
  await operations.deliverSalesOrder(orderId);
  const invoice = await operations.invoiceSalesOrder(orderId);
  const invoiceId = (await db.query('SELECT id FROM sales_invoices WHERE invoice_no=?', [invoice.invoiceNo])).rows[0].id;
  const arId = (await db.query("SELECT id FROM subledger_items WHERE party_type='CUSTOMER' AND party_id=? AND document_id=?", [customerId, invoiceId])).rows[0].id;

  const applied = await finance.applyUnappliedCash(advances.cashDocumentId, { items: [{ subledgerItemId: Number(arId), amount: 50 }] });
  assert.equal(applied.appliedCents, 5000);
  assert.equal(applied.remainingUnappliedCents, 0);
  assert.equal((await db.query('SELECT status FROM subledger_items WHERE id=?', [arId])).rows[0].status, 'CLEARED');
  const applicationVoucher = await voucherLines('CASH_APPLICATION');
  assert.deepEqual(applicationVoucher.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['2205', 5000, 0],
    ['1122', 0, 5000],
  ]);
  await assert.rejects(finance.applyUnappliedCash(advances.cashDocumentId, { items: [{ subledgerItemId: Number(arId), amount: 1 }] }), /没有未分配余额/);

  const order2 = await operations.createSalesOrder({ customerId, warehouseId: 1, lines: [{ itemId: 2, quantity: 1, unitPrice: 20 }] });
  await operations.deliverSalesOrder(order2);
  const invoice2 = await operations.invoiceSalesOrder(order2);
  const invoice2Id = (await db.query('SELECT id FROM sales_invoices WHERE invoice_no=?', [invoice2.invoiceNo])).rows[0].id;
  const ar2Id = (await db.query("SELECT id FROM subledger_items WHERE party_type='CUSTOMER' AND party_id=? AND document_id=?", [customerId, invoice2Id])).rows[0].id;

  const deposit = await finance.createCashDocument({
    direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerId, bankAccountCode: '1002', unappliedAmount: 30, remark: '部分预收',
  });
  const partialApplied = await finance.applyUnappliedCash(deposit.cashDocumentId, { items: [{ subledgerItemId: Number(ar2Id), amount: 10 }] });
  assert.equal(partialApplied.appliedCents, 1000);
  assert.equal(partialApplied.remainingUnappliedCents, 2000);
  const ar2 = (await db.query('SELECT open_amount_cents, status FROM subledger_items WHERE id=?', [ar2Id])).rows[0];
  assert.equal(Number(ar2.open_amount_cents), 1000);
  assert.equal(ar2.status, 'PARTIAL');
  await assert.rejects(finance.applyUnappliedCash(deposit.cashDocumentId, { items: [{ subledgerItemId: Number(ar2Id), amount: 10 }] }), /已核销过此往来明细/);

  await assert.rejects(finance.refundUnappliedCash(deposit.cashDocumentId, { amount: 25 }), /超过未分配余额/);
  const refund = await finance.refundUnappliedCash(deposit.cashDocumentId, { amount: 15, remark: '客户取消部分订单退回预收款' });
  assert.equal(refund.amountCents, 1500);
  assert.equal(refund.remainingUnappliedCents, 500);
  assert.ok(refund.cashDocumentNo.startsWith('RFD-'));
  const refundVoucher = await voucherLines('CASH_REFUND');
  assert.deepEqual(refundVoucher.slice(-2).map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['2205', 1500, 0],
    ['1002', 0, 1500],
  ]);
  const refundDoc = (await db.query("SELECT direction, status, amount_cents, unapplied_amount_cents FROM cash_documents WHERE cash_document_no=?", [refund.cashDocumentNo])).rows[0];
  assert.equal(refundDoc.direction, 'REFUND');
  assert.equal(Number(refundDoc.amount_cents), 1500);
  assert.equal(Number(refundDoc.unapplied_amount_cents), 0);

  const finalRefund = await finance.refundUnappliedCash(deposit.cashDocumentId, { amount: 5 });
  assert.equal(finalRefund.remainingUnappliedCents, 0);
  const original = (await db.query('SELECT unapplied_amount_cents, status FROM cash_documents WHERE id=?', [deposit.cashDocumentId])).rows[0];
  assert.equal(Number(original.unapplied_amount_cents), 0);
  const remainingList = await finance.listUnappliedCash();
  assert.equal(remainingList.some((row) => Number(row.id) === Number(deposit.cashDocumentId)), false);
});

test('supplier prepayment is parked in prepaid expenses and refunded through cash refund', async () => {
  const prepayment = await finance.createCashDocument({
    direction: 'PAYMENT', partyType: 'SUPPLIER', partyId: 1, bankAccountCode: '1002', unappliedAmount: 40, remark: '预付材料款',
  });
  assert.equal(prepayment.unappliedCents, 4000);
  const paymentVoucher = (await voucherLines('SUPPLIER_PAYMENT')).slice(-2);
  assert.deepEqual(paymentVoucher.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['1123', 4000, 0],
    ['1002', 0, 4000],
  ]);
  const refund = await finance.refundUnappliedCash(prepayment.cashDocumentId, { amount: 15 });
  assert.equal(refund.remainingUnappliedCents, 2500);
  const refundVoucher = (await voucherLines('CASH_REFUND')).slice(-2);
  assert.deepEqual(refundVoucher.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['1002', 1500, 0],
    ['1123', 0, 1500],
  ]);
  const list = await finance.listUnappliedCash();
  assert.ok(list.some((row) => Number(row.id) === Number(prepayment.cashDocumentId) && Number(row.unapplied_amount_cents) === 2500));
  const trial = await finance.getTrialBalance();
  assert.equal(trial.balanced, true);
});
