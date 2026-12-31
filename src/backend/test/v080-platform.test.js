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
let operations;
let utcDate;

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-v080-platform-'));
  process.env.DB_FILE = join(temporaryDirectory, 'test.db');
  ({ db, closeDatabase, initializeDatabase } = await import('../src/db.js'));
  platform = await import('../src/platform.js');
  operations = await import('../src/operations.js');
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
const addHoursIso = (timestamp, hours) => {
  const value = new Date(`${String(timestamp).replace(' ', 'T')}Z`);
  value.setUTCHours(value.getUTCHours() + hours);
  return value.toISOString();
};

let sequence = 0;
const nextCode = (prefix) => `${prefix}-${++sequence}`;

test('v0.8.0 data scope: ORG users, company enforcement and field-level masking', async () => {
  const company = await platform.createCompany({ code: nextCode('C8P'), name: '组织范围公司', baseCurrencyCode: 'CNY' });
  const otherCompany = await platform.createCompany({ code: nextCode('C8Q'), name: '其他公司', baseCurrencyCode: 'CNY' });
  const orgUnit = await platform.createOrgUnit({ companyId: company.id, code: nextCode('ORG'), name: '计划部' });
  assert.equal(Number(orgUnit.companyId), Number(company.id));

  await rejectsWith(platform.createUser({ username: 'org_missing', roleCode: 'PLANNER', dataScope: 'ORG' }), 400, 'ORG_UNIT_REQUIRED');
  await rejectsWith(platform.createUser({ username: 'org_bad', roleCode: 'PLANNER', dataScope: 'ORG', orgUnitId: 999999 }), 400, 'ORG_UNIT_NOT_FOUND');
  await rejectsWith(platform.createUser({ username: 'org_mismatch', roleCode: 'PLANNER', dataScope: 'ORG', orgUnitId: orgUnit.id, companyId: otherCompany.id }), 400, 'ORG_COMPANY_MISMATCH');
  const user = await platform.createUser({ username: 'org_planner', displayName: '组织计划员', roleCode: 'PLANNER', dataScope: 'ORG', orgUnitId: orgUnit.id, apiToken: 'org-planner-token-v080' });
  assert.equal(user.dataScope, 'ORG');
  assert.equal(Number(user.orgUnitId), Number(orgUnit.id));
  assert.equal(Number(user.companyId), Number(company.id), 'ORG 用户自动继承组织所属公司');
  const authenticated = await platform.authenticateToken('org-planner-token-v080');
  assert.equal(authenticated.dataScope, 'ORG');
  assert.equal(Number(authenticated.orgUnitId), Number(orgUnit.id));
  assert.equal(Number(authenticated.companyId), Number(company.id));
  assert.ok(authenticated.permissions.includes('mrp:*'));

  const scoped = platform.resolveDataScope(authenticated, null);
  assert.equal(scoped.companyId, Number(company.id));
  assert.equal(scoped.orgUnitId, Number(orgUnit.id));
  assert.equal(scoped.scope, 'ORG');
  assert.equal(platform.resolveDataScope(authenticated, company.id).companyId, Number(company.id));
  await rejectsWith(Promise.resolve().then(() => platform.resolveDataScope(authenticated, otherCompany.id)), 403, 'DATA_SCOPE_VIOLATION');
  const allScope = platform.resolveDataScope({ ...platform.SYSTEM_USER }, otherCompany.id);
  assert.equal(allScope.companyId, Number(otherCompany.id));
  assert.equal(allScope.scope, 'ALL');
  const companyScoped = platform.resolveDataScope({ username: 'u', roleCode: 'PLANNER', dataScope: 'COMPANY', companyId: company.id, permissions: [] }, null);
  assert.equal(companyScoped.companyId, Number(company.id));
  assert.equal(companyScoped.orgUnitId, null);

  const records = [
    { id: 1, code: 'C1', credit_limit_cents: 500000, name: '客户一' },
    { id: 2, code: 'C2', credit_limit_cents: 0, name: '客户二' },
  ];
  const plain = await platform.maskSensitiveFields({ username: 'plain', permissions: [] }, 'customers', records);
  assert.equal(plain[0].credit_limit_cents, null);
  assert.equal(plain[1].credit_limit_cents, null);
  assert.deepEqual(plain[0].maskedFields, ['credit_limit_cents']);
  assert.equal(plain[0].name, '客户一');
  const permitted = await platform.maskSensitiveFields({ username: 'fin', permissions: ['field:customers.creditLimit'] }, 'customers', records);
  assert.equal(permitted[0].credit_limit_cents, 500000);
  assert.equal(permitted[0].maskedFields, undefined);
  const wildcard = await platform.maskSensitiveFields({ username: 'wild', permissions: ['field:*'] }, 'suppliers', [{ id: 1, tax_code_id: 3, name: '供应商' }]);
  assert.equal(wildcard[0].tax_code_id, 3);
  const supplierMasked = await platform.maskSensitiveFields({ username: 'plain', permissions: ['finance:read'] }, 'suppliers', [{ id: 1, tax_code_id: 3, name: '供应商' }]);
  assert.equal(supplierMasked[0].tax_code_id, null);
  assert.deepEqual(supplierMasked[0].maskedFields, ['tax_code_id']);
  const systemMasked = await platform.maskSensitiveFields(platform.SYSTEM_USER, 'customers', records);
  assert.equal(systemMasked[0].credit_limit_cents, 500000);
  const unknown = await platform.maskSensitiveFields({ username: 'plain', permissions: [] }, 'items', records);
  assert.deepEqual(unknown, records);
});

test('v0.8.0 approval: parallel AND/OR groups, conditions, delegation and overdue escalation', async () => {
  // Policy validation errors.
  await rejectsWith(platform.createApprovalPolicy({ requestType: 'BAD_MODE', stepNo: 1, requiredRoleCode: 'ADMIN', approvalMode: 'XOR' }), 400, 'INVALID_APPROVAL_MODE');
  await rejectsWith(platform.createApprovalPolicy({ requestType: 'BAD_MODE', stepNo: 1, requiredRoleCode: 'ADMIN', approvalMode: 'AND' }), 400, 'PARALLEL_GROUP_REQUIRED');
  await rejectsWith(platform.createApprovalPolicy({ requestType: 'BAD_MODE', stepNo: 1, requiredRoleCode: 'ADMIN', approvalMode: 'AND', parallelGroup: 0 }), 400, 'INVALID_PARALLEL_GROUP');
  await rejectsWith(platform.createApprovalPolicy({ requestType: 'BAD_MODE', stepNo: 1, requiredRoleCode: 'ADMIN', condition: '[1,2]' }), 400, 'INVALID_APPROVAL_CONDITION');
  await rejectsWith(platform.createApprovalPolicy({ requestType: 'BAD_MODE', stepNo: 1, requiredRoleCode: 'ADMIN', condition: '{bad json' }), 400, 'INVALID_APPROVAL_CONDITION');
  await rejectsWith(platform.createApprovalPolicy({ requestType: 'BAD_MODE', stepNo: 1, requiredRoleCode: 'ADMIN', escalateRoleCode: 'ADMIN' }), 400, 'ESCALATION_HOURS_REQUIRED');
  await rejectsWith(platform.createApprovalPolicy({ requestType: 'BAD_MODE', stepNo: 1, requiredRoleCode: 'ADMIN', escalateAfterHours: -1, escalateRoleCode: 'ADMIN' }), 400, 'INVALID_ESCALATION_HOURS');
  await rejectsWith(platform.createApprovalPolicy({ requestType: 'BAD_MODE', stepNo: 1, requiredRoleCode: 'ADMIN', escalateAfterHours: 4, escalateRoleCode: 'NO_ROLE' }), 400, 'ROLE_NOT_FOUND');

  // Parallel AND group (steps 1+2) followed by a single step 3.
  const andPolicy1 = await platform.createApprovalPolicy({ requestType: 'PARALLEL_AND', stepNo: 1, requiredRoleCode: 'ACCOUNTANT', approvalMode: 'AND', parallelGroup: 1 });
  const andPolicy2 = await platform.createApprovalPolicy({ requestType: 'PARALLEL_AND', stepNo: 2, requiredRoleCode: 'WAREHOUSE', approvalMode: 'AND', parallelGroup: 1 });
  await platform.createApprovalPolicy({ requestType: 'PARALLEL_AND', stepNo: 3, requiredRoleCode: 'ADMIN' });
  assert.equal(andPolicy1.approvalMode, 'AND');
  assert.equal(andPolicy1.parallelGroup, 1);
  assert.equal(andPolicy2.parallelGroup, 1);

  const andRequest = await platform.submitApprovalRequest({ requestType: 'PARALLEL_AND', referenceType: 'TEST', referenceId: 1, title: '会签测试', amountCents: 1000, maker: 'maker_p' });
  assert.equal(andRequest.totalSteps, 3);
  assert.equal(andRequest.currentStep, 1);
  assert.deepEqual(andRequest.steps.map((step) => [step.stepNo, step.requiredRoleCode, step.status, step.approvalMode, step.parallelGroup]), [
    [1, 'ACCOUNTANT', 'PENDING', 'AND', 1],
    [2, 'WAREHOUSE', 'PENDING', 'AND', 1],
    [3, 'ADMIN', 'WAITING', 'SINGLE', null],
  ]);
  const andFirst = await platform.decideApprovalRequest(andRequest.id, { checker: 'accountant_p', decision: 'APPROVE' }, { username: 'accountant_p', roleCode: 'ACCOUNTANT' });
  assert.equal(andFirst.status, 'PENDING');
  assert.equal(andFirst.groupMode, 'AND');
  assert.equal(andFirst.groupPending, true);
  assert.equal(andFirst.checkedStep, 1);
  assert.deepEqual(andFirst.nextRoles, ['WAREHOUSE']);
  await rejectsWith(platform.decideApprovalRequest(andRequest.id, { checker: 'accountant_p2', decision: 'APPROVE' }, { username: 'accountant_p2', roleCode: 'ACCOUNTANT' }), 409, 'APPROVAL_STEP_ALREADY_DECIDED');
  const andSecond = await platform.decideApprovalRequest(andRequest.id, { checker: 'warehouse_p', decision: 'APPROVE' }, { username: 'warehouse_p', roleCode: 'WAREHOUSE' });
  assert.equal(andSecond.status, 'PENDING');
  assert.equal(andSecond.groupPending, false);
  assert.equal(andSecond.nextStep, 3);
  assert.equal(andSecond.nextRole, 'ADMIN');
  const andAfterSecond = await platform.getApprovalRequest(andRequest.id);
  assert.equal(andAfterSecond.currentStep, 3);
  assert.deepEqual(andAfterSecond.steps.map((step) => step.status), ['APPROVED', 'APPROVED', 'PENDING']);
  const andFinal = await platform.decideApprovalRequest(andRequest.id, { checker: 'admin_p', decision: 'APPROVE' }, { username: 'admin_p', roleCode: 'ADMIN' });
  assert.equal(andFinal.status, 'APPROVED');
  assert.equal(andFinal.checkedStep, 3);

  // Parallel OR group (steps 1+2 same group): any single approval passes the group and cancels siblings.
  await platform.createApprovalPolicy({ requestType: 'PARALLEL_OR', stepNo: 1, requiredRoleCode: 'ACCOUNTANT', approvalMode: 'OR', parallelGroup: 1 });
  await platform.createApprovalPolicy({ requestType: 'PARALLEL_OR', stepNo: 2, requiredRoleCode: 'AUDITOR', approvalMode: 'OR', parallelGroup: 1 });
  const orRequest = await platform.submitApprovalRequest({ requestType: 'PARALLEL_OR', referenceType: 'TEST', referenceId: 2, title: '或签测试', amountCents: 1000, maker: 'maker_o' });
  assert.deepEqual(orRequest.steps.map((step) => [step.status, step.approvalMode]), [['PENDING', 'OR'], ['PENDING', 'OR']]);
  const orDecision = await platform.decideApprovalRequest(orRequest.id, { checker: 'auditor_o', decision: 'APPROVE' }, { username: 'auditor_o', roleCode: 'AUDITOR' });
  assert.equal(orDecision.status, 'APPROVED');
  assert.equal(orDecision.groupMode, 'OR');
  assert.equal(orDecision.checkedStep, 2);
  const orAfter = await platform.getApprovalRequest(orRequest.id);
  assert.deepEqual(orAfter.steps.map((step) => step.status).sort(), ['APPROVED', 'CANCELLED']);
  assert.equal(orAfter.steps.find((step) => Number(step.step_no) === 1).status, 'CANCELLED');

  // Condition branching: policies match only when payload condition evaluates true.
  await platform.createApprovalPolicy({
    requestType: 'COND_TEST', stepNo: 1, requiredRoleCode: 'ACCOUNTANT',
    condition: { any: [{ department: 'IT' }, { amountCents: { gte: 500000 } }] },
  });
  await platform.createApprovalPolicy({ requestType: 'COND_TEST', stepNo: 2, requiredRoleCode: 'AUDITOR', condition: { department: 'IT', amountCents: { gte: 100000 } } });
  const matchedSales = await db.transaction((tx) => platform.findMatchingApprovalPolicies(tx, { requestType: 'COND_TEST', amountCents: 100000, payload: { department: 'SALES' } }));
  assert.equal(matchedSales.length, 0);
  const matchedItHigh = await db.transaction((tx) => platform.findMatchingApprovalPolicies(tx, { requestType: 'COND_TEST', amountCents: 600000, payload: { department: 'IT' } }));
  assert.equal(matchedItHigh.length, 2);
  const matchedHigh = await db.transaction((tx) => platform.findMatchingApprovalPolicies(tx, { requestType: 'COND_TEST', amountCents: 600000, payload: { department: 'SALES' } }));
  assert.equal(matchedHigh.length, 1);
  const condRequest = await platform.submitApprovalRequest({
    requestType: 'COND_TEST', referenceType: 'TEST', referenceId: 3, title: '条件审批', amountCents: 600000, maker: 'maker_c', payload: { department: 'IT' },
  });
  assert.equal(condRequest.totalSteps, 2);
  const condRequestSkipped = await platform.submitApprovalRequest({
    requestType: 'COND_TEST', referenceType: 'TEST', referenceId: 4, title: '条件不命中', amountCents: 100000, maker: 'maker_c', payload: { department: 'SALES' },
  });
  assert.equal(condRequestSkipped.totalSteps, 0);

  // Delegation: an active delegate approves on behalf of the required role and the step records delegated_from.
  const today = utcDate();
  const auditorUser = await platform.createUser({ username: 'auditor_d', roleCode: 'AUDITOR', apiToken: 'auditor-d-token-v080' });
  await platform.createUser({ username: 'accountant_d', roleCode: 'ACCOUNTANT', apiToken: 'accountant-d-token-v080' });
  assert.equal(auditorUser.username, 'auditor_d');
  await rejectsWith(platform.createApprovalDelegation({ delegatorUsername: 'auditor_d', delegateUsername: 'auditor_d', startDate: today, endDate: addDays(today, 2) }), 400, 'DELEGATION_SELF');
  await rejectsWith(platform.createApprovalDelegation({ delegatorUsername: 'auditor_d', delegateUsername: 'accountant_d', startDate: today, endDate: addDays(today, -1) }), 400, 'INVALID_DELEGATION_PERIOD');
  await rejectsWith(platform.createApprovalDelegation({ delegatorUsername: 'auditor_d', delegateUsername: 'accountant_d', startDate: '2026-02-30', endDate: addDays(today, 2) }), 400, 'INVALID_DELEGATION_DATE');
  await rejectsWith(platform.createApprovalDelegation({ delegatorUsername: 'no_such_user', delegateUsername: 'accountant_d', startDate: today, endDate: addDays(today, 2) }), 400, 'DELEGATOR_NOT_FOUND');
  await rejectsWith(platform.createApprovalDelegation({ delegatorUsername: 'auditor_d', delegateUsername: 'no_such_user', startDate: today, endDate: addDays(today, 2) }), 400, 'DELEGATE_NOT_FOUND');
  const delegation = await platform.createApprovalDelegation({ delegatorUsername: 'auditor_d', delegateUsername: 'accountant_d', startDate: addDays(today, -1), endDate: addDays(today, 2) });
  assert.equal(delegation.delegateUsername, 'accountant_d');
  await rejectsWith(platform.createApprovalDelegation({ delegatorUsername: 'auditor_d', delegateUsername: 'admin', startDate: today, endDate: addDays(today, 1) }), 409, 'DELEGATION_OVERLAP');
  const listedDelegations = await platform.listApprovalDelegations({ delegateUsername: 'accountant_d', activeOnly: true });
  assert.equal(listedDelegations.length, 1);
  await platform.createApprovalPolicy({ requestType: 'DELEG_TEST', stepNo: 1, requiredRoleCode: 'AUDITOR', escalateAfterHours: 2, escalateRoleCode: 'ADMIN' });
  const delegateRequest = await platform.submitApprovalRequest({ requestType: 'DELEG_TEST', referenceType: 'TEST', referenceId: 5, title: '委托审批', amountCents: 1000, maker: 'maker_d' });
  const delegateDecision = await platform.decideApprovalRequest(delegateRequest.id, { checker: 'accountant_d', decision: 'APPROVE', note: '代审' }, { username: 'accountant_d', roleCode: 'ACCOUNTANT' });
  assert.equal(delegateDecision.status, 'APPROVED');
  assert.equal(delegateDecision.delegatedFrom, 'auditor_d');
  const delegateStored = await platform.getApprovalRequest(delegateRequest.id);
  assert.equal(delegateStored.steps[0].delegated_from, 'auditor_d');
  await rejectsWith(platform.decideApprovalRequest(delegateRequest.id, { checker: 'accountant_d', decision: 'APPROVE' }, { username: 'accountant_d', roleCode: 'ACCOUNTANT' }), 409, 'APPROVAL_NOT_PENDING');

  // Escalation: overdue PENDING steps move to the escalation role once.
  const escalationRequest = await platform.submitApprovalRequest({ requestType: 'DELEG_TEST', referenceType: 'TEST', referenceId: 6, title: '超时升级', amountCents: 1000, maker: 'maker_e' });
  const storedRequest = (await db.query('SELECT submitted_at FROM approval_requests WHERE id=?', [escalationRequest.id])).rows[0];
  await rejectsWith(platform.escalateOverdueApprovals({ requestId: escalationRequest.id, asOf: 'not-a-date' }), 400, 'INVALID_AS_OF');
  const tooEarly = await platform.escalateOverdueApprovals({ requestId: escalationRequest.id, asOf: addHoursIso(storedRequest.submitted_at, 1) });
  assert.equal(tooEarly.escalatedCount, 0);
  const escalated = await platform.escalateOverdueApprovals({ requestId: escalationRequest.id, asOf: addHoursIso(storedRequest.submitted_at, 3) });
  assert.equal(escalated.checkedRequests, 1);
  assert.equal(escalated.escalatedCount, 1);
  assert.equal(escalated.escalated[0].fromRole, 'AUDITOR');
  assert.equal(escalated.escalated[0].toRole, 'ADMIN');
  const escalatedStep = (await db.query('SELECT required_role_code, escalated_flag FROM approval_steps WHERE request_id=?', [escalationRequest.id])).rows[0];
  assert.equal(escalatedStep.required_role_code, 'ADMIN');
  assert.equal(Number(escalatedStep.escalated_flag), 1);
  const again = await platform.escalateOverdueApprovals({ requestId: escalationRequest.id, asOf: addHoursIso(storedRequest.submitted_at, 5) });
  assert.equal(again.escalatedCount, 0);
  const adminDecision = await platform.decideApprovalRequest(escalationRequest.id, { checker: 'admin_e', decision: 'APPROVE' }, { username: 'admin_e', roleCode: 'ADMIN' });
  assert.equal(adminDecision.status, 'APPROVED');
});

test('v0.8.0 order approval matrix gates purchase receipt and sales delivery', async () => {
  const itemId = await operations.createMaster('items', { code: nextCode('FG-APR8'), name: '审批物料', itemType: 'FINISHED', unit: '件', standardCost: 10 });
  const supplier = await operations.createMaster('suppliers', { code: nextCode('SUP-APR8'), name: '审批供应商', paymentDays: 30 });
  await operations.createMaster('customers', { code: nextCode('CUS-APR8'), name: '审批客户', creditLimit: 0, paymentDays: 30 });

  await platform.createApprovalPolicy({ requestType: 'PURCHASE_ORDER', stepNo: 1, requiredRoleCode: 'ACCOUNTANT', condition: { amountCents: { gte: 100000 } } });
  const largePo = await operations.createPurchaseOrder({ supplierId: supplier, warehouseId: 1, lines: [{ itemId, quantity: 10, unitPrice: 200 }] });
  const storedLarge = (await db.query('SELECT approval_status, order_no FROM purchase_orders WHERE id=?', [largePo])).rows[0];
  assert.equal(storedLarge.approval_status, 'PENDING');
  const poApprovals = await platform.listApprovalRequests({ referenceType: 'PURCHASE_ORDER', referenceId: largePo });
  assert.equal(poApprovals.length, 1);
  await rejectsWith(operations.receivePurchaseOrder(largePo), 409, 'ORDER_APPROVAL_PENDING');
  const poApproved = await platform.decideApprovalRequest(poApprovals[0].id, { checker: 'acct_po', decision: 'APPROVE' }, { username: 'acct_po', roleCode: 'ACCOUNTANT' });
  assert.equal(poApproved.status, 'APPROVED');
  assert.equal((await db.query('SELECT approval_status FROM purchase_orders WHERE id=?', [largePo])).rows[0].approval_status, 'APPROVED');
  const received = await operations.receivePurchaseOrder(largePo);
  assert.equal(received.status, 'COMPLETED');

  const smallPo = await operations.createPurchaseOrder({ supplierId: supplier, warehouseId: 1, lines: [{ itemId, quantity: 1, unitPrice: 100 }] });
  assert.equal((await db.query('SELECT approval_status FROM purchase_orders WHERE id=?', [smallPo])).rows[0].approval_status, 'NONE');
  assert.equal((await platform.listApprovalRequests({ referenceType: 'PURCHASE_ORDER', referenceId: smallPo })).length, 0);

  const rejectedPo = await operations.createPurchaseOrder({ supplierId: supplier, warehouseId: 1, lines: [{ itemId, quantity: 10, unitPrice: 300 }] });
  const rejectedApproval = (await platform.listApprovalRequests({ referenceType: 'PURCHASE_ORDER', referenceId: rejectedPo }))[0];
  const rejectedDecision = await platform.decideApprovalRequest(rejectedApproval.id, { checker: 'acct_po2', decision: 'REJECT', note: '价格过高' }, { username: 'acct_po2', roleCode: 'ACCOUNTANT' });
  assert.equal(rejectedDecision.status, 'REJECTED');
  await rejectsWith(operations.receivePurchaseOrder(rejectedPo), 409, 'ORDER_APPROVAL_REJECTED');

  // Sales order: condition on creditStatus=HOLD triggers approval; blocked delivery until approved.
  const customerId = await operations.createMaster('customers', { code: nextCode('CUS-APR8B'), name: '信用客户', creditLimit: 500, paymentDays: 30 });
  await platform.createApprovalPolicy({ requestType: 'SALES_ORDER', stepNo: 1, requiredRoleCode: 'ACCOUNTANT', condition: { creditStatus: 'HOLD' } });
  const holdOrder = await operations.createSalesOrder({ customerId, warehouseId: 1, lines: [{ itemId, quantity: 5, unitPrice: 200 }] });
  const holdRow = (await db.query('SELECT approval_status, credit_status FROM sales_orders WHERE id=?', [holdOrder])).rows[0];
  assert.equal(holdRow.credit_status, 'HOLD');
  assert.equal(holdRow.approval_status, 'PENDING');
  const soApproval = (await platform.listApprovalRequests({ referenceType: 'SALES_ORDER', referenceId: holdOrder }))[0];
  await rejectsWith(operations.deliverSalesOrder(holdOrder), 409, 'ORDER_APPROVAL_PENDING');
  await platform.decideApprovalRequest(soApproval.id, { checker: 'acct_so', decision: 'APPROVE' }, { username: 'acct_so', roleCode: 'ACCOUNTANT' });
  await rejectsWith(operations.deliverSalesOrder(holdOrder), 409, 'CREDIT_HOLD');
  // Release the credit hold then delivery is allowed.
  await db.query("UPDATE sales_orders SET credit_status='OK' WHERE id=?", [holdOrder]);
  const delivered = await operations.deliverSalesOrder(holdOrder);
  assert.equal(delivered.status, 'COMPLETED');
  const goodCustomer = await operations.createMaster('customers', { code: nextCode('CUS-APR8C'), name: '正常信用客户', creditLimit: 100000, paymentDays: 30 });
  const normalOrder = await operations.createSalesOrder({ customerId: goodCustomer, warehouseId: 1, lines: [{ itemId, quantity: 1, unitPrice: 10 }] });
  assert.equal((await db.query('SELECT credit_status, approval_status FROM sales_orders WHERE id=?', [normalOrder])).rows[0].credit_status, 'OK');
  assert.equal((await platform.listApprovalRequests({ referenceType: 'SALES_ORDER', referenceId: normalOrder })).length, 0);
});
