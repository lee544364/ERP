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
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-v081-platform-'));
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

let sequence = 0;
const nextCode = (prefix) => `${prefix}-${++sequence}`;

test('v0.8.1 platform: configurable field permission policies mask reads and block unauthorized writes', async () => {
  const seededCustomers = await platform.listFieldPermissionPolicies({ entityType: 'customers' });
  assert.ok(seededCustomers.some((policy) => policy.fieldName === 'credit_limit_cents' && policy.inputField === 'creditLimit'));
  assert.ok(seededCustomers.some((policy) => policy.fieldName === 'discount_percent'));
  const seededSuppliers = await platform.listFieldPermissionPolicies({ entityType: 'suppliers' });
  assert.ok(seededSuppliers.some((policy) => policy.fieldName === 'tax_code_id'));
  assert.ok(seededSuppliers.some((policy) => policy.fieldName === 'payment_days'));

  // Create + upsert policy (custom entity to prove full-entity coverage).
  await rejectsWith(platform.createFieldPermissionPolicy({ entityType: '', fieldName: 'cost' }), 400, 'INVALID_FIELD_POLICY');
  await rejectsWith(platform.createFieldPermissionPolicy({ entityType: 'items', fieldName: '' }), 400, 'INVALID_FIELD_POLICY');
  const created = await platform.createFieldPermissionPolicy({
    entityType: 'items', fieldName: 'standard_cost_cents', inputField: 'standardCost',
    readPermission: 'field:items.cost', writePermission: 'field:items.cost',
  });
  assert.equal(created.updated, false);
  assert.equal(created.entityType, 'items');
  const updated = await platform.createFieldPermissionPolicy({
    entityType: 'items', fieldName: 'standard_cost_cents', inputField: 'standardCost',
    readPermission: 'field:items.cost', writePermission: 'field:items.cost',
  });
  assert.equal(updated.updated, true);
  assert.equal(updated.id, created.id);

  // Read masking: users without the read permission see null + maskedFields; granted users see the raw value.
  const rows = [{ id: 1, code: 'I1', standard_cost_cents: 1200, name: '物料一' }];
  const masked = await platform.maskSensitiveFields({ username: 'plain', permissions: ['inventory:read'] }, 'items', rows);
  assert.equal(masked[0].standard_cost_cents, null);
  assert.deepEqual(masked[0].maskedFields, ['standard_cost_cents']);
  assert.equal(masked[0].name, '物料一');
  const granted = await platform.maskSensitiveFields({ username: 'cost', permissions: ['field:items.cost'] }, 'items', rows);
  assert.equal(granted[0].standard_cost_cents, 1200);
  assert.equal(granted[0].maskedFields, undefined);
  const wildcard = await platform.maskSensitiveFields({ username: 'wild', permissions: ['field:*'] }, 'items', rows);
  assert.equal(wildcard[0].standard_cost_cents, 1200);

  // Write restriction: governed input field with a non-empty value requires write_permission.
  await rejectsWith(platform.assertFieldWritePermissions({ username: 'plain', permissions: ['inventory:write'] }, 'items', { standardCost: 99 }), 403, 'FIELD_PERMISSION_DENIED');
  await rejectsWith(platform.assertFieldWritePermissions({ username: 'plain', permissions: ['inventory:write'] }, 'customers', { creditLimit: 5000 }), 403, 'FIELD_PERMISSION_DENIED');
  await platform.assertFieldWritePermissions({ username: 'cost', permissions: ['field:items.cost'] }, 'items', { standardCost: 99 });
  await platform.assertFieldWritePermissions({ username: 'wild', permissions: ['field:*'] }, 'customers', { creditLimit: 5000 });
  await platform.assertFieldWritePermissions({ username: 'plain', permissions: [] }, 'items', { standardCost: null, name: '只写名称' });
  await platform.assertFieldWritePermissions(platform.SYSTEM_USER, 'suppliers', { paymentDays: 60 });
  // Non-policy entities and unrelated fields are unaffected.
  await platform.assertFieldWritePermissions({ username: 'plain', permissions: [] }, 'warehouses', { code: 'W1', name: '仓库' });

  // Deactivating the policy lifts masking and write checks.
  const disabled = await platform.createFieldPermissionPolicy({
    entityType: 'items', fieldName: 'standard_cost_cents', inputField: 'standardCost',
    readPermission: 'field:items.cost', writePermission: 'field:items.cost', activeFlag: false,
  });
  assert.equal(disabled.activeFlag, 0);
  const unmasked = await platform.maskSensitiveFields({ username: 'plain', permissions: [] }, 'items', rows);
  assert.equal(unmasked[0].standard_cost_cents, 1200);
  await platform.assertFieldWritePermissions({ username: 'plain', permissions: [] }, 'items', { standardCost: 99 });
});

test('v0.8.1 platform: ORG order filtering scope, org hierarchy rollup and approval formula conditions', async () => {
  const company = await platform.createCompany({ code: nextCode('C81P'), name: '组织汇总公司' });
  const otherCompany = await platform.createCompany({ code: nextCode('C81Q'), name: '外部公司' });
  const parentOrg = await platform.createOrgUnit({ companyId: company.id, code: nextCode('ORG-P'), name: '制造总部' });
  const childOrg = await platform.createOrgUnit({ companyId: company.id, code: nextCode('ORG-C'), name: '装配车间', parentId: parentOrg.id });
  const siblingOrg = await platform.createOrgUnit({ companyId: company.id, code: nextCode('ORG-S'), name: '包装车间', parentId: parentOrg.id });
  const foreignOrg = await platform.createOrgUnit({ companyId: otherCompany.id, code: nextCode('ORG-F'), name: '外部组织' });

  const itemId = await operations.createMaster('items', { code: nextCode('RM-ORG'), name: '组织物料', itemType: 'RAW', unit: '件', standardCost: 10 });
  const parentPo = await operations.createPurchaseOrder({
    supplierId: 1, warehouseId: 1, companyId: company.id, orgUnitId: parentOrg.id,
    lines: [{ itemId, quantity: 5, unitPrice: 10 }],
  });
  const childPo = await operations.createPurchaseOrder({
    supplierId: 1, warehouseId: 1, companyId: company.id, orgUnitId: childOrg.id,
    lines: [{ itemId, quantity: 7, unitPrice: 10 }],
  });
  const foreignPo = await operations.createPurchaseOrder({
    supplierId: 1, warehouseId: 1, companyId: otherCompany.id, orgUnitId: foreignOrg.id,
    lines: [{ itemId, quantity: 3, unitPrice: 10 }],
  });
  const stored = await db.query('SELECT id, org_unit_id FROM purchase_orders WHERE id IN (?, ?, ?) ORDER BY id', [parentPo, childPo, foreignPo]);
  assert.deepEqual(stored.rows.map((row) => Number(row.org_unit_id)), [Number(parentOrg.id), Number(childOrg.id), Number(foreignOrg.id)]);

  // Org hierarchy summary: direct values per unit and roll-up including descendants.
  const summary = await platform.getOrgHierarchySummary({ companyId: company.id });
  assert.equal(summary.orgUnits.length, 3);
  const parentNode = summary.orgUnits.find((node) => node.orgUnitId === Number(parentOrg.id));
  const childNode = summary.orgUnits.find((node) => node.orgUnitId === Number(childOrg.id));
  const siblingNode = summary.orgUnits.find((node) => node.orgUnitId === Number(siblingOrg.id));
  assert.equal(parentNode.direct.purchaseOrderCount, 1);
  assert.equal(parentNode.direct.purchaseAmountCents, 5000);
  assert.equal(childNode.direct.purchaseOrderCount, 1);
  assert.equal(childNode.direct.purchaseAmountCents, 7000);
  assert.equal(siblingNode.direct.purchaseOrderCount, 0);
  assert.equal(parentNode.rollup.purchaseOrderCount, 2, '父组织汇总包含下级组织单据');
  assert.equal(parentNode.rollup.purchaseAmountCents, 12000);
  assert.equal(childNode.rollup.purchaseOrderCount, 1);
  assert.equal(summary.totals.purchaseOrderCount, 2);
  assert.equal(summary.totals.purchaseAmountCents, 12000);
  const foreignSummary = await platform.getOrgHierarchySummary({ companyId: otherCompany.id });
  assert.equal(foreignSummary.totals.purchaseOrderCount, 1);
  assert.equal(foreignSummary.totals.purchaseAmountCents, 3000);

  // ORG-scoped user resolves to own org unit + descendants only.
  const orgUser = await platform.createUser({
    username: 'org_head_v081', displayName: '制造总部长', roleCode: 'PLANNER',
    dataScope: 'ORG', orgUnitId: parentOrg.id, apiToken: 'org-head-v081-token',
  });
  const authenticated = await platform.authenticateToken('org-head-v081-token');
  assert.equal(Number(authenticated.orgUnitId), Number(parentOrg.id));
  const orgScope = await platform.resolveOrgScope(authenticated);
  assert.equal(orgScope.scope, 'ORG');
  assert.deepEqual([...orgScope.orgUnitIds].sort((a, b) => a - b), [Number(parentOrg.id), Number(childOrg.id), Number(siblingOrg.id)].sort((a, b) => a - b));
  assert.ok(!orgScope.orgUnitIds.includes(Number(foreignOrg.id)));
  const childScoped = await platform.resolveOrgScope({ ...authenticated, orgUnitId: childOrg.id });
  assert.deepEqual(childScoped.orgUnitIds, [Number(childOrg.id)]);
  const allScope = await platform.resolveOrgScope(platform.SYSTEM_USER);
  assert.equal(allScope.orgUnitIds, null);
  const companyScope = await platform.resolveOrgScope({ username: 'c', permissions: [], dataScope: 'COMPANY', companyId: company.id });
  assert.equal(companyScope.orgUnitIds, null);
  assert.equal(companyScope.companyId, Number(company.id));

  // Approval formula conditions: reject invalid expressions, evaluate safe expressions without eval.
  await rejectsWith(platform.createApprovalPolicy({
    requestType: 'V081_FORMULA_BAD', stepNo: 1, requiredRoleCode: 'ADMIN',
    condition: { expr: 'amountCents >' },
  }), 400, 'INVALID_APPROVAL_CONDITION');
  await rejectsWith(platform.createApprovalPolicy({
    requestType: 'V081_FORMULA_BAD', stepNo: 1, requiredRoleCode: 'ADMIN',
    condition: { expr: '   ' },
  }), 400, 'INVALID_APPROVAL_CONDITION');
  await rejectsWith(platform.createApprovalPolicy({
    requestType: 'V081_FORMULA_BAD', stepNo: 1, requiredRoleCode: 'ADMIN',
    condition: 'not-json',
  }), 400, 'INVALID_APPROVAL_CONDITION');
  await rejectsWith(platform.createApprovalPolicy({
    requestType: 'V081_FORMULA_BAD', stepNo: 1, requiredRoleCode: 'ADMIN',
    condition: { expr: 'eval("1")' },
  }), 400, 'INVALID_APPROVAL_CONDITION');
  const formulaPolicy = await platform.createApprovalPolicy({
    requestType: 'V081_FORMULA', stepNo: 1, requiredRoleCode: 'ADMIN', minAmountCents: 100000,
    condition: { expr: 'amountCents > 100000 && creditStatus == "HOLD" && (contains(remark, "urgent") || len(region) > 2)' },
  });
  assert.equal(formulaPolicy.condition.expr.includes('creditStatus'), true);
  await platform.createApprovalPolicy({
    requestType: 'V081_FORMULA', stepNo: 2, requiredRoleCode: 'AUDITOR', minAmountCents: 100000,
    condition: { expr: 'in("EAST", "WEST", region) && !(riskLevel >= 3)' },
  });
  const matched = await platform.submitApprovalRequest({
    requestType: 'V081_FORMULA', referenceType: 'FORMULA_TEST', referenceId: 9001, title: '公式审批',
    amountCents: 250000, payload: { creditStatus: 'HOLD', remark: 'urgent delivery', region: 'EAST', riskLevel: 1 },
  }, { username: 'maker_v081' });
  assert.equal(matched.totalSteps, 2);
  assert.equal(matched.steps.length, 2);
  const noMatch = await platform.submitApprovalRequest({
    requestType: 'V081_FORMULA', referenceType: 'FORMULA_TEST', referenceId: 9002, title: '公式不命中',
    amountCents: 250000, payload: { creditStatus: 'OK', remark: 'normal', region: 'EAST', riskLevel: 1 },
  }, { username: 'maker_v081' });
  assert.equal(noMatch.totalSteps, 1, '仅二级区域公式命中');
  assert.equal(noMatch.steps[0].stepNo, 2);
  const lowAmount = await platform.submitApprovalRequest({
    requestType: 'V081_FORMULA', referenceType: 'FORMULA_TEST', referenceId: 9003, title: '金额未达起批',
    amountCents: 50000, payload: { creditStatus: 'HOLD', remark: 'urgent', region: 'EAST', riskLevel: 1 },
  }, { username: 'maker_v081' });
  assert.equal(lowAmount.totalSteps, 0, '金额低于起批阈值的策略不命中');
  const highRisk = await platform.submitApprovalRequest({
    requestType: 'V081_FORMULA', referenceType: 'FORMULA_TEST', referenceId: 9004, title: '高风险仅命中一级',
    amountCents: 250000, payload: { creditStatus: 'HOLD', remark: 'urgent', region: 'EAST', riskLevel: 5 },
  }, { username: 'maker_v081' });
  assert.equal(highRisk.totalSteps, 1, 'riskLevel>=3 不命中二级策略');
});

test('v0.8.1 platform: production order approval writeback guards execution and rejection cancels order', async () => {
  const warehouseId = await operations.createMaster('warehouses', { code: nextCode('W-APR'), name: '审批仓' });
  const rawId = await operations.createMaster('items', { code: nextCode('RM-APR'), name: '审批原料', itemType: 'RAW', unit: '件', standardCost: 20 });
  const finishedId = await operations.createMaster('items', { code: nextCode('FG-APR'), name: '审批成品', itemType: 'FINISHED', unit: '件', standardCost: 100, procurementType: 'MAKE' });
  await operations.createMaster('boms', { code: nextCode('BOM-APR'), outputItemId: finishedId, lines: [{ itemId: rawId, quantityPerUnit: 2 }] });
  await operations.adjustInventory({ itemId: rawId, warehouseId, direction: 'IN', quantity: 100, unitCost: 20, reason: '审批测试领料库存' });
  // Policy matches any production order whose planned material value is positive.
  await platform.createApprovalPolicy({
    requestType: 'PRODUCTION_ORDER', stepNo: 1, requiredRoleCode: 'ADMIN', minAmountCents: 0,
    condition: { expr: 'amountCents > 0 && outputItemId == ' + Number(finishedId) },
  });

  const orderId = await operations.createProductionOrder({ outputItemId: finishedId, warehouseId, quantity: 10 });
  const pendingOrder = (await db.query('SELECT id, status, approval_status FROM production_orders WHERE id=?', [orderId])).rows[0];
  assert.equal(pendingOrder.approval_status, 'PENDING');
  const request = (await db.query("SELECT id, status, maker, total_steps FROM approval_requests WHERE reference_type='PRODUCTION_ORDER' AND reference_id=?", [orderId])).rows[0];
  assert.ok(request);
  assert.equal(Number(request.total_steps), 1);

  await rejectsWith(operations.issueProductionOrder(orderId), 409, 'ORDER_APPROVAL_PENDING');
  await rejectsWith(operations.issueProductionOrder(orderId), 409, 'ORDER_APPROVAL_PENDING');
  const approved = await platform.decideApprovalRequest(Number(request.id), { decision: 'APPROVE', checker: 'admin' }, { username: 'admin', roleCode: 'ADMIN' });
  assert.equal(approved.status, 'APPROVED');
  const afterApprove = (await db.query('SELECT status, approval_status FROM production_orders WHERE id=?', [orderId])).rows[0];
  assert.equal(afterApprove.approval_status, 'APPROVED');
  assert.equal(afterApprove.status, 'OPEN');
  const issued = await operations.issueProductionOrder(orderId);
  assert.ok(issued);

  // Rejection writes approval_status REJECTED, cancels the order and blocks execution with ORDER_APPROVAL_REJECTED.
  const rejectedOrderId = await operations.createProductionOrder({ outputItemId: finishedId, warehouseId, quantity: 5 });
  const rejectedRequest = (await db.query("SELECT id FROM approval_requests WHERE reference_type='PRODUCTION_ORDER' AND reference_id=?", [rejectedOrderId])).rows[0];
  await platform.decideApprovalRequest(Number(rejectedRequest.id), { decision: 'REJECT', checker: 'admin', note: '成本过高' }, { username: 'admin', roleCode: 'ADMIN' });
  const afterReject = (await db.query('SELECT status, approval_status FROM production_orders WHERE id=?', [rejectedOrderId])).rows[0];
  assert.equal(afterReject.approval_status, 'REJECTED');
  assert.equal(afterReject.status, 'CANCELLED');
  await rejectsWith(operations.issueProductionOrder(rejectedOrderId), 409, 'ORDER_APPROVAL_REJECTED');
  await rejectsWith(platform.decideApprovalRequest(Number(rejectedRequest.id), { decision: 'APPROVE', checker: 'admin' }, { username: 'admin', roleCode: 'ADMIN' }), 409, 'APPROVAL_NOT_PENDING');
});

test('v0.8.1 platform: audit hash chain links entries, detects tampering and seals archives', async () => {
  const base = (await db.query('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs')).rows[0];
  const fromId = Number(base.max_id) + 1;
  const entries = [];
  for (let index = 0; index < 3; index += 1) {
    await platform.writeAuditLog({
      actor: 'auditor_v081', actorRole: 'AUDITOR', method: 'POST', path: `/api/test/v081/${index}`,
      action: 'V081_CHAIN_TEST', entityType: 'TEST', entityId: index + 1, statusCode: 200,
      detail: { index, note: `链路测试 ${index}` },
    });
  }
  const logs = (await db.query('SELECT id, prev_hash, entry_hash, detail_json FROM audit_logs WHERE id>=? ORDER BY id', [fromId])).rows;
  assert.equal(logs.length, 3);
  assert.ok(logs.every((log) => log.entry_hash && log.prev_hash));
  assert.equal(logs[1].prev_hash, logs[0].entry_hash, '相邻日志哈希相连');
  assert.equal(logs[2].prev_hash, logs[1].entry_hash);
  const lastId = Number(logs[logs.length - 1].id);

  const verified = await platform.verifyAuditChain({ fromId, toId: lastId });
  assert.equal(verified.valid, true);
  assert.equal(verified.checkedCount, 3);
  assert.equal(verified.brokenAt, null);
  assert.equal(verified.reason, null);

  // Archive seals the range with first/last hashes; re-archiving the same range is rejected.
  await rejectsWith(platform.archiveAuditLogs({ beforeId: 0 }), 400, 'INVALID_ARCHIVE_BOUNDARY');
  const archive = await platform.archiveAuditLogs({ beforeId: lastId + 1, createdBy: 'auditor_v081' });
  assert.equal(archive.entryCount, 3);
  assert.equal(archive.fromId, fromId);
  assert.equal(archive.toId, lastId);
  assert.equal(archive.chainValid, true);
  assert.equal(archive.verifiedCount, 3);
  assert.equal(archive.firstHash, logs[0].prev_hash);
  assert.equal(archive.lastHash, logs[logs.length - 1].entry_hash);
  assert.match(archive.archiveNo, /^AA-/);
  const archives = await platform.listAuditArchives();
  assert.ok(archives.some((entry) => entry.archive_no === archive.archiveNo && Number(entry.entry_count) === 3));
  await rejectsWith(platform.archiveAuditLogs({ beforeId: lastId + 1 }), 409, 'NO_AUDIT_LOGS_TO_ARCHIVE');

  // Tampering with a stored entry is detected as ENTRY_HASH_MISMATCH.
  await db.query('UPDATE audit_logs SET detail_json=? WHERE id=?', [JSON.stringify({ index: 99, note: '被篡改' }), logs[1].id]);
  const tampered = await platform.verifyAuditChain({ fromId, toId: lastId });
  assert.equal(tampered.valid, false);
  assert.equal(tampered.brokenAt, Number(logs[1].id));
  assert.equal(tampered.reason, 'ENTRY_HASH_MISMATCH');
  await db.query('UPDATE audit_logs SET detail_json=? WHERE id=?', [logs[1].detail_json, logs[1].id]);
  const restored = await platform.verifyAuditChain({ fromId, toId: lastId });
  assert.equal(restored.valid, true);

  // Removing a middle entry breaks the prev-hash linkage of its successor (PREV_HASH_MISMATCH).
  await platform.writeAuditLog({
    actor: 'auditor_v081', actorRole: 'AUDITOR', method: 'POST', path: '/api/test/v081/tail',
    action: 'V081_CHAIN_TEST', entityType: 'TEST', entityId: 4, statusCode: 200, detail: { index: 3 },
  });
  const tailLogs = (await db.query('SELECT id, entry_hash FROM audit_logs WHERE id>? ORDER BY id', [lastId])).rows;
  assert.equal(tailLogs.length, 1);
  await db.query('DELETE FROM audit_logs WHERE id=?', [logs[1].id]);
  const broken = await platform.verifyAuditChain({ fromId, toId: Number(tailLogs[0].id) });
  assert.equal(broken.valid, false);
  assert.equal(broken.reason, 'PREV_HASH_MISMATCH');
  assert.equal(broken.brokenAt, Number(logs[2].id));
});
