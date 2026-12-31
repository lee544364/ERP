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
import { cancelDemandForecast, cancelPlannedIndependentRequirement, compareMrpRuns, convertProposal, createDemandForecast, createItemGroup, createItemSource, createPlannedIndependentRequirement, firmProposal, getForecastAccuracy, getMrpRun, listDemandForecasts, listItemGroups, listItemSources, listMrpProposals, listMrpRuns, listPlannedIndependentRequirements, listWorkCalendar, runMrp, runWhatIfScenarios, setWorkCalendarDay, unfirmProposal } from './mrp.js';
import { approveRequisition, convertRequisitionToPurchaseOrder, createPurchaseRequisition, listRequisitions, rejectRequisition } from './procurement.js';
import { addQuote, approvePurchaseInvoiceHold, awardQuote, createContract, createPurchaseInvoice, createPurchaseOrderFromContract, createRfq, createSupplierClaim, createSupplierReturn, decideSupplierClaim, getSupplierPerformance, invoicePurchaseOrder, listContracts, listPurchaseInvoiceHolds, listPurchaseInvoices, listPurchaseOrderLines, listPurchaseInvoiceReversals, listRfqs, listSupplierClaims, listSupplierReturns, rejectPurchaseInvoiceHold, reverseSupplierReturnInvoice, voidPurchaseInvoiceReversal } from './purchasing.js';
import { createSalesCreditMemo, createSalesPriceCondition, createSalesReturn, getAtp, getCreditOverview, listAtpReservations, listCreditMemos, listSalesOrderLines, listSalesPriceConditions, listSalesReturns, releaseCreditHold } from './sales.js';
import {
  completeWarehouseTask, createCycleCount, createInternalTransferTask, createLocation, createPickTask, createPutawayTask, createStockTransfer, createWave, getWarehouseTask,
  listCycleCounts, listInventoryBatches, listLocations, listSerials, listStockTransfers, listWarehouseTasks, listWaves, postCycleCount, receiveStockTransfer, recordCycleCount,
  registerSerial, releaseWave, shipStockTransfer, updateSerialStatus,
} from './warehouse.js';
import { backflushProductionOrder, confirmOperation, getCapacityLoad, issueProductionMaterials, listProductionOperations, listProductionScraps, reportProductionScrap, returnProductionMaterials } from './production.js';
import { closeSubcontractOrder, createSetupMatrix, createSubcontractOrder, createSubcontractPriceTier, issueSubcontractMaterials, listSetupMatrices, listSubcontractOrders, listSubcontractPriceTiers, lockProductionOperation, receiveSubcontractOrder, returnSubcontractComponents, scheduleProductionOperations, settleSubcontractOrder } from './production-advanced.js';
import { accruePeriodTaxes, createLedgerRule, getCashFlowIndirect, getCashFlowStatement, getConsolidationReport, getEquityStatement, getFxExposure, getTaxReturn, listFxRevaluations, listLedgerRules, postTranslationReserve, runFxRevaluation, translateStatements } from './finance-advanced.js';
import { addShipmentTrackingEvent, addShipmentsToLoadPlan, consolidatePackages, createLoadPlan, dispatchLoadPlan, listLoadPlans, listPackages, listShipmentTracking, listShipments, markShipmentDelivered, packSalesOrder, settleLoadPlanFreight, shipPackage } from './packing.js';
import {
  autoApplyUnappliedCash, autoMatchBankStatement, autoSettleParty, calculateTax, cancelPaymentProposal, convertCurrency, createCurrency, createFixedAsset,
  createPaymentProposal, createPeriodAdjustment, createTaxCode, disposeFixedAsset, executePaymentProposal, exportPaymentFile, getBalanceSheet,
  getBankStatement, getCurrencyExposure, getExchangeRate, getIncomeStatement, getLedgerTrialBalance, getPaymentProposal, getStatutoryReports, getTaxSummary, impairFixedAsset, importBankStatement,
  listBankStatements, listCurrencies, listExchangeRates, listFixedAssets, listPaymentProposals, listTaxCodes, matchBankStatementLine, revalueFixedAsset, reverseFixedAssetImpairment, runDepreciation,
  setExchangeRate, submitPaymentProposal,
} from './finance-deep.js';
import {
  archiveAuditLogs, assertFieldWritePermissions, authenticateToken, createApprovalDelegation, createApprovalPolicy, createCompany, createFieldPermissionPolicy, createLedger, createOrgUnit, createRole, createUser, decideApprovalRequest, deactivateUser,
  escalateOverdueApprovals, getApprovalRequest, getOrgHierarchySummary, hasPermission, listApprovalDelegations, listApprovalPolicies, listApprovalRequests, listAuditArchives, listAuditLogs, listCompanies, listFieldPermissionPolicies, listLedgers,
  listMasterVersions, listOrgUnits, listRoles, listUsers, maskSensitiveFields, recordMasterVersion, resolveDataScope, resolveMasterVersion, resolveOrgScope, submitApprovalRequest, SYSTEM_USER, verifyAuditChain, writeAuditLog,
} from './platform.js';
import {
  createWorkOrderFromProductionOrder, createWorkOrderInspection, createWorkOrderReceipt, decideWorkOrderDisposition, dispatchOperation,
  getWorkOrderDetail, getWorkOrderWorkbench, issueWorkOrderMaterial, listWorkOrderDispositions, listWorkOrders, releaseWorkOrder,
  reportOperation, returnWorkOrderMaterial, settleWorkOrder, splitWorkOrder, transitionWorkOrder, workOrderReadiness, changeOperationStatus,
} from './work-order.js';

await initializeDatabase();

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

// ---- Authentication (API token) with default system user for local/backward-compatible usage ----
app.use((request, response, next) => {
  Promise.resolve().then(async () => {
    if (request.path === '/api/health') { request.user = SYSTEM_USER; return; }
    const authorization = request.get('authorization') ?? '';
    const bearer = authorization.toLowerCase().startsWith('bearer ') ? authorization.slice(7).trim() : null;
    const token = request.get('x-api-key') || bearer;
    request.user = token ? await authenticateToken(token) : SYSTEM_USER;
  }).then(() => next()).catch(next);
});

// ---- Audit trail for write operations (persisted before the response is sent) ----
function sanitizeForAudit(value, depth = 0) {
  if (depth > 4 || value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((entry) => sanitizeForAudit(entry, depth + 1));
  if (typeof value === 'object') {
    const result = {};
    for (const [key, entry] of Object.entries(value)) {
      if (/token|password|secret/i.test(key)) result[key] = '***';
      else if (key === 'lines' && Array.isArray(entry)) result[key] = `[${entry.length} lines]`;
      else result[key] = sanitizeForAudit(entry, depth + 1);
    }
    return result;
  }
  return value;
}

app.use((request, response, next) => {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) || !request.path.startsWith('/api/')) return next();
  const originalJson = response.json.bind(response);
  let audited = false;
  response.json = (body) => {
    if (audited) return originalJson(body);
    audited = true;
    const requestId = request.get('x-request-id') || null;
    const path = request.originalUrl.split('?')[0];
    const record = () => writeAuditLog({
      requestId, actor: request.user?.username ?? 'anonymous', actorRole: request.user?.roleCode ?? null, method: request.method, path,
      action: `${request.method} ${path}`, entityType: null, entityId: null, statusCode: response.statusCode,
      detail: body && typeof body === 'object' ? sanitizeForAudit(body) : null,
    }).catch(() => {});
    record().finally(() => originalJson(body));
    return response;
  };
  next();
});

// 工单权限细分：查看 production:read / 创建拆分 production:write / 下达 production:release /
// 现场执行（派工、开始、报工、领退料、完工入库） production:execute / 质量处置 production:quality / 结案 production:close
function workOrderPermission(read, path) {
  if (read) return 'production:read';
  if (path === '/api/work-orders' || path.endsWith('/split')) return 'production:write';
  if (path.endsWith('/release')) return 'production:release';
  if (path.endsWith('/inspections') || path.endsWith('/dispositions')) return 'production:quality';
  if (path.endsWith('/close')) return 'production:close';
  return 'production:execute';
}

function requiredPermissionFor(method, path) {
  const read = method === 'GET';
  if (path.startsWith('/api/work-orders')) return workOrderPermission(read, path);
  if (path.startsWith('/api/warehouse')) return read ? 'warehouse:read' : 'warehouse:write';
  if (path.startsWith('/api/production')) return read ? 'production:read' : 'production:write';
  if (path.startsWith('/api/quality')) return read ? 'quality:read' : 'quality:write';
  if (path.startsWith('/api/mrp')) return read ? 'mrp:read' : 'mrp:write';
  if (path.startsWith('/api/procurement') || path.startsWith('/api/purchasing')) return read ? 'purchasing:read' : 'purchasing:write';
  if (path.startsWith('/api/sales') || path.startsWith('/api/orders/sales')) return read ? 'sales:read' : 'sales:write';
  if (path.startsWith('/api/orders/purchase')) return read ? 'purchasing:read' : 'purchasing:write';
  if (path.startsWith('/api/orders/production')) return read ? 'production:read' : 'production:write';
  if (path.startsWith('/api/inventory')) return read ? 'inventory:read' : 'inventory:write';
  if (path.startsWith('/api/finance') || path.startsWith('/api/vouchers')) return read ? 'finance:read' : 'finance:write';
  if (path.startsWith('/api/platform/approvals')) return read ? 'platform:read' : 'finance:approve';
  if (path.startsWith('/api/platform') || path.startsWith('/api/masters/versions')) return read ? 'platform:read' : 'platform:write';
  if (path.startsWith('/api/audit')) return read ? 'audit:read' : 'platform:write';
  if (path.startsWith('/api/approvals')) return read ? 'platform:read' : 'finance:approve';
  if (path.startsWith('/api/dashboard')) return 'report:read';
  if (path.startsWith('/api/masters') && !read) return 'master:write';
  return null;
}

app.use((request, response, next) => {
  if (request.user?.system) return next();
  const required = requiredPermissionFor(request.method, request.path);
  if (required && !hasPermission(request.user?.permissions, required)) {
    return next(new AppError(403, 'PERMISSION_DENIED', `当前角色 ${request.user?.roleCode ?? ''} 缺少权限：${required}`, { requiredPermission: required }));
  }
  return next();
});

function idParam(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) fail(400, 'INVALID_ID', '记录编号无效');
  return id;
}

function scopedCompanyId(request) {
  const requested = request.query.companyId ? idParam(request.query.companyId) : null;
  return resolveDataScope(request.user, requested).companyId ?? null;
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
  const scope = resolveDataScope(request.user, request.query.companyId ? idParam(request.query.companyId) : null);
  const list = await listMasters(request.params.name, { companyId: scope.companyId });
  response.json({ code: 'OK', data: await maskSensitiveFields(request.user, request.params.name, list) });
}));

app.post('/api/masters/:name', asyncRoute(async (request, response) => {
  const schemaKey = { items: 'item', customers: 'customer', suppliers: 'supplier', warehouses: 'warehouse', boms: 'bom' }[request.params.name];
  if (!schemaKey) fail(404, 'RESOURCE_NOT_FOUND', '主数据类型不存在');
  const input = parse(masterSchemas[schemaKey], request.body);
  await assertFieldWritePermissions(request.user, request.params.name, input);
  const scope = resolveDataScope(request.user, input.companyId ?? null);
  if (scope.companyId) input.companyId = scope.companyId;
  const id = await createMaster(request.params.name, input);
  response.status(201).json({ code: 'CREATED', data: { id } });
}));

app.get('/api/inventory', asyncRoute(async (request, response) => {
  const scope = resolveDataScope(request.user, request.query.companyId ? idParam(request.query.companyId) : null);
  response.json({ code: 'OK', data: await getInventory({ companyId: scope.companyId }) });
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
  // Company data scope: users bound to a single company only see orders of their own company.
  const scopedCompanyId = ['COMPANY', 'ORG'].includes(request.user?.dataScope) && request.user.companyId ? Number(request.user.companyId) : null;
  // Org data scope: ORG users only see orders belonging to their org unit and its descendants.
  const orgScope = request.user?.dataScope === 'ORG' ? await resolveOrgScope(request.user) : null;
  const orgUnitIds = orgScope ? (orgScope.orgUnitIds ?? []) : null;
  const parameters = [];
  const conditions = [];
  if (scopedCompanyId) { conditions.push('o.company_id=?'); parameters.push(scopedCompanyId); }
  if (orgUnitIds) {
    if (orgUnitIds.length) {
      conditions.push(`o.org_unit_id IN (${orgUnitIds.map(() => '?').join(',')})`);
      parameters.push(...orgUnitIds);
    } else {
      conditions.push('1=0');
    }
  }
  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  let query;
  if (config.line) {
    query = `SELECT o.*, p.name AS ${config.name}, w.name AS warehouse_name, COUNT(l.id) AS line_count,
      SUM(l.ordered_quantity) AS order_quantity, SUM(l.${config.qty}) AS completed_quantity${request.params.type === 'sales' ? ', MIN(COALESCE(l.confirmed_date, l.requested_date, o.order_date)) AS delivery_date' : ''}
      FROM ${config.table} o JOIN ${config.party} p ON p.id=o.${config.partyField} JOIN warehouses w ON w.id=o.warehouse_id
      LEFT JOIN ${config.line} l ON l.order_id=o.id ${whereClause} GROUP BY o.id ORDER BY o.id DESC LIMIT 200`;
  } else {
    query = `SELECT o.*, i.name AS ${config.name}, w.name AS warehouse_name FROM ${config.table} o JOIN items i ON i.id=o.output_item_id JOIN warehouses w ON w.id=o.warehouse_id ${whereClause} ORDER BY o.id DESC LIMIT 200`;
  }
  response.json({ code: 'OK', data: (await db.query(query, parameters)).rows });
}));

app.post('/api/orders/purchase', asyncRoute(async (request, response) => {
  const data = parse(orderSchemas.purchase, request.body);
  if (['COMPANY', 'ORG'].includes(request.user?.dataScope) && request.user.companyId) data.companyId = request.user.companyId;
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
  if (['COMPANY', 'ORG'].includes(request.user?.dataScope) && request.user.companyId) data.companyId = request.user.companyId;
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
  const data = await runMrp({
    horizonDays, warehouseId: input.warehouseId ?? null, startDate: input.startDate ?? null,
    timeFenceDays: input.timeFenceDays ?? 0, forecastConsumptionDays: input.forecastConsumptionDays ?? 7, simulate: input.simulate ?? false,
    forecastConsumptionStrategy: input.forecastConsumptionStrategy ?? 'NEAREST', forecastVersion: input.forecastVersion ?? null, finiteCapacity: input.finiteCapacity ?? false,
    capacityPriorityWeight: input.capacityPriorityWeight ?? 0, itemPriorities: input.itemPriorities ?? null, scopeOrgUnitIds: input.scopeOrgUnitIds ?? null,
  });
  response.status(201).json({ code: 'CREATED', data });
}));
app.get('/api/mrp/runs/compare', asyncRoute(async (request, response) => {
  response.json({ code: 'OK', data: await compareMrpRuns(idParam(request.query.baseRunId), idParam(request.query.compareRunId)) });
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

// ---- Warehouse execution (WM) ----
app.get('/api/warehouse/locations', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listLocations({ warehouseId: request.query.warehouseId ? idParam(request.query.warehouseId) : undefined }) })));
app.post('/api/warehouse/locations', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createLocation(parse(orderSchemas.location, request.body)) })));
app.post('/api/warehouse/tasks/putaway', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createPutawayTask(parse(orderSchemas.putawayTask, request.body)) })));
app.post('/api/warehouse/tasks/pick', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createPickTask(parse(orderSchemas.pickTask, request.body)) })));
app.post('/api/warehouse/tasks/transfer-internal', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createInternalTransferTask(parse(orderSchemas.internalTransfer, request.body)) })));
app.get('/api/warehouse/tasks', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listWarehouseTasks({
  warehouseId: request.query.warehouseId ? idParam(request.query.warehouseId) : undefined,
  status: request.query.status ? String(request.query.status) : undefined,
  taskType: request.query.taskType ? String(request.query.taskType) : undefined,
}) })));
app.get('/api/warehouse/tasks/:id', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getWarehouseTask(idParam(request.params.id)) })));
app.post('/api/warehouse/tasks/:id/complete', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await completeWarehouseTask(idParam(request.params.id), parse(orderSchemas.taskComplete, request.body ?? {}) ?? {}) })));
app.get('/api/warehouse/waves', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listWaves() })));
app.post('/api/warehouse/waves', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createWave(parse(orderSchemas.waveCreate, request.body)) })));
app.post('/api/warehouse/waves/:id/release', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await releaseWave(idParam(request.params.id)) })));
app.get('/api/warehouse/transfers', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listStockTransfers({ status: request.query.status ? String(request.query.status) : undefined }) })));
app.post('/api/warehouse/transfers', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createStockTransfer(parse(orderSchemas.stockTransfer, request.body)) })));
app.post('/api/warehouse/transfers/:id/ship', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await shipStockTransfer(idParam(request.params.id)) })));
app.post('/api/warehouse/transfers/:id/receive', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await receiveStockTransfer(idParam(request.params.id)) })));
app.get('/api/warehouse/cycle-counts', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listCycleCounts({ status: request.query.status ? String(request.query.status) : undefined }) })));
app.post('/api/warehouse/cycle-counts', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createCycleCount(parse(orderSchemas.cycleCount, request.body)) })));
app.post('/api/warehouse/cycle-counts/:id/record', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await recordCycleCount(idParam(request.params.id), parse(orderSchemas.cycleCountRecord, request.body)) })));
app.post('/api/warehouse/cycle-counts/:id/post', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await postCycleCount(idParam(request.params.id)) })));
app.get('/api/warehouse/serials', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listSerials({
  itemId: request.query.itemId ? idParam(request.query.itemId) : undefined,
  warehouseId: request.query.warehouseId ? idParam(request.query.warehouseId) : undefined,
  status: request.query.status ? String(request.query.status) : undefined,
}) })));
app.post('/api/warehouse/serials', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await registerSerial(parse(orderSchemas.serial, request.body)) })));
app.post('/api/warehouse/serials/:id/status', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await updateSerialStatus(idParam(request.params.id), parse(orderSchemas.serialStatus, request.body).status) })));
app.get('/api/warehouse/batches', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listInventoryBatches({
  itemId: request.query.itemId ? idParam(request.query.itemId) : undefined,
  warehouseId: request.query.warehouseId ? idParam(request.query.warehouseId) : undefined,
}) })));

// ---- Production shop floor control (PP) ----
app.get('/api/production/orders/:id/operations', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listProductionOperations(idParam(request.params.id)) })));
app.post('/api/production/operations/:id/confirm', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await confirmOperation(idParam(request.params.id), parse(orderSchemas.operationConfirm, request.body)) })));
app.post('/api/production/orders/:id/material-issue', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await issueProductionMaterials(idParam(request.params.id), parse(orderSchemas.materialIssue, request.body)) })));
app.post('/api/production/orders/:id/material-return', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await returnProductionMaterials(idParam(request.params.id), parse(orderSchemas.materialReturn, request.body)) })));
app.post('/api/production/orders/:id/backflush', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await backflushProductionOrder(idParam(request.params.id), parse(orderSchemas.backflush, request.body)) })));
app.post('/api/production/orders/:id/scrap', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await reportProductionScrap(idParam(request.params.id), parse(orderSchemas.productionScrap, request.body)) })));
app.get('/api/production/orders/:id/scraps', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listProductionScraps(idParam(request.params.id)) })));
app.get('/api/production/capacity', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getCapacityLoad({
  startDate: request.query.startDate ? String(request.query.startDate) : undefined,
  days: request.query.days ? Math.min(90, Math.max(1, idParam(request.query.days))) : 14,
  warehouseId: request.query.warehouseId ? idParam(request.query.warehouseId) : null,
  runId: request.query.runId ? idParam(request.query.runId) : null,
}) })));

// ---- Supplier returns from rejected inspection lots ----
app.get('/api/quality/supplier-returns', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listSupplierReturns() })));
app.post('/api/quality/supplier-returns', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createSupplierReturn(parse(orderSchemas.supplierReturn, request.body)) })));

// ---- MRP deepening: factory calendar, forecasts, capacity load ----
app.get('/api/mrp/calendar', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listWorkCalendar({ from: request.query.from ? String(request.query.from) : undefined, to: request.query.to ? String(request.query.to) : undefined }) })));
app.post('/api/mrp/calendar', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await setWorkCalendarDay(parse(orderSchemas.workCalendar, request.body)) })));
app.get('/api/mrp/forecasts', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listDemandForecasts({
  status: request.query.status ? String(request.query.status) : undefined, forecastVersion: request.query.forecastVersion ? String(request.query.forecastVersion) : undefined,
}) })));
app.post('/api/mrp/forecasts', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createDemandForecast(parse(orderSchemas.demandForecast, request.body)) })));
app.post('/api/mrp/forecasts/:id/cancel', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await cancelDemandForecast(idParam(request.params.id)) })));

// ---- ATP per-order reservations ----
app.get('/api/sales/atp-reservations', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listAtpReservations({
  salesOrderId: request.query.salesOrderId ? idParam(request.query.salesOrderId) : undefined,
  itemId: request.query.itemId ? idParam(request.query.itemId) : undefined,
  warehouseId: request.query.warehouseId ? idParam(request.query.warehouseId) : undefined,
  status: request.query.status ? String(request.query.status) : undefined,
}) })));

// ---- Finance deepening: multi-currency, tax, payment proposals, bank statements, fixed assets, reports ----
app.get('/api/finance/currencies', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listCurrencies() })));
app.post('/api/finance/currencies', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createCurrency(parse(orderSchemas.currency, request.body), request.user) })));
app.get('/api/finance/exchange-rates', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listExchangeRates({ fromCurrency: request.query.from, toCurrency: request.query.to }) })));
app.post('/api/finance/exchange-rates', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await setExchangeRate(parse(orderSchemas.exchangeRate, request.body), request.user) })));
app.get('/api/finance/exchange-rate', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getExchangeRate({
  fromCurrency: String(request.query.from ?? ''), toCurrency: String(request.query.to ?? ''), date: request.query.date ? String(request.query.date) : undefined,
}) })));
app.get('/api/finance/currency/convert', asyncRoute(async (request, response) => {
  const amount = Number(request.query.amount);
  if (!Number.isFinite(amount)) fail(400, 'INVALID_AMOUNT', '折算金额无效');
  response.json({ code: 'OK', data: await convertCurrency({ amount, fromCurrency: String(request.query.from ?? ''), toCurrency: String(request.query.to ?? ''), date: request.query.date ? String(request.query.date) : undefined }) });
}));
app.get('/api/finance/currency-exposure', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getCurrencyExposure({
  currencyCode: request.query.currencyCode ? String(request.query.currencyCode) : null, date: request.query.date ? String(request.query.date) : undefined,
}) })));
app.get('/api/finance/tax-codes', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listTaxCodes() })));
app.post('/api/finance/tax-codes', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createTaxCode(parse(orderSchemas.taxCode, request.body)) })));
app.post('/api/finance/tax/calculate', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await calculateTax(parse(orderSchemas.taxCalculation, request.body)) })));
app.get('/api/finance/tax-summary', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getTaxSummary({
  periodCode: request.query.period ? String(request.query.period) : null, from: request.query.from ? String(request.query.from) : null, to: request.query.to ? String(request.query.to) : null,
}) })));
app.get('/api/finance/payment-proposals', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listPaymentProposals({
  status: request.query.status ? String(request.query.status) : undefined, supplierId: request.query.supplierId ? idParam(request.query.supplierId) : undefined,
}) })));
app.post('/api/finance/payment-proposals', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createPaymentProposal(parse(orderSchemas.paymentProposal, request.body), request.user) })));
app.get('/api/finance/payment-proposals/:id', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getPaymentProposal(idParam(request.params.id)) })));
app.post('/api/finance/payment-proposals/:id/submit', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await submitPaymentProposal(idParam(request.params.id), request.user) })));
app.post('/api/finance/payment-proposals/:id/cancel', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await cancelPaymentProposal(idParam(request.params.id)) })));
app.post('/api/finance/payment-proposals/:id/export', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await exportPaymentFile(idParam(request.params.id)) })));
app.post('/api/finance/payment-proposals/:id/execute', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await executePaymentProposal(idParam(request.params.id), parse(orderSchemas.paymentProposalExecute, request.body ?? {}) ?? {}, request.user) })));
app.get('/api/finance/bank-statements', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listBankStatements() })));
app.post('/api/finance/bank-statements', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await importBankStatement(parse(orderSchemas.bankStatement, request.body)) })));
app.get('/api/finance/bank-statements/:id', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getBankStatement(idParam(request.params.id)) })));
app.post('/api/finance/bank-statements/:id/auto-match', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await autoMatchBankStatement(idParam(request.params.id)) })));
app.post('/api/finance/bank-statements/lines/:lineId/match', asyncRoute(async (request, response) => {
  const cashDocumentId = Number(request.body?.cashDocumentId);
  if (!Number.isSafeInteger(cashDocumentId) || cashDocumentId <= 0) fail(400, 'VALIDATION_ERROR', 'cashDocumentId 无效');
  response.json({ code: 'OK', data: await matchBankStatementLine(idParam(request.params.lineId), cashDocumentId) });
}));
app.get('/api/finance/fixed-assets', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listFixedAssets() })));
app.post('/api/finance/fixed-assets', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createFixedAsset(parse(orderSchemas.fixedAsset, request.body)) })));
app.post('/api/finance/fixed-assets/:id/dispose', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await disposeFixedAsset(idParam(request.params.id), { disposalDate: request.body?.disposalDate }) })));
app.post('/api/finance/depreciation/run', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await runDepreciation({ periodCode: request.body?.periodCode }) })));
app.get('/api/finance/reports/balance-sheet', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getBalanceSheet(String(request.query.period ?? utcDate().slice(0, 7)), { ledgerId: request.query.ledgerId ? idParam(request.query.ledgerId) : null, companyId: scopedCompanyId(request) }) })));
app.get('/api/finance/reports/income-statement', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getIncomeStatement({ periodCode: String(request.query.period ?? utcDate().slice(0, 7)), ledgerId: request.query.ledgerId ? idParam(request.query.ledgerId) : null, companyId: scopedCompanyId(request) }) })));
app.get('/api/finance/reports/trial-balance', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getLedgerTrialBalance({ periodCode: String(request.query.period ?? utcDate().slice(0, 7)), ledgerId: request.query.ledgerId ? idParam(request.query.ledgerId) : 1, companyId: scopedCompanyId(request) }) })));
app.get('/api/finance/reports/statutory', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getStatutoryReports({ periodCode: String(request.query.period ?? utcDate().slice(0, 7)), ledgerId: request.query.ledgerId ? idParam(request.query.ledgerId) : 1, companyId: scopedCompanyId(request) }) })));
app.post('/api/finance/period-adjustments', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createPeriodAdjustment(parse(orderSchemas.periodAdjustment, request.body), request.user) })));
app.post('/api/finance/cash-documents/:id/auto-apply', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await autoApplyUnappliedCash(idParam(request.params.id)) })));
app.post('/api/finance/auto-settle', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await autoSettleParty(parse(orderSchemas.autoSettle, request.body)) })));

// ---- Platform governance: RBAC, approvals, audit, company/org/ledger, master data versions ----
app.get('/api/platform/roles', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listRoles() })));
app.post('/api/platform/roles', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createRole(parse(orderSchemas.role, request.body)) })));
app.get('/api/platform/users', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listUsers() })));
app.post('/api/platform/users', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createUser(parse(orderSchemas.user, request.body)) })));
app.post('/api/platform/users/:id/deactivate', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await deactivateUser(idParam(request.params.id)) })));
app.get('/api/audit/logs', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listAuditLogs({
  actor: request.query.actor ? String(request.query.actor) : undefined, method: request.query.method ? String(request.query.method) : undefined,
  pathPrefix: request.query.pathPrefix ? String(request.query.pathPrefix) : undefined, entityType: request.query.entityType ? String(request.query.entityType) : undefined,
  limit: request.query.limit ? idParam(request.query.limit) : 100,
}) })));
app.get('/api/platform/approvals', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listApprovalRequests({
  status: request.query.status ? String(request.query.status) : undefined,
  referenceType: request.query.referenceType ? String(request.query.referenceType) : undefined,
  referenceId: request.query.referenceId ? idParam(request.query.referenceId) : undefined,
}) })));
app.post('/api/platform/approvals', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await submitApprovalRequest(parse(orderSchemas.approvalSubmit, request.body), request.user) })));
app.get('/api/platform/approvals/:id', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getApprovalRequest(idParam(request.params.id)) })));
app.post('/api/platform/approvals/:id/decision', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await decideApprovalRequest(idParam(request.params.id), parse(orderSchemas.approvalDecision, request.body), request.user) })));
app.get('/api/platform/companies', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listCompanies() })));
app.post('/api/platform/companies', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createCompany(parse(orderSchemas.company, request.body)) })));
app.get('/api/platform/org-units', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listOrgUnits({ companyId: request.query.companyId ? idParam(request.query.companyId) : undefined }) })));
app.post('/api/platform/org-units', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createOrgUnit(parse(orderSchemas.orgUnit, request.body)) })));
app.get('/api/platform/ledgers', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listLedgers() })));
app.post('/api/platform/ledgers', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createLedger(parse(orderSchemas.ledger, request.body)) })));
app.get('/api/platform/master-versions', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listMasterVersions({
  entityType: request.query.entityType ? String(request.query.entityType) : undefined, entityId: request.query.entityId ? idParam(request.query.entityId) : undefined,
}) })));
app.post('/api/platform/master-versions', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await recordMasterVersion(parse(orderSchemas.masterVersion, request.body), request.user) })));
app.get('/api/platform/master-versions/resolve', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await resolveMasterVersion({
  entityType: String(request.query.entityType ?? ''), entityId: idParam(request.query.entityId), date: String(request.query.date ?? utcDate()),
}) })));

// ---- v0.7.0: finance deepening II, approval matrix, subcontracting, scheduling, packing and MRP multi-source ----
app.get('/api/finance/reports/cash-flow', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getCashFlowStatement({
  periodCode: String(request.query.period ?? request.query.periodCode ?? utcDate().slice(0, 7)), ledgerId: request.query.ledgerId ? idParam(request.query.ledgerId) : null, companyId: scopedCompanyId(request),
}) })));
app.get('/api/finance/reports/cash-flow-indirect', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getCashFlowIndirect({
  periodCode: String(request.query.period ?? request.query.periodCode ?? utcDate().slice(0, 7)), ledgerId: request.query.ledgerId ? idParam(request.query.ledgerId) : null, companyId: scopedCompanyId(request),
}) })));
app.get('/api/finance/reports/equity', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getEquityStatement({
  periodCode: String(request.query.period ?? request.query.periodCode ?? utcDate().slice(0, 7)), ledgerId: request.query.ledgerId ? idParam(request.query.ledgerId) : null, companyId: scopedCompanyId(request),
}) })));
app.get('/api/finance/tax/return', asyncRoute(async (request, response) => {
  let taxAdjustments = {};
  if (request.query.taxAdjustments) {
    try {
      const parsed = JSON.parse(String(request.query.taxAdjustments));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) taxAdjustments = parsed;
    } catch {
      fail(400, 'INVALID_TAX_ADJUSTMENT', '纳税调整参数格式无效');
    }
  }
  response.json({ code: 'OK', data: await getTaxReturn({ periodCode: String(request.query.period ?? request.query.periodCode ?? utcDate().slice(0, 7)), taxAdjustments }) });
}));
app.get('/api/finance/fx-revaluations', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listFxRevaluations({ periodCode: request.query.period ? String(request.query.period) : undefined }) })));
app.post('/api/finance/fx-revaluations', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await runFxRevaluation(parse(orderSchemas.fxRevaluation, request.body ?? {}) ?? {}, request.user) })));
app.get('/api/finance/ledger-rules', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listLedgerRules() })));
app.post('/api/finance/ledger-rules', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createLedgerRule(parse(orderSchemas.ledgerRule, request.body)) })));
app.get('/api/platform/approval-policies', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listApprovalPolicies({ requestType: request.query.requestType ? String(request.query.requestType) : undefined }) })));
app.post('/api/platform/approval-policies', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createApprovalPolicy(parse(orderSchemas.approvalPolicy, request.body)) })));
app.post('/api/production/schedule', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await scheduleProductionOperations(parse(orderSchemas.productionSchedule, request.body ?? {}) ?? {}) })));
app.get('/api/production/subcontract-orders', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listSubcontractOrders() })));
app.post('/api/production/subcontract-orders', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createSubcontractOrder(parse(orderSchemas.subcontractOrder, request.body)) })));
app.post('/api/production/subcontract-orders/:id/issue-materials', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await issueSubcontractMaterials(idParam(request.params.id)) })));
app.post('/api/production/subcontract-orders/:id/receive', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await receiveSubcontractOrder(idParam(request.params.id), parse(orderSchemas.subcontractReceive, request.body)) })));
app.get('/api/warehouse/packages', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listPackages({ salesOrderId: request.query.salesOrderId ? idParam(request.query.salesOrderId) : undefined }) })));
app.post('/api/warehouse/packages', asyncRoute(async (request, response) => {
  const input = parse(orderSchemas.packOrder, request.body);
  response.status(201).json({ code: 'CREATED', data: await packSalesOrder(input.salesOrderId, input.lines ?? null) });
}));
app.post('/api/warehouse/packages/:id/ship', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await shipPackage(idParam(request.params.id), parse(orderSchemas.shipmentDelivery, request.body ?? {}) ?? {}) })));
app.post('/api/quality/supplier-returns/:id/reverse', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await reverseSupplierReturnInvoice(idParam(request.params.id), parse(orderSchemas.supplierReturnReversal, request.body ?? {}) ?? {}) })));
app.get('/api/quality/purchase-invoice-reversals', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listPurchaseInvoiceReversals() })));
app.get('/api/mrp/item-sources', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listItemSources({
  itemId: request.query.itemId ? idParam(request.query.itemId) : undefined, warehouseId: request.query.warehouseId ? idParam(request.query.warehouseId) : undefined,
}) })));
app.post('/api/mrp/item-sources', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createItemSource(parse(orderSchemas.itemSource, request.body)) })));

// ---- v0.8.0: warehouse shipments, production scheduling/subcontracting, purchasing, finance, platform, MRP ----
app.get('/api/warehouse/shipments', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listShipments({
  packageId: request.query.packageId ? idParam(request.query.packageId) : undefined, status: request.query.status ? String(request.query.status) : undefined,
}) })));
app.post('/api/warehouse/shipments/:id/deliver', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await markShipmentDelivered(idParam(request.params.id)) })));
app.post('/api/production/operations/:id/lock', asyncRoute(async (request, response) => {
  const input = parse(orderSchemas.operationLock, request.body ?? {}) ?? {};
  response.json({ code: 'OK', data: await lockProductionOperation(idParam(request.params.id), input.locked ?? true) });
}));
app.post('/api/production/subcontract-orders/:id/return', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await returnSubcontractComponents(idParam(request.params.id), parse(orderSchemas.subcontractReturn, request.body)) })));
app.post('/api/production/subcontract-orders/:id/close', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await closeSubcontractOrder(idParam(request.params.id)) })));
app.post('/api/production/subcontract-orders/:id/settle', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await settleSubcontractOrder(idParam(request.params.id)) })));
app.get('/api/quality/supplier-performance', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getSupplierPerformance({
  from: request.query.from ? String(request.query.from) : null, to: request.query.to ? String(request.query.to) : null,
  autoSuspend: request.query.autoSuspend === 'true' || request.query.autoSuspend === '1',
}) })));
app.post('/api/finance/fixed-assets/:id/revalue', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await revalueFixedAsset(idParam(request.params.id), parse(orderSchemas.assetRevaluation, request.body)) })));
app.post('/api/finance/fixed-assets/:id/impair', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await impairFixedAsset(idParam(request.params.id), parse(orderSchemas.assetImpairment, request.body)) })));
app.post('/api/finance/taxes/accrue', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await accruePeriodTaxes(parse(orderSchemas.taxAccrual, request.body ?? {}) ?? {}) })));
app.post('/api/finance/translation-reserve', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await postTranslationReserve(parse(orderSchemas.translationReserve, request.body ?? {}) ?? {}) })));
app.get('/api/finance/reports/consolidation', asyncRoute(async (request, response) => {
  const scoped = scopedCompanyId(request);
  const companyIds = request.query.companyIds ? String(request.query.companyIds).split(',').map((value) => idParam(value.trim())) : (scoped ? [scoped] : null);
  const ledgerIds = request.query.ledgerIds ? String(request.query.ledgerIds).split(',').map((value) => idParam(value.trim())) : null;
  const cents = (value) => (value === undefined || value === null || value === '' ? 0 : Math.round(Number(value) * 100));
  const eliminations = {
    intercompanyReceivablesCents: cents(request.query.eliminateReceivables),
    intercompanyPayablesCents: cents(request.query.eliminatePayables),
    intercompanyRevenueCents: cents(request.query.eliminateRevenue),
    intercompanyExpenseCents: cents(request.query.eliminateExpense),
    unrealizedProfitCents: cents(request.query.eliminateUnrealizedProfit),
    equityInvestmentCents: cents(request.query.eliminateEquityInvestment),
    minorityInterestCents: request.query.minorityInterest === undefined || request.query.minorityInterest === '' ? null : cents(request.query.minorityInterest),
  };
  response.json({ code: 'OK', data: await getConsolidationReport({ periodCode: String(request.query.period ?? request.query.periodCode ?? utcDate().slice(0, 7)), companyIds, ledgerIds, eliminations }) });
}));
app.get('/api/platform/approval-delegations', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listApprovalDelegations({
  delegateUsername: request.query.delegate ? String(request.query.delegate) : undefined, delegatorUsername: request.query.delegator ? String(request.query.delegator) : undefined,
  activeOnly: request.query.activeOnly === 'true' || request.query.activeOnly === '1',
}) })));
app.post('/api/platform/approval-delegations', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createApprovalDelegation(parse(orderSchemas.approvalDelegation, request.body)) })));
app.post('/api/platform/approvals/escalate', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await escalateOverdueApprovals(parse(orderSchemas.approvalEscalate, request.body ?? {}) ?? {}) })));
app.get('/api/mrp/item-groups', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listItemGroups() })));
app.post('/api/mrp/item-groups', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createItemGroup(parse(orderSchemas.itemGroup, request.body)) })));
app.get('/api/mrp/forecast-accuracy', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getForecastAccuracy({
  from: request.query.from ? String(request.query.from) : null, to: request.query.to ? String(request.query.to) : null,
}) })));
app.post('/api/mrp/what-if', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await runWhatIfScenarios(parse(orderSchemas.whatIf, request.body)) })));

// ---- v0.8.1: boundary closure (warehouse consolidation/load plans, setup matrix, subcontract tiers, finance, platform, purchasing) ----
app.post('/api/warehouse/packages/consolidate', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await consolidatePackages(parse(orderSchemas.consolidatePackages, request.body)) })));
app.get('/api/warehouse/shipments/:id/tracking', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listShipmentTracking(idParam(request.params.id)) })));
app.post('/api/warehouse/shipments/:id/tracking', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await addShipmentTrackingEvent(idParam(request.params.id), parse(orderSchemas.trackingEvent, request.body), request.user) })));
app.get('/api/warehouse/load-plans', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listLoadPlans({ status: request.query.status ? String(request.query.status) : undefined }) })));
app.post('/api/warehouse/load-plans', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createLoadPlan(parse(orderSchemas.loadPlan, request.body ?? {}) ?? {}) })));
app.post('/api/warehouse/load-plans/:id/shipments', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await addShipmentsToLoadPlan(idParam(request.params.id), parse(orderSchemas.loadPlanShipments, request.body).shipmentIds) })));
app.post('/api/warehouse/load-plans/:id/dispatch', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await dispatchLoadPlan(idParam(request.params.id)) })));
app.post('/api/warehouse/load-plans/:id/settle', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await settleLoadPlanFreight(idParam(request.params.id), parse(orderSchemas.loadPlanSettle, request.body)) })));
app.get('/api/production/setup-matrices', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listSetupMatrices({ workCenterId: request.query.workCenterId ? idParam(request.query.workCenterId) : undefined }) })));
app.post('/api/production/setup-matrices', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createSetupMatrix(parse(orderSchemas.setupMatrix, request.body)) })));
app.get('/api/production/subcontract-price-tiers', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listSubcontractPriceTiers({
  supplierId: request.query.supplierId ? idParam(request.query.supplierId) : undefined, itemId: request.query.itemId ? idParam(request.query.itemId) : undefined,
}) })));
app.post('/api/production/subcontract-price-tiers', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createSubcontractPriceTier(parse(orderSchemas.subcontractPriceTier, request.body)) })));
app.get('/api/finance/fx-exposure', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getFxExposure({ periodCode: String(request.query.period ?? request.query.periodCode ?? utcDate().slice(0, 7)) }) })));
app.post('/api/finance/translation-statements', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await translateStatements(parse(orderSchemas.translateStatements, request.body ?? {}) ?? {}) })));
app.post('/api/finance/fixed-assets/:id/reverse-impairment', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await reverseFixedAssetImpairment(idParam(request.params.id), parse(orderSchemas.assetImpairmentReversal, request.body ?? {}) ?? {}) })));
app.get('/api/platform/field-permission-policies', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listFieldPermissionPolicies({ entityType: request.query.entityType ? String(request.query.entityType) : undefined }) })));
app.post('/api/platform/field-permission-policies', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createFieldPermissionPolicy(parse(orderSchemas.fieldPermissionPolicy, request.body)) })));
app.get('/api/platform/org-summary', asyncRoute(async (request, response) => {
  const summary = await getOrgHierarchySummary({ companyId: scopedCompanyId(request) });
  if (request.user?.dataScope === 'ORG') {
    const scope = await resolveOrgScope(request.user);
    const allowed = new Set(scope.orgUnitIds ?? []);
    const orgUnits = summary.orgUnits.filter((unit) => allowed.has(unit.orgUnitId));
    const ids = new Set(orgUnits.map((unit) => unit.orgUnitId));
    const totals = orgUnits.filter((unit) => unit.parentId === null || !ids.has(unit.parentId)).reduce((sum, unit) => ({
      purchaseOrderCount: sum.purchaseOrderCount + unit.rollup.purchaseOrderCount,
      purchaseAmountCents: sum.purchaseAmountCents + unit.rollup.purchaseAmountCents,
      salesOrderCount: sum.salesOrderCount + unit.rollup.salesOrderCount,
      salesAmountCents: sum.salesAmountCents + unit.rollup.salesAmountCents,
      productionOrderCount: sum.productionOrderCount + unit.rollup.productionOrderCount,
      productionQuantity: sum.productionQuantity + unit.rollup.productionQuantity,
    }), { purchaseOrderCount: 0, purchaseAmountCents: 0, salesOrderCount: 0, salesAmountCents: 0, productionOrderCount: 0, productionQuantity: 0 });
    response.json({ code: 'OK', data: { ...summary, orgUnits, totals } });
    return;
  }
  response.json({ code: 'OK', data: summary });
}));
app.get('/api/audit/verify', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await verifyAuditChain({
  fromId: request.query.fromId ? idParam(request.query.fromId) : null, toId: request.query.toId ? idParam(request.query.toId) : null,
}) })));
app.get('/api/audit/archives', asyncRoute(async (_request, response) => response.json({ code: 'OK', data: await listAuditArchives() })));
app.post('/api/audit/archives', asyncRoute(async (request, response) => {
  const input = parse(orderSchemas.auditArchive, request.body ?? {});
  response.status(201).json({ code: 'CREATED', data: await archiveAuditLogs({ beforeId: input.beforeId, createdBy: input.createdBy ?? request.user?.username ?? null }) });
}));
app.post('/api/quality/purchase-invoice-reversals/:id/void', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await voidPurchaseInvoiceReversal(idParam(request.params.id), {
  reason: typeof request.body?.reason === 'string' ? request.body.reason.slice(0, 200) : null,
  voidDate: request.body?.voidDate ? String(request.body.voidDate) : undefined,
}) })));
app.get('/api/quality/supplier-claims', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listSupplierClaims({
  supplierId: request.query.supplierId ? idParam(request.query.supplierId) : undefined, status: request.query.status ? String(request.query.status) : undefined,
}) })));
app.post('/api/quality/supplier-claims', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createSupplierClaim(parse(orderSchemas.supplierClaim, request.body), request.user) })));
app.post('/api/quality/supplier-claims/:id/decision', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await decideSupplierClaim(idParam(request.params.id), parse(orderSchemas.supplierClaimDecision, request.body ?? {}) ?? {}, request.user) })));
app.post('/api/quality/supplier-performance/evaluate', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getSupplierPerformance({
  from: request.body?.from ? String(request.body.from) : null, to: request.body?.to ? String(request.body.to) : null, autoSuspend: request.body?.autoSuspend ?? true,
}) })));

// ---- v0.8.2: work order management (工单管理) ----
const actorOf = (request) => request.user ?? SYSTEM_USER;
app.get('/api/work-orders/workbench', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getWorkOrderWorkbench() })));
app.get('/api/work-orders', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listWorkOrders({
  workOrderNo: request.query.workOrderNo, itemId: request.query.itemId, productionOrderId: request.query.productionOrderId,
  workCenterId: request.query.workCenterId, status: request.query.status, ownerName: request.query.ownerName,
  plannedDateFrom: request.query.plannedDateFrom, plannedDateTo: request.query.plannedDateTo,
}) })));
app.post('/api/work-orders', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createWorkOrderFromProductionOrder(parse(orderSchemas.workOrderCreate, request.body).productionOrderId, parse(orderSchemas.workOrderCreate, request.body), actorOf(request)) })));
app.get('/api/work-orders/:id', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await getWorkOrderDetail(idParam(request.params.id)) })));
app.get('/api/work-orders/:id/readiness', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await workOrderReadiness(idParam(request.params.id)) })));
app.post('/api/work-orders/:id/split', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await splitWorkOrder(idParam(request.params.id), parse(orderSchemas.workOrderSplit, request.body), actorOf(request)) })));
app.post('/api/work-orders/:id/release', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await releaseWorkOrder(idParam(request.params.id), parse(orderSchemas.workOrderRelease, request.body ?? {}) ?? {}, actorOf(request)) })));
app.post('/api/work-orders/:id/actions', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await transitionWorkOrder(idParam(request.params.id), parse(orderSchemas.workOrderAction, request.body), actorOf(request)) })));
app.get('/api/work-orders/:id/dispositions', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await listWorkOrderDispositions(idParam(request.params.id)) })));
app.post('/api/work-orders/:id/operations/:opId/dispatch', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await dispatchOperation(idParam(request.params.opId), parse(orderSchemas.workOrderDispatch, request.body ?? {}) ?? {}, actorOf(request)) })));
app.post('/api/work-orders/:id/operations/:opId/start', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await changeOperationStatus(idParam(request.params.opId), 'start', actorOf(request)) })));
app.post('/api/work-orders/:id/operations/:opId/pause', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await changeOperationStatus(idParam(request.params.opId), 'pause', actorOf(request)) })));
app.post('/api/work-orders/:id/operations/:opId/resume', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await changeOperationStatus(idParam(request.params.opId), 'resume', actorOf(request)) })));
app.post('/api/work-orders/:id/operations/:opId/report', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await reportOperation(idParam(request.params.opId), parse(orderSchemas.workOrderReport, request.body ?? {}) ?? {}, actorOf(request)) })));
app.post('/api/work-orders/:id/material-issue', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await issueWorkOrderMaterial(idParam(request.params.id), parse(orderSchemas.workOrderMaterialIssue, request.body), actorOf(request)) })));
app.post('/api/work-orders/:id/material-return', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await returnWorkOrderMaterial(idParam(request.params.id), parse(orderSchemas.workOrderMaterialReturn, request.body), actorOf(request)) })));
app.post('/api/work-orders/:id/inspections', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createWorkOrderInspection(idParam(request.params.id), parse(orderSchemas.workOrderInspection, request.body), actorOf(request)) })));
app.post('/api/work-orders/:id/dispositions', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await decideWorkOrderDisposition(idParam(request.params.id), parse(orderSchemas.workOrderDisposition, request.body), actorOf(request)) })));
app.post('/api/work-orders/:id/receipts', asyncRoute(async (request, response) => response.status(201).json({ code: 'CREATED', data: await createWorkOrderReceipt(idParam(request.params.id), parse(orderSchemas.workOrderReceipt, request.body), actorOf(request)) })));
app.post('/api/work-orders/:id/close', asyncRoute(async (request, response) => response.json({ code: 'OK', data: await settleWorkOrder(idParam(request.params.id), actorOf(request)) })));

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
