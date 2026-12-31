import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let temporaryDirectory;
let db;
let closeDatabase;
let initializeDatabase;
let operations;
let warehouse;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-warehouse-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  warehouse = await import('../src/warehouse.js');
  await initializeDatabase();
});

after(async () => {
  await closeDatabase();
  await rm(temporaryDirectory, { recursive: true, force: true });
});

async function rejectsWith(promise, expectedStatus, expectedCode, messagePattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, expectedCode, `期望业务错误码 ${expectedCode}，实际 ${error.code}: ${error.message}`);
    assert.equal(error.status, expectedStatus);
    if (messagePattern) assert.match(error.message, messagePattern);
    return true;
  });
}

let sequence = 0;
const nextCode = (prefix) => `${prefix}-${++sequence}`;

async function createRawItem(code, standardCost = 10) {
  return operations.createMaster('items', { code, name: `原料${code}`, itemType: 'RAW', unit: '件', standardCost });
}

async function receiveStock(itemId, warehouseId, quantity, unitPrice) {
  const orderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, lines: [{ itemId, quantity, unitPrice }] });
  await operations.receivePurchaseOrder(orderId);
}

async function location(warehouseId, code, locationType = 'STORAGE') {
  return warehouse.createLocation({ warehouseId, code, name: `库位${code}`, locationType });
}

test('locations, putaway tasks, FEFO/FIFO batch picking, waves and internal transfers', async () => {
  const warehouseId = 1;
  const itemId = await createRawItem('RM-WH-A', 10);
  await receiveStock(itemId, warehouseId, 20, 10);

  const binA = await location(warehouseId, 'A-01');
  const binB = await location(warehouseId, 'B-01');
  await rejectsWith(warehouse.createLocation({ warehouseId, code: 'A-01', name: '重复库位' }), 409, 'LOCATION_EXISTS');
  await rejectsWith(warehouse.createLocation({ warehouseId, code: 'X-01', name: '非法类型', locationType: 'COLD' }), 400, 'INVALID_LOCATION_TYPE');
  const locations = await warehouse.listLocations({ warehouseId });
  assert.ok(locations.some((entry) => entry.code === 'A-01'));

  // Putaway creates batch stock; exceeding the received balance is rejected.
  const putawayA = await warehouse.createPutawayTask({ warehouseId, itemId, quantity: 6, locationId: binA.id, batchNo: 'B-LATE', expiryDate: '2027-06-01' });
  await warehouse.completeWarehouseTask(putawayA.id);
  const putawayB = await warehouse.createPutawayTask({ warehouseId, itemId, quantity: 6, locationId: binB.id, batchNo: 'B-EXP', expiryDate: '2026-08-01' });
  await warehouse.completeWarehouseTask(putawayB.id);
  // Make FIFO order (received date) differ from FEFO order (expiry date).
  await db.query("UPDATE inventory_batches SET received_date='2026-01-01' WHERE item_id=? AND batch_no='B-LATE'", [itemId]);
  await db.query("UPDATE inventory_batches SET received_date='2026-03-01' WHERE item_id=? AND batch_no='B-EXP'", [itemId]);
  const overPutaway = await warehouse.createPutawayTask({ warehouseId, itemId, quantity: 9, locationId: binA.id, batchNo: 'B-OVER' });
  await rejectsWith(warehouse.completeWarehouseTask(overPutaway.id), 409, 'PUTAWAY_EXCEEDS_STOCK');
  await rejectsWith(warehouse.completeWarehouseTask(putawayA.id), 409, 'TASK_NOT_OPEN');

  const batches = await warehouse.listInventoryBatches({ itemId, warehouseId });
  assert.equal(batches.length, 2);
  assert.equal(Number(batches.find((batch) => batch.batch_no === 'B-LATE').quantity), 6);

  // FEFO picks the earliest expiry first, FIFO picks the earliest received date first.
  const fefo = await warehouse.createPickTask({ warehouseId, itemId, quantity: 8, strategy: 'FEFO' });
  assert.equal(fefo.strategy, 'FEFO');
  assert.equal(fefo.tasks.length, 2);
  assert.equal(fefo.tasks[0].batchNo, 'B-EXP');
  assert.equal(fefo.tasks[0].quantity, 6);
  assert.equal(fefo.tasks[1].batchNo, 'B-LATE');
  assert.equal(fefo.tasks[1].quantity, 2);
  const fifo = await warehouse.createPickTask({ warehouseId, itemId, quantity: 2, strategy: 'FIFO' });
  assert.equal(fifo.tasks.length, 1);
  assert.equal(fifo.tasks[0].batchNo, 'B-LATE');
  await rejectsWith(warehouse.createPickTask({ warehouseId, itemId, quantity: 1, strategy: 'LIFO' }), 400, 'INVALID_PICK_STRATEGY');
  await rejectsWith(warehouse.createPickTask({ warehouseId, itemId, quantity: 100 }), 409, 'BATCH_STOCK_INSUFFICIENT');

  // Complete a wave: both pick tasks of the wave are consumed and stock decreases.
  const wave = await warehouse.createWave({ taskIds: fefo.tasks.map((task) => task.id), remark: 'FEFO 波次' });
  await rejectsWith(warehouse.createWave({ taskIds: [fefo.tasks[0].id] }), 409, 'TASK_ALREADY_WAVED');
  await rejectsWith(warehouse.createWave({ taskIds: [putawayA.id] }), 400, 'INVALID_WAVE_TASK_TYPE');
  assert.equal((await warehouse.releaseWave(wave.id)).status, 'RELEASED');
  await rejectsWith(warehouse.releaseWave(wave.id), 409, 'WAVE_NOT_OPEN');
  await warehouse.completeWarehouseTask(fefo.tasks[0].id);
  const waveAfterFirst = (await warehouse.listWaves()).find((entry) => entry.id === wave.id);
  assert.equal(waveAfterFirst.completed_task_count, 1);
  await warehouse.completeWarehouseTask(fefo.tasks[1].id);
  const waveAfterBoth = (await warehouse.listWaves()).find((entry) => entry.id === wave.id);
  assert.equal(waveAfterBoth.status, 'COMPLETED');
  const balance = await db.query('SELECT quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=?', [itemId, warehouseId]);
  assert.equal(Number(balance.rows[0].quantity), 12);
  const batchesAfter = await warehouse.listInventoryBatches({ itemId, warehouseId });
  assert.equal(Number(batchesAfter.find((batch) => batch.batch_no === 'B-EXP').quantity), 0);
  assert.equal(Number(batchesAfter.find((batch) => batch.batch_no === 'B-LATE').quantity), 4);

  // Internal transfer moves quantity between locations without touching total stock.
  await rejectsWith(warehouse.createInternalTransferTask({ warehouseId, itemId, quantity: 1, fromLocationId: binA.id, toLocationId: binA.id, batchNo: 'B-LATE' }), 400, 'INVALID_TRANSFER_LOCATION');
  await rejectsWith(warehouse.createInternalTransferTask({ warehouseId, itemId, quantity: 1, toLocationId: binB.id }), 400, 'BATCH_REQUIRED');
  const transfer = await warehouse.createInternalTransferTask({ warehouseId, itemId, quantity: 3, fromLocationId: binB.id, toLocationId: binA.id, batchNo: 'B-LATE' });
  // binB currently has no B-LATE stock, move from binA instead after validation of insufficient batch.
  const task = await warehouse.getWarehouseTask(transfer.id);
  assert.equal(task.task_type, 'TRANSFER');
  await rejectWithInsufficientBatch(warehouse.completeWarehouseTask(transfer.id));
  const reverse = await warehouse.createInternalTransferTask({ warehouseId, itemId, quantity: 3, fromLocationId: binA.id, toLocationId: binB.id, batchNo: 'B-LATE' });
  await warehouse.completeWarehouseTask(reverse.id);
  const moved = await warehouse.listInventoryBatches({ itemId, warehouseId });
  assert.equal(Number(moved.find((batch) => batch.batch_no === 'B-LATE' && Number(batch.location_id) === Number(binA.id)).quantity), 1);
  assert.equal(Number(moved.find((batch) => batch.batch_no === 'B-LATE' && Number(batch.location_id) === Number(binB.id)).quantity), 3);
  const totalAfterTransfer = await db.query('SELECT quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=?', [itemId, warehouseId]);
  assert.equal(Number(totalAfterTransfer.rows[0].quantity), 12);
});

async function rejectWithInsufficientBatch(promise) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, 'BATCH_STOCK_INSUFFICIENT');
    assert.equal(error.status, 409);
    return true;
  });
}

test('two-step stock transfer between warehouses moves stock and posts valuation vouchers', async () => {
  const sourceId = await operations.createMaster('warehouses', { code: nextCode('WH-S'), name: '调出仓' });
  const targetId = await operations.createMaster('warehouses', { code: nextCode('WH-T'), name: '调入仓' });
  const itemId = await createRawItem(nextCode('RM-TR'), 7);
  await receiveStock(itemId, sourceId, 10, 7);
  const sourceBin = await location(sourceId, 'SRC-01');
  const targetBin = await location(targetId, 'TGT-01');
  const putaway = await warehouse.createPutawayTask({ warehouseId: sourceId, itemId, quantity: 10, locationId: sourceBin.id, batchNo: 'TR-B1', expiryDate: '2027-01-01' });
  await warehouse.completeWarehouseTask(putaway.id);

  await rejectsWith(warehouse.createStockTransfer({ itemId, quantity: 1, fromWarehouseId: sourceId, toWarehouseId: sourceId }), 400, 'INVALID_TRANSFER_WAREHOUSE');
  const transfer = await warehouse.createStockTransfer({ itemId, quantity: 4, fromWarehouseId: sourceId, toWarehouseId: targetId, fromLocationId: sourceBin.id, toLocationId: targetBin.id, batchNo: 'TR-B1', expectedDate: '2027-01-15' });
  assert.equal(transfer.status, 'CREATED');
  await rejectsWith(warehouse.receiveStockTransfer(transfer.id), 409, 'TRANSFER_NOT_RECEIVABLE');
  const shipped = await warehouse.shipStockTransfer(transfer.id);
  assert.equal(shipped.status, 'IN_TRANSIT');
  assert.equal(shipped.unitCostCents, 700);
  await rejectsWith(warehouse.shipStockTransfer(transfer.id), 409, 'TRANSFER_NOT_SHIPPABLE');
  const sourceBalance = await db.query('SELECT quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=?', [itemId, sourceId]);
  assert.equal(Number(sourceBalance.rows[0].quantity), 6);
  const sourceBatches = await warehouse.listInventoryBatches({ itemId, warehouseId: sourceId });
  assert.equal(Number(sourceBatches[0].quantity), 6);
  const received = await warehouse.receiveStockTransfer(transfer.id);
  assert.equal(received.status, 'RECEIVED');
  await rejectsWith(warehouse.receiveStockTransfer(transfer.id), 409, 'TRANSFER_NOT_RECEIVABLE');
  const targetBalance = await db.query('SELECT quantity, average_cost_cents FROM inventory_balances WHERE item_id=? AND warehouse_id=?', [itemId, targetId]);
  assert.equal(Number(targetBalance.rows[0].quantity), 4);
  assert.equal(Number(targetBalance.rows[0].average_cost_cents), 700);
  const events = await db.query("SELECT event_type, COUNT(*) AS count FROM accounting_events WHERE source_type='STOCK_TRANSFER' AND source_id=? GROUP BY event_type ORDER BY event_type", [transfer.id]);
  assert.deepEqual(events.rows.map((row) => [row.event_type, Number(row.count)]), [['STOCK_TRANSFER_IN', 1], ['STOCK_TRANSFER_OUT', 1]]);
  const batches = await warehouse.listInventoryBatches({ itemId, warehouseId: targetId });
  assert.equal(batches.length, 1);
  assert.equal(Number(batches[0].quantity), 4);
  assert.equal(Number(batches[0].location_id), Number(targetBin.id));
  const listed = await warehouse.listStockTransfers({ status: 'RECEIVED' });
  assert.ok(listed.some((entry) => entry.id === transfer.id));
});

test('cycle count records variance, posts adjustment voucher and blocks re-posting', async () => {
  const itemId = await createRawItem(nextCode('RM-CC'), 10);
  await receiveStock(itemId, 1, 10, 10);
  const count = await warehouse.createCycleCount({ warehouseId: 1, itemId });
  assert.equal(count.systemQuantity, 10);
  await rejectsWith(warehouse.postCycleCount(count.id), 409, 'CYCLE_COUNT_NOT_READY');
  const recorded = await warehouse.recordCycleCount(count.id, { countedQuantity: 7 });
  assert.equal(recorded.varianceQuantity, -3);
  assert.equal(recorded.status, 'COUNTED');
  const posted = await warehouse.postCycleCount(count.id);
  assert.equal(posted.status, 'POSTED');
  assert.ok(posted.voucherId > 0);
  const balance = await db.query('SELECT quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [itemId]);
  assert.equal(Number(balance.rows[0].quantity), 7);
  const voucher = await db.query(`SELECT SUM(vl.debit_cents) AS debit, SUM(vl.credit_cents) AS credit
    FROM vouchers v JOIN accounting_events e ON e.id=v.event_id JOIN voucher_lines vl ON vl.voucher_id=v.id
    WHERE e.event_type='ADJUSTMENT_OUT' AND e.source_type='CYCLE_COUNT' AND e.source_id=?`, [count.id]);
  assert.equal(Number(voucher.rows[0].debit), 3000);
  assert.equal(Number(voucher.rows[0].credit), 3000);
  await rejectsWith(warehouse.recordCycleCount(count.id, { countedQuantity: 5 }), 409, 'CYCLE_COUNT_POSTED');
  await rejectsWith(warehouse.postCycleCount(count.id), 409, 'CYCLE_COUNT_NOT_READY');

  const zeroCount = await warehouse.createCycleCount({ warehouseId: 1, itemId });
  assert.equal(zeroCount.systemQuantity, 7);
  await warehouse.recordCycleCount(zeroCount.id, { countedQuantity: 7 });
  const zeroPosted = await warehouse.postCycleCount(zeroCount.id);
  assert.equal(zeroPosted.voucherId, null);
  const countList = await warehouse.listCycleCounts({ status: 'POSTED' });
  assert.ok(countList.some((entry) => entry.id === count.id));
});

test('serial registration enforces uniqueness and tracks lifecycle status', async () => {
  const itemId = await operations.createMaster('items', { code: nextCode('FG-SN'), name: '序列号成品', itemType: 'FINISHED', unit: '台', standardCost: 100, serialTracked: true });
  const item = await db.query('SELECT serial_tracked FROM items WHERE id=?', [itemId]);
  assert.equal(Number(item.rows[0].serial_tracked), 1);
  const serial = await warehouse.registerSerial({ itemId, warehouseId: 1, serialNo: 'SN-0001' });
  assert.equal(serial.status, 'IN_STOCK');
  await rejectsWith(warehouse.registerSerial({ itemId, warehouseId: 1, serialNo: 'SN-0001' }), 409, 'SERIAL_EXISTS');
  const shipped = await warehouse.updateSerialStatus(serial.id, 'SHIPPED');
  assert.equal(shipped.status, 'SHIPPED');
  await rejectsWith(warehouse.updateSerialStatus(serial.id, 'LOST'), 400, 'INVALID_SERIAL_STATUS');
  const listed = await warehouse.listSerials({ itemId, warehouseId: 1, status: 'SHIPPED' });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].serial_no, 'SN-0001');
});
