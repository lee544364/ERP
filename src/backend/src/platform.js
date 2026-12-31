import { db, lockClause } from './db.js';
import { fail } from './errors.js';
import { assertIsoDate } from './bounds.js';
import { documentNo, utcNow } from './accounting.js';

const rows = async (tx, sql, parameters = []) => (await tx.query(sql, parameters)).rows;

export const SYSTEM_USER = Object.freeze({
  id: 0, username: 'system', displayName: '系统默认用户', roleCode: 'ADMIN', permissions: ['*'], system: true, companyId: null, dataScope: 'ALL',
});

export function hasPermission(permissions, required) {
  if (!required) return true;
  const list = Array.isArray(permissions) ? permissions : [];
  if (list.includes('*') || list.includes(required)) return true;
  return list.some((pattern) => {
    if (!pattern.endsWith('*')) return false;
    const prefix = pattern.slice(0, -1);
    return required.startsWith(prefix);
  });
}

export async function authenticateToken(token) {
  if (!token) return null;
  const users = await db.query(`SELECT u.id, u.username, u.display_name, u.role_code, u.api_token, u.active_flag, u.company_id, u.data_scope, r.permissions_json, r.active_flag AS role_active
    FROM app_users u LEFT JOIN roles r ON r.code=u.role_code WHERE u.api_token=?`, [token]);
  if (!users.rows.length) fail(401, 'AUTHENTICATION_FAILED', 'API 令牌无效');
  const user = users.rows[0];
  if (!Number(user.active_flag) || (user.role_active !== null && user.role_active !== undefined && !Number(user.role_active))) {
    fail(401, 'AUTHENTICATION_FAILED', '用户或角色已停用');
  }
  let permissions = [];
  try { permissions = JSON.parse(user.permissions_json ?? '[]'); } catch { permissions = []; }
  return {
    id: Number(user.id), username: user.username, displayName: user.display_name, roleCode: user.role_code,
    permissions: Array.isArray(permissions) ? permissions : [], system: false,
    companyId: user.company_id ? Number(user.company_id) : null, dataScope: user.data_scope ?? 'ALL',
  };
}

// ---- Roles and users (RBAC) ---------------------------------------------------------------------------------

export async function listRoles() {
  const result = await db.query('SELECT * FROM roles ORDER BY code');
  return result.rows.map((role) => {
    let permissions = [];
    try { permissions = JSON.parse(role.permissions_json ?? '[]'); } catch { permissions = []; }
    return { code: role.code, name: role.name, permissions, activeFlag: Number(role.active_flag), permissionText: (permissions ?? []).join(',') };
  });
}

export async function createRole(input) {
  return db.transaction(async (tx) => {
    const existing = await rows(tx, 'SELECT code FROM roles WHERE code=?', [input.code]);
    if (existing.length) fail(409, 'ROLE_EXISTS', `角色 ${input.code} 已存在`);
    const permissions = [...new Set((input.permissions ?? []).map((permission) => String(permission).trim()).filter(Boolean))];
    if (!permissions.length) fail(400, 'ROLE_PERMISSIONS_REQUIRED', '角色至少需要一个权限点');
    const now = utcNow();
    await tx.query('INSERT INTO roles (code, name, permissions_json, active_flag, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)',
      [input.code, input.name, JSON.stringify(permissions), now, now]);
    return { code: input.code, name: input.name, permissions };
  });
}

export async function listUsers() {
  return (await db.query(`SELECT u.id, u.username, u.display_name, u.role_code, u.active_flag, u.company_id, u.data_scope, u.created_at, r.name AS role_name, c.name AS company_name
    FROM app_users u LEFT JOIN roles r ON r.code=u.role_code LEFT JOIN companies c ON c.id=u.company_id ORDER BY u.id`)).rows;
}

export async function createUser(input) {
  return db.transaction(async (tx) => {
    const role = await rows(tx, 'SELECT code FROM roles WHERE code=? AND active_flag=1', [input.roleCode]);
    if (!role.length) fail(400, 'ROLE_NOT_FOUND', '角色不存在或已停用');
    const existing = await rows(tx, 'SELECT id FROM app_users WHERE username=?', [input.username]);
    if (existing.length) fail(409, 'USER_EXISTS', `用户名 ${input.username} 已存在`);
    const dataScope = input.dataScope ?? 'ALL';
    if (!['ALL', 'COMPANY'].includes(dataScope)) fail(400, 'INVALID_DATA_SCOPE', '数据范围只能是 ALL 或 COMPANY');
    if (dataScope === 'COMPANY' && !input.companyId) fail(400, 'COMPANY_REQUIRED', '公司数据范围必须指定所属公司');
    if (input.companyId) {
      const company = await rows(tx, 'SELECT id FROM companies WHERE id=? AND active_flag=1', [input.companyId]);
      if (!company.length) fail(400, 'COMPANY_NOT_FOUND', '公司不存在或已停用');
    }
    const token = input.apiToken?.trim() || documentNo('TOK');
    const duplicateToken = await rows(tx, 'SELECT id FROM app_users WHERE api_token=?', [token]);
    if (duplicateToken.length) fail(409, 'API_TOKEN_EXISTS', 'API 令牌已被使用');
    const now = utcNow();
    const result = await tx.query('INSERT INTO app_users (username, display_name, role_code, api_token, company_id, data_scope, active_flag, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)',
      [input.username, input.displayName ?? input.username, input.roleCode, token, input.companyId ?? null, dataScope, now, now]);
    return { id: result.insertId, username: input.username, displayName: input.displayName ?? input.username, roleCode: input.roleCode, companyId: input.companyId ?? null, dataScope, apiToken: token };
  });
}

export async function deactivateUser(userId) {
  return db.transaction(async (tx) => {
    const users = await rows(tx, `SELECT id, username FROM app_users WHERE id=?${lockClause()}`, [userId]);
    if (!users.length) fail(404, 'USER_NOT_FOUND', '用户不存在');
    if (users[0].username === 'admin') fail(409, 'CANNOT_DEACTIVATE_ADMIN', '不能停用内置管理员用户');
    await tx.query('UPDATE app_users SET active_flag=0, updated_at=? WHERE id=?', [utcNow(), userId]);
    return { id: Number(userId), activeFlag: 0 };
  });
}

// ---- Audit log ----------------------------------------------------------------------------------------------

export async function writeAuditLog(entry) {
  const now = utcNow();
  await db.query(
    `INSERT INTO audit_logs (request_id, actor, actor_role, method, path, action, entity_type, entity_id, status_code, detail_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [entry.requestId ?? null, entry.actor ?? 'anonymous', entry.actorRole ?? null, entry.method, entry.path, entry.action ?? null,
      entry.entityType ?? null, entry.entityId ?? null, entry.statusCode ?? null, entry.detail ? JSON.stringify(entry.detail).slice(0, 4000) : null, now],
  );
}

export async function listAuditLogs({ actor, method, pathPrefix, entityType, limit = 100 } = {}) {
  const conditions = [];
  const parameters = [];
  if (actor) { conditions.push('actor=?'); parameters.push(actor); }
  if (method) { conditions.push('method=?'); parameters.push(method); }
  if (pathPrefix) { conditions.push('path LIKE ?'); parameters.push(`${pathPrefix}%`); }
  if (entityType) { conditions.push('entity_type=?'); parameters.push(entityType); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const bounded = Math.min(500, Math.max(1, Number(limit) || 100));
  return (await db.query(`SELECT * FROM audit_logs ${where} ORDER BY id DESC LIMIT ${Math.trunc(bounded)}`, parameters)).rows;
}

// ---- Generic approval workflow with maker-checker -----------------------------------------------------------

export async function createApprovalInTx(tx, input, actor = null) {
  const maker = input.maker?.trim() || actor?.username || SYSTEM_USER.username;
  const amountCents = Math.round(Number(input.amountCents ?? 0));
  const now = utcNow();
  const result = await tx.query(
    `INSERT INTO approval_requests (request_type, reference_type, reference_id, title, amount_cents, status, maker, payload_json, submitted_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?)`,
    [input.requestType, input.referenceType, input.referenceId, input.title, amountCents, maker,
      input.payload === undefined ? null : JSON.stringify(input.payload), now, now, now],
  );
  // Multi-level approval matrix: policies whose amount band covers this request create ordered approval steps.
  const policies = await rows(tx, `SELECT * FROM approval_policies WHERE request_type=? AND active_flag=1
    AND min_amount_cents<=? AND (max_amount_cents IS NULL OR max_amount_cents>=?) ORDER BY step_no, id`, [input.requestType, amountCents, amountCents]);
  const steps = [];
  for (const [index, policy] of policies.entries()) {
    const stepStatus = index === 0 ? 'PENDING' : 'WAITING';
    await tx.query('INSERT INTO approval_steps (request_id, step_no, required_role_code, status, created_at) VALUES (?, ?, ?, ?, ?)',
      [result.insertId, policy.step_no, policy.required_role_code, stepStatus, now]);
    steps.push({ stepNo: Number(policy.step_no), requiredRoleCode: policy.required_role_code, status: stepStatus });
  }
  if (steps.length) {
    await tx.query('UPDATE approval_requests SET current_step=?, total_steps=? WHERE id=?', [steps[0].stepNo, steps.length, result.insertId]);
  }
  return {
    id: result.insertId, requestType: input.requestType, referenceType: input.referenceType, referenceId: Number(input.referenceId), title: input.title,
    status: 'PENDING', maker, amountCents, totalSteps: steps.length, currentStep: steps.length ? steps[0].stepNo : 0, steps,
  };
}

export async function submitApprovalRequest(input, actor = null) {
  return db.transaction((tx) => createApprovalInTx(tx, input, actor));
}

export async function decideApprovalRequest(id, input, actor = null) {
  return db.transaction(async (tx) => {
    const records = await rows(tx, `SELECT * FROM approval_requests WHERE id=?${lockClause()}`, [id]);
    if (!records.length) fail(404, 'APPROVAL_NOT_FOUND', '审批请求不存在');
    const request = records[0];
    if (request.status !== 'PENDING') fail(409, 'APPROVAL_NOT_PENDING', '审批请求已处理，不能重复审批');
    const checker = input.checker?.trim() || actor?.username || '';
    if (!checker) fail(400, 'CHECKER_REQUIRED', '审批人不能为空');
    if (checker === request.maker) fail(409, 'MAKER_CHECKER_VIOLATION', '制单人与审批人不能为同一人（maker-checker 原则）');
    const decision = input.decision === 'REJECT' ? 'REJECTED' : 'APPROVED';
    const now = utcNow();
    const totalSteps = Number(request.total_steps ?? 0);
    let stepResult = {};
    if (totalSteps > 0) {
      const steps = await rows(tx, `SELECT * FROM approval_steps WHERE request_id=? ORDER BY step_no${lockClause()}`, [id]);
      const currentStep = steps.find((step) => Number(step.step_no) === Number(request.current_step))
        ?? steps.find((step) => step.status === 'PENDING');
      if (!currentStep) fail(409, 'APPROVAL_STEP_NOT_FOUND', '当前审批步骤不存在或已完成');
      if (actor && !actor.system && actor.roleCode !== 'ADMIN' && actor.roleCode !== currentStep.required_role_code) {
        fail(403, 'APPROVAL_ROLE_MISMATCH', `当前步骤需要角色 ${currentStep.required_role_code}，当前用户角色为 ${actor.roleCode ?? '未知'}`);
      }
      await tx.query('UPDATE approval_steps SET status=?, approver=?, note=?, decided_at=? WHERE id=?',
        [decision, checker, input.note ?? null, now, currentStep.id]);
      const remaining = steps.filter((step) => Number(step.step_no) > Number(currentStep.step_no));
      if (decision === 'APPROVED' && remaining.length) {
        const nextStep = remaining[0];
        await tx.query("UPDATE approval_steps SET status='PENDING' WHERE id=?", [nextStep.id]);
        await tx.query('UPDATE approval_requests SET current_step=?, updated_at=? WHERE id=?', [nextStep.step_no, now, id]);
        return {
          id: Number(request.id), requestType: request.request_type, referenceType: request.reference_type, referenceId: Number(request.reference_id),
          status: 'PENDING', maker: request.maker, checker, decisionNote: input.note ?? null, totalSteps,
          checkedStep: Number(currentStep.step_no), stepStatus: 'APPROVED', nextStep: Number(nextStep.step_no), nextRole: nextStep.required_role_code,
        };
      }
      if (decision === 'REJECTED') {
        await tx.query("UPDATE approval_steps SET status='CANCELLED' WHERE request_id=? AND status='WAITING'", [id]);
      }
      stepResult = { checkedStep: Number(currentStep.step_no), stepStatus: decision };
    }
    const updated = await tx.query(
      "UPDATE approval_requests SET status=?, checker=?, decision_note=?, decided_at=?, updated_at=? WHERE id=? AND status='PENDING'",
      [decision, checker, input.note ?? null, now, now, id],
    );
    if (updated.affectedRows !== 1) fail(409, 'APPROVAL_NOT_PENDING', '审批请求状态已变化');
    if (request.reference_type === 'PAYMENT_PROPOSAL') {
      await tx.query('UPDATE payment_proposals SET status=?, approved_by=?, updated_at=? WHERE id=? AND status IN (?,?)',
        [decision === 'APPROVED' ? 'APPROVED' : 'REJECTED', decision === 'APPROVED' ? checker : null, now, request.reference_id, 'DRAFT', 'SUBMITTED']);
    }
    return {
      id: Number(request.id), requestType: request.request_type, referenceType: request.reference_type, referenceId: Number(request.reference_id),
      status: decision, maker: request.maker, checker, decisionNote: input.note ?? null, decidedAt: now, totalSteps, ...stepResult,
    };
  });
}

export async function createApprovalPolicy(input) {
  return db.transaction(async (tx) => {
    const requestType = String(input.requestType).trim().toUpperCase();
    const role = await rows(tx, 'SELECT code FROM roles WHERE code=? AND active_flag=1', [input.requiredRoleCode]);
    if (!role.length) fail(400, 'ROLE_NOT_FOUND', '审批角色不存在或已停用');
    const minAmountCents = Math.round(Number(input.minAmountCents ?? 0));
    if (!(minAmountCents >= 0)) fail(400, 'INVALID_AMOUNT', '起批金额不能为负数');
    const maxAmountCents = input.maxAmountCents === undefined || input.maxAmountCents === null ? null : Math.round(Number(input.maxAmountCents));
    if (maxAmountCents !== null && maxAmountCents < minAmountCents) fail(400, 'INVALID_AMOUNT_RANGE', '上限金额不能小于起批金额');
    const stepNo = Math.round(Number(input.stepNo ?? 1));
    if (!(stepNo >= 1)) fail(400, 'INVALID_STEP_NO', '审批步骤必须大于零');
    const existing = await rows(tx, 'SELECT id FROM approval_policies WHERE request_type=? AND step_no=?', [requestType, stepNo]);
    if (existing.length) fail(409, 'APPROVAL_POLICY_EXISTS', '该审批类型与步骤的审批策略已存在');
    const now = utcNow();
    const result = await tx.query(
      'INSERT INTO approval_policies (request_type, min_amount_cents, max_amount_cents, step_no, required_role_code, active_flag, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
      [requestType, minAmountCents, maxAmountCents, stepNo, input.requiredRoleCode, now, now],
    );
    return { id: Number(result.insertId), requestType, minAmountCents, maxAmountCents, stepNo, requiredRoleCode: input.requiredRoleCode };
  });
}

export async function listApprovalPolicies({ requestType } = {}) {
  const where = requestType ? 'WHERE request_type=?' : '';
  return (await db.query(`SELECT * FROM approval_policies ${where} ORDER BY request_type, step_no`, requestType ? [String(requestType).toUpperCase()] : [])).rows;
}

export async function listApprovalRequests({ status, referenceType, referenceId } = {}) {
  const conditions = [];
  const parameters = [];
  if (status) { conditions.push('status=?'); parameters.push(status); }
  if (referenceType) { conditions.push('reference_type=?'); parameters.push(referenceType); }
  if (referenceId) { conditions.push('reference_id=?'); parameters.push(referenceId); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return (await db.query(`SELECT * FROM approval_requests ${where} ORDER BY id DESC LIMIT 300`, parameters)).rows;
}

export async function getApprovalRequest(id) {
  const records = await rows(db, 'SELECT * FROM approval_requests WHERE id=?', [id]);
  if (!records.length) fail(404, 'APPROVAL_NOT_FOUND', '审批请求不存在');
  const payload = records[0].payload_json ? JSON.parse(records[0].payload_json) : null;
  const steps = await rows(db, 'SELECT * FROM approval_steps WHERE request_id=? ORDER BY step_no', [id]);
  return { ...records[0], payload, steps, currentStep: Number(records[0].current_step ?? 0), totalSteps: Number(records[0].total_steps ?? 0) };
}

// ---- Company / organisation / ledger master data ------------------------------------------------------------

export async function createCompany(input) {
  return db.transaction(async (tx) => {
    const existing = await rows(tx, 'SELECT id FROM companies WHERE code=?', [input.code]);
    if (existing.length) fail(409, 'COMPANY_EXISTS', `公司编码 ${input.code} 已存在`);
    const currencyCode = input.baseCurrencyCode ?? 'CNY';
    const currency = await rows(tx, 'SELECT code FROM currencies WHERE code=? AND active_flag=1', [currencyCode]);
    if (!currency.length) fail(400, 'CURRENCY_NOT_FOUND', '本位币币种不存在或已停用');
    const now = utcNow();
    const result = await tx.query('INSERT INTO companies (code, name, tax_no, base_currency_code, active_flag, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
      [input.code, input.name, input.taxNo ?? null, currencyCode, now, now]);
    return { id: result.insertId, code: input.code, name: input.name, baseCurrencyCode: currencyCode };
  });
}

export async function listCompanies() {
  return (await db.query('SELECT * FROM companies ORDER BY id')).rows;
}

export async function createOrgUnit(input) {
  return db.transaction(async (tx) => {
    const company = await rows(tx, 'SELECT id FROM companies WHERE id=? AND active_flag=1', [input.companyId]);
    if (!company.length) fail(400, 'COMPANY_NOT_FOUND', '公司不存在或已停用');
    const existing = await rows(tx, 'SELECT id FROM org_units WHERE code=?', [input.code]);
    if (existing.length) fail(409, 'ORG_UNIT_EXISTS', `组织编码 ${input.code} 已存在`);
    if (input.parentId) {
      const parent = await rows(tx, 'SELECT id, company_id FROM org_units WHERE id=? AND active_flag=1', [input.parentId]);
      if (!parent.length) fail(400, 'PARENT_ORG_NOT_FOUND', '上级组织不存在或已停用');
      if (Number(parent[0].company_id) !== Number(input.companyId)) fail(400, 'ORG_COMPANY_MISMATCH', '上级组织必须属于同一公司');
      if (Number(input.parentId) === Number(input.id ?? 0)) fail(400, 'ORG_CYCLE', '组织不能将自身设为上级');
    }
    const now = utcNow();
    const result = await tx.query('INSERT INTO org_units (company_id, code, name, parent_id, org_type, active_flag, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
      [input.companyId, input.code, input.name, input.parentId ?? null, input.orgType ?? 'DEPARTMENT', now, now]);
    return { id: result.insertId, companyId: Number(input.companyId), code: input.code, name: input.name, parentId: input.parentId ?? null };
  });
}

export async function listOrgUnits({ companyId } = {}) {
  const where = companyId ? 'WHERE o.company_id=?' : '';
  return (await db.query(`SELECT o.*, p.name AS parent_name, c.name AS company_name FROM org_units o
    LEFT JOIN org_units p ON p.id=o.parent_id JOIN companies c ON c.id=o.company_id ${where} ORDER BY o.company_id, o.id`, companyId ? [companyId] : [])).rows;
}

export async function createLedger(input) {
  return db.transaction(async (tx) => {
    const company = await rows(tx, 'SELECT id FROM companies WHERE id=? AND active_flag=1', [input.companyId]);
    if (!company.length) fail(400, 'COMPANY_NOT_FOUND', '公司不存在或已停用');
    const currency = await rows(tx, 'SELECT code FROM currencies WHERE code=? AND active_flag=1', [input.currencyCode ?? 'CNY']);
    if (!currency.length) fail(400, 'CURRENCY_NOT_FOUND', '账簿币种不存在或已停用');
    const existing = await rows(tx, 'SELECT id FROM ledgers WHERE code=?', [input.code]);
    if (existing.length) fail(409, 'LEDGER_EXISTS', `账簿编码 ${input.code} 已存在`);
    const now = utcNow();
    const result = await tx.query('INSERT INTO ledgers (code, name, company_id, currency_code, ledger_type, active_flag, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
      [input.code, input.name, input.companyId, input.currencyCode ?? 'CNY', input.ledgerType ?? 'SECONDARY', now, now]);
    return { id: result.insertId, code: input.code, name: input.name, companyId: Number(input.companyId), currencyCode: input.currencyCode ?? 'CNY', ledgerType: input.ledgerType ?? 'SECONDARY' };
  });
}

export async function listLedgers() {
  return (await db.query(`SELECT l.*, c.name AS company_name FROM ledgers l JOIN companies c ON c.id=l.company_id ORDER BY l.id`)).rows;
}

// ---- Master data versioning / effective dates ----------------------------------------------------------------

const ENTITY_TABLES = {
  ITEM: 'items', items: 'items', item: 'items',
  CUSTOMER: 'customers', customers: 'customers', customer: 'customers',
  SUPPLIER: 'suppliers', suppliers: 'suppliers', supplier: 'suppliers',
  WAREHOUSE: 'warehouses', warehouses: 'warehouses', warehouse: 'warehouses',
  BOM: 'bills_of_material', boms: 'bills_of_material', bom: 'bills_of_material',
};

function resolveEntityTable(entityType) {
  return ENTITY_TABLES[entityType] ?? ENTITY_TABLES[String(entityType ?? '').toUpperCase()] ?? null;
}

export async function recordMasterVersion(input, actor = null) {
  return db.transaction(async (tx) => {
    const table = resolveEntityTable(input.entityType);
    if (!table) fail(400, 'MASTER_ENTITY_INVALID', '不支持的主数据类型');
    const entityType = String(input.entityType).toUpperCase();
    if (input.validFrom) assertIsoDate(input.validFrom, 'INVALID_VALID_FROM', '生效日期');
    if (input.validTo) assertIsoDate(input.validTo, 'INVALID_VALID_TO', '失效日期');
    if (input.validFrom && input.validTo && input.validTo < input.validFrom) fail(400, 'INVALID_VERSION_PERIOD', '失效日期不能早于生效日期');
    const records = await rows(tx, `SELECT * FROM ${table} WHERE id=?`, [input.entityId]);
    if (!records.length) fail(404, 'MASTER_RECORD_NOT_FOUND', '主数据记录不存在');
    const maxRows = await rows(tx, 'SELECT COALESCE(MAX(version_no),0) AS max_version FROM master_data_versions WHERE entity_type=? AND entity_id=?', [entityType, input.entityId]);
    const versionNo = Number(maxRows[0]?.max_version ?? 0) + 1;
    const now = utcNow();
    const createdBy = input.createdBy ?? actor?.username ?? SYSTEM_USER.username;
    const result = await tx.query(
      'INSERT INTO master_data_versions (entity_type, entity_id, version_no, snapshot_json, valid_from, valid_to, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [entityType, input.entityId, versionNo, JSON.stringify(records[0]), input.validFrom ?? null, input.validTo ?? null, createdBy, now],
    );
    return { id: result.insertId, entityType, entityId: Number(input.entityId), versionNo, validFrom: input.validFrom ?? null, validTo: input.validTo ?? null };
  });
}

export async function listMasterVersions({ entityType, entityId } = {}) {
  const conditions = [];
  const parameters = [];
  if (entityType) { conditions.push('v.entity_type=?'); parameters.push(String(entityType).toUpperCase()); }
  if (entityId) { conditions.push('v.entity_id=?'); parameters.push(entityId); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const versions = (await db.query(`SELECT * FROM master_data_versions v ${where} ORDER BY v.entity_type, v.entity_id, v.version_no DESC LIMIT 300`, parameters)).rows;
  return versions.map((version) => ({ ...version, snapshot: version.snapshot_json ? JSON.parse(version.snapshot_json) : null, snapshot_json: undefined }));
}

export async function resolveMasterVersion({ entityType, entityId, date }) {
  const entity = String(entityType).toUpperCase();
  const checkDate = String(date).slice(0, 10);
  const versions = await rows(db, `SELECT * FROM master_data_versions WHERE entity_type=? AND entity_id=?
    AND (valid_from IS NULL OR valid_from<=?) AND (valid_to IS NULL OR valid_to>=?) ORDER BY version_no DESC LIMIT 1`, [entity, entityId, checkDate, checkDate]);
  if (!versions.length) return null;
  const version = versions[0];
  return { id: Number(version.id), entityType: entity, entityId: Number(entityId), versionNo: Number(version.version_no), validFrom: version.valid_from, validTo: version.valid_to, snapshot: version.snapshot_json ? JSON.parse(version.snapshot_json) : null };
}
