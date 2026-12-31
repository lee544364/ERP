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
const WAREHOUSE_TOKEN = 'wh-token-v060';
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

test('HTTP v0.8.1 governance: field permission policies, ORG order filtering, org summary and audit chain/archive RBAC', async () => {
  await withServer('erp-agent-http-v081-gov-', async (baseUrl) => {
    // Custom role with master:write but without the field-level permission.
    const role = await request(baseUrl, '/api/platform/roles', {
      method: 'POST', token: ADMIN_TOKEN,
      body: { code: 'MASTER81', name: '主数据员', permissions: ['master:write', 'platform:read'] },
    });
    assert.equal(role.status, 201, JSON.stringify(role.payload));
    const user = await request(baseUrl, '/api/platform/users', {
      method: 'POST', token: ADMIN_TOKEN,
      body: { username: 'master81', displayName: '主数据员', roleCode: 'MASTER81', apiToken: 'master81-token-v081' },
    });
    assert.equal(user.status, 201, JSON.stringify(user.payload));
    const MASTER_TOKEN = 'master81-token-v081';

    // Write restriction: governed field (creditLimit -> credit_limit_cents) rejected with 403.
    const denied = await request(baseUrl, '/api/masters/customers', {
      method: 'POST', token: MASTER_TOKEN, body: { code: 'C-81P', name: '越权信用客户', creditLimit: 5000, paymentDays: 30 },
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.payload.code, 'FIELD_PERMISSION_DENIED');
    const allowed = await request(baseUrl, '/api/masters/customers', {
      method: 'POST', token: MASTER_TOKEN, body: { code: 'C-81Q', name: '普通客户', paymentDays: 30 },
    });
    assert.equal(allowed.status, 201, JSON.stringify(allowed.payload));

    // Read masking: users lacking field:customers.creditLimit see credit_limit_cents = null and maskedFields.
    const maskedList = await request(baseUrl, '/api/masters/customers', { token: MASTER_TOKEN });
    assert.equal(maskedList.status, 200);
    const maskedRow = maskedList.payload.data.find((row) => row.code === 'C-81Q');
    assert.ok(maskedRow);
    assert.equal(maskedRow.credit_limit_cents, null);
    assert.ok(maskedRow.maskedFields.includes('credit_limit_cents'));
    const adminList = await request(baseUrl, '/api/masters/customers', { token: ADMIN_TOKEN });
    assert.equal(adminList.status, 200);
    const adminRow = adminList.payload.data.find((row) => row.code === 'C-81Q');
    assert.equal(Number(adminRow.credit_limit_cents), 0);
    assert.equal(adminRow.maskedFields, undefined);

    // Policy CRUD and permissions: platform:read can list, platform:write required to create.
    const policies = await request(baseUrl, '/api/platform/field-permission-policies?entityType=customers', { token: ACCOUNTANT_TOKEN });
    assert.equal(policies.status, 200);
    assert.ok(policies.payload.data.some((policy) => policy.fieldName === 'credit_limit_cents' && policy.inputField === 'creditLimit'));
    const policyDenied = await request(baseUrl, '/api/platform/field-permission-policies', {
      method: 'POST', token: ACCOUNTANT_TOKEN,
      body: { entityType: 'items', fieldName: 'standard_cost_cents', inputField: 'standardCost', readPermission: 'field:items.cost', writePermission: 'field:items.cost' },
    });
    assert.equal(policyDenied.status, 403);
    assert.equal(policyDenied.payload.code, 'PERMISSION_DENIED');
    const policyCreated = await request(baseUrl, '/api/platform/field-permission-policies', {
      method: 'POST', token: ADMIN_TOKEN,
      body: { entityType: 'items', fieldName: 'standard_cost_cents', inputField: 'standardCost', readPermission: 'field:items.cost', writePermission: 'field:items.cost' },
    });
    assert.equal(policyCreated.status, 201);
    assert.equal(policyCreated.payload.data.entityType, 'items');
    const invalidPolicy = await request(baseUrl, '/api/platform/field-permission-policies', {
      method: 'POST', token: ADMIN_TOKEN, body: { entityType: '', fieldName: 'x' },
    });
    assert.equal(invalidPolicy.status, 400);

    // ORG-scoped user: orders filtered by org unit + descendants; org summary scoped and re-totalled.
    const company = await request(baseUrl, '/api/platform/companies', { method: 'POST', token: ADMIN_TOKEN, body: { code: 'C81H', name: 'HTTP 组织公司' } });
    assert.equal(company.status, 201, JSON.stringify(company.payload));
    const companyId = company.payload.data.id;
    const parentOrg = await request(baseUrl, '/api/platform/org-units', { method: 'POST', token: ADMIN_TOKEN, body: { companyId, code: 'ORG-H1', name: 'HTTP 总部' } });
    assert.equal(parentOrg.status, 201);
    const childOrg = await request(baseUrl, '/api/platform/org-units', { method: 'POST', token: ADMIN_TOKEN, body: { companyId, code: 'ORG-H2', name: 'HTTP 车间', parentId: parentOrg.payload.data.id } });
    assert.equal(childOrg.status, 201);
    const orgRole = await request(baseUrl, '/api/platform/roles', {
      method: 'POST', token: ADMIN_TOKEN, body: { code: 'ORG81', name: '组织只读', permissions: ['purchasing:read', 'platform:read'] },
    });
    assert.equal(orgRole.status, 201, JSON.stringify(orgRole.payload));
    const orgUser = await request(baseUrl, '/api/platform/users', {
      method: 'POST', token: ADMIN_TOKEN,
      body: { username: 'org_http_v081', displayName: 'HTTP 组织用户', roleCode: 'ORG81', dataScope: 'ORG', orgUnitId: parentOrg.payload.data.id, apiToken: 'org-http-v081-token' },
    });
    assert.equal(orgUser.status, 201, JSON.stringify(orgUser.payload));
    const ORG_TOKEN = 'org-http-v081-token';
    const orgOrders = await request(baseUrl, '/api/orders/purchase', { token: ORG_TOKEN });
    assert.equal(orgOrders.status, 200);
    assert.deepEqual(orgOrders.payload.data, [], '新建组织下没有采购订单，不应看到其他组织的单据');
    const orgSummary = await request(baseUrl, '/api/platform/org-summary', { token: ORG_TOKEN });
    assert.equal(orgSummary.status, 200);
    assert.equal(orgSummary.payload.data.orgUnits.length, 2, '仅返回本组织及下级组织');
    assert.equal(orgSummary.payload.data.totals.purchaseOrderCount, 0);
    const adminSummary = await request(baseUrl, '/api/platform/org-summary?companyId=' + companyId, { token: ADMIN_TOKEN });
    assert.equal(adminSummary.status, 200);
    assert.equal(adminSummary.payload.data.orgUnits.length, 2);

    // Audit chain: reading requires audit:read, archiving requires platform:write; verify and archive over HTTP.
    const loadPlan = await request(baseUrl, '/api/warehouse/load-plans', {
      method: 'POST', token: ADMIN_TOKEN, body: { carrier: '顺丰速运', vehicleNo: '沪A12345', departureDate: '2026-12-31' },
    });
    assert.equal(loadPlan.status, 201, JSON.stringify(loadPlan.payload));
    const verify = await request(baseUrl, '/api/audit/verify', { token: AUDITOR_TOKEN });
    assert.equal(verify.status, 200);
    assert.equal(verify.payload.data.valid, true);
    assert.ok(verify.payload.data.checkedCount >= 1);
    const verifyDenied = await request(baseUrl, '/api/audit/verify', { token: WAREHOUSE_TOKEN });
    assert.equal(verifyDenied.status, 403);
    assert.equal(verifyDenied.payload.code, 'PERMISSION_DENIED');
    const archiveDenied = await request(baseUrl, '/api/audit/archives', { method: 'POST', token: AUDITOR_TOKEN, body: { beforeId: 999999 } });
    assert.equal(archiveDenied.status, 403);
    assert.equal(archiveDenied.payload.code, 'PERMISSION_DENIED');
    const archive = await request(baseUrl, '/api/audit/archives', { method: 'POST', token: ADMIN_TOKEN, body: { beforeId: 999999 } });
    assert.equal(archive.status, 201, JSON.stringify(archive.payload));
    assert.match(archive.payload.data.archiveNo, /^AA-/);
    assert.ok(archive.payload.data.entryCount >= 1);
    assert.equal(archive.payload.data.chainValid, true);
    const archiveRepeat = await request(baseUrl, '/api/audit/archives', { method: 'POST', token: ADMIN_TOKEN, body: { beforeId: archive.payload.data.fromId } });
    assert.equal(archiveRepeat.status, 409);
    assert.equal(archiveRepeat.payload.code, 'NO_AUDIT_LOGS_TO_ARCHIVE');
    const archives = await request(baseUrl, '/api/audit/archives', { token: AUDITOR_TOKEN });
    assert.equal(archives.status, 200);
    assert.ok(archives.payload.data.some((entry) => entry.archive_no === archive.payload.data.archiveNo));
    const invalidArchive = await request(baseUrl, '/api/audit/archives', { method: 'POST', token: ADMIN_TOKEN, body: { beforeId: 0 } });
    assert.equal(invalidArchive.status, 400);
  });
});

test('HTTP v0.8.1 operations routes: load plans, tracking, setup matrix, subcontract tiers, finance, claims and what-if', async () => {
  await withServer('erp-agent-http-v081-ops-', async (baseUrl) => {
    // ---- Warehouse: load plans, tracking, consolidation ----
    const plans = await request(baseUrl, '/api/warehouse/load-plans', { token: WAREHOUSE_TOKEN });
    assert.equal(plans.status, 200);
    assert.ok(Array.isArray(plans.payload.data));
    const plan = await request(baseUrl, '/api/warehouse/load-plans', {
      method: 'POST', token: WAREHOUSE_TOKEN, body: { carrier: '德邦物流', vehicleNo: '苏B88888', departureDate: '2026-12-31' },
    });
    assert.equal(plan.status, 201, JSON.stringify(plan.payload));
    assert.match(plan.payload.data.planNo, /^LP-/);
    const planId = plan.payload.data.id;
    const dispatchMissing = await request(baseUrl, '/api/warehouse/load-plans/999999/dispatch', { method: 'POST', token: WAREHOUSE_TOKEN, body: {} });
    assert.equal(dispatchMissing.status, 404);
    assert.equal(dispatchMissing.payload.code, 'LOAD_PLAN_NOT_FOUND');
    const assignMissing = await request(baseUrl, '/api/warehouse/load-plans/999999/shipments', { method: 'POST', token: WAREHOUSE_TOKEN, body: { shipmentIds: [1] } });
    assert.equal(assignMissing.status, 404);
    assert.equal(assignMissing.payload.code, 'LOAD_PLAN_NOT_FOUND');
    const dispatch = await request(baseUrl, `/api/warehouse/load-plans/${planId}/dispatch`, { method: 'POST', token: WAREHOUSE_TOKEN, body: {} });
    assert.equal(dispatch.status, 409);
    assert.equal(dispatch.payload.code, 'LOAD_PLAN_EMPTY', '空装车计划不能发车');
    const settle = await request(baseUrl, `/api/warehouse/load-plans/${planId}/settle`, { method: 'POST', token: WAREHOUSE_TOKEN, body: { freightCost: 320 } });
    assert.equal(settle.status, 409);
    assert.equal(settle.payload.code, 'LOAD_PLAN_NOT_DISPATCHED', '未发车计划不能结算运费');
    const missingTracking = await request(baseUrl, '/api/warehouse/shipments/999999/tracking', { token: WAREHOUSE_TOKEN });
    assert.equal(missingTracking.status, 404);
    assert.equal(missingTracking.payload.code, 'SHIPMENT_NOT_FOUND');
    const consolidateInvalid = await request(baseUrl, '/api/warehouse/packages/consolidate', { method: 'POST', token: WAREHOUSE_TOKEN, body: { packageIds: [1] } });
    assert.equal(consolidateInvalid.status, 400);
    const consolidateMissing = await request(baseUrl, '/api/warehouse/packages/consolidate', { method: 'POST', token: WAREHOUSE_TOKEN, body: { packageIds: [999997, 999998] } });
    assert.equal(consolidateMissing.status, 404);
    assert.equal(consolidateMissing.payload.code, 'PACKAGE_NOT_FOUND');

    // ---- Production: setup matrices and subcontract price tiers ----
    const matrices = await request(baseUrl, '/api/production/setup-matrices', { token: PLANNER_TOKEN });
    assert.equal(matrices.status, 200);
    assert.ok(Array.isArray(matrices.payload.data));
    const matrix = await request(baseUrl, '/api/production/setup-matrices', {
      method: 'POST', token: PLANNER_TOKEN, body: { workCenterId: 1, fromGroup: 'COLOR-A', toGroup: 'COLOR-B', setupMinutes: 45 },
    });
    assert.equal(matrix.status, 201, JSON.stringify(matrix.payload));
    assert.equal(matrix.payload.data.setupMinutes, 45);
    const matrixBadCenter = await request(baseUrl, '/api/production/setup-matrices', {
      method: 'POST', token: PLANNER_TOKEN, body: { workCenterId: 999999, fromGroup: 'A', toGroup: 'B', setupMinutes: 10 },
    });
    assert.equal(matrixBadCenter.status, 400);
    assert.equal(matrixBadCenter.payload.code, 'WORK_CENTER_NOT_FOUND');
    const tier = await request(baseUrl, '/api/production/subcontract-price-tiers', {
      method: 'POST', token: PLANNER_TOKEN, body: { supplierId: 1, itemId: 2, minQuantity: 10, unitPriceCents: 500 },
    });
    assert.equal(tier.status, 201, JSON.stringify(tier.payload));
    assert.equal(tier.payload.data.unitPriceCents, 500);
    const tiers = await request(baseUrl, '/api/production/subcontract-price-tiers?supplierId=1&itemId=2', { token: PLANNER_TOKEN });
    assert.equal(tiers.status, 200);
    assert.ok(tiers.payload.data.some((entry) => Number(entry.minQuantity) === 10 && Number(entry.unitPriceCents) === 500));
    const tierBad = await request(baseUrl, '/api/production/subcontract-price-tiers', {
      method: 'POST', token: PLANNER_TOKEN, body: { supplierId: 1, itemId: 2, minQuantity: 5 },
    });
    assert.equal(tierBad.status, 400);

    // ---- Finance: FX exposure, statement translation and impairment reversal ----
    const exposure = await request(baseUrl, '/api/finance/fx-exposure?period=2026-12', { token: ACCOUNTANT_TOKEN });
    assert.equal(exposure.status, 200);
    assert.equal(exposure.payload.data.nonMonetary.restatedAtClosingRate, false);
    assert.ok(Array.isArray(exposure.payload.data.monetary.accounts));
    const translationBad = await request(baseUrl, '/api/finance/translation-statements', { method: 'POST', token: ACCOUNTANT_TOKEN, body: { closingRate: 0 } });
    assert.equal(translationBad.status, 400);
    const translation = await request(baseUrl, '/api/finance/translation-statements', {
      method: 'POST', token: ACCOUNTANT_TOKEN, body: { periodCode: '2026-12', closingRate: 7.2, averageRate: 7, historicalRate: 7.1 },
    });
    assert.equal(translation.status, 201, JSON.stringify(translation.payload));
    assert.equal(translation.payload.data.rates.closing, 7.2);
    assert.ok(Array.isArray(translation.payload.data.assets));
    const reverseMissing = await request(baseUrl, '/api/finance/fixed-assets/999999/reverse-impairment', { method: 'POST', token: ACCOUNTANT_TOKEN, body: { reversalAmount: 100 } });
    assert.equal(reverseMissing.status, 404);
    assert.equal(reverseMissing.payload.code, 'ASSET_NOT_FOUND');

    // ---- Quality: claims, claim decision, reversal void and performance evaluation ----
    const claimDenied = await request(baseUrl, '/api/quality/supplier-claims', { method: 'POST', token: ACCOUNTANT_TOKEN, body: { supplierId: 1, amountCents: 1000, reason: '无权限' } });
    assert.equal(claimDenied.status, 403);
    assert.equal(claimDenied.payload.code, 'PERMISSION_DENIED');
    const claim = await request(baseUrl, '/api/quality/supplier-claims', {
      method: 'POST', token: ADMIN_TOKEN, body: { supplierId: 1, claimType: 'QUALITY', amountCents: 2500, reason: 'HTTP 质量索赔' },
    });
    assert.equal(claim.status, 201, JSON.stringify(claim.payload));
    assert.match(claim.payload.data.claimNo, /^SCL-/);
    const claims = await request(baseUrl, '/api/quality/supplier-claims?supplierId=1', { token: ADMIN_TOKEN });
    assert.equal(claims.status, 200);
    assert.ok(claims.payload.data.some((entry) => Number(entry.id) === Number(claim.payload.data.id)));
    const decision = await request(baseUrl, `/api/quality/supplier-claims/${claim.payload.data.id}/decision`, { method: 'POST', token: ADMIN_TOKEN, body: { decision: 'APPROVE' } });
    assert.equal(decision.status, 200, JSON.stringify(decision.payload));
    assert.equal(decision.payload.data.status, 'APPROVED');
    assert.match(decision.payload.data.voucherNo, /^JV-/);
    const voidMissing = await request(baseUrl, '/api/quality/purchase-invoice-reversals/999999/void', { method: 'POST', token: ADMIN_TOKEN, body: { reason: '不存在' } });
    assert.equal(voidMissing.status, 404);
    assert.equal(voidMissing.payload.code, 'REVERSAL_NOT_FOUND');
    const evaluate = await request(baseUrl, '/api/quality/supplier-performance/evaluate', {
      method: 'POST', token: ADMIN_TOKEN, body: { from: '2026-01-01', to: '2026-12-31', autoSuspend: false },
    });
    assert.equal(evaluate.status, 200, JSON.stringify(evaluate.payload));
    assert.ok(Array.isArray(evaluate.payload.data.suppliers));
    assert.equal(evaluate.payload.data.autoSuspendApplied, false);

    // ---- MRP: what-if difference details and forecast version / org analysis over HTTP ----
    const whatIfBad = await request(baseUrl, '/api/mrp/what-if', { method: 'POST', token: PLANNER_TOKEN, body: { scenarios: [] } });
    assert.equal(whatIfBad.status, 400);
    assert.equal(whatIfBad.payload.code, 'VALIDATION_ERROR');
    const whatIf = await request(baseUrl, '/api/mrp/what-if', {
      method: 'POST', token: PLANNER_TOKEN,
      body: { base: { horizonDays: 7, startDate: '2026-12-31' }, scenarios: [{ name: 'base', overrides: {} }, { name: 'short', overrides: { horizonDays: 3 } }] },
    });
    assert.equal(whatIf.status, 200, JSON.stringify(whatIf.payload));
    assert.equal(whatIf.payload.data.simulated, true);
    assert.equal(whatIf.payload.data.scenarioCount, 2);
    assert.ok(Array.isArray(whatIf.payload.data.sensitivity));
    assert.ok(whatIf.payload.data.scenarios[1].differenceDetails);
    const accuracy = await request(baseUrl, '/api/mrp/forecast-accuracy?from=2026-01-01&to=2026-12-31', { token: PLANNER_TOKEN });
    assert.equal(accuracy.status, 200);
    assert.ok(Array.isArray(accuracy.payload.data.byVersion));
    assert.ok(Array.isArray(accuracy.payload.data.byOrgUnit));
  });
});
