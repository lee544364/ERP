import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let temporaryDirectory;
let db;
let closeDatabase;
let initializeDatabase;
let operations;
let mrp;
let procurement;
let utcDate;

let warehouseId;
let fgId;
let rmId;
let horizonStart;
let run1Detail;
let fgProposal1;
let rmProposal1;
let run2Detail;
let fgProposal2;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-mrp-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  operations = await import('../src/operations.js');
  mrp = await import('../src/mrp.js');
  procurement = await import('../src/procurement.js');
  ({ utcDate } = await import('../src/accounting.js'));
  await initializeDatabase();
});

after(async () => {
  await closeDatabase();
  await rm(temporaryDirectory, { recursive: true, force: true });
});

test('lot sizing applies fixed, minimum, multiple and maximum order quantity rules with defined priority', () => {
  assert.deepEqual(mrp.computeLotChunks(0, {}), []);
  assert.deepEqual(mrp.computeLotChunks(7, {}), [7]);
  assert.deepEqual(mrp.computeLotChunks(7, { minimum: 10 }), [10]);
  assert.deepEqual(mrp.computeLotChunks(18, { multiple: 10 }), [20]);
  assert.deepEqual(mrp.computeLotChunks(7, { fixed: 30 }), [30]);
  assert.deepEqual(mrp.computeLotChunks(120, { maximum: 50 }), [50, 50, 20]);
  const split = mrp.computeLotChunks(250, { maximum: 100, multiple: 30 });
  assert.deepEqual(split, [90, 90, 90]);
  assert.ok(split.every((quantity) => quantity <= 100));

  // Fixed lot size wins over minimum, multiple and maximum and produces several fixed-size orders.
  assert.deepEqual(mrp.computeLotChunks(250, { fixed: 100 }), [100, 100, 100]);
  assert.deepEqual(mrp.computeLotChunks(50, { fixed: 100 }), [100]);
  assert.deepEqual(mrp.computeLotChunks(150, { fixed: 100, minimum: 500, multiple: 60, maximum: 50 }), [100, 100]);

  // Maximum caps every individual order while multiples are preserved when compatible.
  assert.deepEqual(mrp.computeLotChunks(95, { maximum: 50, multiple: 30 }), [30, 30, 30, 30]);
  assert.deepEqual(mrp.computeLotChunks(100, { maximum: 50, multiple: 20 }), [40, 40, 20]);
  assert.deepEqual(mrp.computeLotChunks(10, { minimum: 80, maximum: 50 }), [50, 30]);
  // Incompatible multiple (greater than maximum): maximum wins and every chunk stays within the cap.
  const incompatible = mrp.computeLotChunks(100, { maximum: 50, multiple: 60 });
  assert.deepEqual(incompatible, [50, 50, 20]);
  assert.ok(incompatible.every((quantity) => quantity <= 50));

  assert.deepEqual(mrp.addDays('2026-12-30', 3), '2027-01-02');
  assert.deepEqual(mrp.addDays('2026-12-30', -5), '2026-12-25');
});

test('item master validation rejects incompatible lot size settings and sales dates require ordered delivery dates', async () => {
  const { parse, masterSchemas, orderSchemas } = await import('../src/validation.js');
  assert.throws(
    () => parse(masterSchemas.item, { code: 'FG-BAD-LOT', name: '批量冲突', itemType: 'RAW', unit: '件', standardCost: 1, orderMultiple: 60, maxOrderQty: 50 }),
    (error) => error.code === 'VALIDATION_ERROR' && error.details.some((issue) => issue.message.includes('订货批量倍数不能大于最大批量')),
  );
  assert.throws(
    () => parse(masterSchemas.item, { code: 'FG-BAD-MIN', name: '最小批量冲突', itemType: 'RAW', unit: '件', standardCost: 1, minOrderQty: 80, maxOrderQty: 50 }),
    (error) => error.code === 'VALIDATION_ERROR' && error.details.some((issue) => issue.message.includes('最小订货量不能大于最大批量')),
  );
  assert.throws(
    () => parse(orderSchemas.sales, {
      customerId: 1, warehouseId: 1,
      lines: [{ itemId: 2, quantity: 1, unitPrice: 10, requestedDate: '2026-12-10', confirmedDate: '2026-12-09' }],
    }),
    (error) => error.code === 'VALIDATION_ERROR' && error.details.some((issue) => issue.message.includes('承诺交货日不能早于请求交货日')),
  );
});

test('time-phased netting explodes BOM, offsets lead time and respects lot size', async () => {
  warehouseId = await operations.createMaster('warehouses', { code: 'W-MRP', name: '计划仓' });
  fgId = await operations.createMaster('items', { code: 'FG-MRP', name: 'MRP 成品', itemType: 'FINISHED', unit: '件', standardCost: 100, procurementType: 'MAKE', leadTimeDays: 2 });
  rmId = await operations.createMaster('items', { code: 'RM-MRP', name: 'MRP 原料', itemType: 'RAW', unit: '件', standardCost: 10, procurementType: 'PURCHASE', leadTimeDays: 3, safetyStock: 0, orderMultiple: 10 });
  await operations.createMaster('boms', { code: 'BOM-FGMRP', outputItemId: fgId, lines: [{ itemId: rmId, quantityPerUnit: 2 }] });
  await operations.adjustInventory({ itemId: fgId, warehouseId, direction: 'IN', quantity: 3, unitCost: 100, reason: 'MRP 期初库存' });
  horizonStart = utcDate();
  await mrp.createPlannedIndependentRequirement({ itemId: fgId, warehouseId, quantity: 10, requirementDate: mrp.addDays(horizonStart, 5), remark: '独立需求' });

  const run = await mrp.runMrp({ horizonDays: 15, warehouseId, startDate: horizonStart, scopeItems: [fgId, rmId] });
  assert.equal(run.status, 'COMPLETED');
  assert.equal(run.inputHash.length, 64);
  assert.equal(run.summary.proposalCount, 2);
  run1Detail = await mrp.getMrpRun(run.id);
  const fgProposals = run1Detail.proposals.filter((proposal) => Number(proposal.item_id) === Number(fgId));
  const rmProposals = run1Detail.proposals.filter((proposal) => Number(proposal.item_id) === Number(rmId));
  assert.equal(fgProposals.length, 1);
  assert.equal(rmProposals.length, 1);
  fgProposal1 = fgProposals[0];
  rmProposal1 = rmProposals[0];

  assert.equal(fgProposal1.proposal_type, 'PLANNED_ORDER');
  assert.equal(Number(fgProposal1.quantity), 7);
  assert.equal(fgProposal1.receipt_date, mrp.addDays(horizonStart, 5));
  assert.equal(fgProposal1.release_date, mrp.addDays(horizonStart, 3));
  assert.equal(fgProposal1.status, 'PROPOSED');
  assert.equal(fgProposal1.exception_code, null);

  assert.equal(rmProposal1.proposal_type, 'PURCHASE_REQUISITION');
  assert.equal(Number(rmProposal1.quantity), 20);
  assert.equal(rmProposal1.receipt_date, mrp.addDays(horizonStart, 3));
  assert.equal(rmProposal1.release_date, horizonStart);
  assert.equal(rmProposal1.status, 'PROPOSED');
  const covered = JSON.parse(rmProposal1.covered_json);
  assert.equal(covered[0].sourceType, 'MRP_PROPOSAL');

  const fgTrace = run1Detail.traces.find((trace) => Number(trace.item_id) === Number(fgId) && trace.bucket_date === mrp.addDays(horizonStart, 5));
  assert.equal(Number(fgTrace.demand), 10);
  assert.equal(Number(fgTrace.available_before), 3);
  assert.equal(Number(fgTrace.shortage), 7);
  assert.equal(Number(fgTrace.planned_receipt), 7);
  assert.equal(Number(fgTrace.projected_available), 0);

  const rmTrace = run1Detail.traces.find((trace) => Number(trace.item_id) === Number(rmId) && trace.bucket_date === mrp.addDays(horizonStart, 3));
  assert.equal(Number(rmTrace.demand), 14);
  assert.equal(Number(rmTrace.available_before), 0);
  assert.equal(Number(rmTrace.shortage), 14);
  assert.equal(Number(rmTrace.planned_receipt), 20);
  assert.equal(Number(rmTrace.projected_available), 6);

  assert.ok(run1Detail.elements.some((element) => element.element_type === 'DEPENDENT_DEMAND' && Number(element.item_id) === Number(rmId) && Number(element.quantity) === 14));
  assert.ok(run1Detail.elements.some((element) => element.element_type === 'ON_HAND_STOCK' && Number(element.item_id) === Number(fgId) && Number(element.quantity) === 3));
});

test('firm proposal is protected and treated as supply by the next run, while non-firm proposals become obsolete', async () => {
  const firm = await mrp.firmProposal(Number(rmProposal1.id));
  assert.equal(firm.status, 'FIRMED');
  await mrp.unfirmProposal(Number(rmProposal1.id));
  let status = (await db.query('SELECT status FROM mrp_proposals WHERE id=?', [rmProposal1.id])).rows[0].status;
  assert.equal(status, 'PROPOSED');
  await mrp.firmProposal(Number(rmProposal1.id));
  status = (await db.query('SELECT status FROM mrp_proposals WHERE id=?', [rmProposal1.id])).rows[0].status;
  assert.equal(status, 'FIRMED');

  const run2 = await mrp.runMrp({ horizonDays: 15, warehouseId, startDate: horizonStart, scopeItems: [fgId, rmId] });
  run2Detail = await mrp.getMrpRun(run2.id);
  const fgProposals = run2Detail.proposals.filter((proposal) => Number(proposal.item_id) === Number(fgId));
  const rmProposals = run2Detail.proposals.filter((proposal) => Number(proposal.item_id) === Number(rmId));
  assert.equal(fgProposals.length, 1);
  assert.equal(rmProposals.length, 0);
  fgProposal2 = fgProposals[0];
  const oldFg = (await db.query('SELECT status FROM mrp_proposals WHERE id=?', [fgProposal1.id])).rows[0];
  const oldRm = (await db.query('SELECT status FROM mrp_proposals WHERE id=?', [rmProposal1.id])).rows[0];
  assert.equal(oldFg.status, 'OBSOLETE');
  assert.equal(oldRm.status, 'FIRMED');
  const rmTrace = run2Detail.traces.find((trace) => Number(trace.item_id) === Number(rmId) && Number(trace.supply) > 0);
  assert.equal(Number(rmTrace.supply), 20);
  assert.equal(Number(rmTrace.shortage), 0);
});

test('proposal conversion links PR/PO and production order, and the next MRP run sees them as supply', async () => {
  const conversion = await mrp.convertProposal(Number(rmProposal1.id));
  assert.equal(conversion.documentType, 'PURCHASE_REQUISITION');
  assert.ok(conversion.documentNo.startsWith('PR-'));
  assert.equal(conversion.existing, false);
  const again = await mrp.convertProposal(Number(rmProposal1.id));
  assert.equal(again.existing, true);
  assert.equal(again.documentId, conversion.documentId);

  const pr = (await db.query('SELECT * FROM purchase_requisitions WHERE id=?', [conversion.documentId])).rows[0];
  assert.equal(pr.status, 'OPEN');
  assert.equal(pr.source_type, 'MRP');
  assert.equal(Number(pr.source_run_id), Number(run1Detail.id));
  assert.equal(Number(pr.source_proposal_id), Number(rmProposal1.id));
  assert.equal(Number(pr.quantity), 20);
  assert.equal(Number(pr.estimated_price_cents), 1000);
  assert.equal(pr.required_date, mrp.addDays(horizonStart, 3));
  assert.equal(pr.approval_status, 'PENDING');
  await assert.rejects(procurement.convertRequisitionToPurchaseOrder(conversion.documentId, { supplierId: 1 }), /审批通过/);
  const approval = await procurement.approveRequisition(conversion.documentId, { approvedBy: '采购主管' });
  assert.equal(approval.approvalStatus, 'APPROVED');

  const prConversion = await procurement.convertRequisitionToPurchaseOrder(conversion.documentId, { supplierId: 1 });
  assert.ok(prConversion.orderNo.startsWith('PO-'));
  assert.equal(prConversion.amountCents, 20000);
  const purchaseOrder = (await db.query('SELECT * FROM purchase_orders WHERE id=?', [prConversion.orderId])).rows[0];
  assert.equal(purchaseOrder.status, 'OPEN');
  assert.equal(purchaseOrder.expected_date, mrp.addDays(horizonStart, 3));
  assert.equal(Number(purchaseOrder.warehouse_id), Number(warehouseId));
  const purchaseLine = (await db.query('SELECT * FROM purchase_order_lines WHERE order_id=?', [prConversion.orderId])).rows[0];
  assert.equal(Number(purchaseLine.ordered_quantity), 20);
  assert.equal(Number(purchaseLine.unit_price_cents), 1000);
  await assert.rejects(procurement.convertRequisitionToPurchaseOrder(conversion.documentId, { supplierId: 1 }), /已转换为采购订单/);

  const productionConversion = await mrp.convertProposal(Number(fgProposal2.id));
  assert.equal(productionConversion.documentType, 'PRODUCTION_ORDER');
  assert.ok(productionConversion.documentNo.startsWith('MO-'));
  const productionOrder = (await db.query('SELECT * FROM production_orders WHERE id=?', [productionConversion.documentId])).rows[0];
  assert.equal(Number(productionOrder.planned_quantity), 7);
  assert.equal(productionOrder.order_date, mrp.addDays(horizonStart, 3));
  assert.equal(productionOrder.due_date, mrp.addDays(horizonStart, 5));
  assert.equal(productionOrder.status, 'OPEN');
  const productionAgain = await mrp.convertProposal(Number(fgProposal2.id));
  assert.equal(productionAgain.existing, true);
  assert.equal(productionAgain.documentId, productionConversion.documentId);

  const run3 = await mrp.runMrp({ horizonDays: 15, warehouseId, startDate: horizonStart, scopeItems: [fgId, rmId] });
  const detail3 = await mrp.getMrpRun(run3.id);
  const ourProposals = detail3.proposals.filter((proposal) => [Number(fgId), Number(rmId)].includes(Number(proposal.item_id)));
  assert.equal(ourProposals.length, 0);
  assert.equal(run3.summary.proposalCount, 0);
  const fgTrace = detail3.traces.find((trace) => Number(trace.item_id) === Number(fgId) && trace.bucket_date === mrp.addDays(horizonStart, 5));
  assert.equal(Number(fgTrace.supply), 7);
  assert.equal(Number(fgTrace.shortage), 0);
  const rmTrace = detail3.traces.find((trace) => Number(trace.item_id) === Number(rmId) && trace.bucket_date === mrp.addDays(horizonStart, 3));
  assert.equal(Number(rmTrace.demand), 14);
  assert.equal(Number(rmTrace.supply), 20);
  assert.equal(Number(rmTrace.shortage), 0);
  assert.equal(Number(rmTrace.projected_available), 6);
  assert.ok(detail3.elements.some((element) => element.element_type === 'PRODUCTION_ORDER_COMPONENT' && Number(element.item_id) === Number(rmId) && Number(element.quantity) === 14));
});

test('safety stock triggers replenishment, short lead time flags exception and missing BOM is reported', async () => {
  const start = utcDate();
  const safeId = await operations.createMaster('items', { code: 'RM-SAFE', name: '安全库存原料', itemType: 'RAW', unit: '件', standardCost: 5, procurementType: 'PURCHASE', leadTimeDays: 5, safetyStock: 8 });
  const runSafe = await mrp.runMrp({ horizonDays: 7, warehouseId, startDate: start, scopeItems: [safeId] });
  const safeDetail = await mrp.getMrpRun(runSafe.id);
  assert.equal(safeDetail.proposals.length, 2);
  assert.equal(safeDetail.summary.infeasibleProposalCount, 1);
  const infeasibleProposal = safeDetail.proposals.find((proposal) => Number(proposal.feasible_flag) === 0);
  const feasibleProposal = safeDetail.proposals.find((proposal) => Number(proposal.feasible_flag) === 1);
  assert.ok(infeasibleProposal);
  assert.ok(feasibleProposal);
  assert.equal(infeasibleProposal.proposal_type, 'PURCHASE_REQUISITION');
  assert.equal(Number(infeasibleProposal.quantity), 8);
  assert.equal(infeasibleProposal.receipt_date, start);
  assert.equal(infeasibleProposal.release_date, mrp.addDays(start, -5));
  assert.equal(infeasibleProposal.exception_code, 'RELEASE_DATE_BEFORE_HORIZON');
  assert.equal(feasibleProposal.receipt_date, mrp.addDays(start, 5));
  assert.equal(feasibleProposal.release_date, start);
  assert.equal(feasibleProposal.exception_code, null);
  const firstTrace = safeDetail.traces[0];
  assert.equal(firstTrace.bucket_date, start);
  assert.equal(Number(firstTrace.shortage), 8);
  assert.equal(Number(firstTrace.planned_receipt), 0);
  assert.equal(Number(firstTrace.projected_available), 0);
  const rescheduledTrace = safeDetail.traces.find((trace) => trace.bucket_date === mrp.addDays(start, 5));
  assert.equal(Number(rescheduledTrace.planned_receipt), 8);
  assert.equal(Number(rescheduledTrace.projected_available), 8);
  await assert.rejects(mrp.firmProposal(Number(infeasibleProposal.id)), /不能确认冻结/);
  await assert.rejects(mrp.convertProposal(Number(infeasibleProposal.id)), /不可行/);

  const noBomId = await operations.createMaster('items', { code: 'FG-NOBOM', name: '缺BOM成品', itemType: 'FINISHED', unit: '件', standardCost: 50, procurementType: 'MAKE', leadTimeDays: 0 });
  await mrp.createPlannedIndependentRequirement({ itemId: noBomId, warehouseId, quantity: 5, requirementDate: mrp.addDays(start, 2), remark: '缺BOM需求' });
  const runNoBom = await mrp.runMrp({ horizonDays: 7, warehouseId, startDate: start, scopeItems: [noBomId] });
  const noBomDetail = await mrp.getMrpRun(runNoBom.id);
  assert.equal(noBomDetail.proposals.length, 1);
  assert.equal(noBomDetail.proposals[0].proposal_type, 'PLANNED_ORDER');
  assert.equal(noBomDetail.proposals[0].exception_code, 'BOM_MISSING');
  assert.equal(Number(noBomDetail.proposals[0].quantity), 5);
  assert.equal(runNoBom.summary.exceptions.BOM_MISSING, 1);
  await assert.rejects(mrp.convertProposal(Number(noBomDetail.proposals[0].id)), /尚未配置有效 BOM/);
});

test('infeasible purchase suggestion keeps the unmet shortage and does not count into projected available', async () => {
  const start = utcDate();
  const lateId = await operations.createMaster('items', { code: 'RM-LATE', name: '长提前期原料', itemType: 'RAW', unit: '件', standardCost: 10, procurementType: 'PURCHASE', leadTimeDays: 5 });
  await mrp.createPlannedIndependentRequirement({ itemId: lateId, warehouseId, quantity: 10, requirementDate: mrp.addDays(start, 2), remark: '交期不足需求' });
  const run = await mrp.runMrp({ horizonDays: 7, warehouseId, startDate: start, scopeItems: [lateId] });
  const detail = await mrp.getMrpRun(run.id);
  assert.equal(detail.proposals.length, 2);
  const late = detail.proposals.find((proposal) => proposal.receipt_date === mrp.addDays(start, 2));
  const rescheduled = detail.proposals.find((proposal) => proposal.receipt_date === mrp.addDays(start, 5));
  assert.equal(Number(late.feasible_flag), 0);
  assert.equal(late.exception_code, 'RELEASE_DATE_BEFORE_HORIZON');
  assert.equal(Number(late.quantity), 10);
  assert.equal(late.release_date, mrp.addDays(start, -3));
  assert.equal(Number(rescheduled.feasible_flag), 1);
  assert.equal(rescheduled.release_date, start);
  assert.equal(Number(rescheduled.quantity), 10);
  const demandTrace = detail.traces.find((trace) => trace.bucket_date === mrp.addDays(start, 2));
  assert.equal(Number(demandTrace.demand), 10);
  assert.equal(Number(demandTrace.shortage), 10);
  assert.equal(Number(demandTrace.planned_receipt), 0);
  assert.equal(Number(demandTrace.projected_available), -10);
  const feasibleTrace = detail.traces.find((trace) => trace.bucket_date === mrp.addDays(start, 5));
  assert.equal(Number(feasibleTrace.shortage), 10);
  assert.equal(Number(feasibleTrace.planned_receipt), 10);
  assert.equal(Number(feasibleTrace.projected_available), 0);
  assert.equal(run.summary.exceptions.RELEASE_DATE_BEFORE_HORIZON, 1);
  assert.equal(run.summary.infeasibleProposalCount, 1);
});

test('sales demand date uses confirmed delivery date, then requested delivery date, then order date', async () => {
  const start = utcDate();
  const itemId = await operations.createMaster('items', { code: 'FG-SALESDATE', name: '交期测试成品', itemType: 'FINISHED', unit: '件', standardCost: 30, procurementType: 'PURCHASE', leadTimeDays: 0 });
  const firstOrder = await operations.createSalesOrder({
    customerId: 1, warehouseId, orderDate: start,
    lines: [{ itemId, quantity: 4, unitPrice: 30, requestedDate: mrp.addDays(start, 5), confirmedDate: mrp.addDays(start, 2) }],
  });
  const secondOrder = await operations.createSalesOrder({
    customerId: 1, warehouseId, orderDate: start,
    lines: [{ itemId, quantity: 3, unitPrice: 30, requestedDate: mrp.addDays(start, 4) }],
  });
  assert.ok(firstOrder > 0 && secondOrder > 0);
  const storedLines = (await db.query('SELECT requested_date, confirmed_date FROM sales_order_lines WHERE item_id=? ORDER BY id', [itemId])).rows;
  assert.equal(storedLines[0].requested_date, mrp.addDays(start, 5));
  assert.equal(storedLines[0].confirmed_date, mrp.addDays(start, 2));
  assert.equal(storedLines[1].requested_date, mrp.addDays(start, 4));
  assert.equal(storedLines[1].confirmed_date, null);

  const run = await mrp.runMrp({ horizonDays: 10, warehouseId, startDate: start, scopeItems: [itemId] });
  const detail = await mrp.getMrpRun(run.id);
  const confirmedProposal = detail.proposals.find((proposal) => Number(proposal.quantity) === 4);
  const requestedProposal = detail.proposals.find((proposal) => Number(proposal.quantity) === 3);
  assert.ok(confirmedProposal);
  assert.ok(requestedProposal);
  assert.equal(confirmedProposal.receipt_date, mrp.addDays(start, 2));
  assert.equal(requestedProposal.receipt_date, mrp.addDays(start, 4));
  const startTrace = detail.traces.find((trace) => trace.bucket_date === start);
  assert.equal(Number(startTrace.demand), 0);
  const salesElements = detail.elements.filter((element) => element.element_type === 'SALES_ORDER');
  assert.deepEqual(salesElements.map((element) => [Number(element.quantity), element.due_date]).sort(), [[3, mrp.addDays(start, 4)], [4, mrp.addDays(start, 2)]]);
});

test('firmed planned production orders keep exploding component demand in the next MRP run', async () => {
  const start = utcDate();
  const fgId = await operations.createMaster('items', { code: 'FG-FIRM', name: '冻结计划成品', itemType: 'FINISHED', unit: '件', standardCost: 100, procurementType: 'MAKE', leadTimeDays: 1 });
  const rmId = await operations.createMaster('items', { code: 'RM-FIRM', name: '冻结计划原料', itemType: 'RAW', unit: '件', standardCost: 10, procurementType: 'PURCHASE', leadTimeDays: 0 });
  await operations.createMaster('boms', { code: 'BOM-FIRM', outputItemId: fgId, lines: [{ itemId: rmId, quantityPerUnit: 2 }] });
  await mrp.createPlannedIndependentRequirement({ itemId: fgId, warehouseId, quantity: 5, requirementDate: mrp.addDays(start, 4), remark: '冻结生产需求' });

  const run1 = await mrp.runMrp({ horizonDays: 10, warehouseId, startDate: start, scopeItems: [fgId, rmId] });
  const detail1 = await mrp.getMrpRun(run1.id);
  const fgProposal = detail1.proposals.find((proposal) => Number(proposal.item_id) === Number(fgId));
  const rmProposal1 = detail1.proposals.find((proposal) => Number(proposal.item_id) === Number(rmId));
  assert.ok(fgProposal && rmProposal1);
  assert.equal(Number(fgProposal.quantity), 5);
  assert.equal(Number(rmProposal1.quantity), 10);
  assert.equal(fgProposal.release_date, mrp.addDays(start, 3));

  await mrp.firmProposal(Number(fgProposal.id));
  const run2 = await mrp.runMrp({ horizonDays: 10, warehouseId, startDate: start, scopeItems: [fgId, rmId] });
  const detail2 = await mrp.getMrpRun(run2.id);
  const fgProposals2 = detail2.proposals.filter((proposal) => Number(proposal.item_id) === Number(fgId));
  const rmProposals2 = detail2.proposals.filter((proposal) => Number(proposal.item_id) === Number(rmId));
  assert.equal(fgProposals2.length, 0);
  assert.equal(rmProposals2.length, 1);
  assert.equal(Number(rmProposals2[0].quantity), 10);
  assert.equal(rmProposals2[0].receipt_date, mrp.addDays(start, 3));
  const firmComponentElement = detail2.elements.find((element) => element.element_type === 'DEPENDENT_DEMAND' && element.source_type === 'MRP_FIRM_PROPOSAL' && Number(element.item_id) === Number(rmId));
  assert.ok(firmComponentElement);
  assert.equal(Number(firmComponentElement.quantity), 10);
  assert.equal(Number(firmComponentElement.source_id), Number(fgProposal.id));
  const rmTrace = detail2.traces.find((trace) => Number(trace.item_id) === Number(rmId) && trace.bucket_date === mrp.addDays(start, 3));
  assert.equal(Number(rmTrace.demand), 10);
  assert.equal(Number(rmTrace.shortage), 10);
  const oldRmProposal = (await db.query('SELECT status FROM mrp_proposals WHERE id=?', [rmProposal1.id])).rows[0];
  assert.equal(oldRmProposal.status, 'OBSOLETE');
});

test('BOM master data rejects indirect cycles', async () => {
  const semiA = await operations.createMaster('items', { code: 'SEMI-CYC-A', name: '循环半成品A', itemType: 'SEMI', unit: '件', standardCost: 1 });
  const semiB = await operations.createMaster('items', { code: 'SEMI-CYC-B', name: '循环半成品B', itemType: 'SEMI', unit: '件', standardCost: 1 });
  await operations.createMaster('boms', { code: 'BOM-CYC-A', outputItemId: semiA, lines: [{ itemId: semiB, quantityPerUnit: 1 }] });
  await assert.rejects(
    operations.createMaster('boms', { code: 'BOM-CYC-B', outputItemId: semiB, lines: [{ itemId: semiA, quantityPerUnit: 1 }] }),
    /循环引用/,
  );
});
