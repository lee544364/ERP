import express from 'express';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeDatabase, db, dbClient, initializeDatabase } from './db.js';
import { AppError, asyncRoute, errorHandler, fail } from './errors.js';
import { currentPeriod, moneyFromCents, utcDate } from './accounting.js';
import { getInventory } from './inventory.js';
import { adjustInventory, completeProductionOrder, confirmProductionActivity, createMaster, createProductionOrder, createPurchaseOrder, createSalesOrder, deliverSalesOrder, invoiceSalesOrder, issueProductionOrder, listMasters, receivePurchaseOrder, shipSalesOrder } from './operations.js';
import { applyUnappliedCash, closeAccountingPeriod, createManualVoucher, createCashDocument, createCostCenter, createInternalOrder, createWorkCenter, getAccountLedger, getCostAnalysis, getPeriodCloseRuns, getTrialBalance, listAccounts, listCostCenters, listSubledgerItems, listUnappliedCash, listWorkCenters, openNextPeriod, refundUnappliedCash, runPeriodClose } from './finance.js';
import { masterSchemas, orderSchemas, parse } from './validation.js';
import { createInspectionPlan, decideInspectionLot, getInspectionLot, listInspectionLots, listInspectionPlans, listNonconformances, recordInspectionResult, reviewInspectionResults, updateNonconformance, verifyNonconformance, closeNonconformance, createCapa, listCapas, addCapaAction, completeCapaAction, verifyCapa, closeCapa } from './quality.js';
import { cancelPlannedIndependentRequirement, convertProposal, createPlannedIndependentRequirement, firmProposal, getMrpRun, listMrpProposals, listMrpRuns, listPlannedIndependentRequirements, runMrp, unfirmProposal } from './mrp.js';
import { approveRequisition, convertRequisitionToPurchaseOrder, createPurchaseRequisition, listRequisitions, rejectRequisition } from './procurement.js';
import { addQuote, approvePurchaseInvoiceHold, awardQuote, createContract, createPurchaseInvoice, createPurchaseOrderFromContract, createRfq, invoicePurchaseOrder, listContracts, listPurchaseInvoiceHolds, listPurchaseInvoices, listPurchaseOrderLines, listRfqs, rejectPurchaseInvoiceHold } from './purchasing.js';
import { createSalesCreditMemo, createSalesPriceCondition, createSalesReturn, getAtp, getCreditOverview, listCreditMemos, listSalesOrderLines, listSalesPriceConditions, listSalesReturns, releaseCreditHold } from './sales.js';

await initializeDatabase();

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

function idParam(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) fail(400, 'INVALID_ID', '记录编号无效');
  return id;
}

app.get('/api/health', asyncRoute(async (_request, response) => {
  await db.query('SELECT 1 AS ok');
  response.json({ code: 'OK', data: { status: 'ok', database: dbClient } });
}));

app.get('/api/dictionaries/:type', asyncRoute(async (request, response) => {
  const result = await db.query('SELECT code, name FROM dictionary_items WHERE type_code=? ORDER BY sort_order, code', [request.params.type]);
  response.json({ code: 'OK', data: result.rows });
}));

app.get('/api/masters/:name', asyncRoute(async (request, response) => {
  response.json({ code: 'OK', data: await listMasters(request.params.name) });
}));

app.post('/api/masters/:name', asyncRoute(async (request, response) => {
  const schemaKey = { items: 'item', customers: 'customer', suppliers: 'supplier', warehouses: 'warehouse', boms: 'bom' }[request.params.name];
  if (!schemaKey) fail(404, 'RESOURCE_NOT_FOUND', '主数据类型不存在');
  const input = parse(masterSchemas[schemaKey], request.body);
  const id = await createMaster(request.params.name, input);
  response.status(201).json({ code: 'CREATED', data: { id } });
}));

app.get('/api/inventory', asyncRoute(async (_request, response) => {
  response.json({ code: 'OK', data: await getInventory() });
}));

app.post('/api/inventory/adjustments', asyncRoute(async (request, response) => {
  const input = parse(orderSchemas.adjustment, request.body);
  const data = await adjustInventory(input);
  response.status(201).json({ code: 'CREATED', data });
}));

app.get('/api/orders/:type', asyncRoute(async (request, response) => {
  const config = {
    purchase: { table: 'purchase_orders', party: 'suppliers', partyField: 'supplier_id', name: 'supplier_name', line: 'purchase_order_lines', qty: 'received_quantity' },
    sales: { table: 'sales_orders', party: 'customers', partyField: 'customer_id', name: 'customer_name', line: 'sales_order_lines', qty: 'shipped_quantity' },
    production: { table: 'production_orders', party: 'items', partyField: 'output_item_id', name: 'item_name', line: null, qty: null },
  }[request.params.type];
  if (!config) fail(404, 'RESOURCE_NOT_FOUND', '订单类型不存在');
  let query;
  if (config.line) {
    query = `SELECT o.*, p.name AS ${config.name}, w.name AS warehouse_name, COUNT(l.id) AS line_count,
      SUM(l.ordered_quantity) AS order_quantity, SUM(l.${config.qty}) AS completed_quantity${request.params.type === 'sales' ? ', MIN(COALESCE(l.confirmed_date, l.requested_date, o.order_date)) AS delivery_date' : ''}
      FROM ${config.table} o JOIN ${config.party} p ON p.id=o.${config.partyField} JOIN warehouses w ON w.id=o.warehouse_id
      LEFT JOIN ${config.line} l ON l.order_id=o.id GROUP BY o.id ORDER BY o.id DESC LIMIT 200`;
  } else {
    query = `SELECT o.*, i.name AS ${config.name}, w.name AS warehouse_name FROM ${config.table} o JOIN items i ON i.id=o.output_item_id JOIN warehouses w ON w.id=o.warehouse_id ORDER BY o.id DESC LIMIT 200`;
  }
  response.json({ code: 'OK', data: (await db.query(query)).rows });
}));

app.post('/api/orders/purchase', asyncRoute(async (request, response) => {
  const data = parse(orderSchemas.purchase, request.body);
  response.status(201).json({ code: 'CREATED', data: { id: await createPurchaseOrder(data) } });
}));
app.post('/api/orders/purchase/:id/receive', asyncRoute(async (request, response) => {
  const input = parse(orderSchemas.execution, request.body ?? {});
  response.json({ code: 'OK', data: await receivePurchaseOrder(idParam(request.params.id), input?.lines, { date: input?.date }) });
}));
app.post('/api/orders/purchase/:id/invoice', asyncRoute(async (request, response) => { const input = parse(orderSchemas.execution, request.body ?? {}); response.json({ code: 'OK', data: await invoicePurchaseOrder(idParam(request.params.id), input?.lines) }); }));
app.get('/api/orders/purchase/:id/lines', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listPurchaseOrderLines(idParam(request.params.id)) })));
app.post('/api/orders/sales', asyncRoute(async (request, response) => {
  const data = parse(orderSchemas.sales, request.body);
  response.status(201).json({ code: 'CREATED', data: { id: await createSalesOrder(data) } });
}));
app.post('/api/orders/sales/:id/ship', asyncRoute(async (request, response) => {
  response.json({ code: 'OK', data: await shipSalesOrder(idParam(request.params.id)) });
}));
app.post('/api/orders/sales/:id/deliver', asyncRoute(async (request, response) => { const input = parse(orderSchemas.execution, request.body ?? {}); response.json({ code: 'OK', data: await deliverSalesOrder(idParam(request.params.id), input?.lines) }); }));
app.post('/api/orders/sales/:id/invoice', asyncRoute(async (request, response) => { const input = parse(orderSchemas.execution, request.body ?? {}); response.json({ code: 'OK', data: await invoiceSalesOrder(idParam(request.params.id), input?.lines) }); }));
app.post('/api/orders/production', asyncRoute(async (request, response) => {
  const data = parse(orderSchemas.production, request.body);
  response.status(201).json({ code: 'CREATED', data: { id: await createProductionOrder(data) } });
}));
app.post('/api/orders/production/:id/issue', asyncRoute(async (request, response) => {
  response.json({ code: 'OK', data: await issueProductionOrder(idParam(request.params.id)) });
}));
app.post('/api/orders/production/:id/confirm', asyncRoute(async (request, response) => { const input = parse(orderSchemas.confirmation, request.body); response.json({ code: 'OK', data: await confirmProductionActivity(idParam(request.params.id), input) }); }));
app.post('/api/orders/production/:id/complete', asyncRoute(async (request, response) => {
  const input = parse(orderSchemas.productionComplete, request.body ?? {}) ?? {};
  response.json({ code: 'OK', data: await completeProductionOrder(idParam(request.params.id), { date: input.date }) });
}));

app.get('/api/finance/accounts', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listAccounts(String(request.query.period ?? utcDate().slice(0,7))) })));
app.get('/api/finance/trial-balance', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getTrialBalance(String(request.query.period ?? utcDate().slice(0,7))) })));
app.get('/api/finance/ledger/:accountCode', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getAccountLedger(request.params.accountCode, String(request.query.period ?? utcDate().slice(0,7))) })));
app.get('/api/finance/subledger', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listSubledgerItems({ partyType: request.query.partyType, status: request.query.status }) })));
app.post('/api/finance/vouchers', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createManualVoucher(parse(orderSchemas.manualVoucher, request.body)) })));
app.post('/api/finance/cash-documents', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createCashDocument(parse(orderSchemas.cashDocument, request.body)) })));
app.get('/api/finance/unapplied-cash', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listUnappliedCash() })));
app.post('/api/finance/cash-documents/:id/apply', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await applyUnappliedCash(idParam(request.params.id), parse(orderSchemas.cashApplication, request.body)) })));
app.post('/api/finance/cash-documents/:id/refund', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await refundUnappliedCash(idParam(request.params.id), parse(orderSchemas.cashRefund, request.body)) })));
app.get('/api/finance/cost-centers', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listCostCenters() })));
app.post('/api/finance/cost-centers', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: { id: await createCostCenter(parse(orderSchemas.costCenter, request.body)) } })));
app.get('/api/finance/work-centers', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listWorkCenters(request.query.itemId ? idParam(request.query.itemId) : null) })));
app.post('/api/finance/work-centers', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: { id: await createWorkCenter(parse(orderSchemas.workCenter, request.body)) } })));
app.post('/api/finance/internal-orders', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: { id: await createInternalOrder(parse(orderSchemas.internalOrder, request.body)) } })));
app.get('/api/finance/cost-analysis', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getCostAnalysis(String(request.query.period ?? utcDate().slice(0,7))) })));
app.get('/api/finance/period-close/runs', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await getPeriodCloseRuns() })));
app.post('/api/finance/period-close/:period/run', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await runPeriodClose(request.params.period) })));
app.post('/api/finance/period-close/:period/close', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await closeAccountingPeriod(request.params.period) })));
app.post('/api/finance/period-close/open-next', asyncRoute(async (_request, response) => response.status(201).json({ code: 'CREATED', data: await openNextPeriod() })));

app.get('/api/vouchers', asyncRoute(async (request, response) => {
  const requestedLimit = Number(request.query.limit ?? 50);
  if (!Number.isInteger(requestedLimit) || requestedLimit < 1) fail(400, 'INVALID_LIMIT', '查询数量必须为正整数');
  const limit = Math.min(requestedLimit, 200);
  const result = await db.query(`SELECT v.id, v.voucher_no, v.voucher_date, v.summary, v.status, e.event_type, e.source_type, e.source_id,
    COALESCE(SUM(vl.debit_cents), 0) AS debit_cents
    FROM vouchers v JOIN accounting_events e ON e.id=v.event_id LEFT JOIN voucher_lines vl ON vl.voucher_id=v.id
    GROUP BY v.id ORDER BY v.id DESC LIMIT ${Math.trunc(limit)}`);
  response.json({ code: 'OK', data: result.rows.map((row) => ({ ...row, amount: moneyFromCents(row.debit_cents) })) });
}));

app.get('/api/vouchers/:id', asyncRoute(async (request, response) => {
  const id = idParam(request.params.id);
  const result = await db.query(`SELECT v.*, e.event_type, e.source_type, e.source_id FROM vouchers v JOIN accounting_events e ON e.id=v.event_id WHERE v.id=?`, [id]);
  if (!result.rows.length) fail(404, 'VOUCHER_NOT_FOUND', '凭证不存在');
  const lines = await db.query('SELECT * FROM voucher_lines WHERE voucher_id=? ORDER BY line_no', [id]);
  response.json({ code: 'OK', data: { ...result.rows[0], lines: lines.rows.map((line) => ({ ...line, debit: moneyFromCents(line.debit_cents), credit: moneyFromCents(line.credit_cents) })) } });
}));

app.get('/api/dashboard', asyncRoute(async (_request, response) => {
  const [inventory, orders, vouchers, period, recent] = await Promise.all([
    db.query('SELECT COUNT(*) AS item_count, COALESCE(SUM(quantity), 0) AS quantity, COALESCE(SUM(quantity * average_cost_cents), 0) AS value_cents FROM inventory_balances'),
    db.query(`SELECT (SELECT COUNT(*) FROM purchase_orders WHERE status IN ('OPEN','PARTIAL')) AS purchase_open,
      (SELECT COUNT(*) FROM sales_orders WHERE status IN ('OPEN','PARTIAL')) AS sales_open,
      (SELECT COUNT(*) FROM production_orders WHERE status IN ('OPEN','IN_PROGRESS')) AS production_open`),
    db.query('SELECT COUNT(*) AS count, COALESCE(SUM(vl.debit_cents), 0) AS amount_cents FROM vouchers v JOIN voucher_lines vl ON vl.voucher_id=v.id WHERE v.voucher_date=?', [utcDate()]),
    currentPeriod(),
    db.query(`SELECT v.id, v.voucher_no, v.voucher_date, v.summary, v.status, e.event_type FROM vouchers v JOIN accounting_events e ON e.id=v.event_id ORDER BY v.id DESC LIMIT 5`),
  ]);
  response.json({ code: 'OK', data: { inventory: inventory.rows[0], openOrders: orders.rows[0], todayVouchers: vouchers.rows[0], period, recentVouchers: recent.rows } });
}));

// Quality management (QM)
app.get('/api/quality/inspection-plans', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listInspectionPlans() })));
app.post('/api/quality/inspection-plans', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createInspectionPlan(parse(orderSchemas.inspectionPlan, request.body)) })));
app.get('/api/quality/inspection-lots', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listInspectionLots({ status: request.query.status }) })));
app.get('/api/quality/inspection-lots/:id', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getInspectionLot(idParam(request.params.id)) })));
app.post('/api/quality/inspection-lots/:id/results', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await recordInspectionResult(idParam(request.params.id), parse(orderSchemas.inspectionResult, request.body)) })));
app.post('/api/quality/inspection-lots/:id/review', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await reviewInspectionResults(idParam(request.params.id), parse(orderSchemas.inspectionReview, request.body)) })));
app.post('/api/quality/inspection-lots/:id/decision', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await decideInspectionLot(idParam(request.params.id), parse(orderSchemas.inspectionDecision, request.body)) })));
app.get('/api/quality/nonconformances', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listNonconformances() })));
app.post('/api/quality/nonconformances/:id/update', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await updateNonconformance(idParam(request.params.id), parse(orderSchemas.ncrUpdate, request.body)) })));
app.post('/api/quality/nonconformances/:id/verify', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await verifyNonconformance(idParam(request.params.id), parse(orderSchemas.ncrVerify, request.body)) })));
app.post('/api/quality/nonconformances/:id/close', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await closeNonconformance(idParam(request.params.id), parse(orderSchemas.ncrClose, request.body ?? {}) ?? {}) })));
app.get('/api/quality/capas', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listCapas({
  ncrId: request.query.ncrId ? idParam(request.query.ncrId) : undefined,
  status: request.query.status ? String(request.query.status) : undefined,
}) })));
app.post('/api/quality/capas', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createCapa(parse(orderSchemas.capa, request.body)) })));
app.post('/api/quality/capas/:id/actions', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await addCapaAction(idParam(request.params.id), parse(orderSchemas.capaAction, request.body)) })));
app.post('/api/quality/capas/:id/verify', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await verifyCapa(idParam(request.params.id), parse(orderSchemas.capaVerify, request.body)) })));
app.post('/api/quality/capas/:id/close', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await closeCapa(idParam(request.params.id), parse(orderSchemas.capaClose, request.body ?? {}) ?? {}) })));
app.post('/api/quality/capa-actions/:id/complete', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await completeCapaAction(idParam(request.params.id), parse(orderSchemas.capaActionDone, request.body)) })));

// Material requirements planning (MRP)
app.get('/api/mrp/runs', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listMrpRuns() })));
app.post('/api/mrp/runs', asyncRoute(async (request, response) => {
  const input = parse(orderSchemas.mrpRun, request.body ?? {});
  const horizonDays = input.horizonDays ?? 30;
  const data = await runMrp({ horizonDays, warehouseId: input.warehouseId ?? null, startDate: input.startDate ?? null });
  response.status(201).json({ code: 'CREATED', data });
}));
app.get('/api/mrp/runs/:id', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getMrpRun(idParam(request.params.id)) })));
app.get('/api/mrp/proposals', asyncRoute(async (request, response) => {
  const query = {};
  if (request.query.runId) query.runId = idParam(request.query.runId);
  if (request.query.status) query.status = String(request.query.status);
  response.json({ code: 'OK', data: await listMrpProposals(query) });
}));
app.post('/api/mrp/proposals/:id/firm', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await firmProposal(idParam(request.params.id)) })));
app.post('/api/mrp/proposals/:id/unfirm', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await unfirmProposal(idParam(request.params.id)) })));
app.post('/api/mrp/proposals/:id/convert', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await convertProposal(idParam(request.params.id)) })));
app.get('/api/mrp/pirs', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listPlannedIndependentRequirements() })));
app.post('/api/mrp/pirs', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createPlannedIndependentRequirement(parse(orderSchemas.plannedIndependentRequirement, request.body)) })));
app.post('/api/mrp/pirs/:id/cancel', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await cancelPlannedIndependentRequirement(idParam(request.params.id)) })));

// Procurement requisitions
app.get('/api/procurement/requisitions', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listRequisitions({ status: request.query.status, approvalStatus: request.query.approvalStatus }) })));
app.post('/api/procurement/requisitions', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createPurchaseRequisition(parse(orderSchemas.purchaseRequisition, request.body)) })));
app.post('/api/procurement/requisitions/:id/approve', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await approveRequisition(idParam(request.params.id), parse(orderSchemas.requisitionApprove, request.body ?? {}) ?? {}) })));
app.post('/api/procurement/requisitions/:id/reject', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await rejectRequisition(idParam(request.params.id), parse(orderSchemas.requisitionReject, request.body ?? {}) ?? {}) })));
app.post('/api/procurement/requisitions/:id/convert', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await convertRequisitionToPurchaseOrder(idParam(request.params.id), parse(orderSchemas.requisitionConvert, request.body)) })));

// Purchasing: invoices, holds, RFQ, contracts
app.get('/api/purchasing/invoices', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listPurchaseInvoices() })));
app.post('/api/purchasing/invoices', asyncRoute(async (request, response) => {
  const data = await createPurchaseInvoice(parse(orderSchemas.purchaseInvoice, request.body));
  response.status(data.status === 'POSTED' ? 201 : 200).json({ code: data.status === 'POSTED' ? 'CREATED' : 'FROZEN', data });
}));
app.get('/api/purchasing/invoice-holds', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listPurchaseInvoiceHolds({ status: request.query.status }) })));
app.post('/api/purchasing/invoice-holds/:id/approve', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await approvePurchaseInvoiceHold(idParam(request.params.id), parse(orderSchemas.invoiceHoldDecision, request.body ?? {}) ?? {}) })));
app.post('/api/purchasing/invoice-holds/:id/reject', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await rejectPurchaseInvoiceHold(idParam(request.params.id), parse(orderSchemas.invoiceHoldDecision, request.body ?? {}) ?? {}) })));
app.get('/api/purchasing/rfqs', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listRfqs() })));
app.post('/api/purchasing/rfqs', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createRfq(parse(orderSchemas.rfq, request.body)) })));
app.post('/api/purchasing/rfqs/:id/quotes', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await addQuote(idParam(request.params.id), parse(orderSchemas.quote, request.body)) })));
app.post('/api/purchasing/rfqs/:id/award', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await awardQuote(idParam(request.params.id), parse(orderSchemas.award, request.body)) })));
app.get('/api/purchasing/contracts', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listContracts() })));
app.post('/api/purchasing/contracts', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createContract(parse(orderSchemas.contract, request.body)) })));
app.post('/api/purchasing/contracts/:id/orders', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createPurchaseOrderFromContract(idParam(request.params.id), parse(orderSchemas.contractOrder, request.body)) })));

// Sales: ATP, credit, pricing, returns, credit memos
app.get('/api/sales/atp', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getAtp({
  itemId: idParam(request.query.itemId), warehouseId: idParam(request.query.warehouseId),
  date: request.query.date ? String(request.query.date) : null,
  horizonDays: request.query.horizonDays === undefined ? 30 : Math.min(90, Math.max(1, idParam(request.query.horizonDays))),
}) })));
app.get('/api/sales/credit/:customerId', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getCreditOverview(idParam(request.params.customerId)) })));
app.post('/api/orders/sales/:id/release-credit', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await releaseCreditHold(idParam(request.params.id), parse(orderSchemas.creditRelease, request.body ?? {}) ?? {}) })));
app.get('/api/orders/sales/:id/lines', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listSalesOrderLines(idParam(request.params.id)) })));
app.get('/api/sales/price-conditions', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listSalesPriceConditions() })));
app.post('/api/sales/price-conditions', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createSalesPriceCondition(parse(orderSchemas.priceCondition, request.body)) })));
app.get('/api/sales/returns', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listSalesReturns() })));
app.post('/api/sales/returns', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createSalesReturn(parse(orderSchemas.salesReturn, request.body)) })));
app.post('/api/sales/returns/:id/credit-memo', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createSalesCreditMemo(idParam(request.params.id), parse(orderSchemas.creditMemo, request.body ?? {}) ?? {}) })));
app.get('/api/sales/credit-memos', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listCreditMemos() })));

const frontendDist = resolve(dirname(fileURLToPath(import.meta.url)), '../../frontend/dist');
if (existsSync(join(frontendDist, 'index.html'))) {
  app.use(express.static(frontendDist));
  app.use((request, response, next) => {
    if (request.method === 'GET' && !request.path.startsWith('/api')) return response.sendFile(join(frontendDist, 'index.html'));
    return next();
  });
}

app.use((_request, _response, next) => next(new AppError(404, 'ROUTE_NOT_FOUND', '接口不存在')));
app.use(errorHandler);

const port = Number(process.env.PORT ?? 3001);
const host = process.env.HOST ?? '127.0.0.1';
const server = app.listen(port, host, () => console.log(`ERP agent API listening at http://${host}:${port} (${dbClient})`));

async function shutdown() {
  server.close();
  await closeDatabase();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
