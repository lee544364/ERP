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
let mrp;
let finance;
let utcDate;
let addDays;
let costCenterId;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-mrp-v070-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  mrp = await import('../src/mrp.js');
  finance = await import('../src/finance.js');
  ({ utcDate } = await import('../src/accounting.js'));
  addDays = mrp.addDays;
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
const dateOf = (value) => String(value).slice(0, 10);

async function createItem(code, options = {}) {
  return operations.createMaster('items', {
    code, name: `物料${code}`, itemType: options.itemType ?? 'RAW', unit: '件', standardCost: 5,
    procurementType: options.procurementType ?? 'PURCHASE', leadTimeDays: options.leadTimeDays ?? 0,
  });
}

async function createWarehouse(code) {
  return operations.createMaster('warehouses', { code, name: `仓库${code}` });
}

test('multi-source item supply picks the lowest priority source and offsets transport lead time', async () => {
  const startDate = utcDate();
  const sourcePrimary = await createWarehouse(nextCode('W-S1'));
  const sourceSecondary = await createWarehouse(nextCode('W-S2'));
  const target = await createWarehouse(nextCode('W-TG'));
  const itemId = await createItem(nextCode('RM-SRC'), { leadTimeDays: 1 });

  const lowerPriority = await mrp.createItemSource({ itemId, warehouseId: target, sourceWarehouseId: sourceSecondary, priority: 2, transportLeadTimeDays: 1 });
  const preferred = await mrp.createItemSource({ itemId, warehouseId: target, sourceWarehouseId: sourcePrimary, priority: 1, transportLeadTimeDays: 3 });
  assert.equal(lowerPriority.priority, 2);
  assert.equal(preferred.priority, 1);
  assert.equal(preferred.transportLeadTimeDays, 3);
  await rejectsWith(mrp.createItemSource({ itemId, warehouseId: target, sourceWarehouseId: sourcePrimary, priority: 1 }), 409, 'ITEM_SOURCE_EXISTS');
  await rejectsWith(mrp.createItemSource({ itemId, warehouseId: target, sourceWarehouseId: target }), 400, 'INVALID_SOURCE_WAREHOUSE');
  await rejectsWith(mrp.createItemSource({ itemId, warehouseId: target, sourceWarehouseId: sourcePrimary, priority: 0 }), 400, 'INVALID_PRIORITY');
  await rejectsWith(mrp.createItemSource({ itemId, warehouseId: target, sourceWarehouseId: sourcePrimary, transportLeadTimeDays: -1 }), 400, 'INVALID_TRANSPORT_LEAD_TIME');
  await rejectsWith(mrp.createItemSource({ itemId: 999999, warehouseId: target, sourceWarehouseId: sourcePrimary }), 400, 'ITEM_NOT_FOUND');
  await rejectsWith(mrp.createItemSource({ itemId, warehouseId: target, sourceWarehouseId: 999999 }), 400, 'WAREHOUSE_NOT_FOUND');

  const sources = await mrp.listItemSources({ itemId, warehouseId: target });
  assert.deepEqual(sources.map((source) => source.source_warehouse_id), [sourcePrimary, sourceSecondary]);
  assert.equal(sources[0].source_warehouse_code.startsWith('W-S1'), true);
  assert.equal(sources[0].item_code.startsWith('RM-SRC'), true);

  const requirementDate = addDays(startDate, 6);
  await mrp.createPlannedIndependentRequirement({ itemId, warehouseId: target, quantity: 8, requirementDate });
  const run = await mrp.runMrp({ horizonDays: 10, startDate, scopeItems: [itemId] });
  assert.equal(run.summary.stockTransferProposalCount, 1);
  assert.equal(run.summary.purchaseProposalCount, 1);
  const detail = await mrp.getMrpRun(run.id);
  assert.equal(detail.proposals.length, 2);
  const transfer = detail.proposals.find((proposal) => proposal.proposal_type === 'STOCK_TRANSFER');
  assert.ok(transfer);
  assert.equal(Number(transfer.warehouse_id), target);
  assert.equal(Number(transfer.source_warehouse_id), sourcePrimary, '应选择优先级 1 的来源仓');
  assert.equal(Number(transfer.quantity), 8);
  assert.equal(dateOf(transfer.receipt_date), requirementDate);
  assert.equal(dateOf(transfer.release_date), addDays(requirementDate, -3), '调拨下达日应按运输提前期 3 天倒推');
  const purchase = detail.proposals.find((proposal) => proposal.proposal_type === 'PURCHASE_REQUISITION');
  assert.ok(purchase);
  assert.equal(Number(purchase.warehouse_id), sourcePrimary);
  assert.equal(Number(purchase.quantity), 8);
  assert.equal(dateOf(purchase.receipt_date), addDays(requirementDate, -3));
  assert.equal(dateOf(purchase.release_date), addDays(requirementDate, -4), '来源仓补货按物料采购提前期 1 天倒推');
  const transferDemand = detail.elements.find((element) => element.element_type === 'TRANSFER_DEMAND');
  assert.ok(transferDemand);
  assert.equal(Number(transferDemand.warehouse_id), sourcePrimary);
});

test('forecast consumption strategies (FORWARD/BACKWARD/NEAREST) and forecast versions drive planning', async () => {
  const startDate = utcDate();
  const warehouseId = await createWarehouse(nextCode('W-FS'));
  const customerId = await operations.createMaster('customers', { code: nextCode('CUS-FS'), name: '预测策略客户', creditLimit: 0, paymentDays: 30 });

  // Scenario 1: forecasts at D+1 (A) and D+6 (B), sales order at D+3.
  const itemA = await createItem(nextCode('FG-FS1'), { itemType: 'FINISHED' });
  const forecastA = await mrp.createDemandForecast({ itemId: itemA, warehouseId, forecastDate: addDays(startDate, 1), quantity: 10 });
  const forecastB = await mrp.createDemandForecast({ itemId: itemA, warehouseId, forecastDate: addDays(startDate, 6), quantity: 10 });
  assert.equal(forecastA.forecastVersion, 'BASELINE');
  await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId: itemA, quantity: 5, unitPrice: 20, confirmedDate: addDays(startDate, 3) }] });

  const forward = await mrp.runMrp({ horizonDays: 12, startDate, scopeItems: [itemA], forecastConsumptionDays: 7, forecastConsumptionStrategy: 'FORWARD' });
  assert.equal(forward.forecastConsumptionStrategy, 'FORWARD');
  assert.equal(forward.summary.forecastConsumedQuantity, 5);
  const forwardDetail = await mrp.getMrpRun(forward.id);
  const forwardConsumed = forwardDetail.elements.find((element) => element.element_type === 'FORECAST_CONSUMPTION');
  assert.ok(forwardConsumed);
  assert.equal(Number(forwardConsumed.quantity), 5);
  assert.equal(Number(forwardConsumed.source_id), forecastB.id, 'FORWARD 优先消耗订单日期之后的预测');

  const nearest = await mrp.runMrp({ horizonDays: 12, startDate, scopeItems: [itemA], forecastConsumptionDays: 7, forecastConsumptionStrategy: 'NEAREST' });
  assert.equal(nearest.summary.forecastConsumedQuantity, 5);
  const nearestDetail = await mrp.getMrpRun(nearest.id);
  const nearestConsumed = nearestDetail.elements.find((element) => element.element_type === 'FORECAST_CONSUMPTION');
  assert.equal(Number(nearestConsumed.source_id), forecastA.id, 'NEAREST 优先消耗日期最近的预测');
  const storedRun = (await db.query('SELECT forecast_consumption_strategy, finite_capacity FROM mrp_runs WHERE id=?', [nearest.id])).rows[0];
  assert.equal(storedRun.forecast_consumption_strategy, 'NEAREST');
  assert.equal(Number(storedRun.finite_capacity), 0);

  // Scenario 2: forecasts at D+1 (C) and D+5 (D), sales order at D+4 -> BACKWARD picks past C, NEAREST picks D.
  const itemB = await createItem(nextCode('FG-FS2'), { itemType: 'FINISHED' });
  const forecastC = await mrp.createDemandForecast({ itemId: itemB, warehouseId, forecastDate: addDays(startDate, 1), quantity: 10 });
  const forecastD = await mrp.createDemandForecast({ itemId: itemB, warehouseId, forecastDate: addDays(startDate, 5), quantity: 10 });
  await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId: itemB, quantity: 5, unitPrice: 20, confirmedDate: addDays(startDate, 4) }] });
  const backward = await mrp.runMrp({ horizonDays: 12, startDate, scopeItems: [itemB], forecastConsumptionDays: 7, forecastConsumptionStrategy: 'BACKWARD' });
  const backwardConsumed = (await mrp.getMrpRun(backward.id)).elements.find((element) => element.element_type === 'FORECAST_CONSUMPTION');
  assert.equal(Number(backwardConsumed.source_id), forecastC.id, 'BACKWARD 优先消耗订单日期之前的预测');
  const nearestB = await mrp.runMrp({ horizonDays: 12, startDate, scopeItems: [itemB], forecastConsumptionDays: 7, forecastConsumptionStrategy: 'NEAREST' });
  const nearestBConsumed = (await mrp.getMrpRun(nearestB.id)).elements.find((element) => element.element_type === 'FORECAST_CONSUMPTION');
  assert.equal(Number(nearestBConsumed.source_id), forecastD.id);

  // Forecast versions are stored and filterable, both on listing and during an MRP run.
  const itemC = await createItem(nextCode('FG-FS3'), { itemType: 'FINISHED' });
  const rolling = await mrp.createDemandForecast({ itemId: itemC, warehouseId, forecastDate: addDays(startDate, 5), quantity: 7, forecastVersion: 'rolling', remark: '滚动预测' });
  assert.equal(rolling.forecastVersion, 'ROLLING');
  await mrp.createDemandForecast({ itemId: itemC, warehouseId, forecastDate: addDays(startDate, 5), quantity: 20, remark: '基线预测' });
  const rolled = await mrp.listDemandForecasts({ status: 'OPEN', forecastVersion: 'ROLLING' });
  assert.equal(rolled.filter((entry) => Number(entry.item_id) === Number(itemC)).length, 1);
  const rollingRun = await mrp.runMrp({ horizonDays: 10, startDate, scopeItems: [itemC], forecastVersion: 'ROLLING' });
  assert.equal(rollingRun.forecastVersion, 'ROLLING');
  assert.equal(rollingRun.summary.forecastDemandCount, 1);
  const rollingProposals = (await mrp.getMrpRun(rollingRun.id)).proposals;
  assert.equal(rollingProposals.length, 1);
  assert.equal(Number(rollingProposals[0].quantity), 7);
  const allRun = await mrp.runMrp({ horizonDays: 10, startDate, scopeItems: [itemC] });
  assert.equal(allRun.forecastVersion, null);
  assert.equal(allRun.summary.forecastDemandCount, 2);
  const allProposals = (await mrp.getMrpRun(allRun.id)).proposals;
  assert.equal(Number(allProposals[0].quantity), 27);

  await rejectsWith(mrp.runMrp({ horizonDays: 10, startDate, forecastConsumptionStrategy: 'LATER' }), 400, 'INVALID_CONSUMPTION_STRATEGY');
  await rejectsWith(mrp.createDemandForecast({ itemId: itemC, warehouseId, forecastDate: addDays(startDate, 2), quantity: 1, forecastVersion: 'bad version!' }), 400, 'INVALID_FORECAST_VERSION');
});

test('item-level time fence overrides the run-level fence', async () => {
  const startDate = utcDate();
  const warehouseId = await createWarehouse(nextCode('W-ITF'));
  const itemWithFence = await createItem(nextCode('RM-ITF1'));
  await db.query('UPDATE items SET time_fence_days=2 WHERE id=?', [itemWithFence]);
  const itemWithoutFence = await createItem(nextCode('RM-ITF2'));
  await mrp.createPlannedIndependentRequirement({ itemId: itemWithFence, warehouseId, quantity: 3, requirementDate: addDays(startDate, 1) });
  await mrp.createPlannedIndependentRequirement({ itemId: itemWithFence, warehouseId, quantity: 5, requirementDate: addDays(startDate, 4) });
  await mrp.createPlannedIndependentRequirement({ itemId: itemWithoutFence, warehouseId, quantity: 5, requirementDate: addDays(startDate, 4) });

  const fencedByItem = await mrp.runMrp({ horizonDays: 10, startDate, scopeItems: [itemWithFence], timeFenceDays: 0 });
  assert.equal(fencedByItem.summary.timeFenceSkippedCount, 1);
  assert.equal(fencedByItem.summary.exceptions.INSIDE_TIME_FENCE, 1);
  const fencedProposals = (await mrp.getMrpRun(fencedByItem.id)).proposals;
  assert.equal(fencedProposals.length, 2);
  // The D+1 demand is frozen inside the item fence; its shortage is only planned from the first day after the fence.
  const deferred = fencedProposals.find((proposal) => Number(proposal.quantity) === 3);
  assert.ok(deferred);
  assert.equal(Number(deferred.item_id), itemWithFence);
  assert.equal(dateOf(deferred.release_date), addDays(startDate, 2));
  const later = fencedProposals.find((proposal) => Number(proposal.quantity) === 5);
  assert.ok(later);
  assert.equal(Number(later.item_id), itemWithFence);
  assert.equal(dateOf(later.receipt_date), addDays(startDate, 4));

  // Run-level fence of 5 days would freeze D+4 for items without their own fence; T1's item fence of 2 days only freezes D+1.
  const mixed = await mrp.runMrp({ horizonDays: 10, startDate, scopeItems: [itemWithFence, itemWithoutFence], timeFenceDays: 5 });
  assert.equal(mixed.summary.timeFenceSkippedCount, 2, 'T1 的 D+1 与 T2 的 D+4（受运行级时界约束）均被冻结');
  assert.equal(mixed.summary.exceptions.INSIDE_TIME_FENCE, 2);
  const mixedProposals = (await mrp.getMrpRun(mixed.id)).proposals;
  const t1AtDay4 = mixedProposals.find((proposal) => Number(proposal.item_id) === Number(itemWithFence) && Number(proposal.quantity) === 5);
  assert.ok(t1AtDay4, 'T1 受物料级时界 2 天约束，D+4 需求应在 D+4 形成提案');
  assert.equal(dateOf(t1AtDay4.receipt_date), addDays(startDate, 4));
  const t2Proposals = mixedProposals.filter((proposal) => Number(proposal.item_id) === Number(itemWithoutFence));
  assert.ok(t2Proposals.length >= 1);
  assert.ok(t2Proposals.every((proposal) => dateOf(proposal.receipt_date) > addDays(startDate, 4)), 'T2 无物料级时界，沿用运行级 5 天时界，D+5 才可下达');
});

test('finite-capacity MRP delays planned production orders when work-centre capacity is exceeded', async () => {
  const startDate = utcDate();
  const warehouseId = await createWarehouse(nextCode('W-CRP'));
  const rawId = await createItem(nextCode('RM-CRP'));
  const finishedId = await createItem(nextCode('FG-CRP'), { itemType: 'FINISHED', procurementType: 'MAKE' });
  await operations.createMaster('boms', { code: nextCode('BOM-CRP'), outputItemId: finishedId, lines: [{ itemId: rawId, quantityPerUnit: 1 }] });
  const workCenterId = Number(await finance.createWorkCenter({ code: nextCode('WC-CRP'), name: '产能测试中心', costCenterId, laborRate: 24, overheadRate: 12 }));
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
  await db.query(
    `INSERT INTO product_routings (output_item_id, operation_code, operation_name, work_center_id, sequence_no, standard_minutes_per_unit, inspection_required, active_flag, created_at, updated_at)
     VALUES (?, 'OP10', '装配', ?, 10, 30, 0, 1, ?, ?)`,
    [finishedId, workCenterId, now, now],
  );
  await mrp.createPlannedIndependentRequirement({ itemId: finishedId, warehouseId, quantity: 20, requirementDate: addDays(startDate, 2) });

  const unconstrained = await mrp.runMrp({ horizonDays: 10, startDate, scopeItems: [finishedId], simulate: true });
  const unconstrainedOrder = unconstrained.proposals.find((proposal) => proposal.proposal_type === 'PLANNED_ORDER');
  assert.ok(unconstrainedOrder);
  assert.equal(Number(unconstrainedOrder.quantity), 20);
  assert.equal(dateOf(unconstrainedOrder.receipt_date), addDays(startDate, 2));
  assert.equal(unconstrained.summary.capacityDelayedCount, 0);

  // 20 units x 30 min = 600 minutes on a 480-minute work centre: 120 minutes spill to the next day.
  const run = await mrp.runMrp({ horizonDays: 10, startDate, scopeItems: [finishedId], finiteCapacity: true });
  assert.equal(run.finiteCapacity, true);
  assert.equal(run.summary.capacityDelayedCount, 1);
  assert.equal(run.summary.exceptions.CAPACITY_DELAYED, 1);
  const storedRun = (await db.query('SELECT finite_capacity FROM mrp_runs WHERE id=?', [run.id])).rows[0];
  assert.equal(Number(storedRun.finite_capacity), 1);
  const detail = await mrp.getMrpRun(run.id);
  const plannedOrder = detail.proposals.find((proposal) => proposal.proposal_type === 'PLANNED_ORDER');
  assert.ok(plannedOrder);
  assert.equal(dateOf(plannedOrder.release_date), addDays(startDate, 2));
  assert.equal(dateOf(plannedOrder.receipt_date), addDays(startDate, 3), '有限产能顺延到次日');
  assert.equal(plannedOrder.exception_code, 'CAPACITY_DELAYED');
  assert.match(plannedOrder.reason, /有限产能顺延/);
  assert.equal(detail.summary.capacityDelayedCount, 1);
  // Dependent demand for the component is exploded at the original planned release date.
  const dependentDemand = detail.elements.find((element) => element.element_type === 'DEPENDENT_DEMAND');
  assert.ok(dependentDemand);
  assert.equal(Number(dependentDemand.item_id), rawId);
  assert.equal(Number(dependentDemand.quantity), 20);
});
