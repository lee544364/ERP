import { db, lockClause } from './db.js';
import { fail } from './errors.js';
import { assertIsoDate } from './bounds.js';
import { documentNo, numericSourceId, postJournal, utcDate, utcNow } from './accounting.js';
import { getBalanceSheet, getIncomeStatement } from './finance-deep.js';

const rows = async (tx, sql, parameters = []) => (await tx.query(sql, parameters)).rows;
const CASH_ACCOUNT_CODES = ['1001', '1002', '1012'];
const INVESTING_ACCOUNT_CODES = ['1601', '1602', '1603', '1611'];
const FINANCING_ACCOUNT_CODES = ['2001', '2501', '2502'];
const NON_OPERATING_ACCOUNT_CODES = [...INVESTING_ACCOUNT_CODES, ...FINANCING_ACCOUNT_CODES];

async function periodRange(queryable, periodCode) {
  const period = await rows(queryable, 'SELECT period_code, start_date, end_date, status FROM accounting_periods WHERE period_code=?', [periodCode]);
  if (!period.length) fail(404, 'PERIOD_NOT_FOUND', '会计期间不存在');
  return { periodCode, startDate: String(period[0].start_date).slice(0, 10), endDate: String(period[0].end_date).slice(0, 10), status: period[0].status };
}

// ---- Parallel ledger rules -------------------------------------------------------------------------------------

export async function createLedgerRule(input) {
  return db.transaction(async (tx) => {
    const sourceLedgerId = Number(input.sourceLedgerId);
    const targetLedgerId = Number(input.targetLedgerId);
    if (sourceLedgerId === targetLedgerId) fail(400, 'LEDGER_RULE_SAME_LEDGER', '源账簿与目标账簿不能相同');
    const ledgers = await rows(tx, 'SELECT id, code FROM ledgers WHERE id IN (?, ?) AND active_flag=1', [sourceLedgerId, targetLedgerId]);
    if (ledgers.length !== 2) fail(400, 'LEDGER_NOT_FOUND', '源账簿或目标账簿不存在或已停用');
    const eventType = String(input.eventType ?? '*').trim().toUpperCase() || '*';
    if (eventType !== '*' && !/^[A-Z0-9_]{2,32}$/.test(eventType)) fail(400, 'INVALID_EVENT_TYPE', '事件类型无效');
    const accounts = await rows(tx, 'SELECT account_code FROM gl_accounts WHERE account_code IN (?, ?) AND active_flag=1', [input.sourceAccountCode, input.targetAccountCode]);
    if (accounts.length < 1 || !accounts.some((row) => row.account_code === input.sourceAccountCode)) fail(400, 'GL_ACCOUNT_NOT_FOUND', '源科目不存在或已停用');
    if (!accounts.some((row) => row.account_code === input.targetAccountCode)) fail(400, 'GL_ACCOUNT_NOT_FOUND', '目标科目不存在或已停用');
    const multiplierBp = input.multiplierBp === undefined ? 10000 : Math.round(Number(input.multiplierBp));
    if (!Number.isFinite(multiplierBp) || multiplierBp < 0 || multiplierBp > 100000) fail(400, 'INVALID_MULTIPLIER', '折算比例必须在 0 到 100000 基点之间');
    const existing = await rows(tx, 'SELECT id FROM ledger_rules WHERE target_ledger_id=? AND event_type=? AND source_account_code=?', [targetLedgerId, eventType, input.sourceAccountCode]);
    if (existing.length) fail(409, 'LEDGER_RULE_EXISTS', '该目标账簿的科目映射规则已存在');
    const now = utcNow();
    const result = await tx.query(
      'INSERT INTO ledger_rules (source_ledger_id, target_ledger_id, event_type, source_account_code, target_account_code, multiplier_bp, active_flag, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)',
      [sourceLedgerId, targetLedgerId, eventType, input.sourceAccountCode, input.targetAccountCode, multiplierBp, now, now],
    );
    return { id: Number(result.insertId), sourceLedgerId, targetLedgerId, eventType, sourceAccountCode: input.sourceAccountCode, targetAccountCode: input.targetAccountCode, multiplierBp };
  });
}

export async function listLedgerRules() {
  return (await db.query(`SELECT r.*, sl.code AS source_ledger_code, tl.code AS target_ledger_code
    FROM ledger_rules r JOIN ledgers sl ON sl.id=r.source_ledger_id JOIN ledgers tl ON tl.id=r.target_ledger_id
    ORDER BY r.target_ledger_id, r.event_type, r.source_account_code`)).rows;
}

// ---- Foreign currency revaluation -----------------------------------------------------------------------------

async function closingRateFor(tx, currencyCode, baseCurrency, date) {
  if (currencyCode === baseCurrency) return 1;
  const direct = await rows(tx, 'SELECT rate FROM exchange_rates WHERE from_currency=? AND to_currency=? AND effective_date<=? ORDER BY effective_date DESC, id DESC LIMIT 1', [currencyCode, baseCurrency, date]);
  if (direct.length) return Number(direct[0].rate);
  const inverse = await rows(tx, 'SELECT rate FROM exchange_rates WHERE from_currency=? AND to_currency=? AND effective_date<=? ORDER BY effective_date DESC, id DESC LIMIT 1', [baseCurrency, currencyCode, date]);
  if (inverse.length && Number(inverse[0].rate) > 0) return 1 / Number(inverse[0].rate);
  return null;
}

/**
 * Period-end revaluation of open foreign-currency receivables/payables. Each open item is translated at the
 * closing rate; the difference is posted to 6604 汇兑损益 and the open item is restated in base currency.
 */
export async function runFxRevaluation(input = {}, actor = null) {
  return db.transaction(async (tx) => {
    const periodCode = input.periodCode ?? utcDate().slice(0, 7);
    const period = await periodRange(tx, periodCode);
    const date = input.date ?? period.endDate;
    assertIsoDate(date, 'INVALID_REVALUATION_DATE', '重估日期');
    const baseRows = await rows(tx, 'SELECT code FROM currencies WHERE is_base=1 LIMIT 1');
    const baseCurrency = baseRows[0]?.code ?? 'CNY';
    const openItems = await rows(tx, `SELECT * FROM subledger_items WHERE status IN ('OPEN','PARTIAL') AND open_amount_cents>0 AND currency_code<>? ORDER BY party_type, party_id, id${lockClause()}`, [baseCurrency]);
    const now = utcNow();
    const byCurrency = new Map();
    for (const item of openItems) {
      const code = String(item.currency_code).toUpperCase();
      const list = byCurrency.get(code) ?? [];
      list.push(item);
      byCurrency.set(code, list);
    }
    const results = [];
    const journalLines = [];
    let lineNo = 0;
    let debitTotal = 0;
    let creditTotal = 0;
    let totalNetDiffCents = 0;
    for (const [currencyCode, items] of byCurrency) {
      const existing = await rows(tx, 'SELECT id, run_no FROM fx_revaluations WHERE period_code=? AND currency_code=?', [periodCode, currencyCode]);
      if (existing.length) fail(409, 'FX_REVALUATION_EXISTS', `币种 ${currencyCode} 在期间 ${periodCode} 已完成重估（${existing[0].run_no}）`);
      const override = input.rates?.[currencyCode];
      const closingRate = override !== undefined && override !== null ? Number(override) : await closingRateFor(tx, currencyCode, baseCurrency, date);
      if (!(closingRate > 0)) fail(400, 'EXCHANGE_RATE_NOT_FOUND', `币种 ${currencyCode} 在 ${date} 没有可用期末汇率`);
      let receivableDiffCents = 0;
      let payableDiffCents = 0;
      for (const item of items) {
        const itemRate = Number(item.exchange_rate) > 0 ? Number(item.exchange_rate) : closingRate;
        const foreignOpenCents = Math.round(Number(item.open_amount_cents) / itemRate);
        const convertedCents = Math.round(foreignOpenCents * closingRate);
        const diff = convertedCents - Number(item.open_amount_cents);
        if (diff !== 0) {
          if (item.party_type === 'CUSTOMER') receivableDiffCents += diff;
          else payableDiffCents += diff;
          await tx.query('UPDATE subledger_items SET open_amount_cents=?, exchange_rate=?, updated_at=? WHERE id=?', [convertedCents, closingRate, now, item.id]);
        } else {
          await tx.query('UPDATE subledger_items SET exchange_rate=?, updated_at=? WHERE id=?', [closingRate, now, item.id]);
        }
      }
      const netDiffCents = receivableDiffCents - payableDiffCents;
      if (receivableDiffCents > 0) { lineNo += 1; debitTotal += receivableDiffCents; journalLines.push({ line_no: lineNo, account_code: '1122', account_name: '应收账款', side: 'DEBIT', amountCents: receivableDiffCents }); }
      else if (receivableDiffCents < 0) { lineNo += 1; creditTotal += -receivableDiffCents; journalLines.push({ line_no: lineNo, account_code: '1122', account_name: '应收账款', side: 'CREDIT', amountCents: -receivableDiffCents }); }
      if (payableDiffCents > 0) { lineNo += 1; creditTotal += payableDiffCents; journalLines.push({ line_no: lineNo, account_code: '2203', account_name: '应付账款', side: 'CREDIT', amountCents: payableDiffCents }); }
      else if (payableDiffCents < 0) { lineNo += 1; debitTotal += -payableDiffCents; journalLines.push({ line_no: lineNo, account_code: '2203', account_name: '应付账款', side: 'DEBIT', amountCents: -payableDiffCents }); }
      totalNetDiffCents += netDiffCents;
      const runNo = documentNo('FXR');
      results.push({ runNo, currencyCode, closingRate, receivableDiffCents, payableDiffCents, netDiffCents, itemCount: items.length, openingRate: items.map((item) => Number(item.exchange_rate)) });
    }
    if (!results.length) {
      return { periodCode, date, baseCurrency, currencies: [], itemCount: 0, totalNetDiffCents: 0, voucherId: null, voucherNo: null };
    }
    if (totalNetDiffCents > 0) { lineNo += 1; creditTotal += totalNetDiffCents; journalLines.push({ line_no: lineNo, account_code: '6604', account_name: '汇兑损益', side: 'CREDIT', amountCents: totalNetDiffCents }); }
    else if (totalNetDiffCents < 0) { lineNo += 1; debitTotal += -totalNetDiffCents; journalLines.push({ line_no: lineNo, account_code: '6604', account_name: '汇兑损益', side: 'DEBIT', amountCents: -totalNetDiffCents }); }
    let voucherId = null;
    let voucherNo = null;
    if (journalLines.length >= 2) {
      const voucher = await postJournal(tx, {
        eventType: 'FX_REVALUATION', sourceType: 'FX_REVALUATION', sourceId: numericSourceId(), amountCents: debitTotal,
        summary: `外币期末重估 ${periodCode}${actor?.username ? ` / ${actor.username}` : ''}`, date, journalLines,
      });
      voucherId = voucher.id;
      voucherNo = voucher.voucher_no;
    }
    for (const entry of results) {
      await tx.query(
        'INSERT INTO fx_revaluations (run_no, period_code, currency_code, closing_rate, receivable_diff_cents, payable_diff_cents, net_diff_cents, voucher_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [entry.runNo, periodCode, entry.currencyCode, entry.closingRate, entry.receivableDiffCents, entry.payableDiffCents, entry.netDiffCents, voucherId, now],
      );
    }
    return {
      periodCode, date, baseCurrency, voucherId, voucherNo, totalNetDiffCents,
      currencies: results.map(({ runNo, currencyCode, closingRate, receivableDiffCents, payableDiffCents, netDiffCents, itemCount }) => ({ runNo, currencyCode, closingRate, receivableDiffCents, payableDiffCents, netDiffCents, itemCount })),
    };
  });
}

export async function listFxRevaluations({ periodCode } = {}) {
  const where = periodCode ? 'WHERE f.period_code=?' : '';
  return (await db.query(`SELECT f.*, v.voucher_no FROM fx_revaluations f LEFT JOIN vouchers v ON v.id=f.voucher_id ${where} ORDER BY f.id DESC LIMIT 200`, periodCode ? [periodCode] : [])).rows;
}

// ---- Statutory reports: cash flow and equity changes ----------------------------------------------------------

export async function getCashFlowStatement({ periodCode = utcDate().slice(0, 7), ledgerId = null, companyId = null } = {}) {
  const period = await periodRange(db, periodCode);
  let ledgerFilter = '';
  const filterParameters = [];
  if (ledgerId) { ledgerFilter += ' AND v.ledger_id=?'; filterParameters.push(Number(ledgerId)); }
  if (companyId) { ledgerFilter += ' AND v.company_id=?'; filterParameters.push(Number(companyId)); }
  const parameters = [period.startDate, period.endDate, ...filterParameters];
  const lines = await rows(db, `SELECT v.id AS voucher_id, vl.account_code, ga.account_name, ga.account_type, vl.debit_cents, vl.credit_cents
    FROM voucher_lines vl JOIN vouchers v ON v.id=vl.voucher_id JOIN gl_accounts ga ON ga.account_code=vl.account_code
    WHERE v.status='POSTED' AND v.voucher_date>=? AND v.voucher_date<=? ${ledgerFilter} ORDER BY v.id, vl.line_no`, parameters);
  const sections = { OPERATING: new Map(), INVESTING: new Map(), FINANCING: new Map() };
  const voucherMap = new Map();
  for (const line of lines) {
    const list = voucherMap.get(Number(line.voucher_id)) ?? [];
    list.push(line);
    voucherMap.set(Number(line.voucher_id), list);
  }
  let netChangeCents = 0;
  for (const voucherLines of voucherMap.values()) {
    const cashLines = voucherLines.filter((line) => CASH_ACCOUNT_CODES.includes(line.account_code));
    if (!cashLines.length) continue;
    const counterparts = voucherLines.filter((line) => !CASH_ACCOUNT_CODES.includes(line.account_code));
    for (const line of counterparts) {
      // Since every voucher balances, the cash effect of a counterpart line is credit - debit.
      const flow = Number(line.credit_cents) - Number(line.debit_cents);
      if (flow === 0) continue;
      let category = 'OPERATING';
      if (INVESTING_ACCOUNT_CODES.includes(line.account_code)) category = 'INVESTING';
      else if (line.account_type === 'EQUITY' || FINANCING_ACCOUNT_CODES.includes(line.account_code)) category = 'FINANCING';
      const bucket = sections[category];
      const entry = bucket.get(line.account_code) ?? { accountCode: line.account_code, accountName: line.account_name, amountCents: 0 };
      entry.amountCents += flow;
      bucket.set(line.account_code, entry);
      netChangeCents += flow;
    }
  }
  const asSection = (bucket) => {
    const items = [...bucket.values()].filter((entry) => entry.amountCents !== 0).sort((left, right) => left.accountCode.localeCompare(right.accountCode));
    return { items, totalCents: items.reduce((sum, entry) => sum + entry.amountCents, 0) };
  };
  const placeholders = CASH_ACCOUNT_CODES.map(() => '?').join(',');
  const openingRows = await rows(db, `SELECT COALESCE(SUM(vl.debit_cents - vl.credit_cents), 0) AS balance
    FROM voucher_lines vl JOIN vouchers v ON v.id=vl.voucher_id
    WHERE v.status='POSTED' AND vl.account_code IN (${placeholders}) AND v.voucher_date<? ${ledgerFilter}`,
    [...CASH_ACCOUNT_CODES, period.startDate, ...filterParameters]);
  const closingRows = await rows(db, `SELECT COALESCE(SUM(vl.debit_cents - vl.credit_cents), 0) AS balance
    FROM voucher_lines vl JOIN vouchers v ON v.id=vl.voucher_id
    WHERE v.status='POSTED' AND vl.account_code IN (${placeholders}) AND v.voucher_date<=? ${ledgerFilter}`,
    [...CASH_ACCOUNT_CODES, period.endDate, ...filterParameters]);
  const operating = asSection(sections.OPERATING);
  const investing = asSection(sections.INVESTING);
  const financing = asSection(sections.FINANCING);
  const openingCashCents = Number(openingRows[0]?.balance ?? 0);
  const closingCashCents = Number(closingRows[0]?.balance ?? 0);
  return {
    periodCode, from: period.startDate, to: period.endDate, ledgerId: ledgerId ? Number(ledgerId) : null, companyId: companyId ? Number(companyId) : null,
    operating, investing, financing, netChangeCents,
    openingCashCents, closingCashCents, reconciles: openingCashCents + netChangeCents === closingCashCents,
  };
}

/**
 * Indirect-method cash flow (V009): starts from net income, adds non-cash P&L adjustments whose counterpart
 * is a non-operating balance account (e.g. depreciation/impairment) and working-capital movements, and
 * reconciles the resulting operating cash flow against the direct-method statement.
 */
export async function getCashFlowIndirect({ periodCode = utcDate().slice(0, 7), ledgerId = null, companyId = null } = {}) {
  const period = await periodRange(db, periodCode);
  const income = await getIncomeStatement({ periodCode, ledgerId, companyId });
  const direct = await getCashFlowStatement({ periodCode, ledgerId, companyId });
  let filter = '';
  const filterParameters = [];
  if (ledgerId) { filter += ' AND v.ledger_id=?'; filterParameters.push(Number(ledgerId)); }
  if (companyId) { filter += ' AND v.company_id=?'; filterParameters.push(Number(companyId)); }
  const cashPlaceholders = CASH_ACCOUNT_CODES.map(() => '?').join(',');
  const nonOperatingPlaceholders = NON_OPERATING_ACCOUNT_CODES.map(() => '?').join(',');
  // Working capital movements come from vouchers that do not touch investing/financing accounts.
  // Working-capital movements: all non-cash asset/liability accounts (excluding non-operating and equity
  // counterparts) from vouchers without non-operating/equity lines. Using account types instead of a fixed
  // account list keeps newly added balance-sheet accounts (e.g. 2202 GR/IR, 1408 WIP) reconciled.
  const wcRows = await rows(db, `SELECT vl.account_code, ga.account_name, SUM(vl.credit_cents - vl.debit_cents) AS cash_effect_cents
    FROM voucher_lines vl JOIN vouchers v ON v.id=vl.voucher_id JOIN gl_accounts ga ON ga.account_code=vl.account_code
    WHERE v.status='POSTED' AND v.voucher_date>=? AND v.voucher_date<=? ${filter}
      AND ga.account_type IN ('ASSET','LIABILITY')
      AND vl.account_code NOT IN (${cashPlaceholders}) AND vl.account_code NOT IN (${nonOperatingPlaceholders})
      AND NOT EXISTS (SELECT 1 FROM voucher_lines x WHERE x.voucher_id=v.id AND x.account_code IN (${nonOperatingPlaceholders}))
      AND NOT EXISTS (SELECT 1 FROM voucher_lines e JOIN gl_accounts ge ON ge.account_code=e.account_code WHERE e.voucher_id=v.id AND ge.account_type='EQUITY')
    GROUP BY vl.account_code, ga.account_name ORDER BY vl.account_code`,
  [period.startDate, period.endDate, ...filterParameters, ...CASH_ACCOUNT_CODES, ...NON_OPERATING_ACCOUNT_CODES, ...NON_OPERATING_ACCOUNT_CODES]);
  // Non-cash P&L adjustments: P&L vouchers with no cash line; counterpart non-operating balance lines are added back.
  const adjustmentRows = await rows(db, `SELECT vl.account_code, ga.account_name, SUM(vl.credit_cents - vl.debit_cents) AS adjustment_cents
    FROM voucher_lines vl JOIN vouchers v ON v.id=vl.voucher_id JOIN gl_accounts ga ON ga.account_code=vl.account_code
    WHERE v.status='POSTED' AND v.voucher_date>=? AND v.voucher_date<=? ${filter}
      AND (vl.account_code IN (${nonOperatingPlaceholders}) OR ga.account_type='EQUITY')
      AND NOT EXISTS (SELECT 1 FROM voucher_lines c WHERE c.voucher_id=v.id AND c.account_code IN (${cashPlaceholders}))
      AND EXISTS (SELECT 1 FROM voucher_lines p JOIN gl_accounts g2 ON g2.account_code=p.account_code WHERE p.voucher_id=v.id AND g2.account_type IN ('REVENUE','EXPENSE'))
    GROUP BY vl.account_code, ga.account_name ORDER BY vl.account_code`,
  [period.startDate, period.endDate, ...filterParameters, ...NON_OPERATING_ACCOUNT_CODES, ...CASH_ACCOUNT_CODES]);
  const workingCapital = wcRows.map((row) => ({ accountCode: row.account_code, accountName: row.account_name, cashFlowCents: Number(row.cash_effect_cents ?? 0) })).filter((row) => row.cashFlowCents !== 0);
  const adjustments = adjustmentRows.map((row) => ({ accountCode: row.account_code, accountName: row.account_name, amountCents: Number(row.adjustment_cents ?? 0) })).filter((row) => row.amountCents !== 0);
  const workingCapitalCents = workingCapital.reduce((sum, row) => sum + row.cashFlowCents, 0);
  const adjustmentTotalCents = adjustments.reduce((sum, row) => sum + row.amountCents, 0);
  const operatingCashFlowCents = income.netIncomeCents + adjustmentTotalCents + workingCapitalCents;
  // EQC breakdown (V010): separate cash on hand / bank balances (1001, 1002) from cash equivalents (1012 etc.)
  const cashBalances = await rows(db, `SELECT vl.account_code, ga.account_name, SUM(vl.debit_cents - vl.credit_cents) AS closing_cents
    FROM voucher_lines vl JOIN vouchers v ON v.id=vl.voucher_id JOIN gl_accounts ga ON ga.account_code=vl.account_code
    WHERE v.status='POSTED' AND v.voucher_date<=? AND vl.account_code IN (${cashPlaceholders}) ${filter}
    GROUP BY vl.account_code, ga.account_name ORDER BY vl.account_code`, [period.endDate, ...filterParameters, ...CASH_ACCOUNT_CODES]);
  const cashAccounts = cashBalances.map((row) => ({ accountCode: row.account_code, accountName: row.account_name, closingCents: Number(row.closing_cents ?? 0) }));
  const cashOnHandCents = cashAccounts.filter((row) => ['1001', '1002'].includes(row.accountCode)).reduce((sum, row) => sum + row.closingCents, 0);
  const cashEquivalentsCents = cashAccounts.filter((row) => !['1001', '1002'].includes(row.accountCode)).reduce((sum, row) => sum + row.closingCents, 0);
  return {
    periodCode, method: 'INDIRECT', from: period.startDate, to: period.endDate,
    ledgerId: ledgerId ? Number(ledgerId) : null, companyId: companyId ? Number(companyId) : null,
    netIncomeCents: income.netIncomeCents,
    adjustments, adjustmentTotalCents,
    workingCapital, workingCapitalCents,
    operatingCashFlowCents,
    investingCashFlowCents: direct.investing.totalCents,
    financingCashFlowCents: direct.financing.totalCents,
    netChangeCents: operatingCashFlowCents + direct.investing.totalCents + direct.financing.totalCents,
    directOperatingCashFlowCents: direct.operating.totalCents,
    reconciles: operatingCashFlowCents === direct.operating.totalCents,
    cashEquivalents: { cashOnHandCents, cashEquivalentsCents, totalCents: cashOnHandCents + cashEquivalentsCents, accounts: cashAccounts },
  };
}

export async function getEquityStatement({ periodCode = utcDate().slice(0, 7), ledgerId = null, companyId = null } = {}) {
  const period = await periodRange(db, periodCode);
  let ledgerFilter = '';
  const extraParameters = [];
  if (ledgerId) { ledgerFilter += ' AND v.ledger_id=?'; extraParameters.push(Number(ledgerId)); }
  if (companyId) { ledgerFilter += ' AND v.company_id=?'; extraParameters.push(Number(companyId)); }
  const equityAccounts = await rows(db, "SELECT account_code, account_name FROM gl_accounts WHERE account_type='EQUITY' AND active_flag=1 ORDER BY account_code");
  const balances = await rows(db, `SELECT vl.account_code,
    COALESCE(SUM(CASE WHEN v.voucher_date<? THEN vl.credit_cents - vl.debit_cents ELSE 0 END), 0) AS opening_cents,
    COALESCE(SUM(CASE WHEN v.voucher_date<=? THEN vl.credit_cents - vl.debit_cents ELSE 0 END), 0) AS closing_cents
    FROM voucher_lines vl JOIN vouchers v ON v.id=vl.voucher_id
    WHERE v.status='POSTED' AND v.voucher_date<=? AND vl.account_code IN (${equityAccounts.map(() => '?').join(',') || "''"}) ${ledgerFilter}
    GROUP BY vl.account_code`,
    [period.startDate, period.endDate, period.endDate, ...equityAccounts.map((row) => row.account_code), ...extraParameters]);
  const byAccount = new Map(balances.map((row) => [row.account_code, row]));
  const accounts = equityAccounts.map((account) => {
    const row = byAccount.get(account.account_code);
    const openingCents = Number(row?.opening_cents ?? 0);
    const closingCents = Number(row?.closing_cents ?? 0);
    return { accountCode: account.account_code, accountName: account.account_name, openingCents, changeCents: closingCents - openingCents, closingCents };
  });
  const incomeParameters = [period.startDate, period.endDate, ...extraParameters];
  const plRows = await rows(db, `SELECT ga.account_type, COALESCE(SUM(vl.debit_cents), 0) AS debit_cents, COALESCE(SUM(vl.credit_cents), 0) AS credit_cents
    FROM voucher_lines vl JOIN vouchers v ON v.id=vl.voucher_id JOIN gl_accounts ga ON ga.account_code=vl.account_code
    WHERE v.status='POSTED' AND v.voucher_date>=? AND v.voucher_date<=? AND ga.account_type IN ('REVENUE','EXPENSE') ${ledgerFilter}
    GROUP BY ga.account_type`, incomeParameters);
  let revenueCents = 0;
  let expenseCents = 0;
  for (const row of plRows) {
    if (row.account_type === 'REVENUE') revenueCents = Number(row.credit_cents) - Number(row.debit_cents);
    else expenseCents = Number(row.debit_cents) - Number(row.credit_cents);
  }
  const netIncomeCents = revenueCents - expenseCents;
  const totals = accounts.reduce((sum, account) => ({ openingCents: sum.openingCents + account.openingCents, changeCents: sum.changeCents + account.changeCents, closingCents: sum.closingCents + account.closingCents }), { openingCents: 0, changeCents: 0, closingCents: 0 });
  return {
    periodCode, from: period.startDate, to: period.endDate, ledgerId: ledgerId ? Number(ledgerId) : null, companyId: companyId ? Number(companyId) : null,
    accounts,
    totals: { ...totals, netIncomeCents, closingWithNetIncomeCents: totals.closingCents + netIncomeCents },
  };
}

// ---- Tax return summary (VAT output / input / reversals + surtax + income tax) -------------------------------

export async function getTaxReturn({ periodCode = utcDate().slice(0, 7), surtaxRates = {}, incomeTaxRate = 25, taxAdjustments = {} } = {}) {
  const period = await periodRange(db, periodCode);
  const fromDate = period.startDate;
  const toDate = period.endDate;
  const bucketKey = (rate, code) => `${Number(rate).toFixed(2)}|${code ?? ''}`;
  const mergeInto = (map, key, code, rate, taxableCents, taxCents) => {
    const entry = map.get(key) ?? { taxCode: code ?? null, ratePercent: Number(rate), taxableCents: 0, taxCents: 0 };
    entry.taxableCents += taxableCents;
    entry.taxCents += taxCents;
    map.set(key, entry);
  };
  // Output tax: line-level tax codes first.
  const outputLines = await rows(db, `SELECT l.tax_code_id, t.code AS tax_code_code, l.tax_rate, SUM(l.invoiced_quantity * l.unit_price_cents) AS taxable_cents, SUM(l.tax_amount_cents) AS tax_cents
    FROM sales_invoice_lines l JOIN sales_invoices i ON i.id=l.invoice_id LEFT JOIN tax_codes t ON t.id=l.tax_code_id
    WHERE i.invoice_date>=? AND i.invoice_date<=? GROUP BY l.tax_code_id, t.code, l.tax_rate`, [fromDate, toDate]);
  const outputMap = new Map();
  for (const line of outputLines) {
    if (!(Number(line.tax_cents) > 0)) continue;
    mergeInto(outputMap, bucketKey(line.tax_rate, line.tax_code_code), line.tax_code_code, line.tax_rate, Math.round(Number(line.taxable_cents ?? 0)), Number(line.tax_cents));
  }
  const invoiceLevelOutput = await rows(db, `SELECT i.tax_code_id, t.code AS tax_code_code, i.tax_rate, SUM(i.subtotal_cents) AS taxable_cents, SUM(i.tax_amount_cents) AS tax_cents
    FROM sales_invoices i LEFT JOIN tax_codes t ON t.id=i.tax_code_id
    WHERE i.invoice_date>=? AND i.invoice_date<=? AND i.tax_amount_cents>0
      AND NOT EXISTS (SELECT 1 FROM sales_invoice_lines l WHERE l.invoice_id=i.id AND l.tax_amount_cents<>0)
    GROUP BY i.tax_code_id, t.code, i.tax_rate`, [fromDate, toDate]);
  for (const line of invoiceLevelOutput) {
    mergeInto(outputMap, bucketKey(line.tax_rate, line.tax_code_code), line.tax_code_code, line.tax_rate, Number(line.taxable_cents ?? 0), Number(line.tax_cents));
  }
  // Input tax: line-level tax codes first (multi-rate purchase invoices), then header-level fallback.
  const inputLineRows = await rows(db, `SELECT l.tax_code_id, t.code AS tax_code_code, l.tax_rate, SUM(l.subtotal_cents) AS taxable_cents, SUM(l.tax_amount_cents) AS tax_cents
    FROM purchase_invoice_lines l JOIN purchase_invoices i ON i.id=l.invoice_id LEFT JOIN tax_codes t ON t.id=l.tax_code_id
    WHERE i.status='POSTED' AND i.invoice_date>=? AND i.invoice_date<=? AND l.tax_amount_cents>0
    GROUP BY l.tax_code_id, t.code, l.tax_rate`, [fromDate, toDate]);
  const inputMap = new Map();
  for (const line of inputLineRows) {
    if (!(Number(line.tax_cents) > 0)) continue;
    mergeInto(inputMap, bucketKey(line.tax_rate, line.tax_code_code), line.tax_code_code, line.tax_rate, Number(line.taxable_cents ?? 0), Number(line.tax_cents));
  }
  const inputRows = await rows(db, `SELECT tax_rate, SUM(subtotal_cents) AS taxable_cents, SUM(tax_amount_cents) AS tax_cents
    FROM purchase_invoices i WHERE status='POSTED' AND invoice_date>=? AND invoice_date<=? AND tax_amount_cents>0
      AND NOT EXISTS (SELECT 1 FROM purchase_invoice_lines l WHERE l.invoice_id=i.id AND l.tax_amount_cents<>0)
    GROUP BY tax_rate`, [fromDate, toDate]);
  for (const line of inputRows) {
    if (!(Number(line.tax_cents) > 0)) continue;
    mergeInto(inputMap, bucketKey(line.tax_rate, null), null, line.tax_rate, Number(line.taxable_cents ?? 0), Number(line.tax_cents));
  }
  const reversedRows = await rows(db, `SELECT COALESCE(SUM(tax_cents), 0) AS tax_cents FROM purchase_invoice_reversals
    WHERE COALESCE(reversal_date, substr(created_at, 1, 10))>=? AND COALESCE(reversal_date, substr(created_at, 1, 10))<=?`, [fromDate, toDate]);
  const outputByRate = [...outputMap.values()].sort((left, right) => left.ratePercent - right.ratePercent);
  const inputByRate = [...inputMap.values()].sort((left, right) => left.ratePercent - right.ratePercent);
  const outputTaxCents = outputByRate.reduce((sum, entry) => sum + entry.taxCents, 0);
  const outputTaxableCents = outputByRate.reduce((sum, entry) => sum + entry.taxableCents, 0);
  const inputTaxCents = inputByRate.reduce((sum, entry) => sum + entry.taxCents, 0);
  const inputTaxableCents = inputByRate.reduce((sum, entry) => sum + entry.taxableCents, 0);
  const reversedInputTaxCents = Number(reversedRows[0]?.tax_cents ?? 0);
  const netTaxPayableCents = outputTaxCents - inputTaxCents + reversedInputTaxCents;
  // Surtaxes (附加税): levied on the positive net VAT payable. Defaults: city construction 7%, education 3%, local education 2%.
  const cityRate = Number(surtaxRates.city ?? 7);
  const educationRate = Number(surtaxRates.education ?? 3);
  const localEducationRate = Number(surtaxRates.localEducation ?? 2);
  for (const [label, rate] of [['城市维护建设税', cityRate], ['教育费附加', educationRate], ['地方教育附加', localEducationRate]]) {
    if (!(rate >= 0) || rate > 100) fail(400, 'INVALID_SURTAX_RATE', `${label}税率无效`);
  }
  const surtaxBaseCents = Math.max(0, netTaxPayableCents);
  const cityCents = Math.round(surtaxBaseCents * cityRate / 100);
  const educationCents = Math.round(surtaxBaseCents * educationRate / 100);
  const localEducationCents = Math.round(surtaxBaseCents * localEducationRate / 100);
  const surtaxCents = cityCents + educationCents + localEducationCents;
  // Income tax (所得税): accounting profit before tax adjusted for tax adjustments (纳税调整).
  const incomeStatement = await getIncomeStatement({ periodCode });
  const ratePercent = Number(incomeTaxRate);
  if (!(ratePercent >= 0) || ratePercent > 100) fail(400, 'INVALID_INCOME_TAX_RATE', '所得税税率无效');
  const profitBeforeTaxCents = incomeStatement.netIncomeCents;
  const permanentDifferencesCents = Math.round(Number(taxAdjustments.permanentDifferencesCents ?? 0) || 0);
  const researchSuperDeductionCents = Math.round(Number(taxAdjustments.researchSuperDeductionCents ?? 0) || 0);
  const lossCarryforwardCents = Math.round(Number(taxAdjustments.lossCarryforwardCents ?? 0) || 0);
  if (researchSuperDeductionCents < 0) fail(400, 'INVALID_TAX_ADJUSTMENT', '研发加计扣除金额不能为负');
  if (lossCarryforwardCents < 0) fail(400, 'INVALID_TAX_ADJUSTMENT', '弥补亏损金额不能为负');
  const taxableIncomeBeforeLossCents = profitBeforeTaxCents + permanentDifferencesCents - researchSuperDeductionCents;
  const taxableIncomeCents = Math.max(0, taxableIncomeBeforeLossCents - lossCarryforwardCents);
  const incomeTaxCents = taxableIncomeCents > 0 ? Math.round(taxableIncomeCents * ratePercent / 100) : 0;
  const effectiveRatePercent = profitBeforeTaxCents > 0 ? Math.round((incomeTaxCents / profitBeforeTaxCents) * 10000) / 100 : 0;
  const taxAdjustmentItems = [
    { code: 'ACCOUNTING_PROFIT', name: '利润总额', amountCents: profitBeforeTaxCents },
    { code: 'PERMANENT_DIFF', name: '纳税调整净额', amountCents: permanentDifferencesCents },
    { code: 'RESEARCH_SUPER_DEDUCTION', name: '研发费用加计扣除', amountCents: -researchSuperDeductionCents },
    { code: 'LOSS_CARRYFORWARD', name: '弥补以前年度亏损', amountCents: -Math.min(lossCarryforwardCents, Math.max(0, taxableIncomeBeforeLossCents)) },
  ];
  return {
    periodCode, from: fromDate, to: toDate,
    output: { byRate: outputByRate, totalTaxableCents: outputTaxableCents, totalTaxCents: outputTaxCents },
    input: { byRate: inputByRate, totalTaxableCents: inputTaxableCents, totalTaxCents: inputTaxCents },
    reversedInputTaxCents,
    netTaxPayableCents,
    surtax: { baseVatCents: surtaxBaseCents, cityCents, educationCents, localEducationCents, totalCents: surtaxCents, rates: { city: cityRate, education: educationRate, localEducation: localEducationRate } },
    incomeTax: {
      profitBeforeTaxCents, ratePercent, incomeTaxCents, taxableIncomeCents,
      permanentDifferencesCents, researchSuperDeductionCents, lossCarryforwardCents, effectiveRatePercent,
    },
    // Statutory filing structure (V010): VAT / surtax / corporate income tax schedules in one payload.
    statutoryReturns: {
      vatReturn: {
        outputTaxableCents, outputTaxCents, inputTaxableCents, inputTaxCents, reversedInputTaxCents,
        netTaxPayableCents, outputByRate, inputByRate,
      },
      surtaxReturn: {
        baseVatCents: surtaxBaseCents,
        items: [
          { code: 'CITY', name: '城市维护建设税', ratePercent: cityRate, amountCents: cityCents },
          { code: 'EDUCATION', name: '教育费附加', ratePercent: educationRate, amountCents: educationCents },
          { code: 'LOCAL_EDUCATION', name: '地方教育附加', ratePercent: localEducationRate, amountCents: localEducationCents },
        ],
        totalCents: surtaxCents,
      },
      incomeTaxReturn: {
        accountingProfitCents: profitBeforeTaxCents,
        adjustmentItems: taxAdjustmentItems,
        taxableIncomeCents,
        ratePercent,
        taxPayableCents: incomeTaxCents,
        effectiveRatePercent,
      },
    },
  };
}

/**
 * Accrue period-end surtax and income tax from the tax return summary into the ledger. Stable source ids keep
 * the accrual idempotent per period and tax type (repeat calls return the existing voucher).
 */
export async function accruePeriodTaxes({ periodCode = utcDate().slice(0, 7), surtaxRates = {}, incomeTaxRate = 25, taxAdjustments = {}, deferredTaxCents = 0, date = null } = {}) {
  const summary = await getTaxReturn({ periodCode, surtaxRates, incomeTaxRate, taxAdjustments });
  const deferredTax = Math.round(Number(deferredTaxCents ?? 0) || 0);
  return db.transaction(async (tx) => {
    const period = await periodRange(tx, periodCode);
    const accrualDate = date ?? period.endDate;
    assertIsoDate(accrualDate, 'INVALID_ACCRUAL_DATE', '计提日期');
    const baseSourceId = Number(periodCode.replace('-', '')) * 10;
    let surtaxVoucher = null;
    if (summary.surtax.totalCents > 0) {
      surtaxVoucher = await postJournal(tx, {
        eventType: 'SURTAX_ACCRUAL', sourceType: 'PERIOD_TAX_ACCRUAL', sourceId: baseSourceId + 1, amountCents: summary.surtax.totalCents,
        summary: `附加税计提 ${periodCode}`, date: accrualDate,
        journalLines: [
          { line_no: 1, account_code: '6403', account_name: '税金及附加', side: 'DEBIT', amountCents: summary.surtax.totalCents },
          { line_no: 2, account_code: '2224', account_name: '应交税费-附加税费', side: 'CREDIT', amountCents: summary.surtax.totalCents },
        ],
      });
    }
    let incomeTaxVoucher = null;
    if (summary.incomeTax.incomeTaxCents > 0) {
      incomeTaxVoucher = await postJournal(tx, {
        eventType: 'INCOME_TAX_ACCRUAL', sourceType: 'PERIOD_TAX_ACCRUAL', sourceId: baseSourceId + 2, amountCents: summary.incomeTax.incomeTaxCents,
        summary: `所得税计提 ${periodCode}`, date: accrualDate,
        journalLines: [
          { line_no: 1, account_code: '6801', account_name: '所得税费用', side: 'DEBIT', amountCents: summary.incomeTax.incomeTaxCents },
          { line_no: 2, account_code: '2225', account_name: '应交税费-应交企业所得税', side: 'CREDIT', amountCents: summary.incomeTax.incomeTaxCents },
        ],
      });
    }
    // Deferred tax (V010): positive = taxable temporary difference (DTL 2226); negative = deductible (DTA 1811).
    let deferredTaxVoucher = null;
    if (deferredTax !== 0) {
      const amount = Math.abs(deferredTax);
      const journalLines = deferredTax > 0
        ? [
          { line_no: 1, account_code: '6801', account_name: '所得税费用', side: 'DEBIT', amountCents: amount },
          { line_no: 2, account_code: '2226', account_name: '递延所得税负债', side: 'CREDIT', amountCents: amount },
        ]
        : [
          { line_no: 1, account_code: '1811', account_name: '递延所得税资产', side: 'DEBIT', amountCents: amount },
          { line_no: 2, account_code: '6801', account_name: '所得税费用', side: 'CREDIT', amountCents: amount },
        ];
      deferredTaxVoucher = await postJournal(tx, {
        eventType: 'DEFERRED_TAX_ACCRUAL', sourceType: 'PERIOD_TAX_ACCRUAL', sourceId: baseSourceId + 4, amountCents: amount,
        summary: `递延所得税计提 ${periodCode}`, date: accrualDate, journalLines,
      });
    }
    return {
      periodCode, surtax: summary.surtax, incomeTax: summary.incomeTax,
      surtaxVoucherId: surtaxVoucher?.id ?? null, surtaxVoucherNo: surtaxVoucher?.voucher_no ?? null,
      incomeTaxVoucherId: incomeTaxVoucher?.id ?? null, incomeTaxVoucherNo: incomeTaxVoucher?.voucher_no ?? null,
      deferredTax: { amountCents: deferredTax, voucherId: deferredTaxVoucher?.id ?? null, voucherNo: deferredTaxVoucher?.voucher_no ?? null },
    };
  });
}

// ---- Foreign statement translation difference (翻译折算差额 -> equity reserve) --------------------------------

export async function postTranslationReserve({ periodCode = utcDate().slice(0, 7), date = null, rates = {}, companyId = null } = {}) {
  return db.transaction(async (tx) => {
    const period = await periodRange(tx, periodCode);
    const checkDate = date ?? period.endDate;
    assertIsoDate(checkDate, 'INVALID_TRANSLATION_DATE', '折算日期');
    const baseRows = await rows(tx, 'SELECT code FROM currencies WHERE is_base=1 LIMIT 1');
    const baseCurrency = baseRows[0]?.code ?? 'CNY';
    const openItems = await rows(tx, `SELECT * FROM subledger_items WHERE status IN ('OPEN','PARTIAL') AND open_amount_cents>0 AND currency_code<>? ORDER BY party_type, party_id, id${lockClause()}`, [baseCurrency]);
    const byCurrency = new Map();
    for (const item of openItems) {
      const code = String(item.currency_code).toUpperCase();
      const list = byCurrency.get(code) ?? [];
      list.push(item);
      byCurrency.set(code, list);
    }
    const journalLines = [];
    const currencies = [];
    let lineNo = 0;
    let debitTotal = 0;
    let creditTotal = 0;
    let totalDifferenceCents = 0;
    for (const [currencyCode, items] of byCurrency) {
      const override = rates?.[currencyCode];
      const closingRate = override !== undefined && override !== null ? Number(override) : await closingRateFor(tx, currencyCode, baseCurrency, checkDate);
      if (!(closingRate > 0)) fail(400, 'EXCHANGE_RATE_NOT_FOUND', `币种 ${currencyCode} 在 ${checkDate} 没有可用期末汇率`);
      let receivableDiffCents = 0;
      let payableDiffCents = 0;
      for (const item of items) {
        const itemRate = Number(item.exchange_rate) > 0 ? Number(item.exchange_rate) : closingRate;
        const foreignOpenCents = Math.round(Number(item.open_amount_cents) / itemRate);
        const translatedCents = Math.round(foreignOpenCents * closingRate);
        const diff = translatedCents - Number(item.open_amount_cents);
        if (item.party_type === 'CUSTOMER') receivableDiffCents += diff;
        else payableDiffCents += diff;
      }
      const netDiffCents = receivableDiffCents - payableDiffCents;
      totalDifferenceCents += netDiffCents;
      if (receivableDiffCents > 0) { lineNo += 1; debitTotal += receivableDiffCents; journalLines.push({ line_no: lineNo, account_code: '1122', account_name: '应收账款', side: 'DEBIT', amountCents: receivableDiffCents }); }
      else if (receivableDiffCents < 0) { lineNo += 1; creditTotal += -receivableDiffCents; journalLines.push({ line_no: lineNo, account_code: '1122', account_name: '应收账款', side: 'CREDIT', amountCents: -receivableDiffCents }); }
      if (payableDiffCents > 0) { lineNo += 1; creditTotal += payableDiffCents; journalLines.push({ line_no: lineNo, account_code: '2203', account_name: '应付账款', side: 'CREDIT', amountCents: payableDiffCents }); }
      else if (payableDiffCents < 0) { lineNo += 1; debitTotal += -payableDiffCents; journalLines.push({ line_no: lineNo, account_code: '2203', account_name: '应付账款', side: 'DEBIT', amountCents: -payableDiffCents }); }
      currencies.push({ currencyCode, closingRate, itemCount: items.length, receivableDiffCents, payableDiffCents, netDiffCents });
    }
    let voucher = null;
    if (totalDifferenceCents > 0) {
      lineNo += 1; creditTotal += totalDifferenceCents;
      journalLines.push({ line_no: lineNo, account_code: '4001', account_name: '资本公积-其他资本公积', side: 'CREDIT', amountCents: totalDifferenceCents });
    } else if (totalDifferenceCents < 0) {
      lineNo += 1; debitTotal += -totalDifferenceCents;
      journalLines.push({ line_no: lineNo, account_code: '4001', account_name: '资本公积-其他资本公积', side: 'DEBIT', amountCents: -totalDifferenceCents });
    }
    if (journalLines.length >= 2 && debitTotal === creditTotal) {
      voucher = await postJournal(tx, {
        eventType: 'TRANSLATION_RESERVE', sourceType: 'FX_TRANSLATION', sourceId: Number(periodCode.replace('-', '')) * 10 + 3,
        amountCents: debitTotal, summary: `外币报表折算差额 ${periodCode}`, date: checkDate, journalLines, companyId,
      });
    }
    return {
      periodCode, date: checkDate, baseCurrency, currencies, totalDifferenceCents,
      voucherId: voucher?.id ?? null, voucherNo: voucher?.voucher_no ?? null,
      monetaryItemCount: openItems.length,
      nonMonetaryItemsExcluded: true,
    };
  });
}

// ---- Foreign currency exposure and statement translation (V010) ------------------------------------------------

const MONETARY_ACCOUNT_CODES = [
  '1001', '1002', '1012', '1121', '1122', '1123', '2201', '2202', '2203', '2211', '2221', '2222', '2223', '2224', '2225', '2226', '2241', '2501', '2502',
];

/**
 * Distinguish monetary vs non-monetary balance-sheet items for FX exposure analysis. Monetary items are
 * restated at closing rates; non-monetary items (inventory, fixed assets, prepayments etc.) stay at
 * historical cost and are excluded from period-end revaluation.
 */
export async function getFxExposure({ periodCode = utcDate().slice(0, 7) } = {}) {
  const period = await periodRange(db, periodCode);
  const balance = await getBalanceSheet(periodCode);
  const baseRows = await rows(db, 'SELECT code FROM currencies WHERE is_base=1 LIMIT 1');
  const baseCurrency = baseRows[0]?.code ?? 'CNY';
  const monetaryAccounts = [];
  const nonMonetaryAccounts = [];
  for (const account of [...balance.assets.accounts, ...balance.liabilities.accounts]) {
    const entry = { accountCode: account.accountCode, accountName: account.accountName, balanceCents: account.balanceCents };
    if (MONETARY_ACCOUNT_CODES.includes(account.accountCode)) monetaryAccounts.push(entry);
    else nonMonetaryAccounts.push(entry);
  }
  const openFxItems = await rows(db, `SELECT currency_code, party_type, COUNT(*) AS item_count, SUM(open_amount_cents) AS open_cents
    FROM subledger_items WHERE status IN ('OPEN','PARTIAL') AND open_amount_cents>0 AND currency_code<>?
    GROUP BY currency_code, party_type ORDER BY currency_code, party_type`, [baseCurrency]);
  const sum = (list) => list.reduce((total, entry) => total + entry.balanceCents, 0);
  return {
    periodCode, asOfDate: period.endDate, baseCurrency,
    monetary: { accounts: monetaryAccounts, totalCents: sum(monetaryAccounts) },
    nonMonetary: { accounts: nonMonetaryAccounts, totalCents: sum(nonMonetaryAccounts), restatedAtClosingRate: false },
    openFxItems: openFxItems.map((row) => ({ currencyCode: row.currency_code, partyType: row.party_type, itemCount: Number(row.item_count), openAmountCents: Number(row.open_cents ?? 0) })),
  };
}

/**
 * Translate a company's financial statements into the reporting currency: assets and liabilities at the
 * closing rate, equity at historical rates, income/expenses at the average rate. The balancing difference
 * is the translation reserve (外币报表折算差额), optionally posted to 4001.
 */
export async function translateStatements({ periodCode = utcDate().slice(0, 7), companyId = null, ledgerId = null, closingRate = null, averageRate = null, historicalRate = null, date = null, post = false } = {}) {
  const period = await periodRange(db, periodCode);
  const closing = Number(closingRate);
  if (!(closing > 0)) fail(400, 'INVALID_TRANSLATION_RATE', '期末汇率必须大于零');
  const average = averageRate === null || averageRate === undefined ? closing : Number(averageRate);
  if (!(average > 0)) fail(400, 'INVALID_TRANSLATION_RATE', '平均汇率必须大于零');
  const historical = historicalRate === null || historicalRate === undefined ? average : Number(historicalRate);
  if (!(historical > 0)) fail(400, 'INVALID_TRANSLATION_RATE', '历史汇率必须大于零');
  const [balance, income] = await Promise.all([
    getBalanceSheet(periodCode, { ledgerId, companyId }),
    getIncomeStatement({ periodCode, ledgerId, companyId }),
  ]);
  const translateList = (accounts, rate) => accounts.map((account) => {
    // Balance-sheet accounts expose balanceCents, income-statement accounts expose amountCents.
    const originalCents = Number(account.balanceCents ?? account.amountCents ?? 0);
    return {
      accountCode: account.accountCode, accountName: account.accountName,
      originalCents, rate, translatedCents: Math.round(originalCents * rate),
    };
  });
  const assets = translateList(balance.assets.accounts, closing);
  const liabilities = translateList(balance.liabilities.accounts, closing);
  const equity = translateList(balance.equity.accounts, historical);
  const revenue = translateList(income.revenue.accounts, average);
  const expenses = translateList(income.expenses.accounts, average);
  const sumTranslated = (list) => list.reduce((total, entry) => total + entry.translatedCents, 0);
  const assetsTranslatedCents = sumTranslated(assets);
  const liabilitiesTranslatedCents = sumTranslated(liabilities);
  const equityTranslatedCents = sumTranslated(equity);
  const revenueTranslatedCents = sumTranslated(revenue);
  const expensesTranslatedCents = sumTranslated(expenses);
  const netIncomeTranslatedCents = revenueTranslatedCents - expensesTranslatedCents;
  const translationDifferenceCents = assetsTranslatedCents - liabilitiesTranslatedCents - equityTranslatedCents - netIncomeTranslatedCents;
  let voucherId = null;
  let voucherNo = null;
  if (post && translationDifferenceCents !== 0) {
    const amount = Math.abs(translationDifferenceCents);
    await db.transaction(async (tx) => {
      const journalLines = translationDifferenceCents > 0
        ? [
          { line_no: 1, account_code: '1122', account_name: '应收账款', side: 'DEBIT', amountCents: amount },
          { line_no: 2, account_code: '4001', account_name: '资本公积-其他资本公积', side: 'CREDIT', amountCents: amount },
        ]
        : [
          { line_no: 1, account_code: '4001', account_name: '资本公积-其他资本公积', side: 'DEBIT', amountCents: amount },
          { line_no: 2, account_code: '2203', account_name: '应付账款', side: 'CREDIT', amountCents: amount },
        ];
      const voucher = await postJournal(tx, {
        eventType: 'TRANSLATION_RESERVE', sourceType: 'FX_TRANSLATION', sourceId: Number(periodCode.replace('-', '')) * 1000 + (companyId ? Number(companyId) * 10 : 0) + 5,
        amountCents: amount, summary: `外币报表折算差额 ${periodCode}`, date: date ?? period.endDate, journalLines, ledgerId, companyId,
      });
      voucherId = voucher.id;
      voucherNo = voucher.voucher_no;
    });
  }
  return {
    periodCode, from: period.startDate, to: period.endDate, companyId: companyId ? Number(companyId) : null, ledgerId: ledgerId ? Number(ledgerId) : null,
    rates: { closing, average, historical },
    assets, liabilities, equity, revenue, expenses,
    assetsTranslatedCents, liabilitiesTranslatedCents, equityTranslatedCents,
    revenueTranslatedCents, expensesTranslatedCents, netIncomeTranslatedCents, translationDifferenceCents,
    voucherId, voucherNo,
  };
}

// ---- Consolidation (aggregate company statements + intercompany eliminations) --------------------------------

export async function getConsolidationReport({ periodCode = utcDate().slice(0, 7), companyIds = null, ledgerIds = null, eliminations = {} } = {}) {
  const allCompanies = (await db.query('SELECT id, code, name, ownership_percent FROM companies WHERE active_flag=1 ORDER BY id')).rows;
  const selected = Array.isArray(companyIds) && companyIds.length
    ? allCompanies.filter((company) => companyIds.map(Number).includes(Number(company.id)))
    : allCompanies;
  if (!selected.length) fail(404, 'COMPANY_NOT_FOUND', '没有可合并的公司');
  const selectedLedgerIds = Array.isArray(ledgerIds) && ledgerIds.length ? ledgerIds.map(Number) : null;
  const perCompany = [];
  for (const company of selected) {
    const ownershipPercent = Number(company.ownership_percent ?? 100);
    if (!(ownershipPercent >= 0 && ownershipPercent <= 100)) fail(400, 'INVALID_OWNERSHIP', '持股比例必须在 0 到 100 之间');
    let income;
    let balance;
    if (selectedLedgerIds) {
      const companyLedgers = (await db.query('SELECT id FROM ledgers WHERE company_id=? AND active_flag=1 ORDER BY id', [company.id])).rows
        .map((row) => Number(row.id)).filter((id) => selectedLedgerIds.includes(id));
      if (companyLedgers.length) {
        const [incomes, balances] = await Promise.all([
          Promise.all(companyLedgers.map((ledgerId) => getIncomeStatement({ periodCode, ledgerId, companyId: company.id }))),
          Promise.all(companyLedgers.map((ledgerId) => getBalanceSheet(periodCode, { ledgerId, companyId: company.id }))),
        ]);
        income = {
          revenue: { totalCents: incomes.reduce((total, entry) => total + entry.revenue.totalCents, 0) },
          expenses: { totalCents: incomes.reduce((total, entry) => total + entry.expenses.totalCents, 0) },
          netIncomeCents: incomes.reduce((total, entry) => total + entry.netIncomeCents, 0),
        };
        balance = {
          assets: { totalCents: balances.reduce((total, entry) => total + entry.assets.totalCents, 0) },
          liabilities: { totalCents: balances.reduce((total, entry) => total + entry.liabilities.totalCents, 0) },
          equity: { totalWithNetIncomeCents: balances.reduce((total, entry) => total + entry.equity.totalWithNetIncomeCents, 0) },
        };
      }
    }
    if (!income || !balance) {
      [income, balance] = await Promise.all([
        getIncomeStatement({ periodCode, companyId: company.id }),
        getBalanceSheet(periodCode, { companyId: company.id }),
      ]);
    }
    const equityTotalCents = balance.equity.totalWithNetIncomeCents;
    const nonControllingInterestEquityCents = Math.round((equityTotalCents * (100 - ownershipPercent)) / 100);
    perCompany.push({
      companyId: Number(company.id), companyCode: company.code, companyName: company.name, ownershipPercent,
      revenueCents: income.revenue.totalCents, expenseCents: income.expenses.totalCents, netIncomeCents: income.netIncomeCents,
      assetTotalCents: balance.assets.totalCents, liabilityTotalCents: balance.liabilities.totalCents,
      equityTotalCents,
      nonControllingInterestEquityCents,
      parentEquityCents: equityTotalCents - nonControllingInterestEquityCents,
    });
  }
  const sum = (field) => perCompany.reduce((total, entry) => total + entry[field], 0);
  const normalized = {
    intercompanyReceivablesCents: Number(eliminations.intercompanyReceivablesCents ?? 0),
    intercompanyPayablesCents: Number(eliminations.intercompanyPayablesCents ?? 0),
    intercompanyRevenueCents: Number(eliminations.intercompanyRevenueCents ?? 0),
    intercompanyExpenseCents: Number(eliminations.intercompanyExpenseCents ?? 0),
    unrealizedProfitCents: Number(eliminations.unrealizedProfitCents ?? 0),
    equityInvestmentCents: Number(eliminations.equityInvestmentCents ?? 0),
    minorityInterestCents: eliminations.minorityInterestCents === undefined || eliminations.minorityInterestCents === null ? null : Number(eliminations.minorityInterestCents),
  };
  for (const value of Object.values(normalized)) if (value !== null && !(value >= 0)) fail(400, 'INVALID_ELIMINATION', '内部交易抵消金额不能为负数');
  const revenueCents = sum('revenueCents') - normalized.intercompanyRevenueCents;
  const expenseCents = sum('expenseCents') - normalized.intercompanyExpenseCents;
  // 未实现内部损益抵消：抵减合并利润（及存货资产）。
  const netIncomeCents = revenueCents - expenseCents - normalized.unrealizedProfitCents;
  // 权益抵消：长期股权投资与子公司权益对冲，同时减少资产与权益总额。
  const totalAssetsCents = sum('assetTotalCents') - normalized.intercompanyReceivablesCents - normalized.unrealizedProfitCents - normalized.equityInvestmentCents;
  const totalLiabilitiesCents = sum('liabilityTotalCents') - normalized.intercompanyPayablesCents;
  const totalEquityCents = totalAssetsCents - totalLiabilitiesCents;
  const nonControllingInterestInIncomeCents = perCompany.reduce((total, entry) => total + Math.round((entry.netIncomeCents * (100 - entry.ownershipPercent)) / 100), 0);
  const computedNonControllingInterestCents = sum('nonControllingInterestEquityCents');
  const nonControllingInterestCents = normalized.minorityInterestCents !== null ? normalized.minorityInterestCents : computedNonControllingInterestCents;
  return {
    periodCode, companyCount: perCompany.length, ledgerIds: selectedLedgerIds, companies: perCompany, eliminations: normalized,
    consolidated: {
      revenueCents, expenseCents, netIncomeCents,
      netIncomeAttributableToParentCents: netIncomeCents - nonControllingInterestInIncomeCents,
      nonControllingInterestInIncomeCents,
      totalAssetsCents, totalLiabilitiesCents, totalEquityCents,
      nonControllingInterestCents,
      equityAttributableToParentCents: totalEquityCents - nonControllingInterestCents,
      unrealizedProfitEliminatedCents: normalized.unrealizedProfitCents,
      equityInvestmentEliminatedCents: normalized.equityInvestmentCents,
    },
  };
}
