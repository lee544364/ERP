import { db, lockClause } from './db.js';
import { fail } from './errors.js';
import { assertIsoDate } from './bounds.js';
import { documentNo, numericSourceId, postJournal, utcDate, utcNow } from './accounting.js';

const rows = async (tx, sql, parameters = []) => (await tx.query(sql, parameters)).rows;
const amountCents = (value) => Math.round(Number(value) * 100);

export async function listAccounts(periodCode = utcDate().slice(0, 7)) {
  return (await db.query(`SELECT a.account_code, a.account_name, a.account_type, a.normal_balance, a.control_type, a.open_item_flag, a.active_flag,
    COALESCE(b.opening_balance_cents,0) AS opening_balance_cents, COALESCE(b.debit_cents,0) AS debit_cents,
    COALESCE(b.credit_cents,0) AS credit_cents, COALESCE(b.closing_balance_cents,0) AS closing_balance_cents
    FROM gl_accounts a LEFT JOIN account_period_balances b ON b.account_code=a.account_code AND b.period_code=? ORDER BY a.account_code`, [periodCode])).rows;
}

export async function getTrialBalance(periodCode = utcDate().slice(0, 7)) {
  const accounts = await listAccounts(periodCode);
  const totals = accounts.reduce((sum, account) => ({ debit: sum.debit + Number(account.debit_cents), credit: sum.credit + Number(account.credit_cents) }), { debit: 0, credit: 0 });
  return { periodCode, accounts, debitCents: totals.debit, creditCents: totals.credit, balanced: totals.debit === totals.credit };
}

export async function getAccountLedger(accountCode, periodCode = utcDate().slice(0, 7)) {
  const period = await db.query('SELECT start_date, end_date FROM accounting_periods WHERE period_code=?', [periodCode]);
  if (!period.rows.length) fail(404, 'PERIOD_NOT_FOUND', '会计期间不存在');
  const lines = await db.query(`SELECT v.id AS voucher_id, v.voucher_no, v.voucher_date, v.summary, e.event_type, vl.id AS line_id,
    vl.debit_cents, vl.credit_cents, vl.source_type, vl.source_id, i.name AS item_name, w.name AS warehouse_name
    FROM voucher_lines vl JOIN vouchers v ON v.id=vl.voucher_id JOIN accounting_events e ON e.id=v.event_id
    LEFT JOIN items i ON i.id=vl.item_id LEFT JOIN warehouses w ON w.id=vl.warehouse_id
    WHERE vl.account_code=? AND v.status='POSTED' AND v.voucher_date>=? AND v.voucher_date<=? ORDER BY v.voucher_date, v.id, vl.line_no`, [accountCode, period.rows[0].start_date, period.rows[0].end_date]);
  const result = [];
  for (const line of lines.rows) {
    const dimensions = await db.query('SELECT dimension_type, dimension_code, dimension_name FROM voucher_dimensions WHERE voucher_line_id=? ORDER BY dimension_type', [line.line_id]);
    result.push({ ...line, dimensions: dimensions.rows });
  }
  return result;
}

export async function listSubledgerItems({ partyType, status } = {}) {
  const conditions = [];
  const parameters = [];
  if (partyType) { conditions.push('s.party_type=?'); parameters.push(partyType); }
  if (status) { conditions.push('s.status=?'); parameters.push(status); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return (await db.query(`SELECT s.*, CASE WHEN s.party_type='CUSTOMER' THEN c.name ELSE p.name END AS party_name,
    CASE WHEN s.party_type='CUSTOMER' THEN c.code ELSE p.code END AS party_code, v.voucher_no
    FROM subledger_items s LEFT JOIN customers c ON s.party_type='CUSTOMER' AND c.id=s.party_id
    LEFT JOIN suppliers p ON s.party_type='SUPPLIER' AND p.id=s.party_id JOIN vouchers v ON v.id=s.voucher_id
    ${where} ORDER BY s.due_date, s.id`, parameters)).rows;
}

function datePlusDays(date, days) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export async function createManualVoucher(input) {
  return db.transaction(async (tx) => {
    const debitTotal = input.lines.reduce((sum, line) => sum + amountCents(line.debit), 0);
    const creditTotal = input.lines.reduce((sum, line) => sum + amountCents(line.credit), 0);
    if (debitTotal <= 0 || debitTotal !== creditTotal) fail(400, 'VOUCHER_NOT_BALANCED', '手工凭证借贷金额必须相等且大于零');
    const sourceId = numericSourceId();
    const journalLines = [];
    for (const [index, line] of input.lines.entries()) {
      const debit = amountCents(line.debit);
      const credit = amountCents(line.credit);
      if ((debit > 0) === (credit > 0)) fail(400, 'INVALID_VOUCHER_LINE', '每行只能填写借方或贷方金额');
      const account = await rows(tx, 'SELECT account_code, account_name FROM gl_accounts WHERE account_code=? AND active_flag=1', [line.accountCode]);
      if (!account.length) fail(400, 'GL_ACCOUNT_NOT_FOUND', `科目 ${line.accountCode} 不存在或已停用`);
      const dimensions = [];
      if (line.costCenterId) {
        const center = await rows(tx, 'SELECT id, cost_center_code, cost_center_name FROM cost_centers WHERE id=? AND active_flag=1', [line.costCenterId]);
        if (!center.length) fail(400, 'COST_CENTER_NOT_FOUND', '成本中心不存在或已停用');
        dimensions.push({ type: 'COST_CENTER', id: center[0].id, code: center[0].cost_center_code, name: center[0].cost_center_name });
      }
      if (line.internalOrderId) {
        const order = await rows(tx, 'SELECT id, order_code, order_name FROM internal_orders WHERE id=? AND status=?', [line.internalOrderId, 'OPEN']);
        if (!order.length) fail(400, 'INTERNAL_ORDER_NOT_FOUND', '内部订单不存在、关闭或停用');
        dimensions.push({ type: 'INTERNAL_ORDER', id: order[0].id, code: order[0].order_code, name: order[0].order_name });
      }
      journalLines.push({ line_no: index + 1, account_code: account[0].account_code, account_name: account[0].account_name, side: debit ? 'DEBIT' : 'CREDIT', amountCents: debit || credit, dimensions });
    }
    const ledgerId = input.ledgerId ? Number(input.ledgerId) : 1;
    const ledger = await rows(tx, 'SELECT id FROM ledgers WHERE id=? AND active_flag=1', [ledgerId]);
    if (!ledger.length) fail(400, 'LEDGER_NOT_FOUND', '账簿不存在或已停用');
    const voucher = await postJournal(tx, { eventType: 'MANUAL_JOURNAL', sourceType: 'MANUAL', sourceId, amountCents: debitTotal, summary: input.summary, date: input.voucherDate, journalLines, ledgerId });
    return { voucherNo: voucher.voucher_no, debitCents: debitTotal, creditCents: creditTotal, ledgerId };
  });
}

export async function createCashDocument(input) {
  return db.transaction(async (tx) => {
    const customerReceipt = input.direction === 'RECEIPT';
    const expectedParty = customerReceipt ? 'CUSTOMER' : 'SUPPLIER';
    if (input.partyType !== expectedParty) fail(400, 'PARTY_DIRECTION_MISMATCH', '收款必须选择客户，付款必须选择供应商');
    const partyTable = customerReceipt ? 'customers' : 'suppliers';
    const party = await rows(tx, `SELECT id, code, name, discount_percent, discount_days, payment_days FROM ${partyTable} WHERE id=? AND active_flag=1`, [input.partyId]);
    if (!party.length) fail(400, 'PARTY_NOT_FOUND', '往来单位不存在或已停用');
    const discountPercentFor = (dueDate, date) => {
      const percent = Number(party[0].discount_percent ?? 0);
      const discountDays = Number(party[0].discount_days ?? 0);
      const paymentDays = Number(party[0].payment_days ?? 30);
      if (!(percent > 0) || !(discountDays > 0) || !dueDate) return 0;
      const deadline = datePlusDays(String(dueDate).slice(0, 10), -(paymentDays - discountDays));
      return date <= deadline ? percent : 0;
    };
    const cashDocNo = documentNo(customerReceipt ? 'RCPT' : 'PAY');
    const selected = [];
    let allocated = 0;
    let discountTotal = 0;
    const items = input.items ?? [];
    const itemIds = items.map((item) => Number(item.subledgerItemId));
    if (new Set(itemIds).size !== itemIds.length) {
      fail(400, 'DUPLICATE_SUBLEDGER_ITEM', '同一往来明细不能在一次收付款中重复核销，请合并为一行或分单处理');
    }
    const transactionDate = input.transactionDate ?? utcDate();
    assertIsoDate(transactionDate, 'INVALID_TRANSACTION_DATE', '交易日期');
    for (const item of items) {
      // Lock the AR/AP item so concurrent cash documents cannot clear the same open balance twice.
      const open = await rows(tx, `SELECT * FROM subledger_items WHERE id=? AND party_type=? AND party_id=? AND status IN (?,?)${lockClause()}`, [item.subledgerItemId, expectedParty, input.partyId, 'OPEN', 'PARTIAL']);
      if (!open.length) fail(400, 'SUBLEDGER_ITEM_NOT_OPEN', `往来明细 ${item.subledgerItemId} 不存在、已清账或不属于该往来单位`);
      const openCents = Number(open[0].open_amount_cents);
      let value;
      let discount;
      if (input.autoDiscount) {
        // Automatic early-payment cash discount: full open balance is cleared, cash received is net of discount.
        const percent = discountPercentFor(open[0].due_date, transactionDate);
        const autoDiscountCents = percent > 0 ? Math.min(Math.max(0, openCents - 1), Math.round(openCents * percent / 100)) : 0;
        discount = item.discount === undefined ? autoDiscountCents : amountCents(item.discount);
        value = item.amount === undefined ? openCents - discount : amountCents(item.amount);
      } else {
        if (item.amount === undefined) fail(400, 'CASH_AMOUNT_INVALID', '核销金额不能为空');
        value = amountCents(item.amount);
        discount = amountCents(item.discount ?? 0);
      }
      if (value <= 0) fail(400, 'CLEARING_AMOUNT_INVALID', '核销金额必须大于零');
      if (discount < 0) fail(400, 'CLEARING_AMOUNT_INVALID', '回款折让金额不能为负数');
      if (value + discount > openCents) fail(400, 'CLEARING_AMOUNT_INVALID', '核销金额与折让之和不能超过未清金额');
      selected.push({ entry: open[0], amount: value, discount });
      allocated += value;
      discountTotal += discount;
    }
    const unapplied = amountCents(input.unappliedAmount ?? 0);
    if (unapplied < 0) fail(400, 'CASH_AMOUNT_INVALID', '未分配金额不能为负数');
    const totalCash = allocated + unapplied;
    if (totalCash <= 0) fail(400, 'CASH_AMOUNT_INVALID', '收付款金额必须大于零');
    const sourceId = numericSourceId();
    const date = transactionDate;
    const eventType = customerReceipt ? 'CUSTOMER_RECEIPT' : 'SUPPLIER_PAYMENT';
    const journalLines = [];
    let lineNo = 1;
    if (customerReceipt) {
      journalLines.push({ line_no: lineNo++, account_code: input.bankAccountCode, account_name: '银行存款', side: 'DEBIT', amountCents: totalCash });
      if (discountTotal > 0) journalLines.push({ line_no: lineNo++, account_code: '6603', account_name: '财务费用-现金折扣', side: 'DEBIT', amountCents: discountTotal });
      if (allocated + discountTotal > 0) journalLines.push({ line_no: lineNo++, account_code: '1122', account_name: '应收账款', side: 'CREDIT', amountCents: allocated + discountTotal });
      if (unapplied > 0) journalLines.push({ line_no: lineNo++, account_code: '2205', account_name: '预收账款', side: 'CREDIT', amountCents: unapplied });
    } else {
      if (allocated + discountTotal > 0) journalLines.push({ line_no: lineNo++, account_code: '2203', account_name: '应付账款', side: 'DEBIT', amountCents: allocated + discountTotal });
      if (unapplied > 0) journalLines.push({ line_no: lineNo++, account_code: '1123', account_name: '预付账款', side: 'DEBIT', amountCents: unapplied });
      journalLines.push({ line_no: lineNo++, account_code: input.bankAccountCode, account_name: '银行存款', side: 'CREDIT', amountCents: totalCash });
      if (discountTotal > 0) journalLines.push({ line_no: lineNo++, account_code: '6603', account_name: '财务费用-现金折扣', side: 'CREDIT', amountCents: discountTotal });
    }
    const voucher = await postJournal(tx, { eventType, sourceType: 'CASH_DOCUMENT', sourceId, amountCents: totalCash + discountTotal, summary: `${customerReceipt ? '客户收款' : '供应商付款'} ${cashDocNo}`, date, journalLines });
    const now = utcNow();
    const cash = await tx.query(
      `INSERT INTO cash_documents (cash_document_no, direction, party_type, party_id, bank_account_code, amount_cents, unapplied_amount_cents, transaction_date, voucher_id, status, remark, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [cashDocNo, input.direction, input.partyType, input.partyId, input.bankAccountCode, totalCash, unapplied, date, voucher.id, 'POSTED', input.remark ?? null, now],
    );
    for (const selectedItem of selected) {
      const cleared = selectedItem.amount + selectedItem.discount;
      const next = Number(selectedItem.entry.open_amount_cents) - cleared;
      const status = next === 0 ? 'CLEARED' : 'PARTIAL';
      await tx.query('INSERT INTO subledger_clearings (cash_document_id, subledger_item_id, amount_cents, discount_cents, created_at) VALUES (?, ?, ?, ?, ?)', [cash.insertId, selectedItem.entry.id, selectedItem.amount, selectedItem.discount, now]);
      await tx.query('UPDATE subledger_items SET open_amount_cents=?, status=?, updated_at=? WHERE id=?', [next, status, now, selectedItem.entry.id]);
    }
    return { cashDocumentId: Number(cash.insertId), cashDocumentNo: cashDocNo, voucherNo: voucher.voucher_no, amountCents: totalCash, allocatedCents: allocated, discountCents: discountTotal, unappliedCents: unapplied };
  });
}

export async function listUnappliedCash() {
  return (await db.query(`SELECT d.*, CASE WHEN d.party_type='CUSTOMER' THEN c.name ELSE s.name END AS party_name,
    CASE WHEN d.party_type='CUSTOMER' THEN c.code ELSE s.code END AS party_code, v.voucher_no
    FROM cash_documents d LEFT JOIN customers c ON d.party_type='CUSTOMER' AND c.id=d.party_id
    LEFT JOIN suppliers s ON d.party_type='SUPPLIER' AND s.id=d.party_id JOIN vouchers v ON v.id=d.voucher_id
    WHERE d.unapplied_amount_cents > 0 AND d.direction IN ('RECEIPT','PAYMENT') ORDER BY d.id DESC LIMIT 200`)).rows;
}

export async function applyUnappliedCash(cashDocumentId, input) {
  return db.transaction(async (tx) => {
    const documents = await rows(tx, `SELECT * FROM cash_documents WHERE id=?${lockClause()}`, [cashDocumentId]);
    if (!documents.length) fail(404, 'CASH_DOCUMENT_NOT_FOUND', '收付款单据不存在');
    const document = documents[0];
    if (!['RECEIPT', 'PAYMENT'].includes(document.direction)) fail(409, 'CASH_DOCUMENT_NOT_APPLICABLE', '该单据不是收款或付款单，不能核销');
    const expectedParty = document.direction === 'RECEIPT' ? 'CUSTOMER' : 'SUPPLIER';
    if (document.party_type !== expectedParty) fail(400, 'PARTY_DIRECTION_MISMATCH', '单据往来类型异常');
    let remaining = Number(document.unapplied_amount_cents);
    if (!(remaining > 0)) fail(409, 'NO_UNAPPLIED_CASH', '该收付款单没有未分配余额可核销');
    const itemIds = input.items.map((item) => Number(item.subledgerItemId));
    if (new Set(itemIds).size !== itemIds.length) fail(400, 'DUPLICATE_SUBLEDGER_ITEM', '同一往来明细不能在本次核销中重复填写，请合并为一行');
    const transactionDate = input.transactionDate ?? utcDate();
    assertIsoDate(transactionDate, 'INVALID_TRANSACTION_DATE', '交易日期');
    const sourceId = numericSourceId();
    const date = transactionDate;
    const now = utcNow();
    const appliedRows = [];
    let appliedTotal = 0;
    for (const item of input.items) {
      const open = await rows(tx, `SELECT * FROM subledger_items WHERE id=? AND party_type=? AND party_id=? AND status IN (?,?)${lockClause()}`, [item.subledgerItemId, expectedParty, document.party_id, 'OPEN', 'PARTIAL']);
      if (!open.length) fail(400, 'SUBLEDGER_ITEM_NOT_OPEN', `往来明细 ${item.subledgerItemId} 不存在、已清账或不属于该往来单位`);
      const existing = await rows(tx, 'SELECT id FROM subledger_clearings WHERE cash_document_id=? AND subledger_item_id=?', [cashDocumentId, item.subledgerItemId]);
      if (existing.length) fail(409, 'CASH_ALREADY_APPLIED_TO_ITEM', '该收付款单已核销过此往来明细，请使用新的收款单或选择其他明细');
      const value = amountCents(item.amount);
      if (value <= 0) fail(400, 'CLEARING_AMOUNT_INVALID', '核销金额必须大于零');
      if (value > Number(open[0].open_amount_cents)) fail(400, 'CLEARING_AMOUNT_INVALID', '核销金额不能超过未清金额');
      if (value > remaining) fail(400, 'UNAPPLIED_AMOUNT_INSUFFICIENT', `核销金额超过未分配余额 ${(remaining / 100).toFixed(2)}`);
      appliedRows.push({ entry: open[0], amount: value });
      appliedTotal += value;
      remaining -= value;
    }
    if (!appliedTotal) fail(400, 'CASH_AMOUNT_INVALID', '核销金额必须大于零');
    const journalLines = document.direction === 'RECEIPT' ? [
      { line_no: 1, account_code: '2205', account_name: '预收账款', side: 'DEBIT', amountCents: appliedTotal },
      { line_no: 2, account_code: '1122', account_name: '应收账款', side: 'CREDIT', amountCents: appliedTotal },
    ] : [
      { line_no: 1, account_code: '2203', account_name: '应付账款', side: 'DEBIT', amountCents: appliedTotal },
      { line_no: 2, account_code: '1123', account_name: '预付账款', side: 'CREDIT', amountCents: appliedTotal },
    ];
    const voucher = await postJournal(tx, {
      eventType: 'CASH_APPLICATION', sourceType: 'CASH_DOCUMENT', sourceId, amountCents: appliedTotal,
      summary: `${document.direction === 'RECEIPT' ? '预收款核销应收' : '预付款核销应付'} ${document.cash_document_no}`, date, journalLines,
    });
    for (const applied of appliedRows) {
      const next = Number(applied.entry.open_amount_cents) - applied.amount;
      await tx.query('INSERT INTO subledger_clearings (cash_document_id, subledger_item_id, amount_cents, discount_cents, created_at) VALUES (?, ?, ?, 0, ?)', [cashDocumentId, applied.entry.id, applied.amount, now]);
      await tx.query('UPDATE subledger_items SET open_amount_cents=?, status=?, updated_at=? WHERE id=?', [next, next === 0 ? 'CLEARED' : 'PARTIAL', now, applied.entry.id]);
    }
    await tx.query('UPDATE cash_documents SET unapplied_amount_cents=?, status=CASE WHEN ? = 0 THEN ? ELSE status END WHERE id=?', [remaining, remaining, remaining === 0 ? 'APPLIED' : 'POSTED', cashDocumentId]);
    return { cashDocumentId: Number(document.id), cashDocumentNo: document.cash_document_no, appliedCents: appliedTotal, remainingUnappliedCents: remaining, voucherNo: voucher.voucher_no };
  });
}

export async function refundUnappliedCash(cashDocumentId, input) {
  return db.transaction(async (tx) => {
    const documents = await rows(tx, `SELECT * FROM cash_documents WHERE id=?${lockClause()}`, [cashDocumentId]);
    if (!documents.length) fail(404, 'CASH_DOCUMENT_NOT_FOUND', '收付款单据不存在');
    const document = documents[0];
    if (!['RECEIPT', 'PAYMENT'].includes(document.direction)) fail(409, 'CASH_DOCUMENT_NOT_REFUNDABLE', '该单据不是收款或付款单，不能退款');
    const unapplied = Number(document.unapplied_amount_cents);
    const value = amountCents(input.amount);
    if (!(value > 0)) fail(400, 'REFUND_AMOUNT_INVALID', '退款金额必须大于零');
    if (value > unapplied) fail(409, 'UNAPPLIED_AMOUNT_INSUFFICIENT', `退款金额超过未分配余额 ${(unapplied / 100).toFixed(2)}`);
    const transactionDate = input.transactionDate ?? utcDate();
    assertIsoDate(transactionDate, 'INVALID_TRANSACTION_DATE', '退款日期');
    const date = transactionDate;
    const refundNo = documentNo('RFD');
    const customerReceipt = document.direction === 'RECEIPT';
    const journalLines = customerReceipt ? [
      { line_no: 1, account_code: '2205', account_name: '预收账款', side: 'DEBIT', amountCents: value },
      { line_no: 2, account_code: document.bank_account_code, account_name: '银行存款', side: 'CREDIT', amountCents: value },
    ] : [
      { line_no: 1, account_code: document.bank_account_code, account_name: '银行存款', side: 'DEBIT', amountCents: value },
      { line_no: 2, account_code: '1123', account_name: '预付账款', side: 'CREDIT', amountCents: value },
    ];
    const voucher = await postJournal(tx, {
      eventType: 'CASH_REFUND', sourceType: 'CASH_DOCUMENT', sourceId: numericSourceId(), amountCents: value,
      summary: `${customerReceipt ? '预收款退款' : '预付款退回'} ${refundNo} / 原单 ${document.cash_document_no}`, date, journalLines,
    });
    const now = utcNow();
    const previouslyRefunded = Number(document.refunded_amount_cents ?? 0);
    const refundedTotal = previouslyRefunded + value;
    const remaining = unapplied - value;
    // Status is based on cumulative refunds vs. the refundable (unapplied) balance, not a single refund amount.
    const nextStatus = remaining === 0
      ? (refundedTotal >= Number(document.amount_cents) ? 'REFUNDED' : 'APPLIED')
      : document.status;
    const updated = await tx.query(
      'UPDATE cash_documents SET unapplied_amount_cents=?, refunded_amount_cents=?, status=? WHERE id=? AND unapplied_amount_cents=?',
      [remaining, refundedTotal, nextStatus, cashDocumentId, unapplied],
    );
    if (updated.affectedRows !== 1) fail(409, 'UNAPPLIED_AMOUNT_INSUFFICIENT', '未分配余额已变化，请刷新后重试');
    const refundDocument = await tx.query(
      `INSERT INTO cash_documents (cash_document_no, direction, party_type, party_id, bank_account_code, amount_cents, unapplied_amount_cents, refunded_amount_cents, refund_of_id, transaction_date, voucher_id, status, remark, created_at)
       VALUES (?, 'REFUND', ?, ?, ?, ?, 0, 0, ?, ?, ?, 'POSTED', ?, ?)`,
      [refundNo, document.party_type, document.party_id, document.bank_account_code, value, document.id, date, voucher.id, input.remark ?? `退款冲减原单 ${document.cash_document_no}`, now],
    );
    return {
      refundDocumentId: refundDocument.insertId, refundDocumentNo: refundNo, cashDocumentNo: refundNo, refundOfId: Number(document.id),
      originalCashDocumentNo: document.cash_document_no, voucherNo: voucher.voucher_no, amountCents: value,
      refundedTotalCents: refundedTotal, remainingUnappliedCents: remaining, originalStatus: nextStatus,
    };
  });
}

export async function listCostCenters() {
  return (await db.query('SELECT id, cost_center_code, cost_center_name, parent_id, manager_name, valid_from, valid_to, active_flag FROM cost_centers ORDER BY cost_center_code')).rows;
}

export async function listWorkCenters(itemId) {
  const filter = itemId ? 'WHERE pr.output_item_id=? AND pr.active_flag=1' : '';
  return (await db.query(`SELECT pr.id, pr.output_item_id, pr.operation_code, pr.operation_name, pr.sequence_no, pr.standard_minutes_per_unit,
    wc.id AS work_center_id, wc.work_center_code, wc.work_center_name, wc.labor_rate_cents_per_hour, wc.overhead_rate_cents_per_hour, cc.cost_center_code
    FROM product_routings pr JOIN work_centers wc ON wc.id=pr.work_center_id JOIN cost_centers cc ON cc.id=wc.cost_center_id ${filter} ORDER BY pr.output_item_id, pr.sequence_no`, itemId ? [itemId] : [])).rows;
}

export async function getCostAnalysis(periodCode = utcDate().slice(0, 7)) {
  const period = await db.query('SELECT start_date, end_date FROM accounting_periods WHERE period_code=?', [periodCode]);
  if (!period.rows.length) fail(404, 'PERIOD_NOT_FOUND', '会计期间不存在');
  const orders = await db.query(`SELECT po.id, po.order_no, po.status, po.order_date, po.planned_quantity, i.code AS item_code, i.name AS item_name,
    c.planned_material_cents, c.planned_labor_cents, c.planned_overhead_cents, c.actual_material_cents, c.actual_labor_cents,
    c.actual_overhead_cents, c.receipt_value_cents, c.wip_capitalized_cents, c.variance_cents, c.settlement_status
    FROM production_orders po JOIN items i ON i.id=po.output_item_id JOIN production_order_costs c ON c.production_order_id=po.id
    WHERE po.order_date<=? ORDER BY po.id DESC`, [period.rows[0].end_date]);
  const summary = orders.rows.reduce((result, order) => {
    result.planned += Number(order.planned_material_cents) + Number(order.planned_labor_cents) + Number(order.planned_overhead_cents);
    result.actual += Number(order.actual_material_cents) + Number(order.actual_labor_cents) + Number(order.actual_overhead_cents);
    result.wip += Number(order.wip_capitalized_cents);
    result.variance += Number(order.variance_cents);
    return result;
  }, { planned: 0, actual: 0, wip: 0, variance: 0 });
  return { periodCode, summary, orders: orders.rows };
}

async function addCloseStep(tx, runId, stepCode, result) {
  await tx.query('INSERT INTO period_close_steps (run_id, step_code, status, result_json, created_at) VALUES (?, ?, ?, ?, ?)', [runId, stepCode, 'COMPLETED', JSON.stringify(result), utcNow()]);
}

async function runCostAllocationStep(tx, period, runId) {
  const rules = await rows(tx, `SELECT r.*, s.cost_center_code AS sender_code, s.cost_center_name AS sender_name,
    d.cost_center_code AS receiver_code, d.cost_center_name AS receiver_name FROM cost_allocation_rules r
    JOIN cost_centers s ON s.id=r.sender_cost_center_id JOIN cost_centers d ON d.id=r.receiver_cost_center_id WHERE r.active_flag=1 ORDER BY r.sender_cost_center_id, r.id`);
  const bySender = new Map();
  for (const rule of rules) bySender.set(rule.sender_cost_center_id, [...(bySender.get(rule.sender_cost_center_id) ?? []), rule]);
  let allocated = 0;
  let voucherCount = 0;
  for (const [senderId, senderRules] of bySender.entries()) {
    const percentage = senderRules.reduce((sum, rule) => sum + Number(rule.allocation_percent_basis_points), 0);
    if (percentage !== 10000) fail(409, 'ALLOCATION_RULE_INCOMPLETE', `成本中心 ${senderRules[0].sender_code} 的分摊比例应合计 100%`);
    const source = await rows(tx, `SELECT vl.account_code, ga.account_name, SUM(vl.debit_cents-vl.credit_cents) AS amount_cents
      FROM voucher_lines vl JOIN vouchers v ON v.id=vl.voucher_id JOIN accounting_events e ON e.id=v.event_id
      JOIN voucher_dimensions d ON d.voucher_line_id=vl.id JOIN gl_accounts ga ON ga.account_code=vl.account_code
      WHERE d.dimension_type='COST_CENTER' AND d.dimension_id=? AND ga.account_type='EXPENSE' AND e.event_type<>'COST_ALLOCATION'
      AND v.voucher_date>=? AND v.voucher_date<=? GROUP BY vl.account_code, ga.account_name HAVING SUM(vl.debit_cents-vl.credit_cents)>0`, [senderId, period.start_date, period.end_date]);
    for (const rule of senderRules) {
      for (const expense of source) {
        const amount = Math.round(Number(expense.amount_cents) * Number(rule.allocation_percent_basis_points) / 10000);
        if (amount <= 0) continue;
        const sourceId = numericSourceId();
        const voucher = await postJournal(tx, { eventType: 'COST_ALLOCATION', sourceType: 'COST_ALLOCATION_RUN', sourceId, amountCents: amount, summary: `成本中心分摊 ${rule.sender_code} → ${rule.receiver_code}`, date: period.end_date, journalLines: [
          { line_no: 1, account_code: expense.account_code, account_name: expense.account_name, side: 'DEBIT', amountCents: amount, dimensions: [{ type: 'COST_CENTER', id: rule.receiver_cost_center_id, code: rule.receiver_code, name: rule.receiver_name }] },
          { line_no: 2, account_code: expense.account_code, account_name: expense.account_name, side: 'CREDIT', amountCents: amount, dimensions: [{ type: 'COST_CENTER', id: rule.sender_cost_center_id, code: rule.sender_code, name: rule.sender_name }] },
        ] });
        await tx.query('INSERT INTO cost_allocation_lines (run_id, rule_id, account_code, amount_cents, voucher_id, created_at) VALUES (?, ?, ?, ?, ?, ?)', [runId, rule.id, expense.account_code, amount, voucher.id, utcNow()]);
        allocated += amount;
        voucherCount += 1;
      }
    }
  }
  return { amountCents: allocated, voucherCount, ruleCount: rules.length };
}

async function runWipStep(tx, period) {
  const orders = await rows(tx, `SELECT p.id, p.order_no, c.actual_material_cents, c.actual_labor_cents, c.actual_overhead_cents,
    c.receipt_value_cents, c.wip_capitalized_cents FROM production_orders p JOIN production_order_costs c ON c.production_order_id=p.id
    WHERE p.status='IN_PROGRESS' AND p.order_date<=? ORDER BY p.id`, [period.end_date]);
  let wipCents = 0;
  let voucherCount = 0;
  for (const order of orders) {
    const actual = Number(order.actual_material_cents) + Number(order.actual_labor_cents) + Number(order.actual_overhead_cents);
    const target = Math.max(0, actual - Number(order.receipt_value_cents));
    const delta = target - Number(order.wip_capitalized_cents);
    if (delta !== 0) {
      const amount = Math.abs(delta);
      const positive = delta > 0;
      const dim = [{ type: 'PRODUCTION_ORDER', id: order.id, code: order.order_no, name: `生产订单 ${order.order_no}` }];
      await postJournal(tx, { eventType: 'WIP_SETTLEMENT', sourceType: 'PERIOD_WIP', sourceId: numericSourceId(), amountCents: amount, summary: `月末在制品结转 ${order.order_no}`, date: period.end_date, journalLines: [
        { line_no: 1, account_code: positive ? '1408' : '5108', account_name: positive ? '生产成本-WIP资产' : '在制品变动', side: 'DEBIT', amountCents: amount, dimensions: dim },
        { line_no: 2, account_code: positive ? '5108' : '1408', account_name: positive ? '在制品变动' : '生产成本-WIP资产', side: 'CREDIT', amountCents: amount, dimensions: dim },
      ] });
      voucherCount += 1;
    }
    await tx.query('UPDATE production_order_costs SET wip_capitalized_cents=?, updated_at=? WHERE production_order_id=?', [target, utcNow(), order.id]);
    wipCents += target;
  }
  return { wipCents, orderCount: orders.length, voucherCount };
}

async function runVarianceStep(tx, period) {
  const orders = await rows(tx, `SELECT p.id, p.order_no, c.actual_material_cents, c.actual_labor_cents, c.actual_overhead_cents, c.receipt_value_cents
    FROM production_orders p JOIN production_order_costs c ON c.production_order_id=p.id WHERE p.status='COMPLETED' AND c.settlement_status='OPEN' ORDER BY p.id`);
  let varianceCents = 0;
  let voucherCount = 0;
  for (const order of orders) {
    const actual = Number(order.actual_material_cents) + Number(order.actual_labor_cents) + Number(order.actual_overhead_cents);
    const variance = actual - Number(order.receipt_value_cents);
    const absolute = Math.abs(variance);
    if (absolute > 0) {
      const unfavorable = variance > 0;
      const dim = [{ type: 'PRODUCTION_ORDER', id: order.id, code: order.order_no, name: `生产订单 ${order.order_no}` }];
      await postJournal(tx, { eventType: 'PRODUCTION_VARIANCE', sourceType: 'PRODUCTION_ORDER', sourceId: order.id, amountCents: absolute, summary: `生产订单差异结算 ${order.order_no}`, date: period.end_date, journalLines: [
        { line_no: 1, account_code: unfavorable ? '5101' : '5002', account_name: unfavorable ? '生产订单差异' : '生产订单在制成本', side: 'DEBIT', amountCents: absolute, dimensions: dim },
        { line_no: 2, account_code: unfavorable ? '5002' : '5101', account_name: unfavorable ? '生产订单在制成本' : '生产订单差异', side: 'CREDIT', amountCents: absolute, dimensions: dim },
      ] });
      voucherCount += 1;
    }
    await tx.query('UPDATE production_order_costs SET variance_cents=?, settlement_status=?, updated_at=? WHERE production_order_id=?', [variance, 'SETTLED', utcNow(), order.id]);
    varianceCents += variance;
  }
  return { varianceCents, orderCount: orders.length, voucherCount };
}

async function runCloseChecks(tx, period) {
  const unbalanced = await rows(tx, `SELECT COUNT(*) AS count FROM (SELECT v.id FROM vouchers v JOIN voucher_lines l ON l.voucher_id=v.id
    WHERE v.voucher_date>=? AND v.voucher_date<=? GROUP BY v.id HAVING SUM(l.debit_cents)<>SUM(l.credit_cents)) x`, [period.start_date, period.end_date]);
  const orphanEvents = await rows(tx, `SELECT COUNT(*) AS count FROM accounting_events e LEFT JOIN vouchers v ON v.event_id=e.id
    WHERE e.occurred_at>=? AND e.occurred_at<=? AND e.status='POSTED' AND v.id IS NULL`, [`${period.start_date} 00:00:00`, `${period.end_date} 23:59:59`]);
  const totals = await rows(tx, 'SELECT COALESCE(SUM(debit_cents),0) AS debit, COALESCE(SUM(credit_cents),0) AS credit FROM account_period_balances WHERE period_code=?', [period.period_code]);
  const pending = await rows(tx, "SELECT COUNT(*) AS count FROM production_order_costs c JOIN production_orders p ON p.id=c.production_order_id WHERE p.status='COMPLETED' AND c.settlement_status<>'SETTLED'");
  const checks = [
    { code: 'VOUCHER_BALANCE', passed: Number(unbalanced[0].count) === 0, count: Number(unbalanced[0].count) },
    { code: 'EVENT_LINKAGE', passed: Number(orphanEvents[0].count) === 0, count: Number(orphanEvents[0].count) },
    { code: 'TRIAL_BALANCE', passed: Number(totals[0].debit) === Number(totals[0].credit), debitCents: Number(totals[0].debit), creditCents: Number(totals[0].credit) },
    { code: 'PRODUCTION_SETTLEMENT', passed: Number(pending[0].count) === 0, count: Number(pending[0].count) },
  ];
  return { checks, passed: checks.every((check) => check.passed) };
}

export async function runPeriodClose(periodCode) {
  return db.transaction(async (tx) => {
    const periods = await rows(tx, 'SELECT * FROM accounting_periods WHERE period_code=?', [periodCode]);
    if (!periods.length) fail(404, 'PERIOD_NOT_FOUND', '会计期间不存在');
    if (periods[0].status !== 'OPEN') fail(409, 'PERIOD_CLOSED', '会计期间已关闭');
    const prior = await rows(tx, 'SELECT id FROM period_close_runs WHERE period_code=? AND status=?', [periodCode, 'COMPLETED']);
    if (prior.length) fail(409, 'CLOSE_ALREADY_RUN', '该期间已有已完成的月结运行；请先审核结果');
    const period = periods[0];
    const runNo = documentNo('CLOSE');
    const start = utcNow();
    const run = await tx.query('INSERT INTO period_close_runs (run_no, period_code, status, started_at, created_at) VALUES (?, ?, ?, ?, ?)', [runNo, periodCode, 'RUNNING', start, start]);
    const allocation = await runCostAllocationStep(tx, period, run.insertId);
    await addCloseStep(tx, run.insertId, 'COST_ALLOCATION', allocation);
    const wip = await runWipStep(tx, period);
    await addCloseStep(tx, run.insertId, 'WIP_CALCULATION', wip);
    const variance = await runVarianceStep(tx, period);
    await addCloseStep(tx, run.insertId, 'VARIANCE_SETTLEMENT', variance);
    const controls = await runCloseChecks(tx, period);
    await addCloseStep(tx, run.insertId, 'RECONCILIATION', controls);
    if (!controls.passed) fail(409, 'CLOSE_CHECK_FAILED', '月结检查未通过，期间保持开放', controls.checks);
    await tx.query('UPDATE period_close_runs SET status=?, completed_at=? WHERE id=?', ['COMPLETED', utcNow(), run.insertId]);
    return { runNo, periodCode, allocation, wip, variance, checks: controls.checks };
  });
}

export async function closeAccountingPeriod(periodCode) {
  return db.transaction(async (tx) => {
    const periods = await rows(tx, 'SELECT * FROM accounting_periods WHERE period_code=?', [periodCode]);
    if (!periods.length) fail(404, 'PERIOD_NOT_FOUND', '会计期间不存在');
    if (periods[0].status !== 'OPEN') fail(409, 'PERIOD_CLOSED', '会计期间已经关闭');
    const runs = await rows(tx, 'SELECT id FROM period_close_runs WHERE period_code=? AND status=? ORDER BY id DESC LIMIT 1', [periodCode, 'COMPLETED']);
    if (!runs.length) fail(409, 'CLOSE_RUN_REQUIRED', '请先成功运行月结流程');
    const checks = await runCloseChecks(tx, periods[0]);
    if (!checks.passed) fail(409, 'CLOSE_CHECK_FAILED', '期间关账检查未通过', checks.checks);
    await tx.query('UPDATE accounting_periods SET status=?, updated_at=? WHERE id=?', ['CLOSED', utcNow(), periods[0].id]);
    return { periodCode, status: 'CLOSED', checks: checks.checks };
  });
}

export async function openNextPeriod() {
  return db.transaction(async (tx) => {
    const periodRows = await rows(tx, 'SELECT * FROM accounting_periods ORDER BY end_date DESC LIMIT 1');
    if (!periodRows.length) fail(409, 'PERIOD_NOT_CONFIGURED', '没有可延续的会计期间');
    const latest = periodRows[0];
    if (latest.status !== 'CLOSED') fail(409, 'PREVIOUS_PERIOD_OPEN', '请先关闭当前期间');
    const end = new Date(`${String(latest.end_date).slice(0, 10)}T00:00:00Z`);
    const year = end.getUTCFullYear() + (end.getUTCMonth() === 11 ? 1 : 0);
    const month = (end.getUTCMonth() + 1) % 12;
    const start = new Date(Date.UTC(year, month, 1));
    const endDate = new Date(Date.UTC(year, month + 1, 0));
    const startDate = start.toISOString().slice(0, 10);
    const endValue = endDate.toISOString().slice(0, 10);
    const periodCode = startDate.slice(0, 7);
    const now = utcNow();
    await tx.query('INSERT INTO accounting_periods (period_code, start_date, end_date, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [periodCode, startDate, endValue, 'OPEN', now, now]);
    return { periodCode, startDate, endDate: endValue, status: 'OPEN' };
  });
}

export async function getPeriodCloseRuns() {
  const runs = await db.query('SELECT * FROM period_close_runs ORDER BY id DESC LIMIT 50');
  const result = [];
  for (const run of runs.rows) {
    const steps = await db.query('SELECT step_code, status, result_json FROM period_close_steps WHERE run_id=? ORDER BY id', [run.id]);
    result.push({ ...run, steps: steps.rows.map((step) => ({ ...step, result: step.result_json ? JSON.parse(step.result_json) : null })) });
  }
  return result;
}

export async function createCostCenter(input) {
  const now = utcNow();
  const result = await db.query('INSERT INTO cost_centers (cost_center_code, cost_center_name, parent_id, manager_name, valid_from, active_flag, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)', [input.code, input.name, input.parentId ?? null, input.managerName ?? null, input.validFrom ?? utcDate(), now, now]);
  return result.insertId;
}

export async function createInternalOrder(input) {
  const now = utcNow();
  const result = await db.query('INSERT INTO internal_orders (order_code, order_name, order_type, cost_center_id, budget_cents, settlement_receiver_type, settlement_receiver_id, status, valid_from, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [input.code, input.name, input.orderType, input.costCenterId, amountCents(input.budget), input.receiverType ?? 'COST_CENTER', input.receiverId ?? input.costCenterId, 'OPEN', input.validFrom ?? utcDate(), now, now]);
  return result.insertId;
}

export async function createWorkCenter(input) {
  const now = utcNow();
  const result = await db.query('INSERT INTO work_centers (work_center_code, work_center_name, cost_center_id, labor_rate_cents_per_hour, overhead_rate_cents_per_hour, active_flag, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)', [input.code, input.name, input.costCenterId, amountCents(input.laborRate), amountCents(input.overheadRate), now, now]);
  return result.insertId;
}
