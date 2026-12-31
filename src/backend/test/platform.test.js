import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let temporaryDirectory;
let db;
let closeDatabase;
let initializeDatabase;
let platform;
let utcDate;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-platform-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  platform = await import('../src/platform.js');
  ({ utcDate } = await import('../src/accounting.js'));
  await initializeDatabase();
});

after(async () => {
  await closeDatabase();
  await rm(temporaryDirectory, { recursive: true, force: true });
});

async function rejectsWith(promise, expectedStatus, expectedCode, messagePattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, expectedCode, `期望业务错误码 ${expectedCode}，实际 ${error.code}: ${error.message}`);
    assert.equal(error.status, expectedStatus);
    if (messagePattern) assert.match(error.message, messagePattern);
    return true;
  });
}

const addDays = (date, days) => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

test('RBAC roles, API token authentication and user lifecycle', async () => {
  assert.equal(platform.SYSTEM_USER.system, true);
  assert.equal(platform.hasPermission(['*'], 'finance:write'), true);
  assert.equal(platform.hasPermission(['warehouse:*'], 'warehouse:write'), true);
  assert.equal(platform.hasPermission(['warehouse:*'], 'warehouse:read'), true);
  assert.equal(platform.hasPermission(['warehouse:*'], 'finance:write'), false);
  assert.equal(platform.hasPermission(['platform:read'], 'platform:read'), true);
  assert.equal(platform.hasPermission([], 'platform:read'), false);
  assert.equal(platform.hasPermission([], null), true);

  const roles = await platform.listRoles();
  assert.ok(roles.length >= 5);
  assert.ok(roles.every((role) => role.permissionText === role.permissions.join(',')));
  assert.deepEqual(roles.find((role) => role.code === 'ADMIN').permissions, ['*']);

  const createdRole = await platform.createRole({ code: 'QA-INSPECTOR', name: '质检员', permissions: ['quality:read', 'quality:write', 'quality:read'] });
  assert.deepEqual(createdRole.permissions, ['quality:read', 'quality:write']);
  await rejectsWith(platform.createRole({ code: 'QA-INSPECTOR', name: '重复角色', permissions: ['quality:read'] }), 409, 'ROLE_EXISTS');
  await rejectsWith(platform.createRole({ code: 'EMPTY-ROLE', name: '空角色', permissions: [] }), 400, 'ROLE_PERMISSIONS_REQUIRED');

  const admin = await platform.authenticateToken('adm-token-v060');
  assert.equal(admin.username, 'admin');
  assert.equal(admin.roleCode, 'ADMIN');
  assert.equal(admin.system, false);
  assert.deepEqual(admin.permissions, ['*']);
  const auditor = await platform.authenticateToken('aud-token-v060');
  assert.equal(auditor.roleCode, 'AUDITOR');
  assert.deepEqual(auditor.permissions, ['report:*', 'platform:read', 'audit:read']);
  await rejectsWith(platform.authenticateToken('not-a-real-token'), 401, 'AUTHENTICATION_FAILED');
  assert.equal(await platform.authenticateToken(''), null);

  const user = await platform.createUser({ username: 'inspector1', displayName: '质检员一号', roleCode: 'QA-INSPECTOR', apiToken: 'insp-token-001' });
  assert.equal(user.apiToken, 'insp-token-001');
  await rejectsWith(platform.createUser({ username: 'inspector1', roleCode: 'QA-INSPECTOR' }), 409, 'USER_EXISTS');
  await rejectsWith(platform.createUser({ username: 'inspector2', roleCode: 'QA-INSPECTOR', apiToken: 'insp-token-001' }), 409, 'API_TOKEN_EXISTS');
  await rejectsWith(platform.createUser({ username: 'ghost', roleCode: 'NO-SUCH-ROLE' }), 400, 'ROLE_NOT_FOUND');
  const generated = await platform.createUser({ username: 'generated-user', roleCode: 'WAREHOUSE' });
  assert.match(generated.apiToken, /^TOK-/);
  const authenticated = await platform.authenticateToken('insp-token-001');
  assert.equal(authenticated.username, 'inspector1');
  assert.deepEqual(authenticated.permissions, ['quality:read', 'quality:write']);
  const users = await platform.listUsers();
  assert.ok(users.some((entry) => entry.username === 'inspector1' && entry.role_name === '质检员'));
  assert.equal(users.some((entry) => 'api_token' in entry), false);

  await rejectsWith(platform.deactivateUser(1), 409, 'CANNOT_DEACTIVATE_ADMIN');
  await rejectsWith(platform.deactivateUser(999999), 404, 'USER_NOT_FOUND');
  const deactivated = await platform.deactivateUser(user.id);
  assert.equal(deactivated.activeFlag, 0);
  await rejectsWith(platform.authenticateToken('insp-token-001'), 401, 'AUTHENTICATION_FAILED');
});

test('approval workflow enforces maker-checker and records decisions', async () => {
  const submitted = await platform.submitApprovalRequest({
    requestType: 'GENERAL', referenceType: 'TEST_DOC', referenceId: 1, title: '通用审批', amountCents: 5000, payload: { source: 'unit-test' },
  }, { username: 'accountant' });
  assert.equal(submitted.status, 'PENDING');
  assert.equal(submitted.maker, 'accountant');

  const detail = await platform.getApprovalRequest(submitted.id);
  assert.deepEqual(detail.payload, { source: 'unit-test' });
  await rejectsWith(platform.getApprovalRequest(999999), 404, 'APPROVAL_NOT_FOUND');
  await rejectsWith(platform.decideApprovalRequest(submitted.id, { decision: 'APPROVE', checker: 'accountant' }), 409, 'MAKER_CHECKER_VIOLATION');
  await rejectsWith(platform.decideApprovalRequest(submitted.id, { decision: 'APPROVE', checker: '' }), 400, 'CHECKER_REQUIRED');
  const approved = await platform.decideApprovalRequest(submitted.id, { decision: 'APPROVE', checker: 'manager', note: '同意' });
  assert.equal(approved.status, 'APPROVED');
  assert.equal(approved.checker, 'manager');
  assert.equal(approved.decisionNote, '同意');
  assert.ok(approved.decidedAt);
  await rejectsWith(platform.decideApprovalRequest(submitted.id, { decision: 'REJECT', checker: 'manager' }), 409, 'APPROVAL_NOT_PENDING');
  await rejectsWith(platform.decideApprovalRequest(999999, { decision: 'APPROVE', checker: 'manager' }), 404, 'APPROVAL_NOT_FOUND');

  const second = await platform.submitApprovalRequest({ requestType: 'GENERAL', referenceType: 'TEST_DOC', referenceId: 2, title: '驳回审批', maker: 'planner' });
  const rejected = await platform.decideApprovalRequest(second.id, { decision: 'REJECT', checker: 'manager', note: '不符合规定' });
  assert.equal(rejected.status, 'REJECTED');
  const pending = await platform.listApprovalRequests({ status: 'PENDING' });
  assert.equal(pending.some((entry) => entry.id === submitted.id), false);
  const forReference = await platform.listApprovalRequests({ referenceType: 'TEST_DOC', referenceId: 2 });
  assert.equal(forReference.length, 1);
  assert.equal(forReference[0].status, 'REJECTED');
  assert.equal(forReference[0].maker, 'planner');
});

test('audit logs persist actor, request metadata and payload detail', async () => {
  await platform.writeAuditLog({
    requestId: 'req-001', actor: 'accountant', actorRole: 'ACCOUNTANT', method: 'POST', path: '/api/finance/vouchers',
    action: 'POST /api/finance/vouchers', statusCode: 201, detail: { voucherId: 10, items: [1, 2] },
  });
  await platform.writeAuditLog({ actor: 'warehouse', actorRole: 'WAREHOUSE', method: 'POST', path: '/api/warehouse/tasks', statusCode: 403 });
  const byActor = await platform.listAuditLogs({ actor: 'accountant', limit: 10 });
  assert.ok(byActor.length >= 1);
  const entry = byActor.find((log) => log.request_id === 'req-001');
  assert.ok(entry);
  assert.equal(entry.method, 'POST');
  assert.equal(entry.path, '/api/finance/vouchers');
  assert.equal(Number(entry.status_code), 201);
  assert.deepEqual(JSON.parse(entry.detail_json), { voucherId: 10, items: [1, 2] });
  const byPrefix = await platform.listAuditLogs({ pathPrefix: '/api/warehouse' });
  assert.ok(byPrefix.some((log) => log.actor === 'warehouse' && Number(log.status_code) === 403));
  const byMethod = await platform.listAuditLogs({ method: 'POST', limit: 1000 });
  assert.ok(byMethod.length >= 2);
  assert.ok(byMethod.every((log) => log.method === 'POST'));
});

test('company, organisation and ledger master data validate relationships', async () => {
  const companies = await platform.listCompanies();
  assert.ok(companies.some((entry) => entry.code === 'C001' && entry.base_currency_code === 'CNY'));
  const company = await platform.createCompany({ code: 'C002', name: '第二有限公司', taxNo: '91440300TEST', baseCurrencyCode: 'CNY' });
  assert.equal(company.code, 'C002');
  await rejectsWith(platform.createCompany({ code: 'C002', name: '重复公司' }), 409, 'COMPANY_EXISTS');
  await rejectsWith(platform.createCompany({ code: 'C003', name: '币种错误', baseCurrencyCode: 'ZZZ' }), 400, 'CURRENCY_NOT_FOUND');

  const headquarter = await platform.createOrgUnit({ companyId: company.id, code: 'HQ', name: '总部', orgType: 'COMPANY' });
  const department = await platform.createOrgUnit({ companyId: company.id, code: 'SALES', name: '销售部', parentId: headquarter.id });
  assert.equal(department.parentId, headquarter.id);
  await rejectsWith(platform.createOrgUnit({ companyId: company.id, code: 'SALES', name: '重复部门' }), 409, 'ORG_UNIT_EXISTS');
  await rejectsWith(platform.createOrgUnit({ companyId: company.id, code: 'ORPHAN', name: '孤立组织', parentId: 999999 }), 400, 'PARENT_ORG_NOT_FOUND');
  await rejectsWith(platform.createOrgUnit({ companyId: 1, code: 'MISMATCH', name: '跨公司父组织', parentId: headquarter.id }), 400, 'ORG_COMPANY_MISMATCH');
  await rejectsWith(platform.createOrgUnit({ companyId: 999999, code: 'NOCOMP', name: '无公司' }), 400, 'COMPANY_NOT_FOUND');
  const orgTree = await platform.listOrgUnits({ companyId: company.id });
  assert.equal(orgTree.length, 2);
  assert.equal(orgTree.find((entry) => entry.code === 'SALES').parent_name, '总部');
  assert.equal(orgTree[0].company_name, '第二有限公司');

  const ledger = await platform.createLedger({ code: 'C002-MGMT', name: '管理账簿', companyId: company.id, currencyCode: 'CNY', ledgerType: 'SECONDARY' });
  assert.equal(ledger.companyId, company.id);
  await rejectsWith(platform.createLedger({ code: 'C002-MGMT', name: '重复账簿', companyId: company.id }), 409, 'LEDGER_EXISTS');
  await rejectsWith(platform.createLedger({ code: 'BAD-LEDGER', name: '公司不存在', companyId: 999999 }), 400, 'COMPANY_NOT_FOUND');
  await rejectsWith(platform.createLedger({ code: 'BAD-CUR', name: '币种错误', companyId: company.id, currencyCode: 'ZZZ' }), 400, 'CURRENCY_NOT_FOUND');
  const ledgers = await platform.listLedgers();
  assert.ok(ledgers.some((entry) => entry.id === ledger.id && entry.company_name === '第二有限公司'));
  assert.ok(ledgers.some((entry) => entry.code === 'PRIMARY' && entry.ledger_type === 'PRIMARY'));
});

test('master data versions record snapshots and resolve the effective version by date', async () => {
  const today = utcDate();
  const originalName = (await db.query('SELECT name FROM items WHERE id=1')).rows[0].name;
  const first = await platform.recordMasterVersion({ entityType: 'ITEM', entityId: 1, validFrom: today, createdBy: 'planner' }, { username: 'accountant' });
  assert.equal(first.versionNo, 1);
  assert.equal(first.entityType, 'ITEM');
  await db.query('UPDATE items SET name=? WHERE id=1', ['物料一-修订']);
  const second = await platform.recordMasterVersion({ entityType: 'ITEM', entityId: 1, validFrom: addDays(today, 10), createdBy: 'planner' });
  assert.equal(second.versionNo, 2);
  await rejectsWith(platform.recordMasterVersion({ entityType: 'ITEM', entityId: 1, validFrom: addDays(today, 5), validTo: addDays(today, 1) }), 400, 'INVALID_VERSION_PERIOD');
  await rejectsWith(platform.recordMasterVersion({ entityType: 'UNKNOWN', entityId: 1 }), 400, 'MASTER_ENTITY_INVALID');
  await rejectsWith(platform.recordMasterVersion({ entityType: 'ITEM', entityId: 999999 }), 404, 'MASTER_RECORD_NOT_FOUND');

  const versions = await platform.listMasterVersions({ entityType: 'ITEM', entityId: 1 });
  assert.equal(versions.length, 2);
  assert.equal(Number(versions[0].version_no), 2);
  assert.ok(versions[0].snapshot && typeof versions[0].snapshot === 'object');
  assert.equal(versions[0].snapshot.id, 1);
  assert.notEqual(versions[0].snapshot.name, versions[1].snapshot.name);
  assert.equal(versions[1].snapshot.name, originalName);

  const early = await platform.resolveMasterVersion({ entityType: 'ITEM', entityId: 1, date: addDays(today, 3) });
  assert.equal(early.versionNo, 1);
  const late = await platform.resolveMasterVersion({ entityType: 'ITEM', entityId: 1, date: addDays(today, 15) });
  assert.equal(late.versionNo, 2);
  assert.equal(late.snapshot.name, '物料一-修订');
  const beforeAny = await platform.resolveMasterVersion({ entityType: 'ITEM', entityId: 1, date: addDays(today, -5) });
  assert.equal(beforeAny, null);
});
