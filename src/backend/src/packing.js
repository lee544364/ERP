import { db, lockClause } from './db.js';
import { fail } from './errors.js';
import { documentNo, postJournal, utcDate, utcNow } from './accounting.js';
import { deliverSalesOrder } from './operations.js';

const rows = async (tx, sql, parameters = []) => (await tx.query(sql, parameters)).rows;
const roundQuantity = (value) => Math.round(Number(value) * 1000) / 1000;
const EPSILON = 0.0001;
const TRACKING_STATUSES = ['PICKED_UP', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'EXCEPTION'];

/**
 * Packing workbench: pack unshipped sales order quantities into a package (box). Packed packages can then be
 * shipped as a unit, which posts the normal delivery (inventory issue, COGS voucher, ATP reservation consumption).
 */
export async function packSalesOrder(orderId, lines = null) {
  return db.transaction(async (tx) => {
    const orders = await rows(tx, 'SELECT * FROM sales_orders WHERE id=?', [orderId]);
    if (!orders.length) fail(404, 'ORDER_NOT_FOUND', '销售订单不存在');
    const order = orders[0];
    if (!['OPEN', 'PARTIAL'].includes(order.status)) fail(409, 'ORDER_NOT_EXECUTABLE', '销售订单已完成或取消，不能包装');
    const orderLines = await rows(tx, `SELECT l.*, COALESCE((SELECT SUM(pl.quantity) FROM package_lines pl JOIN packages p ON p.id=pl.package_id
      WHERE pl.sales_order_line_id=l.id AND p.status IN ('PACKED','SHIPPING')), 0) AS packed_quantity
      FROM sales_order_lines l WHERE l.order_id=? ORDER BY l.id`, [orderId]);
    const byId = new Map(orderLines.map((line) => [Number(line.id), line]));
    const requested = lines?.length
      ? lines
      : orderLines.map((line) => ({ lineId: Number(line.id), quantity: Number(line.ordered_quantity) - Number(line.shipped_quantity) - Number(line.packed_quantity) }))
        .filter((line) => line.quantity > 0.0001);
    if (!requested.length) fail(409, 'NOTHING_TO_PACK', '没有可包装的数量（已发货或已包装）');
    if (new Set(requested.map((line) => Number(line.lineId))).size !== requested.length) fail(400, 'DUPLICATE_ORDER_LINE', '同一订单行不能在一张包装单中重复填写');
    const packageNo = documentNo('PKG');
    const now = utcNow();
    const inserted = await tx.query('INSERT INTO packages (package_no, sales_order_id, warehouse_id, package_date, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [packageNo, orderId, order.warehouse_id, utcDate(), 'PACKED', now, now]);
    const packedLines = [];
    for (const requestedLine of requested) {
      const orderLine = byId.get(Number(requestedLine.lineId));
      if (!orderLine) fail(400, 'SALES_LINE_NOT_FOUND', `销售订单 ${order.order_no} 不包含行 ${requestedLine.lineId}`);
      const quantity = roundQuantity(requestedLine.quantity);
      if (!(quantity > 0)) fail(400, 'INVALID_QUANTITY', '包装数量必须大于零');
      const available = Number(orderLine.ordered_quantity) - Number(orderLine.shipped_quantity) - Number(orderLine.packed_quantity);
      if (quantity > available + EPSILON) fail(409, 'PACK_OVER_ORDER', `包装数量超过可包装数量（可包 ${roundQuantity(Math.max(0, available))}）`);
      await tx.query('INSERT INTO package_lines (package_id, sales_order_line_id, item_id, quantity, created_at) VALUES (?, ?, ?, ?, ?)',
        [inserted.insertId, orderLine.id, orderLine.item_id, quantity, now]);
      packedLines.push({ salesOrderLineId: Number(orderLine.id), itemId: Number(orderLine.item_id), quantity });
    }
    return { packageId: Number(inserted.insertId), packageNo, salesOrderId: Number(orderId), status: 'PACKED', lines: packedLines };
  });
}

/**
 * Ship one PACKED package: claim it, post the sales delivery and mark the package SHIPPED. Returns the delivery
 * result. Shared by shipPackage (one shipment per package) and consolidatePackages (one shipment for many packages).
 */
async function shipPackageCore(packageId, input = {}) {
  const packages = await rows(db, 'SELECT * FROM packages WHERE id=?', [packageId]);
  if (!packages.length) fail(404, 'PACKAGE_NOT_FOUND', '包装单不存在');
  const record = packages[0];
  if (record.status !== 'PACKED') fail(409, 'PACKAGE_NOT_PACKED', '包装单已发运或已取消');
  const lines = await rows(db, 'SELECT * FROM package_lines WHERE package_id=? ORDER BY id', [packageId]);
  if (!lines.length) fail(409, 'PACKAGE_EMPTY', '包装单没有明细');
  // Claim the package atomically so concurrent ship attempts cannot double-deliver.
  const claimed = await db.query("UPDATE packages SET status='SHIPPING', updated_at=? WHERE id=? AND status='PACKED'", [utcNow(), packageId]);
  if (claimed.affectedRows !== 1) fail(409, 'PACKAGE_NOT_PACKED', '包装单状态已变化，不能重复发运');
  let delivery;
  try {
    delivery = await deliverSalesOrder(Number(record.sales_order_id), lines.map((line) => ({ lineId: Number(line.sales_order_line_id), quantity: Number(line.quantity) })));
  } catch (error) {
    await db.query("UPDATE packages SET status='PACKED', updated_at=? WHERE id=? AND status='SHIPPING'", [utcNow(), packageId]);
    throw error;
  }
  const now = utcNow();
  await db.query("UPDATE packages SET status='SHIPPED', delivery_no=?, shipped_at=?, updated_at=? WHERE id=?", [delivery.deliveryNo, now, now, packageId]);
  return { record, delivery };
}

export async function shipPackage(packageId, input = {}) {
  const { record, delivery } = await shipPackageCore(packageId, input);
  const now = utcNow();
  // Transport document: every shipped package gets a shipment record that can carry carrier/tracking data.
  const shipmentNo = documentNo('SHP');
  const shipment = await db.query(
    'INSERT INTO shipments (shipment_no, package_id, carrier, tracking_no, status, shipped_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [shipmentNo, packageId, input.carrier ?? null, input.trackingNo ?? null, 'SHIPPED', now, now, now],
  );
  await db.query('INSERT INTO shipment_packages (shipment_id, package_id, created_at) VALUES (?, ?, ?)', [shipment.insertId, packageId, now]);
  await db.query('INSERT INTO shipment_tracking_events (shipment_id, event_time, status, location, description, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [shipment.insertId, now, 'PICKED_UP', input.location ?? null, '包裹发运', 'system', now]);
  return { packageId: Number(packageId), packageNo: record.package_no, status: 'SHIPPED', deliveryNo: delivery.deliveryNo, orderNo: delivery.orderNo, deliveredQuantity: delivery.deliveredQuantity, orderStatus: delivery.status, shipmentId: Number(shipment.insertId), shipmentNo, carrier: input.carrier ?? null, trackingNo: input.trackingNo ?? null, shipmentStatus: 'SHIPPED' };
}

/**
 * Multi-package consolidation (V010): ship several PACKED packages of the same sales order under one shipment
 * document (one carrier / tracking number, package list in shipment_packages).
 */
export async function consolidatePackages(input) {
  const packageIds = [...new Set((input.packageIds ?? []).map(Number))];
  if (packageIds.length < 2) fail(400, 'CONSOLIDATION_REQUIRES_MULTIPLE_PACKAGES', '合单至少需要两个包装单');
  const packages = await rows(db, `SELECT * FROM packages WHERE id IN (${packageIds.map(() => '?').join(',')})`, packageIds);
  if (packages.length !== packageIds.length) fail(404, 'PACKAGE_NOT_FOUND', '部分包装单不存在');
  const orderIds = new Set(packages.map((entry) => Number(entry.sales_order_id)));
  if (orderIds.size !== 1) fail(400, 'CONSOLIDATION_ORDER_MISMATCH', '合单的包装单必须属于同一销售订单');
  for (const entry of packages) {
    if (entry.status !== 'PACKED') fail(409, 'PACKAGE_NOT_PACKED', `包装单 ${entry.package_no} 已发运或已取消`);
  }
  const deliveries = [];
  const shipped = [];
  try {
    for (const packageId of packageIds) {
      const result = await shipPackageCore(packageId);
      deliveries.push(result.delivery);
      shipped.push(Number(packageId));
    }
  } catch (error) {
    // Roll back packages that were shipped before the failure so the consolidation can be retried.
    for (const packageId of shipped) {
      await db.query("UPDATE packages SET status='PACKED', delivery_no=NULL, shipped_at=NULL, updated_at=? WHERE id=? AND status='SHIPPED'", [utcNow(), packageId]);
    }
    throw error;
  }
  const now = utcNow();
  const shipmentNo = documentNo('SHP');
  const primaryPackageId = packageIds[0];
  const shipment = await db.query(
    'INSERT INTO shipments (shipment_no, package_id, carrier, tracking_no, status, shipped_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [shipmentNo, primaryPackageId, input.carrier ?? null, input.trackingNo ?? null, 'SHIPPED', now, now, now],
  );
  for (const packageId of packageIds) {
    await db.query('INSERT INTO shipment_packages (shipment_id, package_id, created_at) VALUES (?, ?, ?)', [shipment.insertId, packageId, now]);
  }
  await db.query('INSERT INTO shipment_tracking_events (shipment_id, event_time, status, location, description, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [shipment.insertId, now, 'PICKED_UP', input.location ?? null, `合并包裹发运（${packageIds.length} 件）`, 'system', now]);
  const lastDelivery = deliveries[deliveries.length - 1];
  return {
    shipmentId: Number(shipment.insertId), shipmentNo, packageIds, packageCount: packageIds.length,
    carrier: input.carrier ?? null, trackingNo: input.trackingNo ?? null, status: 'SHIPPED',
    deliveryNos: deliveries.map((delivery) => delivery.deliveryNo), orderNo: lastDelivery.orderNo, orderStatus: lastDelivery.status,
  };
}

export async function markShipmentDelivered(shipmentId) {
  return db.transaction(async (tx) => {
    const records = await rows(tx, 'SELECT * FROM shipments WHERE id=?', [shipmentId]);
    if (!records.length) fail(404, 'SHIPMENT_NOT_FOUND', '运输单不存在');
    if (records[0].status !== 'SHIPPED') fail(409, 'SHIPMENT_NOT_IN_TRANSIT', '运输单已签收或已取消');
    const now = utcNow();
    await tx.query("UPDATE shipments SET status='DELIVERED', delivered_at=?, updated_at=? WHERE id=?", [now, now, shipmentId]);
    await tx.query('INSERT INTO shipment_tracking_events (shipment_id, event_time, status, location, description, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [shipmentId, now, 'DELIVERED', null, '运输单签收', 'system', now]);
    return { id: Number(shipmentId), shipmentNo: records[0].shipment_no, status: 'DELIVERED', deliveredAt: now };
  });
}

/** Logistics tracking event (V010): appends a tracking event; a DELIVERED event also closes the shipment. */
export async function addShipmentTrackingEvent(shipmentId, input, actor = null) {
  return db.transaction(async (tx) => {
    const records = await rows(tx, `SELECT * FROM shipments WHERE id=?${lockClause()}`, [shipmentId]);
    if (!records.length) fail(404, 'SHIPMENT_NOT_FOUND', '运输单不存在');
    const status = String(input.status ?? 'IN_TRANSIT').trim().toUpperCase();
    if (!TRACKING_STATUSES.includes(status)) fail(400, 'INVALID_TRACKING_STATUS', '物流轨迹状态无效');
    const now = utcNow();
    const eventTime = input.eventTime ?? now;
    const inserted = await tx.query(
      'INSERT INTO shipment_tracking_events (shipment_id, event_time, status, location, description, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [shipmentId, eventTime, status, input.location ?? null, input.description ?? null, actor?.username ?? input.createdBy ?? 'system', now],
    );
    if (status === 'DELIVERED' && ['SHIPPED', 'EXCEPTION'].includes(records[0].status)) {
      await tx.query("UPDATE shipments SET status='DELIVERED', delivered_at=?, updated_at=? WHERE id=?", [now, now, shipmentId]);
    } else if (status === 'EXCEPTION' && records[0].status === 'SHIPPED') {
      await tx.query("UPDATE shipments SET status='EXCEPTION', updated_at=? WHERE id=?", [now, shipmentId]);
    }
    const shipment = (await rows(tx, 'SELECT status FROM shipments WHERE id=?', [shipmentId]))[0];
    return { eventId: Number(inserted.insertId), shipmentId: Number(shipmentId), shipmentNo: records[0].shipment_no, eventTime, status, location: input.location ?? null, description: input.description ?? null, shipmentStatus: shipment?.status ?? records[0].status };
  });
}

export async function listShipmentTracking(shipmentId) {
  const records = await rows(db, 'SELECT * FROM shipments WHERE id=?', [shipmentId]);
  if (!records.length) fail(404, 'SHIPMENT_NOT_FOUND', '运输单不存在');
  const events = await rows(db, 'SELECT * FROM shipment_tracking_events WHERE shipment_id=? ORDER BY event_time, id', [shipmentId]);
  return { shipment: records[0], events };
}

export async function listShipments({ packageId, status } = {}) {
  const conditions = [];
  const parameters = [];
  if (packageId) { conditions.push('(s.package_id=? OR EXISTS (SELECT 1 FROM shipment_packages sp WHERE sp.shipment_id=s.id AND sp.package_id=?))'); parameters.push(packageId, packageId); }
  if (status) { conditions.push('s.status=?'); parameters.push(status); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const shipments = (await db.query(`SELECT s.*, p.package_no, p.delivery_no, p.sales_order_id, o.order_no
    FROM shipments s JOIN packages p ON p.id=s.package_id JOIN sales_orders o ON o.id=p.sales_order_id
    ${where} ORDER BY s.id DESC LIMIT 200`, parameters)).rows;
  const packages = (await db.query(`SELECT sp.shipment_id, p.id AS package_id, p.package_no, p.delivery_no, p.sales_order_id, o.order_no
    FROM shipment_packages sp JOIN packages p ON p.id=sp.package_id JOIN sales_orders o ON o.id=p.sales_order_id ORDER BY sp.id`)).rows;
  return shipments.map((shipment) => {
    const own = packages.filter((entry) => Number(entry.shipment_id) === Number(shipment.id));
    return {
      ...shipment,
      packageCount: own.length || 1,
      packages: own.length ? own.map((entry) => ({ packageId: Number(entry.package_id), packageNo: entry.package_no, deliveryNo: entry.delivery_no, salesOrderId: Number(entry.sales_order_id), orderNo: entry.order_no })) : [{ packageId: Number(shipment.package_id), packageNo: shipment.package_no, deliveryNo: shipment.delivery_no, salesOrderId: Number(shipment.sales_order_id), orderNo: shipment.order_no }],
    };
  });
}

// ---- Load plans and freight settlement (V010) -----------------------------------------------------------------

export async function createLoadPlan(input) {
  return db.transaction(async (tx) => {
    const departureDate = input.departureDate ?? utcDate();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(departureDate))) fail(400, 'INVALID_DEPARTURE_DATE', '发车日期格式无效');
    const planNo = documentNo('LP');
    const now = utcNow();
    const inserted = await tx.query(
      "INSERT INTO load_plans (plan_no, carrier, vehicle_no, departure_date, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'OPEN', ?, ?)",
      [planNo, input.carrier ?? null, input.vehicleNo ?? null, departureDate, now, now],
    );
    let assigned = [];
    if (Array.isArray(input.shipmentIds) && input.shipmentIds.length) {
      const plan = await assignShipmentsToPlan(tx, inserted.insertId, input.shipmentIds);
      assigned = plan.shipments;
    }
    return { id: Number(inserted.insertId), planNo, carrier: input.carrier ?? null, vehicleNo: input.vehicleNo ?? null, departureDate, status: 'OPEN', shipments: assigned };
  });
}

async function assignShipmentsToPlan(tx, planId, shipmentIds) {
  const plans = await rows(tx, `SELECT * FROM load_plans WHERE id=?${lockClause()}`, [planId]);
  if (!plans.length) fail(404, 'LOAD_PLAN_NOT_FOUND', '装车计划不存在');
  if (plans[0].status !== 'OPEN') fail(409, 'LOAD_PLAN_NOT_OPEN', '只有待发车的装车计划可以调整运输单');
  const ids = [...new Set(shipmentIds.map(Number))];
  if (!ids.length) fail(400, 'SHIPMENT_IDS_REQUIRED', '至少需要指定一个运输单');
  const shipments = await rows(tx, `SELECT * FROM shipments WHERE id IN (${ids.map(() => '?').join(',')})${lockClause()}`, ids);
  if (shipments.length !== ids.length) fail(404, 'SHIPMENT_NOT_FOUND', '部分运输单不存在');
  for (const shipment of shipments) {
    if (shipment.status !== 'SHIPPED') fail(409, 'SHIPMENT_NOT_IN_TRANSIT', `运输单 ${shipment.shipment_no} 不是在途状态，不能加入装车计划`);
    if (shipment.load_plan_id && Number(shipment.load_plan_id) !== Number(planId)) fail(409, 'SHIPMENT_ALREADY_PLANNED', `运输单 ${shipment.shipment_no} 已加入其他装车计划`);
  }
  const now = utcNow();
  await tx.query(`UPDATE shipments SET load_plan_id=?, updated_at=? WHERE id IN (${ids.map(() => '?').join(',')})`, [planId, now, ...ids]);
  return { id: Number(planId), planNo: plans[0].plan_no, shipments: shipments.map((shipment) => ({ shipmentId: Number(shipment.id), shipmentNo: shipment.shipment_no, carrier: shipment.carrier })) };
}

export async function addShipmentsToLoadPlan(planId, shipmentIds) {
  return db.transaction((tx) => assignShipmentsToPlan(tx, planId, shipmentIds ?? []));
}

export async function dispatchLoadPlan(planId) {
  return db.transaction(async (tx) => {
    const plans = await rows(tx, `SELECT * FROM load_plans WHERE id=?${lockClause()}`, [planId]);
    if (!plans.length) fail(404, 'LOAD_PLAN_NOT_FOUND', '装车计划不存在');
    if (plans[0].status !== 'OPEN') fail(409, 'LOAD_PLAN_NOT_OPEN', '装车计划已发车或已取消');
    const shipments = await rows(tx, 'SELECT id, shipment_no FROM shipments WHERE load_plan_id=?', [planId]);
    if (!shipments.length) fail(409, 'LOAD_PLAN_EMPTY', '装车计划没有运输单，不能发车');
    const now = utcNow();
    const departureDate = String(plans[0].departure_date ?? utcDate()).slice(0, 10);
    await tx.query("UPDATE load_plans SET status='DISPATCHED', updated_at=? WHERE id=? AND status='OPEN'", [now, planId]);
    for (const shipment of shipments) {
      await tx.query('INSERT INTO shipment_tracking_events (shipment_id, event_time, status, location, description, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [shipment.id, now, 'IN_TRANSIT', null, `装车计划 ${plans[0].plan_no} 发车`, 'system', now]);
    }
    return { id: Number(planId), planNo: plans[0].plan_no, status: 'DISPATCHED', departureDate, shipmentCount: shipments.length, shipmentIds: shipments.map((shipment) => Number(shipment.id)) };
  });
}

/** Freight settlement for a dispatched load plan: 借 6601 销售费用 / 贷 2202 应付暂估. */
export async function settleLoadPlanFreight(planId, input = {}) {
  return db.transaction(async (tx) => {
    const plans = await rows(tx, `SELECT * FROM load_plans WHERE id=?${lockClause()}`, [planId]);
    if (!plans.length) fail(404, 'LOAD_PLAN_NOT_FOUND', '装车计划不存在');
    const plan = plans[0];
    if (plan.status !== 'DISPATCHED') fail(409, 'LOAD_PLAN_NOT_DISPATCHED', '装车计划需先发车后才能结算运费');
    if (Number(plan.settled_flag) === 1) fail(409, 'LOAD_PLAN_FREIGHT_SETTLED', '装车计划运费已结算');
    const amount = Math.round(Number(input.freightCost ?? 0) * 100);
    if (!(amount >= 0) || !Number.isFinite(amount)) fail(400, 'INVALID_FREIGHT_COST', '运费金额无效');
    const settleDate = input.date ?? utcDate();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(settleDate))) fail(400, 'INVALID_SETTLE_DATE', '运费结算日期无效');
    let voucher = null;
    if (amount > 0) {
      voucher = await postJournal(tx, {
        eventType: 'FREIGHT_SETTLEMENT', sourceType: 'LOAD_PLAN', sourceId: plan.id, amountCents: amount,
        summary: `装车计划运费结算 ${plan.plan_no}${plan.carrier ? ` / ${plan.carrier}` : ''}`, date: settleDate,
        journalLines: [
          { line_no: 1, account_code: '6601', account_name: '销售费用', side: 'DEBIT', amountCents: amount },
          { line_no: 2, account_code: '2202', account_name: '应付暂估/收货发票差异', side: 'CREDIT', amountCents: amount },
        ],
      });
    }
    const now = utcNow();
    const updated = await tx.query('UPDATE load_plans SET freight_cost_cents=?, settled_flag=1, settled_at=?, voucher_id=?, updated_at=? WHERE id=? AND settled_flag=0',
      [amount, now, voucher?.id ?? null, now, planId]);
    if (updated.affectedRows !== 1) fail(409, 'LOAD_PLAN_FREIGHT_SETTLED', '装车计划运费已结算');
    await tx.query('UPDATE shipments SET freight_cost_cents=?, freight_settled_flag=1, updated_at=? WHERE load_plan_id=?', [amount, now, planId]);
    return { id: Number(planId), planNo: plan.plan_no, status: plan.status, freightCostCents: amount, settledFlag: 1, settledAt: now, voucherId: voucher?.id ?? null, voucherNo: voucher?.voucher_no ?? null, settleDate };
  });
}

export async function listLoadPlans({ status } = {}) {
  const where = status ? 'WHERE l.status=?' : '';
  const plans = (await db.query(`SELECT l.*, v.voucher_no FROM load_plans l LEFT JOIN vouchers v ON v.id=l.voucher_id ${where} ORDER BY l.id DESC LIMIT 200`, status ? [status] : [])).rows;
  const shipments = (await db.query(`SELECT s.id, s.shipment_no, s.package_id, s.carrier, s.tracking_no, s.status, s.load_plan_id, s.freight_cost_cents FROM shipments s WHERE s.load_plan_id IS NOT NULL ORDER BY s.id`)).rows;
  return plans.map((plan) => ({ ...plan, shipments: shipments.filter((shipment) => Number(shipment.load_plan_id) === Number(plan.id)) }));
}

export async function listPackages({ salesOrderId } = {}) {
  const where = salesOrderId ? 'WHERE p.sales_order_id=?' : '';
  const packages = (await db.query(`SELECT p.*, o.order_no, w.code AS warehouse_code FROM packages p JOIN sales_orders o ON o.id=p.sales_order_id
    JOIN warehouses w ON w.id=p.warehouse_id ${where} ORDER BY p.id DESC LIMIT 200`, salesOrderId ? [salesOrderId] : [])).rows;
  const lines = (await db.query(`SELECT pl.*, i.code AS item_code, i.name AS item_name FROM package_lines pl JOIN items i ON i.id=pl.item_id ORDER BY pl.id`)).rows;
  return packages.map((record) => ({ ...record, lines: lines.filter((line) => Number(line.package_id) === Number(record.id)) }));
}
