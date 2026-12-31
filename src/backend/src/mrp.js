import { createHash } from 'node:crypto';
import { db } from './db.js';
import { fail } from './errors.js';
import { assertIsoDate } from './bounds.js';
import { documentNo, utcDate, utcNow } from './accounting.js';
import { createProductionOrderInTx } from './operations.js';
import { createRequisitionInTx } from './procurement.js';
import { createStockTransferInTx } from './warehouse.js';

const rows = async (tx, sql, parameters = []) => (await tx.query(sql, parameters)).rows;
const roundQuantity = (value) => Math.round(value * 1000) / 1000;
const toNumber = (value) => Number(value ?? 0);
const ALGORITHM_VERSION = 'MRP-1.2';

export const addDays = (date, days) => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

const dayDiff = (left, right) => Math.round((new Date(`${left}T00:00:00Z`) - new Date(`${right}T00:00:00Z`)) / 86400000);

/**
 * Convert a net shortage into executable order quantities according to lot-sizing policy.
 * Priority: (1) fixed order quantity overrides all other lot-size fields and splits the requirement into fixed-size orders;
 * (2) minimum order quantity sets a floor for the total planned quantity;
 * (3) order multiple rounds the total up to a multiple;
 * (4) maximum order quantity caps each individual order (when multiple and maximum conflict, maximum wins).
 */
export function computeLotChunks(shortage, { minimum = 0, maximum = 0, multiple = 0, fixed = 0 } = {}) {
  const need = roundQuantity(Number(shortage));
  if (!(need > 0)) return [];
  const minQty = Math.max(Number(minimum) || 0, 0);
  const maxQty = Math.max(Number(maximum) || 0, 0);
  const multipleQty = Math.max(Number(multiple) || 0, 0);
  const fixedQty = Math.max(Number(fixed) || 0, 0);

  if (fixedQty > 0) {
    const count = Math.ceil(need / fixedQty - 1e-9);
    return Array.from({ length: count }, () => roundQuantity(fixedQty));
  }

  let target = Math.max(need, minQty);
  if (multipleQty > 0) target = Math.ceil(target / multipleQty - 1e-9) * multipleQty;
  target = roundQuantity(target);
  if (!(maxQty > 0) || target <= maxQty + 1e-9) return [target];

  let chunkSize = maxQty;
  if (multipleQty > 0) {
    const multipleChunk = Math.floor(maxQty / multipleQty + 1e-9) * multipleQty;
    if (multipleChunk > 0) chunkSize = multipleChunk;
  }
  chunkSize = roundQuantity(chunkSize);
  const chunks = [];
  let remaining = target;
  while (remaining > maxQty + 1e-9) {
    chunks.push(chunkSize);
    remaining = roundQuantity(remaining - chunkSize);
  }
  if (remaining > 1e-9) chunks.push(roundQuantity(remaining));
  return chunks;
}

function highestLevels(items, bomByOutput) {
  const ids = new Set(items.map((item) => item.id));
  const inDegree = new Map(items.map((item) => [item.id, 0]));
  const children = new Map();
  for (const [outputId, bom] of bomByOutput.entries()) {
    if (!ids.has(outputId)) continue;
    for (const line of bom.lines) {
      if (!ids.has(line.componentItemId)) continue;
      if (!children.has(outputId)) children.set(outputId, []);
      children.get(outputId).push(line.componentItemId);
      inDegree.set(line.componentItemId, (inDegree.get(line.componentItemId) ?? 0) + 1);
    }
  }
  const levels = new Map(items.map((item) => [item.id, 0]));
  const queue = items.filter((item) => (inDegree.get(item.id) ?? 0) === 0).map((item) => item.id);
  let processed = 0;
  while (queue.length) {
    const current = queue.shift();
    processed += 1;
    for (const childId of children.get(current) ?? []) {
      levels.set(childId, Math.max(levels.get(childId) ?? 0, (levels.get(current) ?? 0) + 1));
      inDegree.set(childId, inDegree.get(childId) - 1);
      if (inDegree.get(childId) === 0) queue.push(childId);
    }
  }
  if (processed < items.length) fail(409, 'BOM_CYCLE', '物料清单存在循环引用，无法运行 MRP');
  return levels;
}

function bucketPush(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
  return map.get(key);
}

export async function createPlannedIndependentRequirement(input) {
  return db.transaction(async (tx) => {
    const item = await rows(tx, 'SELECT id FROM items WHERE id=? AND active_flag=1', [input.itemId]);
    if (!item.length) fail(400, 'ITEM_NOT_FOUND', '物料不存在或已停用');
    const warehouse = await rows(tx, 'SELECT id FROM warehouses WHERE id=? AND active_flag=1', [input.warehouseId]);
    if (!warehouse.length) fail(400, 'WAREHOUSE_NOT_FOUND', '仓库不存在或已停用');
    const now = utcNow();
    const result = await tx.query(
      'INSERT INTO planned_independent_requirements (item_id, warehouse_id, quantity, requirement_date, status, remark, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [input.itemId, input.warehouseId, input.quantity, input.requirementDate, 'OPEN', input.remark ?? null, now, now],
    );
    return { id: result.insertId, itemId: input.itemId, warehouseId: input.warehouseId, quantity: input.quantity, requirementDate: input.requirementDate, status: 'OPEN' };
  });
}

export async function listPlannedIndependentRequirements() {
  return (await db.query(`SELECT p.*, i.code AS item_code, i.name AS item_name, i.unit, w.code AS warehouse_code, w.name AS warehouse_name
    FROM planned_independent_requirements p JOIN items i ON i.id=p.item_id JOIN warehouses w ON w.id=p.warehouse_id
    ORDER BY p.requirement_date, p.id DESC LIMIT 200`)).rows;
}

export async function cancelPlannedIndependentRequirement(id) {
  return db.transaction(async (tx) => {
    const records = await rows(tx, 'SELECT * FROM planned_independent_requirements WHERE id=?', [id]);
    if (!records.length) fail(404, 'PIR_NOT_FOUND', '计划独立需求不存在');
    if (records[0].status !== 'OPEN') fail(409, 'PIR_NOT_OPEN', '计划独立需求不是开放状态');
    await tx.query('UPDATE planned_independent_requirements SET status=?, updated_at=? WHERE id=?', ['CANCELLED', utcNow(), id]);
    return { id, status: 'CANCELLED' };
  });
}

// ---- Factory calendar and demand forecasts (v0.6.0 MRP deepening) ---------------------------------------

export async function setWorkCalendarDay(input) {
  return db.transaction(async (tx) => {
    const calendarDate = input.date ?? input.calendarDate;
    assertIsoDate(calendarDate, 'INVALID_CALENDAR_DATE', '工厂日历日期');
    const isWorkday = input.isWorkday === false || input.isWorkday === 0 ? 0 : 1;
    const capacityMinutes = Math.max(0, Math.round(Number(input.capacityMinutes ?? 0) || 0));
    if (!Number.isFinite(capacityMinutes)) fail(400, 'INVALID_CAPACITY', '日历产能分钟必须为非负数');
    const now = utcNow();
    const existing = await rows(tx, 'SELECT id FROM work_calendar WHERE calendar_date=?', [calendarDate]);
    if (existing.length) {
      await tx.query('UPDATE work_calendar SET is_workday=?, capacity_minutes=?, remark=?, updated_at=? WHERE id=?', [isWorkday, capacityMinutes, input.remark ?? null, now, existing[0].id]);
      return { id: Number(existing[0].id), calendarDate, isWorkday: Boolean(isWorkday), capacityMinutes };
    }
    const result = await tx.query('INSERT INTO work_calendar (calendar_date, is_workday, capacity_minutes, remark, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      [calendarDate, isWorkday, capacityMinutes, input.remark ?? null, now, now]);
    return { id: result.insertId, calendarDate, isWorkday: Boolean(isWorkday), capacityMinutes };
  });
}

export async function listWorkCalendar({ from, to } = {}) {
  const conditions = [];
  const parameters = [];
  if (from) { assertIsoDate(from, 'INVALID_CALENDAR_DATE', '查询起始日期'); conditions.push('calendar_date>=?'); parameters.push(from); }
  if (to) { assertIsoDate(to, 'INVALID_CALENDAR_DATE', '查询结束日期'); conditions.push('calendar_date<=?'); parameters.push(to); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return (await db.query(`SELECT * FROM work_calendar ${where} ORDER BY calendar_date LIMIT 400`, parameters)).rows;
}

export async function createDemandForecast(input) {
  return db.transaction(async (tx) => {
    assertIsoDate(input.forecastDate, 'INVALID_FORECAST_DATE', '预测日期');
    const item = await rows(tx, 'SELECT id FROM items WHERE id=? AND active_flag=1', [input.itemId]);
    if (!item.length) fail(400, 'ITEM_NOT_FOUND', '物料不存在或已停用');
    const warehouse = await rows(tx, 'SELECT id FROM warehouses WHERE id=? AND active_flag=1', [input.warehouseId]);
    if (!warehouse.length) fail(400, 'WAREHOUSE_NOT_FOUND', '仓库不存在或已停用');
    const quantity = roundQuantity(input.quantity);
    if (!(quantity > 0)) fail(400, 'INVALID_QUANTITY', '预测量必须大于零');
    const forecastVersion = String(input.forecastVersion ?? 'BASELINE').trim().toUpperCase();
    if (!/^[A-Z0-9_-]{1,32}$/.test(forecastVersion)) fail(400, 'INVALID_FORECAST_VERSION', '预测版本编码无效');
    const now = utcNow();
    const result = await tx.query(
      'INSERT INTO demand_forecasts (item_id, warehouse_id, forecast_date, quantity, status, forecast_version, remark, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [input.itemId, input.warehouseId, input.forecastDate, quantity, 'OPEN', forecastVersion, input.remark ?? null, now, now],
    );
    return { id: result.insertId, itemId: Number(input.itemId), warehouseId: Number(input.warehouseId), forecastDate: input.forecastDate, quantity, forecastVersion };
  });
}

export async function listDemandForecasts({ status, forecastVersion } = {}) {
  const conditions = [];
  const parameters = [];
  if (status) { conditions.push('f.status=?'); parameters.push(status); }
  if (forecastVersion) { conditions.push('f.forecast_version=?'); parameters.push(String(forecastVersion).trim().toUpperCase()); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return (await db.query(`SELECT f.*, i.code AS item_code, i.name AS item_name, i.unit, w.code AS warehouse_code
    FROM demand_forecasts f JOIN items i ON i.id=f.item_id JOIN warehouses w ON w.id=f.warehouse_id
    ${where} ORDER BY f.forecast_date, f.id DESC LIMIT 200`, parameters)).rows;
}

// ---- Multi-source transfer supply (v0.7.0) --------------------------------------------------------------

/**
 * Configure an item transfer source for a demand warehouse. priority 1 is the preferred source and
 * transportLeadTimeDays is offset as calendar working days when MRP dates the transfer release.
 */
export async function createItemSource(input) {
  return db.transaction(async (tx) => {
    const item = await rows(tx, 'SELECT id FROM items WHERE id=? AND active_flag=1', [input.itemId]);
    if (!item.length) fail(400, 'ITEM_NOT_FOUND', '物料不存在或已停用');
    const warehouse = await rows(tx, 'SELECT id FROM warehouses WHERE id=? AND active_flag=1', [input.warehouseId]);
    if (!warehouse.length) fail(400, 'WAREHOUSE_NOT_FOUND', '需求仓库不存在或已停用');
    const sourceWarehouse = await rows(tx, 'SELECT id FROM warehouses WHERE id=? AND active_flag=1', [input.sourceWarehouseId]);
    if (!sourceWarehouse.length) fail(400, 'WAREHOUSE_NOT_FOUND', '来源仓库不存在或已停用');
    if (Number(input.warehouseId) === Number(input.sourceWarehouseId)) fail(400, 'INVALID_SOURCE_WAREHOUSE', '需求仓库不能与来源仓库相同');
    const priority = input.priority === undefined ? 1 : Math.round(Number(input.priority));
    if (!(priority >= 1)) fail(400, 'INVALID_PRIORITY', '来源优先级必须为正整数');
    const transportLeadTimeDays = input.transportLeadTimeDays === undefined ? 0 : Math.round(Number(input.transportLeadTimeDays));
    if (!(transportLeadTimeDays >= 0)) fail(400, 'INVALID_TRANSPORT_LEAD_TIME', '运输提前期不能为负数');
    const minTransferQuantity = input.minTransferQuantity === undefined ? 0 : Number(input.minTransferQuantity);
    if (!(minTransferQuantity >= 0)) fail(400, 'INVALID_MIN_TRANSFER_QUANTITY', '最小调拨量不能为负数');
    const transferMultiple = input.transferMultiple === undefined ? 0 : Number(input.transferMultiple);
    if (!(transferMultiple >= 0)) fail(400, 'INVALID_TRANSFER_MULTIPLE', '调拨批量倍数不能为负数');
    const transferTransitDays = input.transferTransitDays === undefined ? 0 : Math.round(Number(input.transferTransitDays));
    if (!(transferTransitDays >= 0)) fail(400, 'INVALID_TRANSIT_DAYS', '在途天数不能为负数');
    const maxTransferPerDay = input.maxTransferPerDay === undefined ? 0 : Number(input.maxTransferPerDay);
    if (!(maxTransferPerDay >= 0)) fail(400, 'INVALID_MAX_TRANSFER_PER_DAY', '每日最大调拨量不能为负数');
    const existing = await rows(tx, 'SELECT id FROM item_sources WHERE item_id=? AND warehouse_id=? AND source_warehouse_id=?',
      [input.itemId, input.warehouseId, input.sourceWarehouseId]);
    if (existing.length) fail(409, 'ITEM_SOURCE_EXISTS', '该物料在此需求仓库下已配置相同来源仓库');
    const now = utcNow();
    const result = await tx.query(
      'INSERT INTO item_sources (item_id, warehouse_id, source_warehouse_id, priority, transport_lead_time_days, min_transfer_quantity, transfer_multiple, transfer_transit_days, max_transfer_per_day, active_flag, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)',
      [input.itemId, input.warehouseId, input.sourceWarehouseId, priority, transportLeadTimeDays, minTransferQuantity, transferMultiple, transferTransitDays, maxTransferPerDay, now, now],
    );
    return {
      id: Number(result.insertId), itemId: Number(input.itemId), warehouseId: Number(input.warehouseId), sourceWarehouseId: Number(input.sourceWarehouseId),
      priority, transportLeadTimeDays, minTransferQuantity, transferMultiple, transferTransitDays, maxTransferPerDay,
    };
  });
}

export async function listItemSources({ itemId, warehouseId } = {}) {
  const conditions = ['s.active_flag=1'];
  const parameters = [];
  if (itemId) { conditions.push('s.item_id=?'); parameters.push(itemId); }
  if (warehouseId) { conditions.push('s.warehouse_id=?'); parameters.push(warehouseId); }
  return (await db.query(`SELECT s.*, i.code AS item_code, i.name AS item_name, w.code AS warehouse_code, sw.code AS source_warehouse_code
    FROM item_sources s JOIN items i ON i.id=s.item_id JOIN warehouses w ON w.id=s.warehouse_id JOIN warehouses sw ON sw.id=s.source_warehouse_id
    WHERE ${conditions.join(' AND ')} ORDER BY s.item_id, s.warehouse_id, s.priority, s.id`, parameters)).rows;
}

export async function cancelDemandForecast(id) {
  return db.transaction(async (tx) => {
    const records = await rows(tx, 'SELECT * FROM demand_forecasts WHERE id=?', [id]);
    if (!records.length) fail(404, 'FORECAST_NOT_FOUND', '需求预测不存在');
    if (records[0].status !== 'OPEN') fail(409, 'FORECAST_NOT_OPEN', '需求预测不是开放状态');
    await tx.query("UPDATE demand_forecasts SET status='CANCELLED', updated_at=? WHERE id=?", [utcNow(), id]);
    return { id: Number(id), status: 'CANCELLED' };
  });
}

/**
 * Run material requirements planning.
 * Options:
 *  - timeFenceDays: releases inside the fence are frozen (no new proposal, exception INSIDE_TIME_FENCE).
 *  - forecastConsumptionDays: window used to consume open demand forecasts with real sales orders.
 *  - simulate: calculate a what-if plan without persisting run/proposals/traces/elements.
 */
export async function runMrp({ horizonDays = 30, warehouseId = null, startDate = null, scopeItems = null, timeFenceDays = 0, forecastConsumptionDays = 7, simulate = false, forecastConsumptionStrategy = 'NEAREST', forecastVersion = null, finiteCapacity = false, autoFirmDays = 0, levelCapacity = false, capacityPriorityWeight = 0, itemPriorities = null, scopeOrgUnitIds = null } = {}) {
  const horizonStart = startDate ?? utcDate();
  assertIsoDate(horizonStart, 'INVALID_START_DATE', '计划期起始日期');
  const horizonEnd = addDays(horizonStart, horizonDays - 1);
  const fenceDays = Math.max(0, Math.round(Number(timeFenceDays) || 0));
  const autoFirmWindowDays = Math.max(0, Math.round(Number(autoFirmDays) || 0));
  const levelingEnabled = Boolean(levelCapacity);
  const priorityWeight = Math.max(0, Math.min(100, Math.round(Number(capacityPriorityWeight) || 0)));
  const priorityByItem = new Map();
  if (itemPriorities && typeof itemPriorities === 'object') {
    const entries = Array.isArray(itemPriorities) ? itemPriorities.map((entry) => [entry.itemId ?? entry.id, entry.priority ?? entry.weight]) : Object.entries(itemPriorities);
    for (const [itemId, priority] of entries) {
      const numeric = Math.max(0, Math.round(Number(priority) || 0));
      if (numeric > 0) priorityByItem.set(Number(itemId), numeric);
    }
  }
  const orgScope = Array.isArray(scopeOrgUnitIds) && scopeOrgUnitIds.length ? scopeOrgUnitIds.map(Number) : null;
  const QTY_EPSILON = 0.0001;
  const consumptionWindow = Math.max(0, Math.round(Number(forecastConsumptionDays) || 0));
  const consumptionStrategy = String(forecastConsumptionStrategy ?? 'NEAREST').trim().toUpperCase();
  if (!['NEAREST', 'FORWARD', 'BACKWARD'].includes(consumptionStrategy)) fail(400, 'INVALID_CONSUMPTION_STRATEGY', '预测消耗策略只能是 NEAREST、FORWARD 或 BACKWARD');
  const forecastVersionFilter = forecastVersion ? String(forecastVersion).trim().toUpperCase() : null;
  const capacityConstrained = Boolean(finiteCapacity);
  return db.transaction(async (tx) => {
    if (warehouseId) {
      const warehouse = await rows(tx, 'SELECT id FROM warehouses WHERE id=? AND active_flag=1', [warehouseId]);
      if (!warehouse.length) fail(400, 'WAREHOUSE_NOT_FOUND', '仓库不存在或已停用');
    }
    const allWarehouses = (await rows(tx, 'SELECT id FROM warehouses WHERE active_flag=1 ORDER BY id')).map((row) => Number(row.id));
    const warehouses = warehouseId ? [Number(warehouseId)] : allWarehouses;
    const warehouseSet = new Set(warehouses);
    const firstWarehouseId = warehouses[0];

    const items = (await rows(tx, 'SELECT * FROM items WHERE active_flag=1 ORDER BY code')).map((item) => ({
      ...item,
      id: Number(item.id),
      standard_cost_cents: toNumber(item.standard_cost_cents),
      lead_time_days: toNumber(item.lead_time_days),
      safety_stock: toNumber(item.safety_stock),
      min_order_qty: toNumber(item.min_order_qty),
      order_multiple: toNumber(item.order_multiple),
      fixed_order_qty: toNumber(item.fixed_order_qty),
      max_order_qty: toNumber(item.max_order_qty),
      source_warehouse_id: item.source_warehouse_id ? Number(item.source_warehouse_id) : null,
    }));
    const itemById = new Map(items.map((item) => [item.id, item]));
    const requestedItemIds = scopeItems?.length ? new Set(scopeItems.map(Number)) : null;
    // MRP group time fence: used when an item has no item-level time fence of its own.
    const itemGroupRows = await rows(tx, 'SELECT id, time_fence_days FROM item_groups WHERE active_flag=1');
    const groupFenceById = new Map(itemGroupRows.map((row) => [Number(row.id), Math.max(0, Math.round(Number(row.time_fence_days) || 0))]));

    // Factory calendar: days explicitly marked as non-working are skipped when offsetting lead times.
    const calendarRows = await rows(tx, 'SELECT calendar_date, is_workday, capacity_minutes FROM work_calendar ORDER BY calendar_date');
    const calendarMap = new Map(calendarRows.map((row) => [String(row.calendar_date).slice(0, 10), Number(row.is_workday) === 1]));
    const calendarCapacity = new Map(calendarRows.map((row) => [String(row.calendar_date).slice(0, 10), Number(row.capacity_minutes ?? 0)]));
    const isWorkday = (date) => (calendarMap.has(date) ? calendarMap.get(date) : true);
    const workdayBack = (date, days) => {
      let value = date;
      let remaining = Math.max(0, Math.round(Number(days) || 0));
      let guard = 0;
      while (remaining > 0 && guard < 3660) {
        value = addDays(value, -1);
        guard += 1;
        if (isWorkday(value)) remaining -= 1;
      }
      return value;
    };

    const bomRows = await rows(tx, `SELECT b.id AS bom_id, b.output_item_id, bl.component_item_id, bl.quantity_per_unit
      FROM bills_of_material b JOIN bill_of_material_lines bl ON bl.bom_id=b.id WHERE b.active_flag=1 ORDER BY b.id, bl.id`);
    const bomByOutput = new Map();
    for (const row of bomRows) {
      const outputId = Number(row.output_item_id);
      const existing = bomByOutput.get(outputId);
      const line = { componentItemId: Number(row.component_item_id), quantityPerUnit: toNumber(row.quantity_per_unit) };
      if (!existing || existing.bomId !== Number(row.bom_id)) bomByOutput.set(outputId, { bomId: Number(row.bom_id), lines: [line] });
      else existing.lines.push(line);
    }

    const balances = await rows(tx, 'SELECT id, item_id, warehouse_id, quantity, quality_quantity, blocked_quantity FROM inventory_balances ORDER BY item_id, warehouse_id');
    const orgFilterSql = orgScope ? ` AND o.org_unit_id IN (${orgScope.map(() => '?').join(',')})` : '';
    const salesDemands = await rows(tx, `SELECT l.id AS line_id, l.item_id, o.warehouse_id, o.order_no, o.order_date,
      COALESCE(l.confirmed_date, l.requested_date, o.order_date) AS demand_date,
      (l.ordered_quantity - l.shipped_quantity) AS quantity
      FROM sales_order_lines l JOIN sales_orders o ON o.id=l.order_id
      WHERE o.status IN ('OPEN','PARTIAL')${orgFilterSql} ORDER BY l.id`, orgScope ?? []);
    const pirs = await rows(tx, 'SELECT * FROM planned_independent_requirements WHERE status=? ORDER BY id', ['OPEN']);
    const forecasts = forecastVersionFilter
      ? await rows(tx, "SELECT * FROM demand_forecasts WHERE status='OPEN' AND forecast_version=? ORDER BY forecast_date, id", [forecastVersionFilter])
      : await rows(tx, "SELECT * FROM demand_forecasts WHERE status='OPEN' ORDER BY forecast_date, id");
    const sourceRows = await rows(tx, 'SELECT * FROM item_sources WHERE active_flag=1 ORDER BY priority, id');
    const sourcesByKey = new Map();
    for (const source of sourceRows) bucketPush(sourcesByKey, `${Number(source.item_id)}:${Number(source.warehouse_id)}`, source);
    const purchaseSupplies = await rows(tx, `SELECT l.id AS line_id, l.item_id, o.warehouse_id, o.order_no, COALESCE(o.expected_date, o.order_date) AS due_date,
      (l.ordered_quantity - l.received_quantity) AS quantity
      FROM purchase_order_lines l JOIN purchase_orders o ON o.id=l.order_id
      WHERE o.status IN ('OPEN','PARTIAL') ORDER BY l.id`);
    const productionSupplies = await rows(tx, `SELECT id AS order_id, order_no, output_item_id AS item_id, warehouse_id, COALESCE(due_date, order_date) AS due_date,
      (planned_quantity - completed_quantity) AS quantity
      FROM production_orders WHERE status IN ('OPEN','IN_PROGRESS') ORDER BY id`);
    const productionOrderComponents = await rows(tx, `SELECT id AS order_id, order_no, output_item_id, warehouse_id, order_date,
      (planned_quantity - issued_quantity) AS remaining_to_issue
      FROM production_orders WHERE status IN ('OPEN','IN_PROGRESS') ORDER BY id`);
    const firmProposals = await rows(tx, `SELECT p.id, p.item_id, p.warehouse_id, p.source_warehouse_id, p.quantity, p.receipt_date, p.release_date, p.proposal_type
      FROM mrp_proposals p WHERE p.status='FIRMED' ORDER BY p.id`);

    const snapshotForHash = {
      horizonStart,
      horizonEnd,
      warehouseId: warehouseId ? Number(warehouseId) : null,
      timeFenceDays: fenceDays,
      forecastConsumptionDays: consumptionWindow,
      forecastConsumptionStrategy: consumptionStrategy,
      forecastVersion: forecastVersionFilter,
      finiteCapacity: capacityConstrained,
      capacityPriorityWeight: priorityWeight,
      itemPriorities: [...priorityByItem.entries()].sort((a, b) => a[0] - b[0]),
      scopeOrgUnitIds: orgScope,
      itemSources: sourceRows.map((source) => ({ itemId: toNumber(source.item_id), warehouseId: toNumber(source.warehouse_id), sourceWarehouseId: toNumber(source.source_warehouse_id), priority: toNumber(source.priority), transportLeadTimeDays: toNumber(source.transport_lead_time_days), transferTransitDays: toNumber(source.transfer_transit_days), maxTransferPerDay: toNumber(source.max_transfer_per_day) })),
      calendar: calendarRows.map((row) => ({ date: String(row.calendar_date).slice(0, 10), isWorkday: Number(row.is_workday), capacityMinutes: Number(row.capacity_minutes ?? 0) })),
      items: items.map((item) => ({ id: item.id, code: item.code, procurementType: item.procurement_type, leadTimeDays: item.lead_time_days, safetyStock: item.safety_stock, minOrderQty: item.min_order_qty, orderMultiple: item.order_multiple, fixedOrderQty: item.fixed_order_qty, maxOrderQty: item.max_order_qty, sourceWarehouseId: item.source_warehouse_id, timeFenceDays: item.time_fence_days })),
      boms: [...bomByOutput.entries()].sort((a, b) => a[0] - b[0]).map(([outputId, bom]) => ({ outputId, bomId: bom.bomId, lines: bom.lines })),
      balances: balances.map((row) => ({ itemId: toNumber(row.item_id), warehouseId: toNumber(row.warehouse_id), quantity: toNumber(row.quantity), qualityQuantity: toNumber(row.quality_quantity), blockedQuantity: toNumber(row.blocked_quantity), id: toNumber(row.id) })),
      salesDemands: salesDemands.map((row) => ({ lineId: toNumber(row.line_id), itemId: toNumber(row.item_id), warehouseId: toNumber(row.warehouse_id), quantity: toNumber(row.quantity), date: row.demand_date })),
      pirs: pirs.map((row) => ({ id: toNumber(row.id), itemId: toNumber(row.item_id), warehouseId: toNumber(row.warehouse_id), quantity: toNumber(row.quantity), date: row.requirement_date })),
      forecasts: forecasts.map((row) => ({ id: toNumber(row.id), itemId: toNumber(row.item_id), warehouseId: toNumber(row.warehouse_id), quantity: toNumber(row.quantity), date: row.forecast_date })),
      purchaseSupplies: purchaseSupplies.map((row) => ({ lineId: toNumber(row.line_id), itemId: toNumber(row.item_id), warehouseId: toNumber(row.warehouse_id), quantity: toNumber(row.quantity), date: row.due_date })),
      productionSupplies: productionSupplies.map((row) => ({ orderId: toNumber(row.order_id), itemId: toNumber(row.item_id), warehouseId: toNumber(row.warehouse_id), quantity: toNumber(row.quantity), date: row.due_date })),
      productionOrderComponents: productionOrderComponents.map((row) => ({ orderId: toNumber(row.order_id), outputItemId: toNumber(row.output_item_id), warehouseId: toNumber(row.warehouse_id), remainingToIssue: toNumber(row.remaining_to_issue), date: row.order_date })),
      firmProposals: firmProposals.map((row) => ({ id: toNumber(row.id), itemId: toNumber(row.item_id), warehouseId: toNumber(row.warehouse_id), quantity: toNumber(row.quantity), date: row.receipt_date, releaseDate: row.release_date, proposalType: row.proposal_type })),
    };
    const inputHash = createHash('sha256').update(JSON.stringify(snapshotForHash)).digest('hex');
    const now = utcNow();
    const runNo = documentNo('MRP');
    let runId = null;
    if (!simulate) {
      const runResult = await tx.query(
        `INSERT INTO mrp_runs (run_no, horizon_start, horizon_end, warehouse_id, algorithm_version, input_hash, status, time_fence_days, forecast_consumption_strategy, finite_capacity, started_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [runNo, horizonStart, horizonEnd, warehouseId ?? null, ALGORITHM_VERSION, inputHash, 'RUNNING', fenceDays, consumptionStrategy, capacityConstrained ? 1 : 0, now, now],
      );
      runId = runResult.insertId;
    }

    const demandsByKey = new Map();
    const suppliesByKey = new Map();
    const balanceByKey = new Map();
    const elements = [];
    const keyOf = (itemId, whId) => `${itemId}:${whId}`;
    const addElement = (itemId, whId, element) => {
      elements.push({ itemId, warehouseId: whId, ...element });
    };
    const within = (row) => warehouseSet.has(toNumber(row.warehouse_id)) && itemById.has(toNumber(row.item_id));
    const effectiveDate = (rawDate) => {
      const value = String(rawDate).slice(0, 10);
      if (value < horizonStart) return { date: horizonStart, reason: 'PAST_DUE_CLAMPED_TO_HORIZON' };
      return { date: value, reason: null };
    };

    for (const row of balances) {
      const key = keyOf(toNumber(row.item_id), toNumber(row.warehouse_id));
      balanceByKey.set(key, { quantity: toNumber(row.quantity), quality: toNumber(row.quality_quantity), blocked: toNumber(row.blocked_quantity), balanceId: toNumber(row.id) });
      if (!warehouseSet.has(toNumber(row.warehouse_id)) || !itemById.has(toNumber(row.item_id))) continue;
      if (toNumber(row.quantity) > 0) {
        addElement(toNumber(row.item_id), toNumber(row.warehouse_id), { elementType: 'ON_HAND_STOCK', direction: 'SUPPLY', quantity: toNumber(row.quantity), dueDate: horizonStart, sourceType: 'INVENTORY_BALANCE', sourceId: toNumber(row.id), includedFlag: 1, reason: null });
      }
      if (toNumber(row.quality_quantity) > 0) {
        addElement(toNumber(row.item_id), toNumber(row.warehouse_id), { elementType: 'QUALITY_STOCK', direction: 'SUPPLY', quantity: toNumber(row.quality_quantity), dueDate: horizonStart, sourceType: 'INVENTORY_BALANCE', sourceId: toNumber(row.id), includedFlag: 0, reason: 'QUALITY_STOCK_EXCLUDED' });
      }
      if (toNumber(row.blocked_quantity) > 0) {
        addElement(toNumber(row.item_id), toNumber(row.warehouse_id), { elementType: 'BLOCKED_STOCK', direction: 'SUPPLY', quantity: toNumber(row.blocked_quantity), dueDate: horizonStart, sourceType: 'INVENTORY_BALANCE', sourceId: toNumber(row.id), includedFlag: 0, reason: 'BLOCKED_STOCK_EXCLUDED' });
      }
    }

    const salesDemandEntries = [];
    for (const row of salesDemands) {
      if (!within(row)) continue;
      const itemId = toNumber(row.item_id);
      const whId = toNumber(row.warehouse_id);
      if (requestedItemIds && !requestedItemIds.has(itemId)) continue;
      const quantity = toNumber(row.quantity);
      if (!(quantity > 0)) continue;
      // Confirmed delivery date wins over requested date, which wins over order date.
      const rawDate = String(row.demand_date).slice(0, 10);
      if (rawDate > horizonEnd) continue;
      const { date, reason } = effectiveDate(rawDate);
      bucketPush(demandsByKey, keyOf(itemId, whId), { quantity, dueDate: date, sourceType: 'SALES_ORDER_LINE', sourceId: toNumber(row.line_id), sourceNo: row.order_no });
      addElement(itemId, whId, { elementType: 'SALES_ORDER', direction: 'DEMAND', quantity, dueDate: date, sourceType: 'SALES_ORDER_LINE', sourceId: toNumber(row.line_id), includedFlag: 1, reason });
      salesDemandEntries.push({ key: keyOf(itemId, whId), itemId, date, quantity });
    }

    for (const row of pirs) {
      if (!within(row)) continue;
      const itemId = toNumber(row.item_id);
      const whId = toNumber(row.warehouse_id);
      if (requestedItemIds && !requestedItemIds.has(itemId)) continue;
      const quantity = toNumber(row.quantity);
      if (!(quantity > 0)) continue;
      const rawDate = String(row.requirement_date).slice(0, 10);
      if (rawDate > horizonEnd) continue;
      const { date, reason } = effectiveDate(rawDate);
      bucketPush(demandsByKey, keyOf(itemId, whId), { quantity, dueDate: date, sourceType: 'PIR', sourceId: toNumber(row.id), sourceNo: `PIR-${row.id}` });
      addElement(itemId, whId, { elementType: 'PLANNED_INDEPENDENT_REQUIREMENT', direction: 'DEMAND', quantity, dueDate: date, sourceType: 'PIR', sourceId: toNumber(row.id), includedFlag: 1, reason });
    }

    // Demand forecast: real sales orders consume forecasts inside the consumption window (nearest date first).
    const forecastStates = forecasts.filter((row) => within(row) && (!requestedItemIds || requestedItemIds.has(toNumber(row.item_id))) && toNumber(row.quantity) > 0 && String(row.forecast_date).slice(0, 10) <= horizonEnd)
      .map((row) => ({ id: toNumber(row.id), itemId: toNumber(row.item_id), warehouseId: toNumber(row.warehouse_id), forecastDate: String(row.forecast_date).slice(0, 10), original: toNumber(row.quantity), remaining: toNumber(row.quantity), consumed: 0 }));
    const forecastByKey = new Map();
    for (const forecast of forecastStates) bucketPush(forecastByKey, keyOf(forecast.itemId, forecast.warehouseId), forecast);
    let forecastConsumedQuantity = 0;
    for (const demand of salesDemandEntries) {
      // Per-item forecast consumption window overrides the run-level window when configured.
      const itemConsumptionDays = Number(itemById.get(demand.itemId)?.forecast_consumption_days ?? 0) > 0
        ? Math.round(Number(itemById.get(demand.itemId).forecast_consumption_days)) : consumptionWindow;
      const candidates = (forecastByKey.get(demand.key) ?? [])
        .filter((forecast) => forecast.remaining > 0 && Math.abs(dayDiff(forecast.forecastDate, demand.date)) <= itemConsumptionDays)
        .sort((left, right) => {
          const leftDiff = dayDiff(left.forecastDate, demand.date);
          const rightDiff = dayDiff(right.forecastDate, demand.date);
          if (consumptionStrategy === 'FORWARD') {
            // Prefer forecasts on/after the sales order date, earliest first; then past forecasts latest first.
            const leftRank = leftDiff >= 0 ? 0 : 1;
            const rightRank = rightDiff >= 0 ? 0 : 1;
            return leftRank - rightRank || (leftRank === 0 ? leftDiff - rightDiff : rightDiff - leftDiff) || left.id - right.id;
          }
          if (consumptionStrategy === 'BACKWARD') {
            // Prefer forecasts on/before the sales order date, latest first; then future forecasts earliest first.
            const leftRank = leftDiff <= 0 ? 0 : 1;
            const rightRank = rightDiff <= 0 ? 0 : 1;
            return leftRank - rightRank || (leftRank === 0 ? rightDiff - leftDiff : leftDiff - rightDiff) || left.id - right.id;
          }
          return Math.abs(leftDiff) - Math.abs(rightDiff) || (left.forecastDate <= right.forecastDate ? -1 : 1) || left.id - right.id;
        });
      let quantityLeft = demand.quantity;
      for (const forecast of candidates) {
        if (!(quantityLeft > 0)) break;
        const take = roundQuantity(Math.min(forecast.remaining, quantityLeft));
        if (!(take > 0)) continue;
        forecast.remaining = roundQuantity(forecast.remaining - take);
        forecast.consumed = roundQuantity(forecast.consumed + take);
        forecastConsumedQuantity = roundQuantity(forecastConsumedQuantity + take);
        quantityLeft = roundQuantity(quantityLeft - take);
      }
    }
    let forecastRemainingQuantity = 0;
    for (const forecast of forecastStates) {
      const key = keyOf(forecast.itemId, forecast.warehouseId);
      if (forecast.consumed > 0) {
        addElement(forecast.itemId, forecast.warehouseId, { elementType: 'FORECAST_CONSUMPTION', direction: 'DEMAND', quantity: forecast.consumed, dueDate: forecast.forecastDate, sourceType: 'FORECAST', sourceId: forecast.id, includedFlag: 0, reason: 'FORECAST_CONSUMED_BY_SALES_ORDERS' });
      }
      if (forecast.remaining > 0) {
        const { date, reason } = effectiveDate(forecast.forecastDate);
        bucketPush(demandsByKey, key, { quantity: forecast.remaining, dueDate: date, sourceType: 'FORECAST', sourceId: forecast.id, sourceNo: `FC-${forecast.id}` });
        addElement(forecast.itemId, forecast.warehouseId, { elementType: 'DEMAND_FORECAST', direction: 'DEMAND', quantity: forecast.remaining, dueDate: date, sourceType: 'FORECAST', sourceId: forecast.id, includedFlag: 1, reason: forecast.consumed > 0 ? `FORECAST_PARTIALLY_CONSUMED:${forecast.consumed}` : reason });
        forecastRemainingQuantity = roundQuantity(forecastRemainingQuantity + forecast.remaining);
      }
    }

    for (const row of purchaseSupplies) {
      if (!within(row)) continue;
      const itemId = toNumber(row.item_id);
      const whId = toNumber(row.warehouse_id);
      if (requestedItemIds && !requestedItemIds.has(itemId)) continue;
      const quantity = toNumber(row.quantity);
      if (!(quantity > 0)) continue;
      const rawDate = String(row.due_date).slice(0, 10);
      if (rawDate > horizonEnd) continue;
      const { date, reason } = effectiveDate(rawDate);
      bucketPush(suppliesByKey, keyOf(itemId, whId), { quantity, dueDate: date, sourceType: 'PURCHASE_ORDER_LINE', sourceId: toNumber(row.line_id), sourceNo: row.order_no });
      addElement(itemId, whId, { elementType: 'PURCHASE_ORDER', direction: 'SUPPLY', quantity, dueDate: date, sourceType: 'PURCHASE_ORDER_LINE', sourceId: toNumber(row.line_id), includedFlag: 1, reason });
    }

    for (const row of productionSupplies) {
      if (!within(row)) continue;
      const itemId = toNumber(row.item_id);
      const whId = toNumber(row.warehouse_id);
      if (requestedItemIds && !requestedItemIds.has(itemId)) continue;
      const quantity = toNumber(row.quantity);
      if (!(quantity > 0)) continue;
      const rawDate = String(row.due_date).slice(0, 10);
      if (rawDate > horizonEnd) continue;
      const { date, reason } = effectiveDate(rawDate);
      bucketPush(suppliesByKey, keyOf(itemId, whId), { quantity, dueDate: date, sourceType: 'PRODUCTION_ORDER', sourceId: toNumber(row.order_id), sourceNo: row.order_no });
      addElement(itemId, whId, { elementType: 'PRODUCTION_ORDER', direction: 'SUPPLY', quantity, dueDate: date, sourceType: 'PRODUCTION_ORDER', sourceId: toNumber(row.order_id), includedFlag: 1, reason });
    }

    for (const order of productionOrderComponents) {
      const whId = toNumber(order.warehouse_id);
      if (!warehouseSet.has(whId)) continue;
      const remaining = toNumber(order.remaining_to_issue);
      if (!(remaining > 0)) continue;
      const bom = bomByOutput.get(toNumber(order.output_item_id));
      if (!bom) continue;
      const rawDate = String(order.order_date).slice(0, 10);
      if (rawDate > horizonEnd) continue;
      const { date, reason } = effectiveDate(rawDate);
      for (const line of bom.lines) {
        const componentId = line.componentItemId;
        if (!itemById.has(componentId)) continue;
        if (requestedItemIds && !requestedItemIds.has(componentId)) continue;
        const quantity = roundQuantity(remaining * line.quantityPerUnit);
        if (!(quantity > 0)) continue;
        // Open production orders reserve components that have not been issued yet.
        bucketPush(demandsByKey, keyOf(componentId, whId), { quantity, dueDate: date, sourceType: 'PRODUCTION_ORDER_COMPONENT', sourceId: toNumber(order.order_id), sourceNo: order.order_no });
        addElement(componentId, whId, { elementType: 'PRODUCTION_ORDER_COMPONENT', direction: 'DEMAND', quantity, dueDate: date, sourceType: 'PRODUCTION_ORDER', sourceId: toNumber(order.order_id), includedFlag: 1, reason });
      }
    }

    for (const row of firmProposals) {
      if (!within(row)) continue;
      const itemId = toNumber(row.item_id);
      const whId = toNumber(row.warehouse_id);
      if (requestedItemIds && !requestedItemIds.has(itemId)) continue;
      const quantity = toNumber(row.quantity);
      if (quantity <= 0) continue;
      const rawDate = String(row.receipt_date).slice(0, 10);
      if (rawDate <= horizonEnd) {
        const { date } = effectiveDate(rawDate);
        bucketPush(suppliesByKey, keyOf(itemId, whId), { quantity, dueDate: date, sourceType: 'MRP_FIRM_PROPOSAL', sourceId: toNumber(row.id), sourceNo: `MRP-${row.id}` });
        addElement(itemId, whId, { elementType: 'FIRM_PROPOSAL', direction: 'SUPPLY', quantity, dueDate: date, sourceType: 'MRP_PROPOSAL', sourceId: toNumber(row.id), includedFlag: 1, reason: null });
      }
      // A firmed planned production order still consumes components; explode its BOM so lower-level shortages are planned.
      if (row.proposal_type === 'PLANNED_ORDER') {
        const bom = bomByOutput.get(itemId);
        if (bom && bom.lines.length) {
          const rawRelease = String(row.release_date).slice(0, 10);
          const componentDue = rawRelease < horizonStart ? horizonStart : rawRelease;
          if (componentDue <= horizonEnd) {
            for (const line of bom.lines) {
              const component = itemById.get(line.componentItemId);
              if (!component) continue;
              const componentQuantity = roundQuantity(quantity * line.quantityPerUnit);
              if (!(componentQuantity > 0)) continue;
              bucketPush(demandsByKey, keyOf(line.componentItemId, whId), { quantity: componentQuantity, dueDate: componentDue, sourceType: 'MRP_FIRM_PROPOSAL', sourceId: toNumber(row.id), sourceNo: `MRP-${row.id}` });
              addElement(line.componentItemId, whId, { elementType: 'DEPENDENT_DEMAND', direction: 'DEMAND', quantity: componentQuantity, dueDate: componentDue, sourceType: 'MRP_FIRM_PROPOSAL', sourceId: toNumber(row.id), includedFlag: 1, reason: rawRelease < horizonStart ? 'COMPONENT_DATE_CLAMPED_TO_HORIZON' : null });
            }
          }
        }
      }
    }

    const levels = highestLevels(items, bomByOutput);
    const sortedItems = [...items].sort((a, b) => (levels.get(a.id) - levels.get(b.id)) || a.code.localeCompare(b.code));
    const summary = {
      itemCount: 0, proposalCount: 0, purchaseProposalCount: 0, plannedOrderCount: 0, stockTransferProposalCount: 0,
      infeasibleProposalCount: 0, bucketCount: 0, exceptionCount: 0, exceptions: {},
      forecastConsumedQuantity, forecastRemainingQuantity, forecastDemandCount: forecastStates.filter((forecast) => forecast.remaining > 0).length,
      timeFenceSkippedCount: 0, calendarAdjustedCount: 0, simulated: Boolean(simulate), capacityDelayedCount: 0,
      autoFirmedCount: 0, refirmedCount: 0, levelCapacity: levelingEnabled, leveledProposalCount: 0,
      capacityPriorityWeight: priorityWeight, priorityWeightedCount: 0,
      transferSplitCount: 0, transferPriorityConflictCount: 0, inTransitTransferCount: 0,
    };
    // Source-warehouse availability tracking for transfers: once a transfer is planned out of a source
    // warehouse its quantity is reserved so later proposals do not promise the same source stock twice.
    const transferReserved = new Map();
    // While a shortage can only be released before the horizon start it is reported once as infeasible and
    // not counted as supply; later buckets reuse that held exception until a feasible release date is reached.
    const infeasibleCoverage = new Map();
    const fenceCoverage = new Map();
    const pendingProposals = [];
    let tempProposalId = 0;
    const fenceEnd = fenceDays > 0 ? addDays(horizonStart, fenceDays - 1) : null;
    const exceptionLabels = { BOM_MISSING: '缺少有效 BOM', BOM_COMPONENT_INACTIVE: 'BOM 组件停用或不存在', LOT_SPLIT: '批量拆分', INSIDE_TIME_FENCE: '计划时界内冻结', CAPACITY_DELAYED: '有限产能顺延' };
    const capacityProposals = [];

    // Process warehouses in descending id so a distribution warehouse (typically created later) is planned
    // before its central source warehouse, allowing same-run transfer dependent demand.
    const processingWarehouses = [...warehouses].sort((left, right) => right - left);
    for (const warehouse of processingWarehouses) {
      for (const item of sortedItems) {
        const itemId = item.id;
        if (requestedItemIds && !requestedItemIds.has(itemId)) continue;
        const key = keyOf(itemId, warehouse);
        const opening = balanceByKey.get(key) ?? { quantity: 0, quality: 0, blocked: 0 };
        const hasDirectDemand = (demandsByKey.get(key) ?? []).length > 0;
        const hasSupply = (suppliesByKey.get(key) ?? []).length > 0;
        const hasStock = opening.quantity > 0 || opening.quality > 0 || opening.blocked > 0;
        // Safety stock is item-level; when no warehouse scope is supplied, only replenish the first active warehouse if there is no other activity.
        const safetyApplies = item.safety_stock > 0 && (!warehouseId && !hasDirectDemand && !hasSupply && !hasStock ? warehouse === firstWarehouseId : true);
        const safety = safetyApplies ? item.safety_stock : 0;
        if (!hasDirectDemand && !hasSupply && !hasStock && !(safety > 0)) continue;
        summary.itemCount += 1;
        // Time fence precedence: item-level override > MRP item-group fence > run-level fence.
        const groupFenceDays = item.item_group_id ? Number(groupFenceById.get(Number(item.item_group_id)) ?? 0) : 0;
        const itemFenceDays = Number(item.time_fence_days) > 0 ? Math.round(Number(item.time_fence_days)) : groupFenceDays > 0 ? groupFenceDays : fenceDays;
        const fenceEnd = itemFenceDays > 0 ? addDays(horizonStart, itemFenceDays - 1) : null;
        const explicitSources = (sourcesByKey.get(key) ?? [])
          .filter((source) => Number(source.source_warehouse_id) !== warehouse && allWarehouses.includes(Number(source.source_warehouse_id)))
          .sort((left, right) => Number(left.priority ?? 1) - Number(right.priority ?? 1) || Number(left.id) - Number(right.id));
        const transferOptions = explicitSources.length
          ? explicitSources.map((source) => ({
            sourceWarehouseId: Number(source.source_warehouse_id),
            transportLeadTimeDays: Math.max(0, Math.round(Number(source.transport_lead_time_days ?? 0))),
            transitDays: Math.max(0, Math.round(Number(source.transfer_transit_days ?? 0))),
            maxTransferPerDay: Math.max(0, Number(source.max_transfer_per_day ?? 0)),
            minTransferQuantity: Math.max(0, Number(source.min_transfer_quantity ?? 0)),
            transferMultiple: Math.max(0, Number(source.transfer_multiple ?? 0)),
          }))
          : (item.source_warehouse_id && item.source_warehouse_id !== warehouse && allWarehouses.includes(item.source_warehouse_id)
            ? [{ sourceWarehouseId: item.source_warehouse_id, transportLeadTimeDays: 0, transitDays: 0, maxTransferPerDay: 0, minTransferQuantity: 0, transferMultiple: 0 }] : []);
        const transferOption = transferOptions[0] ?? null;
        const demandByDate = new Map();
        const supplyByDate = new Map();
        for (const demand of demandsByKey.get(key) ?? []) bucketPush(demandByDate, demand.dueDate, demand);
        for (const supply of suppliesByKey.get(key) ?? []) bucketPush(supplyByDate, supply.dueDate, supply);
        let projected = roundQuantity(opening.quantity);
        for (let offset = 0; offset < horizonDays; offset += 1) {
          const date = addDays(horizonStart, offset);
          const demandEntries = demandByDate.get(date) ?? [];
          const demand = roundQuantity(demandEntries.reduce((sum, entry) => sum + entry.quantity, 0));
          const supplyEntries = supplyByDate.get(date) ?? [];
          const supply = roundQuantity(supplyEntries.reduce((sum, entry) => sum + entry.quantity, 0));
          const availableBefore = roundQuantity(projected + supply);
          const shortage = roundQuantity(Math.max(0, demand + safety - availableBefore));
          const leadTimeDays = transferOption ? transferOption.transportLeadTimeDays + transferOption.transitDays : item.lead_time_days;
          const releaseDate = workdayBack(date, leadTimeDays);
          const calendarAdjusted = releaseDate !== addDays(date, -leadTimeDays);
          let shortageToPlan = shortage;
          const heldInfeasible = infeasibleCoverage.get(key) ?? 0;
          if (heldInfeasible > 0) {
            if (releaseDate < horizonStart) shortageToPlan = roundQuantity(Math.max(0, shortage - heldInfeasible));
            else infeasibleCoverage.delete(key);
          }
          // Inside the planning time fence no new supply proposal is created; the unmet shortage is held
          // as an exception until a release date outside the fence becomes available.
          const insideFence = fenceEnd !== null && releaseDate >= horizonStart && releaseDate <= fenceEnd;
          if (insideFence) {
            const heldFence = fenceCoverage.get(key) ?? 0;
            const newlyFrozen = roundQuantity(Math.max(0, shortageToPlan - heldFence));
            if (newlyFrozen > 0) {
              fenceCoverage.set(key, roundQuantity(heldFence + newlyFrozen));
              summary.exceptionCount += 1;
              summary.exceptions.INSIDE_TIME_FENCE = (summary.exceptions.INSIDE_TIME_FENCE ?? 0) + 1;
              summary.timeFenceSkippedCount += 1;
            }
            shortageToPlan = 0;
          } else if (fenceCoverage.has(key)) {
            fenceCoverage.delete(key);
          }
          let plannedReceipt = 0;
          if (shortageToPlan > 0) {
            const originalShortage = shortageToPlan;
            const planEntries = [];
            if (transferOptions.length) {
              // Multi-source transfer with priority conflict resolution: try sources in priority order, cap each
              // at its unreserved stock, and fall back to the next source / local procurement for the remainder.
              // Transit days shift the release date; maxTransferPerDay splits a transfer across daily buckets.
              let remainingShortage = shortageToPlan;
              for (const option of transferOptions) {
                if (!(remainingShortage > QTY_EPSILON)) break;
                const sourceKey = keyOf(itemId, option.sourceWarehouseId);
                const sourceBalance = balanceByKey.get(sourceKey);
                const sourceAvailable = roundQuantity((sourceBalance?.quantity ?? 0) - (transferReserved.get(sourceKey) ?? 0));
                const transferMinimum = option.minTransferQuantity;
                const transferMultiple = option.transferMultiple;
                let desired = remainingShortage;
                if (transferMinimum > 0 && desired < transferMinimum) desired = transferMinimum;
                if (transferMultiple > 0) desired = Math.ceil(desired / transferMultiple - 1e-9) * transferMultiple;
                // When the source warehouse is itself inside this planning scope its own MRP pass nets the
                // transfer demand against its stock and replenishes any shortfall, so the transfer is not
                // capped here. When the source is outside the scope (single-warehouse run) only its currently
                // unreserved stock can be promised; excess demand falls back to the next source / local order.
                const sourceInPlan = warehouseSet.has(option.sourceWarehouseId);
                let transferQuantity = 0;
                if (sourceInPlan || sourceAvailable > 0) {
                  let capped = sourceInPlan ? desired : Math.min(desired, sourceAvailable);
                  if (transferMinimum > 0 && capped < transferMinimum - QTY_EPSILON) capped = 0;
                  if (transferMultiple > 0 && capped > 0) capped = Math.floor((capped + QTY_EPSILON) / transferMultiple) * transferMultiple;
                  transferQuantity = roundQuantity(Math.max(0, capped));
                }
                if (!(transferQuantity > 0)) {
                  if (transferOptions.length > 1) summary.transferPriorityConflictCount += 1;
                  continue;
                }
                if (transferQuantity + QTY_EPSILON < remainingShortage) summary.transferPriorityConflictCount += 1;
                transferReserved.set(sourceKey, roundQuantity((transferReserved.get(sourceKey) ?? 0) + transferQuantity));
                const lead = option.transportLeadTimeDays + option.transitDays;
                if (option.maxTransferPerDay > 0 && transferQuantity > option.maxTransferPerDay + QTY_EPSILON) {
                  let left = transferQuantity;
                  let dayOffset = 0;
                  while (left > QTY_EPSILON && dayOffset < 400) {
                    const chunkQuantity = roundQuantity(Math.min(option.maxTransferPerDay, left));
                    const chunkReceiptDate = addDays(date, dayOffset);
                    planEntries.push({
                      type: 'STOCK_TRANSFER', quantity: chunkQuantity, sourceWarehouseId: option.sourceWarehouseId,
                      receiptDate: chunkReceiptDate, releaseDate: workdayBack(chunkReceiptDate, lead), transitDays: option.transitDays,
                    });
                    if (dayOffset > 0) bucketPush(supplyByDate, chunkReceiptDate, { quantity: chunkQuantity, dueDate: chunkReceiptDate, sourceType: 'STOCK_TRANSFER', sourceId: null, sourceNo: 'MRP-TRANSFER' });
                    left = roundQuantity(left - chunkQuantity);
                    dayOffset += 1;
                    summary.transferSplitCount += 1;
                  }
                } else {
                  planEntries.push({
                    type: 'STOCK_TRANSFER', quantity: transferQuantity, sourceWarehouseId: option.sourceWarehouseId,
                    receiptDate: date, releaseDate: workdayBack(date, lead), transitDays: option.transitDays,
                  });
                }
                if (option.transitDays > 0) summary.inTransitTransferCount += 1;
                remainingShortage = transferQuantity + QTY_EPSILON >= remainingShortage ? 0 : roundQuantity(remainingShortage - transferQuantity);
              }
              shortageToPlan = remainingShortage;
            }
            if (shortageToPlan > QTY_EPSILON) {
              const fallbackType = item.procurement_type === 'MAKE' ? 'PLANNED_ORDER' : 'PURCHASE_REQUISITION';
              const fallbackChunks = computeLotChunks(shortageToPlan, {
                minimum: item.min_order_qty,
                maximum: item.max_order_qty,
                multiple: item.order_multiple,
                fixed: item.fixed_order_qty,
              });
              for (const chunk of fallbackChunks) {
                if (chunk > 0) planEntries.push({ type: fallbackType, quantity: chunk, sourceWarehouseId: null });
              }
            }
            const infeasible = releaseDate < horizonStart;
            const sameTypeCount = (type) => planEntries.filter((entry) => entry.type === type).length;
            const matrixException = proposalType => {
              if (proposalType !== 'PLANNED_ORDER') return null;
              const bom = bomByOutput.get(itemId);
              if (!bom || !bom.lines.length) return 'BOM_MISSING';
              if (bom.lines.some((line) => !itemById.has(line.componentItemId))) return 'BOM_COMPONENT_INACTIVE';
              return null;
            };
            const unit = item.unit;
            const itemPriority = priorityByItem.get(itemId) ?? 0;
            if (calendarAdjusted) summary.calendarAdjustedCount += 1;
            for (const entry of planEntries) {
              const proposalType = entry.type;
              const sourceWarehouseId = entry.sourceWarehouseId;
              const entryReceiptDate = entry.receiptDate ?? date;
              const entryReleaseDate = entry.releaseDate ?? releaseDate;
              const entryInfeasible = entryReleaseDate < horizonStart;
              const baseException = matrixException(proposalType);
              const chunk = entry.quantity;
              const lotSplit = (proposalType === 'PURCHASE_REQUISITION' || proposalType === 'PLANNED_ORDER') && sameTypeCount(proposalType) > 1;
              const exceptionCode = entryInfeasible ? 'RELEASE_DATE_BEFORE_HORIZON' : (baseException ?? (lotSplit ? 'LOT_SPLIT' : null));
              const nestedException = entryInfeasible && baseException ? `；${exceptionLabels[baseException] ?? baseException}` : '';
              const reason = entryInfeasible
                ? `不可行：下达日 ${entryReleaseDate} 早于计划期起始日 ${horizonStart}，未计入预计可用量（净需求 ${originalShortage}：需求 ${demand} + 安全库存 ${safety} - 可用 ${availableBefore}${nestedException}）`
                : `净需求 ${originalShortage}（需求 ${demand} + 安全库存 ${safety} - 可用 ${availableBefore}）${calendarAdjusted ? `；工厂日历调整下达日 ${entryReleaseDate}` : ''}${entry.transitDays > 0 ? `；在途 ${entry.transitDays} 天` : ''}`;
              const coveredJson = JSON.stringify(demandEntries.map((item) => ({ sourceType: item.sourceType, sourceId: item.sourceId, sourceNo: item.sourceNo, quantity: item.quantity })));
              let proposalId;
              if (simulate) {
                tempProposalId -= 1;
                proposalId = tempProposalId;
                pendingProposals.push({
                  id: proposalId, run_id: null, proposal_type: proposalType, item_id: itemId, warehouse_id: warehouse,
                  source_warehouse_id: sourceWarehouseId, quantity: chunk, unit, release_date: entryReleaseDate, receipt_date: entryReceiptDate,
                  status: 'PROPOSED', feasible_flag: entryInfeasible ? 0 : 1, exception_code: exceptionCode, reason, covered_json: coveredJson, priority: itemPriority, queue_seq: 0,
                });
              } else {
                const proposalInsert = await tx.query(
                  `INSERT INTO mrp_proposals
                    (run_id, proposal_type, item_id, warehouse_id, source_warehouse_id, quantity, unit, release_date, receipt_date, status, feasible_flag, exception_code, reason, covered_json, priority, queue_seq, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
                  [runId, proposalType, itemId, warehouse, sourceWarehouseId, chunk, unit, entryReleaseDate, entryReceiptDate, 'PROPOSED', entryInfeasible ? 0 : 1, exceptionCode, reason, coveredJson, itemPriority, now, now],
                );
                proposalId = proposalInsert.insertId;
              }
              if (proposalType === 'PLANNED_ORDER' && !entryInfeasible) {
                capacityProposals.push({ proposalId, itemId, quantity: chunk, releaseDate: entryReleaseDate, receiptDate: entryReceiptDate, priority: itemPriority });
              }
              summary.proposalCount += 1;
              if (proposalType === 'PURCHASE_REQUISITION') summary.purchaseProposalCount += 1;
              else if (proposalType === 'PLANNED_ORDER') summary.plannedOrderCount += 1;
              else summary.stockTransferProposalCount += 1;
              if (exceptionCode) {
                summary.exceptionCount += 1;
                summary.exceptions[exceptionCode] = (summary.exceptions[exceptionCode] ?? 0) + 1;
              }
              if (entryInfeasible) {
                // Keep the unmet shortage visible in the trace and do not explode components for a release that cannot happen.
                summary.infeasibleProposalCount += 1;
                infeasibleCoverage.set(key, roundQuantity((infeasibleCoverage.get(key) ?? 0) + chunk));
                continue;
              }
              const bom = bomByOutput.get(itemId);
              if (proposalType === 'PLANNED_ORDER' && bom && bom.lines.length) {
                for (const line of bom.lines) {
                  const componentItemId = line.componentItemId;
                  const component = itemById.get(componentItemId);
                  if (!component) continue;
                  const componentQuantity = roundQuantity(chunk * line.quantityPerUnit);
                  if (!(componentQuantity > 0)) continue;
                  // Dependent demand is picked up when the lower-level component is processed later in the same run.
                  bucketPush(demandsByKey, keyOf(componentItemId, warehouse), { quantity: componentQuantity, dueDate: entryReleaseDate, sourceType: 'MRP_PROPOSAL', sourceId: proposalId, sourceNo: `MRP-${proposalId}` });
                  addElement(componentItemId, warehouse, { elementType: 'DEPENDENT_DEMAND', direction: 'DEMAND', quantity: componentQuantity, dueDate: entryReleaseDate, sourceType: 'MRP_PROPOSAL', sourceId: proposalId, includedFlag: 1, reason: null });
                }
              }
              if (proposalType === 'STOCK_TRANSFER' && warehouseSet.has(sourceWarehouseId)) {
                // The source warehouse must replenish what the transfer will ship out. Because the source
                // warehouse may itself be configured with a source, this creates a multi-level transfer chain;
                // each level adds a demand for its own source warehouse during the same run.
                bucketPush(demandsByKey, keyOf(itemId, sourceWarehouseId), { quantity: chunk, dueDate: entryReleaseDate, sourceType: 'STOCK_TRANSFER_DEMAND', sourceId: proposalId, sourceNo: `MRP-${proposalId}` });
                addElement(itemId, sourceWarehouseId, { elementType: 'TRANSFER_DEMAND', direction: 'DEMAND', quantity: chunk, dueDate: entryReleaseDate, sourceType: 'MRP_PROPOSAL', sourceId: proposalId, includedFlag: 1, reason: `调拨至仓库 ${warehouse}` });
              }
              if (entryReceiptDate === date) plannedReceipt = roundQuantity(plannedReceipt + chunk);
            }
          }
          projected = roundQuantity(availableBefore + plannedReceipt - demand);
          if (!simulate) {
            await tx.query(
              `INSERT INTO mrp_bucket_traces (run_id, item_id, warehouse_id, bucket_date, demand, supply, available_before, planned_receipt, projected_available, shortage, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [runId, itemId, warehouse, date, demand, supply, availableBefore, plannedReceipt, projected, shortage, now],
            );
          }
          summary.bucketCount += 1;
        }
      }
    }

    // Auto-firm: proposals whose receipt date falls inside the auto-firm window are created as FIRMED so the
    // next MRP run treats them as fixed supply instead of re-planning them. The FIRMED queue is then
    // re-sequenced by receipt/release date (queue_seq) so the execution queue follows the firm horizon.
    if (autoFirmWindowDays > 0) {
      const firmUntil = addDays(horizonStart, autoFirmWindowDays - 1);
      if (simulate) {
        const eligible = pendingProposals
          .filter((proposal) => proposal.feasible_flag === 1 && String(proposal.receipt_date) <= firmUntil)
          .sort((left, right) => String(left.receipt_date).localeCompare(String(right.receipt_date)) || String(left.release_date).localeCompare(String(right.release_date)) || left.id - right.id);
        eligible.forEach((proposal, index) => { proposal.queue_seq = index + 1; });
        summary.autoFirmedCount = eligible.length;
        summary.refirmedCount = eligible.length;
      } else {
        const firmResult = await tx.query("UPDATE mrp_proposals SET status='FIRMED', updated_at=? WHERE run_id=? AND status='PROPOSED' AND feasible_flag=1 AND receipt_date<=?", [now, runId, firmUntil]);
        summary.autoFirmedCount = Number(firmResult.affectedRows ?? summary.autoFirmedCount ?? 0);
        const queue = await rows(tx, 'SELECT id FROM mrp_proposals WHERE status=? AND receipt_date<=? ORDER BY receipt_date, release_date, id', ['FIRMED', firmUntil]);
        for (const [index, row] of queue.entries()) await tx.query('UPDATE mrp_proposals SET queue_seq=?, updated_at=? WHERE id=?', [index + 1, now, row.id]);
        summary.refirmedCount = queue.length;
      }
    }

    // Finite-capacity pass: planned production orders are scheduled against work-centre daily capacity
    // (factory calendar aware); when completion exceeds the planned receipt date the receipt is delayed.
    if (capacityConstrained && capacityProposals.length) {
      const routingRows = await rows(tx, `SELECT pr.output_item_id, pr.sequence_no, pr.standard_minutes_per_unit, pr.work_center_id, wc.daily_capacity_minutes
        FROM product_routings pr JOIN work_centers wc ON wc.id=pr.work_center_id WHERE pr.active_flag=1 AND wc.active_flag=1 ORDER BY pr.output_item_id, pr.sequence_no, pr.id`);
      const routingByItem = new Map();
      const centerCapacity = new Map();
      for (const row of routingRows) {
        bucketPush(routingByItem, Number(row.output_item_id), row);
        if (row.daily_capacity_minutes !== null && row.daily_capacity_minutes !== undefined) centerCapacity.set(Number(row.work_center_id), Number(row.daily_capacity_minutes));
      }
      const capacityUsage = new Map();
      const nextWorkdayDate = (date) => {
        let value = date;
        let guard = 0;
        while (!isWorkday(value) && guard < 3700) { value = addDays(value, 1); guard += 1; }
        return value;
      };
      const allocateMinutes = (workCenterId, minutes, fromDate) => {
        let date = nextWorkdayDate(fromDate);
        let left = Math.round(minutes);
        let guard = 0;
        let lastDate = date;
        if (levelingEnabled) {
          // Capacity levelling: spread load by choosing the workday within the horizon with the largest
          // remaining capacity (earliest on ties), instead of always loading the earliest day first.
          let bestDate = null;
          let bestAvailable = 0;
          let scanDate = date;
          let scanGuard = 0;
          while (scanDate <= horizonEnd && scanGuard < 1300) {
            const calendarCap = calendarCapacity.get(scanDate) ?? 0;
            const dailyCap = calendarCap > 0 ? calendarCap : (centerCapacity.get(workCenterId) ?? 480);
            const available = dailyCap - (capacityUsage.get(`${workCenterId}:${scanDate}`) ?? 0);
            if (available > bestAvailable) { bestAvailable = available; bestDate = scanDate; }
            scanDate = nextWorkdayDate(addDays(scanDate, 1));
            scanGuard += 1;
          }
          if (bestDate && bestAvailable > 0) {
            const take = Math.min(bestAvailable, left);
            capacityUsage.set(`${workCenterId}:${bestDate}`, (capacityUsage.get(`${workCenterId}:${bestDate}`) ?? 0) + take);
            left -= take;
            lastDate = bestDate;
            if (left <= 0) { summary.leveledProposalCount += 1; return lastDate; }
            date = nextWorkdayDate(addDays(bestDate, 1));
          }
        }
        while (left > 0 && guard < 4000) {
          const key = `${workCenterId}:${date}`;
          const calendarCap = calendarCapacity.get(date) ?? 0;
          const dailyCap = calendarCap > 0 ? calendarCap : (centerCapacity.get(workCenterId) ?? 480);
          const used = capacityUsage.get(key) ?? 0;
          const available = dailyCap - used;
          if (available > 0) {
            const take = Math.min(available, left);
            capacityUsage.set(key, used + take);
            left -= take;
            lastDate = date;
          }
          if (left > 0) { date = nextWorkdayDate(addDays(date, 1)); guard += 1; }
        }
        return lastDate;
      };
      const orderedProposals = [...capacityProposals].sort((left, right) => {
        if (levelingEnabled && priorityWeight > 0) {
          const leftScore = (left.priority ?? 0) * priorityWeight;
          const rightScore = (right.priority ?? 0) * priorityWeight;
          if (leftScore !== rightScore) return rightScore - leftScore;
        }
        return left.receiptDate.localeCompare(right.receiptDate) || left.proposalId - right.proposalId;
      });
      for (const entry of orderedProposals) {
        const route = routingByItem.get(entry.itemId);
        if (!route || !route.length) continue;
        if (levelingEnabled && priorityWeight > 0 && (entry.priority ?? 0) > 0) summary.priorityWeightedCount += 1;
        let cursor = entry.releaseDate;
        let completion = entry.receiptDate;
        for (const operation of route) {
          const minutes = Math.round(Number(entry.quantity) * Number(operation.standard_minutes_per_unit ?? 0));
          if (!(minutes > 0)) continue;
          cursor = allocateMinutes(Number(operation.work_center_id), minutes, cursor);
        }
        completion = cursor;
        if (completion <= entry.receiptDate) continue;
        summary.capacityDelayedCount += 1;
        summary.exceptionCount += 1;
        summary.exceptions.CAPACITY_DELAYED = (summary.exceptions.CAPACITY_DELAYED ?? 0) + 1;
        const delayNote = `；有限产能顺延：原预计到货 ${entry.receiptDate} → ${completion}`;
        if (simulate) {
          const target = pendingProposals.find((proposal) => proposal.id === entry.proposalId);
          if (target) {
            target.receipt_date = completion;
            target.exception_code = target.exception_code ?? 'CAPACITY_DELAYED';
            target.reason = `${target.reason}${delayNote}`;
          }
        } else {
          const current = (await rows(tx, 'SELECT exception_code, reason FROM mrp_proposals WHERE id=?', [entry.proposalId]))[0];
          if (current) {
            await tx.query('UPDATE mrp_proposals SET receipt_date=?, exception_code=?, reason=?, updated_at=? WHERE id=?',
              [completion, current.exception_code ?? 'CAPACITY_DELAYED', `${current.reason ?? ''}${delayNote}`, now, entry.proposalId]);
          }
        }
      }
    }
    if (simulate) {
      return { simulated: true, id: null, runNo: null, horizonStart, horizonEnd, horizonDays, warehouseId: warehouseId ?? null, timeFenceDays: fenceDays, forecastConsumptionDays: consumptionWindow, forecastConsumptionStrategy: consumptionStrategy, forecastVersion: forecastVersionFilter, finiteCapacity: capacityConstrained, levelCapacity: levelingEnabled, autoFirmDays: autoFirmWindowDays, algorithmVersion: ALGORITHM_VERSION, inputHash, status: 'SIMULATED', summary, proposals: pendingProposals };
    }

    for (const element of elements) {
      await tx.query(
        `INSERT INTO mrp_elements (run_id, item_id, warehouse_id, element_type, direction, quantity, due_date, source_type, source_id, included_flag, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [runId, element.itemId, element.warehouseId, element.elementType, element.direction, element.quantity, element.dueDate, element.sourceType ?? null, element.sourceId ?? null, element.includedFlag, element.reason ?? null, now],
      );
    }
    // Non-firm proposals from earlier runs are superseded by this completed run; firm/converted proposals are preserved.
    await tx.query("UPDATE mrp_proposals SET status='OBSOLETE', updated_at=? WHERE status='PROPOSED' AND run_id<>?", [now, runId]);
    await tx.query('UPDATE mrp_runs SET status=?, summary_json=?, completed_at=? WHERE id=?', ['COMPLETED', JSON.stringify(summary), utcNow(), runId]);
    return { id: runId, runNo, horizonStart, horizonEnd, horizonDays, warehouseId: warehouseId ?? null, timeFenceDays: fenceDays, forecastConsumptionDays: consumptionWindow, forecastConsumptionStrategy: consumptionStrategy, forecastVersion: forecastVersionFilter, finiteCapacity: capacityConstrained, levelCapacity: levelingEnabled, autoFirmDays: autoFirmWindowDays, algorithmVersion: ALGORITHM_VERSION, inputHash, status: 'COMPLETED', summary };
  });
}

function parseRun(run) {
  if (!run) return null;
  let summary = null;
  try { summary = run.summary_json ? JSON.parse(run.summary_json) : null; } catch { summary = null; }
  return { ...run, summary };
}

export async function listMrpRuns() {
  const runs = await rows(db, 'SELECT * FROM mrp_runs ORDER BY id DESC LIMIT 50');
  return runs.map(parseRun);
}

export async function getMrpRun(runId) {
  const runs = await rows(db, 'SELECT * FROM mrp_runs WHERE id=?', [runId]);
  if (!runs.length) fail(404, 'MRP_RUN_NOT_FOUND', 'MRP 运行记录不存在');
  const proposals = await rows(db, `SELECT p.*, i.code AS item_code, i.name AS item_name, i.unit AS item_unit, w.code AS warehouse_code, w.name AS warehouse_name
    FROM mrp_proposals p JOIN items i ON i.id=p.item_id JOIN warehouses w ON w.id=p.warehouse_id
    WHERE p.run_id=? ORDER BY p.id`, [runId]);
  const traces = await rows(db, `SELECT t.*, i.code AS item_code, i.name AS item_name
    FROM mrp_bucket_traces t JOIN items i ON i.id=t.item_id
    WHERE t.run_id=? ORDER BY t.item_id, t.warehouse_id, t.bucket_date LIMIT 5000`, [runId]);
  const elements = await rows(db, `SELECT e.*, i.code AS item_code, i.name AS item_name
    FROM mrp_elements e JOIN items i ON i.id=e.item_id
    WHERE e.run_id=? ORDER BY e.id LIMIT 3000`, [runId]);
  return { ...parseRun(runs[0]), proposals, traces, elements };
}

export async function listMrpProposals({ runId, status } = {}) {
  const conditions = [];
  const parameters = [];
  if (runId) { conditions.push('p.run_id=?'); parameters.push(runId); }
  if (status) { conditions.push('p.status=?'); parameters.push(status); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return (await db.query(`SELECT p.*, i.code AS item_code, i.name AS item_name, i.unit AS item_unit, w.code AS warehouse_code
    FROM mrp_proposals p JOIN items i ON i.id=p.item_id JOIN warehouses w ON w.id=p.warehouse_id
    ${where} ORDER BY p.id DESC LIMIT 500`, parameters)).rows;
}

/** Compare two persisted MRP runs by item/warehouse/proposal type/receipt date quantity. */
export async function compareMrpRuns(baseRunId, compareRunId) {
  const runs = await rows(db, 'SELECT * FROM mrp_runs WHERE id IN (?, ?)', [baseRunId, compareRunId]);
  const baseRun = runs.find((run) => Number(run.id) === Number(baseRunId));
  const compareRun = runs.find((run) => Number(run.id) === Number(compareRunId));
  if (!baseRun) fail(404, 'MRP_RUN_NOT_FOUND', '基准 MRP 运行记录不存在');
  if (!compareRun) fail(404, 'MRP_RUN_NOT_FOUND', '对比 MRP 运行记录不存在');
  // Include every proposal of both runs even if a later run already marked the older run's proposals OBSOLETE;
  // supersession is not a deletion, and comparing must still see what the base run planned.
  const proposals = await rows(db, `SELECT p.*, i.code AS item_code, i.name AS item_name, w.code AS warehouse_code
    FROM mrp_proposals p JOIN items i ON i.id=p.item_id JOIN warehouses w ON w.id=p.warehouse_id
    WHERE p.run_id IN (?, ?) ORDER BY p.id`, [baseRunId, compareRunId]);
  const keyOfProposal = (proposal) => [proposal.item_id, proposal.warehouse_id, proposal.proposal_type, proposal.receipt_date, proposal.source_warehouse_id ?? ''].join('|');
  const aggregate = (runId) => {
    const map = new Map();
    for (const proposal of proposals.filter((entry) => Number(entry.run_id) === Number(runId))) {
      const key = keyOfProposal(proposal);
      const existing = map.get(key);
      if (existing) existing.quantity = roundQuantity(existing.quantity + Number(proposal.quantity));
      else map.set(key, { key, itemId: Number(proposal.item_id), itemCode: proposal.item_code, itemName: proposal.item_name, warehouseId: Number(proposal.warehouse_id), warehouseCode: proposal.warehouse_code, proposalType: proposal.proposal_type, receiptDate: String(proposal.receipt_date).slice(0, 10), sourceWarehouseId: proposal.source_warehouse_id ? Number(proposal.source_warehouse_id) : null, quantity: Number(proposal.quantity) });
    }
    return map;
  };
  const baseMap = aggregate(baseRunId);
  const compareMap = aggregate(compareRunId);
  const keys = new Set([...baseMap.keys(), ...compareMap.keys()]);
  const changes = [];
  let added = 0;
  let removed = 0;
  let changed = 0;
  let unchanged = 0;
  for (const key of keys) {
    const base = baseMap.get(key);
    const compare = compareMap.get(key);
    const baseQuantity = base ? roundQuantity(base.quantity) : 0;
    const compareQuantity = compare ? roundQuantity(compare.quantity) : 0;
    const delta = roundQuantity(compareQuantity - baseQuantity);
    const info = compare ?? base;
    if (Math.abs(delta) < 0.0001) { unchanged += 1; continue; }
    const changeType = !base ? 'ADDED' : !compare ? 'REMOVED' : 'CHANGED';
    if (changeType === 'ADDED') added += 1;
    else if (changeType === 'REMOVED') removed += 1;
    else changed += 1;
    changes.push({ changeType, ...info, key: undefined, baseQuantity, compareQuantity, delta });
  }
  return {
    baseRun: parseRun(baseRun), compareRun: parseRun(compareRun),
    summary: { baseProposalCount: baseMap.size, compareProposalCount: compareMap.size, added, removed, changed, unchanged, netQuantityDelta: roundQuantity(changes.reduce((sum, change) => sum + change.delta, 0)) },
    changes,
  };
}

export async function firmProposal(id) {
  return db.transaction(async (tx) => {
    const records = await rows(tx, 'SELECT * FROM mrp_proposals WHERE id=?', [id]);
    if (!records.length) fail(404, 'MRP_PROPOSAL_NOT_FOUND', 'MRP 建议不存在');
    if (records[0].status === 'FIRMED') return { id, status: 'FIRMED' };
    if (records[0].status !== 'PROPOSED') fail(409, 'PROPOSAL_NOT_FIRMABLE', '只有待处理的建议可以确认冻结');
    if (Number(records[0].feasible_flag) === 0) fail(409, 'PROPOSAL_INFEASIBLE', '建议不可行（下达日早于计划期起始日），不能确认冻结；请调整需求日期或提前期后重新运行 MRP');
    await tx.query('UPDATE mrp_proposals SET status=?, updated_at=? WHERE id=?', ['FIRMED', utcNow(), id]);
    return { id, status: 'FIRMED' };
  });
}

export async function unfirmProposal(id) {
  return db.transaction(async (tx) => {
    const records = await rows(tx, 'SELECT * FROM mrp_proposals WHERE id=?', [id]);
    if (!records.length) fail(404, 'MRP_PROPOSAL_NOT_FOUND', 'MRP 建议不存在');
    if (records[0].status === 'PROPOSED') return { id, status: 'PROPOSED' };
    if (records[0].status !== 'FIRMED') fail(409, 'PROPOSAL_NOT_UNFIRMABLE', '只有已确认冻结的建议可以取消冻结');
    await tx.query('UPDATE mrp_proposals SET status=?, updated_at=? WHERE id=?', ['PROPOSED', utcNow(), id]);
    return { id, status: 'PROPOSED' };
  });
}

export async function convertProposal(id) {
  return db.transaction(async (tx) => {
    const proposals = await rows(tx, `SELECT p.*, i.code AS item_code, i.name AS item_name, i.standard_cost_cents, i.active_flag
      FROM mrp_proposals p JOIN items i ON i.id=p.item_id WHERE p.id=?`, [id]);
    if (!proposals.length) fail(404, 'MRP_PROPOSAL_NOT_FOUND', 'MRP 建议不存在');
    const proposal = proposals[0];
    if (proposal.status === 'CONVERTED') {
      let documentNoValue = null;
      if (proposal.converted_document_type === 'PURCHASE_REQUISITION') {
        const found = await rows(tx, 'SELECT pr_no FROM purchase_requisitions WHERE id=?', [proposal.converted_document_id]);
        documentNoValue = found[0]?.pr_no ?? null;
      } else if (proposal.converted_document_type === 'PRODUCTION_ORDER') {
        const found = await rows(tx, 'SELECT order_no FROM production_orders WHERE id=?', [proposal.converted_document_id]);
        documentNoValue = found[0]?.order_no ?? null;
      } else if (proposal.converted_document_type === 'STOCK_TRANSFER') {
        const found = await rows(tx, 'SELECT transfer_no FROM stock_transfers WHERE id=?', [proposal.converted_document_id]);
        documentNoValue = found[0]?.transfer_no ?? null;
      }
      return { proposalId: proposal.id, status: 'CONVERTED', documentType: proposal.converted_document_type, documentId: Number(proposal.converted_document_id), documentNo: documentNoValue, existing: true };
    }
    if (['CANCELLED', 'OBSOLETE'].includes(proposal.status)) fail(409, 'PROPOSAL_NOT_CONVERTIBLE', '建议已失效或取消，请重新运行 MRP');
    if (Number(proposal.feasible_flag) === 0) fail(409, 'PROPOSAL_INFEASIBLE', '建议不可行（下达日早于计划期起始日），不能转换；请调整需求日期或提前期后重新运行 MRP');
    if (!Number(proposal.active_flag)) fail(409, 'ITEM_INACTIVE', '物料已停用，不能转换建议');
    const warehouse = await rows(tx, 'SELECT id FROM warehouses WHERE id=? AND active_flag=1', [proposal.warehouse_id]);
    if (!warehouse.length) fail(409, 'WAREHOUSE_NOT_FOUND', '仓库不存在或已停用');
    const now = utcNow();
    let documentType;
    let documentId;
    let documentNoValue;
    if (proposal.proposal_type === 'PURCHASE_REQUISITION') {
      const requisition = await createRequisitionInTx(tx, {
        itemId: proposal.item_id,
        warehouseId: proposal.warehouse_id,
        quantity: Number(proposal.quantity),
        requiredDate: proposal.receipt_date,
        estimatedPriceCents: Number(proposal.standard_cost_cents),
        sourceType: 'MRP',
        sourceRunId: proposal.run_id,
        sourceProposalId: proposal.id,
      });
      documentType = 'PURCHASE_REQUISITION';
      documentId = requisition.id;
      documentNoValue = requisition.prNo;
    } else if (proposal.proposal_type === 'PLANNED_ORDER') {
      documentId = await createProductionOrderInTx(tx, {
        outputItemId: proposal.item_id,
        warehouseId: proposal.warehouse_id,
        quantity: Number(proposal.quantity),
        orderDate: proposal.release_date,
        dueDate: proposal.receipt_date,
      });
      const order = await rows(tx, 'SELECT order_no FROM production_orders WHERE id=?', [documentId]);
      documentType = 'PRODUCTION_ORDER';
      documentNoValue = order[0].order_no;
    } else if (proposal.proposal_type === 'STOCK_TRANSFER') {
      if (!proposal.source_warehouse_id) fail(409, 'PROPOSAL_TYPE_INVALID', '调拨建议缺少来源仓库');
      const transfer = await createStockTransferInTx(tx, {
        itemId: proposal.item_id,
        quantity: Number(proposal.quantity),
        fromWarehouseId: Number(proposal.source_warehouse_id),
        toWarehouseId: proposal.warehouse_id,
        expectedDate: proposal.receipt_date,
        remark: `MRP 建议 ${proposal.id}（运行 ${proposal.run_id}）`,
      });
      documentType = 'STOCK_TRANSFER';
      documentId = transfer.id;
      documentNoValue = transfer.transferNo;
    } else {
      fail(409, 'PROPOSAL_TYPE_INVALID', '不支持的建议类型');
    }
    await tx.query('UPDATE mrp_proposals SET status=?, converted_document_type=?, converted_document_id=?, updated_at=? WHERE id=?', ['CONVERTED', documentType, documentId, now, proposal.id]);
    return { proposalId: proposal.id, status: 'CONVERTED', documentType, documentId, documentNo: documentNoValue, existing: false };
  });
}

// ---- Item groups (MRP group time fence) -----------------------------------------------------------------------

export async function createItemGroup(input) {
  return db.transaction(async (tx) => {
    const existing = await rows(tx, 'SELECT id FROM item_groups WHERE code=?', [input.code]);
    if (existing.length) fail(409, 'ITEM_GROUP_EXISTS', `物料组 ${input.code} 已存在`);
    const timeFenceDays = input.timeFenceDays === undefined ? 0 : Math.round(Number(input.timeFenceDays));
    if (!(timeFenceDays >= 0)) fail(400, 'INVALID_TIME_FENCE', '物料组计划时界不能为负数');
    const now = utcNow();
    const result = await tx.query('INSERT INTO item_groups (code, name, time_fence_days, active_flag, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)',
      [input.code, input.name, timeFenceDays, now, now]);
    return { id: Number(result.insertId), code: input.code, name: input.name, timeFenceDays, activeFlag: 1 };
  });
}

export async function listItemGroups() {
  return (await db.query(`SELECT g.*, (SELECT COUNT(*) FROM items i WHERE i.item_group_id=g.id) AS item_count
    FROM item_groups g ORDER BY g.code`)).rows;
}

// ---- Forecast accuracy analysis --------------------------------------------------------------------------------

/**
 * Compare committed demand forecasts against actual sales-order demand per item and month. Returns per-period
 * absolute error, bias and MAPE (mean absolute percentage error; periods with zero actual count as 100%).
 */
export async function getForecastAccuracy({ from = null, to = null } = {}) {
  const toDate = to ?? utcDate();
  const fromDate = from ?? `${toDate.slice(0, 4)}-01-01`;
  assertIsoDate(fromDate, 'INVALID_ACCURACY_RANGE', '预测准确度起始日期');
  assertIsoDate(toDate, 'INVALID_ACCURACY_RANGE', '预测准确度结束日期');
  const forecastRows = await rows(db, `SELECT item_id, substr(forecast_date, 1, 7) AS period, SUM(quantity) AS forecast_quantity
    FROM demand_forecasts WHERE forecast_date>=? AND forecast_date<=? GROUP BY item_id, substr(forecast_date, 1, 7)`, [fromDate, toDate]);
  const actualRows = await rows(db, `SELECT l.item_id, substr(COALESCE(l.confirmed_date, l.requested_date, o.order_date), 1, 7) AS period,
    SUM(l.ordered_quantity - l.shipped_quantity) AS actual_quantity
    FROM sales_order_lines l JOIN sales_orders o ON o.id=l.order_id
    WHERE o.status<>'CANCELLED' AND COALESCE(l.confirmed_date, l.requested_date, o.order_date)>=? AND COALESCE(l.confirmed_date, l.requested_date, o.order_date)<=?
    GROUP BY l.item_id, substr(COALESCE(l.confirmed_date, l.requested_date, o.order_date), 1, 7)`, [fromDate, toDate]);
  const itemRows = await rows(db, 'SELECT id, code, name FROM items');
  const itemMap = new Map(itemRows.map((item) => [Number(item.id), item]));
  const buckets = new Map();
  const touch = (itemId, period) => {
    const key = `${itemId}|${period}`;
    if (!buckets.has(key)) buckets.set(key, { itemId: Number(itemId), period, forecastQuantity: 0, actualQuantity: 0 });
    return buckets.get(key);
  };
  for (const row of forecastRows) touch(row.item_id, row.period).forecastQuantity = roundQuantity(Number(row.forecast_quantity ?? 0));
  for (const row of actualRows) touch(row.item_id, row.period).actualQuantity = roundQuantity(Number(row.actual_quantity ?? 0));
  const byItem = new Map();
  for (const bucket of buckets.values()) {
    const absoluteError = roundQuantity(Math.abs(bucket.forecastQuantity - bucket.actualQuantity));
    const errorPercent = bucket.actualQuantity > 0 ? Math.round((absoluteError / bucket.actualQuantity) * 10000) / 100
      : bucket.forecastQuantity > 0 ? 100 : 0;
    const entry = {
      period: bucket.period, forecastQuantity: bucket.forecastQuantity, actualQuantity: bucket.actualQuantity,
      absoluteError, biasQuantity: roundQuantity(bucket.forecastQuantity - bucket.actualQuantity), errorPercent,
    };
    const list = byItem.get(bucket.itemId) ?? [];
    list.push(entry);
    byItem.set(bucket.itemId, list);
  }
  const items = [...byItem.entries()].map(([itemId, periods]) => {
    const sorted = [...periods].sort((left, right) => left.period.localeCompare(right.period));
    const forecastTotal = roundQuantity(sorted.reduce((sum, entry) => sum + entry.forecastQuantity, 0));
    const actualTotal = roundQuantity(sorted.reduce((sum, entry) => sum + entry.actualQuantity, 0));
    const absoluteErrorTotal = roundQuantity(sorted.reduce((sum, entry) => sum + entry.absoluteError, 0));
    const mapePercent = Math.round((sorted.reduce((sum, entry) => sum + entry.errorPercent, 0) / sorted.length) * 100) / 100;
    const item = itemMap.get(itemId);
    return {
      itemId, itemCode: item?.code ?? null, itemName: item?.name ?? null,
      periods: sorted, forecastTotal, actualTotal, absoluteErrorTotal,
      biasPercent: actualTotal > 0 ? Math.round(((forecastTotal - actualTotal) / actualTotal) * 10000) / 100 : null,
      mapePercent, accuracyPercent: Math.max(0, Math.round((100 - mapePercent) * 100) / 100),
    };
  }).sort((left, right) => right.mapePercent - left.mapePercent || left.itemId - right.itemId);
  const overallMape = items.length ? Math.round((items.reduce((sum, item) => sum + item.mapePercent, 0) / items.length) * 100) / 100 : 0;
  // Forecast version comparison (V010): each forecast_version is evaluated against the same actual sales.
  const versionRows = await rows(db, `SELECT COALESCE(forecast_version, 'DEFAULT') AS version, item_id, substr(forecast_date, 1, 7) AS period, SUM(quantity) AS forecast_quantity
    FROM demand_forecasts WHERE forecast_date>=? AND forecast_date<=? GROUP BY COALESCE(forecast_version, 'DEFAULT'), item_id, substr(forecast_date, 1, 7)`, [fromDate, toDate]);
  const actualByKey = new Map();
  for (const row of actualRows) actualByKey.set(`${Number(row.item_id)}|${row.period}`, roundQuantity(Number(row.actual_quantity ?? 0)));
  const versionMap = new Map();
  for (const row of versionRows) {
    const version = String(row.version ?? 'DEFAULT');
    const list = versionMap.get(version) ?? [];
    list.push({ itemId: Number(row.item_id), period: row.period, forecastQuantity: roundQuantity(Number(row.forecast_quantity ?? 0)), actualQuantity: actualByKey.get(`${Number(row.item_id)}|${row.period}`) ?? 0 });
    versionMap.set(version, list);
  }
  const byVersion = [...versionMap.entries()].map(([forecastVersion, rowsList]) => {
    const forecastTotal = roundQuantity(rowsList.reduce((sum, entry) => sum + entry.forecastQuantity, 0));
    const actualTotal = roundQuantity(rowsList.reduce((sum, entry) => sum + entry.actualQuantity, 0));
    const errorRates = rowsList.map((entry) => {
      const absoluteError = Math.abs(entry.forecastQuantity - entry.actualQuantity);
      return entry.actualQuantity > 0 ? Math.round((absoluteError / entry.actualQuantity) * 10000) / 100 : entry.forecastQuantity > 0 ? 100 : 0;
    });
    const mapePercent = errorRates.length ? Math.round((errorRates.reduce((sum, value) => sum + value, 0) / errorRates.length) * 100) / 100 : 0;
    return {
      forecastVersion, itemCount: new Set(rowsList.map((entry) => entry.itemId)).size, periodCount: rowsList.length,
      forecastTotal, actualTotal,
      biasPercent: actualTotal > 0 ? Math.round(((forecastTotal - actualTotal) / actualTotal) * 10000) / 100 : null,
      mapePercent, accuracyPercent: Math.max(0, Math.round((100 - mapePercent) * 100) / 100),
    };
  }).sort((left, right) => left.mapePercent - right.mapePercent || left.forecastVersion.localeCompare(right.forecastVersion));
  // Actual demand by organisation unit (sales order org_unit_id) for org-level forecast analysis.
  const orgActualRows = await rows(db, `SELECT COALESCE(o.org_unit_id, 0) AS org_unit_id, ou.code AS org_code, ou.name AS org_name,
    COUNT(DISTINCT o.id) AS order_count, SUM(l.ordered_quantity - l.shipped_quantity) AS actual_quantity
    FROM sales_order_lines l JOIN sales_orders o ON o.id=l.order_id LEFT JOIN org_units ou ON ou.id=o.org_unit_id
    WHERE o.status<>'CANCELLED' AND COALESCE(l.confirmed_date, l.requested_date, o.order_date)>=? AND COALESCE(l.confirmed_date, l.requested_date, o.order_date)<=?
    GROUP BY COALESCE(o.org_unit_id, 0), ou.code, ou.name ORDER BY actual_quantity DESC`, [fromDate, toDate]);
  const byOrgUnit = orgActualRows.map((row) => ({
    orgUnitId: Number(row.org_unit_id) > 0 ? Number(row.org_unit_id) : null,
    orgUnitCode: row.org_code ?? null, orgUnitName: row.org_name ?? '未分配组织',
    orderCount: Number(row.order_count ?? 0), actualQuantity: roundQuantity(Number(row.actual_quantity ?? 0)),
  }));
  return {
    from: fromDate, to: toDate, itemCount: items.length, items,
    byVersion, byOrgUnit,
    overall: {
      forecastTotal: roundQuantity(items.reduce((sum, item) => sum + item.forecastTotal, 0)),
      actualTotal: roundQuantity(items.reduce((sum, item) => sum + item.actualTotal, 0)),
      mapePercent: overallMape, accuracyPercent: Math.max(0, Math.round((100 - overallMape) * 100) / 100),
    },
  };
}

// ---- What-if scenarios -----------------------------------------------------------------------------------------

/**
 * Run several simulate-only MRP scenarios against an optional shared base option set and return their summaries
 * side by side (no run/proposal rows persisted). Each scenario = { name, overrides: {...runMrp options} }.
 */
export async function runWhatIfScenarios({ base = {}, scenarios = [] } = {}) {
  if (!Array.isArray(scenarios) || !scenarios.length) fail(400, 'SCENARIOS_REQUIRED', '至少需要提供一个模拟情景');
  if (scenarios.length > 10) fail(400, 'TOO_MANY_SCENARIOS', '一次最多运行 10 个模拟情景');
  const scenarioResults = [];
  for (const [index, scenario] of scenarios.entries()) {
    const name = String(scenario?.name ?? `SCENARIO-${index + 1}`).trim();
    const overrides = scenario?.overrides && typeof scenario.overrides === 'object' ? scenario.overrides : {};
    const result = await runMrp({ ...base, ...overrides, simulate: true });
    scenarioResults.push({ name, overrides, result });
  }
  const hasBaseOptions = base && typeof base === 'object' && Object.keys(base).length > 0;
  const baselineResult = hasBaseOptions ? await runMrp({ ...base, simulate: true }) : scenarioResults[0].result;
  const summarizeProposals = (proposals) => {
    const map = new Map();
    for (const proposal of proposals) {
      const key = [proposal.item_id, proposal.warehouse_id, proposal.proposal_type, String(proposal.receipt_date).slice(0, 10), proposal.source_warehouse_id ?? ''].join('|');
      const existing = map.get(key);
      if (existing) existing.quantity = roundQuantity(existing.quantity + Number(proposal.quantity));
      else map.set(key, {
        key, itemId: Number(proposal.item_id), warehouseId: Number(proposal.warehouse_id), proposalType: proposal.proposal_type,
        receiptDate: String(proposal.receipt_date).slice(0, 10), sourceWarehouseId: proposal.source_warehouse_id ? Number(proposal.source_warehouse_id) : null,
        quantity: roundQuantity(Number(proposal.quantity)),
      });
    }
    return map;
  };
  const baselineProposals = summarizeProposals(baselineResult.proposals ?? []);
  const baselineQuantity = roundQuantity([...baselineProposals.values()].reduce((sum, entry) => sum + entry.quantity, 0));
  const metricKeys = ['proposalCount', 'purchaseProposalCount', 'plannedOrderCount', 'stockTransferProposalCount', 'infeasibleProposalCount', 'exceptionCount', 'capacityDelayedCount', 'transferSplitCount', 'autoFirmedCount'];
  const results = [];
  const sensitivityMap = new Map();
  for (const { name, overrides, result } of scenarioResults) {
    const summary = result.summary;
    const proposalMap = summarizeProposals(result.proposals ?? []);
    const totalQuantity = roundQuantity([...proposalMap.values()].reduce((sum, entry) => sum + entry.quantity, 0));
    const deltas = {};
    for (const key of metricKeys) deltas[key] = Number(summary[key] ?? 0) - Number(baselineResult.summary[key] ?? 0);
    deltas.totalPlannedQuantity = roundQuantity(totalQuantity - baselineQuantity);
    const added = [];
    const removed = [];
    const changed = [];
    for (const [key, entry] of proposalMap) {
      const baseEntry = baselineProposals.get(key);
      if (!baseEntry) added.push({ ...entry, quantity: roundQuantity(entry.quantity) });
      else if (Math.abs(entry.quantity - baseEntry.quantity) > 0.0001) changed.push({ ...entry, baseQuantity: baseEntry.quantity, delta: roundQuantity(entry.quantity - baseEntry.quantity) });
    }
    for (const [key, entry] of baselineProposals) if (!proposalMap.has(key)) removed.push({ ...entry });
    const differenceDetails = { added: added.slice(0, 100), removed: removed.slice(0, 100), changed: changed.slice(0, 100) };
    results.push({
      name, horizonStart: result.horizonStart, horizonEnd: result.horizonEnd,
      overrides, summary,
      proposalCount: summary.proposalCount,
      purchaseProposalCount: summary.purchaseProposalCount,
      plannedOrderCount: summary.plannedOrderCount,
      stockTransferProposalCount: summary.stockTransferProposalCount,
      infeasibleProposalCount: summary.infeasibleProposalCount,
      exceptionCount: summary.exceptionCount,
      capacityDelayedCount: summary.capacityDelayedCount,
      totalPlannedQuantity: totalQuantity,
      deltas, differenceDetails,
    });
    // Sensitivity: aggregate the effect of each override parameter across scenarios that set it.
    for (const [key, value] of Object.entries(overrides)) {
      const entry = sensitivityMap.get(key) ?? { parameter: key, scenarioCount: 0, values: [], totalProposalDelta: 0, totalQuantityDelta: 0, maxAbsQuantityDelta: 0 };
      entry.scenarioCount += 1;
      entry.values.push(value);
      entry.totalProposalDelta += deltas.proposalCount;
      entry.totalQuantityDelta = roundQuantity(entry.totalQuantityDelta + deltas.totalPlannedQuantity);
      entry.maxAbsQuantityDelta = roundQuantity(Math.max(entry.maxAbsQuantityDelta, Math.abs(deltas.totalPlannedQuantity)));
      sensitivityMap.set(key, entry);
    }
  }
  const sensitivity = [...sensitivityMap.values()].map((entry) => ({
    ...entry,
    averageProposalDelta: entry.scenarioCount ? Math.round((entry.totalProposalDelta / entry.scenarioCount) * 100) / 100 : 0,
    averageQuantityDelta: entry.scenarioCount ? roundQuantity(entry.totalQuantityDelta / entry.scenarioCount) : 0,
  })).sort((left, right) => Math.abs(right.totalQuantityDelta) - Math.abs(left.totalQuantityDelta) || left.parameter.localeCompare(right.parameter));
  return {
    simulated: true, scenarioCount: results.length, base,
    baseline: {
      summary: baselineResult.summary, proposalCount: baselineResult.summary.proposalCount,
      totalPlannedQuantity: baselineQuantity,
    },
    scenarios: results, sensitivity,
  };
}
