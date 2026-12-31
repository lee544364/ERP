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
let purchasing;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-supplier-return-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  quality = await import('../src/quality.js');
  purchasing = await import('../src/purchasing.js');
  await initializeDatabase();
});

after(async () => {
  await closeDatabase();
  await rm(temporaryDirectory, { recursive: true, force: true });
});

async function rejectsWith(promise, expectedStatus, expectedCode) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, expectedCode, `期望业务错误码 ${expectedCode}，实际 ${error.code}: ${error.message}`);
    assert.equal(error.status, expectedStatus);
    return true;
  });
}

async function rejectedLot(itemCode, quantity = 10, unitPrice = 12) {
  const itemId = await operations.createMaster('items', { code: itemCode, name: '退供应商物料', itemType: 'FINISHED', unit: '件', standardCost: unitPrice, procurementType: 'PURCHASE', leadTimeDays: 0 });
  const plan = await quality.createInspectionPlan({
    planCode: `IP-${itemCode}`, planName: '退供应商检验计划', itemId,
    characteristics: [{ code: 'DIM', name: '尺寸', lowerLimit: 9, upperLimit: 11, sampleSize: 1, acceptNumber: 0 }],
  });
  const orderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId: 1, lines: [{ itemId, quantity, unitPrice }] });
  const receipt = await operations.receivePurchaseOrder(orderId);
  const lotId = receipt.inspectionLots[0].lotId;
  const lot = await quality.getInspectionLot(lotId);
  await quality.recordInspectionResult(lotId, { characteristicId: Number(lot.characteristics[0].id), sampleNo: 1, measuredValue: 99 });
  const decided = await quality.decideInspectionLot(lotId, { decision: 'REJECT', reason: '来料尺寸超差' });
  assert.equal(decided.status, 'REJECTED');
  return { itemId, lotId, planId: plan.id };
}

test('rejected inspection lot can be returned to supplier with stock, voucher and cumulative lot checks', async () => {
  const { itemId, lotId } = await rejectedLot('FG-SR-1', 10, 12);
  const blockedBefore = await db.query('SELECT blocked_quantity, quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [itemId]);
  assert.equal(Number(blockedBefore.rows[0].blocked_quantity), 10);
  assert.equal(Number(blockedBefore.rows[0].quantity), 0);

  await rejectsWith(purchasing.createSupplierReturn({
    supplierId: 1, warehouseId: 1, inspectionLotId: lotId, reason: '重复行',
    lines: [{ itemId, quantity: 1 }, { itemId, quantity: 1 }],
  }), 400, 'DUPLICATE_RETURN_LINE');
  await rejectsWith(purchasing.createSupplierReturn({
    supplierId: 1, warehouseId: 1, inspectionLotId: lotId, reason: '超批次数量',
    lines: [{ itemId, quantity: 11 }],
  }), 409, 'SUPPLIER_RETURN_OVER_LOT');
  await rejectsWith(purchasing.createSupplierReturn({
    supplierId: 999999, warehouseId: 1, inspectionLotId: lotId, reason: '供应商不存在',
    lines: [{ itemId, quantity: 1 }],
  }), 400, 'SUPPLIER_NOT_FOUND');

  const created = await purchasing.createSupplierReturn({
    supplierId: 1, warehouseId: 1, inspectionLotId: lotId, reason: '来料不良退供应商',
    lines: [{ itemId, quantity: 4 }],
  });
  assert.equal(created.status, 'POSTED');
  assert.equal(created.totalCostCents, 4800);
  assert.ok(created.voucherId > 0);
  assert.match(created.returnNo, /^SR-/);
  assert.equal(created.lines.length, 1);
  assert.equal(created.lines[0].quantity, 4);
  assert.equal(created.lines[0].unitCostCents, 1200);

  const blockedAfter = await db.query('SELECT blocked_quantity, quality_quantity, quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=1', [itemId]);
  assert.equal(Number(blockedAfter.rows[0].blocked_quantity), 6);
  assert.equal(Number(blockedAfter.rows[0].quality_quantity), 0);
  assert.equal(Number(blockedAfter.rows[0].quantity), 0);
  const event = (await db.query("SELECT event_type, amount_cents, status FROM accounting_events WHERE event_type='PURCHASE_RETURN' AND source_type='SUPPLIER_RETURN_LINE' ORDER BY id DESC LIMIT 1")).rows[0];
  assert.equal(event.event_type, 'PURCHASE_RETURN');
  assert.equal(Number(event.amount_cents), 4800);
  const voucher = await db.query(`SELECT SUM(vl.debit_cents) AS debit, SUM(vl.credit_cents) AS credit
    FROM vouchers v JOIN voucher_lines vl ON vl.voucher_id=v.id WHERE v.id=?`, [created.voucherId]);
  assert.equal(Number(voucher.rows[0].debit), 4800);
  assert.equal(Number(voucher.rows[0].credit), 4800);

  const listed = await purchasing.listSupplierReturns();
  const found = listed.find((entry) => Number(entry.id) === Number(created.id));
  assert.ok(found);
  assert.equal(found.supplier_code, 'SUP-001');
  assert.equal(found.lines.length, 1);
  assert.equal(found.lines[0].item_code, 'FG-SR-1');

  // Remaining reject quantity can still be returned, but exceeding it is rejected.
  await rejectsWith(purchasing.createSupplierReturn({
    supplierId: 1, warehouseId: 1, inspectionLotId: lotId, reason: '超累计数量',
    lines: [{ itemId, quantity: 7 }],
  }), 409, 'SUPPLIER_RETURN_OVER_LOT');
  const remaining = await purchasing.createSupplierReturn({
    supplierId: 1, warehouseId: 1, inspectionLotId: lotId, reason: '剩余退供应商',
    lines: [{ itemId, quantity: 6 }],
  });
  assert.equal(remaining.totalCostCents, 7200);
});

test('supplier return validates lot status, stock availability and return date', async () => {
  const otherItemId = await operations.createMaster('items', { code: 'FG-SR-2', name: '无库存物料', itemType: 'FINISHED', unit: '件', standardCost: 5 });
  await rejectsWith(purchasing.createSupplierReturn({
    supplierId: 1, warehouseId: 1, reason: '无库存退货', lines: [{ itemId: otherItemId, quantity: 1 }],
  }), 409, 'INSUFFICIENT_STOCK');
  await rejectsWith(purchasing.createSupplierReturn({
    supplierId: 1, warehouseId: 1, reason: '非法日期', returnDate: '2026-02-30', lines: [{ itemId: otherItemId, quantity: 1 }],
  }), 400, 'INVALID_RETURN_DATE');

  // A lot that is not rejected cannot create a supplier return.
  const itemId = await operations.createMaster('items', { code: 'FG-SR-3', name: '待检物料', itemType: 'FINISHED', unit: '件', standardCost: 8, procurementType: 'PURCHASE', leadTimeDays: 0 });
  await quality.createInspectionPlan({
    planCode: 'IP-FG-SR-3', planName: '待检计划', itemId,
    characteristics: [{ code: 'DIM', name: '尺寸', lowerLimit: 1, upperLimit: 10, sampleSize: 1 }],
  });
  const orderId = await operations.createPurchaseOrder({ supplierId: 1, warehouseId: 1, lines: [{ itemId, quantity: 3, unitPrice: 8 }] });
  const receipt = await operations.receivePurchaseOrder(orderId);
  const pendingLotId = receipt.inspectionLots[0].lotId;
  await rejectsWith(purchasing.createSupplierReturn({
    supplierId: 1, warehouseId: 1, inspectionLotId: pendingLotId, reason: '待检批次不能退货',
    lines: [{ itemId, quantity: 1 }],
  }), 409, 'LOT_NOT_REJECTED');
  await rejectsWith(purchasing.createSupplierReturn({
    supplierId: 1, warehouseId: 1, inspectionLotId: 999999, reason: '批次不存在',
    lines: [{ itemId, quantity: 1 }],
  }), 404, 'INSPECTION_LOT_NOT_FOUND');
});
