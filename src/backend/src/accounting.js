import { randomInt, randomUUID } from 'node:crypto';
import { db } from './db.js';
import { fail } from './errors.js';

export const utcNow = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
export const utcDate = () => new Date().toISOString().slice(0, 10);
export const moneyCents = (value) => Math.round(Number(value) * 100);
export const moneyFromCents = (value) => Number(value ?? 0) / 100;
export const documentNo = (prefix) => `${prefix}-${utcDate().replaceAll('-', '')}-${randomUUID().slice(0, 8).toUpperCase()}`;
export const numericSourceId = () => 100_000_000_000_000 + randomInt(1, 200_000_000_000_000);

export async function ensureOpenPeriod(tx, date) {
  const result = await tx.query('SELECT id FROM accounting_periods WHERE start_date <= ? AND end_date >= ? AND status = ? LIMIT 1', [date, date, 'OPEN']);
  if (!result.rows.length) fail(409, 'PERIOD_CLOSED', '当前日期没有可记账的开放会计期间');
}

async function updateLedgerBalance(tx, { accountCode, periodCode, debitCents, creditCents, now }) {
  const account = await tx.query('SELECT normal_balance FROM gl_accounts WHERE account_code=? AND active_flag=1', [accountCode]);
  if (!account.rows.length) fail(409, 'GL_ACCOUNT_NOT_FOUND', `总账科目 ${accountCode} 不存在或已停用`);
  const current = await tx.query('SELECT id, opening_balance_cents, debit_cents, credit_cents, closing_balance_cents FROM account_period_balances WHERE account_code=? AND period_code=?', [accountCode, periodCode]);
  const normalDelta = account.rows[0].normal_balance === 'CREDIT' ? creditCents - debitCents : debitCents - creditCents;
  if (current.rows.length) {
    const row = current.rows[0];
    await tx.query('UPDATE account_period_balances SET debit_cents=?, credit_cents=?, closing_balance_cents=?, updated_at=? WHERE id=?', [Number(row.debit_cents) + debitCents, Number(row.credit_cents) + creditCents, Number(row.closing_balance_cents) + normalDelta, now, row.id]);
  } else {
    await tx.query('INSERT INTO account_period_balances (account_code, period_code, opening_balance_cents, debit_cents, credit_cents, closing_balance_cents, created_at, updated_at) VALUES (?, ?, 0, ?, ?, ?, ?, ?)', [accountCode, periodCode, debitCents, creditCents, normalDelta, now, now]);
  }
}

export async function postJournal(tx, { eventType, sourceType, sourceId, amountCents, summary, date = utcDate(), itemId = null, warehouseId = null, journalLines = null, dimensions = [], ledgerId = null, companyId = null }) {
  if (!Number.isSafeInteger(amountCents) || amountCents < 0) fail(400, 'INVALID_AMOUNT', '凭证金额无效');
  await ensureOpenPeriod(tx, date);
  // Company -> ledger routing: when a company is supplied without an explicit ledger, use that company's
  // primary (fallback: first active) ledger so the voucher is booked in the right books.
  let effectiveLedgerId = ledgerId ? Number(ledgerId) : null;
  let effectiveCompanyId = companyId ? Number(companyId) : null;
  if (!effectiveLedgerId && effectiveCompanyId) {
    const ledgers = (await tx.query("SELECT id FROM ledgers WHERE company_id=? AND active_flag=1 ORDER BY CASE WHEN ledger_type='PRIMARY' THEN 0 ELSE 1 END, id LIMIT 1", [effectiveCompanyId])).rows;
    effectiveLedgerId = ledgers.length ? Number(ledgers[0].id) : 1;
  }
  if (!effectiveLedgerId) effectiveLedgerId = 1;
  if (!effectiveCompanyId) {
    const ledger = (await tx.query('SELECT company_id FROM ledgers WHERE id=?', [effectiveLedgerId])).rows[0];
    effectiveCompanyId = ledger?.company_id ? Number(ledger.company_id) : 1;
  }
  const existing = await tx.query('SELECT v.id, v.voucher_no FROM accounting_events e JOIN vouchers v ON v.event_id = e.id WHERE e.event_type = ? AND e.source_type = ? AND e.source_id = ?', [eventType, sourceType, sourceId]);
  if (existing.rows.length) return existing.rows[0];

  const now = utcNow();
  const eventResult = await tx.query('INSERT INTO accounting_events (event_type, source_type, source_id, amount_cents, status, occurred_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [eventType, sourceType, sourceId, amountCents, 'POSTED', now, now, now]);
  const eventId = eventResult.insertId;
  const mappingResult = journalLines ? { rows: journalLines } : await tx.query('SELECT line_no, account_code, account_name, side FROM account_mappings WHERE event_type = ? ORDER BY line_no', [eventType]);
  if (mappingResult.rows.length < 2) fail(409, 'ACCOUNT_MAPPING_MISSING', `事件 ${eventType} 缺少完整科目映射`);
  const voucherNo = documentNo('JV');
  const voucherResult = await tx.query('INSERT INTO vouchers (voucher_no, event_id, voucher_date, summary, status, ledger_id, company_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [voucherNo, eventId, date, summary, 'POSTED', effectiveLedgerId, effectiveCompanyId, now, now]);
  let debitTotal = 0;
  let creditTotal = 0;
  const periodCode = date.slice(0, 7);
  for (const [index, mapping] of mappingResult.rows.entries()) {
    const lineAmount = mapping.amountCents ?? amountCents;
    if (!Number.isSafeInteger(lineAmount) || lineAmount < 0) fail(400, 'INVALID_AMOUNT', '凭证分录金额无效');
    const debit = mapping.side === 'DEBIT' ? lineAmount : 0;
    const credit = mapping.side === 'CREDIT' ? lineAmount : 0;
    if (mapping.side !== 'DEBIT' && mapping.side !== 'CREDIT') fail(409, 'INVALID_ACCOUNT_RULE', '科目规则借贷方向无效');
    debitTotal += debit;
    creditTotal += credit;
    const line = await tx.query('INSERT INTO voucher_lines (voucher_id, line_no, account_code, account_name, debit_cents, credit_cents, item_id, warehouse_id, source_type, source_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [voucherResult.insertId, mapping.line_no ?? index + 1, mapping.account_code, mapping.account_name, debit, credit, mapping.itemId ?? itemId, mapping.warehouseId ?? warehouseId, sourceType, sourceId, now]);
    await updateLedgerBalance(tx, { accountCode: mapping.account_code, periodCode, debitCents: debit, creditCents: credit, now });
    for (const dimension of mapping.dimensions ?? dimensions) {
      await tx.query('INSERT INTO voucher_dimensions (voucher_line_id, dimension_type, dimension_id, dimension_code, dimension_name, created_at) VALUES (?, ?, ?, ?, ?, ?)', [line.insertId, dimension.type, dimension.id, dimension.code, dimension.name, now]);
    }
  }
  if (debitTotal !== creditTotal) fail(500, 'UNBALANCED_VOUCHER', '凭证借贷不平衡，业务未提交');
  const docType = await tx.query('SELECT document_type_code FROM finance_document_types WHERE event_type=? AND active_flag=1', [eventType]);
  if (docType.rows.length) {
    await tx.query('INSERT INTO finance_document_meta (voucher_id, document_type_code, fiscal_year, period_code, reference_no, created_at) VALUES (?, ?, ?, ?, ?, ?)', [voucherResult.insertId, docType.rows[0].document_type_code, Number(date.slice(0, 4)), periodCode, `${sourceType}-${sourceId}`, now]);
  }
  // Parallel ledger rules: mirror the voucher into secondary ledgers on a best-effort deterministic basis.
  // Rules match by source ledger + event type ('*' wildcard) + source account; unmatched lines are copied as-is.
  const parallelVouchers = [];
  const rules = (await tx.query('SELECT * FROM ledger_rules WHERE source_ledger_id=? AND active_flag=1 ORDER BY target_ledger_id, id', [effectiveLedgerId])).rows;
  if (rules.length) {
    const byTarget = new Map();
    for (const rule of rules) {
      if (rule.event_type !== '*' && rule.event_type !== eventType) continue;
      const list = byTarget.get(Number(rule.target_ledger_id)) ?? [];
      list.push(rule);
      byTarget.set(Number(rule.target_ledger_id), list);
    }
    let parallelIndex = 0;
    for (const [targetLedgerId, targetRules] of byTarget) {
      if (targetLedgerId === Number(effectiveLedgerId)) continue;
      const targetLedger = (await tx.query('SELECT id, company_id FROM ledgers WHERE id=? AND active_flag=1', [targetLedgerId])).rows[0];
      if (!targetLedger) continue;
      const ruleBySourceAccount = new Map(targetRules.map((rule) => [rule.source_account_code, rule]));
      const mirrored = [];
      let mirrorDebit = 0;
      let mirrorCredit = 0;
      for (const [index, mapping] of mappingResult.rows.entries()) {
        const lineAmount = mapping.amountCents ?? amountCents;
        const debit = mapping.side === 'DEBIT' ? lineAmount : 0;
        const credit = mapping.side === 'CREDIT' ? lineAmount : 0;
        const rule = ruleBySourceAccount.get(mapping.account_code);
        const targetAccount = rule ? rule.target_account_code : mapping.account_code;
        const multiplier = rule ? Number(rule.multiplier_bp) / 10000 : 1;
        const targetDebit = rule ? Math.round(debit * multiplier) : debit;
        const targetCredit = rule ? Math.round(credit * multiplier) : credit;
        if (targetDebit === 0 && targetCredit === 0) continue;
        let accountName = mapping.account_name;
        if (rule) {
          const account = (await tx.query('SELECT account_name FROM gl_accounts WHERE account_code=?', [targetAccount])).rows[0];
          accountName = account?.account_name ?? mapping.account_name;
        }
        mirrorDebit += targetDebit;
        mirrorCredit += targetCredit;
        mirrored.push({ line_no: index + 1, account_code: targetAccount, account_name: accountName, debit: targetDebit, credit: targetCredit, mapping });
      }
      if (!mirrored.length) continue;
      if (mirrorDebit !== mirrorCredit) fail(409, 'LEDGER_RULE_UNBALANCED', `账簿规则派生到账簿 ${targetLedgerId} 的平行凭证借贷不平衡`);
      parallelIndex += 1;
      const parallelSourceType = `${sourceType}#L${targetLedgerId}`.slice(0, 32);
      const parallelEvent = await tx.query('INSERT INTO accounting_events (event_type, source_type, source_id, amount_cents, status, occurred_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [eventType, parallelSourceType, sourceId, mirrorDebit, 'POSTED', now, now, now]);
      const parallelNo = documentNo('JV');
      const parallelVoucher = await tx.query('INSERT INTO vouchers (voucher_no, event_id, voucher_date, summary, status, ledger_id, company_id, source_voucher_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [parallelNo, parallelEvent.insertId, date, `${summary}（平行账簿 ${targetLedgerId}）`, 'POSTED', targetLedgerId, Number(targetLedger.company_id ?? effectiveCompanyId), voucherResult.insertId, now, now]);
      let mirrorLineNo = 0;
      for (const line of mirrored) {
        mirrorLineNo += 1;
        const inserted = await tx.query('INSERT INTO voucher_lines (voucher_id, line_no, account_code, account_name, debit_cents, credit_cents, item_id, warehouse_id, source_type, source_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [parallelVoucher.insertId, mirrorLineNo, line.account_code, line.account_name, line.debit, line.credit, line.mapping.itemId ?? itemId, line.mapping.warehouseId ?? warehouseId, sourceType, sourceId, now]);
        for (const dimension of line.mapping.dimensions ?? dimensions) {
          await tx.query('INSERT INTO voucher_dimensions (voucher_line_id, dimension_type, dimension_id, dimension_code, dimension_name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            [inserted.insertId, dimension.type, dimension.id, dimension.code, dimension.name, now]);
        }
      }
      parallelVouchers.push({ id: Number(parallelVoucher.insertId), voucher_no: parallelNo, ledgerId: targetLedgerId });
    }
  }
  return { id: voucherResult.insertId, voucher_no: voucherNo, parallelVouchers };
}

export async function currentPeriod() {
  const result = await db.query('SELECT period_code, start_date, end_date, status FROM accounting_periods WHERE start_date <= ? AND end_date >= ? ORDER BY start_date DESC LIMIT 1', [utcDate(), utcDate()]);
  return result.rows[0] ?? null;
}
