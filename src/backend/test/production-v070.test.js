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
let utcDate;
let costCenterId;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-production-v070-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  productionAdvanced = await import('../src/production-advanced.js');
  packing = await import('../src/packing.js');
  finance = await import('../src/finance.js');
  warehouse = await import('../src/warehouse.js');
  mrp = await import('../src/mrp.js');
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
  const id = await finance.createWorkCenter({ code: name, name: '测试工作中心', costCenterId, laborRate: 24, overheadRate: 12 });
  return Number(id);
}

async function addRouting(outputItemId, workCenterId, sequenceNo, operationCode, minutes) {
  const now = timestamp();
  await db.query(
    `INSERT INTO product_routings (output_item_id, operation_code, operation_name, work_center_id, sequence_no, standard_minutes_per_unit, inspection_required, active_flag, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, 1, ?, ?)`,
    [outputItemId, operationCode, `工序${operationCode}`, workCenterId, sequenceNo, minutes, now, now],
  );
}

async function createItem(code, { itemType = 'FINISHED', standardCost = 10, procurementType = 'PURCHASE', leadTimeDays = 0 } = {}) {
  return operations.createMaster('items', { code, name: `物料${code}`, itemType, unit: '件', standardCost, procurementType, leadTimeDays });
}

async function stockItem(itemId, quantity, unitPrice) {
  const orderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId: 1, lines: [{ itemId, quantity, unitPrice }] });
  await operations.receivePurchaseOrder(orderId);
  return orderId;
}

test('finite-capacity scheduling writes operation dates back and skips non-working calendar days', async () => {
  const workCenterId = await createWorkCenter();
  const rawId = await createItem(nextCode('RM-SCH'), { itemType: 'RAW', standardCost: 5 });
  const finishedId = await createItem(nextCode('FG-SCH'), { standardCost: 50, procurementType: 'MAKE' });
  await operations.createMaster('boms', { code: nextCode('BOM-SCH'), outputItemId: finishedId, lines: [{ itemId: rawId, quantityPerUnit: 1 }] });
  await addRouting(finishedId, workCenterId, 10, 'OP10', 30);
  await addRouting(finishedId, workCenterId, 20, 'OP20', 30);

  const startDate = utcDate();
  const nonWorkingDay = addDays(startDate, 1);
  await mrp.setWorkCalendarDay({ date: nonWorkingDay, isWorkday: false, remark: '设备检修' });
  const dueDate = startDate;
  const orderId = await operations.createProductionOrder({ outputItemId: finishedId, warehouseId: 1, quantity: 10, orderDate: startDate, dueDate });

  const result = await productionAdvanced.scheduleProductionOperations({ startDate, horizonDays: 10 });
  assert.equal(result.startDate, startDate);
  assert.equal(result.horizonDays, 10);
  assert.equal(result.horizonEnd, addDays(startDate, 9));
  assert.equal(result.scheduledOrderCount, 1);
  assert.equal(result.lateOrderCount, 1);
  assert.equal(result.orders.length, 1);
  const order = result.orders[0];
  assert.equal(order.orderId, orderId);
  assert.equal(order.dueDate, dueDate);
  assert.equal(order.late, true);
  assert.equal(order.operations.length, 2);

  // OP10 needs 300 minutes on day 0 (480-minute capacity) -> finishes day 0.
  assert.equal(order.operations[0].operationCode, 'OP10');
  assert.equal(order.operations[0].minutes, 300);
  assert.equal(order.operations[0].scheduledStartDate, startDate);
  assert.equal(order.operations[0].scheduledEndDate, startDate);
  // OP20 needs 300 minutes: 180 remain on day 0, day 1 is a non-working day, so 120 spill to day 2.
  assert.equal(order.operations[1].operationCode, 'OP20');
  assert.equal(order.operations[1].minutes, 300);
  assert.equal(order.operations[1].scheduledStartDate, startDate);
  assert.equal(order.operations[1].scheduledEndDate, addDays(startDate, 2));
  assert.equal(order.orderStartDate, startDate);
  assert.equal(order.orderEndDate, addDays(startDate, 2));

  const stored = (await db.query('SELECT operation_code, scheduled_start_date, scheduled_end_date, scheduled_minutes FROM production_operations WHERE production_order_id=? ORDER BY sequence_no', [orderId])).rows;
  assert.equal(stored.length, 2);
  assert.equal(String(stored[0].scheduled_start_date).slice(0, 10), startDate);
  assert.equal(String(stored[0].scheduled_end_date).slice(0, 10), startDate);
  assert.equal(Number(stored[0].scheduled_minutes), 300);
  assert.equal(String(stored[1].scheduled_end_date).slice(0, 10), addDays(startDate, 2));
  assert.equal(Number(stored[1].scheduled_minutes), 300);

  await rejectsWith(productionAdvanced.scheduleProductionOperations({ startDate: '2026-02-30' }), 400, 'INVALID_START_DATE');
});

test('subcontracting issues components to WIP, receives finished goods at material plus fee and creates a payable', async () => {
  const rawId = await createItem(nextCode('RM-OS'), { itemType: 'RAW', standardCost: 10 });
  await stockItem(rawId, 100, 10);
  const finishedCode = nextCode('FG-OS');
  const finishedId = await createItem(finishedCode, { standardCost: 60, procurementType: 'PURCHASE' });
  await operations.createMaster('boms', { code: nextCode('BOM-OS'), outputItemId: finishedId, lines: [{ itemId: rawId, quantityPerUnit: 2 }] });

  await rejectsWith(productionAdvanced.createSubcontractOrder({ supplierId: 1, warehouseId: 1, itemId: finishedId, quantity: 0, feeUnitPrice: 20 }), 400, 'INVALID_QUANTITY');
  await rejectsWith(productionAdvanced.createSubcontractOrder({ supplierId: 999999, warehouseId: 1, itemId: finishedId, quantity: 5, feeUnitPrice: 20 }), 400, 'SUPPLIER_NOT_FOUND');
  await rejectsWith(productionAdvanced.createSubcontractOrder({ supplierId: 1, warehouseId: 1, itemId: 999999, quantity: 5, feeUnitPrice: 20 }), 400, 'ITEM_NOT_FOUND');
  const noBomItem = await createItem(nextCode('FG-NOBOM'), { standardCost: 10 });
  await rejectsWith(productionAdvanced.createSubcontractOrder({ supplierId: 1, warehouseId: 1, itemId: noBomItem, quantity: 5, feeUnitPrice: 20 }), 409, 'BOM_NOT_FOUND');

  const order = await productionAdvanced.createSubcontractOrder({ supplierId: 1, warehouseId: 1, itemId: finishedId, quantity: 5, feeUnitPrice: 20, dueDate: addDays(utcDate(), 5) });
  assert.match(order.orderNo, /^SCO-/);
  assert.equal(order.status, 'OPEN');
  assert.equal(order.feeUnitCents, 2000);
  assert.equal(order.components.length, 1);
  assert.equal(order.components[0].itemId, rawId);
  assert.equal(order.components[0].requiredQuantity, 10);

  await rejectsWith(productionAdvanced.receiveSubcontractOrder(order.id, { quantity: 1 }), 409, 'SUBCONTRACT_MATERIAL_NOT_ISSUED');

  const issued = await productionAdvanced.issueSubcontractMaterials(order.id);
  assert.equal(issued.issuedCents, 10000);
  assert.equal(issued.issued.length, 1);
  assert.equal(issued.issued[0].quantity, 10);
  assert.equal(issued.issued[0].unitCostCents, 1000);
  const rawAfterIssue = (await db.query('SELECT quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [rawId])).rows[0];
  assert.equal(Number(rawAfterIssue.quantity), 90);
  await rejectsWith(productionAdvanced.issueSubcontractMaterials(order.id), 409, 'SUBCONTRACT_NOTHING_TO_ISSUE');
  const issueLines = (await db.query(`SELECT vl.account_code, vl.debit_cents, vl.credit_cents FROM accounting_events e
    JOIN vouchers v ON v.event_id=e.id JOIN voucher_lines vl ON vl.voucher_id=v.id
    WHERE e.event_type='SUBCONTRACT_ISSUE' AND e.source_type='SUBCONTRACT_COMPONENT' ORDER BY vl.line_no`)).rows;
  assert.deepEqual(issueLines.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['1408', 10000, 0],
    ['1405', 0, 10000],
  ]);

  await rejectsWith(productionAdvanced.receiveSubcontractOrder(order.id, { quantity: 6 }), 409, 'SUBCONTRACT_OVER_RECEIPT');
  const firstReceipt = await productionAdvanced.receiveSubcontractOrder(order.id, { quantity: 2 });
  assert.match(firstReceipt.receiptNo, /^SCR-/);
  assert.equal(firstReceipt.materialCostCents, 4000);
  assert.equal(firstReceipt.feeCents, 4000);
  assert.equal(firstReceipt.unitCostCents, 4000);
  assert.equal(firstReceipt.status, 'PARTIAL');
  assert.equal(firstReceipt.receivedQuantity, 2);
  assert.ok(firstReceipt.voucherNo);
  const finishedBalance = (await db.query('SELECT quantity, average_cost_cents FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [finishedId])).rows[0];
  assert.equal(Number(finishedBalance.quantity), 2);
  assert.equal(Number(finishedBalance.average_cost_cents), 4000);
  const receiptVoucher = (await db.query(`SELECT vl.account_code, vl.debit_cents, vl.credit_cents FROM vouchers v JOIN voucher_lines vl ON vl.voucher_id=v.id WHERE v.voucher_no=? ORDER BY vl.line_no`, [firstReceipt.voucherNo])).rows;
  assert.deepEqual(receiptVoucher.map((line) => [line.account_code, Number(line.debit_cents), Number(line.credit_cents)]), [
    ['1405', 8000, 0],
    ['1408', 0, 4000],
    ['2203', 0, 4000],
  ]);
  const payable = (await db.query("SELECT * FROM subledger_items WHERE party_type='SUPPLIER' AND document_type_code='SC' AND document_id=?", [firstReceipt.receiptId])).rows[0];
  assert.ok(payable);
  assert.equal(Number(payable.open_amount_cents), 4000);
  assert.equal(payable.status, 'OPEN');

  const finalReceipt = await productionAdvanced.receiveSubcontractOrder(order.id, { quantity: 3 });
  assert.equal(finalReceipt.materialCostCents, 6000);
  assert.equal(finalReceipt.feeCents, 6000);
  assert.equal(finalReceipt.unitCostCents, 4000);
  assert.equal(finalReceipt.status, 'CLOSED');
  assert.equal(finalReceipt.receivedQuantity, 5);
  await rejectsWith(productionAdvanced.receiveSubcontractOrder(order.id, { quantity: 1 }), 409, 'ORDER_NOT_EXECUTABLE');

  const wip = (await db.query("SELECT COALESCE(SUM(debit_cents),0) AS debit, COALESCE(SUM(credit_cents),0) AS credit FROM voucher_lines WHERE account_code='1408'")).rows[0];
  assert.equal(Number(wip.debit), 10000);
  assert.equal(Number(wip.credit), 10000, 'WIP 1408 fully cleared after subcontract receipts');

  const listed = await productionAdvanced.listSubcontractOrders();
  const stored = listed.find((entry) => Number(entry.id) === Number(order.id));
  assert.ok(stored);
  assert.equal(stored.supplier_code, 'SUP-001');
  assert.equal(stored.item_code, finishedCode);
  assert.equal(stored.components.length, 1);
  assert.equal(Number(stored.components[0].issued_quantity), 10);
  assert.equal(stored.receipts.length, 2);
});

test('purchase receipt and sales order automatically raise putaway and picking warehouse tasks', async () => {
  const itemId = await createItem(nextCode('FG-TASK'), { standardCost: 8 });
  const purchaseOrderId = await stockItem(itemId, 20, 8);
  const putaway = await warehouse.listWarehouseTasks({ taskType: 'PUTAWAY', status: 'OPEN' });
  const putawayTask = putaway.find((task) => Number(task.item_id) === Number(itemId));
  assert.ok(putawayTask, '采购收货应自动生成上架任务');
  assert.equal(putawayTask.source_type, 'PURCHASE_RECEIPT_LINE');
  assert.equal(putawayTask.created_by, 'system');
  assert.equal(Number(putawayTask.quantity), 20);
  const receiptLineCount = Number((await db.query('SELECT COUNT(*) AS count FROM purchase_receipt_lines prl JOIN purchase_receipts pr ON pr.id=prl.receipt_id WHERE pr.purchase_order_id=?', [purchaseOrderId])).rows[0].count);
  assert.ok(receiptLineCount >= 1);

  const customerId = await operations.createMaster('customers', { code: nextCode('CUS-TASK'), name: '任务客户', creditLimit: 0, paymentDays: 30 });
  const orderId = await operations.createSalesOrder({ customerId, warehouseId: 1, lines: [{ itemId, quantity: 5, unitPrice: 20 }] });
  const orderLine = (await db.query('SELECT id FROM sales_order_lines WHERE order_id=? ORDER BY id', [orderId])).rows[0];
  const pickTasks = await warehouse.listWarehouseTasks({ taskType: 'PICK', status: 'OPEN' });
  const pickTask = pickTasks.find((task) => Number(task.item_id) === Number(itemId));
  assert.ok(pickTask, '销售订单应自动生成拣货任务');
  assert.equal(pickTask.source_type, 'SALES_ORDER_LINE');
  assert.equal(Number(pickTask.source_id), Number(orderLine.id));
  assert.equal(pickTask.created_by, 'system');
  assert.equal(Number(pickTask.quantity), 5);
});

test('packing workbench packs partial order quantities and ships packages as a unit', async () => {
  const itemId = await createItem(nextCode('FG-PKG'), { standardCost: 5 });
  await stockItem(itemId, 10, 5);
  const customerId = await operations.createMaster('customers', { code: nextCode('CUS-PKG'), name: '包装客户', creditLimit: 0, paymentDays: 30 });
  const orderId = await operations.createSalesOrder({ customerId, warehouseId: 1, lines: [{ itemId, quantity: 10, unitPrice: 30 }] });
  const lineId = Number((await db.query('SELECT id FROM sales_order_lines WHERE order_id=? ORDER BY id', [orderId])).rows[0].id);

  await rejectsWith(packing.packSalesOrder(999999), 404, 'ORDER_NOT_FOUND');
  await rejectsWith(packing.packSalesOrder(orderId, [{ lineId, quantity: 11 }]), 409, 'PACK_OVER_ORDER');
  await rejectsWith(packing.packSalesOrder(orderId, [{ lineId, quantity: 0 }]), 400, 'INVALID_QUANTITY');
  await rejectsWith(packing.packSalesOrder(orderId, [{ lineId, quantity: 1 }, { lineId, quantity: 1 }]), 400, 'DUPLICATE_ORDER_LINE');
  await rejectsWith(packing.packSalesOrder(orderId, [{ lineId: 999999, quantity: 1 }]), 400, 'SALES_LINE_NOT_FOUND');

  const firstPackage = await packing.packSalesOrder(orderId, [{ lineId, quantity: 6 }]);
  assert.match(firstPackage.packageNo, /^PKG-/);
  assert.equal(firstPackage.status, 'PACKED');
  assert.deepEqual(firstPackage.lines, [{ salesOrderLineId: lineId, itemId, quantity: 6 }]);
  await rejectsWith(packing.packSalesOrder(orderId, [{ lineId, quantity: 5 }]), 409, 'PACK_OVER_ORDER');

  const secondPackage = await packing.packSalesOrder(orderId);
  assert.equal(secondPackage.status, 'PACKED');
  assert.equal(secondPackage.lines.length, 1);
  assert.equal(secondPackage.lines[0].quantity, 4);

  const listed = await packing.listPackages({ salesOrderId: orderId });
  assert.equal(listed.length, 2);
  assert.ok(listed.every((entry) => entry.lines.length === 1));

  await rejectsWith(packing.shipPackage(999999), 404, 'PACKAGE_NOT_FOUND');
  const firstShipment = await packing.shipPackage(firstPackage.packageId);
  assert.equal(firstShipment.status, 'SHIPPED');
  assert.match(firstShipment.deliveryNo, /^DLV-/);
  assert.equal(firstShipment.orderNo.startsWith('SO-'), true);
  assert.equal(firstShipment.deliveredQuantity, 6);
  assert.equal(firstShipment.orderStatus, 'PARTIAL');
  await rejectsWith(packing.shipPackage(firstPackage.packageId), 409, 'PACKAGE_NOT_PACKED');

  const orderAfterFirst = (await db.query('SELECT status FROM sales_orders WHERE id=?', [orderId])).rows[0];
  assert.equal(orderAfterFirst.status, 'PARTIAL');
  const stockAfterFirst = (await db.query('SELECT quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [itemId])).rows[0];
  assert.equal(Number(stockAfterFirst.quantity), 4);
  const storedPackage = (await db.query('SELECT status, delivery_no FROM packages WHERE id=?', [firstPackage.packageId])).rows[0];
  assert.equal(storedPackage.status, 'SHIPPED');
  assert.equal(storedPackage.delivery_no, firstShipment.deliveryNo);

  const secondShipment = await packing.shipPackage(secondPackage.packageId);
  assert.equal(secondShipment.deliveredQuantity, 4);
  assert.equal(secondShipment.orderStatus, 'COMPLETED');
  const stockAfterSecond = (await db.query('SELECT quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [itemId])).rows[0];
  assert.equal(Number(stockAfterSecond.quantity), 0);
  await rejectsWith(packing.packSalesOrder(orderId), 409, 'ORDER_NOT_EXECUTABLE');
});
