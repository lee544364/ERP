import { db } from './db.js';
import { fail } from './errors.js';
import { utcNow, utcDate, documentNo, moneyCents, postJournal } from './accounting.js';
import { applyInventory } from './inventory.js';

const rows = async (tx, sql, parameters = []) => (await tx.query(sql, parameters)).rows;

async function insertMaster(table, fields, values) {
  const result = await db.query(`INSERT INTO ${table} (${fields.join(', ')}) VALUES (${fields.map(() => '?').join(', ')})`, values);
  return result.insertId;
}

export const listMasters = async (name) => {
  const queries = {
    items: 'SELECT * FROM items ORDER BY code',
    customers: 'SELECT * FROM customers ORDER BY code',
    suppliers: 'SELECT * FROM suppliers ORDER BY code',
    warehouses: 'SELECT * FROM warehouses ORDER BY code',
    boms: `SELECT b.id, b.code, b.output_item_id, i.code AS output_item_code, i.name AS output_item_name, b.active_flag,
      (SELECT COUNT(*) FROM bill_of_material_lines bl WHERE bl.bom_id=b.id) AS component_count
      FROM bills_of_material b JOIN items i ON i.id=b.output_item_id ORDER BY b.code`,
  };
  if (!queries[name]) fail(404, 'RESOURCE_NOT_FOUND', '主数据类型不存在');
  return (await db.query(queries[name])).rows;
};

export async function createMaster(name, input) {
  const now = utcNow();
  if (name === 'items') return insertMaster('items', ['code', 'name', 'item_type', 'unit', 'standard_cost_cents', 'created_at', 'updated_at'], [input.code, input.name, input.itemType, input.unit, moneyCents(input.standardCost), now, now]);
  if (name === 'customers') return insertMaster('customers', ['code', 'name', 'created_at', 'updated_at'], [input.code, input.name, now, now]);
  if (name === 'suppliers') return insertMaster('suppliers', ['code', 'name', 'created_at', 'updated_at'], [input.code, input.name, now, now]);
  if (name === 'warehouses') return insertMaster('warehouses', ['code', 'name', 'created_at', 'updated_at'], [input.code, input.name, now, now]);
  if (name === 'boms') {
    return db.transaction(async (tx) => {
      const output = await rows(tx, 'SELECT id, item_type FROM items WHERE id=? AND active_flag=1', [input.outputItemId]);
      if (!output.length || output[0].item_type === 'RAW') fail(400, 'INVALID_BOM_OUTPUT', 'BOM 产出物料必须是产成品或半成品');
      const componentIds = new Set(input.lines.map((line) => line.itemId));
      if (componentIds.has(input.outputItemId)) fail(400, 'BOM_CYCLE', 'BOM 不能包含自身');
      for (const itemId of componentIds) {
        const found = await rows(tx, 'SELECT id FROM items WHERE id=? AND active_flag=1', [itemId]);
        if (!found.length) fail(400, 'ITEM_NOT_FOUND', `物料 ${itemId} 不存在或已停用`);
      }
      const bom = await tx.query('INSERT INTO bills_of_material (code, output_item_id, active_flag, created_at, updated_at) VALUES (?, ?, 1, ?, ?)', [input.code, input.outputItemId, now, now]);
      for (const line of input.lines) await tx.query('INSERT INTO bill_of_material_lines (bom_id, component_item_id, quantity_per_unit, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', [bom.insertId, line.itemId, line.quantityPerUnit, now, now]);
      return bom.insertId;
    });
  }
  fail(404, 'RESOURCE_NOT_FOUND', '主数据类型不存在');
}

async function assertRefs(tx, table, id, name) {
  const found = await rows(tx, `SELECT id FROM ${table} WHERE id=? AND active_flag=1`, [id]);
  if (!found.length) fail(400, `${name.toUpperCase()}_NOT_FOUND`, `${name}不存在或已停用`);
}

async function assertOrderItems(tx, lineItems, allowedTypes) {
  for (const line of lineItems) {
    const result = await rows(tx, 'SELECT id, item_type, active_flag FROM items WHERE id=?', [line.itemId]);
    if (!result.length || !result[0].active_flag) fail(400, 'ITEM_NOT_FOUND', `物料 ${line.itemId} 不存在或已停用`);
    if (!allowedTypes.includes(result[0].item_type)) fail(400, 'INVALID_ITEM_TYPE', `物料 ${line.itemId} 不适用于该订单`);
  }
}

export async function createPurchaseOrder(input) {
  return db.transaction(async (tx) => {
    await assertRefs(tx, 'suppliers', input.supplierId, 'supplier');
    await assertRefs(tx, 'warehouses', input.warehouseId, 'warehouse');
    await assertOrderItems(tx, input.lines, ['RAW', 'SEMI', 'FINISHED']);
    const now = utcNow();
    const orderNo = documentNo('PO');
    const order = await tx.query('INSERT INTO purchase_orders (order_no, supplier_id, warehouse_id, status, order_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [orderNo, input.supplierId, input.warehouseId, 'OPEN', input.orderDate ?? utcDate(), now, now]);
    for (const line of input.lines) await tx.query('INSERT INTO purchase_order_lines (order_id, item_id, ordered_quantity, received_quantity, unit_price_cents, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?)', [order.insertId, line.itemId, line.quantity, moneyCents(line.unitPrice), now, now]);
    return order.insertId;
  });
}

export async function createSalesOrder(input) {
  return db.transaction(async (tx) => {
    await assertRefs(tx, 'customers', input.customerId, 'customer');
    await assertRefs(tx, 'warehouses', input.warehouseId, 'warehouse');
    await assertOrderItems(tx, input.lines, ['FINISHED', 'SEMI']);
    const now = utcNow();
    const orderNo = documentNo('SO');
    const order = await tx.query('INSERT INTO sales_orders (order_no, customer_id, warehouse_id, status, order_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [orderNo, input.customerId, input.warehouseId, 'OPEN', input.orderDate ?? utcDate(), now, now]);
    for (const line of input.lines) await tx.query('INSERT INTO sales_order_lines (order_id, item_id, ordered_quantity, shipped_quantity, unit_price_cents, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?)', [order.insertId, line.itemId, line.quantity, moneyCents(line.unitPrice), now, now]);
    return order.insertId;
  });
}

export async function createProductionOrder(input) {
  return db.transaction(async (tx) => {
    await assertRefs(tx, 'warehouses', input.warehouseId, 'warehouse');
    const boms = await rows(tx, 'SELECT id FROM bills_of_material WHERE output_item_id=? AND active_flag=1 ORDER BY id DESC LIMIT 1', [input.outputItemId]);
    if (!boms.length) fail(400, 'BOM_NOT_FOUND', '该产成品尚未配置有效 BOM');
    const now = utcNow();
    const orderNo = documentNo('MO');
    const order = await tx.query('INSERT INTO production_orders (order_no, output_item_id, warehouse_id, planned_quantity, issued_quantity, issued_cost_cents, completed_quantity, status, order_date, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?)', [orderNo, input.outputItemId, input.warehouseId, input.quantity, 'OPEN', input.orderDate ?? utcDate(), now, now]);
    return order.insertId;
  });
}

export async function receivePurchaseOrder(orderId) {
  return db.transaction(async (tx) => {
    const orders = await rows(tx, 'SELECT * FROM purchase_orders WHERE id=?', [orderId]);
    if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '采购订单不存在');
    const order = orders[0];
    if (order.status !== 'OPEN' && order.status !== 'PARTIAL') fail(409, 'ORDER_NOT_EXECUTABLE', '采购订单已完成或取消');
    const lines = await rows(tx, 'SELECT * FROM purchase_order_lines WHERE order_id=? ORDER BY id', [orderId]);
    let total = 0;
    for (const line of lines) {
      const outstanding = Number(line.ordered_quantity) - Number(line.received_quantity);
      if (outstanding <= 0) continue;
      const amount = Math.round(outstanding * Number(line.unit_price_cents));
      await applyInventory(tx, { eventType: 'PURCHASE_RECEIPT', itemId: line.item_id, warehouseId: order.warehouse_id, quantityDelta: outstanding, unitCostCents: Number(line.unit_price_cents), sourceType: 'PURCHASE_LINE', sourceId: line.id, journalEventType: 'PURCHASE_RECEIPT', summary: `采购收货 ${order.order_no}` });
      await tx.query('UPDATE purchase_order_lines SET received_quantity=?, updated_at=? WHERE id=?', [line.ordered_quantity, utcNow(), line.id]);
      total += amount;
    }
    if (total <= 0) fail(409, 'ORDER_ALREADY_RECEIVED', '采购订单没有待收货数量');
    await tx.query('UPDATE purchase_orders SET status=?, updated_at=? WHERE id=?', ['COMPLETED', utcNow(), orderId]);
    return { orderNo: order.order_no, amountCents: total };
  });
}

export async function shipSalesOrder(orderId) {
  return db.transaction(async (tx) => {
    const orders = await rows(tx, 'SELECT * FROM sales_orders WHERE id=?', [orderId]);
    if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '销售订单不存在');
    const order = orders[0];
    if (order.status !== 'OPEN' && order.status !== 'PARTIAL') fail(409, 'ORDER_NOT_EXECUTABLE', '销售订单已完成或取消');
    const lines = await rows(tx, 'SELECT * FROM sales_order_lines WHERE order_id=? ORDER BY id', [orderId]);
    let total = 0;
    for (const line of lines) {
      const outstanding = Number(line.ordered_quantity) - Number(line.shipped_quantity);
      if (outstanding <= 0) continue;
      const balance = await rows(tx, 'SELECT average_cost_cents FROM inventory_balances WHERE item_id=? AND warehouse_id=?', [line.item_id, order.warehouse_id]);
      if (!balance.length || Number(balance[0].average_cost_cents) <= 0) fail(409, 'COST_NOT_AVAILABLE', `物料 ${line.item_id} 没有可用库存成本`);
      await applyInventory(tx, { eventType: 'SALES_SHIPMENT', itemId: line.item_id, warehouseId: order.warehouse_id, quantityDelta: -outstanding, unitCostCents: Number(balance[0].average_cost_cents), sourceType: 'SALES_LINE', sourceId: line.id, journalEventType: 'SALES_SHIPMENT', summary: `销售出库结转成本 ${order.order_no}` });
      const revenue = Math.round(outstanding * Number(line.unit_price_cents));
      await postJournal(tx, { eventType: 'SALES_INVOICE', sourceType: 'SALES_LINE', sourceId: line.id, amountCents: revenue, summary: `销售订单开票确认 ${order.order_no}` });
      await tx.query('UPDATE sales_order_lines SET shipped_quantity=?, updated_at=? WHERE id=?', [line.ordered_quantity, utcNow(), line.id]);
      total += revenue;
    }
    if (total <= 0) fail(409, 'ORDER_ALREADY_SHIPPED', '销售订单没有待发货数量');
    await tx.query('UPDATE sales_orders SET status=?, updated_at=? WHERE id=?', ['COMPLETED', utcNow(), orderId]);
    return { orderNo: order.order_no, revenueCents: total };
  });
}

export async function issueProductionOrder(orderId) {
  return db.transaction(async (tx) => {
    const orders = await rows(tx, 'SELECT * FROM production_orders WHERE id=?', [orderId]);
    if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '生产订单不存在');
    const order = orders[0];
    if (order.status !== 'OPEN') fail(409, 'ORDER_NOT_EXECUTABLE', '生产订单只能领料一次且必须处于待投产状态');
    const boms = await rows(tx, 'SELECT b.id AS bom_id, bl.id AS line_id, bl.component_item_id, bl.quantity_per_unit FROM bills_of_material b JOIN bill_of_material_lines bl ON bl.bom_id=b.id WHERE b.output_item_id=? AND b.active_flag=1 ORDER BY bl.id', [order.output_item_id]);
    if (!boms.length) fail(409, 'BOM_NOT_FOUND', '生产订单没有有效 BOM');
    let cost = 0;
    for (const line of boms) {
      const quantity = Math.round(Number(line.quantity_per_unit) * Number(order.planned_quantity) * 1000) / 1000;
      const balance = await rows(tx, 'SELECT average_cost_cents FROM inventory_balances WHERE item_id=? AND warehouse_id=?', [line.component_item_id, order.warehouse_id]);
      const unitCost = Number(balance[0]?.average_cost_cents ?? 0);
      const amount = Math.round(quantity * unitCost);
      await applyInventory(tx, { eventType: 'PRODUCTION_ISSUE', itemId: line.component_item_id, warehouseId: order.warehouse_id, quantityDelta: -quantity, unitCostCents: unitCost, sourceType: `PROD_${order.id}`, sourceId: line.line_id, journalEventType: 'PRODUCTION_ISSUE', summary: `生产领料 ${order.order_no}` });
      cost += amount;
    }
    await tx.query('UPDATE production_orders SET issued_quantity=planned_quantity, issued_cost_cents=?, status=?, updated_at=? WHERE id=?', [cost, 'IN_PROGRESS', utcNow(), orderId]);
    return { orderNo: order.order_no, issuedCostCents: cost };
  });
}

export async function completeProductionOrder(orderId) {
  return db.transaction(async (tx) => {
    const orders = await rows(tx, 'SELECT * FROM production_orders WHERE id=?', [orderId]);
    if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '生产订单不存在');
    const order = orders[0];
    if (order.status !== 'IN_PROGRESS') fail(409, 'ORDER_NOT_EXECUTABLE', '生产订单必须先完成领料');
    const outputUnitCost = order.planned_quantity > 0 ? Math.round(Number(order.issued_cost_cents) / Number(order.planned_quantity)) : 0;
    await applyInventory(tx, { eventType: 'PRODUCTION_RECEIPT', itemId: order.output_item_id, warehouseId: order.warehouse_id, quantityDelta: Number(order.planned_quantity), unitCostCents: outputUnitCost, sourceType: 'PRODUCTION_ORDER', sourceId: orderId, journalEventType: 'PRODUCTION_RECEIPT', journalAmountCents: Number(order.issued_cost_cents), summary: `生产完工入库 ${order.order_no}` });
    await tx.query('UPDATE production_orders SET completed_quantity=planned_quantity, status=?, updated_at=? WHERE id=?', ['COMPLETED', utcNow(), orderId]);
    return { orderNo: order.order_no, producedQuantity: Number(order.planned_quantity), completedCostCents: Number(order.issued_cost_cents) };
  });
}

export async function adjustInventory(input) {
  return db.transaction(async (tx) => {
    await assertRefs(tx, 'warehouses', input.warehouseId, 'warehouse');
    const item = await rows(tx, 'SELECT id FROM items WHERE id=? AND active_flag=1', [input.itemId]);
    if (!item.length) fail(400, 'ITEM_NOT_FOUND', '物料不存在或已停用');
    const eventType = input.direction === 'IN' ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT';
    const sourceId = Date.now();
    let unitCostCents = moneyCents(input.unitCost);
    if (input.direction === 'OUT') {
      const balance = await rows(tx, 'SELECT average_cost_cents FROM inventory_balances WHERE item_id=? AND warehouse_id=?', [input.itemId, input.warehouseId]);
      if (!balance.length) fail(409, 'INSUFFICIENT_STOCK', '该物料仓库没有可盘亏库存');
      unitCostCents = Number(balance[0].average_cost_cents);
    }
    const result = await applyInventory(tx, { eventType, itemId: input.itemId, warehouseId: input.warehouseId, quantityDelta: input.direction === 'IN' ? input.quantity : -input.quantity, unitCostCents, sourceType: 'INVENTORY_ADJUSTMENT', sourceId, journalEventType: eventType, summary: input.reason });
    return result;
  });
}
