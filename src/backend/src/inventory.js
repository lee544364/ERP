import { db } from './db.js';
import { fail } from './errors.js';
import { utcNow, postJournal } from './accounting.js';

export async function applyInventory(tx, { eventType, itemId, warehouseId, quantityDelta, unitCostCents, sourceType, sourceId, summary, journalEventType, journalAmountCents, dimensions = [] }) {
  if (!Number.isFinite(quantityDelta) || quantityDelta === 0) fail(400, 'INVALID_QUANTITY', '库存数量必须大于零');
  const result = await tx.query('SELECT id, quantity, average_cost_cents FROM inventory_balances WHERE item_id = ? AND warehouse_id = ? LIMIT 1', [itemId, warehouseId]);
  const current = result.rows[0];
  const oldQuantity = Number(current?.quantity ?? 0);
  const oldCost = Number(current?.average_cost_cents ?? 0);
  const nextQuantity = Math.round((oldQuantity + quantityDelta) * 1000) / 1000;
  if (nextQuantity < -0.0001) fail(409, 'INSUFFICIENT_STOCK', '可用库存不足，不能完成出库');

  const incoming = quantityDelta > 0;
  const transactionCost = Math.round(unitCostCents);
  const nextCost = nextQuantity <= 0.0001 ? 0 : incoming
    ? Math.round((oldQuantity * oldCost + quantityDelta * transactionCost) / nextQuantity)
    : oldCost;
  const now = utcNow();
  if (current) {
    const update = await tx.query('UPDATE inventory_balances SET quantity = ?, average_cost_cents = ?, updated_at = ? WHERE id = ? AND quantity = ?', [nextQuantity, nextCost, now, current.id, current.quantity]);
    if (update.affectedRows !== 1) fail(409, 'INVENTORY_CONFLICT', '库存已被其他操作更新，请刷新后重试');
  } else {
    await tx.query('INSERT INTO inventory_balances (item_id, warehouse_id, quantity, average_cost_cents, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [itemId, warehouseId, nextQuantity, nextCost, now, now]);
  }
  await tx.query('INSERT INTO inventory_transactions (event_type, item_id, warehouse_id, quantity, unit_cost_cents, source_type, source_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [eventType, itemId, warehouseId, quantityDelta, transactionCost, sourceType, sourceId, now]);

  if (journalEventType) {
    const journalAmount = journalAmountCents ?? Math.round(Math.abs(quantityDelta) * transactionCost);
    await postJournal(tx, { eventType: journalEventType, sourceType, sourceId, amountCents: journalAmount, summary, itemId, warehouseId, dimensions });
  }
  return { quantity: nextQuantity, averageCostCents: nextCost, transactionCostCents: transactionCost };
}

export async function getInventory() {
  return (await db.query(`SELECT b.item_id, i.code AS item_code, i.name AS item_name, i.item_type, b.warehouse_id, w.code AS warehouse_code, w.name AS warehouse_name, b.quantity, b.average_cost_cents, ROUND(b.quantity * b.average_cost_cents) AS stock_value_cents
    FROM inventory_balances b JOIN items i ON i.id=b.item_id JOIN warehouses w ON w.id=b.warehouse_id ORDER BY i.code, w.code`)).rows;
}
