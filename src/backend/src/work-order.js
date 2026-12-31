import { db, lockClause } from './db.js';
import { fail } from './errors.js';
import { assertIsoDate } from './bounds.js';
import { documentNo, numericSourceId, postJournal, utcDate, utcNow } from './accounting.js';
import { applyInventory, getStockBalance } from './inventory.js';
import { createInspectionLot } from './quality.js';
import { hasPermission } from './platform.js';

const rows = async (tx, sql, parameters = []) => (await tx.query(sql, parameters)).rows;
const roundQuantity = (value) => Math.round(Number(value) * 1000) / 1000;
const EPSILON = 0.0001;

// ---- 工单状态机：草稿类（待下达）→ 已下达 → 执行中 → 暂停/待质检 → 待结算 → 已结案；取消/拒绝/短关独立状态 ----
export const WORK_ORDER_STATUSES = ['RELEASE_PENDING', 'RELEASED', 'IN_PROGRESS', 'PAUSED', 'QUALITY_HOLD', 'PENDING_SETTLE', 'CLOSED', 'CANCELLED', 'REJECTED', 'SHORT_CLOSED'];
const TERMINAL_STATUSES = ['CLOSED', 'CANCELLED', 'REJECTED', 'SHORT_CLOSED'];
const TRANSITIONS = {
  RELEASE_PENDING: { release: 'RELEASED', reject: 'REJECTED', cancel: 'CANCELLED' },
  RELEASED: { start: 'IN_PROGRESS', cancel: 'CANCELLED' },
  IN_PROGRESS: { pause: 'PAUSED', hold: 'QUALITY_HOLD', settle: 'PENDING_SETTLE', short_close: 'SHORT_CLOSED', cancel: 'CANCELLED' },
  PAUSED: { resume: 'IN_PROGRESS', cancel: 'CANCELLED' },
  QUALITY_HOLD: { resolve: 'IN_PROGRESS' },
  PENDING_SETTLE: { close: 'CLOSED', resume: 'IN_PROGRESS' },
  CLOSED: {}, CANCELLED: {}, REJECTED: {}, SHORT_CLOSED: {},
};
const ACTION_LABELS = { release: '下达', reject: '拒绝', cancel: '取消', start: '开始执行', pause: '暂停', resume: '恢复执行', hold: '质量暂停', resolve: '质量恢复', settle: '转待结算', short_close: '短关', close: '结案' };
const REASON_REQUIRED_ACTIONS = ['reject', 'cancel', 'short_close'];
// 工单动作权限：创建/拆分、下达/派工、现场执行、质量处置、成本结案相互分离，服务端强制校验
const ACTION_PERMISSIONS = {
  create: 'production:write', split: 'production:write',
  release: 'production:release',
  dispatch: 'production:execute', start: 'production:execute', pause: 'production:execute', resume: 'production:execute',
  report: 'production:execute', issue: 'production:execute', return: 'production:execute', receipt: 'production:execute', status: 'production:execute',
  inspect: 'production:quality', disposition: 'production:quality',
  close: 'production:close',
};
const DISPOSITION_TYPES = ['REWORK', 'SCRAP', 'CONCESSION', 'RETURN'];

export function assertWorkOrderPermission(actor, action) {
  const required = ACTION_PERMISSIONS[action] ?? 'production:read';
  if (actor?.system) return;
  if (!hasPermission(actor?.permissions, required)) {
    fail(403, 'PERMISSION_DENIED', `当前角色 ${actor?.roleCode ?? ''} 缺少工单权限：${required}`, { requiredPermission: required });
  }
}

const addDays = (date, days) => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const diffDays = (from, to) => Math.round((new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 86400000);

async function loadWorkOrder(tx, id, { lock = true } = {}) {
  const list = await rows(tx, `SELECT * FROM work_orders WHERE id=?${lock ? lockClause() : ''}`, [id]);
  if (!list.length) fail(404, 'WORK_ORDER_NOT_FOUND', '工单不存在');
  return list[0];
}

async function loadOperation(tx, operationId) {
  const list = await rows(tx, `SELECT * FROM work_order_operations WHERE id=?${lockClause()}`, [operationId]);
  if (!list.length) fail(404, 'OPERATION_NOT_FOUND', '工单工序不存在');
  return list[0];
}

async function logStatus(tx, workOrderId, action, fromStatus, toStatus, { operator, reason, checkResult, forceFlag = 0 } = {}) {
  await tx.query(
    'INSERT INTO work_order_status_logs (work_order_id, from_status, to_status, action, operator, reason, check_result, force_flag, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [workOrderId, fromStatus, toStatus, action, operator ?? null, reason ?? null, checkResult ? JSON.stringify(checkResult) : null, forceFlag, utcNow()],
  );
}

async function ensureCostsRow(tx, workOrderId) {
  const existing = await rows(tx, 'SELECT * FROM work_order_costs WHERE work_order_id=?', [workOrderId]);
  if (existing.length) return existing[0];
  await tx.query('INSERT INTO work_order_costs (work_order_id, updated_at) VALUES (?, ?)', [workOrderId, utcNow()]);
  return (await rows(tx, 'SELECT * FROM work_order_costs WHERE work_order_id=?', [workOrderId]))[0];
}

function snapshotBom(bomLines) {
  return { capturedAt: utcNow(), lines: bomLines };
}
function snapshotRouting(routingRows) {
  return { capturedAt: utcNow(), operations: routingRows };
}

async function captureSnapshots(tx, outputItemId, plannedQuantity, backflushItemIds = []) {
  const bomRows = await rows(tx, `SELECT bl.component_item_id AS item_id, i.code AS item_code, i.name AS item_name, i.unit AS item_uom, bl.quantity_per_unit, b.id AS bom_id, b.code AS bom_code
    FROM bills_of_material b JOIN bill_of_material_lines bl ON bl.bom_id=b.id JOIN items i ON i.id=bl.component_item_id
    WHERE b.output_item_id=? AND b.active_flag=1 ORDER BY b.id DESC, bl.id`, [outputItemId]);
  if (!bomRows.length) fail(409, 'BOM_NOT_FOUND', '该物料没有有效的 BOM，不能生成工单');
  const routingRows = await rows(tx, `SELECT id AS routing_id, sequence_no, operation_code, operation_name, work_center_id, standard_minutes_per_unit, inspection_required
    FROM product_routings WHERE output_item_id=? AND active_flag=1 ORDER BY sequence_no`, [outputItemId]);
  if (!routingRows.length) fail(409, 'ROUTING_NOT_FOUND', '该物料没有有效的工艺路线，不能生成工单');
  const backflushSet = new Set(backflushItemIds.map(Number));
  const bomSnapshot = snapshotBom(bomRows.map((line) => ({
    itemId: Number(line.item_id), itemCode: line.item_code, itemName: line.item_name, itemUom: line.item_uom,
    quantityPerUnit: Number(line.quantity_per_unit), requiredQuantity: roundQuantity(Number(line.quantity_per_unit) * plannedQuantity),
    bomId: Number(line.bom_id), bomCode: line.bom_code, backflushFlag: backflushSet.has(Number(line.item_id)) ? 1 : 0,
  })));
  const routingSnapshot = snapshotRouting(routingRows.map((op) => ({
    routingId: Number(op.routing_id), sequenceNo: Number(op.sequence_no), operationCode: op.operation_code, operationName: op.operation_name,
    workCenterId: Number(op.work_center_id), standardMinutesPerUnit: Number(op.standard_minutes_per_unit),
    inspectionRequired: Number(op.inspection_required ?? 0), plannedMinutes: Math.max(1, Math.round(Number(op.standard_minutes_per_unit) * plannedQuantity)),
  })));
  return { bomSnapshot, routingSnapshot, bomRows, routingRows };
}

async function insertComponentsFromSnapshot(tx, workOrderId, bomSnapshot) {
  const now = utcNow();
  for (const line of bomSnapshot.lines) {
    await tx.query(
      'INSERT INTO work_order_components (work_order_id, item_id, required_quantity, backflush_flag, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      [workOrderId, line.itemId, line.requiredQuantity, line.backflushFlag, now, now],
    );
  }
}

async function createChildWorkOrder(tx, { parent, plannedQuantity, sourceType, actor }) {
  const item = (await rows(tx, 'SELECT unit FROM items WHERE id=?', [parent.item_id]))[0];
  const bomSnapshot = JSON.parse(parent.bom_snapshot);
  const scale = Number(parent.planned_quantity) > 0 ? plannedQuantity / Number(parent.planned_quantity) : 1;
  bomSnapshot.lines = bomSnapshot.lines.map((line) => ({ ...line, requiredQuantity: roundQuantity(line.requiredQuantity * scale) }));
  const routingSnapshot = JSON.parse(parent.routing_snapshot);
  routingSnapshot.operations = routingSnapshot.operations.map((op) => ({ ...op, plannedMinutes: Math.max(1, Math.round(op.plannedMinutes * scale)) }));
  const workOrderNo = documentNo('WO');
  const now = utcNow();
  const created = await tx.query(
    `INSERT INTO work_orders (work_order_no, production_order_id, source_type, parent_work_order_id, item_id, warehouse_id, planned_quantity, quantity_uom,
      planned_start_date, planned_end_date, due_date, priority, status, plan_version, bom_snapshot, routing_snapshot, owner_name, created_by, company_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'RELEASE_PENDING', ?, ?, ?, ?, ?, ?, ?, ?)`,
    [workOrderNo, parent.production_order_id, sourceType, parent.id, parent.item_id, parent.warehouse_id, plannedQuantity, parent.quantity_uom ?? item?.unit ?? '件',
      parent.planned_start_date, parent.planned_end_date, parent.due_date, parent.priority, parent.plan_version,
      JSON.stringify(bomSnapshot), JSON.stringify(routingSnapshot), parent.owner_name, actor?.username ?? null, parent.company_id, now, now],
  );
  const workOrderId = Number(created.insertId);
  await insertComponentsFromSnapshot(tx, workOrderId, bomSnapshot);
  await ensureCostsRow(tx, workOrderId);
  await logStatus(tx, workOrderId, 'create', null, 'RELEASE_PENDING', { operator: actor?.username, reason: sourceType === 'REWORK' ? '返工工单' : '拆分工单' });
  return (await rows(tx, 'SELECT * FROM work_orders WHERE id=?', [workOrderId]))[0];
}

// ---- 迭代一/二：从生产订单生成工单（同一生产订单不允许重复生成未取消工单；快照固化 BOM/工艺路线版本） ----
export async function createWorkOrderFromProductionOrder(productionOrderId, input = {}, actor = null) {
  assertWorkOrderPermission(actor, 'create');
  return db.transaction(async (tx) => {
    const orders = await rows(tx, `SELECT * FROM production_orders WHERE id=?${lockClause()}`, [productionOrderId]);
    if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '生产订单不存在');
    const order = orders[0];
    if (order.approval_status === 'PENDING') fail(409, 'ORDER_APPROVAL_PENDING', '生产订单尚未完成审批，不能生成工单');
    if (order.approval_status === 'REJECTED') fail(409, 'ORDER_APPROVAL_REJECTED', '生产订单审批被驳回，不能生成工单');
    if (!['OPEN', 'IN_PROGRESS'].includes(order.status)) fail(409, 'ORDER_NOT_EXECUTABLE', '生产订单已完成或取消，不能生成工单');
    const existing = await rows(tx, "SELECT id, work_order_no FROM work_orders WHERE production_order_id=? AND parent_work_order_id IS NULL AND status NOT IN ('CANCELLED','REJECTED')", [productionOrderId]);
    if (existing.length) fail(409, 'WORK_ORDER_ALREADY_EXISTS', `生产订单 ${order.order_no} 已存在未取消工单 ${existing[0].work_order_no}，不能重复生成`, { workOrderId: Number(existing[0].id) });
    const plannedQuantity = input.plannedQuantity !== undefined ? roundQuantity(input.plannedQuantity) : Number(order.planned_quantity);
    if (!(plannedQuantity > 0)) fail(400, 'INVALID_QUANTITY', '工单计划数量必须大于零');
    if (plannedQuantity > Number(order.planned_quantity) + EPSILON) fail(409, 'QUANTITY_OVER_ORDER', `工单数量超过生产订单计划数量 ${Number(order.planned_quantity)}`);
    const item = (await rows(tx, 'SELECT unit FROM items WHERE id=?', [order.output_item_id]))[0];
    const { bomSnapshot, routingSnapshot } = await captureSnapshots(tx, order.output_item_id, plannedQuantity, input.backflushItemIds ?? []);
    if (input.plannedStartDate) assertIsoDate(input.plannedStartDate, 'INVALID_DATE', '计划开始日期');
    if (input.plannedEndDate) assertIsoDate(input.plannedEndDate, 'INVALID_DATE', '计划结束日期');
    if (input.plannedStartDate && input.plannedEndDate && input.plannedStartDate > input.plannedEndDate) fail(400, 'INVALID_DATE_RANGE', '计划开始日期不能晚于计划结束日期');
    const workOrderNo = documentNo('WO');
    const now = utcNow();
    const created = await tx.query(
      `INSERT INTO work_orders (work_order_no, production_order_id, source_type, item_id, warehouse_id, planned_quantity, quantity_uom,
        planned_start_date, planned_end_date, due_date, priority, status, plan_version, bom_snapshot, routing_snapshot, owner_name, created_by, company_id, created_at, updated_at)
       VALUES (?, ?, 'PRODUCTION_ORDER', ?, ?, ?, ?, ?, ?, ?, ?, 'RELEASE_PENDING', 'V1', ?, ?, ?, ?, ?, ?, ?)`,
      [workOrderNo, order.id, order.output_item_id, order.warehouse_id, plannedQuantity, item?.unit ?? '件',
        input.plannedStartDate ?? null, input.plannedEndDate ?? null, input.dueDate ?? order.due_date ?? null, Number(input.priority ?? 5),
        JSON.stringify(bomSnapshot), JSON.stringify(routingSnapshot), input.ownerName ?? null, actor?.username ?? null, order.company_id ?? 1, now, now],
    );
    const workOrderId = Number(created.insertId);
    await insertComponentsFromSnapshot(tx, workOrderId, bomSnapshot);
    await ensureCostsRow(tx, workOrderId);
    await logStatus(tx, workOrderId, 'create', null, 'RELEASE_PENDING', { operator: actor?.username, reason: `来源生产订单 ${order.order_no}` });
    return getWorkOrderDetailOn(tx, workOrderId);
  });
}

// ---- 按批次拆分工单，保留父子关系 ----
export async function splitWorkOrder(workOrderId, input = {}, actor = null) {
  assertWorkOrderPermission(actor, 'split');
  return db.transaction(async (tx) => {
    const parent = await loadWorkOrder(tx, workOrderId);
    if (parent.status !== 'RELEASE_PENDING') fail(409, 'WORK_ORDER_INVALID_STATUS', '只有待下达工单可以拆分');
    const quantity = roundQuantity(input.quantity);
    if (!(quantity > 0)) fail(400, 'INVALID_QUANTITY', '拆分数量必须大于零');
    if (quantity >= Number(parent.planned_quantity) - EPSILON) fail(409, 'SPLIT_OVER_QUANTITY', `拆分数量必须小于工单计划数量（当前 ${Number(parent.planned_quantity)}）`);
    const child = await createChildWorkOrder(tx, { parent, plannedQuantity: quantity, sourceType: parent.source_type === 'REWORK' ? 'REWORK' : 'PRODUCTION_ORDER', actor });
    await tx.query('UPDATE work_orders SET planned_quantity=?, updated_at=? WHERE id=?', [roundQuantity(Number(parent.planned_quantity) - quantity), utcNow(), parent.id]);
    await logStatus(tx, parent.id, 'split', parent.status, parent.status, { operator: actor?.username, reason: `拆分 ${quantity} 至 ${child.work_order_no}` });
    return { parentWorkOrderId: Number(parent.id), parentWorkOrderNo: parent.work_order_no, childWorkOrderId: Number(child.id), childWorkOrderNo: child.work_order_no, splitQuantity: quantity, parentRemainingQuantity: roundQuantity(Number(parent.planned_quantity) - quantity) };
  });
}

// ---- 齐套检查：BOM/工艺路线/日期/物料齐套/产能/上游审批/质量计划 ----
export async function workOrderReadiness(workOrderId, tx = db) {
  const run = async (executor) => {
    const wo = await loadWorkOrder(executor, workOrderId, { lock: false });
    const blockers = [];
    const item = (await rows(executor, 'SELECT * FROM items WHERE id=?', [wo.item_id]))[0];
    const bomSnapshot = JSON.parse(wo.bom_snapshot);
    const routingSnapshot = JSON.parse(wo.routing_snapshot);
    if (!wo.planned_quantity || Number(wo.planned_quantity) <= 0) blockers.push({ code: 'INVALID_QUANTITY', message: '工单计划数量无效' });
    if (wo.planned_start_date && wo.planned_end_date && wo.planned_start_date > wo.planned_end_date) blockers.push({ code: 'INVALID_DATE_RANGE', message: '计划开始日期晚于计划结束日期' });
    if (!item) blockers.push({ code: 'ITEM_INVALID', message: '产成品物料不存在或已停用' });
    if (!bomSnapshot.lines?.length) blockers.push({ code: 'BOM_SNAPSHOT_EMPTY', message: '工单未固化有效 BOM' });
    if (!routingSnapshot.operations?.length) blockers.push({ code: 'ROUTING_SNAPSHOT_EMPTY', message: '工单未固化有效工艺路线' });
    const today = utcDate();
    for (const line of bomSnapshot.lines ?? []) {
      const balance = await getStockBalance(executor, line.itemId, wo.warehouse_id);
      if (balance.quantity + EPSILON < line.requiredQuantity) {
        const component = (await rows(executor, 'SELECT code, lead_time_days FROM items WHERE id=?', [line.itemId]))[0];
        blockers.push({
          code: 'MATERIAL_SHORTAGE', message: `物料 ${component?.code ?? line.itemId} 齐套不足：需要 ${line.requiredQuantity}，可用 ${balance.quantity}`,
          itemId: line.itemId, itemCode: component?.code ?? null, shortQuantity: roundQuantity(line.requiredQuantity - balance.quantity),
          expectedAvailableDate: addDays(today, Math.max(0, Number(component?.lead_time_days ?? 0))),
        });
      }
    }
    const capacityByCenter = new Map();
    for (const op of routingSnapshot.operations ?? []) {
      capacityByCenter.set(op.workCenterId, (capacityByCenter.get(op.workCenterId) ?? 0) + op.plannedMinutes);
    }
    const horizonDays = wo.due_date ? Math.max(1, diffDays(today, wo.due_date) + 1) : (wo.planned_end_date ? Math.max(1, diffDays(today, wo.planned_end_date) + 1) : 7);
    for (const [workCenterId, minutes] of capacityByCenter.entries()) {
      const center = (await rows(executor, 'SELECT work_center_code, work_center_name, daily_capacity_minutes, active_flag FROM work_centers WHERE id=?', [workCenterId]))[0];
      if (!center || Number(center.active_flag) !== 1) {
        blockers.push({ code: 'WORK_CENTER_INVALID', message: `工作中心 ${center?.work_center_code ?? workCenterId} 不存在或已停用`, workCenterId });
        continue;
      }
      const available = Number(center.daily_capacity_minutes) * horizonDays;
      if (minutes > available + EPSILON) {
        blockers.push({ code: 'CAPACITY_SHORT', message: `工作中心 ${center.work_center_code} 在 ${horizonDays} 天内产能不足：需要 ${minutes} 分钟，可用 ${available} 分钟`, workCenterId, requiredMinutes: minutes, availableMinutes: available });
      }
    }
    if (wo.production_order_id) {
      const order = (await rows(executor, 'SELECT order_no, approval_status, status FROM production_orders WHERE id=?', [wo.production_order_id]))[0];
      if (order) {
        if (order.approval_status === 'PENDING') blockers.push({ code: 'APPROVAL_PENDING', message: `来源生产订单 ${order.order_no} 审批未完成` });
        if (order.approval_status === 'REJECTED') blockers.push({ code: 'APPROVAL_REJECTED', message: `来源生产订单 ${order.order_no} 审批被驳回` });
      }
    }
    if (Number(item?.inspection_required ?? 0) === 1) {
      const effectiveDate = wo.planned_start_date ?? today;
      const plan = await rows(executor, `SELECT id FROM inspection_plans WHERE item_id=? AND active_flag=1 AND (effective_from IS NULL OR effective_from<=?) AND (effective_to IS NULL OR effective_to>=?) LIMIT 1`, [wo.item_id, effectiveDate, effectiveDate]);
      if (!plan.length) blockers.push({ code: 'QUALITY_PLAN_MISSING', message: `物料 ${item.code} 在 ${effectiveDate} 没有有效检验计划，完工检验无法执行` });
    }
    return { ready: blockers.length === 0, blockers, checkedAt: utcNow() };
  };
  return tx === db ? db.transaction(run) : run(tx);
}

// ---- 下达：齐套通过才能下达；有权限者可强制下达并记录理由 ----
export async function releaseWorkOrder(workOrderId, input = {}, actor = null) {
  assertWorkOrderPermission(actor, 'release');
  return db.transaction(async (tx) => {
    const wo = await loadWorkOrder(tx, workOrderId);
    if (wo.status !== 'RELEASE_PENDING') fail(409, 'WORK_ORDER_INVALID_STATUS', `工单当前状态 ${wo.status}，只有待下达工单可以下达`);
    const readiness = await workOrderReadiness(workOrderId, tx);
    if (!readiness.ready) {
      if (!input.force) fail(409, 'WORK_ORDER_NOT_READY', '工单未通过下达检查，不能下达', { blockers: readiness.blockers });
      const reason = String(input.reason ?? '').trim();
      if (reason.length < 2) fail(400, 'RELEASE_REASON_REQUIRED', '强制下达必须填写下达理由');
    }
    const routingSnapshot = JSON.parse(wo.routing_snapshot);
    const now = utcNow();
    for (const op of routingSnapshot.operations ?? []) {
      await tx.query(
        `INSERT INTO work_order_operations (work_order_id, sequence_no, operation_code, operation_name, work_center_id, planned_minutes, status, inspection_required, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)`,
        [wo.id, op.sequenceNo, op.operationCode, op.operationName, op.workCenterId, op.plannedMinutes, op.inspectionRequired ?? 0, now, now],
      );
    }
    const checkResult = { ready: readiness.ready, forced: Boolean(input.force), blockerCount: readiness.blockers.length };
    await tx.query(
      `UPDATE work_orders SET status='RELEASED', released_by=?, released_at=?, release_force_flag=?, release_reason=?, updated_at=? WHERE id=?`,
      [actor?.username ?? null, now, input.force ? 1 : 0, input.force ? String(input.reason ?? '').trim() : null, now, wo.id],
    );
    await logStatus(tx, wo.id, 'release', wo.status, 'RELEASED', { operator: actor?.username, reason: input.force ? `强制下达：${input.reason}` : '齐套检查通过', checkResult, forceFlag: input.force ? 1 : 0 });
    return getWorkOrderDetailOn(tx, wo.id);
  });
}

// ---- 状态机转换（服务端强制，不依赖前端按钮） ----
export async function transitionWorkOrder(workOrderId, input = {}, actor = null) {
  const action = String(input.action ?? '').trim();
  return db.transaction(async (tx) => {
    const wo = await loadWorkOrder(tx, workOrderId);
    assertWorkOrderPermission(actor, action === 'settle' ? 'status' : action);
    const allowed = TRANSITIONS[wo.status] ?? {};
    if (!(action in allowed)) fail(409, 'WORK_ORDER_INVALID_TRANSITION', `工单状态 ${wo.status} 不允许执行动作 ${action}`, { allowedActions: Object.keys(allowed) });
    if (REASON_REQUIRED_ACTIONS.includes(action) && String(input.reason ?? '').trim().length < 2) fail(400, 'ACTION_REASON_REQUIRED', `动作 ${ACTION_LABELS[action] ?? action} 必须填写原因`);
    if (action === 'settle') {
      const open = await rows(tx, "SELECT operation_code FROM work_order_operations WHERE work_order_id=? AND status <> 'COMPLETED'", [wo.id]);
      if (open.length) fail(409, 'OPERATIONS_INCOMPLETE', '存在未完成工序，不能转入待结算', { operations: open.map((row) => row.operation_code) });
    }
    const nextStatus = allowed[action];
    const now = utcNow();
    const reason = String(input.reason ?? '').trim() || null;
    if (action === 'short_close') await tx.query('UPDATE work_orders SET short_close_reason=?, updated_at=? WHERE id=?', [reason, now, wo.id]);
    if (action === 'cancel') await tx.query('UPDATE work_orders SET cancel_reason=?, updated_at=? WHERE id=?', [reason, now, wo.id]);
    if (action === 'reject') await tx.query('UPDATE work_orders SET cancel_reason=?, updated_at=? WHERE id=?', [reason, now, wo.id]);
    await tx.query('UPDATE work_orders SET status=?, updated_at=? WHERE id=?', [nextStatus, now, wo.id]);
    await logStatus(tx, wo.id, action, wo.status, nextStatus, { operator: actor?.username, reason });
    return { workOrderId: Number(wo.id), workOrderNo: wo.work_order_no, fromStatus: wo.status, toStatus: nextStatus, action };
  });
}

// ---- 工序派工 ----
export async function dispatchOperation(operationId, input = {}, actor = null) {
  assertWorkOrderPermission(actor, 'dispatch');
  return db.transaction(async (tx) => {
    const operation = await loadOperation(tx, operationId);
    const wo = await loadWorkOrder(tx, operation.work_order_id);
    if (!['RELEASED', 'IN_PROGRESS'].includes(wo.status)) fail(409, 'WORK_ORDER_NOT_EXECUTABLE', `工单状态 ${wo.status} 不允许派工`);
    if (!['PENDING', 'READY'].includes(operation.status)) fail(409, 'OPERATION_NOT_DISPATCHABLE', `工序状态 ${operation.status} 不允许派工`);
    await assertPredecessorCompleted(tx, operation);
    if (input.shiftCode) {
      const shift = String(input.shiftCode).trim().toUpperCase();
      if (!/^[A-Z0-9_-]{1,16}$/.test(shift)) fail(400, 'INVALID_SHIFT_CODE', '班次编码无效');
    }
    const now = utcNow();
    await tx.query(
      `UPDATE work_order_operations SET status='READY', machine_no=?, shift_code=COALESCE(?, shift_code), assignee=?, updated_at=? WHERE id=?`,
      [input.machineNo ? Number(input.machineNo) : operation.machine_no, input.shiftCode ? String(input.shiftCode).trim().toUpperCase() : null, input.assignee ? String(input.assignee).trim() : null, now, operation.id],
    );
    return { operationId: Number(operation.id), workOrderId: Number(wo.id), status: 'READY', machineNo: input.machineNo ? Number(input.machineNo) : (operation.machine_no ? Number(operation.machine_no) : null), assignee: input.assignee ?? operation.assignee ?? null };
  });
}

async function assertPredecessorCompleted(tx, operation) {
  const predecessors = await rows(tx,
    `SELECT id, sequence_no, operation_code, parallel_group FROM work_order_operations WHERE work_order_id=? AND sequence_no < ? AND status <> 'COMPLETED' ORDER BY sequence_no`,
    [operation.work_order_id, operation.sequence_no]);
  for (const predecessor of predecessors) {
    if (operation.parallel_group && predecessor.parallel_group === operation.parallel_group) continue;
    fail(409, 'OPERATION_PREDECESSOR_INCOMPLETE', `前道工序 ${predecessor.operation_code} 尚未完成，不能执行后续工序`, { predecessorOperationId: Number(predecessor.id) });
  }
}

export async function changeOperationStatus(operationId, action, actor = null) {
  assertWorkOrderPermission(actor, action === 'start' ? 'start' : action);
  return db.transaction(async (tx) => {
    const operation = await loadOperation(tx, operationId);
    const wo = await loadWorkOrder(tx, operation.work_order_id);
    if (!['RELEASED', 'IN_PROGRESS'].includes(wo.status)) fail(409, 'WORK_ORDER_NOT_EXECUTABLE', `工单状态 ${wo.status} 不允许工序操作`);
    const now = utcNow();
    if (action === 'start') {
      if (!['PENDING', 'READY', 'PAUSED'].includes(operation.status)) fail(409, 'OPERATION_INVALID_TRANSITION', `工序状态 ${operation.status} 不能开始`);
      await assertPredecessorCompleted(tx, operation);
      await tx.query("UPDATE work_order_operations SET status='IN_PROGRESS', started_at=COALESCE(started_at, ?), updated_at=? WHERE id=?", [now, now, operation.id]);
      if (wo.status === 'RELEASED') {
        await tx.query("UPDATE work_orders SET status='IN_PROGRESS', updated_at=? WHERE id=?", [now, wo.id]);
        await logStatus(tx, wo.id, 'start', wo.status, 'IN_PROGRESS', { operator: actor?.username });
      }
    } else if (action === 'pause') {
      if (operation.status !== 'IN_PROGRESS') fail(409, 'OPERATION_INVALID_TRANSITION', '只有执行中的工序可以暂停');
      await tx.query("UPDATE work_order_operations SET status='PAUSED', updated_at=? WHERE id=?", [now, operation.id]);
    } else if (action === 'resume') {
      if (operation.status !== 'PAUSED') fail(409, 'OPERATION_INVALID_TRANSITION', '只有暂停的工序可以恢复');
      await tx.query("UPDATE work_order_operations SET status='IN_PROGRESS', updated_at=? WHERE id=?", [now, operation.id]);
    } else {
      fail(400, 'INVALID_OPERATION_ACTION', `不支持的工序动作 ${action}`);
    }
    const updated = (await rows(tx, 'SELECT * FROM work_order_operations WHERE id=?', [operation.id]))[0];
    return { operationId: Number(operation.id), status: updated.status, startedAt: updated.started_at };
  });
}

// ---- 迭代三：现场报工（数量勾稽、超量拦截、幂等、人工/制费入账、末道工序反冲领料） ----
export async function reportOperation(operationId, input = {}, actor = null) {
  assertWorkOrderPermission(actor, 'report');
  const idempotencyKey = input.idempotencyKey ? String(input.idempotencyKey).trim() : null;
  return db.transaction(async (tx) => {
    if (idempotencyKey) {
      const existing = await rows(tx, 'SELECT report_no, work_order_id, qualified_quantity, scrap_quantity, rework_quantity, input_quantity FROM work_order_reports WHERE idempotency_key=?', [idempotencyKey]);
      if (existing.length) {
        return { duplicate: true, reportNo: existing[0].report_no, workOrderId: Number(existing[0].work_order_id), inputQuantity: Number(existing[0].input_quantity), qualifiedQuantity: Number(existing[0].qualified_quantity), scrapQuantity: Number(existing[0].scrap_quantity), reworkQuantity: Number(existing[0].rework_quantity) };
      }
    }
    const operation = await loadOperation(tx, operationId);
    const wo = await loadWorkOrder(tx, operation.work_order_id);
    if (TERMINAL_STATUSES.includes(wo.status)) fail(409, 'WORK_ORDER_NOT_EXECUTABLE', '工单已结案、取消、拒绝或短关，不能报工');
    if (wo.status === 'PAUSED') fail(409, 'WORK_ORDER_PAUSED', '工单已暂停，恢复后才能报工');
    if (wo.status === 'QUALITY_HOLD') fail(409, 'WORK_ORDER_QUALITY_HOLD', '工单质量暂停中，质量处置完成后才能报工');
    if (!['RELEASED', 'IN_PROGRESS'].includes(wo.status)) fail(409, 'WORK_ORDER_NOT_EXECUTABLE', `工单状态 ${wo.status} 不允许报工`);
    if (operation.status === 'COMPLETED') fail(409, 'OPERATION_ALREADY_COMPLETED', '工序已完成，不能重复报工');
    if (operation.status === 'PENDING') fail(409, 'OPERATION_NOT_DISPATCHED', '工序尚未派工，请先派工后报工');
    await assertPredecessorCompleted(tx, operation);
    const qualified = roundQuantity(input.qualifiedQuantity ?? 0);
    const scrap = roundQuantity(input.scrapQuantity ?? 0);
    const rework = roundQuantity(input.reworkQuantity ?? 0);
    const wip = roundQuantity(input.wipQuantity ?? 0);
    for (const [label, value] of [['合格数量', qualified], ['废品数量', scrap], ['返工数量', rework], ['在制数量', wip]]) {
      if (!(value >= 0)) fail(400, 'INVALID_QUANTITY', `${label}不能为负数`);
    }
    const inputQuantity = roundQuantity(input.inputQuantity ?? qualified + scrap + rework + wip);
    if (!(inputQuantity > 0)) fail(400, 'INVALID_QUANTITY', '报工投入数量必须大于零');
    if (roundQuantity(qualified + scrap + rework + wip) !== inputQuantity) {
      fail(400, 'REPORT_QUANTITY_MISMATCH', `报工数量勾稽不平衡：合格 ${qualified} + 废品 ${scrap} + 返工 ${rework} + 在制 ${wip} 必须等于投入 ${inputQuantity}`);
    }
    const opTotals = await rows(tx, `SELECT COALESCE(SUM(qualified_quantity),0) AS qualified, COALESCE(SUM(scrap_quantity),0) AS scrap, COALESCE(SUM(rework_quantity),0) AS rework, COALESCE(SUM(wip_quantity),0) AS wip
      FROM work_order_reports WHERE operation_id=?`, [operation.id]);
    const cumulativeQualified = roundQuantity(Number(opTotals[0].qualified) + qualified);
    const cumulativeTotal = roundQuantity(Number(opTotals[0].qualified) + Number(opTotals[0].scrap) + Number(opTotals[0].rework) + Number(opTotals[0].wip) + inputQuantity);
    if (cumulativeTotal > Number(wo.planned_quantity) + EPSILON) {
      fail(409, 'REPORT_OVER_PLAN', `累计报工 ${cumulativeTotal} 超过工单计划数量 ${Number(wo.planned_quantity)}（剩余 ${roundQuantity(Number(wo.planned_quantity) - cumulativeTotal + inputQuantity)}）`);
    }
    const reportDate = input.reportDate ?? utcDate();
    assertIsoDate(reportDate, 'INVALID_REPORT_DATE', '报工日期');
    let downtimeCode = null;
    let downtimeMinutes = 0;
    if (input.downtimeCode) {
      downtimeCode = String(input.downtimeCode).trim();
      if (downtimeCode.length > 24) fail(400, 'INVALID_DOWNTIME_CODE', '停机原因编码过长');
      downtimeMinutes = roundQuantity(input.downtimeMinutes ?? 0);
      if (!(downtimeMinutes > 0)) fail(400, 'INVALID_DOWNTIME_MINUTES', '记录停机原因时必须填写停机时长');
    }
    const routingSnapshot = JSON.parse(wo.routing_snapshot).operations.find((op) => op.sequenceNo === Number(operation.sequence_no)) ?? {};
    const laborMinutes = input.laborMinutes !== undefined ? roundQuantity(input.laborMinutes) : roundQuantity(Number(routingSnapshot.standardMinutesPerUnit ?? 0) * inputQuantity);
    const machineMinutes = input.machineMinutes !== undefined ? roundQuantity(input.machineMinutes) : laborMinutes;
    if (!(laborMinutes >= 0) || !(machineMinutes >= 0)) fail(400, 'INVALID_LABOR_MINUTES', '报工工时不能为负数');
    const workCenter = (await rows(tx, 'SELECT * FROM work_centers WHERE id=?', [operation.work_center_id]))[0];
    const laborCost = Math.round(laborMinutes / 60 * Number(workCenter?.labor_rate_cents_per_hour ?? 0));
    const overheadCost = Math.round(machineMinutes / 60 * Number(workCenter?.overhead_rate_cents_per_hour ?? 0));
    const totalCost = laborCost + overheadCost;
    let voucher = null;
    if (totalCost > 0) {
      const woDimension = [{ type: 'WORK_ORDER', id: Number(wo.id), code: wo.work_order_no, name: `工单 ${wo.work_order_no}` }];
      const costCenterDimension = (await rows(tx, 'SELECT id, cost_center_code, cost_center_name FROM cost_centers WHERE id=?', [workCenter.cost_center_id]))[0];
      if (costCenterDimension) woDimension.push({ type: 'COST_CENTER', id: Number(costCenterDimension.id), code: costCenterDimension.cost_center_code, name: costCenterDimension.cost_center_name });
      const journalLines = [
        { line_no: 1, account_code: '5002', account_name: '生产订单在制成本', side: 'DEBIT', amountCents: totalCost, dimensions: woDimension },
        { line_no: 2, account_code: '5201', account_name: '作业活动分摊', side: 'CREDIT', amountCents: laborCost, dimensions: woDimension },
        { line_no: 3, account_code: '6201', account_name: '制造费用', side: 'CREDIT', amountCents: overheadCost, dimensions: woDimension },
      ].filter((line) => line.amountCents > 0);
      voucher = await postJournal(tx, {
        eventType: 'PRODUCTION_ACTIVITY', sourceType: 'WORK_ORDER_OPERATION', sourceId: numericSourceId(), amountCents: totalCost,
        summary: `工单报工 ${wo.work_order_no} / ${operation.operation_name}`, date: reportDate, journalLines,
      });
    }
    const reportNo = documentNo('WOR');
    const now = utcNow();
    const reportRow = await tx.query(
      `INSERT INTO work_order_reports (report_no, work_order_id, operation_id, report_date, reported_by, input_quantity, qualified_quantity, scrap_quantity, rework_quantity, wip_quantity,
        labor_minutes, machine_minutes, downtime_code, downtime_minutes, note, idempotency_key, voucher_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [reportNo, wo.id, operation.id, reportDate, actor?.username ?? null, inputQuantity, qualified, scrap, rework, wip,
        laborMinutes, machineMinutes, downtimeCode, downtimeMinutes, input.note ? String(input.note).slice(0, 255) : null, idempotencyKey, voucher?.id ?? null, now],
    );
    await tx.query('UPDATE work_order_costs SET labor_cents=labor_cents+?, overhead_cents=overhead_cents+?, updated_at=? WHERE work_order_id=?', [laborCost, overheadCost, now, wo.id]);
    const nextOpStatus = cumulativeTotal >= Number(wo.planned_quantity) - EPSILON ? 'COMPLETED' : 'IN_PROGRESS';
    await tx.query(
      `UPDATE work_order_operations SET status=CASE WHEN ?='COMPLETED' THEN 'COMPLETED' ELSE status END, completed_at=CASE WHEN ?='COMPLETED' THEN ? ELSE completed_at END, updated_at=? WHERE id=?`,
      [nextOpStatus, nextOpStatus, now, now, operation.id],
    );
    if (wo.status === 'RELEASED') {
      await tx.query("UPDATE work_orders SET status='IN_PROGRESS', updated_at=? WHERE id=?", [now, wo.id]);
      await logStatus(tx, wo.id, 'start', wo.status, 'IN_PROGRESS', { operator: actor?.username });
    }
    const backflush = await backflushWorkOrderComponents(tx, wo, operation);
    return {
      reportId: Number(reportRow.insertId), reportNo, duplicate: false, operationId: Number(operation.id), workOrderId: Number(wo.id),
      inputQuantity, qualifiedQuantity: qualified, scrapQuantity: scrap, reworkQuantity: rework, wipQuantity: wip,
      laborCostCents: laborCost, overheadCostCents: overheadCost, voucherNo: voucher?.voucher_no ?? null,
      operationStatus: nextOpStatus, backflush,
    };
  });
}

async function backflushWorkOrderComponents(tx, wo, operation) {
  const lastSequence = Number((await rows(tx, 'SELECT MAX(sequence_no) AS seq FROM work_order_operations WHERE work_order_id=?', [wo.id]))[0].seq ?? 0);
  if (Number(operation.sequence_no) !== lastSequence) return { triggered: false, issued: [] };
  const components = await rows(tx, 'SELECT * FROM work_order_components WHERE work_order_id=? AND backflush_flag=1', [wo.id]);
  if (!components.length) return { triggered: false, issued: [] };
  const lastOp = (await rows(tx, 'SELECT id FROM work_order_operations WHERE work_order_id=? AND sequence_no=?', [wo.id, lastSequence]))[0];
  const outputTotals = await rows(tx, 'SELECT COALESCE(SUM(qualified_quantity),0) AS qualified FROM work_order_reports WHERE operation_id=?', [lastOp.id]);
  const driverQuantity = roundQuantity(Number(outputTotals[0].qualified));
  if (!(driverQuantity > 0)) return { triggered: false, issued: [] };
  const issued = [];
  const snapshotLines = JSON.parse(wo.bom_snapshot).lines;
  for (const component of components) {
    const perUnit = Number(snapshotLines.find((line) => Number(line.itemId) === Number(component.item_id))?.quantityPerUnit ?? 0);
    const target = roundQuantity(perUnit * driverQuantity);
    const netIssued = await netIssuedQuantity(tx, wo.id, component.item_id);
    const delta = roundQuantity(target - netIssued);
    if (delta <= EPSILON) continue;
    issued.push(await issueWorkOrderComponent(tx, wo, component, delta, 'BACKFLUSH'));
  }
  return { triggered: issued.length > 0, issued };
}

async function netIssuedQuantity(tx, workOrderId, itemId) {
  const result = await rows(tx, `SELECT COALESCE(SUM(CASE WHEN movement_type IN ('ISSUE','BACKFLUSH') THEN quantity ELSE -quantity END), 0) AS quantity
    FROM work_order_issues WHERE work_order_id=? AND item_id=?`, [workOrderId, itemId]);
  return roundQuantity(Number(result[0]?.quantity ?? 0));
}

async function issueWorkOrderComponent(tx, wo, component, quantity, sourceType) {
  const balance = await getStockBalance(tx, component.item_id, wo.warehouse_id);
  if (balance.quantity + EPSILON < quantity) {
    fail(409, 'INSUFFICIENT_STOCK', `物料 ${component.item_id} 可用库存不足，不能完成工单领料`);
  }
  const unitCost = balance.averageCostCents;
  const amount = Math.round(quantity * unitCost);
  const now = utcNow();
  const issueRow = await tx.query(
    `INSERT INTO work_order_issues (work_order_id, component_id, item_id, movement_type, quantity, unit_cost_cents, amount_cents, issue_date, operator, source_type, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [wo.id, component.id, component.item_id, sourceType, quantity, unitCost, amount, utcDate(), null, sourceType, now],
  );
  await applyInventory(tx, {
    eventType: 'PRODUCTION_ISSUE', itemId: component.item_id, warehouseId: wo.warehouse_id, quantityDelta: -quantity,
    unitCostCents: unitCost, sourceType: 'WORK_ORDER_ISSUE', sourceId: issueRow.insertId,
    journalEventType: 'PRODUCTION_ISSUE', summary: `工单领料 ${wo.work_order_no}`,
    dimensions: [{ type: 'WORK_ORDER', id: Number(wo.id), code: wo.work_order_no, name: `工单 ${wo.work_order_no}` }],
  });
  if (sourceType === 'BACKFLUSH') {
    await tx.query('UPDATE work_order_components SET issued_quantity=issued_quantity+?, updated_at=? WHERE id=?', [quantity, now, component.id]);
  }
  await tx.query('UPDATE work_order_costs SET material_cents=material_cents+?, updated_at=? WHERE work_order_id=?', [amount, now, wo.id]);
  return { itemId: Number(component.item_id), quantity, unitCostCents: unitCost, amountCents: amount, movementType: sourceType };
}

// ---- 领料 / 补料 / 退料 ----
export async function issueWorkOrderMaterial(workOrderId, input = {}, actor = null) {
  assertWorkOrderPermission(actor, 'issue');
  return db.transaction(async (tx) => {
    const wo = await loadWorkOrder(tx, workOrderId);
    if (TERMINAL_STATUSES.includes(wo.status)) fail(409, 'WORK_ORDER_NOT_EXECUTABLE', '工单已结案、取消、拒绝或短关，不能领料');
    if (!['RELEASED', 'IN_PROGRESS', 'PAUSED', 'PENDING_SETTLE'].includes(wo.status)) fail(409, 'WORK_ORDER_NOT_EXECUTABLE', `工单状态 ${wo.status} 不允许领料`);
    const lines = Array.isArray(input.lines) ? input.lines : [];
    if (!lines.length) fail(400, 'INVALID_ISSUE_LINES', '领料明细不能为空');
    if (new Set(lines.map((line) => Number(line.itemId))).size !== lines.length) fail(400, 'DUPLICATE_ISSUE_ITEM', '同一物料不能在一次领料中重复填写');
    const issueDate = input.issueDate ?? utcDate();
    assertIsoDate(issueDate, 'INVALID_ISSUE_DATE', '领料日期');
    const issued = [];
    let totalAmount = 0;
    for (const line of lines) {
      const component = (await rows(tx, 'SELECT * FROM work_order_components WHERE work_order_id=? AND item_id=?', [wo.id, Number(line.itemId)]))[0];
      if (!component) fail(400, 'ITEM_NOT_IN_WORK_ORDER', `物料 ${line.itemId} 不在工单物料需求中`);
      const quantity = roundQuantity(line.quantity);
      if (!(quantity > 0)) fail(400, 'INVALID_QUANTITY', '领料数量必须大于零');
      const snapshotLine = JSON.parse(wo.bom_snapshot).lines.find((entry) => Number(entry.itemId) === Number(line.itemId));
      const required = roundQuantity(snapshotLine?.requiredQuantity ?? component.required_quantity);
      const netIssued = await netIssuedQuantity(tx, wo.id, component.item_id);
      if (netIssued + quantity > required + EPSILON) {
        fail(409, 'ISSUE_OVER_REQUIRED', `物料 ${component.item_id} 领料数量超过工单需求量（已领 ${netIssued}，需求 ${required}）`, { requiredQuantity: required, issuedQuantity: netIssued });
      }
      const result = await issueWorkOrderComponent(tx, wo, component, quantity, 'ISSUE');
      result.issueDate = issueDate;
      issued.push(result);
      totalAmount += result.amountCents;
      await tx.query('UPDATE work_order_components SET issued_quantity=issued_quantity+?, updated_at=? WHERE id=?', [quantity, utcNow(), component.id]);
    }
    return { workOrderId: Number(wo.id), workOrderNo: wo.work_order_no, issuedCents: totalAmount, issued };
  });
}

export async function returnWorkOrderMaterial(workOrderId, input = {}, actor = null) {
  assertWorkOrderPermission(actor, 'return');
  return db.transaction(async (tx) => {
    const wo = await loadWorkOrder(tx, workOrderId);
    if (TERMINAL_STATUSES.includes(wo.status)) fail(409, 'WORK_ORDER_NOT_EXECUTABLE', '工单已结案、取消、拒绝或短关，不能退料');
    if (!['RELEASED', 'IN_PROGRESS', 'PAUSED', 'PENDING_SETTLE'].includes(wo.status)) fail(409, 'WORK_ORDER_NOT_EXECUTABLE', `工单状态 ${wo.status} 不允许退料`);
    const lines = Array.isArray(input.lines) ? input.lines : [];
    if (!lines.length) fail(400, 'INVALID_RETURN_LINES', '退料明细不能为空');
    const returnDate = input.returnDate ?? utcDate();
    assertIsoDate(returnDate, 'INVALID_RETURN_DATE', '退料日期');
    const returned = [];
    let totalAmount = 0;
    for (const line of lines) {
      const component = (await rows(tx, 'SELECT * FROM work_order_components WHERE work_order_id=? AND item_id=?', [wo.id, Number(line.itemId)]))[0];
      if (!component) fail(400, 'ITEM_NOT_IN_WORK_ORDER', `物料 ${line.itemId} 不在工单物料需求中`);
      const quantity = roundQuantity(line.quantity);
      if (!(quantity > 0)) fail(400, 'INVALID_QUANTITY', '退料数量必须大于零');
      const netIssued = await netIssuedQuantity(tx, wo.id, component.item_id);
      if (netIssued + EPSILON < quantity) fail(409, 'RETURN_OVER_ISSUED', `物料 ${component.item_id} 退料数量超过已领未退数量（可退 ${Math.max(0, netIssued)}）`);
      const balance = await getStockBalance(tx, component.item_id, wo.warehouse_id);
      const amount = Math.round(quantity * balance.averageCostCents);
      const now = utcNow();
      const returnRow = await tx.query(
        `INSERT INTO work_order_issues (work_order_id, component_id, item_id, movement_type, quantity, unit_cost_cents, amount_cents, issue_date, operator, source_type, created_at)
         VALUES (?, ?, ?, 'RETURN', ?, ?, ?, ?, ?, 'MANUAL', ?)`,
        [wo.id, component.id, component.item_id, quantity, balance.averageCostCents, amount, returnDate, actor?.username ?? null, now],
      );
      await applyInventory(tx, {
        eventType: 'PRODUCTION_RETURN', itemId: component.item_id, warehouseId: wo.warehouse_id, quantityDelta: quantity,
        unitCostCents: balance.averageCostCents, sourceType: 'WORK_ORDER_ISSUE', sourceId: returnRow.insertId,
        journalEventType: 'PRODUCTION_RETURN', summary: `工单退料 ${wo.work_order_no}`,
        dimensions: [{ type: 'WORK_ORDER', id: Number(wo.id), code: wo.work_order_no, name: `工单 ${wo.work_order_no}` }],
      });
      await tx.query('UPDATE work_order_components SET returned_quantity=returned_quantity+?, updated_at=? WHERE id=?', [quantity, now, component.id]);
      await tx.query('UPDATE work_order_costs SET material_cents=CASE WHEN material_cents-? > 0 THEN material_cents-? ELSE 0 END, updated_at=? WHERE work_order_id=?', [amount, amount, now, wo.id]);
      totalAmount += amount;
      returned.push({ itemId: Number(component.item_id), quantity, unitCostCents: balance.averageCostCents, amountCents: amount });
    }
    return { workOrderId: Number(wo.id), workOrderNo: wo.work_order_no, returnedCents: totalAmount, returned };
  });
}

// ---- 迭代四：工单检验与处置（返工 / 报废 / 让步接收 / 退回） ----
export async function createWorkOrderInspection(workOrderId, input = {}, actor = null) {
  assertWorkOrderPermission(actor, 'inspect');
  return db.transaction(async (tx) => {
    const wo = await loadWorkOrder(tx, workOrderId);
    if (TERMINAL_STATUSES.includes(wo.status)) fail(409, 'WORK_ORDER_NOT_EXECUTABLE', '工单已结案、取消、拒绝或短关，不能创建检验');
    if (!['RELEASED', 'IN_PROGRESS', 'PAUSED', 'PENDING_SETTLE'].includes(wo.status)) fail(409, 'WORK_ORDER_NOT_EXECUTABLE', `工单状态 ${wo.status} 不允许创建检验`);
    const quantity = roundQuantity(input.quantity);
    if (!(quantity > 0)) fail(400, 'INVALID_QUANTITY', '检验数量必须大于零');
    if (input.operationId) {
      const operation = await rows(tx, 'SELECT id FROM work_order_operations WHERE id=? AND work_order_id=?', [Number(input.operationId), wo.id]);
      if (!operation.length) fail(400, 'OPERATION_NOT_FOUND', '工序不存在或不属于该工单');
    }
    const lot = await createInspectionLot(tx, { itemId: wo.item_id, warehouseId: wo.warehouse_id, quantity, sourceType: 'WORK_ORDER', sourceId: wo.id, date: input.date ?? utcDate() });
    return { lotId: lot.id, lotNo: lot.lotNo, planId: lot.planId, planVersion: lot.planVersion, workOrderId: Number(wo.id), quantity };
  });
}

export async function decideWorkOrderDisposition(workOrderId, input = {}, actor = null) {
  assertWorkOrderPermission(actor, 'disposition');
  return db.transaction(async (tx) => {
    const wo = await loadWorkOrder(tx, workOrderId);
    if (TERMINAL_STATUSES.includes(wo.status)) fail(409, 'WORK_ORDER_NOT_EXECUTABLE', '工单已结案、取消、拒绝或短关，不能做质量处置');
    const dispositionType = String(input.dispositionType ?? '').trim().toUpperCase();
    if (!DISPOSITION_TYPES.includes(dispositionType)) fail(400, 'INVALID_DISPOSITION_TYPE', `处置类型必须是 ${DISPOSITION_TYPES.join(' / ')}`);
    const reason = String(input.reason ?? '').trim();
    if (reason.length < 2) fail(400, 'DISPOSITION_REASON_REQUIRED', '质量处置必须填写处置原因');
    const quantity = roundQuantity(input.quantity);
    if (!(quantity > 0)) fail(400, 'INVALID_QUANTITY', '处置数量必须大于零');
    if (quantity > Number(wo.planned_quantity) + EPSILON) fail(409, 'DISPOSITION_OVER_QUANTITY', `处置数量 ${quantity} 超过工单计划数量 ${Number(wo.planned_quantity)}`);
    let operationId = input.operationId ? Number(input.operationId) : null;
    if (input.lotId) {
      const lot = (await rows(tx, 'SELECT id, lot_no, quantity FROM inspection_lots WHERE id=? AND source_type=? AND source_id=?', [Number(input.lotId), 'WORK_ORDER', wo.id]))[0];
      if (!lot) fail(400, 'LOT_NOT_IN_WORK_ORDER', '检验批不存在或不属于该工单');
    }
    if (dispositionType === 'RETURN') {
      if (!operationId) fail(400, 'DISPOSITION_OPERATION_REQUIRED', '退回处置必须指定退回的工序');
      const operation = await rows(tx, 'SELECT id, operation_code, status FROM work_order_operations WHERE id=? AND work_order_id=?', [operationId, wo.id]);
      if (!operation.length) fail(400, 'OPERATION_NOT_FOUND', '退回工序不存在或不属于该工单');
    }
    const now = utcNow();
    let reworkWorkOrderId = null;
    let reworkWorkOrderNo = null;
    if (dispositionType === 'REWORK') {
      const child = await createChildWorkOrder(tx, { parent: wo, plannedQuantity: quantity, sourceType: 'REWORK', actor });
      reworkWorkOrderId = Number(child.id);
      reworkWorkOrderNo = child.work_order_no;
    }
    if (dispositionType === 'SCRAP') {
      const item = (await rows(tx, 'SELECT standard_cost_cents FROM items WHERE id=?', [wo.item_id]))[0];
      const scrapAmount = Math.round(quantity * Number(item?.standard_cost_cents ?? 0));
      await tx.query('UPDATE work_order_costs SET scrap_cents=scrap_cents+?, updated_at=? WHERE work_order_id=?', [scrapAmount, now, wo.id]);
    }
    const dispositionRow = await tx.query(
      `INSERT INTO work_order_dispositions (work_order_id, lot_id, operation_id, disposition_type, quantity, reason, decided_by, decided_at, rework_work_order_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [wo.id, input.lotId ? Number(input.lotId) : null, operationId, dispositionType, quantity, reason, actor?.username ?? null, now, reworkWorkOrderId, now],
    );
    if (wo.status === 'IN_PROGRESS' && (dispositionType === 'SCRAP' || dispositionType === 'REWORK') && input.holdWorkOrder) {
      await tx.query("UPDATE work_orders SET status='QUALITY_HOLD', updated_at=? WHERE id=?", [now, wo.id]);
      await logStatus(tx, wo.id, 'hold', wo.status, 'QUALITY_HOLD', { operator: actor?.username, reason: `质量处置 ${dispositionType}` });
    }
    return {
      dispositionId: Number(dispositionRow.insertId), workOrderId: Number(wo.id), dispositionType, quantity, reason,
      lotId: input.lotId ? Number(input.lotId) : null, reworkWorkOrderId, reworkWorkOrderNo,
      workOrderStatus: (await rows(tx, 'SELECT status FROM work_orders WHERE id=?', [wo.id]))[0]?.status ?? wo.status,
    };
  });
}

export async function listWorkOrderDispositions(workOrderId) {
  return (await db.query(
    `SELECT d.*, r.work_order_no AS rework_work_order_no, l.lot_no FROM work_order_dispositions d
     LEFT JOIN work_orders r ON r.id=d.rework_work_order_id LEFT JOIN inspection_lots l ON l.id=d.lot_id
     WHERE d.work_order_id=? ORDER BY d.id DESC`, [workOrderId])).rows;
}

// ---- 迭代五：完工入库（部分完工 / 最终完工与数量勾稽） ----
export async function createWorkOrderReceipt(workOrderId, input = {}, actor = null) {
  assertWorkOrderPermission(actor, 'receipt');
  return db.transaction(async (tx) => {
    const wo = await loadWorkOrder(tx, workOrderId);
    if (TERMINAL_STATUSES.includes(wo.status)) fail(409, 'WORK_ORDER_NOT_EXECUTABLE', '工单已结案、取消、拒绝或短关，不能完工入库');
    if (!['RELEASED', 'IN_PROGRESS', 'PAUSED', 'PENDING_SETTLE'].includes(wo.status)) fail(409, 'WORK_ORDER_NOT_EXECUTABLE', `工单状态 ${wo.status} 不允许完工入库`);
    const quantity = roundQuantity(input.quantity);
    if (!(quantity > 0)) fail(400, 'INVALID_QUANTITY', '完工入库数量必须大于零');
    const output = await workOrderOutputSummary(tx, wo);
    if (quantity > output.receivableQuantity + EPSILON) {
      fail(409, 'RECEIPT_OVER_OUTPUT', `完工入库数量超过可入库数量（合格产出 ${output.outputQuantity}，报废处置 ${output.scrapDispositionQuantity}，退回 ${output.returnDispositionQuantity}，让步 ${output.concessionQuantity}，已入库 ${output.receivedQuantity}，剩余可入库 ${output.receivableQuantity}）`, output);
    }
    const item = (await rows(tx, 'SELECT standard_cost_cents, inspection_required FROM items WHERE id=?', [wo.item_id]))[0];
    const unitCost = Number(item?.standard_cost_cents ?? 0);
    const amount = Math.round(quantity * unitCost);
    const receiptDate = input.receiptDate ?? utcDate();
    assertIsoDate(receiptDate, 'INVALID_RECEIPT_DATE', '完工入库日期');
    const woDimension = [{ type: 'WORK_ORDER', id: Number(wo.id), code: wo.work_order_no, name: `工单 ${wo.work_order_no}` }];
    const inventory = await applyInventory(tx, {
      eventType: 'PRODUCTION_RECEIPT', itemId: wo.item_id, warehouseId: wo.warehouse_id, quantityDelta: quantity,
      unitCostCents: unitCost, stockStatus: Number(item?.inspection_required ?? 0) === 1 ? 'QUALITY' : 'UNRESTRICTED',
      sourceType: 'WORK_ORDER_RECEIPT', sourceId: wo.id, journalEventType: 'PRODUCTION_RECEIPT', journalAmountCents: amount,
      summary: `工单完工入库 ${wo.work_order_no}`, dimensions: woDimension, companyId: Number(wo.company_id ?? 1),
    });
    const receiptNo = documentNo('WORC');
    const now = utcNow();
    const receiptRow = await tx.query(
      `INSERT INTO work_order_receipts (receipt_no, work_order_id, quantity, receipt_date, unit_cost_cents, amount_cents, stock_status, voucher_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [receiptNo, wo.id, quantity, receiptDate, unitCost, amount, Number(item?.inspection_required ?? 0) === 1 ? 'QUALITY' : 'UNRESTRICTED', inventory.journal?.id ?? null, now],
    );
    await tx.query('UPDATE work_order_costs SET receipt_value_cents=receipt_value_cents+?, updated_at=? WHERE work_order_id=?', [amount, now, wo.id]);
    const after = await workOrderOutputSummary(tx, wo);
    let status = wo.status;
    if (after.receivableQuantity <= EPSILON) {
      const openOps = await rows(tx, "SELECT id FROM work_order_operations WHERE work_order_id=? AND status <> 'COMPLETED'", [wo.id]);
      if (!openOps.length) {
        await tx.query("UPDATE work_orders SET status='PENDING_SETTLE', updated_at=? WHERE id=?", [now, wo.id]);
        if (wo.status !== 'PENDING_SETTLE') await logStatus(tx, wo.id, 'settle', wo.status, 'PENDING_SETTLE', { operator: actor?.username, reason: '完工数量全部入库' });
        status = 'PENDING_SETTLE';
      }
    }
    return {
      receiptId: Number(receiptRow.insertId), receiptNo, workOrderId: Number(wo.id), quantity, unitCostCents: unitCost, amountCents: amount,
      stockStatus: inventory.quantity !== undefined ? (Number(item?.inspection_required ?? 0) === 1 ? 'QUALITY' : 'UNRESTRICTED') : 'UNRESTRICTED',
      voucherNo: inventory.journal?.voucher_no ?? null, workOrderStatus: status, remainingReceivableQuantity: after.receivableQuantity,
    };
  });
}

async function workOrderOutputSummary(tx, wo) {
  const lastSequence = Number((await rows(tx, 'SELECT MAX(sequence_no) AS seq FROM work_order_operations WHERE work_order_id=?', [wo.id]))[0].seq ?? 0);
  let outputQuantity = 0;
  if (lastSequence > 0) {
    const lastOp = (await rows(tx, 'SELECT id FROM work_order_operations WHERE work_order_id=? AND sequence_no=?', [wo.id, lastSequence]))[0];
    if (lastOp) {
      outputQuantity = roundQuantity(Number((await rows(tx, 'SELECT COALESCE(SUM(qualified_quantity),0) AS qty FROM work_order_reports WHERE operation_id=?', [lastOp.id]))[0].qty));
    }
  }
  const dispositionTotals = await rows(tx,
    `SELECT disposition_type, COALESCE(SUM(quantity),0) AS qty FROM work_order_dispositions WHERE work_order_id=? GROUP BY disposition_type`, [wo.id]);
  const byType = Object.fromEntries(dispositionTotals.map((row) => [row.disposition_type, roundQuantity(Number(row.qty))]));
  const receivedQuantity = roundQuantity(Number((await rows(tx, 'SELECT COALESCE(SUM(quantity),0) AS qty FROM work_order_receipts WHERE work_order_id=?', [wo.id]))[0].qty));
  const scrapDispositionQuantity = byType.SCRAP ?? 0;
  const returnDispositionQuantity = byType.RETURN ?? 0;
  const concessionQuantity = byType.CONCESSION ?? 0;
  const reworkDispositionQuantity = byType.REWORK ?? 0;
  const receivableQuantity = roundQuantity(outputQuantity - scrapDispositionQuantity - returnDispositionQuantity + concessionQuantity - receivedQuantity);
  return { outputQuantity, scrapDispositionQuantity, returnDispositionQuantity, concessionQuantity, reworkDispositionQuantity, receivedQuantity, receivableQuantity: Math.max(0, receivableQuantity) };
}

// ---- 迭代五：结案检查与成本结转 ----
export async function settleWorkOrder(workOrderId, actor = null) {
  assertWorkOrderPermission(actor, 'close');
  return db.transaction(async (tx) => {
    const wo = await loadWorkOrder(tx, workOrderId);
    if (TERMINAL_STATUSES.includes(wo.status)) fail(409, 'WORK_ORDER_INVALID_STATUS', `工单当前状态 ${wo.status}，不能重复结案`);
    const blockers = [];
    const openOps = await rows(tx, "SELECT operation_code, operation_name, status FROM work_order_operations WHERE work_order_id=? AND status <> 'COMPLETED'", [wo.id]);
    if (openOps.length) blockers.push({ code: 'OPERATIONS_INCOMPLETE', message: '存在未完成工序', operations: openOps.map((row) => ({ code: row.operation_code, name: row.operation_name, status: row.status })) });
    const openLots = await rows(tx, "SELECT lot_no, status FROM inspection_lots WHERE source_type='WORK_ORDER' AND source_id=? AND status IN ('RESULTS_PENDING','UD_PENDING')", [wo.id]);
    if (openLots.length) blockers.push({ code: 'QUALITY_TASKS_OPEN', message: '存在未完成检验批', lots: openLots.map((row) => ({ lotNo: row.lot_no, status: row.status })) });
    const components = await rows(tx, 'SELECT c.item_id, i.code AS item_code, c.required_quantity, c.issued_quantity, c.returned_quantity FROM work_order_components c JOIN items i ON i.id=c.item_id WHERE c.work_order_id=?', [wo.id]);
    const materialShortfalls = [];
    for (const component of components) {
      const netIssued = roundQuantity(Number(component.issued_quantity) - Number(component.returned_quantity));
      if (netIssued + EPSILON < Number(component.required_quantity)) {
        materialShortfalls.push({ itemId: Number(component.item_id), itemCode: component.item_code, requiredQuantity: Number(component.required_quantity), netIssuedQuantity: netIssued, shortfallQuantity: roundQuantity(Number(component.required_quantity) - netIssued) });
      }
    }
    if (materialShortfalls.length) blockers.push({ code: 'MATERIAL_SHORTFALL', message: '存在未清材料（领料未达 BOM 需求）', components: materialShortfalls });
    const output = await workOrderOutputSummary(tx, wo);
    const quantityGap = roundQuantity(Number(wo.planned_quantity) - output.receivedQuantity - output.scrapDispositionQuantity - output.returnDispositionQuantity - output.reworkDispositionQuantity);
    if (quantityGap > EPSILON) {
      blockers.push({ code: 'QUANTITY_VARIANCE', message: `存在未处理数量差异：计划 ${Number(wo.planned_quantity)}，已入库 ${output.receivedQuantity}，报废 ${output.scrapDispositionQuantity}，退回 ${output.returnDispositionQuantity}，差异 ${quantityGap}` });
    }
    if (blockers.length) fail(409, 'WORK_ORDER_CLOSE_BLOCKED', '工单未满足结案条件，存在阻塞项', { blockers });
    const costs = await ensureCostsRow(tx, wo.id);
    const issueTotals = await rows(tx, `SELECT COALESCE(SUM(CASE WHEN movement_type IN ('ISSUE','BACKFLUSH') THEN amount_cents ELSE -amount_cents END),0) AS amount FROM work_order_issues WHERE work_order_id=?`, [wo.id]);
    const materialCents = Math.max(0, Math.round(Number(issueTotals[0].amount)));
    const childCosts = await rows(tx, `SELECT COALESCE(SUM(material_cents+labor_cents+overhead_cents),0) AS amount FROM work_order_costs WHERE work_order_id IN (SELECT id FROM work_orders WHERE parent_work_order_id=? AND source_type='REWORK')`, [wo.id]);
    const reworkCents = Math.round(Number(childCosts[0].amount));
    const dispositionTotals = await rows(tx, `SELECT disposition_type, COALESCE(SUM(quantity),0) AS qty FROM work_order_dispositions WHERE work_order_id=? GROUP BY disposition_type`, [wo.id]);
    const scrapQty = roundQuantity(Number(dispositionTotals.find((row) => row.disposition_type === 'SCRAP')?.qty ?? 0));
    const item = (await rows(tx, 'SELECT standard_cost_cents FROM items WHERE id=?', [wo.item_id]))[0];
    const scrapCents = Math.round(scrapQty * Number(item?.standard_cost_cents ?? 0));
    const totalCostCents = materialCents + Number(costs.labor_cents) + Number(costs.overhead_cents) + reworkCents;
    // WIP = 实际总成本 − 已按标准成本入库结转部分；结转差异以 5002 清零为准：差异 > 0 借 5002 / 贷 5101（贷差冲回），< 0 借 5101 / 贷 5002（借差计入）
    const wipCents = Math.max(0, totalCostCents - Number(costs.receipt_value_cents));
    const varianceCents = Number(costs.receipt_value_cents) - totalCostCents;
    let closeVoucher = null;
    if (varianceCents !== 0) {
      const woDimension = [{ type: 'WORK_ORDER', id: Number(wo.id), code: wo.work_order_no, name: `工单 ${wo.work_order_no}` }];
      const absVariance = Math.abs(varianceCents);
      const journalLines = varianceCents > 0
        ? [
          { line_no: 1, account_code: '5002', account_name: '生产订单在制成本', side: 'DEBIT', amountCents: absVariance, dimensions: woDimension },
          { line_no: 2, account_code: '5101', account_name: '生产订单差异', side: 'CREDIT', amountCents: absVariance, dimensions: woDimension },
        ]
        : [
          { line_no: 1, account_code: '5101', account_name: '生产订单差异', side: 'DEBIT', amountCents: absVariance, dimensions: woDimension },
          { line_no: 2, account_code: '5002', account_name: '生产订单在制成本', side: 'CREDIT', amountCents: absVariance, dimensions: woDimension },
        ];
      closeVoucher = await postJournal(tx, {
        eventType: 'WORK_ORDER_VARIANCE', sourceType: 'WORK_ORDER', sourceId: wo.id, amountCents: absVariance,
        summary: `工单结案差异结转 ${wo.work_order_no}`, journalLines,
      });
    }
    const now = utcNow();
    const closeDate = utcDate();
    await tx.query(
      `UPDATE work_order_costs SET material_cents=?, rework_cents=?, wip_cents=?, variance_cents=?, close_status='CLOSED', close_date=?, close_voucher_id=?, updated_at=? WHERE work_order_id=?`,
      [materialCents, reworkCents, wipCents, varianceCents, closeDate, closeVoucher?.id ?? null, now, wo.id],
    );
    await tx.query("UPDATE work_orders SET status='CLOSED', updated_at=? WHERE id=?", [now, wo.id]);
    await logStatus(tx, wo.id, 'close', wo.status, 'CLOSED', { operator: actor?.username, checkResult: { materialCents, laborCents: Number(costs.labor_cents), overheadCents: Number(costs.overhead_cents), reworkCents, scrapCents, receiptValueCents: Number(costs.receipt_value_cents), wipCents, varianceCents } });
    return {
      workOrderId: Number(wo.id), workOrderNo: wo.work_order_no, closeDate,
      costs: { materialCents, laborCents: Number(costs.labor_cents), overheadCents: Number(costs.overhead_cents), reworkCents, scrapCents, receiptValueCents: Number(costs.receipt_value_cents), wipCents, varianceCents },
      closeVoucherNo: closeVoucher?.voucher_no ?? null,
    };
  });
}

// ---- 台账查询（迭代一） ----
export async function listWorkOrders(filters = {}) {
  const conditions = [];
  const parameters = [];
  if (filters.workOrderNo) { conditions.push('w.work_order_no LIKE ?'); parameters.push(`%${String(filters.workOrderNo).trim()}%`); }
  if (filters.itemId) { conditions.push('w.item_id=?'); parameters.push(Number(filters.itemId)); }
  if (filters.productionOrderId) { conditions.push('w.production_order_id=?'); parameters.push(Number(filters.productionOrderId)); }
  if (filters.status) {
    const statuses = String(filters.status).split(',').map((value) => value.trim()).filter(Boolean);
    if (statuses.length) { conditions.push(`w.status IN (${statuses.map(() => '?').join(',')})`); parameters.push(...statuses); }
  }
  if (filters.ownerName) { conditions.push('w.owner_name LIKE ?'); parameters.push(`%${String(filters.ownerName).trim()}%`); }
  if (filters.plannedDateFrom) { conditions.push('w.planned_start_date >= ?'); parameters.push(String(filters.plannedDateFrom)); }
  if (filters.plannedDateTo) { conditions.push('w.planned_start_date <= ?'); parameters.push(String(filters.plannedDateTo)); }
  if (filters.workCenterId) {
    conditions.push('EXISTS (SELECT 1 FROM work_order_operations o WHERE o.work_order_id=w.id AND o.work_center_id=?)');
    parameters.push(Number(filters.workCenterId));
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const workOrders = (await db.query(
    `SELECT w.*, i.code AS item_code, i.name AS item_name, i.unit AS item_unit, po.order_no AS production_order_no,
       parent.work_order_no AS parent_work_order_no
     FROM work_orders w
     JOIN items i ON i.id=w.item_id
     JOIN warehouses wa ON wa.id=w.warehouse_id
     LEFT JOIN production_orders po ON po.id=w.production_order_id
     LEFT JOIN work_orders parent ON parent.id=w.parent_work_order_id
     ${where} ORDER BY w.id DESC LIMIT 200`, parameters)).rows;
  const summaries = await Promise.all(workOrders.map(async (wo) => summarizeWorkOrder(wo)));
  return summaries;
}

async function summarizeWorkOrder(wo) {
  const reportTotals = (await db.query(
    `SELECT COALESCE(SUM(qualified_quantity),0) AS qualified, COALESCE(SUM(scrap_quantity),0) AS scrap, COALESCE(SUM(rework_quantity),0) AS rework, COALESCE(SUM(input_quantity),0) AS input_qty
     FROM work_order_reports WHERE work_order_id=?`, [wo.id])).rows[0];
  const received = (await db.query('SELECT COALESCE(SUM(quantity),0) AS qty FROM work_order_receipts WHERE work_order_id=?', [wo.id])).rows[0];
  const pendingOps = (await db.query(
    `SELECT sequence_no, operation_code, operation_name, status, machine_no, assignee FROM work_order_operations
     WHERE work_order_id=? AND status <> 'COMPLETED' ORDER BY sequence_no LIMIT 1`, [wo.id])).rows;
  const shortage = (await db.query(
    `SELECT COUNT(*) AS count FROM work_order_components c WHERE c.work_order_id=? AND (c.issued_quantity - c.returned_quantity) + 0.0001 < c.required_quantity`, [wo.id])).rows[0];
  const costs = (await db.query('SELECT close_status, variance_cents, wip_cents FROM work_order_costs WHERE work_order_id=?', [wo.id])).rows[0];
  return {
    id: Number(wo.id), workOrderNo: wo.work_order_no, status: wo.status, statusLabel: wo.status,
    sourceType: wo.source_type, parentWorkOrderId: wo.parent_work_order_id ? Number(wo.parent_work_order_id) : null, parentWorkOrderNo: wo.parent_work_order_no ?? null,
    productionOrderId: wo.production_order_id ? Number(wo.production_order_id) : null, productionOrderNo: wo.production_order_no ?? null,
    itemId: Number(wo.item_id), itemCode: wo.item_code, itemName: wo.item_name, quantityUom: wo.quantity_uom,
    plannedQuantity: Number(wo.planned_quantity), reportedQuantity: roundQuantity(Number(reportTotals.input_qty)),
    qualifiedQuantity: roundQuantity(Number(reportTotals.qualified)), scrapQuantity: roundQuantity(Number(reportTotals.scrap)), reworkQuantity: roundQuantity(Number(reportTotals.rework)),
    receivedQuantity: roundQuantity(Number(received.qty)),
    pendingOperation: pendingOps.length ? { sequenceNo: Number(pendingOps[0].sequence_no), operationCode: pendingOps[0].operation_code, operationName: pendingOps[0].operation_name, status: pendingOps[0].status, machineNo: pendingOps[0].machine_no ? Number(pendingOps[0].machine_no) : null, assignee: pendingOps[0].assignee } : null,
    materialShortageCount: Number(shortage.count), materialShortage: Number(shortage.count) > 0,
    costStatus: costs?.close_status ?? 'OPEN', varianceCents: costs ? Number(costs.variance_cents) : 0, wipCents: costs ? Number(costs.wip_cents) : 0,
    plannedStartDate: wo.planned_start_date, plannedEndDate: wo.planned_end_date, dueDate: wo.due_date, ownerName: wo.owner_name,
    priority: Number(wo.priority), releasedBy: wo.released_by, releasedAt: wo.released_at, releaseForceFlag: Number(wo.release_force_flag),
    createdAt: wo.created_at,
  };
}

export async function getWorkOrderDetail(workOrderId) {
  return db.transaction((tx) => getWorkOrderDetailOn(tx, workOrderId));
}

async function getWorkOrderDetailOn(tx, workOrderId) {
  const wo = await loadWorkOrder(tx, workOrderId, { lock: false });
  const item = (await rows(tx, 'SELECT id, code, name, unit, standard_cost_cents, inspection_required FROM items WHERE id=?', [wo.item_id]))[0];
  const warehouse = (await rows(tx, 'SELECT id, code, name FROM warehouses WHERE id=?', [wo.warehouse_id]))[0];
  const productionOrder = wo.production_order_id
    ? (await rows(tx, 'SELECT id, order_no, planned_quantity, status, approval_status, due_date FROM production_orders WHERE id=?', [wo.production_order_id]))[0] : null;
  const parent = wo.parent_work_order_id ? (await rows(tx, 'SELECT id, work_order_no, status FROM work_orders WHERE id=?', [wo.parent_work_order_id]))[0] : null;
  const children = await rows(tx, 'SELECT id, work_order_no, status, planned_quantity, source_type FROM work_orders WHERE parent_work_order_id=? ORDER BY id', [wo.id]);
  const operations = await rows(tx,
    `SELECT o.*, wc.work_center_code, wc.work_center_name,
       (SELECT COALESCE(SUM(r.input_quantity),0) FROM work_order_reports r WHERE r.operation_id=o.id) AS reported_input,
       (SELECT COALESCE(SUM(r.qualified_quantity),0) FROM work_order_reports r WHERE r.operation_id=o.id) AS reported_qualified,
       (SELECT COALESCE(SUM(r.scrap_quantity),0) FROM work_order_reports r WHERE r.operation_id=o.id) AS reported_scrap,
       (SELECT COALESCE(SUM(r.rework_quantity),0) FROM work_order_reports r WHERE r.operation_id=o.id) AS reported_rework
     FROM work_order_operations o JOIN work_centers wc ON wc.id=o.work_center_id WHERE o.work_order_id=? ORDER BY o.sequence_no`, [wo.id]);
  const components = await rows(tx,
    `SELECT c.*, i.code AS item_code, i.name AS item_name, i.unit AS item_unit FROM work_order_components c JOIN items i ON i.id=c.item_id WHERE c.work_order_id=? ORDER BY c.id`, [wo.id]);
  const receipts = await rows(tx, 'SELECT * FROM work_order_receipts WHERE work_order_id=? ORDER BY id DESC', [wo.id]);
  const dispositions = await rows(tx,
    `SELECT d.*, r.work_order_no AS rework_work_order_no, l.lot_no FROM work_order_dispositions d
     LEFT JOIN work_orders r ON r.id=d.rework_work_order_id LEFT JOIN inspection_lots l ON l.id=d.lot_id WHERE d.work_order_id=? ORDER BY d.id DESC`, [wo.id]);
  const reports = await rows(tx,
    `SELECT r.*, o.operation_code, o.operation_name, v.voucher_no FROM work_order_reports r
     JOIN work_order_operations o ON o.id=r.operation_id LEFT JOIN vouchers v ON v.id=r.voucher_id
     WHERE r.work_order_id=? ORDER BY r.id DESC LIMIT 100`, [wo.id]);
  const issues = await rows(tx,
    `SELECT gi.*, i.code AS item_code, i.name AS item_name, v.voucher_no FROM work_order_issues gi
     JOIN items i ON i.id=gi.item_id LEFT JOIN vouchers v ON v.id=gi.voucher_id WHERE gi.work_order_id=? ORDER BY gi.id DESC LIMIT 100`, [wo.id]);
  const statusLogs = await rows(tx, 'SELECT * FROM work_order_status_logs WHERE work_order_id=? ORDER BY id DESC LIMIT 50', [wo.id]);
  const costs = await ensureCostsRow(tx, wo.id);
  let readiness = null;
  if (!TERMINAL_STATUSES.includes(wo.status)) {
    try { readiness = await workOrderReadiness(wo.id, tx); } catch { readiness = null; }
  }
  const openInspectionLots = await rows(tx, "SELECT id, lot_no, quantity, status, business_date FROM inspection_lots WHERE source_type='WORK_ORDER' AND source_id=? ORDER BY id DESC", [wo.id]);
  const output = await workOrderOutputSummary(tx, wo);
  return {
    id: Number(wo.id), workOrderNo: wo.work_order_no, status: wo.status, sourceType: wo.source_type,
    parentWorkOrder: parent ? { id: Number(parent.id), workOrderNo: parent.work_order_no, status: parent.status } : null,
    childWorkOrders: children.map((child) => ({ id: Number(child.id), workOrderNo: child.work_order_no, status: child.status, plannedQuantity: Number(child.planned_quantity), sourceType: child.source_type })),
    productionOrder: productionOrder ? { id: Number(productionOrder.id), orderNo: productionOrder.order_no, plannedQuantity: Number(productionOrder.planned_quantity), status: productionOrder.status, approvalStatus: productionOrder.approval_status, dueDate: productionOrder.due_date } : null,
    item: item ? { id: Number(item.id), code: item.code, name: item.name, unit: item.unit, standardCostCents: Number(item.standard_cost_cents), inspectionRequired: Number(item.inspection_required) } : null,
    warehouse: warehouse ? { id: Number(warehouse.id), code: warehouse.code, name: warehouse.name } : null,
    plannedQuantity: Number(wo.planned_quantity), quantityUom: wo.quantity_uom,
    plannedStartDate: wo.planned_start_date, plannedEndDate: wo.planned_end_date, dueDate: wo.due_date, priority: Number(wo.priority),
    planVersion: wo.plan_version, ownerName: wo.owner_name,
    bomSnapshot: JSON.parse(wo.bom_snapshot), routingSnapshot: JSON.parse(wo.routing_snapshot),
    releasedBy: wo.released_by, releasedAt: wo.released_at, releaseForceFlag: Number(wo.release_force_flag), releaseReason: wo.release_reason,
    shortCloseReason: wo.short_close_reason, cancelReason: wo.cancel_reason,
    operations: operations.map((op) => ({
      id: Number(op.id), sequenceNo: Number(op.sequence_no), operationCode: op.operation_code, operationName: op.operation_name,
      workCenterId: Number(op.work_center_id), workCenterCode: op.work_center_code, workCenterName: op.work_center_name,
      machineNo: op.machine_no ? Number(op.machine_no) : null, shiftCode: op.shift_code, assignee: op.assignee,
      plannedMinutes: Number(op.planned_minutes), status: op.status, inspectionRequired: Number(op.inspection_required),
      parallelGroup: op.parallel_group, startedAt: op.started_at, completedAt: op.completed_at,
      reportedInput: roundQuantity(Number(op.reported_input)), reportedQualified: roundQuantity(Number(op.reported_qualified)),
      reportedScrap: roundQuantity(Number(op.reported_scrap)), reportedRework: roundQuantity(Number(op.reported_rework)),
    })),
    components: components.map((component) => ({
      id: Number(component.id), itemId: Number(component.item_id), itemCode: component.item_code, itemName: component.item_name, itemUnit: component.item_unit,
      requiredQuantity: Number(component.required_quantity), issuedQuantity: Number(component.issued_quantity), returnedQuantity: Number(component.returned_quantity),
      netIssuedQuantity: roundQuantity(Number(component.issued_quantity) - Number(component.returned_quantity)), backflushFlag: Number(component.backflush_flag),
      shortageQuantity: roundQuantity(Math.max(0, Number(component.required_quantity) - Number(component.issued_quantity) + Number(component.returned_quantity))),
    })),
    receipts: receipts.map((receipt) => ({ id: Number(receipt.id), receiptNo: receipt.receipt_no, quantity: Number(receipt.quantity), receiptDate: receipt.receipt_date, unitCostCents: Number(receipt.unit_cost_cents), amountCents: Number(receipt.amount_cents), stockStatus: receipt.stock_status })),
    dispositions: dispositions.map((disposition) => ({
      id: Number(disposition.id), dispositionType: disposition.disposition_type, quantity: Number(disposition.quantity), reason: disposition.reason,
      lotNo: disposition.lot_no ?? null, reworkWorkOrderNo: disposition.rework_work_order_no ?? null, decidedBy: disposition.decided_by, decidedAt: disposition.decided_at,
    })),
    reports: reports.map((report) => ({
      id: Number(report.id), reportNo: report.report_no, operationCode: report.operation_code, reportDate: report.report_date, reportedBy: report.reported_by,
      inputQuantity: Number(report.input_quantity), qualifiedQuantity: Number(report.qualified_quantity), scrapQuantity: Number(report.scrap_quantity),
      reworkQuantity: Number(report.rework_quantity), wipQuantity: Number(report.wip_quantity), laborMinutes: Number(report.labor_minutes), machineMinutes: Number(report.machine_minutes),
      downtimeCode: report.downtime_code, downtimeMinutes: Number(report.downtime_minutes), voucherNo: report.voucher_no ?? null,
    })),
    materialIssues: issues.map((issue) => ({ id: Number(issue.id), movementType: issue.movement_type, itemCode: issue.item_code, itemName: issue.item_name, quantity: Number(issue.quantity), amountCents: Number(issue.amount_cents), issueDate: issue.issue_date, voucherNo: issue.voucher_no ?? null })),
    inspectionLots: openInspectionLots.map((lot) => ({ id: Number(lot.id), lotNo: lot.lot_no, quantity: Number(lot.quantity), status: lot.status, businessDate: lot.business_date })),
    statusLogs: statusLogs.map((log) => ({ id: Number(log.id), action: log.action, fromStatus: log.from_status, toStatus: log.to_status, operator: log.operator, reason: log.reason, forceFlag: Number(log.force_flag), checkResult: log.check_result ? JSON.parse(log.check_result) : null, createdAt: log.created_at })),
    costs: {
      materialCents: Number(costs.material_cents), laborCents: Number(costs.labor_cents), overheadCents: Number(costs.overhead_cents),
      subcontractCents: Number(costs.subcontract_cents), reworkCents: Number(costs.rework_cents), scrapCents: Number(costs.scrap_cents),
      receiptValueCents: Number(costs.receipt_value_cents), wipCents: Number(costs.wip_cents), varianceCents: Number(costs.variance_cents),
      closeStatus: costs.close_status, closeDate: costs.close_date,
    },
    output, readiness,
    nextActions: Object.keys(TRANSITIONS[wo.status] ?? {}).map((action) => ({ action, label: ACTION_LABELS[action] ?? action, reasonRequired: REASON_REQUIRED_ACTIONS.includes(action) })),
  };
}

// ---- 工单工作台 ----
export async function getWorkOrderWorkbench() {
  const statusCounts = (await db.query('SELECT status, COUNT(*) AS count FROM work_orders GROUP BY status')).rows;
  const counts = Object.fromEntries(statusCounts.map((row) => [row.status, Number(row.count)]));
  const pendingRelease = (await db.query(
    `SELECT w.id, w.work_order_no, w.status, w.planned_quantity, w.planned_start_date, i.code AS item_code, i.name AS item_name, po.order_no AS production_order_no
     FROM work_orders w JOIN items i ON i.id=w.item_id LEFT JOIN production_orders po ON po.id=w.production_order_id
     WHERE w.status='RELEASE_PENDING' ORDER BY w.priority, w.id LIMIT 50`)).rows;
  const pendingReport = (await db.query(
    `SELECT DISTINCT w.id, w.work_order_no, w.status, i.code AS item_code, i.name AS item_name,
       (SELECT MIN(o.sequence_no) FROM work_order_operations o WHERE o.work_order_id=w.id AND o.status IN ('READY','IN_PROGRESS','PAUSED')) AS next_sequence
     FROM work_orders w JOIN items i ON i.id=w.item_id
     WHERE w.status IN ('RELEASED','IN_PROGRESS') AND EXISTS (SELECT 1 FROM work_order_operations o WHERE o.work_order_id=w.id AND o.status IN ('READY','IN_PROGRESS','PAUSED'))
     ORDER BY w.id LIMIT 50`)).rows;
  const shortages = (await db.query(
    `SELECT w.id, w.work_order_no, w.status, i.code AS item_code, i.name AS item_name, c.item_id, ci.code AS component_code,
       c.required_quantity, (c.issued_quantity - c.returned_quantity) AS net_issued, (c.required_quantity - c.issued_quantity + c.returned_quantity) AS shortfall
     FROM work_orders w JOIN items i ON i.id=w.item_id
     JOIN work_order_components c ON c.work_order_id=w.id JOIN items ci ON ci.id=c.item_id
     WHERE w.status IN ('RELEASE_PENDING','RELEASED','IN_PROGRESS') AND (c.issued_quantity - c.returned_quantity) + 0.0001 < c.required_quantity
     ORDER BY w.id LIMIT 100`)).rows;
  const pendingQuality = (await db.query(
    `SELECT w.id, w.work_order_no, l.id AS lot_id, l.lot_no, l.quantity, l.status, l.business_date
     FROM inspection_lots l JOIN work_orders w ON w.id=l.source_id
     WHERE l.source_type='WORK_ORDER' AND l.status IN ('RESULTS_PENDING','UD_PENDING') ORDER BY l.id LIMIT 50`)).rows;
  const pendingClose = (await db.query(
    `SELECT w.id, w.work_order_no, w.status, w.planned_quantity, i.code AS item_code, i.name AS item_name
     FROM work_orders w JOIN items i ON i.id=w.item_id WHERE w.status='PENDING_SETTLE' ORDER BY w.id LIMIT 50`)).rows;
  return {
    counts,
    pendingRelease: pendingRelease.map((row) => ({ id: Number(row.id), workOrderNo: row.work_order_no, itemCode: row.item_code, itemName: row.item_name, plannedQuantity: Number(row.planned_quantity), plannedStartDate: row.planned_start_date, productionOrderNo: row.production_order_no })),
    pendingReport: pendingReport.map((row) => ({ id: Number(row.id), workOrderNo: row.work_order_no, status: row.status, itemCode: row.item_code, itemName: row.item_name, nextSequence: row.next_sequence ? Number(row.next_sequence) : null })),
    materialShortages: shortages.map((row) => ({ workOrderId: Number(row.id), workOrderNo: row.work_order_no, status: row.status, itemCode: row.component_code, requiredQuantity: Number(row.required_quantity), netIssuedQuantity: roundQuantity(Number(row.net_issued)), shortfallQuantity: roundQuantity(Number(row.shortfall)) })),
    pendingQuality: pendingQuality.map((row) => ({ workOrderId: Number(row.id), workOrderNo: row.work_order_no, lotId: Number(row.lot_id), lotNo: row.lot_no, quantity: Number(row.quantity), status: row.status, businessDate: row.business_date })),
    pendingClose: pendingClose.map((row) => ({ id: Number(row.id), workOrderNo: row.work_order_no, itemCode: row.item_code, itemName: row.item_name, plannedQuantity: Number(row.planned_quantity) })),
  };
}
