import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let temporaryDirectory;
let db;
let closeDatabase;
let initializeDatabase;
let createPurchaseOrder;
let receivePurchaseOrder;
let createSalesOrder;
let shipSalesOrder;
let createProductionOrder;
let issueProductionOrder;
let completeProductionOrder;
let adjustInventory;
let invoicePurchaseOrder;
let deliverSalesOrder;
let invoiceSalesOrder;
let createCashDocument;
let runPeriodClose;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-mvp-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  const database = await import('../src/db.js');
  ({ db, closeDatabase, initializeDatabase } = database);
  const operations = await import('../src/operations.js');
  ({ createPurchaseOrder, receivePurchaseOrder, createSalesOrder, shipSalesOrder, createProductionOrder, issueProductionOrder, completeProductionOrder, adjustInventory } = operations);
  ({ deliverSalesOrder, invoiceSalesOrder } = operations);
  ({ invoicePurchaseOrder } = await import('../src/purchasing.js'));
  const finance = await import('../src/finance.js');
  ({ createCashDocument, runPeriodClose } = finance);
  await initializeDatabase();
});

after(async () => {
  await closeDatabase();
  await rm(temporaryDirectory, { recursive: true, force: true });
});

test('purchase receipt updates inventory and posts a balanced voucher exactly once', async () => {
  const orderId = await createPurchaseOrder({ supplierId: 1, warehouseId: 1, lines: [{ itemId: 1, quantity: 2, unitPrice: 7 }] });
  const result = await receivePurchaseOrder(orderId);
  assert.equal(result.amountCents, 1400);
  const stock = await db.query('SELECT quantity, average_cost_cents FROM inventory_balances WHERE item_id=? AND warehouse_id=?', [1, 1]);
  assert.equal(Number(stock.rows[0].quantity), 52);
  assert.equal(Number(stock.rows[0].average_cost_cents), 508);
  const voucher = await db.query(`SELECT v.voucher_no, SUM(vl.debit_cents) AS debit, SUM(vl.credit_cents) AS credit
    FROM vouchers v JOIN accounting_events e ON e.id=v.event_id JOIN voucher_lines vl ON vl.voucher_id=v.id
    WHERE e.event_type='PURCHASE_RECEIPT' AND e.source_type='PURCHASE_LINE' GROUP BY v.id`);
  assert.equal(voucher.rows.length, 1);
  assert.equal(Number(voucher.rows[0].debit), 1400);
  assert.equal(Number(voucher.rows[0].credit), 1400);
  await assert.rejects(receivePurchaseOrder(orderId), /采购订单已完成或取消/);
  const count = await db.query("SELECT COUNT(*) AS count FROM accounting_events WHERE event_type='PURCHASE_RECEIPT'");
  assert.equal(Number(count.rows[0].count), 1);
});

test('sales shipment decrements stock and creates cost plus revenue vouchers', async () => {
  const orderId = await createSalesOrder({ customerId: 1, warehouseId: 1, lines: [{ itemId: 2, quantity: 2, unitPrice: 35 }] });
  const result = await shipSalesOrder(orderId);
  assert.equal(result.revenueCents, 7000);
  const stock = await db.query('SELECT quantity FROM inventory_balances WHERE item_id=? AND warehouse_id=?', [2, 1]);
  assert.equal(Number(stock.rows[0].quantity), 8);
  const events = await db.query("SELECT event_type FROM accounting_events WHERE source_type='SALES_LINE' ORDER BY event_type");
  assert.deepEqual(events.rows.map((row) => row.event_type), ['SALES_INVOICE', 'SALES_SHIPMENT']);
});

test('production issue and completion follow BOM and retain material cost', async () => {
  const beforeRaw = await db.query('SELECT quantity FROM inventory_balances WHERE item_id=1 AND warehouse_id=1');
  const beforeFinished = await db.query('SELECT quantity FROM inventory_balances WHERE item_id=2 AND warehouse_id=1');
  const orderId = await createProductionOrder({ outputItemId: 2, warehouseId: 1, quantity: 2 });
  const issue = await issueProductionOrder(orderId);
  assert.ok(issue.issuedCostCents > 0);
  const rawAfter = await db.query('SELECT quantity FROM inventory_balances WHERE item_id=1 AND warehouse_id=1');
  assert.equal(Number(rawAfter.rows[0].quantity), Number(beforeRaw.rows[0].quantity) - 4);
  const completed = await completeProductionOrder(orderId);
  assert.equal(completed.producedQuantity, 2);
  const finishedAfter = await db.query('SELECT quantity FROM inventory_balances WHERE item_id=2 AND warehouse_id=1');
  assert.equal(Number(finishedAfter.rows[0].quantity), Number(beforeFinished.rows[0].quantity) + 2);
  const events = await db.query("SELECT event_type FROM accounting_events WHERE source_type='PRODUCTION_ORDER' AND source_id=? ORDER BY event_type", [orderId]);
  assert.equal(events.rows.length, 1);
  assert.equal(events.rows[0].event_type, 'PRODUCTION_RECEIPT');
});

test('insufficient stock rolls back the complete sales execution', async () => {
  const orderId = await createSalesOrder({ customerId: 1, warehouseId: 1, lines: [{ itemId: 2, quantity: 999, unitPrice: 30 }] });
  const before = await db.query('SELECT quantity FROM inventory_balances WHERE item_id=2 AND warehouse_id=1');
  await assert.rejects(shipSalesOrder(orderId), /可用库存不足/);
  const afterStock = await db.query('SELECT quantity FROM inventory_balances WHERE item_id=2 AND warehouse_id=1');
  assert.equal(Number(afterStock.rows[0].quantity), Number(before.rows[0].quantity));
  const order = await db.query('SELECT status FROM sales_orders WHERE id=?', [orderId]);
  assert.equal(order.rows[0].status, 'OPEN');
  const events = await db.query("SELECT COUNT(*) AS count FROM accounting_events WHERE source_type='SALES_LINE' AND source_id=(SELECT id FROM sales_order_lines WHERE order_id=?)", [orderId]);
  assert.equal(Number(events.rows[0].count), 0);
});

test('missing accounting mapping rolls back an inventory adjustment', async () => {
  const before = await db.query('SELECT quantity FROM inventory_balances WHERE item_id=1 AND warehouse_id=1');
  await db.query("DELETE FROM account_mappings WHERE event_type='ADJUSTMENT_IN' AND line_no=2");
  await assert.rejects(adjustInventory({ itemId: 1, warehouseId: 1, direction: 'IN', quantity: 1, unitCost: 5, reason: 'mapping rollback test' }), /缺少完整科目映射/);
  const after = await db.query('SELECT quantity FROM inventory_balances WHERE item_id=1 AND warehouse_id=1');
  assert.equal(Number(after.rows[0].quantity), Number(before.rows[0].quantity));
  const events = await db.query("SELECT COUNT(*) AS count FROM accounting_events WHERE event_type='ADJUSTMENT_IN'");
  assert.equal(Number(events.rows[0].count), 0);
  await db.query("INSERT INTO account_mappings (event_type,line_no,account_code,account_name,side,created_at,updated_at) VALUES ('ADJUSTMENT_IN',2,'5301','库存盘盈','CREDIT','2026-12-30 00:00:00','2026-12-30 00:00:00')");
});

test('inventory write-off uses the moving-average cost and posts the same value', async () => {
  const before = await db.query('SELECT quantity, average_cost_cents FROM inventory_balances WHERE item_id=1 AND warehouse_id=1');
  const expectedCost = Number(before.rows[0].average_cost_cents);
  await adjustInventory({ itemId: 1, warehouseId: 1, direction: 'OUT', quantity: 1, unitCost: 0, reason: 'cycle count write-off' });
  const after = await db.query('SELECT quantity FROM inventory_balances WHERE item_id=1 AND warehouse_id=1');
  assert.equal(Number(after.rows[0].quantity), Number(before.rows[0].quantity) - 1);
  const voucher = await db.query(`SELECT SUM(vl.debit_cents) AS debit, SUM(vl.credit_cents) AS credit
    FROM vouchers v JOIN accounting_events e ON e.id=v.event_id JOIN voucher_lines vl ON vl.voucher_id=v.id
    WHERE e.event_type='ADJUSTMENT_OUT'`);
  assert.equal(Number(voucher.rows[0].debit), expectedCost);
  assert.equal(Number(voucher.rows[0].credit), expectedCost);
});

test('purchase invoice matches received quantity and customer receipt clears AR', async () => {
  const purchaseId = await createPurchaseOrder({ supplierId: 1, warehouseId: 1, lines: [{ itemId: 1, quantity: 3, unitPrice: 8 }] });
  const purchaseLine = (await db.query('SELECT id FROM purchase_order_lines WHERE order_id=?',[purchaseId])).rows[0];
  await receivePurchaseOrder(purchaseId, [{ lineId: Number(purchaseLine.id), quantity: 2 }]);
  const purchaseInvoice = await invoicePurchaseOrder(purchaseId, [{ lineId: Number(purchaseLine.id), quantity: 2 }]);
  assert.equal(purchaseInvoice.amountCents, 1600);
  const salesId = await createSalesOrder({ customerId: 1, warehouseId: 1, lines: [{ itemId: 2, quantity: 1, unitPrice: 40 }] });
  await deliverSalesOrder(salesId); await invoiceSalesOrder(salesId);
  const openItem = (await db.query("SELECT id FROM subledger_items WHERE party_type='CUSTOMER' AND party_id=1 ORDER BY id DESC LIMIT 1")).rows[0];
  const cash = await createCashDocument({ direction:'RECEIPT', partyType:'CUSTOMER', partyId:1, bankAccountCode:'1002', items:[{subledgerItemId:Number(openItem.id),amount:40}] });
  assert.equal(cash.amountCents,4000);
  const cleared = (await db.query('SELECT status,open_amount_cents FROM subledger_items WHERE id=?',[openItem.id])).rows[0];
  assert.equal(cleared.status,'CLEARED'); assert.equal(Number(cleared.open_amount_cents),0);
});

test('month-end run creates a successful balanced close run', async () => {
  const result = await runPeriodClose(new Date().toISOString().slice(0,7));
  assert.equal(result.checks.every((check) => check.passed), true); assert.ok(result.runNo.startsWith('CLOSE-'));
});
