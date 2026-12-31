import { db } from './db.js';
import { fail } from './errors.js';
import { documentNo, moneyCents, utcDate, utcNow } from './accounting.js';

const rows = async (tx, sql, parameters = []) => (await tx.query(sql, parameters)).rows;
const roundQuantity = (value) => Math.round(Number(value) * 1000) / 1000;
const EPSILON = 0.0001;

export async function createRequisitionInTx(tx, { itemId, warehouseId, quantity, requiredDate, estimatedPriceCents = 0, sourceType = 'MANUAL', sourceRunId = null, sourceProposalId = null }) {
  const now = utcNow();
  const prNo = documentNo('PR');
  const result = await tx.query(
    `INSERT INTO purchase_requisitions
      (pr_no, item_id, warehouse_id, quantity, converted_quantity, estimated_price_cents, required_date, status, approval_status, source_type, source_run_id, source_proposal_id, converted_po_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'PENDING', ?, ?, ?, NULL, ?, ?)`,
    [prNo, itemId, warehouseId, quantity, estimatedPriceCents, requiredDate, 'OPEN', sourceType, sourceRunId, sourceProposalId, now, now],
  );
  return { id: result.insertId, prNo, approvalStatus: 'PENDING' };
}

export async function createPurchaseRequisition(input) {
  return db.transaction(async (tx) => {
    const item = await rows(tx, 'SELECT id, standard_cost_cents FROM items WHERE id=? AND active_flag=1', [input.itemId]);
    if (!item.length) fail(400, 'ITEM_NOT_FOUND', '物料不存在或已停用');
    const warehouse = await rows(tx, 'SELECT id FROM warehouses WHERE id=? AND active_flag=1', [input.warehouseId]);
    if (!warehouse.length) fail(400, 'WAREHOUSE_NOT_FOUND', '仓库不存在或已停用');
    return createRequisitionInTx(tx, {
      itemId: input.itemId,
      warehouseId: input.warehouseId,
      quantity: input.quantity,
      requiredDate: input.requiredDate ?? utcDate(),
      estimatedPriceCents: input.estimatedPrice !== undefined ? moneyCents(input.estimatedPrice) : Number(item[0].standard_cost_cents),
      sourceType: 'MANUAL',
    });
  });
}

export async function listRequisitions({ status, approvalStatus } = {}) {
  const conditions = [];
  const parameters = [];
  if (status) { conditions.push('r.status=?'); parameters.push(status); }
  if (approvalStatus) { conditions.push('r.approval_status=?'); parameters.push(approvalStatus); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return (await db.query(`SELECT r.*, i.code AS item_code, i.name AS item_name, i.unit, w.code AS warehouse_code, w.name AS warehouse_name,
    po.order_no AS converted_po_no, mr.run_no AS source_run_no,
    ROUND(r.quantity - r.converted_quantity, 3) AS remaining_quantity,
    (SELECT COUNT(*) FROM purchase_requisition_conversions c WHERE c.requisition_id=r.id) AS conversion_count
    FROM purchase_requisitions r JOIN items i ON i.id=r.item_id JOIN warehouses w ON w.id=r.warehouse_id
    LEFT JOIN purchase_orders po ON po.id=r.converted_po_id
    LEFT JOIN mrp_runs mr ON mr.id=r.source_run_id
    ${where} ORDER BY r.id DESC LIMIT 200`, parameters)).rows;
}

export async function approveRequisition(prId, input = {}) {
  return db.transaction(async (tx) => {
    const prs = await rows(tx, 'SELECT * FROM purchase_requisitions WHERE id=?', [prId]);
    if (!prs.length) fail(404, 'REQUISITION_NOT_FOUND', '采购申请不存在');
    const pr = prs[0];
    if (pr.status === 'CANCELLED') fail(409, 'REQUISITION_CANCELLED', '采购申请已取消');
    if (pr.approval_status === 'APPROVED') return { id: Number(pr.id), prNo: pr.pr_no, approvalStatus: 'APPROVED', existing: true };
    if (pr.approval_status === 'REJECTED') fail(409, 'REQUISITION_REJECTED', '采购申请已被驳回，不能重新审批');
    const now = utcNow();
    const approvedBy = input.approvedBy?.trim() || '质量/采购主管';
    await tx.query('UPDATE purchase_requisitions SET approval_status=?, approved_by=?, approved_at=?, updated_at=? WHERE id=?', ['APPROVED', approvedBy, now, now, pr.id]);
    return { id: Number(pr.id), prNo: pr.pr_no, approvalStatus: 'APPROVED', approvedBy, approvedAt: now, existing: false };
  });
}

export async function rejectRequisition(prId, input = {}) {
  return db.transaction(async (tx) => {
    const prs = await rows(tx, 'SELECT * FROM purchase_requisitions WHERE id=?', [prId]);
    if (!prs.length) fail(404, 'REQUISITION_NOT_FOUND', '采购申请不存在');
    const pr = prs[0];
    if (pr.status === 'CONVERTED' || Number(pr.converted_quantity) > 0) fail(409, 'REQUISITION_ALREADY_CONVERTED', '采购申请已转采购订单，不能驳回');
    if (pr.approval_status !== 'PENDING') fail(409, 'REQUISITION_NOT_PENDING', '只有待审批的采购申请可以驳回');
    const reason = input.reason?.trim() || '审批驳回';
    const now = utcNow();
    await tx.query('UPDATE purchase_requisitions SET approval_status=?, status=?, reject_reason=?, updated_at=? WHERE id=?', ['REJECTED', 'CANCELLED', reason, now, pr.id]);
    return { id: Number(pr.id), prNo: pr.pr_no, approvalStatus: 'REJECTED', status: 'CANCELLED', reason };
  });
}

export async function convertRequisitionToPurchaseOrder(prId, input) {
  return db.transaction(async (tx) => {
    const prs = await rows(tx, 'SELECT * FROM purchase_requisitions WHERE id=?', [prId]);
    if (!prs.length) fail(404, 'REQUISITION_NOT_FOUND', '采购申请不存在');
    const pr = prs[0];
    if (pr.status === 'CANCELLED') fail(409, 'REQUISITION_CANCELLED', '采购申请已取消');
    if (pr.status === 'CONVERTED') fail(409, 'REQUISITION_ALREADY_CONVERTED', '采购申请已转换为采购订单', { orderId: Number(pr.converted_po_id) });
    if (pr.approval_status !== 'APPROVED') fail(409, 'REQUISITION_NOT_APPROVED', '采购申请尚未审批通过，不能转采购订单');
    const totalQuantity = roundQuantity(pr.quantity);
    const convertedQuantity = roundQuantity(pr.converted_quantity ?? 0);
    const remaining = roundQuantity(totalQuantity - convertedQuantity);
    if (!(remaining > EPSILON)) fail(409, 'REQUISITION_ALREADY_CONVERTED', '采购申请已全部转换', { orderId: Number(pr.converted_po_id) });
    const requested = input.quantity === undefined || input.quantity === null ? remaining : roundQuantity(input.quantity);
    if (!(requested > 0)) fail(400, 'INVALID_CONVERSION_QUANTITY', '转单数量必须大于零');
    if (requested > remaining + EPSILON) fail(409, 'REQUISITION_OVER_CONVERSION', `转单数量不能超过未转数量 ${remaining}`, { remainingQuantity: remaining });
    const supplier = await rows(tx, 'SELECT id FROM suppliers WHERE id=? AND active_flag=1', [input.supplierId]);
    if (!supplier.length) fail(400, 'SUPPLIER_NOT_FOUND', '供应商不存在或已停用');
    const item = await rows(tx, 'SELECT id, active_flag FROM items WHERE id=?', [pr.item_id]);
    if (!item.length || !item[0].active_flag) fail(409, 'ITEM_INACTIVE', '物料不存在或已停用');
    const warehouse = await rows(tx, 'SELECT id FROM warehouses WHERE id=? AND active_flag=1', [pr.warehouse_id]);
    if (!warehouse.length) fail(400, 'WAREHOUSE_NOT_FOUND', '仓库不存在或已停用');
    const now = utcNow();
    const orderNo = documentNo('PO');
    const unitPriceCents = input.unitPrice !== undefined ? moneyCents(input.unitPrice) : Number(pr.estimated_price_cents);
    const order = await tx.query(
      'INSERT INTO purchase_orders (order_no, supplier_id, warehouse_id, status, order_date, expected_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [orderNo, input.supplierId, pr.warehouse_id, 'OPEN', utcDate(), pr.required_date, now, now],
    );
    await tx.query(
      'INSERT INTO purchase_order_lines (order_id, item_id, ordered_quantity, received_quantity, unit_price_cents, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?)',
      [order.insertId, pr.item_id, requested, unitPriceCents, now, now],
    );
    await tx.query(
      'INSERT INTO purchase_requisition_conversions (requisition_id, purchase_order_id, quantity, created_at) VALUES (?, ?, ?, ?)',
      [pr.id, order.insertId, requested, now],
    );
    const nextConverted = roundQuantity(convertedQuantity + requested);
    const fullyConverted = nextConverted >= totalQuantity - EPSILON;
    const nextStatus = fullyConverted ? 'CONVERTED' : 'PARTIAL';
    await tx.query('UPDATE purchase_requisitions SET status=?, converted_quantity=?, converted_po_id=?, updated_at=? WHERE id=?', [nextStatus, nextConverted, order.insertId, now, pr.id]);
    return {
      prId: Number(pr.id),
      prNo: pr.pr_no,
      orderId: order.insertId,
      orderNo,
      quantity: requested,
      remainingQuantity: roundQuantity(totalQuantity - nextConverted),
      status: nextStatus,
      amountCents: Math.round(requested * unitPriceCents),
    };
  });
}
