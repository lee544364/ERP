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
let financeDeep;
let purchasing;
let platform;
let currentPeriod;
let utcDate;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-finance-deep-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  finance = await import('../src/finance.js');
  financeDeep = await import('../src/finance-deep.js');
  purchasing = await import('../src/purchasing.js');
  platform = await import('../src/platform.js');
  ({ currentPeriod, utcDate } = await import('../src/accounting.js'));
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

async function stockedFinishedItem(code, { quantity = 100, unitPrice = 10 } = {}) {
  const itemId = await operations.createMaster('items', { code, name: `成品${code}`, itemType: 'FINISHED', unit: '件', standardCost: unitPrice });
  const orderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId: 1, lines: [{ itemId, quantity, unitPrice }] });
  await operations.receivePurchaseOrder(orderId);
  return itemId;
}

async function supplierPayable(supplierId, quantity, unitPrice) {
  const orderId = await operations.createPurchaseOrder({ supplierId, warehouseId: 1, lines: [{ itemId: 1, quantity, unitPrice }] });
  await operations.receivePurchaseOrder(orderId);
  const invoice = await purchasing.invoicePurchaseOrder(orderId);
  const item = (await db.query("SELECT * FROM subledger_items WHERE party_type='SUPPLIER' AND party_id=? AND document_id=? AND document_type_code='PI' ORDER BY id DESC LIMIT 1", [supplierId, invoice.invoiceId ?? invoice.id])).rows[0];
  if (item) return item;
  return (await db.query("SELECT * FROM subledger_items WHERE party_type='SUPPLIER' AND party_id=? AND status IN ('OPEN','PARTIAL') ORDER BY id DESC LIMIT 1", [supplierId])).rows[0];
}

test('currencies, exchange rates (direct, inverse, cross via base) and conversion', async () => {
  const currencies = await financeDeep.listCurrencies();
  assert.ok(currencies.some((entry) => entry.code === 'CNY' && Number(entry.is_base) === 1));
  assert.ok(currencies.some((entry) => entry.code === 'USD' && Number(entry.is_base) === 0));

  const created = await financeDeep.createCurrency({ code: 'gbp', name: '英镑', symbol: '£' }, { username: 'accountant' });
  assert.equal(created.code, 'GBP');
  assert.equal(created.createdBy, 'accountant');
  await rejectsWith(financeDeep.createCurrency({ code: 'GBP', name: '重复英镑' }), 409, 'CURRENCY_EXISTS');
  await rejectsWith(financeDeep.createCurrency({ code: '12A', name: '非法' }), 400, 'INVALID_CURRENCY_CODE');
  await financeDeep.createCurrency({ code: 'CHF', name: '瑞士法郎' });

  const today = utcDate();
  const firstRate = await financeDeep.setExchangeRate({ fromCurrency: 'GBP', toCurrency: 'CNY', rate: 9.1, effectiveDate: today });
  assert.equal(firstRate.updated, false);
  const updatedRate = await financeDeep.setExchangeRate({ fromCurrency: 'GBP', toCurrency: 'CNY', rate: 9.2, effectiveDate: today });
  assert.equal(updatedRate.updated, true);
  await rejectsWith(financeDeep.setExchangeRate({ fromCurrency: 'GBP', toCurrency: 'GBP', rate: 1 }), 400, 'INVALID_CURRENCY_PAIR');
  await rejectsWith(financeDeep.setExchangeRate({ fromCurrency: 'GBP', toCurrency: 'CNY', rate: 0 }), 400, 'INVALID_EXCHANGE_RATE');
  await rejectsWith(financeDeep.setExchangeRate({ fromCurrency: 'ZZZ', toCurrency: 'CNY', rate: 1 }), 400, 'CURRENCY_NOT_FOUND');

  assert.equal((await financeDeep.getExchangeRate({ fromCurrency: 'GBP', toCurrency: 'CNY', date: today })).rate, 9.2);
  const inverse = await financeDeep.getExchangeRate({ fromCurrency: 'CNY', toCurrency: 'USD', date: today });
  assert.equal(inverse.rate, 0.138889);
  const cross = await financeDeep.getExchangeRate({ fromCurrency: 'USD', toCurrency: 'GBP', date: today });
  assert.equal(cross.rate, 0.782609);
  assert.equal((await financeDeep.getExchangeRate({ fromCurrency: 'EUR', toCurrency: 'CNY', date: today })).rate, 7.8);
  assert.equal((await financeDeep.getExchangeRate({ fromCurrency: 'USD', toCurrency: 'USD', date: today })).rate, 1);
  await rejectsWith(financeDeep.getExchangeRate({ fromCurrency: 'CHF', toCurrency: 'CNY', date: today }), 404, 'EXCHANGE_RATE_NOT_FOUND');

  const converted = await financeDeep.convertCurrency({ amount: 100, fromCurrency: 'USD', toCurrency: 'CNY', date: today });
  assert.equal(converted.originalCents, 10000);
  assert.equal(converted.rate, 7.2);
  assert.equal(converted.convertedCents, 72000);
  const crossConverted = await financeDeep.convertCurrency({ amount: 100, fromCurrency: 'USD', toCurrency: 'GBP', date: today });
  assert.equal(crossConverted.convertedCents, 7826);

  const rates = await financeDeep.listExchangeRates({ fromCurrency: 'GBP', toCurrency: 'CNY' });
  assert.equal(rates.length, 1);
  assert.equal(Number(rates[0].rate), 9.2);

  const exposure = await financeDeep.getCurrencyExposure({ date: today });
  assert.equal(exposure.baseCurrency, 'CNY');
  assert.ok(Array.isArray(exposure.groups));
  assert.equal(exposure.totals.openAmountCents, exposure.groups.reduce((sum, group) => sum + group.openAmountCents, 0));
  for (const group of exposure.groups) {
    assert.equal(group.baseOpenAmountCents, Math.round(group.openAmountCents * group.rate));
    if (group.currencyCode === 'CNY') assert.equal(group.rate, 1);
  }
  const cnyOnly = await financeDeep.getCurrencyExposure({ currencyCode: 'CNY', date: today });
  assert.ok(cnyOnly.groups.every((group) => group.currencyCode === 'CNY'));
});

test('tax codes, tax calculation, sales invoice output tax posting and tax summary', async () => {
  const codes = await financeDeep.listTaxCodes();
  assert.ok(codes.some((entry) => entry.code === 'VAT13' && Number(entry.rate_percent) === 13));
  const vat13 = codes.find((entry) => entry.code === 'VAT13');

  const exclusive = await financeDeep.calculateTax({ taxCodeCode: 'VAT13', amount: 100 });
  assert.equal(exclusive.subtotalCents, 10000);
  assert.equal(exclusive.taxCents, 1300);
  assert.equal(exclusive.totalCents, 11300);
  const inclusive = await financeDeep.calculateTax({ taxCodeCode: 'VAT13', amount: 113, taxInclusive: true });
  assert.equal(inclusive.subtotalCents, 10000);
  assert.equal(inclusive.taxCents, 1300);
  assert.equal(inclusive.totalCents, 11300);

  const created = await financeDeep.createTaxCode({ code: 'VAT6', name: '现代服务 6%', ratePercent: 6, taxType: 'OUTPUT' });
  assert.equal(created.taxAccountCode, '2222');
  await rejectsWith(financeDeep.createTaxCode({ code: 'VAT6', name: '重复税码', ratePercent: 6 }), 409, 'TAX_CODE_EXISTS');
  await rejectsWith(financeDeep.createTaxCode({ code: 'VATX', name: '非法税率', ratePercent: 120 }), 400, 'INVALID_TAX_RATE');
  await rejectsWith(financeDeep.createTaxCode({ code: 'VATY', name: '非法税类型', ratePercent: 13, taxType: 'BOTH' }), 400, 'INVALID_TAX_TYPE');
  await rejectsWith(financeDeep.createTaxCode({ code: 'VATZ', name: '科目不存在', ratePercent: 13, taxAccountCode: '9999' }), 400, 'GL_ACCOUNT_NOT_FOUND');

  const customerId = await operations.createMaster('customers', { code: nextCode('CUS-TAX'), name: '含税客户', creditLimit: 0, paymentDays: 30, taxCodeId: Number(vat13.id) });
  await rejectsWith(operations.createMaster('customers', { code: nextCode('CUS-BAD'), name: '非法税码客户', taxCodeId: 999999 }), 400, 'TAX_CODE_NOT_FOUND');
  const itemId = await stockedFinishedItem(nextCode('FG-TAX'));
  const orderId = await operations.createSalesOrder({ customerId, warehouseId: 1, lines: [{ itemId, quantity: 2, unitPrice: 50 }] });
  await operations.deliverSalesOrder(orderId);
  const invoice = await operations.invoiceSalesOrder(orderId);
  assert.equal(invoice.subtotalCents, 10000);
  assert.equal(invoice.taxCents, 1300);
  assert.equal(invoice.amountCents, 11300);

  const stored = (await db.query('SELECT * FROM sales_invoices WHERE invoice_no=?', [invoice.invoiceNo])).rows[0];
  assert.equal(Number(stored.subtotal_cents), 10000);
  assert.equal(Number(stored.tax_rate), 13);
  assert.equal(Number(stored.tax_amount_cents), 1300);
  assert.equal(Number(stored.tax_code_id), Number(vat13.id));
  assert.equal(Number(stored.amount_cents), 11300);
  const lines = (await db.query(`SELECT vl.account_code, vl.debit_cents, vl.credit_cents FROM vouchers v JOIN voucher_lines vl ON vl.voucher_id=v.id WHERE v.id=? ORDER BY vl.line_no`, [stored.voucher_id])).rows;
  assert.deepEqual(lines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['1122', 11300, 0], ['6001', 0, 10000], ['2222', 0, 1300],
  ]);
  const receivable = (await db.query("SELECT * FROM subledger_items WHERE party_type='CUSTOMER' AND party_id=? AND document_id=? AND document_type_code='DR'", [customerId, stored.id])).rows[0];
  assert.equal(Number(receivable.original_amount_cents), 11300);
  assert.equal(Number(receivable.open_amount_cents), 11300);

  const current = await currentPeriod();
  const periodCode = current.period_code;
  const summary = await financeDeep.getTaxSummary({ periodCode });
  assert.equal(summary.from, String(current.start_date).slice(0, 10));
  assert.ok(summary.outputTaxCents >= 1300);
  assert.ok(summary.salesSubtotalCents >= 10000);
  assert.equal(summary.netTaxPayableCents, summary.outputTaxCents - summary.inputTaxCents);
  const rangeSummary = await financeDeep.getTaxSummary({ from: utcDate(), to: utcDate() });
  assert.ok(rangeSummary.outputTaxCents >= 1300);
});

test('payment proposal applies early-payment discount, enforces maker-checker, exports bank file and executes payment', async () => {
  const supplierId = await operations.createMaster('suppliers', { code: nextCode('SUP-PAY'), name: '折扣供应商', paymentDays: 30, discountPercent: 2, discountDays: 10 });
  const payable = await supplierPayable(supplierId, 10, 10);
  assert.equal(Number(payable.open_amount_cents), 10000);

  await rejectsWith(financeDeep.createPaymentProposal({ supplierId, includeNotDueDays: 0 }, { username: 'accountant' }), 409, 'NO_OPEN_PAYABLES');
  const proposal = await financeDeep.createPaymentProposal({ supplierId, includeNotDueDays: 30, bankAccountCode: '1002' }, { username: 'accountant' });
  assert.equal(proposal.status, 'DRAFT');
  assert.equal(Number(proposal.total_amount_cents), 10000);
  assert.equal(Number(proposal.discount_amount_cents), 200);
  assert.equal(Number(proposal.net_amount_cents), 9800);
  assert.equal(proposal.created_by, 'accountant');
  assert.equal(proposal.lines.length, 1);
  assert.equal(Number(proposal.lines[0].amount_cents), 10000);
  assert.equal(Number(proposal.lines[0].discount_cents), 200);
  assert.equal(Number(proposal.lines[0].net_amount_cents), 9800);

  await rejectsWith(financeDeep.executePaymentProposal(proposal.id, {}, { username: 'manager' }), 409, 'PAYMENT_PROPOSAL_NOT_APPROVED');
  await rejectsWith(financeDeep.exportPaymentFile(proposal.id), 409, 'PAYMENT_PROPOSAL_NOT_EXPORTABLE');
  const submitted = await financeDeep.submitPaymentProposal(proposal.id, { username: 'accountant' });
  assert.equal(submitted.status, 'SUBMITTED');
  assert.equal(submitted.maker, 'accountant');
  await rejectsWith(financeDeep.submitPaymentProposal(proposal.id, { username: 'accountant' }), 409, 'PROPOSAL_NOT_SUBMITTABLE');

  const exported = await financeDeep.exportPaymentFile(proposal.id);
  assert.match(exported.fileName, /^PAY-PP-.*\.csv$/);
  assert.equal(exported.lineCount, 1);
  const exportLines = exported.content.split('\n');
  assert.equal(exportLines[0], '供应商编码,供应商名称,付款建议号,到期日,应付金额,现金折扣,实付金额,币种');
  assert.ok(exportLines[1].includes('100.00,2.00,98.00,CNY'));

  // Maker cannot be the checker.
  await rejectsWith(platform.decideApprovalRequest(submitted.approvalId, { decision: 'APPROVE', checker: 'accountant' }), 409, 'MAKER_CHECKER_VIOLATION');
  const approved = await platform.decideApprovalRequest(submitted.approvalId, { decision: 'APPROVE', checker: 'finance-manager', note: '同意付款' });
  assert.equal(approved.status, 'APPROVED');
  const approvedProposal = await financeDeep.getPaymentProposal(proposal.id);
  assert.equal(approvedProposal.status, 'APPROVED');
  assert.equal(approvedProposal.approved_by, 'finance-manager');

  const executed = await financeDeep.executePaymentProposal(proposal.id, {}, { username: 'finance-manager' });
  assert.equal(executed.status, 'EXECUTED');
  assert.equal(executed.paidCents, 9800);
  assert.equal(executed.discountCents, 200);
  assert.ok(executed.cashDocumentId > 0);
  assert.match(executed.bankFile.fileName, /^PAY-PP-.*\.csv$/);

  const payableAfter = (await db.query('SELECT status, open_amount_cents FROM subledger_items WHERE id=?', [payable.id])).rows[0];
  assert.equal(payableAfter.status, 'CLEARED');
  assert.equal(Number(payableAfter.open_amount_cents), 0);
  const cash = (await db.query('SELECT * FROM cash_documents WHERE id=?', [executed.cashDocumentId])).rows[0];
  assert.equal(cash.direction, 'PAYMENT');
  assert.equal(Number(cash.amount_cents), 9800);
  const cashLines = (await db.query('SELECT vl.account_code, vl.debit_cents, vl.credit_cents FROM voucher_lines vl WHERE vl.voucher_id=? ORDER BY vl.line_no', [cash.voucher_id])).rows;
  assert.deepEqual(cashLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['2203', 10000, 0], ['1002', 0, 9800], ['6603', 0, 200],
  ]);
  const executedRow = (await db.query('SELECT * FROM payment_proposals WHERE id=?', [proposal.id])).rows[0];
  assert.equal(executedRow.status, 'EXECUTED');
  assert.equal(Number(executedRow.cash_document_id), executed.cashDocumentId);
  assert.equal(executedRow.bank_file_name, executed.bankFile.fileName);
  assert.ok(executedRow.executed_at);
  await rejectsWith(financeDeep.executePaymentProposal(proposal.id, {}, { username: 'finance-manager' }), 409, 'PAYMENT_PROPOSAL_NOT_APPROVED');
  await rejectsWith(financeDeep.cancelPaymentProposal(proposal.id), 409, 'PROPOSAL_NOT_CANCELLABLE');

  // Rejection, cancellation and their approval side effects.
  await supplierPayable(supplierId, 4, 10);
  const rejectedProposal = await financeDeep.createPaymentProposal({ supplierId, includeNotDueDays: 30 }, { username: 'accountant' });
  const rejectedSubmit = await financeDeep.submitPaymentProposal(rejectedProposal.id, { username: 'accountant' });
  const rejectedDecision = await platform.decideApprovalRequest(rejectedSubmit.approvalId, { decision: 'REJECT', checker: 'finance-manager', note: '预算不足' });
  assert.equal(rejectedDecision.status, 'REJECTED');
  assert.equal((await financeDeep.getPaymentProposal(rejectedProposal.id)).status, 'REJECTED');

  await supplierPayable(supplierId, 4, 10);
  const cancelledProposal = await financeDeep.createPaymentProposal({ supplierId, includeNotDueDays: 30 }, { username: 'accountant' });
  const cancelledSubmit = await financeDeep.submitPaymentProposal(cancelledProposal.id, { username: 'accountant' });
  const cancelled = await financeDeep.cancelPaymentProposal(cancelledProposal.id);
  assert.equal(cancelled.status, 'CANCELLED');
  const approvalAfterCancel = await platform.getApprovalRequest(cancelledSubmit.approvalId);
  assert.equal(approvalAfterCancel.status, 'CANCELLED');
  const cancelledAgain = await financeDeep.cancelPaymentProposal(cancelledProposal.id);
  assert.equal(cancelledAgain.existing, true);
  const proposals = await financeDeep.listPaymentProposals({ supplierId });
  assert.ok(proposals.some((entry) => entry.id === proposal.id && Number(entry.line_count) === 1));
});

test('automatic cash discount clears the open item at the net cash amount', async () => {
  const supplierId = await operations.createMaster('suppliers', { code: nextCode('SUP-DISC'), name: '现金折扣供应商', paymentDays: 30, discountPercent: 5, discountDays: 10 });
  const payable = await supplierPayable(supplierId, 5, 20);
  assert.equal(Number(payable.open_amount_cents), 10000);
  const payment = await finance.createCashDocument({
    direction: 'PAYMENT', partyType: 'SUPPLIER', partyId: supplierId, bankAccountCode: '1002', autoDiscount: true,
    items: [{ subledgerItemId: Number(payable.id) }], transactionDate: utcDate(),
  });
  assert.equal(payment.amountCents, 9500);
  assert.equal(payment.discountCents, 500);
  assert.equal(payment.allocatedCents, 9500);
  const clearing = (await db.query('SELECT amount_cents, discount_cents FROM subledger_clearings WHERE cash_document_id=?', [payment.cashDocumentId])).rows[0];
  assert.equal(Number(clearing.amount_cents), 9500);
  assert.equal(Number(clearing.discount_cents), 500);
  const itemAfter = (await db.query('SELECT status, open_amount_cents FROM subledger_items WHERE id=?', [payable.id])).rows[0];
  assert.equal(itemAfter.status, 'CLEARED');
  assert.equal(Number(itemAfter.open_amount_cents), 0);

  // After the discount deadline no automatic discount is granted.
  const lateSupplierId = await operations.createMaster('suppliers', { code: nextCode('SUP-LATE'), name: '过期折扣供应商', paymentDays: 30, discountPercent: 5, discountDays: 10 });
  const latePayable = await supplierPayable(lateSupplierId, 5, 20);
  await db.query('UPDATE subledger_items SET due_date=? WHERE id=?', [addDays(utcDate(), 5), latePayable.id]);
  const latePayment = await finance.createCashDocument({
    direction: 'PAYMENT', partyType: 'SUPPLIER', partyId: lateSupplierId, bankAccountCode: '1002', autoDiscount: true,
    items: [{ subledgerItemId: Number(latePayable.id) }], transactionDate: utcDate(),
  });
  assert.equal(latePayment.discountCents, 0);
  assert.equal(latePayment.amountCents, 10000);
  const lateClearing = (await db.query('SELECT amount_cents, discount_cents FROM subledger_clearings WHERE cash_document_id=?', [latePayment.cashDocumentId])).rows[0];
  assert.equal(Number(lateClearing.amount_cents), 10000);
  assert.equal(Number(lateClearing.discount_cents), 0);
});

test('bank statement import, manual matching rules, auto matching and reconciliation status', async () => {
  const customerId = await operations.createMaster('customers', { code: nextCode('CUS-BS'), name: '银行客户', creditLimit: 0, paymentDays: 30 });
  const supplierId = await operations.createMaster('suppliers', { code: nextCode('SUP-BS'), name: '银行供应商', paymentDays: 30 });
  const today = utcDate();
  const receiptA = await finance.createCashDocument({ direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerId, bankAccountCode: '1002', unappliedAmount: 500, transactionDate: today });
  const receiptD = await finance.createCashDocument({ direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerId, bankAccountCode: '1002', unappliedAmount: 400, transactionDate: today });
  const paymentP = await finance.createCashDocument({ direction: 'PAYMENT', partyType: 'SUPPLIER', partyId: supplierId, bankAccountCode: '1002', unappliedAmount: 600, transactionDate: today });
  const receiptB = await finance.createCashDocument({ direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerId, bankAccountCode: '1002', unappliedAmount: 300, transactionDate: today });
  const receiptF = await finance.createCashDocument({ direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerId, bankAccountCode: '1002', unappliedAmount: 350, transactionDate: today });
  const receiptG = await finance.createCashDocument({ direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerId, bankAccountCode: '1002', unappliedAmount: 65, transactionDate: today });

  await rejectsWith(financeDeep.importBankStatement({ bankAccountCode: '1002', lines: [] }), 400, 'STATEMENT_LINES_REQUIRED');
  await rejectsWith(financeDeep.importBankStatement({ bankAccountCode: '1002', lines: [{ direction: 'BOTH', amount: 10 }] }), 400, 'INVALID_STATEMENT_DIRECTION');
  await rejectsWith(financeDeep.importBankStatement({ bankAccountCode: '1002', lines: [{ direction: 'CREDIT', amount: -1 }] }), 400, 'INVALID_STATEMENT_AMOUNT');

  const first = await financeDeep.importBankStatement({
    statementNo: 'BS-MANUAL', bankAccountCode: '1002', statementDate: today, openingBalance: 1000, closingBalance: 2000,
    lines: [
      { lineNo: 1, amount: 500, direction: 'CREDIT', counterpartyName: '客户A', memo: '回款' },
      { lineNo: 2, amount: 600, direction: 'DEBIT', counterpartyName: '供应商B', memo: '付款' },
      { lineNo: 3, amount: 401, direction: 'CREDIT', counterpartyName: '客户C' },
      { lineNo: 4, amount: 500, direction: 'DEBIT', counterpartyName: '客户A' },
      { lineNo: 5, amount: 600, direction: 'DEBIT', counterpartyName: '供应商B' },
      { lineNo: 6, amount: 300, direction: 'CREDIT', counterpartyName: '客户D' },
    ],
  });
  assert.equal(first.lineCount, 6);
  assert.equal(first.totalCreditCents, 120100);
  assert.equal(first.totalDebitCents, 170000);
  await rejectsWith(financeDeep.importBankStatement({ statementNo: 'BS-MANUAL', bankAccountCode: '1002', lines: [{ direction: 'CREDIT', amount: 1 }] }), 409, 'STATEMENT_EXISTS');
  await rejectsWith(financeDeep.getBankStatement(999999), 404, 'STATEMENT_NOT_FOUND');

  const statement = await financeDeep.getBankStatement(first.id);
  assert.equal(statement.lines.length, 6);
  const [line1, line2, line3, line4, line5, line6] = statement.lines;

  // Amount mismatch, direction mismatch and successful manual matches.
  await rejectsWith(financeDeep.matchBankStatementLine(line1.id, receiptD.cashDocumentId), 409, 'BANK_MATCH_AMOUNT_MISMATCH');
  await rejectsWith(financeDeep.matchBankStatementLine(line4.id, receiptA.cashDocumentId), 409, 'BANK_MATCH_DIRECTION_MISMATCH');
  const matchedLine1 = await financeDeep.matchBankStatementLine(line1.id, receiptA.cashDocumentId);
  assert.equal(matchedLine1.matchedCashDocumentId, receiptA.cashDocumentId);
  assert.equal(matchedLine1.status, 'PARTIAL');
  assert.equal(matchedLine1.unmatchedCount, 5);
  await rejectsWith(financeDeep.matchBankStatementLine(line1.id, receiptA.cashDocumentId), 409, 'STATEMENT_LINE_ALREADY_MATCHED');
  await rejectsWith(financeDeep.matchBankStatementLine(line2.id, receiptD.cashDocumentId), 409, 'BANK_MATCH_DIRECTION_MISMATCH');

  const matchedLine2 = await financeDeep.matchBankStatementLine(line2.id, paymentP.cashDocumentId);
  assert.equal(matchedLine2.unmatchedCount, 4);
  await rejectsWith(financeDeep.matchBankStatementLine(line5.id, paymentP.cashDocumentId), 409, 'CASH_DOCUMENT_ALREADY_MATCHED');
  await rejectsWith(financeDeep.matchBankStatementLine(line3.id, receiptD.cashDocumentId), 409, 'BANK_MATCH_AMOUNT_MISMATCH');

  // Auto matching picks the remaining lines that have an unused cash document with same direction/account/amount.
  const autoFirst = await financeDeep.autoMatchBankStatement(first.id);
  assert.equal(autoFirst.matchedCount, 1);
  assert.equal(autoFirst.remainingUnmatched, 3);
  assert.equal(autoFirst.status, 'PARTIAL');

  const second = await financeDeep.importBankStatement({
    statementNo: 'BS-AUTO', bankAccountCode: '1002', statementDate: today,
    lines: [
      { lineNo: 1, amount: 350, direction: 'CREDIT', counterpartyName: '客户F' },
      { lineNo: 2, amount: 65, direction: 'CREDIT', counterpartyName: '客户G' },
      { lineNo: 3, amount: 499, direction: 'CREDIT', counterpartyName: '客户H' },
    ],
  });
  const autoSecond = await financeDeep.autoMatchBankStatement(second.id);
  assert.equal(autoSecond.matchedCount, 2);
  assert.equal(autoSecond.remainingUnmatched, 1);
  assert.equal(autoSecond.status, 'PARTIAL');
  const receiptH = await finance.createCashDocument({ direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerId, bankAccountCode: '1002', unappliedAmount: 499, transactionDate: today });
  const secondDetail = await financeDeep.getBankStatement(second.id);
  const lastLine = secondDetail.lines.find((line) => Number(line.line_no) === 3);
  const manualFinal = await financeDeep.matchBankStatementLine(lastLine.id, receiptH.cashDocumentId);
  assert.equal(manualFinal.status, 'RECONCILED');
  assert.equal(manualFinal.unmatchedCount, 0);
  await rejectsWith(financeDeep.autoMatchBankStatement(999999), 404, 'STATEMENT_NOT_FOUND');

  const statements = await financeDeep.listBankStatements();
  const firstListed = statements.find((entry) => entry.id === first.id);
  assert.equal(Number(firstListed.line_count), 6);
  assert.equal(Number(firstListed.matched_count), 3);
  assert.equal(firstListed.matched_count + (await financeDeep.getBankStatement(first.id)).lines.filter((line) => line.match_status === 'UNMATCHED').length, 6);
  const reconciled = statements.find((entry) => entry.id === second.id);
  assert.equal(reconciled.status, 'RECONCILED');
  assert.equal(Number(reconciled.matched_count), 3);
  void line6;
});

test('fixed assets, monthly depreciation, period adjustment, statutory reports and multi-ledger isolation', async () => {
  const period = await currentPeriod();
  const periodCode = period.period_code;
  const today = utcDate();

  const asset = await financeDeep.createFixedAsset({ assetNo: nextCode('FA-A'), name: '测试设备', category: 'EQUIPMENT', acquisitionDate: today, acquisitionCost: 1200, residualValue: 0, usefulLifeMonths: 12 });
  assert.equal(asset.monthlyDepreciationCents, 10000);
  const smallAsset = await financeDeep.createFixedAsset({ assetNo: nextCode('FA-B'), name: '低值工具', acquisitionDate: today, acquisitionCost: 100, residualValue: 0, usefulLifeMonths: 1 });
  await rejectsWith(financeDeep.createFixedAsset({ assetNo: asset.assetNo, name: '重复资产', acquisitionDate: today, acquisitionCost: 100, usefulLifeMonths: 12 }), 409, 'ASSET_EXISTS');
  await rejectsWith(financeDeep.createFixedAsset({ name: '非法残值', acquisitionDate: today, acquisitionCost: 100, residualValue: 100, usefulLifeMonths: 12 }), 400, 'INVALID_RESIDUAL_VALUE');
  await rejectsWith(financeDeep.createFixedAsset({ name: '非法年限', acquisitionDate: today, acquisitionCost: 100, usefulLifeMonths: 0 }), 400, 'INVALID_USEFUL_LIFE');

  const depreciation = await financeDeep.runDepreciation({ periodCode });
  assert.equal(depreciation.assetCount, 2);
  assert.equal(depreciation.totalDepreciationCents, 20000);
  const assetEntry = depreciation.entries.find((entry) => entry.assetId === asset.id);
  assert.equal(assetEntry.amountCents, 10000);
  assert.equal(assetEntry.accumulatedCents, 10000);
  const storedAsset = (await db.query('SELECT * FROM fixed_assets WHERE id=?', [asset.id])).rows[0];
  assert.equal(storedAsset.status, 'ACTIVE');
  assert.equal(storedAsset.last_depreciation_period, periodCode);
  assert.equal(Number(storedAsset.accumulated_depreciation_cents), 10000);
  const storedSmall = (await db.query('SELECT * FROM fixed_assets WHERE id=?', [smallAsset.id])).rows[0];
  assert.equal(storedSmall.status, 'FULLY_DEPRECIATED');
  const depreciationVoucher = await db.query(`SELECT vl.account_code, vl.debit_cents, vl.credit_cents FROM vouchers v JOIN accounting_events e ON e.id=v.event_id
    JOIN voucher_lines vl ON vl.voucher_id=v.id WHERE e.event_type='DEPRECIATION' AND e.source_type='FIXED_ASSET' AND e.source_id=? ORDER BY vl.line_no`, [asset.id * 1_000_000 + Number(periodCode.replace('-', ''))]);
  assert.deepEqual(depreciationVoucher.rows.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [['6602', 10000, 0], ['1602', 0, 10000]]);
  const secondRun = await financeDeep.runDepreciation({ periodCode });
  assert.equal(secondRun.assetCount, 0);
  assert.equal(secondRun.totalDepreciationCents, 0);
  await rejectsWith(financeDeep.runDepreciation({ periodCode: '1999-01' }), 404, 'PERIOD_NOT_FOUND');

  const disposed = await financeDeep.disposeFixedAsset(asset.id, { disposalDate: today });
  assert.equal(disposed.status, 'DISPOSED');
  assert.equal((await financeDeep.disposeFixedAsset(asset.id, { disposalDate: today })).existing, true);
  await rejectsWith(financeDeep.disposeFixedAsset(999999), 404, 'ASSET_NOT_FOUND');
  assert.ok((await financeDeep.listFixedAssets()).some((entry) => entry.id === asset.id && entry.status === 'DISPOSED'));

  const adjustment = await financeDeep.createPeriodAdjustment({
    reason: '年末审计调整', voucherDate: today, ledgerId: 1,
    lines: [{ accountCode: '6602', debit: 50 }, { accountCode: '1602', credit: 50 }],
  }, { username: 'accountant' });
  assert.equal(adjustment.debitCents, 5000);
  assert.equal(adjustment.creditCents, 5000);
  assert.equal(adjustment.ledgerId, 1);
  assert.equal(adjustment.adjustedBy, 'accountant');
  const adjustmentVoucher = (await db.query(`SELECT v.ledger_id, e.event_type FROM vouchers v JOIN accounting_events e ON e.id=v.event_id WHERE v.id=?`, [adjustment.voucherId])).rows[0];
  assert.equal(Number(adjustmentVoucher.ledger_id), 1);
  assert.equal(adjustmentVoucher.event_type, 'PERIOD_ADJUSTMENT');
  await rejectsWith(financeDeep.createPeriodAdjustment({ reason: 'x', lines: [{ accountCode: '6602', debit: 1 }, { accountCode: '1602', credit: 1 }] }), 400, 'ADJUSTMENT_REASON_REQUIRED');
  await rejectsWith(financeDeep.createPeriodAdjustment({ reason: '借贷不平', lines: [{ accountCode: '6602', debit: 50 }, { accountCode: '1602', credit: 40 }] }), 400, 'VOUCHER_NOT_BALANCED');
  await rejectsWith(financeDeep.createPeriodAdjustment({ reason: '同行双记', lines: [{ accountCode: '6602', debit: 50, credit: 50 }, { accountCode: '1602', credit: 50 }] }), 400, 'INVALID_VOUCHER_LINE');
  await rejectsWith(financeDeep.createPeriodAdjustment({ reason: '科目不存在', lines: [{ accountCode: '9999', debit: 50 }, { accountCode: '1602', credit: 50 }] }), 400, 'GL_ACCOUNT_NOT_FOUND');
  await rejectsWith(financeDeep.createPeriodAdjustment({ reason: '账簿不存在', ledgerId: 9999, lines: [{ accountCode: '6602', debit: 50 }, { accountCode: '1602', credit: 50 }] }), 400, 'LEDGER_NOT_FOUND');

  // Secondary ledger isolation: only vouchers posted to that ledger appear in its reports.
  const ledgerCode = nextCode('LED');
  const ledger = await platform.createLedger({ code: ledgerCode, name: '管理报表账簿', companyId: 1, currencyCode: 'CNY', ledgerType: 'SECONDARY' });
  const ledgerAdjustment = await financeDeep.createPeriodAdjustment({
    reason: '管理口径调整', voucherDate: today, ledgerId: ledger.id,
    lines: [{ accountCode: '6602', debit: 20 }, { accountCode: '1602', credit: 20 }],
  }, { username: 'accountant' });
  assert.equal(ledgerAdjustment.ledgerId, ledger.id);
  const ledgerTrial = await financeDeep.getLedgerTrialBalance({ periodCode, ledgerId: ledger.id });
  assert.equal(ledgerTrial.ledgerId, ledger.id);
  assert.equal(ledgerTrial.ledgerCode, ledgerCode);
  assert.equal(ledgerTrial.accounts.length, 2);
  assert.equal(ledgerTrial.debitCents, 2000);
  assert.equal(ledgerTrial.creditCents, 2000);
  assert.equal(ledgerTrial.balanced, true);
  const ledgerIncome = await financeDeep.getIncomeStatement({ periodCode, ledgerId: ledger.id });
  assert.equal(ledgerIncome.expenses.totalCents, 2000);
  assert.equal(ledgerIncome.revenue.totalCents, 0);
  assert.equal(ledgerIncome.netIncomeCents, -2000);
  const ledgerBalanceSheet = await financeDeep.getBalanceSheet(periodCode, { ledgerId: ledger.id });
  assert.equal(ledgerBalanceSheet.assets.totalCents, -2000);
  assert.equal(ledgerBalanceSheet.balanced, true);

  const trial = await financeDeep.getLedgerTrialBalance({ periodCode, ledgerId: 1 });
  assert.equal(trial.balanced, true);
  assert.equal(trial.debitCents, trial.creditCents);
  const balanceSheet = await financeDeep.getBalanceSheet(periodCode, { ledgerId: 1 });
  assert.equal(balanceSheet.balanced, true);
  assert.equal(balanceSheet.totalLiabilitiesAndEquityCents, balanceSheet.assets.totalCents);
  assert.equal(balanceSheet.equity.totalWithNetIncomeCents, balanceSheet.equity.totalCents + balanceSheet.equity.retainedEarningsCents);
  const income = await financeDeep.getIncomeStatement({ periodCode, ledgerId: 1 });
  assert.equal(income.netIncomeCents, income.revenue.totalCents - income.expenses.totalCents);
  const statutory = await financeDeep.getStatutoryReports({ periodCode, ledgerId: 1 });
  assert.equal(statutory.periodCode, periodCode);
  assert.equal(statutory.balanceSheet.balanced, true);
  assert.equal(statutory.trialBalance.balanced, true);
  assert.equal(statutory.incomeStatement.netIncomeCents, income.netIncomeCents);
  await rejectsWith(financeDeep.getBalanceSheet('1999-01'), 404, 'PERIOD_NOT_FOUND');
  await rejectsWith(financeDeep.getLedgerTrialBalance({ periodCode, ledgerId: 9999 }), 404, 'LEDGER_NOT_FOUND');
});

test('automatic cash application and party auto settlement clear open items with oldest-first allocation', async () => {
  const itemId = await stockedFinishedItem(nextCode('FG-AUTO'));
  const customerId = await operations.createMaster('customers', { code: nextCode('CUS-AUTO'), name: '自动核销客户', creditLimit: 0, paymentDays: 30 });
  const smallCustomerId = await operations.createMaster('customers', { code: nextCode('CUS-EMPTY'), name: '无未清客户', creditLimit: 0, paymentDays: 30 });

  const firstOrder = await operations.createSalesOrder({ customerId, warehouseId: 1, lines: [{ itemId, quantity: 5, unitPrice: 10 }] });
  await operations.deliverSalesOrder(firstOrder);
  await operations.invoiceSalesOrder(firstOrder);
  const receipt = await finance.createCashDocument({ direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: customerId, bankAccountCode: '1002', unappliedAmount: 300, transactionDate: utcDate() });
  assert.equal(receipt.unappliedCents, 30000);

  const applied = await financeDeep.autoApplyUnappliedCash(receipt.cashDocumentId);
  assert.equal(applied.appliedCents, 5000);
  assert.equal(applied.remainingUnappliedCents, 25000);
  assert.equal(applied.appliedItemCount, 1);
  const itemsAfterFirst = (await db.query("SELECT status, open_amount_cents FROM subledger_items WHERE party_type='CUSTOMER' AND party_id=? ORDER BY id", [customerId])).rows;
  assert.deepEqual(itemsAfterFirst.map((entry) => [entry.status, Number(entry.open_amount_cents)]), [['CLEARED', 0]]);

  const secondOrder = await operations.createSalesOrder({ customerId, warehouseId: 1, lines: [{ itemId, quantity: 30, unitPrice: 10 }] });
  await operations.deliverSalesOrder(secondOrder);
  await operations.invoiceSalesOrder(secondOrder);
  const settled = await financeDeep.autoSettleParty({ partyType: 'CUSTOMER', partyId: customerId });
  assert.equal(settled.totalAppliedCents, 25000);
  assert.equal(settled.applications.length, 1);
  const itemsAfterSecond = (await db.query("SELECT status, open_amount_cents FROM subledger_items WHERE party_type='CUSTOMER' AND party_id=? ORDER BY id", [customerId])).rows;
  assert.deepEqual(itemsAfterSecond.map((entry) => [entry.status, Number(entry.open_amount_cents)]), [['CLEARED', 0], ['PARTIAL', 5000]]);
  await rejectsWith(financeDeep.autoApplyUnappliedCash(receipt.cashDocumentId), 409, 'NO_UNAPPLIED_CASH');
  const settledAgain = await financeDeep.autoSettleParty({ partyType: 'CUSTOMER', partyId: customerId });
  assert.equal(settledAgain.totalAppliedCents, 0);
  assert.equal(settledAgain.applications.length, 0);

  // A receipt without matching open items cannot be auto-applied.
  const emptyReceipt = await finance.createCashDocument({ direction: 'RECEIPT', partyType: 'CUSTOMER', partyId: smallCustomerId, bankAccountCode: '1002', unappliedAmount: 100, transactionDate: utcDate() });
  await rejectsWith(financeDeep.autoApplyUnappliedCash(emptyReceipt.cashDocumentId), 409, 'NO_OPEN_ITEMS');
  await rejectsWith(financeDeep.autoApplyUnappliedCash(999999), 404, 'CASH_DOCUMENT_NOT_FOUND');
  await rejectsWith(financeDeep.autoSettleParty({ partyType: 'CUSTOMER', partyId: 999999 }), 400, 'PARTY_NOT_FOUND');
  await rejectsWith(financeDeep.autoSettleParty({ partyType: 'BANK', partyId: customerId }), 400, 'INVALID_PARTY_TYPE');
});
