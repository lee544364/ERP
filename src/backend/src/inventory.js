import { db } from './db.js';
import { fail } from './errors.js';
import { utcNow, postJournal } from './accounting.js';

const STATUS_COLUMNS = { UNRESTRICTED: 'quantity', QUALITY: 'quality_quantity', BLOCKED: 'blocked_quantity' };
const roundQuantity = (value) => Math.round(value * 1000) / 1000;

export function stockStatusColumn(status) {
  const column = STATUS_COLUMNS[status];
  if (!column) fail(400, 'INVALID_STOCK_STATUS', `库存状态 ${status} 无效`);
  return column;
}

async function readBalance(tx, itemId, warehouseId) {
  const result = await tx.query('SELECT id, quantity, quality_quantity, blocked_quantity, average_cost_cents FROM inventory_balances WHERE item_id = ? AND warehouse_id = ? LIMIT 1', [itemId, warehouseId]);
  return result.rows[0] ?? null;
}

export async function getStockBalance(tx, itemId, warehouseId) {
  const row = await readBalance(tx, itemId, warehouseId);
  return {
    quantity: Number(row?.quantity ?? 0),
    qualityQuantity: Number(row?.quality_quantity ?? 0),
    blockedQuantity: Number(row?.blocked_quantity ?? 0),
    averageCostCents: Number(row?.average_cost_cents ?? 0),
  };
}

export async function applyInventory(tx, { eventType, itemId, warehouseId, quantityDelta, unitCostCents, stockStatus = 'UNRESTRICTED', sourceType, sourceId, summary, journalEventType, journalAmountCents, dimensions = [], companyId = null }) {
  if (!Number.isFinite(quantityDelta) || quantityDelta === 0) fail(400, 'INVALID_QUANTITY', '库存数量必须大于零');
  const column = stockStatusColumn(stockStatus);
  const current = await readBalance(tx, itemId, warehouseId);
  const oldQuantity = Number(current?.quantity ?? 0);
  const oldQuality = Number(current?.quality_quantity ?? 0);
  const oldBlocked = Number(current?.blocked_quantity ?? 0);
  const oldTotal = roundQuantity(oldQuantity + oldQuality + oldBlocked);
  const oldCost = Number(current?.average_cost_cents ?? 0);
  const oldStatusQuantity = stockStatus === 'UNRESTRICTED' ? oldQuantity : stockStatus === 'QUALITY' ? oldQuality : oldBlocked;
  const nextStatusQuantity = roundQuantity(oldStatusQuantity + quantityDelta);
  if (nextStatusQuantity < -0.0001) {
    const labels = { UNRESTRICTED: '可用库存不足，不能完成出库', QUALITY: '质检库存不足，不能完成操作', BLOCKED: '冻结库存不足，不能完成操作' };
    fail(409, 'INSUFFICIENT_STOCK', labels[stockStatus]);
  }
  const nextTotal = roundQuantity(oldTotal + quantityDelta);
  if (nextTotal < -0.0001) fail(409, 'INSUFFICIENT_STOCK', '库存不足，不能完成出库');

  const incoming = quantityDelta > 0;
  const transactionCost = Math.round(unitCostCents);
  const nextCost = nextTotal <= 0.0001 ? 0 : incoming
    ? Math.round((oldTotal * oldCost + quantityDelta * transactionCost) / nextTotal)
    : oldCost;
  const now = utcNow();
  const nextQuantity = stockStatus === 'UNRESTRICTED' ? nextStatusQuantity : oldQuantity;
  const nextQuality = stockStatus === 'QUALITY' ? nextStatusQuantity : oldQuality;
  const nextBlocked = stockStatus === 'BLOCKED' ? nextStatusQuantity : oldBlocked;
  if (current) {
    const update = await tx.query(
      'UPDATE inventory_balances SET quantity = ?, quality_quantity = ?, blocked_quantity = ?, average_cost_cents = ?, updated_at = ? WHERE id = ? AND quantity = ? AND quality_quantity = ? AND blocked_quantity = ? AND average_cost_cents = ?',
      [nextQuantity, nextQuality, nextBlocked, nextCost, now, current.id, oldQuantity, oldQuality, oldBlocked, oldCost],
    );
    if (update.affectedRows !== 1) fail(409, 'INVENTORY_CONFLICT', '库存已被其他操作更新，请刷新后重试');
  } else {
    await tx.query(
      'INSERT INTO inventory_balances (item_id, warehouse_id, quantity, quality_quantity, blocked_quantity, average_cost_cents, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [itemId, warehouseId, nextQuantity, nextQuality, nextBlocked, nextCost, now, now],
    );
  }
  await tx.query(
    'INSERT INTO inventory_transactions (event_type, item_id, warehouse_id, quantity, stock_status, unit_cost_cents, source_type, source_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [eventType, itemId, warehouseId, quantityDelta, stockStatus, transactionCost, sourceType, sourceId, now],
  );

  let journal = null;
  if (journalEventType) {
    const journalAmount = journalAmountCents ?? Math.round(Math.abs(quantityDelta) * transactionCost);
    let effectiveCompanyId = companyId ? Number(companyId) : null;
    if (!effectiveCompanyId) {
      const warehouse = (await tx.query('SELECT company_id FROM warehouses WHERE id=?', [warehouseId])).rows[0];
      effectiveCompanyId = warehouse?.company_id ? Number(warehouse.company_id) : 1;
    }
    journal = await postJournal(tx, { eventType: journalEventType, sourceType, sourceId, amountCents: journalAmount, summary, itemId, warehouseId, dimensions, companyId: effectiveCompanyId });
  }
  return {
    quantity: nextQuantity,
    qualityQuantity: nextQuality,
    blockedQuantity: nextBlocked,
    averageCostCents: nextCost,
    transactionCostCents: transactionCost,
    journal,
  };
}

export async function transferStockStatus(tx, { itemId, warehouseId, quantity, fromStatus, toStatus, eventType, sourceType, sourceId }) {
  if (!Number.isFinite(quantity) || quantity <= 0) fail(400, 'INVALID_QUANTITY', '库存状态转移数量必须大于零');
  if (fromStatus === toStatus) fail(400, 'INVALID_STOCK_STATUS', '源库存状态与目标状态不能相同');
  const fromColumn = stockStatusColumn(fromStatus);
  const toColumn = stockStatusColumn(toStatus);
  const current = await readBalance(tx, itemId, warehouseId);
  if (!current) fail(409, 'INSUFFICIENT_STOCK', '库存余额不存在，不能完成状态转换');
  const oldQuantity = Number(current.quantity);
  const oldQuality = Number(current.quality_quantity);
  const oldBlocked = Number(current.blocked_quantity);
  const fromQuantity = Number(current[fromColumn]);
  if (fromQuantity + 0.0001 < quantity) fail(409, 'INSUFFICIENT_STOCK', fromStatus === 'QUALITY' ? '质检库存不足，不能完成状态转换' : '库存状态数量不足，不能完成状态转换');
  const nextFrom = roundQuantity(fromQuantity - quantity);
  const nextTo = roundQuantity(Number(current[toColumn]) + quantity);
  const nextQuantity = fromColumn === 'quantity' ? nextFrom : toColumn === 'quantity' ? nextTo : oldQuantity;
  const nextQuality = fromColumn === 'quality_quantity' ? nextFrom : toColumn === 'quality_quantity' ? nextTo : oldQuality;
  const nextBlocked = fromColumn === 'blocked_quantity' ? nextFrom : toColumn === 'blocked_quantity' ? nextTo : oldBlocked;
  const averageCost = Number(current.average_cost_cents);
  const now = utcNow();
  const update = await tx.query(
    'UPDATE inventory_balances SET quantity = ?, quality_quantity = ?, blocked_quantity = ?, updated_at = ? WHERE id = ? AND quantity = ? AND quality_quantity = ? AND blocked_quantity = ? AND average_cost_cents = ?',
    [nextQuantity, nextQuality, nextBlocked, now, current.id, oldQuantity, oldQuality, oldBlocked, averageCost],
  );
  if (update.affectedRows !== 1) fail(409, 'INVENTORY_CONFLICT', '库存已被其他操作更新，请刷新后重试');
  await tx.query(
    'INSERT INTO inventory_transactions (event_type, item_id, warehouse_id, quantity, stock_status, unit_cost_cents, source_type, source_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [eventType, itemId, warehouseId, -quantity, fromStatus, averageCost, sourceType, sourceId, now],
  );
  await tx.query(
    'INSERT INTO inventory_transactions (event_type, item_id, warehouse_id, quantity, stock_status, unit_cost_cents, source_type, source_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [eventType, itemId, warehouseId, quantity, toStatus, averageCost, sourceType, sourceId, now],
  );
  return { quantity: nextQuantity, qualityQuantity: nextQuality, blockedQuantity: nextBlocked, averageCostCents: averageCost };
}

export async function getInventory({ companyId = null } = {}) {
  const filter = companyId ? 'WHERE i.company_id=?' : '';
  return (await db.query(`SELECT b.item_id, i.code AS item_code, i.name AS item_name, i.item_type, i.procurement_type, b.warehouse_id, w.code AS warehouse_code, w.name AS warehouse_name,
    b.quantity, b.quality_quantity, b.blocked_quantity, ROUND(b.quantity + b.quality_quantity + b.blocked_quantity, 3) AS total_quantity,
    b.average_cost_cents, ROUND((b.quantity + b.quality_quantity + b.blocked_quantity) * b.average_cost_cents) AS stock_value_cents,
    b.quality_quantity + b.blocked_quantity AS non_available_quantity
    FROM inventory_balances b JOIN items i ON i.id=b.item_id JOIN warehouses w ON w.id=b.warehouse_id ${filter} ORDER BY i.code, w.code`, companyId ? [Number(companyId)] : [])).rows;
}
