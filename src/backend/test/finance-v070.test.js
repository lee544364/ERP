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
let financeAdvanced;
let accounting;
let currentPeriod;
let utcDate;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-finance-v070-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  purchasing = await import('../src/purchasing.js');
  financeDeep = await import('../src/finance-deep.js');
  financeAdvanced = await import('../src/finance-advanced.js');
  accounting = await import('../src/accounting.js');
  ({ currentPeriod, utcDate } = accounting);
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

async function createCustomer(code) {
  return operations.createMaster('customers', { code, name: `客户${code}`, creditLimit: 0, paymentDays: 30 });
}

async function stockedItem(code, { itemType = 'FINISHED', quantity = 100, unitPrice = 10 } = {}) {
  const itemId = await operations.createMaster('items', { code, name: `物料${code}`, itemType, unit: '件', standardCost: unitPrice });
  const orderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId: 1, lines: [{ itemId, quantity, unitPrice }] });
  await operations.receivePurchaseOrder(orderId);
  return itemId;
}

test('foreign-currency sales and purchase invoices are translated and period-end FX revaluation posts to 6604', async () => {
  const today = utcDate();
  await financeDeep.setExchangeRate({ fromCurrency: 'USD', toCurrency: 'CNY', rate: 7.0, effectiveDate: today });

  // Foreign-currency sales invoice: order priced in base currency with an explicit USD rate of 7.0.
  const salesItem = await stockedItem(nextCode('FG-FX'));
  const customerId = await createCustomer(nextCode('CUS-FX'));
  const salesOrderId = await operations.createSalesOrder({
    customerId, warehouseId: 1, currencyCode: 'USD', exchangeRate: 7.0,
    lines: [{ itemId: salesItem, quantity: 100, unitPrice: 10 }],
  });
  await operations.deliverSalesOrder(salesOrderId);
  const salesInvoice = await operations.invoiceSalesOrder(salesOrderId);
  assert.equal(salesInvoice.amountCents, 100000);
  assert.equal(salesInvoice.currencyCode, 'USD');
  assert.equal(salesInvoice.exchangeRate, 7);
  assert.equal(salesInvoice.foreignAmountCents, 14286, '100000 / 7.0 rounds to 14286 foreign cents');
  const storedSales = (await db.query('SELECT * FROM sales_invoices WHERE invoice_no=?', [salesInvoice.invoiceNo])).rows[0];
  assert.equal(storedSales.currency_code, 'USD');
  assert.equal(Number(storedSales.exchange_rate), 7);
  assert.equal(Number(storedSales.foreign_amount_cents), 14286);
  const customerOpen = (await db.query("SELECT * FROM subledger_items WHERE party_type='CUSTOMER' AND document_type_code='DR' AND document_id=?", [storedSales.id])).rows[0];
  assert.equal(customerOpen.currency_code, 'USD');
  assert.equal(Number(customerOpen.open_amount_cents), 100000);
  assert.equal(Number(customerOpen.exchange_rate), 7);

  // Foreign-currency purchase invoice: USD order rate 7.0, receivable/payable open items in USD.
  const purchaseItem = await stockedItem(nextCode('RM-FX'), { itemType: 'RAW', quantity: 10, unitPrice: 10 });
  const purchaseOrderId = await operations.createPurchaseOrder({
    supplierId: 1, warehouseId: 1, currencyCode: 'USD', exchangeRate: 7.0,
    lines: [{ itemId: purchaseItem, quantity: 10, unitPrice: 10 }],
  });
  await operations.receivePurchaseOrder(purchaseOrderId);
  const purchaseInvoice = await purchasing.invoicePurchaseOrder(purchaseOrderId);
  assert.equal(purchaseInvoice.amountCents, 10000);
  assert.equal(purchaseInvoice.currencyCode, 'USD');
  assert.equal(purchaseInvoice.foreignAmountCents, 1429, '10000 / 7.0 rounds to 1429 foreign cents');
  const storedPurchase = (await db.query('SELECT * FROM purchase_invoices WHERE invoice_no=?', [purchaseInvoice.invoiceNo])).rows[0];
  assert.equal(storedPurchase.currency_code, 'USD');
  assert.equal(Number(storedPurchase.exchange_rate), 7);
  assert.equal(Number(storedPurchase.foreign_amount_cents), 1429);

  // Closing rate moves from 7.0 to 7.5: receivable 14286 USD cents -> 107145 (diff +7145), payable 1429 -> 10718 (diff +718).
  await financeDeep.setExchangeRate({ fromCurrency: 'USD', toCurrency: 'CNY', rate: 7.5, effectiveDate: today });
  const period = await currentPeriod();
  const revalued = await financeAdvanced.runFxRevaluation({ periodCode: period.period_code }, { username: 'accountant' });
  assert.equal(revalued.periodCode, period.period_code);
  assert.equal(revalued.voucherNo?.startsWith('JV-'), true);
  assert.equal(revalued.currencies.length, 1);
  const usd = revalued.currencies[0];
  assert.equal(usd.currencyCode, 'USD');
  assert.equal(usd.closingRate, 7.5);
  assert.equal(usd.receivableDiffCents, 7145);
  assert.equal(usd.payableDiffCents, 718);
  assert.equal(usd.netDiffCents, 6427);
  assert.equal(revalued.totalNetDiffCents, 6427);

  const voucherLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [revalued.voucherId])).rows;
  const debitTotal = voucherLines.reduce((sum, line) => sum + Number(line.debit_cents), 0);
  const creditTotal = voucherLines.reduce((sum, line) => sum + Number(line.credit_cents), 0);
  assert.equal(debitTotal, creditTotal);
  assert.equal(debitTotal, 7145);
  const receivableLine = voucherLines.find((line) => line.account_code === '1122');
  const payableLine = voucherLines.find((line) => line.account_code === '2203');
  const fxLine = voucherLines.find((line) => line.account_code === '6604');
  assert.equal(Number(receivableLine.debit_cents), 7145);
  assert.equal(Number(payableLine.credit_cents), 718);
  assert.equal(Number(fxLine.credit_cents), 6427);

  const customerAfter = (await db.query('SELECT open_amount_cents, exchange_rate FROM subledger_items WHERE id=?', [customerOpen.id])).rows[0];
  assert.equal(Number(customerAfter.open_amount_cents), 107145);
  assert.equal(Number(customerAfter.exchange_rate), 7.5);
  const purchaseAfter = (await db.query("SELECT open_amount_cents, exchange_rate FROM subledger_items WHERE party_type='SUPPLIER' AND document_type_code='KR' AND document_id=?", [storedPurchase.id])).rows[0];
  assert.equal(Number(purchaseAfter.open_amount_cents), 10718);
  assert.equal(Number(purchaseAfter.exchange_rate), 7.5);

  const listed = await financeAdvanced.listFxRevaluations({ periodCode: period.period_code });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].currency_code, 'USD');
  assert.equal(Number(listed[0].net_diff_cents), 6427);
  assert.equal(listed[0].voucher_no, revalued.voucherNo);

  await rejectsWith(financeAdvanced.runFxRevaluation({ periodCode: period.period_code }), 409, 'FX_REVALUATION_EXISTS');
  await rejectsWith(financeAdvanced.runFxRevaluation({ periodCode: period.period_code, date: '2026-02-30' }), 400, 'INVALID_REVALUATION_DATE');
  await rejectsWith(financeAdvanced.runFxRevaluation({ periodCode: '1999-01' }), 404, 'PERIOD_NOT_FOUND');
});

test('parallel ledger rules mirror vouchers into a secondary ledger and reject unbalanced derivations', async () => {
  // Rules for the TAX ledger (id 2) on the purchase-invoice accounts of the PRIMARY ledger (id 1).
  for (const accountCode of ['2202', '2221', '2203']) {
    const rule = await financeAdvanced.createLedgerRule({
      sourceLedgerId: 1, targetLedgerId: 2, eventType: '*', sourceAccountCode: accountCode, targetAccountCode: accountCode,
    });
    assert.equal(rule.targetLedgerId, 2);
    assert.equal(rule.multiplierBp, 10000);
  }
  await rejectsWith(financeAdvanced.createLedgerRule({
    sourceLedgerId: 1, targetLedgerId: 2, eventType: '*', sourceAccountCode: '2202', targetAccountCode: '2202',
  }), 409, 'LEDGER_RULE_EXISTS');
  await rejectsWith(financeAdvanced.createLedgerRule({
    sourceLedgerId: 1, targetLedgerId: 1, eventType: '*', sourceAccountCode: '2202', targetAccountCode: '2202',
  }), 400, 'LEDGER_RULE_SAME_LEDGER');
  await rejectsWith(financeAdvanced.createLedgerRule({
    sourceLedgerId: 1, targetLedgerId: 999, eventType: '*', sourceAccountCode: '2202', targetAccountCode: '2202',
  }), 400, 'LEDGER_NOT_FOUND');
  await rejectsWith(financeAdvanced.createLedgerRule({
    sourceLedgerId: 1, targetLedgerId: 2, eventType: '*', sourceAccountCode: '2202', targetAccountCode: '9999',
  }), 400, 'GL_ACCOUNT_NOT_FOUND');
  await rejectsWith(financeAdvanced.createLedgerRule({
    sourceLedgerId: 1, targetLedgerId: 2, eventType: '*', sourceAccountCode: '2202', targetAccountCode: '2202', multiplierBp: -1,
  }), 400, 'INVALID_MULTIPLIER');

  const itemId = await operations.createMaster('items', { code: nextCode('RM-PL'), name: '账簿规则物料', itemType: 'RAW', unit: '件', standardCost: 10 });
  const purchaseOrderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId: 1, lines: [{ itemId, quantity: 20, unitPrice: 10 }] });
  await operations.receivePurchaseOrder(purchaseOrderId);
  const invoice = await purchasing.createPurchaseInvoice({ purchaseOrderId, taxRate: 13 });
  assert.equal(invoice.status, 'POSTED');
  assert.equal(invoice.subtotalCents, 20000);
  assert.equal(invoice.taxAmountCents, 2600);
  assert.equal(invoice.amountCents, 22600);

  const sourceVoucher = (await db.query('SELECT * FROM vouchers WHERE voucher_no=?', [invoice.voucherNo])).rows[0];
  const mirrors = (await db.query('SELECT * FROM vouchers WHERE source_voucher_id=?', [sourceVoucher.id])).rows;
  assert.equal(mirrors.length, 1);
  assert.equal(Number(mirrors[0].ledger_id), 2);
  assert.equal(Number(mirrors[0].company_id), 1);
  assert.match(mirrors[0].summary, /平行账簿 2/);
  const mirrorLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [mirrors[0].id])).rows;
  assert.deepEqual(mirrorLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['2202', 20000, 0],
    ['2221', 2600, 0],
    ['2203', 0, 22600],
  ]);

  const period = await currentPeriod();
  const taxTrial = await financeDeep.getLedgerTrialBalance({ periodCode: period.period_code, ledgerId: 2 });
  assert.equal(taxTrial.balanced, true);
  // 20000 receipt mirror (1405 / 2202) + 22600 invoice mirror (2202 + 2221 / 2203).
  assert.equal(taxTrial.debitCents, 42600);
  assert.equal(taxTrial.creditCents, 42600);
  const receiptMirror = (await db.query('SELECT v.id FROM vouchers v JOIN accounting_events e ON e.id=v.event_id WHERE v.ledger_id=2 AND e.event_type=? ORDER BY v.id', ['PURCHASE_RECEIPT'])).rows;
  assert.ok(receiptMirror.length >= 1, '收货凭证也应派生到平行账簿');
  assert.equal(taxTrial.accounts.find((account) => account.accountCode === '2203').creditCents, 22600);
  const primaryTrial = await financeDeep.getLedgerTrialBalance({ periodCode: period.period_code, ledgerId: 1 });
  assert.equal(primaryTrial.balanced, true);
  // The mirror must not be counted twice in the primary ledger.
  assert.deepEqual(primaryTrial.accounts.filter((account) => ['2202', '2203'].includes(account.accountCode)).map((account) => account.accountCode).sort(), ['2202', '2203']);

  const rules = await financeAdvanced.listLedgerRules();
  assert.ok(rules.length >= 3);
  assert.ok(rules.every((rule) => rule.source_ledger_code === 'PRIMARY' && rule.target_ledger_code === 'TAX'));

  // A 50% multiplier on a single revenue account makes the derived voucher unbalanced -> 409 and full rollback.
  await financeAdvanced.createLedgerRule({
    sourceLedgerId: 1, targetLedgerId: 2, eventType: 'SALES_INVOICE', sourceAccountCode: '1122', targetAccountCode: '1122', multiplierBp: 5000,
  });
  const salesItem = await stockedItem(nextCode('FG-PL'));
  const customerId = await createCustomer(nextCode('CUS-PL'));
  const salesOrderId = await operations.createSalesOrder({ customerId, warehouseId: 1, lines: [{ itemId: salesItem, quantity: 5, unitPrice: 20 }] });
  await operations.deliverSalesOrder(salesOrderId);
  await rejectsWith(operations.invoiceSalesOrder(salesOrderId), 409, 'LEDGER_RULE_UNBALANCED');
  const rolledBack = await db.query('SELECT COUNT(*) AS count FROM sales_invoices WHERE sales_order_id=?', [salesOrderId]);
  assert.equal(Number(rolledBack.rows[0].count), 0);

  // Deactivate the rules so other tests in this file are not affected.
  await db.query('UPDATE ledger_rules SET active_flag=0');
});

test('tax code effective dates, line-level multi-rate sales invoice, tax return summary and statutory reports', async () => {
  const today = utcDate();
  await rejectsWith(financeDeep.createTaxCode({ code: 'VAT-BAD', name: '倒挂税码', ratePercent: 13, taxType: 'OUTPUT', effectiveFrom: today, effectiveTo: addDays(today, -1) }), 400, 'INVALID_TAX_PERIOD');
  await rejectsWith(financeDeep.createTaxCode({ code: 'VAT-BAD', name: '日期非法', ratePercent: 13, taxType: 'OUTPUT', effectiveFrom: '2026-02-30' }), 400, 'INVALID_EFFECTIVE_FROM');
  await financeDeep.createTaxCode({ code: 'VAT-FUTURE', name: '未来生效税码', ratePercent: 13, taxType: 'OUTPUT', effectiveFrom: addDays(today, 5) });
  await financeDeep.createTaxCode({ code: 'VAT-OLD', name: '已失效税码', ratePercent: 13, taxType: 'OUTPUT', effectiveFrom: addDays(today, -30), effectiveTo: addDays(today, -1) });
  const valid = await financeDeep.createTaxCode({ code: 'VAT-TMP', name: '当期有效税码', ratePercent: 13, taxType: 'OUTPUT', effectiveFrom: addDays(today, -1), effectiveTo: addDays(today, 1) });
  assert.equal(valid.effectiveFrom, addDays(today, -1));
  assert.equal(valid.effectiveTo, addDays(today, 1));

  await rejectsWith(financeDeep.calculateTax({ taxCodeCode: 'VAT-FUTURE', amount: 100 }), 409, 'TAX_CODE_NOT_EFFECTIVE');
  await rejectsWith(financeDeep.calculateTax({ taxCodeCode: 'VAT-OLD', amount: 100 }), 409, 'TAX_CODE_NOT_EFFECTIVE');
  const calculated = await financeDeep.calculateTax({ taxCodeCode: 'VAT-TMP', amount: 100 });
  assert.equal(calculated.ratePercent, 13);
  assert.equal(calculated.taxCents, 1300);
  await rejectsWith(financeDeep.loadEffectiveTaxCode(db, { taxCodeCode: 'INPUT13', taxType: 'OUTPUT' }), 400, 'TAX_TYPE_MISMATCH');

  // Multi-rate invoice: line 1 -> VAT13, line 2 -> VAT9.
  const itemA = await stockedItem(nextCode('FG-TA'));
  const itemB = await stockedItem(nextCode('FG-TB'));
  const customerId = await createCustomer(nextCode('CUS-TAX'));
  const orderId = await operations.createSalesOrder({
    customerId, warehouseId: 1,
    lines: [{ itemId: itemA, quantity: 10, unitPrice: 100 }, { itemId: itemB, quantity: 10, unitPrice: 100 }],
  });
  const orderLines = (await db.query('SELECT id, item_id FROM sales_order_lines WHERE order_id=? ORDER BY id', [orderId])).rows;
  const lineA = orderLines.find((line) => Number(line.item_id) === Number(itemA));
  const lineB = orderLines.find((line) => Number(line.item_id) === Number(itemB));
  await operations.deliverSalesOrder(orderId);
  const invoice = await operations.invoiceSalesOrder(orderId, [
    { lineId: Number(lineA.id), quantity: 10, taxCode: 'VAT13' },
    { lineId: Number(lineB.id), quantity: 10, taxCode: 'VAT9' },
  ]);
  assert.equal(invoice.subtotalCents, 200000);
  assert.equal(invoice.taxCents, 22000);
  assert.equal(invoice.amountCents, 222000);

  const storedInvoice = (await db.query('SELECT * FROM sales_invoices WHERE invoice_no=?', [invoice.invoiceNo])).rows[0];
  assert.equal(Number(storedInvoice.subtotal_cents), 200000);
  assert.equal(Number(storedInvoice.tax_amount_cents), 22000);
  const invoiceLines = (await db.query('SELECT tax_code_id, tax_rate, tax_amount_cents, invoiced_quantity, unit_price_cents FROM sales_invoice_lines WHERE invoice_id=? ORDER BY id', [storedInvoice.id])).rows;
  assert.equal(invoiceLines.length, 2);
  assert.equal(Number(invoiceLines[0].tax_rate), 13);
  assert.equal(Number(invoiceLines[0].tax_amount_cents), 13000);
  assert.equal(Number(invoiceLines[1].tax_rate), 9);
  assert.equal(Number(invoiceLines[1].tax_amount_cents), 9000);
  const voucherLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=?', [storedInvoice.voucher_id])).rows;
  assert.equal(voucherLines.find((line) => line.account_code === '1122').debit_cents, 222000);
  assert.equal(voucherLines.find((line) => line.account_code === '6001').credit_cents, 200000);
  assert.equal(voucherLines.find((line) => line.account_code === '2222').credit_cents, 22000);

  // A not-yet-effective tax code on an invoice line is rejected and the invoice transaction rolls back.
  const itemC = await stockedItem(nextCode('FG-TC'));
  const orderC = await operations.createSalesOrder({ customerId, warehouseId: 1, lines: [{ itemId: itemC, quantity: 1, unitPrice: 50 }] });
  const lineC = (await db.query('SELECT id FROM sales_order_lines WHERE order_id=? ORDER BY id', [orderC])).rows[0];
  await operations.deliverSalesOrder(orderC);
  await rejectsWith(operations.invoiceSalesOrder(orderC, [{ lineId: Number(lineC.id), quantity: 1, taxCode: 'VAT-FUTURE' }]), 409, 'TAX_CODE_NOT_EFFECTIVE');
  assert.equal(Number((await db.query('SELECT COUNT(*) AS count FROM sales_invoices WHERE sales_order_id=?', [orderC])).rows[0].count), 0);

  const period = await currentPeriod();
  const periodCode = period.period_code;
  const taxReturn = await financeAdvanced.getTaxReturn({ periodCode });
  const output13 = taxReturn.output.byRate.find((entry) => entry.taxCode === 'VAT13');
  const output9 = taxReturn.output.byRate.find((entry) => entry.taxCode === 'VAT9');
  assert.ok(output13, '销项税码 VAT13 应出现在纳税申报汇总中');
  assert.ok(output9, '销项税码 VAT9 应出现在纳税申报汇总中');
  assert.equal(output13.taxableCents, 100000);
  assert.equal(output13.taxCents, 13000);
  assert.equal(output9.taxableCents, 100000);
  assert.equal(output9.taxCents, 9000);
  assert.equal(taxReturn.output.totalTaxCents, 22000);
  const input13 = taxReturn.input.byRate.find((entry) => Number(entry.ratePercent) === 13);
  assert.ok(input13);
  assert.equal(input13.taxCents, 2600);
  assert.equal(taxReturn.reversedInputTaxCents, 0);
  assert.equal(taxReturn.netTaxPayableCents, taxReturn.output.totalTaxCents - taxReturn.input.totalTaxCents + taxReturn.reversedInputTaxCents);
  assert.equal(taxReturn.netTaxPayableCents, 19400);

  // Cash flow statement: post one cash voucher and verify the indirect reconciliation identity.
  const cashVoucher = await db.transaction((tx) => accounting.postJournal(tx, {
    eventType: 'CASH_FLOW_TEST', sourceType: 'UNIT_TEST', sourceId: accounting.numericSourceId(), amountCents: 50000,
    summary: '现金流量表单测收款', date: today,
    journalLines: [
      { line_no: 1, account_code: '1002', account_name: '银行存款', side: 'DEBIT', amountCents: 50000 },
      { line_no: 2, account_code: '6001', account_name: '主营业务收入', side: 'CREDIT', amountCents: 50000 },
    ],
  }));
  assert.ok(cashVoucher.id > 0);
  const cashFlow = await financeAdvanced.getCashFlowStatement({ periodCode });
  assert.equal(cashFlow.reconciles, true);
  assert.equal(cashFlow.netChangeCents, 50000);
  assert.equal(cashFlow.openingCashCents, 0);
  assert.equal(cashFlow.closingCashCents, 50000);
  assert.equal(cashFlow.operating.totalCents + cashFlow.investing.totalCents + cashFlow.financing.totalCents, cashFlow.netChangeCents);
  const operatingRevenue = cashFlow.operating.items.find((entry) => entry.accountCode === '6001');
  assert.ok(operatingRevenue);
  assert.equal(operatingRevenue.amountCents, 50000);
  assert.equal(cashFlow.investing.items.length, 0);

  // Secondary ledger has no cash activity: statement must reconcile to zero there.
  const secondaryCashFlow = await financeAdvanced.getCashFlowStatement({ periodCode, ledgerId: 2 });
  assert.equal(secondaryCashFlow.reconciles, true);
  assert.equal(secondaryCashFlow.netChangeCents, 0);
  assert.equal(secondaryCashFlow.closingCashCents, 0);

  const equity = await financeAdvanced.getEquityStatement({ periodCode });
  assert.ok(equity.accounts.length >= 1);
  for (const account of equity.accounts) assert.equal(account.closingCents, account.openingCents + account.changeCents);
  assert.equal(equity.totals.closingWithNetIncomeCents, equity.totals.closingCents + equity.totals.netIncomeCents);
  assert.equal(equity.totals.openingCents + equity.totals.changeCents, equity.totals.closingCents);
  await rejectsWith(financeAdvanced.getEquityStatement({ periodCode: '1999-01' }), 404, 'PERIOD_NOT_FOUND');
});
