import { randomUUID } from 'node:crypto';
import { db } from './db.js';
import { fail } from './errors.js';

export const utcNow = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
export const utcDate = () => new Date().toISOString().slice(0, 10);
export const moneyCents = (value) => Math.round(Number(value) * 100);
export const moneyFromCents = (value) => Number(value ?? 0) / 100;
export const documentNo = (prefix) => `${prefix}-${utcDate().replaceAll('-', '')}-${randomUUID().slice(0, 8).toUpperCase()}`;

export async function ensureOpenPeriod(tx, date) {
  const result = await tx.query('SELECT id FROM accounting_periods WHERE start_date <= ? AND end_date >= ? AND status = ? LIMIT 1', [date, date, 'OPEN']);
  if (!result.rows.length) fail(409, 'PERIOD_CLOSED', '当前日期没有可记账的开放会计期间');
}

export async function postJournal(tx, { eventType, sourceType, sourceId, amountCents, summary, date = utcDate(), itemId = null, warehouseId = null }) {
  if (!Number.isSafeInteger(amountCents) || amountCents < 0) fail(400, 'INVALID_AMOUNT', '凭证金额无效');
  await ensureOpenPeriod(tx, date);
  const existing = await tx.query('SELECT v.id, v.voucher_no FROM accounting_events e JOIN vouchers v ON v.event_id = e.id WHERE e.event_type = ? AND e.source_type = ? AND e.source_id = ?', [eventType, sourceType, sourceId]);
  if (existing.rows.length) return existing.rows[0];

  const now = utcNow();
  const eventResult = await tx.query('INSERT INTO accounting_events (event_type, source_type, source_id, amount_cents, status, occurred_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [eventType, sourceType, sourceId, amountCents, 'POSTED', now, now, now]);
  const eventId = eventResult.insertId;
  const mappingResult = await tx.query('SELECT line_no, account_code, account_name, side FROM account_mappings WHERE event_type = ? ORDER BY line_no', [eventType]);
  if (mappingResult.rows.length < 2) fail(409, 'ACCOUNT_MAPPING_MISSING', `事件 ${eventType} 缺少完整科目映射`);
  const voucherNo = documentNo('JV');
  const voucherResult = await tx.query('INSERT INTO vouchers (voucher_no, event_id, voucher_date, summary, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [voucherNo, eventId, date, summary, 'POSTED', now, now]);
  let debitTotal = 0;
  let creditTotal = 0;
  for (const mapping of mappingResult.rows) {
    const debit = mapping.side === 'DEBIT' ? amountCents : 0;
    const credit = mapping.side === 'CREDIT' ? amountCents : 0;
    debitTotal += debit;
    creditTotal += credit;
    await tx.query('INSERT INTO voucher_lines (voucher_id, line_no, account_code, account_name, debit_cents, credit_cents, item_id, warehouse_id, source_type, source_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [voucherResult.insertId, mapping.line_no, mapping.account_code, mapping.account_name, debit, credit, itemId, warehouseId, sourceType, sourceId, now]);
  }
  if (debitTotal !== creditTotal) fail(500, 'UNBALANCED_VOUCHER', '凭证借贷不平衡，业务未提交');
  return { id: voucherResult.insertId, voucher_no: voucherNo };
}

export async function currentPeriod() {
  const result = await db.query('SELECT period_code, start_date, end_date, status FROM accounting_periods WHERE start_date <= ? AND end_date >= ? ORDER BY start_date DESC LIMIT 1', [utcDate(), utcDate()]);
  return result.rows[0] ?? null;
}
