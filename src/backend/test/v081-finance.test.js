import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let temporaryDirectory;
let db;
let closeDatabase;
let initializeDatabase;
let finance;
let financeDeep;
let financeAdvanced;
let platform;
let utcDate;
let currentPeriod;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-v081-finance-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  finance = await import('../src/finance.js');
  financeDeep = await import('../src/finance-deep.js');
  financeAdvanced = await import('../src/finance-advanced.js');
  platform = await import('../src/platform.js');
  ({ utcDate, currentPeriod } = await import('../src/accounting.js'));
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

test('v0.8.1 finance: tax return adjustments, statutory returns and deferred tax accrual', async () => {
  const periodCode = (await currentPeriod()).period_code;
  const income = await financeDeep.getIncomeStatement({ periodCode });
  const profit = income.netIncomeCents;
  await rejectsWith(financeAdvanced.getTaxReturn({ periodCode, taxAdjustments: { researchSuperDeductionCents: -1 } }), 400, 'INVALID_TAX_ADJUSTMENT');
  await rejectsWith(financeAdvanced.getTaxReturn({ periodCode, taxAdjustments: { lossCarryforwardCents: -1 } }), 400, 'INVALID_TAX_ADJUSTMENT');
  await rejectsWith(financeAdvanced.getTaxReturn({ periodCode, incomeTaxRate: 101 }), 400, 'INVALID_INCOME_TAX_RATE');

  const taxReturn = await financeAdvanced.getTaxReturn({
    periodCode, incomeTaxRate: 25,
    taxAdjustments: { permanentDifferencesCents: 100000, researchSuperDeductionCents: 40000, lossCarryforwardCents: 20000 },
  });
  const expectedTaxable = Math.max(0, profit + 100000 - 40000 - 20000);
  const expectedIncomeTax = expectedTaxable > 0 ? Math.round(expectedTaxable * 25 / 100) : 0;
  assert.equal(taxReturn.incomeTax.profitBeforeTaxCents, profit);
  assert.equal(taxReturn.incomeTax.permanentDifferencesCents, 100000);
  assert.equal(taxReturn.incomeTax.researchSuperDeductionCents, 40000);
  assert.equal(taxReturn.incomeTax.lossCarryforwardCents, 20000);
  assert.equal(taxReturn.incomeTax.taxableIncomeCents, expectedTaxable);
  assert.equal(taxReturn.incomeTax.incomeTaxCents, expectedIncomeTax);
  assert.equal(taxReturn.statutoryReturns.vatReturn.netTaxPayableCents, taxReturn.netTaxPayableCents);
  assert.equal(taxReturn.statutoryReturns.vatReturn.outputTaxCents, taxReturn.output.totalTaxCents);
  assert.equal(taxReturn.statutoryReturns.surtaxReturn.totalCents, taxReturn.surtax.totalCents);
  assert.deepEqual(taxReturn.statutoryReturns.surtaxReturn.items.map((item) => item.code), ['CITY', 'EDUCATION', 'LOCAL_EDUCATION']);
  assert.equal(taxReturn.statutoryReturns.incomeTaxReturn.accountingProfitCents, profit);
  assert.equal(taxReturn.statutoryReturns.incomeTaxReturn.taxableIncomeCents, expectedTaxable);
  assert.equal(taxReturn.statutoryReturns.incomeTaxReturn.taxPayableCents, expectedIncomeTax);
  assert.equal(taxReturn.statutoryReturns.incomeTaxReturn.adjustmentItems.length, 4);
  assert.equal(taxReturn.statutoryReturns.incomeTaxReturn.adjustmentItems.find((item) => item.code === 'PERMANENT_DIFF').amountCents, 100000);
  assert.equal(taxReturn.statutoryReturns.incomeTaxReturn.adjustmentItems.find((item) => item.code === 'RESEARCH_SUPER_DEDUCTION').amountCents, -40000);

  // Deferred tax: positive -> DTL 2226, negative -> DTA 1811.
  const accrued = await financeAdvanced.accruePeriodTaxes({
    periodCode, incomeTaxRate: 25, taxAdjustments: { permanentDifferencesCents: 100000 }, deferredTaxCents: 5000,
  });
  assert.equal(accrued.deferredTax.amountCents, 5000);
  assert.ok(accrued.deferredTax.voucherId);
  const dtlLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [accrued.deferredTax.voucherId])).rows;
  assert.deepEqual(dtlLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['6801', 5000, 0],
    ['2226', 0, 5000],
  ]);
  const repeated = await financeAdvanced.accruePeriodTaxes({
    periodCode, incomeTaxRate: 25, taxAdjustments: { permanentDifferencesCents: 100000 }, deferredTaxCents: 5000,
  });
  assert.equal(repeated.deferredTax.voucherId, accrued.deferredTax.voucherId, '递延所得税计提按期间幂等');

  // A second period isolates the deductible temporary difference (DTA 1811).
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
  await db.query("INSERT INTO accounting_periods (period_code, start_date, end_date, status, created_at, updated_at) VALUES ('2027-01', '2027-01-01', '2027-01-31', 'OPEN', ?, ?)", [now, now]);
  const dta = await financeAdvanced.accruePeriodTaxes({ periodCode: '2027-01', deferredTaxCents: -3000 });
  assert.equal(dta.deferredTax.amountCents, -3000);
  const dtaLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [dta.deferredTax.voucherId])).rows;
  assert.deepEqual(dtaLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['1811', 3000, 0],
    ['6801', 0, 3000],
  ]);
});

test('v0.8.1 finance: FX exposure, statement translation and consolidation with NCI/equity/unrealized profit', async () => {
  const periodCode = (await currentPeriod()).period_code;
  const voucherDate = `${periodCode}-15`;
  await finance.createManualVoucher({
    summary: '外币敞口测试凭证', voucherDate,
    lines: [
      { accountCode: '1002', debit: 1000, credit: 0 },
      { accountCode: '1122', debit: 500, credit: 0 },
      { accountCode: '2203', debit: 0, credit: 1000 },
      { accountCode: '4001', debit: 0, credit: 500 },
    ],
  });
  const exposure = await financeAdvanced.getFxExposure({ periodCode });
  assert.equal(exposure.nonMonetary.restatedAtClosingRate, false);
  const monetaryCodes = exposure.monetary.accounts.map((account) => account.accountCode);
  assert.ok(monetaryCodes.includes('1002'));
  assert.ok(monetaryCodes.includes('1122'));
  assert.ok(monetaryCodes.includes('2203'));
  const nonMonetaryCodes = exposure.nonMonetary.accounts.map((account) => account.accountCode);
  assert.ok(nonMonetaryCodes.includes('4001') === false, '权益类科目不属于货币性资产/负债暴露');
  assert.ok(exposure.monetary.accounts.every((account) => ['1001', '1002', '1012', '1121', '1122', '1123', '2201', '2202', '2203', '2211', '2221', '2222', '2223', '2224', '2225', '2226', '2241', '2501', '2502'].includes(account.accountCode)));
  assert.equal(exposure.monetary.totalCents, exposure.monetary.accounts.reduce((sum, account) => sum + account.balanceCents, 0));
  assert.ok(Array.isArray(exposure.openFxItems));

  // Statement translation: assets/liabilities at closing, equity at historical, P&L at average.
  await rejectsWith(financeAdvanced.translateStatements({ periodCode, closingRate: 0 }), 400, 'INVALID_TRANSLATION_RATE');
  await rejectsWith(financeAdvanced.translateStatements({ periodCode, closingRate: 7.2, averageRate: -1 }), 400, 'INVALID_TRANSLATION_RATE');
  const translated = await financeAdvanced.translateStatements({ periodCode, closingRate: 7.2, averageRate: 7, historicalRate: 7.1 });
  assert.equal(translated.rates.closing, 7.2);
  assert.equal(translated.assetsTranslatedCents, translated.assets.reduce((sum, entry) => sum + entry.translatedCents, 0));
  assert.ok(translated.assets.every((entry) => entry.rate === 7.2 && entry.translatedCents === Math.round(entry.originalCents * 7.2)));
  assert.ok(translated.equity.every((entry) => entry.rate === 7.1));
  assert.ok(translated.revenue.every((entry) => entry.rate === 7));
  assert.equal(translated.netIncomeTranslatedCents, translated.revenueTranslatedCents - translated.expensesTranslatedCents);
  assert.equal(translated.translationDifferenceCents, translated.assetsTranslatedCents - translated.liabilitiesTranslatedCents - translated.equityTranslatedCents - translated.netIncomeTranslatedCents);
  const posted = await financeAdvanced.translateStatements({ periodCode, closingRate: 7.2, averageRate: 7, historicalRate: 7.1, post: true, date: voucherDate });
  assert.equal(posted.translationDifferenceCents, translated.translationDifferenceCents);
  if (posted.translationDifferenceCents !== 0) {
    assert.ok(posted.voucherId);
    const lines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [posted.voucherId])).rows;
    const debitTotal = lines.reduce((sum, line) => sum + Number(line.debit_cents), 0);
    const creditTotal = lines.reduce((sum, line) => sum + Number(line.credit_cents), 0);
    assert.equal(debitTotal, creditTotal);
    assert.ok(lines.some((line) => line.account_code === '4001'));
  }

  // Consolidation: second company 80% owned, intercompany eliminations, unrealized profit, equity investment and NCI.
  const company2 = await platform.createCompany({ code: nextCode('C81'), name: '子公司' });
  await finance.createManualVoucher({
    summary: '子公司收入凭证', voucherDate, ledgerId: company2.ledgerId,
    lines: [
      { accountCode: '1002', debit: 3000, credit: 0 },
      { accountCode: '6001', debit: 0, credit: 3000 },
    ],
  });
  await db.query('UPDATE companies SET ownership_percent=80 WHERE id=?', [company2.id]);
  const eliminations = {
    intercompanyReceivablesCents: 10000, intercompanyPayablesCents: 10000,
    intercompanyRevenueCents: 20000, intercompanyExpenseCents: 15000,
    unrealizedProfitCents: 5000, equityInvestmentCents: 30000,
  };
  const report = await financeAdvanced.getConsolidationReport({ periodCode, companyIds: [1, company2.id], eliminations });
  assert.equal(report.companyCount, 2);
  const child = report.companies.find((entry) => entry.companyId === Number(company2.id));
  assert.equal(child.ownershipPercent, 80);
  assert.equal(child.nonControllingInterestEquityCents, Math.round(child.equityTotalCents * 20 / 100));
  assert.equal(child.parentEquityCents, child.equityTotalCents - child.nonControllingInterestEquityCents);
  const sumRevenue = report.companies.reduce((sum, entry) => sum + entry.revenueCents, 0);
  const sumExpense = report.companies.reduce((sum, entry) => sum + entry.expenseCents, 0);
  const sumAssets = report.companies.reduce((sum, entry) => sum + entry.assetTotalCents, 0);
  const sumLiabilities = report.companies.reduce((sum, entry) => sum + entry.liabilityTotalCents, 0);
  assert.equal(report.consolidated.revenueCents, sumRevenue - 20000);
  assert.equal(report.consolidated.expenseCents, sumExpense - 15000);
  assert.equal(report.consolidated.netIncomeCents, sumRevenue - 20000 - (sumExpense - 15000) - 5000);
  assert.equal(report.consolidated.totalAssetsCents, sumAssets - 10000 - 5000 - 30000);
  assert.equal(report.consolidated.totalLiabilitiesCents, sumLiabilities - 10000);
  assert.equal(report.consolidated.totalEquityCents, report.consolidated.totalAssetsCents - report.consolidated.totalLiabilitiesCents);
  const expectedNciIncome = report.companies.reduce((sum, entry) => sum + Math.round(entry.netIncomeCents * (100 - entry.ownershipPercent) / 100), 0);
  assert.equal(report.consolidated.nonControllingInterestInIncomeCents, expectedNciIncome);
  assert.equal(report.consolidated.netIncomeAttributableToParentCents, report.consolidated.netIncomeCents - expectedNciIncome);
  assert.equal(report.consolidated.nonControllingInterestCents, report.companies.reduce((sum, entry) => sum + entry.nonControllingInterestEquityCents, 0));
  assert.equal(report.consolidated.equityAttributableToParentCents, report.consolidated.totalEquityCents - report.consolidated.nonControllingInterestCents);
  assert.equal(report.consolidated.unrealizedProfitEliminatedCents, 5000);
  assert.equal(report.consolidated.equityInvestmentEliminatedCents, 30000);
  const overridden = await financeAdvanced.getConsolidationReport({ periodCode, companyIds: [1, company2.id], eliminations: { ...eliminations, minorityInterestCents: 12345 } });
  assert.equal(overridden.consolidated.nonControllingInterestCents, 12345);
  // Cross-ledger selection: only company 2's ledger is included for company 2; company 1 falls back to its default books.
  const ledgerFiltered = await financeAdvanced.getConsolidationReport({ periodCode, companyIds: [1, company2.id], ledgerIds: [company2.ledgerId] });
  assert.deepEqual(ledgerFiltered.ledgerIds, [Number(company2.ledgerId)]);
  assert.equal(ledgerFiltered.companies.find((entry) => entry.companyId === Number(company2.id)).revenueCents, 300000);
  await db.query('UPDATE companies SET ownership_percent=120 WHERE id=?', [company2.id]);
  await rejectsWith(financeAdvanced.getConsolidationReport({ periodCode, companyIds: [company2.id] }), 400, 'INVALID_OWNERSHIP');
  await db.query('UPDATE companies SET ownership_percent=100 WHERE id=?', [company2.id]);
});

test('v0.8.1 finance: fixed asset revaluation retrospective depreciation and impairment reversal', async () => {
  const period = await currentPeriod();
  const asset = await financeDeep.createFixedAsset({
    assetNo: nextCode('FA81'), name: '重估追溯设备', category: 'EQUIPMENT',
    acquisitionDate: '2026-10-01', acquisitionCost: 10000, residualValue: 0, usefulLifeMonths: 10,
  });
  const revalued = await financeDeep.revalueFixedAsset(asset.id, { revaluedCost: 20000, revaluationDate: '2026-12-01' });
  assert.equal(revalued.revaluedCostCents, 2000000);
  assert.equal(revalued.accumulatedDepreciationCents, 0);
  assert.equal(revalued.retrospectiveAdjustmentCents, 400000, '重估前 2 个月按新原值追溯应计 400000');
  assert.equal(revalued.monthlyDepreciationAfterCents, 200000);
  const storedAsset = (await db.query('SELECT revaluation_date, accumulated_at_revaluation_cents FROM fixed_assets WHERE id=?', [asset.id])).rows[0];
  assert.equal(String(storedAsset.revaluation_date).slice(0, 10), '2026-12-01');
  assert.equal(Number(storedAsset.accumulated_at_revaluation_cents), 0);

  const depreciation = await financeDeep.runDepreciation({ periodCode: period.period_code });
  const entry = depreciation.entries.find((item) => Number(item.assetId) === Number(asset.id));
  assert.ok(entry);
  assert.equal(entry.catchUpCents, 400000);
  assert.equal(entry.baseMonthlyCents, 200000);
  assert.equal(entry.amountCents, 600000);
  assert.equal(entry.accumulatedCents, 600000);
  const afterRun = (await db.query('SELECT accumulated_depreciation_cents, last_depreciation_period FROM fixed_assets WHERE id=?', [asset.id])).rows[0];
  assert.equal(Number(afterRun.accumulated_depreciation_cents), 600000);
  assert.equal(afterRun.last_depreciation_period, period.period_code);

  // Impairment reversal: ceiling = remaining impairment and depreciable cost less accumulated depreciation.
  const asset2 = await financeDeep.createFixedAsset({
    assetNo: nextCode('FA81B'), name: '减值转回设备', category: 'EQUIPMENT',
    acquisitionDate: utcDate(), acquisitionCost: 10000, residualValue: 0, usefulLifeMonths: 10,
  });
  await rejectsWith(financeDeep.reverseFixedAssetImpairment(999999, {}), 404, 'ASSET_NOT_FOUND');
  await rejectsWith(financeDeep.reverseFixedAssetImpairment(asset2.id, {}), 409, 'NO_IMPAIRMENT_TO_REVERSE');
  const impaired = await financeDeep.impairFixedAsset(asset2.id, { impairmentAmount: 6000, impairmentDate: utcDate() });
  assert.equal(impaired.impairmentCents, 600000);
  await rejectsWith(financeDeep.reverseFixedAssetImpairment(asset2.id, { reversalAmount: 0 }), 400, 'INVALID_REVERSAL_AMOUNT');
  await rejectsWith(financeDeep.reverseFixedAssetImpairment(asset2.id, { reversalAmount: 6001 }), 409, 'IMPAIRMENT_REVERSAL_EXCEEDS_IMPAIRMENT');
  await rejectsWith(financeDeep.reverseFixedAssetImpairment(asset2.id, { reversalAmount: 5000 }), 409, 'IMPAIRMENT_REVERSAL_EXCEEDS_CARRYING');
  const reversed = await financeDeep.reverseFixedAssetImpairment(asset2.id, { reversalAmount: 4000, reversalDate: utcDate() });
  assert.equal(reversed.reversalCents, 400000);
  assert.equal(reversed.impairmentCents, 200000);
  assert.equal(reversed.carryingCents, 800000);
  const reversalLines = (await db.query('SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [reversed.voucherId])).rows;
  assert.deepEqual(reversalLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['1603', 400000, 0],
    ['6701', 0, 400000],
  ]);
  const remaining = await financeDeep.reverseFixedAssetImpairment(asset2.id, {});
  assert.equal(remaining.reversalCents, 200000);
  assert.equal(remaining.impairmentCents, 0);
  assert.equal(remaining.carryingCents, 1000000);
  await rejectsWith(financeDeep.reverseFixedAssetImpairment(asset2.id, {}), 409, 'NO_IMPAIRMENT_TO_REVERSE');
  await financeDeep.impairFixedAsset(asset2.id, { impairmentAmount: 500, impairmentDate: utcDate() });
  await financeDeep.disposeFixedAsset(asset2.id, { disposalDate: utcDate() });
  await rejectsWith(financeDeep.reverseFixedAssetImpairment(asset2.id, {}), 409, 'ASSET_DISPOSED');
});

test('v0.8.1 finance: indirect cash flow separates cash on hand from cash equivalents', async () => {
  const periodCode = (await currentPeriod()).period_code;
  const indirect = await financeAdvanced.getCashFlowIndirect({ periodCode });
  assert.ok(indirect.cashEquivalents);
  assert.equal(indirect.cashEquivalents.totalCents, indirect.cashEquivalents.cashOnHandCents + indirect.cashEquivalents.cashEquivalentsCents);
  assert.ok(Array.isArray(indirect.cashEquivalents.accounts));
  assert.ok(indirect.cashEquivalents.accounts.every((account) => ['1001', '1002', '1012'].includes(account.accountCode)));
  for (const account of indirect.cashEquivalents.accounts) {
    if (account.accountCode === '1012') assert.ok(indirect.cashEquivalents.cashEquivalentsCents !== 0 || account.closingCents === 0);
    else assert.ok(indirect.cashEquivalents.cashOnHandCents !== 0 || account.closingCents === 0);
  }
});
