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
let utcDate;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-v081-purchasing-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  purchasing = await import('../src/purchasing.js');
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

async function createItem(code, { standardCost = 100 } = {}) {
  return operations.createMaster('items', { code, name: `物料${code}`, itemType: 'RAW', unit: '件', standardCost });
}

async function receivedInvoice({ itemId, quantity = 10, unitPrice = 100, taxRate = 13, supplierId = 1 }) {
  const orderId = await operations.createPurchaseOrder({ supplierId, warehouseId: 1, lines: [{ itemId, quantity, unitPrice }] });
  await operations.receivePurchaseOrder(orderId);
  const invoice = await purchasing.createPurchaseInvoice({ purchaseOrderId: orderId, taxRate });
  return { orderId, invoice };
}

test('v0.8.1 purchasing: red-letter tax tail adjustment and reversal voiding', async () => {
  const itemId = await createItem(nextCode('RM-TAIL81'));
  const { invoice } = await receivedInvoice({ itemId });
  const supplierReturn = await purchasing.createSupplierReturn({
    supplierId: 1, warehouseId: 1, returnDate: utcDate(), reason: '税额尾差测试', stockStatus: 'UNRESTRICTED',
    purchaseInvoiceId: invoice.invoiceId, lines: [{ itemId, quantity: 4 }],
  });
  const returnLineId = Number(supplierReturn.lines[0].lineId);

  // Validation of the manual tax tail-difference adjustment.
  await rejectsWith(purchasing.reverseSupplierReturnInvoice(supplierReturn.id, {
    lines: [{ supplierReturnLineId: returnLineId, quantity: 1 }], taxAdjustmentCents: 200000,
  }), 400, 'INVALID_TAX_ADJUSTMENT');
  await rejectsWith(purchasing.reverseSupplierReturnInvoice(supplierReturn.id, {
    lines: [{ supplierReturnLineId: returnLineId, quantity: 1 }], taxAdjustmentCents: -1301,
  }), 409, 'INVALID_TAX_ADJUSTMENT');

  // Positive tail adjustment: subtotal 10000, computed tax 1300, adjusted tax 1303, amount 11303.
  const reversal = await purchasing.reverseSupplierReturnInvoice(supplierReturn.id, {
    lines: [{ supplierReturnLineId: returnLineId, quantity: 1 }], redInvoiceNo: 'RED-TAIL-1',
    taxAdjustmentCents: 3, reversalDate: utcDate(),
  });
  assert.equal(reversal.subtotalCents, 10000);
  assert.equal(reversal.computedTaxCents, 1300);
  assert.equal(reversal.taxAdjustmentCents, 3);
  assert.equal(reversal.taxCents, 1303);
  assert.equal(reversal.amountCents, 11303);
  assert.equal(reversal.fullyReversed, false);
  assert.equal(reversal.remainingQuantity, 3);
  const stored = (await db.query('SELECT * FROM purchase_invoice_reversals WHERE id=?', [reversal.reversalId])).rows[0];
  assert.equal(Number(stored.tax_adjustment_cents), 3);
  assert.equal(stored.status, 'POSTED');
  assert.equal(Number(stored.tax_cents), 1303);
  const reversalLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=(SELECT id FROM vouchers WHERE voucher_no=?) ORDER BY line_no', [reversal.voucherNo])).rows;
  assert.deepEqual(reversalLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['2203', 11303, 0], ['1405', 0, 10000], ['2223', 0, 1303],
  ]);
  const afterReverseLine = (await db.query('SELECT reversed_quantity FROM supplier_return_lines WHERE id=?', [returnLineId])).rows[0];
  assert.equal(Number(afterReverseLine.reversed_quantity), 1);

  // Void the red-letter reversal: opposite voucher, reversed quantity and subledger restored.
  await rejectsWith(purchasing.voidPurchaseInvoiceReversal(999999), 404, 'REVERSAL_NOT_FOUND');
  await rejectsWith(purchasing.voidPurchaseInvoiceReversal(reversal.reversalId, { voidDate: '2026-02-30' }), 400, 'INVALID_VOID_DATE');
  const voided = await purchasing.voidPurchaseInvoiceReversal(reversal.reversalId, { voidDate: utcDate(), reason: '红字发票开票有误' });
  assert.equal(voided.status, 'VOIDED');
  assert.equal(voided.reason, '红字发票开票有误');
  assert.equal(voided.restoredQuantity, 1);
  assert.match(voided.voidVoucherNo, /^JV-/);
  const voidLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [voided.voidVoucherId])).rows;
  assert.deepEqual(voidLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['1405', 10000, 0], ['2223', 1303, 0], ['2203', 0, 11303],
  ]);
  const voidedRow = (await db.query('SELECT status, voided_at, void_voucher_id, void_reason FROM purchase_invoice_reversals WHERE id=?', [reversal.reversalId])).rows[0];
  assert.equal(voidedRow.status, 'VOIDED');
  assert.ok(voidedRow.voided_at);
  assert.ok(voidedRow.void_voucher_id);
  assert.equal(voidedRow.void_reason, '红字发票开票有误');
  const restoredLine = (await db.query('SELECT reversed_quantity FROM supplier_return_lines WHERE id=?', [returnLineId])).rows[0];
  assert.equal(Number(restoredLine.reversed_quantity), 0, '作废后恢复退货行可红冲数量');
  await rejectsWith(purchasing.voidPurchaseInvoiceReversal(reversal.reversalId), 409, 'REVERSAL_ALREADY_VOIDED');

  // After voiding, the full return quantity can be reversed again with a negative tail adjustment.
  const fullReversal = await purchasing.reverseSupplierReturnInvoice(supplierReturn.id, { taxAdjustmentCents: -2 });
  assert.equal(fullReversal.fullyReversed, true);
  assert.equal(fullReversal.remainingQuantity, 0);
  assert.equal(fullReversal.subtotalCents, 40000);
  assert.equal(fullReversal.computedTaxCents, 5200);
  assert.equal(fullReversal.taxCents, 5198);
  assert.equal(fullReversal.amountCents, 45198);
  const listed = await purchasing.listPurchaseInvoiceReversals();
  assert.ok(listed.some((row) => Number(row.id) === Number(fullReversal.reversalId)));
  const listedVoided = listed.find((row) => Number(row.id) === Number(reversal.reversalId));
  assert.equal(listedVoided.status, 'VOIDED');
  assert.equal(Number(listedVoided.tax_adjustment_cents), 3);
});

test('v0.8.1 purchasing: replacement receipt line-by-line reconciliation and over-replacement guard', async () => {
  const itemId = await createItem(nextCode('RM-REPL81'));
  const { invoice } = await receivedInvoice({ itemId });
  const supplierReturn = await purchasing.createSupplierReturn({
    supplierId: 1, warehouseId: 1, returnDate: utcDate(), reason: '换货核销测试', stockStatus: 'UNRESTRICTED',
    purchaseInvoiceId: invoice.invoiceId, replacement: true, lines: [{ itemId, quantity: 4 }],
  });
  assert.ok(supplierReturn.replacementOrderId);
  const returnLineId = Number(supplierReturn.lines[0].lineId);
  const replacementLine = (await db.query('SELECT id, item_id, ordered_quantity FROM purchase_order_lines WHERE order_id=? ORDER BY id', [supplierReturn.replacementOrderId])).rows[0];
  assert.equal(Number(replacementLine.ordered_quantity), 4);

  // Partial replacement receipt: 2 of 4 replaced, return status PARTIAL, line replaced_quantity 2.
  const partial = await operations.receivePurchaseOrder(supplierReturn.replacementOrderId, [{ lineId: Number(replacementLine.id), quantity: 2 }]);
  assert.equal(partial.replacementStatus, 'PARTIAL');
  assert.equal(partial.replacementLines.length, 1);
  assert.equal(partial.replacementLines[0].lineId, returnLineId);
  assert.equal(partial.replacementLines[0].quantity, 4);
  assert.equal(partial.replacementLines[0].replacedQuantity, 2);
  const partialReturn = (await db.query('SELECT replacement_status, replacement_received_quantity FROM supplier_returns WHERE id=?', [supplierReturn.id])).rows[0];
  assert.equal(partialReturn.replacement_status, 'PARTIAL');
  assert.equal(Number(partialReturn.replacement_received_quantity), 2);
  assert.equal(Number((await db.query('SELECT replaced_quantity FROM supplier_return_lines WHERE id=?', [returnLineId])).rows[0].replaced_quantity), 2);

  // Remaining 2 units complete the replacement line by line.
  const completed = await operations.receivePurchaseOrder(supplierReturn.replacementOrderId);
  assert.equal(completed.replacementStatus, 'RECEIVED');
  assert.equal(completed.replacementLines[0].replacedQuantity, 4);
  const completedReturn = (await db.query('SELECT replacement_status, replacement_received_quantity FROM supplier_returns WHERE id=?', [supplierReturn.id])).rows[0];
  assert.equal(completedReturn.replacement_status, 'RECEIVED');
  assert.equal(Number(completedReturn.replacement_received_quantity), 4);

  // Over-replacement: a replacement order line larger than the returned quantity is rejected and rolled back.
  const itemB = await createItem(nextCode('RM-REPL82'));
  const { invoice: invoiceB } = await receivedInvoice({ itemId: itemB });
  const secondReturn = await purchasing.createSupplierReturn({
    supplierId: 1, warehouseId: 1, returnDate: utcDate(), reason: '超量换货拦截', stockStatus: 'UNRESTRICTED',
    purchaseInvoiceId: invoiceB.invoiceId, replacement: true, lines: [{ itemId: itemB, quantity: 2 }],
  });
  await db.query('UPDATE purchase_order_lines SET ordered_quantity=5 WHERE order_id=?', [secondReturn.replacementOrderId]);
  await rejectsWith(operations.receivePurchaseOrder(secondReturn.replacementOrderId), 409, 'REPLACEMENT_OVER_RETURN');
  const blockedReturn = (await db.query('SELECT replacement_status, replacement_received_quantity FROM supplier_returns WHERE id=?', [secondReturn.id])).rows[0];
  assert.equal(blockedReturn.replacement_status, 'PENDING');
  assert.equal(Number(blockedReturn.replacement_received_quantity), 0);
  assert.equal(Number((await db.query('SELECT COUNT(*) AS count FROM purchase_receipts WHERE purchase_order_id=?', [secondReturn.replacementOrderId])).rows[0].count), 0, '拦截后整笔收货回滚');
});

test('v0.8.1 purchasing: supplier claims, performance penalties and admission auto-suspend', async () => {
  const today = utcDate();
  const claimSupplier = await operations.createMaster('suppliers', { code: nextCode('SUP81'), name: '索赔测试供应商', paymentDays: 30 });
  const supplier2 = await operations.createMaster('suppliers', { code: nextCode('SUP82'), name: '索赔测试供应商二', paymentDays: 30 });
  const itemId = await createItem(nextCode('RM-CLM81'));
  const { invoice } = await receivedInvoice({ itemId, supplierId: claimSupplier });
  const supplierReturn = await purchasing.createSupplierReturn({
    supplierId: claimSupplier, warehouseId: 1, returnDate: addDays(today, -1), reason: '索赔关联退货', stockStatus: 'UNRESTRICTED',
    purchaseInvoiceId: invoice.invoiceId, lines: [{ itemId, quantity: 2 }],
  });

  // Claim validation.
  await rejectsWith(purchasing.createSupplierClaim({ supplierId: 999999, amountCents: 100, reason: '供应商不存在' }), 400, 'SUPPLIER_NOT_FOUND');
  await rejectsWith(purchasing.createSupplierClaim({ supplierId: claimSupplier, amountCents: 0, reason: '金额为零' }), 400, 'INVALID_CLAIM_AMOUNT');
  await rejectsWith(purchasing.createSupplierClaim({ supplierId: claimSupplier, amountCents: 100, reason: ' ' }), 400, 'CLAIM_REASON_REQUIRED');
  await rejectsWith(purchasing.createSupplierClaim({ supplierId: claimSupplier, amountCents: 100, reason: '类型非法', claimType: 'UNKNOWN' }), 400, 'INVALID_CLAIM_TYPE');
  await rejectsWith(purchasing.createSupplierClaim({ supplierId: supplier2, amountCents: 100, reason: '供应商不匹配', returnId: supplierReturn.id }), 400, 'CLAIM_RETURN_SUPPLIER_MISMATCH');
  await rejectsWith(purchasing.createSupplierClaim({ supplierId: claimSupplier, amountCents: 100, reason: '检验批不存在', inspectionLotId: 999999 }), 404, 'INSPECTION_LOT_NOT_FOUND');

  const approvedClaim = await purchasing.createSupplierClaim({
    supplierId: claimSupplier, returnId: supplierReturn.id, claimType: 'QUALITY', amountCents: 50000, reason: '来料批量不良索赔',
  }, { username: 'buyer_v081' });
  assert.match(approvedClaim.claimNo, /^SCL-/);
  assert.equal(approvedClaim.status, 'OPEN');
  assert.equal(approvedClaim.amountCents, 50000);
  assert.equal(approvedClaim.returnId, Number(supplierReturn.id));
  const openList = await purchasing.listSupplierClaims({ supplierId: claimSupplier, status: 'OPEN' });
  assert.ok(openList.some((claim) => Number(claim.id) === Number(approvedClaim.id)));

  await rejectsWith(purchasing.decideSupplierClaim(999999, { decision: 'APPROVE' }), 404, 'SUPPLIER_CLAIM_NOT_FOUND');
  await rejectsWith(purchasing.decideSupplierClaim(approvedClaim.id, { decision: 'MAYBE' }), 400, 'INVALID_CLAIM_DECISION');
  const approved = await purchasing.decideSupplierClaim(approvedClaim.id, { decision: 'APPROVE', approvedDate: today }, { username: 'manager_v081' });
  assert.equal(approved.status, 'APPROVED');
  assert.equal(approved.amountCents, 50000);
  assert.match(approved.voucherNo, /^JV-/);
  const claimLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [approved.voucherId])).rows;
  assert.deepEqual(claimLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['2203', 50000, 0], ['6601', 0, 50000],
  ]);
  await rejectsWith(purchasing.decideSupplierClaim(approvedClaim.id, { decision: 'APPROVE' }), 409, 'CLAIM_NOT_OPEN');
  const storedClaim = (await db.query('SELECT status, approved_by, approved_at, voucher_id FROM supplier_claims WHERE id=?', [approvedClaim.id])).rows[0];
  assert.equal(storedClaim.status, 'APPROVED');
  assert.equal(storedClaim.approved_by, 'manager_v081');
  assert.ok(storedClaim.approved_at);
  assert.ok(storedClaim.voucher_id);

  const rejectedClaim = await purchasing.createSupplierClaim({ supplierId: claimSupplier, amountCents: 12000, reason: '延迟交付索赔', claimType: 'DELAY' });
  const rejected = await purchasing.decideSupplierClaim(rejectedClaim.id, { decision: 'REJECT', approvedBy: 'manager_v081' });
  assert.equal(rejected.status, 'REJECTED');
  assert.equal(rejected.voucherId, null);

  // Performance: approved claims put the supplier on REVIEW; an open claim suspends it.
  const reviewPerformance = await purchasing.getSupplierPerformance({ from: today, to: today });
  const supplierReview = reviewPerformance.suppliers.find((entry) => Number(entry.supplierId) === Number(claimSupplier));
  assert.ok(supplierReview);
  assert.equal(supplierReview.claimCount, 2);
  assert.equal(supplierReview.approvedClaimCount, 1);
  assert.equal(supplierReview.openClaimCount, 0);
  assert.equal(supplierReview.claimAmountCents, 50000);
  assert.equal(supplierReview.admissionStatus, 'REVIEW');
  assert.equal(supplierReview.recommendation, 'CONDITIONAL');
  assert.ok(supplierReview.score < 100, '已批准索赔扣减绩效分');
  assert.ok(supplierReview.score >= 90, '单笔已批准索赔扣 3 分');

  const openClaim = await purchasing.createSupplierClaim({ supplierId: claimSupplier, amountCents: 8000, reason: '未决质量索赔' });
  const suspendedPerformance = await purchasing.getSupplierPerformance({ from: today, to: today });
  const supplierSuspended = suspendedPerformance.suppliers.find((entry) => Number(entry.supplierId) === Number(claimSupplier));
  assert.equal(supplierSuspended.openClaimCount, 1);
  assert.equal(supplierSuspended.admissionStatus, 'SUSPENDED');
  assert.equal(supplierSuspended.recommendation, 'SUSPENDED');
  assert.equal(suspendedPerformance.autoSuspendApplied, false, '未开启自动暂停时仅给出建议');
  assert.equal(Number((await db.query('SELECT active_flag FROM suppliers WHERE id=?', [claimSupplier])).rows[0].active_flag), 1);

  const autoSuspended = await purchasing.getSupplierPerformance({ from: today, to: today, autoSuspend: true });
  assert.equal(autoSuspended.autoSuspendApplied, true);
  assert.equal(autoSuspended.suspendedCount >= 1, true);
  assert.ok(autoSuspended.suspendedSuppliers.some((entry) => Number(entry.supplierId) === Number(claimSupplier)));
  assert.equal(Number((await db.query('SELECT active_flag FROM suppliers WHERE id=?', [claimSupplier])).rows[0].active_flag), 0, '自动暂停后供应商停用');
  const afterSuspend = autoSuspended.suppliers.find((entry) => Number(entry.supplierId) === Number(claimSupplier));
  assert.equal(afterSuspend.activeFlag, 0);
  assert.ok(openClaim.id);
  const repeat = await purchasing.getSupplierPerformance({ from: today, to: today, autoSuspend: true });
  assert.equal(repeat.autoSuspendApplied, false, '已停用供应商不重复暂停');
  assert.equal(repeat.suspendedCount, 0);
});
