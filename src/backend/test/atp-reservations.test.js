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
let sales;
let warehouse;
let addDays;
let today;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-atp-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  sales = await import('../src/sales.js');
  warehouse = await import('../src/warehouse.js');
  const accounting = await import('../src/accounting.js');
  today = accounting.utcDate();
  addDays = (date, days) => {
    const value = new Date(`${date}T00:00:00Z`);
    value.setUTCDate(value.getUTCDate() + days);
    return value.toISOString().slice(0, 10);
  };
  await initializeDatabase();
});

after(async () => {
  await closeDatabase();
  await rm(temporaryDirectory, { recursive: true, force: true });
});

async function lineOf(orderId) {
  return (await db.query('SELECT * FROM sales_order_lines WHERE order_id=? ORDER BY id', [orderId])).rows[0];
}

test('ATP reservations are recorded per sales order line, shown in ATP queries and consumed by delivery', async () => {
  const warehouseId = await operations.createMaster('warehouses', { code: 'W-ATP', name: 'ATP 仓' });
  const itemId = await operations.createMaster('items', { code: 'FG-ATP', name: 'ATP 成品', itemType: 'FINISHED', unit: '件', standardCost: 20, procurementType: 'PURCHASE', leadTimeDays: 0 });
  const customerId = await operations.createMaster('customers', { code: 'CUS-ATP', name: 'ATP 客户', creditLimit: 0, paymentDays: 30 });
  const purchaseId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, lines: [{ itemId, quantity: 10, unitPrice: 20 }] });
  await operations.receivePurchaseOrder(purchaseId);
  const bin = await warehouse.createLocation({ warehouseId, code: 'ST-01', name: '存储位' });
  const early = await warehouse.createPutawayTask({ warehouseId, itemId, quantity: 4, locationId: bin.id, batchNo: 'ATP-EARLY', expiryDate: addDays(today, 30) });
  await warehouse.completeWarehouseTask(early.id);
  const late = await warehouse.createPutawayTask({ warehouseId, itemId, quantity: 6, locationId: bin.id, batchNo: 'ATP-LATE', expiryDate: addDays(today, 60) });
  await warehouse.completeWarehouseTask(late.id);

  const firstOrder = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 4, unitPrice: 30 }] });
  const firstLine = await lineOf(firstOrder);
  assert.equal(firstLine.atp_status, 'FULL');
  assert.equal(Number(firstLine.atp_confirmed_quantity), 4);
  let reservations = await sales.listAtpReservations({ salesOrderId: firstOrder });
  assert.equal(reservations.length, 1);
  assert.equal(Number(reservations[0].quantity), 4);
  assert.equal(reservations[0].status, 'ACTIVE');
  assert.equal(String(reservations[0].demand_date).slice(0, 10), today);

  const secondOrder = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 5, unitPrice: 30 }] });
  const atpAfterTwo = await sales.getAtp({ itemId, warehouseId, date: today, horizonDays: 3 });
  assert.equal(atpAfterTwo.onHand, 10);
  assert.equal(atpAfterTwo.demandBefore, 9);
  assert.equal(atpAfterTwo.reserved, 9);
  assert.equal(atpAfterTwo.atp, 1);
  assert.equal(atpAfterTwo.byDate[0].reserved, 9);

  const thirdOrder = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 4, unitPrice: 30 }] });
  const thirdLine = await lineOf(thirdOrder);
  assert.equal(thirdLine.atp_status, 'PARTIAL');
  assert.equal(Number(thirdLine.atp_confirmed_quantity), 1);
  const thirdReservation = (await sales.listAtpReservations({ salesOrderId: thirdOrder }))[0];
  assert.equal(Number(thirdReservation.quantity), 1);
  const atpAfterThree = await sales.getAtp({ itemId, warehouseId, date: today, horizonDays: 2 });
  assert.equal(atpAfterThree.demandBefore, 13);
  assert.equal(atpAfterThree.reserved, 10);
  assert.equal(atpAfterThree.atp, -3);
  const activeReservations = await sales.listAtpReservations({ itemId, warehouseId, status: 'ACTIVE' });
  assert.equal(activeReservations.length, 3);

  // Delivery consumes the earliest-expiry batch and releases the order's ATP reservation.
  await operations.deliverSalesOrder(firstOrder);
  const batchAfterFirst = await warehouse.listInventoryBatches({ itemId, warehouseId });
  assert.equal(Number(batchAfterFirst.find((batch) => batch.batch_no === 'ATP-EARLY').quantity), 0);
  assert.equal(Number(batchAfterFirst.find((batch) => batch.batch_no === 'ATP-LATE').quantity), 6);
  reservations = await sales.listAtpReservations({ salesOrderId: firstOrder });
  assert.equal(reservations[0].status, 'CONSUMED');
  assert.equal(Number(reservations[0].quantity), 0);
  const orderAfterFirst = (await db.query('SELECT status FROM sales_orders WHERE id=?', [firstOrder])).rows[0];
  assert.equal(orderAfterFirst.status, 'COMPLETED');
  const atpAfterDelivery = await sales.getAtp({ itemId, warehouseId, date: today, horizonDays: 2 });
  assert.equal(atpAfterDelivery.onHand, 6);
  assert.equal(atpAfterDelivery.demandBefore, 9);
  assert.equal(atpAfterDelivery.reserved, 6);
  assert.equal(atpAfterDelivery.atp, -3);

  await operations.deliverSalesOrder(secondOrder);
  const orderAfterSecond = (await db.query('SELECT status FROM sales_orders WHERE id=?', [secondOrder])).rows[0];
  assert.equal(orderAfterSecond.status, 'COMPLETED');
  const secondReservation = (await sales.listAtpReservations({ salesOrderId: secondOrder }))[0];
  assert.equal(secondReservation.status, 'CONSUMED');

  // The partially confirmed line can only deliver what was reserved; the reservation is fully consumed afterwards.
  await assert.rejects(operations.deliverSalesOrder(thirdOrder), /可用库存不足/);
  const thirdLineRow = await lineOf(thirdOrder);
  await operations.deliverSalesOrder(thirdOrder, [{ lineId: Number(thirdLineRow.id), quantity: 1 }]);
  const afterPartial = await sales.listAtpReservations({ salesOrderId: thirdOrder });
  assert.equal(afterPartial.length, 1);
  assert.equal(afterPartial[0].status, 'CONSUMED');
  assert.equal(Number(afterPartial[0].quantity), 0);
  const thirdOrderRow = (await db.query('SELECT status FROM sales_orders WHERE id=?', [thirdOrder])).rows[0];
  assert.equal(thirdOrderRow.status, 'PARTIAL');
  const finalAtp = await sales.getAtp({ itemId, warehouseId, date: today, horizonDays: 1 });
  assert.equal(finalAtp.onHand, 0);
  assert.equal(finalAtp.reserved, 0);
  assert.equal(finalAtp.demandBefore, 3);
  assert.equal(finalAtp.atp, -3);
});
