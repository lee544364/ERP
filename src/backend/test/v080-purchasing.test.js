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
let purchasing;
let financeDeep;
let utcDate;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-v080-purchasing-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  purchasing = await import('../src/purchasing.js');
  financeDeep = await import('../src/finance-deep.js');
  ({ utcDate } = await import('../src/accounting.js'));
  await initializeDatabase();
});

after(async () => {
  await closeDatabase();
  await rm(temporaryDirectory, { recursive: true, force: true });
});

async function rejectsWith(promise, expectedStatus, expectedCode, messagePattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, expectedCode, `期望业务错误码 ${expectedCode}，实际 ${error.code}: ${error.message}`);
    assert.equal(error.status, expectedStatus);
    if (messagePattern) assert.match(error.message, messagePattern);
    return true;
  });
}

let sequence = 0;
const nextCode = (prefix) => `${prefix}-${++sequence}`;
const addDays = (date, days) => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

async function createItem(code, { itemType = 'RAW', standardCost = 10 } = {}) {
  return operations.createMaster('items', { code, name: `物料${code}`, itemType, unit: '件', standardCost });
}

test('v0.8.0 purchase invoice: line-level multi-rate input VAT with tax code type and effective-date checks', async () => {
  const today = utcDate();
  await financeDeep.createTaxCode({ code: 'IN-FUTURE', name: '未来进项税码', ratePercent: 13, taxType: 'INPUT', effectiveFrom: addDays(today, 3) });
  const itemA = await createItem(nextCode('RM-TAXA'));
  const itemB = await createItem(nextCode('RM-TAXB'));
  const orderId = await operations.createPurchaseOrder({
    supplierId: 1, warehouseId: 1,
    lines: [{ itemId: itemA, quantity: 10, unitPrice: 100 }, { itemId: itemB, quantity: 10, unitPrice: 50 }],
  });
  await operations.receivePurchaseOrder(orderId);
  const poLines = (await db.query('SELECT id, item_id FROM purchase_order_lines WHERE order_id=? ORDER BY id', [orderId])).rows;
  const lineA = poLines.find((line) => Number(line.item_id) === Number(itemA));
  const lineB = poLines.find((line) => Number(line.item_id) === Number(itemB));

  await rejectsWith(purchasing.createPurchaseInvoice({
    purchaseOrderId: orderId, invoiceDate: today,
    lines: [{ lineId: Number(lineA.id), quantity: 10, taxCode: 'VAT13' }],
  }), 400, 'TAX_TYPE_MISMATCH');
  await rejectsWith(purchasing.createPurchaseInvoice({
    purchaseOrderId: orderId, invoiceDate: today,
    lines: [{ lineId: Number(lineA.id), quantity: 10, taxCode: 'IN-FUTURE' }],
  }), 409, 'TAX_CODE_NOT_EFFECTIVE');
  await rejectsWith(purchasing.createPurchaseInvoice({
    purchaseOrderId: orderId, invoiceDate: today,
    lines: [{ lineId: Number(lineA.id), quantity: 10, taxCode: 'NO-SUCH-TAX' }],
  }), 400, 'TAX_CODE_NOT_FOUND');

  // Multi-rate purchase invoice: 10 x 100 @13% + 10 x 50 @9% = subtotal 150000, tax 13000 + 4500 = 17500.
  const invoice = await purchasing.createPurchaseInvoice({
    purchaseOrderId: orderId, invoiceDate: today,
    lines: [
      { lineId: Number(lineA.id), quantity: 10, taxCode: 'INPUT13' },
      { lineId: Number(lineB.id), quantity: 10, taxCode: 'INPUT9' },
    ],
  });
  assert.equal(invoice.status, 'POSTED');
  assert.equal(invoice.subtotalCents, 150000);
  assert.equal(invoice.taxAmountCents, 17500);
  assert.equal(invoice.amountCents, 167500);
  const stored = (await db.query('SELECT * FROM purchase_invoices WHERE id=?', [invoice.invoiceId])).rows[0];
  assert.equal(Number(stored.subtotal_cents), 150000);
  assert.equal(Number(stored.tax_amount_cents), 17500);
  assert.equal(Number(stored.tax_rate), 0, '多税率发票头税率置 0');
  const lines = (await db.query('SELECT * FROM purchase_invoice_lines WHERE invoice_id=? ORDER BY id', [invoice.invoiceId])).rows;
  assert.equal(lines.length, 2);
  assert.equal(Number(lines[0].tax_rate), 13);
  assert.equal(Number(lines[0].tax_amount_cents), 13000);
  assert.equal(Number(lines[0].subtotal_cents), 100000);
  assert.ok(lines[0].tax_code_id);
  assert.equal(Number(lines[1].tax_rate), 9);
  assert.equal(Number(lines[1].tax_amount_cents), 4500);
  assert.equal(Number(lines[1].subtotal_cents), 50000);
  const voucherLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [stored.voucher_id])).rows;
  assert.equal(Number(voucherLines.find((line) => line.account_code === '2221').debit_cents), 17500);
  assert.equal(Number(voucherLines.find((line) => line.account_code === '2203').credit_cents), 167500);

  // Red-letter reversal of a return against the multi-rate invoice uses the original line tax rate (header tax_rate is 0).
  const multiReturn = await purchasing.createSupplierReturn({
    supplierId: 1, warehouseId: 1, returnDate: today, reason: '多税率退货红冲', stockStatus: 'UNRESTRICTED',
    purchaseInvoiceId: invoice.invoiceId, lines: [{ itemId: itemA, quantity: 2 }],
  });
  const multiReversal = await purchasing.reverseSupplierReturnInvoice(multiReturn.id, {
    lines: [{ supplierReturnLineId: multiReturn.lines[0].lineId, quantity: 1 }], redInvoiceNo: 'RED-MULTI-1',
  });
  assert.equal(multiReversal.subtotalCents, 10000);
  assert.equal(multiReversal.taxCents, 1300, '应按原发票行税率 13% 计算红冲税额');
  assert.equal(multiReversal.amountCents, 11300);
  assert.equal(multiReversal.fullyReversed, false);
  const multiReversalLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=(SELECT id FROM vouchers WHERE voucher_no=?) ORDER BY line_no', [multiReversal.voucherNo])).rows;
  assert.deepEqual(multiReversalLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['2203', 11300, 0], ['1405', 0, 10000], ['2223', 0, 1300],
  ]);

  // Transactional rollback: a failing line tax code leaves no invoice behind.
  const itemC = await createItem(nextCode('RM-TAXC'));
  const orderC = await operations.createPurchaseOrder({ supplierId: 1, warehouseId: 1, lines: [{ itemId: itemC, quantity: 1, unitPrice: 10 }] });
  await operations.receivePurchaseOrder(orderC);
  const lineC = (await db.query('SELECT id FROM purchase_order_lines WHERE order_id=? ORDER BY id', [orderC])).rows[0];
  await rejectsWith(purchasing.createPurchaseInvoice({
    purchaseOrderId: orderC, invoiceDate: today, lines: [{ lineId: Number(lineC.id), quantity: 1, taxCode: 'VAT9' }],
  }), 400, 'TAX_TYPE_MISMATCH');
  assert.equal(Number((await db.query('SELECT COUNT(*) AS count FROM purchase_invoices WHERE purchase_order_id=?', [orderC])).rows[0].count), 0);
});

test('v0.8.0 supplier return: partial red-letter reversal, red invoice number, replacement receipt status and performance', async () => {
  const itemId = await createItem(nextCode('RM-RET8'), { standardCost: 100 });
  const orderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId: 1, lines: [{ itemId, quantity: 10, unitPrice: 100 }] });
  await operations.receivePurchaseOrder(orderId);
  const invoice = await purchasing.createPurchaseInvoice({ purchaseOrderId: orderId, taxRate: 13 });
  assert.equal(invoice.subtotalCents, 100000);
  assert.equal(invoice.taxAmountCents, 13000);

  // Return 4 units to the supplier with a replacement order.
  const supplierReturn = await purchasing.createSupplierReturn({
    supplierId: 1, warehouseId: 1, returnDate: utcDate(), reason: '质量不合格',
    stockStatus: 'UNRESTRICTED', purchaseInvoiceId: invoice.invoiceId, replacement: true,
    lines: [{ itemId, quantity: 4 }],
  });
  assert.ok(supplierReturn.replacementOrderId);
  assert.match(supplierReturn.replacementOrderNo, /^PO-/);
  const returnRow = (await db.query('SELECT * FROM supplier_returns WHERE id=?', [supplierReturn.id])).rows[0];
  assert.equal(returnRow.replacement_status, 'PENDING');
  assert.equal(Number(returnRow.replacement_received_quantity), 0);
  // Receiving the replacement order flags the exchange as RECEIVED.
  const replacementReceipt = await operations.receivePurchaseOrder(supplierReturn.replacementOrderId);
  assert.equal(replacementReceipt.replacementStatus, 'RECEIVED');
  const returnAfter = (await db.query('SELECT * FROM supplier_returns WHERE id=?', [supplierReturn.id])).rows[0];
  assert.equal(returnAfter.replacement_status, 'RECEIVED');
  assert.equal(Number(returnAfter.replacement_received_quantity), 4);

  const returnLineId = Number(supplierReturn.lines[0].lineId);
  // Partial reversal of 1 unit: subtotal 10000, tax 1300, amount 11300.
  await rejectsWith(purchasing.reverseSupplierReturnInvoice(supplierReturn.id, { redInvoiceNo: 'x'.repeat(65) }), 400, 'INVALID_RED_INVOICE_NO');
  await rejectsWith(purchasing.reverseSupplierReturnInvoice(supplierReturn.id, { lines: [{ supplierReturnLineId: 999999, quantity: 1 }] }), 400, 'RETURN_LINE_NOT_FOUND');
  await rejectsWith(purchasing.reverseSupplierReturnInvoice(supplierReturn.id, { lines: [{ supplierReturnLineId: returnLineId, quantity: 5 }] }), 409, 'REVERSAL_OVER_RETURN_LINE');
  const first = await purchasing.reverseSupplierReturnInvoice(supplierReturn.id, { lines: [{ supplierReturnLineId: returnLineId, quantity: 1 }], redInvoiceNo: 'RED-0001', reversalDate: utcDate() });
  assert.equal(first.subtotalCents, 10000);
  assert.equal(first.taxCents, 1300);
  assert.equal(first.amountCents, 11300);
  assert.equal(first.redInvoiceNo, 'RED-0001');
  assert.equal(first.fullyReversed, false);
  assert.equal(first.remainingQuantity, 3);
  assert.equal(first.lines.length, 1);
  assert.equal(Number(first.lines[0].quantity), 1);
  const storedReversal = (await db.query('SELECT * FROM purchase_invoice_reversals WHERE id=?', [first.reversalId])).rows[0];
  assert.equal(storedReversal.red_invoice_no, 'RED-0001');
  assert.ok(storedReversal.reversal_date);
  const reversalLine = (await db.query('SELECT * FROM purchase_invoice_reversal_lines WHERE reversal_id=?', [first.reversalId])).rows[0];
  assert.equal(Number(reversalLine.supplier_return_line_id), returnLineId);
  assert.equal(Number(reversalLine.quantity), 1);
  const partialLine = (await db.query('SELECT * FROM supplier_return_lines WHERE id=?', [returnLineId])).rows[0];
  assert.equal(Number(partialLine.reversed_quantity), 1);
  const voucherLines = (await db.query(`SELECT vl.account_code, vl.debit_cents, vl.credit_cents FROM vouchers v JOIN voucher_lines vl ON vl.voucher_id=v.id WHERE v.voucher_no=? ORDER BY vl.line_no`, [first.voucherNo])).rows;
  assert.deepEqual(voucherLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['2203', 11300, 0],
    ['1405', 0, 10000],
    ['2223', 0, 1300],
  ]);
  // Over-reversing the remaining quantity of the line is rejected.
  await rejectsWith(purchasing.reverseSupplierReturnInvoice(supplierReturn.id, { lines: [{ supplierReturnLineId: returnLineId, quantity: 4 }] }), 409, 'REVERSAL_OVER_RETURN_LINE');
  // Reverse the remaining 3 units without explicit lines.
  const second = await purchasing.reverseSupplierReturnInvoice(supplierReturn.id, { redInvoiceNo: 'RED-0002' });
  assert.equal(second.fullyReversed, true);
  assert.equal(second.remainingQuantity, 0);
  assert.equal(second.subtotalCents, 30000);
  assert.equal(second.taxCents, 3900);
  assert.equal(second.amountCents, 33900);
  await rejectsWith(purchasing.reverseSupplierReturnInvoice(supplierReturn.id), 409, 'SUPPLIER_RETURN_ALREADY_REVERSED');
  await rejectsWith(purchasing.reverseSupplierReturnInvoice(999999), 404, 'SUPPLIER_RETURN_NOT_FOUND');
  const reversals = await purchasing.listPurchaseInvoiceReversals();
  assert.ok(reversals.filter((row) => Number(row.return_id) === Number(supplierReturn.id)).length >= 2);

  // Supplier performance scorecard aggregates receipts, returns and reversals.
  await rejectsWith(purchasing.getSupplierPerformance({ from: '2026-02-30', to: utcDate() }), 400, 'INVALID_PERFORMANCE_RANGE');
  const performance = await purchasing.getSupplierPerformance({ from: utcDate(), to: utcDate() });
  assert.equal(performance.from, utcDate());
  assert.ok(performance.suppliers.length >= 1);
  const supplier = performance.suppliers.find((entry) => Number(entry.supplierId) === 1);
  assert.ok(supplier);
  assert.ok(supplier.receiptCount >= 1);
  assert.ok(supplier.returnCount >= 1);
  assert.ok(supplier.returnValueCents > 0);
  assert.ok(supplier.reversalCount >= 2);
  assert.ok(supplier.score >= 0 && supplier.score <= 100);
  assert.ok(['A', 'B', 'C', 'D'].includes(supplier.grade));
});

