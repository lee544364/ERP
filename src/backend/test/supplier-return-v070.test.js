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
let financeAdvanced;
let currentPeriod;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-supplier-return-v070-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  purchasing = await import('../src/purchasing.js');
  financeAdvanced = await import('../src/finance-advanced.js');
  ({ currentPeriod } = await import('../src/accounting.js'));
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

test('supplier return with replacement order and purchase invoice red-letter reversal (input VAT transfer-out)', async () => {
  const itemId = await operations.createMaster('items', { code: 'FG-RET-070', name: '退回物料', itemType: 'FINISHED', unit: '件', standardCost: 12, procurementType: 'PURCHASE', leadTimeDays: 0 });

  // Two receipts/invoices for the same supplier: main invoice 120.00 + 13% VAT and a smaller 24.00 invoice for over-reversal checks.
  const mainOrderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId: 1, lines: [{ itemId, quantity: 10, unitPrice: 12 }] });
  await operations.receivePurchaseOrder(mainOrderId);
  const mainInvoice = await purchasing.createPurchaseInvoice({ purchaseOrderId: mainOrderId, taxRate: 13 });
  assert.equal(mainInvoice.status, 'POSTED');
  assert.equal(mainInvoice.subtotalCents, 12000);
  assert.equal(mainInvoice.taxAmountCents, 1560);
  assert.equal(mainInvoice.amountCents, 13560);

  const smallOrderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId: 1, lines: [{ itemId, quantity: 2, unitPrice: 12 }] });
  await operations.receivePurchaseOrder(smallOrderId);
  const smallInvoice = await purchasing.createPurchaseInvoice({ purchaseOrderId: smallOrderId, taxRate: 13 });
  assert.equal(smallInvoice.amountCents, 2712);

  const otherSupplierId = await operations.createMaster('suppliers', { code: 'SUP-RET-002', name: '另一供应商' });
  await rejectsWith(purchasing.createSupplierReturn({
    supplierId: otherSupplierId, warehouseId: 1, reason: '供应商不一致', purchaseInvoiceId: mainInvoice.invoiceId,
    stockStatus: 'UNRESTRICTED', lines: [{ itemId, quantity: 1 }],
  }), 400, 'INVOICE_SUPPLIER_MISMATCH');
  await rejectsWith(purchasing.createSupplierReturn({
    supplierId: 1, warehouseId: 1, reason: '发票不存在', purchaseInvoiceId: 999999,
    stockStatus: 'UNRESTRICTED', lines: [{ itemId, quantity: 1 }],
  }), 404, 'PURCHASE_INVOICE_NOT_FOUND');

  const created = await purchasing.createSupplierReturn({
    supplierId: 1, warehouseId: 1, reason: '来料不良退供应商并换货', purchaseInvoiceId: mainInvoice.invoiceId, replacement: true,
    stockStatus: 'UNRESTRICTED', lines: [{ itemId, quantity: 4 }],
  });
  assert.equal(created.status, 'POSTED');
  assert.equal(created.totalCostCents, 4800);
  assert.equal(created.purchaseInvoiceId, mainInvoice.invoiceId);
  assert.ok(created.replacementOrderId > 0);
  assert.match(created.replacementOrderNo, /^PO-/);
  assert.match(created.returnNo, /^SR-/);
  assert.equal(Number((await db.query('SELECT quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [itemId])).rows[0].quantity), 8);

  // Replacement order mirrors the returned quantities at the moving-average cost.
  const replacementLines = (await db.query('SELECT ordered_quantity, unit_price_cents FROM purchase_order_lines WHERE order_id=?', [created.replacementOrderId])).rows;
  assert.equal(replacementLines.length, 1);
  assert.equal(Number(replacementLines[0].ordered_quantity), 4);
  assert.equal(Number(replacementLines[0].unit_price_cents), 1200);
  const storedReturn = (await db.query('SELECT purchase_invoice_id, replacement_order_id FROM supplier_returns WHERE id=?', [created.id])).rows[0];
  assert.equal(Number(storedReturn.purchase_invoice_id), Number(mainInvoice.invoiceId));
  assert.equal(Number(storedReturn.replacement_order_id), Number(created.replacementOrderId));

  // Over-invoice reversal is rejected before any reversal record is written.
  await rejectsWith(purchasing.reverseSupplierReturnInvoice(created.id, { purchaseInvoiceId: smallInvoice.invoiceId }), 409, 'REVERSAL_OVER_INVOICE');
  assert.equal(Number((await db.query('SELECT COUNT(*) AS count FROM purchase_invoice_reversals WHERE return_id=?', [created.id])).rows[0].count), 0);

  const reversal = await purchasing.reverseSupplierReturnInvoice(created.id);
  assert.match(reversal.reversalNo, /^PR-/);
  assert.equal(reversal.returnId, created.id);
  assert.equal(reversal.invoiceId, mainInvoice.invoiceId);
  assert.equal(reversal.invoiceNo, mainInvoice.invoiceNo);
  assert.equal(reversal.subtotalCents, 4800);
  assert.equal(reversal.taxCents, 624);
  assert.equal(reversal.amountCents, 5424);
  assert.ok(reversal.voucherNo.startsWith('JV-'));
  assert.equal(reversal.subledgerOpenCents, 13560 - 5424);

  const voucherLines = (await db.query(`SELECT vl.account_code, vl.debit_cents, vl.credit_cents FROM vouchers v
    JOIN voucher_lines vl ON vl.voucher_id=v.id WHERE v.voucher_no=? ORDER BY vl.line_no`, [reversal.voucherNo])).rows;
  assert.equal(voucherLines.reduce((sum, line) => sum + Number(line.debit_cents), 0), 5424);
  assert.equal(voucherLines.reduce((sum, line) => sum + Number(line.credit_cents), 0), 5424);
  assert.deepEqual(voucherLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['2203', 5424, 0],
    ['1405', 0, 4800],
    ['2223', 0, 624],
  ]);
  const event = (await db.query("SELECT event_type, source_type, amount_cents FROM accounting_events WHERE event_type='PURCHASE_RETURN_TAX' ORDER BY id DESC LIMIT 1")).rows[0];
  assert.equal(event.event_type, 'PURCHASE_RETURN_TAX');
  assert.equal(Number(event.amount_cents), 5424);

  const subledger = (await db.query("SELECT open_amount_cents, status FROM subledger_items WHERE party_type='SUPPLIER' AND document_type_code='KR' AND document_id=?", [mainInvoice.invoiceId])).rows[0];
  assert.equal(Number(subledger.open_amount_cents), 8136);
  assert.equal(subledger.status, 'PARTIAL');
  assert.equal(Number((await db.query('SELECT quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [itemId])).rows[0].quantity), 8, '红冲不重复扣减库存');

  const reversals = await purchasing.listPurchaseInvoiceReversals();
  const storedReversal = reversals.find((entry) => Number(entry.id) === Number(reversal.reversalId));
  assert.ok(storedReversal, '红冲列表应包含本次红冲');
  assert.equal(storedReversal.invoice_no, mainInvoice.invoiceNo);
  assert.equal(storedReversal.return_no, created.returnNo);
  assert.equal(storedReversal.voucher_no, reversal.voucherNo);
  await rejectsWith(purchasing.reverseSupplierReturnInvoice(created.id), 409, 'SUPPLIER_RETURN_ALREADY_REVERSED');

  const listed = await purchasing.listSupplierReturns();
  const stored = listed.find((entry) => Number(entry.id) === Number(created.id));
  assert.ok(stored);
  assert.equal(Number(stored.purchase_invoice_id), Number(mainInvoice.invoiceId));
  assert.equal(Number(stored.replacement_order_id), Number(created.replacementOrderId));

  // Reversal requires an invoice when the return is not linked to one.
  const unlinked = await purchasing.createSupplierReturn({
    supplierId: 1, warehouseId: 1, reason: '未关联发票的退货', stockStatus: 'UNRESTRICTED', lines: [{ itemId, quantity: 1 }],
  });
  await rejectsWith(purchasing.reverseSupplierReturnInvoice(unlinked.id), 400, 'PURCHASE_INVOICE_REQUIRED');
  await rejectsWith(purchasing.reverseSupplierReturnInvoice(999999), 404, 'SUPPLIER_RETURN_NOT_FOUND');

  const period = await currentPeriod();
  const taxReturn = await financeAdvanced.getTaxReturn({ periodCode: period.period_code });
  assert.equal(taxReturn.reversedInputTaxCents, 624);
  assert.equal(taxReturn.netTaxPayableCents, taxReturn.output.totalTaxCents - taxReturn.input.totalTaxCents + 624);
});
