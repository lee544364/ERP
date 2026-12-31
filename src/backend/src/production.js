import { db, lockClause } from './db.js';
import { fail } from './errors.js';
import { assertIsoDate, assertNumberInRange } from './bounds.js';
import { documentNo, numericSourceId, postJournal, utcDate, utcNow } from './accounting.js';
import { applyInventory, getStockBalance } from './inventory.js';
import { createInspectionLot } from './quality.js';

const rows = async (tx, sql, parameters = []) => (await tx.query(sql, parameters)).rows;
const roundQuantity = (value) => Math.round(Number(value) * 1000) / 1000;
const EPSILON = 0.0001;

const addDays = (date, days) => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

export async function ensureProductionOperations(tx, order) {
  const existing = await rows(tx, 'SELECT id FROM production_operations WHERE production_order_id=?', [order.id]);
  if (existing.length) return;
  const routes = await rows(tx, `SELECT pr.id AS routing_id, pr.sequence_no, pr.operation_code, pr.operation_name, pr.work_center_id, pr.inspection_required
    FROM product_routings pr JOIN work_centers wc ON wc.id=pr.work_center_id
    WHERE pr.output_item_id=? AND pr.active_flag=1 AND wc.active_flag=1 ORDER BY pr.sequence_no, pr.id`, [order.output_item_id]);
  const now = utcNow();
  for (const route of routes) {
    await tx.query(
      `INSERT INTO production_operations (production_order_id, routing_id, sequence_no, operation_code, operation_name, work_center_id, planned_quantity, confirmed_quantity, completed_quantity, status, shift_code, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 'PENDING', 'DAY', ?, ?)`,
      [order.id, route.routing_id, route.sequence_no, route.operation_code, route.operation_name, route.work_center_id, order.planned_quantity, now, now],
    );
  }
}

export async function listProductionOperations(orderId) {
  const orders = await rows(db, 'SELECT id, order_no, status FROM production_orders WHERE id=?', [orderId]);
  if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '生产订单不存在');
  await db.transaction(async (tx) => ensureProductionOperations(tx, orders[0]));
  const operations = await rows(db, `SELECT o.*, wc.work_center_code, wc.work_center_name, pr.standard_minutes_per_unit, pr.inspection_required
    FROM production_operations o JOIN work_centers wc ON wc.id=o.work_center_id JOIN product_routings pr ON pr.id=o.routing_id
    WHERE o.production_order_id=? ORDER BY o.sequence_no, o.id`, [orderId]);
  return operations.map((operation) => ({
    ...operation,
    remaining_quantity: roundQuantity(Math.max(0, Number(operation.planned_quantity) - Number(operation.completed_quantity))),
  }));
}

/**
 * Confirm an operation with sequence constraints and optional operation inspection.
 * A routing flagged `inspection_required` parks the operation in INSPECTION_PENDING until the
 * inspection lot is accepted (completed) or rejected (REWORK, quantity may be confirmed again).
 */
export async function confirmOperation(operationId, input) {
  return db.transaction(async (tx) => {
    const operations = await rows(tx, `SELECT * FROM production_operations WHERE id=?${lockClause()}`, [operationId]);
    if (!operations.length) fail(404, 'OPERATION_NOT_FOUND', '工序不存在');
    const operation = operations[0];
    const orders = await rows(tx, `SELECT * FROM production_orders WHERE id=?${lockClause()}`, [operation.production_order_id]);
    if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '生产订单不存在');
    const order = orders[0];
    if (order.status !== 'IN_PROGRESS') fail(409, 'ORDER_NOT_EXECUTABLE', '生产订单必须先完成领料或投入生产后才能报工');
    if (operation.status === 'COMPLETED') fail(409, 'OPERATION_ALREADY_COMPLETED', '工序已完成，不能重复报工');
    if (operation.status === 'INSPECTION_PENDING') fail(409, 'OPERATION_INSPECTION_PENDING', '工序检验尚未完成，不能继续报工');
    const previous = await rows(tx, `SELECT * FROM production_operations WHERE production_order_id=? AND sequence_no<? ORDER BY sequence_no DESC, id DESC LIMIT 1`, [order.id, operation.sequence_no]);
    if (previous.length && previous[0].status !== 'COMPLETED') {
      fail(409, 'OPERATION_SEQUENCE_VIOLATION', `前道工序 ${previous[0].operation_code} ${previous[0].operation_name} 尚未完成，不能报工后续工序`);
    }
    const quantity = roundQuantity(assertNumberInRange(input.quantity, { min: 0.001, max: 1_000_000, code: 'INVALID_QUANTITY', label: '报工数量' }));
    if (Number(operation.confirmed_quantity) + quantity > Number(operation.planned_quantity) + EPSILON) {
      fail(409, 'CONFIRMATION_OVER_PLAN', `报工数量超过工序计划数量（剩余可报 ${roundQuantity(Number(operation.planned_quantity) - Number(operation.confirmed_quantity))}）`);
    }
    const confirmationDate = input.confirmationDate ?? utcDate();
    assertIsoDate(confirmationDate, 'INVALID_CONFIRMATION_DATE', '报工日期');
    const shiftCode = String(input.shiftCode ?? operation.shift_code ?? 'DAY').trim().toUpperCase();
    if (!/^[A-Z0-9_-]{1,16}$/.test(shiftCode)) fail(400, 'INVALID_SHIFT_CODE', '班次编码无效');
    const routing = (await rows(tx, 'SELECT * FROM product_routings WHERE id=?', [operation.routing_id]))[0];
    const workCenter = (await rows(tx, 'SELECT * FROM work_centers WHERE id=?', [operation.work_center_id]))[0];
    if (!routing || !workCenter) fail(409, 'ROUTING_NOT_FOUND', '工序工艺路线或工作中心不可用');
    const laborMinutes = input.laborMinutes ?? Number(routing.standard_minutes_per_unit) * quantity;
    if (!Number.isFinite(laborMinutes) || !(laborMinutes > 0)) fail(400, 'INVALID_LABOR_MINUTES', '报工工时必须大于零');
    const laborCost = Math.round(laborMinutes / 60 * Number(workCenter.labor_rate_cents_per_hour));
    const overheadCost = Math.round(laborMinutes / 60 * Number(workCenter.overhead_rate_cents_per_hour));
    const totalCost = laborCost + overheadCost;
    if (totalCost <= 0) fail(400, 'ACTIVITY_COST_ZERO', '工作中心费率必须大于零');
    const productionDimension = [{ type: 'PRODUCTION_ORDER', id: order.id, code: order.order_no, name: `生产订单 ${order.order_no}` }];
    const costCenterDimension = await rows(tx, 'SELECT id, cost_center_code, cost_center_name FROM cost_centers WHERE id=?', [workCenter.cost_center_id]);
    const costCenterDim = costCenterDimension.length
      ? [{ type: 'COST_CENTER', id: costCenterDimension[0].id, code: costCenterDimension[0].cost_center_code, name: costCenterDimension[0].cost_center_name }]
      : [];
    const journalLines = [
      { line_no: 1, account_code: '5002', account_name: '生产订单在制成本', side: 'DEBIT', amountCents: totalCost, dimensions: productionDimension },
      { line_no: 2, account_code: '5201', account_name: '作业活动分摊', side: 'CREDIT', amountCents: laborCost, dimensions: costCenterDim },
      { line_no: 3, account_code: '6201', account_name: '制造费用', side: 'CREDIT', amountCents: overheadCost, dimensions: costCenterDim },
    ].filter((line) => line.amountCents > 0);
    const voucher = await postJournal(tx, {
      eventType: 'PRODUCTION_ACTIVITY', sourceType: 'PRODUCTION_OPERATION', sourceId: numericSourceId(), amountCents: totalCost,
      summary: `工序报工 ${order.order_no} / ${operation.operation_name}`, date: confirmationDate, journalLines,
    });
    const now = utcNow();
    const confirmationNo = documentNo('CONF');
    const confirmation = await tx.query(
      `INSERT INTO production_confirmations (production_order_id, routing_id, operation_id, shift_code, confirmation_no, confirmed_quantity, labor_minutes, labor_cost_cents, overhead_cost_cents, voucher_id, confirmation_date, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [order.id, operation.routing_id, operation.id, shiftCode, confirmationNo, quantity, laborMinutes, laborCost, overheadCost, voucher.id, confirmationDate, now],
    );
    await tx.query('UPDATE production_order_costs SET actual_labor_cents=actual_labor_cents+?, actual_overhead_cents=actual_overhead_cents+?, updated_at=? WHERE production_order_id=?', [laborCost, overheadCost, now, order.id]);
    const requiresInspection = Number(routing.inspection_required ?? 0) === 1;
    let inspectionLot = null;
    let operationStatus;
    let completedQuantity = Number(operation.completed_quantity);
    if (requiresInspection) {
      const lot = await createInspectionLot(tx, {
        itemId: order.output_item_id, warehouseId: order.warehouse_id, quantity,
        sourceType: 'PRODUCTION_OPERATION', sourceId: operation.id, date: confirmationDate,
      });
      inspectionLot = { lotId: lot.id, lotNo: lot.lotNo, planId: lot.planId, planVersion: lot.planVersion, businessDate: lot.businessDate };
      operationStatus = 'INSPECTION_PENDING';
      await tx.query('UPDATE production_operations SET confirmed_quantity=confirmed_quantity+?, status=?, shift_code=?, updated_at=? WHERE id=?',
        [quantity, operationStatus, shiftCode, now, operation.id]);
    } else {
      completedQuantity = roundQuantity(Number(operation.completed_quantity) + quantity);
      operationStatus = completedQuantity >= Number(operation.planned_quantity) - EPSILON ? 'COMPLETED' : 'IN_PROGRESS';
      await tx.query('UPDATE production_operations SET confirmed_quantity=confirmed_quantity+?, completed_quantity=?, status=?, shift_code=?, updated_at=? WHERE id=?',
        [quantity, completedQuantity, operationStatus, shiftCode, now, operation.id]);
    }
    return {
      confirmationId: Number(confirmation.insertId), confirmationNo, operationId: Number(operation.id),
      operationStatus, voucherNo: voucher.voucher_no, laborCostCents: laborCost, overheadCostCents: overheadCost,
      completedQuantity, inspectionLot,
    };
  });
}

async function netIssuedQuantity(tx, orderId, itemId) {
  const result = await rows(tx, `SELECT COALESCE(SUM(CASE WHEN direction='ISSUE' THEN quantity ELSE -quantity END), 0) AS quantity
    FROM production_material_issues WHERE production_order_id=? AND item_id=?`, [orderId, itemId]);
  return roundQuantity(result[0]?.quantity ?? 0);
}

async function issueComponent(tx, { order, componentItemId, quantity, sourceType, issueDate, currentNet }) {
  const balance = await getStockBalance(tx, componentItemId, order.warehouse_id);
  if (balance.quantity + EPSILON < quantity) fail(409, 'INSUFFICIENT_STOCK', `物料 ${componentItemId} 可用库存不足，不能领料`);
  const unitCost = balance.averageCostCents;
  const amount = Math.round(quantity * unitCost);
  const now = utcNow();
  const issueRow = await tx.query(
    `INSERT INTO production_material_issues (production_order_id, item_id, quantity, direction, unit_cost_cents, issue_date, source_type, created_at)
     VALUES (?, ?, ?, 'ISSUE', ?, ?, ?, ?)`,
    [order.id, componentItemId, quantity, unitCost, issueDate, sourceType, now],
  );
  await applyInventory(tx, {
    eventType: 'PRODUCTION_ISSUE', itemId: componentItemId, warehouseId: order.warehouse_id, quantityDelta: -quantity,
    unitCostCents: unitCost, sourceType: 'PRODUCTION_MATERIAL_ISSUE', sourceId: issueRow.insertId,
    journalEventType: 'PRODUCTION_ISSUE', summary: `生产领料 ${order.order_no}`,
    dimensions: [{ type: 'PRODUCTION_ORDER', id: order.id, code: order.order_no, name: `生产订单 ${order.order_no}` }],
  });
  await tx.query('UPDATE production_orders SET issued_quantity=?, issued_cost_cents=issued_cost_cents+?, updated_at=? WHERE id=?',
    [roundQuantity(Number(order.issued_quantity) + quantity), amount, now, order.id]);
  await tx.query('UPDATE production_order_costs SET actual_material_cents=actual_material_cents+?, updated_at=? WHERE production_order_id=?', [amount, now, order.id]);
  return { itemId: componentItemId, quantity, unitCostCents: unitCost, amountCents: amount, netIssuedQuantity: roundQuantity(currentNet + quantity) };
}

/**
 * Partial material issue against the order BOM. Net issued (issues minus returns) can never exceed
 * the BOM requirement for the order's planned quantity.
 */
export async function issueProductionMaterials(orderId, input) {
  return db.transaction(async (tx) => {
    const orders = await rows(tx, `SELECT * FROM production_orders WHERE id=?${lockClause()}`, [orderId]);
    if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '生产订单不存在');
    const order = orders[0];
    if (!['OPEN', 'IN_PROGRESS'].includes(order.status)) fail(409, 'ORDER_NOT_EXECUTABLE', '生产订单已完成或取消，不能领料');
    if (!input.lines?.length) fail(400, 'INVALID_ISSUE_LINES', '领料明细不能为空');
    if (new Set(input.lines.map((line) => Number(line.itemId))).size !== input.lines.length) fail(400, 'DUPLICATE_ISSUE_ITEM', '同一物料不能在一次领料中重复填写');
    const issueDate = input.issueDate ?? utcDate();
    assertIsoDate(issueDate, 'INVALID_ISSUE_DATE', '领料日期');
    const bom = await rows(tx, `SELECT bl.component_item_id, bl.quantity_per_unit FROM bills_of_material b JOIN bill_of_material_lines bl ON bl.bom_id=b.id
      WHERE b.output_item_id=? AND b.active_flag=1 ORDER BY b.id DESC LIMIT 1`, [order.output_item_id]);
    if (!bom.length) fail(409, 'BOM_NOT_FOUND', '生产订单没有有效 BOM');
    const legacyFullIssued = order.status === 'IN_PROGRESS'
      && Number((await rows(tx, 'SELECT COUNT(*) AS count FROM production_material_issues WHERE production_order_id=?', [orderId]))[0].count) === 0
      && Number(order.issued_quantity) >= Number(order.planned_quantity) - EPSILON;
    let totalCost = 0;
    const issued = [];
    for (const line of input.lines) {
      const component = bom.find((entry) => Number(entry.component_item_id) === Number(line.itemId));
      if (!component) fail(400, 'ITEM_NOT_IN_BOM', `物料 ${line.itemId} 不在该生产订单 BOM 中`);
      const quantity = roundQuantity(line.quantity);
      if (!(quantity > 0)) fail(400, 'INVALID_QUANTITY', '领料数量必须大于零');
      if (legacyFullIssued) fail(409, 'MATERIAL_ALREADY_ISSUED', '该生产订单已按整单领料，不能再次领料');
      const required = roundQuantity(Number(component.quantity_per_unit) * Number(order.planned_quantity));
      const currentNet = await netIssuedQuantity(tx, orderId, line.itemId);
      if (currentNet + quantity > required + EPSILON) {
        fail(409, 'ISSUE_OVER_REQUIRED', `物料 ${line.itemId} 领料数量超过 BOM 需求量（已领 ${currentNet}，需求 ${required}）`, { requiredQuantity: required, issuedQuantity: currentNet });
      }
      const result = await issueComponent(tx, { order, componentItemId: Number(line.itemId), quantity, sourceType: 'MANUAL', issueDate, currentNet });
      issued.push(result);
      totalCost += result.amountCents;
    }
    const updatedOrder = (await rows(tx, 'SELECT * FROM production_orders WHERE id=?', [orderId]))[0];
    await tx.query('UPDATE production_orders SET status=?, updated_at=? WHERE id=?', ['IN_PROGRESS', utcNow(), orderId]);
    return { orderId: Number(orderId), orderNo: order.order_no, status: 'IN_PROGRESS', issuedCents: totalCost, issued, issuedQuantity: roundQuantity(updatedOrder.issued_quantity) };
  });
}

export async function returnProductionMaterials(orderId, input) {
  return db.transaction(async (tx) => {
    const orders = await rows(tx, `SELECT * FROM production_orders WHERE id=?${lockClause()}`, [orderId]);
    if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '生产订单不存在');
    const order = orders[0];
    if (order.status !== 'IN_PROGRESS') fail(409, 'ORDER_NOT_EXECUTABLE', '只有生产中的订单可以退料');
    if (!input.lines?.length) fail(400, 'INVALID_RETURN_LINES', '退料明细不能为空');
    if (new Set(input.lines.map((line) => Number(line.itemId))).size !== input.lines.length) fail(400, 'DUPLICATE_RETURN_ITEM', '同一物料不能在一次退料中重复填写');
    const returnDate = input.returnDate ?? utcDate();
    assertIsoDate(returnDate, 'INVALID_RETURN_DATE', '退料日期');
    let totalCost = 0;
    const returned = [];
    for (const line of input.lines) {
      const quantity = roundQuantity(line.quantity);
      if (!(quantity > 0)) fail(400, 'INVALID_QUANTITY', '退料数量必须大于零');
      const currentNet = await netIssuedQuantity(tx, orderId, line.itemId);
      if (currentNet + EPSILON < quantity) fail(409, 'RETURN_OVER_ISSUED', `物料 ${line.itemId} 退料数量超过已领未退数量（可退 ${Math.max(0, currentNet)}）`);
      const issueCosts = await rows(tx, `SELECT COALESCE(SUM(quantity * unit_cost_cents), 0) AS amount, COALESCE(SUM(quantity), 0) AS quantity
        FROM production_material_issues WHERE production_order_id=? AND item_id=? AND direction='ISSUE'`, [orderId, line.itemId]);
      const unitCost = Number(issueCosts[0].quantity) > 0 ? Math.round(Number(issueCosts[0].amount) / Number(issueCosts[0].quantity)) : (await getStockBalance(tx, line.itemId, order.warehouse_id)).averageCostCents;
      const amount = Math.round(quantity * unitCost);
      const now = utcNow();
      const returnRow = await tx.query(
        `INSERT INTO production_material_issues (production_order_id, item_id, quantity, direction, unit_cost_cents, issue_date, source_type, created_at)
         VALUES (?, ?, ?, 'RETURN', ?, ?, 'MANUAL', ?)`,
        [orderId, line.itemId, quantity, unitCost, returnDate, now],
      );
      await applyInventory(tx, {
        eventType: 'PRODUCTION_RETURN', itemId: line.itemId, warehouseId: order.warehouse_id, quantityDelta: quantity,
        unitCostCents: unitCost, sourceType: 'PRODUCTION_MATERIAL_ISSUE', sourceId: returnRow.insertId,
        journalEventType: 'PRODUCTION_RETURN', summary: `生产退料 ${order.order_no}`,
        dimensions: [{ type: 'PRODUCTION_ORDER', id: order.id, code: order.order_no, name: `生产订单 ${order.order_no}` }],
      });
      await tx.query('UPDATE production_orders SET issued_quantity=?, issued_cost_cents=CASE WHEN issued_cost_cents-? > 0 THEN issued_cost_cents-? ELSE 0 END, updated_at=? WHERE id=?',
        [roundQuantity(Math.max(0, Number(order.issued_quantity) - quantity)), amount, amount, now, orderId]);
      await tx.query('UPDATE production_order_costs SET actual_material_cents=CASE WHEN actual_material_cents-? > 0 THEN actual_material_cents-? ELSE 0 END, updated_at=? WHERE production_order_id=?', [amount, amount, now, orderId]);
      totalCost += amount;
      returned.push({ itemId: Number(line.itemId), quantity, unitCostCents: unitCost, amountCents: amount });
    }
    return { orderId: Number(orderId), orderNo: order.order_no, returnedCents: totalCost, returned };
  });
}

/**
 * Backflush components by produced quantity: component issue target = BOM per-unit × cumulative backflushed quantity.
 */
export async function backflushProductionOrder(orderId, input) {
  return db.transaction(async (tx) => {
    const orders = await rows(tx, `SELECT * FROM production_orders WHERE id=?${lockClause()}`, [orderId]);
    if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '生产订单不存在');
    const order = orders[0];
    if (!['OPEN', 'IN_PROGRESS'].includes(order.status)) fail(409, 'ORDER_NOT_EXECUTABLE', '生产订单已完成或取消，不能反冲领料');
    const quantity = roundQuantity(assertNumberInRange(input.quantity, { min: 0.001, max: 1_000_000, code: 'INVALID_QUANTITY', label: '反冲产量' }));
    const nextBackflushed = roundQuantity(Number(order.backflushed_quantity ?? 0) + quantity);
    if (nextBackflushed > Number(order.planned_quantity) + EPSILON) fail(409, 'BACKFLUSH_OVER_PLAN', `反冲产量超过生产订单计划数量（剩余 ${roundQuantity(Number(order.planned_quantity) - Number(order.backflushed_quantity ?? 0))}）`);
    const backflushDate = input.date ?? utcDate();
    assertIsoDate(backflushDate, 'INVALID_BACKFLUSH_DATE', '反冲日期');
    const bom = await rows(tx, `SELECT bl.component_item_id, bl.quantity_per_unit FROM bills_of_material b JOIN bill_of_material_lines bl ON bl.bom_id=b.id
      WHERE b.output_item_id=? AND b.active_flag=1 ORDER BY b.id DESC LIMIT 1`, [order.output_item_id]);
    if (!bom.length) fail(409, 'BOM_NOT_FOUND', '生产订单没有有效 BOM');
    let totalCost = 0;
    const issued = [];
    for (const component of bom) {
      const itemId = Number(component.component_item_id);
      const target = roundQuantity(Number(component.quantity_per_unit) * nextBackflushed);
      const currentNet = await netIssuedQuantity(tx, orderId, itemId);
      const delta = roundQuantity(target - currentNet);
      if (delta > EPSILON) {
        const result = await issueComponent(tx, { order, componentItemId: itemId, quantity: delta, sourceType: 'BACKFLUSH', issueDate: backflushDate, currentNet });
        issued.push(result);
        totalCost += result.amountCents;
      }
    }
    const now = utcNow();
    await tx.query('UPDATE production_orders SET backflushed_quantity=?, status=?, updated_at=? WHERE id=?', [nextBackflushed, 'IN_PROGRESS', now, orderId]);
    return { orderId: Number(orderId), orderNo: order.order_no, backflushedQuantity: nextBackflushed, issuedCents: totalCost, issued };
  });
}

export async function reportProductionScrap(orderId, input) {
  return db.transaction(async (tx) => {
    const orders = await rows(tx, `SELECT * FROM production_orders WHERE id=?${lockClause()}`, [orderId]);
    if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '生产订单不存在');
    const order = orders[0];
    if (!['OPEN', 'IN_PROGRESS', 'COMPLETED'].includes(order.status)) fail(409, 'ORDER_NOT_EXECUTABLE', '生产订单状态不允许报废');
    const quantity = roundQuantity(assertNumberInRange(input.quantity, { min: 0.001, max: 1_000_000, code: 'INVALID_QUANTITY', label: '报废数量' }));
    const scrapDate = input.date ?? utcDate();
    assertIsoDate(scrapDate, 'INVALID_SCRAP_DATE', '报废日期');
    if (input.operationId) {
      const operation = await rows(tx, 'SELECT id FROM production_operations WHERE id=? AND production_order_id=?', [input.operationId, orderId]);
      if (!operation.length) fail(400, 'OPERATION_NOT_FOUND', '工序不存在或不属于该生产订单');
    }
    const balance = await getStockBalance(tx, input.itemId, order.warehouse_id);
    if (balance.quantity + EPSILON < quantity) fail(409, 'INSUFFICIENT_STOCK', '报废物料可用库存不足');
    const costCents = Math.round(quantity * balance.averageCostCents);
    const now = utcNow();
    const scrap = await tx.query(
      `INSERT INTO production_scraps (production_order_id, operation_id, item_id, quantity, reason, cost_cents, scrap_date, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [orderId, input.operationId ?? null, input.itemId, quantity, input.reason.trim(), costCents, scrapDate, now],
    );
    await applyInventory(tx, {
      eventType: 'PRODUCTION_SCRAP', itemId: input.itemId, warehouseId: order.warehouse_id, quantityDelta: -quantity,
      unitCostCents: balance.averageCostCents, sourceType: 'PRODUCTION_SCRAP', sourceId: scrap.insertId,
      journalEventType: 'PRODUCTION_SCRAP', summary: `生产报废 ${order.order_no}：${input.reason.trim()}`,
      dimensions: [{ type: 'PRODUCTION_ORDER', id: order.id, code: order.order_no, name: `生产订单 ${order.order_no}` }],
    });
    return { scrapId: Number(scrap.insertId), orderNo: order.order_no, itemId: Number(input.itemId), quantity, costCents, scrapDate };
  });
}

export async function listProductionScraps(orderId) {
  return (await db.query(`SELECT s.*, i.code AS item_code, i.name AS item_name FROM production_scraps s JOIN items i ON i.id=s.item_id
    WHERE s.production_order_id=? ORDER BY s.id DESC`, [orderId])).rows;
}

/**
 * Rough finite-capacity check: open order remaining operation minutes (+ optional MRP planned-order load)
 * versus work-center daily capacity × calendar workdays in the horizon.
 */
export async function getCapacityLoad({ startDate = utcDate(), days = 14, warehouseId = null, runId = null } = {}) {
  const start = String(startDate).slice(0, 10);
  const end = addDays(start, days - 1);
  return db.transaction(async (tx) => {
    const calendar = await rows(tx, 'SELECT calendar_date, is_workday FROM work_calendar WHERE calendar_date>=? AND calendar_date<=?', [start, end]);
    const calendarMap = new Map(calendar.map((row) => [String(row.calendar_date).slice(0, 10), Number(row.is_workday)]));
    let workdays = 0;
    for (let offset = 0; offset < days; offset += 1) {
      const day = addDays(start, offset);
      if (calendarMap.has(day) ? calendarMap.get(day) === 1 : true) workdays += 1;
    }
    const centers = await rows(tx, `SELECT w.*, c.cost_center_code FROM work_centers w JOIN cost_centers c ON c.id=w.cost_center_id
      WHERE w.active_flag=1 ORDER BY w.work_center_code`);
    const filters = ["po.status IN ('OPEN','IN_PROGRESS')", "o.status<>'COMPLETED'"];
    const parameters = [];
    if (warehouseId) { filters.push('po.warehouse_id=?'); parameters.push(warehouseId); }
    const operationLoad = await rows(tx, `SELECT o.work_center_id, COALESCE(SUM(CASE WHEN o.planned_quantity - o.completed_quantity > 0 THEN (o.planned_quantity - o.completed_quantity) * pr.standard_minutes_per_unit ELSE 0 END), 0) AS minutes
      FROM production_operations o JOIN production_orders po ON po.id=o.production_order_id JOIN product_routings pr ON pr.id=o.routing_id
      WHERE ${filters.join(' AND ')} GROUP BY o.work_center_id`, parameters);
    const proposalLoad = runId ? await rows(tx, `SELECT pr.work_center_id, COALESCE(SUM(p.quantity * pr.standard_minutes_per_unit), 0) AS minutes
      FROM mrp_proposals p JOIN product_routings pr ON pr.output_item_id=p.item_id
      WHERE p.run_id=? AND p.proposal_type='PLANNED_ORDER' AND p.status IN ('PROPOSED','FIRMED') GROUP BY pr.work_center_id`, [runId]) : [];
    const loadByCenter = new Map();
    for (const row of [...operationLoad, ...proposalLoad]) {
      const id = Number(row.work_center_id);
      loadByCenter.set(id, Number(loadByCenter.get(id) ?? 0) + Number(row.minutes ?? 0));
    }
    const result = centers.map((center) => {
      const capacityMinutes = Number(center.daily_capacity_minutes ?? 480) * workdays;
      const loadMinutes = Math.round(Number(loadByCenter.get(Number(center.id)) ?? 0));
      return {
        workCenterId: Number(center.id), workCenterCode: center.work_center_code, workCenterName: center.work_center_name,
        costCenterCode: center.cost_center_code, dailyCapacityMinutes: Number(center.daily_capacity_minutes ?? 480),
        capacityMinutes, loadMinutes, utilizationPercent: capacityMinutes > 0 ? Math.round(loadMinutes / capacityMinutes * 1000) / 10 : null,
        overloaded: capacityMinutes === 0 ? loadMinutes > 0 : loadMinutes > capacityMinutes,
      };
    });
    return { startDate: start, endDate: end, workdays, runId: runId ? Number(runId) : null, centers: result };
  });
}
