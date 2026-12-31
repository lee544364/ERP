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
let finance;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-quality-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  quality = await import('../src/quality.js');
  finance = await import('../src/finance.js');
  await initializeDatabase();
});

after(async () => {
  await closeDatabase();
  await rm(temporaryDirectory, { recursive: true, force: true });
});

const createQcItem = (code, name = '质检成品') => operations.createMaster('items', {
  code, name, itemType: 'FINISHED', unit: '件', standardCost: 20, procurementType: 'PURCHASE', leadTimeDays: 0,
});

async function receiveNewLot(itemId, quantity, unitPrice) {
  const orderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId: 1, lines: [{ itemId, quantity, unitPrice }] });
  const result = await operations.receivePurchaseOrder(orderId);
  assert.equal(result.inspectionLots.length, 1);
  return { orderId, lotId: result.inspectionLots[0].lotId, result };
}

async function recordPassingResults(lotId, values) {
  for (const [characteristicId, measuredValue] of values) {
    await quality.recordInspectionResult(lotId, { characteristicId, measuredValue });
  }
}

test('purchase receipt with inspection required enters quality stock and creates an inspection lot', async () => {
  const itemId = await createQcItem('FG-QC', '质检成品');
  const plan = await quality.createInspectionPlan({
    planCode: 'IP-FGQC', planName: '质检成品检验', itemId,
    characteristics: [
      { code: 'DIM', name: '尺寸', lowerLimit: 9.5, upperLimit: 10.5, unit: 'mm' },
      { code: 'STR', name: '强度', lowerLimit: 50, unit: 'MPa' },
    ],
  });
  assert.ok(plan.id > 0);
  const item = await db.query('SELECT inspection_required FROM items WHERE id=?', [itemId]);
  assert.equal(Number(item.rows[0].inspection_required), 1);
  await assert.rejects(
    quality.createInspectionPlan({ planCode: 'IP-DUP', planName: '重复计划', itemId, characteristics: [{ code: 'A', name: 'A', lowerLimit: 1 }] }),
    /已存在有效检验计划/,
  );

  const purchaseId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId: 1, lines: [{ itemId, quantity: 10, unitPrice: 12 }] });
  const receipt = await operations.receivePurchaseOrder(purchaseId);
  assert.equal(receipt.amountCents, 12000);
  assert.equal(receipt.inspectionLots.length, 1);
  const lot = await quality.getInspectionLot(receipt.inspectionLots[0].lotId);
  assert.equal(lot.status, 'RESULTS_PENDING');
  assert.equal(Number(lot.quantity), 10);
  assert.equal(lot.source_type, 'PURCHASE_RECEIPT_LINE');

  const balance = await db.query('SELECT quantity, quality_quantity, blocked_quantity, average_cost_cents FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [itemId]);
  assert.equal(Number(balance.rows[0].quantity), 0);
  assert.equal(Number(balance.rows[0].quality_quantity), 10);
  assert.equal(Number(balance.rows[0].blocked_quantity), 0);
  assert.equal(Number(balance.rows[0].average_cost_cents), 1200);

  const voucher = await db.query(`SELECT SUM(vl.debit_cents) AS debit, SUM(vl.credit_cents) AS credit
    FROM vouchers v JOIN accounting_events e ON e.id=v.event_id JOIN voucher_lines vl ON vl.voucher_id=v.id
    WHERE e.event_type='PURCHASE_RECEIPT' AND e.source_id=(SELECT id FROM purchase_receipt_lines WHERE item_id=? ORDER BY id DESC LIMIT 1)`, [itemId]);
  assert.equal(Number(voucher.rows[0].debit), 12000);
  assert.equal(Number(voucher.rows[0].credit), 12000);

  const stockTx = await db.query('SELECT event_type, quantity, stock_status FROM inventory_transactions WHERE item_id=? ORDER BY id DESC LIMIT 1', [itemId]);
  assert.equal(stockTx.rows[0].event_type, 'PURCHASE_RECEIPT');
  assert.equal(stockTx.rows[0].stock_status, 'QUALITY');
});

test('quality stock cannot be shipped before usage decision and failed results block acceptance', async () => {
  const item = (await db.query("SELECT id FROM items WHERE code='FG-QC'")).rows[0];
  const lot = (await db.query('SELECT id FROM inspection_lots WHERE item_id=? ORDER BY id DESC LIMIT 1', [item.id])).rows[0];
  const detail = await quality.getInspectionLot(lot.id);
  const [dim, strength] = detail.characteristics;

  const salesId = await operations.createSalesOrder({ customerId: 1, warehouseId: 1, lines: [{ itemId: Number(item.id), quantity: 5, unitPrice: 30 }] });
  await assert.rejects(operations.deliverSalesOrder(salesId), /可用库存不足/);
  await assert.rejects(quality.decideInspectionLot(lot.id, { decision: 'ACCEPT' }), /检验结果尚未录入完整/);

  const first = await quality.recordInspectionResult(lot.id, { characteristicId: Number(dim.id), measuredValue: 10.0 });
  assert.equal(first.resultStatus, 'PASS');
  assert.equal(first.lotStatus, 'RESULTS_PENDING');
  // Re-testing keeps result history and uses the latest measurement for evaluation.
  const retest = await quality.recordInspectionResult(lot.id, { characteristicId: Number(dim.id), measuredValue: 10.2, remark: '复测' });
  assert.equal(retest.resultStatus, 'PASS');
  const history = await db.query('SELECT COUNT(*) AS count FROM inspection_results WHERE lot_id=? AND characteristic_id=?', [lot.id, dim.id]);
  assert.equal(Number(history.rows[0].count), 2);

  const second = await quality.recordInspectionResult(lot.id, { characteristicId: Number(strength.id), measuredValue: 45 });
  assert.equal(second.resultStatus, 'FAIL');
  assert.equal(second.lotStatus, 'UD_PENDING');
  assert.equal(second.failedCount, 1);

  await assert.rejects(quality.decideInspectionLot(lot.id, { decision: 'ACCEPT' }), /存在不合格检验特性/);
  const rejected = await quality.decideInspectionLot(lot.id, { decision: 'REJECT', reason: '强度不达标，隔离待供应商处理' });
  assert.equal(rejected.status, 'REJECTED');
  assert.ok(rejected.ncrNo?.startsWith('NCR-'));
  assert.equal(rejected.voucherNo, null);
  const balance = await db.query('SELECT quantity, quality_quantity, blocked_quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [item.id]);
  assert.equal(Number(balance.rows[0].quantity), 0);
  assert.equal(Number(balance.rows[0].quality_quantity), 0);
  assert.equal(Number(balance.rows[0].blocked_quantity), 10);
  await assert.rejects(quality.decideInspectionLot(lot.id, { decision: 'SCRAP' }), /已完成使用决策/);
  const transfers = await db.query("SELECT quantity, stock_status FROM inventory_transactions WHERE event_type='QUALITY_REJECT' AND item_id=? ORDER BY id", [item.id]);
  assert.deepEqual(transfers.rows.map((row) => [Number(row.quantity), row.stock_status]), [[-10, 'QUALITY'], [10, 'BLOCKED']]);
  const ncr = await db.query('SELECT COUNT(*) AS count FROM quality_nonconformances WHERE lot_id=?', [lot.id]);
  assert.equal(Number(ncr.rows[0].count), 1);
});

test('accepted lot becomes available stock and can be delivered; scrapped lot writes off value with a balanced voucher', async () => {
  const item = (await db.query("SELECT id FROM items WHERE code='FG-QC'")).rows[0];
  const { lotId: lot2 } = await receiveNewLot(Number(item.id), 5, 12);
  const detail2 = await quality.getInspectionLot(lot2);
  await recordPassingResults(lot2, [[Number(detail2.characteristics[0].id), 10.1], [Number(detail2.characteristics[1].id), 60]]);
  const accepted = await quality.decideInspectionLot(lot2, { decision: 'ACCEPT', reason: '全项合格' });
  assert.equal(accepted.status, 'ACCEPTED');
  const balanceAfterAccept = await db.query('SELECT quantity, quality_quantity, blocked_quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [item.id]);
  assert.equal(Number(balanceAfterAccept.rows[0].quantity), 5);
  assert.equal(Number(balanceAfterAccept.rows[0].quality_quantity), 0);
  assert.equal(Number(balanceAfterAccept.rows[0].blocked_quantity), 10);

  const salesId = await operations.createSalesOrder({ customerId: 1, warehouseId: 1, lines: [{ itemId: Number(item.id), quantity: 5, unitPrice: 30 }] });
  const delivery = await operations.deliverSalesOrder(salesId);
  assert.equal(delivery.status, 'COMPLETED');
  const balanceAfterShip = await db.query('SELECT quantity, blocked_quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [item.id]);
  assert.equal(Number(balanceAfterShip.rows[0].quantity), 0);
  assert.equal(Number(balanceAfterShip.rows[0].blocked_quantity), 10);

  const { lotId: lot3 } = await receiveNewLot(Number(item.id), 2, 15);
  const detail3 = await quality.getInspectionLot(lot3);
  await quality.recordInspectionResult(lot3, { characteristicId: Number(detail3.characteristics[0].id), measuredValue: 10.0 });
  await quality.recordInspectionResult(lot3, { characteristicId: Number(detail3.characteristics[1].id), measuredValue: 40 });
  const scrapped = await quality.decideInspectionLot(lot3, { decision: 'SCRAP', reason: '不合格报废' });
  assert.equal(scrapped.status, 'SCRAPPED');
  assert.ok(scrapped.voucherNo?.startsWith('JV-'));
  const balance = await db.query('SELECT quality_quantity, blocked_quantity, average_cost_cents FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [item.id]);
  assert.equal(Number(balance.rows[0].quality_quantity), 0);
  assert.equal(Number(balance.rows[0].blocked_quantity), 10);
  const averageCost = Number(balance.rows[0].average_cost_cents);
  const scrapVoucher = await db.query(`SELECT SUM(vl.debit_cents) AS debit, SUM(vl.credit_cents) AS credit
    FROM vouchers v JOIN accounting_events e ON e.id=v.event_id JOIN voucher_lines vl ON vl.voucher_id=v.id
    WHERE e.event_type='QUALITY_SCRAP' AND e.source_type='INSPECTION_LOT' AND e.source_id=?`, [lot3]);
  assert.equal(Number(scrapVoucher.rows[0].debit), 2 * averageCost);
  assert.equal(Number(scrapVoucher.rows[0].credit), 2 * averageCost);
  const scrapLines = await db.query(`SELECT vl.account_code, vl.debit_cents, vl.credit_cents FROM voucher_lines vl JOIN vouchers v ON v.id=vl.voucher_id
    JOIN accounting_events e ON e.id=v.event_id WHERE e.event_type='QUALITY_SCRAP' AND e.source_id=? ORDER BY vl.line_no`, [lot3]);
  assert.deepEqual(scrapLines.rows.map((row) => [row.account_code, Number(row.debit_cents), Number(row.credit_cents)]), [['5303', 2 * averageCost, 0], ['1405', 0, 2 * averageCost]]);
  const scrapTx = await db.query("SELECT quantity, stock_status FROM inventory_transactions WHERE event_type='QUALITY_SCRAP' AND item_id=?", [item.id]);
  assert.equal(scrapTx.rows.length, 1);
  assert.equal(Number(scrapTx.rows[0].quantity), -2);
  assert.equal(scrapTx.rows[0].stock_status, 'QUALITY');
  const ncrList = await quality.listNonconformances();
  assert.ok(ncrList.some((record) => record.lot_no === detail3.lot_no));
});

test('production completion of an inspection item creates a quality lot before release', async () => {
  const itemId = await createQcItem('FG-QC2', '质检自制品');
  await operations.createMaster('boms', { code: 'BOM-FGQC2', outputItemId: itemId, lines: [{ itemId: 1, quantityPerUnit: 1 }] });
  await quality.createInspectionPlan({
    planCode: 'IP-FGQC2', planName: '自制品检验', itemId,
    characteristics: [{ code: 'OK', name: '合格判定', lowerLimit: 1, upperLimit: 1, sampleSize: 2 }],
  });
  const orderId = await operations.createProductionOrder({ outputItemId: itemId, warehouseId: 1, quantity: 2 });
  await operations.issueProductionOrder(orderId);
  const completed = await operations.completeProductionOrder(orderId);
  assert.equal(completed.inspectionLot.lotId > 0, true);
  let balance = await db.query('SELECT quantity, quality_quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [itemId]);
  assert.equal(Number(balance.rows[0].quantity), 0);
  assert.equal(Number(balance.rows[0].quality_quantity), 2);
  const lot = await quality.getInspectionLot(completed.inspectionLot.lotId);
  assert.equal(lot.source_type, 'PRODUCTION_ORDER');
  assert.equal(lot.production_order_no, completed.orderNo);
  await quality.recordInspectionResult(lot.id, { characteristicId: Number(lot.characteristics[0].id), measuredValue: 1 });
  await quality.decideInspectionLot(lot.id, { decision: 'ACCEPT', reason: '完工检验合格' });
  balance = await db.query('SELECT quantity, quality_quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [itemId]);
  assert.equal(Number(balance.rows[0].quantity), 2);
  assert.equal(Number(balance.rows[0].quality_quantity), 0);
  const trial = await finance.getTrialBalance(new Date().toISOString().slice(0, 7));
  assert.equal(trial.balanced, true);
});
