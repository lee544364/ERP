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
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-v082-quality-'));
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
const nextTag = () => `Q${++sequence}${Date.now().toString(36).slice(-4)}`;
const ADMIN = { username: 'admin', permissions: ['*'], roleCode: 'ADMIN' };

async function makeFixture({ quantity = 10, perUnit = 2, stockIn = true, standardCost = 100, inspectionRequired = true, backflush = false } = {}) {
  const tag = nextTag();
  const fgId = await operations.createMaster('items', { code: `FG-${tag}`, name: `成品${tag}`, itemType: 'FINISHED', unit: '件', standardCost, inspectionRequired });
  const rmId = await operations.createMaster('items', { code: `RM-${tag}A`, name: `原料${tag}`, itemType: 'RAW', unit: 'kg', standardCost: 20 });
  await operations.createMaster('boms', { code: `BOM-${tag}`, outputItemId: fgId, lines: [{ itemId: rmId, quantityPerUnit: perUnit }] });
  await db.query(
    `INSERT INTO product_routings (output_item_id, operation_code, operation_name, work_center_id, sequence_no, standard_minutes_per_unit, inspection_required, active_flag, created_at, updated_at)
     VALUES (?, 'OP-10', '加工', (SELECT id FROM work_centers WHERE work_center_code='WC-ASM'), 10, 30, 0, 1, datetime('now'), datetime('now'))`,
    [fgId],
  );
  if (stockIn) {
    await operations.adjustInventory({ itemId: rmId, warehouseId: 1, direction: 'IN', quantity: quantity * perUnit, unitCost: 0.2, reason: '工单测试备料' });
  }
  await quality.createInspectionPlan({ planCode: `IP-${tag}`, planName: '工单完工检验', itemId: fgId, characteristics: [{ code: 'DIM', name: '尺寸', lowerLimit: 1, upperLimit: 10, sampleSize: 1, acceptNumber: 0 }] });
  const orderId = await operations.createProductionOrder({ outputItemId: fgId, warehouseId: 1, quantity });
  const wo = await workOrder.createWorkOrderFromProductionOrder(orderId, backflush ? { backflushItemIds: [rmId] } : {}, ADMIN);
  const released = await workOrder.releaseWorkOrder(wo.id, {}, ADMIN);
  const op = released.operations[0];
  await workOrder.dispatchOperation(op.id, {}, ADMIN);
  return { fgId, rmId, orderId, wo: released, op };
}

async function fullyReported({ quantity = 10, perUnit = 2, standardCost = 100, backflush = true } = {}) {
  const fixture = await makeFixture({ quantity, perUnit, standardCost, backflush });
  const report = await workOrder.reportOperation(fixture.op.id, { qualifiedQuantity: quantity }, ADMIN);
  return { ...fixture, report };
}

test('v0.8.2 quality: inspection lot creation, disposal types and reason validation', async () => {
  const { wo, op, fgId } = await fullyReported({ quantity: 10 });
  // 无效处置类型 / 缺少原因
  await rejectsWith(workOrder.decideWorkOrderDisposition(wo.id, { dispositionType: 'GIVE_UP', quantity: 1, reason: '试试' }, ADMIN), 400, 'INVALID_DISPOSITION_TYPE');
  await rejectsWith(workOrder.decideWorkOrderDisposition(wo.id, { dispositionType: 'SCRAP', quantity: 1 }, ADMIN), 400, 'DISPOSITION_REASON_REQUIRED');
  // 检验批不属于工单
  await rejectsWith(workOrder.decideWorkOrderDisposition(wo.id, { dispositionType: 'SCRAP', quantity: 1, reason: '报废', lotId: 999999 }, ADMIN), 400, 'LOT_NOT_IN_WORK_ORDER');
  // 创建检验批（关联工单）
  const lot = await workOrder.createWorkOrderInspection(wo.id, { quantity: 10, operationId: op.id }, ADMIN);
  assert.ok(lot.lotNo);
  assert.equal(lot.planVersion >= 1, true);
  // 不合格数量不得混入合格入库：报废处置 4
  const scrap = await workOrder.decideWorkOrderDisposition(wo.id, { dispositionType: 'SCRAP', quantity: 4, reason: '尺寸超差报废', lotId: lot.lotId }, ADMIN);
  assert.equal(scrap.dispositionType, 'SCRAP');
  assert.equal(scrap.quantity, 4);
  const costs = (await db.query('SELECT scrap_cents FROM work_order_costs WHERE work_order_id=?', [wo.id])).rows[0];
  assert.equal(Number(costs.scrap_cents), 4 * 10000, '报废数量应同步影响成本（4 × 标准成本 100 元）');
  // 剩余可入库 = 10 合格 − 4 报废 = 6
  await rejectsWith(workOrder.createWorkOrderReceipt(wo.id, { quantity: 7 }, ADMIN), 409, 'RECEIPT_OVER_OUTPUT');
  const receipt = await workOrder.createWorkOrderReceipt(wo.id, { quantity: 6 }, ADMIN);
  assert.equal(receipt.quantity, 6);
  assert.ok(fgId);
  const detail = await workOrder.getWorkOrderDetail(wo.id);
  assert.equal(detail.receipts.length, 1);
  assert.equal(detail.receipts[0].stockStatus, 'QUALITY', '检验要求物料按质检库存入库');
  assert.equal(detail.dispositions.some((row) => row.dispositionType === 'SCRAP' && row.lotNo === lot.lotNo), true, '处置可追溯到检验批');
  assert.equal(detail.inspectionLots.length, 1);
});

test('v0.8.2 quality: rework creates child work order and keeps history', async () => {
  const { wo } = await fullyReported({ quantity: 8 });
  const rework = await workOrder.decideWorkOrderDisposition(wo.id, { dispositionType: 'REWORK', quantity: 3, reason: '表面处理不良返工' }, ADMIN);
  assert.ok(rework.reworkWorkOrderId);
  assert.equal(rework.reworkWorkOrderNo.startsWith('WO-'), true);
  const child = await workOrder.getWorkOrderDetail(rework.reworkWorkOrderId);
  assert.equal(child.sourceType, 'REWORK');
  assert.equal(child.parentWorkOrder.workOrderNo, wo.workOrderNo);
  assert.equal(child.status, 'RELEASE_PENDING');
  assert.equal(child.plannedQuantity, 3);
  assert.equal(child.bomSnapshot.lines[0].requiredQuantity, 6);
  const parent = await workOrder.getWorkOrderDetail(wo.id);
  assert.equal(parent.childWorkOrders.length, 1);
  assert.equal(parent.childWorkOrders[0].sourceType, 'REWORK');
  assert.equal(parent.dispositions[0].reworkWorkOrderNo, rework.reworkWorkOrderNo);
  // 返工历史保留：父工单处置与子工单均可追溯
  const childLogs = child.statusLogs;
  assert.equal(childLogs.some((log) => log.action === 'create' && /返工/.test(log.reason ?? '')), true);
});

test('v0.8.2 quality: concession allows receipt of rejected quantity, hold blocks reporting', async () => {
  const { wo, op } = await fullyReported({ quantity: 6 });
  // 让步接收 2：原本不合格的数量经批准后可入库
  const concession = await workOrder.decideWorkOrderDisposition(wo.id, { dispositionType: 'CONCESSION', quantity: 2, reason: '客户特采' }, ADMIN);
  assert.equal(concession.dispositionType, 'CONCESSION');
  const receipt = await workOrder.createWorkOrderReceipt(wo.id, { quantity: 6 }, ADMIN);
  assert.equal(receipt.quantity, 6, '6 合格 + 2 让步 − 0 报废 = 8 可入库，本次先入 6');
  // 质量暂停阻塞报工
  const scrap = await workOrder.decideWorkOrderDisposition(wo.id, { dispositionType: 'SCRAP', quantity: 1, reason: '临时报废', holdWorkOrder: true }, ADMIN);
  assert.equal(scrap.workOrderStatus, 'QUALITY_HOLD');
  const opAgain = (await workOrder.getWorkOrderDetail(wo.id)).operations[0];
  void opAgain;
  const newWo = await makeFixture({ quantity: 4 });
  await workOrder.reportOperation(newWo.op.id, { qualifiedQuantity: 2 }, ADMIN);
  await workOrder.decideWorkOrderDisposition(newWo.wo.id, { dispositionType: 'SCRAP', quantity: 1, reason: '暂停验证', holdWorkOrder: true }, ADMIN);
  const heldDetail = await workOrder.getWorkOrderDetail(newWo.wo.id);
  assert.equal(heldDetail.status, 'QUALITY_HOLD');
  await rejectsWith(workOrder.reportOperation(heldDetail.operations[0].id, { qualifiedQuantity: 1 }, ADMIN), 409, 'WORK_ORDER_QUALITY_HOLD');
  // 质量恢复后可继续报工
  await workOrder.transitionWorkOrder(newWo.wo.id, { action: 'resolve' }, ADMIN);
  const resumed = await workOrder.reportOperation(heldDetail.operations[0].id, { qualifiedQuantity: 1, wipQuantity: 1 }, ADMIN);
  assert.equal(resumed.duplicate, false);
  void concession;
  void receipt;
  void op;
});
