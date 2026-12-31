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
let workOrder;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-v082-exec-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  workOrder = await import('../src/work-order.js');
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
const nextTag = () => `X${++sequence}${Date.now().toString(36).slice(-4)}`;
const ADMIN = { username: 'admin', permissions: ['*'], roleCode: 'ADMIN' };

async function makeFixture({ quantity = 10, perUnit = 2, operationsCount = 1, stockIn = true, standardCost = 100, backflush = false } = {}) {
  const tag = nextTag();
  const fgId = await operations.createMaster('items', { code: `FG-${tag}`, name: `成品${tag}`, itemType: 'FINISHED', unit: '件', standardCost });
  const rmId = await operations.createMaster('items', { code: `RM-${tag}A`, name: `原料${tag}`, itemType: 'RAW', unit: 'kg', standardCost: 20 });
  await operations.createMaster('boms', { code: `BOM-${tag}`, outputItemId: fgId, lines: [{ itemId: rmId, quantityPerUnit: perUnit }] });
  for (let index = 1; index <= operationsCount; index += 1) {
    await db.query(
      `INSERT INTO product_routings (output_item_id, operation_code, operation_name, work_center_id, sequence_no, standard_minutes_per_unit, inspection_required, active_flag, created_at, updated_at)
       VALUES (?, ?, ?, (SELECT id FROM work_centers WHERE work_center_code='WC-ASM'), ?, ?, 0, 1, datetime('now'), datetime('now'))`,
      [fgId, `OP-${index * 10}`, `工序${index * 10}`, index * 10, 30],
    );
  }
  if (stockIn) {
    await operations.adjustInventory({ itemId: rmId, warehouseId: 1, direction: 'IN', quantity: quantity * perUnit, unitCost: 0.2, reason: '工单测试备料' });
  }
  const orderId = await operations.createProductionOrder({ outputItemId: fgId, warehouseId: 1, quantity });
  const wo = await workOrder.createWorkOrderFromProductionOrder(orderId, backflush ? { backflushItemIds: [rmId] } : {}, ADMIN);
  return { fgId, rmId, orderId, wo };
}

async function releasedFixture(options = {}) {
  const fixture = await makeFixture(options);
  const wo = await workOrder.releaseWorkOrder(fixture.wo.id, {}, ADMIN);
  return { ...fixture, wo };
}

test('v0.8.2 execution: dispatch sequence guard, start/pause/resume and predecessor enforcement', async () => {
  const { wo, rmId } = await releasedFixture({ quantity: 10, operationsCount: 2 });
  const op10 = wo.operations.find((op) => op.sequenceNo === 10);
  const op20 = wo.operations.find((op) => op.sequenceNo === 20);
  // 未派工不能报工
  await rejectsWith(workOrder.reportOperation(op10.id, { qualifiedQuantity: 5 }, ADMIN), 409, 'OPERATION_NOT_DISPATCHED');
  // 前道未完成不能派工/执行后道
  await rejectsWith(workOrder.dispatchOperation(op20.id, {}, ADMIN), 409, 'OPERATION_PREDECESSOR_INCOMPLETE');
  const dispatched = await workOrder.dispatchOperation(op10.id, { machineNo: 3, shiftCode: 'DAY', assignee: '李执行' }, ADMIN);
  assert.equal(dispatched.status, 'READY');
  assert.equal(dispatched.machineNo, 3);
  assert.equal(dispatched.assignee, '李执行');
  // 重复派工更新派工信息（READY 状态允许重新派工）
  const redispatch = await workOrder.dispatchOperation(op10.id, { machineNo: 5 }, ADMIN);
  assert.equal(redispatch.machineNo, 5);
  const started = await workOrder.changeOperationStatus(op10.id, 'start', ADMIN);
  assert.equal(started.status, 'IN_PROGRESS');
  // 已开始执行不能再派工
  await rejectsWith(workOrder.dispatchOperation(op10.id, { machineNo: 4 }, ADMIN), 409, 'OPERATION_NOT_DISPATCHABLE');
  const paused = await workOrder.changeOperationStatus(op10.id, 'pause', ADMIN);
  assert.equal(paused.status, 'PAUSED');
  // 暂停状态不能开始
  await rejectsWith(workOrder.changeOperationStatus(op10.id, 'pause', ADMIN), 409, 'OPERATION_INVALID_TRANSITION');
  const resumed = await workOrder.changeOperationStatus(op10.id, 'resume', ADMIN);
  assert.equal(resumed.status, 'IN_PROGRESS');
  assert.ok(resumed.startedAt);
  // 工单状态已从 RELEASED 变为 IN_PROGRESS
  const detail = await workOrder.getWorkOrderDetail(wo.id);
  assert.equal(detail.status, 'IN_PROGRESS');
  // 后道派工仍被前道拦截
  await rejectsWith(workOrder.dispatchOperation(op20.id, {}, ADMIN), 409, 'OPERATION_PREDECESSOR_INCOMPLETE');
  assert.ok(rmId);
});

test('v0.8.2 execution: report quantity rules, over-plan guard and cost posting', async () => {
  const { wo, rmId } = await releasedFixture({ quantity: 10, operationsCount: 1 });
  const op = wo.operations[0];
  await workOrder.dispatchOperation(op.id, {}, ADMIN);
  // 数量勾稽不平衡：合格 5 + 废品 1 + 返工 0 + 在制 0 = 6 ≠ 投入 7
  await rejectsWith(workOrder.reportOperation(op.id, { inputQuantity: 7, qualifiedQuantity: 5, scrapQuantity: 1 }, ADMIN), 400, 'REPORT_QUANTITY_MISMATCH');
  // 负数数量
  await rejectsWith(workOrder.reportOperation(op.id, { qualifiedQuantity: -1 }, ADMIN), 400, 'INVALID_QUANTITY');
  const report = await workOrder.reportOperation(op.id, {
    qualifiedQuantity: 6, scrapQuantity: 1, reworkQuantity: 1, wipQuantity: 2,
    downtimeCode: 'MACHINE_DOWN', downtimeMinutes: 15, note: '设备故障停机',
  }, ADMIN);
  assert.equal(report.inputQuantity, 10);
  assert.equal(report.duplicate, false);
  assert.ok(report.voucherNo, '报工应生成人工/制费凭证');
  assert.ok(report.laborCostCents > 0);
  const detail = await workOrder.getWorkOrderDetail(wo.id);
  assert.equal(detail.status, 'IN_PROGRESS');
  assert.equal(detail.operations[0].status, 'COMPLETED');
  assert.equal(detail.operations[0].reportedQualified, 6);
  assert.equal(detail.costs.laborCents, report.laborCostCents);
  assert.equal(detail.costs.overheadCents, report.overheadCostCents);
  assert.equal(detail.reports[0].downtimeCode, 'MACHINE_DOWN');
  // 已完成工序不能重复报工
  await rejectsWith(workOrder.reportOperation(op.id, { qualifiedQuantity: 1 }, ADMIN), 409, 'OPERATION_ALREADY_COMPLETED');
  assert.ok(rmId);
});

test('v0.8.2 execution: cumulative over-plan rejected and partial reporting continues', async () => {
  const { wo } = await releasedFixture({ quantity: 10, operationsCount: 1 });
  const op = wo.operations[0];
  await workOrder.dispatchOperation(op.id, {}, ADMIN);
  await workOrder.reportOperation(op.id, { qualifiedQuantity: 6 }, ADMIN);
  // 累计 6+6 = 12 > 10
  await rejectsWith(workOrder.reportOperation(op.id, { qualifiedQuantity: 6 }, ADMIN), 409, 'REPORT_OVER_PLAN');
  // 部分完成后可继续执行：再报 4（合格 3 + 在制 1），累计 10 完成
  const second = await workOrder.reportOperation(op.id, { qualifiedQuantity: 3, wipQuantity: 1 }, ADMIN);
  assert.equal(second.operationStatus, 'COMPLETED');
  const detail = await workOrder.getWorkOrderDetail(wo.id);
  assert.equal(detail.operations[0].reportedQualified, 9);
  assert.equal(detail.operations[0].reportedInput, 10);
});

test('v0.8.2 execution: idempotent reporting avoids double deduction and double posting', async () => {
  const { wo, rmId } = await releasedFixture({ quantity: 10, operationsCount: 1, backflush: true });
  const op = wo.operations[0];
  await workOrder.dispatchOperation(op.id, {}, ADMIN);
  const first = await workOrder.reportOperation(op.id, { qualifiedQuantity: 4, idempotencyKey: 'WO-REPORT-001' }, ADMIN);
  assert.equal(first.duplicate, false);
  const second = await workOrder.reportOperation(op.id, { qualifiedQuantity: 4, idempotencyKey: 'WO-REPORT-001' }, ADMIN);
  assert.equal(second.duplicate, true);
  assert.equal(second.reportNo, first.reportNo);
  const reports = (await db.query('SELECT COUNT(*) AS count FROM work_order_reports WHERE work_order_id=?', [wo.id])).rows[0];
  assert.equal(Number(reports.count), 1);
  const balance = (await db.query('SELECT quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [rmId])).rows[0];
  assert.equal(Number(balance.quantity), 20 - 4 * 2, '反冲领料只扣一次');
  const vouchers = (await db.query('SELECT COUNT(*) AS count FROM vouchers v JOIN work_order_reports r ON r.voucher_id=v.id WHERE r.work_order_id=?', [wo.id])).rows[0];
  assert.equal(Number(vouchers.count), 1);
});

test('v0.8.2 execution: backflush insufficient stock rejected', async () => {
  const fixture = await makeFixture({ quantity: 10, operationsCount: 1, stockIn: false, backflush: true });
  const wo = await workOrder.releaseWorkOrder(fixture.wo.id, { force: true, reason: '缺料验证反冲拦截' }, ADMIN);
  const op = wo.operations[0];
  await workOrder.dispatchOperation(op.id, {}, ADMIN);
  await rejectsWith(workOrder.reportOperation(op.id, { qualifiedQuantity: 5 }, ADMIN), 409, 'INSUFFICIENT_STOCK');
});

test('v0.8.2 execution: manual issue/return with over-issue and over-return guards', async () => {
  const { wo, rmId } = await releasedFixture({ quantity: 10, operationsCount: 1 });
  // 不在工单物料需求中的物料
  const other = await operations.createMaster('items', { code: `RM-${nextTag()}B`, name: '外部物料', itemType: 'RAW', unit: 'kg', standardCost: 10 });
  await rejectsWith(workOrder.issueWorkOrderMaterial(wo.id, { lines: [{ itemId: other.id, quantity: 1 }] }, ADMIN), 400, 'ITEM_NOT_IN_WORK_ORDER');
  // 超需求领料
  await rejectsWith(workOrder.issueWorkOrderMaterial(wo.id, { lines: [{ itemId: rmId, quantity: 21 }] }, ADMIN), 409, 'ISSUE_OVER_REQUIRED');
  const issued = await workOrder.issueWorkOrderMaterial(wo.id, { lines: [{ itemId: rmId, quantity: 15 }] }, ADMIN);
  assert.equal(issued.issuedCents, 15 * 20);
  const detail = await workOrder.getWorkOrderDetail(wo.id);
  assert.equal(detail.components[0].issuedQuantity, 15);
  assert.equal(detail.costs.materialCents, 15 * 20);
  // 退料超已领
  await rejectsWith(workOrder.returnWorkOrderMaterial(wo.id, { lines: [{ itemId: rmId, quantity: 16 }] }, ADMIN), 409, 'RETURN_OVER_ISSUED');
  const returned = await workOrder.returnWorkOrderMaterial(wo.id, { lines: [{ itemId: rmId, quantity: 5 }] }, ADMIN);
  assert.equal(returned.returnedCents, 5 * 20);
  const after = await workOrder.getWorkOrderDetail(wo.id);
  assert.equal(after.components[0].returnedQuantity, 5);
  assert.equal(after.costs.materialCents, 10 * 20);
  // 同一次领料重复物料
  await rejectsWith(workOrder.issueWorkOrderMaterial(wo.id, { lines: [{ itemId: rmId, quantity: 1 }, { itemId: rmId, quantity: 1 }] }, ADMIN), 400, 'DUPLICATE_ISSUE_ITEM');
});
