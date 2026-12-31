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
let quality;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-v082-release-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  workOrder = await import('../src/work-order.js');
  quality = await import('../src/quality.js');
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
const nextTag = () => `R${++sequence}${Date.now().toString(36).slice(-4)}`;
const ADMIN = { username: 'admin', permissions: ['*'], roleCode: 'ADMIN' };

async function makeFixture({ quantity = 10, perUnit = 2, operationsCount = 1, stockIn = true, standardCost = 100, inspectionRequired = false, minutesPerUnit = 30 } = {}) {
  const tag = nextTag();
  const fgId = await operations.createMaster('items', { code: `FG-${tag}`, name: `成品${tag}`, itemType: 'FINISHED', unit: '件', standardCost, inspectionRequired });
  const rmId = await operations.createMaster('items', { code: `RM-${tag}A`, name: `原料${tag}`, itemType: 'RAW', unit: 'kg', standardCost: 20, leadTimeDays: 3 });
  await operations.createMaster('boms', { code: `BOM-${tag}`, outputItemId: fgId, lines: [{ itemId: rmId, quantityPerUnit: perUnit }] });
  for (let index = 1; index <= operationsCount; index += 1) {
    await db.query(
      `INSERT INTO product_routings (output_item_id, operation_code, operation_name, work_center_id, sequence_no, standard_minutes_per_unit, inspection_required, active_flag, created_at, updated_at)
       VALUES (?, ?, ?, (SELECT id FROM work_centers WHERE work_center_code='WC-ASM'), ?, ?, 0, 1, datetime('now'), datetime('now'))`,
      [fgId, `OP-${index * 10}`, `工序${index * 10}`, index * 10, minutesPerUnit],
    );
  }
  if (stockIn) {
    await operations.adjustInventory({ itemId: rmId, warehouseId: 1, direction: 'IN', quantity: quantity * perUnit, unitCost: 0.2, reason: '工单测试备料' });
  }
  const orderId = await operations.createProductionOrder({ outputItemId: fgId, warehouseId: 1, quantity });
  return { fgId, rmId, orderId };
}

test('v0.8.2 work order release: readiness blockers for shortage, invalid dates, approval, quality plan and capacity', async () => {
  // 缺料：未备料 → MATERIAL_SHORTAGE，含缺少数与预计可用日期
  const shortage = await makeFixture({ quantity: 10, stockIn: false });
  const woShort = await workOrder.createWorkOrderFromProductionOrder(shortage.orderId, {}, ADMIN);
  const readiness = await workOrder.workOrderReadiness(woShort.id);
  assert.equal(readiness.ready, false);
  const materialBlocker = readiness.blockers.find((blocker) => blocker.code === 'MATERIAL_SHORTAGE');
  assert.ok(materialBlocker, '应有缺料阻塞项');
  assert.equal(materialBlocker.shortQuantity, 20);
  assert.ok(materialBlocker.expectedAvailableDate, '应给出预计可用日期');

  // 审批未完成 → APPROVAL_PENDING
  await db.query("UPDATE production_orders SET approval_status='PENDING' WHERE id=?", [shortage.orderId]);
  const pendingReadiness = await workOrder.workOrderReadiness(woShort.id);
  assert.equal(pendingReadiness.blockers.some((blocker) => blocker.code === 'APPROVAL_PENDING'), true);
  await db.query("UPDATE production_orders SET approval_status='NONE' WHERE id=?", [shortage.orderId]);

  // 质量计划缺失 → QUALITY_PLAN_MISSING；补计划后消除
  const qualityItem = await makeFixture({ quantity: 4, stockIn: true, inspectionRequired: true });
  const woQuality = await workOrder.createWorkOrderFromProductionOrder(qualityItem.orderId, {}, ADMIN);
  const qualityReadiness = await workOrder.workOrderReadiness(woQuality.id);
  assert.equal(qualityReadiness.blockers.some((blocker) => blocker.code === 'QUALITY_PLAN_MISSING'), true);
  await quality.createInspectionPlan({ planCode: `IP-${nextTag()}`, planName: '工单完工检验', itemId: qualityItem.fgId, characteristics: [{ code: 'DIM', name: '尺寸', lowerLimit: 1, upperLimit: 10, sampleSize: 1, acceptNumber: 0 }] });
  const afterPlan = await workOrder.workOrderReadiness(woQuality.id);
  assert.equal(afterPlan.blockers.some((blocker) => blocker.code === 'QUALITY_PLAN_MISSING'), false);

  // 产能不足：单件 2000 分钟 × 10 件 = 20000 分钟 > 480 × 7 天
  const capacity = await makeFixture({ quantity: 10, stockIn: true, minutesPerUnit: 2000 });
  const woCapacity = await workOrder.createWorkOrderFromProductionOrder(capacity.orderId, {}, ADMIN);
  const capacityReadiness = await workOrder.workOrderReadiness(woCapacity.id);
  assert.equal(capacityReadiness.blockers.some((blocker) => blocker.code === 'CAPACITY_SHORT'), true);

  // 日期不合法：开始晚于结束 → 创建即拒绝
  const dateOrder = await makeFixture({ quantity: 4, stockIn: true });
  await rejectsWith(
    workOrder.createWorkOrderFromProductionOrder(dateOrder.orderId, { plannedStartDate: '2027-01-10', plannedEndDate: '2027-01-05' }, ADMIN),
    400, 'INVALID_DATE_RANGE',
  );
});

test('v0.8.2 work order release: blocked release, forced release audit and operation generation', async () => {
  const { orderId } = await makeFixture({ quantity: 8, stockIn: false, operationsCount: 2 });
  const wo = await workOrder.createWorkOrderFromProductionOrder(orderId, {}, ADMIN);
  // 未通过齐套检查不能下达
  await rejectsWith(workOrder.releaseWorkOrder(wo.id, {}, ADMIN), 409, 'WORK_ORDER_NOT_READY', /下达检查/);
  // 强制下达必须填写理由
  await rejectsWith(workOrder.releaseWorkOrder(wo.id, { force: true }, ADMIN), 400, 'RELEASE_REASON_REQUIRED');
  const released = await workOrder.releaseWorkOrder(wo.id, { force: true, reason: '客户急单，缺料部分由外购补足' }, ADMIN);
  assert.equal(released.status, 'RELEASED');
  assert.equal(released.releaseForceFlag, 1);
  assert.equal(released.operations.length, 2);
  assert.equal(released.operations[0].status, 'PENDING');
  assert.equal(released.operations[0].plannedMinutes, 8 * 30);
  assert.equal(released.statusLogs.some((log) => log.action === 'release' && log.forceFlag === 1 && /急单/.test(log.reason ?? '')), true, '强制下达应保留审计记录');

  // 重复下达拒绝
  await rejectsWith(workOrder.releaseWorkOrder(wo.id, {}, ADMIN), 409, 'WORK_ORDER_INVALID_STATUS');
  const readiness = await workOrder.workOrderReadiness(wo.id);
  assert.equal(readiness.blockers.some((blocker) => blocker.code === 'MATERIAL_SHORTAGE'), true);
});

test('v0.8.2 work order release: normal release passes readiness and generates operations', async () => {
  const { orderId } = await makeFixture({ quantity: 5, stockIn: true, operationsCount: 3 });
  const wo = await workOrder.createWorkOrderFromProductionOrder(orderId, { plannedStartDate: '2026-12-31', plannedEndDate: '2027-01-03' }, ADMIN);
  const before = await workOrder.workOrderReadiness(wo.id);
  assert.equal(before.ready, true, `齐套检查应通过：${JSON.stringify(before.blockers)}`);
  const released = await workOrder.releaseWorkOrder(wo.id, {}, ADMIN);
  assert.equal(released.status, 'RELEASED');
  assert.equal(released.releaseForceFlag, 0);
  assert.equal(released.operations.length, 3);
  assert.equal(released.operations.map((op) => op.sequenceNo).join(','), '10,20,30');
  assert.equal(released.releasedBy, 'admin');
  assert.ok(released.releasedAt);
  const checkResultLog = released.statusLogs.find((log) => log.action === 'release');
  assert.ok(checkResultLog.checkResult, '下达应记录检查结果');
});
