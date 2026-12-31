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
let productionAdvanced;
let finance;
let utcDate;
let costCenterId;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-v081-production-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  productionAdvanced = await import('../src/production-advanced.js');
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
const timestamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

async function createWorkCenter() {
  const code = nextCode('WC81');
  return Number(await finance.createWorkCenter({ code, name: '测试工作中心', costCenterId, laborRate: 24, overheadRate: 12 }));
}

async function createItem(code, { itemType = 'FINISHED', standardCost = 10, procurementType = 'MAKE', setupGroup } = {}) {
  const input = { code, name: `物料${code}`, itemType, unit: '件', standardCost, procurementType };
  if (setupGroup) input.setupGroup = setupGroup;
  return operations.createMaster('items', input);
}

async function addRouting(outputItemId, workCenterId, options = {}) {
  const now = timestamp();
  await db.query(
    `INSERT INTO product_routings (output_item_id, operation_code, operation_name, work_center_id, sequence_no, standard_minutes_per_unit, inspection_required, setup_minutes, parallel_machines, active_flag, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, 1, ?, ?)`,
    [outputItemId, options.code ?? 'OP10', `工序${options.code ?? 'OP10'}`, workCenterId, options.sequenceNo ?? 10, options.minutes ?? 10, options.setupMinutes ?? 20, options.parallelMachines ?? 1, now, now],
  );
}

test('v0.8.1 production: changeover matrix and task-level parallel machine scheduling', async () => {
  const workCenterId = await createWorkCenter();
  await rejectsWith(productionAdvanced.createSetupMatrix({ workCenterId: 999999, fromGroup: 'A', toGroup: 'B', setupMinutes: 10 }), 400, 'WORK_CENTER_NOT_FOUND');
  await rejectsWith(productionAdvanced.createSetupMatrix({ workCenterId, fromGroup: '', toGroup: 'B', setupMinutes: 10 }), 400, 'INVALID_SETUP_GROUP');
  await rejectsWith(productionAdvanced.createSetupMatrix({ workCenterId, fromGroup: 'A', toGroup: 'B', setupMinutes: -1 }), 400, 'INVALID_SETUP_MINUTES');
  const created = await productionAdvanced.createSetupMatrix({ workCenterId, fromGroup: 'red', toGroup: 'blue', setupMinutes: 30 });
  assert.equal(created.fromGroup, 'RED');
  assert.equal(created.toGroup, 'BLUE');
  assert.equal(created.updated, false);
  const updated = await productionAdvanced.createSetupMatrix({ workCenterId, fromGroup: 'RED', toGroup: 'BLUE', setupMinutes: 45 });
  assert.equal(updated.updated, true);
  assert.equal(updated.setupMinutes, 45);
  await productionAdvanced.createSetupMatrix({ workCenterId, fromGroup: 'BLUE', toGroup: 'GREEN', setupMinutes: 60 });
  const matrices = await productionAdvanced.listSetupMatrices({ workCenterId });
  assert.equal(matrices.length, 2);
  assert.ok(matrices.some((entry) => entry.fromGroup === 'RED' && entry.toGroup === 'BLUE' && entry.setupMinutes === 45 && entry.workCenterCode));
  assert.equal((await productionAdvanced.listSetupMatrices()).length >= 2, true);

  const rawId = await createItem(nextCode('RM-CHG'), { itemType: 'RAW', procurementType: 'PURCHASE', standardCost: 5 });
  const itemRed = await createItem(nextCode('FG-RED'), { setupGroup: 'RED' });
  const itemBlue = await createItem(nextCode('FG-BLUE'), { setupGroup: 'BLUE' });
  const itemGreen = await createItem(nextCode('FG-GREEN'), { setupGroup: 'GREEN' });
  for (const itemId of [itemRed, itemBlue, itemGreen]) {
    await operations.createMaster('boms', { code: nextCode('BOM-CHG'), outputItemId: itemId, lines: [{ itemId: rawId, quantityPerUnit: 1 }] });
    await addRouting(itemId, workCenterId, { minutes: 10, setupMinutes: 20, parallelMachines: 2 });
  }
  const startDate = utcDate();
  const orderA = await operations.createProductionOrder({ outputItemId: itemRed, warehouseId: 1, quantity: 5, orderDate: startDate, dueDate: startDate });
  const orderB = await operations.createProductionOrder({ outputItemId: itemBlue, warehouseId: 1, quantity: 5, orderDate: startDate, dueDate: startDate });
  const orderC = await operations.createProductionOrder({ outputItemId: itemGreen, warehouseId: 1, quantity: 80, orderDate: startDate, dueDate: addDays(startDate, 3) });
  const orderD = await operations.createProductionOrder({ outputItemId: itemGreen, warehouseId: 1, quantity: 5, orderDate: startDate, dueDate: addDays(startDate, 4) });

  const result = await productionAdvanced.scheduleProductionOperations({ startDate, horizonDays: 8 });
  const findOrder = (orderId) => result.orders.find((entry) => Number(entry.orderId) === Number(orderId));
  // Order A (RED) is the first task on machine 1: fallback routing setup (20) applies, 5*10+20 = 70 minutes.
  const opA = findOrder(orderA).operations[0];
  assert.equal(opA.machineNo, 1);
  assert.equal(opA.setupMinutes, 20);
  assert.equal(opA.minutes, 70);
  assert.equal(opA.scheduledStartDate, startDate);
  assert.equal(opA.scheduledEndDate, startDate);
  // Order B (BLUE) follows RED on machine 1: changeover matrix 45 minutes; machine 2 has no history (20 setup)
  // and both finish on the same day, so the tie-break picks machine 1.
  const opB = findOrder(orderB).operations[0];
  assert.equal(opB.machineNo, 1);
  assert.equal(opB.setupMinutes, 45);
  assert.equal(opB.minutes, 95);
  assert.equal(opB.scheduledEndDate, startDate);
  // Order C (GREEN, 80 units = 800 min): machine 1 needs 60 min changeover (BLUE->GREEN) and spills to day 3,
  // machine 2 needs only the 20 min fallback setup and finishes on day 2 -> task assigned to machine 2.
  const opC = findOrder(orderC).operations[0];
  assert.equal(opC.machineNo, 2);
  assert.equal(opC.setupMinutes, 20);
  assert.equal(opC.minutes, 820);
  assert.equal(opC.scheduledStartDate, startDate);
  assert.equal(opC.scheduledEndDate, addDays(startDate, 1));
  // Order D (GREEN) on machine 1 has 60 min changeover (BLUE->GREEN) but finishes on day 1, beating machine 2.
  const opD = findOrder(orderD).operations[0];
  assert.equal(opD.machineNo, 1);
  assert.equal(opD.setupMinutes, 60);
  assert.equal(opD.minutes, 110);
  assert.equal(opD.scheduledEndDate, startDate);

  // Machine assignment is persisted on the operation rows.
  const storedA = (await db.query('SELECT machine_no, scheduled_minutes FROM production_operations WHERE production_order_id=?', [orderA])).rows[0];
  assert.equal(Number(storedA.machine_no), 1);
  assert.equal(Number(storedA.scheduled_minutes), 70);
  const storedC = (await db.query('SELECT machine_no, scheduled_minutes FROM production_operations WHERE production_order_id=?', [orderC])).rows[0];
  assert.equal(Number(storedC.machine_no), 2);
  assert.equal(Number(storedC.scheduled_minutes), 820);
});

test('v0.8.1 production: subcontract price tiers, loss allowance and material issue', async () => {
  const rawId = await createItem(nextCode('RM-TIER'), { itemType: 'RAW', procurementType: 'PURCHASE', standardCost: 10 });
  const finishedId = await createItem(nextCode('FG-TIER'), { procurementType: 'PURCHASE', standardCost: 40 });
  await operations.createMaster('boms', { code: nextCode('BOM-TIER'), outputItemId: finishedId, lines: [{ itemId: rawId, quantityPerUnit: 2 }] });
  const poId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId: 1, lines: [{ itemId: rawId, quantity: 100, unitPrice: 10 }] });
  await operations.receivePurchaseOrder(poId);

  await rejectsWith(productionAdvanced.createSubcontractPriceTier({ supplierId: 999999, itemId: finishedId, minQuantity: 1, unitPrice: 10 }), 400, 'SUPPLIER_NOT_FOUND');
  await rejectsWith(productionAdvanced.createSubcontractPriceTier({ supplierId: 1, itemId: 999999, minQuantity: 1, unitPrice: 10 }), 400, 'ITEM_NOT_FOUND');
  await rejectsWith(productionAdvanced.createSubcontractPriceTier({ supplierId: 1, itemId: finishedId, minQuantity: 0, unitPrice: 10 }), 400, 'INVALID_MIN_QUANTITY');
  await rejectsWith(productionAdvanced.createSubcontractPriceTier({ supplierId: 1, itemId: finishedId, minQuantity: 1, unitPrice: -1 }), 400, 'INVALID_UNIT_PRICE');
  const tier1 = await productionAdvanced.createSubcontractPriceTier({ supplierId: 1, itemId: finishedId, minQuantity: 1, unitPrice: 10 });
  assert.equal(tier1.unitPriceCents, 1000);
  await productionAdvanced.createSubcontractPriceTier({ supplierId: 1, itemId: finishedId, minQuantity: 10, unitPrice: 8 });
  const tier50 = await productionAdvanced.createSubcontractPriceTier({ supplierId: 1, itemId: finishedId, minQuantity: 50, unitPriceCents: 600 });
  assert.equal(tier50.unitPriceCents, 600);
  const updatedTier = await productionAdvanced.createSubcontractPriceTier({ supplierId: 1, itemId: finishedId, minQuantity: 1, unitPrice: 9.5 });
  assert.equal(updatedTier.updated, true);
  assert.equal(updatedTier.unitPriceCents, 950);
  const tiers = await productionAdvanced.listSubcontractPriceTiers({ supplierId: 1, itemId: finishedId });
  assert.deepEqual(tiers.map((entry) => entry.minQuantity), [1, 10, 50]);
  assert.deepEqual(tiers.map((entry) => entry.unitPriceCents), [950, 800, 600]);
  assert.ok(tiers[0].supplierCode && tiers[0].itemCode);

  // Tier selection: quantity 12 -> tier 10 (800); quantity 60 -> tier 50 (600).
  await rejectsWith(productionAdvanced.createSubcontractOrder({ supplierId: 1, warehouseId: 1, itemId: finishedId, quantity: 12, lossRatePercent: 101 }), 400, 'INVALID_LOSS_RATE');
  const order = await productionAdvanced.createSubcontractOrder({ supplierId: 1, warehouseId: 1, itemId: finishedId, quantity: 12, lossRatePercent: 10 });
  assert.equal(order.feeUnitCents, 800);
  assert.equal(order.priceTierApplied, true);
  assert.equal(order.priceTierMinQuantity, 10);
  assert.equal(order.lossRatePercent, 10);
  assert.equal(order.components[0].requiredQuantity, 24);
  assert.equal(order.components[0].lossQuantity, 2.4);
  const storedOrder = (await db.query('SELECT fee_unit_cents, loss_rate_percent FROM subcontract_orders WHERE id=?', [order.id])).rows[0];
  assert.equal(Number(storedOrder.fee_unit_cents), 800);
  assert.equal(Number(storedOrder.loss_rate_percent), 10);
  const storedComponent = (await db.query('SELECT required_quantity, loss_quantity FROM subcontract_order_components WHERE order_id=?', [order.id])).rows[0];
  assert.equal(Number(storedComponent.required_quantity), 24);
  assert.equal(Number(storedComponent.loss_quantity), 2.4);

  const largeOrder = await productionAdvanced.createSubcontractOrder({ supplierId: 1, warehouseId: 1, itemId: finishedId, quantity: 60 });
  assert.equal(largeOrder.feeUnitCents, 600);
  assert.equal(largeOrder.priceTierApplied, true);
  assert.equal(largeOrder.priceTierMinQuantity, 50);
  assert.equal(largeOrder.lossRatePercent, 0);
  // Explicit fee bypasses the tier table.
  const explicitOrder = await productionAdvanced.createSubcontractOrder({ supplierId: 1, warehouseId: 1, itemId: finishedId, quantity: 5, feeUnitPrice: 12.5 });
  assert.equal(explicitOrder.feeUnitCents, 1250);
  assert.equal(explicitOrder.priceTierApplied, false);

  // Material issue includes the loss allowance: 24 required + 2.4 loss = 26.4 issued.
  const issued = await productionAdvanced.issueSubcontractMaterials(order.id);
  assert.equal(issued.issued.length, 1);
  assert.equal(issued.issued[0].quantity, 26.4);
  const balance = (await db.query('SELECT quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [rawId])).rows[0];
  assert.equal(Number(balance.quantity), 73.6);
  await rejectsWith(productionAdvanced.issueSubcontractMaterials(order.id), 409, 'SUBCONTRACT_NOTHING_TO_ISSUE');
  const receipt = await productionAdvanced.receiveSubcontractOrder(order.id, { quantity: 12 });
  // 26.4 units at 10.00 = 264.00 material; fee 12 * 8.00 = 96.00; unit cost 30.00.
  assert.equal(receipt.materialCostCents, 26400);
  assert.equal(receipt.feeCents, 9600);
  assert.equal(receipt.unitCostCents, 3000);
  assert.equal(receipt.status, 'CLOSED');
});
