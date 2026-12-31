import { db } from './db.js';
import { fail } from './errors.js';
import { documentNo, utcNow } from './accounting.js';
import { applyInventory, getStockBalance, transferStockStatus } from './inventory.js';

const rows = async (tx, sql, parameters = []) => (await tx.query(sql, parameters)).rows;

export function evaluateMeasurement(value, lowerLimit, upperLimit) {
  if (!Number.isFinite(Number(value))) fail(400, 'INVALID_MEASUREMENT', '检验测量值必须是有效数字');
  if (lowerLimit !== null && lowerLimit !== undefined && Number(value) < Number(lowerLimit)) return 'FAIL';
  if (upperLimit !== null && upperLimit !== undefined && Number(value) > Number(upperLimit)) return 'FAIL';
  return 'PASS';
}

export async function createInspectionPlan(input) {
  return db.transaction(async (tx) => {
    const item = await rows(tx, 'SELECT id, code, name FROM items WHERE id=? AND active_flag=1', [input.itemId]);
    if (!item.length) fail(400, 'ITEM_NOT_FOUND', '物料不存在或已停用');
    const existing = await rows(tx, 'SELECT id FROM inspection_plans WHERE item_id=? AND active_flag=1', [input.itemId]);
    if (existing.length) fail(409, 'INSPECTION_PLAN_EXISTS', '该物料已存在有效检验计划');
    const now = utcNow();
    const plan = await tx.query(
      'INSERT INTO inspection_plans (plan_code, plan_name, item_id, active_flag, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)',
      [input.planCode, input.planName, input.itemId, now, now],
    );
    for (const [index, characteristic] of input.characteristics.entries()) {
      await tx.query(
        `INSERT INTO inspection_plan_characteristics
          (plan_id, characteristic_code, characteristic_name, lower_limit, upper_limit, unit, sample_size, sort_order, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [plan.insertId, characteristic.code, characteristic.name, characteristic.lowerLimit ?? null, characteristic.upperLimit ?? null, characteristic.unit ?? null, characteristic.sampleSize ?? 1, index + 1, now, now],
      );
    }
    // Configuring an active inspection plan enables goods-receipt inspection for the item.
    await tx.query('UPDATE items SET inspection_required=1, updated_at=? WHERE id=?', [now, input.itemId]);
    return { id: plan.insertId, planCode: input.planCode, itemId: input.itemId };
  });
}

export async function listInspectionPlans() {
  const plans = (await db.query(`SELECT p.*, i.code AS item_code, i.name AS item_name, i.unit
    FROM inspection_plans p JOIN items i ON i.id=p.item_id ORDER BY p.id DESC`)).rows;
  const characteristics = (await db.query('SELECT * FROM inspection_plan_characteristics ORDER BY plan_id, sort_order, id')).rows;
  return plans.map((plan) => ({
    ...plan,
    characteristics: characteristics.filter((characteristic) => Number(characteristic.plan_id) === Number(plan.id)),
  }));
}

export async function createInspectionLot(tx, { itemId, warehouseId, quantity, sourceType, sourceId }) {
  const planRows = await rows(tx, 'SELECT * FROM inspection_plans WHERE item_id=? AND active_flag=1 ORDER BY id DESC LIMIT 1', [itemId]);
  if (!planRows.length) fail(409, 'INSPECTION_PLAN_MISSING', '物料已启用检验，但未配置有效的检验计划');
  const lotNo = documentNo('IL');
  const now = utcNow();
  const lot = await tx.query(
    `INSERT INTO inspection_lots (lot_no, plan_id, item_id, warehouse_id, source_type, source_id, quantity, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [lotNo, planRows[0].id, itemId, warehouseId, sourceType, sourceId, quantity, 'RESULTS_PENDING', now, now],
  );
  return { id: lot.insertId, lotNo, planId: Number(planRows[0].id) };
}

export async function listInspectionLots({ status } = {}) {
  const parameters = [];
  const where = status ? 'WHERE l.status=?' : '';
  if (status) parameters.push(status);
  return (await db.query(`SELECT l.*, i.code AS item_code, i.name AS item_name, i.unit, w.code AS warehouse_code, w.name AS warehouse_name,
    p.plan_code, p.plan_name, pr.receipt_no, po.order_no AS production_order_no,
    (SELECT COUNT(DISTINCT r.characteristic_id) FROM inspection_results r WHERE r.lot_id=l.id) AS recorded_count,
    (SELECT COUNT(*) FROM inspection_plan_characteristics c WHERE c.plan_id=l.plan_id) AS characteristic_count,
    (SELECT COUNT(*) FROM inspection_results r2 WHERE r2.lot_id=l.id AND r2.result_status='FAIL'
      AND r2.id=(SELECT MAX(r3.id) FROM inspection_results r3 WHERE r3.lot_id=l.id AND r3.characteristic_id=r2.characteristic_id)) AS fail_count
    FROM inspection_lots l JOIN items i ON i.id=l.item_id JOIN warehouses w ON w.id=l.warehouse_id
    JOIN inspection_plans p ON p.id=l.plan_id
    LEFT JOIN purchase_receipt_lines prl ON l.source_type='PURCHASE_RECEIPT_LINE' AND prl.id=l.source_id
    LEFT JOIN purchase_receipts pr ON pr.id=prl.receipt_id
    LEFT JOIN production_orders po ON l.source_type='PRODUCTION_ORDER' AND po.id=l.source_id
    ${where} ORDER BY l.id DESC LIMIT 200`, parameters)).rows;
}

async function latestResultMap(tx, lotId) {
  const results = await rows(tx, 'SELECT characteristic_id, result_status FROM inspection_results WHERE lot_id=? ORDER BY id DESC', [lotId]);
  const latest = new Map();
  for (const result of results) {
    const key = Number(result.characteristic_id);
    if (!latest.has(key)) latest.set(key, result.result_status);
  }
  return latest;
}

export async function getInspectionLot(lotId) {
  const lots = await db.query(`SELECT l.*, i.code AS item_code, i.name AS item_name, i.unit, w.code AS warehouse_code, w.name AS warehouse_name,
    p.plan_code, p.plan_name, pr.receipt_no, po.order_no AS production_order_no
    FROM inspection_lots l JOIN items i ON i.id=l.item_id JOIN warehouses w ON w.id=l.warehouse_id
    JOIN inspection_plans p ON p.id=l.plan_id
    LEFT JOIN purchase_receipt_lines prl ON l.source_type='PURCHASE_RECEIPT_LINE' AND prl.id=l.source_id
    LEFT JOIN purchase_receipts pr ON pr.id=prl.receipt_id
    LEFT JOIN production_orders po ON l.source_type='PRODUCTION_ORDER' AND po.id=l.source_id
    WHERE l.id=?`, [lotId]);
  if (!lots.rows.length) fail(404, 'INSPECTION_LOT_NOT_FOUND', '检验批不存在');
  const lot = lots.rows[0];
  const characteristics = (await db.query('SELECT * FROM inspection_plan_characteristics WHERE plan_id=? ORDER BY sort_order, id', [lot.plan_id])).rows;
  const results = (await db.query('SELECT * FROM inspection_results WHERE lot_id=? ORDER BY id DESC', [lotId])).rows;
  const nonconformances = (await db.query('SELECT * FROM quality_nonconformances WHERE lot_id=? ORDER BY id DESC', [lotId])).rows;
  return {
    ...lot,
    characteristics: characteristics.map((characteristic) => {
      const history = results.filter((result) => Number(result.characteristic_id) === Number(characteristic.id));
      return { ...characteristic, latestResult: history[0] ?? null, history };
    }),
    results,
    nonconformances,
  };
}

export async function recordInspectionResult(lotId, input) {
  return db.transaction(async (tx) => {
    const lots = await rows(tx, 'SELECT * FROM inspection_lots WHERE id=?', [lotId]);
    if (!lots.length) fail(404, 'INSPECTION_LOT_NOT_FOUND', '检验批不存在');
    const lot = lots[0];
    if (!['RESULTS_PENDING', 'UD_PENDING'].includes(lot.status)) fail(409, 'LOT_ALREADY_DECIDED', '检验批已完成使用决策，不能再录入结果');
    const characteristics = await rows(tx, 'SELECT * FROM inspection_plan_characteristics WHERE id=? AND plan_id=?', [input.characteristicId, lot.plan_id]);
    if (!characteristics.length) fail(400, 'CHARACTERISTIC_NOT_FOUND', '检验特性不属于该检验批的检验计划');
    const characteristic = characteristics[0];
    const resultStatus = evaluateMeasurement(input.measuredValue, characteristic.lower_limit, characteristic.upper_limit);
    const now = utcNow();
    const inserted = await tx.query(
      `INSERT INTO inspection_results (lot_id, characteristic_id, characteristic_name, measured_value, lower_limit, upper_limit, result_status, remark, recorded_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [lotId, characteristic.id, characteristic.characteristic_name, input.measuredValue, characteristic.lower_limit, characteristic.upper_limit, resultStatus, input.remark ?? null, now, now],
    );
    const latest = await latestResultMap(tx, lotId);
    const totalCharacteristics = await rows(tx, 'SELECT COUNT(*) AS count FROM inspection_plan_characteristics WHERE plan_id=?', [lot.plan_id]);
    const complete = latest.size >= Number(totalCharacteristics[0].count);
    const nextStatus = complete ? 'UD_PENDING' : 'RESULTS_PENDING';
    await tx.query('UPDATE inspection_lots SET status=?, updated_at=? WHERE id=?', [nextStatus, now, lotId]);
    return {
      lotId,
      resultId: inserted.insertId,
      resultStatus,
      lotStatus: nextStatus,
      recordedCount: latest.size,
      characteristicCount: Number(totalCharacteristics[0].count),
      failedCount: [...latest.values()].filter((value) => value === 'FAIL').length,
    };
  });
}

export async function decideInspectionLot(lotId, input) {
  return db.transaction(async (tx) => {
    const lots = await rows(tx, 'SELECT * FROM inspection_lots WHERE id=?', [lotId]);
    if (!lots.length) fail(404, 'INSPECTION_LOT_NOT_FOUND', '检验批不存在');
    const lot = lots[0];
    if (lot.status === 'RESULTS_PENDING') fail(409, 'INSPECTION_RESULTS_INCOMPLETE', '检验结果尚未录入完整，不能做使用决策');
    if (!['UD_PENDING'].includes(lot.status)) fail(409, 'LOT_ALREADY_DECIDED', '检验批已完成使用决策');
    const latest = await latestResultMap(tx, lotId);
    const failedCount = [...latest.values()].filter((value) => value === 'FAIL').length;
    if (failedCount > 0 && input.decision === 'ACCEPT') fail(409, 'QUALITY_INSPECTION_FAILED', '存在不合格检验特性，不能判定为接受', { failedCount });
    const quantity = Number(lot.quantity);
    const now = utcNow();
    const reason = input.reason?.trim() || '检验使用决策';
    let voucherNo = null;
    let ncrNo = null;
    if (input.decision === 'ACCEPT') {
      await transferStockStatus(tx, { itemId: lot.item_id, warehouseId: lot.warehouse_id, quantity, fromStatus: 'QUALITY', toStatus: 'UNRESTRICTED', eventType: 'QUALITY_RELEASE', sourceType: 'INSPECTION_LOT', sourceId: lot.id });
    } else if (input.decision === 'REJECT') {
      await transferStockStatus(tx, { itemId: lot.item_id, warehouseId: lot.warehouse_id, quantity, fromStatus: 'QUALITY', toStatus: 'BLOCKED', eventType: 'QUALITY_REJECT', sourceType: 'INSPECTION_LOT', sourceId: lot.id });
      const ncr = await tx.query(
        'INSERT INTO quality_nonconformances (ncr_no, lot_id, item_id, severity, description, quantity, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [documentNo('NCR'), lot.id, lot.item_id, 'MAJOR', reason, quantity, 'OPEN', now, now],
      );
      ncrNo = (await rows(tx, 'SELECT ncr_no FROM quality_nonconformances WHERE id=?', [ncr.insertId]))[0].ncr_no;
    } else if (input.decision === 'SCRAP') {
      const balance = await getStockBalance(tx, lot.item_id, lot.warehouse_id);
      const result = await applyInventory(tx, {
        eventType: 'QUALITY_SCRAP', itemId: lot.item_id, warehouseId: lot.warehouse_id, quantityDelta: -quantity,
        unitCostCents: balance.averageCostCents, stockStatus: 'QUALITY', sourceType: 'INSPECTION_LOT', sourceId: lot.id,
        journalEventType: 'QUALITY_SCRAP', summary: `质量报废 ${lot.lot_no}`,
      });
      voucherNo = result.journal?.voucher_no ?? null;
      const ncr = await tx.query(
        'INSERT INTO quality_nonconformances (ncr_no, lot_id, item_id, severity, description, quantity, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [documentNo('NCR'), lot.id, lot.item_id, 'CRITICAL', reason, quantity, 'OPEN', now, now],
      );
      ncrNo = (await rows(tx, 'SELECT ncr_no FROM quality_nonconformances WHERE id=?', [ncr.insertId]))[0].ncr_no;
    }
    const nextStatus = { ACCEPT: 'ACCEPTED', REJECT: 'REJECTED', SCRAP: 'SCRAPPED' }[input.decision];
    await tx.query('UPDATE inspection_lots SET status=?, decision=?, decision_reason=?, decided_at=?, updated_at=? WHERE id=?', [nextStatus, input.decision, reason, now, now, lot.id]);
    const balance = await getStockBalance(tx, lot.item_id, lot.warehouse_id);
    return { lotId: lot.id, lotNo: lot.lot_no, status: nextStatus, decision: input.decision, voucherNo, ncrNo, quantity, balance };
  });
}

export async function listNonconformances() {
  return (await db.query(`SELECT n.*, i.code AS item_code, i.name AS item_name, l.lot_no
    FROM quality_nonconformances n JOIN items i ON i.id=n.item_id JOIN inspection_lots l ON l.id=n.lot_id
    ORDER BY n.id DESC LIMIT 200`)).rows;
}
