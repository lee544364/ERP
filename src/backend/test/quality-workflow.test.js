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
let quality;
let sales;

const today = () => new Date().toISOString().slice(0, 10);
const addDays = (value, days) => {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-quality-flow-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  quality = await import('../src/quality.js');
  sales = await import('../src/sales.js');
  await initializeDatabase();
});

after(async () => {
  await closeDatabase();
  await rm(temporaryDirectory, { recursive: true, force: true });
});

async function createFinishedItem(code, standardCost = 10) {
  return operations.createMaster('items', { code, name: `成品${code}`, itemType: 'FINISHED', unit: '件', standardCost });
}

async function createWarehouse(code) {
  return operations.createMaster('warehouses', { code, name: `仓库${code}` });
}

async function createCustomer(code) {
  return operations.createMaster('customers', { code, name: `客户${code}`, creditLimit: 0, paymentDays: 30 });
}

async function receiveNewLot(itemId, warehouseId, quantity, unitPrice) {
  const orderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, lines: [{ itemId, quantity, unitPrice }] });
  const result = await operations.receivePurchaseOrder(orderId);
  assert.equal(result.inspectionLots.length, 1);
  const lotId = result.inspectionLots[0].lotId;
  const detail = await quality.getInspectionLot(lotId);
  return { orderId, lotId, detail };
}

test('inspection plan versions enforce effective date ordering and select the plan effective on a date', async () => {
  const itemId = await createFinishedItem('FG-VER', 10);
  const planV1 = await quality.createInspectionPlan({
    planCode: 'IP-VER-1', planName: '版本一', itemId, effectiveFrom: addDays(today(), -5),
    characteristics: [{ code: 'DIM', name: '尺寸', lowerLimit: 9, upperLimit: 11, sampleSize: 1 }],
  });
  assert.equal(planV1.version, 1);
  assert.equal(planV1.effectiveFrom, addDays(today(), -5));

  const planV2 = await quality.createInspectionPlan({
    planCode: 'IP-VER-2', planName: '版本二', itemId, effectiveFrom: today(),
    characteristics: [{ code: 'DIM', name: '尺寸', lowerLimit: 9.5, upperLimit: 10.5, sampleSize: 2 }],
  });
  assert.equal(planV2.version, 2);
  const v1After = (await db.query('SELECT effective_to FROM inspection_plans WHERE id=?', [planV1.id])).rows[0];
  assert.equal(v1After.effective_to, addDays(today(), -1));
  let plans = await quality.listInspectionPlans();
  assert.equal(plans.find((plan) => Number(plan.id) === Number(planV1.id)).is_current, false);
  assert.equal(plans.find((plan) => Number(plan.id) === Number(planV2.id)).is_current, true);

  await assert.rejects(quality.createInspectionPlan({
    planCode: 'IP-VER-OLD', planName: '早于当前版本', itemId, effectiveFrom: addDays(today(), -1),
    characteristics: [{ code: 'DIM', name: '尺寸', lowerLimit: 9, upperLimit: 11, sampleSize: 1 }],
  }), /不能早于当前版本/);

  // A later version with the same effective date is allowed and becomes the effective one.
  const planV3 = await quality.createInspectionPlan({
    planCode: 'IP-VER-3', planName: '版本三', itemId, effectiveFrom: today(),
    characteristics: [{ code: 'DIM', name: '尺寸', lowerLimit: 9, upperLimit: 11, sampleSize: 1 }],
  });
  assert.equal(planV3.version, 3);
  const effectiveToday = await quality.findEffectivePlan(db, itemId, today());
  assert.equal(Number(effectiveToday.id), Number(planV3.id));

  const futureDate = addDays(today(), 5);
  const planV4 = await quality.createInspectionPlan({
    planCode: 'IP-VER-4', planName: '未来版本', itemId, effectiveFrom: futureDate,
    characteristics: [{ code: 'DIM', name: '尺寸', lowerLimit: 9, upperLimit: 11, sampleSize: 1 }],
  });
  assert.equal(planV4.version, 4);
  const v3After = (await db.query('SELECT effective_to FROM inspection_plans WHERE id=?', [planV3.id])).rows[0];
  assert.equal(v3After.effective_to, addDays(futureDate, -1));
  assert.equal(Number((await quality.findEffectivePlan(db, itemId, today())).id), Number(planV3.id));
  assert.equal(Number((await quality.findEffectivePlan(db, itemId, futureDate)).id), Number(planV4.id));
  plans = await quality.listInspectionPlans();
  assert.equal(plans.find((plan) => Number(plan.id) === Number(planV3.id)).is_current, true);
  assert.equal(plans.find((plan) => Number(plan.id) === Number(planV4.id)).is_current, false);

  const otherItem = await createFinishedItem('FG-VER-OTHER', 10);
  await assert.rejects(quality.createInspectionPlan({
    planCode: 'IP-VER-1', planName: '重复编码', itemId: otherItem, effectiveFrom: today(),
    characteristics: [{ code: 'DIM', name: '尺寸', lowerLimit: 9, upperLimit: 11 }],
  }), /已存在/);
  await assert.rejects(quality.createInspectionPlan({
    planCode: 'IP-VER-BAD', planName: '失效早于生效', itemId: otherItem, effectiveFrom: today(), effectiveTo: addDays(today(), -1),
    characteristics: [{ code: 'DIM', name: '尺寸', lowerLimit: 9, upperLimit: 11 }],
  }), /不能早于生效日期/);
});

test('percentage sampling derives sample size, Ac accepts limited failures, and review is required before decision', async () => {
  const itemId = await createFinishedItem('FG-PCT', 10);
  const plan = await quality.createInspectionPlan({
    planCode: 'IP-PCT', planName: '比例抽样计划', itemId, effectiveFrom: today(),
    samplingPlan: 'PERCENT', samplePercent: 20, reviewRequired: true,
    characteristics: [{ code: 'DIM', name: '尺寸', lowerLimit: 9, upperLimit: 11, sampleSize: 5, acceptNumber: 1 }],
  });
  assert.equal(plan.samplingPlan, 'PERCENT');
  assert.equal(plan.reviewRequired, true);

  const { lotId, detail } = await receiveNewLot(itemId, 1, 10, 12);
  assert.equal(detail.plan_version, 1);
  assert.equal(detail.sampling_plan, 'PERCENT');
  assert.equal(Number(detail.sample_percent), 20);
  assert.equal(Number(detail.required_sample_count), 2);
  assert.equal(Number(detail.characteristics[0].sample_size), 2);
  assert.equal(Number(detail.characteristics[0].accept_number), 1);
  const characteristicId = Number(detail.characteristics[0].id);

  await assert.rejects(quality.recordInspectionResult(lotId, { characteristicId, sampleNo: 3, measuredValue: 10 }), /样本编号必须在 1 到 2 之间/);
  const first = await quality.recordInspectionResult(lotId, { characteristicId, sampleNo: 1, measuredValue: 12 });
  assert.equal(first.resultStatus, 'FAIL');
  assert.equal(first.lotStatus, 'RESULTS_PENDING');
  assert.equal(first.recordedSamples, 1);
  assert.equal(first.requiredSamples, 2);
  assert.equal(first.failedCount, 1);
  assert.equal(first.failedCharacteristicCount, 0, '1 个不合格样本仍在接收数 Ac=1 范围内');
  await assert.rejects(quality.decideInspectionLot(lotId, { decision: 'ACCEPT' }), /录入完整/);
  await assert.rejects(quality.reviewInspectionResults(lotId, { reviewer: '质量主管' }), /录入完整/);

  const second = await quality.recordInspectionResult(lotId, { characteristicId, sampleNo: 2, measuredValue: 10 });
  assert.equal(second.resultStatus, 'PASS');
  assert.equal(second.lotStatus, 'UD_PENDING');
  assert.equal(second.failedCount, 1);
  assert.equal(second.failedCharacteristicCount, 0);
  const completed = await quality.getInspectionLot(lotId);
  assert.equal(completed.characteristics[0].resultStatus, 'PASS');
  assert.equal(Number(completed.failed_characteristic_count), 0);

  await assert.rejects(quality.decideInspectionLot(lotId, { decision: 'ACCEPT' }), /结果复核/);
  const review = await quality.reviewInspectionResults(lotId, { reviewer: '质量主管', remark: '让步接收评审通过' });
  assert.equal(review.reviewed, true);
  const decided = await quality.decideInspectionLot(lotId, { decision: 'ACCEPT', reason: 'Ac=1 范围内让步接收' });
  assert.equal(decided.status, 'ACCEPTED');
  const balance = (await db.query('SELECT quantity, quality_quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [itemId])).rows[0];
  assert.equal(Number(balance.quantity), 10);
  assert.equal(Number(balance.quality_quantity), 0);
});

test('failed characteristic beyond Ac blocks acceptance and rejection creates a supplier NCR', async () => {
  const itemId = await createFinishedItem('FG-REJ', 10);
  await quality.createInspectionPlan({
    planCode: 'IP-REJ', planName: '拒收计划', itemId, effectiveFrom: today(),
    characteristics: [{ code: 'DIM', name: '尺寸', lowerLimit: 9, upperLimit: 11, sampleSize: 1, acceptNumber: 0 }],
  });
  const { lotId, detail } = await receiveNewLot(itemId, 1, 5, 12);
  const characteristicId = Number(detail.characteristics[0].id);
  const result = await quality.recordInspectionResult(lotId, { characteristicId, measuredValue: 15 });
  assert.equal(result.resultStatus, 'FAIL');
  assert.equal(result.failedCharacteristicCount, 1);
  await assert.rejects(quality.decideInspectionLot(lotId, { decision: 'ACCEPT' }), /存在不合格检验样本/);
  const rejected = await quality.decideInspectionLot(lotId, { decision: 'REJECT', reason: '尺寸超差，隔离退货' });
  assert.equal(rejected.status, 'REJECTED');
  assert.ok(rejected.ncrNo?.startsWith('NCR-'));
  const ncr = (await db.query('SELECT * FROM quality_nonconformances WHERE ncr_no=?', [rejected.ncrNo])).rows[0];
  assert.equal(Number(ncr.supplier_id), 1);
  assert.equal(ncr.disposition, 'RETURN_SUPPLIER');
  assert.equal(ncr.severity, 'MAJOR');
  assert.equal(ncr.status, 'OPEN');
  const listed = await quality.listNonconformances();
  const listedNcr = listed.find((row) => Number(row.id) === Number(ncr.id));
  assert.equal(Number(listedNcr.supplier_id), 1);
  assert.ok(listedNcr.supplier_code);
  assert.equal(Number(listedNcr.capa_count), 0);
});

test('NCR containment to closure workflow enforces verification before closing', async () => {
  const itemId = await createFinishedItem('FG-NCR', 10);
  await quality.createInspectionPlan({
    planCode: 'IP-NCR', planName: 'NCR 计划', itemId, effectiveFrom: today(),
    characteristics: [{ code: 'DIM', name: '尺寸', lowerLimit: 9, upperLimit: 11, sampleSize: 1 }],
  });
  const { lotId, detail } = await receiveNewLot(itemId, 1, 4, 10);
  await quality.recordInspectionResult(lotId, { characteristicId: Number(detail.characteristics[0].id), measuredValue: 20 });
  const rejected = await quality.decideInspectionLot(lotId, { decision: 'REJECT', reason: '尺寸超差' });
  const ncrId = Number((await db.query('SELECT id FROM quality_nonconformances WHERE ncr_no=?', [rejected.ncrNo])).rows[0].id);

  const contained = await quality.updateNonconformance(ncrId, { containment: '库存隔离并通知供应商' });
  assert.equal(contained.status, 'CONTAINED');
  await assert.rejects(quality.verifyNonconformance(ncrId, { verificationResult: '无依据' }), /需先完成/);
  const analyzed = await quality.updateNonconformance(ncrId, { rootCause: '供应商热处理温度失控', owner: '供应商质量工程师', dueDate: addDays(today(), 7) });
  assert.equal(analyzed.status, 'ROOT_CAUSE_ANALYZED');
  const planned = await quality.updateNonconformance(ncrId, { correctiveAction: '供应商增加硬度全检', preventiveAction: '加严来料抽检频次' });
  assert.equal(planned.status, 'ACTION_PLANNED');
  await assert.rejects(quality.closeNonconformance(ncrId), /需先通过效果验证/);

  const ineffective = await quality.verifyNonconformance(ncrId, { effective: false, verificationResult: '连续两批仍出现超差' });
  assert.equal(ineffective.status, 'ACTION_PLANNED');
  const verified = await quality.verifyNonconformance(ncrId, { effective: true, verificationResult: '连续三批检验合格' });
  assert.equal(verified.status, 'VERIFIED');
  const unchanged = await quality.updateNonconformance(ncrId, { rootCause: '供应商热处理温度失控' });
  assert.equal(unchanged.status, 'VERIFIED', '内容未变化时保持已验证状态');
  const changed = await quality.updateNonconformance(ncrId, { correctiveAction: '供应商增加硬度全检并提交首件报告' });
  assert.equal(changed.status, 'ACTION_PLANNED');
  assert.equal(changed.verificationResult, null);
  await quality.verifyNonconformance(ncrId, { effective: true, verificationResult: '更新措施后验证有效' });

  const closed = await quality.closeNonconformance(ncrId, { note: '纳入供应商年度评审' });
  assert.equal(closed.status, 'CLOSED');
  await assert.rejects(quality.updateNonconformance(ncrId, { owner: '他人' }), /已关闭/);
  await assert.rejects(quality.verifyNonconformance(ncrId, { verificationResult: '重复验证' }), /已关闭/);
  await assert.rejects(quality.closeNonconformance(ncrId), /已关闭/);
});

test('CAPA tracks actions, blocks verification until all actions complete, and enforces status locks', async () => {
  const itemId = await createFinishedItem('FG-CAPA', 10);
  await quality.createInspectionPlan({
    planCode: 'IP-CAPA', planName: 'CAPA 计划', itemId, effectiveFrom: today(),
    characteristics: [{ code: 'DIM', name: '尺寸', lowerLimit: 9, upperLimit: 11, sampleSize: 1 }],
  });
  const { lotId, detail } = await receiveNewLot(itemId, 1, 6, 10);
  await quality.recordInspectionResult(lotId, { characteristicId: Number(detail.characteristics[0].id), measuredValue: 20 });
  const rejected = await quality.decideInspectionLot(lotId, { decision: 'REJECT', reason: '尺寸超差' });
  const ncrId = Number((await db.query('SELECT id FROM quality_nonconformances WHERE ncr_no=?', [rejected.ncrNo])).rows[0].id);

  await assert.rejects(quality.createCapa({ ncrId: 999999, capaType: 'CORRECTIVE', title: '无效关联' }), /不存在/);
  const capa = await quality.createCapa({
    ncrId, capaType: 'CORRECTIVE', title: '尺寸超差纠正措施', owner: '质量经理', dueDate: addDays(today(), -1),
    actions: [{ description: '更新检验作业指导书', responsible: '质量工程师' }],
  });
  assert.ok(capa.capaNo.startsWith('CAPA-'));
  assert.equal(capa.status, 'IN_PROGRESS');
  const listed = await quality.listCapas({ ncrId });
  const row = listed.find((item) => Number(item.id) === Number(capa.id));
  assert.equal(row.overdue, true);
  assert.equal(row.action_count, 1);
  assert.equal(row.completed_action_count, 0);
  const action1 = await quality.addCapaAction(capa.id, { description: '增加首件检验', responsible: '生产主管' });
  await quality.completeCapaAction(action1.id, { evidence: '首件检验记录已执行一周' });
  await assert.rejects(quality.verifyCapa(capa.id, { effectivenessCheck: '未完成' }), /仍有 1 条行动项未完成/);

  const firstActionId = Number((await db.query('SELECT id FROM quality_capa_actions WHERE capa_id=? ORDER BY id LIMIT 1', [capa.id])).rows[0].id);
  const done = await quality.completeCapaAction(firstActionId, { evidence: 'WI-2026-01 已发布' });
  assert.equal(done.status, 'DONE');
  await assert.rejects(quality.completeCapaAction(firstActionId, { evidence: '重复完成' }), /已完成/);
  const verified = await quality.verifyCapa(capa.id, { effectivenessCheck: '连续三批全检合格' });
  assert.equal(verified.status, 'VERIFIED');
  await assert.rejects(quality.addCapaAction(capa.id, { description: '追加行动' }), /不能新增行动项/);
  await assert.rejects(quality.completeCapaAction(action1.id, { evidence: '再次完成' }), /已完成|不能完成行动项/);
  const closed = await quality.closeCapa(capa.id, { note: '纳入管理评审' });
  assert.equal(closed.status, 'CLOSED');
  await assert.rejects(quality.closeCapa(capa.id), /已关闭/);
  await assert.rejects(quality.verifyCapa(capa.id, { effectivenessCheck: '重复验证' }), /已关闭/);
  const closedList = await quality.listCapas({ status: 'CLOSED' });
  const closedRow = closedList.find((item) => Number(item.id) === Number(capa.id));
  assert.equal(closedRow.overdue, false);
  assert.equal(closedRow.action_count, 2);
  assert.equal(closedRow.completed_action_count, 2);

  const preventive = await quality.createCapa({ ncrId, capaType: 'PREVENTIVE', title: '预防措施无行动项' });
  assert.equal(preventive.status, 'OPEN');
  await assert.rejects(quality.verifyCapa(preventive.id, { effectivenessCheck: '无效' }), /至少需要一条行动项/);
  const preventiveAction = await quality.addCapaAction(preventive.id, { description: '更新供应商准入标准' });
  await quality.completeCapaAction(preventiveAction.id, { evidence: '准入标准 V2 已发布' });
  await quality.verifyCapa(preventive.id, { effectivenessCheck: '新供应商准入评审执行' });
  await quality.closeCapa(preventive.id);
});

test('sales return of an inspection item puts stock into quality status and creates a return inspection lot', async () => {
  const itemId = await createFinishedItem('FG-RQI', 12);
  const warehouseId = await createWarehouse('WH-RQI');
  const customerId = await createCustomer('CUS-RQI');
  await quality.createInspectionPlan({
    planCode: 'IP-RQI', planName: '退货检验计划', itemId, effectiveFrom: today(),
    characteristics: [{ code: 'DIM', name: '尺寸', lowerLimit: 9, upperLimit: 11, sampleSize: 1 }],
  });
  const { lotId, detail } = await receiveNewLot(itemId, warehouseId, 5, 10);
  await quality.recordInspectionResult(lotId, { characteristicId: Number(detail.characteristics[0].id), measuredValue: 10 });
  const accepted = await quality.decideInspectionLot(lotId, { decision: 'ACCEPT' });
  assert.equal(accepted.status, 'ACCEPTED');

  const orderId = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 3, unitPrice: 20 }] });
  await operations.deliverSalesOrder(orderId);
  await operations.invoiceSalesOrder(orderId);
  const salesLineId = Number((await db.query('SELECT id FROM sales_order_lines WHERE order_id=?', [orderId])).rows[0].id);

  const salesReturn = await sales.createSalesReturn({ salesOrderId: orderId, lines: [{ lineId: salesLineId, quantity: 1 }], reason: '客户退货待检' });
  assert.equal(salesReturn.inspectionLots.length, 1);
  assert.equal(salesReturn.totalValueCents, 2000);
  const returnLot = await quality.getInspectionLot(Number(salesReturn.inspectionLots[0].lotId));
  assert.equal(returnLot.source_type, 'SALES_RETURN_LINE');
  assert.equal(returnLot.return_no, salesReturn.returnNo);
  assert.equal(Number(returnLot.quantity), 1);
  assert.equal(returnLot.status, 'RESULTS_PENDING');
  const lots = await quality.listInspectionLots({ status: 'RESULTS_PENDING' });
  assert.ok(lots.some((lot) => Number(lot.id) === Number(returnLot.id) && lot.return_no === salesReturn.returnNo));

  const balance = (await db.query('SELECT quantity, quality_quantity, blocked_quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=?', [itemId, warehouseId])).rows[0];
  assert.equal(Number(balance.quantity), 2);
  assert.equal(Number(balance.quality_quantity), 1);
  assert.equal(Number(balance.blocked_quantity), 0);

  const returnChars = returnLot.characteristics[0];
  await quality.recordInspectionResult(Number(returnLot.id), { characteristicId: Number(returnChars.id), measuredValue: 10 });
  const released = await quality.decideInspectionLot(Number(returnLot.id), { decision: 'ACCEPT', reason: '退货外观与尺寸复检合格' });
  assert.equal(released.status, 'ACCEPTED');
  const afterRelease = (await db.query('SELECT quantity, quality_quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=?', [itemId, warehouseId])).rows[0];
  assert.equal(Number(afterRelease.quantity), 3);
  assert.equal(Number(afterRelease.quality_quantity), 0);
});

test('sales return rolls back when the item requires inspection but no effective plan exists', async () => {
  const itemId = await createFinishedItem('FG-NPLAN', 10);
  const warehouseId = await createWarehouse('WH-NPLAN');
  const customerId = await createCustomer('CUS-NPLAN');
  const orderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, lines: [{ itemId, quantity: 5, unitPrice: 8 }] });
  await operations.receivePurchaseOrder(orderId);
  await db.query('UPDATE items SET inspection_required=1 WHERE id=?', [itemId]);
  const salesId = await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 2, unitPrice: 20 }] });
  await operations.deliverSalesOrder(salesId);
  await operations.invoiceSalesOrder(salesId);
  const salesLineId = Number((await db.query('SELECT id FROM sales_order_lines WHERE order_id=?', [salesId])).rows[0].id);
  await assert.rejects(sales.createSalesReturn({ salesOrderId: salesId, lines: [{ lineId: salesLineId, quantity: 1 }], reason: '退货' }), /未配置有效的检验计划/);
  const balance = (await db.query('SELECT quantity, quality_quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=?', [itemId, warehouseId])).rows[0];
  assert.equal(Number(balance.quantity), 3);
  assert.equal(Number(balance.quality_quantity), 0);
  const returns = await db.query('SELECT COUNT(*) AS count FROM sales_returns WHERE sales_order_id=?', [salesId]);
  assert.equal(Number(returns.rows[0].count), 0);
});
