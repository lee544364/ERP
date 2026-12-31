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

test('HTTP v0.7.0 routes, company data scope on orders and multi-step approval policies', async () => {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-http-v070-'));
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const output = [];
  const child = spawn(process.execPath, [serverEntry], {
    cwd: projectRoot,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DB_FILE: join(temporaryDirectory, 'http-v070.db') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => output.push(String(chunk)));
  child.stderr.on('data', (chunk) => output.push(String(chunk)));

  try {
    await waitForServer(baseUrl, child, output);

    // ---- Company data scope: a company-scoped user only sees and creates orders of its own company ----
    const company = await request(baseUrl, '/api/platform/companies', { method: 'POST', token: ADMIN_TOKEN, body: { code: 'C-API-070', name: 'API 数据域子公司' } });
    assert.equal(company.status, 201);
    const companyId = company.payload.data.id;
    const scopedUser = await request(baseUrl, '/api/platform/users', {
      method: 'POST', token: ADMIN_TOKEN,
      body: { username: 'api_scope_070', displayName: 'API 范围用户', roleCode: 'ADMIN', apiToken: 'api-scope-token-070', companyId, dataScope: 'COMPANY' },
    });
    assert.equal(scopedUser.status, 201);
    assert.equal(scopedUser.payload.data.dataScope, 'COMPANY');
    assert.equal(scopedUser.payload.data.companyId, companyId);

    const adminOrder = await request(baseUrl, '/api/orders/sales', {
      method: 'POST', token: ADMIN_TOKEN, body: { customerId: 1, warehouseId: 1, lines: [{ itemId: 2, quantity: 1, unitPrice: 10 }] },
    });
    assert.equal(adminOrder.status, 201);
    const adminOrderId = adminOrder.payload.data.id;
    const scopedOrder = await request(baseUrl, '/api/orders/sales', {
      method: 'POST', token: 'api-scope-token-070', body: { customerId: 1, warehouseId: 1, companyId: 1, lines: [{ itemId: 2, quantity: 1, unitPrice: 10 }] },
    });
    assert.equal(scopedOrder.status, 201, JSON.stringify(scopedOrder.payload));
    const scopedOrderId = scopedOrder.payload.data.id;

    const adminList = await request(baseUrl, '/api/orders/sales', { token: ADMIN_TOKEN });
    assert.equal(adminList.status, 200);
    const adminIds = adminList.payload.data.map((order) => Number(order.id));
    assert.ok(adminIds.includes(Number(adminOrderId)));
    assert.ok(adminIds.includes(Number(scopedOrderId)));
    const adminRow = adminList.payload.data.find((order) => Number(order.id) === Number(adminOrderId));
    const scopedRow = adminList.payload.data.find((order) => Number(order.id) === Number(scopedOrderId));
    assert.equal(Number(adminRow.company_id), 1);
    assert.equal(Number(scopedRow.company_id), Number(companyId), '公司范围用户创建的订单强制归属其公司');

    const scopedList = await request(baseUrl, '/api/orders/sales', { token: 'api-scope-token-070' });
    assert.equal(scopedList.status, 200);
    const scopedIds = scopedList.payload.data.map((order) => Number(order.id));
    assert.ok(scopedIds.includes(Number(scopedOrderId)));
    assert.ok(!scopedIds.includes(Number(adminOrderId)), '公司范围用户不能查看其他公司订单');
    assert.ok(scopedList.payload.data.every((order) => Number(order.company_id) === Number(companyId)));

    // ---- New v0.7.0 routes are wired and permission-guarded ----
    const cashFlow = await request(baseUrl, '/api/finance/reports/cash-flow', { token: ADMIN_TOKEN });
    assert.equal(cashFlow.status, 200);
    assert.equal(cashFlow.payload.data.reconciles, true);
    const equity = await request(baseUrl, '/api/finance/reports/equity', { token: ADMIN_TOKEN });
    assert.equal(equity.status, 200);
    assert.ok(Array.isArray(equity.payload.data.accounts));
    const taxReturn = await request(baseUrl, '/api/finance/tax/return', { token: ADMIN_TOKEN });
    assert.equal(taxReturn.status, 200);
    assert.equal(typeof taxReturn.payload.data.netTaxPayableCents, 'number');
    const fxList = await request(baseUrl, '/api/finance/fx-revaluations', { token: ADMIN_TOKEN });
    assert.equal(fxList.status, 200);
    assert.ok(Array.isArray(fxList.payload.data));
    const fxRun = await request(baseUrl, '/api/finance/fx-revaluations', { method: 'POST', token: ADMIN_TOKEN, body: {} });
    assert.equal(fxRun.status, 201);
    assert.deepEqual(fxRun.payload.data.currencies, []);
    const ledgerRules = await request(baseUrl, '/api/finance/ledger-rules', { token: ADMIN_TOKEN });
    assert.equal(ledgerRules.status, 200);
    assert.ok(Array.isArray(ledgerRules.payload.data));

    const policy = await request(baseUrl, '/api/platform/approval-policies', {
      method: 'POST', token: ADMIN_TOKEN, body: { requestType: 'HTTP_TEST', minAmountCents: 0, stepNo: 1, requiredRoleCode: 'ACCOUNTANT' },
    });
    assert.equal(policy.status, 201);
    assert.equal(policy.payload.data.requestType, 'HTTP_TEST');
    const policies = await request(baseUrl, '/api/platform/approval-policies?requestType=HTTP_TEST', { token: ADMIN_TOKEN });
    assert.equal(policies.status, 200);
    assert.equal(policies.payload.data.length, 1);
    const approval = await request(baseUrl, '/api/platform/approvals', {
      method: 'POST', token: ADMIN_TOKEN,
      body: { requestType: 'HTTP_TEST', referenceType: 'DOCUMENT', referenceId: 1, title: 'HTTP 测试审批', amountCents: 1000, maker: 'maker_http' },
    });
    assert.equal(approval.status, 201);
    assert.equal(approval.payload.data.totalSteps, 1);
    const approvalId = approval.payload.data.id;
    const approvalDetail = await request(baseUrl, `/api/platform/approvals/${approvalId}`, { token: ADMIN_TOKEN });
    assert.equal(approvalDetail.status, 200);
    assert.equal(approvalDetail.payload.data.steps.length, 1);
    const decision = await request(baseUrl, `/api/platform/approvals/${approvalId}/decision`, {
      method: 'POST', token: ADMIN_TOKEN, body: { decision: 'APPROVE', checker: 'checker_http', note: '通过' },
    });
    assert.equal(decision.status, 200, JSON.stringify(decision.payload));
    assert.equal(decision.payload.data.status, 'APPROVED');

    const schedule = await request(baseUrl, '/api/production/schedule', { method: 'POST', token: 'pln-token-v060', body: {} });
    assert.equal(schedule.status, 200);
    assert.equal(typeof schedule.payload.data.scheduledOrderCount, 'number');
    const subcontracts = await request(baseUrl, '/api/production/subcontract-orders', { token: ADMIN_TOKEN });
    assert.equal(subcontracts.status, 200);
    assert.ok(Array.isArray(subcontracts.payload.data));

    const pack = await request(baseUrl, '/api/warehouse/packages', { method: 'POST', token: ADMIN_TOKEN, body: { salesOrderId: scopedOrderId } });
    assert.equal(pack.status, 201, JSON.stringify(pack.payload));
    assert.equal(pack.payload.data.status, 'PACKED');
    const packages = await request(baseUrl, `/api/warehouse/packages?salesOrderId=${scopedOrderId}`, { token: ADMIN_TOKEN });
    assert.equal(packages.status, 200);
    assert.equal(packages.payload.data.length, 1);
    assert.equal(packages.payload.data[0].lines.length, 1);

    const reversals = await request(baseUrl, '/api/quality/purchase-invoice-reversals', { token: ADMIN_TOKEN });
    assert.equal(reversals.status, 200);
    assert.ok(Array.isArray(reversals.payload.data));
    const missingReversal = await request(baseUrl, '/api/quality/supplier-returns/999999/reverse', { method: 'POST', token: ADMIN_TOKEN, body: {} });
    assert.equal(missingReversal.status, 404);
    assert.equal(missingReversal.payload.code, 'SUPPLIER_RETURN_NOT_FOUND');

    const itemSources = await request(baseUrl, '/api/mrp/item-sources', { token: ADMIN_TOKEN });
    assert.equal(itemSources.status, 200);
    assert.ok(Array.isArray(itemSources.payload.data));
    const badSource = await request(baseUrl, '/api/mrp/item-sources', { method: 'POST', token: ADMIN_TOKEN, body: { itemId: 1 } });
    assert.equal(badSource.status, 400);
    assert.equal(badSource.payload.code, 'VALIDATION_ERROR');
    const todayText = new Date().toISOString().slice(0, 10);
    const mrpRun = await request(baseUrl, '/api/mrp/runs', {
      method: 'POST', token: ADMIN_TOKEN,
      body: { horizonDays: 7, startDate: todayText, forecastConsumptionStrategy: 'FORWARD', forecastVersion: 'ROLLING', finiteCapacity: true },
    });
    assert.equal(mrpRun.status, 201, JSON.stringify(mrpRun.payload));
    assert.equal(mrpRun.payload.data.finiteCapacity, true);
    assert.equal(mrpRun.payload.data.forecastConsumptionStrategy, 'FORWARD');
    assert.equal(mrpRun.payload.data.forecastVersion, 'ROLLING');
    const badMrpRun = await request(baseUrl, '/api/mrp/runs', { method: 'POST', token: ADMIN_TOKEN, body: { horizonDays: 7, startDate: todayText, forecastConsumptionStrategy: 'SIDEWAYS' } });
    assert.equal(badMrpRun.status, 400);
    assert.equal(badMrpRun.payload.code, 'VALIDATION_ERROR');

    const plannerFinance = await request(baseUrl, '/api/finance/reports/cash-flow', { token: 'pln-token-v060' });
    assert.equal(plannerFinance.status, 403);
    assert.equal(plannerFinance.payload.code, 'PERMISSION_DENIED');
  } finally {
    child.kill();
    await new Promise((resolveExit) => {
      if (child.exitCode !== null) return resolveExit();
      child.once('exit', resolveExit);
      setTimeout(resolveExit, 3000);
    });
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});
