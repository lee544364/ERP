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

async function request(baseUrl, path, { method = 'GET', token = null, body, tokenHeader = 'x-api-key' } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers[tokenHeader] = token;
  const response = await fetch(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let payload = null;
  try { payload = await response.json(); } catch { payload = null; }
  return { status: response.status, payload };
}

test('HTTP authentication, RBAC permission checks, audit trail and approval maker-checker', async () => {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-http-'));
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const output = [];
  const child = spawn(process.execPath, [serverEntry], {
    cwd: projectRoot,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DB_FILE: join(temporaryDirectory, 'http.db') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => output.push(String(chunk)));
  child.stderr.on('data', (chunk) => output.push(String(chunk)));

  try {
    await waitForServer(baseUrl, child, output);

    // Default system user keeps local/backward-compatible access without a token.
    const health = await request(baseUrl, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.payload.data.database, 'sqlite');
    const inventory = await request(baseUrl, '/api/inventory');
    assert.equal(inventory.status, 200);
    assert.ok(Array.isArray(inventory.payload.data));

    // Invalid tokens are rejected with 401; Bearer tokens work as well as X-API-Key.
    const badToken = await request(baseUrl, '/api/platform/roles', { token: 'bad-token' });
    assert.equal(badToken.status, 401);
    assert.equal(badToken.payload.code, 'AUTHENTICATION_FAILED');
    const bearerRoles = await request(baseUrl, '/api/platform/roles', { token: 'Bearer aud-token-v060', tokenHeader: 'authorization' });
    assert.equal(bearerRoles.status, 200);
    assert.ok(bearerRoles.payload.data.length >= 5);

    // Role with warehouse:* cannot read platform data; planner can read warehouse but cannot write it.
    const forbiddenRoles = await request(baseUrl, '/api/platform/roles', { token: 'wh-token-v060' });
    assert.equal(forbiddenRoles.status, 403);
    assert.equal(forbiddenRoles.payload.code, 'PERMISSION_DENIED');
    assert.equal(forbiddenRoles.payload.error?.details?.requiredPermission ?? forbiddenRoles.payload.details?.requiredPermission, 'platform:read');
    const plannerRead = await request(baseUrl, '/api/warehouse/locations', { token: 'pln-token-v060' });
    assert.equal(plannerRead.status, 200);
    const plannerWrite = await request(baseUrl, '/api/warehouse/locations', {
      method: 'POST', token: 'pln-token-v060', body: { warehouseId: 1, code: 'DENIED-LOC', name: '无权库位' },
    });
    assert.equal(plannerWrite.status, 403);
    assert.equal(plannerWrite.payload.code, 'PERMISSION_DENIED');
    assert.equal(plannerWrite.payload.details?.requiredPermission, 'warehouse:write');
    const plannerFinance = await request(baseUrl, '/api/finance/reports/statutory', { token: 'pln-token-v060' });
    assert.equal(plannerFinance.status, 403);

    // Warehouse role creates a location; duplicate code is a 409; unknown route is 404.
    const created = await request(baseUrl, '/api/warehouse/locations', {
      method: 'POST', token: 'wh-token-v060', body: { warehouseId: 1, code: 'API-LOC-1', name: 'API 库位' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.payload.code, 'CREATED');
    const duplicate = await request(baseUrl, '/api/warehouse/locations', {
      method: 'POST', token: 'wh-token-v060', body: { warehouseId: 1, code: 'API-LOC-1', name: '重复库位' },
    });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.payload.code, 'LOCATION_EXISTS');
    const missing = await request(baseUrl, '/api/not-a-route', { token: 'wh-token-v060' });
    assert.equal(missing.status, 404);
    assert.equal(missing.payload.code, 'ROUTE_NOT_FOUND');

    // Admin creates a user and the issued token receives the role's permissions; API token is masked in audit detail.
    const createdUser = await request(baseUrl, '/api/platform/users', {
      method: 'POST', token: 'adm-token-v060', body: { username: 'api-auditor', displayName: '接口审计员', roleCode: 'AUDITOR', apiToken: 'api-auditor-token' },
    });
    assert.equal(createdUser.status, 201);
    const auditorLogs = await request(baseUrl, '/api/audit/logs?pathPrefix=/api/platform/users', { token: 'api-auditor-token' });
    assert.equal(auditorLogs.status, 200);
    const userLog = auditorLogs.payload.data.find((entry) => entry.path === '/api/platform/users' && Number(entry.status_code) === 201);
    assert.ok(userLog);
    assert.equal(userLog.actor, 'admin');
    assert.equal(userLog.actor_role, 'ADMIN');
    assert.ok(userLog.detail_json.includes('"apiToken":"***"'));
    assert.equal(userLog.detail_json.includes('api-auditor-token'), false);

    // Audit trail captures both successful and forbidden write requests.
    const locationLogs = await request(baseUrl, '/api/audit/logs?pathPrefix=/api/warehouse/locations', { token: 'aud-token-v060' });
    assert.equal(locationLogs.status, 200);
    const logs = locationLogs.payload.data;
    assert.ok(logs.some((entry) => entry.actor === 'warehouse' && Number(entry.status_code) === 201));
    assert.ok(logs.some((entry) => entry.actor === 'planner' && Number(entry.status_code) === 403 && entry.method === 'POST'));
    const plannerLogs = await request(baseUrl, '/api/audit/logs?actor=planner&method=POST', { token: 'aud-token-v060' });
    assert.ok(plannerLogs.payload.data.some((entry) => entry.path === '/api/warehouse/locations'));

    // Warehouse role lacks finance:approve and platform:read for approvals; accountant can submit but cannot approve own request.
    const submitDenied = await request(baseUrl, '/api/platform/approvals', {
      method: 'POST', token: 'wh-token-v060', body: { requestType: 'GENERAL', referenceType: 'HTTP_TEST', referenceId: 1, title: '无权提交' },
    });
    assert.equal(submitDenied.status, 403);
    const submitted = await request(baseUrl, '/api/platform/approvals', {
      method: 'POST', token: 'acc-token-v060', body: { requestType: 'GENERAL', referenceType: 'HTTP_TEST', referenceId: 1, title: 'HTTP 审批', amountCents: 1000 },
    });
    assert.equal(submitted.status, 201);
    const approvalId = submitted.payload.data.id;
    assert.equal(submitted.payload.data.maker, 'accountant');
    const selfApprove = await request(baseUrl, `/api/platform/approvals/${approvalId}/decision`, {
      method: 'POST', token: 'acc-token-v060', body: { decision: 'APPROVE', checker: 'accountant' },
    });
    assert.equal(selfApprove.status, 409);
    assert.equal(selfApprove.payload.code, 'MAKER_CHECKER_VIOLATION');
    const approved = await request(baseUrl, `/api/platform/approvals/${approvalId}/decision`, {
      method: 'POST', token: 'adm-token-v060', body: { decision: 'APPROVE', note: '经理批准' },
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.payload.data.status, 'APPROVED');
    assert.equal(approved.payload.data.checker, 'admin');

    // Validation errors on new modules are returned as 400 VALIDATION_ERROR.
    const invalidTax = await request(baseUrl, '/api/finance/tax/calculate', { method: 'POST', token: 'acc-token-v060', body: { amount: 10 } });
    assert.equal(invalidTax.status, 400);
    assert.equal(invalidTax.payload.code, 'VALIDATION_ERROR');
    const fxRate = await request(baseUrl, '/api/finance/exchange-rate?from=USD&to=CNY', { token: 'acc-token-v060' });
    assert.equal(fxRate.status, 200);
    assert.ok(fxRate.payload.data.rate > 0);
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolveExit) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolveExit(); }, 3000);
      child.once('exit', () => { clearTimeout(timer); resolveExit(); });
    });
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});
