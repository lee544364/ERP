import { db, lockClause } from './db.js';
import { fail } from './errors.js';
import { assertIsoDate } from './bounds.js';
import { documentNo, moneyCents, numericSourceId, postJournal, utcDate, utcNow } from './accounting.js';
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

// ---- Changeover matrix (换型矩阵) ------------------------------------------------------------------------------

/**
 * Maintain work-centre changeover minutes between material setup groups (物料/颜色组顺序相关换型).
 * `fromGroup` -> `toGroup` minutes are used by finite-capacity scheduling when consecutive tasks on the
 * same work centre belong to different setup groups.
 */
export async function createSetupMatrix(input) {
  return db.transaction(async (tx) => {
    const center = await rows(tx, 'SELECT id FROM work_centers WHERE id=?', [input.workCenterId]);
    if (!center.length) fail(400, 'WORK_CENTER_NOT_FOUND', '工作中心不存在');
    const fromGroup = String(input.fromGroup ?? '').trim().toUpperCase();
    const toGroup = String(input.toGroup ?? '').trim().toUpperCase();
    if (!fromGroup || !toGroup) fail(400, 'INVALID_SETUP_GROUP', '换型前后物料组不能为空');
    if (fromGroup.length > 32 || toGroup.length > 32) fail(400, 'INVALID_SETUP_GROUP', '物料组长度不能超过 32');
    const minutes = Math.round(Number(input.setupMinutes ?? 0));
    if (!Number.isFinite(minutes) || minutes < 0) fail(400, 'INVALID_SETUP_MINUTES', '换型分钟数不能为负');
    const now = utcNow();
    const existing = await rows(tx, 'SELECT id FROM setup_matrices WHERE work_center_id=? AND from_group=? AND to_group=?', [input.workCenterId, fromGroup, toGroup]);
    if (existing.length) {
      await tx.query('UPDATE setup_matrices SET setup_minutes=?, active_flag=?, updated_at=? WHERE id=?', [minutes, input.activeFlag === false ? 0 : 1, now, existing[0].id]);
      return { id: Number(existing[0].id), workCenterId: Number(input.workCenterId), fromGroup, toGroup, setupMinutes: minutes, activeFlag: input.activeFlag === false ? 0 : 1, updated: true };
    }
    const inserted = await tx.query('INSERT INTO setup_matrices (work_center_id, from_group, to_group, setup_minutes, active_flag, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [input.workCenterId, fromGroup, toGroup, minutes, input.activeFlag === false ? 0 : 1, now, now]);
    return { id: Number(inserted.insertId), workCenterId: Number(input.workCenterId), fromGroup, toGroup, setupMinutes: minutes, activeFlag: input.activeFlag === false ? 0 : 1, updated: false };
  });
}

export async function listSetupMatrices({ workCenterId } = {}) {
  const filters = [];
  const parameters = [];
  if (workCenterId) { filters.push('m.work_center_id=?'); parameters.push(Number(workCenterId)); }
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  const list = (await db.query(`SELECT m.*, wc.work_center_code AS work_center_code, wc.work_center_name AS work_center_name FROM setup_matrices m JOIN work_centers wc ON wc.id=m.work_center_id ${where} ORDER BY m.work_center_id, m.from_group, m.to_group`, parameters)).rows;
  return list.map((entry) => ({
    id: Number(entry.id), workCenterId: Number(entry.work_center_id), workCenterCode: entry.work_center_code, workCenterName: entry.work_center_name,
    fromGroup: entry.from_group, toGroup: entry.to_group, setupMinutes: Number(entry.setup_minutes ?? 0), activeFlag: Number(entry.active_flag ?? 1),
  }));
}

// ---- Finite-capacity scheduling of shop-floor operations ------------------------------------------------------

/**
 * Finite-capacity forward scheduling (CRP) of open production order operations.
 * Operations are allocated sequentially per production order (ordered by due date) onto work-centre daily
 * capacity, skipping non-working days from the factory calendar. Results are written back to
 * production_operations.scheduled_start_date / scheduled_end_date / scheduled_minutes.
 * v0.8.1: sequence-dependent changeover minutes come from setup_matrices by item setup_group; when
 * parallel_machines > 1 each task is allocated onto an individual machine (task-level assignment) and the
 * chosen machine is written to production_operations.machine_no.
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
      return entry && Number(entry.capacity_minutes) > 0 ? Number(entry.capacity_minutes) : (centers.get(workCenterId) ?? 480);
    };
    const matrixMap = new Map((await rows(tx, 'SELECT work_center_id, from_group, to_group, setup_minutes FROM setup_matrices WHERE active_flag=1'))
      .map((entry) => [`${Number(entry.work_center_id)}:${entry.from_group}:${entry.to_group}`, Number(entry.setup_minutes ?? 0)]));
    const usage = new Map();
    const machineLastGroup = new Map();
    const machineKey = (workCenterId, machineNo) => `${workCenterId}:${machineNo}`;
    const tryAllocate = (workCenterId, machineNo, minutes, fromDate) => {
      let date = nextWorkday(fromDate);
      let left = Math.round(minutes);
      let guard = 0;
      let firstDate = null;
      let lastDate = date;
      while (left > 0 && guard < 4000) {
        const key = `${workCenterId}:${machineNo}:${date}`;
        const available = dayCapacity(workCenterId, date) - (usage.get(key) ?? 0);
        if (available > 0) {
          const take = Math.min(available, left);
          left -= take;
          if (firstDate === null) firstDate = date;
          lastDate = date;
        }
        if (left > 0) { date = nextWorkday(addDays(date, 1)); guard += 1; }
      }
      return { startDate: firstDate ?? nextWorkday(fromDate), endDate: lastDate, machineNo };
    };
    const commitAllocation = (workCenterId, slot, minutes) => {
      let date = slot.startDate;
      let left = Math.round(minutes);
      let guard = 0;
      while (left > 0 && guard < 4000) {
        const key = `${workCenterId}:${slot.machineNo}:${date}`;
        const available = dayCapacity(workCenterId, date) - (usage.get(key) ?? 0);
        if (available > 0) {
          const take = Math.min(available, left);
          usage.set(key, (usage.get(key) ?? 0) + take);
          left -= take;
        }
        if (left > 0) { date = nextWorkday(addDays(date, 1)); guard += 1; }
      }
    };
    const setupFor = (workCenterId, machineNo, toGroup, fallbackMinutes) => {
      const previousGroup = machineLastGroup.get(machineKey(workCenterId, machineNo));
      if (!previousGroup || !toGroup) return Math.max(0, Math.round(Number(fallbackMinutes ?? 0)));
      if (previousGroup === toGroup) return 0;
      const key = `${workCenterId}:${previousGroup}:${toGroup}`;
      if (matrixMap.has(key)) return matrixMap.get(key);
      return Math.max(0, Math.round(Number(fallbackMinutes ?? 0)));
    };
    const operations = await rows(tx, `SELECT o.id, o.production_order_id, o.sequence_no, o.operation_code, o.operation_name, o.work_center_id,
      o.planned_quantity, o.completed_quantity, o.schedule_locked, o.scheduled_start_date, o.scheduled_end_date, o.scheduled_minutes, o.machine_no,
      po.order_no, po.due_date, po.order_date, pr.standard_minutes_per_unit, pr.setup_minutes, pr.parallel_machines, i.setup_group
      FROM production_operations o JOIN production_orders po ON po.id=o.production_order_id JOIN product_routings pr ON pr.id=o.routing_id
      JOIN items i ON i.id=po.output_item_id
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
        if (Number(operation.schedule_locked) === 1) {
          // Locked operations keep their frozen schedule and do not consume rescheduling capacity.
          const lockedStart = operation.scheduled_start_date ? String(operation.scheduled_start_date).slice(0, 10) : null;
          const lockedEnd = operation.scheduled_end_date ? String(operation.scheduled_end_date).slice(0, 10) : lockedStart;
          const lockedMachine = operation.machine_no ? Number(operation.machine_no) : 1;
          if (operation.setup_group) machineLastGroup.set(machineKey(Number(operation.work_center_id), lockedMachine), operation.setup_group);
          scheduledOperations.push({ operationId: Number(operation.id), operationCode: operation.operation_code, workCenterId: Number(operation.work_center_id), machineNo: lockedMachine, minutes: Number(operation.scheduled_minutes ?? 0), setupMinutes: 0, scheduledStartDate: lockedStart, scheduledEndDate: lockedEnd, locked: true });
          if (lockedStart && (!orderStart || lockedStart < orderStart)) orderStart = lockedStart;
          if (lockedEnd && (!orderEnd || lockedEnd > orderEnd)) orderEnd = lockedEnd;
          if (lockedEnd) cursor = lockedEnd;
          continue;
        }
        const parallelMachines = Math.max(1, Math.round(Number(operation.parallel_machines) || 1));
        const workMinutes = Math.round(remaining * Number(operation.standard_minutes_per_unit ?? 0));
        const fallbackSetup = Math.max(0, Math.round(Number(operation.setup_minutes ?? 0)));
        const toGroup = operation.setup_group ? String(operation.setup_group) : null;
        const candidateSlots = [];
        for (let machineNo = 1; machineNo <= parallelMachines; machineNo += 1) {
          const setupMinutes = setupFor(Number(operation.work_center_id), machineNo, toGroup, fallbackSetup);
          const minutes = workMinutes + setupMinutes;
          if (!(minutes > 0)) { candidateSlots.push({ machineNo, setupMinutes, minutes: 0, slot: null }); continue; }
          candidateSlots.push({ machineNo, setupMinutes, minutes, slot: tryAllocate(Number(operation.work_center_id), machineNo, minutes, cursor) });
        }
        const positive = candidateSlots.filter((candidate) => candidate.minutes > 0);
        const chosen = (positive.length ? positive : candidateSlots).reduce((best, candidate) => {
          if (!best) return candidate;
          const bestEnd = best.slot?.endDate ?? '';
          const candidateEnd = candidate.slot?.endDate ?? '';
          return candidateEnd < bestEnd || (candidateEnd === bestEnd && candidate.machineNo < best.machineNo) ? candidate : best;
        }, null);
        const setupMinutes = chosen?.setupMinutes ?? 0;
        const minutes = chosen?.minutes ?? 0;
        if (!(minutes > 0)) {
          scheduledOperations.push({ operationId: Number(operation.id), operationCode: operation.operation_code, workCenterId: Number(operation.work_center_id), machineNo: chosen?.machineNo ?? 1, minutes: 0, setupMinutes: 0, scheduledStartDate: null, scheduledEndDate: null, locked: false });
          continue;
        }
        const slot = chosen.slot;
        commitAllocation(Number(operation.work_center_id), slot, minutes);
        if (toGroup) machineLastGroup.set(machineKey(Number(operation.work_center_id), chosen.machineNo), toGroup);
        await tx.query('UPDATE production_operations SET scheduled_start_date=?, scheduled_end_date=?, scheduled_minutes=?, machine_no=?, updated_at=? WHERE id=?',
          [slot.startDate, slot.endDate, minutes, chosen.machineNo, now, operation.id]);
        scheduledOperations.push({ operationId: Number(operation.id), operationCode: operation.operation_code, workCenterId: Number(operation.work_center_id), machineNo: chosen.machineNo, minutes, setupMinutes, parallelMachines, scheduledStartDate: slot.startDate, scheduledEndDate: slot.endDate, locked: false });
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
      lockedOperationCount: results.reduce((sum, order) => sum + order.operations.filter((operation) => operation.locked).length, 0),
      orders: results,
    };
  });
}

export async function lockProductionOperation(operationId, locked = true) {
  return db.transaction(async (tx) => {
    const operations = await rows(tx, `SELECT * FROM production_operations WHERE id=?${lockClause()}`, [operationId]);
    if (!operations.length) fail(404, 'OPERATION_NOT_FOUND', '工序不存在');
    if (locked && !operations[0].scheduled_start_date) fail(409, 'OPERATION_NOT_SCHEDULED', '只能锁定已排程的工序');
    await tx.query('UPDATE production_operations SET schedule_locked=?, updated_at=? WHERE id=?', [locked ? 1 : 0, utcNow(), operationId]);
    return { operationId: Number(operationId), locked: Boolean(locked) };
  });
}

// ---- Subcontracting (外协) -------------------------------------------------------------------------------------

/**
 * Subcontract price tiers (委外阶梯价): quantity-based unit fee for a supplier + item combination.
 * The tier with the highest min_quantity not exceeding the order quantity applies.
 */
export async function createSubcontractPriceTier(input) {
  return db.transaction(async (tx) => {
    const supplier = await rows(tx, 'SELECT id FROM suppliers WHERE id=?', [input.supplierId]);
    if (!supplier.length) fail(400, 'SUPPLIER_NOT_FOUND', '供应商不存在');
    const item = await rows(tx, 'SELECT id FROM items WHERE id=?', [input.itemId]);
    if (!item.length) fail(400, 'ITEM_NOT_FOUND', '物料不存在');
    const minQuantity = roundQuantity(input.minQuantity);
    if (!(minQuantity > 0)) fail(400, 'INVALID_MIN_QUANTITY', '阶梯起始数量必须大于零');
    const unitPriceCents = input.unitPriceCents !== undefined && input.unitPriceCents !== null
      ? Math.round(Number(input.unitPriceCents))
      : moneyCents(input.unitPrice ?? 0);
    if (!Number.isFinite(unitPriceCents) || !(unitPriceCents >= 0)) fail(400, 'INVALID_UNIT_PRICE', '阶梯单价不能为负');
    const activeFlag = input.activeFlag === false ? 0 : 1;
    const now = utcNow();
    const existing = await rows(tx, 'SELECT id FROM subcontract_price_tiers WHERE supplier_id=? AND item_id=? AND min_quantity=?', [input.supplierId, input.itemId, minQuantity]);
    if (existing.length) {
      await tx.query('UPDATE subcontract_price_tiers SET unit_price_cents=?, active_flag=?, updated_at=? WHERE id=?', [unitPriceCents, activeFlag, now, existing[0].id]);
      return { id: Number(existing[0].id), supplierId: Number(input.supplierId), itemId: Number(input.itemId), minQuantity, unitPriceCents, activeFlag, updated: true };
    }
    const inserted = await tx.query('INSERT INTO subcontract_price_tiers (supplier_id, item_id, min_quantity, unit_price_cents, active_flag, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [input.supplierId, input.itemId, minQuantity, unitPriceCents, activeFlag, now, now]);
    return { id: Number(inserted.insertId), supplierId: Number(input.supplierId), itemId: Number(input.itemId), minQuantity, unitPriceCents, activeFlag, updated: false };
  });
}

export async function listSubcontractPriceTiers({ supplierId, itemId } = {}) {
  const filters = [];
  const parameters = [];
  if (supplierId) { filters.push('t.supplier_id=?'); parameters.push(Number(supplierId)); }
  if (itemId) { filters.push('t.item_id=?'); parameters.push(Number(itemId)); }
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  const list = (await db.query(`SELECT t.*, s.code AS supplier_code, s.name AS supplier_name, i.code AS item_code, i.name AS item_name
    FROM subcontract_price_tiers t JOIN suppliers s ON s.id=t.supplier_id JOIN items i ON i.id=t.item_id ${where}
    ORDER BY t.supplier_id, t.item_id, t.min_quantity`, parameters)).rows;
  return list.map((entry) => ({
    id: Number(entry.id), supplierId: Number(entry.supplier_id), supplierCode: entry.supplier_code, supplierName: entry.supplier_name,
    itemId: Number(entry.item_id), itemCode: entry.item_code, itemName: entry.item_name,
    minQuantity: Number(entry.min_quantity), unitPriceCents: Number(entry.unit_price_cents), activeFlag: Number(entry.active_flag ?? 1),
  }));
}

const findPriceTier = async (tx, supplierId, itemId, quantity) => {
  const tiers = await rows(tx, 'SELECT min_quantity, unit_price_cents FROM subcontract_price_tiers WHERE supplier_id=? AND item_id=? AND active_flag=1 AND min_quantity<=? ORDER BY min_quantity DESC LIMIT 1', [supplierId, itemId, quantity]);
  return tiers.length ? tiers[0] : null;
};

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
    const lossRatePercent = Number(input.lossRatePercent ?? 0);
    if (!Number.isFinite(lossRatePercent) || lossRatePercent < 0 || lossRatePercent > 100) fail(400, 'INVALID_LOSS_RATE', '委外损耗率须在 0-100 之间');
    const tier = input.feeUnitPrice === undefined || input.feeUnitPrice === null ? await findPriceTier(tx, input.supplierId, input.itemId, quantity) : null;
    const feeUnitCents = input.feeUnitPrice === undefined || input.feeUnitPrice === null
      ? Number(tier?.unit_price_cents ?? 0)
      : moneyCents(input.feeUnitPrice);
    const orderNo = documentNo('SCO');
    const now = utcNow();
    const inserted = await tx.query(
      `INSERT INTO subcontract_orders (order_no, supplier_id, item_id, warehouse_id, quantity, received_quantity, fee_unit_cents, loss_rate_percent, status, order_date, due_date, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, 'OPEN', ?, ?, ?, ?)`,
      [orderNo, input.supplierId, input.itemId, input.warehouseId, quantity, feeUnitCents, lossRatePercent, orderDate, input.dueDate ?? null, now, now],
    );
    const components = [];
    for (const line of bom) {
      const requiredQuantity = roundQuantity(quantity * Number(line.quantity_per_unit));
      const lossQuantity = roundQuantity(requiredQuantity * lossRatePercent / 100);
      await tx.query('INSERT INTO subcontract_order_components (order_id, item_id, required_quantity, loss_quantity, issued_quantity, issued_cost_cents, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0, ?, ?)',
        [inserted.insertId, line.component_item_id, requiredQuantity, lossQuantity, now, now]);
      components.push({ itemId: Number(line.component_item_id), requiredQuantity, lossQuantity, issuedQuantity: 0 });
    }
    return {
      id: Number(inserted.insertId), orderNo, supplierId: Number(input.supplierId), itemId: Number(input.itemId), warehouseId: Number(input.warehouseId),
      quantity, feeUnitCents, lossRatePercent, priceTierApplied: Boolean(tier), priceTierMinQuantity: tier ? Number(tier.min_quantity) : null,
      status: 'OPEN', orderDate, dueDate: input.dueDate ?? null, components,
    };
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
      const effectiveRequired = roundQuantity(Number(component.required_quantity) + Number(component.loss_quantity ?? 0));
      const remaining = roundQuantity(effectiveRequired - Number(component.issued_quantity));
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
    // Subcontract inspection: items flagged inspection_required are received into quality stock and an
    // inspection lot is raised for the receipt so the quality workflow decides acceptance.
    const itemRows = await rows(tx, 'SELECT inspection_required FROM items WHERE id=?', [order.item_id]);
    const requiresInspection = Number(itemRows[0]?.inspection_required ?? 0) === 1;
    let inspectionLot = null;
    if (requiresInspection) {
      inspectionLot = await createInspectionLot(tx, { itemId: order.item_id, warehouseId: order.warehouse_id, quantity, sourceType: 'SUBCONTRACT_RECEIPT', sourceId: receipt.insertId, date: receiptDate });
      await tx.query('UPDATE subcontract_receipts SET inspection_lot_id=? WHERE id=?', [inspectionLot.id, receipt.insertId]);
    }
    await applyInventory(tx, {
      eventType: 'SUBCONTRACT_RECEIPT', itemId: order.item_id, warehouseId: order.warehouse_id, quantityDelta: quantity,
      unitCostCents, stockStatus: requiresInspection ? 'QUALITY' : 'UNRESTRICTED', sourceType: 'SUBCONTRACT_RECEIPT', sourceId: receipt.insertId,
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
      inspectionLotId: inspectionLot ? Number(inspectionLot.id) : null, inspectionLotNo: inspectionLot?.lotNo ?? null,
    };
  });
}

/**
 * Return unused subcontracted components from the supplier back to the warehouse at the issued cost.
 * Reverses WIP (1408) back to inventory (1405); the order's issued cost is reduced accordingly.
 */
export async function returnSubcontractComponents(orderId, input = {}) {
  return db.transaction(async (tx) => {
    const orders = await rows(tx, `SELECT * FROM subcontract_orders WHERE id=?${lockClause()}`, [orderId]);
    if (!orders.length) fail(404, 'SUBCONTRACT_ORDER_NOT_FOUND', '外协订单不存在');
    const order = orders[0];
    if (Number(order.settled_flag) === 1) fail(409, 'ORDER_ALREADY_SETTLED', '外协订单已结算，不能退料');
    if (!['OPEN', 'PARTIAL'].includes(order.status)) fail(409, 'ORDER_NOT_EXECUTABLE', '外协订单已关闭或取消，不能退料');
    const lines = input.lines ?? [];
    if (!lines.length) fail(400, 'INVALID_RETURN_LINES', '外协退料明细不能为空');
    if (new Set(lines.map((line) => Number(line.itemId))).size !== lines.length) fail(400, 'DUPLICATE_RETURN_LINE', '同一物料不能在一次退料中重复填写');
    const returnDate = input.returnDate ?? utcDate();
    assertIsoDate(returnDate, 'INVALID_RETURN_DATE', '退料日期');
    const components = await rows(tx, 'SELECT * FROM subcontract_order_components WHERE order_id=? ORDER BY id', [orderId]);
    const byItem = new Map(components.map((component) => [Number(component.item_id), component]));
    const returned = [];
    let totalCents = 0;
    const returnNo = documentNo('SRT');
    const now = utcNow();
    for (const requested of lines) {
      const quantity = roundQuantity(requested.quantity);
      if (!(quantity > 0)) fail(400, 'INVALID_QUANTITY', '退料数量必须大于零');
      const component = byItem.get(Number(requested.itemId));
      if (!component) fail(404, 'COMPONENT_NOT_FOUND', `物料 ${requested.itemId} 不在外协订单组件中`);
      const available = roundQuantity(Number(component.issued_quantity) - Number(component.returned_quantity));
      if (quantity > available + EPSILON) fail(409, 'RETURN_OVER_ISSUED', `退料数量超过已发未退数量（可退 ${available}）`);
      const unitCostCents = Number(component.issued_quantity) > 0 ? Math.round(Number(component.issued_cost_cents) / Number(component.issued_quantity)) : 0;
      const amountCents = Math.round(quantity * unitCostCents);
      const inserted = await tx.query(
        'INSERT INTO subcontract_returns (return_no, order_id, component_item_id, quantity, unit_cost_cents, amount_cents, return_date, remark, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [returnNo, orderId, component.item_id, quantity, unitCostCents, amountCents, returnDate, input.remark ?? null, now],
      );
      const result = await applyInventory(tx, {
        eventType: 'SUBCONTRACT_RETURN', itemId: component.item_id, warehouseId: order.warehouse_id, quantityDelta: quantity,
        unitCostCents, sourceType: 'SUBCONTRACT_RETURN', sourceId: inserted.insertId, journalEventType: 'SUBCONTRACT_RETURN',
        summary: `外协退料 ${returnNo} / ${order.order_no}`,
        dimensions: [{ type: 'SUBCONTRACT_ORDER', id: order.id, code: order.order_no, name: `外协订单 ${order.order_no}` }],
      });
      await tx.query('UPDATE subcontract_returns SET voucher_id=? WHERE id=?', [result.journal?.id ?? null, inserted.insertId]);
      await tx.query('UPDATE subcontract_order_components SET returned_quantity=returned_quantity+?, issued_cost_cents=CASE WHEN issued_cost_cents > ? THEN issued_cost_cents - ? ELSE 0 END, updated_at=? WHERE id=?', [quantity, amountCents, amountCents, now, component.id]);
      returned.push({ returnId: Number(inserted.insertId), itemId: Number(component.item_id), quantity, unitCostCents, amountCents });
      totalCents += amountCents;
    }
    return { orderId: Number(orderId), orderNo: order.order_no, returnNo, returnDate, totalCents, lines: returned };
  });
}

/** Short-close an open/partial subcontract order so remaining WIP can be written off at settlement. */
export async function closeSubcontractOrder(orderId) {
  return db.transaction(async (tx) => {
    const orders = await rows(tx, `SELECT * FROM subcontract_orders WHERE id=?${lockClause()}`, [orderId]);
    if (!orders.length) fail(404, 'SUBCONTRACT_ORDER_NOT_FOUND', '外协订单不存在');
    const order = orders[0];
    if (Number(order.settled_flag) === 1) fail(409, 'ORDER_ALREADY_SETTLED', '外协订单已结算，不能关闭');
    if (order.status === 'CANCELLED') fail(409, 'ORDER_NOT_EXECUTABLE', '外协订单已取消');
    if (order.status === 'CLOSED') return { orderId: Number(orderId), orderNo: order.order_no, status: 'CLOSED', shortClosed: Number(order.short_closed) === 1, receivedQuantity: Number(order.received_quantity), existing: true };
    const now = utcNow();
    await tx.query("UPDATE subcontract_orders SET status='CLOSED', short_closed=1, updated_at=? WHERE id=?", [now, orderId]);
    return { orderId: Number(orderId), orderNo: order.order_no, status: 'CLOSED', shortClosed: true, receivedQuantity: Number(order.received_quantity), existing: false };
  });
}

/**
 * Subcontract variance / loss settlement: once the order is closed (fully received or short-closed),
 * any WIP (1408) not capitalised into received finished goods is written off to 5101 生产订单差异.
 */
export async function settleSubcontractOrder(orderId) {
  return db.transaction(async (tx) => {
    const orders = await rows(tx, `SELECT * FROM subcontract_orders WHERE id=?${lockClause()}`, [orderId]);
    if (!orders.length) fail(404, 'SUBCONTRACT_ORDER_NOT_FOUND', '外协订单不存在');
    const order = orders[0];
    if (order.status !== 'CLOSED') fail(409, 'ORDER_NOT_CLOSED', '外协订单需先收货完成或关闭后才能结算差异');
    if (Number(order.settled_flag) === 1) fail(409, 'ORDER_ALREADY_SETTLED', '外协订单已完成差异结算');
    const components = await rows(tx, 'SELECT COALESCE(SUM(issued_cost_cents), 0) AS issued FROM subcontract_order_components WHERE order_id=?', [orderId]);
    const receipts = await rows(tx, 'SELECT COALESCE(SUM(material_cost_cents), 0) AS capitalized FROM subcontract_receipts WHERE order_id=?', [orderId]);
    const totalIssuedCents = Number(components[0]?.issued ?? 0);
    const capitalizedCents = Number(receipts[0]?.capitalized ?? 0);
    const varianceCents = totalIssuedCents - capitalizedCents;
    let voucherId = null;
    let voucherNo = null;
    if (varianceCents !== 0) {
      const amount = Math.abs(varianceCents);
      const journalLines = varianceCents > 0
        ? [
          { line_no: 1, account_code: '5101', account_name: '生产订单差异', side: 'DEBIT', amountCents: amount },
          { line_no: 2, account_code: '1408', account_name: '生产成本-WIP资产', side: 'CREDIT', amountCents: amount },
        ]
        : [
          { line_no: 1, account_code: '1408', account_name: '生产成本-WIP资产', side: 'DEBIT', amountCents: amount },
          { line_no: 2, account_code: '5101', account_name: '生产订单差异', side: 'CREDIT', amountCents: amount },
        ];
      const voucher = await postJournal(tx, {
        eventType: 'SUBCONTRACT_SETTLEMENT', sourceType: 'SUBCONTRACT_ORDER', sourceId: order.id, amountCents: amount,
        summary: `外协差异结算 ${order.order_no}`, date: utcDate(), journalLines,
        dimensions: [{ type: 'SUBCONTRACT_ORDER', id: order.id, code: order.order_no, name: `外协订单 ${order.order_no}` }],
      });
      voucherId = voucher.id;
      voucherNo = voucher.voucher_no;
    }
    await tx.query('UPDATE subcontract_orders SET settled_flag=1, settled_variance_cents=?, updated_at=? WHERE id=?', [varianceCents, utcNow(), orderId]);
    return { orderId: Number(orderId), orderNo: order.order_no, totalIssuedCents, capitalizedCents, varianceCents, voucherId, voucherNo, settled: true };
  });
}

export async function listSubcontractOrders() {
  const orders = (await db.query(`SELECT o.*, s.code AS supplier_code, s.name AS supplier_name, i.code AS item_code, i.name AS item_name, w.code AS warehouse_code
    FROM subcontract_orders o JOIN suppliers s ON s.id=o.supplier_id JOIN items i ON i.id=o.item_id JOIN warehouses w ON w.id=o.warehouse_id ORDER BY o.id DESC LIMIT 200`)).rows;
  const components = (await db.query(`SELECT c.*, i.code AS item_code, i.name AS item_name FROM subcontract_order_components c JOIN items i ON i.id=c.item_id ORDER BY c.id`)).rows;
  const receipts = (await db.query(`SELECT r.*, v.voucher_no, l.lot_no AS inspection_lot_no FROM subcontract_receipts r LEFT JOIN vouchers v ON v.id=r.voucher_id LEFT JOIN inspection_lots l ON l.id=r.inspection_lot_id ORDER BY r.id`)).rows;
  const returns = (await db.query(`SELECT sr.*, i.code AS item_code, i.name AS item_name, v.voucher_no FROM subcontract_returns sr JOIN items i ON i.id=sr.component_item_id LEFT JOIN vouchers v ON v.id=sr.voucher_id ORDER BY sr.id`)).rows;
  return orders.map((order) => ({
    ...order,
    components: components.filter((component) => Number(component.order_id) === Number(order.id)),
    receipts: receipts.filter((receipt) => Number(receipt.order_id) === Number(order.id)),
    returns: returns.filter((entry) => Number(entry.order_id) === Number(order.id)),
  }));
}
