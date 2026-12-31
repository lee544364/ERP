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
let platform;
let utcDate;
let costCenterId;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-v081-mrp-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  mrp = await import('../src/mrp.js');
  finance = await import('../src/finance.js');
  platform = await import('../src/platform.js');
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
const dateOf = (value) => String(value).slice(0, 10);
const timestamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

async function createWarehouse(code) {
  return operations.createMaster('warehouses', { code, name: `仓库${code}` });
}

async function createItem(code, { itemType = 'RAW', standardCost = 10, procurementType = 'PURCHASE', leadTimeDays = 0 } = {}) {
  return operations.createMaster('items', { code, name: `物料${code}`, itemType, unit: '件', standardCost, procurementType, leadTimeDays });
}

async function stockWarehouse(itemId, warehouseId, quantity, unitPrice = 5) {
  const poId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId, lines: [{ itemId, quantity, unitPrice }] });
  await operations.receivePurchaseOrder(poId);
}

test('v0.8.1 MRP: transfer transit days, daily transfer cap splitting and multi-source priority conflicts', async () => {
  const startDate = utcDate();
  const sourceWarehouse = await createWarehouse(nextCode('W-SRC81'));
  const targetWarehouse = await createWarehouse(nextCode('W-TGT81'));
  const itemId = await createItem(nextCode('RM-TR81'), { standardCost: 5 });
  await stockWarehouse(itemId, sourceWarehouse, 10, 5);

  // Validation of the new transfer capacity fields.
  await rejectsWith(mrp.createItemSource({ itemId, warehouseId: targetWarehouse, sourceWarehouseId: sourceWarehouse, transferTransitDays: -1 }), 400, 'INVALID_TRANSIT_DAYS');
  await rejectsWith(mrp.createItemSource({ itemId, warehouseId: targetWarehouse, sourceWarehouseId: sourceWarehouse, maxTransferPerDay: -2 }), 400, 'INVALID_MAX_TRANSFER_PER_DAY');
  const source = await mrp.createItemSource({
    itemId, warehouseId: targetWarehouse, sourceWarehouseId: sourceWarehouse, priority: 1,
    transferTransitDays: 2, maxTransferPerDay: 4,
  });
  assert.equal(source.transferTransitDays, 2);
  assert.equal(source.maxTransferPerDay, 4);
  const listed = await mrp.listItemSources({ itemId, warehouseId: targetWarehouse });
  assert.equal(Number(listed[0].transfer_transit_days), 2);
  assert.equal(Number(listed[0].max_transfer_per_day), 4);

  // Demand 10 with a 4/day transfer cap splits into 4 + 4 + 2 daily buckets; transit days shift release dates.
  const dueDate = addDays(startDate, 5);
  await mrp.createPlannedIndependentRequirement({ itemId, warehouseId: targetWarehouse, quantity: 10, requirementDate: dueDate });
  const run = await mrp.runMrp({ horizonDays: 12, warehouseId: targetWarehouse, startDate, scopeItems: [itemId] });
  assert.equal(run.summary.transferSplitCount, 3, '10 件按每日上限 4 拆成 3 个调拨批次');
  assert.equal(run.summary.inTransitTransferCount, 1);
  const detail = await mrp.getMrpRun(run.id);
  const transfers = detail.proposals.filter((proposal) => proposal.proposal_type === 'STOCK_TRANSFER').sort((a, b) => dateOf(a.receipt_date).localeCompare(dateOf(b.receipt_date)));
  assert.equal(transfers.length, 3);
  assert.deepEqual(transfers.map((proposal) => Number(proposal.quantity)), [4, 4, 2]);
  assert.deepEqual(transfers.map((proposal) => dateOf(proposal.receipt_date)), [dueDate, addDays(dueDate, 1), addDays(dueDate, 2)]);
  assert.deepEqual(transfers.map((proposal) => dateOf(proposal.release_date)), [addDays(dueDate, -2), addDays(dueDate, -1), dueDate], '在途 2 天提前下达');
  assert.ok(transfers.every((proposal) => Number(proposal.warehouse_id) === Number(targetWarehouse)));
  assert.ok(transfers.every((proposal) => Number(proposal.source_warehouse_id) === Number(sourceWarehouse)));
  const bucketTraces = (await db.query('SELECT bucket_date, supply, planned_receipt FROM mrp_bucket_traces WHERE run_id=? ORDER BY bucket_date', [run.id])).rows;
  const nextDayTrace = bucketTraces.find((trace) => dateOf(trace.bucket_date) === addDays(dueDate, 1));
  const thirdDayTrace = bucketTraces.find((trace) => dateOf(trace.bucket_date) === addDays(dueDate, 2));
  assert.equal(Number(nextDayTrace.supply), 4, '后续批次在次日计入供给桶');
  assert.equal(Number(thirdDayTrace.supply), 2, '最后一批在第三日计入供给桶');

  // Multi-source priority conflict: priority-1 source only has 3 units, priority-2 source covers the remaining 5.
  const secondSource = await createWarehouse(nextCode('W-SRC82'));
  const conflictItem = await createItem(nextCode('RM-CF81'), { standardCost: 4 });
  const conflictTarget = await createWarehouse(nextCode('W-TGT82'));
  await stockWarehouse(conflictItem, sourceWarehouse, 3, 4);
  await stockWarehouse(conflictItem, secondSource, 10, 4);
  await mrp.createItemSource({ itemId: conflictItem, warehouseId: conflictTarget, sourceWarehouseId: sourceWarehouse, priority: 1 });
  await mrp.createItemSource({ itemId: conflictItem, warehouseId: conflictTarget, sourceWarehouseId: secondSource, priority: 2 });
  await mrp.createPlannedIndependentRequirement({ itemId: conflictItem, warehouseId: conflictTarget, quantity: 8, requirementDate: addDays(startDate, 4) });
  const conflictRun = await mrp.runMrp({ horizonDays: 8, warehouseId: conflictTarget, startDate, scopeItems: [conflictItem] });
  assert.equal(conflictRun.summary.transferPriorityConflictCount, 1, '优先来源不足触发一次优先级冲突并回退到下一来源');
  assert.equal(conflictRun.summary.stockTransferProposalCount, 2);
  assert.equal(conflictRun.summary.purchaseProposalCount, 0);
  const conflictTransfers = (await mrp.getMrpRun(conflictRun.id)).proposals.filter((proposal) => proposal.proposal_type === 'STOCK_TRANSFER');
  const fromFirst = conflictTransfers.find((proposal) => Number(proposal.source_warehouse_id) === Number(sourceWarehouse));
  const fromSecond = conflictTransfers.find((proposal) => Number(proposal.source_warehouse_id) === Number(secondSource));
  assert.ok(fromFirst);
  assert.ok(fromSecond);
  assert.equal(Number(fromFirst.quantity), 3);
  assert.equal(Number(fromSecond.quantity), 5);
});

test('v0.8.1 MRP: auto-firm queue re-sequencing and capacity levelling with priority weights', async () => {
  const startDate = utcDate();
  const warehouseId = await createWarehouse(nextCode('W-QUE81'));

  // Auto-firm queue: early proposals are FIRMED and numbered by receipt/release date; later ones stay PROPOSED.
  const firmItem = await createItem(nextCode('RM-QUE81'));
  await mrp.createPlannedIndependentRequirement({ itemId: firmItem, warehouseId, quantity: 3, requirementDate: addDays(startDate, 2) });
  await mrp.createPlannedIndependentRequirement({ itemId: firmItem, warehouseId, quantity: 4, requirementDate: addDays(startDate, 1) });
  await mrp.createPlannedIndependentRequirement({ itemId: firmItem, warehouseId, quantity: 5, requirementDate: addDays(startDate, 12) });
  const firmRun = await mrp.runMrp({ horizonDays: 20, startDate, warehouseId, scopeItems: [firmItem], autoFirmDays: 4 });
  assert.equal(firmRun.summary.autoFirmedCount, 2);
  assert.equal(firmRun.summary.refirmedCount, 2);
  const firmProposals = (await mrp.getMrpRun(firmRun.id)).proposals;
  const early = firmProposals.find((proposal) => Number(proposal.quantity) === 4);
  const mid = firmProposals.find((proposal) => Number(proposal.quantity) === 3);
  const late = firmProposals.find((proposal) => Number(proposal.quantity) === 5);
  assert.equal(early.status, 'FIRMED');
  assert.equal(mid.status, 'FIRMED');
  assert.equal(late.status, 'PROPOSED');
  assert.equal(Number(early.queue_seq), 1, '队列序号按预计到货日重排：D+1 排第 1');
  assert.equal(Number(mid.queue_seq), 2, 'D+2 排第 2');
  assert.equal(Number(late.queue_seq), 0);
  // A second run treats FIRMED proposals as fixed supply and re-sequences the same queue.
  const secondRun = await mrp.runMrp({ horizonDays: 20, startDate, warehouseId, scopeItems: [firmItem], autoFirmDays: 4 });
  assert.equal(secondRun.summary.refirmedCount, 2);
  assert.equal(secondRun.summary.autoFirmedCount, 0, '已冻结建议不再重复冻结');
  const reQueued = (await db.query("SELECT id, queue_seq FROM mrp_proposals WHERE item_id=? AND status='FIRMED' ORDER BY queue_seq", [firmItem])).rows;
  assert.deepEqual(reQueued.map((row) => Number(row.queue_seq)), [1, 2]);

  // Capacity levelling with priority weights: a high-priority item is scheduled before a lower-priority item.
  const rawId = await createItem(nextCode('RM-PRI81'));
  const lowItem = await createItem(nextCode('FG-LOW81'), { itemType: 'FINISHED', procurementType: 'MAKE', standardCost: 100 });
  const highItem = await createItem(nextCode('FG-HIGH81'), { itemType: 'FINISHED', procurementType: 'MAKE', standardCost: 100 });
  await operations.createMaster('boms', { code: nextCode('BOM-LOW81'), outputItemId: lowItem, lines: [{ itemId: rawId, quantityPerUnit: 1 }] });
  await operations.createMaster('boms', { code: nextCode('BOM-HIGH81'), outputItemId: highItem, lines: [{ itemId: rawId, quantityPerUnit: 1 }] });
  const workCenterId = Number(await finance.createWorkCenter({ code: nextCode('WC-PRI81'), name: '优先级能力中心', costCenterId, laborRate: 20, overheadRate: 10 }));
  const now = timestamp();
  for (const outputItemId of [lowItem, highItem]) {
    await db.query(
      `INSERT INTO product_routings (output_item_id, operation_code, operation_name, work_center_id, sequence_no, standard_minutes_per_unit, inspection_required, active_flag, created_at, updated_at)
       VALUES (?, 'OP10', '装配', ?, 10, 60, 0, 1, ?, ?)`,
      [outputItemId, workCenterId, now, now],
    );
  }
  // Each order needs 8 x 60 = 480 minutes; the work centre only has 480 minutes per day, so one order slips.
  await mrp.createPlannedIndependentRequirement({ itemId: lowItem, warehouseId, quantity: 8, requirementDate: addDays(startDate, 1) });
  await mrp.createPlannedIndependentRequirement({ itemId: highItem, warehouseId, quantity: 8, requirementDate: addDays(startDate, 1) });
  const unweighted = await mrp.runMrp({ horizonDays: 10, startDate, warehouseId, scopeItems: [lowItem, highItem], finiteCapacity: true, levelCapacity: true, capacityPriorityWeight: 0, itemPriorities: { [highItem]: 5, [lowItem]: 1 } });
  assert.equal(unweighted.summary.priorityWeightedCount, 0);
  assert.equal(unweighted.summary.capacityDelayedCount, 1);
  const weighted = await mrp.runMrp({ horizonDays: 10, startDate, warehouseId, scopeItems: [lowItem, highItem], finiteCapacity: true, levelCapacity: true, capacityPriorityWeight: 100, itemPriorities: [{ itemId: highItem, priority: 5 }, { itemId: lowItem, priority: 1 }] });
  assert.equal(weighted.summary.capacityPriorityWeight, 100);
  assert.equal(weighted.summary.priorityWeightedCount, 2, '两张带优先级的计划订单均参与优先级排序');
  assert.equal(weighted.summary.levelCapacity, true);
  const weightedProposals = (await mrp.getMrpRun(weighted.id)).proposals.filter((proposal) => proposal.proposal_type === 'PLANNED_ORDER');
  const lowProposal = weightedProposals.find((proposal) => Number(proposal.item_id) === Number(lowItem));
  const highProposal = weightedProposals.find((proposal) => Number(proposal.item_id) === Number(highItem));
  assert.ok(lowProposal);
  assert.ok(highProposal);
  assert.equal(Number(lowProposal.priority), 1);
  assert.equal(Number(highProposal.priority), 5);
  assert.ok(dateOf(lowProposal.receipt_date) > addDays(startDate, 1), '低优先级订单因产能不足顺延');
  assert.equal(dateOf(highProposal.receipt_date), addDays(startDate, 1), '高优先级订单优先占用产能并按期完成');
});

test('v0.8.1 MRP: forecast version comparison, org-level analysis, org-scoped demand and what-if details', async () => {
  const startDate = utcDate();
  const warehouseId = await createWarehouse(nextCode('W-AN81'));
  const customerId = await operations.createMaster('customers', { code: nextCode('CUS-AN81'), name: '分析客户', creditLimit: 0, paymentDays: 30 });
  const company = await platform.createCompany({ code: nextCode('C81M'), name: '计划分析公司' });
  const orgA = await platform.createOrgUnit({ companyId: company.id, code: nextCode('ORG-A81'), name: '华东销售组织' });
  const orgB = await platform.createOrgUnit({ companyId: company.id, code: nextCode('ORG-B81'), name: '华南销售组织' });

  // Two forecast versions and two org-scoped sales orders.
  const accuracyItem = await createItem(nextCode('FG-AN81'), { itemType: 'FINISHED' });
  await mrp.createDemandForecast({ itemId: accuracyItem, warehouseId, forecastDate: startDate, quantity: 20, forecastVersion: 'V1' });
  await mrp.createDemandForecast({ itemId: accuracyItem, warehouseId, forecastDate: startDate, quantity: 12, forecastVersion: 'V2' });
  const salesA = await operations.createSalesOrder({
    customerId, warehouseId, orgUnitId: orgA.id,
    lines: [{ itemId: accuracyItem, quantity: 10, unitPrice: 20, confirmedDate: startDate }],
  });
  await operations.createSalesOrder({
    customerId, warehouseId, orgUnitId: orgB.id,
    lines: [{ itemId: accuracyItem, quantity: 4, unitPrice: 20, confirmedDate: startDate }],
  });
  const monthStart = `${startDate.slice(0, 7)}-01`;
  const monthEnd = addDays(addDays(monthStart, 32).slice(0, 8) + '01', -1);
  const accuracy = await mrp.getForecastAccuracy({ from: monthStart, to: monthEnd });
  assert.ok(Array.isArray(accuracy.byVersion));
  const v1 = accuracy.byVersion.find((entry) => entry.forecastVersion === 'V1');
  const v2 = accuracy.byVersion.find((entry) => entry.forecastVersion === 'V2');
  assert.ok(v1);
  assert.ok(v2);
  assert.equal(v1.forecastTotal, 20);
  assert.equal(v2.forecastTotal, 12);
  assert.equal(v1.actualTotal, 14, '两个版本对比同一实际销量');
  assert.equal(v2.actualTotal, 14);
  assert.equal(v1.mapePercent, Math.round((Math.abs(20 - 14) / 14) * 10000) / 100);
  assert.equal(v2.mapePercent, Math.round((Math.abs(12 - 14) / 14) * 10000) / 100);
  assert.ok(v2.mapePercent < v1.mapePercent);
  assert.equal(accuracy.byVersion[0].forecastVersion, 'V2', '按 MAPE 升序排列，误差更小的版本在前');
  assert.ok(Array.isArray(accuracy.byOrgUnit));
  const orgARow = accuracy.byOrgUnit.find((row) => row.orgUnitId === Number(orgA.id));
  const orgBRow = accuracy.byOrgUnit.find((row) => row.orgUnitId === Number(orgB.id));
  assert.ok(orgARow);
  assert.ok(orgBRow);
  assert.equal(orgARow.actualQuantity, 10);
  assert.equal(orgBRow.actualQuantity, 4);
  assert.ok(orgARow.orgUnitCode);
  assert.ok(orgARow.orgUnitName);

  // Org-scoped MRP demand: only sales demand from the selected org units is planned.
  const scopedItem = await createItem(nextCode('FG-SCOPE81'), { itemType: 'FINISHED' });
  await operations.createSalesOrder({
    customerId, warehouseId, orgUnitId: orgA.id,
    lines: [{ itemId: scopedItem, quantity: 6, unitPrice: 20, confirmedDate: addDays(startDate, 3) }],
  });
  await operations.createSalesOrder({
    customerId, warehouseId, orgUnitId: orgB.id,
    lines: [{ itemId: scopedItem, quantity: 9, unitPrice: 20, confirmedDate: addDays(startDate, 3) }],
  });
  const scopedRun = await mrp.runMrp({ horizonDays: 8, startDate, warehouseId, scopeItems: [scopedItem], scopeOrgUnitIds: [orgA.id] });
  const scopedProposals = (await mrp.getMrpRun(scopedRun.id)).proposals;
  assert.equal(scopedProposals.length, 1);
  assert.equal(Number(scopedProposals[0].quantity), 6, '仅纳入组织 A 的 6 件销售需求');
  const unscopedRun = await mrp.runMrp({ horizonDays: 8, startDate, warehouseId, scopeItems: [scopedItem] });
  const unscopedProposals = (await mrp.getMrpRun(unscopedRun.id)).proposals;
  assert.equal(Number(unscopedProposals[0].quantity), 15, '未限定组织时纳入 6 + 9 件需求');

  // What-if: baseline, per-scenario deltas, added/removed/changed details and sensitivity aggregation.
  const whatIfItem = await createItem(nextCode('RM-WI81'), { standardCost: 5 });
  await mrp.createPlannedIndependentRequirement({ itemId: whatIfItem, warehouseId, quantity: 10, requirementDate: addDays(startDate, 5) });
  await rejectsWith(mrp.runWhatIfScenarios({ scenarios: [] }), 400, 'SCENARIOS_REQUIRED');
  const runCountBefore = Number((await db.query('SELECT COUNT(*) AS count FROM mrp_runs')).rows[0].count);
  const whatIf = await mrp.runWhatIfScenarios({
    base: { horizonDays: 10, startDate, warehouseId, scopeItems: [whatIfItem] },
    scenarios: [
      { name: 'baseline', overrides: {} },
      { name: 'short-horizon', overrides: { horizonDays: 4 } },
      { name: 'time-fence', overrides: { timeFenceDays: 6 } },
    ],
  });
  const runCountAfter = Number((await db.query('SELECT COUNT(*) AS count FROM mrp_runs')).rows[0].count);
  assert.equal(runCountAfter, runCountBefore, 'what-if 仅模拟，不落库运行记录');
  assert.equal(whatIf.simulated, true);
  assert.equal(whatIf.scenarioCount, 3);
  assert.equal(whatIf.baseline.summary.proposalCount, 1);
  assert.equal(whatIf.baseline.totalPlannedQuantity, 10);
  const baselineScenario = whatIf.scenarios.find((scenario) => scenario.name === 'baseline');
  const shortScenario = whatIf.scenarios.find((scenario) => scenario.name === 'short-horizon');
  const fenceScenario = whatIf.scenarios.find((scenario) => scenario.name === 'time-fence');
  assert.equal(baselineScenario.deltas.proposalCount, 0);
  assert.equal(baselineScenario.deltas.totalPlannedQuantity, 0);
  assert.equal(baselineScenario.differenceDetails.added.length, 0);
  assert.equal(baselineScenario.differenceDetails.removed.length, 0);
  assert.equal(shortScenario.deltas.proposalCount, -1);
  assert.equal(shortScenario.deltas.totalPlannedQuantity, -10);
  assert.equal(shortScenario.differenceDetails.removed.length, 1);
  assert.equal(shortScenario.differenceDetails.removed[0].itemId, Number(whatIfItem));
  assert.equal(shortScenario.differenceDetails.removed[0].quantity, 10);
  assert.equal(fenceScenario.deltas.proposalCount, 0);
  assert.equal(fenceScenario.deltas.totalPlannedQuantity, 0);
  assert.equal(fenceScenario.summary.exceptionCount, 1);
  assert.equal(fenceScenario.summary.timeFenceSkippedCount, 1);
  assert.equal(fenceScenario.differenceDetails.added.length, 1, '时界冻结后建议顺延到 D+6 生成');
  assert.equal(fenceScenario.differenceDetails.removed.length, 1);
  assert.equal(fenceScenario.differenceDetails.added[0].receiptDate, addDays(startDate, 6));
  assert.equal(fenceScenario.differenceDetails.removed[0].receiptDate, addDays(startDate, 5));
  assert.ok(Array.isArray(whatIf.sensitivity));
  const horizonSensitivity = whatIf.sensitivity.find((entry) => entry.parameter === 'horizonDays');
  const fenceSensitivity = whatIf.sensitivity.find((entry) => entry.parameter === 'timeFenceDays');
  assert.ok(horizonSensitivity);
  assert.ok(fenceSensitivity);
  assert.equal(horizonSensitivity.scenarioCount, 1);
  assert.deepEqual(horizonSensitivity.values, [4]);
  assert.equal(horizonSensitivity.totalQuantityDelta, -10);
  assert.equal(horizonSensitivity.maxAbsQuantityDelta, 10);
  assert.equal(horizonSensitivity.averageQuantityDelta, -10);
  assert.equal(horizonSensitivity.averageProposalDelta, -1);
  assert.equal(fenceSensitivity.totalQuantityDelta, 0);
  assert.equal(fenceSensitivity.averageProposalDelta, 0);
  assert.equal(fenceSensitivity.scenarioCount, 1);
});
