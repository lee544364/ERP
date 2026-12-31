import { db } from './db.js';
import { fail } from './errors.js';
import { assertIsoDate } from './bounds.js';
import { utcNow, utcDate, documentNo, moneyCents, numericSourceId, postJournal } from './accounting.js';
import { applyInventory } from './inventory.js';
import { createInspectionLot } from './quality.js';
import { resolveSalesPrice, atpAtDate, getCustomerCredit } from './sales.js';
import { consumeInventoryBatches } from './warehouse.js';
import { ensureProductionOperations } from './production.js';
import { loadEffectiveTaxCode, resolveCurrencyRate } from './finance-deep.js';
import { createApprovalInTx, findMatchingApprovalPolicies } from './platform.js';

const rows = async (tx, sql, parameters = []) => (await tx.query(sql, parameters)).rows;

async function insertMaster(table, fields, values) {
  const result = await db.query(`INSERT INTO ${table} (${fields.join(', ')}) VALUES (${fields.map(() => '?').join(', ')})`, values);
  return result.insertId;
}

export const listMasters = async (name, { companyId = null } = {}) => {
  const queries = {
    items: 'SELECT * FROM items',
    customers: 'SELECT * FROM customers',
    suppliers: 'SELECT * FROM suppliers',
    warehouses: 'SELECT * FROM warehouses',
    boms: `SELECT b.id, b.code, b.output_item_id, i.code AS output_item_code, i.name AS output_item_name, b.active_flag, b.company_id,
      (SELECT COUNT(*) FROM bill_of_material_lines bl WHERE bl.bom_id=b.id) AS component_count
      FROM bills_of_material b JOIN items i ON i.id=b.output_item_id`,
  };
  if (!queries[name]) fail(404, 'RESOURCE_NOT_FOUND', '主数据类型不存在');
  const filter = companyId ? ' WHERE company_id=?' : '';
  const suffix = name === 'boms' ? ' ORDER BY b.code' : name === 'items' ? ' ORDER BY code' : ' ORDER BY code';
  return (await db.query(`${queries[name]}${filter}${suffix}`, companyId ? [Number(companyId)] : [])).rows;
};

async function assertTaxCode(taxCodeId) {
  const found = await db.query('SELECT id FROM tax_codes WHERE id=? AND active_flag=1', [taxCodeId]);
  if (!found.rows.length) fail(400, 'TAX_CODE_NOT_FOUND', '税码不存在或已停用');
}

export async function createMaster(name, input) {
  const now = utcNow();
  const companyId = input.companyId ? Number(input.companyId) : 1;
  if (input.companyId) {
    const company = await db.query('SELECT id FROM companies WHERE id=? AND active_flag=1', [companyId]);
    if (!company.rows.length) fail(400, 'COMPANY_NOT_FOUND', '公司不存在或已停用');
  }
  if (name === 'items') {
    if (input.itemGroupId) {
      const group = await db.query('SELECT id FROM item_groups WHERE id=? AND active_flag=1', [input.itemGroupId]);
      if (!group.rows.length) fail(400, 'ITEM_GROUP_NOT_FOUND', '物料组不存在或已停用');
    }
    return insertMaster('items', ['code', 'name', 'item_type', 'unit', 'standard_cost_cents', 'procurement_type', 'lead_time_days', 'safety_stock', 'min_order_qty', 'order_multiple', 'fixed_order_qty', 'max_order_qty', 'inspection_required', 'serial_tracked', 'source_warehouse_id', 'item_group_id', 'forecast_consumption_days', 'setup_group', 'company_id', 'created_at', 'updated_at'], [input.code, input.name, input.itemType, input.unit, moneyCents(input.standardCost), input.procurementType ?? 'PURCHASE', input.leadTimeDays ?? 0, input.safetyStock ?? 0, input.minOrderQty ?? 0, input.orderMultiple ?? 0, input.fixedOrderQty ?? 0, input.maxOrderQty ?? 0, input.inspectionRequired ? 1 : 0, input.serialTracked ? 1 : 0, input.sourceWarehouseId ?? null, input.itemGroupId ?? null, input.forecastConsumptionDays ?? 0, input.setupGroup ? String(input.setupGroup).trim().toUpperCase() : null, companyId, now, now]);
  }
  if (name === 'customers') {
    if (input.taxCodeId) await assertTaxCode(input.taxCodeId);
    return insertMaster('customers', ['code', 'name', 'credit_limit_cents', 'payment_days', 'tax_code_id', 'discount_percent', 'discount_days', 'company_id', 'created_at', 'updated_at'], [input.code, input.name, moneyCents(input.creditLimit ?? 0), input.paymentDays ?? 30, input.taxCodeId ?? null, input.discountPercent ?? 0, input.discountDays ?? 0, companyId, now, now]);
  }
  if (name === 'suppliers') {
    if (input.taxCodeId) await assertTaxCode(input.taxCodeId);
    return insertMaster('suppliers', ['code', 'name', 'payment_days', 'tax_code_id', 'discount_percent', 'discount_days', 'company_id', 'created_at', 'updated_at'], [input.code, input.name, input.paymentDays ?? 30, input.taxCodeId ?? null, input.discountPercent ?? 0, input.discountDays ?? 0, companyId, now, now]);
  }
  if (name === 'warehouses') return insertMaster('warehouses', ['code', 'name', 'company_id', 'created_at', 'updated_at'], [input.code, input.name, companyId, now, now]);
  if (name === 'boms') {
    return db.transaction(async (tx) => {
      const output = await rows(tx, 'SELECT id, item_type FROM items WHERE id=? AND active_flag=1', [input.outputItemId]);
      if (!output.length || output[0].item_type === 'RAW') fail(400, 'INVALID_BOM_OUTPUT', 'BOM 产出物料必须是产成品或半成品');
      const componentIds = new Set(input.lines.map((line) => line.itemId));
      if (componentIds.size !== input.lines.length) fail(400, 'DUPLICATE_BOM_COMPONENT', '同一组件物料不能重复出现在 BOM 中');
      if (componentIds.has(input.outputItemId)) fail(400, 'BOM_CYCLE', 'BOM 不能包含自身');
      for (const itemId of componentIds) {
        const found = await rows(tx, 'SELECT id FROM items WHERE id=? AND active_flag=1', [itemId]);
        if (!found.length) fail(400, 'ITEM_NOT_FOUND', `物料 ${itemId} 不存在或已停用`);
      }
      for (const itemId of componentIds) {
        if (await bomReaches(tx, itemId, input.outputItemId, new Set())) fail(400, 'BOM_CYCLE', 'BOM 不能形成循环引用');
      }
      const bom = await tx.query('INSERT INTO bills_of_material (code, output_item_id, company_id, active_flag, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)', [input.code, input.outputItemId, companyId, now, now]);
      for (const line of input.lines) await tx.query('INSERT INTO bill_of_material_lines (bom_id, component_item_id, quantity_per_unit, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', [bom.insertId, line.itemId, line.quantityPerUnit, now, now]);
      return bom.insertId;
    });
  }
  fail(404, 'RESOURCE_NOT_FOUND', '主数据类型不存在');
}

async function bomReaches(tx, fromItemId, targetItemId, visited) {
  if (visited.has(fromItemId)) return false;
  visited.add(fromItemId);
  const lines = await rows(tx, `SELECT bl.component_item_id FROM bills_of_material b JOIN bill_of_material_lines bl ON bl.bom_id=b.id WHERE b.output_item_id=? AND b.active_flag=1`, [fromItemId]);
  for (const line of lines) {
    const componentId = Number(line.component_item_id);
    if (componentId === targetItemId) return true;
    if (await bomReaches(tx, componentId, targetItemId, visited)) return true;
  }
  return false;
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

export async function createPurchaseOrderInTx(tx, input) {
  await assertRefs(tx, 'suppliers', input.supplierId, 'supplier');
  await assertRefs(tx, 'warehouses', input.warehouseId, 'warehouse');
  await assertOrderItems(tx, input.lines, ['RAW', 'SEMI', 'FINISHED']);
  const now = utcNow();
  const orderNo = documentNo('PO');
  const orderDate = input.orderDate ?? utcDate();
  const currency = await resolveCurrencyRate(tx, { currencyCode: input.currencyCode, exchangeRate: input.exchangeRate, date: orderDate });
  const companyId = input.companyId ? Number(input.companyId) : 1;
  const orgUnitId = input.orgUnitId ? Number(input.orgUnitId) : null;
  const order = await tx.query('INSERT INTO purchase_orders (order_no, supplier_id, warehouse_id, status, order_date, expected_date, currency_code, exchange_rate, company_id, org_unit_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [orderNo, input.supplierId, input.warehouseId, 'OPEN', orderDate, input.expectedDate ?? null, currency.currencyCode, currency.exchangeRate, companyId, orgUnitId, now, now]);
  for (const line of input.lines) await tx.query('INSERT INTO purchase_order_lines (order_id, item_id, ordered_quantity, received_quantity, unit_price_cents, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?)', [order.insertId, line.itemId, line.quantity, moneyCents(line.unitPrice), now, now]);
  return order.insertId;
}

async function applyOrderApproval(tx, { table, requestType, orderId, orderNo, amountCents, payload = {} }) {
  const policies = await findMatchingApprovalPolicies(tx, { requestType, amountCents, payload: { orderNo, ...payload } });
  if (!policies.length) return null;
  const label = requestType === 'PURCHASE_ORDER' ? '采购订单' : requestType === 'SALES_ORDER' ? '销售订单' : '生产订单';
  const approval = await createApprovalInTx(tx, {
    requestType, referenceType: requestType, referenceId: orderId,
    title: `${label} ${orderNo} 审批`,
    amountCents, payload: { orderNo, ...payload },
  });
  await tx.query(`UPDATE ${table} SET approval_status='PENDING', updated_at=? WHERE id=?`, [utcNow(), orderId]);
  return Number(approval.id);
}

export async function createPurchaseOrder(input) {
  return db.transaction(async (tx) => {
    const orderId = await createPurchaseOrderInTx(tx, input);
    const order = (await rows(tx, 'SELECT order_no, company_id FROM purchase_orders WHERE id=?', [orderId]))[0];
    const totals = await rows(tx, 'SELECT COALESCE(SUM(ordered_quantity * unit_price_cents), 1) AS amount FROM purchase_order_lines WHERE order_id=?', [orderId]);
    await applyOrderApproval(tx, {
      table: 'purchase_orders', requestType: 'PURCHASE_ORDER', orderId, orderNo: order?.order_no,
      amountCents: Math.round(Number(totals[0]?.amount ?? 0)),
      payload: { supplierId: Number(input.supplierId), warehouseId: Number(input.warehouseId), companyId: Number(order?.company_id ?? 1) },
    });
    return orderId;
  });
}

export async function createSalesOrder(input) {
  return db.transaction(async (tx) => {
    await assertRefs(tx, 'customers', input.customerId, 'customer');
    await assertRefs(tx, 'warehouses', input.warehouseId, 'warehouse');
    await assertOrderItems(tx, input.lines, ['FINISHED', 'SEMI']);
    const now = utcNow();
    const orderDate = input.orderDate ?? utcDate();
    const orderNo = documentNo('SO');
    const currency = await resolveCurrencyRate(tx, { currencyCode: input.currencyCode, exchangeRate: input.exchangeRate, date: orderDate });
    const companyId = input.companyId ? Number(input.companyId) : 1;
    const prepared = [];
    const pendingDemand = [];
    let orderTotalCents = 0;
    for (const line of input.lines) {
      const demandDate = line.confirmedDate ?? line.requestedDate ?? orderDate;
      let unitPriceCents;
      let priceSource = 'MANUAL';
      if (line.unitPrice === undefined || line.unitPrice === null) {
        const price = await resolveSalesPrice(tx, { itemId: line.itemId, customerId: input.customerId, quantity: line.quantity, date: orderDate });
        if (!price) fail(409, 'PRICE_NOT_FOUND', `物料 ${line.itemId} 在日期 ${orderDate} 未找到有效销售价格条件，请手工填写单价`, { itemId: line.itemId });
        unitPriceCents = price.unitPriceCents;
        priceSource = 'CONDITION';
      } else {
        unitPriceCents = moneyCents(line.unitPrice);
      }
      const atp = await atpAtDate(tx, { itemId: line.itemId, warehouseId: input.warehouseId, date: demandDate });
      // Earlier lines of this same order (same item/warehouse with demand date on or before this line)
      // consume ATP sequentially so duplicate item lines cannot promise the same stock twice.
      const sameOrderPriorDemand = pendingDemand
        .filter((entry) => entry.itemId === Number(line.itemId) && entry.date <= demandDate)
        .reduce((sum, entry) => sum + entry.quantity, 0);
      const available = roundQuantity3(atp.atp - sameOrderPriorDemand);
      const confirmedQuantity = Math.max(0, Math.min(Number(line.quantity), available));
      const atpStatus = confirmedQuantity >= Number(line.quantity) - 0.0001 ? 'FULL' : confirmedQuantity > 0 ? 'PARTIAL' : 'NONE';
      orderTotalCents += Math.round(Number(line.quantity) * unitPriceCents);
      prepared.push({ ...line, unitPriceCents, priceSource, atpStatus, atpConfirmedQuantity: confirmedQuantity, demandDate });
      pendingDemand.push({ itemId: Number(line.itemId), date: demandDate, quantity: roundQuantity3(Number(line.quantity)) });
    }
    let creditStatus = 'OK';
    let creditReason = null;
    const credit = await getCustomerCredit(tx, input.customerId);
    if (credit.limited && credit.totalExposureCents + orderTotalCents > credit.creditLimitCents) {
      creditStatus = 'HOLD';
      creditReason = `订单金额 ${(orderTotalCents / 100).toFixed(2)} 加现有敞口 ${(credit.totalExposureCents / 100).toFixed(2)} 超出信用额度 ${(credit.creditLimitCents / 100).toFixed(2)}`;
    }
    const order = await tx.query(
      'INSERT INTO sales_orders (order_no, customer_id, warehouse_id, status, order_date, credit_status, credit_reason, currency_code, exchange_rate, company_id, org_unit_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [orderNo, input.customerId, input.warehouseId, 'OPEN', orderDate, creditStatus, creditReason, currency.currencyCode, currency.exchangeRate, companyId, input.orgUnitId ? Number(input.orgUnitId) : null, now, now],
    );
    for (const line of prepared) {
      const insertedLine = await tx.query(
        `INSERT INTO sales_order_lines
          (order_id, item_id, ordered_quantity, shipped_quantity, returned_quantity, unit_price_cents, requested_date, confirmed_date, atp_status, atp_confirmed_quantity, price_source, created_at, updated_at)
          VALUES (?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [order.insertId, line.itemId, line.quantity, line.unitPriceCents, line.requestedDate ?? null, line.confirmedDate ?? null, line.atpStatus, line.atpConfirmedQuantity, line.priceSource, now, now],
      );
      if (line.atpConfirmedQuantity > 0.0001) {
        await tx.query(
          `INSERT INTO atp_reservations (sales_order_id, sales_order_line_id, item_id, warehouse_id, quantity, demand_date, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
          [order.insertId, insertedLine.insertId, line.itemId, input.warehouseId, line.atpConfirmedQuantity, line.demandDate, now, now],
        );
      }
      // Outbound warehouse execution: each sales order line automatically raises an open picking task.
      await tx.query(
        `INSERT INTO warehouse_tasks (task_no, task_type, status, warehouse_id, item_id, quantity, source_type, source_id, created_by, created_at, updated_at)
         VALUES (?, 'PICK', 'OPEN', ?, ?, ?, 'SALES_ORDER_LINE', ?, 'system', ?, ?)`,
        [documentNo('TASK'), input.warehouseId, line.itemId, line.quantity, insertedLine.insertId, now, now],
      );
    }
    await applyOrderApproval(tx, {
      table: 'sales_orders', requestType: 'SALES_ORDER', orderId: order.insertId, orderNo,
      amountCents: Math.round(orderTotalCents),
      payload: { customerId: Number(input.customerId), warehouseId: Number(input.warehouseId), companyId: Number(companyId), creditStatus },
    });
    return order.insertId;
  });
}

function roundQuantity3(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

export async function createProductionOrderInTx(tx, input) {
  await assertRefs(tx, 'warehouses', input.warehouseId, 'warehouse');
  const boms = await rows(tx, 'SELECT id FROM bills_of_material WHERE output_item_id=? AND active_flag=1 ORDER BY id DESC LIMIT 1', [input.outputItemId]);
  if (!boms.length) fail(400, 'BOM_NOT_FOUND', '该产成品尚未配置有效 BOM');
  const components = await rows(tx, `SELECT bl.component_item_id, bl.quantity_per_unit, COALESCE(ib.average_cost_cents, i.standard_cost_cents) AS unit_cost_cents
    FROM bill_of_material_lines bl JOIN items i ON i.id=bl.component_item_id LEFT JOIN inventory_balances ib ON ib.item_id=i.id AND ib.warehouse_id=? WHERE bl.bom_id=?`, [input.warehouseId, boms[0].id]);
  const route = await rows(tx, `SELECT pr.id, pr.standard_minutes_per_unit, wc.labor_rate_cents_per_hour, wc.overhead_rate_cents_per_hour
    FROM product_routings pr JOIN work_centers wc ON wc.id=pr.work_center_id WHERE pr.output_item_id=? AND pr.active_flag=1 AND wc.active_flag=1`, [input.outputItemId]);
  const plannedMaterial = components.reduce((sum, part) => sum + Math.round(Number(part.quantity_per_unit) * input.quantity * Number(part.unit_cost_cents ?? 0)), 0);
  const plannedLabor = Math.round(route.reduce((sum, operation) => sum + Number(operation.standard_minutes_per_unit) * input.quantity / 60 * Number(operation.labor_rate_cents_per_hour), 0));
  const plannedOverhead = Math.round(route.reduce((sum, operation) => sum + Number(operation.standard_minutes_per_unit) * input.quantity / 60 * Number(operation.overhead_rate_cents_per_hour), 0));
  const now = utcNow();
  const orderNo = documentNo('MO');
  const order = await tx.query('INSERT INTO production_orders (order_no, output_item_id, warehouse_id, planned_quantity, issued_quantity, issued_cost_cents, completed_quantity, status, order_date, due_date, company_id, org_unit_id, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?, ?)', [orderNo, input.outputItemId, input.warehouseId, input.quantity, 'OPEN', input.orderDate ?? utcDate(), input.dueDate ?? null, input.companyId ? Number(input.companyId) : 1, input.orgUnitId ? Number(input.orgUnitId) : null, now, now]);
  await tx.query('INSERT INTO production_order_costs (production_order_id, planned_material_cents, planned_labor_cents, planned_overhead_cents, updated_at) VALUES (?, ?, ?, ?, ?)', [order.insertId, plannedMaterial, plannedLabor, plannedOverhead, now]);
  await ensureProductionOperations(tx, { id: order.insertId, output_item_id: input.outputItemId, planned_quantity: input.quantity });
  return order.insertId;
}

export async function createProductionOrder(input) {
  return db.transaction(async (tx) => {
    const orderId = await createProductionOrderInTx(tx, input);
    const order = (await rows(tx, 'SELECT order_no, company_id, warehouse_id, output_item_id FROM production_orders WHERE id=?', [orderId]))[0];
    const costs = (await rows(tx, 'SELECT planned_material_cents, planned_labor_cents, planned_overhead_cents FROM production_order_costs WHERE production_order_id=?', [orderId]))[0];
    const amountCents = Math.round(Number(costs?.planned_material_cents ?? 0) + Number(costs?.planned_labor_cents ?? 0) + Number(costs?.planned_overhead_cents ?? 0));
    await applyOrderApproval(tx, {
      table: 'production_orders', requestType: 'PRODUCTION_ORDER', orderId, orderNo: order?.order_no,
      amountCents,
      payload: { outputItemId: Number(order?.output_item_id ?? input.outputItemId), warehouseId: Number(order?.warehouse_id ?? input.warehouseId), companyId: Number(order?.company_id ?? 1) },
    });
    return orderId;
  });
}

export async function receivePurchaseOrder(orderId, requestedLines = null, options = {}) {
  return db.transaction(async (tx) => {
    const orders = await rows(tx, 'SELECT * FROM purchase_orders WHERE id=?', [orderId]);
    if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '采购订单不存在');
    const order = orders[0];
    if (order.approval_status === 'PENDING') fail(409, 'ORDER_APPROVAL_PENDING', '采购订单尚未完成审批，不能收货');
    if (order.approval_status === 'REJECTED') fail(409, 'ORDER_APPROVAL_REJECTED', '采购订单审批被驳回，不能收货');
    if (order.status !== 'OPEN' && order.status !== 'PARTIAL') fail(409, 'ORDER_NOT_EXECUTABLE', '采购订单已完成或取消');
    const receiptDate = options.date ?? utcDate();
    assertIsoDate(receiptDate, 'INVALID_RECEIPT_DATE', '收货日期');
    const lines = await rows(tx, 'SELECT * FROM purchase_order_lines WHERE order_id=? ORDER BY id', [orderId]);
    const lineById = new Map(lines.map((line) => [Number(line.id), line]));
    const quantities = requestedLines?.length ? requestedLines : lines.map((line) => ({ lineId: Number(line.id), quantity: Number(line.ordered_quantity) - Number(line.received_quantity) })).filter((line) => line.quantity > 0);
    if (new Set(quantities.map((line) => Number(line.lineId))).size !== quantities.length) fail(400, 'DUPLICATE_ORDER_LINE', '同一订单行不能在一次收货中重复填写');
    if (!quantities.length) fail(409, 'ORDER_ALREADY_RECEIVED', '采购订单没有待收货数量');
    const receiptNo = documentNo('GR');
    const now = utcNow();
    const receipt = await tx.query('INSERT INTO purchase_receipts (receipt_no, purchase_order_id, warehouse_id, receipt_date, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [receiptNo, orderId, order.warehouse_id, receiptDate, 'POSTED', now, now]);
    let total = 0;
    const inspectionLots = [];
    for (const requested of quantities) {
      const line = lineById.get(Number(requested.lineId));
      if (!line) fail(400, 'PURCHASE_LINE_NOT_FOUND', `采购订单 ${order.order_no} 不包含行 ${requested.lineId}`);
      const outstanding = Number(line.ordered_quantity) - Number(line.received_quantity);
      const received = Number(requested.quantity);
      if (received > outstanding + 0.0001) fail(409, 'RECEIPT_OVER_ORDER', `物料 ${line.item_id} 收货数量超过订单未收数量`);
      const amount = Math.round(received * Number(line.unit_price_cents));
      const receiptLine = await tx.query('INSERT INTO purchase_receipt_lines (receipt_id, purchase_order_line_id, item_id, received_quantity, unit_cost_cents, created_at) VALUES (?, ?, ?, ?, ?, ?)', [receipt.insertId, line.id, line.item_id, received, line.unit_price_cents, now]);
      const itemRows = await rows(tx, 'SELECT id, inspection_required FROM items WHERE id=?', [line.item_id]);
      const requiresInspection = Number(itemRows[0]?.inspection_required ?? 0) === 1;
      if (requiresInspection) {
        const lot = await createInspectionLot(tx, { itemId: line.item_id, warehouseId: order.warehouse_id, quantity: received, sourceType: 'PURCHASE_RECEIPT_LINE', sourceId: receiptLine.insertId, date: receiptDate });
        inspectionLots.push({ lotId: lot.id, lotNo: lot.lotNo, itemId: Number(line.item_id) });
      }
      await applyInventory(tx, { eventType: 'PURCHASE_RECEIPT', itemId: line.item_id, warehouseId: order.warehouse_id, quantityDelta: received, unitCostCents: Number(line.unit_price_cents), stockStatus: requiresInspection ? 'QUALITY' : 'UNRESTRICTED', sourceType: 'PURCHASE_LINE', sourceId: receiptLine.insertId, journalEventType: 'PURCHASE_RECEIPT', summary: `采购收货 ${order.order_no}` });
      // Inbound warehouse execution: every receipt line automatically raises an open putaway task.
      await tx.query(
        `INSERT INTO warehouse_tasks (task_no, task_type, status, warehouse_id, item_id, quantity, source_type, source_id, created_by, created_at, updated_at)
         VALUES (?, 'PUTAWAY', 'OPEN', ?, ?, ?, 'PURCHASE_RECEIPT_LINE', ?, 'system', ?, ?)`,
        [documentNo('TASK'), order.warehouse_id, line.item_id, received, receiptLine.insertId, now, now],
      );
      await tx.query('UPDATE purchase_order_lines SET received_quantity=received_quantity+?, updated_at=? WHERE id=?', [received, now, line.id]);
      total += amount;
    }
    const updatedLines = await rows(tx, 'SELECT ordered_quantity, received_quantity FROM purchase_order_lines WHERE order_id=?', [orderId]);
    const completed = updatedLines.every((line) => Number(line.received_quantity) >= Number(line.ordered_quantity) - 0.0001);
    await tx.query('UPDATE purchase_orders SET status=?, updated_at=? WHERE id=?', [completed ? 'COMPLETED' : 'PARTIAL', now, orderId]);
    // Replacement (换货) tracking: when this PO is a supplier-return replacement order, book the received
    // quantity back onto the originating supplier return line by line (逐行核销) and block over-replacement.
    const replacementReturns = await rows(tx, 'SELECT id FROM supplier_returns WHERE replacement_order_id=?', [orderId]);
    let replacementStatus = null;
    let replacementLines = [];
    if (replacementReturns.length) {
      const returnId = replacementReturns[0].id;
      const returnLines = await rows(tx, 'SELECT * FROM supplier_return_lines WHERE return_id=? ORDER BY id', [returnId]);
      const poLines = await rows(tx, 'SELECT item_id, SUM(received_quantity) AS received_quantity FROM purchase_order_lines WHERE order_id=? GROUP BY item_id', [orderId]);
      const receivedByItem = new Map(poLines.map((row) => [Number(row.item_id), roundQuantity3(Number(row.received_quantity ?? 0))]));
      const requiredByItem = new Map();
      for (const line of returnLines) requiredByItem.set(Number(line.item_id), roundQuantity3((requiredByItem.get(Number(line.item_id)) ?? 0) + Number(line.quantity)));
      for (const [itemId, receivedQty] of receivedByItem) {
        if (receivedQty > (requiredByItem.get(itemId) ?? 0) + 0.0001) {
          fail(409, 'REPLACEMENT_OVER_RETURN', `换货物料 ${itemId} 收货数量 ${receivedQty} 超过退货数量 ${requiredByItem.get(itemId) ?? 0}`);
        }
      }
      const remainingByItem = new Map(receivedByItem);
      let allReplaced = true;
      for (const line of returnLines) {
        const itemId = Number(line.item_id);
        const available = remainingByItem.get(itemId) ?? 0;
        const alreadyReplaced = Number(line.replaced_quantity ?? 0);
        const replacedNow = roundQuantity3(Math.min(available, Math.max(0, Number(line.quantity) - alreadyReplaced)));
        const nextReplaced = roundQuantity3(Math.min(Number(line.quantity), alreadyReplaced + replacedNow));
        if (replacedNow > 0) {
          await tx.query('UPDATE supplier_return_lines SET replaced_quantity=? WHERE id=?', [nextReplaced, line.id]);
          remainingByItem.set(itemId, roundQuantity3(available - replacedNow));
        }
        if (nextReplaced < Number(line.quantity) - 0.0001) allReplaced = false;
        replacementLines.push({ lineId: Number(line.id), itemId, quantity: Number(line.quantity), replacedQuantity: nextReplaced });
      }
      const receivedQuantity = roundQuantity3([...receivedByItem.values()].reduce((sum, quantity) => sum + quantity, 0));
      const returnedQuantity = roundQuantity3(returnLines.reduce((sum, line) => sum + Number(line.quantity), 0));
      replacementStatus = allReplaced ? 'RECEIVED' : receivedQuantity > 0 ? 'PARTIAL' : 'PENDING';
      await tx.query('UPDATE supplier_returns SET replacement_status=?, replacement_received_quantity=?, updated_at=? WHERE id=?', [replacementStatus, receivedQuantity, now, returnId]);
    }
    return { orderNo: order.order_no, receiptNo, amountCents: total, status: completed ? 'COMPLETED' : 'PARTIAL', inspectionLots, replacementStatus, replacementLines };
  });
}

export async function deliverSalesOrder(orderId, requestedLines = null, options = {}) {
  return db.transaction(async (tx) => {
    const orders = await rows(tx, 'SELECT * FROM sales_orders WHERE id=?', [orderId]);
    if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '销售订单不存在');
    const order = orders[0];
    if (order.approval_status === 'PENDING') fail(409, 'ORDER_APPROVAL_PENDING', '销售订单尚未完成审批，不能发货');
    if (order.approval_status === 'REJECTED') fail(409, 'ORDER_APPROVAL_REJECTED', '销售订单审批被驳回，不能发货');
    if (order.status !== 'OPEN' && order.status !== 'PARTIAL') fail(409, 'ORDER_NOT_EXECUTABLE', '销售订单已完成或取消');
    if (order.credit_status === 'HOLD') fail(409, 'CREDIT_HOLD', '销售订单处于信用冻结状态，需先由信用主管释放后才能交货');
    const lines = await rows(tx, 'SELECT * FROM sales_order_lines WHERE order_id=? ORDER BY id', [orderId]);
    const lineById = new Map(lines.map((line) => [Number(line.id), line]));
    const quantities = requestedLines?.length ? requestedLines : lines.map((line) => ({ lineId: Number(line.id), quantity: Number(line.ordered_quantity) - Number(line.shipped_quantity) })).filter((line) => line.quantity > 0);
    if (!quantities.length) fail(409, 'ORDER_ALREADY_DELIVERED', '销售订单没有待发数量');
    if (new Set(quantities.map((line) => Number(line.lineId))).size !== quantities.length) fail(400, 'DUPLICATE_ORDER_LINE', '同一订单行不能在一次交付中重复填写');
    const now = utcNow();
    const deliveryNo = documentNo('DLV');
    const delivery = await tx.query('INSERT INTO sales_deliveries (delivery_no, sales_order_id, warehouse_id, delivery_date, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [deliveryNo, orderId, order.warehouse_id, utcDate(), 'POSTED', now, now]);
    let deliveredQty = 0;
    for (const requested of quantities) {
      const line = lineById.get(Number(requested.lineId));
      if (!line) fail(400, 'SALES_LINE_NOT_FOUND', `销售订单 ${order.order_no} 不包含行 ${requested.lineId}`);
      const outstanding = Number(line.ordered_quantity) - Number(line.shipped_quantity);
      const delivered = Number(requested.quantity);
      if (delivered > outstanding + 0.0001) fail(409, 'DELIVERY_OVER_ORDER', `物料 ${line.item_id} 发货数量超过订单未发数量`);
      const balance = await rows(tx, 'SELECT average_cost_cents FROM inventory_balances WHERE item_id=? AND warehouse_id=?', [line.item_id, order.warehouse_id]);
      if (!balance.length || Number(balance[0].average_cost_cents) <= 0) fail(409, 'COST_NOT_AVAILABLE', `物料 ${line.item_id} 没有可用库存成本`);
      // When the warehouse has batch/location records, consume them by FEFO/FIFO alongside the aggregate balance.
      await consumeInventoryBatches(tx, { itemId: line.item_id, warehouseId: order.warehouse_id, quantity: delivered, strategy: options.strategy ?? 'FEFO', sourceType: 'SALES_DELIVERY' });
      const deliveryLine = await tx.query('INSERT INTO sales_delivery_lines (delivery_id, sales_order_line_id, item_id, delivered_quantity, unit_cost_cents, created_at) VALUES (?, ?, ?, ?, ?, ?)', [delivery.insertId, line.id, line.item_id, delivered, balance[0].average_cost_cents, now]);
      await applyInventory(tx, { eventType: 'SALES_SHIPMENT', itemId: line.item_id, warehouseId: order.warehouse_id, quantityDelta: -delivered, unitCostCents: Number(balance[0].average_cost_cents), sourceType: 'SALES_LINE', sourceId: deliveryLine.insertId, journalEventType: 'SALES_SHIPMENT', summary: `销售交付结转成本 ${order.order_no}` });
      await tx.query('UPDATE sales_order_lines SET shipped_quantity=shipped_quantity+?, updated_at=? WHERE id=?', [delivered, now, line.id]);
      const reservation = await rows(tx, "SELECT * FROM atp_reservations WHERE sales_order_line_id=? AND status='ACTIVE'", [line.id]);
      if (reservation.length) {
        const remainingReserved = Math.max(0, Math.round((Number(reservation[0].quantity) - delivered) * 1000) / 1000);
        await tx.query('UPDATE atp_reservations SET quantity=?, status=?, updated_at=? WHERE id=?',
          [remainingReserved, remainingReserved <= 0.0001 ? 'CONSUMED' : 'ACTIVE', now, reservation[0].id]);
      }
      deliveredQty += delivered;
    }
    const updated = await rows(tx, 'SELECT ordered_quantity, shipped_quantity FROM sales_order_lines WHERE order_id=?', [orderId]);
    const complete = updated.every((line) => Number(line.shipped_quantity) >= Number(line.ordered_quantity) - 0.0001);
    await tx.query('UPDATE sales_orders SET status=?, updated_at=? WHERE id=?', [complete ? 'COMPLETED' : 'PARTIAL', now, orderId]);
    return { orderNo: order.order_no, deliveryNo, deliveredQuantity: deliveredQty, status: complete ? 'COMPLETED' : 'PARTIAL' };
  });
}

export async function invoiceSalesOrder(orderId, requestedLines = null) {
  return db.transaction(async (tx) => {
    const orders = await rows(tx, 'SELECT * FROM sales_orders WHERE id=?', [orderId]);
    if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '销售订单不存在');
    const order = orders[0];
    const lines = await rows(tx, `SELECT l.*, COALESCE((SELECT SUM(i.invoiced_quantity) FROM sales_invoice_lines i WHERE i.sales_order_line_id=l.id),0) AS invoiced_quantity
      FROM sales_order_lines l WHERE l.order_id=? ORDER BY l.id`, [orderId]);
    const lineById = new Map(lines.map((line) => [Number(line.id), line]));
    const quantities = requestedLines?.length ? requestedLines : lines.map((line) => ({ lineId: Number(line.id), quantity: Number(line.shipped_quantity) - Number(line.invoiced_quantity) })).filter((line) => line.quantity > 0);
    if (!quantities.length) fail(409, 'NOTHING_TO_INVOICE', '该订单没有已交付且未开票的数量');
    if (new Set(quantities.map((line) => Number(line.lineId))).size !== quantities.length) fail(400, 'DUPLICATE_ORDER_LINE', '同一订单行不能在一张发票中重复填写');
    const invoiceDate = utcDate();
    let amountCents = 0;
    const computedLines = [];
    for (const requested of quantities) {
      const line = lineById.get(Number(requested.lineId));
      if (!line) fail(400, 'SALES_LINE_NOT_FOUND', `销售订单 ${order.order_no} 不包含行 ${requested.lineId}`);
      const unbilled = Number(line.shipped_quantity) - Number(line.invoiced_quantity);
      if (requested.quantity > unbilled + 0.0001) fail(409, 'INVOICE_OVER_DELIVERY', '开票数量不能超过已交付未开票数量');
      const lineSubtotal = Math.round(Number(requested.quantity) * Number(line.unit_price_cents));
      amountCents += lineSubtotal;
      computedLines.push({ line, quantity: Number(requested.quantity), lineSubtotal, taxCodeCode: requested.taxCode ?? null, taxCodeId: null, taxRate: 0, taxAmountCents: 0 });
    }
    // Tax resolution: line-level tax codes take precedence (multi-rate invoices); without any line tax code
    // the customer's default tax code applies to the whole invoice (legacy behaviour).
    const customerTax = await rows(tx, `SELECT c.tax_code_id AS customer_tax_code_id, t.id AS tax_code_id, t.code AS tax_code_code, t.rate_percent, t.tax_account_code
      FROM customers c LEFT JOIN tax_codes t ON t.id=c.tax_code_id AND t.active_flag=1 WHERE c.id=?`, [order.customer_id]);
    const customerTaxCode = customerTax[0]?.tax_code_id
      ? (await rows(tx, 'SELECT * FROM tax_codes WHERE id=?', [customerTax[0].tax_code_id]))[0]
      : null;
    const hasLineTax = computedLines.some((entry) => entry.taxCodeCode);
    const taxByAccount = new Map();
    let taxAmountCents = 0;
    let taxCodeId = null;
    let taxRate = 0;
    if (hasLineTax) {
      for (const entry of computedLines) {
        const code = entry.taxCodeCode ?? customerTaxCode?.code ?? null;
        if (!code) continue;
        const taxCode = await loadEffectiveTaxCode(tx, { taxCodeCode: code, date: invoiceDate, taxType: 'OUTPUT', label: '销项税码' });
        const rate = Number(taxCode.rate_percent);
        const tax = Math.round(entry.lineSubtotal * rate / 100);
        entry.taxCodeId = Number(taxCode.id);
        entry.taxRate = rate;
        entry.taxAmountCents = tax;
        taxAmountCents += tax;
        if (tax > 0) taxByAccount.set(taxCode.tax_account_code || '2222', (taxByAccount.get(taxCode.tax_account_code || '2222') ?? 0) + tax);
      }
    } else if (customerTaxCode) {
      taxCodeId = Number(customerTaxCode.id);
      taxRate = Number(customerTaxCode.rate_percent ?? 0);
      taxAmountCents = Math.round(amountCents * taxRate / 100);
      if (taxAmountCents > 0) taxByAccount.set(customerTaxCode.tax_account_code || '2222', taxAmountCents);
    }
    const totalCents = amountCents + taxAmountCents;
    const accountNames = { 2222: '应交税费-销项税额', 2221: '应交税费-进项税额' };
    const journalLines = [
      { line_no: 1, account_code: '1122', account_name: '应收账款', side: 'DEBIT', amountCents: totalCents },
      { line_no: 2, account_code: '6001', account_name: '主营业务收入', side: 'CREDIT', amountCents },
    ];
    let lineNo = 2;
    for (const [accountCode, taxCents] of taxByAccount) {
      if (!(taxCents > 0)) continue;
      lineNo += 1;
      journalLines.push({ line_no: lineNo, account_code: accountCode, account_name: accountNames[accountCode] ?? '应交税费', side: 'CREDIT', amountCents: taxCents });
    }
    const currency = await resolveCurrencyRate(tx, { currencyCode: order.currency_code ?? 'CNY', exchangeRate: order.exchange_rate ?? 1, date: invoiceDate });
    const foreignAmountCents = currency.currencyCode === 'CNY' ? totalCents : Math.round(totalCents / currency.exchangeRate);
    const invoiceNo = documentNo('SI');
    const sourceId = numericSourceId();
    const voucher = await postJournal(tx, { eventType: 'SALES_INVOICE', sourceType: 'SALES_LINE', sourceId, amountCents: totalCents, summary: `销售发票 ${invoiceNo} / ${order.order_no}`, date: invoiceDate, journalLines, companyId: order.company_id ?? 1 });
    const now = utcNow();
    const invoice = await tx.query('INSERT INTO sales_invoices (invoice_no, customer_id, sales_order_id, invoice_date, subtotal_cents, tax_rate, tax_amount_cents, tax_code_id, currency_code, exchange_rate, foreign_amount_cents, amount_cents, voucher_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [invoiceNo, order.customer_id, orderId, invoiceDate, amountCents, taxRate, taxAmountCents, taxCodeId, currency.currencyCode, currency.exchangeRate, foreignAmountCents, totalCents, voucher.id, 'POSTED', now]);
    for (const entry of computedLines) {
      await tx.query('INSERT INTO sales_invoice_lines (invoice_id, sales_order_line_id, invoiced_quantity, unit_price_cents, tax_code_id, tax_rate, tax_amount_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [invoice.insertId, entry.line.id, entry.quantity, entry.line.unit_price_cents, entry.taxCodeId, entry.taxRate, entry.taxAmountCents, now]);
    }
    const customerRow = await rows(tx, 'SELECT payment_days FROM customers WHERE id=?', [order.customer_id]);
    const customerPaymentDays = Number(customerRow[0]?.payment_days ?? 30);
    const dueDate = new Date(`${invoiceDate}T00:00:00Z`); dueDate.setUTCDate(dueDate.getUTCDate() + customerPaymentDays);
    await tx.query('INSERT INTO subledger_items (party_type, party_id, document_type_code, document_id, voucher_id, currency_code, exchange_rate, original_amount_cents, open_amount_cents, due_date, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ['CUSTOMER', order.customer_id, 'DR', invoice.insertId, voucher.id, currency.currencyCode, currency.exchangeRate, totalCents, totalCents, dueDate.toISOString().slice(0, 10), 'OPEN', now, now]);
    return { invoiceNo, subtotalCents: amountCents, taxCents: taxAmountCents, amountCents: totalCents, currencyCode: currency.currencyCode, exchangeRate: currency.exchangeRate, foreignAmountCents, voucherNo: voucher.voucher_no };
  });
}

export async function shipSalesOrder(orderId) {
  const delivery = await deliverSalesOrder(orderId);
  const invoice = await invoiceSalesOrder(orderId);
  return { orderNo: delivery.orderNo, deliveryNo: delivery.deliveryNo, revenueCents: invoice.amountCents, invoiceNo: invoice.invoiceNo };
}

export async function issueProductionOrder(orderId) {
  return db.transaction(async (tx) => {
    const orders = await rows(tx, 'SELECT * FROM production_orders WHERE id=?', [orderId]);
    if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '生产订单不存在');
    const order = orders[0];
    if (order.approval_status === 'PENDING') fail(409, 'ORDER_APPROVAL_PENDING', '生产订单尚未完成审批，不能领料');
    if (order.approval_status === 'REJECTED') fail(409, 'ORDER_APPROVAL_REJECTED', '生产订单审批被驳回，不能领料');
    if (order.status !== 'OPEN') fail(409, 'ORDER_NOT_EXECUTABLE', '生产订单只能领料一次且必须处于待投产状态');
    const boms = await rows(tx, 'SELECT b.id AS bom_id, bl.id AS line_id, bl.component_item_id, bl.quantity_per_unit FROM bills_of_material b JOIN bill_of_material_lines bl ON bl.bom_id=b.id WHERE b.output_item_id=? AND b.active_flag=1 ORDER BY bl.id', [order.output_item_id]);
    if (!boms.length) fail(409, 'BOM_NOT_FOUND', '生产订单没有有效 BOM');
    let cost = 0;
    for (const line of boms) {
      const quantity = Math.round(Number(line.quantity_per_unit) * Number(order.planned_quantity) * 1000) / 1000;
      const balance = await rows(tx, 'SELECT average_cost_cents FROM inventory_balances WHERE item_id=? AND warehouse_id=?', [line.component_item_id, order.warehouse_id]);
      const unitCost = Number(balance[0]?.average_cost_cents ?? 0);
      const amount = Math.round(quantity * unitCost);
      await applyInventory(tx, { eventType: 'PRODUCTION_ISSUE', itemId: line.component_item_id, warehouseId: order.warehouse_id, quantityDelta: -quantity, unitCostCents: unitCost, sourceType: `PROD_${order.id}`, sourceId: line.line_id, journalEventType: 'PRODUCTION_ISSUE', summary: `生产领料 ${order.order_no}`, dimensions: [{ type: 'PRODUCTION_ORDER', id: order.id, code: order.order_no, name: `生产订单 ${order.order_no}` }] });
      cost += amount;
    }
    await tx.query('UPDATE production_orders SET issued_quantity=planned_quantity, issued_cost_cents=?, status=?, updated_at=? WHERE id=?', [cost, 'IN_PROGRESS', utcNow(), orderId]);
    await tx.query('UPDATE production_order_costs SET actual_material_cents=?, updated_at=? WHERE production_order_id=?', [cost, utcNow(), orderId]);
    return { orderNo: order.order_no, issuedCostCents: cost };
  });
}

export async function confirmProductionActivity(orderId, input) {
  return db.transaction(async (tx) => {
    const orders = await rows(tx, 'SELECT * FROM production_orders WHERE id=?', [orderId]);
    if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '生产订单不存在');
    const order = orders[0];
    if (order.approval_status === 'PENDING') fail(409, 'ORDER_APPROVAL_PENDING', '生产订单尚未完成审批，不能报工');
    if (order.approval_status === 'REJECTED') fail(409, 'ORDER_APPROVAL_REJECTED', '生产订单审批被驳回，不能报工');
    if (order.status !== 'IN_PROGRESS') fail(409, 'ORDER_NOT_EXECUTABLE', '只有已领料的生产订单可以报工');
    const routes = await rows(tx, `SELECT pr.id, pr.output_item_id, pr.operation_code, pr.operation_name, pr.standard_minutes_per_unit,
      wc.cost_center_id, wc.labor_rate_cents_per_hour, wc.overhead_rate_cents_per_hour, cc.cost_center_code, cc.cost_center_name
      FROM product_routings pr JOIN work_centers wc ON wc.id=pr.work_center_id JOIN cost_centers cc ON cc.id=wc.cost_center_id
      WHERE pr.id=? AND pr.output_item_id=? AND pr.active_flag=1 AND wc.active_flag=1`, [input.routingId, order.output_item_id]);
    if (!routes.length) fail(400, 'ROUTING_NOT_FOUND', '工艺路线或工作中心不可用');
    const route = routes[0];
    const confirmed = await rows(tx, 'SELECT COALESCE(SUM(confirmed_quantity),0) AS quantity FROM production_confirmations WHERE production_order_id=? AND routing_id=?', [orderId, route.id]);
    if (Number(confirmed[0].quantity) + input.quantity > Number(order.planned_quantity) + 0.0001) fail(409, 'CONFIRMATION_OVER_PLAN', '报工数量超过该工序的计划数量');
    const laborCost = Math.round(input.laborMinutes / 60 * Number(route.labor_rate_cents_per_hour));
    const overheadCost = Math.round(input.laborMinutes / 60 * Number(route.overhead_rate_cents_per_hour));
    const totalCost = laborCost + overheadCost;
    if (totalCost <= 0) fail(400, 'ACTIVITY_COST_ZERO', '工作中心费率必须大于零');
    const confirmationNo = documentNo('CONF');
    const sourceId = numericSourceId();
    const now = utcNow();
    const productionDimension = [{ type: 'PRODUCTION_ORDER', id: orderId, code: order.order_no, name: `生产订单 ${order.order_no}` }];
    const costCenterDimension = [{ type: 'COST_CENTER', id: route.cost_center_id, code: route.cost_center_code, name: route.cost_center_name }];
    const journalLines = [
      { line_no: 1, account_code: '5002', account_name: '生产订单在制成本', side: 'DEBIT', amountCents: totalCost, dimensions: productionDimension },
      { line_no: 2, account_code: '5201', account_name: '作业活动分摊', side: 'CREDIT', amountCents: laborCost, dimensions: costCenterDimension },
      { line_no: 3, account_code: '6201', account_name: '制造费用', side: 'CREDIT', amountCents: overheadCost, dimensions: costCenterDimension },
    ].filter((line) => line.amountCents > 0);
    const voucher = await postJournal(tx, { eventType: 'PRODUCTION_ACTIVITY', sourceType: 'PRODUCTION_CONFIRMATION', sourceId, amountCents: totalCost, summary: `生产报工 ${order.order_no} / ${route.operation_name}`, date: input.confirmationDate ?? utcDate(), journalLines });
    await tx.query('INSERT INTO production_confirmations (production_order_id, routing_id, confirmation_no, confirmed_quantity, labor_minutes, labor_cost_cents, overhead_cost_cents, voucher_id, confirmation_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [orderId, route.id, confirmationNo, input.quantity, input.laborMinutes, laborCost, overheadCost, voucher.id, input.confirmationDate ?? utcDate(), now]);
    await tx.query('UPDATE production_order_costs SET actual_labor_cents=actual_labor_cents+?, actual_overhead_cents=actual_overhead_cents+?, updated_at=? WHERE production_order_id=?', [laborCost, overheadCost, now, orderId]);
    return { confirmationNo, voucherNo: voucher.voucher_no, laborCostCents: laborCost, overheadCostCents: overheadCost };
  });
}

export async function completeProductionOrder(orderId, options = {}) {
  return db.transaction(async (tx) => {
    const orders = await rows(tx, 'SELECT * FROM production_orders WHERE id=?', [orderId]);
    if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '生产订单不存在');
    const order = orders[0];
    if (order.approval_status === 'PENDING') fail(409, 'ORDER_APPROVAL_PENDING', '生产订单尚未完成审批，不能完工入库');
    if (order.approval_status === 'REJECTED') fail(409, 'ORDER_APPROVAL_REJECTED', '生产订单审批被驳回，不能完工入库');
    if (order.status !== 'IN_PROGRESS') fail(409, 'ORDER_NOT_EXECUTABLE', '生产订单必须先完成领料');
    const completionDate = options.date ?? utcDate();
    assertIsoDate(completionDate, 'INVALID_COMPLETION_DATE', '完工日期');
    const operations = await rows(tx, 'SELECT * FROM production_operations WHERE production_order_id=?', [orderId]);
    if (operations.some((operation) => operation.status === 'INSPECTION_PENDING')) {
      fail(409, 'OPERATION_INSPECTION_PENDING', '存在待检验工序，工序检验完成前不能完工入库');
    }
    if (operations.some((operation) => operation.status !== 'COMPLETED' && (Number(operation.confirmed_quantity) > 0 || ['IN_PROGRESS', 'REWORK'].includes(operation.status)))) {
      fail(409, 'OPERATIONS_INCOMPLETE', '已开始报工的工序尚未全部完成，不能完工入库');
    }
    const costRows = await rows(tx, 'SELECT * FROM production_order_costs WHERE production_order_id=?', [orderId]);
    const costs = costRows[0];
    const outputItem = await rows(tx, 'SELECT standard_cost_cents, inspection_required FROM items WHERE id=?', [order.output_item_id]);
    const plannedUnitCost = Number(outputItem[0]?.standard_cost_cents ?? 0);
    const requiresInspection = Number(outputItem[0]?.inspection_required ?? 0) === 1;
    const actualCost = Number(costs.actual_material_cents) + Number(costs.actual_labor_cents) + Number(costs.actual_overhead_cents);
    const receiptValue = plannedUnitCost > 0 ? Math.round(plannedUnitCost * Number(order.planned_quantity)) : actualCost;
    const outputUnitCost = order.planned_quantity > 0 ? Math.round(receiptValue / Number(order.planned_quantity)) : 0;
    const prodDimension = [{ type: 'PRODUCTION_ORDER', id: orderId, code: order.order_no, name: `生产订单 ${order.order_no}` }];
    await applyInventory(tx, { eventType: 'PRODUCTION_RECEIPT', itemId: order.output_item_id, warehouseId: order.warehouse_id, quantityDelta: Number(order.planned_quantity), unitCostCents: outputUnitCost, stockStatus: requiresInspection ? 'QUALITY' : 'UNRESTRICTED', sourceType: 'PRODUCTION_ORDER', sourceId: orderId, journalEventType: 'PRODUCTION_RECEIPT', journalAmountCents: receiptValue, summary: `生产完工入库 ${order.order_no}`, dimensions: prodDimension });
    let inspectionLot = null;
    if (requiresInspection) {
      const lot = await createInspectionLot(tx, { itemId: order.output_item_id, warehouseId: order.warehouse_id, quantity: Number(order.planned_quantity), sourceType: 'PRODUCTION_ORDER', sourceId: orderId, date: completionDate });
      inspectionLot = { lotId: lot.id, lotNo: lot.lotNo, itemId: Number(order.output_item_id) };
    }
    await tx.query('UPDATE production_orders SET completed_quantity=planned_quantity, status=?, updated_at=? WHERE id=?', ['COMPLETED', utcNow(), orderId]);
    await tx.query('UPDATE production_order_costs SET receipt_value_cents=?, updated_at=? WHERE production_order_id=?', [receiptValue, utcNow(), orderId]);
    return { orderNo: order.order_no, producedQuantity: Number(order.planned_quantity), completedCostCents: actualCost, standardReceiptValueCents: receiptValue, varianceCents: actualCost - receiptValue, completionDate, inspectionLot };
  });
}

export async function adjustInventory(input) {
  return db.transaction(async (tx) => {
    await assertRefs(tx, 'warehouses', input.warehouseId, 'warehouse');
    const item = await rows(tx, 'SELECT id FROM items WHERE id=? AND active_flag=1', [input.itemId]);
    if (!item.length) fail(400, 'ITEM_NOT_FOUND', '物料不存在或已停用');
    const eventType = input.direction === 'IN' ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT';
    const sourceId = numericSourceId();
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
