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
let productionAdvanced;
let packing;
let finance;
let warehouse;
let mrp;
let quality;
let utcDate;
let costCenterId;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-v080-workflow-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  productionAdvanced = await import('../src/production-advanced.js');
  packing = await import('../src/packing.js');
  finance = await import('../src/finance.js');
  warehouse = await import('../src/warehouse.js');
  mrp = await import('../src/mrp.js');
  quality = await import('../src/quality.js');
  ({ utcDate } = await import('../src/accounting.js'));
  await initializeDatabase();
  costCenterId = Number((await db.query("SELECT id FROM cost_centers WHERE cost_center_code='CC-MFG'")).rows[0].id);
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
const addDays = (date, days) => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const timestamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

async function createWorkCenter() {
  const name = nextCode('WC');
  return Number(await finance.createWorkCenter({ code: name, name: '测试工作中心', costCenterId, laborRate: 24, overheadRate: 12 }));
}

async function addRouting(outputItemId, workCenterId, sequenceNo, operationCode, options = {}) {
  const now = timestamp();
  const minutes = options.minutes ?? 30;
  const setup = options.setupMinutes ?? 0;
  const parallel = options.parallelMachines ?? 1;
  await db.query(
    `INSERT INTO product_routings (output_item_id, operation_code, operation_name, work_center_id, sequence_no, standard_minutes_per_unit, inspection_required, setup_minutes, parallel_machines, active_flag, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, 1, ?, ?)`,
    [outputItemId, operationCode, `工序${operationCode}`, workCenterId, sequenceNo, minutes, setup, parallel, now, now],
  );
}

async function createItem(code, { itemType = 'FINISHED', standardCost = 10, procurementType = 'PURCHASE', leadTimeDays = 0, inspectionRequired = false } = {}) {
  return operations.createMaster('items', { code, name: `物料${code}`, itemType, unit: '件', standardCost, procurementType, leadTimeDays, inspectionRequired });
}

async function stockItem(itemId, quantity, unitPrice) {
  const orderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId: 1, lines: [{ itemId, quantity, unitPrice }] });
  await operations.receivePurchaseOrder(orderId);
  return orderId;
}

test('v0.8.0 warehouse: wave pick-sequence ordering, putaway fallback location and shipment tracking', async () => {
  const itemId = await createItem(nextCode('FG-WAV'), { standardCost: 5 });
  await stockItem(itemId, 10, 5);
  // Default putaway strategy: no explicit locationId picks the first active STORAGE location by code.
  const locZ = await warehouse.createLocation({ warehouseId: 1, code: 'Z-WAVE-02', name: '远端库位', locationType: 'STORAGE' });
  const locA = await warehouse.createLocation({ warehouseId: 1, code: 'A-WAVE-01', name: '近端库位', locationType: 'STORAGE' });
  const putaway = (await warehouse.listWarehouseTasks({ taskType: 'PUTAWAY', status: 'OPEN' })).find((task) => Number(task.item_id) === Number(itemId));
  assert.ok(putaway);
  const putawayDone = await warehouse.completeWarehouseTask(putaway.id, {});
  assert.equal(putawayDone.status, 'COMPLETED');
  const storedTask = await warehouse.getWarehouseTask(putaway.id);
  assert.equal(Number(storedTask.to_location_id), Number(locA.id), '未指定库位时上架到编码最前的 STORAGE 库位');

  // Put batch stock at two locations so pick tasks get different pick-path keys.
  const moreItem = await createItem(nextCode('FG-WAV2'), { standardCost: 5 });
  await stockItem(moreItem, 12, 5);
  const putaway2 = (await warehouse.listWarehouseTasks({ taskType: 'PUTAWAY', status: 'OPEN' })).find((task) => Number(task.item_id) === Number(moreItem));
  const putawayZ = await warehouse.createPutawayTask({ warehouseId: 1, itemId: moreItem, quantity: 5, locationId: locZ.id, batchNo: 'B-Z' });
  const putawayA = await warehouse.createPutawayTask({ warehouseId: 1, itemId: moreItem, quantity: 5, locationId: locA.id, batchNo: 'B-A' });
  await warehouse.completeWarehouseTask(putawayZ.id, {});
  await warehouse.completeWarehouseTask(putawayA.id, {});
  const pickZ = (await warehouse.createPickTask({ warehouseId: 1, itemId: moreItem, quantity: 2, batchNo: 'B-Z' })).tasks[0];
  const pickA = (await warehouse.createPickTask({ warehouseId: 1, itemId: moreItem, quantity: 2, batchNo: 'B-A' })).tasks[0];
  // Wave created with the far location task first is re-ordered by pick path (location code).
  const wave = await warehouse.createWave({ taskIds: [pickZ.id, pickA.id], remark: 'v0.8 排序波次' });
  assert.deepEqual(wave.pickSequence, [Number(pickA.id), Number(pickZ.id)]);
  const storedPick = (await db.query('SELECT id, pick_sequence FROM warehouse_tasks WHERE id IN (?, ?) ORDER BY pick_sequence', [pickA.id, pickZ.id])).rows;
  assert.equal(Number(storedPick[0].id), Number(pickA.id));
  assert.equal(Number(storedPick[0].pick_sequence), 1);
  assert.equal(Number(storedPick[1].pick_sequence), 2);
  const released = await warehouse.releaseWave(wave.id);
  assert.equal(released.status, 'RELEASED');
  assert.deepEqual(released.pickSequence, [Number(pickA.id), Number(pickZ.id)]);
  assert.deepEqual(released.tasks.map((task) => Number(task.id)), [Number(pickA.id), Number(pickZ.id)]);
  const listedWave = (await warehouse.listWaves()).find((entry) => Number(entry.id) === Number(wave.id));
  assert.deepEqual(listedWave.tasks.map((task) => Number(task.pick_sequence)), [1, 2]);
  await rejectsWith(warehouse.releaseWave(wave.id), 409, 'WAVE_NOT_OPEN');

  // Shipment tracking: shipping a package creates a shipment record that can be marked delivered once.
  const shipItem = await createItem(nextCode('FG-SHP'), { standardCost: 4 });
  await stockItem(shipItem, 10, 4);
  const customerId = await operations.createMaster('customers', { code: nextCode('CUS-SHP'), name: '发运客户', creditLimit: 0, paymentDays: 30 });
  const orderId = await operations.createSalesOrder({ customerId, warehouseId: 1, lines: [{ itemId: shipItem, quantity: 6, unitPrice: 20 }] });
  const lineId = Number((await db.query('SELECT id FROM sales_order_lines WHERE order_id=? ORDER BY id', [orderId])).rows[0].id);
  const pack = await packing.packSalesOrder(orderId, [{ lineId, quantity: 6 }]);
  const shipped = await packing.shipPackage(pack.packageId, { carrier: 'SF Express', trackingNo: 'SF-000123' });
  assert.match(shipped.shipmentNo, /^SHP-/);
  assert.equal(shipped.carrier, 'SF Express');
  assert.equal(shipped.trackingNo, 'SF-000123');
  assert.equal(shipped.shipmentStatus, 'SHIPPED');
  assert.equal(shipped.status, 'SHIPPED');
  const shipments = await packing.listShipments({ packageId: pack.packageId });
  assert.equal(shipments.length, 1);
  assert.equal(shipments[0].status, 'SHIPPED');
  assert.equal(shipments[0].tracking_no, 'SF-000123');
  const delivered = await packing.markShipmentDelivered(shipped.shipmentId);
  assert.equal(delivered.status, 'DELIVERED');
  const deliveredRow = (await db.query('SELECT status, delivered_at FROM shipments WHERE id=?', [shipped.shipmentId])).rows[0];
  assert.equal(deliveredRow.status, 'DELIVERED');
  assert.ok(deliveredRow.delivered_at);
  await rejectsWith(packing.markShipmentDelivered(shipped.shipmentId), 409, 'SHIPMENT_NOT_IN_TRANSIT');
  await rejectsWith(packing.markShipmentDelivered(999999), 404, 'SHIPMENT_NOT_FOUND');
  const byStatus = await packing.listShipments({ status: 'DELIVERED' });
  assert.ok(byStatus.some((row) => Number(row.id) === Number(shipped.shipmentId)));
});

test('v0.8.0 scheduling: setup time, parallel machines and locked operations are respected', async () => {
  const workCenterId = await createWorkCenter();
  const rawId = await createItem(nextCode('RM-SCH8'), { itemType: 'RAW', standardCost: 5 });
  const finishedId = await createItem(nextCode('FG-SCH8'), { standardCost: 50, procurementType: 'MAKE' });
  await operations.createMaster('boms', { code: nextCode('BOM-SCH8'), outputItemId: finishedId, lines: [{ itemId: rawId, quantityPerUnit: 1 }] });
  await addRouting(finishedId, workCenterId, 10, 'OP10', { minutes: 20, setupMinutes: 60 });
  await addRouting(finishedId, workCenterId, 20, 'OP20', { minutes: 30, parallelMachines: 2 });
  const startDate = utcDate();
  const orderId = await operations.createProductionOrder({ outputItemId: finishedId, warehouseId: 1, quantity: 10, orderDate: startDate, dueDate: addDays(startDate, 5) });
  // 10 units * 20 min + 60 setup = 260 minutes -> fits in one 480-minute day.
  const first = await productionAdvanced.scheduleProductionOperations({ startDate, horizonDays: 10 });
  const order = first.orders.find((entry) => Number(entry.orderId) === Number(orderId));
  assert.ok(order);
  assert.equal(order.operations[0].minutes, 260);
  assert.equal(order.operations[0].setupMinutes, 60);
  assert.equal(order.operations[0].scheduledStartDate, startDate);
  assert.equal(order.operations[0].scheduledEndDate, startDate);
  assert.equal(order.operations[0].locked, false);
  const op20 = order.operations[1];
  assert.equal(op20.minutes, 300);
  assert.equal(op20.parallelMachines, 2);
  // With 2 parallel machines the work center has 960 minutes on day 0; after OP10's 260 minutes
  // OP20's 300 minutes still fit on the same day.
  assert.equal(op20.scheduledStartDate, startDate);
  assert.equal(op20.scheduledEndDate, startDate);

  // Lock OP10 so rescheduling keeps its frozen dates and does not consume capacity.
  const op10 = (await db.query('SELECT id FROM production_operations WHERE production_order_id=? ORDER BY sequence_no', [orderId])).rows[0];
  const locked = await productionAdvanced.lockProductionOperation(op10.id, true);
  assert.equal(locked.locked, true);
  await db.query('UPDATE production_operations SET scheduled_start_date=?, scheduled_end_date=? WHERE id=?', [addDays(startDate, 2), addDays(startDate, 2), op10.id]);
  const rescheduled = await productionAdvanced.scheduleProductionOperations({ startDate, horizonDays: 10 });
  assert.ok(rescheduled.lockedOperationCount >= 1);
  const lockedOrder = rescheduled.orders.find((entry) => Number(entry.orderId) === Number(orderId));
  const lockedOp = lockedOrder.operations.find((entry) => entry.operationCode === 'OP10');
  assert.equal(lockedOp.locked, true);
  assert.equal(lockedOp.scheduledStartDate, addDays(startDate, 2));
  assert.equal(lockedOp.scheduledEndDate, addDays(startDate, 2));
  const unlocked = await productionAdvanced.lockProductionOperation(op10.id, false);
  assert.equal(unlocked.locked, false);
  await rejectsWith(productionAdvanced.lockProductionOperation(999999, true), 404, 'OPERATION_NOT_FOUND');
});

test('v0.8.0 subcontracting: receipt inspection lot, component return, short close and variance settlement', async () => {
  const rawId = await createItem(nextCode('RM-OS8'), { itemType: 'RAW', standardCost: 10 });
  await stockItem(rawId, 100, 10);
  const finishedId = await createItem(nextCode('FG-OS8'), { standardCost: 60, procurementType: 'PURCHASE', inspectionRequired: true });
  await operations.createMaster('boms', { code: nextCode('BOM-OS8'), outputItemId: finishedId, lines: [{ itemId: rawId, quantityPerUnit: 2 }] });
  const order = await productionAdvanced.createSubcontractOrder({ supplierId: 1, warehouseId: 1, itemId: finishedId, quantity: 5, feeUnitPrice: 20, dueDate: addDays(utcDate(), 5) });
  await quality.createInspectionPlan({ planCode: nextCode('IP-OS8'), planName: '外协检验计划', itemId: finishedId, characteristics: [{ code: 'DIM', name: '尺寸', lowerLimit: 1, upperLimit: 10, sampleSize: 1, acceptNumber: 0 }] });
  await productionAdvanced.issueSubcontractMaterials(order.id);
  const receipt = await productionAdvanced.receiveSubcontractOrder(order.id, { quantity: 2 });
  assert.ok(receipt.inspectionLotId);
  assert.match(receipt.inspectionLotNo, /^IL-/);
  const lot = (await db.query('SELECT * FROM inspection_lots WHERE id=?', [receipt.inspectionLotId])).rows[0];
  assert.equal(lot.source_type, 'SUBCONTRACT_RECEIPT');
  assert.ok(['PENDING', 'RESULTS_PENDING'].includes(lot.status));
  const storedReceipt = (await db.query('SELECT inspection_lot_id FROM subcontract_receipts WHERE id=?', [receipt.receiptId])).rows[0];
  assert.equal(Number(storedReceipt.inspection_lot_id), Number(receipt.inspectionLotId));
  const qualityBalance = (await db.query('SELECT quality_quantity, quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [finishedId])).rows[0];
  assert.equal(Number(qualityBalance.quality_quantity), 2);
  assert.equal(Number(qualityBalance.quantity), 0, '需检验物料收货进入质量库存');
  const component = (await db.query('SELECT * FROM subcontract_order_components WHERE order_id=? ORDER BY id', [order.id])).rows[0];
  assert.equal(Number(component.issued_quantity), 10);

  // Return 2 unused components: stock back to 100, WIP 1408 reduced by 2000.
  await rejectsWith(productionAdvanced.returnSubcontractComponents(order.id, { lines: [{ itemId: rawId, quantity: 11 }] }), 409, 'RETURN_OVER_ISSUED');
  await rejectsWith(productionAdvanced.returnSubcontractComponents(order.id, { lines: [] }), 400, 'INVALID_RETURN_LINES');
  const returned = await productionAdvanced.returnSubcontractComponents(order.id, { lines: [{ itemId: rawId, quantity: 2 }], remark: '余料退回' });
  assert.match(returned.returnNo, /^SRT-/);
  assert.equal(returned.totalCents, 2000);
  assert.equal(returned.lines[0].unitCostCents, 1000);
  const rawBalance = (await db.query('SELECT quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [rawId])).rows[0];
  assert.equal(Number(rawBalance.quantity), 92);
  const returnedComponent = (await db.query('SELECT issued_cost_cents, returned_quantity FROM subcontract_order_components WHERE order_id=?', [order.id])).rows[0];
  assert.equal(Number(returnedComponent.returned_quantity), 2);
  assert.equal(Number(returnedComponent.issued_cost_cents), 8000);

  // Short-close the remaining 3 units, then settle the WIP difference.
  const closed = await productionAdvanced.closeSubcontractOrder(order.id);
  assert.equal(closed.status, 'CLOSED');
  assert.equal(closed.shortClosed, true);
  await rejectsWith(productionAdvanced.returnSubcontractComponents(order.id, { lines: [{ itemId: rawId, quantity: 1 }] }), 409, 'ORDER_NOT_EXECUTABLE');
  const settled = await productionAdvanced.settleSubcontractOrder(order.id);
  assert.equal(settled.settled, true);
  // WIP: issued 10000 minus return 2000 = 8000; capitalized into 2 units = 4000 -> variance 4000.
  assert.equal(settled.totalIssuedCents, 8000);
  assert.equal(settled.capitalizedCents, 4000);
  assert.equal(settled.varianceCents, 4000);
  assert.ok(settled.voucherNo);
  const settlementLines = (await db.query(`SELECT vl.account_code, vl.debit_cents, vl.credit_cents FROM vouchers v JOIN voucher_lines vl ON vl.voucher_id=v.id WHERE v.voucher_no=? ORDER BY vl.line_no`, [settled.voucherNo])).rows;
  assert.deepEqual(settlementLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['5101', 4000, 0],
    ['1408', 0, 4000],
  ]);
  await rejectsWith(productionAdvanced.settleSubcontractOrder(order.id), 409, 'ORDER_ALREADY_SETTLED');
  const listed = await productionAdvanced.listSubcontractOrders();
  const stored = listed.find((entry) => Number(entry.id) === Number(order.id));
  assert.equal(stored.returns.length, 1);
  assert.equal(stored.receipts.length, 1);
  assert.ok(stored.receipts[0].inspection_lot_no);
});
