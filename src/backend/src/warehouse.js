import { db, lockClause } from './db.js';
import { fail } from './errors.js';
import { assertIsoDate, assertNumberInRange } from './bounds.js';
import { documentNo, utcDate, utcNow } from './accounting.js';
import { applyInventory, getStockBalance } from './inventory.js';

const rows = async (tx, sql, parameters = []) => (await tx.query(sql, parameters)).rows;
const roundQuantity = (value) => Math.round(Number(value) * 1000) / 1000;
const EPSILON = 0.0001;
const LOCATION_TYPES = ['STORAGE', 'RECEIVING', 'SHIPPING', 'QUARANTINE'];
const BATCH_STATUS_COLUMNS = { UNRESTRICTED: 'quantity', QUALITY: 'quality_quantity', BLOCKED: 'blocked_quantity' };

async function assertWarehouse(tx, warehouseId) {
  const found = await rows(tx, 'SELECT id FROM warehouses WHERE id=? AND active_flag=1', [warehouseId]);
  if (!found.length) fail(400, 'WAREHOUSE_NOT_FOUND', '仓库不存在或已停用');
}

async function assertItem(tx, itemId) {
  const found = await rows(tx, 'SELECT id FROM items WHERE id=? AND active_flag=1', [itemId]);
  if (!found.length) fail(400, 'ITEM_NOT_FOUND', '物料不存在或已停用');
}

async function assertLocation(tx, warehouseId, locationId) {
  const found = await rows(tx, 'SELECT * FROM warehouse_locations WHERE id=? AND warehouse_id=? AND active_flag=1', [locationId, warehouseId]);
  if (!found.length) fail(400, 'LOCATION_NOT_FOUND', '库位不存在、已停用或不属于该仓库');
  return found[0];
}

function assertQuantity(value, label = '数量') {
  const quantity = Number(value);
  if (!Number.isFinite(quantity) || !(quantity > 0)) fail(400, 'INVALID_QUANTITY', `${label}必须大于零`);
  return roundQuantity(quantity);
}

function assertStatus(status, allowed, code, label) {
  if (!allowed.includes(status)) fail(400, code, `${label}无效`);
}

// ---- Locations and putaway ------------------------------------------------------------------------------

export async function createLocation(input) {
  return db.transaction(async (tx) => {
    await assertWarehouse(tx, input.warehouseId);
    const locationType = input.locationType ?? 'STORAGE';
    assertStatus(locationType, LOCATION_TYPES, 'INVALID_LOCATION_TYPE', '库位类型');
    const duplicate = await rows(tx, 'SELECT id FROM warehouse_locations WHERE warehouse_id=? AND code=?', [input.warehouseId, input.code]);
    if (duplicate.length) fail(409, 'LOCATION_EXISTS', `库位编码 ${input.code} 在该仓库已存在`);
    const zoneCode = input.zoneCode ? String(input.zoneCode).trim().toUpperCase() : null;
    if (zoneCode && zoneCode.length > 16) fail(400, 'INVALID_ZONE_CODE', '库区编码长度不能超过 16');
    const pickOrder = input.pickOrder === undefined || input.pickOrder === null ? 0 : Math.round(Number(input.pickOrder));
    if (!Number.isFinite(pickOrder) || pickOrder < 0) fail(400, 'INVALID_PICK_ORDER', '拣货顺序必须是非负整数');
    const capacity = input.capacity === undefined || input.capacity === null ? 0 : Number(input.capacity);
    if (!Number.isFinite(capacity) || capacity < 0) fail(400, 'INVALID_LOCATION_CAPACITY', '库位容量不能为负数');
    const now = utcNow();
    const result = await tx.query(
      'INSERT INTO warehouse_locations (warehouse_id, code, name, location_type, zone_code, pick_order, capacity, active_flag, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)',
      [input.warehouseId, input.code, input.name, locationType, zoneCode, pickOrder, capacity, now, now],
    );
    return { id: result.insertId, warehouseId: Number(input.warehouseId), code: input.code, name: input.name, locationType, zoneCode, pickOrder, capacity };
  });
}

export async function listLocations({ warehouseId } = {}) {
  const where = warehouseId ? 'WHERE l.warehouse_id=?' : '';
  return (await db.query(`SELECT l.*, w.code AS warehouse_code, w.name AS warehouse_name
    FROM warehouse_locations l JOIN warehouses w ON w.id=l.warehouse_id ${where} ORDER BY w.code, l.code`, warehouseId ? [warehouseId] : [])).rows;
}

export async function createPutawayTask(input) {
  return db.transaction(async (tx) => {
    await assertWarehouse(tx, input.warehouseId);
    await assertItem(tx, input.itemId);
    const quantity = assertQuantity(input.quantity, '上架数量');
    if (input.expiryDate !== undefined && input.expiryDate !== null) assertIsoDate(input.expiryDate, 'INVALID_EXPIRY_DATE', '批次有效期');
    const locationId = input.locationId ?? null;
    if (locationId) await assertLocation(tx, input.warehouseId, locationId);
    const now = utcNow();
    const taskNo = documentNo('WT');
    const result = await tx.query(
      `INSERT INTO warehouse_tasks (task_no, task_type, status, warehouse_id, item_id, quantity, from_location_id, to_location_id, batch_no, expiry_date, source_type, source_id, created_at, updated_at)
       VALUES (?, 'PUTAWAY', 'OPEN', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [taskNo, input.warehouseId, input.itemId, quantity, input.fromLocationId ?? null, locationId, input.batchNo ?? null, input.expiryDate ?? null, input.sourceType ?? null, input.sourceId ?? null, now, now],
    );
    return { id: result.insertId, taskNo, taskType: 'PUTAWAY', status: 'OPEN', quantity };
  });
}

export async function getWarehouseTask(taskId) {
  const tasks = await db.query(`SELECT t.*, i.code AS item_code, i.name AS item_name, w.code AS warehouse_code,
    fl.code AS from_location_code, tl.code AS to_location_code
    FROM warehouse_tasks t JOIN items i ON i.id=t.item_id JOIN warehouses w ON w.id=t.warehouse_id
    LEFT JOIN warehouse_locations fl ON fl.id=t.from_location_id LEFT JOIN warehouse_locations tl ON tl.id=t.to_location_id
    WHERE t.id=?`, [taskId]);
  if (!tasks.rows.length) fail(404, 'TASK_NOT_FOUND', '仓储任务不存在');
  return tasks.rows[0];
}

export async function listWarehouseTasks({ warehouseId, status, taskType } = {}) {
  const conditions = [];
  const parameters = [];
  if (warehouseId) { conditions.push('t.warehouse_id=?'); parameters.push(warehouseId); }
  if (status) { conditions.push('t.status=?'); parameters.push(status); }
  if (taskType) { conditions.push('t.task_type=?'); parameters.push(taskType); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return (await db.query(`SELECT t.*, i.code AS item_code, i.name AS item_name, w.code AS warehouse_code,
    fl.code AS from_location_code, tl.code AS to_location_code
    FROM warehouse_tasks t JOIN items i ON i.id=t.item_id JOIN warehouses w ON w.id=t.warehouse_id
    LEFT JOIN warehouse_locations fl ON fl.id=t.from_location_id LEFT JOIN warehouse_locations tl ON tl.id=t.to_location_id
    ${where} ORDER BY t.id DESC LIMIT 200`, parameters)).rows;
}

// ---- Batches, FEFO/FIFO picking, waves, transfers and cycle counts ---------------------------------------

function batchOrder(strategy) {
  return strategy === 'FIFO'
    ? 'COALESCE(received_date, created_at) ASC, id ASC'
    : 'CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END ASC, expiry_date ASC, COALESCE(received_date, created_at) ASC, id ASC';
}

async function allocateBatches(tx, { itemId, warehouseId, quantity, strategy = 'FEFO', batchNo = null, stockStatus = 'UNRESTRICTED' }) {
  const column = BATCH_STATUS_COLUMNS[stockStatus];
  if (!column) fail(400, 'INVALID_STOCK_STATUS', `库存状态 ${stockStatus} 无效`);
  if (!['FEFO', 'FIFO'].includes(strategy)) fail(400, 'INVALID_PICK_STRATEGY', '拣货策略仅支持 FEFO 或 FIFO');
  const filters = ['item_id=?', 'warehouse_id=?', `${column} > 0`];
  const parameters = [itemId, warehouseId];
  if (batchNo) { filters.push('batch_no=?'); parameters.push(batchNo); }
  const batches = await rows(tx, `SELECT * FROM inventory_batches WHERE ${filters.join(' AND ')} ORDER BY ${batchOrder(strategy)}${lockClause()}`, parameters);
  const allocations = [];
  let remaining = quantity;
  for (const batch of batches) {
    if (remaining <= EPSILON) break;
    const available = Number(batch[column]);
    const take = roundQuantity(Math.min(available, remaining));
    if (!(take > 0)) continue;
    allocations.push({ batch, quantity: take });
    remaining = roundQuantity(remaining - take);
  }
  return { allocations, remaining, hasBatches: (await rows(tx, 'SELECT COUNT(*) AS count FROM inventory_batches WHERE item_id=? AND warehouse_id=?', [itemId, warehouseId]))[0] };
}

async function upsertBatch(tx, { itemId, warehouseId, locationId, batchNo, expiryDate, quantityDelta, stockStatus = 'UNRESTRICTED', receivedDate = null }) {
  const statusColumn = BATCH_STATUS_COLUMNS[stockStatus];
  if (!statusColumn) fail(400, 'INVALID_STOCK_STATUS', `库存状态 ${stockStatus} 无效`);
  const existing = await rows(tx, `SELECT * FROM inventory_batches WHERE item_id=? AND warehouse_id=? AND COALESCE(location_id,0)=? AND batch_no=?${lockClause()}`,
    [itemId, warehouseId, locationId ?? 0, batchNo]);
  const now = utcNow();
  if (existing.length) {
    const row = existing[0];
    const current = Number(row[statusColumn]);
    const next = roundQuantity(current + quantityDelta);
    if (next < -EPSILON) fail(409, 'BATCH_STOCK_INSUFFICIENT', `批次 ${batchNo} 库存不足，不能完成操作`);
    await tx.query(`UPDATE inventory_batches SET ${statusColumn}=?, updated_at=? WHERE id=?`, [next, now, row.id]);
    return { id: Number(row.id), batchNo, quantity: next };
  }
  if (quantityDelta < 0) fail(409, 'BATCH_STOCK_INSUFFICIENT', `批次 ${batchNo} 不存在或库存不足`);
  const quantityColumns = { quantity: 0, quality_quantity: 0, blocked_quantity: 0, [statusColumn]: quantityDelta };
  const result = await tx.query(
    `INSERT INTO inventory_batches (item_id, warehouse_id, location_id, batch_no, expiry_date, quantity, quality_quantity, blocked_quantity, received_date, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [itemId, warehouseId, locationId ?? null, batchNo, expiryDate ?? null, quantityColumns.quantity, quantityColumns.quality_quantity, quantityColumns.blocked_quantity, receivedDate ?? utcDate(), now, now],
  );
  return { id: result.insertId, batchNo, quantity: quantityDelta };
}

async function assertPutawayCapacity(tx, { itemId, warehouseId, quantity, stockStatus }) {
  const balance = await rows(tx, 'SELECT quantity, quality_quantity, blocked_quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=?', [itemId, warehouseId]);
  if (!balance.length) fail(409, 'STOCK_NOT_RECEIVED', '该物料在仓库中没有已收货库存，不能上架');
  const column = BATCH_STATUS_COLUMNS[stockStatus];
  const existing = await rows(tx, `SELECT COALESCE(SUM(${column}), 0) AS quantity FROM inventory_batches WHERE item_id=? AND warehouse_id=?`, [itemId, warehouseId]);
  const totalBalance = Number(balance[0][column]);
  if (Number(existing[0].quantity) + quantity > totalBalance + EPSILON) {
    fail(409, 'PUTAWAY_EXCEEDS_STOCK', `上架数量超过该状态库存（可上架 ${roundQuantity(totalBalance - Number(existing[0].quantity))}）`);
  }
}

/**
 * Putaway location strategy (V010): choose a target STORAGE location when the task has none.
 *  - BALANCED (default): location with the largest remaining capacity (finite capacities first), then code.
 *  - FIXED: prefer a location already holding the same item (fixed slotting), then BALANCED.
 *  - EMPTY: prefer an empty location, then code.
 * Locations with capacity 0 are treated as unlimited and only used when no finite-capacity location fits.
 */
async function choosePutawayLocation(tx, { itemId, warehouseId, quantity, strategy = 'BALANCED' }) {
  const mode = String(strategy ?? 'BALANCED').trim().toUpperCase();
  if (!['BALANCED', 'FIXED', 'EMPTY'].includes(mode)) fail(400, 'INVALID_PUTAWAY_STRATEGY', '上架策略仅支持 BALANCED、FIXED 或 EMPTY');
  const locations = await rows(tx, "SELECT id, code, capacity FROM warehouse_locations WHERE warehouse_id=? AND location_type='STORAGE' AND active_flag=1 ORDER BY code, id", [warehouseId]);
  if (!locations.length) return null;
  const loadRows = await rows(tx, `SELECT location_id,
      COALESCE(SUM(quantity + quality_quantity + blocked_quantity), 0) AS total_quantity,
      COALESCE(SUM(CASE WHEN item_id=? THEN quantity + quality_quantity + blocked_quantity ELSE 0 END), 0) AS item_quantity
      FROM inventory_batches WHERE warehouse_id=? AND location_id IS NOT NULL GROUP BY location_id`, [itemId, warehouseId]);
  const loadByLocation = new Map(loadRows.map((row) => [Number(row.location_id), { total: Number(row.total_quantity), item: Number(row.item_quantity) }]));
  const candidates = locations.map((location) => {
    const capacity = Number(location.capacity ?? 0);
    const load = loadByLocation.get(Number(location.id)) ?? { total: 0, item: 0 };
    const remaining = capacity > 0 ? roundQuantity(capacity - load.total) : Infinity;
    return { id: Number(location.id), code: location.code, capacity, load, remaining, fits: remaining + EPSILON >= quantity };
  });
  const fitting = candidates.filter((entry) => entry.fits);
  if (!fitting.length) fail(409, 'LOCATION_CAPACITY_EXCEEDED', '没有足够容量的存储库位可上架');
  if (mode === 'FIXED') {
    const fixed = fitting.filter((entry) => entry.load.item > 0).sort((left, right) => right.load.item - left.load.item || left.code.localeCompare(right.code));
    if (fixed.length) return fixed[0];
  }
  if (mode === 'EMPTY') {
    const empty = fitting.filter((entry) => entry.load.total <= EPSILON).sort((left, right) => left.code.localeCompare(right.code));
    if (empty.length) return empty[0];
  }
  const finite = fitting.filter((entry) => entry.capacity > 0).sort((left, right) => right.remaining - left.remaining || left.code.localeCompare(right.code));
  if (finite.length) return finite[0];
  return fitting.sort((left, right) => left.code.localeCompare(right.code))[0];
}

async function assertLocationCapacity(tx, { warehouseId, location, quantity }) {
  const capacity = Number(location.capacity ?? 0);
  if (!(capacity > 0)) return;
  const used = await rows(tx, `SELECT COALESCE(SUM(quantity + quality_quantity + blocked_quantity), 0) AS total
    FROM inventory_batches WHERE warehouse_id=? AND COALESCE(location_id,0)=?`, [warehouseId, location.id]);
  const total = roundQuantity(Number(used[0]?.total ?? 0) + quantity);
  if (total > capacity + EPSILON) fail(409, 'LOCATION_CAPACITY_EXCEEDED', `库位 ${location.code} 容量不足（容量 ${capacity}，已占用 ${roundQuantity(Number(used[0]?.total ?? 0))}，需上架 ${quantity}）`);
}

export async function createPickTask(input) {
  return db.transaction(async (tx) => {
    await assertWarehouse(tx, input.warehouseId);
    await assertItem(tx, input.itemId);
    const quantity = assertQuantity(input.quantity, '拣货数量');
    const strategy = input.strategy ?? 'FEFO';
    const allocation = await allocateBatches(tx, { itemId: input.itemId, warehouseId: input.warehouseId, quantity, strategy, batchNo: input.batchNo ?? null });
    if (allocation.remaining > EPSILON) {
      if (Number(allocation.hasBatches.count) > 0) {
        fail(409, 'BATCH_STOCK_INSUFFICIENT', `批次可用数量不足，尚缺 ${allocation.remaining}`, { remainingQuantity: allocation.remaining });
      }
      // No batch/location records exist (legacy stock): create a single untracked pick task.
      const now = utcNow();
      const taskNo = documentNo('WT');
      const result = await tx.query(
        `INSERT INTO warehouse_tasks (task_no, task_type, status, warehouse_id, item_id, quantity, from_location_id, to_location_id, batch_no, source_type, source_id, created_at, updated_at)
         VALUES (?, 'PICK', 'OPEN', ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?)`,
        [taskNo, input.warehouseId, input.itemId, quantity, input.sourceType ?? null, input.sourceId ?? null, now, now],
      );
      return { tasks: [{ id: result.insertId, taskNo, taskType: 'PICK', status: 'OPEN', quantity, batchNo: null }], strategy };
    }
    const tasks = [];
    const now = utcNow();
    for (const allocationItem of allocation.allocations) {
      const batch = allocationItem.batch;
      const taskNo = documentNo('WT');
      const result = await tx.query(
        `INSERT INTO warehouse_tasks (task_no, task_type, status, warehouse_id, item_id, quantity, from_location_id, to_location_id, batch_no, expiry_date, source_type, source_id, created_at, updated_at)
         VALUES (?, 'PICK', 'OPEN', ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
        [taskNo, input.warehouseId, input.itemId, allocationItem.quantity, batch.location_id ?? null, batch.batch_no, batch.expiry_date ?? null, input.sourceType ?? null, input.sourceId ?? null, now, now],
      );
      tasks.push({ id: result.insertId, taskNo, taskType: 'PICK', status: 'OPEN', quantity: allocationItem.quantity, batchNo: batch.batch_no, expiryDate: batch.expiry_date ?? null, locationId: batch.location_id ?? null });
    }
    return { tasks, strategy };
  });
}

export async function createWave(input) {
  return db.transaction(async (tx) => {
    const strategy = String(input.strategy ?? 'LOCATION').trim().toUpperCase();
    if (!['LOCATION', 'ZONE', 'SERPENTINE'].includes(strategy)) fail(400, 'INVALID_WAVE_STRATEGY', '波次排序策略仅支持 LOCATION、ZONE 或 SERPENTINE');
    const zoneFilter = input.zoneCode ? String(input.zoneCode).trim().toUpperCase() : null;
    const taskIds = [...new Set((input.taskIds ?? []).map(Number))];
    if (!taskIds.length) fail(400, 'INVALID_WAVE_TASKS', '波次至少需要包含一个拣货任务');
    if (taskIds.length !== (input.taskIds ?? []).length) fail(400, 'DUPLICATE_WAVE_TASK', '同一拣货任务不能在波次中重复选择');
    const tasks = (await rows(tx, `SELECT * FROM warehouse_tasks WHERE id IN (${taskIds.map(() => '?').join(',')})${lockClause()}`, taskIds));
    if (tasks.length !== taskIds.length) fail(404, 'TASK_NOT_FOUND', '部分拣货任务不存在');
    for (const task of tasks) {
      if (task.task_type !== 'PICK') fail(400, 'INVALID_WAVE_TASK_TYPE', '波次只能包含拣货任务');
      if (task.status !== 'OPEN') fail(409, 'TASK_NOT_OPEN', '只能将待执行拣货任务加入波次');
      if (task.wave_id) fail(409, 'TASK_ALREADY_WAVED', '拣货任务已加入其他波次');
    }
    const now = utcNow();
    const waveNo = documentNo('WAVE');
    const wave = await tx.query('INSERT INTO warehouse_waves (wave_no, status, strategy, remark, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [waveNo, 'OPEN', strategy, input.remark ?? null, now, now]);
    // Wave pick-path optimisation: tasks are ordered by the pick-path key. LOCATION orders by location code,
    // ZONE groups by zone_code first (then pick_order / location code) and SERPENTINE alternates the pick_order
    // direction between adjacent zones so pickers follow an S-shaped route.
    const locationRows = await rows(tx, `SELECT t.id,
      COALESCE(l.code, 'ZZZ') AS location_code,
      COALESCE(l.zone_code, 'ZZ') AS zone_code,
      COALESCE(l.pick_order, 0) AS pick_order,
      CASE WHEN t.expiry_date IS NULL THEN '9999-12-31' ELSE t.expiry_date END AS expiry_key,
      COALESCE(t.batch_no, 'ZZZ') AS batch_key
      FROM warehouse_tasks t LEFT JOIN warehouse_locations l ON l.id=COALESCE(t.from_location_id, t.to_location_id)
      WHERE t.id IN (${taskIds.map(() => '?').join(',')})`, taskIds);
    const keyById = new Map(locationRows.map((row) => [Number(row.id), row]));
    if (zoneFilter) {
      const mismatched = tasks.filter((task) => String(keyById.get(Number(task.id))?.zone_code ?? 'ZZ') !== zoneFilter);
      if (mismatched.length) fail(400, 'WAVE_ZONE_MISMATCH', `波次包含不属于库区 ${zoneFilter} 的拣货任务`);
    }
    const zoneOrder = new Map();
    for (const zone of [...new Set(locationRows.map((row) => String(row.zone_code)))].sort()) {
      zoneOrder.set(zone, zoneOrder.size);
    }
    const pickOrderOf = (row) => (Number(row?.pick_order) > 0 ? Number(row.pick_order) : 1_000_000);
    const orderedTaskIds = [...taskIds].sort((left, right) => {
      const a = keyById.get(left);
      const b = keyById.get(right);
      if (strategy === 'ZONE' || strategy === 'SERPENTINE') {
        const zoneCompare = String(a?.zone_code).localeCompare(String(b?.zone_code));
        if (zoneCompare !== 0) return zoneCompare;
        const zoneIndex = zoneOrder.get(String(a?.zone_code)) ?? 0;
        const direction = strategy === 'SERPENTINE' && zoneIndex % 2 === 1 ? -1 : 1;
        const pickCompare = (pickOrderOf(a) - pickOrderOf(b)) * direction;
        if (pickCompare !== 0) return pickCompare;
        const codeCompare = String(a?.location_code).localeCompare(String(b?.location_code)) * direction;
        if (codeCompare !== 0) return codeCompare;
      } else {
        const codeCompare = String(a?.location_code).localeCompare(String(b?.location_code));
        if (codeCompare !== 0) return codeCompare;
      }
      return String(a?.expiry_key).localeCompare(String(b?.expiry_key))
        || String(a?.batch_key).localeCompare(String(b?.batch_key))
        || left - right;
    });
    for (const [index, taskId] of orderedTaskIds.entries()) {
      await tx.query('UPDATE warehouse_tasks SET wave_id=?, pick_sequence=?, updated_at=? WHERE id=?', [wave.insertId, index + 1, now, taskId]);
    }
    return {
      id: wave.insertId, waveNo, status: 'OPEN', strategy, taskCount: taskIds.length, pickSequence: orderedTaskIds,
      route: orderedTaskIds.map((taskId) => ({ taskId, locationCode: keyById.get(taskId)?.location_code ?? null, zoneCode: keyById.get(taskId)?.zone_code ?? null, pickOrder: pickOrderOf(keyById.get(taskId)) })),
    };
  });
}

export async function releaseWave(waveId) {
  return db.transaction(async (tx) => {
    const waves = await rows(tx, `SELECT * FROM warehouse_waves WHERE id=?${lockClause()}`, [waveId]);
    if (!waves.length) fail(404, 'WAVE_NOT_FOUND', '波次不存在');
    if (waves[0].status !== 'OPEN') fail(409, 'WAVE_NOT_OPEN', '只有待释放的波次可以释放');
    const now = utcNow();
    const updated = await tx.query("UPDATE warehouse_waves SET status='RELEASED', updated_at=? WHERE id=? AND status='OPEN'", [now, waveId]);
    if (updated.affectedRows !== 1) fail(409, 'WAVE_NOT_OPEN', '波次状态已变化');
    const pickList = await rows(tx, 'SELECT id, task_no, item_id, quantity, pick_sequence FROM warehouse_tasks WHERE wave_id=? ORDER BY pick_sequence, id', [waveId]);
    return { id: Number(waveId), waveNo: waves[0].wave_no, status: 'RELEASED', pickSequence: pickList.map((task) => Number(task.id)), tasks: pickList };
  });
}

export async function listWaves() {
  const waves = (await db.query('SELECT * FROM warehouse_waves ORDER BY id DESC LIMIT 100')).rows;
  const tasks = (await db.query(`SELECT t.*, i.code AS item_code, i.name AS item_name FROM warehouse_tasks t JOIN items i ON i.id=t.item_id WHERE t.wave_id IS NOT NULL ORDER BY t.pick_sequence, t.id`)).rows;
  return waves.map((wave) => {
    const own = tasks.filter((task) => Number(task.wave_id) === Number(wave.id));
    return { ...wave, task_count: own.length, completed_task_count: own.filter((task) => task.status === 'COMPLETED').length, tasks: own };
  });
}

export async function completeWarehouseTask(taskId, input = {}) {
  return db.transaction(async (tx) => {
    const tasks = await rows(tx, `SELECT * FROM warehouse_tasks WHERE id=?${lockClause()}`, [taskId]);
    if (!tasks.length) fail(404, 'TASK_NOT_FOUND', '仓储任务不存在');
    const task = tasks[0];
    if (task.status !== 'OPEN') fail(409, 'TASK_NOT_OPEN', '仓储任务已完成或已取消');
    const now = utcNow();
    let batchResult = null;
    if (task.task_type === 'PUTAWAY') {
      let locationId = input.locationId ?? task.to_location_id;
      let selectedLocation = null;
      if (!locationId) {
        // Putaway strategy: FIXED (same item slot first) / BALANCED (most remaining capacity, default) / EMPTY.
        selectedLocation = await choosePutawayLocation(tx, {
          itemId: task.item_id, warehouseId: task.warehouse_id, quantity: Number(task.quantity), strategy: input.putawayStrategy ?? 'BALANCED',
        });
        locationId = selectedLocation?.id ?? null;
      }
      if (!locationId) fail(400, 'LOCATION_REQUIRED', '上架任务必须指定目标库位');
      const location = selectedLocation ?? await assertLocation(tx, task.warehouse_id, locationId);
      await assertLocationCapacity(tx, { warehouseId: task.warehouse_id, location, quantity: Number(task.quantity) });
      const batchNo = input.batchNo ?? task.batch_no ?? documentNo('BATCH');
      const expiryDate = input.expiryDate ?? task.expiry_date ?? null;
      if (expiryDate) assertIsoDate(expiryDate, 'INVALID_EXPIRY_DATE', '批次有效期');
      const stockStatus = input.stockStatus ?? 'UNRESTRICTED';
      if (!BATCH_STATUS_COLUMNS[stockStatus]) fail(400, 'INVALID_STOCK_STATUS', `库存状态 ${stockStatus} 无效`);
      await assertPutawayCapacity(tx, { itemId: task.item_id, warehouseId: task.warehouse_id, quantity: Number(task.quantity), stockStatus });
      batchResult = await upsertBatch(tx, { itemId: task.item_id, warehouseId: task.warehouse_id, locationId, batchNo, expiryDate, quantityDelta: Number(task.quantity), stockStatus });
      await tx.query('UPDATE warehouse_tasks SET status=?, to_location_id=?, batch_no=?, expiry_date=?, completed_at=?, updated_at=? WHERE id=? AND status=?',
        ['COMPLETED', locationId, batchNo, expiryDate, now, now, task.id, 'OPEN']);
    } else if (task.task_type === 'PICK') {
      const balance = await getStockBalance(tx, task.item_id, task.warehouse_id);
      if (task.batch_no) {
        const statusColumn = 'quantity';
        const batches = await rows(tx, `SELECT * FROM inventory_batches WHERE item_id=? AND warehouse_id=? AND COALESCE(location_id,0)=? AND batch_no=?${lockClause()}`,
          [task.item_id, task.warehouse_id, task.from_location_id ?? 0, task.batch_no]);
        if (!batches.length || Number(batches[0][statusColumn]) + EPSILON < Number(task.quantity)) fail(409, 'BATCH_STOCK_INSUFFICIENT', `批次 ${task.batch_no} 可用库存不足，不能完成拣货`);
        const nextBatch = roundQuantity(Number(batches[0][statusColumn]) - Number(task.quantity));
        await tx.query(`UPDATE inventory_batches SET ${statusColumn}=?, updated_at=? WHERE id=? AND ${statusColumn}=?`, [nextBatch, now, batches[0].id, Number(batches[0][statusColumn])]);
      }
      const result = await applyInventory(tx, {
        eventType: 'WAREHOUSE_ISSUE', itemId: task.item_id, warehouseId: task.warehouse_id, quantityDelta: -Number(task.quantity),
        unitCostCents: balance.averageCostCents, sourceType: 'WAREHOUSE_TASK', sourceId: task.id,
        journalEventType: 'WAREHOUSE_ISSUE', summary: `仓储拣货出库 ${task.task_no}`,
      });
      batchResult = { averageCostCents: result.averageCostCents };
      await tx.query('UPDATE warehouse_tasks SET status=?, completed_at=?, updated_at=? WHERE id=? AND status=?', ['COMPLETED', now, now, task.id, 'OPEN']);
    } else if (task.task_type === 'TRANSFER') {
      const toLocationId = input.toLocationId ?? task.to_location_id;
      if (!toLocationId) fail(400, 'LOCATION_REQUIRED', '库位转储任务必须指定目标库位');
      await assertLocation(tx, task.warehouse_id, toLocationId);
      if (task.batch_no) {
        const fromBatch = await upsertBatch(tx, { itemId: task.item_id, warehouseId: task.warehouse_id, locationId: task.from_location_id, batchNo: task.batch_no, quantityDelta: -Number(task.quantity) });
        await upsertBatch(tx, { itemId: task.item_id, warehouseId: task.warehouse_id, locationId: toLocationId, batchNo: task.batch_no, expiryDate: task.expiry_date ?? null, quantityDelta: Number(task.quantity) });
        batchResult = { batchNo: task.batch_no, fromQuantity: fromBatch.quantity };
      } else {
        fail(400, 'BATCH_REQUIRED', '库位转储任务必须指定批次号');
      }
      await tx.query('UPDATE warehouse_tasks SET status=?, to_location_id=?, completed_at=?, updated_at=? WHERE id=? AND status=?', ['COMPLETED', toLocationId, now, now, task.id, 'OPEN']);
    } else {
      fail(400, 'INVALID_TASK_TYPE', '不支持的仓储任务类型');
    }
    if (task.wave_id) {
      const pending = await rows(tx, "SELECT COUNT(*) AS count FROM warehouse_tasks WHERE wave_id=? AND status<>'COMPLETED'", [task.wave_id]);
      if (Number(pending[0].count) === 0) await tx.query("UPDATE warehouse_waves SET status='COMPLETED', updated_at=? WHERE id=?", [now, task.wave_id]);
    }
    return { id: Number(task.id), taskNo: task.task_no, taskType: task.task_type, status: 'COMPLETED', batch: batchResult };
  });
}

export async function createInternalTransferTask(input) {
  return db.transaction(async (tx) => {
    await assertWarehouse(tx, input.warehouseId);
    await assertItem(tx, input.itemId);
    const quantity = assertQuantity(input.quantity, '转储数量');
    if (!input.toLocationId) fail(400, 'LOCATION_REQUIRED', '库位转储必须指定目标库位');
    await assertLocation(tx, input.warehouseId, input.toLocationId);
    if (input.fromLocationId) await assertLocation(tx, input.warehouseId, input.fromLocationId);
    if (input.fromLocationId && Number(input.fromLocationId) === Number(input.toLocationId)) fail(400, 'INVALID_TRANSFER_LOCATION', '源库位与目标库位不能相同');
    if (!input.batchNo) fail(400, 'BATCH_REQUIRED', '库位转储必须指定批次号');
    const now = utcNow();
    const taskNo = documentNo('WT');
    const result = await tx.query(
      `INSERT INTO warehouse_tasks (task_no, task_type, status, warehouse_id, item_id, quantity, from_location_id, to_location_id, batch_no, expiry_date, source_type, source_id, created_at, updated_at)
       VALUES (?, 'TRANSFER', 'OPEN', ?, ?, ?, ?, ?, ?, ?, 'LOCATION_TRANSFER', NULL, ?, ?)`,
      [taskNo, input.warehouseId, input.itemId, quantity, input.fromLocationId ?? null, input.toLocationId, input.batchNo, input.expiryDate ?? null, now, now],
    );
    return { id: result.insertId, taskNo, taskType: 'TRANSFER', status: 'OPEN', quantity };
  });
}

export async function createStockTransferInTx(tx, input) {
  await assertItem(tx, input.itemId);
  await assertWarehouse(tx, input.fromWarehouseId);
  await assertWarehouse(tx, input.toWarehouseId);
  if (Number(input.fromWarehouseId) === Number(input.toWarehouseId)) fail(400, 'INVALID_TRANSFER_WAREHOUSE', '调出仓库与调入仓库不能相同');
  const quantity = assertQuantity(input.quantity, '调拨数量');
  if (input.expectedDate) assertIsoDate(input.expectedDate, 'INVALID_EXPECTED_DATE', '预计到货日期');
  if (input.fromLocationId) await assertLocation(tx, input.fromWarehouseId, input.fromLocationId);
  if (input.toLocationId) await assertLocation(tx, input.toWarehouseId, input.toLocationId);
  const now = utcNow();
  const transferNo = documentNo('TR');
  const result = await tx.query(
    `INSERT INTO stock_transfers (transfer_no, item_id, quantity, from_warehouse_id, to_warehouse_id, from_location_id, to_location_id, batch_no, expiry_date, expected_date, status, unit_cost_cents, remark, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CREATED', 0, ?, ?, ?)`,
    [transferNo, input.itemId, quantity, input.fromWarehouseId, input.toWarehouseId, input.fromLocationId ?? null, input.toLocationId ?? null,
      input.batchNo ?? null, input.expiryDate ?? null, input.expectedDate ?? null, input.remark ?? null, now, now],
  );
  return { id: result.insertId, transferNo, status: 'CREATED', quantity };
}

export async function createStockTransfer(input) {
  return db.transaction((tx) => createStockTransferInTx(tx, input));
}

export async function shipStockTransfer(transferId) {
  return db.transaction(async (tx) => {
    const transfers = await rows(tx, `SELECT * FROM stock_transfers WHERE id=?${lockClause()}`, [transferId]);
    if (!transfers.length) fail(404, 'TRANSFER_NOT_FOUND', '调拨单不存在');
    const transfer = transfers[0];
    if (transfer.status !== 'CREATED') fail(409, 'TRANSFER_NOT_SHIPPABLE', '只有待发货的调拨单可以调出');
    const balance = await getStockBalance(tx, transfer.item_id, transfer.from_warehouse_id);
    if (balance.quantity + EPSILON < Number(transfer.quantity)) fail(409, 'INSUFFICIENT_STOCK', '调出仓库可用库存不足');
    await applyInventory(tx, {
      eventType: 'STOCK_TRANSFER_OUT', itemId: transfer.item_id, warehouseId: transfer.from_warehouse_id,
      quantityDelta: -Number(transfer.quantity), unitCostCents: balance.averageCostCents,
      sourceType: 'STOCK_TRANSFER', sourceId: transfer.id, journalEventType: 'STOCK_TRANSFER_OUT',
      summary: `调拨出库 ${transfer.transfer_no}`,
    });
    if (transfer.batch_no) {
      await upsertBatch(tx, { itemId: transfer.item_id, warehouseId: transfer.from_warehouse_id, locationId: transfer.from_location_id, batchNo: transfer.batch_no, quantityDelta: -Number(transfer.quantity) });
    }
    const now = utcNow();
    const updated = await tx.query("UPDATE stock_transfers SET status='IN_TRANSIT', unit_cost_cents=?, shipped_at=?, updated_at=? WHERE id=? AND status='CREATED'",
      [balance.averageCostCents, now, now, transfer.id]);
    if (updated.affectedRows !== 1) fail(409, 'TRANSFER_NOT_SHIPPABLE', '调拨单状态已变化');
    return { id: Number(transfer.id), transferNo: transfer.transfer_no, status: 'IN_TRANSIT', unitCostCents: balance.averageCostCents };
  });
}

export async function receiveStockTransfer(transferId) {
  return db.transaction(async (tx) => {
    const transfers = await rows(tx, `SELECT * FROM stock_transfers WHERE id=?${lockClause()}`, [transferId]);
    if (!transfers.length) fail(404, 'TRANSFER_NOT_FOUND', '调拨单不存在');
    const transfer = transfers[0];
    if (transfer.status !== 'IN_TRANSIT') fail(409, 'TRANSFER_NOT_RECEIVABLE', '只有已调出在途的调拨单可以收货');
    await applyInventory(tx, {
      eventType: 'STOCK_TRANSFER_IN', itemId: transfer.item_id, warehouseId: transfer.to_warehouse_id,
      quantityDelta: Number(transfer.quantity), unitCostCents: Number(transfer.unit_cost_cents),
      sourceType: 'STOCK_TRANSFER', sourceId: transfer.id, journalEventType: 'STOCK_TRANSFER_IN',
      summary: `调拨入库 ${transfer.transfer_no}`,
    });
    if (transfer.batch_no) {
      await upsertBatch(tx, { itemId: transfer.item_id, warehouseId: transfer.to_warehouse_id, locationId: transfer.to_location_id, batchNo: transfer.batch_no, quantityDelta: Number(transfer.quantity), expiryDate: transfer.expiry_date ?? null });
    }
    const now = utcNow();
    const updated = await tx.query("UPDATE stock_transfers SET status='RECEIVED', received_at=?, updated_at=? WHERE id=? AND status='IN_TRANSIT'", [now, now, transfer.id]);
    if (updated.affectedRows !== 1) fail(409, 'TRANSFER_NOT_RECEIVABLE', '调拨单状态已变化');
    return { id: Number(transfer.id), transferNo: transfer.transfer_no, status: 'RECEIVED', quantity: Number(transfer.quantity) };
  });
}

export async function listStockTransfers({ status } = {}) {
  const where = status ? 'WHERE t.status=?' : '';
  return (await db.query(`SELECT t.*, i.code AS item_code, i.name AS item_name, fw.code AS from_warehouse_code, tw.code AS to_warehouse_code
    FROM stock_transfers t JOIN items i ON i.id=t.item_id JOIN warehouses fw ON fw.id=t.from_warehouse_id JOIN warehouses tw ON tw.id=t.to_warehouse_id
    ${where} ORDER BY t.id DESC LIMIT 200`, status ? [status] : [])).rows;
}

// ---- Cycle counts and serials ---------------------------------------------------------------------------

export async function createCycleCount(input) {
  return db.transaction(async (tx) => {
    await assertWarehouse(tx, input.warehouseId);
    await assertItem(tx, input.itemId);
    if (input.locationId) await assertLocation(tx, input.warehouseId, input.locationId);
    let systemQuantity;
    if (input.locationId || input.batchNo) {
      const filters = ['item_id=?', 'warehouse_id=?'];
      const parameters = [input.itemId, input.warehouseId];
      if (input.locationId) { filters.push('COALESCE(location_id,0)=?'); parameters.push(input.locationId); }
      if (input.batchNo) { filters.push('batch_no=?'); parameters.push(input.batchNo); }
      const batches = await rows(tx, `SELECT COALESCE(SUM(quantity + quality_quantity + blocked_quantity), 0) AS quantity FROM inventory_batches WHERE ${filters.join(' AND ')}`, parameters);
      systemQuantity = roundQuantity(batches[0].quantity);
    } else {
      const balance = await rows(tx, 'SELECT quantity, quality_quantity, blocked_quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=?', [input.itemId, input.warehouseId]);
      systemQuantity = roundQuantity(Number(balance[0]?.quantity ?? 0) + Number(balance[0]?.quality_quantity ?? 0) + Number(balance[0]?.blocked_quantity ?? 0));
    }
    const now = utcNow();
    const countNo = documentNo('CC');
    const result = await tx.query(
      `INSERT INTO cycle_counts (count_no, warehouse_id, location_id, item_id, batch_no, system_quantity, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'OPEN', ?, ?)`,
      [countNo, input.warehouseId, input.locationId ?? null, input.itemId, input.batchNo ?? null, systemQuantity, now, now],
    );
    return { id: result.insertId, countNo, status: 'OPEN', systemQuantity };
  });
}

export async function recordCycleCount(countId, input) {
  return db.transaction(async (tx) => {
    const counts = await rows(tx, `SELECT * FROM cycle_counts WHERE id=?${lockClause()}`, [countId]);
    if (!counts.length) fail(404, 'CYCLE_COUNT_NOT_FOUND', '盘点单不存在');
    const count = counts[0];
    if (!['OPEN', 'COUNTED'].includes(count.status)) fail(409, 'CYCLE_COUNT_POSTED', '盘点单已过账，不能修改');
    const counted = assertNumberInRange(input.countedQuantity, { min: 0, max: 1_000_000_000, code: 'INVALID_COUNT_QUANTITY', label: '盘点数量' });
    const variance = roundQuantity(counted - Number(count.system_quantity));
    const now = utcNow();
    await tx.query("UPDATE cycle_counts SET counted_quantity=?, variance_quantity=?, status='COUNTED', updated_at=? WHERE id=?", [roundQuantity(counted), variance, now, countId]);
    return { id: Number(countId), countNo: count.count_no, systemQuantity: Number(count.system_quantity), countedQuantity: roundQuantity(counted), varianceQuantity: variance, status: 'COUNTED' };
  });
}

export async function postCycleCount(countId) {
  return db.transaction(async (tx) => {
    const counts = await rows(tx, `SELECT * FROM cycle_counts WHERE id=?${lockClause()}`, [countId]);
    if (!counts.length) fail(404, 'CYCLE_COUNT_NOT_FOUND', '盘点单不存在');
    const count = counts[0];
    if (count.status !== 'COUNTED') fail(409, 'CYCLE_COUNT_NOT_READY', '盘点单需先录入实盘数量');
    const variance = roundQuantity(Number(count.variance_quantity ?? 0));
    const now = utcNow();
    let voucherId = null;
    if (Math.abs(variance) > EPSILON) {
      const balance = await getStockBalance(tx, count.item_id, count.warehouse_id);
      const direction = variance > 0 ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT';
      const result = await applyInventory(tx, {
        eventType: direction, itemId: count.item_id, warehouseId: count.warehouse_id, quantityDelta: variance,
        unitCostCents: balance.averageCostCents, sourceType: 'CYCLE_COUNT', sourceId: count.id,
        journalEventType: direction, summary: `循环盘点差异 ${count.count_no}`,
      });
      voucherId = result.journal?.id ?? null;
      if (count.batch_no || count.location_id) {
        const filters = ['item_id=?', 'warehouse_id=?'];
        const parameters = [count.item_id, count.warehouse_id];
        if (count.location_id) { filters.push('COALESCE(location_id,0)=?'); parameters.push(count.location_id); }
        if (count.batch_no) { filters.push('batch_no=?'); parameters.push(count.batch_no); }
        const batches = await rows(tx, `SELECT * FROM inventory_batches WHERE ${filters.join(' AND ')} ORDER BY id LIMIT 1${lockClause()}`, parameters);
        if (batches.length) {
          const next = roundQuantity(Number(batches[0].quantity) + variance);
          if (next < -EPSILON) fail(409, 'BATCH_STOCK_INSUFFICIENT', '盘点差异后批次数量不能为负');
          await tx.query('UPDATE inventory_batches SET quantity=?, updated_at=? WHERE id=?', [next, now, batches[0].id]);
        }
      }
    }
    const updated = await tx.query("UPDATE cycle_counts SET status='POSTED', voucher_id=?, posted_at=?, updated_at=? WHERE id=? AND status='COUNTED'", [voucherId, now, now, count.id]);
    if (updated.affectedRows !== 1) fail(409, 'CYCLE_COUNT_NOT_READY', '盘点单状态已变化');
    return { id: Number(count.id), countNo: count.count_no, status: 'POSTED', varianceQuantity: variance, voucherId };
  });
}

export async function listCycleCounts({ status } = {}) {
  const where = status ? 'WHERE c.status=?' : '';
  return (await db.query(`SELECT c.*, i.code AS item_code, i.name AS item_name, w.code AS warehouse_code, l.code AS location_code
    FROM cycle_counts c JOIN items i ON i.id=c.item_id JOIN warehouses w ON w.id=c.warehouse_id LEFT JOIN warehouse_locations l ON l.id=c.location_id
    ${where} ORDER BY c.id DESC LIMIT 200`, status ? [status] : [])).rows;
}

export async function registerSerial(input) {
  return db.transaction(async (tx) => {
    await assertItem(tx, input.itemId);
    await assertWarehouse(tx, input.warehouseId);
    const serialNo = String(input.serialNo ?? '').trim();
    if (!serialNo || serialNo.length > 64) fail(400, 'INVALID_SERIAL_NO', '序列号不能为空且长度不能超过 64');
    const existing = await rows(tx, 'SELECT id FROM stock_serials WHERE item_id=? AND serial_no=?', [input.itemId, serialNo]);
    if (existing.length) fail(409, 'SERIAL_EXISTS', `序列号 ${serialNo} 已登记`);
    const now = utcNow();
    const result = await tx.query('INSERT INTO stock_serials (item_id, warehouse_id, serial_no, batch_no, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [input.itemId, input.warehouseId, serialNo, input.batchNo ?? null, 'IN_STOCK', now, now]);
    return { id: result.insertId, serialNo, status: 'IN_STOCK' };
  });
}

export async function updateSerialStatus(serialId, status) {
  const allowed = ['IN_STOCK', 'SHIPPED', 'RETURNED', 'SCRAPPED'];
  assertStatus(status, allowed, 'INVALID_SERIAL_STATUS', '序列号状态');
  return db.transaction(async (tx) => {
    const serials = await rows(tx, `SELECT * FROM stock_serials WHERE id=?${lockClause()}`, [serialId]);
    if (!serials.length) fail(404, 'SERIAL_NOT_FOUND', '序列号不存在');
    await tx.query('UPDATE stock_serials SET status=?, updated_at=? WHERE id=?', [status, utcNow(), serialId]);
    return { id: Number(serialId), serialNo: serials[0].serial_no, status };
  });
}

export async function listSerials({ itemId, warehouseId, status } = {}) {
  const conditions = [];
  const parameters = [];
  if (itemId) { conditions.push('s.item_id=?'); parameters.push(itemId); }
  if (warehouseId) { conditions.push('s.warehouse_id=?'); parameters.push(warehouseId); }
  if (status) { conditions.push('s.status=?'); parameters.push(status); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return (await db.query(`SELECT s.*, i.code AS item_code, i.name AS item_name, w.code AS warehouse_code
    FROM stock_serials s JOIN items i ON i.id=s.item_id JOIN warehouses w ON w.id=s.warehouse_id ${where} ORDER BY s.id DESC LIMIT 200`, parameters)).rows;
}

export async function listInventoryBatches({ itemId, warehouseId } = {}) {
  const conditions = [];
  const parameters = [];
  if (itemId) { conditions.push('b.item_id=?'); parameters.push(itemId); }
  if (warehouseId) { conditions.push('b.warehouse_id=?'); parameters.push(warehouseId); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return (await db.query(`SELECT b.*, i.code AS item_code, i.name AS item_name, w.code AS warehouse_code, l.code AS location_code
    FROM inventory_batches b JOIN items i ON i.id=b.item_id JOIN warehouses w ON w.id=b.warehouse_id
    LEFT JOIN warehouse_locations l ON l.id=b.location_id ${where} ORDER BY b.id DESC LIMIT 300`, parameters)).rows;
}

/**
 * Consume location/batch stock when a sales delivery ships. Only active when the warehouse item
 * has batch/location records (legacy aggregated stock without batch records keeps working unchanged).
 */
export async function consumeInventoryBatches(tx, { itemId, warehouseId, quantity, strategy = 'FEFO', sourceType = 'SALES_DELIVERY' }) {
  const count = await rows(tx, 'SELECT COUNT(*) AS count FROM inventory_batches WHERE item_id=? AND warehouse_id=?', [itemId, warehouseId]);
  if (Number(count[0].count) === 0) return { consumed: [] };
  const allocation = await allocateBatches(tx, { itemId, warehouseId, quantity, strategy });
  if (allocation.remaining > EPSILON) fail(409, 'BATCH_STOCK_INSUFFICIENT', `批次可用库存不足，尚缺 ${allocation.remaining}`);
  const now = utcNow();
  const consumed = [];
  for (const item of allocation.allocations) {
    const batch = item.batch;
    const next = roundQuantity(Number(batch.quantity) - item.quantity);
    await tx.query('UPDATE inventory_batches SET quantity=?, updated_at=? WHERE id=? AND quantity=?', [next, now, batch.id, Number(batch.quantity)]);
    consumed.push({ batchId: Number(batch.id), batchNo: batch.batch_no, quantity: item.quantity, expiryDate: batch.expiry_date ?? null });
  }
  return { consumed, strategy, sourceType };
}
