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
let packing;
let warehouse;
let utcDate;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-v081-workflow-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  packing = await import('../src/packing.js');
  warehouse = await import('../src/warehouse.js');
  ({ utcDate } = await import('../src/accounting.js'));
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

async function createWarehouse() {
  const code = nextCode('W81');
  return operations.createMaster('warehouses', { code, name: `仓库${code}` });
}

async function createItem(code, { itemType = 'FINISHED', standardCost = 10 } = {}) {
  return operations.createMaster('items', { code, name: `物料${code}`, itemType, unit: '件', standardCost, procurementType: 'PURCHASE' });
}

async function stockItem(itemId, warehouseId, quantity, unitPrice = 5) {
  const orderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, lines: [{ itemId, quantity, unitPrice }] });
  await operations.receivePurchaseOrder(orderId);
  return orderId;
}

test('v0.8.1 warehouse: zone/pick-order/capacity locations, putaway strategies and capacity guard', async () => {
  const warehouseId = await createWarehouse();
  await rejectsWith(warehouse.createLocation({ warehouseId, code: 'BAD-ZONE', name: '超长库区', zoneCode: 'Z'.repeat(17) }), 400, 'INVALID_ZONE_CODE');
  await rejectsWith(warehouse.createLocation({ warehouseId, code: 'BAD-PICK', name: '非法顺序', pickOrder: -1 }), 400, 'INVALID_PICK_ORDER');
  await rejectsWith(warehouse.createLocation({ warehouseId, code: 'BAD-CAP', name: '非法容量', capacity: -5 }), 400, 'INVALID_LOCATION_CAPACITY');
  const locA1 = await warehouse.createLocation({ warehouseId, code: 'A-01', name: 'A区一号', zoneCode: 'z1', pickOrder: 10, capacity: 10 });
  assert.equal(locA1.zoneCode, 'Z1');
  assert.equal(locA1.pickOrder, 10);
  assert.equal(locA1.capacity, 10);
  const locA2 = await warehouse.createLocation({ warehouseId, code: 'A-02', name: 'A区二号', zoneCode: 'Z1', pickOrder: 20, capacity: 10 });
  const locB1 = await warehouse.createLocation({ warehouseId, code: 'B-01', name: 'B区一号', zoneCode: 'Z2', pickOrder: 10, capacity: 10 });
  const locB2 = await warehouse.createLocation({ warehouseId, code: 'B-02', name: 'B区二号', zoneCode: 'Z2', pickOrder: 20, capacity: 10 });

  const itemId = await createItem(nextCode('FG-PUT81'));
  const autoPutawayTask = async () => (await warehouse.listWarehouseTasks({ taskType: 'PUTAWAY', status: 'OPEN' })).find((task) => Number(task.item_id) === Number(itemId) && Number(task.warehouse_id) === Number(warehouseId));
  await stockItem(itemId, warehouseId, 4);
  const firstTask = await autoPutawayTask();
  assert.ok(firstTask);
  // EMPTY picks the empty STORAGE location with the lowest code.
  await warehouse.completeWarehouseTask(firstTask.id, { putawayStrategy: 'EMPTY', batchNo: 'B-EMPTY-1' });
  assert.equal(Number((await warehouse.getWarehouseTask(firstTask.id)).to_location_id), Number(locA1.id));

  // FIXED keeps putting the same item into its existing slot while capacity allows (A-01: 4 + 5 = 9/10).
  await stockItem(itemId, warehouseId, 5);
  const secondTask = await autoPutawayTask();
  await warehouse.completeWarehouseTask(secondTask.id, { putawayStrategy: 'FIXED', batchNo: 'B-FIXED-1' });
  assert.equal(Number((await warehouse.getWarehouseTask(secondTask.id)).to_location_id), Number(locA1.id));
  // A-01 now holds 9 of 10; a further FIXED putaway of 5 cannot fit there and falls back to another fitting slot.
  await stockItem(itemId, warehouseId, 5);
  const thirdTask = await autoPutawayTask();
  await warehouse.completeWarehouseTask(thirdTask.id, { putawayStrategy: 'FIXED', batchNo: 'B-FIXED-2' });
  const thirdLocation = Number((await warehouse.getWarehouseTask(thirdTask.id)).to_location_id);
  assert.notEqual(thirdLocation, Number(locA1.id));
  assert.equal(thirdLocation, Number(locA2.id));

  // BALANCED picks the fitting location with the largest remaining capacity (A-02 rem 5 vs B-01/B-02 rem 10).
  await stockItem(itemId, warehouseId, 3);
  const fourthTask = await autoPutawayTask();
  await warehouse.completeWarehouseTask(fourthTask.id, { putawayStrategy: 'BALANCED', batchNo: 'B-BAL-1' });
  const fourthLocation = Number((await warehouse.getWarehouseTask(fourthTask.id)).to_location_id);
  assert.ok([Number(locB1.id), Number(locB2.id)].includes(fourthLocation), '均衡策略应选择剩余容量最大的库位');
  assert.equal(fourthLocation, Number(locB1.id));

  // Capacity guard: explicit location over capacity is rejected (A-01 has 1 free, task asks 2).
  await stockItem(itemId, warehouseId, 2);
  const invalidStrategyTask = await autoPutawayTask();
  const overTask = await warehouse.createPutawayTask({ warehouseId, itemId, quantity: 2, locationId: locA1.id, batchNo: 'B-OVER-1' });
  await rejectsWith(warehouse.completeWarehouseTask(overTask.id, {}), 409, 'LOCATION_CAPACITY_EXCEEDED');
  await rejectsWith(warehouse.completeWarehouseTask(invalidStrategyTask.id, { putawayStrategy: 'RANDOM' }), 400, 'INVALID_PUTAWAY_STRATEGY');
  // No fitting location at all -> 409 from the strategy chooser.
  const tinyWarehouse = await createWarehouse();
  await warehouse.createLocation({ warehouseId: tinyWarehouse, code: 'TINY-1', name: '小库位', capacity: 2 });
  const bigItem = await createItem(nextCode('FG-BIG81'));
  await stockItem(bigItem, tinyWarehouse, 5);
  const bigTask = (await warehouse.listWarehouseTasks({ taskType: 'PUTAWAY', status: 'OPEN' })).find((task) => Number(task.item_id) === Number(bigItem));
  await rejectsWith(warehouse.completeWarehouseTask(bigTask.id, {}), 409, 'LOCATION_CAPACITY_EXCEEDED');

  // Wave strategies: ZONE filters/orders by zone, SERPENTINE reverses alternate zones.
  const waveWarehouse = await createWarehouse();
  const wLocations = {};
  for (const [code, zone, pickOrder] of [['A-01', 'Z1', 10], ['A-02', 'Z1', 20], ['B-01', 'Z2', 10], ['B-02', 'Z2', 20]]) {
    wLocations[code] = await warehouse.createLocation({ warehouseId: waveWarehouse, code, name: `库位${code}`, zoneCode: zone, pickOrder, capacity: 100 });
  }
  const waveItem = await createItem(nextCode('FG-WAV81'));
  await stockItem(waveItem, waveWarehouse, 20, 4);
  for (const [code, batchNo] of [['A-01', 'WB-A01'], ['A-02', 'WB-A02'], ['B-01', 'WB-B01'], ['B-02', 'WB-B02']]) {
    const task = await warehouse.createPutawayTask({ warehouseId: waveWarehouse, itemId: waveItem, quantity: 5, locationId: wLocations[code].id, batchNo });
    await warehouse.completeWarehouseTask(task.id, {});
  }
  const pickTask = async (batchNo) => (await warehouse.createPickTask({ warehouseId: waveWarehouse, itemId: waveItem, quantity: 1, batchNo })).tasks[0];
  const zonePicks = [await pickTask('WB-A01'), await pickTask('WB-A02'), await pickTask('WB-B01'), await pickTask('WB-B02')];
  await rejectsWith(warehouse.createWave({ taskIds: zonePicks.map((task) => task.id), strategy: 'RANDOM' }), 400, 'INVALID_WAVE_STRATEGY');
  await rejectsWith(warehouse.createWave({ taskIds: zonePicks.map((task) => task.id), strategy: 'ZONE', zoneCode: 'Z1' }), 400, 'WAVE_ZONE_MISMATCH');
  const zoneWave = await warehouse.createWave({ taskIds: [zonePicks[2].id, zonePicks[0].id, zonePicks[3].id, zonePicks[1].id], strategy: 'ZONE' });
  assert.equal(zoneWave.strategy, 'ZONE');
  assert.deepEqual(zoneWave.route.map((entry) => entry.locationCode), ['A-01', 'A-02', 'B-01', 'B-02']);
  assert.deepEqual(zoneWave.route.map((entry) => entry.zoneCode), ['Z1', 'Z1', 'Z2', 'Z2']);
  assert.deepEqual(zoneWave.pickSequence, [zonePicks[0].id, zonePicks[1].id, zonePicks[2].id, zonePicks[3].id]);

  const z1Picks = [await pickTask('WB-A01'), await pickTask('WB-A02')];
  const z1Wave = await warehouse.createWave({ taskIds: z1Picks.map((task) => task.id), strategy: 'ZONE', zoneCode: 'Z1' });
  assert.deepEqual(z1Wave.pickSequence, [z1Picks[0].id, z1Picks[1].id], '按库区过滤只包含 Z1 任务');

  // SERPENTINE: Z1 ascending pick_order, Z2 descending pick_order.
  const serpentineWarehouse = await createWarehouse();
  const sLocations = {};
  for (const [code, zone, pickOrder] of [['A-01', 'Z1', 10], ['A-02', 'Z1', 20], ['B-01', 'Z2', 10], ['B-02', 'Z2', 20]]) {
    sLocations[code] = await warehouse.createLocation({ warehouseId: serpentineWarehouse, code, name: `库位${code}`, zoneCode: zone, pickOrder, capacity: 100 });
  }
  const sItem = await createItem(nextCode('FG-SERP81'));
  await stockItem(sItem, serpentineWarehouse, 20, 4);
  for (const [code, batchNo] of [['A-01', 'SB-A01'], ['A-02', 'SB-A02'], ['B-01', 'SB-B01'], ['B-02', 'SB-B02']]) {
    const task = await warehouse.createPutawayTask({ warehouseId: serpentineWarehouse, itemId: sItem, quantity: 5, locationId: sLocations[code].id, batchNo });
    await warehouse.completeWarehouseTask(task.id, {});
  }
  const sPicks = [];
  for (const batchNo of ['SB-A01', 'SB-A02', 'SB-B01', 'SB-B02']) sPicks.push((await warehouse.createPickTask({ warehouseId: serpentineWarehouse, itemId: sItem, quantity: 1, batchNo })).tasks[0]);
  const serpentine = await warehouse.createWave({ taskIds: [sPicks[3].id, sPicks[2].id, sPicks[0].id, sPicks[1].id], strategy: 'SERPENTINE' });
  assert.equal(serpentine.strategy, 'SERPENTINE');
  assert.deepEqual(serpentine.route.map((entry) => entry.locationCode), ['A-01', 'A-02', 'B-02', 'B-01']);
  assert.deepEqual(serpentine.pickSequence, [sPicks[0].id, sPicks[1].id, sPicks[3].id, sPicks[2].id]);
});

test('v0.8.1 warehouse: multi-package consolidation, logistics tracking, load plans and freight settlement', async () => {
  const warehouseId = 1;
  const itemId = await createItem(nextCode('FG-SHP81'));
  await stockItem(itemId, warehouseId, 20, 4);
  const customerId = await operations.createMaster('customers', { code: nextCode('CUS-SHP81'), name: '合单客户', creditLimit: 0, paymentDays: 30 });
  const orderId = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 10, unitPrice: 20 }] });
  const lineId = Number((await db.query('SELECT id FROM sales_order_lines WHERE order_id=? ORDER BY id', [orderId])).rows[0].id);
  const pack1 = await packing.packSalesOrder(orderId, [{ lineId, quantity: 5 }]);
  const pack2 = await packing.packSalesOrder(orderId, [{ lineId, quantity: 5 }]);
  await rejectsWith(packing.consolidatePackages({ packageIds: [pack1.packageId] }), 400, 'CONSOLIDATION_REQUIRES_MULTIPLE_PACKAGES');

  // A package from another order cannot be consolidated with this order.
  const otherOrderId = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 2, unitPrice: 20 }] });
  const otherLineId = Number((await db.query('SELECT id FROM sales_order_lines WHERE order_id=? ORDER BY id', [otherOrderId])).rows[0].id);
  const otherPack = await packing.packSalesOrder(otherOrderId, [{ lineId: otherLineId, quantity: 2 }]);
  await rejectsWith(packing.consolidatePackages({ packageIds: [pack1.packageId, otherPack.packageId] }), 400, 'CONSOLIDATION_ORDER_MISMATCH');

  const consolidated = await packing.consolidatePackages({ packageIds: [pack1.packageId, pack2.packageId], carrier: 'DHL', trackingNo: 'DHL-0001', location: '上海仓' });
  assert.match(consolidated.shipmentNo, /^SHP-/);
  assert.equal(consolidated.packageCount, 2);
  assert.equal(consolidated.deliveryNos.length, 2);
  assert.equal(consolidated.status, 'SHIPPED');
  assert.equal(consolidated.orderStatus, 'COMPLETED');
  const packageRows = (await db.query('SELECT id, status FROM packages WHERE id IN (?, ?) ORDER BY id', [pack1.packageId, pack2.packageId])).rows;
  assert.ok(packageRows.every((row) => row.status === 'SHIPPED'));
  const linkRows = (await db.query('SELECT package_id FROM shipment_packages WHERE shipment_id=? ORDER BY package_id', [consolidated.shipmentId])).rows;
  assert.deepEqual(linkRows.map((row) => Number(row.package_id)).sort((a, b) => a - b), [pack1.packageId, pack2.packageId].sort((a, b) => a - b));
  const shipments = await packing.listShipments({ packageId: pack2.packageId });
  const listed = shipments.find((entry) => Number(entry.id) === Number(consolidated.shipmentId));
  assert.ok(listed);
  assert.equal(listed.packageCount, 2);
  assert.equal(listed.packages.length, 2);
  await rejectsWith(packing.consolidatePackages({ packageIds: [pack1.packageId, pack2.packageId] }), 409, 'PACKAGE_NOT_PACKED');

  // Tracking events: PICKED_UP on shipping, IN_TRANSIT, EXCEPTION, DELIVERED closes the shipment.
  const initialTracking = await packing.listShipmentTracking(consolidated.shipmentId);
  assert.equal(initialTracking.events.length, 1);
  assert.equal(initialTracking.events[0].status, 'PICKED_UP');
  await rejectsWith(packing.addShipmentTrackingEvent(consolidated.shipmentId, { status: 'LOST' }), 400, 'INVALID_TRACKING_STATUS');
  const inTransit = await packing.addShipmentTrackingEvent(consolidated.shipmentId, { status: 'IN_TRANSIT', location: '苏州', description: '干线运输' }, { username: 'warehouse' });
  assert.equal(inTransit.shipmentStatus, 'SHIPPED');
  assert.equal(inTransit.created_by, undefined);
  const exception = await packing.addShipmentTrackingEvent(consolidated.shipmentId, { status: 'EXCEPTION', location: '南京', description: '延误' });
  assert.equal(exception.shipmentStatus, 'EXCEPTION');
  const delivered = await packing.addShipmentTrackingEvent(consolidated.shipmentId, { status: 'DELIVERED', location: '杭州', description: '客户签收' });
  assert.equal(delivered.shipmentStatus, 'DELIVERED');
  const finalTracking = await packing.listShipmentTracking(consolidated.shipmentId);
  assert.deepEqual(finalTracking.events.map((event) => event.status), ['PICKED_UP', 'IN_TRANSIT', 'EXCEPTION', 'DELIVERED']);
  assert.equal(finalTracking.events[1].created_by, 'warehouse');
  await rejectsWith(packing.listShipmentTracking(999999), 404, 'SHIPMENT_NOT_FOUND');

  // Load plan lifecycle: create -> assign -> dispatch -> settle freight.
  const shipOrderId = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 4, unitPrice: 20 }] });
  const shipLineId = Number((await db.query('SELECT id FROM sales_order_lines WHERE order_id=? ORDER BY id', [shipOrderId])).rows[0].id);
  const shipPack = await packing.packSalesOrder(shipOrderId, [{ lineId: shipLineId, quantity: 4 }]);
  const shipped = await packing.shipPackage(shipPack.packageId, { carrier: '顺丰', trackingNo: 'SF-81' });
  const secondOrderId = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 3, unitPrice: 20 }] });
  const secondLineId = Number((await db.query('SELECT id FROM sales_order_lines WHERE order_id=? ORDER BY id', [secondOrderId])).rows[0].id);
  const secondPack = await packing.packSalesOrder(secondOrderId, [{ lineId: secondLineId, quantity: 3 }]);
  const secondShipped = await packing.shipPackage(secondPack.packageId, { carrier: '顺丰', trackingNo: 'SF-82' });

  await rejectsWith(packing.dispatchLoadPlan(999999), 404, 'LOAD_PLAN_NOT_FOUND');
  const departureDate = utcDate();
  const plan = await packing.createLoadPlan({ carrier: '顺丰物流', vehicleNo: '沪A-88123', departureDate });
  assert.match(plan.planNo, /^LP-/);
  assert.equal(plan.status, 'OPEN');
  await rejectsWith(packing.dispatchLoadPlan(plan.id), 409, 'LOAD_PLAN_EMPTY');
  const assigned = await packing.addShipmentsToLoadPlan(plan.id, [shipped.shipmentId]);
  assert.equal(assigned.shipments.length, 1);
  const secondPlan = await packing.createLoadPlan({ carrier: '德邦', shipmentIds: [secondShipped.shipmentId] });
  assert.equal(secondPlan.shipments.length, 1);
  await rejectsWith(packing.addShipmentsToLoadPlan(plan.id, [secondShipped.shipmentId]), 409, 'SHIPMENT_ALREADY_PLANNED');
  const dispatched = await packing.dispatchLoadPlan(plan.id);
  assert.equal(dispatched.status, 'DISPATCHED');
  assert.equal(dispatched.shipmentCount, 1);
  await rejectsWith(packing.dispatchLoadPlan(plan.id), 409, 'LOAD_PLAN_NOT_OPEN');
  await rejectsWith(packing.addShipmentsToLoadPlan(plan.id, [secondShipped.shipmentId]), 409, 'LOAD_PLAN_NOT_OPEN');
  const dispatchedTracking = await packing.listShipmentTracking(shipped.shipmentId);
  assert.ok(dispatchedTracking.events.some((event) => event.status === 'IN_TRANSIT' && String(event.description).includes(plan.planNo)));

  await rejectsWith(packing.settleLoadPlanFreight(secondPlan.id, { freightCost: 50 }), 409, 'LOAD_PLAN_NOT_DISPATCHED');
  const settled = await packing.settleLoadPlanFreight(plan.id, { freightCost: 120.5, date: departureDate, remark: '月结运费' });
  assert.equal(settled.freightCostCents, 12050);
  assert.equal(settled.settledFlag, 1);
  assert.match(settled.voucherNo, /^JV-/);
  const voucherLines = (await db.query(`SELECT vl.account_code, vl.debit_cents, vl.credit_cents FROM vouchers v JOIN voucher_lines vl ON vl.voucher_id=v.id WHERE v.voucher_no=? ORDER BY vl.line_no`, [settled.voucherNo])).rows;
  assert.deepEqual(voucherLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['6601', 12050, 0],
    ['2202', 0, 12050],
  ]);
  const shipmentRow = (await db.query('SELECT load_plan_id, freight_cost_cents, freight_settled_flag FROM shipments WHERE id=?', [shipped.shipmentId])).rows[0];
  assert.equal(Number(shipmentRow.load_plan_id), Number(plan.id));
  assert.equal(Number(shipmentRow.freight_cost_cents), 12050);
  assert.equal(Number(shipmentRow.freight_settled_flag), 1);
  await rejectsWith(packing.settleLoadPlanFreight(plan.id, { freightCost: 10 }), 409, 'LOAD_PLAN_FREIGHT_SETTLED');
  const plans = await packing.listLoadPlans({ status: 'DISPATCHED' });
  const listedPlan = plans.find((entry) => Number(entry.id) === Number(plan.id));
  assert.ok(listedPlan);
  assert.equal(listedPlan.voucher_no, settled.voucherNo);
  assert.equal(listedPlan.shipments.length, 1);
  assert.equal(Number(listedPlan.shipments[0].id), Number(shipped.shipmentId));
});
