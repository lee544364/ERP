import { db, lockClause } from './db.js';
import { fail } from './errors.js';
import { assertIsoDate, assertNumberInRange } from './bounds.js';
import { documentNo, numericSourceId, postJournal, utcDate, utcNow } from './accounting.js';
import { applyInventory } from './inventory.js';
import { createInspectionLot } from './quality.js';

const rows = async (tx, sql, parameters = []) => (await tx.query(sql, parameters)).rows;
const roundQuantity = (value) => Math.round(Number(value) * 1000) / 1000;
const EPSILON = 0.0001;

function addDays(date, days) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

// ---- Credit management ----------------------------------------------------------------------------------

export async function getCustomerCredit(tx, customerId) {
  const customers = await rows(tx, 'SELECT id, code, name, credit_limit_cents, payment_days FROM customers WHERE id=?', [customerId]);
  if (!customers.length) fail(400, 'CUSTOMER_NOT_FOUND', '客户不存在或已停用');
  const customer = customers[0];
  const ar = await rows(tx, "SELECT COALESCE(SUM(open_amount_cents),0) AS cents FROM subledger_items WHERE party_type='CUSTOMER' AND party_id=? AND status IN ('OPEN','PARTIAL')", [customerId]);
  // Unshipped order value (open demand) plus shipped-but-not-yet-invoiced value keeps exposure continuous until invoicing.
  const exposure = await rows(tx, `SELECT COALESCE(SUM((l.ordered_quantity - l.shipped_quantity) * l.unit_price_cents),0) AS cents
    FROM sales_order_lines l JOIN sales_orders o ON o.id=l.order_id WHERE o.customer_id=? AND o.status IN ('OPEN','PARTIAL')`, [customerId]);
  const shippedUninvoiced = await rows(tx, `SELECT COALESCE(SUM(CASE WHEN l.shipped_quantity > COALESCE(inv.invoiced_quantity, 0)
      THEN (l.shipped_quantity - COALESCE(inv.invoiced_quantity, 0)) * l.unit_price_cents ELSE 0 END), 0) AS cents
    FROM sales_order_lines l JOIN sales_orders o ON o.id=l.order_id
    LEFT JOIN (SELECT sales_order_line_id, SUM(invoiced_quantity) AS invoiced_quantity FROM sales_invoice_lines GROUP BY sales_order_line_id) inv ON inv.sales_order_line_id=l.id
    WHERE o.customer_id=? AND o.status <> 'CANCELLED'`, [customerId]);
  const openArCents = Math.round(Number(ar[0].cents ?? 0));
  const orderExposureCents = Math.round(Number(exposure[0].cents ?? 0));
  const shippedUninvoicedCents = Math.round(Number(shippedUninvoiced[0].cents ?? 0));
  const creditLimitCents = Number(customer.credit_limit_cents ?? 0);
  const totalExposureCents = openArCents + orderExposureCents + shippedUninvoicedCents;
  return {
    customerId: Number(customer.id), customerCode: customer.code, customerName: customer.name,
    creditLimitCents, paymentDays: Number(customer.payment_days ?? 30),
    openArCents, orderExposureCents, shippedUninvoicedCents, totalExposureCents,
    availableCents: creditLimitCents > 0 ? Math.max(0, creditLimitCents - totalExposureCents) : null,
    limited: creditLimitCents > 0,
  };
}

export async function getCreditOverview(customerId) {
  return getCustomerCredit(db, customerId);
}

export async function releaseCreditHold(orderId, input = {}) {
  return db.transaction(async (tx) => {
    const orders = await rows(tx, 'SELECT * FROM sales_orders WHERE id=?', [orderId]);
    if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '销售订单不存在');
    const order = orders[0];
    if (order.credit_status === 'OK' || order.credit_status === 'RELEASED') return { orderId: Number(order.id), orderNo: order.order_no, creditStatus: order.credit_status, existing: true };
    if (order.credit_status !== 'HOLD') fail(409, 'CREDIT_NOT_ON_HOLD', '订单不在信用冻结状态');
    const reason = input.reason?.trim() || '信用主管人工放行';
    const now = utcNow();
    const note = input.approvedBy ? `${reason}（批准人：${input.approvedBy.trim()}）` : reason;
    await tx.query('UPDATE sales_orders SET credit_status=?, credit_reason=?, credit_released_at=?, updated_at=? WHERE id=?', ['RELEASED', note, now, now, order.id]);
    return { orderId: Number(order.id), orderNo: order.order_no, creditStatus: 'RELEASED', reason: note, releasedAt: now, existing: false };
  });
}

// ---- ATP (available to promise) -------------------------------------------------------------------------

export async function atpAtDate(tx, { itemId, warehouseId, date }) {
  const checkDate = String(date ?? utcDate()).slice(0, 10);
  // ATP must only promise unrestricted stock (`quantity`); inspection (`quality_quantity`)
  // and blocked (`blocked_quantity`) stock are never included in the on-hand figure.
  const balances = await rows(tx, 'SELECT COALESCE(SUM(quantity),0) AS quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=?', [itemId, warehouseId]);
  const purchase = await rows(tx, `SELECT COALESCE(SUM(l.ordered_quantity - l.received_quantity),0) AS quantity
    FROM purchase_order_lines l JOIN purchase_orders o ON o.id=l.order_id
    WHERE l.item_id=? AND o.warehouse_id=? AND o.status IN ('OPEN','PARTIAL') AND COALESCE(o.expected_date, o.order_date) <= ?`, [itemId, warehouseId, checkDate]);
  const production = await rows(tx, `SELECT COALESCE(SUM(planned_quantity - completed_quantity),0) AS quantity
    FROM production_orders WHERE output_item_id=? AND warehouse_id=? AND status IN ('OPEN','IN_PROGRESS') AND COALESCE(due_date, order_date) <= ?`, [itemId, warehouseId, checkDate]);
  const demandBeforeRows = await rows(tx, `SELECT COALESCE(SUM(l.ordered_quantity - l.shipped_quantity),0) AS quantity
    FROM sales_order_lines l JOIN sales_orders o ON o.id=l.order_id
    WHERE l.item_id=? AND o.warehouse_id=? AND o.status IN ('OPEN','PARTIAL') AND COALESCE(l.confirmed_date, l.requested_date, o.order_date) <= ?`, [itemId, warehouseId, checkDate]);
  const onHand = roundQuantity(balances[0].quantity ?? 0);
  const supplyBefore = roundQuantity(Number(purchase[0].quantity ?? 0) + Number(production[0].quantity ?? 0));
  const demandBefore = roundQuantity(demandBeforeRows[0].quantity ?? 0);
  // Per-order line reservations record what was actually promised by ATP. They are a subset of the open
  // sales-order demand above, so they are exposed for visibility/traceability without being deducted twice.
  const reservations = await rows(tx, `SELECT COALESCE(SUM(quantity),0) AS quantity, COUNT(*) AS count FROM atp_reservations
    WHERE item_id=? AND warehouse_id=? AND status='ACTIVE' AND demand_date <= ?`, [itemId, warehouseId, checkDate]);
  const reserved = roundQuantity(reservations[0].quantity ?? 0);
  return { itemId: Number(itemId), warehouseId: Number(warehouseId), date: checkDate, onHand, supplyBefore, demandBefore, reserved, reservationCount: Number(reservations[0].count ?? 0), atp: roundQuantity(onHand + supplyBefore - demandBefore) };
}

export async function getAtp({ itemId, warehouseId, date = null, horizonDays = 30 }) {
  return db.transaction(async (tx) => {
    const item = await rows(tx, 'SELECT id, code, name, unit FROM items WHERE id=?', [itemId]);
    if (!item.length) fail(404, 'ITEM_NOT_FOUND', '物料不存在');
    const warehouse = await rows(tx, 'SELECT id, code, name FROM warehouses WHERE id=?', [warehouseId]);
    if (!warehouse.length) fail(404, 'WAREHOUSE_NOT_FOUND', '仓库不存在');
    const start = String(date ?? utcDate()).slice(0, 10);
    const byDate = [];
    for (let offset = 0; offset < horizonDays; offset += 1) {
      const day = addDays(start, offset);
      const point = await atpAtDate(tx, { itemId, warehouseId, date: day });
      byDate.push({ date: day, onHand: point.onHand, supplyBefore: point.supplyBefore, demandBefore: point.demandBefore, reserved: point.reserved, atp: point.atp });
    }
    const current = byDate[0];
    return { item: item[0], warehouse: warehouse[0], date: start, onHand: current.onHand, supplyBefore: current.supplyBefore, demandBefore: current.demandBefore, reserved: current.reserved, atp: current.atp, byDate };
  });
}

export async function listAtpReservations({ salesOrderId, itemId, warehouseId, status } = {}) {
  const conditions = [];
  const parameters = [];
  if (salesOrderId) { conditions.push('r.sales_order_id=?'); parameters.push(salesOrderId); }
  if (itemId) { conditions.push('r.item_id=?'); parameters.push(itemId); }
  if (warehouseId) { conditions.push('r.warehouse_id=?'); parameters.push(warehouseId); }
  if (status) { conditions.push('r.status=?'); parameters.push(status); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return (await db.query(`SELECT r.*, o.order_no, l.ordered_quantity, l.shipped_quantity, i.code AS item_code, i.name AS item_name
    FROM atp_reservations r JOIN sales_orders o ON o.id=r.sales_order_id JOIN sales_order_lines l ON l.id=r.sales_order_line_id
    JOIN items i ON i.id=r.item_id ${where} ORDER BY r.id DESC LIMIT 500`, parameters)).rows;
}

// ---- Sales pricing conditions ---------------------------------------------------------------------------

export async function createSalesPriceCondition(input) {
  return db.transaction(async (tx) => {
    if (input.validFrom !== undefined) assertIsoDate(input.validFrom, 'INVALID_PRICE_DATE', '价格条件生效日期');
    if (input.validTo !== undefined) assertIsoDate(input.validTo, 'INVALID_PRICE_DATE', '价格条件失效日期');
    if (input.validFrom && input.validTo && input.validTo < input.validFrom) fail(400, 'INVALID_PRICE_PERIOD', '价格条件失效日期不能早于生效日期');
    const unitPrice = assertNumberInRange(input.unitPrice, { min: 0, max: 1_000_000, code: 'INVALID_UNIT_PRICE', label: '销售单价' });
    const minQuantity = input.minQuantity === undefined ? 0 : assertNumberInRange(input.minQuantity, { min: 0, max: 1_000_000, code: 'INVALID_MIN_QUANTITY', label: '最小数量' });
    const item = await rows(tx, 'SELECT id FROM items WHERE id=? AND active_flag=1', [input.itemId]);
    if (!item.length) fail(400, 'ITEM_NOT_FOUND', '物料不存在或已停用');
    if (input.customerId) {
      const customer = await rows(tx, 'SELECT id FROM customers WHERE id=? AND active_flag=1', [input.customerId]);
      if (!customer.length) fail(400, 'CUSTOMER_NOT_FOUND', '客户不存在或已停用');
    }
    const now = utcNow();
    const result = await tx.query(
      `INSERT INTO sales_price_conditions (customer_id, item_id, min_quantity, unit_price_cents, valid_from, valid_to, active_flag, remark, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      [input.customerId ?? null, input.itemId, minQuantity, Math.round(unitPrice * 100), input.validFrom ?? null, input.validTo ?? null, input.remark ?? null, now, now],
    );
    return { id: result.insertId, itemId: Number(input.itemId), customerId: input.customerId ?? null };
  });
}

export async function listSalesPriceConditions() {
  return (await db.query(`SELECT c.*, i.code AS item_code, i.name AS item_name, cu.code AS customer_code, cu.name AS customer_name
    FROM sales_price_conditions c JOIN items i ON i.id=c.item_id LEFT JOIN customers cu ON cu.id=c.customer_id
    ORDER BY c.item_id, c.customer_id, c.min_quantity DESC LIMIT 200`)).rows;
}

export async function resolveSalesPrice(tx, { itemId, customerId, quantity, date = utcDate() }) {
  const checkDate = String(date).slice(0, 10);
  const conditions = await rows(tx, `SELECT * FROM sales_price_conditions
    WHERE item_id=? AND active_flag=1 AND (customer_id IS NULL OR customer_id=?)
      AND (valid_from IS NULL OR valid_from <= ?) AND (valid_to IS NULL OR valid_to >= ?) AND min_quantity <= ?
    ORDER BY CASE WHEN customer_id IS NULL THEN 1 ELSE 0 END, min_quantity DESC, id DESC LIMIT 1`,
  [itemId, customerId, checkDate, checkDate, quantity]);
  if (!conditions.length) return null;
  const condition = conditions[0];
  return { unitPriceCents: Number(condition.unit_price_cents), conditionId: Number(condition.id), customerSpecific: condition.customer_id !== null && condition.customer_id !== undefined, minQuantity: Number(condition.min_quantity) };
}

// ---- Sales returns and credit memos ---------------------------------------------------------------------

export async function createSalesReturn(input = {}) {
  const { salesOrderId, lines, reason } = input;
  return db.transaction(async (tx) => {
    const orders = await rows(tx, 'SELECT * FROM sales_orders WHERE id=?', [salesOrderId]);
    if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '销售订单不存在');
    const order = orders[0];
    if (!Array.isArray(lines) || !lines.length) fail(400, 'INVALID_RETURN_LINES', '退货明细不能为空');
    if (new Set(lines.map((line) => Number(line.lineId))).size !== lines.length) fail(400, 'DUPLICATE_ORDER_LINE', '同一订单行不能在一次退货中重复填写');
    const orderLines = await rows(tx, 'SELECT * FROM sales_order_lines WHERE order_id=?', [salesOrderId]);
    const lineById = new Map(orderLines.map((line) => [Number(line.id), line]));
    const returnDate = input.returnDate ?? utcDate();
    assertIsoDate(returnDate, 'INVALID_RETURN_DATE', '退货日期');
    const now = utcNow();
    const returnNo = documentNo('RTN');
    const prepared = [];
    let totalValueCents = 0;
    let costValueCents = 0;
    for (const requested of lines) {
      const line = lineById.get(Number(requested.lineId));
      if (!line) fail(400, 'SALES_LINE_NOT_FOUND', `销售订单 ${order.order_no} 不包含行 ${requested.lineId}`);
      const quantity = roundQuantity(requested.quantity);
      if (!(quantity > 0)) fail(400, 'INVALID_QUANTITY', '退货数量必须大于零');
      const returnable = roundQuantity(Number(line.shipped_quantity) - Number(line.returned_quantity ?? 0));
      if (quantity > returnable + EPSILON) fail(409, 'RETURN_OVER_SHIPPED', `行 ${line.id} 可退数量为 ${returnable}，不能超退`, { returnableQuantity: returnable });
      const costRows = await rows(tx, `SELECT CASE WHEN SUM(delivered_quantity) > 0 THEN ROUND(SUM(delivered_quantity * unit_cost_cents) / SUM(delivered_quantity)) ELSE 0 END AS unit_cost_cents
        FROM sales_delivery_lines WHERE sales_order_line_id=?`, [line.id]);
      let unitCostCents = Number(costRows[0]?.unit_cost_cents ?? 0);
      if (!(unitCostCents > 0)) {
        const item = await rows(tx, 'SELECT standard_cost_cents, inspection_required FROM items WHERE id=?', [line.item_id]);
        unitCostCents = Number(item[0]?.standard_cost_cents ?? 0);
      }
      const item = await rows(tx, 'SELECT inspection_required FROM items WHERE id=?', [line.item_id]);
      const requiresInspection = Number(item[0]?.inspection_required ?? 0) === 1;
      totalValueCents += Math.round(quantity * Number(line.unit_price_cents));
      costValueCents += Math.round(quantity * unitCostCents);
      prepared.push({ line, quantity, unitCostCents, requiresInspection });
    }
    const created = await tx.query(
      'INSERT INTO sales_returns (return_no, sales_order_id, customer_id, warehouse_id, return_date, reason, status, total_value_cents, cost_value_cents, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [returnNo, salesOrderId, order.customer_id, order.warehouse_id, returnDate, reason, 'POSTED', totalValueCents, costValueCents, now, now],
    );
    const returnId = created.insertId;
    const inspectionLots = [];
    for (const entry of prepared) {
      const returnLine = await tx.query(
        'INSERT INTO sales_return_lines (return_id, sales_order_line_id, item_id, returned_quantity, unit_price_cents, unit_cost_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [returnId, entry.line.id, entry.line.item_id, entry.quantity, entry.line.unit_price_cents, entry.unitCostCents, now],
      );
      const returnLineId = returnLine.insertId;
      await tx.query('UPDATE sales_order_lines SET returned_quantity=returned_quantity+?, updated_at=? WHERE id=?', [entry.quantity, now, entry.line.id]);
      await applyInventory(tx, {
        eventType: 'SALES_RETURN', itemId: entry.line.item_id, warehouseId: order.warehouse_id, quantityDelta: entry.quantity,
        unitCostCents: entry.unitCostCents, stockStatus: entry.requiresInspection ? 'QUALITY' : 'UNRESTRICTED',
        sourceType: 'SALES_RETURN_LINE', sourceId: returnLineId, journalEventType: null,
      });
      const costAmount = Math.round(entry.quantity * entry.unitCostCents);
      if (costAmount > 0) {
        await postJournal(tx, {
          eventType: 'SALES_RETURN_COST', sourceType: 'SALES_RETURN_LINE', sourceId: returnLineId, amountCents: costAmount,
          summary: `销售退货成本冲回 ${returnNo} / ${order.order_no}`, date: returnDate, itemId: entry.line.item_id, warehouseId: order.warehouse_id,
          journalLines: [
            { line_no: 1, account_code: '1405', account_name: '库存商品', side: 'DEBIT', amountCents: costAmount },
            { line_no: 2, account_code: '5001', account_name: '主营业务成本', side: 'CREDIT', amountCents: costAmount },
          ],
        });
      }
      if (entry.requiresInspection) {
        try {
          const lot = await createInspectionLot(tx, { itemId: entry.line.item_id, warehouseId: order.warehouse_id, quantity: entry.quantity, sourceType: 'SALES_RETURN_LINE', sourceId: returnLineId, date: returnDate });
          inspectionLots.push({ lotId: lot.id, lotNo: lot.lotNo, itemId: Number(entry.line.item_id) });
        } catch (error) {
          fail(409, 'INSPECTION_PLAN_MISSING', `退货物料 ${entry.line.item_id} 已启用检验，但未配置有效的检验计划`);
        }
      }
    }
    return { returnId, returnNo, salesOrderId: Number(order.id), orderNo: order.order_no, totalValueCents, costValueCents, returnDate, inspectionLots };
  });
}

export async function createSalesCreditMemo(returnId, input = {}) {
  return db.transaction(async (tx) => {
    const returns = await rows(tx, 'SELECT * FROM sales_returns WHERE id=?', [returnId]);
    if (!returns.length) fail(404, 'RETURN_NOT_FOUND', '销售退货单不存在');
    const salesReturn = returns[0];
    if (!(Number(salesReturn.total_value_cents) > 0)) fail(409, 'NOTHING_TO_CREDIT', '退货单金额为零，不能开具贷项单');
    const existing = await rows(tx, 'SELECT id, memo_no FROM sales_credit_memos WHERE return_id=?', [returnId]);
    if (existing.length) fail(409, 'CREDIT_MEMO_EXISTS', `退货单 ${salesReturn.return_no} 已开具贷项单 ${existing[0].memo_no}`, { memoId: Number(existing[0].id), memoNo: existing[0].memo_no });
    const amountCents = Number(salesReturn.total_value_cents);
    const memoDate = input.memoDate ?? utcDate();
    assertIsoDate(memoDate, 'INVALID_MEMO_DATE', '贷项单日期');
    const sourceId = numericSourceId();
    const memoNo = documentNo('CM');
    const voucher = await postJournal(tx, {
      eventType: 'SALES_CREDIT_MEMO', sourceType: 'SALES_CREDIT_MEMO', sourceId, amountCents,
      summary: `销售贷项单 ${memoNo} / 退货 ${salesReturn.return_no}`, date: memoDate,
      journalLines: [
        { line_no: 1, account_code: '6001', account_name: '主营业务收入', side: 'DEBIT', amountCents },
        { line_no: 2, account_code: '1122', account_name: '应收账款', side: 'CREDIT', amountCents },
      ],
    });
    const now = utcNow();
    const created = await tx.query(
      `INSERT INTO sales_credit_memos (memo_no, return_id, customer_id, sales_order_id, memo_date, amount_cents, applied_amount_cents, unapplied_amount_cents, voucher_id, status, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
      [memoNo, returnId, salesReturn.customer_id, salesReturn.sales_order_id, memoDate, amountCents, amountCents, voucher.id, 'OPEN', input.reason ?? salesReturn.reason, now],
    );
    const memoId = created.insertId;
    let remaining = amountCents;
    let applied = 0;
    const allocations = [];
    const allocate = async (item, amount, allocationSource, salesInvoiceId) => {
      const open = Number(item.open_amount_cents);
      const nextOpen = open - amount;
      await tx.query('UPDATE subledger_items SET open_amount_cents=?, status=?, updated_at=? WHERE id=?', [nextOpen, nextOpen === 0 ? 'CLEARED' : 'PARTIAL', now, item.id]);
      await tx.query(
        'INSERT INTO credit_memo_allocations (credit_memo_id, subledger_item_id, sales_invoice_id, allocation_source, amount_cents, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [memoId, item.id, salesInvoiceId ?? null, allocationSource, amount, now],
      );
      remaining -= amount;
      applied += amount;
      allocations.push({ subledgerItemId: Number(item.id), salesInvoiceId: salesInvoiceId ?? null, amountCents: amount, source: allocationSource });
    };
    // 1) Original sales invoice(s) for the returned order lines are always settled first.
    const returnLines = await rows(tx, 'SELECT sales_order_line_id FROM sales_return_lines WHERE return_id=?', [returnId]);
    const returnedLineIds = returnLines.map((line) => Number(line.sales_order_line_id));
    if (returnedLineIds.length) {
      const originalItems = await rows(tx, `SELECT s.*, si.id AS sales_invoice_id
        FROM subledger_items s JOIN sales_invoices si ON si.id=s.document_id
        WHERE s.party_type='CUSTOMER' AND s.party_id=? AND s.document_type_code='DR'
          AND s.status IN ('OPEN','PARTIAL') AND s.open_amount_cents > 0
          AND si.sales_order_id=?
          AND EXISTS (SELECT 1 FROM sales_invoice_lines sil WHERE sil.invoice_id=si.id AND sil.sales_order_line_id IN (${returnedLineIds.map(() => '?').join(',')}))
        ORDER BY s.due_date, s.id${lockClause()}`, [salesReturn.customer_id, salesReturn.sales_order_id, ...returnedLineIds]);
      for (const item of originalItems) {
        if (remaining <= 0) break;
        const allocation = Math.min(remaining, Number(item.open_amount_cents));
        if (!(allocation > 0)) continue;
        await allocate(item, allocation, 'ORIGINAL_INVOICE', item.sales_invoice_id);
      }
    }
    // 2) Any leftover may only be applied to explicitly selected open AR items, otherwise it stays unapplied.
    const requestedAllocations = input.allocations ?? [];
    const requestedIds = new Set();
    for (const requested of requestedAllocations) {
      const itemId = Number(requested.subledgerItemId);
      if (requestedIds.has(itemId)) fail(400, 'DUPLICATE_ALLOCATION_ITEM', '同一应收项目不能在贷项单分配中重复填写');
      requestedIds.add(itemId);
    }
    for (const requested of requestedAllocations) {
      if (remaining <= 0) fail(400, 'CREDIT_MEMO_ALLOCATION_EXCEEDS', '贷项单可分配余额不足，不能继续分配');
      const itemId = Number(requested.subledgerItemId);
      const openRows = await rows(tx, `SELECT s.*, si.id AS sales_invoice_id FROM subledger_items s
        LEFT JOIN sales_invoices si ON s.document_type_code='DR' AND si.id=s.document_id
        WHERE s.id=? AND s.party_type='CUSTOMER' AND s.party_id=? AND s.status IN ('OPEN','PARTIAL') AND s.open_amount_cents > 0${lockClause()}`,
      [itemId, salesReturn.customer_id]);
      if (!openRows.length) fail(400, 'SUBLEDGER_ITEM_NOT_OPEN', `往来明细 ${itemId} 不存在、已清账或不属于该客户`);
      if (allocations.some((allocation) => allocation.subledgerItemId === itemId)) {
        fail(400, 'DUPLICATE_ALLOCATION_ITEM', '该应收项目已由原销售发票优先核销，不能重复分配');
      }
      const item = openRows[0];
      const open = Number(item.open_amount_cents);
      const requestedAmount = requested.amount === undefined ? Math.min(remaining, open) : Math.round(Number(requested.amount) * 100);
      if (!(requestedAmount > 0)) fail(400, 'INVALID_ALLOCATION_AMOUNT', '贷项单分配金额必须大于零');
      if (requestedAmount > remaining) fail(400, 'CREDIT_MEMO_ALLOCATION_EXCEEDS', `贷项单可分配余额为 ${(remaining / 100).toFixed(2)}，分配金额超出余额`);
      if (requestedAmount > open) fail(409, 'ALLOCATION_EXCEEDS_OPEN', `应收明细未清金额为 ${(open / 100).toFixed(2)}，分配金额不能超过未清金额`);
      await allocate(item, requestedAmount, 'USER_SELECTED', item.sales_invoice_id ?? null);
    }
    const memoStatus = remaining === 0 ? (applied > 0 ? 'APPLIED' : 'OPEN') : (applied > 0 ? 'PARTIAL' : 'OPEN');
    await tx.query('UPDATE sales_credit_memos SET applied_amount_cents=?, unapplied_amount_cents=?, status=? WHERE id=?', [applied, remaining, memoStatus, memoId]);
    return { memoId, memoNo, returnId: Number(returnId), returnNo: salesReturn.return_no, amountCents, appliedCents: applied, unappliedCents: remaining, status: memoStatus, voucherNo: voucher.voucher_no, allocations };
  });
}

export async function listSalesReturns() {
  const returns = (await db.query(`SELECT r.*, c.code AS customer_code, c.name AS customer_name, o.order_no,
    (SELECT COUNT(*) FROM sales_return_lines rl WHERE rl.return_id=r.id) AS line_count
    FROM sales_returns r JOIN customers c ON c.id=r.customer_id JOIN sales_orders o ON o.id=r.sales_order_id ORDER BY r.id DESC LIMIT 200`)).rows;
  const lines = (await db.query(`SELECT rl.*, i.code AS item_code, i.name AS item_name FROM sales_return_lines rl JOIN items i ON i.id=rl.item_id ORDER BY rl.id`)).rows;
  return returns.map((salesReturn) => ({ ...salesReturn, lines: lines.filter((line) => Number(line.return_id) === Number(salesReturn.id)) }));
}

export async function listCreditMemos() {
  const memos = (await db.query(`SELECT m.*, c.code AS customer_code, c.name AS customer_name, r.return_no, o.order_no, v.voucher_no
    FROM sales_credit_memos m JOIN customers c ON c.id=m.customer_id JOIN sales_returns r ON r.id=m.return_id
    JOIN sales_orders o ON o.id=m.sales_order_id JOIN vouchers v ON v.id=m.voucher_id ORDER BY m.id DESC LIMIT 200`)).rows;
  const allocations = (await db.query(`SELECT a.*, si.invoice_no, s.document_id
    FROM credit_memo_allocations a JOIN subledger_items s ON s.id=a.subledger_item_id
    LEFT JOIN sales_invoices si ON si.id=a.sales_invoice_id ORDER BY a.id`)).rows;
  return memos.map((memo) => ({ ...memo, allocations: allocations.filter((allocation) => Number(allocation.credit_memo_id) === Number(memo.id)) }));
}

export async function listSalesOrderLines(orderId) {
  const order = await rows(db, `SELECT o.*, c.code AS customer_code, c.name AS customer_name, w.name AS warehouse_name
    FROM sales_orders o JOIN customers c ON c.id=o.customer_id JOIN warehouses w ON w.id=o.warehouse_id WHERE o.id=?`, [orderId]);
  if (!order.length) fail(404, 'ORDER_NOT_FOUND', '销售订单不存在');
  const lines = await rows(db, `SELECT l.*, i.code AS item_code, i.name AS item_name, i.unit,
    ROUND(l.ordered_quantity - l.shipped_quantity, 3) AS open_quantity, ROUND(l.shipped_quantity - l.returned_quantity, 3) AS returnable_quantity
    FROM sales_order_lines l JOIN items i ON i.id=l.item_id WHERE l.order_id=? ORDER BY l.id`, [orderId]);
  return { ...order[0], lines };
}

export { addDays as addDaysText, roundQuantity };
