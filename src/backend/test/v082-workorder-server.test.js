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
const PLANNER_TOKEN = 'pln-token-v060';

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

test('HTTP v0.8.2 work orders: separated permissions, full execution path, workbench and immutability', async () => {
  await withServer('erp-agent-http-v082-wo-', async (baseUrl) => {
    // 角色与用户：执行员（仅 production:execute）、质检员（仅 production:quality）、结案员（仅 production:close）
    const execRole = await request(baseUrl, '/api/platform/roles', { method: 'POST', token: ADMIN_TOKEN, body: { code: 'WOEXEC', name: '工单执行员', permissions: ['production:execute'] } });
    assert.equal(execRole.status, 201, JSON.stringify(execRole.payload));
    const qcRole = await request(baseUrl, '/api/platform/roles', { method: 'POST', token: ADMIN_TOKEN, body: { code: 'WOQC', name: '工单质检员', permissions: ['production:quality'] } });
    assert.equal(qcRole.status, 201, JSON.stringify(qcRole.payload));
    const closeRole = await request(baseUrl, '/api/platform/roles', { method: 'POST', token: ADMIN_TOKEN, body: { code: 'WOCLOSER', name: '工单结案员', permissions: ['production:close'] } });
    assert.equal(closeRole.status, 201, JSON.stringify(closeRole.payload));
    for (const [username, roleCode, apiToken] of [['woexec', 'WOEXEC', 'woexec-token-v082'], ['woqc', 'WOQC', 'woqc-token-v082'], ['wocloser', 'WOCLOSER', 'wocloser-token-v082']]) {
      const user = await request(baseUrl, '/api/platform/users', { method: 'POST', token: ADMIN_TOKEN, body: { username, displayName: username, roleCode, apiToken } });
      assert.equal(user.status, 201, JSON.stringify(user.payload));
    }
    const EXEC_TOKEN = 'woexec-token-v082';
    const QC_TOKEN = 'woqc-token-v082';
    const CLOSER_TOKEN = 'wocloser-token-v082';

    // 权限不足：执行员不能创建/下达/质检/结案/查看
    const deniedCreate = await request(baseUrl, '/api/work-orders', { method: 'POST', token: EXEC_TOKEN, body: { productionOrderId: 1 } });
    assert.equal(deniedCreate.status, 403);
    assert.equal(deniedCreate.payload.code, 'PERMISSION_DENIED');
    const deniedRead = await request(baseUrl, '/api/work-orders', { token: EXEC_TOKEN });
    assert.equal(deniedRead.status, 403);
    const deniedRelease = await request(baseUrl, '/api/work-orders/1/release', { method: 'POST', token: EXEC_TOKEN, body: {} });
    assert.equal(deniedRelease.status, 403);
    const deniedQuality = await request(baseUrl, '/api/work-orders/1/dispositions', { method: 'POST', token: EXEC_TOKEN, body: { dispositionType: 'SCRAP', quantity: 1, reason: 'x' } });
    assert.equal(deniedQuality.status, 403);
    const deniedClose = await request(baseUrl, '/api/work-orders/1/close', { method: 'POST', token: EXEC_TOKEN });
    assert.equal(deniedClose.status, 403);

    // 管理员创建生产订单 + 工单（种子 FG-UNIT：BOM RM-ALU×2、工艺 ASM-10、库存 50）
    const order = await request(baseUrl, '/api/orders/production', { method: 'POST', token: ADMIN_TOKEN, body: { outputItemId: 2, warehouseId: 1, quantity: 20 } });
    assert.equal(order.status, 201, JSON.stringify(order.payload));
    const productionOrderId = order.payload.data.id ?? order.payload.data;
    const created = await request(baseUrl, '/api/work-orders', { method: 'POST', token: ADMIN_TOKEN, body: { productionOrderId, ownerName: '张计划', backflushItemIds: [1] } });
    assert.equal(created.status, 201, JSON.stringify(created.payload));
    const workOrderId = created.payload.data.id;
    assert.equal(created.payload.data.status, 'RELEASE_PENDING');
    // 重复生成 → 409
    const duplicate = await request(baseUrl, '/api/work-orders', { method: 'POST', token: ADMIN_TOKEN, body: { productionOrderId } });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.payload.code, 'WORK_ORDER_ALREADY_EXISTS');

    // 台账筛选与齐套检查
    const list = await request(baseUrl, '/api/work-orders?status=RELEASE_PENDING&ownerName=张计划', { token: PLANNER_TOKEN });
    assert.equal(list.status, 200);
    assert.equal(list.payload.data.some((row) => row.id === workOrderId), true);
    const readiness = await request(baseUrl, `/api/work-orders/${workOrderId}/readiness`, { token: PLANNER_TOKEN });
    assert.equal(readiness.status, 200);
    assert.equal(readiness.payload.data.ready, true, JSON.stringify(readiness.payload.data));

    // 下达（production:release）
    const released = await request(baseUrl, `/api/work-orders/${workOrderId}/release`, { method: 'POST', token: ADMIN_TOKEN, body: {} });
    assert.equal(released.status, 200, JSON.stringify(released.payload));
    assert.equal(released.payload.data.status, 'RELEASED');
    assert.equal(released.payload.data.operations.length, 1);
    const operationId = released.payload.data.operations[0].id;

    // 执行员派工与报工（production:execute）
    const dispatch = await request(baseUrl, `/api/work-orders/${workOrderId}/operations/${operationId}/dispatch`, { method: 'POST', token: EXEC_TOKEN, body: { machineNo: 1, assignee: '李执行' } });
    assert.equal(dispatch.status, 200, JSON.stringify(dispatch.payload));
    const report = await request(baseUrl, `/api/work-orders/${workOrderId}/operations/${operationId}/report`, { method: 'POST', token: EXEC_TOKEN, body: { qualifiedQuantity: 20, idempotencyKey: 'HTTP-WO-REPORT-1' } });
    assert.equal(report.status, 201, JSON.stringify(report.payload));
    assert.ok(report.payload.data.voucherNo);
    const repeat = await request(baseUrl, `/api/work-orders/${workOrderId}/operations/${operationId}/report`, { method: 'POST', token: EXEC_TOKEN, body: { qualifiedQuantity: 20, idempotencyKey: 'HTTP-WO-REPORT-1' } });
    assert.equal(repeat.status, 201);
    assert.equal(repeat.payload.data.duplicate, true);
    // 反冲领料 20×2 = 40，库存 50 → 10
    const inventory = await request(baseUrl, '/api/inventory', { token: ADMIN_TOKEN });
    const rmBalance = inventory.payload.data.find((row) => row.item_id === 1 || row.itemId === 1);
    assert.ok(rmBalance, '应包含原料库存');

    // 质检员处置（production:quality），执行员被拒
    const qcDenied = await request(baseUrl, `/api/work-orders/${workOrderId}/dispositions`, { method: 'POST', token: EXEC_TOKEN, body: { dispositionType: 'SCRAP', quantity: 1, reason: '试试' } });
    assert.equal(qcDenied.status, 403);
    const disposition = await request(baseUrl, `/api/work-orders/${workOrderId}/dispositions`, { method: 'POST', token: QC_TOKEN, body: { dispositionType: 'CONCESSION', quantity: 0.001, reason: 'HTTP 让步验证' } });
    assert.equal(disposition.status, 201, JSON.stringify(disposition.payload));

    // 完工入库（production:execute）
    const receipt = await request(baseUrl, `/api/work-orders/${workOrderId}/receipts`, { method: 'POST', token: EXEC_TOKEN, body: { quantity: 20.001 } });
    assert.equal(receipt.status, 201, JSON.stringify(receipt.payload));

    // 结案员结案（production:close）
    const closeDenied = await request(baseUrl, `/api/work-orders/${workOrderId}/close`, { method: 'POST', token: EXEC_TOKEN });
    assert.equal(closeDenied.status, 403);
    const close = await request(baseUrl, `/api/work-orders/${workOrderId}/close`, { method: 'POST', token: CLOSER_TOKEN });
    assert.equal(close.status, 200, JSON.stringify(close.payload));
    assert.equal(close.payload.data.costs.receiptValueCents, Math.round(20.001 * 1500));

    // 工单工作台
    const bench = await request(baseUrl, '/api/work-orders/workbench', { token: PLANNER_TOKEN });
    assert.equal(bench.status, 200);
    assert.ok(bench.payload.data.counts);
    // 已结案工单不可再操作
    const afterClose = await request(baseUrl, `/api/work-orders/${workOrderId}/receipts`, { method: 'POST', token: EXEC_TOKEN, body: { quantity: 1 } });
    assert.equal(afterClose.status, 409);
    assert.equal(afterClose.payload.code, 'WORK_ORDER_NOT_EXECUTABLE');
    const detail = await request(baseUrl, `/api/work-orders/${workOrderId}`, { token: PLANNER_TOKEN });
    assert.equal(detail.status, 200);
    assert.equal(detail.payload.data.status, 'CLOSED');
    assert.ok(detail.payload.data.statusLogs.some((log) => log.action === 'close'));
  });
});
