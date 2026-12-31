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
let financeDeep;
let financeAdvanced;
let accounting;
let platform;
let inventory;
let mrp;
let utcDate;
let currentPeriod;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-v080-finance-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  financeDeep = await import('../src/finance-deep.js');
  financeAdvanced = await import('../src/finance-advanced.js');
  accounting = await import('../src/accounting.js');
  platform = await import('../src/platform.js');
  inventory = await import('../src/inventory.js');
  mrp = await import('../src/mrp.js');
  ({ utcDate, currentPeriod } = accounting);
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

async function createItem(code, { itemType = 'FINISHED', standardCost = 10, companyId = undefined } = {}) {
  return operations.createMaster('items', { code, name: `物料${code}`, itemType, unit: '件', standardCost, companyId });
}

async function stockedItem(code, { itemType = 'FINISHED', standardCost = 50, unitPrice = 50, quantity = 20 } = {}) {
  const itemId = await createItem(code, { itemType, standardCost });
  const orderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId: 1, lines: [{ itemId, quantity, unitPrice }] });
  await operations.receivePurchaseOrder(orderId);
  return itemId;
}

test('v0.8.0 fixed assets: revaluation reserve, impairment and revised depreciation basis', async () => {
  const today = utcDate();
  const period = await currentPeriod();
  const asset = await financeDeep.createFixedAsset({ assetNo: nextCode('FA8'), name: '重估减值设备', category: 'EQUIPMENT', acquisitionDate: today, acquisitionCost: 2400, residualValue: 0, usefulLifeMonths: 12 });
  assert.equal(asset.monthlyDepreciationCents, 20000);

  await rejectsWith(financeDeep.revalueFixedAsset(999999, { revaluedCost: 100 }), 404, 'ASSET_NOT_FOUND');
  await rejectsWith(financeDeep.revalueFixedAsset(asset.id, { revaluedCost: 0 }), 400, 'INVALID_REVALUED_COST');
  await rejectsWith(financeDeep.revalueFixedAsset(asset.id, { revaluedCost: 2400 }), 400, 'REVALUATION_NO_CHANGE');
  await rejectsWith(financeDeep.revalueFixedAsset(asset.id, { revaluedCost: 3000, revaluationDate: '2026-02-30' }), 400, 'INVALID_REVALUATION_DATE');

  const up = await financeDeep.revalueFixedAsset(asset.id, { revaluedCost: 4800, revaluationDate: today });
  assert.equal(up.previousCostCents, 240000);
  assert.equal(up.revaluedCostCents, 480000);
  assert.equal(up.gainCents, 240000);
  assert.equal(up.lossCents, 0);
  assert.equal(up.revaluationReserveCents, 240000);
  const upLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [up.voucherId])).rows;
  assert.deepEqual(upLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['1601', 240000, 0],
    ['4001', 0, 240000],
  ]);

  await rejectsWith(financeDeep.impairFixedAsset(asset.id, { impairmentAmount: 0 }), 400, 'INVALID_IMPAIRMENT_AMOUNT');
  await rejectsWith(financeDeep.impairFixedAsset(999999, { impairmentAmount: 100 }), 404, 'ASSET_NOT_FOUND');
  const impaired = await financeDeep.impairFixedAsset(asset.id, { impairmentAmount: 600, impairmentDate: today });
  assert.equal(impaired.impairmentChargeCents, 60000);
  assert.equal(impaired.impairmentCents, 60000);
  assert.equal(impaired.carryingCents, 420000);
  const impairLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [impaired.voucherId])).rows;
  assert.deepEqual(impairLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['6701', 60000, 0],
    ['1603', 0, 60000],
  ]);
  await rejectsWith(financeDeep.impairFixedAsset(asset.id, { impairmentAmount: 5000 }), 409, 'IMPAIRMENT_OVER_CARRYING');

  // Revaluation decrease first unwinds the existing reserve (no P&L loss).
  const down1 = await financeDeep.revalueFixedAsset(asset.id, { revaluedCost: 4000, revaluationDate: today });
  assert.equal(down1.lossCents, 0);
  assert.equal(down1.revaluationReserveCents, 160000);
  const down1Lines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [down1.voucherId])).rows;
  assert.deepEqual(down1Lines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['1601', 0, 80000],
    ['4001', 80000, 0],
  ]);
  // Further decrease beyond the reserve is expensed to 6701.
  const down2 = await financeDeep.revalueFixedAsset(asset.id, { revaluedCost: 1000, revaluationDate: today });
  assert.equal(down2.lossCents, 140000);
  assert.equal(down2.revaluationReserveCents, 0);
  const down2Lines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [down2.voucherId])).rows;
  assert.deepEqual(down2Lines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['1601', 0, 300000],
    ['4001', 160000, 0],
    ['6701', 140000, 0],
  ]);

  // Depreciation uses revalued cost less impairment: (100000 - 60000) / 12 = 3333 cents.
  const depreciation = await financeDeep.runDepreciation({ periodCode: period.period_code });
  const entry = depreciation.entries.find((item) => Number(item.assetId) === Number(asset.id));
  assert.ok(entry);
  assert.equal(entry.amountCents, 3333);
  assert.equal(entry.accumulatedCents, 3333);
  const stored = (await db.query('SELECT * FROM fixed_assets WHERE id=?', [asset.id])).rows[0];
  assert.equal(Number(stored.revalued_cost_cents), 100000);
  assert.equal(Number(stored.impairment_cents), 60000);
  assert.equal(Number(stored.revaluation_reserve_cents), 0);
  assert.equal(Number(stored.accumulated_depreciation_cents), 3333);

  await financeDeep.disposeFixedAsset(asset.id, { disposalDate: today });
  await rejectsWith(financeDeep.revalueFixedAsset(asset.id, { revaluedCost: 5000 }), 409, 'ASSET_DISPOSED');
  await rejectsWith(financeDeep.impairFixedAsset(asset.id, { impairmentAmount: 100 }), 409, 'ASSET_DISPOSED');
});

test('v0.8.0 company books routing, company-scoped reports, masters and inventory', async () => {
  const today = utcDate();
  const company = await platform.createCompany({ code: nextCode('C8'), name: '账簿路由子公司', baseCurrencyCode: 'CNY' });
  assert.ok(company.ledgerId > 0);
  const ledger = (await db.query('SELECT * FROM ledgers WHERE id=?', [company.ledgerId])).rows[0];
  assert.equal(Number(ledger.company_id), Number(company.id));
  assert.equal(ledger.ledger_type, 'PRIMARY');

  const voucher = await db.transaction((tx) => accounting.postJournal(tx, {
    eventType: 'CASH_FLOW_TEST', sourceType: 'V080_COMPANY', sourceId: accounting.numericSourceId(), amountCents: 50000,
    summary: '子公司现金销售', date: today, companyId: company.id,
    journalLines: [
      { line_no: 1, account_code: '1002', account_name: '银行存款', side: 'DEBIT', amountCents: 50000 },
      { line_no: 2, account_code: '6001', account_name: '主营业务收入', side: 'CREDIT', amountCents: 50000 },
    ],
  }));
  const storedVoucher = (await db.query('SELECT ledger_id, company_id FROM vouchers WHERE id=?', [voucher.id])).rows[0];
  assert.equal(Number(storedVoucher.ledger_id), Number(company.ledgerId));
  assert.equal(Number(storedVoucher.company_id), Number(company.id));
  const income = await financeDeep.getIncomeStatement({ periodCode: today.slice(0, 7), companyId: company.id });
  assert.equal(income.companyId, Number(company.id));
  assert.equal(income.revenue.totalCents, 50000);
  assert.equal(income.netIncomeCents, 50000);
  const balance = await financeDeep.getBalanceSheet(today.slice(0, 7), { companyId: company.id });
  assert.equal(balance.assets.totalCents, 50000);
  assert.equal(balance.equity.totalWithNetIncomeCents, 50000);
  const trial = await financeDeep.getLedgerTrialBalance({ periodCode: today.slice(0, 7), companyId: company.id });
  assert.equal(trial.companyId, Number(company.id));
  assert.equal(trial.balanced, true);

  // Masters carry company_id and list/inventory queries respect the company filter.
  const item2 = await createItem(nextCode('FG-C8'), { companyId: company.id });
  const item1s = await operations.listMasters('items', { companyId: 1 });
  const item2s = await operations.listMasters('items', { companyId: company.id });
  assert.ok(item2s.some((item) => Number(item.id) === Number(item2)));
  assert.ok(!item2s.some((item) => Number(item.id) === 1));
  assert.ok(item1s.every((item) => Number(item.company_id) === 1));
  await rejectsWith(operations.createMaster('items', { code: nextCode('BAD-C'), name: '无效公司', itemType: 'RAW', unit: '件', companyId: 999999 }), 400, 'COMPANY_NOT_FOUND');
  await rejectsWith(operations.createMaster('items', { code: nextCode('BAD-G'), name: '无效物料组', itemType: 'RAW', unit: '件', itemGroupId: 999999 }), 400, 'ITEM_GROUP_NOT_FOUND');
  const group = await mrp.createItemGroup({ code: nextCode('GRP8'), name: 'v0.8 物料组', timeFenceDays: 2 });
  const groupedItem = await operations.createMaster('items', { code: nextCode('FG-GRP'), name: '物料组物料', itemType: 'RAW', unit: '件', standardCost: 10, itemGroupId: group.id, forecastConsumptionDays: 14, companyId: company.id });
  const storedItem = (await db.query('SELECT item_group_id, forecast_consumption_days, company_id FROM items WHERE id=?', [groupedItem])).rows[0];
  assert.equal(Number(storedItem.item_group_id), Number(group.id));
  assert.equal(Number(storedItem.forecast_consumption_days), 14);
  assert.equal(Number(storedItem.company_id), Number(company.id));
  const companyInventory = await inventory.getInventory({ companyId: company.id });
  assert.ok(companyInventory.every((row) => Number(row.company_id ?? company.id) === Number(company.id)));

  // Consolidation aggregates company statements and applies intercompany eliminations.
  const period = await currentPeriod();
  const consolidation = await financeAdvanced.getConsolidationReport({
    periodCode: period.period_code, companyIds: [1, company.id],
    eliminations: { intercompanyReceivablesCents: 1000, intercompanyPayablesCents: 1000, intercompanyRevenueCents: 20000, intercompanyExpenseCents: 15000 },
  });
  assert.equal(consolidation.companyCount, 2);
  assert.equal(consolidation.companies.length, 2);
  const first = consolidation.companies.find((entry) => Number(entry.companyId) === 1);
  const second = consolidation.companies.find((entry) => Number(entry.companyId) === Number(company.id));
  assert.equal(second.revenueCents, 50000);
  assert.equal(consolidation.eliminations.intercompanyRevenueCents, 20000);
  assert.equal(consolidation.consolidated.revenueCents, first.revenueCents + second.revenueCents - 20000);
  assert.equal(consolidation.consolidated.expenseCents, first.expenseCents + second.expenseCents - 15000);
  assert.equal(consolidation.consolidated.netIncomeCents, consolidation.consolidated.revenueCents - consolidation.consolidated.expenseCents);
  assert.equal(consolidation.consolidated.totalAssetsCents, first.assetTotalCents + second.assetTotalCents - 1000);
  assert.equal(consolidation.consolidated.totalLiabilitiesCents, first.liabilityTotalCents + second.liabilityTotalCents - 1000);
  assert.equal(consolidation.consolidated.totalEquityCents, consolidation.consolidated.totalAssetsCents - consolidation.consolidated.totalLiabilitiesCents);
  await rejectsWith(financeAdvanced.getConsolidationReport({ periodCode: period.period_code, eliminations: { intercompanyRevenueCents: -1 } }), 400, 'INVALID_ELIMINATION');
  await rejectsWith(financeAdvanced.getConsolidationReport({ periodCode: period.period_code, companyIds: [999999] }), 404, 'COMPANY_NOT_FOUND');
});

test('v0.8.0 tax return surtax/income tax, idempotent accrual, FX translation reserve and indirect cash flow', async () => {
  const today = utcDate();
  const period = await currentPeriod();
  const periodCode = period.period_code;
  await financeDeep.setExchangeRate({ fromCurrency: 'USD', toCurrency: 'CNY', rate: 7.0, effectiveDate: today });

  // Domestic sale at 13% output VAT and a USD sale for FX translation reserve.
  const itemId = await stockedItem(nextCode('FG-VAT8'), { standardCost: 50, unitPrice: 50, quantity: 30 });
  const customerId = await operations.createMaster('customers', { code: nextCode('CUS-VAT8'), name: '税务客户', creditLimit: 0, paymentDays: 30 });
  const orderId = await operations.createSalesOrder({ customerId, warehouseId: 1, lines: [{ itemId, quantity: 10, unitPrice: 100 }] });
  const lineId = Number((await db.query('SELECT id FROM sales_order_lines WHERE order_id=? ORDER BY id', [orderId])).rows[0].id);
  await operations.deliverSalesOrder(orderId);
  const taxInvoice = await operations.invoiceSalesOrder(orderId, [{ lineId, quantity: 10, taxCode: 'VAT13' }]);
  assert.equal(taxInvoice.taxCents, 13000);
  assert.equal(taxInvoice.amountCents, 113000);

  await db.transaction((tx) => accounting.postJournal(tx, {
    eventType: 'CASH_FLOW_TEST', sourceType: 'V080_PROFIT', sourceId: accounting.numericSourceId(), amountCents: 500000,
    summary: 'v0.8 盈利测试收入', date: today,
    journalLines: [
      { line_no: 1, account_code: '1002', account_name: '银行存款', side: 'DEBIT', amountCents: 500000 },
      { line_no: 2, account_code: '6001', account_name: '主营业务收入', side: 'CREDIT', amountCents: 500000 },
    ],
  }));
  const usdOrder = await operations.createSalesOrder({ customerId, warehouseId: 1, currencyCode: 'USD', exchangeRate: 7.0, lines: [{ itemId, quantity: 1, unitPrice: 70 }] });
  const usdLineId = Number((await db.query('SELECT id FROM sales_order_lines WHERE order_id=? ORDER BY id', [usdOrder])).rows[0].id);
  await operations.deliverSalesOrder(usdOrder);
  const usdInvoice = await operations.invoiceSalesOrder(usdOrder, [{ lineId: usdLineId, quantity: 1 }]);
  assert.equal(usdInvoice.currencyCode, 'USD');
  assert.equal(usdInvoice.amountCents, 7000);

  const taxReturn = await financeAdvanced.getTaxReturn({ periodCode, surtaxRates: { city: 7, education: 3, localEducation: 2 }, incomeTaxRate: 25 });
  assert.ok(taxReturn.output.totalTaxCents >= 13000);
  assert.ok(taxReturn.surtax.baseVatCents >= 13000);
  assert.equal(taxReturn.surtax.rates.city, 7);
  assert.equal(taxReturn.surtax.totalCents, taxReturn.surtax.cityCents + taxReturn.surtax.educationCents + taxReturn.surtax.localEducationCents);
  assert.equal(taxReturn.surtax.cityCents, Math.round(taxReturn.surtax.baseVatCents * 7 / 100));
  assert.ok(taxReturn.incomeTax.profitBeforeTaxCents > 0);
  assert.equal(taxReturn.incomeTax.incomeTaxCents, Math.round(taxReturn.incomeTax.profitBeforeTaxCents * 25 / 100));
  await rejectsWith(financeAdvanced.getTaxReturn({ periodCode, surtaxRates: { city: 120 } }), 400, 'INVALID_SURTAX_RATE');
  await rejectsWith(financeAdvanced.getTaxReturn({ periodCode, incomeTaxRate: 101 }), 400, 'INVALID_INCOME_TAX_RATE');

  const voucherCountBefore = Number((await db.query("SELECT COUNT(*) AS count FROM vouchers WHERE summary LIKE '%计提%'")).rows[0].count);
  const accrual = await financeAdvanced.accruePeriodTaxes({ periodCode, surtaxRates: { city: 7, education: 3, localEducation: 2 }, incomeTaxRate: 25 });
  assert.ok(accrual.surtaxVoucherId);
  assert.ok(accrual.incomeTaxVoucherId);
  assert.match(accrual.surtaxVoucherNo, /^JV-/);
  const surtaxLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [accrual.surtaxVoucherId])).rows;
  assert.deepEqual(surtaxLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['6403', accrual.surtax.totalCents, 0],
    ['2224', 0, accrual.surtax.totalCents],
  ]);
  const incomeTaxLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [accrual.incomeTaxVoucherId])).rows;
  assert.deepEqual(incomeTaxLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['6801', accrual.incomeTax.incomeTaxCents, 0],
    ['2225', 0, accrual.incomeTax.incomeTaxCents],
  ]);
  const accrualAgain = await financeAdvanced.accruePeriodTaxes({ periodCode, surtaxRates: { city: 7, education: 3, localEducation: 2 }, incomeTaxRate: 25 });
  assert.equal(accrualAgain.surtaxVoucherId, accrual.surtaxVoucherId);
  assert.equal(accrualAgain.incomeTaxVoucherId, accrual.incomeTaxVoucherId);
  const voucherCountAfter = Number((await db.query("SELECT COUNT(*) AS count FROM vouchers WHERE summary LIKE '%计提%'")).rows[0].count);
  const repeatedSameIds = await db.transaction(async (tx) => {
    // second accrue call was idempotent: no duplicate 附加税/所得税 vouchers exist for this period
    const rows = (await tx.query("SELECT COUNT(*) AS count FROM vouchers WHERE summary LIKE ? OR summary LIKE ?", [`%附加税%${periodCode}%`, `%所得税%${periodCode}%`])).rows[0];
    return Number(rows.count);
  });
  assert.equal(voucherCountAfter, voucherCountBefore + 2);
  assert.equal(repeatedSameIds, 2);

  // FX translation difference: open USD receivable translated at 7.5 instead of 7.0 credits equity reserve 4001.
  await financeDeep.setExchangeRate({ fromCurrency: 'USD', toCurrency: 'CNY', rate: 7.5, effectiveDate: today });
  await rejectsWith(financeAdvanced.postTranslationReserve({ periodCode, date: '2026-02-30' }), 400, 'INVALID_TRANSLATION_DATE');
  const reserve = await financeAdvanced.postTranslationReserve({ periodCode, rates: { USD: 7.5 } });
  const usd = reserve.currencies.find((entry) => entry.currencyCode === 'USD');
  assert.ok(usd);
  assert.equal(usd.closingRate, 7.5);
  assert.equal(usd.receivableDiffCents, 500);
  assert.equal(usd.netDiffCents, 500);
  assert.equal(reserve.totalDifferenceCents, 500);
  assert.ok(reserve.voucherNo);
  const reserveLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [reserve.voucherId])).rows;
  assert.deepEqual(reserveLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['1122', 500, 0],
    ['4001', 0, 500],
  ]);
  const reserveRepeat = await financeAdvanced.postTranslationReserve({ periodCode, rates: { USD: 7.5 } });
  assert.equal(reserveRepeat.voucherId, reserve.voucherId, '折算差额凭证按期间幂等');

  // Indirect cash flow statement reconciles to the direct operating cash flow.
  const indirect = await financeAdvanced.getCashFlowIndirect({ periodCode });
  assert.equal(indirect.method, 'INDIRECT');
  assert.equal(indirect.operatingCashFlowCents, indirect.netIncomeCents + indirect.adjustmentTotalCents + indirect.workingCapitalCents);
  assert.equal(indirect.netChangeCents, indirect.operatingCashFlowCents + indirect.investingCashFlowCents + indirect.financingCashFlowCents);
  assert.equal(indirect.reconciles, true, `间接法经营现金流 ${indirect.operatingCashFlowCents} 应与直接法 ${indirect.directOperatingCashFlowCents} 一致`);
  assert.ok(Array.isArray(indirect.adjustments));
  assert.ok(Array.isArray(indirect.workingCapital));
  const direct = await financeAdvanced.getCashFlowStatement({ periodCode });
  assert.equal(indirect.directOperatingCashFlowCents, direct.operating.totalCents);
  const indirectCompany = await financeAdvanced.getCashFlowIndirect({ periodCode, companyId: 1 });
  assert.equal(indirectCompany.companyId, 1);
});
