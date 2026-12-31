import test, { after } from 'node:test';
import assert from 'node:assert/strict';

// MySQL 8.0 integration test. Disabled by default so the regular SQLite suite stays self-contained.
// Run with: RUN_MYSQL_INTEGRATION=1 DB_NAME=erp_agent_test DB_HOST=127.0.0.1 DB_USER=root DB_PASSWORD=... npm run test:mysql
const enabled = process.env.RUN_MYSQL_INTEGRATION === '1';
const skipReason = enabled ? false : '未启用 MySQL 集成测试：需设置 RUN_MYSQL_INTEGRATION=1 并提供 MySQL 8.0 测试库（DB_NAME 必须包含 test）';

let closeDatabase;
let db;

after(async () => {
  if (closeDatabase) await closeDatabase();
});

test('MySQL 8.0 schema migration and core ERP flows', { skip: skipReason }, async () => {
  const databaseName = process.env.DB_NAME ?? '';
  if (!/test/i.test(databaseName)) throw new Error('MySQL 集成测试必须使用名称包含 test 的专用数据库（DB_NAME）');
  process.env.DB_CLIENT = 'mysql';
  const database = await import('../src/db.js');
  db = database.db;
  closeDatabase = database.closeDatabase;
  const operations = await import('../src/operations.js');
  const quality = await import('../src/quality.js');
  const mrp = await import('../src/mrp.js');
  const finance = await import('../src/finance.js');

  await database.initializeDatabase();
  const migrations = await db.query('SELECT version FROM schema_migrations ORDER BY version');
  const versions = migrations.rows.map((row) => row.version);
  for (const version of ['V001', 'V002', 'V003', 'V004']) assert.ok(versions.includes(version), `缺少迁移 ${version}`);
  assert.equal(database.dbClient, 'mysql');

  const suffix = Date.now().toString().slice(-7);
  const warehouseId = await operations.createMaster('warehouses', { code: `W-MY-${suffix}`, name: 'MySQL 测试仓' });
  const qcItemId = await operations.createMaster('items', {
    code: `FG-MY-${suffix}`, name: 'MySQL 质检成品', itemType: 'FINISHED', unit: '件', standardCost: 20,
    procurementType: 'PURCHASE', leadTimeDays: 2,
  });
  await quality.createInspectionPlan({
    planCode: `IP-MY-${suffix}`, planName: 'MySQL 检验计划', itemId: qcItemId,
    characteristics: [{ code: 'DIM', name: '尺寸', lowerLimit: 9, upperLimit: 11, sampleSize: 2 }],
  });
  // Use existing demo supplier 1 / customer 1 seeded by demo data.
  const purchaseOrderId = await operations.createPurchaseOrder({
    supplierId: 1, warehouseId,
    lines: [{ itemId: qcItemId, quantity: 5, unitPrice: 10 }],
  });
  const receipt = await operations.receivePurchaseOrder(purchaseOrderId);
  assert.equal(receipt.inspectionLots.length, 1);
  const lotId = receipt.inspectionLots[0].lotId;
  const lot = await quality.getInspectionLot(lotId);
  const characteristicId = Number(lot.characteristics[0].id);
  await quality.recordInspectionResult(lotId, { characteristicId, sampleNo: 1, measuredValue: 10 });
  await quality.recordInspectionResult(lotId, { characteristicId, sampleNo: 2, measuredValue: 10.5 });
  const accepted = await quality.decideInspectionLot(lotId, { decision: 'ACCEPT', reason: 'MySQL 集成测试合格' });
  assert.equal(accepted.status, 'ACCEPTED');
  const lotList = await quality.listInspectionLots();
  assert.ok(lotList.some((row) => Number(row.id) === Number(lotId)));

  const salesOrderId = await operations.createSalesOrder({
    customerId: 1, warehouseId,
    lines: [{ itemId: qcItemId, quantity: 2, unitPrice: 30, requestedDate: mrp.addDays(acceptedDate(), 4), confirmedDate: mrp.addDays(acceptedDate(), 3) }],
  });
  assert.ok(salesOrderId > 0);
  const run = await mrp.runMrp({ horizonDays: 10, warehouseId, startDate: acceptedDate(), scopeItems: [qcItemId] });
  assert.equal(run.status, 'COMPLETED');
  const detail = await mrp.getMrpRun(run.id);
  assert.ok(detail.traces.length > 0);
  const salesTrace = detail.traces.find((trace) => trace.bucket_date === mrp.addDays(acceptedDate(), 3));
  assert.ok(salesTrace, 'MRP 应使用确认交货日作为需求日期');
  assert.equal(Number(salesTrace.demand), 2);

  const period = acceptedDate().slice(0, 7);
  const trial = await finance.getTrialBalance(period);
  assert.equal(trial.balanced, true);
});

function acceptedDate() {
  return new Date().toISOString().slice(0, 10);
}
