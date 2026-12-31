import { db } from './db.js';
import { fail } from './errors.js';
import { documentNo, utcDate, utcNow } from './accounting.js';
import { deliverSalesOrder } from './operations.js';

const rows = async (tx, sql, parameters = []) => (await tx.query(sql, parameters)).rows;
const roundQuantity = (value) => Math.round(Number(value) * 1000) / 1000;
const EPSILON = 0.0001;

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

export async function shipPackage(packageId, input = {}) {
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
  // Transport document: every shipped package gets a shipment record that can carry carrier/tracking data.
  const shipmentNo = documentNo('SHP');
  const shipment = await db.query(
    'INSERT INTO shipments (shipment_no, package_id, carrier, tracking_no, status, shipped_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [shipmentNo, packageId, input.carrier ?? null, input.trackingNo ?? null, 'SHIPPED', now, now, now],
  );
  return { packageId: Number(packageId), packageNo: record.package_no, status: 'SHIPPED', deliveryNo: delivery.deliveryNo, orderNo: delivery.orderNo, deliveredQuantity: delivery.deliveredQuantity, orderStatus: delivery.status, shipmentId: Number(shipment.insertId), shipmentNo, carrier: input.carrier ?? null, trackingNo: input.trackingNo ?? null, shipmentStatus: 'SHIPPED' };
}

export async function markShipmentDelivered(shipmentId) {
  return db.transaction(async (tx) => {
    const records = await rows(tx, 'SELECT * FROM shipments WHERE id=?', [shipmentId]);
    if (!records.length) fail(404, 'SHIPMENT_NOT_FOUND', '运输单不存在');
    if (records[0].status !== 'SHIPPED') fail(409, 'SHIPMENT_NOT_IN_TRANSIT', '运输单已签收或已取消');
    const now = utcNow();
    await tx.query("UPDATE shipments SET status='DELIVERED', delivered_at=?, updated_at=? WHERE id=?", [now, now, shipmentId]);
    return { id: Number(shipmentId), shipmentNo: records[0].shipment_no, status: 'DELIVERED', deliveredAt: now };
  });
}

export async function listShipments({ packageId, status } = {}) {
  const conditions = [];
  const parameters = [];
  if (packageId) { conditions.push('s.package_id=?'); parameters.push(packageId); }
  if (status) { conditions.push('s.status=?'); parameters.push(status); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return (await db.query(`SELECT s.*, p.package_no, p.delivery_no, p.sales_order_id, o.order_no
    FROM shipments s JOIN packages p ON p.id=s.package_id JOIN sales_orders o ON o.id=p.sales_order_id
    ${where} ORDER BY s.id DESC LIMIT 200`, parameters)).rows;
}

export async function listPackages({ salesOrderId } = {}) {
  const where = salesOrderId ? 'WHERE p.sales_order_id=?' : '';
  const packages = (await db.query(`SELECT p.*, o.order_no, w.code AS warehouse_code FROM packages p JOIN sales_orders o ON o.id=p.sales_order_id
    JOIN warehouses w ON w.id=p.warehouse_id ${where} ORDER BY p.id DESC LIMIT 200`, salesOrderId ? [salesOrderId] : [])).rows;
  const lines = (await db.query(`SELECT pl.*, i.code AS item_code, i.name AS item_name FROM package_lines pl JOIN items i ON i.id=pl.item_id ORDER BY pl.id`)).rows;
  return packages.map((record) => ({ ...record, lines: lines.filter((line) => Number(line.package_id) === Number(record.id)) }));
}
