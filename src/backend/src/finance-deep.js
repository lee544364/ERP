import { db, lockClause } from './db.js';
import { fail } from './errors.js';
import { assertIsoDate } from './bounds.js';
import { documentNo, numericSourceId, postJournal, utcDate, utcNow } from './accounting.js';
import { applyUnappliedCash, createCashDocument } from './finance.js';
import { createApprovalInTx } from './platform.js';

const rows = async (tx, sql, parameters = []) => (await tx.query(sql, parameters)).rows;
const amountCents = (value) => Math.round(Number(value) * 100);
const addDays = (date, days) => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const parseJson = (value, fallback = null) => { try { return value ? JSON.parse(value) : fallback; } catch { return fallback; } };
const monthsBetween = (fromPeriod, toPeriod) => {
  const [fromYear, fromMonth] = String(fromPeriod).slice(0, 7).split('-').map(Number);
  const [toYear, toMonth] = String(toPeriod).slice(0, 7).split('-').map(Number);
  return (toYear - fromYear) * 12 + (toMonth - fromMonth);
};

// ---- Currency master data and exchange rates ----------------------------------------------------------------

export async function listCurrencies() {
  return (await db.query('SELECT * FROM currencies ORDER BY is_base DESC, code')).rows;
}

export async function createCurrency(input, actor = null) {
  return db.transaction(async (tx) => {
    const code = String(input.code ?? '').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(code)) fail(400, 'INVALID_CURRENCY_CODE', '币种代码必须为 3 位大写字母');
    const existing = await rows(tx, 'SELECT code FROM currencies WHERE code=?', [code]);
    if (existing.length) fail(409, 'CURRENCY_EXISTS', `币种 ${code} 已存在`);
    const now = utcNow();
    const isBase = input.isBase ? 1 : 0;
    if (isBase) await tx.query('UPDATE currencies SET is_base=0, updated_at=?', [now]);
    await tx.query('INSERT INTO currencies (code, name, symbol, decimal_places, is_base, active_flag, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
      [code, input.name, input.symbol ?? null, input.decimalPlaces ?? 2, isBase, now, now]);
    return { code, name: input.name, symbol: input.symbol ?? null, decimalPlaces: Number(input.decimalPlaces ?? 2), isBase: Boolean(isBase), createdBy: actor?.username ?? 'system' };
  });
}

export async function setExchangeRate(input, actor = null) {
  return db.transaction(async (tx) => {
    const fromCurrency = String(input.fromCurrency ?? '').trim().toUpperCase();
    const toCurrency = String(input.toCurrency ?? '').trim().toUpperCase();
    if (fromCurrency === toCurrency) fail(400, 'INVALID_CURRENCY_PAIR', '源币种与目标币种不能相同');
    for (const code of [fromCurrency, toCurrency]) {
      const currency = await rows(tx, 'SELECT code FROM currencies WHERE code=? AND active_flag=1', [code]);
      if (!currency.length) fail(400, 'CURRENCY_NOT_FOUND', `币种 ${code} 不存在或已停用`);
    }
    const rate = Number(input.rate);
    if (!(rate > 0) || !Number.isFinite(rate)) fail(400, 'INVALID_EXCHANGE_RATE', '汇率必须大于零');
    const effectiveDate = input.effectiveDate ?? utcDate();
    assertIsoDate(effectiveDate, 'INVALID_RATE_DATE', '汇率生效日期');
    const existing = await rows(tx, 'SELECT id FROM exchange_rates WHERE from_currency=? AND to_currency=? AND effective_date=?', [fromCurrency, toCurrency, effectiveDate]);
    if (existing.length) {
      await tx.query('UPDATE exchange_rates SET rate=?, created_by=? WHERE id=?', [rate, input.createdBy ?? actor?.username ?? 'system', existing[0].id]);
      return { id: Number(existing[0].id), fromCurrency, toCurrency, rate, effectiveDate, updated: true };
    }
    const result = await tx.query('INSERT INTO exchange_rates (from_currency, to_currency, rate, effective_date, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [fromCurrency, toCurrency, rate, effectiveDate, input.createdBy ?? actor?.username ?? 'system', utcNow()]);
    return { id: result.insertId, fromCurrency, toCurrency, rate, effectiveDate, updated: false };
  });
}

export async function listExchangeRates({ fromCurrency, toCurrency } = {}) {
  const conditions = [];
  const parameters = [];
  if (fromCurrency) { conditions.push('from_currency=?'); parameters.push(String(fromCurrency).toUpperCase()); }
  if (toCurrency) { conditions.push('to_currency=?'); parameters.push(String(toCurrency).toUpperCase()); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return (await db.query(`SELECT * FROM exchange_rates ${where} ORDER BY effective_date DESC, id DESC LIMIT 300`, parameters)).rows;
}

async function findRate(tx, fromCurrency, toCurrency, date) {
  const directRate = await findDirectRate(tx, fromCurrency, toCurrency, date);
  if (directRate !== null) return directRate;
  const baseRows = await rows(tx, 'SELECT code FROM currencies WHERE is_base=1 LIMIT 1');
  const base = baseRows[0]?.code ?? 'CNY';
  if (fromCurrency !== base && toCurrency !== base) {
    const fromBase = await findDirectRate(tx, fromCurrency, base, date);
    const toBase = await findDirectRate(tx, base, toCurrency, date);
    if (fromBase !== null && toBase !== null) return fromBase * toBase;
  }
  return null;
}

async function findDirectRate(tx, fromCurrency, toCurrency, date) {
  if (fromCurrency === toCurrency) return 1;
  const direct = await rows(tx, `SELECT rate FROM exchange_rates WHERE from_currency=? AND to_currency=? AND effective_date<=? ORDER BY effective_date DESC, id DESC LIMIT 1`, [fromCurrency, toCurrency, date]);
  if (direct.length) return Number(direct[0].rate);
  const inverse = await rows(tx, `SELECT rate FROM exchange_rates WHERE from_currency=? AND to_currency=? AND effective_date<=? ORDER BY effective_date DESC, id DESC LIMIT 1`, [toCurrency, fromCurrency, date]);
  if (inverse.length && Number(inverse[0].rate) > 0) return 1 / Number(inverse[0].rate);
  return null;
}

export async function getExchangeRate({ fromCurrency, toCurrency, date = utcDate() }) {
  const from = String(fromCurrency).toUpperCase();
  const to = String(toCurrency).toUpperCase();
  const checkDate = String(date).slice(0, 10);
  assertIsoDate(checkDate, 'INVALID_RATE_DATE', '汇率查询日期');
  if (from === to) return { fromCurrency: from, toCurrency: to, date: checkDate, rate: 1 };
  const rate = await findRate(db, from, to, checkDate);
  if (rate === null) fail(404, 'EXCHANGE_RATE_NOT_FOUND', `未找到 ${from} → ${to} 在 ${checkDate} 的有效汇率`);
  return { fromCurrency: from, toCurrency: to, date: checkDate, rate: Math.round(rate * 1_000_000) / 1_000_000 };
}

export async function convertCurrency({ amount, fromCurrency, toCurrency, date = utcDate() }) {
  const originalCents = amountCents(amount);
  const quote = await getExchangeRate({ fromCurrency, toCurrency, date });
  return { ...quote, originalCents, convertedCents: Math.round(originalCents * quote.rate) };
}

export async function getCurrencyExposure({ currencyCode = null, date = utcDate() } = {}) {
  const conditions = ["s.status IN ('OPEN','PARTIAL')"];
  const parameters = [];
  if (currencyCode) { conditions.push('s.currency_code=?'); parameters.push(String(currencyCode).toUpperCase()); }
  const items = await rows(db, `SELECT s.party_type, s.currency_code, COUNT(*) AS item_count,
    SUM(s.original_amount_cents) AS original_amount_cents, SUM(s.open_amount_cents) AS open_amount_cents
    FROM subledger_items s WHERE ${conditions.join(' AND ')} GROUP BY s.party_type, s.currency_code ORDER BY s.currency_code, s.party_type`, parameters);
  const baseRows = await rows(db, 'SELECT code FROM currencies WHERE is_base=1 LIMIT 1');
  const baseCurrency = baseRows[0]?.code ?? 'CNY';
  const groups = [];
  for (const item of items) {
    let rate = 1;
    if (item.currency_code !== baseCurrency) {
      const found = await findRate(db, item.currency_code, baseCurrency, date);
      if (found !== null) rate = found;
    }
    groups.push({
      partyType: item.party_type, currencyCode: item.currency_code, itemCount: Number(item.item_count),
      originalAmountCents: Number(item.original_amount_cents), openAmountCents: Number(item.open_amount_cents),
      baseCurrency, rate: Math.round(rate * 1_000_000) / 1_000_000, baseOpenAmountCents: Math.round(Number(item.open_amount_cents) * rate),
    });
  }
  const totals = groups.reduce((sum, group) => ({ openAmountCents: sum.openAmountCents + group.openAmountCents, baseOpenAmountCents: sum.baseOpenAmountCents + group.baseOpenAmountCents }), { openAmountCents: 0, baseOpenAmountCents: 0 });
  return { date, baseCurrency, groups, totals };
}

// ---- Tax codes, tax calculation and tax summary -------------------------------------------------------------

export async function listTaxCodes() {
  return (await db.query(`SELECT t.*, a.account_name AS tax_account_name FROM tax_codes t LEFT JOIN gl_accounts a ON a.account_code=t.tax_account_code ORDER BY t.tax_type, t.code`)).rows;
}

export async function createTaxCode(input) {
  return db.transaction(async (tx) => {
    const existing = await rows(tx, 'SELECT id FROM tax_codes WHERE code=?', [input.code]);
    if (existing.length) fail(409, 'TAX_CODE_EXISTS', `税码 ${input.code} 已存在`);
    const rate = Number(input.ratePercent);
    if (!(rate >= 0) || rate > 100) fail(400, 'INVALID_TAX_RATE', '税率必须在 0 到 100 之间');
    const taxType = input.taxType ?? 'OUTPUT';
    if (!['OUTPUT', 'INPUT'].includes(taxType)) fail(400, 'INVALID_TAX_TYPE', '税类型只能是 OUTPUT 或 INPUT');
    const account = await rows(tx, 'SELECT account_code FROM gl_accounts WHERE account_code=? AND active_flag=1', [input.taxAccountCode ?? (taxType === 'OUTPUT' ? '2222' : '2221')]);
    if (!account.length) fail(400, 'GL_ACCOUNT_NOT_FOUND', '税科目不存在或已停用');
    const taxAccountCode = input.taxAccountCode ?? (taxType === 'OUTPUT' ? '2222' : '2221');
    const effectiveFrom = input.effectiveFrom ?? null;
    const effectiveTo = input.effectiveTo ?? null;
    if (effectiveFrom) assertIsoDate(String(effectiveFrom), 'INVALID_EFFECTIVE_FROM', '税码生效日期');
    if (effectiveTo) assertIsoDate(String(effectiveTo), 'INVALID_EFFECTIVE_TO', '税码失效日期');
    if (effectiveFrom && effectiveTo && String(effectiveTo) < String(effectiveFrom)) fail(400, 'INVALID_TAX_PERIOD', '税码失效日期不能早于生效日期');
    const now = utcNow();
    const result = await tx.query('INSERT INTO tax_codes (code, name, tax_type, rate_percent, tax_account_code, effective_from, effective_to, active_flag, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)',
      [input.code, input.name, taxType, rate, taxAccountCode, effectiveFrom, effectiveTo, now, now]);
    return { id: result.insertId, code: input.code, name: input.name, taxType, ratePercent: rate, taxAccountCode, effectiveFrom, effectiveTo };
  });
}

/**
 * Resolve a tax code that is active and effective on the given date, optionally constrained by tax type.
 */
export async function loadEffectiveTaxCode(queryable, { taxCodeCode = null, taxCodeId = null, date = utcDate(), taxType = null, label = '税码' }) {
  if (!taxCodeId && !taxCodeCode) fail(400, 'TAX_CODE_REQUIRED', '必须指定税码');
  const found = taxCodeId
    ? await rows(queryable, 'SELECT * FROM tax_codes WHERE id=? AND active_flag=1', [taxCodeId])
    : await rows(queryable, 'SELECT * FROM tax_codes WHERE code=? AND active_flag=1', [String(taxCodeCode).toUpperCase()]);
  if (!found.length) fail(400, 'TAX_CODE_NOT_FOUND', `${label} ${taxCodeCode ?? taxCodeId} 不存在或已停用`);
  const taxCode = found[0];
  if (taxType && taxCode.tax_type !== taxType) fail(400, 'TAX_TYPE_MISMATCH', `${label} ${taxCode.code} 类型为 ${taxCode.tax_type}，不能用于 ${taxType}`);
  const checkDate = String(date).slice(0, 10);
  if (taxCode.effective_from && String(taxCode.effective_from).slice(0, 10) > checkDate) fail(409, 'TAX_CODE_NOT_EFFECTIVE', `${label} ${taxCode.code} 在 ${checkDate} 尚未生效`);
  if (taxCode.effective_to && String(taxCode.effective_to).slice(0, 10) < checkDate) fail(409, 'TAX_CODE_NOT_EFFECTIVE', `${label} ${taxCode.code} 在 ${checkDate} 已失效`);
  return taxCode;
}

/**
 * Resolve a document currency + exchange rate to the base currency (CNY). When no explicit rate is supplied
 * the latest effective rate on or before the document date is used.
 */
export async function resolveCurrencyRate(tx, { currencyCode = 'CNY', exchangeRate = null, date = utcDate() } = {}) {
  const code = String(currencyCode ?? 'CNY').trim().toUpperCase();
  const currencies = await rows(tx, 'SELECT code, is_base FROM currencies WHERE code=? AND active_flag=1', [code]);
  if (!currencies.length) fail(400, 'CURRENCY_NOT_FOUND', `币种 ${code} 不存在或已停用`);
  if (exchangeRate !== null && exchangeRate !== undefined) {
    const rate = Number(exchangeRate);
    if (!(rate > 0)) fail(400, 'INVALID_EXCHANGE_RATE', '汇率必须大于零');
    return { currencyCode: code, exchangeRate: rate };
  }
  if (Number(currencies[0].is_base) === 1) return { currencyCode: code, exchangeRate: 1 };
  const rate = await findRate(tx, code, 'CNY', date);
  if (rate === null || rate === undefined) fail(400, 'EXCHANGE_RATE_NOT_FOUND', `币种 ${code} 在 ${date} 没有可用汇率`);
  return { currencyCode: code, exchangeRate: Number(rate) };
}

async function loadTaxCode(queryable, { taxCodeCode, taxCodeId }) {
  if (taxCodeId) {
    const found = await rows(queryable, 'SELECT * FROM tax_codes WHERE id=? AND active_flag=1', [taxCodeId]);
    if (!found.length) fail(404, 'TAX_CODE_NOT_FOUND', '税码不存在或已停用');
    return found[0];
  }
  if (taxCodeCode) {
    const found = await rows(queryable, 'SELECT * FROM tax_codes WHERE code=? AND active_flag=1', [String(taxCodeCode).toUpperCase()]);
    if (!found.length) fail(404, 'TAX_CODE_NOT_FOUND', `税码 ${taxCodeCode} 不存在或已停用`);
    return found[0];
  }
  fail(400, 'TAX_CODE_REQUIRED', '必须指定税码');
}

export async function calculateTax({ taxCodeCode, taxCodeId, amount, taxInclusive = false }) {
  const taxCode = await loadTaxCode(db, { taxCodeCode, taxCodeId });
  const date = utcDate();
  if (taxCode.effective_from && String(taxCode.effective_from).slice(0, 10) > date) fail(409, 'TAX_CODE_NOT_EFFECTIVE', `税码 ${taxCode.code} 尚未生效`);
  if (taxCode.effective_to && String(taxCode.effective_to).slice(0, 10) < date) fail(409, 'TAX_CODE_NOT_EFFECTIVE', `税码 ${taxCode.code} 已失效`);
  const gross = amountCents(amount);
  if (!(gross >= 0)) fail(400, 'INVALID_TAX_AMOUNT', '计税金额不能为负数');
  const rate = Number(taxCode.rate_percent);
  if (taxInclusive) {
    const subtotalCents = Math.round((gross * 100) / (100 + rate));
    const taxCents = gross - subtotalCents;
    return { taxCode: taxCode.code, taxCodeId: Number(taxCode.id), ratePercent: rate, taxInclusive: true, subtotalCents, taxCents, totalCents: gross };
  }
  const taxCents = Math.round((gross * rate) / 100);
  return { taxCode: taxCode.code, taxCodeId: Number(taxCode.id), ratePercent: rate, taxInclusive: false, subtotalCents: gross, taxCents, totalCents: gross + taxCents };
}

export async function getTaxSummary({ periodCode = null, from = null, to = null } = {}) {
  let fromDate = from;
  let toDate = to;
  if (periodCode) {
    const period = await rows(db, 'SELECT start_date, end_date FROM accounting_periods WHERE period_code=?', [periodCode]);
    if (!period.length) fail(404, 'PERIOD_NOT_FOUND', '会计期间不存在');
    fromDate = String(period[0].start_date).slice(0, 10);
    toDate = String(period[0].end_date).slice(0, 10);
  }
  if (!fromDate || !toDate) {
    const period = await rows(db, 'SELECT period_code, start_date, end_date FROM accounting_periods WHERE start_date<=? AND end_date>=? ORDER BY start_date DESC LIMIT 1', [utcDate(), utcDate()]);
    if (!period.length && !periodCode) fail(404, 'PERIOD_NOT_FOUND', '当前日期没有会计期间');
    fromDate = fromDate ?? String(period[0].start_date).slice(0, 10);
    toDate = toDate ?? String(period[0].end_date).slice(0, 10);
  }
  assertIsoDate(fromDate, 'INVALID_TAX_RANGE', '查询起始日期');
  assertIsoDate(toDate, 'INVALID_TAX_RANGE', '查询结束日期');
  const sales = await rows(db, `SELECT COUNT(*) AS invoice_count,
    COALESCE(SUM(COALESCE(NULLIF(subtotal_cents,0), amount_cents - tax_amount_cents)),0) AS subtotal_cents,
    COALESCE(SUM(tax_amount_cents),0) AS tax_cents FROM sales_invoices WHERE invoice_date>=? AND invoice_date<=?`, [fromDate, toDate]);
  const purchase = await rows(db, `SELECT COUNT(*) AS invoice_count, COALESCE(SUM(subtotal_cents),0) AS subtotal_cents,
    COALESCE(SUM(tax_amount_cents),0) AS tax_cents FROM purchase_invoices WHERE invoice_date>=? AND invoice_date<=? AND status='POSTED'`, [fromDate, toDate]);
  const outputTaxCents = Number(sales[0].tax_cents ?? 0);
  const inputTaxCents = Number(purchase[0].tax_cents ?? 0);
  return {
    from: fromDate, to: toDate,
    salesSubtotalCents: Number(sales[0].subtotal_cents ?? 0), outputTaxCents, salesInvoiceCount: Number(sales[0].invoice_count ?? 0),
    purchaseSubtotalCents: Number(purchase[0].subtotal_cents ?? 0), inputTaxCents, purchaseInvoiceCount: Number(purchase[0].invoice_count ?? 0),
    netTaxPayableCents: outputTaxCents - inputTaxCents,
  };
}

// ---- Payment proposals (proposal -> approval -> bank file -> execution) -------------------------------------

function discountForSupplier(supplier, openCents, dueDate, paymentDate) {
  const percent = Number(supplier.discount_percent ?? 0);
  const discountDays = Number(supplier.discount_days ?? 0);
  const paymentDays = Number(supplier.payment_days ?? 30);
  if (!(percent > 0) || !(discountDays > 0) || !dueDate || openCents <= 1) return 0;
  const deadline = addDays(String(dueDate).slice(0, 10), -(paymentDays - discountDays));
  if (paymentDate > deadline) return 0;
  return Math.min(openCents - 1, Math.round((openCents * percent) / 100));
}

async function loadPaymentProposal(queryable, id) {
  const proposals = await rows(queryable, `SELECT p.*, s.code AS supplier_code, s.name AS supplier_name
    FROM payment_proposals p JOIN suppliers s ON s.id=p.supplier_id WHERE p.id=?`, [id]);
  if (!proposals.length) fail(404, 'PAYMENT_PROPOSAL_NOT_FOUND', '付款建议不存在');
  const lines = await rows(queryable, `SELECT l.*, s.document_type_code, s.document_id, s.due_date AS item_due_date, s.open_amount_cents AS item_open_amount_cents
    FROM payment_proposal_lines l JOIN subledger_items s ON s.id=l.subledger_item_id WHERE l.proposal_id=? ORDER BY l.id`, [id]);
  const approvals = await rows(queryable, "SELECT id, status, maker, checker, decision_note, decided_at FROM approval_requests WHERE reference_type='PAYMENT_PROPOSAL' AND reference_id=? ORDER BY id DESC", [id]);
  return { ...proposals[0], lines, approvals };
}

export async function createPaymentProposal(input, actor = null) {
  return db.transaction(async (tx) => {
    const suppliers = await rows(tx, `SELECT id, code, name, payment_days, discount_percent, discount_days FROM suppliers WHERE id=? AND active_flag=1${lockClause()}`, [input.supplierId]);
    if (!suppliers.length) fail(400, 'SUPPLIER_NOT_FOUND', '供应商不存在或已停用');
    const supplier = suppliers[0];
    const proposalDate = input.proposalDate ?? utcDate();
    assertIsoDate(proposalDate, 'INVALID_PROPOSAL_DATE', '付款建议日期');
    const lookaheadDays = Math.max(0, Math.round(Number(input.includeNotDueDays ?? 30) || 0));
    const cutoff = addDays(proposalDate, lookaheadDays);
    const openItems = await rows(tx, `SELECT * FROM subledger_items
      WHERE party_type='SUPPLIER' AND party_id=? AND status IN ('OPEN','PARTIAL') AND open_amount_cents>0 AND due_date<=?
      ORDER BY due_date, id${lockClause()}`, [input.supplierId, cutoff]);
    if (!openItems.length) fail(409, 'NO_OPEN_PAYABLES', `供应商 ${supplier.code} 在未来 ${lookaheadDays} 天内没有到期的未清应付款项`);
    let totalCents = 0;
    let discountCents = 0;
    let netCents = 0;
    const lines = [];
    for (const item of openItems) {
      const amount = Number(item.open_amount_cents);
      const discount = discountForSupplier(supplier, amount, item.due_date, proposalDate);
      const net = amount - discount;
      totalCents += amount;
      discountCents += discount;
      netCents += net;
      lines.push({ subledgerItemId: Number(item.id), dueDate: String(item.due_date).slice(0, 10), amountCents: amount, discountCents: discount, netAmountCents: net });
    }
    const now = utcNow();
    const proposalNo = documentNo('PP');
    const createdBy = input.createdBy ?? actor?.username ?? 'system';
    const result = await tx.query(
      `INSERT INTO payment_proposals (proposal_no, supplier_id, proposal_date, currency_code, bank_account_code, status, total_amount_cents, discount_amount_cents, net_amount_cents, created_by, remark, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?, ?, ?, ?, ?)`,
      [proposalNo, input.supplierId, proposalDate, input.currencyCode ?? 'CNY', input.bankAccountCode ?? '1002', totalCents, discountCents, netCents, createdBy, input.remark ?? null, now, now],
    );
    for (const line of lines) {
      await tx.query('INSERT INTO payment_proposal_lines (proposal_id, subledger_item_id, invoice_due_date, amount_cents, discount_cents, net_amount_cents, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [result.insertId, line.subledgerItemId, line.dueDate, line.amountCents, line.discountCents, line.netAmountCents, 'INCLUDED', now]);
    }
    return loadPaymentProposal(tx, result.insertId);
  });
}

export async function listPaymentProposals({ status, supplierId } = {}) {
  const conditions = [];
  const parameters = [];
  if (status) { conditions.push('p.status=?'); parameters.push(status); }
  if (supplierId) { conditions.push('p.supplier_id=?'); parameters.push(supplierId); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return (await db.query(`SELECT p.*, s.code AS supplier_code, s.name AS supplier_name,
    (SELECT COUNT(*) FROM payment_proposal_lines l WHERE l.proposal_id=p.id) AS line_count
    FROM payment_proposals p JOIN suppliers s ON s.id=p.supplier_id ${where} ORDER BY p.id DESC LIMIT 200`, parameters)).rows;
}

export async function getPaymentProposal(id) {
  return loadPaymentProposal(db, id);
}

export async function submitPaymentProposal(id, actor = null) {
  return db.transaction(async (tx) => {
    const proposals = await rows(tx, `SELECT * FROM payment_proposals WHERE id=?${lockClause()}`, [id]);
    if (!proposals.length) fail(404, 'PAYMENT_PROPOSAL_NOT_FOUND', '付款建议不存在');
    const proposal = proposals[0];
    if (proposal.status !== 'DRAFT') fail(409, 'PROPOSAL_NOT_SUBMITTABLE', '只有草稿状态的付款建议可以提交审批');
    if (!(Number(proposal.net_amount_cents) > 0)) fail(409, 'PROPOSAL_AMOUNT_INVALID', '付款建议金额必须大于零');
    const now = utcNow();
    const updated = await tx.query("UPDATE payment_proposals SET status='SUBMITTED', updated_at=? WHERE id=? AND status='DRAFT'", [now, id]);
    if (updated.affectedRows !== 1) fail(409, 'PROPOSAL_NOT_SUBMITTABLE', '付款建议状态已变化');
    const approval = await createApprovalInTx(tx, {
      requestType: 'PAYMENT_PROPOSAL', referenceType: 'PAYMENT_PROPOSAL', referenceId: Number(id),
      title: `付款建议 ${proposal.proposal_no} 审批`, amountCents: Number(proposal.net_amount_cents),
      payload: { proposalNo: proposal.proposal_no, supplierId: Number(proposal.supplier_id) },
    }, actor);
    return { proposalId: Number(id), proposalNo: proposal.proposal_no, status: 'SUBMITTED', approvalId: approval.id, maker: approval.maker };
  });
}

export async function cancelPaymentProposal(id) {
  return db.transaction(async (tx) => {
    const proposals = await rows(tx, `SELECT * FROM payment_proposals WHERE id=?${lockClause()}`, [id]);
    if (!proposals.length) fail(404, 'PAYMENT_PROPOSAL_NOT_FOUND', '付款建议不存在');
    if (['EXECUTED', 'PROCESSING'].includes(proposals[0].status)) fail(409, 'PROPOSAL_NOT_CANCELLABLE', '已执行或处理中的付款建议不能取消');
    if (proposals[0].status === 'CANCELLED') return { proposalId: Number(id), status: 'CANCELLED', existing: true };
    const now = utcNow();
    await tx.query("UPDATE payment_proposals SET status='CANCELLED', updated_at=? WHERE id=?", [now, id]);
    await tx.query("UPDATE approval_requests SET status='CANCELLED', updated_at=? WHERE reference_type='PAYMENT_PROPOSAL' AND reference_id=? AND status='PENDING'", [now, id]);
    return { proposalId: Number(id), status: 'CANCELLED', existing: false };
  });
}

function buildPaymentFile(proposal, lines) {
  const header = '供应商编码,供应商名称,付款建议号,到期日,应付金额,现金折扣,实付金额,币种';
  const rowsText = lines.map((line) => [
    proposal.supplier_code, proposal.supplier_name, proposal.proposal_no, String(line.invoice_due_date ?? line.item_due_date ?? '').slice(0, 10),
    (Number(line.amount_cents) / 100).toFixed(2), (Number(line.discount_cents) / 100).toFixed(2), (Number(line.net_amount_cents) / 100).toFixed(2), proposal.currency_code,
  ].join(','));
  return { fileName: `PAY-${proposal.proposal_no}.csv`, content: [header, ...rowsText].join('\n'), lineCount: lines.length };
}

export async function exportPaymentFile(id) {
  const proposal = await loadPaymentProposal(db, id);
  if (!['APPROVED', 'SUBMITTED'].includes(proposal.status)) fail(409, 'PAYMENT_PROPOSAL_NOT_EXPORTABLE', '只有已提交或已审批的付款建议可以生成银行付款文件');
  const file = buildPaymentFile(proposal, proposal.lines);
  return { proposalId: Number(proposal.id), proposalNo: proposal.proposal_no, status: proposal.status, ...file };
}

export async function executePaymentProposal(id, input = {}, actor = null) {
  const proposals = await rows(db, `SELECT p.*, s.code AS supplier_code, s.name AS supplier_name FROM payment_proposals p JOIN suppliers s ON s.id=p.supplier_id WHERE p.id=?`, [id]);
  if (!proposals.length) fail(404, 'PAYMENT_PROPOSAL_NOT_FOUND', '付款建议不存在');
  const proposal = proposals[0];
  if (proposal.status !== 'APPROVED') fail(409, 'PAYMENT_PROPOSAL_NOT_APPROVED', '付款建议必须先通过审批（且制单人与审批人不同）才能执行付款');
  const executor = actor?.username ?? input.executedBy ?? 'system';
  if (proposal.approved_by && proposal.created_by && proposal.approved_by === proposal.created_by) {
    fail(409, 'MAKER_CHECKER_VIOLATION', '制单人与审批人不能为同一人（maker-checker 原则）');
  }
  const now = utcNow();
  const claimed = await db.query("UPDATE payment_proposals SET status='PROCESSING', updated_at=? WHERE id=? AND status='APPROVED'", [now, id]);
  if (claimed.affectedRows !== 1) fail(409, 'PAYMENT_PROPOSAL_NOT_APPROVED', '付款建议状态已变化，请刷新后重试');
  const lines = await rows(db, 'SELECT * FROM payment_proposal_lines WHERE proposal_id=? ORDER BY id', [id]);
  const items = lines.map((line) => ({ subledgerItemId: Number(line.subledger_item_id), amount: Number(line.net_amount_cents) / 100, discount: Number(line.discount_cents) / 100 }));
  let cash;
  try {
    cash = await createCashDocument({
      direction: 'PAYMENT', partyType: 'SUPPLIER', partyId: Number(proposal.supplier_id),
      bankAccountCode: input.bankAccountCode ?? proposal.bank_account_code,
      transactionDate: input.transactionDate ?? String(proposal.proposal_date).slice(0, 10),
      items,
    });
  } catch (error) {
    await db.query("UPDATE payment_proposals SET status='APPROVED', updated_at=? WHERE id=? AND status='PROCESSING'", [utcNow(), id]);
    throw error;
  }
  const file = buildPaymentFile(proposal, lines);
  await db.query("UPDATE payment_proposals SET status='EXECUTED', executed_at=?, cash_document_id=?, bank_file_name=?, updated_at=? WHERE id=?",
    [utcNow(), cash.cashDocumentId, file.fileName, utcNow(), id]);
  return {
    proposalId: Number(id), proposalNo: proposal.proposal_no, status: 'EXECUTED', executedBy: executor,
    cashDocumentId: cash.cashDocumentId, cashDocumentNo: cash.cashDocumentNo, voucherNo: cash.voucherNo,
    paidCents: cash.amountCents, discountCents: cash.discountCents, bankFile: file,
  };
}

// ---- Bank statements import and matching --------------------------------------------------------------------

export async function importBankStatement(input) {
  return db.transaction(async (tx) => {
    const statementDate = input.statementDate ?? utcDate();
    assertIsoDate(statementDate, 'INVALID_STATEMENT_DATE', '银行对账单日期');
    if (!Array.isArray(input.lines) || !input.lines.length) fail(400, 'STATEMENT_LINES_REQUIRED', '银行对账单明细不能为空');
    const prepared = [];
    for (const [index, line] of input.lines.entries()) {
      if (!['CREDIT', 'DEBIT'].includes(line.direction)) fail(400, 'INVALID_STATEMENT_DIRECTION', `第 ${index + 1} 行方向必须为 CREDIT 或 DEBIT`);
      const date = line.transactionDate ?? statementDate;
      assertIsoDate(date, 'INVALID_STATEMENT_DATE', `第 ${index + 1} 行交易日期`);
      const amount = amountCents(line.amount);
      if (!(amount > 0)) fail(400, 'INVALID_STATEMENT_AMOUNT', `第 ${index + 1} 行金额必须大于零`);
      prepared.push({ lineNo: Number(line.lineNo ?? index + 1), transactionDate: date, amountCents: amount, direction: line.direction, counterpartyName: line.counterpartyName ?? null, memo: line.memo ?? null });
    }
    const statementNo = input.statementNo ?? documentNo('BS');
    const existing = await rows(tx, 'SELECT id FROM bank_statements WHERE statement_no=?', [statementNo]);
    if (existing.length) fail(409, 'STATEMENT_EXISTS', `银行对账单 ${statementNo} 已存在`);
    const now = utcNow();
    const result = await tx.query(
      'INSERT INTO bank_statements (statement_no, bank_account_code, statement_date, opening_balance_cents, closing_balance_cents, status, remark, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [statementNo, input.bankAccountCode, statementDate, amountCents(input.openingBalance ?? 0), amountCents(input.closingBalance ?? 0), 'IMPORTED', input.remark ?? null, now],
    );
    for (const line of prepared) {
      await tx.query('INSERT INTO bank_statement_lines (statement_id, line_no, transaction_date, amount_cents, direction, counterparty_name, memo, match_status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [result.insertId, line.lineNo, line.transactionDate, line.amountCents, line.direction, line.counterpartyName, line.memo, 'UNMATCHED', now]);
    }
    return {
      id: result.insertId, statementNo, bankAccountCode: input.bankAccountCode, statementDate, lineCount: prepared.length,
      totalCreditCents: prepared.filter((line) => line.direction === 'CREDIT').reduce((sum, line) => sum + line.amountCents, 0),
      totalDebitCents: prepared.filter((line) => line.direction === 'DEBIT').reduce((sum, line) => sum + line.amountCents, 0),
    };
  });
}

export async function listBankStatements() {
  return (await db.query(`SELECT b.*, (SELECT COUNT(*) FROM bank_statement_lines l WHERE l.statement_id=b.id) AS line_count,
    (SELECT COUNT(*) FROM bank_statement_lines l WHERE l.statement_id=b.id AND l.match_status='MATCHED') AS matched_count
    FROM bank_statements b ORDER BY b.id DESC LIMIT 200`)).rows;
}

export async function getBankStatement(id) {
  const statements = await rows(db, 'SELECT * FROM bank_statements WHERE id=?', [id]);
  if (!statements.length) fail(404, 'STATEMENT_NOT_FOUND', '银行对账单不存在');
  const lines = await rows(db, `SELECT l.*, c.cash_document_no, c.direction AS cash_direction FROM bank_statement_lines l
    LEFT JOIN cash_documents c ON c.id=l.matched_cash_document_id WHERE l.statement_id=? ORDER BY l.line_no, l.id`, [id]);
  return { ...statements[0], lines };
}

async function refreshStatementStatus(tx, statementId) {
  const pending = await rows(tx, "SELECT COUNT(*) AS count FROM bank_statement_lines WHERE statement_id=? AND match_status='UNMATCHED'", [statementId]);
  const status = Number(pending[0].count) === 0 ? 'RECONCILED' : 'PARTIAL';
  await tx.query('UPDATE bank_statements SET status=? WHERE id=?', [status, statementId]);
  return { status, unmatchedCount: Number(pending[0].count) };
}

async function matchLineInTx(tx, line, cashDocument) {
  const expectedDirection = line.direction === 'CREDIT' ? 'RECEIPT' : 'PAYMENT';
  if (cashDocument.direction !== expectedDirection) fail(409, 'BANK_MATCH_DIRECTION_MISMATCH', '银行流水方向与收付款单方向不一致');
  if (Number(cashDocument.amount_cents) !== Number(line.amount_cents)) fail(409, 'BANK_MATCH_AMOUNT_MISMATCH', '银行流水金额与收付款单金额不一致');
  await tx.query("UPDATE bank_statement_lines SET match_status='MATCHED', matched_cash_document_id=? WHERE id=?", [cashDocument.id, line.id]);
}

export async function matchBankStatementLine(lineId, cashDocumentId) {
  return db.transaction(async (tx) => {
    const lines = await rows(tx, `SELECT l.*, s.bank_account_code, s.id AS statement_id FROM bank_statement_lines l JOIN bank_statements s ON s.id=l.statement_id WHERE l.id=?${lockClause()}`, [lineId]);
    if (!lines.length) fail(404, 'STATEMENT_LINE_NOT_FOUND', '银行对账明细不存在');
    const line = lines[0];
    if (line.match_status === 'MATCHED') fail(409, 'STATEMENT_LINE_ALREADY_MATCHED', '该银行流水已匹配');
    const documents = await rows(tx, `SELECT * FROM cash_documents WHERE id=?${lockClause()}`, [cashDocumentId]);
    if (!documents.length) fail(404, 'CASH_DOCUMENT_NOT_FOUND', '收付款单据不存在');
    const cashDocument = documents[0];
    if (cashDocument.bank_account_code !== line.bank_account_code) fail(409, 'BANK_MATCH_ACCOUNT_MISMATCH', '收付款单银行账户与对账单账户不一致');
    const duplicate = await rows(tx, 'SELECT id FROM bank_statement_lines WHERE matched_cash_document_id=?', [cashDocumentId]);
    if (duplicate.length) fail(409, 'CASH_DOCUMENT_ALREADY_MATCHED', '该收付款单已匹配其他银行流水');
    await matchLineInTx(tx, line, cashDocument);
    const status = await refreshStatementStatus(tx, line.statement_id);
    return { lineId: Number(line.id), statementId: Number(line.statement_id), matchedCashDocumentId: Number(cashDocument.id), cashDocumentNo: cashDocument.cash_document_no, ...status };
  });
}

export async function autoMatchBankStatement(statementId) {
  return db.transaction(async (tx) => {
    const statements = await rows(tx, `SELECT * FROM bank_statements WHERE id=?${lockClause()}`, [statementId]);
    if (!statements.length) fail(404, 'STATEMENT_NOT_FOUND', '银行对账单不存在');
    const statement = statements[0];
    const lines = await rows(tx, "SELECT * FROM bank_statement_lines WHERE statement_id=? AND match_status='UNMATCHED' ORDER BY line_no, id", [statementId]);
    let matchedCount = 0;
    for (const line of lines) {
      const direction = line.direction === 'CREDIT' ? 'RECEIPT' : 'PAYMENT';
      const candidates = await rows(tx, `SELECT c.* FROM cash_documents c
        WHERE c.direction=? AND c.bank_account_code=? AND c.amount_cents=?
          AND NOT EXISTS (SELECT 1 FROM bank_statement_lines l WHERE l.matched_cash_document_id=c.id)
        ORDER BY c.id LIMIT 1${lockClause()}`, [direction, statement.bank_account_code, line.amount_cents]);
      if (!candidates.length) continue;
      await matchLineInTx(tx, line, candidates[0]);
      matchedCount += 1;
    }
    const status = await refreshStatementStatus(tx, statementId);
    return { statementId: Number(statementId), matchedCount, remainingUnmatched: status.unmatchedCount, status: status.status };
  });
}

// ---- Fixed assets and depreciation --------------------------------------------------------------------------

export async function createFixedAsset(input) {
  return db.transaction(async (tx) => {
    assertIsoDate(input.acquisitionDate, 'INVALID_ACQUISITION_DATE', '取得日期');
    const cost = amountCents(input.acquisitionCost);
    const residual = amountCents(input.residualValue ?? 0);
    const lifeMonths = Math.round(Number(input.usefulLifeMonths));
    if (!(cost > 0)) fail(400, 'INVALID_ASSET_COST', '资产原值必须大于零');
    if (residual < 0 || residual >= cost) fail(400, 'INVALID_RESIDUAL_VALUE', '残值必须大于等于零且小于原值');
    if (!(lifeMonths >= 1 && lifeMonths <= 600)) fail(400, 'INVALID_USEFUL_LIFE', '使用年限（月）必须在 1 到 600 之间');
    const assetNo = input.assetNo?.trim() || documentNo('FA');
    const existing = await rows(tx, 'SELECT id FROM fixed_assets WHERE asset_no=?', [assetNo]);
    if (existing.length) fail(409, 'ASSET_EXISTS', `资产编号 ${assetNo} 已存在`);
    const now = utcNow();
    const result = await tx.query(
      `INSERT INTO fixed_assets (asset_no, name, category, company_id, acquisition_date, acquisition_cost_cents, residual_value_cents, useful_life_months, accumulated_depreciation_cents, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'ACTIVE', ?, ?)`,
      [assetNo, input.name, input.category ?? 'EQUIPMENT', input.companyId ?? 1, input.acquisitionDate, cost, residual, lifeMonths, now, now],
    );
    return { id: result.insertId, assetNo, name: input.name, acquisitionCostCents: cost, residualValueCents: residual, usefulLifeMonths: lifeMonths, monthlyDepreciationCents: Math.round((cost - residual) / lifeMonths), status: 'ACTIVE' };
  });
}

export async function listFixedAssets() {
  return (await db.query('SELECT * FROM fixed_assets ORDER BY id DESC LIMIT 300')).rows;
}

export async function runDepreciation({ periodCode = utcDate().slice(0, 7) } = {}) {
  return db.transaction(async (tx) => {
    const periods = await rows(tx, 'SELECT * FROM accounting_periods WHERE period_code=?', [periodCode]);
    if (!periods.length) fail(404, 'PERIOD_NOT_FOUND', '会计期间不存在');
    const period = periods[0];
    if (period.status !== 'OPEN') fail(409, 'PERIOD_CLOSED', '会计期间已关闭，不能计提折旧');
    const endDate = String(period.end_date).slice(0, 10);
    const assets = await rows(tx, `SELECT * FROM fixed_assets WHERE status='ACTIVE' AND acquisition_date<=? AND (last_depreciation_period IS NULL OR last_depreciation_period<?) ORDER BY id${lockClause()}`, [endDate, periodCode]);
    const entries = [];
    let totalDepreciationCents = 0;
    for (const asset of assets) {
      const assetCost = Number(asset.revalued_cost_cents ?? 0) > 0 ? Number(asset.revalued_cost_cents) : Number(asset.acquisition_cost_cents);
      const depreciable = assetCost - Number(asset.residual_value_cents) - Number(asset.impairment_cents ?? 0);
      const accumulated = Number(asset.accumulated_depreciation_cents);
      const remaining = depreciable - accumulated;
      if (!(remaining > 0)) continue;
      const usefulLife = Math.max(1, Number(asset.useful_life_months));
      const acquisitionPeriod = String(asset.acquisition_date).slice(0, 7);
      const revalued = Number(asset.revalued_cost_cents ?? 0) > 0 && Boolean(asset.revaluation_date);
      let baseMonthly = Math.round(depreciable / usefulLife);
      let catchUpCents = 0;
      if (revalued) {
        const revaluationPeriod = String(asset.revaluation_date).slice(0, 7);
        const preMonths = Math.max(0, Math.min(usefulLife, monthsBetween(acquisitionPeriod, revaluationPeriod)));
        const monthsSinceRevaluation = Math.max(0, monthsBetween(revaluationPeriod, periodCode));
        const remainingMonths = Math.max(1, usefulLife - preMonths - monthsSinceRevaluation);
        // 重估增值折旧追溯调整：按重估后原值重算重估前应计折旧，差额在重估期间一次性补提。
        const restatedAccumulated = Math.min(depreciable, Math.round((depreciable * preMonths) / usefulLife));
        const accumulatedAtRevaluation = Number(asset.accumulated_at_revaluation_cents ?? 0);
        if (accumulated === accumulatedAtRevaluation && restatedAccumulated > accumulated) catchUpCents = restatedAccumulated - accumulated;
        baseMonthly = Math.round((depreciable - accumulated - catchUpCents) / remainingMonths);
      }
      const amount = Math.min(baseMonthly + catchUpCents, remaining);
      if (!(amount > 0)) continue;
      const yearMonth = Number(periodCode.replace('-', ''));
      const sourceId = Number(asset.id) * 1_000_000 + yearMonth;
      const voucher = await postJournal(tx, {
        eventType: 'DEPRECIATION', sourceType: 'FIXED_ASSET', sourceId, amountCents: amount,
        summary: `固定资产折旧 ${asset.asset_no} ${periodCode}`, date: endDate,
        journalLines: [
          { line_no: 1, account_code: '6602', account_name: '折旧费用', side: 'DEBIT', amountCents: amount },
          { line_no: 2, account_code: '1602', account_name: '累计折旧', side: 'CREDIT', amountCents: amount },
        ],
      });
      const nextAccumulated = accumulated + amount;
      await tx.query('UPDATE fixed_assets SET accumulated_depreciation_cents=?, last_depreciation_period=?, status=?, updated_at=? WHERE id=?',
        [nextAccumulated, periodCode, nextAccumulated >= depreciable ? 'FULLY_DEPRECIATED' : 'ACTIVE', utcNow(), asset.id]);
      entries.push({ assetId: Number(asset.id), assetNo: asset.asset_no, amountCents: amount, baseMonthlyCents: baseMonthly, catchUpCents, accumulatedCents: nextAccumulated, voucherNo: voucher.voucher_no });
      totalDepreciationCents += amount;
    }
    return { periodCode, assetCount: entries.length, totalDepreciationCents, entries };
  });
}

export async function disposeFixedAsset(id, input = {}) {
  return db.transaction(async (tx) => {
    const assets = await rows(tx, `SELECT * FROM fixed_assets WHERE id=?${lockClause()}`, [id]);
    if (!assets.length) fail(404, 'ASSET_NOT_FOUND', '固定资产不存在');
    if (assets[0].status === 'DISPOSED') return { id: Number(id), status: 'DISPOSED', existing: true };
    const disposalDate = input.disposalDate ?? utcDate();
    assertIsoDate(disposalDate, 'INVALID_DISPOSAL_DATE', '处置日期');
    await tx.query("UPDATE fixed_assets SET status='DISPOSED', updated_at=? WHERE id=?", [utcNow(), id]);
    return { id: Number(id), assetNo: assets[0].asset_no, status: 'DISPOSED', disposalDate, existing: false };
  });
}

/**
 * Fixed asset revaluation (V009): restates the asset cost. Increases are credited to 4001 revaluation
 * reserve (equity); decreases first reverse existing reserve and the excess is expensed to 6701.
 */
export async function revalueFixedAsset(id, input) {
  return db.transaction(async (tx) => {
    const assets = await rows(tx, `SELECT * FROM fixed_assets WHERE id=?${lockClause()}`, [id]);
    if (!assets.length) fail(404, 'ASSET_NOT_FOUND', '固定资产不存在');
    const asset = assets[0];
    if (asset.status === 'DISPOSED') fail(409, 'ASSET_DISPOSED', '固定资产已处置，不能重估');
    const revaluationDate = input.revaluationDate ?? utcDate();
    assertIsoDate(revaluationDate, 'INVALID_REVALUATION_DATE', '重估日期');
    const newCostCents = amountCents(input.revaluedCost);
    if (!(newCostCents > 0)) fail(400, 'INVALID_REVALUED_COST', '重估后原值必须大于零');
    const previousCostCents = Number(asset.revalued_cost_cents ?? 0) > 0 ? Number(asset.revalued_cost_cents) : Number(asset.acquisition_cost_cents);
    const diff = newCostCents - previousCostCents;
    if (diff === 0) fail(400, 'REVALUATION_NO_CHANGE', '重估后原值与原值相同，无需重估');
    const existingReserve = Number(asset.revaluation_reserve_cents ?? 0);
    let reservePartCents = 0;
    let gainCents = 0;
    let lossCents = 0;
    let journalLines;
    if (diff > 0) {
      gainCents = diff;
      journalLines = [
        { line_no: 1, account_code: '1601', account_name: '固定资产', side: 'DEBIT', amountCents: diff },
        { line_no: 2, account_code: '4001', account_name: '资本公积-其他资本公积', side: 'CREDIT', amountCents: diff },
      ];
    } else {
      const decrease = -diff;
      reservePartCents = Math.min(existingReserve, decrease);
      lossCents = decrease - reservePartCents;
      journalLines = [{ line_no: 1, account_code: '1601', account_name: '固定资产', side: 'CREDIT', amountCents: decrease }];
      let lineNo = 2;
      if (reservePartCents > 0) journalLines.push({ line_no: lineNo++, account_code: '4001', account_name: '资本公积-其他资本公积', side: 'DEBIT', amountCents: reservePartCents });
      if (lossCents > 0) journalLines.push({ line_no: lineNo++, account_code: '6701', account_name: '资产减值损失', side: 'DEBIT', amountCents: lossCents });
    }
    const voucher = await postJournal(tx, {
      eventType: 'ASSET_REVALUATION', sourceType: 'FIXED_ASSET_REVALUATION', sourceId: numericSourceId(), amountCents: Math.abs(diff),
      summary: `固定资产重估 ${asset.asset_no}`, date: revaluationDate, journalLines, companyId: asset.company_id ?? 1,
    });
    const nextReserve = Math.max(0, existingReserve + diff);
    const accumulated = Number(asset.accumulated_depreciation_cents ?? 0);
    const usefulLife = Math.max(1, Number(asset.useful_life_months));
    const preMonths = Math.max(0, Math.min(usefulLife, monthsBetween(String(asset.acquisition_date).slice(0, 7), revaluationDate.slice(0, 7))));
    const restatedAccumulatedCents = Math.min(Math.max(0, newCostCents - Number(asset.residual_value_cents) - Number(asset.impairment_cents ?? 0)), Math.round(((newCostCents - Number(asset.residual_value_cents) - Number(asset.impairment_cents ?? 0)) * preMonths) / usefulLife));
    const retrospectiveAdjustmentCents = restatedAccumulatedCents - accumulated;
    const remainingMonthsAfterRevaluation = Math.max(1, usefulLife - preMonths);
    const monthlyDepreciationAfterCents = Math.round((newCostCents - Number(asset.residual_value_cents) - Number(asset.impairment_cents ?? 0) - restatedAccumulatedCents) / remainingMonthsAfterRevaluation);
    await tx.query('UPDATE fixed_assets SET revalued_cost_cents=?, revaluation_reserve_cents=?, revaluation_date=?, accumulated_at_revaluation_cents=?, updated_at=? WHERE id=?',
      [newCostCents, nextReserve, revaluationDate, accumulated, utcNow(), asset.id]);
    return {
      assetId: Number(asset.id), assetNo: asset.asset_no, previousCostCents, revaluedCostCents: newCostCents,
      revaluationReserveCents: nextReserve, gainCents, lossCents, voucherId: voucher.id, voucherNo: voucher.voucher_no, revaluationDate,
      accumulatedDepreciationCents: accumulated, retrospectiveAdjustmentCents, monthlyDepreciationAfterCents,
    };
  });
}

/**
 * Fixed asset impairment (V009): writes the carrying value down through 6701 资产减值损失 / 1603 固定资产减值准备.
 */
export async function impairFixedAsset(id, input) {
  return db.transaction(async (tx) => {
    const assets = await rows(tx, `SELECT * FROM fixed_assets WHERE id=?${lockClause()}`, [id]);
    if (!assets.length) fail(404, 'ASSET_NOT_FOUND', '固定资产不存在');
    const asset = assets[0];
    if (asset.status === 'DISPOSED') fail(409, 'ASSET_DISPOSED', '固定资产已处置，不能计提减值');
    const impairmentDate = input.impairmentDate ?? utcDate();
    assertIsoDate(impairmentDate, 'INVALID_IMPAIRMENT_DATE', '减值日期');
    const amount = amountCents(input.impairmentAmount);
    if (!(amount > 0)) fail(400, 'INVALID_IMPAIRMENT_AMOUNT', '减值金额必须大于零');
    const assetCost = Number(asset.revalued_cost_cents ?? 0) > 0 ? Number(asset.revalued_cost_cents) : Number(asset.acquisition_cost_cents);
    const carryingCents = assetCost - Number(asset.accumulated_depreciation_cents) - Number(asset.impairment_cents ?? 0);
    if (amount > carryingCents) fail(409, 'IMPAIRMENT_OVER_CARRYING', `减值金额不能超过资产账面价值（${(carryingCents / 100).toFixed(2)}）`);
    const voucher = await postJournal(tx, {
      eventType: 'ASSET_IMPAIRMENT', sourceType: 'FIXED_ASSET_IMPAIRMENT', sourceId: numericSourceId(), amountCents: amount,
      summary: `固定资产减值 ${asset.asset_no}`, date: impairmentDate,
      journalLines: [
        { line_no: 1, account_code: '6701', account_name: '资产减值损失', side: 'DEBIT', amountCents: amount },
        { line_no: 2, account_code: '1603', account_name: '固定资产减值准备', side: 'CREDIT', amountCents: amount },
      ],
      companyId: asset.company_id ?? 1,
    });
    const nextImpairment = Number(asset.impairment_cents ?? 0) + amount;
    await tx.query('UPDATE fixed_assets SET impairment_cents=?, updated_at=? WHERE id=?', [nextImpairment, utcNow(), asset.id]);
    return {
      assetId: Number(asset.id), assetNo: asset.asset_no, impairmentCents: nextImpairment, impairmentChargeCents: amount,
      carryingCents: carryingCents - amount, voucherId: voucher.id, voucherNo: voucher.voucher_no, impairmentDate,
    };
  });
}

/**
 * Fixed asset impairment reversal (V010): writes back previously recognised impairment within the
 * recoverable amount ceiling (1603 固定资产减值准备 / 6701 资产减值损失). Reversal cannot exceed the
 * remaining impairment provision or restore carrying value above the depreciable cost.
 */
export async function reverseFixedAssetImpairment(id, input = {}) {
  return db.transaction(async (tx) => {
    const assets = await rows(tx, `SELECT * FROM fixed_assets WHERE id=?${lockClause()}`, [id]);
    if (!assets.length) fail(404, 'ASSET_NOT_FOUND', '固定资产不存在');
    const asset = assets[0];
    if (asset.status === 'DISPOSED') fail(409, 'ASSET_DISPOSED', '固定资产已处置，不能转回减值');
    const reversalDate = input.reversalDate ?? utcDate();
    assertIsoDate(reversalDate, 'INVALID_REVERSAL_DATE', '减值转回日期');
    const existingImpairment = Number(asset.impairment_cents ?? 0);
    if (!(existingImpairment > 0)) fail(409, 'NO_IMPAIRMENT_TO_REVERSE', '该资产没有可转回的减值准备');
    const assetCost = Number(asset.revalued_cost_cents ?? 0) > 0 ? Number(asset.revalued_cost_cents) : Number(asset.acquisition_cost_cents);
    const depreciable = Math.max(0, assetCost - Number(asset.residual_value_cents));
    const maxReversal = Math.min(existingImpairment, Math.max(0, depreciable - Number(asset.accumulated_depreciation_cents) - (existingImpairment - 0)));
    const requested = input.reversalAmount === undefined || input.reversalAmount === null ? existingImpairment : amountCents(input.reversalAmount);
    if (!(requested > 0)) fail(400, 'INVALID_REVERSAL_AMOUNT', '减值转回金额必须大于零');
    if (requested > existingImpairment) fail(409, 'IMPAIRMENT_REVERSAL_EXCEEDS_IMPAIRMENT', `减值转回金额不能超过已计提减值准备（${(existingImpairment / 100).toFixed(2)}）`);
    if (requested > maxReversal) fail(409, 'IMPAIRMENT_REVERSAL_EXCEEDS_CARRYING', `减值转回后账面价值不能超过可折旧成本（最多可转回 ${(maxReversal / 100).toFixed(2)}）`);
    const amount = requested;
    const voucher = await postJournal(tx, {
      eventType: 'ASSET_IMPAIRMENT_REVERSAL', sourceType: 'FIXED_ASSET_IMPAIRMENT', sourceId: numericSourceId(), amountCents: amount,
      summary: `固定资产减值转回 ${asset.asset_no}`, date: reversalDate,
      journalLines: [
        { line_no: 1, account_code: '1603', account_name: '固定资产减值准备', side: 'DEBIT', amountCents: amount },
        { line_no: 2, account_code: '6701', account_name: '资产减值损失', side: 'CREDIT', amountCents: amount },
      ],
      companyId: asset.company_id ?? 1,
    });
    const nextImpairment = existingImpairment - amount;
    await tx.query('UPDATE fixed_assets SET impairment_cents=?, updated_at=? WHERE id=?', [nextImpairment, utcNow(), asset.id]);
    const carryingCents = assetCost - Number(asset.accumulated_depreciation_cents) - nextImpairment;
    return {
      assetId: Number(asset.id), assetNo: asset.asset_no, impairmentCents: nextImpairment, reversalCents: amount,
      carryingCents, voucherId: voucher.id, voucherNo: voucher.voucher_no, reversalDate,
    };
  });
}

// ---- Statutory reports ----------------------------------------------------------------------------------------

async function periodRange(periodCode) {
  const period = await rows(db, 'SELECT period_code, start_date, end_date, status FROM accounting_periods WHERE period_code=?', [periodCode]);
  if (!period.length) fail(404, 'PERIOD_NOT_FOUND', '会计期间不存在');
  return { ...period[0], startDate: String(period[0].start_date).slice(0, 10), endDate: String(period[0].end_date).slice(0, 10) };
}

export async function getBalanceSheet(periodCode = utcDate().slice(0, 7), { ledgerId = null, companyId = null } = {}) {
  const period = await periodRange(periodCode);
  let filter = '';
  const parameters = [period.endDate];
  if (ledgerId) { filter += ' AND v.ledger_id=?'; parameters.push(ledgerId); }
  if (companyId) { filter += ' AND v.company_id=?'; parameters.push(Number(companyId)); }
  const lines = await rows(db, `SELECT vl.account_code, ga.account_name, ga.account_type, ga.normal_balance,
    SUM(vl.debit_cents) AS debit_cents, SUM(vl.credit_cents) AS credit_cents
    FROM voucher_lines vl JOIN vouchers v ON v.id=vl.voucher_id JOIN gl_accounts ga ON ga.account_code=vl.account_code
    WHERE v.status='POSTED' AND v.voucher_date<=? ${filter}
    GROUP BY vl.account_code, ga.account_name, ga.account_type, ga.normal_balance ORDER BY vl.account_code`, parameters);
  const sections = { ASSET: [], LIABILITY: [], EQUITY: [], REVENUE: [], EXPENSE: [] };
  for (const line of lines) {
    const debit = Number(line.debit_cents ?? 0);
    const credit = Number(line.credit_cents ?? 0);
    const type = line.account_type;
    let balanceCents;
    if (type === 'ASSET') balanceCents = debit - credit; // contra-asset accounts (e.g. 1602 accumulated depreciation) reduce assets
    else if (type === 'EXPENSE') balanceCents = debit - credit;
    else balanceCents = credit - debit;
    if (!sections[type]) sections[type] = [];
    sections[type].push({ accountCode: line.account_code, accountName: line.account_name, balanceCents });
  }
  const sum = (list) => list.reduce((total, item) => total + item.balanceCents, 0);
  const assetTotal = sum(sections.ASSET);
  const liabilityTotal = sum(sections.LIABILITY);
  const equityTotal = sum(sections.EQUITY);
  const revenueTotal = sum(sections.REVENUE);
  const expenseTotal = sum(sections.EXPENSE);
  const netIncomeCents = revenueTotal - expenseTotal;
  const liabilitiesAndEquityTotal = liabilityTotal + equityTotal + netIncomeCents;
  return {
    periodCode, asOfDate: period.endDate, ledgerId: ledgerId ? Number(ledgerId) : null, companyId: companyId ? Number(companyId) : null,
    assets: { accounts: sections.ASSET, totalCents: assetTotal },
    liabilities: { accounts: sections.LIABILITY, totalCents: liabilityTotal },
    equity: { accounts: sections.EQUITY, totalCents: equityTotal, retainedEarningsCents: netIncomeCents, totalWithNetIncomeCents: equityTotal + netIncomeCents },
    income: { revenueCents: revenueTotal, expenseCents: expenseTotal, netIncomeCents },
    totalLiabilitiesAndEquityCents: liabilitiesAndEquityTotal,
    balanced: assetTotal === liabilitiesAndEquityTotal,
  };
}

export async function getIncomeStatement({ periodCode = utcDate().slice(0, 7), ledgerId = null, companyId = null } = {}) {
  const period = await periodRange(periodCode);
  let filter = '';
  const parameters = [period.startDate, period.endDate];
  if (ledgerId) { filter += ' AND v.ledger_id=?'; parameters.push(ledgerId); }
  if (companyId) { filter += ' AND v.company_id=?'; parameters.push(Number(companyId)); }
  const lines = await rows(db, `SELECT vl.account_code, ga.account_name, ga.account_type,
    SUM(vl.debit_cents) AS debit_cents, SUM(vl.credit_cents) AS credit_cents
    FROM voucher_lines vl JOIN vouchers v ON v.id=vl.voucher_id JOIN gl_accounts ga ON ga.account_code=vl.account_code
    WHERE v.status='POSTED' AND v.voucher_date>=? AND v.voucher_date<=? AND ga.account_type IN ('REVENUE','EXPENSE') ${filter}
    GROUP BY vl.account_code, ga.account_name, ga.account_type ORDER BY vl.account_code`, parameters);
  const revenue = [];
  const expenses = [];
  for (const line of lines) {
    const debit = Number(line.debit_cents ?? 0);
    const credit = Number(line.credit_cents ?? 0);
    if (line.account_type === 'REVENUE') revenue.push({ accountCode: line.account_code, accountName: line.account_name, amountCents: credit - debit });
    else expenses.push({ accountCode: line.account_code, accountName: line.account_name, amountCents: debit - credit });
  }
  const revenueCents = revenue.reduce((total, item) => total + item.amountCents, 0);
  const expenseCents = expenses.reduce((total, item) => total + item.amountCents, 0);
  return { periodCode, fromDate: period.startDate, toDate: period.endDate, ledgerId: ledgerId ? Number(ledgerId) : null, companyId: companyId ? Number(companyId) : null, revenue: { accounts: revenue, totalCents: revenueCents }, expenses: { accounts: expenses, totalCents: expenseCents }, netIncomeCents: revenueCents - expenseCents };
}

export async function getLedgerTrialBalance({ periodCode = utcDate().slice(0, 7), ledgerId = 1, companyId = null } = {}) {
  const period = await periodRange(periodCode);
  const ledgers = await rows(db, 'SELECT id, code, name FROM ledgers WHERE id=? AND active_flag=1', [ledgerId]);
  if (!ledgers.length) fail(404, 'LEDGER_NOT_FOUND', '账簿不存在或已停用');
  let filter = '';
  const parameters = [ledgerId, period.startDate, period.endDate];
  if (companyId) { filter += ' AND v.company_id=?'; parameters.push(Number(companyId)); }
  const lines = await rows(db, `SELECT vl.account_code, ga.account_name, ga.normal_balance,
    SUM(vl.debit_cents) AS debit_cents, SUM(vl.credit_cents) AS credit_cents
    FROM voucher_lines vl JOIN vouchers v ON v.id=vl.voucher_id JOIN gl_accounts ga ON ga.account_code=vl.account_code
    WHERE v.status='POSTED' AND v.ledger_id=? AND v.voucher_date>=? AND v.voucher_date<=?${filter}
    GROUP BY vl.account_code, ga.account_name, ga.normal_balance ORDER BY vl.account_code`, parameters);
  const accounts = lines.map((line) => {
    const debit = Number(line.debit_cents ?? 0);
    const credit = Number(line.credit_cents ?? 0);
    const net = line.normal_balance === 'CREDIT' ? credit - debit : debit - credit;
    return { accountCode: line.account_code, accountName: line.account_name, debitCents: debit, creditCents: credit, closingCents: net };
  });
  const debitCents = accounts.reduce((total, account) => total + account.debitCents, 0);
  const creditCents = accounts.reduce((total, account) => total + account.creditCents, 0);
  return { periodCode, ledgerId: Number(ledgerId), companyId: companyId ? Number(companyId) : null, ledgerCode: ledgers[0].code, ledgerName: ledgers[0].name, accounts, debitCents, creditCents, balanced: debitCents === creditCents };
}

export async function getStatutoryReports({ periodCode = utcDate().slice(0, 7), ledgerId = 1, companyId = null } = {}) {
  const [balanceSheet, incomeStatement, trialBalance] = await Promise.all([
    getBalanceSheet(periodCode, { ledgerId, companyId }),
    getIncomeStatement({ periodCode, ledgerId, companyId }),
    getLedgerTrialBalance({ periodCode, ledgerId, companyId }),
  ]);
  return { periodCode, ledgerId: Number(ledgerId), companyId: companyId ? Number(companyId) : null, balanceSheet, incomeStatement, trialBalance };
}

// ---- Period adjustment ----------------------------------------------------------------------------------------

export async function createPeriodAdjustment(input, actor = null) {
  return db.transaction(async (tx) => {
    const reason = String(input.reason ?? '').trim();
    if (reason.length < 2) fail(400, 'ADJUSTMENT_REASON_REQUIRED', '期间调整必须填写调整原因');
    if (!Array.isArray(input.lines) || input.lines.length < 2) fail(400, 'INVALID_VOUCHER_LINES', '调整分录至少需要两行');
    const voucherDate = input.voucherDate ?? utcDate();
    assertIsoDate(voucherDate, 'INVALID_ADJUSTMENT_DATE', '调整日期');
    const ledgerId = input.ledgerId ? Number(input.ledgerId) : 1;
    const ledger = await rows(tx, 'SELECT id FROM ledgers WHERE id=? AND active_flag=1', [ledgerId]);
    if (!ledger.length) fail(400, 'LEDGER_NOT_FOUND', '账簿不存在或已停用');
    let debitTotal = 0;
    let creditTotal = 0;
    const journalLines = [];
    for (const [index, line] of input.lines.entries()) {
      const debit = amountCents(line.debit ?? 0);
      const credit = amountCents(line.credit ?? 0);
      if ((debit > 0) === (credit > 0)) fail(400, 'INVALID_VOUCHER_LINE', '每行分录必须且只能填写借方或贷方金额');
      const account = await rows(tx, 'SELECT account_code, account_name FROM gl_accounts WHERE account_code=? AND active_flag=1', [line.accountCode]);
      if (!account.length) fail(400, 'GL_ACCOUNT_NOT_FOUND', `科目 ${line.accountCode} 不存在或已停用`);
      debitTotal += debit;
      creditTotal += credit;
      journalLines.push({ line_no: index + 1, account_code: account[0].account_code, account_name: account[0].account_name, side: debit > 0 ? 'DEBIT' : 'CREDIT', amountCents: debit || credit });
    }
    if (debitTotal <= 0 || debitTotal !== creditTotal) fail(400, 'VOUCHER_NOT_BALANCED', '调整分录借贷金额必须相等且大于零');
    const voucher = await postJournal(tx, {
      eventType: 'PERIOD_ADJUSTMENT', sourceType: 'PERIOD_ADJUSTMENT', sourceId: numericSourceId(), amountCents: debitTotal,
      summary: input.summary?.trim() || `期间调整：${reason}`, date: voucherDate, journalLines, ledgerId,
    });
    return { voucherId: voucher.id, voucherNo: voucher.voucher_no, debitCents: debitTotal, creditCents: creditTotal, reason, ledgerId, adjustedBy: actor?.username ?? 'system', voucherDate };
  });
}

// ---- Automatic cash clearing ----------------------------------------------------------------------------------

export async function autoApplyUnappliedCash(cashDocumentId) {
  const documents = await rows(db, 'SELECT * FROM cash_documents WHERE id=?', [cashDocumentId]);
  if (!documents.length) fail(404, 'CASH_DOCUMENT_NOT_FOUND', '收付款单据不存在');
  const document = documents[0];
  if (!['RECEIPT', 'PAYMENT'].includes(document.direction)) fail(409, 'CASH_DOCUMENT_NOT_APPLICABLE', '该单据不是收款或付款单，不能核销');
  const remaining = Number(document.unapplied_amount_cents);
  if (!(remaining > 0)) fail(409, 'NO_UNAPPLIED_CASH', '该收付款单没有未分配余额可核销');
  const expectedParty = document.direction === 'RECEIPT' ? 'CUSTOMER' : 'SUPPLIER';
  const openItems = await rows(db, `SELECT id, open_amount_cents FROM subledger_items
    WHERE party_type=? AND party_id=? AND status IN ('OPEN','PARTIAL') AND open_amount_cents>0 ORDER BY due_date, id LIMIT 200`, [expectedParty, document.party_id]);
  const items = [];
  let left = remaining;
  for (const item of openItems) {
    if (!(left > 0)) break;
    const amount = Math.min(left, Number(item.open_amount_cents));
    if (!(amount > 0)) continue;
    items.push({ subledgerItemId: Number(item.id), amount: amount / 100 });
    left -= amount;
  }
  if (!items.length) fail(409, 'NO_OPEN_ITEMS', '该往来单位没有可核销的未清项目');
  const result = await applyUnappliedCash(cashDocumentId, { items });
  return { ...result, appliedItemCount: items.length };
}

export async function autoSettleParty({ partyType, partyId } = {}) {
  if (!['CUSTOMER', 'SUPPLIER'].includes(partyType)) fail(400, 'INVALID_PARTY_TYPE', '往来类型必须为 CUSTOMER 或 SUPPLIER');
  const table = partyType === 'CUSTOMER' ? 'customers' : 'suppliers';
  const party = await rows(db, `SELECT id, code, name FROM ${table} WHERE id=? AND active_flag=1`, [partyId]);
  if (!party.length) fail(400, 'PARTY_NOT_FOUND', '往来单位不存在或已停用');
  const direction = partyType === 'CUSTOMER' ? 'RECEIPT' : 'PAYMENT';
  const documents = await rows(db, `SELECT id, cash_document_no FROM cash_documents
    WHERE direction=? AND party_type=? AND party_id=? AND unapplied_amount_cents>0 ORDER BY transaction_date, id LIMIT 200`, [direction, partyType, partyId]);
  const applications = [];
  let totalAppliedCents = 0;
  for (const document of documents) {
    try {
      const result = await autoApplyUnappliedCash(document.id);
      applications.push(result);
      totalAppliedCents += result.appliedCents;
    } catch (error) {
      if (error?.code === 'NO_OPEN_ITEMS' || error?.code === 'NO_UNAPPLIED_CASH') break;
      throw error;
    }
  }
  return { partyType, partyId: Number(partyId), partyCode: party[0].code, partyName: party[0].name, applications, totalAppliedCents };
}
