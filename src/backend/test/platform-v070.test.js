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

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-platform-v070-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  platform = await import('../src/platform.js');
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

test('users carry company data scope and API tokens expose it for authentication', async () => {
  const company = await platform.createCompany({ code: 'C002', name: '华南子公司', baseCurrencyCode: 'CNY' });
  assert.ok(company.id > 1);
  const scoped = await platform.createUser({
    username: 'subsidiary_user', displayName: '子公司计划员', roleCode: 'PLANNER', apiToken: 'subsidiary-token-v070',
    companyId: company.id, dataScope: 'COMPANY',
  });
  assert.equal(scoped.dataScope, 'COMPANY');
  assert.equal(Number(scoped.companyId), Number(company.id));
  assert.equal(scoped.apiToken, 'subsidiary-token-v070');

  const allUser = await platform.createUser({ username: 'group_planner', roleCode: 'PLANNER', apiToken: 'group-token-v070' });
  assert.equal(allUser.dataScope, 'ALL');
  assert.equal(allUser.companyId, null);

  const users = await platform.listUsers();
  const listedScoped = users.find((user) => user.username === 'subsidiary_user');
  assert.ok(listedScoped);
  assert.equal(listedScoped.data_scope, 'COMPANY');
  assert.equal(Number(listedScoped.company_id), Number(company.id));
  assert.equal(listedScoped.company_name, '华南子公司');

  const authenticated = await platform.authenticateToken('subsidiary-token-v070');
  assert.equal(authenticated.dataScope, 'COMPANY');
  assert.equal(Number(authenticated.companyId), Number(company.id));
  assert.equal(authenticated.roleCode, 'PLANNER');
  assert.ok(authenticated.permissions.includes('mrp:*'));
  const authenticatedAll = await platform.authenticateToken('group-token-v070');
  assert.equal(authenticatedAll.dataScope, 'ALL');
  assert.equal(authenticatedAll.companyId, null);
  assert.equal(platform.SYSTEM_USER.dataScope, 'ALL');

  await rejectsWith(platform.createUser({ username: 'bad_scope', roleCode: 'PLANNER', dataScope: 'COMPANY' }), 400, 'COMPANY_REQUIRED');
  await rejectsWith(platform.createUser({ username: 'bad_scope2', roleCode: 'PLANNER', dataScope: 'BRANCH' }), 400, 'INVALID_DATA_SCOPE');
  await rejectsWith(platform.createUser({ username: 'bad_company', roleCode: 'PLANNER', companyId: 999999, dataScope: 'ALL' }), 400, 'COMPANY_NOT_FOUND');
  await rejectsWith(platform.createUser({ username: 'bad_role', roleCode: 'NO_SUCH_ROLE' }), 400, 'ROLE_NOT_FOUND');
  await rejectsWith(platform.createUser({ username: 'subsidiary_user', roleCode: 'PLANNER' }), 409, 'USER_EXISTS');
});

test('approval policies drive multi-step approvals with amount bands, role checks and step cancellation', async () => {
  const first = await platform.createApprovalPolicy({
    requestType: 'payment_request', minAmountCents: 0, maxAmountCents: null, stepNo: 1, requiredRoleCode: 'ACCOUNTANT',
  });
  assert.equal(first.requestType, 'PAYMENT_REQUEST');
  assert.equal(first.stepNo, 1);
  assert.equal(first.requiredRoleCode, 'ACCOUNTANT');
  await rejectsWith(platform.createApprovalPolicy({
    requestType: 'payment_request', minAmountCents: 0, stepNo: 1, requiredRoleCode: 'ACCOUNTANT',
  }), 409, 'APPROVAL_POLICY_EXISTS');
  await rejectsWith(platform.createApprovalPolicy({
    requestType: 'payment_request', stepNo: 2, requiredRoleCode: 'NO_SUCH_ROLE',
  }), 400, 'ROLE_NOT_FOUND');
  await rejectsWith(platform.createApprovalPolicy({
    requestType: 'payment_request', minAmountCents: 100, maxAmountCents: 50, stepNo: 2, requiredRoleCode: 'ADMIN',
  }), 400, 'INVALID_AMOUNT_RANGE');
  await rejectsWith(platform.createApprovalPolicy({
    requestType: 'payment_request', minAmountCents: 0, stepNo: 0, requiredRoleCode: 'ADMIN',
  }), 400, 'INVALID_STEP_NO');
  await platform.createApprovalPolicy({ requestType: 'payment_request', minAmountCents: 500000, maxAmountCents: null, stepNo: 2, requiredRoleCode: 'ADMIN' });
  await platform.createApprovalPolicy({ requestType: 'payment_request', minAmountCents: 500000, maxAmountCents: null, stepNo: 3, requiredRoleCode: 'AUDITOR' });
  const policies = await platform.listApprovalPolicies({ requestType: 'payment_request' });
  assert.deepEqual(policies.map((policy) => policy.step_no).sort((a, b) => a - b), [1, 2, 3]);
  assert.equal(policies.length, 3);

  // Amount below the 5000.00 threshold only requires step 1.
  const small = await platform.submitApprovalRequest({
    requestType: 'PAYMENT_REQUEST', referenceType: 'PAYMENT_PROPOSAL', referenceId: 101, title: '小额付款', amountCents: 100000, maker: 'maker_a',
  });
  assert.equal(small.totalSteps, 1);
  assert.equal(small.currentStep, 1);
  assert.equal(small.amountCents, 100000);
  assert.deepEqual(small.steps.map((step) => step.status), ['PENDING']);
  const smallDecided = await platform.decideApprovalRequest(small.id, { checker: 'accountant_a', decision: 'APPROVE', note: '同意' }, { username: 'accountant_a', roleCode: 'ACCOUNTANT' });
  assert.equal(smallDecided.status, 'APPROVED');
  assert.equal(smallDecided.totalSteps, 1);
  assert.equal(smallDecided.checkedStep, 1);
  assert.equal(smallDecided.stepStatus, 'APPROVED');

  // Amount at/above the threshold requires 3 sequential steps.
  const large = await platform.submitApprovalRequest({
    requestType: 'PAYMENT_REQUEST', referenceType: 'PAYMENT_PROPOSAL', referenceId: 102, title: '大额付款', amountCents: 600000, maker: 'maker_b',
  });
  assert.equal(large.totalSteps, 3);
  assert.equal(large.currentStep, 1);
  assert.deepEqual(large.steps.map((step) => [step.stepNo, step.requiredRoleCode, step.status]), [
    [1, 'ACCOUNTANT', 'PENDING'], [2, 'ADMIN', 'WAITING'], [3, 'AUDITOR', 'WAITING'],
  ]);

  // Wrong role for the current step is rejected with 403 and nothing is mutated.
  await rejectsWith(platform.decideApprovalRequest(large.id, { checker: 'auditor_b', decision: 'APPROVE' }, { username: 'auditor_b', roleCode: 'AUDITOR' }), 403, 'APPROVAL_ROLE_MISMATCH', /ACCOUNTANT/);
  const afterMismatch = await platform.getApprovalRequest(large.id);
  assert.equal(afterMismatch.status, 'PENDING');
  assert.equal(afterMismatch.currentStep, 1);
  assert.deepEqual(afterMismatch.steps.map((step) => step.status), ['PENDING', 'WAITING', 'WAITING']);

  // Maker-checker still applies at each step.
  await rejectsWith(platform.decideApprovalRequest(large.id, { checker: 'maker_b', decision: 'APPROVE' }, { username: 'maker_b', roleCode: 'ACCOUNTANT' }), 409, 'MAKER_CHECKER_VIOLATION');

  const step1 = await platform.decideApprovalRequest(large.id, { checker: 'accountant_b', decision: 'APPROVE', note: '财务审核通过' }, { username: 'accountant_b', roleCode: 'ACCOUNTANT' });
  assert.equal(step1.status, 'PENDING');
  assert.equal(step1.totalSteps, 3);
  assert.equal(step1.checkedStep, 1);
  assert.equal(step1.stepStatus, 'APPROVED');
  assert.equal(step1.nextStep, 2);
  assert.equal(step1.nextRole, 'ADMIN');
  const afterStep1 = await platform.getApprovalRequest(large.id);
  assert.equal(afterStep1.status, 'PENDING');
  assert.equal(afterStep1.currentStep, 2);
  assert.deepEqual(afterStep1.steps.map((step) => step.status), ['APPROVED', 'PENDING', 'WAITING']);
  assert.equal(afterStep1.steps[0].approver, 'accountant_b');
  assert.equal(afterStep1.steps[0].note, '财务审核通过');

  const rejected = await platform.decideApprovalRequest(large.id, { checker: 'admin_b', decision: 'REJECT', note: '预算不足' }, { username: 'admin_b', roleCode: 'ADMIN' });
  assert.equal(rejected.status, 'REJECTED');
  assert.equal(rejected.checkedStep, 2);
  assert.equal(rejected.stepStatus, 'REJECTED');
  const afterReject = await platform.getApprovalRequest(large.id);
  assert.equal(afterReject.status, 'REJECTED');
  assert.deepEqual(afterReject.steps.map((step) => step.status), ['APPROVED', 'REJECTED', 'CANCELLED']);
  assert.equal(afterReject.steps[2].status, 'CANCELLED');
  await rejectsWith(platform.decideApprovalRequest(large.id, { checker: 'admin_c', decision: 'APPROVE' }, { username: 'admin_c', roleCode: 'ADMIN' }), 409, 'APPROVAL_NOT_PENDING');

  // ADMIN may approve any step; a three-step request completes with sequential approvals.
  const full = await platform.submitApprovalRequest({
    requestType: 'PAYMENT_REQUEST', referenceType: 'PAYMENT_PROPOSAL', referenceId: 103, title: '全额审批', amountCents: 800000, maker: 'maker_c',
  });
  const adminActor = { username: 'admin_override', roleCode: 'ADMIN' };
  const firstApprove = await platform.decideApprovalRequest(full.id, { checker: 'admin_override', decision: 'APPROVE' }, adminActor);
  assert.equal(firstApprove.status, 'PENDING');
  assert.equal(firstApprove.nextStep, 2);
  const secondApprove = await platform.decideApprovalRequest(full.id, { checker: 'admin_override', decision: 'APPROVE' }, adminActor);
  assert.equal(secondApprove.status, 'PENDING');
  assert.equal(secondApprove.nextStep, 3);
  const finalApprove = await platform.decideApprovalRequest(full.id, { checker: 'admin_override', decision: 'APPROVE' }, adminActor);
  assert.equal(finalApprove.status, 'APPROVED');
  assert.equal(finalApprove.checkedStep, 3);
  const stored = await platform.getApprovalRequest(full.id);
  assert.deepEqual(stored.steps.map((step) => step.status), ['APPROVED', 'APPROVED', 'APPROVED']);
  assert.equal(stored.checker, 'admin_override');
  assert.equal(stored.currentStep, 3);
  assert.equal(stored.totalSteps, 3);

  // A request type without configured policies keeps the legacy single-approval behaviour.
  const unconfigured = await platform.submitApprovalRequest({
    requestType: 'OTHER_REQUEST', referenceType: 'DOCUMENT', referenceId: 104, title: '无策略审批', amountCents: 5000, maker: 'maker_d',
  });
  assert.equal(unconfigured.totalSteps, 0);
  assert.equal(unconfigured.steps.length, 0);
  const simple = await platform.decideApprovalRequest(unconfigured.id, { checker: 'checker_d', decision: 'APPROVE' });
  assert.equal(simple.status, 'APPROVED');
  assert.equal(simple.totalSteps, 0);
});
