import { db, lockClause } from './db.js';
import { fail } from './errors.js';
import { documentNo, utcDate, utcNow } from './accounting.js';
import { applyInventory, getStockBalance, transferStockStatus } from './inventory.js';

const rows = async (tx, sql, parameters = []) => (await tx.query(sql, parameters)).rows;
const roundQuantity3 = (value) => Math.round(Number(value) * 1000) / 1000;

function addDays(date, days) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function evaluateMeasurement(value, lowerLimit, upperLimit) {
  if (!Number.isFinite(Number(value))) fail(400, 'INVALID_MEASUREMENT', '检验测量值必须是有效数字');
  if (lowerLimit !== null && lowerLimit !== undefined && Number(value) < Number(lowerLimit)) return 'FAIL';
  if (upperLimit !== null && upperLimit !== undefined && Number(value) > Number(upperLimit)) return 'FAIL';
  return 'PASS';
}

/**
 * Sample size for a characteristic under the plan sampling mode.
 * FIXED uses the characteristic sample_size; PERCENT derives the sample size from the lot quantity (capped by quantity).
 */
export function resolveSampleSize(plan, characteristic, lotQuantity) {
  const mode = plan?.sampling_plan ?? 'FIXED';
  if (mode === 'PERCENT') {
    const percent = Number(plan.sample_percent) || 0;
    if (!(percent > 0)) return Math.max(1, Number(characteristic.sample_size) || 1);
    const quantity = Number(lotQuantity) || 0;
    const computed = Math.max(1, Math.ceil(quantity * percent / 100 - 1e-9));
    return Math.max(1, Math.min(computed, Math.max(1, Math.floor(quantity))));
  }
  return Math.max(1, Number(characteristic.sample_size) || 1);
}

export async function findEffectivePlan(tx, itemId, date = utcDate()) {
  const checkDate = String(date).slice(0, 10);
  const plans = await rows(tx, `SELECT * FROM inspection_plans WHERE item_id=? AND active_flag=1
    AND (effective_from IS NULL OR effective_from <= ?) AND (effective_to IS NULL OR effective_to >= ?)
    ORDER BY effective_from DESC, version DESC, id DESC LIMIT 1`, [itemId, checkDate, checkDate]);
  return plans[0] ?? null;
}

export async function createInspectionPlan(input) {
  return db.transaction(async (tx) => {
    const item = await rows(tx, 'SELECT id, code, name FROM items WHERE id=? AND active_flag=1', [input.itemId]);
    if (!item.length) fail(400, 'ITEM_NOT_FOUND', '物料不存在或已停用');
    const duplicateCode = await rows(tx, 'SELECT id FROM inspection_plans WHERE plan_code=?', [input.planCode]);
    if (duplicateCode.length) fail(409, 'INSPECTION_PLAN_CODE_EXISTS', `检验计划编码 ${input.planCode} 已存在`);
    const today = utcDate();
    const effectiveFrom = input.effectiveFrom ?? today;
    const effectiveTo = input.effectiveTo ?? null;
    if (effectiveTo && effectiveTo < effectiveFrom) fail(400, 'INVALID_EFFECTIVE_PERIOD', '检验计划失效日期不能早于生效日期');
    const samplingPlan = input.samplingPlan ?? 'FIXED';
    const samplePercent = Number(input.samplePercent ?? 0);
    if (samplingPlan === 'PERCENT' && !(samplePercent > 0 && samplePercent <= 100)) fail(400, 'INVALID_SAMPLING_PLAN', '比例抽样必须配置 0 到 100 之间的抽样比例');
    const existing = await rows(tx, 'SELECT * FROM inspection_plans WHERE item_id=? AND active_flag=1 ORDER BY version DESC, id DESC', [input.itemId]);
    const latest = existing[0] ?? null;
    let version = 1;
    const now = utcNow();
    if (latest) {
      version = Math.max(...existing.map((plan) => Number(plan.version) || 1)) + 1;
      const latestFrom = latest.effective_from ? String(latest.effective_from).slice(0, 10) : String(latest.created_at).slice(0, 10);
      if (effectiveFrom < latestFrom) fail(409, 'INSPECTION_PLAN_EFFECTIVE_OVERLAP', `新版本生效日期不能早于当前版本（v${latest.version}，${latestFrom}）的生效日期`);
      if (effectiveFrom > latestFrom && (!latest.effective_to || String(latest.effective_to).slice(0, 10) >= effectiveFrom)) {
        // Close the previous version the day before the new version becomes effective.
        await tx.query('UPDATE inspection_plans SET effective_to=?, updated_at=? WHERE id=?', [addDays(effectiveFrom, -1), now, latest.id]);
      }
    }
    const plan = await tx.query(
      `INSERT INTO inspection_plans (plan_code, plan_name, item_id, version, effective_from, effective_to, sampling_plan, sample_percent, review_required, active_flag, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [input.planCode, input.planName, input.itemId, version, effectiveFrom, effectiveTo, samplingPlan, samplingPlan === 'PERCENT' ? samplePercent : 0, input.reviewRequired ? 1 : 0, now, now],
    );
    for (const [index, characteristic] of input.characteristics.entries()) {
      await tx.query(
        `INSERT INTO inspection_plan_characteristics
          (plan_id, characteristic_code, characteristic_name, lower_limit, upper_limit, unit, sample_size, accept_number, sort_order, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [plan.insertId, characteristic.code, characteristic.name, characteristic.lowerLimit ?? null, characteristic.upperLimit ?? null, characteristic.unit ?? null, characteristic.sampleSize ?? 1, characteristic.acceptNumber ?? 0, index + 1, now, now],
      );
    }
    // Configuring an active inspection plan enables goods-receipt inspection for the item.
    await tx.query('UPDATE items SET inspection_required=1, updated_at=? WHERE id=?', [now, input.itemId]);
    return { id: plan.insertId, planCode: input.planCode, itemId: input.itemId, version, effectiveFrom, effectiveTo, samplingPlan, reviewRequired: Boolean(input.reviewRequired) };
  });
}

export async function listInspectionPlans() {
  const plans = (await db.query(`SELECT p.*, i.code AS item_code, i.name AS item_name, i.unit
    FROM inspection_plans p JOIN items i ON i.id=p.item_id ORDER BY p.item_id, p.version DESC, p.id DESC`)).rows;
  const characteristics = (await db.query('SELECT * FROM inspection_plan_characteristics ORDER BY plan_id, sort_order, id')).rows;
  const today = utcDate();
  const currentByItem = new Map();
  for (const plan of plans) {
    const itemId = Number(plan.item_id);
    const fromOk = !plan.effective_from || String(plan.effective_from).slice(0, 10) <= today;
    const toOk = !plan.effective_to || String(plan.effective_to).slice(0, 10) >= today;
    if (!fromOk || !toOk || !Number(plan.active_flag)) continue;
    const current = currentByItem.get(itemId);
    const sortKey = `${String(plan.effective_from ?? '').slice(0, 10)}|${String(Number(plan.version) || 1).padStart(6, '0')}|${String(plan.id).padStart(10, '0')}`;
    if (!current || sortKey > current.key) currentByItem.set(itemId, { key: sortKey, id: Number(plan.id) });
  }
  return plans.map((plan) => ({
    ...plan,
    is_current: currentByItem.get(Number(plan.item_id))?.id === Number(plan.id),
    characteristics: characteristics.filter((characteristic) => Number(characteristic.plan_id) === Number(plan.id)),
  }));
}

export async function createInspectionLot(tx, { itemId, warehouseId, quantity, sourceType, sourceId, date }) {
  const businessDate = date ? String(date).slice(0, 10) : utcDate();
  // Select the inspection plan effective on the actual business date (receipt / completion / return date),
  // not blindly on the day the record happens to be entered.
  const plan = await findEffectivePlan(tx, itemId, businessDate);
  if (!plan) fail(409, 'INSPECTION_PLAN_MISSING', `物料 ${itemId} 在业务日期 ${businessDate} 未配置有效的检验计划`);
  const lotNo = documentNo('IL');
  const now = utcNow();
  const lot = await tx.query(
    `INSERT INTO inspection_lots (lot_no, plan_id, item_id, warehouse_id, source_type, source_id, quantity, business_date, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [lotNo, plan.id, itemId, warehouseId, sourceType, sourceId, quantity, businessDate, 'RESULTS_PENDING', now, now],
  );
  return { id: lot.insertId, lotNo, planId: Number(plan.id), planVersion: Number(plan.version) || 1, businessDate };
}

export async function listInspectionLots({ status } = {}) {
  const parameters = [];
  const where = status ? 'WHERE l.status=?' : '';
  if (status) parameters.push(status);
  const lots = (await db.query(`SELECT l.*, i.code AS item_code, i.name AS item_name, i.unit, w.code AS warehouse_code, w.name AS warehouse_name,
    p.plan_code, p.plan_name, p.version AS plan_version, p.sampling_plan, p.sample_percent, p.review_required,
    pr.receipt_no, po.order_no AS production_order_no, sr.return_no, opro.operation_code, opro.operation_name
    FROM inspection_lots l JOIN items i ON i.id=l.item_id JOIN warehouses w ON w.id=l.warehouse_id
    JOIN inspection_plans p ON p.id=l.plan_id
    LEFT JOIN purchase_receipt_lines prl ON l.source_type='PURCHASE_RECEIPT_LINE' AND prl.id=l.source_id
    LEFT JOIN purchase_receipts pr ON pr.id=prl.receipt_id
    LEFT JOIN production_orders po ON l.source_type='PRODUCTION_ORDER' AND po.id=l.source_id
    LEFT JOIN sales_return_lines srl ON l.source_type='SALES_RETURN_LINE' AND srl.id=l.source_id
    LEFT JOIN sales_returns sr ON sr.id=srl.return_id
    LEFT JOIN production_operations opro ON l.source_type='PRODUCTION_OPERATION' AND opro.id=l.source_id
    ${where} ORDER BY l.id DESC LIMIT 200`, parameters)).rows;
  if (!lots.length) return [];
  const planIds = [...new Set(lots.map((lot) => Number(lot.plan_id)))];
  const characteristics = (await db.query(`SELECT * FROM inspection_plan_characteristics WHERE plan_id IN (${planIds.map(() => '?').join(',')}) ORDER BY plan_id, sort_order, id`, planIds)).rows;
  const lotIds = lots.map((lot) => Number(lot.id));
  const results = (await db.query(`SELECT lot_id, characteristic_id, sample_no, result_status FROM inspection_results WHERE lot_id IN (${lotIds.map(() => '?').join(',')}) ORDER BY id DESC`, lotIds)).rows;
  return lots.map((lot) => {
    const plan = { sampling_plan: lot.sampling_plan, sample_percent: lot.sample_percent };
    const chars = characteristics.filter((characteristic) => Number(characteristic.plan_id) === Number(lot.plan_id));
    const latest = new Map();
    for (const result of results) {
      if (Number(result.lot_id) !== Number(lot.id)) continue;
      const key = `${Number(result.characteristic_id)}:${Math.max(1, Number(result.sample_no) || 1)}`;
      if (!latest.has(key)) latest.set(key, result.result_status);
    }
    let required = 0;
    let recorded = 0;
    let failed = 0;
    for (const characteristic of chars) {
      const size = resolveSampleSize(plan, characteristic, lot.quantity);
      required += size;
      for (let sampleNo = 1; sampleNo <= size; sampleNo += 1) {
        const status = latest.get(`${Number(characteristic.id)}:${sampleNo}`);
        if (!status) continue;
        recorded += 1;
        if (status === 'FAIL') failed += 1;
      }
    }
    return { ...lot, characteristic_count: chars.length, required_sample_count: required, recorded_count: recorded, fail_count: failed };
  });
}

async function latestSampleMap(tx, lotId) {
  const results = await rows(tx, 'SELECT characteristic_id, sample_no, result_status FROM inspection_results WHERE lot_id=? ORDER BY id DESC', [lotId]);
  const latest = new Map();
  for (const result of results) {
    const key = `${Number(result.characteristic_id)}:${Math.max(1, Number(result.sample_no) || 1)}`;
    if (!latest.has(key)) latest.set(key, result.result_status);
  }
  return latest;
}

async function sampleProgress(tx, lotId, planId, lotQuantity) {
  const planRows = await rows(tx, 'SELECT * FROM inspection_plans WHERE id=?', [planId]);
  const plan = planRows[0] ?? { sampling_plan: 'FIXED', sample_percent: 0 };
  const characteristics = await rows(tx, 'SELECT * FROM inspection_plan_characteristics WHERE plan_id=? ORDER BY sort_order, id', [planId]);
  const latest = await latestSampleMap(tx, lotId);
  let requiredSamples = 0;
  let recordedSamples = 0;
  let failedCount = 0;
  let missingSamples = 0;
  const failedCharacteristics = [];
  const detail = [];
  for (const characteristic of characteristics) {
    const size = resolveSampleSize(plan, characteristic, lotQuantity);
    const acceptNumber = Math.max(0, Number(characteristic.accept_number) || 0);
    requiredSamples += size;
    let failedSamples = 0;
    for (let sampleNo = 1; sampleNo <= size; sampleNo += 1) {
      const status = latest.get(`${Number(characteristic.id)}:${sampleNo}`);
      if (!status) { missingSamples += 1; continue; }
      recordedSamples += 1;
      if (status === 'FAIL') { failedCount += 1; failedSamples += 1; }
    }
    if (failedSamples > acceptNumber) failedCharacteristics.push({ characteristicId: Number(characteristic.id), failedSamples, acceptNumber });
    detail.push({ characteristic, sampleSize: size, acceptNumber, failedSamples });
  }
  return { plan, characteristics: detail, latest, requiredSamples, recordedSamples, failedCount, missingSamples, failedCharacteristics, complete: missingSamples === 0 };
}

export async function getInspectionLot(lotId) {
  const lots = await db.query(`SELECT l.*, i.code AS item_code, i.name AS item_name, i.unit, w.code AS warehouse_code, w.name AS warehouse_name,
    p.plan_code, p.plan_name, p.version AS plan_version, p.effective_from, p.effective_to, p.sampling_plan, p.sample_percent, p.review_required,
    pr.receipt_no, po.order_no AS production_order_no, sr.return_no, opro.operation_code, opro.operation_name
    FROM inspection_lots l JOIN items i ON i.id=l.item_id JOIN warehouses w ON w.id=l.warehouse_id
    JOIN inspection_plans p ON p.id=l.plan_id
    LEFT JOIN purchase_receipt_lines prl ON l.source_type='PURCHASE_RECEIPT_LINE' AND prl.id=l.source_id
    LEFT JOIN purchase_receipts pr ON pr.id=prl.receipt_id
    LEFT JOIN production_orders po ON l.source_type='PRODUCTION_ORDER' AND po.id=l.source_id
    LEFT JOIN sales_return_lines srl ON l.source_type='SALES_RETURN_LINE' AND srl.id=l.source_id
    LEFT JOIN sales_returns sr ON sr.id=srl.return_id
    LEFT JOIN production_operations opro ON l.source_type='PRODUCTION_OPERATION' AND opro.id=l.source_id
    WHERE l.id=?`, [lotId]);
  if (!lots.rows.length) fail(404, 'INSPECTION_LOT_NOT_FOUND', '检验批不存在');
  const lot = lots.rows[0];
  const characteristics = (await db.query('SELECT * FROM inspection_plan_characteristics WHERE plan_id=? ORDER BY sort_order, id', [lot.plan_id])).rows;
  const results = (await db.query('SELECT * FROM inspection_results WHERE lot_id=? ORDER BY id DESC', [lotId])).rows;
  const nonconformances = (await db.query('SELECT * FROM quality_nonconformances WHERE lot_id=? ORDER BY id DESC', [lotId])).rows;
  const plan = { sampling_plan: lot.sampling_plan ?? 'FIXED', sample_percent: lot.sample_percent };
  const summary = characteristics.map((characteristic) => {
    const size = resolveSampleSize(plan, characteristic, lot.quantity);
    const acceptNumber = Math.max(0, Number(characteristic.accept_number) || 0);
    const history = results.filter((result) => Number(result.characteristic_id) === Number(characteristic.id));
    const samples = Array.from({ length: size }, (_, index) => {
      const sampleNo = index + 1;
      const sampleHistory = history.filter((result) => Math.max(1, Number(result.sample_no) || 1) === sampleNo);
      return { sample_no: sampleNo, latestResult: sampleHistory[0] ?? null, history: sampleHistory };
    });
    const recordedSamples = samples.filter((sample) => sample.latestResult).length;
    const failedSamples = samples.filter((sample) => sample.latestResult?.result_status === 'FAIL').length;
    const resultStatus = recordedSamples < size ? (recordedSamples === 0 ? 'PENDING' : 'PARTIAL') : (failedSamples > acceptNumber ? 'FAIL' : 'PASS');
    return { ...characteristic, sample_size: size, accept_number: acceptNumber, samples, history, recordedSamples, failedSamples, resultStatus };
  });
  return {
    ...lot,
    characteristics: summary,
    results,
    nonconformances,
    required_sample_count: summary.reduce((sum, characteristic) => sum + characteristic.sample_size, 0),
    recorded_sample_count: summary.reduce((sum, characteristic) => sum + characteristic.recordedSamples, 0),
    failed_sample_count: summary.reduce((sum, characteristic) => sum + characteristic.failedSamples, 0),
    failed_characteristic_count: summary.filter((characteristic) => characteristic.resultStatus === 'FAIL').length,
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
    const planRows = await rows(tx, 'SELECT * FROM inspection_plans WHERE id=?', [lot.plan_id]);
    const sampleSize = resolveSampleSize(planRows[0], characteristic, lot.quantity);
    const sampleNo = Number(input.sampleNo ?? 1);
    if (!Number.isInteger(sampleNo) || sampleNo < 1 || sampleNo > sampleSize) fail(400, 'INVALID_SAMPLE_NO', `样本编号必须在 1 到 ${sampleSize} 之间`);
    const resultStatus = evaluateMeasurement(input.measuredValue, characteristic.lower_limit, characteristic.upper_limit);
    const now = utcNow();
    const inserted = await tx.query(
      `INSERT INTO inspection_results (lot_id, characteristic_id, characteristic_name, sample_no, measured_value, lower_limit, upper_limit, result_status, remark, recorded_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [lotId, characteristic.id, characteristic.characteristic_name, sampleNo, input.measuredValue, characteristic.lower_limit, characteristic.upper_limit, resultStatus, input.remark ?? null, now, now],
    );
    const progress = await sampleProgress(tx, lotId, lot.plan_id, lot.quantity);
    const nextStatus = progress.complete ? 'UD_PENDING' : 'RESULTS_PENDING';
    await tx.query('UPDATE inspection_lots SET status=?, updated_at=? WHERE id=?', [nextStatus, now, lotId]);
    return {
      lotId, resultId: inserted.insertId, sampleNo, sampleSize, resultStatus, lotStatus: nextStatus,
      recordedSamples: progress.recordedSamples, requiredSamples: progress.requiredSamples,
      recordedCount: progress.recordedSamples, characteristicCount: progress.requiredSamples,
      failedCount: progress.failedCount, failedCharacteristicCount: progress.failedCharacteristics.length,
    };
  });
}

export async function reviewInspectionResults(lotId, input) {
  return db.transaction(async (tx) => {
    const lots = await rows(tx, 'SELECT * FROM inspection_lots WHERE id=?', [lotId]);
    if (!lots.length) fail(404, 'INSPECTION_LOT_NOT_FOUND', '检验批不存在');
    const lot = lots[0];
    if (!['RESULTS_PENDING', 'UD_PENDING'].includes(lot.status)) fail(409, 'LOT_ALREADY_DECIDED', '检验批已完成使用决策，不能再复核结果');
    const progress = await sampleProgress(tx, lotId, lot.plan_id, lot.quantity);
    if (!progress.complete) fail(409, 'INSPECTION_RESULTS_INCOMPLETE', `检验样本尚未录入完整（已录 ${progress.recordedSamples}/${progress.requiredSamples}），不能提交结果复核`);
    const now = utcNow();
    const reviewer = input.reviewer.trim();
    await tx.query('UPDATE inspection_lots SET results_reviewed=1, reviewed_by=?, reviewed_at=?, review_note=?, updated_at=? WHERE id=?', [reviewer, now, input.remark ?? null, now, lotId]);
    return { lotId, lotNo: lot.lot_no, reviewed: true, reviewer, reviewedAt: now, lotStatus: lot.status };
  });
}

export async function decideInspectionLot(lotId, input) {
  return db.transaction(async (tx) => {
    const lots = await rows(tx, 'SELECT * FROM inspection_lots WHERE id=?', [lotId]);
    if (!lots.length) fail(404, 'INSPECTION_LOT_NOT_FOUND', '检验批不存在');
    const lot = lots[0];
    if (lot.status === 'RESULTS_PENDING') fail(409, 'INSPECTION_RESULTS_INCOMPLETE', '检验结果尚未录入完整，不能做使用决策');
    if (!['UD_PENDING'].includes(lot.status)) fail(409, 'LOT_ALREADY_DECIDED', '检验批已完成使用决策');
    const progress = await sampleProgress(tx, lotId, lot.plan_id, lot.quantity);
    if (!progress.complete) fail(409, 'INSPECTION_RESULTS_INCOMPLETE', `检验样本尚未录入完整（已录 ${progress.recordedSamples}/${progress.requiredSamples}），不能做使用决策`);
    if (Number(progress.plan?.review_required ?? 0) === 1 && Number(lot.results_reviewed ?? 0) !== 1) {
      fail(409, 'RESULT_REVIEW_REQUIRED', '该检验计划要求结果复核，需先完成结果复核后才能做使用决策');
    }
    const failedCount = progress.failedCount;
    if (progress.failedCharacteristics.length > 0 && input.decision === 'ACCEPT') {
      fail(409, 'QUALITY_INSPECTION_FAILED', '存在不合格检验样本，不能判定为接受', { failedCount, failedCharacteristicCount: progress.failedCharacteristics.length });
    }
    const quantity = Number(lot.quantity);
    const now = utcNow();
    const reason = input.reason?.trim() || '检验使用决策';
    let voucherNo = null;
    let ncrNo = null;
    const createNcr = async ({ severity, disposition, supplierId }) => {
      const ncr = await tx.query(
        `INSERT INTO quality_nonconformances (ncr_no, lot_id, item_id, supplier_id, severity, disposition, description, quantity, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [documentNo('NCR'), lot.id, lot.item_id, supplierId, severity, disposition, reason, quantity, 'OPEN', now, now],
      );
      return (await rows(tx, 'SELECT ncr_no FROM quality_nonconformances WHERE id=?', [ncr.insertId]))[0].ncr_no;
    };
    if (lot.source_type === 'PRODUCTION_OPERATION') {
      // Operation inspection does not move stock: the output is only received on production completion.
      const operationRows = await rows(tx, `SELECT * FROM production_operations WHERE id=?${lockClause()}`, [lot.source_id]);
      if (!operationRows.length) fail(404, 'OPERATION_NOT_FOUND', '工序检验对应的工序不存在');
      const operation = operationRows[0];
      if (input.decision === 'ACCEPT') {
        const completedQuantity = roundQuantity3(Number(operation.completed_quantity) + Number(lot.quantity));
        const operationStatus = completedQuantity >= Number(operation.planned_quantity) - 0.0001 ? 'COMPLETED' : 'IN_PROGRESS';
        await tx.query('UPDATE production_operations SET completed_quantity=?, status=?, updated_at=? WHERE id=?', [completedQuantity, operationStatus, now, operation.id]);
      } else if (input.decision === 'REJECT') {
        const confirmedQuantity = roundQuantity3(Math.max(0, Number(operation.confirmed_quantity) - Number(lot.quantity)));
        await tx.query("UPDATE production_operations SET confirmed_quantity=?, status='REWORK', updated_at=? WHERE id=?", [confirmedQuantity, now, operation.id]);
        ncrNo = await createNcr({ severity: 'MAJOR', disposition: 'REWORK', supplierId: null });
      } else if (input.decision === 'SCRAP') {
        const confirmedQuantity = roundQuantity3(Math.max(0, Number(operation.confirmed_quantity) - Number(lot.quantity)));
        await tx.query("UPDATE production_operations SET confirmed_quantity=?, status='REWORK', updated_at=? WHERE id=?", [confirmedQuantity, now, operation.id]);
        ncrNo = await createNcr({ severity: 'CRITICAL', disposition: 'SCRAP', supplierId: null });
      }
    } else if (input.decision === 'ACCEPT') {
      await transferStockStatus(tx, { itemId: lot.item_id, warehouseId: lot.warehouse_id, quantity, fromStatus: 'QUALITY', toStatus: 'UNRESTRICTED', eventType: 'QUALITY_RELEASE', sourceType: 'INSPECTION_LOT', sourceId: lot.id });
    } else if (input.decision === 'REJECT') {
      await transferStockStatus(tx, { itemId: lot.item_id, warehouseId: lot.warehouse_id, quantity, fromStatus: 'QUALITY', toStatus: 'BLOCKED', eventType: 'QUALITY_REJECT', sourceType: 'INSPECTION_LOT', sourceId: lot.id });
      let supplierId = null;
      if (lot.source_type === 'PURCHASE_RECEIPT_LINE') {
        const source = await rows(tx, `SELECT po.supplier_id FROM purchase_receipt_lines prl JOIN purchase_receipts pr ON pr.id=prl.receipt_id
          JOIN purchase_orders po ON po.id=pr.purchase_order_id WHERE prl.id=?`, [lot.source_id]);
        supplierId = source[0]?.supplier_id ?? null;
      }
      ncrNo = await createNcr({ severity: 'MAJOR', disposition: supplierId ? 'RETURN_SUPPLIER' : 'REWORK', supplierId });
    } else if (input.decision === 'SCRAP') {
      const balance = await getStockBalance(tx, lot.item_id, lot.warehouse_id);
      const result = await applyInventory(tx, {
        eventType: 'QUALITY_SCRAP', itemId: lot.item_id, warehouseId: lot.warehouse_id, quantityDelta: -quantity,
        unitCostCents: balance.averageCostCents, stockStatus: 'QUALITY', sourceType: 'INSPECTION_LOT', sourceId: lot.id,
        journalEventType: 'QUALITY_SCRAP', summary: `质量报废 ${lot.lot_no}`,
      });
      voucherNo = result.journal?.voucher_no ?? null;
      ncrNo = await createNcr({ severity: 'CRITICAL', disposition: 'SCRAP', supplierId: null });
    }
    const nextStatus = { ACCEPT: 'ACCEPTED', REJECT: 'REJECTED', SCRAP: 'SCRAPPED' }[input.decision];
    await tx.query('UPDATE inspection_lots SET status=?, decision=?, decision_reason=?, decided_at=?, updated_at=? WHERE id=?', [nextStatus, input.decision, reason, now, now, lot.id]);
    const balance = await getStockBalance(tx, lot.item_id, lot.warehouse_id);
    return { lotId: lot.id, lotNo: lot.lot_no, status: nextStatus, decision: input.decision, voucherNo, ncrNo, quantity, balance };
  });
}

// ---- Nonconformance (NCR) workflow ----------------------------------------------------------------------

export async function listNonconformances() {
  return (await db.query(`SELECT n.*, i.code AS item_code, i.name AS item_name, l.lot_no, s.code AS supplier_code, s.name AS supplier_name,
    (SELECT COUNT(*) FROM quality_capas c WHERE c.ncr_id=n.id) AS capa_count
    FROM quality_nonconformances n JOIN items i ON i.id=n.item_id JOIN inspection_lots l ON l.id=n.lot_id
    LEFT JOIN suppliers s ON s.id=n.supplier_id
    ORDER BY n.id DESC LIMIT 200`)).rows;
}

function ncrStatusFromFields(record) {
  if (record.corrective_action || record.preventive_action) return 'ACTION_PLANNED';
  if (record.root_cause) return 'ROOT_CAUSE_ANALYZED';
  if (record.containment) return 'CONTAINED';
  return 'OPEN';
}

export async function updateNonconformance(ncrId, input) {
  return db.transaction(async (tx) => {
    const records = await rows(tx, 'SELECT * FROM quality_nonconformances WHERE id=?', [ncrId]);
    if (!records.length) fail(404, 'NCR_NOT_FOUND', '不合格报告不存在');
    const ncr = records[0];
    if (ncr.status === 'CLOSED') fail(409, 'NCR_ALREADY_CLOSED', '不合格报告已关闭，不能修改');
    const next = {
      containment: input.containment ?? ncr.containment,
      root_cause: input.rootCause ?? ncr.root_cause,
      corrective_action: input.correctiveAction ?? ncr.corrective_action,
      preventive_action: input.preventiveAction ?? ncr.preventive_action,
      owner: input.owner ?? ncr.owner,
      due_date: input.dueDate ?? ncr.due_date,
    };
    let status = ncrStatusFromFields(next);
    let verificationResult = ncr.verification_result;
    if (ncr.status === 'VERIFIED') {
      const changed = ['containment', 'root_cause', 'corrective_action', 'preventive_action', 'owner', 'due_date']
        .some((key) => String(next[key] ?? '') !== String(ncr[key] ?? ''));
      if (changed) {
        // Changing root cause or actions after verification resets the effectiveness verification.
        status = 'ACTION_PLANNED';
        verificationResult = null;
      } else {
        status = 'VERIFIED';
      }
    }
    const now = utcNow();
    await tx.query(
      `UPDATE quality_nonconformances SET containment=?, root_cause=?, corrective_action=?, preventive_action=?, owner=?, due_date=?, status=?, verification_result=?, updated_at=? WHERE id=?`,
      [next.containment, next.root_cause, next.corrective_action, next.preventive_action, next.owner, next.due_date, status, verificationResult, now, ncr.id],
    );
    return { id: Number(ncr.id), ncrNo: ncr.ncr_no, status, ...next, verificationResult };
  });
}

export async function verifyNonconformance(ncrId, input) {
  return db.transaction(async (tx) => {
    const records = await rows(tx, 'SELECT * FROM quality_nonconformances WHERE id=?', [ncrId]);
    if (!records.length) fail(404, 'NCR_NOT_FOUND', '不合格报告不存在');
    const ncr = records[0];
    if (ncr.status === 'CLOSED') fail(409, 'NCR_ALREADY_CLOSED', '不合格报告已关闭');
    if (ncr.status === 'VERIFIED' && input.effective === false) {
      // A failed re-verification moves the NCR back to action planning.
    }
    if (!ncr.containment || !ncr.root_cause || !ncr.corrective_action) {
      fail(409, 'NCR_INCOMPLETE', '需先完成遏制措施、根因分析与纠正措施后才能进行效果验证');
    }
    const effective = input.effective !== false;
    const status = effective ? 'VERIFIED' : 'ACTION_PLANNED';
    const now = utcNow();
    await tx.query('UPDATE quality_nonconformances SET status=?, verification_result=?, updated_at=? WHERE id=?', [status, input.verificationResult.trim(), now, ncr.id]);
    return { id: Number(ncr.id), ncrNo: ncr.ncr_no, status, effective, verificationResult: input.verificationResult.trim() };
  });
}

export async function closeNonconformance(ncrId, input = {}) {
  return db.transaction(async (tx) => {
    const records = await rows(tx, 'SELECT * FROM quality_nonconformances WHERE id=?', [ncrId]);
    if (!records.length) fail(404, 'NCR_NOT_FOUND', '不合格报告不存在');
    const ncr = records[0];
    if (ncr.status === 'CLOSED') fail(409, 'NCR_ALREADY_CLOSED', '不合格报告已关闭');
    if (ncr.status !== 'VERIFIED') fail(409, 'NCR_NOT_VERIFIED', '不合格报告需先通过效果验证后才能关闭');
    const now = utcNow();
    const verification = input.note?.trim() ? `${ncr.verification_result ?? ''}${ncr.verification_result ? '；' : ''}${input.note.trim()}` : ncr.verification_result;
    await tx.query('UPDATE quality_nonconformances SET status=?, verification_result=?, closed_at=?, updated_at=? WHERE id=?', ['CLOSED', verification, now, now, ncr.id]);
    return { id: Number(ncr.id), ncrNo: ncr.ncr_no, status: 'CLOSED', closedAt: now };
  });
}

// ---- CAPA -----------------------------------------------------------------------------------------------

export async function createCapa(input) {
  return db.transaction(async (tx) => {
    if (input.ncrId) {
      const ncr = await rows(tx, 'SELECT id FROM quality_nonconformances WHERE id=?', [input.ncrId]);
      if (!ncr.length) fail(404, 'NCR_NOT_FOUND', '关联的不合格报告不存在');
    }
    const now = utcNow();
    const capaNo = documentNo('CAPA');
    const actions = input.actions ?? [];
    const result = await tx.query(
      `INSERT INTO quality_capas (capa_no, ncr_id, capa_type, title, description, root_cause, owner, due_date, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [capaNo, input.ncrId ?? null, input.capaType, input.title, input.description ?? null, input.rootCause ?? null, input.owner ?? null, input.dueDate ?? null, actions.length ? 'IN_PROGRESS' : 'OPEN', now, now],
    );
    for (const action of actions) {
      await tx.query('INSERT INTO quality_capa_actions (capa_id, action_description, responsible, due_date, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [result.insertId, action.description, action.responsible ?? null, action.dueDate ?? null, 'OPEN', now, now]);
    }
    return { id: result.insertId, capaNo, status: actions.length ? 'IN_PROGRESS' : 'OPEN', actionCount: actions.length };
  });
}

export async function listCapas({ ncrId, status } = {}) {
  const conditions = [];
  const parameters = [];
  if (ncrId) { conditions.push('c.ncr_id=?'); parameters.push(ncrId); }
  if (status) { conditions.push('c.status=?'); parameters.push(status); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const capas = (await db.query(`SELECT c.*, n.ncr_no FROM quality_capas c LEFT JOIN quality_nonconformances n ON n.id=c.ncr_id
    ${where} ORDER BY c.id DESC LIMIT 200`, parameters)).rows;
  const actions = (await db.query('SELECT * FROM quality_capa_actions ORDER BY capa_id, id')).rows;
  const today = utcDate();
  return capas.map((capa) => {
    const own = actions.filter((action) => Number(action.capa_id) === Number(capa.id));
    const overdue = Boolean(capa.due_date && String(capa.due_date).slice(0, 10) < today && !['CLOSED', 'VERIFIED'].includes(capa.status));
    return {
      ...capa,
      overdue,
      action_count: own.length,
      completed_action_count: own.filter((action) => action.status === 'DONE').length,
      actions: own,
    };
  });
}

export async function addCapaAction(capaId, input) {
  return db.transaction(async (tx) => {
    const capas = await rows(tx, 'SELECT * FROM quality_capas WHERE id=?', [capaId]);
    if (!capas.length) fail(404, 'CAPA_NOT_FOUND', 'CAPA 不存在');
    if (['CLOSED', 'VERIFIED'].includes(capas[0].status)) fail(409, 'CAPA_NOT_EDITABLE', 'CAPA 已验证或关闭，不能新增行动项');
    const now = utcNow();
    const result = await tx.query('INSERT INTO quality_capa_actions (capa_id, action_description, responsible, due_date, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [capaId, input.description, input.responsible ?? null, input.dueDate ?? null, 'OPEN', now, now]);
    await tx.query("UPDATE quality_capas SET status='IN_PROGRESS', updated_at=? WHERE id=?", [now, capaId]);
    return { id: result.insertId, capaId: Number(capaId), status: 'OPEN' };
  });
}

export async function completeCapaAction(actionId, input) {
  return db.transaction(async (tx) => {
    const actions = await rows(tx, 'SELECT a.*, c.status AS capa_status FROM quality_capa_actions a JOIN quality_capas c ON c.id=a.capa_id WHERE a.id=?', [actionId]);
    if (!actions.length) fail(404, 'CAPA_ACTION_NOT_FOUND', 'CAPA 行动项不存在');
    if (actions[0].status === 'DONE') fail(409, 'CAPA_ACTION_ALREADY_DONE', '该行动项已完成');
    if (['CLOSED', 'VERIFIED'].includes(actions[0].capa_status)) fail(409, 'CAPA_NOT_EDITABLE', 'CAPA 已验证或关闭，不能完成行动项');
    const now = utcNow();
    await tx.query('UPDATE quality_capa_actions SET status=?, evidence=?, completed_at=?, updated_at=? WHERE id=?', ['DONE', input.evidence.trim(), now, now, actionId]);
    await tx.query("UPDATE quality_capas SET status='IN_PROGRESS', updated_at=? WHERE id=?", [now, actions[0].capa_id]);
    return { id: Number(actionId), capaId: Number(actions[0].capa_id), status: 'DONE', evidence: input.evidence.trim(), completedAt: now };
  });
}

export async function verifyCapa(capaId, input) {
  return db.transaction(async (tx) => {
    const capas = await rows(tx, 'SELECT * FROM quality_capas WHERE id=?', [capaId]);
    if (!capas.length) fail(404, 'CAPA_NOT_FOUND', 'CAPA 不存在');
    if (capas[0].status === 'CLOSED') fail(409, 'CAPA_ALREADY_CLOSED', 'CAPA 已关闭');
    const actions = await rows(tx, 'SELECT * FROM quality_capa_actions WHERE capa_id=?', [capaId]);
    if (!actions.length) fail(409, 'CAPA_NO_ACTIONS', 'CAPA 至少需要一条行动项才能验证有效性');
    const pending = actions.filter((action) => action.status !== 'DONE');
    if (pending.length) fail(409, 'CAPA_ACTIONS_INCOMPLETE', `仍有 ${pending.length} 条行动项未完成，不能验证有效性`, { pendingCount: pending.length });
    const now = utcNow();
    await tx.query("UPDATE quality_capas SET status='VERIFIED', effectiveness_check=?, verified_at=?, updated_at=? WHERE id=?", [input.effectivenessCheck.trim(), now, now, capaId]);
    return { id: Number(capas[0].id), capaNo: capas[0].capa_no, status: 'VERIFIED', effectivenessCheck: input.effectivenessCheck.trim(), verifiedAt: now };
  });
}

export async function closeCapa(capaId, input = {}) {
  return db.transaction(async (tx) => {
    const capas = await rows(tx, 'SELECT * FROM quality_capas WHERE id=?', [capaId]);
    if (!capas.length) fail(404, 'CAPA_NOT_FOUND', 'CAPA 不存在');
    if (capas[0].status === 'CLOSED') fail(409, 'CAPA_ALREADY_CLOSED', 'CAPA 已关闭');
    if (capas[0].status !== 'VERIFIED') fail(409, 'CAPA_NOT_VERIFIED', 'CAPA 需先通过效果验证后才能关闭');
    const now = utcNow();
    const check = input.note?.trim() ? `${capas[0].effectiveness_check ?? ''}${capas[0].effectiveness_check ? '；' : ''}${input.note.trim()}` : capas[0].effectiveness_check;
    await tx.query("UPDATE quality_capas SET status='CLOSED', effectiveness_check=?, closed_at=?, updated_at=? WHERE id=?", [check, now, now, capaId]);
    return { id: Number(capas[0].id), capaNo: capas[0].capa_no, status: 'CLOSED', closedAt: now };
  });
}
