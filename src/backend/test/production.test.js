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
let production;
let finance;
let quality;

let costCenterId;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-production-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  production = await import('../src/production.js');
  finance = await import('../src/finance.js');
  quality = await import('../src/quality.js');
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
const timestamp = '2026-01-01 00:00:00';

async function createWorkCenter() {
  return finance.createWorkCenter({ code: nextCode('WC'), name: '测试工作中心', costCenterId, laborRate: 24, overheadRate: 12 });
}

async function addRouting(outputItemId, workCenterId, sequenceNo, operationCode, options = {}) {
  await db.query(
    `INSERT INTO product_routings (output_item_id, operation_code, operation_name, work_center_id, sequence_no, standard_minutes_per_unit, inspection_required, active_flag, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    [outputItemId, operationCode, options.operationName ?? `工序${operationCode}`, workCenterId, sequenceNo, options.minutes ?? 30, options.inspectionRequired ? 1 : 0, timestamp, timestamp],
  );
}

async function stockedRawItem(code, quantity = 100, price = 10) {
  const itemId = await operations.createMaster('items', { code, name: `原料${code}`, itemType: 'RAW', unit: '件', standardCost: price });
  const orderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId: 1, lines: [{ itemId, quantity, unitPrice: price }] });
  await operations.receivePurchaseOrder(orderId);
  return itemId;
}

test('routing operations enforce sequence, partial material issue/return and completion prerequisites', async () => {
  const workCenterId = await createWorkCenter();
  const rawId = await stockedRawItem(nextCode('RM-P1'));
  const finishedId = await operations.createMaster('items', { code: nextCode('FG-P1'), name: '测试成品', itemType: 'FINISHED', unit: '件', standardCost: 50 });
  await operations.createMaster('boms', { code: nextCode('BOM-P1'), outputItemId: finishedId, lines: [{ itemId: rawId, quantityPerUnit: 2 }] });
  await addRouting(finishedId, workCenterId, 10, 'OP10');
  await addRouting(finishedId, workCenterId, 20, 'OP20');

  const orderId = await operations.createProductionOrder({ outputItemId: finishedId, warehouseId: 1, quantity: 5 });
  const operationsList = await production.listProductionOperations(orderId);
  assert.equal(operationsList.length, 2);
  assert.deepEqual(operationsList.map((entry) => entry.operation_code), ['OP10', 'OP20']);
  const [op10, op20] = operationsList;

  await rejectsWith(production.confirmOperation(op10.id, { quantity: 1 }), 409, 'ORDER_NOT_EXECUTABLE');

  // Partial material issue up to the BOM requirement (2 per unit × 5 = 10).
  const firstIssue = await production.issueProductionMaterials(orderId, { lines: [{ itemId: rawId, quantity: 4 }] });
  assert.equal(firstIssue.issuedQuantity, 4);
  assert.equal(firstIssue.issuedCents, 4000);
  const orderAfterIssue = (await db.query('SELECT status FROM production_orders WHERE id=?', [orderId])).rows[0];
  assert.equal(orderAfterIssue.status, 'IN_PROGRESS');
  await rejectsWith(production.issueProductionMaterials(orderId, { lines: [{ itemId: rawId, quantity: 7 }] }), 409, 'ISSUE_OVER_REQUIRED');
  await rejectsWith(production.issueProductionMaterials(orderId, { lines: [{ itemId: rawId, quantity: 1 }, { itemId: rawId, quantity: 1 }] }), 400, 'DUPLICATE_ISSUE_ITEM');
  await rejectsWith(production.issueProductionMaterials(orderId, { lines: [{ itemId: finishedId, quantity: 1 }] }), 400, 'ITEM_NOT_IN_BOM');
  await production.issueProductionMaterials(orderId, { lines: [{ itemId: rawId, quantity: 6 }] });
  await rejectsWith(production.issueProductionMaterials(orderId, { lines: [{ itemId: rawId, quantity: 1 }] }), 409, 'ISSUE_OVER_REQUIRED');

  // Material return cannot exceed net issued quantity.
  const returned = await production.returnProductionMaterials(orderId, { lines: [{ itemId: rawId, quantity: 1 }] });
  assert.equal(returned.returnedCents, 1000);
  await rejectsWith(production.returnProductionMaterials(orderId, { lines: [{ itemId: rawId, quantity: 10 }] }), 409, 'RETURN_OVER_ISSUED');
  const rawBalance = await db.query('SELECT quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [rawId]);
  assert.equal(Number(rawBalance.rows[0].quantity), 91);

  // Second operation cannot be confirmed before the first one is completed.
  await rejectsWith(production.confirmOperation(op20.id, { quantity: 1 }), 409, 'OPERATION_SEQUENCE_VIOLATION');
  const firstConfirm = await production.confirmOperation(op10.id, { quantity: 3, shiftCode: 'NIGHT', laborMinutes: 90 });
  assert.equal(firstConfirm.operationStatus, 'IN_PROGRESS');
  assert.equal(firstConfirm.laborCostCents, 3600);
  assert.equal(firstConfirm.overheadCostCents, 1800);
  const confirmation = (await db.query('SELECT shift_code, operation_id FROM production_confirmations WHERE id=?', [firstConfirm.confirmationId])).rows[0];
  assert.equal(confirmation.shift_code, 'NIGHT');
  assert.equal(Number(confirmation.operation_id), Number(op10.id));
  await rejectsWith(production.confirmOperation(op10.id, { quantity: 3 }), 409, 'CONFIRMATION_OVER_PLAN');
  await rejectsWith(production.confirmOperation(op10.id, { quantity: 1, shiftCode: 'invalid shift!' }), 400, 'INVALID_SHIFT_CODE');

  // Order completion is blocked while a started operation is still open.
  await rejectsWith(operations.completeProductionOrder(orderId), 409, 'OPERATIONS_INCOMPLETE');
  const secondConfirm = await production.confirmOperation(op10.id, { quantity: 2 });
  assert.equal(secondConfirm.operationStatus, 'COMPLETED');
  await rejectsWith(production.confirmOperation(op10.id, { quantity: 1 }), 409, 'OPERATION_ALREADY_COMPLETED');
  const op20Confirm = await production.confirmOperation(op20.id, { quantity: 5 });
  assert.equal(op20Confirm.operationStatus, 'COMPLETED');
  const activity = await db.query(`SELECT COUNT(DISTINCT pc.id) AS confirmations, COUNT(vl.id) AS lines,
      SUM(vl.debit_cents) AS debit, SUM(vl.credit_cents) AS credit
    FROM production_confirmations pc JOIN voucher_lines vl ON vl.voucher_id=pc.voucher_id
    WHERE pc.production_order_id=?`, [orderId]);
  assert.equal(Number(activity.rows[0].confirmations), 3);
  assert.equal(Number(activity.rows[0].debit), Number(activity.rows[0].credit));

  const completed = await operations.completeProductionOrder(orderId);
  assert.equal(completed.producedQuantity, 5);
  const order = (await db.query('SELECT status FROM production_orders WHERE id=?', [orderId])).rows[0];
  assert.equal(order.status, 'COMPLETED');
});

test('operation inspection parks confirmation, rejection sets rework and acceptance completes the operation', async () => {
  const workCenterId = await createWorkCenter();
  const rawId = await stockedRawItem(nextCode('RM-P2'));
  const finishedId = await operations.createMaster('items', { code: nextCode('FG-P2'), name: '工序检验成品', itemType: 'FINISHED', unit: '件', standardCost: 80 });
  await operations.createMaster('boms', { code: nextCode('BOM-P2'), outputItemId: finishedId, lines: [{ itemId: rawId, quantityPerUnit: 1 }] });
  await addRouting(finishedId, workCenterId, 10, 'OP10', { inspectionRequired: true });
  await addRouting(finishedId, workCenterId, 20, 'OP20');
  const plan = await quality.createInspectionPlan({ planCode: nextCode('IP-P2'), planName: '工序检验计划', itemId: finishedId, characteristics: [{ code: 'DIM', name: '尺寸', lowerLimit: 1, upperLimit: 10, sampleSize: 1, acceptNumber: 0 }] });

  const orderId = await operations.createProductionOrder({ outputItemId: finishedId, warehouseId: 1, quantity: 3 });
  await operations.issueProductionOrder(orderId);
  const [op10, op20] = await production.listProductionOperations(orderId);

  const parked = await production.confirmOperation(op10.id, { quantity: 3 });
  assert.equal(parked.operationStatus, 'INSPECTION_PENDING');
  assert.ok(parked.inspectionLot?.lotId > 0);
  assert.equal(parked.inspectionLot.planId, plan.id);
  await rejectsWith(production.confirmOperation(op10.id, { quantity: 1 }), 409, 'OPERATION_INSPECTION_PENDING');
  await rejectsWith(operations.completeProductionOrder(orderId), 409, 'OPERATION_INSPECTION_PENDING');

  const lot = await quality.getInspectionLot(parked.inspectionLot.lotId);
  assert.equal(lot.source_type, 'PRODUCTION_OPERATION');
  assert.equal(lot.operation_code, 'OP10');
  await quality.recordInspectionResult(lot.id, { characteristicId: Number(lot.characteristics[0].id), measuredValue: 50 });
  const rejected = await quality.decideInspectionLot(lot.id, { decision: 'REJECT', reason: '尺寸超差返工' });
  assert.equal(rejected.status, 'REJECTED');
  const reworkOperation = (await db.query('SELECT status, confirmed_quantity, completed_quantity FROM production_operations WHERE id=?', [op10.id])).rows[0];
  assert.equal(reworkOperation.status, 'REWORK');
  assert.equal(Number(reworkOperation.confirmed_quantity), 0);
  await rejectsWith(production.confirmOperation(op20.id, { quantity: 1 }), 409, 'OPERATION_SEQUENCE_VIOLATION');

  const reconfirm = await production.confirmOperation(op10.id, { quantity: 3 });
  assert.equal(reconfirm.operationStatus, 'INSPECTION_PENDING');
  const acceptLot = await quality.getInspectionLot(reconfirm.inspectionLot.lotId);
  await quality.recordInspectionResult(acceptLot.id, { characteristicId: Number(acceptLot.characteristics[0].id), measuredValue: 5 });
  const accepted = await quality.decideInspectionLot(acceptLot.id, { decision: 'ACCEPT' });
  assert.equal(accepted.status, 'ACCEPTED');
  const acceptedOperation = (await db.query('SELECT status, completed_quantity FROM production_operations WHERE id=?', [op10.id])).rows[0];
  assert.equal(acceptedOperation.status, 'COMPLETED');
  assert.equal(Number(acceptedOperation.completed_quantity), 3);

  const op20Confirm = await production.confirmOperation(op20.id, { quantity: 3 });
  assert.equal(op20Confirm.operationStatus, 'COMPLETED');
  const completed = await operations.completeProductionOrder(orderId);
  assert.ok(completed.inspectionLot?.lotId > 0);
});

test('backflush issues BOM components by produced quantity and production scrap writes off stock', async () => {
  const rawId = await stockedRawItem(nextCode('RM-P3'));
  const finishedId = await operations.createMaster('items', { code: nextCode('FG-P3'), name: '反冲成品', itemType: 'FINISHED', unit: '件', standardCost: 40 });
  await operations.createMaster('boms', { code: nextCode('BOM-P3'), outputItemId: finishedId, lines: [{ itemId: rawId, quantityPerUnit: 2 }] });
  const orderId = await operations.createProductionOrder({ outputItemId: finishedId, warehouseId: 1, quantity: 5 });

  const first = await production.backflushProductionOrder(orderId, { quantity: 2 });
  assert.equal(first.backflushedQuantity, 2);
  assert.equal(first.issued.length, 1);
  assert.equal(first.issued[0].quantity, 4);
  const second = await production.backflushProductionOrder(orderId, { quantity: 3 });
  assert.equal(second.backflushedQuantity, 5);
  assert.equal(second.issued[0].quantity, 6);
  await rejectsWith(production.backflushProductionOrder(orderId, { quantity: 1 }), 409, 'BACKFLUSH_OVER_PLAN');
  const rawStock = await db.query('SELECT quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [rawId]);
  assert.equal(Number(rawStock.rows[0].quantity), 90);

  await rejectsWith(production.reportProductionScrap(orderId, { itemId: rawId, quantity: 1, reason: '来料不良', operationId: 999999 }), 400, 'OPERATION_NOT_FOUND');
  const scrap = await production.reportProductionScrap(orderId, { itemId: rawId, quantity: 2, reason: '来料不良' });
  assert.equal(scrap.costCents, 2000);
  const rawAfterScrap = await db.query('SELECT quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [rawId]);
  assert.equal(Number(rawAfterScrap.rows[0].quantity), 88);
  const scraps = await production.listProductionScraps(orderId);
  assert.equal(scraps.length, 1);
  assert.equal(scraps[0].reason, '来料不良');
  const scrapVoucher = await db.query(`SELECT SUM(vl.debit_cents) AS debit, SUM(vl.credit_cents) AS credit
    FROM vouchers v JOIN accounting_events e ON e.id=v.event_id JOIN voucher_lines vl ON vl.voucher_id=v.id
    WHERE e.event_type='PRODUCTION_SCRAP' AND e.source_type='PRODUCTION_SCRAP' AND e.source_id=?`, [scrap.scrapId]);
  assert.equal(Number(scrapVoucher.rows[0].debit), 2000);
  assert.equal(Number(scrapVoucher.rows[0].credit), 2000);
  await rejectsWith(production.reportProductionScrap(orderId, { itemId: rawId, quantity: 1000, reason: '超量报废' }), 409, 'INSUFFICIENT_STOCK');
});

test('capacity load aggregates open operation minutes against work calendar workdays', async () => {
  const workCenterId = await createWorkCenter();
  const finishedId = await operations.createMaster('items', { code: nextCode('FG-P4'), name: '排程成品', itemType: 'FINISHED', unit: '件', standardCost: 30 });
  const rawId = await stockedRawItem(nextCode('RM-P4'));
  await operations.createMaster('boms', { code: nextCode('BOM-P4'), outputItemId: finishedId, lines: [{ itemId: rawId, quantityPerUnit: 1 }] });
  await addRouting(finishedId, workCenterId, 10, 'OP10', { minutes: 60 });

  await operations.createProductionOrder({ outputItemId: finishedId, warehouseId: 1, quantity: 10, orderDate: '2027-03-01', dueDate: '2027-03-05' });
  await operations.createProductionOrder({ outputItemId: finishedId, warehouseId: 1, quantity: 30, orderDate: '2027-03-01', dueDate: '2027-03-05' });
  const calendarDay = await import('../src/mrp.js');
  await calendarDay.setWorkCalendarDay({ date: '2027-03-03', isWorkday: false, remark: '停产检修' });
  const calendar = await calendarDay.listWorkCalendar({ from: '2027-03-01', to: '2027-03-05' });
  assert.equal(calendar.length, 1);
  assert.equal(Number(calendar[0].is_workday), 0);

  const load = await production.getCapacityLoad({ startDate: '2027-03-01', days: 5 });
  assert.equal(load.workdays, 4);
  const center = load.centers.find((entry) => entry.workCenterId === workCenterId);
  assert.ok(center);
  assert.equal(center.dailyCapacityMinutes, 480);
  assert.equal(center.capacityMinutes, 1920);
  assert.equal(center.loadMinutes, 2400);
  assert.equal(center.overloaded, true);
  assert.equal(center.utilizationPercent, 125);

  const secondDay = await calendarDay.setWorkCalendarDay({ date: '2027-03-03', isWorkday: true, capacityMinutes: 0 });
  assert.equal(secondDay.isWorkday, true);
  const loadAfter = await production.getCapacityLoad({ startDate: '2027-03-01', days: 5 });
  assert.equal(loadAfter.workdays, 5);
  const centerAfter = loadAfter.centers.find((entry) => entry.workCenterId === workCenterId);
  assert.equal(centerAfter.capacityMinutes, 2400);
  assert.equal(centerAfter.overloaded, false);
});
