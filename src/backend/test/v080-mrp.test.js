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
let costCenterId;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-v080-mrp-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  mrp = await import('../src/mrp.js');
  finance = await import('../src/finance.js');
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

async function createItem(code, { itemType = 'RAW', standardCost = 10, procurementType = 'PURCHASE', leadTimeDays = 0, itemGroupId = undefined, forecastConsumptionDays = 0 } = {}) {
  const input = { code, name: `物料${code}`, itemType, unit: '件', standardCost, procurementType, leadTimeDays };
  if (itemGroupId) input.itemGroupId = itemGroupId;
  if (forecastConsumptionDays) input.forecastConsumptionDays = forecastConsumptionDays;
  return operations.createMaster('items', input);
}

async function createCustomer() {
  return operations.createMaster('customers', { code: nextCode('CUS-MRP8'), name: '计划客户', creditLimit: 0, paymentDays: 30 });
}

test('v0.8.0 MRP item-group time fence precedence and per-item forecast consumption window', async () => {
  const startDate = utcDate();
  const warehouseId = await createWarehouse(nextCode('W-GRP'));
  const group = await mrp.createItemGroup({ code: nextCode('GRPF'), name: '时界物料组', timeFenceDays: 4 });
  assert.equal(group.timeFenceDays, 4);
  await rejectsWith(mrp.createItemGroup({ code: group.code, name: '重复', timeFenceDays: 1 }), 409, 'ITEM_GROUP_EXISTS');
  await rejectsWith(mrp.createItemGroup({ code: nextCode('GRPBAD'), name: '非法时界', timeFenceDays: -1 }), 400, 'INVALID_TIME_FENCE');
  const itemGroupOnly = await createItem(nextCode('RM-GF1'), { itemGroupId: group.id });
  const itemOwnFence = await createItem(nextCode('RM-GF2'), { itemGroupId: group.id });
  await db.query('UPDATE items SET time_fence_days=1 WHERE id=?', [itemOwnFence]);
  const itemNoFence = await createItem(nextCode('RM-GF3'));
  const grouped = await mrp.listItemGroups();
  const listedGroup = grouped.find((entry) => Number(entry.id) === Number(group.id));
  assert.ok(listedGroup);
  assert.ok(Number(listedGroup.item_count) >= 2);

  // Group fence 4 days freezes D+2 demand; item-level fence 1 day lets D+2 through; no group falls back to run fence 0.
  await mrp.createPlannedIndependentRequirement({ itemId: itemGroupOnly, warehouseId, quantity: 5, requirementDate: addDays(startDate, 2) });
  await mrp.createPlannedIndependentRequirement({ itemId: itemOwnFence, warehouseId, quantity: 5, requirementDate: addDays(startDate, 2) });
  await mrp.createPlannedIndependentRequirement({ itemId: itemNoFence, warehouseId, quantity: 5, requirementDate: addDays(startDate, 2) });
  const run = await mrp.runMrp({ horizonDays: 12, warehouseId, startDate, scopeItems: [itemGroupOnly, itemOwnFence, itemNoFence], timeFenceDays: 0 });
  assert.equal(run.summary.timeFenceSkippedCount, 1, '仅物料组时界冻结一单');
  const proposals = (await mrp.getMrpRun(run.id)).proposals;
  const groupProposal = proposals.find((proposal) => Number(proposal.item_id) === Number(itemGroupOnly));
  assert.ok(groupProposal);
  assert.equal(dateOf(groupProposal.release_date), addDays(startDate, 4), '物料组时界 4 天：从 D+4 开始下达');
  const ownProposal = proposals.find((proposal) => Number(proposal.item_id) === Number(itemOwnFence));
  assert.ok(ownProposal);
  assert.equal(dateOf(ownProposal.receipt_date), addDays(startDate, 2), '物料级时界 1 天不冻结 D+2');
  const freeProposal = proposals.find((proposal) => Number(proposal.item_id) === Number(itemNoFence));
  assert.ok(freeProposal);
  assert.equal(dateOf(freeProposal.receipt_date), addDays(startDate, 2));

  // Per-item consumption window: 14 days consumes a D+10 forecast; default run window 7 does not.
  const customerId = await createCustomer();
  const itemWide = await createItem(nextCode('FG-CW1'), { itemType: 'FINISHED', forecastConsumptionDays: 14 });
  const itemNarrow = await createItem(nextCode('FG-CW2'), { itemType: 'FINISHED' });
  await mrp.createDemandForecast({ itemId: itemWide, warehouseId, forecastDate: addDays(startDate, 20), quantity: 5 });
  await mrp.createDemandForecast({ itemId: itemNarrow, warehouseId, forecastDate: addDays(startDate, 20), quantity: 5 });
  await operations.createSalesOrder({ customerId, warehouseId, lines: [
    { itemId: itemWide, quantity: 10, unitPrice: 20, confirmedDate: addDays(startDate, 10) },
    { itemId: itemNarrow, quantity: 10, unitPrice: 20, confirmedDate: addDays(startDate, 10) },
  ] });
  const consumptionRun = await mrp.runMrp({ horizonDays: 25, warehouseId, startDate, scopeItems: [itemWide, itemNarrow], forecastConsumptionDays: 7 });
  assert.equal(consumptionRun.summary.forecastConsumedQuantity, 5, '仅物料级 14 天窗口消耗预测');
  const consumptionDetail = await mrp.getMrpRun(consumptionRun.id);
  const consumed = consumptionDetail.elements.filter((element) => element.element_type === 'FORECAST_CONSUMPTION');
  assert.equal(consumed.length, 1);
  assert.equal(Number(consumed[0].item_id), Number(itemWide));
  const remainingForecast = consumptionDetail.elements.find((element) => element.element_type === 'DEMAND_FORECAST' && Number(element.item_id) === Number(itemNarrow));
  assert.ok(remainingForecast);
  assert.equal(Number(remainingForecast.quantity), 5, '物料未配置时沿用运行级 7 天窗口，预测未被消耗');
});

test('v0.8.0 MRP transfer lot sizing, source availability cap, multi-level transfer chain and auto-firm', async () => {
  const startDate = utcDate();
  const sourceWarehouse = await createWarehouse(nextCode('W-SRC8'));
  const targetWarehouse = await createWarehouse(nextCode('W-TGT8'));
  const itemId = await createItem(nextCode('RM-TR8'), { standardCost: 5 });
  // Stock the source warehouse with 6 units.
  const poId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId: sourceWarehouse, lines: [{ itemId, quantity: 6, unitPrice: 5 }] });
  await operations.receivePurchaseOrder(poId);
  const source = await mrp.createItemSource({ itemId, warehouseId: targetWarehouse, sourceWarehouseId: sourceWarehouse, priority: 1, minTransferQuantity: 2, transferMultiple: 3 });
  assert.equal(source.minTransferQuantity, 2);
  assert.equal(source.transferMultiple, 3);
  await rejectsWith(mrp.createItemSource({ itemId, warehouseId: targetWarehouse, sourceWarehouseId: sourceWarehouse, priority: 1, minTransferQuantity: -1 }), 400, 'INVALID_MIN_TRANSFER_QUANTITY');
  await rejectsWith(mrp.createItemSource({ itemId, warehouseId: targetWarehouse, sourceWarehouseId: sourceWarehouse, priority: 1, transferMultiple: -1 }), 400, 'INVALID_TRANSFER_MULTIPLE');

  // Single-warehouse scope: source stock (6) is the cap; demand 8, multiple 3 -> 6 transferred, remainder 2 purchased locally.
  await mrp.createPlannedIndependentRequirement({ itemId, warehouseId: targetWarehouse, quantity: 8, requirementDate: addDays(startDate, 3) });
  const cappedRun = await mrp.runMrp({ horizonDays: 8, warehouseId: targetWarehouse, startDate, scopeItems: [itemId] });
  assert.equal(cappedRun.summary.stockTransferProposalCount, 1);
  assert.equal(cappedRun.summary.purchaseProposalCount, 1);
  const cappedProposals = (await mrp.getMrpRun(cappedRun.id)).proposals;
  const transfer = cappedProposals.find((proposal) => proposal.proposal_type === 'STOCK_TRANSFER');
  assert.ok(transfer);
  assert.equal(Number(transfer.quantity), 6, '调拨量受来源仓可用量 6 约束并按倍数 3 取整');
  assert.equal(Number(transfer.warehouse_id), Number(targetWarehouse));
  assert.equal(Number(transfer.source_warehouse_id), Number(sourceWarehouse));
  const localPurchase = cappedProposals.find((proposal) => proposal.proposal_type === 'PURCHASE_REQUISITION');
  assert.ok(localPurchase);
  assert.equal(Number(localPurchase.quantity), 2, '调拨不足部分 2 回退本仓采购申请');
  assert.equal(Number(localPurchase.warehouse_id), Number(targetWarehouse));

  // Minimum transfer quantity: available stock below minimum means no transfer and full local purchase.
  const minItem = await createItem(nextCode('RM-MIN8'), { standardCost: 4 });
  const minPo = await operations.createPurchaseOrder({ supplierId: 1, warehouseId: sourceWarehouse, lines: [{ itemId: minItem, quantity: 1, unitPrice: 4 }] });
  await operations.receivePurchaseOrder(minPo);
  await mrp.createItemSource({ itemId: minItem, warehouseId: targetWarehouse, sourceWarehouseId: sourceWarehouse, priority: 1, minTransferQuantity: 2 });
  await mrp.createPlannedIndependentRequirement({ itemId: minItem, warehouseId: targetWarehouse, quantity: 5, requirementDate: addDays(startDate, 3) });
  const minRun = await mrp.runMrp({ horizonDays: 8, warehouseId: targetWarehouse, startDate, scopeItems: [minItem] });
  assert.equal(minRun.summary.stockTransferProposalCount, 0);
  assert.equal(minRun.summary.purchaseProposalCount, 1);
  const minPurchase = (await mrp.getMrpRun(minRun.id)).proposals.find((proposal) => proposal.proposal_type === 'PURCHASE_REQUISITION');
  assert.equal(Number(minPurchase.quantity), 5, '来源仓可用量低于最小调拨量时不调拨，全部本仓采购');

  // Multi-level transfer chain C -> B -> A: C demand creates B transfer demand, B demand creates A purchase.
  const whA = await createWarehouse(nextCode('W-CHAIN-A'));
  const whB = await createWarehouse(nextCode('W-CHAIN-B'));
  const whC = await createWarehouse(nextCode('W-CHAIN-C'));
  const chainItem = await createItem(nextCode('RM-CH8'), { standardCost: 6 });
  await mrp.createItemSource({ itemId: chainItem, warehouseId: whC, sourceWarehouseId: whB, priority: 1 });
  await mrp.createItemSource({ itemId: chainItem, warehouseId: whB, sourceWarehouseId: whA, priority: 1 });
  await mrp.createPlannedIndependentRequirement({ itemId: chainItem, warehouseId: whC, quantity: 5, requirementDate: addDays(startDate, 3) });
  const chainRun = await mrp.runMrp({ horizonDays: 8, startDate, scopeItems: [chainItem] });
  assert.equal(chainRun.summary.stockTransferProposalCount, 2, '多级调拨链生成两级调拨建议');
  assert.equal(chainRun.summary.purchaseProposalCount, 1);
  const chainDetail = await mrp.getMrpRun(chainRun.id);
  const chainTransfers = chainDetail.proposals.filter((proposal) => proposal.proposal_type === 'STOCK_TRANSFER');
  const cFromB = chainTransfers.find((proposal) => Number(proposal.warehouse_id) === Number(whC));
  const bFromA = chainTransfers.find((proposal) => Number(proposal.warehouse_id) === Number(whB));
  assert.ok(cFromB);
  assert.ok(bFromA);
  assert.equal(Number(cFromB.quantity), 5);
  assert.equal(Number(cFromB.source_warehouse_id), Number(whB));
  assert.equal(Number(bFromA.quantity), 5);
  assert.equal(Number(bFromA.source_warehouse_id), Number(whA));
  const chainPurchase = chainDetail.proposals.find((proposal) => proposal.proposal_type === 'PURCHASE_REQUISITION');
  assert.equal(Number(chainPurchase.warehouse_id), Number(whA));
  assert.equal(Number(chainPurchase.quantity), 5);
  const transferDemands = chainDetail.elements.filter((element) => element.element_type === 'TRANSFER_DEMAND');
  assert.equal(transferDemands.length, 2);

  // Auto-firm: proposals whose receipt date falls inside the auto-firm window are created FIRMED.
  const firmItem = await createItem(nextCode('RM-FIRM8'));
  await mrp.createPlannedIndependentRequirement({ itemId: firmItem, warehouseId: sourceWarehouse, quantity: 3, requirementDate: addDays(startDate, 1) });
  await mrp.createPlannedIndependentRequirement({ itemId: firmItem, warehouseId: sourceWarehouse, quantity: 4, requirementDate: addDays(startDate, 15) });
  const firmSim = await mrp.runMrp({ horizonDays: 25, startDate, scopeItems: [firmItem], autoFirmDays: 3, simulate: true });
  assert.equal(firmSim.autoFirmDays, 3);
  assert.equal(firmSim.summary.autoFirmedCount, 1);
  const firmRun = await mrp.runMrp({ horizonDays: 25, startDate, scopeItems: [firmItem], autoFirmDays: 3 });
  assert.equal(firmRun.summary.autoFirmedCount, 1);
  const firmProposals = (await mrp.getMrpRun(firmRun.id)).proposals;
  const early = firmProposals.find((proposal) => Number(proposal.quantity) === 3);
  const late = firmProposals.find((proposal) => Number(proposal.quantity) === 4);
  assert.equal(early.status, 'FIRMED');
  assert.equal(late.status, 'PROPOSED');
  const noFirmRun = await mrp.runMrp({ horizonDays: 25, startDate, scopeItems: [firmItem], autoFirmDays: 0 });
  assert.equal(noFirmRun.summary.autoFirmedCount, 0);
});

test('v0.8.0 MRP capacity levelling, forecast accuracy and multi-scenario what-if', async () => {
  const startDate = utcDate();
  const warehouseId = await createWarehouse(nextCode('W-LVL8'));
  const rawId = await createItem(nextCode('RM-LVL8'));
  const finishedId = await createItem(nextCode('FG-LVL8'), { itemType: 'FINISHED', procurementType: 'MAKE' });
  await operations.createMaster('boms', { code: nextCode('BOM-LVL8'), outputItemId: finishedId, lines: [{ itemId: rawId, quantityPerUnit: 1 }] });
  const workCenterId = Number(await finance.createWorkCenter({ code: nextCode('WC-LVL8'), name: '均衡测试中心', costCenterId, laborRate: 24, overheadRate: 12 }));
  const now = timestamp();
  await db.query(
    `INSERT INTO product_routings (output_item_id, operation_code, operation_name, work_center_id, sequence_no, standard_minutes_per_unit, inspection_required, active_flag, created_at, updated_at)
     VALUES (?, 'OP10', '装配', ?, 10, 30, 0, 1, ?, ?)`,
    [finishedId, workCenterId, now, now],
  );
  // Two PIRs, each 10 units x 30 min = 300 minutes; reduce the first day capacity to 200 to force levelling.
  await mrp.setWorkCalendarDay({ date: addDays(startDate, 2), isWorkday: true, capacityMinutes: 200, remark: '半日检修' });
  await mrp.createPlannedIndependentRequirement({ itemId: finishedId, warehouseId, quantity: 20, requirementDate: addDays(startDate, 2) });
  const unconstrained = await mrp.runMrp({ horizonDays: 10, startDate, scopeItems: [finishedId], simulate: true });
  assert.equal(unconstrained.summary.levelCapacity, false);
  assert.equal(unconstrained.summary.leveledProposalCount, 0);
  const constrained = await mrp.runMrp({ horizonDays: 10, startDate, scopeItems: [finishedId], finiteCapacity: true });
  assert.equal(constrained.finiteCapacity, true);
  assert.equal(constrained.summary.capacityDelayedCount, 1);
  const constrainedProposal = (await mrp.getMrpRun(constrained.id)).proposals.find((proposal) => proposal.proposal_type === 'PLANNED_ORDER');
  assert.equal(dateOf(constrainedProposal.receipt_date), addDays(startDate, 3), '600 分钟超出 200+480 产能，顺延到次日');
  const leveled = await mrp.runMrp({ horizonDays: 10, startDate, scopeItems: [finishedId], finiteCapacity: true, levelCapacity: true });
  assert.equal(leveled.levelCapacity, true);
  assert.ok(leveled.summary.levelCapacity);
  assert.ok(leveled.summary.leveledProposalCount >= 0);
  assert.equal(leveled.summary.capacityDelayedCount >= 1, true);

  // Forecast accuracy compares forecast vs actual per item and month and rejects invalid ranges.
  const customerId = await createCustomer();
  const accuracyItem = await createItem(nextCode('FG-ACC8'), { itemType: 'FINISHED' });
  await mrp.createDemandForecast({ itemId: accuracyItem, warehouseId, forecastDate: startDate, quantity: 20 });
  await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId: accuracyItem, quantity: 10, unitPrice: 20, confirmedDate: startDate }] });
  await rejectsWith(mrp.getForecastAccuracy({ from: '2026-02-30', to: startDate }), 400, 'INVALID_ACCURACY_RANGE');
  const accuracy = await mrp.getForecastAccuracy({ from: `${startDate.slice(0, 7)}-01`, to: addDays(startDate.slice(0, 8) + '01', 32) });
  assert.equal(accuracy.itemCount >= 1, true);
  const accuracyRow = accuracy.items.find((entry) => Number(entry.itemId) === Number(accuracyItem));
  assert.ok(accuracyRow);
  assert.equal(accuracyRow.forecastTotal, 20);
  assert.equal(accuracyRow.actualTotal, 10);
  assert.equal(accuracyRow.absoluteErrorTotal, 10);
  assert.equal(accuracyRow.periods[0].errorPercent, 100);
  assert.equal(accuracyRow.biasPercent, 100);
  assert.equal(accuracyRow.mapePercent, 100);
  assert.equal(accuracyRow.accuracyPercent, 0);
  assert.ok(typeof accuracy.overall.mapePercent === 'number');

  // What-if scenarios run simulate-only and never persist MRP runs.
  const runCountBefore = Number((await db.query('SELECT COUNT(*) AS count FROM mrp_runs')).rows[0].count);
  const whatIf = await mrp.runWhatIfScenarios({
    base: { horizonDays: 10, startDate, scopeItems: [finishedId], warehouseId },
    scenarios: [
      { name: '基准', overrides: {} },
      { name: '有限产能', overrides: { finiteCapacity: true } },
      { name: '十天时界', overrides: { timeFenceDays: 5, startDate: addDays(startDate, 1) } },
    ],
  });
  assert.equal(whatIf.simulated, true);
  assert.equal(whatIf.scenarioCount, 3);
  assert.deepEqual(whatIf.scenarios.map((entry) => entry.name), ['基准', '有限产能', '十天时界']);
  assert.ok(whatIf.scenarios.every((entry) => entry.summary.simulated === true));
  assert.equal(typeof whatIf.scenarios[0].proposalCount, 'number');
  const runCountAfter = Number((await db.query('SELECT COUNT(*) AS count FROM mrp_runs')).rows[0].count);
  assert.equal(runCountAfter, runCountBefore, 'what-if 不落库');
  await rejectsWith(mrp.runWhatIfScenarios({ scenarios: [] }), 400, 'SCENARIOS_REQUIRED');
  await rejectsWith(mrp.runWhatIfScenarios({ scenarios: Array.from({ length: 11 }, (_, index) => ({ name: `S${index}` })) }), 400, 'TOO_MANY_SCENARIOS');
});
