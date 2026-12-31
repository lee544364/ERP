import { db, lockClause } from './db.js';
import { fail } from './errors.js';
import { assertIsoDate } from './bounds.js';
import { documentNo, moneyCents, numericSourceId, postJournal, utcDate, utcNow } from './accounting.js';
import { applyInventory, getStockBalance } from './inventory.js';

const rows = async (tx, sql, parameters = []) => (await tx.query(sql, parameters)).rows;
const roundQuantity = (value) => Math.round(Number(value) * 1000) / 1000;
const EPSILON = 0.0001;

const addDays = (date, days) => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

// ---- Finite-capacity scheduling of shop-floor operations ------------------------------------------------------

/**
 * Finite-capacity forward scheduling (CRP) of open production order operations.
 * Operations are allocated sequentially per production order (ordered by due date) onto work-centre daily
 * capacity, skipping non-working days from the factory calendar. Results are written back to
 * production_operations.scheduled_start_date / scheduled_end_date / scheduled_minutes.
 */
export async function scheduleProductionOperations({ startDate = utcDate(), horizonDays = 30 } = {}) {
  const start = String(startDate).slice(0, 10);
  assertIsoDate(start, 'INVALID_START_DATE', '排程起始日期');
  const horizon = Math.max(1, Math.min(365, Number(horizonDays) || 30));
  return db.transaction(async (tx) => {
    const calendarRows = await rows(tx, 'SELECT calendar_date, is_workday, capacity_minutes FROM work_calendar WHERE calendar_date>=?', [start]);
    const calendarMap = new Map(calendarRows.map((row) => [String(row.calendar_date).slice(0, 10), row]));
    const isWorkday = (date) => {
      const entry = calendarMap.get(date);
      return entry ? Number(entry.is_workday) === 1 : true;
    };
    const nextWorkday = (date) => {
      let value = date;
      let guard = 0;
      while (!isWorkday(value) && guard < 3700) { value = addDays(value, 1); guard += 1; }
      return value;
    };
    const centers = new Map((await rows(tx, 'SELECT id, daily_capacity_minutes FROM work_centers')).map((center) => [Number(center.id), Number(center.daily_capacity_minutes ?? 480)]));
    const dayCapacity = (workCenterId, date) => {
      const entry = calendarMap.get(date);
      if (entry && Number(entry.capacity_minutes) > 0) return Number(entry.capacity_minutes);
      return centers.get(workCenterId) ?? 480;
    };
    const usage = new Map();
    const allocate = (workCenterId, minutes, fromDate) => {
      let date = nextWorkday(fromDate);
      let left = Math.round(minutes);
      let guard = 0;
      let firstDate = null;
      let lastDate = date;
      while (left > 0 && guard < 4000) {
        const key = `${workCenterId}:${date}`;
        const available = dayCapacity(workCenterId, date) - (usage.get(key) ?? 0);
        if (available > 0) {
          const take = Math.min(available, left);
          usage.set(key, (usage.get(key) ?? 0) + take);
          left -= take;
          if (firstDate === null) firstDate = date;
          lastDate = date;
        }
        if (left > 0) { date = nextWorkday(addDays(date, 1)); guard += 1; }
      }
      return { startDate: firstDate ?? nextWorkday(fromDate), endDate: lastDate, minutes: Math.round(minutes) };
    };
    const operations = await rows(tx, `SELECT o.id, o.production_order_id, o.sequence_no, o.operation_code, o.operation_name, o.work_center_id,
      o.planned_quantity, o.completed_quantity, po.order_no, po.due_date, po.order_date, pr.standard_minutes_per_unit
      FROM production_operations o JOIN production_orders po ON po.id=o.production_order_id JOIN product_routings pr ON pr.id=o.routing_id
      WHERE po.status IN ('OPEN','IN_PROGRESS') AND o.status<>'COMPLETED' ORDER BY o.production_order_id, o.sequence_no, o.id`);
    const orderMap = new Map();
    for (const operation of operations) {
      const key = Number(operation.production_order_id);
      const entry = orderMap.get(key) ?? { orderId: key, orderNo: operation.order_no, dueDate: operation.due_date ? String(operation.due_date).slice(0, 10) : null, orderDate: String(operation.order_date).slice(0, 10), operations: [] };
      entry.operations.push(operation);
      orderMap.set(key, entry);
    }
    const ordered = [...orderMap.values()].sort((left, right) => {
      const leftDue = left.dueDate ?? '9999-12-31';
      const rightDue = right.dueDate ?? '9999-12-31';
      return leftDue.localeCompare(rightDue) || left.orderDate.localeCompare(right.orderDate) || left.orderId - right.orderId;
    });
    const now = utcNow();
    const results = [];
    for (const order of ordered) {
      let cursor = start;
      let orderStart = null;
      let orderEnd = null;
      const scheduledOperations = [];
      for (const operation of order.operations) {
        const remaining = Math.max(0, Number(operation.planned_quantity) - Number(operation.completed_quantity));
        const minutes = Math.round(remaining * Number(operation.standard_minutes_per_unit ?? 0));
        if (!(minutes > 0)) {
          scheduledOperations.push({ operationId: Number(operation.id), operationCode: operation.operation_code, workCenterId: Number(operation.work_center_id), minutes: 0, scheduledStartDate: null, scheduledEndDate: null });
          continue;
        }
        const slot = allocate(Number(operation.work_center_id), minutes, cursor);
        await tx.query('UPDATE production_operations SET scheduled_start_date=?, scheduled_end_date=?, scheduled_minutes=?, updated_at=? WHERE id=?',
          [slot.startDate, slot.endDate, slot.minutes, now, operation.id]);
        scheduledOperations.push({ operationId: Number(operation.id), operationCode: operation.operation_code, workCenterId: Number(operation.work_center_id), minutes: slot.minutes, scheduledStartDate: slot.startDate, scheduledEndDate: slot.endDate });
        if (!orderStart || slot.startDate < orderStart) orderStart = slot.startDate;
        if (!orderEnd || slot.endDate > orderEnd) orderEnd = slot.endDate;
        cursor = slot.endDate;
      }
      results.push({ orderId: order.orderId, orderNo: order.orderNo, dueDate: order.dueDate, orderStartDate: orderStart, orderEndDate: orderEnd, late: Boolean(order.dueDate && orderEnd && orderEnd > order.dueDate), operations: scheduledOperations });
    }
    const horizonEnd = addDays(start, horizon - 1);
    return {
      startDate: start, horizonDays: horizon, horizonEnd,
      scheduledOrderCount: results.length,
      lateOrderCount: results.filter((order) => order.late).length,
      orders: results,
    };
  });
}

// ---- Subcontracting (外协) -------------------------------------------------------------------------------------

export async function createSubcontractOrder(input) {
  return db.transaction(async (tx) => {
    const supplier = await rows(tx, 'SELECT id FROM suppliers WHERE id=? AND active_flag=1', [input.supplierId]);
    if (!supplier.length) fail(400, 'SUPPLIER_NOT_FOUND', '供应商不存在或已停用');
    const warehouse = await rows(tx, 'SELECT id FROM warehouses WHERE id=? AND active_flag=1', [input.warehouseId]);
    if (!warehouse.length) fail(400, 'WAREHOUSE_NOT_FOUND', '仓库不存在或已停用');
    const item = await rows(tx, 'SELECT id, code FROM items WHERE id=? AND active_flag=1', [input.itemId]);
    if (!item.length) fail(400, 'ITEM_NOT_FOUND', '物料不存在或已停用');
    const bom = await rows(tx, `SELECT b.id AS bom_id, bl.component_item_id, bl.quantity_per_unit FROM bills_of_material b
      JOIN bill_of_material_lines bl ON bl.bom_id=b.id WHERE b.output_item_id=? AND b.active_flag=1 ORDER BY b.id DESC`, [input.itemId]);
    if (!bom.length) fail(409, 'BOM_NOT_FOUND', '外协成品没有有效 BOM');
    const orderDate = input.orderDate ?? utcDate();
    assertIsoDate(orderDate, 'INVALID_ORDER_DATE', '外协下单日期');
    if (input.dueDate) assertIsoDate(input.dueDate, 'INVALID_DUE_DATE', '外协交期');
    const quantity = roundQuantity(input.quantity);
    if (!(quantity > 0)) fail(400, 'INVALID_QUANTITY', '外协数量必须大于零');
    const feeUnitCents = moneyCents(input.feeUnitPrice ?? 0);
    const orderNo = documentNo('SCO');
    const now = utcNow();
    const inserted = await tx.query(
      `INSERT INTO subcontract_orders (order_no, supplier_id, item_id, warehouse_id, quantity, received_quantity, fee_unit_cents, status, order_date, due_date, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, 'OPEN', ?, ?, ?, ?)`,
      [orderNo, input.supplierId, input.itemId, input.warehouseId, quantity, feeUnitCents, orderDate, input.dueDate ?? null, now, now],
    );
    const components = [];
    for (const line of bom) {
      const requiredQuantity = roundQuantity(quantity * Number(line.quantity_per_unit));
      await tx.query('INSERT INTO subcontract_order_components (order_id, item_id, required_quantity, issued_quantity, issued_cost_cents, created_at, updated_at) VALUES (?, ?, ?, 0, 0, ?, ?)',
        [inserted.insertId, line.component_item_id, requiredQuantity, now, now]);
      components.push({ itemId: Number(line.component_item_id), requiredQuantity, issuedQuantity: 0 });
    }
    return { id: Number(inserted.insertId), orderNo, supplierId: Number(input.supplierId), itemId: Number(input.itemId), warehouseId: Number(input.warehouseId), quantity, feeUnitCents, status: 'OPEN', orderDate, dueDate: input.dueDate ?? null, components };
  });
}

/**
 * Issue all not-yet-issued subcontract components to the supplier. Stock leaves the warehouse into WIP (1408);
 * components keep their moving-average cost for the later finished-goods receipt valuation.
 */
export async function issueSubcontractMaterials(orderId) {
  return db.transaction(async (tx) => {
    const orders = await rows(tx, `SELECT * FROM subcontract_orders WHERE id=?${lockClause()}`, [orderId]);
    if (!orders.length) fail(404, 'SUBCONTRACT_ORDER_NOT_FOUND', '外协订单不存在');
    const order = orders[0];
    if (!['OPEN', 'PARTIAL'].includes(order.status)) fail(409, 'ORDER_NOT_EXECUTABLE', '外协订单已完成或取消，不能发料');
    const components = await rows(tx, 'SELECT * FROM subcontract_order_components WHERE order_id=? ORDER BY id', [orderId]);
    const issued = [];
    let issuedCents = 0;
    const now = utcNow();
    for (const component of components) {
      const remaining = roundQuantity(Number(component.required_quantity) - Number(component.issued_quantity));
      if (!(remaining > EPSILON)) continue;
      const balance = await getStockBalance(tx, component.item_id, order.warehouse_id);
      if (balance.quantity + EPSILON < remaining) fail(409, 'INSUFFICIENT_STOCK', `外协组件物料 ${component.item_id} 库存不足（可用 ${balance.quantity}，需发 ${remaining}）`);
      const unitCostCents = balance.averageCostCents;
      const amountCents = Math.round(remaining * unitCostCents);
      await applyInventory(tx, {
        eventType: 'SUBCONTRACT_ISSUE', itemId: component.item_id, warehouseId: order.warehouse_id, quantityDelta: -remaining,
        unitCostCents, sourceType: 'SUBCONTRACT_COMPONENT', sourceId: component.id,
        journalEventType: 'SUBCONTRACT_ISSUE', summary: `外协发料 ${order.order_no}`,
        dimensions: [{ type: 'SUBCONTRACT_ORDER', id: order.id, code: order.order_no, name: `外协订单 ${order.order_no}` }],
      });
      await tx.query('UPDATE subcontract_order_components SET issued_quantity=issued_quantity+?, issued_cost_cents=issued_cost_cents+?, updated_at=? WHERE id=?', [remaining, amountCents, now, component.id]);
      issued.push({ itemId: Number(component.item_id), quantity: remaining, unitCostCents, amountCents });
      issuedCents += amountCents;
    }
    if (!issued.length) fail(409, 'SUBCONTRACT_NOTHING_TO_ISSUE', '外协组件已全部发料');
    return { orderId: Number(orderId), orderNo: order.order_no, issuedCents, issued };
  });
}

/**
 * Receive finished subcontracted goods from the supplier: stock-in at issued material cost + subcontract fee,
 * fee booked as supplier payable with a subcontract subledger item.
 */
export async function receiveSubcontractOrder(orderId, input) {
  return db.transaction(async (tx) => {
    const orders = await rows(tx, `SELECT * FROM subcontract_orders WHERE id=?${lockClause()}`, [orderId]);
    if (!orders.length) fail(404, 'SUBCONTRACT_ORDER_NOT_FOUND', '外协订单不存在');
    const order = orders[0];
    if (!['OPEN', 'PARTIAL'].includes(order.status)) fail(409, 'ORDER_NOT_EXECUTABLE', '外协订单已完成或取消，不能收货');
    const quantity = roundQuantity(input.quantity);
    if (!(quantity > 0)) fail(400, 'INVALID_QUANTITY', '外协收货数量必须大于零');
    const remaining = roundQuantity(Number(order.quantity) - Number(order.received_quantity));
    if (quantity > remaining + EPSILON) fail(409, 'SUBCONTRACT_OVER_RECEIPT', `外协收货数量超过未收数量（剩余 ${remaining}）`);
    const components = await rows(tx, 'SELECT * FROM subcontract_order_components WHERE order_id=? ORDER BY id', [orderId]);
    if (components.some((component) => Number(component.issued_quantity) + EPSILON < Number(component.required_quantity))) {
      fail(409, 'SUBCONTRACT_MATERIAL_NOT_ISSUED', '外协组件尚未全部发料，不能收货');
    }
    const receiptDate = input.receiptDate ?? utcDate();
    assertIsoDate(receiptDate, 'INVALID_RECEIPT_DATE', '外协收货日期');
    const totalComponentCostCents = components.reduce((sum, component) => sum + Number(component.issued_cost_cents ?? 0), 0);
    const materialCostCents = Math.round(totalComponentCostCents * quantity / Number(order.quantity));
    const feeCents = Math.round(Number(order.fee_unit_cents) * quantity);
    const totalCents = materialCostCents + feeCents;
    const unitCostCents = Math.round(totalCents / quantity);
    const now = utcNow();
    const receiptNo = documentNo('SCR');
    const receipt = await tx.query(
      'INSERT INTO subcontract_receipts (order_id, receipt_no, quantity, receipt_date, material_cost_cents, fee_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [orderId, receiptNo, quantity, receiptDate, materialCostCents, feeCents, now],
    );
    await applyInventory(tx, {
      eventType: 'SUBCONTRACT_RECEIPT', itemId: order.item_id, warehouseId: order.warehouse_id, quantityDelta: quantity,
      unitCostCents, sourceType: 'SUBCONTRACT_RECEIPT', sourceId: receipt.insertId,
      dimensions: [{ type: 'SUBCONTRACT_ORDER', id: order.id, code: order.order_no, name: `外协订单 ${order.order_no}` }],
    });
    const journalLines = [];
    let lineNo = 1;
    if (totalCents > 0) journalLines.push({ line_no: lineNo, account_code: '1405', account_name: '库存商品', side: 'DEBIT', amountCents: totalCents });
    if (materialCostCents > 0) { lineNo += 1; journalLines.push({ line_no: lineNo, account_code: '1408', account_name: '生产成本-WIP资产', side: 'CREDIT', amountCents: materialCostCents }); }
    if (feeCents > 0) { lineNo += 1; journalLines.push({ line_no: lineNo, account_code: '2203', account_name: '应付账款', side: 'CREDIT', amountCents: feeCents }); }
    let voucherId = null;
    let voucherNo = null;
    if (journalLines.length >= 2) {
      const voucher = await postJournal(tx, {
        eventType: 'SUBCONTRACT_RECEIPT', sourceType: 'SUBCONTRACT_RECEIPT', sourceId: receipt.insertId, amountCents: totalCents,
        summary: `外协收货 ${order.order_no}`, date: receiptDate, journalLines, itemId: order.item_id, warehouseId: order.warehouse_id,
      });
      voucherId = voucher.id;
      voucherNo = voucher.voucher_no;
      await tx.query('UPDATE subcontract_receipts SET voucher_id=? WHERE id=?', [voucherId, receipt.insertId]);
    }
    if (feeCents > 0 && voucherId) {
      const supplier = await rows(tx, 'SELECT payment_days FROM suppliers WHERE id=?', [order.supplier_id]);
      const dueDate = addDays(receiptDate, Number(supplier[0]?.payment_days ?? 30));
      await tx.query(
        'INSERT INTO subledger_items (party_type, party_id, document_type_code, document_id, voucher_id, currency_code, exchange_rate, original_amount_cents, open_amount_cents, due_date, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ['SUPPLIER', order.supplier_id, 'SC', receipt.insertId, voucherId, 'CNY', 1, feeCents, feeCents, dueDate, 'OPEN', now, now],
      );
    }
    const receivedQuantity = roundQuantity(Number(order.received_quantity) + quantity);
    const status = receivedQuantity >= Number(order.quantity) - EPSILON ? 'CLOSED' : 'PARTIAL';
    await tx.query('UPDATE subcontract_orders SET received_quantity=?, status=?, updated_at=? WHERE id=?', [receivedQuantity, status, now, orderId]);
    return {
      receiptId: Number(receipt.insertId), receiptNo, orderId: Number(orderId), orderNo: order.order_no, quantity,
      unitCostCents, materialCostCents, feeCents, voucherNo, status, receivedQuantity, receiptDate,
    };
  });
}

export async function listSubcontractOrders() {
  const orders = (await db.query(`SELECT o.*, s.code AS supplier_code, s.name AS supplier_name, i.code AS item_code, i.name AS item_name, w.code AS warehouse_code
    FROM subcontract_orders o JOIN suppliers s ON s.id=o.supplier_id JOIN items i ON i.id=o.item_id JOIN warehouses w ON w.id=o.warehouse_id ORDER BY o.id DESC LIMIT 200`)).rows;
  const components = (await db.query(`SELECT c.*, i.code AS item_code, i.name AS item_name FROM subcontract_order_components c JOIN items i ON i.id=c.item_id ORDER BY c.id`)).rows;
  const receipts = (await db.query(`SELECT r.*, v.voucher_no FROM subcontract_receipts r LEFT JOIN vouchers v ON v.id=r.voucher_id ORDER BY r.id`)).rows;
  return orders.map((order) => ({
    ...order,
    components: components.filter((component) => Number(component.order_id) === Number(order.id)),
    receipts: receipts.filter((receipt) => Number(receipt.order_id) === Number(order.id)),
  }));
}
