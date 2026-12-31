import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const serverEntry = resolve(projectRoot, 'src/backend/src/server.js');
const ADMIN_TOKEN = 'adm-token-v060';
const ACCOUNTANT_TOKEN = 'acc-token-v060';
const PLANNER_TOKEN = 'pln-token-v060';
const AUDITOR_TOKEN = 'aud-token-v060';

function freePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolvePort(port));
    });
  });
}

async function waitForServer(baseUrl, child, output) {
  for (let attempt = 0; attempt < 160; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`服务器提前退出：${output.join('')}`);
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      // server not ready yet
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  throw new Error(`等待服务器启动超时：${output.join('')}`);
}

async function request(baseUrl, path, { method = 'GET', token = null, body } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers['x-api-key'] = token;
  const response = await fetch(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let payload = null;
  try { payload = await response.json(); } catch { payload = null; }
  return { status: response.status, payload };
}

async function withServer(prefix, run) {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), prefix));
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const output = [];
  const child = spawn(process.execPath, [serverEntry], {
    cwd: projectRoot,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DB_FILE: join(temporaryDirectory, `${prefix}.db`) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => output.push(String(chunk)));
  child.stderr.on('data', (chunk) => output.push(String(chunk)));
  try {
    await waitForServer(baseUrl, child, output);
    await run(baseUrl);
  } finally {
    child.kill();
    await new Promise((resolveExit) => {
      if (child.exitCode !== null) return resolveExit();
      child.once('exit', resolveExit);
      setTimeout(resolveExit, 3000);
    });
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

test('HTTP v0.8.0 operations routes: shipments, scheduling lock, subcontract returns, supplier performance, finance and MRP', async () => {
  await withServer('erp-agent-http-v080-ops-', async (baseUrl) => {
    // ---- Warehouse shipments, production scheduling lock and subcontracting endpoints ----
    const shipments = await request(baseUrl, '/api/warehouse/shipments', { token: ADMIN_TOKEN });
    assert.equal(shipments.status, 200);
    assert.ok(Array.isArray(shipments.payload.data));
    const missingShipment = await request(baseUrl, '/api/warehouse/shipments/999999/deliver', { method: 'POST', token: ADMIN_TOKEN, body: {} });
    assert.equal(missingShipment.status, 404);
    assert.equal(missingShipment.payload.code, 'SHIPMENT_NOT_FOUND');

    const missingOperation = await request(baseUrl, '/api/production/operations/999999/lock', { method: 'POST', token: ADMIN_TOKEN, body: { locked: true } });
    assert.equal(missingOperation.status, 404);
    assert.equal(missingOperation.payload.code, 'OPERATION_NOT_FOUND');

    for (const action of ['return', 'close', 'settle']) {
      const body = action === 'return' ? { lines: [{ itemId: 1, quantity: 1 }] } : {};
      const response = await request(baseUrl, `/api/production/subcontract-orders/999999/${action}`, { method: 'POST', token: ADMIN_TOKEN, body });
      assert.equal(response.status, 404, `${action} should report missing subcontract order`);
      assert.equal(response.payload.code, 'SUBCONTRACT_ORDER_NOT_FOUND');
    }

    // ---- Supplier performance (quality:read guarded) ----
    const performance = await request(baseUrl, '/api/quality/supplier-performance?from=2026-01-01&to=2026-12-31', { token: ADMIN_TOKEN });
    assert.equal(performance.status, 200);
    assert.ok(performance.payload.data.supplierCount >= 1);
    assert.ok(Array.isArray(performance.payload.data.suppliers));
    assert.equal(typeof performance.payload.data.suppliers[0].score, 'number');
    assert.match(performance.payload.data.suppliers[0].grade, /^[ABCD]$/);
    const badPerformance = await request(baseUrl, '/api/quality/supplier-performance?from=bad-date', { token: ADMIN_TOKEN });
    assert.equal(badPerformance.status, 400);
    assert.equal(badPerformance.payload.code, 'INVALID_PERFORMANCE_RANGE');

    // ---- Finance: indirect cash flow, consolidation, fixed assets, tax accrual and translation reserve ----
    const indirect = await request(baseUrl, '/api/finance/reports/cash-flow-indirect', { token: ADMIN_TOKEN });
    assert.equal(indirect.status, 200);
    assert.equal(indirect.payload.data.reconciles, true);
    assert.ok(Array.isArray(indirect.payload.data.workingCapital));
    assert.ok(Array.isArray(indirect.payload.data.adjustments));
    assert.equal(typeof indirect.payload.data.operatingCashFlowCents, 'number');

    const consolidation = await request(baseUrl, '/api/finance/reports/consolidation?companyIds=1&eliminateReceivables=100&eliminatePayables=50&eliminateRevenue=200&eliminateExpense=150', { token: ADMIN_TOKEN });
    assert.equal(consolidation.status, 200, JSON.stringify(consolidation.payload));
    assert.equal(consolidation.payload.data.companyCount, 1);
    assert.equal(consolidation.payload.data.eliminations.intercompanyReceivablesCents, 10000);
    assert.equal(consolidation.payload.data.eliminations.intercompanyPayablesCents, 5000);
    assert.equal(consolidation.payload.data.eliminations.intercompanyRevenueCents, 20000);
    assert.equal(consolidation.payload.data.eliminations.intercompanyExpenseCents, 15000);
    assert.equal(typeof consolidation.payload.data.consolidated.totalAssetsCents, 'number');
    const badConsolidation = await request(baseUrl, '/api/finance/reports/consolidation?companyIds=1&eliminateReceivables=-5', { token: ADMIN_TOKEN });
    assert.equal(badConsolidation.status, 400);
    assert.equal(badConsolidation.payload.code, 'INVALID_ELIMINATION');

    const missingRevalue = await request(baseUrl, '/api/finance/fixed-assets/999999/revalue', { method: 'POST', token: ADMIN_TOKEN, body: { revaluedCost: 1000 } });
    assert.equal(missingRevalue.status, 404);
    assert.equal(missingRevalue.payload.code, 'ASSET_NOT_FOUND');
    const missingImpair = await request(baseUrl, '/api/finance/fixed-assets/999999/impair', { method: 'POST', token: ADMIN_TOKEN, body: { impairmentAmount: 100 } });
    assert.equal(missingImpair.status, 404);
    assert.equal(missingImpair.payload.code, 'ASSET_NOT_FOUND');

    const taxAccrual = await request(baseUrl, '/api/finance/taxes/accrue', { method: 'POST', token: ADMIN_TOKEN, body: { periodCode: '2026-12' } });
    assert.equal(taxAccrual.status, 201, JSON.stringify(taxAccrual.payload));
    assert.equal(taxAccrual.payload.data.periodCode, '2026-12');
    assert.equal(typeof taxAccrual.payload.data.surtax.totalCents, 'number');
    assert.equal(typeof taxAccrual.payload.data.incomeTax.incomeTaxCents, 'number');

    const reserve = await request(baseUrl, '/api/finance/translation-reserve', { method: 'POST', token: ADMIN_TOKEN, body: { periodCode: '2026-12' } });
    assert.equal(reserve.status, 201, JSON.stringify(reserve.payload));
    assert.ok(Array.isArray(reserve.payload.data.currencies));
    assert.equal(typeof reserve.payload.data.totalDifferenceCents, 'number');
    assert.equal(reserve.payload.data.periodCode, '2026-12');

    // ---- MRP: item groups, forecast accuracy and what-if scenarios ----
    const groups = await request(baseUrl, '/api/mrp/item-groups', { token: ADMIN_TOKEN });
    assert.equal(groups.status, 200);
    const groupCodes = groups.payload.data.map((group) => group.code);
    assert.ok(groupCodes.includes('GRP-STD'));
    assert.ok(groupCodes.includes('GRP-FAST'));
    const createdGroup = await request(baseUrl, '/api/mrp/item-groups', { method: 'POST', token: ADMIN_TOKEN, body: { code: 'GRP-API-080', name: '接口测试物料组', timeFenceDays: 21 } });
    assert.equal(createdGroup.status, 201, JSON.stringify(createdGroup.payload));
    assert.equal(createdGroup.payload.data.code, 'GRP-API-080');
    assert.equal(createdGroup.payload.data.timeFenceDays, 21);
    const duplicateGroup = await request(baseUrl, '/api/mrp/item-groups', { method: 'POST', token: ADMIN_TOKEN, body: { code: 'GRP-API-080', name: '重复物料组' } });
    assert.equal(duplicateGroup.status, 409);
    assert.equal(duplicateGroup.payload.code, 'ITEM_GROUP_EXISTS');
    const badGroup = await request(baseUrl, '/api/mrp/item-groups', { method: 'POST', token: ADMIN_TOKEN, body: { code: 'GRP-API-BAD', name: '非法时界', timeFenceDays: -2 } });
    assert.equal(badGroup.status, 400);
    assert.equal(badGroup.payload.code, 'VALIDATION_ERROR');

    const accuracy = await request(baseUrl, '/api/mrp/forecast-accuracy?from=2026-01-01&to=2026-12-31', { token: ADMIN_TOKEN });
    assert.equal(accuracy.status, 200);
    assert.equal(accuracy.payload.data.from, '2026-01-01');
    assert.equal(accuracy.payload.data.to, '2026-12-31');
    assert.equal(typeof accuracy.payload.data.itemCount, 'number');
    assert.equal(typeof accuracy.payload.data.overall.mapePercent, 'number');
    assert.ok(Array.isArray(accuracy.payload.data.items));

    const whatIf = await request(baseUrl, '/api/mrp/what-if', {
      method: 'POST', token: ADMIN_TOKEN,
      body: {
        base: { horizonDays: 7, startDate: '2026-12-31' },
        scenarios: [
          { name: '基线情景', overrides: {} },
          { name: '延长计划期', overrides: { horizonDays: 14 } },
        ],
      },
    });
    assert.equal(whatIf.status, 200, JSON.stringify(whatIf.payload));
    assert.equal(whatIf.payload.data.simulated, true);
    assert.equal(whatIf.payload.data.scenarioCount, 2);
    assert.deepEqual(whatIf.payload.data.scenarios.map((scenario) => scenario.name), ['基线情景', '延长计划期']);
    assert.notEqual(whatIf.payload.data.scenarios[0].horizonEnd, whatIf.payload.data.scenarios[1].horizonEnd);
    const badWhatIf = await request(baseUrl, '/api/mrp/what-if', { method: 'POST', token: ADMIN_TOKEN, body: { scenarios: [] } });
    assert.equal(badWhatIf.status, 400);
    assert.equal(badWhatIf.payload.code, 'VALIDATION_ERROR');
  });
});

test('HTTP v0.8.0 governance routes: ORG data scope, field masking, permissions, delegation, escalation and order approval', async () => {
  await withServer('erp-agent-http-v080-gov-', async (baseUrl) => {
    // ---- Company creation provisions a primary ledger; org units and ORG users inherit the company ----
    const company = await request(baseUrl, '/api/platform/companies', { method: 'POST', token: ADMIN_TOKEN, body: { code: 'C-API-080', name: 'API 治理子公司' } });
    assert.equal(company.status, 201, JSON.stringify(company.payload));
    const companyId = company.payload.data.id;
    assert.equal(typeof company.payload.data.ledgerId, 'number');
    const ledgers = await request(baseUrl, '/api/platform/ledgers', { token: ADMIN_TOKEN });
    assert.equal(ledgers.status, 200);
    const companyLedger = ledgers.payload.data.find((ledger) => ledger.code === 'C-API-080-PRI');
    assert.ok(companyLedger, 'new company should have its own PRIMARY ledger');
    assert.equal(Number(companyLedger.company_id), Number(companyId));
    assert.equal(companyLedger.ledger_type, 'PRIMARY');

    const orgUnit = await request(baseUrl, '/api/platform/org-units', { method: 'POST', token: ADMIN_TOKEN, body: { companyId, code: 'ORG-API-080', name: 'API 治理部门', orgType: 'DEPARTMENT' } });
    assert.equal(orgUnit.status, 201, JSON.stringify(orgUnit.payload));
    const orgUnitId = orgUnit.payload.data.id;
    const orgUser = await request(baseUrl, '/api/platform/users', {
      method: 'POST', token: ADMIN_TOKEN,
      body: { username: 'api_org_080', displayName: 'API 组织用户', roleCode: 'ADMIN', apiToken: 'api-org-token-080', companyId, orgUnitId, dataScope: 'ORG' },
    });
    assert.equal(orgUser.status, 201, JSON.stringify(orgUser.payload));
    assert.equal(orgUser.payload.data.dataScope, 'ORG');
    assert.equal(Number(orgUser.payload.data.orgUnitId), Number(orgUnitId));
    assert.equal(Number(orgUser.payload.data.companyId), Number(companyId));

    const crossMasters = await request(baseUrl, '/api/masters/items?companyId=1', { token: 'api-org-token-080' });
    assert.equal(crossMasters.status, 403);
    assert.equal(crossMasters.payload.code, 'DATA_SCOPE_VIOLATION');
    const crossInventory = await request(baseUrl, '/api/inventory?companyId=1', { token: 'api-org-token-080' });
    assert.equal(crossInventory.status, 403);
    assert.equal(crossInventory.payload.code, 'DATA_SCOPE_VIOLATION');
    const crossConsolidation = await request(baseUrl, '/api/finance/reports/consolidation?companyId=1', { token: 'api-org-token-080' });
    assert.equal(crossConsolidation.status, 403);
    assert.equal(crossConsolidation.payload.code, 'DATA_SCOPE_VIOLATION');
    const ownMasters = await request(baseUrl, '/api/masters/items', { token: 'api-org-token-080' });
    assert.equal(ownMasters.status, 200);
    assert.ok(Array.isArray(ownMasters.payload.data));
    assert.ok(ownMasters.payload.data.every((item) => Number(item.company_id) === Number(companyId)));

    // ---- Field-level masking: credit limit and supplier tax code are hidden without field permission ----
    const customer = await request(baseUrl, '/api/masters/customers', { method: 'POST', token: ADMIN_TOKEN, body: { code: 'CUS-API-080', name: '接口掩码客户', creditLimit: 50000 } });
    assert.equal(customer.status, 201, JSON.stringify(customer.payload));
    const supplier = await request(baseUrl, '/api/masters/suppliers', { method: 'POST', token: ADMIN_TOKEN, body: { code: 'SUP-API-080', name: '接口掩码供应商', taxCodeId: 1 } });
    assert.equal(supplier.status, 201, JSON.stringify(supplier.payload));

    const adminCustomers = await request(baseUrl, '/api/masters/customers', { token: ADMIN_TOKEN });
    assert.equal(adminCustomers.status, 200);
    const adminCustomerRow = adminCustomers.payload.data.find((row) => row.code === 'CUS-API-080');
    assert.equal(Number(adminCustomerRow.credit_limit_cents), 5000000);
    assert.equal(adminCustomerRow.maskedFields, undefined);

    const auditorCustomers = await request(baseUrl, '/api/masters/customers', { token: AUDITOR_TOKEN });
    assert.equal(auditorCustomers.status, 200);
    const maskedCustomer = auditorCustomers.payload.data.find((row) => row.code === 'CUS-API-080');
    assert.equal(maskedCustomer.credit_limit_cents, null, 'credit limit must be masked without field:customers.creditLimit');
    assert.ok(maskedCustomer.maskedFields.includes('credit_limit_cents'));

    const auditorSuppliers = await request(baseUrl, '/api/masters/suppliers', { token: AUDITOR_TOKEN });
    assert.equal(auditorSuppliers.status, 200);
    const maskedSupplier = auditorSuppliers.payload.data.find((row) => row.code === 'SUP-API-080');
    assert.equal(maskedSupplier.tax_code_id, null, 'supplier tax code must be masked without field:suppliers.taxCode');
    assert.ok(maskedSupplier.maskedFields.includes('tax_code_id'));

    // ---- Permission enforcement on new routes (route ordering for /api/platform/approvals/escalate) ----
    const auditorCreateGroup = await request(baseUrl, '/api/mrp/item-groups', { method: 'POST', token: AUDITOR_TOKEN, body: { code: 'GRP-AUD-080', name: '审计越权组' } });
    assert.equal(auditorCreateGroup.status, 403);
    assert.equal(auditorCreateGroup.payload.code, 'PERMISSION_DENIED');
    assert.equal(auditorCreateGroup.payload.details.requiredPermission, 'mrp:write');

    const auditorPerformance = await request(baseUrl, '/api/quality/supplier-performance', { token: AUDITOR_TOKEN });
    assert.equal(auditorPerformance.status, 403);
    assert.equal(auditorPerformance.payload.code, 'PERMISSION_DENIED');

    const auditorEscalate = await request(baseUrl, '/api/platform/approvals/escalate', { method: 'POST', token: AUDITOR_TOKEN, body: {} });
    assert.equal(auditorEscalate.status, 403);
    assert.equal(auditorEscalate.payload.code, 'PERMISSION_DENIED');

    const auditorDelegation = await request(baseUrl, '/api/platform/approval-delegations', { method: 'POST', token: AUDITOR_TOKEN, body: { delegatorUsername: 'admin', delegateUsername: 'accountant', startDate: '2026-12-01', endDate: '2026-12-31' } });
    assert.equal(auditorDelegation.status, 403);
    assert.equal(auditorDelegation.payload.code, 'PERMISSION_DENIED');

    const accountantShipments = await request(baseUrl, '/api/warehouse/shipments', { token: ACCOUNTANT_TOKEN });
    assert.equal(accountantShipments.status, 403);
    assert.equal(accountantShipments.payload.code, 'PERMISSION_DENIED');
    const plannerShipments = await request(baseUrl, '/api/warehouse/shipments', { token: PLANNER_TOKEN });
    assert.equal(plannerShipments.status, 200);
    const plannerWhatIf = await request(baseUrl, '/api/mrp/what-if', { method: 'POST', token: ACCOUNTANT_TOKEN, body: { scenarios: [{ name: '越权' }] } });
    assert.equal(plannerWhatIf.status, 403);
    assert.equal(plannerWhatIf.payload.code, 'PERMISSION_DENIED');

    // ---- Approval delegation ----
    const delegation = await request(baseUrl, '/api/platform/approval-delegations', {
      method: 'POST', token: ADMIN_TOKEN,
      body: { delegatorUsername: 'admin', delegateUsername: 'accountant', startDate: '2026-12-01', endDate: '2026-12-31' },
    });
    assert.equal(delegation.status, 201, JSON.stringify(delegation.payload));
    assert.equal(delegation.payload.data.delegatorUsername, 'admin');
    assert.equal(delegation.payload.data.delegateUsername, 'accountant');
    const delegations = await request(baseUrl, '/api/platform/approval-delegations?delegator=admin&activeOnly=true', { token: ADMIN_TOKEN });
    assert.equal(delegations.status, 200);
    assert.ok(delegations.payload.data.some((row) => row.delegate_username === 'accountant'));
    const overlapDelegation = await request(baseUrl, '/api/platform/approval-delegations', {
      method: 'POST', token: ADMIN_TOKEN,
      body: { delegatorUsername: 'admin', delegateUsername: 'warehouse', startDate: '2026-12-15', endDate: '2026-12-20' },
    });
    assert.equal(overlapDelegation.status, 409);
    assert.equal(overlapDelegation.payload.code, 'DELEGATION_OVERLAP');
    const selfDelegation = await request(baseUrl, '/api/platform/approval-delegations', {
      method: 'POST', token: ADMIN_TOKEN,
      body: { delegatorUsername: 'admin', delegateUsername: 'admin', startDate: '2027-01-01', endDate: '2027-01-31' },
    });
    assert.equal(selfDelegation.status, 400);
    assert.equal(selfDelegation.payload.code, 'DELEGATION_SELF');
    const missingDelegator = await request(baseUrl, '/api/platform/approval-delegations', {
      method: 'POST', token: ADMIN_TOKEN,
      body: { delegatorUsername: 'ghost_user', delegateUsername: 'accountant', startDate: '2027-01-01', endDate: '2027-01-31' },
    });
    assert.equal(missingDelegator.status, 400);
    assert.equal(missingDelegator.payload.code, 'DELEGATOR_NOT_FOUND');

    // ---- Overdue escalation of a pending approval step ----
    const escalatePolicy = await request(baseUrl, '/api/platform/approval-policies', {
      method: 'POST', token: ADMIN_TOKEN,
      body: { requestType: 'HTTP_ESC_080', minAmountCents: 0, stepNo: 1, requiredRoleCode: 'ACCOUNTANT', escalateAfterHours: 1, escalateRoleCode: 'ADMIN' },
    });
    assert.equal(escalatePolicy.status, 201, JSON.stringify(escalatePolicy.payload));
    const overdue = await request(baseUrl, '/api/platform/approvals', {
      method: 'POST', token: ADMIN_TOKEN,
      body: { requestType: 'HTTP_ESC_080', referenceType: 'DOCUMENT', referenceId: 1, title: '超时升级测试', amountCents: 1000, maker: 'maker_http' },
    });
    assert.equal(overdue.status, 201, JSON.stringify(overdue.payload));
    const overdueId = overdue.payload.data.id;
    const escalate = await request(baseUrl, '/api/platform/approvals/escalate', { method: 'POST', token: ADMIN_TOKEN, body: { requestId: overdueId, asOf: '2099-01-01 00:00:00' } });
    assert.equal(escalate.status, 200, JSON.stringify(escalate.payload));
    assert.equal(escalate.payload.data.escalatedCount, 1);
    assert.equal(escalate.payload.data.escalated[0].toRole, 'ADMIN');
    const escalatedDetail = await request(baseUrl, `/api/platform/approvals/${overdueId}`, { token: ADMIN_TOKEN });
    assert.equal(escalatedDetail.status, 200);
    assert.equal(escalatedDetail.payload.data.steps[0].required_role_code, 'ADMIN');
    assert.equal(Number(escalatedDetail.payload.data.steps[0].escalated_flag), 1);
    const escalateAgain = await request(baseUrl, '/api/platform/approvals/escalate', { method: 'POST', token: ADMIN_TOKEN, body: { requestId: overdueId, asOf: '2099-01-01 00:00:00' } });
    assert.equal(escalateAgain.status, 200);
    assert.equal(escalateAgain.payload.data.escalatedCount, 0, 'escalation must be idempotent');

    // ---- Order approval matrix: purchase order enters PENDING and produces an approval request ----
    const orderPolicy = await request(baseUrl, '/api/platform/approval-policies', {
      method: 'POST', token: ADMIN_TOKEN,
      body: { requestType: 'PURCHASE_ORDER', minAmountCents: 0, stepNo: 1, requiredRoleCode: 'ACCOUNTANT' },
    });
    assert.equal(orderPolicy.status, 201, JSON.stringify(orderPolicy.payload));
    const purchaseOrder = await request(baseUrl, '/api/orders/purchase', {
      method: 'POST', token: ADMIN_TOKEN,
      body: { supplierId: 1, warehouseId: 1, lines: [{ itemId: 1, quantity: 2, unitPrice: 10 }] },
    });
    assert.equal(purchaseOrder.status, 201, JSON.stringify(purchaseOrder.payload));
    const purchaseOrderId = purchaseOrder.payload.data.id;
    const approvals = await request(baseUrl, `/api/platform/approvals?referenceType=PURCHASE_ORDER&referenceId=${purchaseOrderId}`, { token: ADMIN_TOKEN });
    assert.equal(approvals.status, 200);
    assert.equal(approvals.payload.data.length, 1);
    assert.equal(approvals.payload.data[0].status, 'PENDING');
    const orderDecision = await request(baseUrl, `/api/platform/approvals/${approvals.payload.data[0].id}/decision`, {
      method: 'POST', token: ADMIN_TOKEN, body: { decision: 'APPROVE', checker: 'checker_http', note: '订单审批通过' },
    });
    assert.equal(orderDecision.status, 200, JSON.stringify(orderDecision.payload));
    assert.equal(orderDecision.payload.data.status, 'APPROVED');

    const orders = await request(baseUrl, '/api/orders/purchase', { token: ADMIN_TOKEN });
    assert.equal(orders.status, 200);
    const orderRow = orders.payload.data.find((row) => Number(row.id) === Number(purchaseOrderId));
    assert.ok(orderRow);
    assert.equal(orderRow.approval_status, 'APPROVED');
  });
});
