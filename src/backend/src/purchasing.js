import { db, lockClause } from './db.js';
import { fail } from './errors.js';
import { assertIsoDate, assertNumberInRange } from './bounds.js';
import { documentNo, moneyCents, numericSourceId, postJournal, utcDate, utcNow } from './accounting.js';
import { createPurchaseOrderInTx } from './operations.js';
import { applyInventory, getStockBalance } from './inventory.js';
import { loadEffectiveTaxCode, resolveCurrencyRate } from './finance-deep.js';

const rows = async (tx, sql, parameters = []) => (await tx.query(sql, parameters)).rows;
const roundQuantity = (value) => Math.round(Number(value) * 1000) / 1000;
const EPSILON = 0.0001;
const DEFAULT_PRICE_TOLERANCE_PERCENT = Number(process.env.PURCHASE_PRICE_TOLERANCE_PERCENT ?? 2);

function addDays(date, days) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

async function computeInvoiceDraft(tx, { purchaseOrderId, lines, taxCode = null, invoiceDate = utcDate() }) {
  const orders = await rows(tx, 'SELECT * FROM purchase_orders WHERE id=?', [purchaseOrderId]);
  if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '采购订单不存在');
  const order = orders[0];
  if (order.status === 'CANCELLED') fail(409, 'ORDER_NOT_EXECUTABLE', '采购订单已取消');
  const poLines = await rows(tx, `SELECT l.*, COALESCE((SELECT SUM(i.invoiced_quantity) FROM purchase_invoice_lines i WHERE i.purchase_order_line_id=l.id),0) AS invoiced_quantity
    FROM purchase_order_lines l WHERE l.order_id=? ORDER BY l.id`, [purchaseOrderId]);
  const byId = new Map(poLines.map((line) => [Number(line.id), line]));
  const requestedLines = lines?.length
    ? lines
    : poLines.map((line) => ({ lineId: Number(line.id), quantity: Number(line.received_quantity) - Number(line.invoiced_quantity) })).filter((line) => line.quantity > 0);
  if (!requestedLines.length) fail(409, 'NOTHING_TO_INVOICE', '没有已收货且未开票数量');
  if (new Set(requestedLines.map((line) => Number(line.lineId))).size !== requestedLines.length) fail(400, 'DUPLICATE_ORDER_LINE', '同一订单行不能重复开票');
  const computed = [];
  let subtotalCents = 0;
  let receivedValueCents = 0;
  for (const item of requestedLines) {
    const line = byId.get(Number(item.lineId));
    if (!line) fail(400, 'PURCHASE_LINE_NOT_FOUND', '采购订单行不存在');
    const quantity = roundQuantity(item.quantity);
    if (!(quantity > 0)) fail(400, 'INVALID_QUANTITY', '发票数量必须大于零');
    const invoicable = roundQuantity(Number(line.received_quantity) - Number(line.invoiced_quantity));
    if (quantity > invoicable + EPSILON) fail(409, 'INVOICE_OVER_RECEIPT', '采购发票数量不能超过已收货未开票数量');
    const poUnitPriceCents = Number(line.unit_price_cents);
    let unitPriceCents = poUnitPriceCents;
    if (item.unitPrice !== undefined && item.unitPrice !== null) {
      unitPriceCents = Math.round(assertNumberInRange(item.unitPrice, { min: 0, max: 1_000_000, code: 'INVALID_UNIT_PRICE', label: '发票单价' }) * 100);
    }
    const lineSubtotal = Math.round(quantity * unitPriceCents);
    const lineReceived = Math.round(quantity * poUnitPriceCents);
    // Line-level input VAT tax code: validated for tax type (INPUT) and effective date on the invoice date.
    const lineTaxCodeValue = item.taxCode ?? taxCode ?? null;
    let lineTaxCodeId = null;
    let lineTaxCode = null;
    let lineTaxRate = null;
    if (lineTaxCodeValue !== null && lineTaxCodeValue !== undefined && lineTaxCodeValue !== '') {
      const loaded = await loadEffectiveTaxCode(tx, { taxCodeCode: String(lineTaxCodeValue), date: invoiceDate, taxType: 'INPUT', label: '进项税码' });
      lineTaxCodeId = Number(loaded.id);
      lineTaxCode = loaded.code;
      lineTaxRate = Number(loaded.rate_percent);
    }
    subtotalCents += lineSubtotal;
    receivedValueCents += lineReceived;
    computed.push({
      lineId: Number(line.id), itemId: Number(line.item_id), quantity, unitPriceCents, poUnitPriceCents,
      subtotalCents: lineSubtotal, receivedValueCents: lineReceived, varianceCents: lineSubtotal - lineReceived,
      taxCodeId: lineTaxCodeId, taxCode: lineTaxCode, taxRate: lineTaxRate,
      taxAmountCents: lineTaxRate === null ? null : Math.round(lineSubtotal * lineTaxRate / 100),
    });
  }
  return { order, lines: computed, subtotalCents, receivedValueCents, varianceCents: subtotalCents - receivedValueCents };
}

async function postPurchaseInvoiceInTx(tx, { order, lines, subtotalCents, receivedValueCents, varianceCents, supplierInvoiceNo, invoiceDate, taxRate, taxAmountCents, amountCents }) {
  const journalLines = [];
  let lineNo = 1;
  if (receivedValueCents > 0) journalLines.push({ line_no: lineNo++, account_code: '2202', account_name: '应付暂估', side: 'DEBIT', amountCents: receivedValueCents });
  if (varianceCents > 0) journalLines.push({ line_no: lineNo++, account_code: '2204', account_name: '采购价格差异', side: 'DEBIT', amountCents: varianceCents });
  else if (varianceCents < 0) journalLines.push({ line_no: lineNo++, account_code: '2204', account_name: '采购价格差异', side: 'CREDIT', amountCents: -varianceCents });
  if (taxAmountCents > 0) journalLines.push({ line_no: lineNo++, account_code: '2221', account_name: '应交税费-进项税额', side: 'DEBIT', amountCents: taxAmountCents });
  journalLines.push({ line_no: lineNo++, account_code: '2203', account_name: '应付账款', side: 'CREDIT', amountCents });
  const invoiceNo = documentNo('PI');
  const currency = await resolveCurrencyRate(tx, { currencyCode: order.currency_code ?? 'CNY', exchangeRate: order.exchange_rate ?? 1, date: invoiceDate });
  const foreignAmountCents = currency.currencyCode === 'CNY' ? amountCents : Math.round(amountCents / currency.exchangeRate);
  const voucher = await postJournal(tx, {
    eventType: 'PURCHASE_INVOICE', sourceType: 'PURCHASE_INVOICE', sourceId: numericSourceId(), amountCents,
    summary: `采购发票 ${invoiceNo} / ${order.order_no}`, date: invoiceDate, journalLines, companyId: order.company_id ?? 1,
  });
  const now = utcNow();
  const invoice = await tx.query(
    `INSERT INTO purchase_invoices
      (invoice_no, supplier_id, purchase_order_id, supplier_invoice_no, invoice_date, subtotal_cents, tax_rate, tax_amount_cents, price_variance_cents, currency_code, exchange_rate, foreign_amount_cents, amount_cents, voucher_id, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [invoiceNo, order.supplier_id, order.id, supplierInvoiceNo, invoiceDate, subtotalCents, taxRate, taxAmountCents, varianceCents, currency.currencyCode, currency.exchangeRate, foreignAmountCents, amountCents, voucher.id, 'POSTED', now],
  );
  for (const line of lines) {
    await tx.query(
      'INSERT INTO purchase_invoice_lines (invoice_id, purchase_order_line_id, invoiced_quantity, unit_price_cents, receipt_value_cents, tax_code_id, tax_rate, tax_amount_cents, subtotal_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [invoice.insertId, line.lineId, line.quantity, line.unitPriceCents, line.receivedValueCents, line.taxCodeId ?? null, line.effectiveTaxRate ?? line.taxRate ?? 0, line.effectiveTaxAmountCents ?? line.taxAmountCents ?? 0, line.subtotalCents ?? Math.round(line.quantity * line.unitPriceCents), now],
    );
  }
  const supplier = await rows(tx, 'SELECT payment_days FROM suppliers WHERE id=?', [order.supplier_id]);
  const dueDate = addDays(invoiceDate, Number(supplier[0]?.payment_days ?? 30));
  await tx.query(
    'INSERT INTO subledger_items (party_type, party_id, document_type_code, document_id, voucher_id, currency_code, exchange_rate, original_amount_cents, open_amount_cents, due_date, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ['SUPPLIER', order.supplier_id, 'KR', invoice.insertId, voucher.id, currency.currencyCode, currency.exchangeRate, amountCents, amountCents, dueDate, 'OPEN', now, now],
  );
  return { status: 'POSTED', invoiceId: invoice.insertId, invoiceNo, supplierInvoiceNo, purchaseOrderId: Number(order.id), amountCents, subtotalCents, taxAmountCents, priceVarianceCents: varianceCents, receivedValueCents, currencyCode: currency.currencyCode, exchangeRate: currency.exchangeRate, foreignAmountCents, voucherNo: voucher.voucher_no, dueDate, lines };
}

export async function createPurchaseInvoice(input) {
  return db.transaction(async (tx) => {
    if (input.supplierInvoiceNo !== undefined && input.supplierInvoiceNo !== null && typeof input.supplierInvoiceNo !== 'string') {
      fail(400, 'INVALID_SUPPLIER_INVOICE_NO', '供应商发票号必须是文本');
    }
    const trimmedInvoiceNo = (input.supplierInvoiceNo ?? '').trim();
    if (trimmedInvoiceNo.length > 64) fail(400, 'INVALID_SUPPLIER_INVOICE_NO', '供应商发票号长度不能超过 64 个字符');
    const supplierInvoiceNo = trimmedInvoiceNo || documentNo('SINV');
    const invoiceDate = input.invoiceDate ?? utcDate();
    assertIsoDate(invoiceDate, 'INVALID_INVOICE_DATE', '发票日期');
    if (input.taxCode !== undefined && input.taxCode !== null && typeof input.taxCode !== 'string') fail(400, 'INVALID_TAX_CODE', '税码必须是文本');
    const taxCode = typeof input.taxCode === 'string' && input.taxCode.trim() ? input.taxCode.trim() : null;
    const numericTaxRate = assertNumberInRange(input.taxRate === undefined ? 0 : input.taxRate, { min: 0, max: 100, code: 'INVALID_TAX_RATE', label: '发票税率' });
    const tolerancePercent = assertNumberInRange(
      input.tolerancePercent === undefined ? DEFAULT_PRICE_TOLERANCE_PERCENT : input.tolerancePercent,
      { min: 0, max: 100, code: 'INVALID_TOLERANCE_PERCENT', label: '价差容差百分比' },
    );
    // Lock the purchase order and supplier row (MySQL FOR UPDATE) so concurrent invoices for the same
    // order/supplier cannot double-post quantities or reuse a vendor invoice number.
    const orderRows = await rows(tx, `SELECT * FROM purchase_orders WHERE id=?${lockClause()}`, [input.purchaseOrderId]);
    if (!orderRows.length) fail(404, 'ORDER_NOT_FOUND', '采购订单不存在');
    await rows(tx, `SELECT id FROM suppliers WHERE id=?${lockClause()}`, [orderRows[0].supplier_id]);
    // Duplicate vendor invoice numbers are rejected before any quantity/capacity checks so retries are unambiguous.
    const duplicate = await rows(tx, `SELECT id FROM purchase_invoices WHERE supplier_id=? AND supplier_invoice_no=?${lockClause()}`, [orderRows[0].supplier_id, supplierInvoiceNo]);
    if (duplicate.length) fail(409, 'DUPLICATE_SUPPLIER_INVOICE', `供应商发票号 ${supplierInvoiceNo} 已过账，不能重复入账`);
    const holdDuplicate = await rows(tx, `SELECT id FROM purchase_invoice_holds WHERE supplier_id=? AND supplier_invoice_no=? AND status='FROZEN'${lockClause()}`, [orderRows[0].supplier_id, supplierInvoiceNo]);
    if (holdDuplicate.length) fail(409, 'DUPLICATE_SUPPLIER_INVOICE', `供应商发票号 ${supplierInvoiceNo} 已在冻结待审批队列中`);
    const draft = await computeInvoiceDraft(tx, { purchaseOrderId: input.purchaseOrderId, lines: input.lines, taxCode, invoiceDate });
    const usesTaxCode = Boolean(taxCode) || draft.lines.some((line) => line.taxCode !== null);
    let taxAmountCents;
    let taxRate;
    if (usesTaxCode) {
      const rates = new Set();
      for (const line of draft.lines) {
        const rate = line.taxRate === null ? numericTaxRate : line.taxRate;
        line.effectiveTaxRate = rate;
        line.effectiveTaxAmountCents = line.taxAmountCents === null ? Math.round(line.subtotalCents * rate / 100) : line.taxAmountCents;
        rates.add(Number(rate));
      }
      taxAmountCents = draft.lines.reduce((sum, line) => sum + line.effectiveTaxAmountCents, 0);
      taxRate = rates.size === 1 ? [...rates][0] : 0;
    } else {
      taxRate = numericTaxRate;
      taxAmountCents = Math.round(draft.subtotalCents * taxRate / 100);
      for (const line of draft.lines) {
        line.effectiveTaxRate = taxRate;
        line.effectiveTaxAmountCents = 0;
      }
    }
    const amountCents = draft.subtotalCents + taxAmountCents;
    const overTolerance = draft.lines.filter((line) => {
      if (line.varianceCents === 0) return false;
      if (line.poUnitPriceCents === 0) return true;
      return (Math.abs(line.varianceCents) / line.receivedValueCents) * 100 > tolerancePercent + 1e-9;
    });
    if (overTolerance.length) {
      const freezeReason = `发票单价与采购订单偏差超过容差 ${tolerancePercent}%：${overTolerance.map((line) => `订单行 ${line.lineId} 订单价 ${(line.poUnitPriceCents / 100).toFixed(2)} → 发票价 ${(line.unitPriceCents / 100).toFixed(2)}`).join('；')}`;
      const holdNo = documentNo('IH');
      const now = utcNow();
      const result = await tx.query(
        `INSERT INTO purchase_invoice_holds
          (hold_no, supplier_id, purchase_order_id, supplier_invoice_no, invoice_date, subtotal_cents, tax_rate, tax_amount_cents, amount_cents, received_value_cents, price_variance_cents, lines_json, freeze_reason, status, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'FROZEN', ?, ?)`,
        [holdNo, draft.order.supplier_id, draft.order.id, supplierInvoiceNo, invoiceDate, draft.subtotalCents, taxRate, taxAmountCents, amountCents, draft.receivedValueCents, draft.varianceCents, JSON.stringify(draft.lines), freezeReason, now, now],
      );
      return { status: 'FROZEN', holdId: result.insertId, holdNo, supplierInvoiceNo, purchaseOrderId: Number(draft.order.id), amountCents, subtotalCents: draft.subtotalCents, taxAmountCents, priceVarianceCents: draft.varianceCents, freezeReason, invoiceId: null, invoiceNo: null, voucherNo: null };
    }
    return postPurchaseInvoiceInTx(tx, { ...draft, supplierInvoiceNo, invoiceDate, taxRate, taxAmountCents, amountCents });
  });
}

export async function invoicePurchaseOrder(orderId, requestedLines = null) {
  const invoice = await createPurchaseInvoice({ purchaseOrderId: orderId, lines: requestedLines, taxRate: 0 });
  if (invoice.status === 'FROZEN') fail(409, 'INVOICE_PRICE_VARIANCE', invoice.freezeReason);
  return invoice;
}

export async function approvePurchaseInvoiceHold(holdId, input = {}) {
  return db.transaction(async (tx) => {
    const holds = await rows(tx, `SELECT * FROM purchase_invoice_holds WHERE id=?${lockClause()}`, [holdId]);
    if (!holds.length) fail(404, 'INVOICE_HOLD_NOT_FOUND', '冻结发票不存在');
    const hold = holds[0];
    if (hold.status !== 'FROZEN') fail(409, 'INVOICE_HOLD_NOT_FROZEN', '该冻结发票已处理');
    const order = (await rows(tx, `SELECT * FROM purchase_orders WHERE id=?${lockClause()}`, [hold.purchase_order_id]))[0];
    if (!order) fail(404, 'ORDER_NOT_FOUND', '采购订单不存在');
    await rows(tx, `SELECT id FROM suppliers WHERE id=?${lockClause()}`, [hold.supplier_id]);
    const duplicate = await rows(tx, `SELECT id FROM purchase_invoices WHERE supplier_id=? AND supplier_invoice_no=?${lockClause()}`, [hold.supplier_id, hold.supplier_invoice_no]);
    if (duplicate.length) fail(409, 'DUPLICATE_SUPPLIER_INVOICE', `供应商发票号 ${hold.supplier_invoice_no} 已过账，不能重复入账`);
    const lines = JSON.parse(hold.lines_json);
    for (const line of lines) {
      const poLine = await rows(tx, `SELECT l.received_quantity, COALESCE((SELECT SUM(i.invoiced_quantity) FROM purchase_invoice_lines i WHERE i.purchase_order_line_id=l.id),0) AS invoiced_quantity
        FROM purchase_order_lines l WHERE l.id=?`, [line.lineId]);
      const invoicable = Number(poLine[0].received_quantity) - Number(poLine[0].invoiced_quantity);
      if (Number(line.quantity) > invoicable + EPSILON) fail(409, 'INVOICE_OVER_RECEIPT', '审批时发现发票数量已超过已收货未开票数量');
    }
    const posted = await postPurchaseInvoiceInTx(tx, {
      order, lines,
      subtotalCents: Number(hold.subtotal_cents), receivedValueCents: Number(hold.received_value_cents), varianceCents: Number(hold.price_variance_cents),
      supplierInvoiceNo: hold.supplier_invoice_no, invoiceDate: hold.invoice_date, taxRate: Number(hold.tax_rate), taxAmountCents: Number(hold.tax_amount_cents), amountCents: Number(hold.amount_cents),
    });
    const now = utcNow();
    const updated = await tx.query("UPDATE purchase_invoice_holds SET status='APPROVED', invoice_id=?, decision_note=?, decided_at=?, updated_at=? WHERE id=? AND status='FROZEN'", [posted.invoiceId, input.note ?? input.approvedBy ?? null, now, now, hold.id]);
    if (updated.affectedRows !== 1) fail(409, 'INVOICE_HOLD_NOT_FROZEN', '该冻结发票已处理');
    return { ...posted, holdId: Number(hold.id), holdNo: hold.hold_no };
  });
}

export async function rejectPurchaseInvoiceHold(holdId, input = {}) {
  return db.transaction(async (tx) => {
    const holds = await rows(tx, `SELECT * FROM purchase_invoice_holds WHERE id=?${lockClause()}`, [holdId]);
    if (!holds.length) fail(404, 'INVOICE_HOLD_NOT_FOUND', '冻结发票不存在');
    if (holds[0].status !== 'FROZEN') fail(409, 'INVOICE_HOLD_NOT_FROZEN', '该冻结发票已处理');
    const now = utcNow();
    const updated = await tx.query("UPDATE purchase_invoice_holds SET status='REJECTED', decision_note=?, decided_at=?, updated_at=? WHERE id=? AND status='FROZEN'", [input.note ?? input.reason ?? null, now, now, holdId]);
    if (updated.affectedRows !== 1) fail(409, 'INVOICE_HOLD_NOT_FROZEN', '该冻结发票已处理');
    return { holdId: Number(holdId), holdNo: holds[0].hold_no, status: 'REJECTED' };
  });
}

export async function listPurchaseInvoiceHolds({ status } = {}) {
  const parameters = [];
  const where = status ? 'WHERE h.status=?' : '';
  if (status) parameters.push(status);
  return (await db.query(`SELECT h.*, s.code AS supplier_code, s.name AS supplier_name, o.order_no
    FROM purchase_invoice_holds h JOIN suppliers s ON s.id=h.supplier_id JOIN purchase_orders o ON o.id=h.purchase_order_id
    ${where} ORDER BY h.id DESC LIMIT 200`, parameters)).rows.map((hold) => ({ ...hold, lines: JSON.parse(hold.lines_json) }));
}

export async function listPurchaseInvoices() {
  return (await db.query(`SELECT pi.*, s.code AS supplier_code, s.name AS supplier_name, o.order_no, v.voucher_no
    FROM purchase_invoices pi JOIN suppliers s ON s.id=pi.supplier_id JOIN purchase_orders o ON o.id=pi.purchase_order_id
    JOIN vouchers v ON v.id=pi.voucher_id ORDER BY pi.id DESC LIMIT 200`)).rows;
}

export async function listPurchaseOrderLines(orderId) {
  const orders = await rows(db, `SELECT o.*, s.code AS supplier_code, s.name AS supplier_name, w.name AS warehouse_name
    FROM purchase_orders o JOIN suppliers s ON s.id=o.supplier_id JOIN warehouses w ON w.id=o.warehouse_id WHERE o.id=?`, [orderId]);
  if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '采购订单不存在');
  const lines = await rows(db, `SELECT l.*, i.code AS item_code, i.name AS item_name, i.unit,
    ROUND(l.ordered_quantity - l.received_quantity, 3) AS open_receipt_quantity,
    ROUND(l.received_quantity - COALESCE((SELECT SUM(pi.invoiced_quantity) FROM purchase_invoice_lines pi WHERE pi.purchase_order_line_id=l.id), 0), 3) AS invoicable_quantity
    FROM purchase_order_lines l JOIN items i ON i.id=l.item_id WHERE l.order_id=? ORDER BY l.id`, [orderId]);
  return { ...orders[0], lines };
}

// ---- RFQ / quotes ---------------------------------------------------------------------------------------

export async function createRfq(input) {
  return db.transaction(async (tx) => {
    if (input.requiredDate !== undefined) assertIsoDate(input.requiredDate, 'INVALID_RFQ_DATE', '需求日期');
    const item = await rows(tx, 'SELECT id FROM items WHERE id=? AND active_flag=1', [input.itemId]);
    if (!item.length) fail(400, 'ITEM_NOT_FOUND', '物料不存在或已停用');
    const warehouse = await rows(tx, 'SELECT id FROM warehouses WHERE id=? AND active_flag=1', [input.warehouseId]);
    if (!warehouse.length) fail(400, 'WAREHOUSE_NOT_FOUND', '仓库不存在或已停用');
    const rfqNo = documentNo('RFQ');
    const now = utcNow();
    const result = await tx.query(
      'INSERT INTO purchase_rfqs (rfq_no, item_id, warehouse_id, quantity, required_date, status, remark, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [rfqNo, input.itemId, input.warehouseId, input.quantity, input.requiredDate ?? addDays(utcDate(), 7), 'OPEN', input.remark ?? null, now, now],
    );
    return { id: result.insertId, rfqNo, status: 'OPEN' };
  });
}

export async function listRfqs() {
  const rfqs = (await db.query(`SELECT r.*, i.code AS item_code, i.name AS item_name, i.unit, w.code AS warehouse_code, w.name AS warehouse_name
    FROM purchase_rfqs r JOIN items i ON i.id=r.item_id JOIN warehouses w ON w.id=r.warehouse_id ORDER BY r.id DESC LIMIT 100`)).rows;
  const quotes = (await db.query(`SELECT q.*, s.code AS supplier_code, s.name AS supplier_name
    FROM purchase_quotes q JOIN suppliers s ON s.id=q.supplier_id ORDER BY q.unit_price_cents, q.id`)).rows;
  return rfqs.map((rfq) => ({ ...rfq, quotes: quotes.filter((quote) => Number(quote.rfq_id) === Number(rfq.id)) }));
}

export async function addQuote(rfqId, input) {
  return db.transaction(async (tx) => {
    if (input.validUntil !== undefined) assertIsoDate(input.validUntil, 'INVALID_QUOTE_DATE', '报价有效期');
    const rfqs = await rows(tx, 'SELECT * FROM purchase_rfqs WHERE id=?', [rfqId]);
    if (!rfqs.length) fail(404, 'RFQ_NOT_FOUND', '询价单不存在');
    if (rfqs[0].status !== 'OPEN') fail(409, 'RFQ_NOT_OPEN', '询价单已授标或关闭，不能继续报价');
    const supplier = await rows(tx, 'SELECT id FROM suppliers WHERE id=? AND active_flag=1', [input.supplierId]);
    if (!supplier.length) fail(400, 'SUPPLIER_NOT_FOUND', '供应商不存在或已停用');
    const existing = await rows(tx, 'SELECT id FROM purchase_quotes WHERE rfq_id=? AND supplier_id=?', [rfqId, input.supplierId]);
    if (existing.length) fail(409, 'QUOTE_EXISTS', '该供应商已对本次询价报价，不能重复提交');
    const now = utcNow();
    const unitPriceCents = moneyCents(input.unitPrice);
    const result = await tx.query(
      `INSERT INTO purchase_quotes (rfq_id, supplier_id, unit_price_cents, currency_code, lead_time_days, min_order_qty, tax_rate, valid_until, remark, status, created_at, updated_at)
       VALUES (?, ?, ?, 'CNY', ?, ?, ?, ?, ?, 'SUBMITTED', ?, ?)`,
      [rfqId, input.supplierId, unitPriceCents, input.leadTimeDays ?? 0, input.minOrderQty ?? 0, input.taxRate ?? 0, input.validUntil ?? null, input.remark ?? null, now, now],
    );
    return { id: result.insertId, rfqId: Number(rfqId), supplierId: Number(input.supplierId), unitPriceCents, status: 'SUBMITTED' };
  });
}

export async function awardQuote(rfqId, input) {
  return db.transaction(async (tx) => {
    // Lock the RFQ row: a concurrent second award waits and then sees status AWARDED.
    const rfqs = await rows(tx, `SELECT * FROM purchase_rfqs WHERE id=?${lockClause()}`, [rfqId]);
    if (!rfqs.length) fail(404, 'RFQ_NOT_FOUND', '询价单不存在');
    const rfq = rfqs[0];
    if (rfq.status !== 'OPEN') fail(409, 'RFQ_NOT_OPEN', '询价单已授标或关闭');
    const quotes = await rows(tx, `SELECT * FROM purchase_quotes WHERE id=? AND rfq_id=?${lockClause()}`, [input.quoteId, rfqId]);
    if (!quotes.length) fail(404, 'QUOTE_NOT_FOUND', '报价不存在或不属于该询价单');
    if (quotes[0].status !== 'SUBMITTED') fail(409, 'QUOTE_NOT_AWARDABLE', '报价已作废，不能授标');
    const quote = quotes[0];
    const supplier = await rows(tx, 'SELECT id FROM suppliers WHERE id=? AND active_flag=1', [quote.supplier_id]);
    if (!supplier.length) fail(409, 'SUPPLIER_INACTIVE', '报价供应商已停用，不能授标');
    const now = utcNow();
    const reason = input.reason?.trim() || '综合价格、交期与履约选定';
    const claimed = await tx.query("UPDATE purchase_rfqs SET status='AWARDED', awarded_quote_id=?, award_reason=?, updated_at=? WHERE id=? AND status='OPEN'", [quote.id, reason, now, rfq.id]);
    if (claimed.affectedRows !== 1) fail(409, 'RFQ_NOT_OPEN', '询价单已授标或关闭');
    await tx.query("UPDATE purchase_quotes SET status=CASE WHEN id=? THEN 'AWARDED' ELSE 'REJECTED' END, updated_at=? WHERE rfq_id=?", [quote.id, now, rfqId]);
    let orderId = null;
    let orderNo = null;
    if (input.createOrder) {
      orderId = await createPurchaseOrderInTx(tx, {
        supplierId: Number(quote.supplier_id), warehouseId: Number(rfq.warehouse_id),
        expectedDate: String(rfq.required_date).slice(0, 10),
        lines: [{ itemId: Number(rfq.item_id), quantity: Number(rfq.quantity), unitPrice: Number(quote.unit_price_cents) / 100 }],
      });
      orderNo = (await rows(tx, 'SELECT order_no FROM purchase_orders WHERE id=?', [orderId]))[0]?.order_no ?? null;
      await tx.query('UPDATE purchase_rfqs SET purchase_order_id=? WHERE id=?', [orderId, rfq.id]);
    }
    return { rfqId: Number(rfq.id), rfqNo: rfq.rfq_no, status: 'AWARDED', awardedQuoteId: Number(quote.id), supplierId: Number(quote.supplier_id), unitPriceCents: Number(quote.unit_price_cents), reason, orderId, orderNo };
  });
}

// ---- Purchase contracts ---------------------------------------------------------------------------------

export async function createContract(input) {
  return db.transaction(async (tx) => {
    assertIsoDate(input.startDate, 'INVALID_CONTRACT_DATE', '合同开始日期');
    assertIsoDate(input.endDate, 'INVALID_CONTRACT_DATE', '合同结束日期');
    const supplier = await rows(tx, 'SELECT id FROM suppliers WHERE id=? AND active_flag=1', [input.supplierId]);
    if (!supplier.length) fail(400, 'SUPPLIER_NOT_FOUND', '供应商不存在或已停用');
    if (input.endDate < input.startDate) fail(400, 'INVALID_CONTRACT_PERIOD', '合同结束日期不能早于开始日期');
    if (new Set(input.lines.map((line) => Number(line.itemId))).size !== input.lines.length) fail(400, 'DUPLICATE_CONTRACT_LINE', '同一物料不能重复出现在采购合同中');
    const lines = [];
    let totalAmountCents = 0;
    for (const line of input.lines) {
      const item = await rows(tx, 'SELECT id FROM items WHERE id=? AND active_flag=1', [line.itemId]);
      if (!item.length) fail(400, 'ITEM_NOT_FOUND', `物料 ${line.itemId} 不存在或已停用`);
      const unitPriceCents = Math.round(assertNumberInRange(line.unitPrice, { min: 0, max: 1_000_000, code: 'INVALID_UNIT_PRICE', label: '合同单价' }) * 100);
      const amount = Math.round(Number(line.maxQuantity) * unitPriceCents);
      totalAmountCents += amount;
      lines.push({ itemId: Number(line.itemId), unitPriceCents, maxQuantity: roundQuantity(line.maxQuantity) });
    }
    const contractNo = documentNo('CTR');
    const now = utcNow();
    const contract = await tx.query(
      'INSERT INTO purchase_contracts (contract_no, supplier_id, start_date, end_date, total_amount_cents, called_amount_cents, status, remark, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)',
      [contractNo, input.supplierId, input.startDate, input.endDate, totalAmountCents, 'ACTIVE', input.remark ?? null, now, now],
    );
    for (const line of lines) {
      await tx.query('INSERT INTO purchase_contract_lines (contract_id, item_id, unit_price_cents, max_quantity, called_quantity, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)', [contract.insertId, line.itemId, line.unitPriceCents, line.maxQuantity, now, now]);
    }
    return { id: contract.insertId, contractNo, status: 'ACTIVE', totalAmountCents };
  });
}

export async function listContracts() {
  const contracts = (await db.query(`SELECT c.*, s.code AS supplier_code, s.name AS supplier_name
    FROM purchase_contracts c JOIN suppliers s ON s.id=c.supplier_id ORDER BY c.id DESC LIMIT 100`)).rows;
  const lines = (await db.query(`SELECT cl.*, i.code AS item_code, i.name AS item_name, i.unit,
    ROUND(cl.max_quantity - cl.called_quantity, 3) AS remaining_quantity
    FROM purchase_contract_lines cl JOIN items i ON i.id=cl.item_id ORDER BY cl.id`)).rows;
  return contracts.map((contract) => ({ ...contract, lines: lines.filter((line) => Number(line.contract_id) === Number(contract.id)) }));
}

export async function createPurchaseOrderFromContract(contractId, input) {
  return db.transaction(async (tx) => {
    // Lock the contract header and its lines so concurrent call-offs cannot exceed max quantities.
    const contracts = await rows(tx, `SELECT * FROM purchase_contracts WHERE id=?${lockClause()}`, [contractId]);
    if (!contracts.length) fail(404, 'CONTRACT_NOT_FOUND', '采购合同不存在');
    const contract = contracts[0];
    if (contract.status === 'EXHAUSTED') fail(409, 'CONTRACT_EXHAUSTED', '合同已执行完毕或不可用');
    if (contract.status !== 'ACTIVE') fail(409, 'CONTRACT_NOT_ACTIVE', '合同未生效或已关闭');
    const today = utcDate();
    if (today < String(contract.start_date).slice(0, 10)) fail(409, 'CONTRACT_NOT_EFFECTIVE', '合同尚未到生效日期');
    if (today > String(contract.end_date).slice(0, 10)) fail(409, 'CONTRACT_EXPIRED', '合同已过期，不能继续调用');
    const contractLines = await rows(tx, `SELECT * FROM purchase_contract_lines WHERE contract_id=? ORDER BY id${lockClause()}`, [contractId]);
    const byId = new Map(contractLines.map((line) => [Number(line.id), line]));
    if (new Set(input.lines.map((line) => Number(line.contractLineId))).size !== input.lines.length) fail(400, 'DUPLICATE_CONTRACT_LINE', '同一合同行不能在一次调用中重复填写');
    const orderLines = [];
    let amountCents = 0;
    for (const requested of input.lines) {
      const contractLine = byId.get(Number(requested.contractLineId));
      if (!contractLine) fail(400, 'CONTRACT_LINE_NOT_FOUND', '合同行不存在或不属于该合同');
      const quantity = roundQuantity(requested.quantity);
      if (!(quantity > 0)) fail(400, 'INVALID_QUANTITY', '调用数量必须大于零');
      const remaining = roundQuantity(Number(contractLine.max_quantity) - Number(contractLine.called_quantity));
      if (quantity > remaining + EPSILON) fail(409, 'CONTRACT_QUANTITY_EXCEEDED', `合同行剩余可调用数量为 ${remaining}，不能超量调用`, { contractLineId: Number(contractLine.id), remainingQuantity: remaining });
      amountCents += Math.round(quantity * Number(contractLine.unit_price_cents));
      orderLines.push({ contractLine, quantity });
    }
    const orderId = await createPurchaseOrderInTx(tx, {
      supplierId: Number(contract.supplier_id), warehouseId: input.warehouseId, orderDate: today, expectedDate: input.expectedDate ?? null,
      lines: orderLines.map(({ contractLine, quantity }) => ({ itemId: Number(contractLine.item_id), quantity, unitPrice: Number(contractLine.unit_price_cents) / 100 })),
    });
    const now = utcNow();
    for (const { contractLine, quantity } of orderLines) {
      const updatedLine = await tx.query(
        'UPDATE purchase_contract_lines SET called_quantity=called_quantity+?, updated_at=? WHERE id=? AND called_quantity + ? <= max_quantity + ?',
        [quantity, now, contractLine.id, quantity, EPSILON],
      );
      if (updatedLine.affectedRows !== 1) fail(409, 'CONTRACT_QUANTITY_EXCEEDED', `合同行剩余可调用数量为 ${roundQuantity(Number(contractLine.max_quantity) - Number(contractLine.called_quantity))}，不能超量调用`, { contractLineId: Number(contractLine.id) });
    }
    const updatedLines = await rows(tx, 'SELECT max_quantity, called_quantity FROM purchase_contract_lines WHERE contract_id=?', [contractId]);
    const exhausted = updatedLines.every((line) => Number(line.called_quantity) >= Number(line.max_quantity) - EPSILON);
    const contractUpdated = await tx.query('UPDATE purchase_contracts SET called_amount_cents=called_amount_cents+?, status=?, updated_at=? WHERE id=? AND status=?', [amountCents, exhausted ? 'EXHAUSTED' : 'ACTIVE', now, contractId, 'ACTIVE']);
    if (contractUpdated.affectedRows !== 1) fail(409, 'CONTRACT_NOT_ACTIVE', '合同未生效或已关闭');
    await tx.query('UPDATE purchase_orders SET contract_id=?, updated_at=? WHERE id=?', [contractId, now, orderId]);
    const orderNo = (await rows(tx, 'SELECT order_no FROM purchase_orders WHERE id=?', [orderId]))[0]?.order_no ?? null;
    return { contractId: Number(contract.id), contractNo: contract.contract_no, orderId, orderNo, amountCents, contractStatus: exhausted ? 'EXHAUSTED' : 'ACTIVE' };
  });
}

// ---- Supplier returns (quality rejection disposition) ---------------------------------------------------

export async function createSupplierReturn(input) {
  return db.transaction(async (tx) => {
    const supplier = await rows(tx, 'SELECT id FROM suppliers WHERE id=? AND active_flag=1', [input.supplierId]);
    if (!supplier.length) fail(400, 'SUPPLIER_NOT_FOUND', '供应商不存在或已停用');
    const warehouse = await rows(tx, 'SELECT id FROM warehouses WHERE id=? AND active_flag=1', [input.warehouseId]);
    if (!warehouse.length) fail(400, 'WAREHOUSE_NOT_FOUND', '仓库不存在或已停用');
    if (!input.lines?.length) fail(400, 'INVALID_RETURN_LINES', '退供应商明细不能为空');
    const returnDate = input.returnDate ?? utcDate();
    assertIsoDate(returnDate, 'INVALID_RETURN_DATE', '退货日期');
    const keys = input.lines.map((line) => `${line.itemId}:${line.batchNo ?? ''}`);
    if (new Set(keys).size !== keys.length) fail(400, 'DUPLICATE_RETURN_LINE', '同一物料与批次不能在一次退供应商中重复填写');
    let lot = null;
    if (input.inspectionLotId) {
      const lots = await rows(tx, `SELECT * FROM inspection_lots WHERE id=?${lockClause()}`, [input.inspectionLotId]);
      if (!lots.length) fail(404, 'INSPECTION_LOT_NOT_FOUND', '检验批不存在');
      lot = lots[0];
      if (Number(lot.warehouse_id) !== Number(input.warehouseId)) fail(400, 'INSPECTION_LOT_WAREHOUSE_MISMATCH', '检验批所属仓库与退货仓库不一致');
      if (lot.status !== 'REJECTED') fail(409, 'LOT_NOT_REJECTED', '只有检验判定为拒收的批次可以创建退供应商处置单');
      const prior = await rows(tx, `SELECT COALESCE(SUM(l.quantity), 0) AS quantity FROM supplier_return_lines l JOIN supplier_returns r ON r.id=l.return_id WHERE r.inspection_lot_id=?`, [lot.id]);
      const requested = input.lines.reduce((sum, line) => sum + Number(line.quantity || 0), 0);
      if (Number(prior[0].quantity) + requested > Number(lot.quantity) + EPSILON) {
        fail(409, 'SUPPLIER_RETURN_OVER_LOT', `退供应商数量超过拒收批次数量（可退 ${roundQuantity(Number(lot.quantity) - Number(prior[0].quantity))}）`);
      }
    }
    const stockStatus = input.stockStatus ?? 'BLOCKED';
    if (!['BLOCKED', 'QUALITY', 'UNRESTRICTED'].includes(stockStatus)) fail(400, 'INVALID_STOCK_STATUS', '退供应商库存状态无效');
    const now = utcNow();
    const returnNo = documentNo('SR');
    const header = await tx.query(
      `INSERT INTO supplier_returns (return_no, supplier_id, warehouse_id, inspection_lot_id, reason, return_date, status, total_cost_cents, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'POSTED', 0, ?, ?)`,
      [returnNo, input.supplierId, input.warehouseId, input.inspectionLotId ?? null, input.reason, returnDate, now, now],
    );
    let totalCostCents = 0;
    let voucherId = null;
    const lines = [];
    for (const requested of input.lines) {
      const quantity = roundQuantity(requested.quantity);
      if (!(quantity > 0)) fail(400, 'INVALID_QUANTITY', '退供应商数量必须大于零');
      if (lot && Number(requested.itemId) !== Number(lot.item_id)) fail(400, 'ITEM_NOT_IN_LOT', '退供应商物料与检验批物料不一致');
      const balance = await getStockBalance(tx, requested.itemId, input.warehouseId);
      const available = stockStatus === 'BLOCKED' ? balance.blockedQuantity : stockStatus === 'QUALITY' ? balance.qualityQuantity : balance.quantity;
      if (available + EPSILON < quantity) fail(409, 'INSUFFICIENT_STOCK', `物料 ${requested.itemId} 对应状态库存不足（可用 ${available}）`);
      const unitCostCents = balance.averageCostCents;
      const line = await tx.query(
        `INSERT INTO supplier_return_lines (return_id, item_id, quantity, unit_cost_cents, batch_no, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        [header.insertId, requested.itemId, quantity, unitCostCents, requested.batchNo ?? null, now],
      );
      const result = await applyInventory(tx, {
        eventType: 'PURCHASE_RETURN', itemId: requested.itemId, warehouseId: input.warehouseId, quantityDelta: -quantity,
        unitCostCents, stockStatus, sourceType: 'SUPPLIER_RETURN_LINE', sourceId: line.insertId,
        journalEventType: 'PURCHASE_RETURN', summary: `退供应商 ${returnNo}`,
      });
      if (!voucherId && result.journal?.id) voucherId = result.journal.id;
      const cost = Math.round(quantity * unitCostCents);
      totalCostCents += cost;
      lines.push({ lineId: Number(line.insertId), itemId: Number(requested.itemId), quantity, unitCostCents, costCents: cost, batchNo: requested.batchNo ?? null });
    }
    await tx.query('UPDATE supplier_returns SET total_cost_cents=?, voucher_id=?, updated_at=? WHERE id=?', [totalCostCents, voucherId, now, header.insertId]);
    let purchaseInvoiceId = null;
    if (input.purchaseInvoiceId) {
      const invoices = await rows(tx, `SELECT * FROM purchase_invoices WHERE id=?${lockClause()}`, [input.purchaseInvoiceId]);
      if (!invoices.length) fail(404, 'PURCHASE_INVOICE_NOT_FOUND', '采购发票不存在');
      if (Number(invoices[0].supplier_id) !== Number(input.supplierId)) fail(400, 'INVOICE_SUPPLIER_MISMATCH', '采购发票供应商与退货供应商不一致');
      purchaseInvoiceId = Number(input.purchaseInvoiceId);
      await tx.query('UPDATE supplier_returns SET purchase_invoice_id=? WHERE id=?', [purchaseInvoiceId, header.insertId]);
    }
    // Replacement (换货): raise a new purchase order for the returned quantities so the supplier can resupply.
    let replacementOrderId = null;
    let replacementOrderNo = null;
    if (input.replacement) {
      const quantityByItem = new Map();
      for (const line of lines) quantityByItem.set(line.itemId, roundQuantity((quantityByItem.get(line.itemId) ?? 0) + line.quantity));
      replacementOrderId = await createPurchaseOrderInTx(tx, {
        supplierId: input.supplierId, warehouseId: input.warehouseId, orderDate: returnDate,
        lines: [...quantityByItem.entries()].map(([itemId, quantity]) => {
          const unitCostCents = lines.find((line) => line.itemId === itemId).unitCostCents;
          return { itemId, quantity, unitPrice: unitCostCents / 100 };
        }),
      });
      const replacementOrder = (await rows(tx, 'SELECT order_no FROM purchase_orders WHERE id=?', [replacementOrderId]))[0];
      replacementOrderNo = replacementOrder?.order_no ?? null;
      await tx.query("UPDATE supplier_returns SET replacement_order_id=?, replacement_status='PENDING' WHERE id=?", [replacementOrderId, header.insertId]);
    }
    return { id: Number(header.insertId), returnNo, supplierId: Number(input.supplierId), warehouseId: Number(input.warehouseId), inspectionLotId: input.inspectionLotId ?? null, returnDate, status: 'POSTED', totalCostCents, voucherId, purchaseInvoiceId, replacementOrderId, replacementOrderNo, lines };
  });
}

/**
 * Red-letter reversal (进项转出) of a supplier return against its purchase invoice: reverses the payable and
 * input VAT and reduces the invoice's open subledger item so the supplier balance stays consistent.
 */
export async function reverseSupplierReturnInvoice(returnId, input = {}) {
  return db.transaction(async (tx) => {
    const returns = await rows(tx, `SELECT * FROM supplier_returns WHERE id=?${lockClause()}`, [returnId]);
    if (!returns.length) fail(404, 'SUPPLIER_RETURN_NOT_FOUND', '退供应商单不存在');
    const record = returns[0];
    if (record.status !== 'POSTED') fail(409, 'SUPPLIER_RETURN_NOT_POSTED', '只有已过账的退供应商单可以红冲');
    const returnLines = await rows(tx, 'SELECT * FROM supplier_return_lines WHERE return_id=? ORDER BY id', [returnId]);
    if (!returnLines.length) fail(409, 'RETURN_AMOUNT_ZERO', '退供应商单没有明细');
    const remainingOf = (line) => roundQuantity(Number(line.quantity) - Number(line.reversed_quantity ?? 0));
    const existing = await rows(tx, 'SELECT id, reversal_no FROM purchase_invoice_reversals WHERE return_id=? ORDER BY id', [returnId]);
    const remainingTotal = roundQuantity(returnLines.reduce((sum, line) => sum + remainingOf(line), 0));
    if (!(remainingTotal > EPSILON)) fail(409, 'SUPPLIER_RETURN_ALREADY_REVERSED', `退供应商单已全额红冲（红字发票 ${existing[0]?.reversal_no ?? ''}）`);
    const invoiceId = input.purchaseInvoiceId ?? record.purchase_invoice_id;
    if (!invoiceId) fail(400, 'PURCHASE_INVOICE_REQUIRED', '红冲必须指定采购发票');
    const invoices = await rows(tx, `SELECT * FROM purchase_invoices WHERE id=?${lockClause()}`, [invoiceId]);
    if (!invoices.length) fail(404, 'PURCHASE_INVOICE_NOT_FOUND', '采购发票不存在');
    const invoice = invoices[0];
    if (Number(invoice.supplier_id) !== Number(record.supplier_id)) fail(400, 'INVOICE_SUPPLIER_MISMATCH', '采购发票供应商与退货供应商不一致');
    if (invoice.status !== 'POSTED') fail(409, 'PURCHASE_INVOICE_NOT_POSTED', '采购发票未过账，不能红冲');
    const prior = await rows(tx, 'SELECT COALESCE(SUM(amount_cents),0) AS amount FROM purchase_invoice_reversals WHERE invoice_id=?', [invoice.id]);
    const headerTaxRate = Number(invoice.tax_rate ?? 0);
    // Multi-rate invoices carry the rate on each invoice line while the header tax_rate is 0; resolve the
    // original line rate per item so red-letter reversals reproduce the exact input VAT to transfer out.
    const invoiceLineRates = new Map();
    for (const invoiceLine of await rows(tx, `SELECT pol.item_id, pil.tax_rate FROM purchase_invoice_lines pil
      JOIN purchase_order_lines pol ON pol.id=pil.purchase_order_line_id WHERE pil.invoice_id=? ORDER BY pil.id`, [invoice.id])) {
      const rate = Number(invoiceLine.tax_rate ?? 0);
      const itemKey = Number(invoiceLine.item_id);
      if (rate > 0 && !invoiceLineRates.has(itemKey)) invoiceLineRates.set(itemKey, rate);
    }
    const requestedLines = Array.isArray(input.lines) && input.lines.length ? input.lines : null;
    const lineById = new Map(returnLines.map((line) => [Number(line.id), line]));
    const plan = [];
    if (requestedLines) {
      for (const requested of requestedLines) {
        const requestedLineId = requested.supplierReturnLineId ?? requested.lineId;
        let target = null;
        if (requestedLineId !== undefined && requestedLineId !== null) {
          target = lineById.get(Number(requestedLineId));
          if (!target) fail(400, 'RETURN_LINE_NOT_FOUND', '退供应商明细行不存在或不属于该退货单');
        } else if (requested.itemId !== undefined && requested.itemId !== null) {
          target = returnLines.find((line) => Number(line.item_id) === Number(requested.itemId)
            && roundQuantity(remainingOf(line) - plan.filter((entry) => Number(entry.line.id) === Number(line.id)).reduce((sum, entry) => sum + entry.quantity, 0)) > EPSILON);
          if (!target) fail(400, 'RETURN_LINE_NOT_FOUND', '退供应商明细行不存在或不属于该退货单');
        } else {
          fail(400, 'RETURN_LINE_REQUIRED', '部分红冲必须指定退供应商明细行');
        }
        const alreadyPlanned = plan.filter((entry) => Number(entry.line.id) === Number(target.id)).reduce((sum, entry) => sum + entry.quantity, 0);
        const available = roundQuantity(remainingOf(target) - alreadyPlanned);
        const quantity = roundQuantity(requested.quantity);
        if (!(quantity > 0)) fail(400, 'INVALID_QUANTITY', '红冲数量必须大于零');
        if (quantity > available + EPSILON) fail(409, 'REVERSAL_OVER_RETURN_LINE', `红冲数量超过该退货行可红冲数量（剩余 ${available}）`);
        plan.push({ line: target, quantity });
      }
    } else {
      for (const line of returnLines) {
        const quantity = remainingOf(line);
        if (quantity > EPSILON) plan.push({ line, quantity });
      }
    }
    const computed = plan.map(({ line, quantity }) => {
      const lineSubtotal = Math.round(quantity * Number(line.unit_cost_cents));
      const lineTaxRate = invoiceLineRates.get(Number(line.item_id)) ?? headerTaxRate;
      const lineTax = Math.round(lineSubtotal * lineTaxRate / 100);
      return { line, quantity, subtotalCents: lineSubtotal, taxCents: lineTax, amountCents: lineSubtotal + lineTax };
    });
    const subtotalCents = computed.reduce((sum, entry) => sum + entry.subtotalCents, 0);
    if (!(subtotalCents > 0)) fail(409, 'RETURN_AMOUNT_ZERO', '退供应商金额为零，无需红冲');
    const computedTaxCents = computed.reduce((sum, entry) => sum + entry.taxCents, 0);
    // Manual tax tail-difference adjustment (V010): allow the operator to align the red-letter VAT with the
    // actual red invoice when rounding leaves a 1-2 cent difference. The adjustment must keep tax non-negative.
    const taxAdjustmentCents = Math.round(Number(input.taxAdjustmentCents ?? 0) || 0);
    if (taxAdjustmentCents !== 0 && Math.abs(taxAdjustmentCents) > 100000) fail(400, 'INVALID_TAX_ADJUSTMENT', '税额尾差调整金额超出允许范围');
    const taxCents = computedTaxCents + taxAdjustmentCents;
    if (taxCents < 0) fail(409, 'INVALID_TAX_ADJUSTMENT', '税额尾差调整后红冲税额不能为负数');
    const amountCents = subtotalCents + taxCents;
    if (Number(prior[0].amount) + amountCents > Number(invoice.amount_cents) + 0.0001) {
      fail(409, 'REVERSAL_OVER_INVOICE', '红冲金额超过采购发票金额');
    }
    const redInvoiceNo = input.redInvoiceNo === undefined || input.redInvoiceNo === null ? null : String(input.redInvoiceNo).trim();
    if (redInvoiceNo && redInvoiceNo.length > 64) fail(400, 'INVALID_RED_INVOICE_NO', '红字发票号长度不能超过 64 个字符');
    const reversalNo = documentNo('PR');
    const reversalDate = input.reversalDate ?? utcDate();
    assertIsoDate(reversalDate, 'INVALID_REVERSAL_DATE', '红冲日期');
    const journalLines = [
      { line_no: 1, account_code: '2203', account_name: '应付账款', side: 'DEBIT', amountCents },
      { line_no: 2, account_code: '1405', account_name: '库存商品', side: 'CREDIT', amountCents: subtotalCents },
    ];
    if (taxCents > 0) journalLines.push({ line_no: 3, account_code: '2223', account_name: '应交税费-进项税额转出', side: 'CREDIT', amountCents: taxCents });
    const voucher = await postJournal(tx, {
      eventType: 'PURCHASE_RETURN_TAX', sourceType: 'PURCHASE_INVOICE_REVERSAL', sourceId: numericSourceId(), amountCents,
      summary: `退供应商红冲 ${reversalNo} / 发票 ${invoice.invoice_no}${redInvoiceNo ? ` / 红字发票 ${redInvoiceNo}` : ''}${taxAdjustmentCents !== 0 ? ` / 税额尾差调整 ${taxAdjustmentCents}` : ''}`, date: reversalDate, journalLines,
    });
    const now = utcNow();
    const insertion = await tx.query(
      'INSERT INTO purchase_invoice_reversals (reversal_no, invoice_id, return_id, subtotal_cents, tax_cents, amount_cents, tax_adjustment_cents, voucher_id, reversal_date, red_invoice_no, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [reversalNo, invoice.id, record.id, subtotalCents, taxCents, amountCents, taxAdjustmentCents, voucher.id, reversalDate, redInvoiceNo, now],
    );
    for (const entry of computed) {
      await tx.query(
        'INSERT INTO purchase_invoice_reversal_lines (reversal_id, supplier_return_line_id, quantity, subtotal_cents, tax_cents, amount_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [insertion.insertId, entry.line.id, entry.quantity, entry.subtotalCents, entry.taxCents, entry.amountCents, now],
      );
      await tx.query('UPDATE supplier_return_lines SET reversed_quantity=reversed_quantity+? WHERE id=?', [entry.quantity, entry.line.id]);
    }
    const subledgers = await rows(tx, `SELECT * FROM subledger_items WHERE party_type='SUPPLIER' AND document_type_code='KR' AND document_id=?${lockClause()}`, [invoice.id]);
    let subledgerOpenCents = null;
    if (subledgers.length) {
      const item = subledgers[0];
      const nextOpen = Math.max(0, Number(item.open_amount_cents) - amountCents);
      await tx.query('UPDATE subledger_items SET open_amount_cents=?, status=?, updated_at=? WHERE id=?', [nextOpen, nextOpen === 0 ? 'CLEARED' : 'PARTIAL', now, item.id]);
      subledgerOpenCents = nextOpen;
    }
    await tx.query('UPDATE supplier_returns SET purchase_invoice_id=? WHERE id=?', [invoice.id, record.id]);
    const reversedQuantity = computed.reduce((sum, entry) => sum + entry.quantity, 0);
    return {
      reversalId: Number(insertion.insertId), reversalNo, invoiceId: Number(invoice.id), invoiceNo: invoice.invoice_no,
      returnId: Number(record.id), returnNo: record.return_no, subtotalCents, taxCents, computedTaxCents, taxAdjustmentCents, amountCents,
      voucherNo: voucher.voucher_no, subledgerOpenCents, reversalDate, redInvoiceNo,
      lines: computed.map((entry) => ({ returnLineId: Number(entry.line.id), itemId: Number(entry.line.item_id), quantity: entry.quantity, subtotalCents: entry.subtotalCents, taxCents: entry.taxCents, amountCents: entry.amountCents })),
      fullyReversed: roundQuantity(remainingTotal - reversedQuantity) <= EPSILON,
      remainingQuantity: roundQuantity(remainingTotal - reversedQuantity),
    };
  });
}

/**
 * Void a posted red-letter invoice reversal (红字发票作废): posts the opposite voucher, restores the return
 * lines' reversed quantity and re-opens the supplier subledger item.
 */
export async function voidPurchaseInvoiceReversal(reversalId, input = {}) {
  return db.transaction(async (tx) => {
    const reversals = await rows(tx, `SELECT * FROM purchase_invoice_reversals WHERE id=?${lockClause()}`, [reversalId]);
    if (!reversals.length) fail(404, 'REVERSAL_NOT_FOUND', '红字发票记录不存在');
    const reversal = reversals[0];
    if (reversal.status === 'VOIDED') fail(409, 'REVERSAL_ALREADY_VOIDED', '红字发票已作废，不能重复作废');
    if (reversal.status !== 'POSTED') fail(409, 'REVERSAL_NOT_POSTED', '只有已过账的红字发票可以作废');
    const voidDate = input.voidDate ?? utcDate();
    assertIsoDate(voidDate, 'INVALID_VOID_DATE', '作废日期');
    const reason = input.reason === undefined || input.reason === null ? null : String(input.reason).trim();
    const subtotalCents = Number(reversal.subtotal_cents ?? 0);
    const taxCents = Number(reversal.tax_cents ?? 0);
    const amountCents = Number(reversal.amount_cents ?? 0);
    const journalLines = [
      { line_no: 1, account_code: '1405', account_name: '库存商品', side: 'DEBIT', amountCents: subtotalCents },
    ];
    let lineNo = 2;
    if (taxCents > 0) journalLines.push({ line_no: lineNo++, account_code: '2223', account_name: '应交税费-进项税额转出', side: 'DEBIT', amountCents: taxCents });
    journalLines.push({ line_no: lineNo++, account_code: '2203', account_name: '应付账款', side: 'CREDIT', amountCents });
    const voucher = await postJournal(tx, {
      eventType: 'PURCHASE_RETURN_TAX_VOID', sourceType: 'PURCHASE_INVOICE_REVERSAL_VOID', sourceId: numericSourceId(), amountCents,
      summary: `红字发票作废 ${reversal.reversal_no}${reason ? `：${reason}` : ''}`, date: voidDate, journalLines,
    });
    const now = utcNow();
    await tx.query("UPDATE purchase_invoice_reversals SET status='VOIDED', voided_at=?, void_voucher_id=?, void_reason=?, updated_at=? WHERE id=?",
      [now, voucher.id, reason, now, reversalId]);
    const lines = await rows(tx, 'SELECT * FROM purchase_invoice_reversal_lines WHERE reversal_id=?', [reversalId]);
    let restoredQuantity = 0;
    for (const line of lines) {
      const quantity = Number(line.quantity ?? 0);
      await tx.query('UPDATE supplier_return_lines SET reversed_quantity=CASE WHEN reversed_quantity > ? THEN reversed_quantity - ? ELSE 0 END WHERE id=?', [quantity, quantity, line.supplier_return_line_id]);
      restoredQuantity = roundQuantity(restoredQuantity + quantity);
    }
    const subledgers = await rows(tx, `SELECT * FROM subledger_items WHERE party_type='SUPPLIER' AND document_type_code='KR' AND document_id=?${lockClause()}`, [reversal.invoice_id]);
    let subledgerOpenCents = null;
    if (subledgers.length) {
      const item = subledgers[0];
      const nextOpen = Number(item.open_amount_cents) + amountCents;
      await tx.query('UPDATE subledger_items SET open_amount_cents=?, status=?, updated_at=? WHERE id=?', [nextOpen, 'OPEN', now, item.id]);
      subledgerOpenCents = nextOpen;
    }
    return {
      reversalId: Number(reversalId), reversalNo: reversal.reversal_no, status: 'VOIDED', voidDate, reason,
      voidVoucherId: voucher.id, voidVoucherNo: voucher.voucher_no, restoredQuantity, subledgerOpenCents,
    };
  });
}

// ---- Supplier claims (索赔单) and admission linkage (V010) -----------------------------------------------------

export async function createSupplierClaim(input, actor = null) {
  return db.transaction(async (tx) => {
    const suppliers = await rows(tx, 'SELECT id, code FROM suppliers WHERE id=? AND active_flag=1', [input.supplierId]);
    if (!suppliers.length) fail(400, 'SUPPLIER_NOT_FOUND', '供应商不存在或已停用');
    const amountCents = input.amountCents !== undefined && input.amountCents !== null
      ? Math.round(Number(input.amountCents))
      : Math.round(Number(input.amount ?? 0) * 100);
    if (!(amountCents > 0)) fail(400, 'INVALID_CLAIM_AMOUNT', '索赔金额必须大于零');
    const reason = String(input.reason ?? '').trim();
    if (reason.length < 2) fail(400, 'CLAIM_REASON_REQUIRED', '索赔原因不能为空');
    const claimType = String(input.claimType ?? 'QUALITY').trim().toUpperCase();
    if (!['QUALITY', 'DELAY', 'PRICE', 'OTHER'].includes(claimType)) fail(400, 'INVALID_CLAIM_TYPE', '索赔类型只能是 QUALITY、DELAY、PRICE 或 OTHER');
    if (input.returnId) {
      const returns = await rows(tx, 'SELECT id, supplier_id FROM supplier_returns WHERE id=?', [input.returnId]);
      if (!returns.length) fail(404, 'SUPPLIER_RETURN_NOT_FOUND', '退供应商单不存在');
      if (Number(returns[0].supplier_id) !== Number(input.supplierId)) fail(400, 'CLAIM_RETURN_SUPPLIER_MISMATCH', '索赔供应商与退货单供应商不一致');
    }
    if (input.inspectionLotId) {
      const lots = await rows(tx, 'SELECT id FROM inspection_lots WHERE id=?', [input.inspectionLotId]);
      if (!lots.length) fail(404, 'INSPECTION_LOT_NOT_FOUND', '检验批不存在');
    }
    const now = utcNow();
    const claimNo = documentNo('SCL');
    const result = await tx.query(
      `INSERT INTO supplier_claims (claim_no, supplier_id, return_id, inspection_lot_id, claim_type, amount_cents, reason, status, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?, ?)`,
      [claimNo, input.supplierId, input.returnId ?? null, input.inspectionLotId ?? null, claimType, amountCents, reason, actor?.username ?? input.createdBy ?? 'system', now, now],
    );
    return {
      id: Number(result.insertId), claimNo, supplierId: Number(input.supplierId), supplierCode: suppliers[0].code,
      returnId: input.returnId ? Number(input.returnId) : null, inspectionLotId: input.inspectionLotId ? Number(input.inspectionLotId) : null,
      claimType, amountCents, reason, status: 'OPEN',
    };
  });
}

export async function listSupplierClaims({ supplierId, status } = {}) {
  const conditions = [];
  const parameters = [];
  if (supplierId) { conditions.push('c.supplier_id=?'); parameters.push(Number(supplierId)); }
  if (status) { conditions.push('c.status=?'); parameters.push(String(status).toUpperCase()); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return (await db.query(`SELECT c.*, s.code AS supplier_code, s.name AS supplier_name, v.voucher_no
    FROM supplier_claims c JOIN suppliers s ON s.id=c.supplier_id LEFT JOIN vouchers v ON v.id=c.voucher_id
    ${where} ORDER BY c.id DESC LIMIT 300`, parameters)).rows;
}

export async function decideSupplierClaim(claimId, input = {}, actor = null) {
  return db.transaction(async (tx) => {
    const claims = await rows(tx, `SELECT * FROM supplier_claims WHERE id=?${lockClause()}`, [claimId]);
    if (!claims.length) fail(404, 'SUPPLIER_CLAIM_NOT_FOUND', '索赔单不存在');
    const claim = claims[0];
    if (claim.status !== 'OPEN') fail(409, 'CLAIM_NOT_OPEN', '索赔单已处理，不能重复审批');
    const decision = String(input.decision ?? 'APPROVE').toUpperCase();
    if (!['APPROVE', 'REJECT'].includes(decision)) fail(400, 'INVALID_CLAIM_DECISION', '索赔审批决定只能是 APPROVE 或 REJECT');
    const now = utcNow();
    const decidedBy = input.approvedBy ?? actor?.username ?? 'system';
    if (decision === 'REJECT') {
      await tx.query("UPDATE supplier_claims SET status='REJECTED', approved_by=?, approved_at=?, updated_at=? WHERE id=?", [decidedBy, now, now, claimId]);
      return { id: Number(claimId), claimNo: claim.claim_no, status: 'REJECTED', approvedBy: decidedBy, approvedAt: now, voucherId: null, voucherNo: null };
    }
    const amountCents = Number(claim.amount_cents ?? 0);
    let voucherId = null;
    let voucherNo = null;
    if (amountCents > 0) {
      const voucher = await postJournal(tx, {
        eventType: 'SUPPLIER_CLAIM', sourceType: 'SUPPLIER_CLAIM', sourceId: claim.id, amountCents,
        summary: `供应商索赔 ${claim.claim_no}`, date: input.approvedDate ?? utcDate(),
        journalLines: [
          { line_no: 1, account_code: '2203', account_name: '应付账款', side: 'DEBIT', amountCents },
          { line_no: 2, account_code: '6601', account_name: '销售费用', side: 'CREDIT', amountCents },
        ],
      });
      voucherId = voucher.id;
      voucherNo = voucher.voucher_no;
    }
    await tx.query("UPDATE supplier_claims SET status='APPROVED', approved_by=?, approved_at=?, voucher_id=?, updated_at=? WHERE id=?",
      [decidedBy, now, voucherId, now, claimId]);
    return {
      id: Number(claimId), claimNo: claim.claim_no, status: 'APPROVED', approvedBy: decidedBy, approvedAt: now,
      voucherId, voucherNo, amountCents,
    };
  });
}

export async function listPurchaseInvoiceReversals() {
  return (await db.query(`SELECT r.*, i.invoice_no, s.return_no, v.voucher_no
    FROM purchase_invoice_reversals r JOIN purchase_invoices i ON i.id=r.invoice_id JOIN supplier_returns s ON s.id=r.return_id
    LEFT JOIN vouchers v ON v.id=r.voucher_id ORDER BY r.id DESC LIMIT 200`)).rows;
}

export async function listSupplierReturns() {
  const returns = (await db.query(`SELECT r.*, s.code AS supplier_code, s.name AS supplier_name, w.code AS warehouse_code, l.lot_no
    FROM supplier_returns r JOIN suppliers s ON s.id=r.supplier_id JOIN warehouses w ON w.id=r.warehouse_id
    LEFT JOIN inspection_lots l ON l.id=r.inspection_lot_id ORDER BY r.id DESC LIMIT 200`)).rows;
  const lines = (await db.query(`SELECT sl.*, i.code AS item_code, i.name AS item_name FROM supplier_return_lines sl JOIN items i ON i.id=sl.item_id ORDER BY sl.id`)).rows;
  return returns.map((item) => ({ ...item, lines: lines.filter((line) => Number(line.return_id) === Number(item.id)) }));
}

/**
 * Supplier performance scorecard (V009): aggregates receipts, returns, invoice price holds, inspection rejections
 * and invoice reversals within a date range and derives a 0-100 score plus a letter grade per supplier.
 */
export async function getSupplierPerformance({ from = null, to = null, autoSuspend = false } = {}) {
  const toDate = to ?? utcDate();
  const fromDate = from ?? `${toDate.slice(0, 4)}-01-01`;
  assertIsoDate(fromDate, 'INVALID_PERFORMANCE_RANGE', '绩效统计起始日期');
  assertIsoDate(toDate, 'INVALID_PERFORMANCE_RANGE', '绩效统计结束日期');
  const suppliers = (await db.query('SELECT id, code, name, active_flag FROM suppliers ORDER BY code')).rows;
  const receipts = (await db.query(`SELECT po.supplier_id, COUNT(DISTINCT pr.id) AS receipt_count, COALESCE(SUM(prl.received_quantity * prl.unit_cost_cents), 0) AS receipt_value_cents
    FROM purchase_receipts pr JOIN purchase_receipt_lines prl ON prl.receipt_id=pr.id JOIN purchase_orders po ON po.id=pr.purchase_order_id
    WHERE pr.receipt_date>=? AND pr.receipt_date<=? GROUP BY po.supplier_id`, [fromDate, toDate])).rows;
  const returns = (await db.query(`SELECT supplier_id, COUNT(*) AS return_count, COALESCE(SUM(total_cost_cents), 0) AS return_value_cents
    FROM supplier_returns WHERE return_date>=? AND return_date<=? GROUP BY supplier_id`, [fromDate, toDate])).rows;
  const holds = (await db.query(`SELECT supplier_id, COUNT(*) AS hold_count FROM purchase_invoice_holds
    WHERE invoice_date>=? AND invoice_date<=? GROUP BY supplier_id`, [fromDate, toDate])).rows;
  const rejections = (await db.query(`SELECT supplier_id, COUNT(*) AS rejection_count FROM quality_nonconformances
    WHERE supplier_id IS NOT NULL AND disposition='RETURN_SUPPLIER' AND substr(created_at, 1, 10)>=? AND substr(created_at, 1, 10)<=? GROUP BY supplier_id`, [fromDate, toDate])).rows;
  const invoices = (await db.query(`SELECT supplier_id, COUNT(*) AS invoice_count, COALESCE(SUM(amount_cents), 0) AS invoice_amount_cents,
    COALESCE(SUM(CASE WHEN price_variance_cents<>0 THEN 1 ELSE 0 END), 0) AS variance_invoice_count
    FROM purchase_invoices WHERE status='POSTED' AND invoice_date>=? AND invoice_date<=? GROUP BY supplier_id`, [fromDate, toDate])).rows;
  const reversals = (await db.query(`SELECT s.supplier_id, COUNT(*) AS reversal_count, COALESCE(SUM(r.amount_cents), 0) AS reversal_amount_cents
    FROM purchase_invoice_reversals r JOIN supplier_returns s ON s.id=r.return_id WHERE r.created_at>=? AND r.created_at<=? GROUP BY s.supplier_id`, [fromDate, `${toDate} 23:59:59`])).rows;
  const claims = (await db.query(`SELECT supplier_id, COUNT(*) AS claim_count,
    COALESCE(SUM(CASE WHEN status='OPEN' THEN 1 ELSE 0 END), 0) AS open_claim_count,
    COALESCE(SUM(CASE WHEN status='APPROVED' THEN 1 ELSE 0 END), 0) AS approved_claim_count,
    COALESCE(SUM(CASE WHEN status='APPROVED' THEN amount_cents ELSE 0 END), 0) AS claim_amount_cents
    FROM supplier_claims WHERE substr(created_at, 1, 10)>=? AND substr(created_at, 1, 10)<=? GROUP BY supplier_id`, [fromDate, toDate])).rows;
  const bySupplier = (list) => new Map(list.map((row) => [Number(row.supplier_id), row]));
  const receiptMap = bySupplier(receipts);
  const returnMap = bySupplier(returns);
  const holdMap = bySupplier(holds);
  const rejectionMap = bySupplier(rejections);
  const invoiceMap = bySupplier(invoices);
  const reversalMap = bySupplier(reversals);
  const claimMap = bySupplier(claims);
  const result = suppliers.map((supplier) => {
    const receiptValueCents = Number(receiptMap.get(Number(supplier.id))?.receipt_value_cents ?? 0);
    const returnValueCents = Number(returnMap.get(Number(supplier.id))?.return_value_cents ?? 0);
    const returnCount = Number(returnMap.get(Number(supplier.id))?.return_count ?? 0);
    const holdCount = Number(holdMap.get(Number(supplier.id))?.hold_count ?? 0);
    const rejectionCount = Number(rejectionMap.get(Number(supplier.id))?.rejection_count ?? 0);
    const invoiceCount = Number(invoiceMap.get(Number(supplier.id))?.invoice_count ?? 0);
    const varianceCount = Number(invoiceMap.get(Number(supplier.id))?.variance_invoice_count ?? 0);
    const reversalCount = Number(reversalMap.get(Number(supplier.id))?.reversal_count ?? 0);
    const claimCount = Number(claimMap.get(Number(supplier.id))?.claim_count ?? 0);
    const openClaimCount = Number(claimMap.get(Number(supplier.id))?.open_claim_count ?? 0);
    const approvedClaimCount = Number(claimMap.get(Number(supplier.id))?.approved_claim_count ?? 0);
    const claimAmountCents = Number(claimMap.get(Number(supplier.id))?.claim_amount_cents ?? 0);
    const returnRate = receiptValueCents > 0 ? returnValueCents / receiptValueCents : 0;
    const qualityPenalty = Math.min(40, returnRate * 100 * 4);
    const rejectionPenalty = Math.min(20, rejectionCount * 5);
    const holdPenalty = Math.min(15, holdCount * 3);
    const variancePenalty = Math.min(10, varianceCount * 2);
    const claimPenalty = Math.min(10, approvedClaimCount * 3 + openClaimCount * 2);
    const score = Math.max(0, Math.round((100 - qualityPenalty - rejectionPenalty - holdPenalty - variancePenalty - claimPenalty) * 10) / 10);
    const grade = score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : 'D';
    // Admission linkage (V010): grade D or unresolved open claims suspend the supplier; approved claims put it on review.
    const admissionStatus = grade === 'D' || openClaimCount > 0 ? 'SUSPENDED' : approvedClaimCount > 0 ? 'REVIEW' : 'QUALIFIED';
    const recommendation = admissionStatus === 'QUALIFIED' ? (grade === 'A' ? 'PREFERRED' : grade === 'B' ? 'APPROVED' : 'CONDITIONAL') : admissionStatus === 'REVIEW' ? 'CONDITIONAL' : 'SUSPENDED';
    return {
      supplierId: Number(supplier.id), supplierCode: supplier.code, supplierName: supplier.name, activeFlag: Number(supplier.active_flag),
      receiptCount: Number(receiptMap.get(Number(supplier.id))?.receipt_count ?? 0), receiptValueCents,
      returnCount, returnValueCents, returnRatePercent: Math.round(returnRate * 10000) / 100,
      holdCount, rejectionCount, invoiceCount,
      invoiceAmountCents: Number(invoiceMap.get(Number(supplier.id))?.invoice_amount_cents ?? 0),
      varianceInvoiceCount: varianceCount, reversalCount,
      claimCount, openClaimCount, approvedClaimCount, claimAmountCents,
      admissionStatus, recommendation,
      score, grade,
    };
  }).sort((left, right) => right.score - left.score || left.supplierCode.localeCompare(right.supplierCode));
  let suspendedSuppliers = [];
  if (autoSuspend) {
    const targets = result.filter((entry) => entry.admissionStatus === 'SUSPENDED' && entry.activeFlag === 1);
    if (targets.length) {
      const now = utcNow();
      await db.transaction(async (tx) => {
        for (const target of targets) await tx.query('UPDATE suppliers SET active_flag=0, updated_at=? WHERE id=? AND active_flag=1', [now, target.supplierId]);
      });
      suspendedSuppliers = targets.map((entry) => ({ supplierId: entry.supplierId, supplierCode: entry.supplierCode, supplierName: entry.supplierName }));
      for (const target of targets) target.activeFlag = 0;
    }
  }
  return {
    from: fromDate, to: toDate, supplierCount: result.length, suppliers: result,
    suspendedSuppliers, autoSuspendApplied: Boolean(autoSuspend && suspendedSuppliers.length > 0), suspendedCount: suspendedSuppliers.length,
  };
}
