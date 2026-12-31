import { db, lockClause } from './db.js';
import { fail } from './errors.js';
import { assertIsoDate } from './bounds.js';
import { documentNo, utcDate, utcNow } from './accounting.js';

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
  const users = await db.query(`SELECT u.id, u.username, u.display_name, u.role_code, u.api_token, u.active_flag, u.company_id, u.org_unit_id, u.data_scope, r.permissions_json, r.active_flag AS role_active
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
    companyId: user.company_id ? Number(user.company_id) : null, orgUnitId: user.org_unit_id ? Number(user.org_unit_id) : null, dataScope: user.data_scope ?? 'ALL',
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
  return (await db.query(`SELECT u.id, u.username, u.display_name, u.role_code, u.active_flag, u.company_id, u.org_unit_id, u.data_scope, u.created_at, r.name AS role_name, c.name AS company_name, o.name AS org_unit_name
    FROM app_users u LEFT JOIN roles r ON r.code=u.role_code LEFT JOIN companies c ON c.id=u.company_id LEFT JOIN org_units o ON o.id=u.org_unit_id ORDER BY u.id`)).rows;
}

export async function createUser(input) {
  return db.transaction(async (tx) => {
    const role = await rows(tx, 'SELECT code FROM roles WHERE code=? AND active_flag=1', [input.roleCode]);
    if (!role.length) fail(400, 'ROLE_NOT_FOUND', '角色不存在或已停用');
    const existing = await rows(tx, 'SELECT id FROM app_users WHERE username=?', [input.username]);
    if (existing.length) fail(409, 'USER_EXISTS', `用户名 ${input.username} 已存在`);
    const dataScope = input.dataScope ?? 'ALL';
    if (!['ALL', 'COMPANY', 'ORG'].includes(dataScope)) fail(400, 'INVALID_DATA_SCOPE', '数据范围只能是 ALL、COMPANY 或 ORG');
    if (dataScope === 'COMPANY' && !input.companyId) fail(400, 'COMPANY_REQUIRED', '公司数据范围必须指定所属公司');
    if (input.companyId) {
      const company = await rows(tx, 'SELECT id FROM companies WHERE id=? AND active_flag=1', [input.companyId]);
      if (!company.length) fail(400, 'COMPANY_NOT_FOUND', '公司不存在或已停用');
    }
    if (dataScope === 'ORG') {
      if (!input.orgUnitId) fail(400, 'ORG_UNIT_REQUIRED', '组织数据范围必须指定所属组织单元');
      const orgUnit = await rows(tx, 'SELECT id, company_id FROM org_units WHERE id=? AND active_flag=1', [input.orgUnitId]);
      if (!orgUnit.length) fail(400, 'ORG_UNIT_NOT_FOUND', '组织单元不存在或已停用');
      if (input.companyId && Number(orgUnit[0].company_id) !== Number(input.companyId)) fail(400, 'ORG_COMPANY_MISMATCH', '组织单元不属于指定公司');
    }
    const token = input.apiToken?.trim() || documentNo('TOK');
    const duplicateToken = await rows(tx, 'SELECT id FROM app_users WHERE api_token=?', [token]);
    if (duplicateToken.length) fail(409, 'API_TOKEN_EXISTS', 'API 令牌已被使用');
    const now = utcNow();
    let resolvedCompanyId = input.companyId ?? null;
    if (!resolvedCompanyId && dataScope === 'ORG' && input.orgUnitId) {
      const orgUnit = await rows(tx, 'SELECT company_id FROM org_units WHERE id=?', [input.orgUnitId]);
      resolvedCompanyId = orgUnit[0]?.company_id ?? null;
    }
    const result = await tx.query('INSERT INTO app_users (username, display_name, role_code, api_token, company_id, org_unit_id, data_scope, active_flag, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)',
      [input.username, input.displayName ?? input.username, input.roleCode, token, resolvedCompanyId, input.orgUnitId ?? null, dataScope, now, now]);
    return { id: result.insertId, username: input.username, displayName: input.displayName ?? input.username, roleCode: input.roleCode, companyId: resolvedCompanyId, orgUnitId: input.orgUnitId ?? null, dataScope, apiToken: token };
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

function evaluateCondition(condition, context) {
  if (condition === null || condition === undefined) return true;
  if (typeof condition !== 'object' || Array.isArray(condition)) return true;
  for (const [field, expected] of Object.entries(condition)) {
    if (field === 'all' && Array.isArray(expected)) {
      if (!expected.every((entry) => evaluateCondition(entry, context))) return false;
      continue;
    }
    if (field === 'any' && Array.isArray(expected)) {
      if (!expected.some((entry) => evaluateCondition(entry, context))) return false;
      continue;
    }
    const actual = context[field];
    if (expected === null) {
      if (actual !== null && actual !== undefined) return false;
      continue;
    }
    if (typeof expected !== 'object' || Array.isArray(expected)) {
      if (typeof expected === 'number' && actual !== null && actual !== undefined && Number.isFinite(Number(actual))) {
        if (Number(actual) !== expected) return false;
      } else if (String(actual ?? '') !== String(expected)) return false;
      continue;
    }
    for (const [operator, value] of Object.entries(expected)) {
      if (operator === 'eq' && String(actual ?? '') !== String(value)) return false;
      else if (operator === 'ne' && String(actual ?? '') === String(value)) return false;
      else if (operator === 'gt' && !(Number(actual) > Number(value))) return false;
      else if (operator === 'gte' && !(Number(actual) >= Number(value))) return false;
      else if (operator === 'lt' && !(Number(actual) < Number(value))) return false;
      else if (operator === 'lte' && !(Number(actual) <= Number(value))) return false;
      else if (operator === 'in' && (!Array.isArray(value) || !value.map((item) => String(item)).includes(String(actual ?? '')))) return false;
      else if (operator === 'contains' && !String(actual ?? '').includes(String(value))) return false;
      else if (!['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'contains'].includes(operator)) return false;
    }
  }
  return true;
}

function parsePolicyCondition(policy) {
  if (!policy?.condition_json) return null;
  try { return JSON.parse(policy.condition_json); } catch { return null; }
}

/**
 * Policies whose amount band matches and whose optional condition_json evaluates truthy against the
 * request context (requestType, amountCents plus payload fields). Used by createApprovalInTx and by
 * order creation to decide whether an order needs approval before a request row is even created.
 */
export async function findMatchingApprovalPolicies(tx, { requestType, amountCents = 0, payload = null }) {
  const policies = await rows(tx, `SELECT * FROM approval_policies WHERE request_type=? AND active_flag=1
    AND min_amount_cents<=? AND (max_amount_cents IS NULL OR max_amount_cents>=?) ORDER BY step_no, id`, [requestType, amountCents, amountCents]);
  const context = { requestType, amountCents, ...(payload && typeof payload === 'object' ? payload : {}) };
  return policies.filter((policy) => evaluateCondition(parsePolicyCondition(policy), context));
}

function approvalGroupKey(step) {
  return step.parallel_group !== null && step.parallel_group !== undefined ? `G${step.parallel_group}` : `S${step.step_no}`;
}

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
  // Multi-level approval matrix: policies whose amount band and optional condition match create approval steps.
  // Steps sharing a parallel_group are concurrent; within the group approval_mode decides AND (会签: all must
  // approve) vs OR (或签: any one approval passes the group). Without a parallel_group each policy is its own step.
  const policies = await findMatchingApprovalPolicies(tx, { requestType: input.requestType, amountCents, payload: input.payload ?? null });
  const steps = [];
  const groups = new Map();
  for (const policy of policies) {
    const groupKey = policy.parallel_group !== null && policy.parallel_group !== undefined ? `G${policy.parallel_group}` : `S${policy.step_no}`;
    const list = groups.get(groupKey) ?? [];
    list.push(policy);
    groups.set(groupKey, list);
  }
  const orderedGroups = [...groups.values()].sort((left, right) => Number(left[0].step_no) - Number(right[0].step_no));
  for (const [groupIndex, group] of orderedGroups.entries()) {
    for (const policy of group) {
      const mode = String(policy.approval_mode ?? 'SINGLE').toUpperCase();
      const stepStatus = groupIndex === 0 ? 'PENDING' : 'WAITING';
      const parallelGroup = policy.parallel_group ?? null;
      await tx.query('INSERT INTO approval_steps (request_id, step_no, required_role_code, parallel_group, approval_mode, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [result.insertId, policy.step_no, policy.required_role_code, parallelGroup, mode, stepStatus, now]);
      steps.push({ stepNo: Number(policy.step_no), requiredRoleCode: policy.required_role_code, status: stepStatus, parallelGroup: parallelGroup === null ? null : Number(parallelGroup), approvalMode: mode });
    }
  }
  const firstStepNo = steps.length ? Number(orderedGroups[0][0].step_no) : 0;
  if (steps.length) {
    await tx.query('UPDATE approval_requests SET current_step=?, total_steps=? WHERE id=?', [firstStepNo, steps.length, result.insertId]);
  }
  return {
    id: result.insertId, requestType: input.requestType, referenceType: input.referenceType, referenceId: Number(input.referenceId), title: input.title,
    status: 'PENDING', maker, amountCents, totalSteps: steps.length, currentStep: firstStepNo, steps,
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
      const allSteps = await rows(tx, `SELECT * FROM approval_steps WHERE request_id=? ORDER BY step_no, id${lockClause()}`, [id]);
      const anchor = allSteps.find((step) => Number(step.step_no) === Number(request.current_step))
        ?? allSteps.find((step) => step.status === 'PENDING');
      if (!anchor) fail(409, 'APPROVAL_STEP_NOT_FOUND', '当前审批步骤不存在或已完成');
      const currentKey = approvalGroupKey(anchor);
      const group = allSteps.filter((step) => approvalGroupKey(step) === currentKey);
      const groupMode = group.some((step) => String(step.approval_mode ?? '').toUpperCase() === 'OR') ? 'OR'
        : group.length > 1 ? 'AND' : 'SINGLE';
      const requiredRoles = [...new Set(group.map((step) => step.required_role_code))];
      const actorUsername = actor?.username ?? checker;
      let delegatedFrom = null;
      let eligibleRoles = null;
      if (actor && !actor.system && actor.roleCode !== 'ADMIN') {
        eligibleRoles = [actor.roleCode];
        if (!requiredRoles.includes(actor.roleCode)) {
          // Delegation of authority: an active approval_delegations row lets the delegate approve on behalf of
          // a delegator whose role is required by this step; the step records delegated_from for the audit trail.
          const checkDate = utcDate();
          const delegations = await rows(tx, `SELECT d.*, u.role_code AS delegator_role FROM approval_delegations d
            JOIN app_users u ON u.username=d.delegator_username
            WHERE d.delegate_username=? AND d.active_flag=1 AND d.start_date<=? AND d.end_date>=? ORDER BY d.id DESC`, [actorUsername, checkDate, checkDate]);
          const matched = delegations.find((delegation) => requiredRoles.includes(delegation.delegator_role));
          if (!matched) fail(403, 'APPROVAL_ROLE_MISMATCH', `当前步骤需要角色 ${requiredRoles.join('/')}，当前用户角色为 ${actor.roleCode ?? '未知'}`);
          delegatedFrom = matched.delegator_username;
          eligibleRoles = [matched.delegator_role];
        }
      }
      const target = group.find((step) => step.status === 'PENDING' && (eligibleRoles === null || eligibleRoles.includes(step.required_role_code)));
      if (!target) fail(409, 'APPROVAL_STEP_ALREADY_DECIDED', '当前步骤已审批，不能重复审批');
      await tx.query('UPDATE approval_steps SET status=?, approver=?, note=?, delegated_from=?, decided_at=? WHERE id=?',
        [decision, checker, input.note ?? null, delegatedFrom, now, target.id]);
      if (decision === 'REJECTED') {
        await tx.query("UPDATE approval_steps SET status='CANCELLED' WHERE request_id=? AND status IN ('PENDING','WAITING')", [id]);
      } else {
        const refreshed = await rows(tx, 'SELECT * FROM approval_steps WHERE request_id=? ORDER BY step_no, id', [id]);
        const groupNow = refreshed.filter((step) => approvalGroupKey(step) === currentKey);
        const groupApproved = groupMode === 'OR' ? groupNow.some((step) => step.status === 'APPROVED') : groupNow.every((step) => step.status === 'APPROVED');
        if (groupApproved) {
          if (groupMode === 'OR') {
            await tx.query("UPDATE approval_steps SET status='CANCELLED' WHERE request_id=? AND status='PENDING' AND step_no IN (" + group.map(() => '?').join(',') + ')', [id, ...group.map((step) => step.step_no)]);
          }
          const nextAnchor = refreshed.filter((step) => approvalGroupKey(step) !== currentKey && step.status === 'WAITING').sort((left, right) => Number(left.step_no) - Number(right.step_no))[0];
          if (nextAnchor) {
            const nextKey = approvalGroupKey(nextAnchor);
            const nextGroup = refreshed.filter((step) => approvalGroupKey(step) === nextKey);
            for (const step of nextGroup) await tx.query("UPDATE approval_steps SET status='PENDING' WHERE id=? AND status='WAITING'", [step.id]);
            await tx.query('UPDATE approval_requests SET current_step=?, updated_at=? WHERE id=?', [nextAnchor.step_no, now, id]);
            return {
              id: Number(request.id), requestType: request.request_type, referenceType: request.reference_type, referenceId: Number(request.reference_id),
              status: 'PENDING', maker: request.maker, checker, decisionNote: input.note ?? null, totalSteps,
              checkedStep: Number(target.step_no), stepStatus: 'APPROVED', delegatedFrom,
              nextStep: Number(nextAnchor.step_no), nextRole: nextAnchor.required_role_code, nextRoles: nextGroup.map((step) => step.required_role_code),
              groupMode, groupPending: false,
            };
          }
        } else {
          const pendingRoles = groupNow.filter((step) => step.status === 'PENDING').map((step) => step.required_role_code);
          await tx.query('UPDATE approval_requests SET updated_at=? WHERE id=?', [now, id]);
          return {
            id: Number(request.id), requestType: request.request_type, referenceType: request.reference_type, referenceId: Number(request.reference_id),
            status: 'PENDING', maker: request.maker, checker, decisionNote: input.note ?? null, totalSteps,
            checkedStep: Number(target.step_no), stepStatus: 'APPROVED', delegatedFrom,
            nextStep: Number(target.step_no), nextRole: pendingRoles[0] ?? null, nextRoles: pendingRoles,
            groupMode, groupPending: true,
          };
        }
      }
      stepResult = { checkedStep: Number(target.step_no), stepStatus: decision, delegatedFrom, groupMode };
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
    if (request.reference_type === 'PURCHASE_ORDER') {
      await tx.query('UPDATE purchase_orders SET approval_status=?, updated_at=? WHERE id=?', [decision, now, request.reference_id]);
    }
    if (request.reference_type === 'SALES_ORDER') {
      await tx.query('UPDATE sales_orders SET approval_status=?, updated_at=? WHERE id=?', [decision, now, request.reference_id]);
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
    const approvalMode = String(input.approvalMode ?? 'SINGLE').toUpperCase();
    if (!['SINGLE', 'AND', 'OR'].includes(approvalMode)) fail(400, 'INVALID_APPROVAL_MODE', '审批模式只能是 SINGLE、AND 或 OR');
    let parallelGroup = input.parallelGroup === undefined || input.parallelGroup === null ? null : Math.round(Number(input.parallelGroup));
    if (parallelGroup !== null && !(parallelGroup >= 1)) fail(400, 'INVALID_PARALLEL_GROUP', '并行审批组必须大于零');
    if (approvalMode !== 'SINGLE' && parallelGroup === null) fail(400, 'PARALLEL_GROUP_REQUIRED', '会签或或签必须指定并行审批组');
    let conditionJson = null;
    const rawCondition = input.condition ?? input.conditionJson ?? null;
    if (rawCondition !== null && rawCondition !== undefined) {
      let parsed = rawCondition;
      if (typeof rawCondition === 'string') {
        try { parsed = JSON.parse(rawCondition); } catch { fail(400, 'INVALID_APPROVAL_CONDITION', '审批条件必须是合法的 JSON 对象'); }
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) fail(400, 'INVALID_APPROVAL_CONDITION', '审批条件必须是 JSON 对象');
      conditionJson = JSON.stringify(parsed);
    }
    const escalateAfterHours = input.escalateAfterHours === undefined || input.escalateAfterHours === null ? null : Math.round(Number(input.escalateAfterHours));
    if (escalateAfterHours !== null && !(escalateAfterHours >= 0)) fail(400, 'INVALID_ESCALATION_HOURS', '升级时限必须大于等于零');
    let escalateRoleCode = input.escalateRoleCode ? String(input.escalateRoleCode).trim() : null;
    if (escalateRoleCode) {
      const escalateRole = await rows(tx, 'SELECT code FROM roles WHERE code=? AND active_flag=1', [escalateRoleCode]);
      if (!escalateRole.length) fail(400, 'ROLE_NOT_FOUND', '升级角色不存在或已停用');
    }
    if (escalateRoleCode && escalateAfterHours === null) fail(400, 'ESCALATION_HOURS_REQUIRED', '指定升级角色时必须填写升级时限（小时）');
    const existing = await rows(tx, 'SELECT id FROM approval_policies WHERE request_type=? AND step_no=?', [requestType, stepNo]);
    if (existing.length) fail(409, 'APPROVAL_POLICY_EXISTS', '该审批类型与步骤的审批策略已存在');
    const now = utcNow();
    const result = await tx.query(
      'INSERT INTO approval_policies (request_type, min_amount_cents, max_amount_cents, step_no, required_role_code, approval_mode, parallel_group, condition_json, escalate_after_hours, escalate_role_code, active_flag, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)',
      [requestType, minAmountCents, maxAmountCents, stepNo, input.requiredRoleCode, approvalMode, parallelGroup, conditionJson, escalateAfterHours, escalateRoleCode, now, now],
    );
    return {
      id: Number(result.insertId), requestType, minAmountCents, maxAmountCents, stepNo, requiredRoleCode: input.requiredRoleCode,
      approvalMode, parallelGroup, condition: conditionJson ? JSON.parse(conditionJson) : null, escalateAfterHours, escalateRoleCode,
    };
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

// ---- Delegation, escalation and field-level access control -----------------------------------------------------

export async function createApprovalDelegation(input) {
  return db.transaction(async (tx) => {
    assertIsoDate(input.startDate, 'INVALID_DELEGATION_DATE', '委托开始日期');
    assertIsoDate(input.endDate, 'INVALID_DELEGATION_DATE', '委托结束日期');
    if (String(input.endDate) < String(input.startDate)) fail(400, 'INVALID_DELEGATION_PERIOD', '委托结束日期不能早于开始日期');
    if (String(input.delegatorUsername).trim() === String(input.delegateUsername).trim()) fail(400, 'DELEGATION_SELF', '不能将审批权限委托给自己');
    const users = await rows(tx, 'SELECT username, active_flag FROM app_users WHERE username IN (?, ?)', [input.delegatorUsername, input.delegateUsername]);
    if (!users.some((user) => user.username === input.delegatorUsername && Number(user.active_flag) === 1)) fail(400, 'DELEGATOR_NOT_FOUND', '委托人不存在或已停用');
    if (!users.some((user) => user.username === input.delegateUsername && Number(user.active_flag) === 1)) fail(400, 'DELEGATE_NOT_FOUND', '被委托人不存在或已停用');
    const overlap = await rows(tx, `SELECT id FROM approval_delegations WHERE delegator_username=? AND active_flag=1
      AND NOT (end_date<? OR start_date>?)${lockClause()}`, [input.delegatorUsername, input.endDate, input.startDate]);
    if (overlap.length) fail(409, 'DELEGATION_OVERLAP', '该委托人在所选期间已存在有效委托');
    const now = utcNow();
    const result = await tx.query('INSERT INTO approval_delegations (delegator_username, delegate_username, start_date, end_date, active_flag, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
      [input.delegatorUsername, input.delegateUsername, input.startDate, input.endDate, now, now]);
    return { id: Number(result.insertId), delegatorUsername: input.delegatorUsername, delegateUsername: input.delegateUsername, startDate: input.startDate, endDate: input.endDate, activeFlag: 1 };
  });
}

export async function listApprovalDelegations({ delegateUsername, delegatorUsername, activeOnly = false } = {}) {
  const conditions = [];
  const parameters = [];
  if (delegateUsername) { conditions.push('delegate_username=?'); parameters.push(delegateUsername); }
  if (delegatorUsername) { conditions.push('delegator_username=?'); parameters.push(delegatorUsername); }
  if (activeOnly) { conditions.push('active_flag=1'); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return (await db.query(`SELECT * FROM approval_delegations ${where} ORDER BY id DESC LIMIT 300`, parameters)).rows;
}

/**
 * Escalate overdue pending approval steps to the configured escalation role. Intended to be called by an
 * operator or scheduler; the request can also pass an explicit asOf timestamp for deterministic testing.
 */
export async function escalateOverdueApprovals(input = {}) {
  return db.transaction(async (tx) => {
    const now = utcNow();
    const asOfMs = input.asOf ? new Date(String(input.asOf).replace(' ', 'T')).getTime() : new Date(`${now.replace(' ', 'T')}Z`).getTime();
    if (!Number.isFinite(asOfMs)) fail(400, 'INVALID_AS_OF', '升级基准时间无效');
    const requests = await rows(tx, input.requestId
      ? `SELECT * FROM approval_requests WHERE status='PENDING' AND id=?${lockClause()}`
      : `SELECT * FROM approval_requests WHERE status='PENDING'${lockClause()}`, input.requestId ? [Number(input.requestId)] : []);
    const escalated = [];
    for (const request of requests) {
      const steps = await rows(tx, "SELECT * FROM approval_steps WHERE request_id=? AND status='PENDING' ORDER BY step_no, id", [request.id]);
      for (const step of steps) {
        if (Number(step.escalated_flag) === 1) continue;
        const policies = await rows(tx, `SELECT * FROM approval_policies WHERE request_type=? AND step_no=? AND required_role_code=? AND active_flag=1
          AND escalate_after_hours IS NOT NULL AND escalate_after_hours>0 AND escalate_role_code IS NOT NULL ORDER BY id DESC LIMIT 1`,
        [request.request_type, step.step_no, step.required_role_code]);
        const policy = policies[0];
        if (!policy) continue;
        const submittedMs = new Date(String(request.submitted_at ?? request.created_at).replace(' ', 'T') + 'Z').getTime();
        if (!Number.isFinite(submittedMs)) continue;
        if (asOfMs - submittedMs < Number(policy.escalate_after_hours) * 3600 * 1000) continue;
        await tx.query('UPDATE approval_steps SET required_role_code=?, escalated_flag=1 WHERE id=?', [policy.escalate_role_code, step.id]);
        await tx.query('UPDATE approval_requests SET updated_at=? WHERE id=?', [now, request.id]);
        escalated.push({ requestId: Number(request.id), stepId: Number(step.id), stepNo: Number(step.step_no), fromRole: step.required_role_code, toRole: policy.escalate_role_code });
      }
    }
    return { checkedRequests: requests.length, escalatedCount: escalated.length, escalated };
  });
}

// Field-level permissions: sensitive fields are masked unless the caller holds the matching field:<entity>.<field>
// permission (or a wildcard such as field:* / *). System users and admin tokens bypass masking.
const FIELD_PERMISSIONS = {
  customers: { credit_limit_cents: 'field:customers.creditLimit' },
  suppliers: { tax_code_id: 'field:suppliers.taxCode' },
};

export function maskSensitiveFields(user, entity, records) {
  const rules = FIELD_PERMISSIONS[entity];
  if (!rules || !Array.isArray(records)) return records;
  return records.map((record) => {
    const copy = { ...record };
    const masked = [];
    for (const [field, permission] of Object.entries(rules)) {
      if (field in copy && copy[field] !== null && copy[field] !== undefined
        && !(user?.system || hasPermission(user?.permissions ?? [], permission) || hasPermission(user?.permissions ?? [], 'field:*'))) {
        copy[field] = null;
        masked.push(field);
      }
    }
    if (masked.length) copy.maskedFields = masked;
    return copy;
  });
}

/**
 * Resolve effective company scope for the caller. Company-scoped users are pinned to their own company and
 * receive 403 DATA_SCOPE_VIOLATION when explicitly requesting another company's data. Org-scoped users are
 * additionally limited to their org unit (exposed via orgUnitId for consumers that support org filtering).
 */
export function resolveDataScope(user, requestedCompanyId = null) {
  const requested = requestedCompanyId ? Number(requestedCompanyId) : null;
  if (!user || user.system || !user.dataScope || user.dataScope === 'ALL') {
    return { companyId: requested, orgUnitId: null, scope: 'ALL' };
  }
  if (user.dataScope === 'COMPANY' || user.dataScope === 'ORG') {
    const companyId = user.companyId ? Number(user.companyId) : null;
    if (requested && companyId && requested !== companyId) fail(403, 'DATA_SCOPE_VIOLATION', '无权访问其他公司的数据');
    return { companyId: companyId ?? requested, orgUnitId: user.dataScope === 'ORG' && user.orgUnitId ? Number(user.orgUnitId) : null, scope: user.dataScope };
  }
  return { companyId: requested, orgUnitId: null, scope: user.dataScope };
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
    // Every company gets its own primary ledger so company-routed vouchers land in that company's books.
    const ledger = await tx.query('INSERT INTO ledgers (code, name, company_id, currency_code, ledger_type, active_flag, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
      [`${input.code}-PRI`, `${input.name} 主账簿`, result.insertId, currencyCode, 'PRIMARY', now, now]);
    return { id: result.insertId, code: input.code, name: input.name, baseCurrencyCode: currencyCode, ledgerId: ledger.insertId };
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
