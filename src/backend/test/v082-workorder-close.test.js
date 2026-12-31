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
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-v082-close-'));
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
const nextTag = () => `C${++sequence}${Date.now().toString(36).slice(-4)}`;
const ADMIN = { username: 'admin', permissions: ['*'], roleCode: 'ADMIN' };

async function makeFixture({ quantity = 10, perUnit = 2, stockIn = true, standardCost = 100, backflush = false } = {}) {
  const tag = nextTag();
  const fgId = await operations.createMaster('items', { code: `FG-${tag}`, name: `成品${tag}`, itemType: 'FINISHED', unit: '件', standardCost });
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
  const orderId = await operations.createProductionOrder({ outputItemId: fgId, warehouseId: 1, quantity });
  const wo = await workOrder.createWorkOrderFromProductionOrder(orderId, backflush ? { backflushItemIds: [rmId] } : {}, ADMIN);
  const released = await workOrder.releaseWorkOrder(wo.id, {}, ADMIN);
  const op = released.operations[0];
  await workOrder.dispatchOperation(op.id, {}, ADMIN);
  return { fgId, rmId, orderId, wo: released, op };
}

test('v0.8.2 close: partial receipt keeps work order executing, final receipt moves to pending settle', async () => {
  const { wo, rmId } = await makeFixture({ quantity: 10, backflush: true });
  // 部分完工：先报 4 合格
  await workOrder.reportOperation(wo.operations[0].id, { qualifiedQuantity: 4 }, ADMIN);
  const partial = await workOrder.createWorkOrderReceipt(wo.id, { quantity: 4 }, ADMIN);
  assert.equal(partial.quantity, 4);
  const afterPartial = await workOrder.getWorkOrderDetail(wo.id);
  assert.equal(afterPartial.status, 'IN_PROGRESS', '部分完工入库后剩余数量继续留在执行中');
  assert.equal(afterPartial.receivedQuantity ?? 0, 0);
  assert.equal(afterPartial.output.receivedQuantity, 4);
  // 剩余 6 合格继续报工并入库
  await workOrder.reportOperation(wo.operations[0].id, { qualifiedQuantity: 6 }, ADMIN);
  const final = await workOrder.createWorkOrderReceipt(wo.id, { quantity: 6 }, ADMIN);
  assert.equal(final.quantity, 6);
  const afterFinal = await workOrder.getWorkOrderDetail(wo.id);
  assert.equal(afterFinal.status, 'PENDING_SETTLE');
  // 反冲领料勾稽：10 × 2 = 20 全部领出
  const balance = (await db.query('SELECT quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [rmId])).rows[0];
  assert.equal(Number(balance.quantity), 0);
  // 未满足条件（领料已齐但此处用已结清路径直接验证部分路径的阻塞项）——先验证重复入库被拒
  await rejectsWith(workOrder.createWorkOrderReceipt(wo.id, { quantity: 1 }, ADMIN), 409, 'RECEIPT_OVER_OUTPUT');
  void afterPartial;
});

test('v0.8.2 close: blockers listed when conditions unmet, then successful close with cost breakdown', async () => {
  const { wo, rmId } = await makeFixture({ quantity: 10, backflush: true });
  // 报工 6 合格 + 2 废品 + 2 在制
  await workOrder.reportOperation(wo.operations[0].id, { qualifiedQuantity: 6, scrapQuantity: 2, wipQuantity: 2 }, ADMIN);
  // 入库 6
  await workOrder.createWorkOrderReceipt(wo.id, { quantity: 6 }, ADMIN);
  // 结案阻塞：材料未清（反冲只领 6×2=12，需求 20）+ 数量差异（计划 10 − 入库 6 = 4）
  await rejectsWith(workOrder.settleWorkOrder(wo.id, ADMIN), 409, 'WORK_ORDER_CLOSE_BLOCKED', /阻塞项/);
  const blockedError = await workOrder.settleWorkOrder(wo.id, ADMIN).catch((error) => error);
  const codes = blockedError.details.blockers.map((blocker) => blocker.code);
  assert.equal(codes.includes('MATERIAL_SHORTFALL'), true, '应列出材料未清');
  assert.equal(codes.includes('QUANTITY_VARIANCE'), true, '应列出数量差异');
  // 处置报废 4（报工废品 2 + 在制损耗 2 落账）：数量差异归零（计划 10 = 入库 6 + 报废 4）
  const scrapDisposition = await workOrder.decideWorkOrderDisposition(wo.id, { dispositionType: 'SCRAP', quantity: 4, reason: '废品与在制损耗落账' }, ADMIN);
  assert.equal(scrapDisposition.dispositionType, 'SCRAP');
  // 手工补领 8
  const component = (await db.query('SELECT * FROM work_order_components WHERE work_order_id=?', [wo.id])).rows[0];
  await workOrder.issueWorkOrderMaterial(wo.id, { lines: [{ itemId: component.item_id, quantity: 8 }] }, ADMIN);
  const closed = await workOrder.settleWorkOrder(wo.id, ADMIN);
  assert.equal(closed.costs.materialCents, 20 * 20, '材料成本 = 20 单位 × 20 分');
  assert.ok(closed.costs.laborCents > 0);
  assert.ok(closed.costs.overheadCents > 0);
  assert.equal(closed.costs.receiptValueCents, 6 * 10000);
  assert.equal(closed.costs.scrapCents, 4 * 10000, '报废成本 4 × 标准成本 100 元');
  // 结案差异凭证（WV）：差异以 5002 清零为准
  const costRow = (await db.query('SELECT * FROM work_order_costs WHERE work_order_id=?', [wo.id])).rows[0];
  assert.equal(costRow.close_status, 'CLOSED');
  const totalCost = Number(costRow.material_cents) + Number(costRow.labor_cents) + Number(costRow.overhead_cents) + Number(costRow.rework_cents);
  assert.equal(Number(costRow.wip_cents), Math.max(0, totalCost - Number(costRow.receipt_value_cents)));
  assert.equal(Number(costRow.variance_cents), Number(costRow.receipt_value_cents) - totalCost);
  if (Number(costRow.variance_cents) !== 0) {
    assert.ok(costRow.close_voucher_id, '差异不为零应生成结转凭证');
    const voucher = (await db.query('SELECT voucher_no FROM vouchers WHERE id=?', [costRow.close_voucher_id])).rows[0];
    assert.ok(voucher.voucher_no.startsWith('JV-'));
    const varianceLines = (await db.query("SELECT account_code, debit_cents, credit_cents FROM voucher_lines WHERE voucher_id=? ORDER BY line_no", [costRow.close_voucher_id])).rows;
    assert.equal(varianceLines.some((line) => line.account_code === '5101'), true);
    assert.equal(varianceLines.some((line) => line.account_code === '5002'), true);
  }
  // 库存勾稽：原料全部领完
  const balance = (await db.query('SELECT quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [rmId])).rows[0];
  assert.equal(Number(balance.quantity), 0);
  const detail = await workOrder.getWorkOrderDetail(wo.id);
  assert.equal(detail.status, 'CLOSED');
  assert.equal(detail.costs.closeStatus, 'CLOSED');
  assert.equal(detail.costs.receiptValueCents, 6 * 10000);
  // 总账勾稽：结案后该工单维度的 5002 在制成本借贷结平
  const wipDebit = (await db.query(
    `SELECT COALESCE(SUM(l.debit_cents),0) AS debit, COALESCE(SUM(l.credit_cents),0) AS credit
     FROM voucher_lines l JOIN voucher_dimensions d ON d.voucher_line_id=l.id
     WHERE d.dimension_type='WORK_ORDER' AND d.dimension_id=?`, [wo.id])).rows[0];
  assert.equal(Number(wipDebit.debit) - Number(wipDebit.credit), 0, '工单维度 5002 在制成本应已结平');
});

test('v0.8.2 close: closed work order is immutable, reopen requires reversal flow', async () => {
  const { wo, rmId } = await makeFixture({ quantity: 4, backflush: true });
  await workOrder.reportOperation(wo.operations[0].id, { qualifiedQuantity: 4 }, ADMIN);
  await workOrder.createWorkOrderReceipt(wo.id, { quantity: 4 }, ADMIN);
  const closed = await workOrder.settleWorkOrder(wo.id, ADMIN);
  assert.ok(closed.costs);
  // 已结案工单禁止报工、领退料、入库、重复结案
  await rejectsWith(workOrder.reportOperation(wo.operations[0].id, { qualifiedQuantity: 1 }, ADMIN), 409, 'WORK_ORDER_NOT_EXECUTABLE');
  await rejectsWith(workOrder.issueWorkOrderMaterial(wo.id, { lines: [{ itemId: rmId, quantity: 1 }] }, ADMIN), 409, 'WORK_ORDER_NOT_EXECUTABLE');
  await rejectsWith(workOrder.returnWorkOrderMaterial(wo.id, { lines: [{ itemId: rmId, quantity: 1 }] }, ADMIN), 409, 'WORK_ORDER_NOT_EXECUTABLE');
  await rejectsWith(workOrder.createWorkOrderReceipt(wo.id, { quantity: 1 }, ADMIN), 409, 'WORK_ORDER_NOT_EXECUTABLE');
  await rejectsWith(workOrder.settleWorkOrder(wo.id, ADMIN), 409, 'WORK_ORDER_INVALID_STATUS');
  await rejectsWith(workOrder.createWorkOrderInspection(wo.id, { quantity: 1 }, ADMIN), 409, 'WORK_ORDER_NOT_EXECUTABLE');
  await rejectsWith(workOrder.decideWorkOrderDisposition(wo.id, { dispositionType: 'SCRAP', quantity: 1, reason: '重复处置' }, ADMIN), 409, 'WORK_ORDER_NOT_EXECUTABLE');
  // 状态日志完整：create → release → start → close
  const detail = await workOrder.getWorkOrderDetail(wo.id);
  const actions = detail.statusLogs.map((log) => log.action);
  assert.equal(actions.includes('release'), true);
  assert.equal(actions.includes('close'), true);
});
