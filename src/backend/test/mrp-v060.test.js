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
let addDays;
let utcDate;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-mrp-v060-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  mrp = await import('../src/mrp.js');
  ({ utcDate } = await import('../src/accounting.js'));
  addDays = mrp.addDays;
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
const nextCode = (prefix) => `${prefix}-${++sequence}`;

test('factory calendar skips non-working days when offsetting lead time release dates', async () => {
  const warehouseId = await operations.createMaster('warehouses', { code: nextCode('W-CAL'), name: '日历仓' });
  const itemId = await operations.createMaster('items', { code: nextCode('RM-CAL'), name: '日历原料', itemType: 'RAW', unit: '件', standardCost: 5, procurementType: 'PURCHASE', leadTimeDays: 2 });
  const startDate = utcDate();
  const requirementDate = addDays(startDate, 6);
  const holiday = addDays(requirementDate, -1);
  await mrp.setWorkCalendarDay({ date: holiday, isWorkday: false, remark: '工厂停电' });
  await mrp.createPlannedIndependentRequirement({ itemId, warehouseId, quantity: 5, requirementDate });
  const run = await mrp.runMrp({ horizonDays: 10, warehouseId, startDate, scopeItems: [itemId] });
  assert.equal(run.algorithmVersion, 'MRP-1.2');
  assert.equal(run.summary.calendarAdjustedCount, 1);
  const detail = await mrp.getMrpRun(run.id);
  assert.equal(detail.proposals.length, 1);
  const proposal = detail.proposals[0];
  assert.equal(proposal.proposal_type, 'PURCHASE_REQUISITION');
  assert.equal(String(proposal.receipt_date).slice(0, 10), requirementDate);
  assert.equal(String(proposal.release_date).slice(0, 10), addDays(requirementDate, -3));
  assert.equal(Number(proposal.quantity), 5);
  assert.equal(proposal.exception_code, null);
  assert.match(proposal.reason, /工厂日历调整/);
  const calendar = await mrp.listWorkCalendar({ from: holiday, to: holiday });
  assert.equal(calendar.length, 1);
  assert.equal(Number(calendar[0].is_workday), 0);
});

test('demand forecast is consumed by nearby sales orders and the remainder drives planning', async () => {
  const warehouseId = await operations.createMaster('warehouses', { code: nextCode('W-FC'), name: '预测仓' });
  const itemId = await operations.createMaster('items', { code: nextCode('FG-FC'), name: '预测成品', itemType: 'FINISHED', unit: '件', standardCost: 20, procurementType: 'PURCHASE', leadTimeDays: 0 });
  const customerId = await operations.createMaster('customers', { code: nextCode('CUS-FC'), name: '预测客户', creditLimit: 0, paymentDays: 30 });
  const startDate = utcDate();
  const forecastDate = addDays(startDate, 8);
  const forecast = await mrp.createDemandForecast({ itemId, warehouseId, forecastDate, quantity: 10, remark: '月度滚动预测' });
  await operations.createSalesOrder({ customerId, warehouseId, lines: [{ itemId, quantity: 4, unitPrice: 25, confirmedDate: forecastDate }] });

  const run = await mrp.runMrp({ horizonDays: 12, warehouseId, startDate, scopeItems: [itemId], forecastConsumptionDays: 7 });
  assert.equal(run.summary.forecastConsumedQuantity, 4);
  assert.equal(run.summary.forecastRemainingQuantity, 6);
  assert.equal(run.summary.forecastDemandCount, 1);
  const detail = await mrp.getMrpRun(run.id);
  assert.equal(detail.proposals.length, 1);
  assert.equal(Number(detail.proposals[0].quantity), 10);
  assert.equal(String(detail.proposals[0].receipt_date).slice(0, 10), forecastDate);
  const consumption = detail.elements.find((element) => element.element_type === 'FORECAST_CONSUMPTION');
  assert.ok(consumption);
  assert.equal(Number(consumption.quantity), 4);
  assert.equal(Number(consumption.included_flag), 0);
  const forecastElement = detail.elements.find((element) => element.element_type === 'DEMAND_FORECAST');
  assert.equal(Number(forecastElement.quantity), 6);
  assert.match(forecastElement.reason, /FORECAST_PARTIALLY_CONSUMED:4/);

  const cancelled = await mrp.cancelDemandForecast(forecast.id);
  assert.equal(cancelled.status, 'CANCELLED');
  await rejectsWith(mrp.cancelDemandForecast(forecast.id), 409, 'FORECAST_NOT_OPEN');
  const afterCancel = await mrp.runMrp({ horizonDays: 12, warehouseId, startDate, scopeItems: [itemId], forecastConsumptionDays: 7 });
  assert.equal(afterCancel.summary.forecastConsumedQuantity, 0);
  assert.equal(afterCancel.summary.forecastDemandCount, 0);
  const afterDetail = await mrp.getMrpRun(afterCancel.id);
  assert.equal(afterDetail.proposals.length, 1);
  assert.equal(Number(afterDetail.proposals[0].quantity), 4);
  const forecastList = await mrp.listDemandForecasts({ status: 'CANCELLED' });
  assert.ok(forecastList.some((entry) => entry.id === forecast.id));
});

test('distribution warehouse demand creates a stock transfer proposal that replenishes the source warehouse and converts to a transfer order', async () => {
  const sourceWarehouseId = await operations.createMaster('warehouses', { code: nextCode('W-SRC'), name: '中心仓' });
  const targetWarehouseId = await operations.createMaster('warehouses', { code: nextCode('W-DST'), name: '分销仓' });
  assert.ok(targetWarehouseId > sourceWarehouseId);
  const itemId = await operations.createMaster('items', { code: nextCode('RM-ST'), name: '调拨物料', itemType: 'RAW', unit: '件', standardCost: 3, procurementType: 'PURCHASE', leadTimeDays: 0, sourceWarehouseId });
  const startDate = utcDate();
  const requirementDate = addDays(startDate, 3);
  await mrp.createPlannedIndependentRequirement({ itemId, warehouseId: targetWarehouseId, quantity: 8, requirementDate });

  const run = await mrp.runMrp({ horizonDays: 8, startDate, scopeItems: [itemId] });
  assert.equal(run.summary.stockTransferProposalCount, 1);
  assert.equal(run.summary.purchaseProposalCount, 1);
  const detail = await mrp.getMrpRun(run.id);
  assert.equal(detail.proposals.length, 2);
  const transferProposal = detail.proposals.find((proposal) => proposal.proposal_type === 'STOCK_TRANSFER');
  assert.ok(transferProposal);
  assert.equal(Number(transferProposal.warehouse_id), targetWarehouseId);
  assert.equal(Number(transferProposal.source_warehouse_id), sourceWarehouseId);
  assert.equal(Number(transferProposal.quantity), 8);
  assert.equal(String(transferProposal.receipt_date).slice(0, 10), requirementDate);
  const sourceProposal = detail.proposals.find((proposal) => proposal.proposal_type === 'PURCHASE_REQUISITION');
  assert.ok(sourceProposal);
  assert.equal(Number(sourceProposal.warehouse_id), sourceWarehouseId);
  assert.equal(Number(sourceProposal.quantity), 8);
  const transferDemand = detail.elements.find((element) => element.element_type === 'TRANSFER_DEMAND');
  assert.ok(transferDemand);
  assert.equal(Number(transferDemand.warehouse_id), sourceWarehouseId);
  assert.equal(Number(transferDemand.quantity), 8);

  const converted = await mrp.convertProposal(transferProposal.id);
  assert.equal(converted.status, 'CONVERTED');
  assert.equal(converted.documentType, 'STOCK_TRANSFER');
  assert.equal(converted.existing, false);
  assert.ok(converted.documentId > 0);
  assert.match(converted.documentNo, /^TR-/);
  const transfer = await db.query('SELECT * FROM stock_transfers WHERE id=?', [converted.documentId]);
  assert.equal(Number(transfer.rows[0].from_warehouse_id), sourceWarehouseId);
  assert.equal(Number(transfer.rows[0].to_warehouse_id), targetWarehouseId);
  assert.equal(Number(transfer.rows[0].quantity), 8);
  assert.equal(transfer.rows[0].status, 'CREATED');
  assert.equal(String(transfer.rows[0].expected_date).slice(0, 10), requirementDate);
  const again = await mrp.convertProposal(transferProposal.id);
  assert.equal(again.existing, true);
  assert.equal(again.documentId, converted.documentId);
  assert.equal(again.documentNo, converted.documentNo);
});

test('time fence freezes proposals, simulation does not persist, and run comparison reports quantity changes', async () => {
  const warehouseId = await operations.createMaster('warehouses', { code: nextCode('W-TF'), name: '时界仓' });
  const itemId = await operations.createMaster('items', { code: nextCode('RM-TF'), name: '时界原料', itemType: 'RAW', unit: '件', standardCost: 2, procurementType: 'PURCHASE', leadTimeDays: 0 });
  const startDate = utcDate();
  const requirementDate = addDays(startDate, 1);
  const firstPir = await mrp.createPlannedIndependentRequirement({ itemId, warehouseId, quantity: 5, requirementDate });

  const fenced = await mrp.runMrp({ horizonDays: 6, warehouseId, startDate, scopeItems: [itemId], timeFenceDays: 3 });
  assert.equal(fenced.timeFenceDays, 3);
  assert.equal(fenced.summary.timeFenceSkippedCount, 1);
  assert.equal(fenced.summary.exceptions.INSIDE_TIME_FENCE, 1);
  const fencedDetail = await mrp.getMrpRun(fenced.id);
  assert.equal(fencedDetail.proposals.length, 1);
  assert.equal(String(fencedDetail.proposals[0].release_date).slice(0, 10), addDays(startDate, 3));
  assert.ok(String(fencedDetail.proposals[0].release_date).slice(0, 10) > addDays(startDate, 2));
  const storedRun = (await db.query('SELECT time_fence_days FROM mrp_runs WHERE id=?', [fenced.id])).rows[0];
  assert.equal(Number(storedRun.time_fence_days), 3);

  const runCountBefore = Number((await db.query('SELECT COUNT(*) AS count FROM mrp_runs')).rows[0].count);
  const simulated = await mrp.runMrp({ horizonDays: 6, warehouseId, startDate, scopeItems: [itemId], simulate: true });
  assert.equal(simulated.simulated, true);
  assert.equal(simulated.id, null);
  assert.equal(simulated.status, 'SIMULATED');
  assert.equal(simulated.summary.simulated, true);
  assert.equal(simulated.proposals.length, 1);
  assert.ok(simulated.proposals[0].id < 0);
  assert.equal(simulated.proposals[0].run_id, null);
  assert.equal(Number(simulated.proposals[0].quantity), 5);
  const runCountAfter = Number((await db.query('SELECT COUNT(*) AS count FROM mrp_runs')).rows[0].count);
  assert.equal(runCountAfter, runCountBefore);

  const baseRun = await mrp.runMrp({ horizonDays: 6, warehouseId, startDate, scopeItems: [itemId] });
  assert.equal(baseRun.summary.proposalCount, 1);
  await mrp.createPlannedIndependentRequirement({ itemId, warehouseId, quantity: 5, requirementDate });
  const compareRun = await mrp.runMrp({ horizonDays: 6, warehouseId, startDate, scopeItems: [itemId] });
  assert.equal(compareRun.summary.proposalCount, 1);
  const compareDetail = await mrp.getMrpRun(compareRun.id);
  assert.equal(Number(compareDetail.proposals[0].quantity), 10);

  const comparison = await mrp.compareMrpRuns(baseRun.id, compareRun.id);
  assert.equal(comparison.summary.baseProposalCount, 1);
  assert.equal(comparison.summary.compareProposalCount, 1);
  assert.equal(comparison.summary.changed, 1);
  assert.equal(comparison.summary.added, 0);
  assert.equal(comparison.summary.removed, 0);
  assert.equal(comparison.summary.netQuantityDelta, 5);
  assert.equal(comparison.changes[0].changeType, 'CHANGED');
  assert.equal(comparison.changes[0].itemId, itemId);
  assert.equal(comparison.changes[0].baseQuantity, 5);
  assert.equal(comparison.changes[0].compareQuantity, 10);
  assert.equal(comparison.changes[0].delta, 5);

  const secondPirId = Number((await db.query("SELECT id FROM planned_independent_requirements WHERE item_id=? AND quantity=5 ORDER BY id DESC LIMIT 1", [itemId])).rows[0].id);
  await mrp.cancelPlannedIndependentRequirement(firstPir.id);
  await mrp.cancelPlannedIndependentRequirement(secondPirId);
  const emptyRun = await mrp.runMrp({ horizonDays: 6, warehouseId, startDate, scopeItems: [itemId] });
  assert.equal(emptyRun.summary.proposalCount, 0);
  const removal = await mrp.compareMrpRuns(compareRun.id, emptyRun.id);
  assert.equal(removal.summary.removed, 1);
  assert.equal(removal.summary.netQuantityDelta, -10);
  assert.equal(removal.changes[0].changeType, 'REMOVED');
  assert.equal(removal.changes[0].compareQuantity, 0);
  await rejectsWith(mrp.compareMrpRuns(999999, emptyRun.id), 404, 'MRP_RUN_NOT_FOUND');
});
