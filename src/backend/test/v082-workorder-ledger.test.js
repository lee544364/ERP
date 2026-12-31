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
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-v082-ledger-'));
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
const nextTag = () => `T${++sequence}${Date.now().toString(36).slice(-4)}`;
const ADMIN = { username: 'admin', permissions: ['*'], roleCode: 'ADMIN' };

async function makeFixture({ quantity = 10, perUnit = 2, operationsCount = 1, stockIn = true, standardCost = 100, inspectionRequired = false } = {}) {
  const tag = nextTag();
  const fgId = await operations.createMaster('items', { code: `FG-${tag}`, name: `成品${tag}`, itemType: 'FINISHED', unit: '件', standardCost, inspectionRequired });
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
  return { fgId, rmId, orderId };
}

test('v0.8.2 work order ledger: creation with snapshot, duplicate guard, detail traceability and list filters', async () => {
  const { fgId, rmId, orderId } = await makeFixture({ quantity: 10, operationsCount: 2, stockIn: false });
  const detail = await workOrder.createWorkOrderFromProductionOrder(orderId, { ownerName: '张计划', plannedStartDate: '2026-12-31', plannedEndDate: '2027-01-05' }, ADMIN);
  assert.equal(detail.status, 'RELEASE_PENDING');
  assert.equal(detail.sourceType, 'PRODUCTION_ORDER');
  assert.equal(detail.productionOrder.orderNo.length > 0, true);
  assert.equal(detail.item.id, fgId);
  assert.equal(detail.plannedQuantity, 10);
  assert.equal(detail.bomSnapshot.lines.length, 1);
  assert.equal(detail.bomSnapshot.lines[0].itemId, rmId);
  assert.equal(detail.bomSnapshot.lines[0].requiredQuantity, 20);
  assert.equal(detail.routingSnapshot.operations.length, 2);
  assert.equal(detail.routingSnapshot.operations[0].sequenceNo, 10);
  assert.equal(detail.planVersion, 'V1');
  assert.equal(detail.ownerName, '张计划');
  // 同一来源不可意外重复生成工单
  await rejectsWith(workOrder.createWorkOrderFromProductionOrder(orderId, {}, ADMIN), 409, 'WORK_ORDER_ALREADY_EXISTS');

  const list = await workOrder.listWorkOrders({ productionOrderId: orderId });
  assert.equal(list.length, 1);
  const row = list[0];
  assert.equal(row.workOrderNo, detail.workOrderNo);
  assert.equal(row.plannedQuantity, 10);
  assert.equal(row.qualifiedQuantity, 0);
  assert.equal(row.receivedQuantity, 0);
  assert.equal(row.pendingOperation, null);
  assert.equal(row.materialShortage, true);
  assert.equal(row.costStatus, 'OPEN');
  const byNo = await workOrder.listWorkOrders({ workOrderNo: detail.workOrderNo.slice(-6) });
  assert.equal(byNo.length, 1);
  const byOwner = await workOrder.listWorkOrders({ ownerName: '张计划' });
  assert.equal(byOwner.length, 1);
  const none = await workOrder.listWorkOrders({ status: 'CLOSED' });
  assert.equal(none.length, 0);
});

test('v0.8.2 work order ledger: state machine transitions, terminal states and reasons', async () => {
  const { orderId } = await makeFixture({ quantity: 6, stockIn: true });
  const wo = await workOrder.createWorkOrderFromProductionOrder(orderId, {}, ADMIN);
  assert.equal(wo.nextActions.map((action) => action.action).sort().join(','), 'cancel,reject,release');
  // 拒绝必须填写原因
  await rejectsWith(workOrder.transitionWorkOrder(wo.id, { action: 'reject' }, ADMIN), 400, 'ACTION_REASON_REQUIRED');
  const rejected = await workOrder.transitionWorkOrder(wo.id, { action: 'reject', reason: '需求取消，工艺变更' }, ADMIN);
  assert.equal(rejected.toStatus, 'REJECTED');
  // 终态不可再转换
  await rejectsWith(workOrder.transitionWorkOrder(wo.id, { action: 'cancel', reason: 'x' }, ADMIN), 409, 'WORK_ORDER_INVALID_TRANSITION');
  // 拒绝后同一来源可重新生成
  const again = await workOrder.createWorkOrderFromProductionOrder(orderId, {}, ADMIN);
  assert.equal(again.status, 'RELEASE_PENDING');
  // 短关必须填写原因（先走到可短关状态：下达后执行中）
  await workOrder.releaseWorkOrder(again.id, {}, ADMIN);
  const started = await workOrder.transitionWorkOrder(again.id, { action: 'start' }, ADMIN);
  assert.equal(started.toStatus, 'IN_PROGRESS');
  await rejectsWith(workOrder.transitionWorkOrder(again.id, { action: 'short_close' }, ADMIN), 400, 'ACTION_REASON_REQUIRED');
  const shortClosed = await workOrder.transitionWorkOrder(again.id, { action: 'short_close', reason: '客户撤单，剩余数量不再生产' }, ADMIN);
  assert.equal(shortClosed.toStatus, 'SHORT_CLOSED');
  const detail = await workOrder.getWorkOrderDetail(again.id);
  assert.equal(detail.shortCloseReason, '客户撤单，剩余数量不再生产');
  assert.equal(detail.statusLogs.some((log) => log.action === 'short_close' && log.toStatus === 'SHORT_CLOSED'), true);
  // 状态机：暂停/恢复/质量暂停/质量恢复
  const second = await makeFixture({ quantity: 4, stockIn: true });
  const wo2 = await workOrder.createWorkOrderFromProductionOrder(second.orderId, {}, ADMIN);
  await workOrder.releaseWorkOrder(wo2.id, {}, ADMIN);
  await workOrder.transitionWorkOrder(wo2.id, { action: 'start' }, ADMIN);
  const paused = await workOrder.transitionWorkOrder(wo2.id, { action: 'pause' }, ADMIN);
  assert.equal(paused.toStatus, 'PAUSED');
  await rejectsWith(workOrder.transitionWorkOrder(wo2.id, { action: 'pause' }, ADMIN), 409, 'WORK_ORDER_INVALID_TRANSITION');
  const resumed = await workOrder.transitionWorkOrder(wo2.id, { action: 'resume' }, ADMIN);
  assert.equal(resumed.toStatus, 'IN_PROGRESS');
  const held = await workOrder.transitionWorkOrder(wo2.id, { action: 'hold' }, ADMIN);
  assert.equal(held.toStatus, 'QUALITY_HOLD');
  const resolved = await workOrder.transitionWorkOrder(wo2.id, { action: 'resolve' }, ADMIN);
  assert.equal(resolved.toStatus, 'IN_PROGRESS');
});

test('v0.8.2 work order ledger: workbench aggregates and split parent-child relation', async () => {
  const { orderId } = await makeFixture({ quantity: 12, stockIn: true });
  const parent = await workOrder.createWorkOrderFromProductionOrder(orderId, {}, ADMIN);
  // 拆分数量必须小于计划数量
  await rejectsWith(workOrder.splitWorkOrder(parent.id, { quantity: 12 }, ADMIN), 409, 'SPLIT_OVER_QUANTITY');
  const split = await workOrder.splitWorkOrder(parent.id, { quantity: 4 }, ADMIN);
  assert.equal(split.parentWorkOrderId, parent.id);
  assert.equal(split.childWorkOrderNo.startsWith('WO-'), true);
  assert.equal(split.parentRemainingQuantity, 8);
  const childDetail = await workOrder.getWorkOrderDetail(split.childWorkOrderId);
  assert.equal(childDetail.parentWorkOrder.workOrderNo, parent.workOrderNo);
  assert.equal(childDetail.sourceType, 'PRODUCTION_ORDER');
  assert.equal(childDetail.plannedQuantity, 4);
  assert.equal(childDetail.bomSnapshot.lines[0].requiredQuantity, 8);
  const parentDetail = await workOrder.getWorkOrderDetail(parent.id);
  assert.equal(parentDetail.plannedQuantity, 8);
  assert.equal(parentDetail.childWorkOrders.length, 1);
  assert.equal(parentDetail.childWorkOrders[0].workOrderNo, split.childWorkOrderNo);

  const bench = await workOrder.getWorkOrderWorkbench();
  assert.equal(bench.pendingRelease.some((row) => row.id === parent.id || row.id === split.childWorkOrderId), true);
  assert.equal(bench.counts.RELEASE_PENDING >= 2, true);
});
