import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

const tokenStorageKey = 'erp_api_token';
const readToken = () => {
  try { return window.localStorage.getItem(tokenStorageKey) ?? ''; } catch { return ''; }
};
const api = async (path, options = {}) => {
  const { token: explicitToken, ...fetchOptions } = options;
  const token = explicitToken ?? readToken();
  const response = await fetch(`/api${path}`, {
    ...fetchOptions,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(fetchOptions.headers ?? {}) },
    body: fetchOptions.body === undefined ? undefined : JSON.stringify(fetchOptions.body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.message ?? '请求失败');
  return result.data;
};

const navGroups = [
  { label: '工作台', items: [['dashboard', '经营总览']] },
  { label: '基础资料', items: [['masters', '主数据']] },
  { label: '采购管理', items: [['procurement', '采购申请'], ['purchase', '采购订单'], ['purchasing', '发票、询报价与合同'], ['ops-returns', '退供应商与采购红冲']] },
  { label: '销售管理', items: [['sales', '销售订单'], ['salesops', '销售履约与回款']] },
  { label: '生产管理', items: [['production', '生产计划与订单'], ['wo-workbench', '工单工作台'], ['wo-ledger', '工单台账'], ['wo-exec', '工单执行'], ['wo-dispatch', '工序派工'], ['wo-quality', '工单质量与处置'], ['wo-close', '工单成本与结案'], ['shopfloor', '生产现场'], ['ops-production', '生产排程与委外'], ['v08-ops', '排程、发运与外协结算'], ['v081-production', '换型与委外计价']] },
  { label: '质量管理', items: [['quality', '来料、完工检验与 CAPA'], ['v081-quality', '供应商质量与索赔']] },
  { label: '仓储管理', items: [['inventory', '库存台账'], ['warehouse', '库位与仓储作业'], ['ops-packing', '包装与发运'], ['v081-warehouse', '装车计划与物流跟踪']] },
  { label: '计划管理', items: [['mrp', '物料需求计划'], ['mrpdeep', '预测、产能与计划策略'], ['ops-sources', '多来源调拨'], ['v08-mrp', '计划模拟与方案对比'], ['v081-mrp', '运输计划与预测分析']] },
  { label: '财务管理', items: [['finance', '总账、成本与月结'], ['vouchers', '会计凭证'], ['financedeep', '资金、税务与固定资产'], ['financeadv', '财务报表与多账簿'], ['v08-finance', '资产估值与税费处理'], ['v081-finance', '外币折算与合并报表']] },
  { label: '平台治理', items: [['platform', '权限、审批与组织'], ['v08-platform', '审批策略与组织范围'], ['v081-platform', '字段权限与审计治理']] },
];
const navItems = navGroups.flatMap((group) => group.items);
const qualityStatusLabels = { RESULTS_PENDING: '待录入结果', UD_PENDING: '待使用决策', ACCEPTED: '已接受', REJECTED: '已拒收', SCRAPPED: '已报废' };
const creditStatusLabels = { OK: '正常', HOLD: '信用冻结', RELEASED: '已放行' };
const approvalStatusLabels = { PENDING: '待审批', APPROVED: '已审批', REJECTED: '已驳回' };
const holdStatusLabels = { FROZEN: '冻结待审批', APPROVED: '已批准过账', REJECTED: '已驳回' };
const ncrStatusLabels = { OPEN: '待遏制', CONTAINED: '已遏制', ROOT_CAUSE_ANALYZED: '已完成根因分析', ACTION_PLANNED: '已制定措施', VERIFIED: '已验证', CLOSED: '已关闭' };
const capaStatusLabels = { OPEN: '待开始', IN_PROGRESS: '进行中', VERIFIED: '已验证', CLOSED: '已关闭' };
const quoteStatusLabels = { SUBMITTED: '已报价', AWARDED: '已中标', REJECTED: '未中标' };
const memoStatusLabels = { OPEN: '未核销', PARTIAL: '部分核销', APPLIED: '已核销' };
const mrpStatusLabels = { PROPOSED: '建议', FIRMED: '已确认', CONVERTED: '已转换', CANCELLED: '已取消', OBSOLETE: '已失效' };
const mrpTypeLabels = { PURCHASE_REQUISITION: '采购申请', PLANNED_ORDER: '计划生产订单', STOCK_TRANSFER: '库存调拨' };
const mrpExceptionLabels = { BOM_MISSING: '缺少 BOM', RELEASE_DATE_BEFORE_HORIZON: '下达日早于计划期', LOT_SPLIT: '批量拆分', BOM_COMPONENT_INACTIVE: '组件已停用', INSIDE_TIME_FENCE: '时界内冻结', CAPACITY_DELAYED: '有限产能顺延' };
const requisitionStatusLabels = { OPEN: '待转单', CONVERTED: '已转采购订单', CANCELLED: '已取消' };
const addDaysText = (days) => { const value = new Date(); value.setDate(value.getDate() + days); return value.toISOString().slice(0, 10); };
const money = (value) => new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', maximumFractionDigits: 2 }).format(Number(value ?? 0));
const quantity = (value) => Number(value ?? 0).toLocaleString('zh-CN', { maximumFractionDigits: 3 });

function App() {
  const [page, setPage] = useState('dashboard');
  const [data, setData] = useState({});
  const [dicts, setDicts] = useState({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [token, setToken] = useState(readToken);
  const [expandedGroups, setExpandedGroups] = useState(() => new Set(['工作台', '基础资料']));

  const refresh = async () => {
    setLoading(true);
    setError('');
    try {
      const results = await Promise.allSettled([
        api('/dashboard'), api('/masters/items'), api('/masters/customers'), api('/masters/suppliers'), api('/masters/warehouses'), api('/masters/boms'),
        api('/orders/purchase'), api('/orders/sales'), api('/orders/production'), api('/inventory'), api('/vouchers'), api('/dictionaries/document_status'), api('/dictionaries/item_type'),
      ]);
      if (results[0].status === 'rejected') throw results[0].reason;
      const value = (index, fallback = []) => results[index].status === 'fulfilled' ? results[index].value : fallback;
      const [dashboard, items, customers, suppliers, warehouses, boms, purchase, sales, production, inventory, vouchers, status, itemTypes] = [
        value(0, {}), value(1), value(2), value(3), value(4), value(5), value(6), value(7), value(8), value(9, {}), value(10), value(11), value(12),
      ];
      setData({ dashboard, items, customers, suppliers, warehouses, boms, purchase, sales, production, inventory, vouchers });
      setDicts({ status: Object.fromEntries(status.map((item) => [item.code, item.name])), itemType: Object.fromEntries(itemTypes.map((item) => [item.code, item.name])) });
    } catch (cause) {
      setError(cause.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { if (token) refresh(); }, [token]);
  const currentLabel = useMemo(() => navItems.find(([key]) => key === page)?.[1] ?? '总览', [page]);
  const currentGroup = useMemo(() => navGroups.find((group) => group.items.some(([key]) => key === page))?.label ?? '工作台', [page]);
  useEffect(() => { setExpandedGroups((previous) => new Set([...previous, currentGroup])); }, [currentGroup]);

  const run = async (action, success) => {
    setError(''); setNotice('');
    try { await action(); setNotice(success); await refresh(); }
    catch (cause) { setError(cause.message); }
  };
  const logout = () => {
    try { window.localStorage.removeItem(tokenStorageKey); } catch { /* ignore storage errors */ }
    setToken(''); setData({}); setDicts({}); setError(''); setNotice('');
  };

  if (!token) return <LoginPage onLogin={(value) => { try { window.localStorage.setItem(tokenStorageKey, value); } catch { /* ignore storage errors */ } setToken(value); }} />;

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark">E</span><span>ERP agent<small>业财一体化工作台</small></span></div>
      <div className="nav-label">业务模块</div>
      <nav>{navGroups.map((group) => <section className="nav-section" key={group.label}>
        <button className="nav-section-head" aria-expanded={expandedGroups.has(group.label)} onClick={() => setExpandedGroups((previous) => {
          const next = new Set(previous);
          if (next.has(group.label)) next.delete(group.label); else next.add(group.label);
          return next;
        })}><span>{group.label}</span><span className="nav-chevron">{expandedGroups.has(group.label) ? '−' : '+'}</span></button>
        {expandedGroups.has(group.label) && <div className="nav-section-items">{group.items.map(([key, label]) => <button key={key} className={`nav-link ${page === key ? 'active' : ''}`} onClick={() => setPage(key)}><span className="nav-dot">{label.slice(0, 1)}</span>{label}</button>)}</div>}
      </section>)}</nav>
      <div className="sidebar-foot"><span className="status-led" />本地演示环境</div>
    </aside>
    <main className="main-area">
      <header className="topbar"><div><span className="eyebrow">ERP AGENT / MVP</span><h1>{currentLabel}</h1></div><div className="top-actions"><span className="period-chip" title="当前登录令牌">已登录 · {token.length > 14 ? `${token.slice(0, 14)}…` : token}</span><span className="period-chip">{data.dashboard?.period?.period_code ?? '期间未开放'} · {dicts.status?.[data.dashboard?.period?.status] ?? ''}</span><button className="icon-button" onClick={refresh} aria-label="刷新">↻</button><button className="button" onClick={logout}>退出登录</button><div className="avatar">财</div></div></header>
      <div className="content">
        {error && <div className="alert error">{error}<button onClick={() => setError('')}>×</button></div>}
        {notice && <div className="alert success">{notice}<button onClick={() => setNotice('')}>×</button></div>}
        {loading && <div className="loading-line" />}
        {page === 'dashboard' && <Dashboard data={data.dashboard} onNavigate={setPage} />}
        {page === 'masters' && <Masters data={data} dicts={dicts} run={run} />}
        {page === 'purchase' && <OrderPage kind="purchase" title="采购订单" data={data} dicts={dicts} run={run} />}
        {page === 'purchasing' && <PurchasingPage run={run} />}
        {page === 'sales' && <OrderPage kind="sales" title="销售订单" data={data} dicts={dicts} run={run} />}
        {page === 'salesops' && <SalesOpsPage run={run} />}
        {page === 'production' && <ProductionPage data={data} dicts={dicts} run={run} />}
        {page === 'quality' && <QualityPage run={run} />}
        {page === 'mrp' && <MrpPage run={run} />}
        {page === 'procurement' && <ProcurementPage run={run} />}
        {page === 'inventory' && <InventoryPage data={data} dicts={dicts} run={run} />}
        {page === 'finance' && <FinancePage data={data} run={run} />}
        {page === 'vouchers' && <VoucherPage data={data} dicts={dicts} />}
        {page === 'warehouse' && <WarehousePage data={data} run={run} />}
        {page === 'shopfloor' && <ShopFloorPage data={data} run={run} />}
        {page === 'mrpdeep' && <MrpDeepPage data={data} run={run} />}
        {page === 'financedeep' && <FinanceDeepPage data={data} run={run} />}
        {page === 'financeadv' && <FinanceAdvancedPage data={data} run={run} />}
        {['ops-production', 'ops-packing', 'ops-sources', 'ops-returns'].includes(page) && <OperationsAdvancedPage key={page} data={data} run={run} singleTab initialTab={{ 'ops-production': 'production', 'ops-packing': 'packing', 'ops-sources': 'sources', 'ops-returns': 'returns' }[page]} />}
        {['v08-finance', 'v08-ops', 'v08-mrp', 'v08-platform'].includes(page) && <Deepening3Page key={page} data={data} dicts={dicts} run={run} singleTab initialTab={{ 'v08-finance': 'finance', 'v08-ops': 'ops', 'v08-mrp': 'mrp', 'v08-platform': 'platform' }[page]} />}
        {['v081-warehouse', 'v081-production', 'v081-finance', 'v081-platform', 'v081-quality', 'v081-mrp'].includes(page) && <Deepening4Page key={page} data={data} dicts={dicts} run={run} singleTab initialTab={{ 'v081-warehouse': 'warehouse', 'v081-production': 'production', 'v081-finance': 'finance', 'v081-platform': 'platform', 'v081-quality': 'quality', 'v081-mrp': 'mrp' }[page]} />}
        {['wo-workbench', 'wo-ledger', 'wo-exec', 'wo-dispatch', 'wo-quality', 'wo-close'].includes(page) && <WorkOrderPage key={page} run={run} initialTab={{ 'wo-workbench': 'workbench', 'wo-ledger': 'ledger', 'wo-exec': 'exec', 'wo-dispatch': 'dispatch', 'wo-quality': 'quality', 'wo-close': 'close' }[page]} />}
        {page === 'platform' && <PlatformPage run={run} />}
      </div>
      <footer className="page-footer">ERP agent · MVP <span>业务执行即刻入账，单据和凭证双向可查</span></footer>
    </main>
  </div>;
}

function Dashboard({ data, onNavigate }) {
  const inventory = data?.inventory ?? {};
  const orders = data?.openOrders ?? {};
  const today = data?.todayVouchers ?? {};
  return <>
    <section className="welcome-card"><div><span className="welcome-kicker">经营概览 · {new Date().toLocaleDateString('zh-CN')}</span><h2>把业务流转和财务记录连在一起</h2><p>从采购收货、生产领料到销售发货，库存与凭证在同一笔操作中更新。</p><button className="button light" onClick={() => onNavigate('purchase')}>开始处理订单 <span>→</span></button></div><div className="welcome-illustration"><div className="orbit orbit-one" /><div className="orbit orbit-two" /><div className="cube">业<br /><b>财</b></div><i className="spark spark-a" /><i className="spark spark-b" /></div></section>
    <div className="section-heading"><div><h3>今日数据</h3><p>按当前演示账簿实时汇总</p></div><span className="live-badge"><i /> 实时同步</span></div>
    <section className="metric-grid">
      <Metric label="库存总价值" value={money(Number(inventory.value_cents ?? 0) / 100)} detail={`${quantity(inventory.quantity)} 件可用库存`} icon="▤" tone="blue" />
      <Metric label="待处理采购" value={orders.purchase_open ?? 0} detail="等待采购收货" icon="⇣" tone="amber" />
      <Metric label="待处理销售" value={orders.sales_open ?? 0} detail="等待出库与开票" icon="⇡" tone="green" />
      <Metric label="今日凭证" value={today.count ?? 0} detail={money(Number(today.amount_cents ?? 0) / 100) + ' 发生额'} icon="▧" tone="violet" />
    </section>
    <div className="dashboard-columns">
      <section className="panel"><div className="panel-head"><div><h3>最近记账</h3><p>业务处理后自动生成的会计凭证</p></div><button className="text-button" onClick={() => onNavigate('vouchers')}>查看全部 →</button></div><VoucherTable rows={data?.recentVouchers ?? []} dicts={{}} compact /></section>
      <section className="panel quick-panel"><div className="panel-head"><div><h3>快速操作</h3><p>常用业务入口</p></div></div><QuickAction title="创建采购订单" desc="下单并跟踪收货" icon="＋" onClick={() => onNavigate('purchase')} /><QuickAction title="登记生产计划" desc="按 BOM 领料与完工" icon="⚙" onClick={() => onNavigate('production')} /><QuickAction title="维护主数据" desc="物料、客商和 BOM" icon="◇" onClick={() => onNavigate('masters')} /></section>
    </div>
  </>;
}

function Metric({ label, value, detail, icon, tone }) { return <div className="metric-card"><div className={`metric-icon ${tone}`}>{icon}</div><span className="metric-label">{label}</span><strong className="metric-value">{value}</strong><span className="metric-detail">{detail}</span></div>; }
function QuickAction({ title, desc, icon, onClick }) { return <button className="quick-action" onClick={onClick}><span className="quick-icon">{icon}</span><span><b>{title}</b><small>{desc}</small></span><span className="quick-arrow">→</span></button>; }

function SectionTitle({ title, description, children }) { return <div className="section-title"><div><h2>{title}</h2><p>{description}</p></div>{children}</div>; }
function Empty({ text = '暂无数据' }) { return <div className="empty-state"><div className="empty-icon">⌑</div><b>{text}</b><span>创建第一条记录后会显示在这里</span></div>; }
function Status({ value, dicts }) { const label = dicts.status?.[value] ?? value; return <span className={`status-pill status-${String(value).toLowerCase()}`}>{label}</span>; }

function Masters({ data, dicts, run }) {
  const [type, setType] = useState('items');
  const emptyForm = {
    code: '', name: '', itemType: 'RAW', unit: '件', standardCost: '0',
    outputItemId: '', componentItemId: '', quantityPerUnit: '1',
    procurementType: 'PURCHASE', leadTimeDays: '0', safetyStock: '0',
    minOrderQty: '0', orderMultiple: '0', fixedOrderQty: '0', maxOrderQty: '0', inspectionRequired: '0',
    creditLimit: '0', paymentDays: '30', itemGroupId: '', forecastConsumptionDays: '0',
  };
  const [form, setForm] = useState(emptyForm);
  const [itemGroups, setItemGroups] = useState([]);
  useEffect(() => { api('/mrp/item-groups').then(setItemGroups).catch(() => {}); }, []);
  const rows = data[type] ?? [];
  const labels = { items: '物料', customers: '客户', suppliers: '供应商', warehouses: '仓库', boms: 'BOM' };
  const tabs = [['items', '物料'], ['customers', '客户'], ['suppliers', '供应商'], ['warehouses', '仓库'], ['boms', 'BOM']];
  const create = (event) => {
    event.preventDefault();
    let body;
    if (type === 'items') {
      body = {
        code: form.code, name: form.name, itemType: form.itemType, unit: form.unit, standardCost: Number(form.standardCost),
        procurementType: form.procurementType, leadTimeDays: Number(form.leadTimeDays), safetyStock: Number(form.safetyStock),
        minOrderQty: Number(form.minOrderQty), orderMultiple: Number(form.orderMultiple), fixedOrderQty: Number(form.fixedOrderQty),
        maxOrderQty: Number(form.maxOrderQty), inspectionRequired: form.inspectionRequired === '1',
        forecastConsumptionDays: Number(form.forecastConsumptionDays || 0),
        ...(form.itemGroupId ? { itemGroupId: Number(form.itemGroupId) } : {}),
      };
    } else if (type === 'boms') {
      body = { code: form.code, outputItemId: Number(form.outputItemId), lines: [{ itemId: Number(form.componentItemId), quantityPerUnit: Number(form.quantityPerUnit) }] };
    } else if (type === 'customers') body = { code: form.code, name: form.name, creditLimit: Number(form.creditLimit), paymentDays: Number(form.paymentDays) };
    else if (type === 'suppliers') body = { code: form.code, name: form.name, paymentDays: Number(form.paymentDays) };
    else body = { code: form.code, name: form.name };
    run(async () => { await api(`/masters/${type}`, { method: 'POST', body }); }, `${labels[type]}已创建`);
  };
  return <>
    <SectionTitle title="主数据" description="维护订单、库存、生产、质检与 MRP 所需的基础资料" />
    <div className="tabs">
      {tabs.map(([key, label]) => <button className={type === key ? 'selected' : ''} key={key} onClick={() => setType(key)}>{label}<span>{data[key]?.length ?? 0}</span></button>)}
    </div>
    <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>新增{labels[type]}</h3><p>编码需唯一，创建后可用于订单和生产计划</p></div></div>
        <form className="form-stack" onSubmit={create}>
          <Field label="编码"><input required maxLength="32" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder={type === 'items' ? '例如 FG-1001' : '例如 CUS-001'} /></Field>
          {type === 'boms' ? <>
            <Field label="产出物料"><Select value={form.outputItemId} onChange={(e) => setForm({ ...form, outputItemId: e.target.value })} options={(data.items ?? []).filter((i) => i.item_type !== 'RAW').map((i) => [i.id, `${i.code} · ${i.name}`])} /></Field>
            <Field label="组件物料"><Select value={form.componentItemId} onChange={(e) => setForm({ ...form, componentItemId: e.target.value })} options={(data.items ?? []).map((i) => [i.id, `${i.code} · ${i.name}`])} /></Field>
            <Field label="单位用量"><input type="number" min="0.001" step="0.001" required value={form.quantityPerUnit} onChange={(e) => setForm({ ...form, quantityPerUnit: e.target.value })} /></Field>
          </> : <Field label={type === 'items' ? '物料名称' : '名称'}><input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>}
          {type === 'customers' && <div className="form-row">
            <Field label="信用额度（元，0=不限额）"><input type="number" min="0" step="0.01" value={form.creditLimit} onChange={(e) => setForm({ ...form, creditLimit: e.target.value })} /></Field>
            <Field label="付款账期（天）"><input type="number" min="0" max="365" step="1" value={form.paymentDays} onChange={(e) => setForm({ ...form, paymentDays: e.target.value })} /></Field>
          </div>}
          {type === 'suppliers' && <Field label="付款账期（天）"><input type="number" min="0" max="365" step="1" value={form.paymentDays} onChange={(e) => setForm({ ...form, paymentDays: e.target.value })} /></Field>}
          {type === 'items' && <>
            <div className="form-row">
              <Field label="物料类型"><select value={form.itemType} onChange={(e) => setForm({ ...form, itemType: e.target.value })}>{Object.entries(dicts.itemType ?? {}).map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></Field>
              <Field label="计量单位"><input required value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} /></Field>
            </div>
            <div className="form-row">
              <Field label="标准成本（元）"><input type="number" min="0" step="0.01" value={form.standardCost} onChange={(e) => setForm({ ...form, standardCost: e.target.value })} /></Field>
              <Field label="采购类型"><select value={form.procurementType} onChange={(e) => setForm({ ...form, procurementType: e.target.value })}><option value="PURCHASE">外购</option><option value="MAKE">自制</option></select></Field>
            </div>
            <div className="form-row">
              <Field label="计划提前期（天）"><input type="number" min="0" step="1" value={form.leadTimeDays} onChange={(e) => setForm({ ...form, leadTimeDays: e.target.value })} /></Field>
              <Field label="安全库存"><input type="number" min="0" step="0.001" value={form.safetyStock} onChange={(e) => setForm({ ...form, safetyStock: e.target.value })} /></Field>
            </div>
            <div className="form-row">
              <Field label="最小订货量"><input type="number" min="0" step="0.001" value={form.minOrderQty} onChange={(e) => setForm({ ...form, minOrderQty: e.target.value })} /></Field>
              <Field label="订货批量倍数"><input type="number" min="0" step="0.001" value={form.orderMultiple} onChange={(e) => setForm({ ...form, orderMultiple: e.target.value })} /></Field>
            </div>
            <div className="form-row">
              <Field label="固定批量（优先）"><input type="number" min="0" step="0.001" value={form.fixedOrderQty} onChange={(e) => setForm({ ...form, fixedOrderQty: e.target.value })} /></Field>
              <Field label="最大批量（0=不限）"><input type="number" min="0" step="0.001" value={form.maxOrderQty} onChange={(e) => setForm({ ...form, maxOrderQty: e.target.value })} /></Field>
            </div>
            <div className="info-note"><span>ⓘ</span>批量策略优先级：固定批量（按固定数量拆单，覆盖其他规则）→ 最小订货量 → 订货批量倍数 → 最大批量（限制每张建议数量；倍数不得大于最大批量）。</div>
            <Field label="质量检验策略">
              <select value={form.inspectionRequired} onChange={(e) => setForm({ ...form, inspectionRequired: e.target.value })}>
                <option value="0">免检（直接入库可用）</option>
                <option value="1">启用检验（需配置检验计划）</option>
              </select>
            </Field>
            <div className="info-note"><span>ⓘ</span>启用检验的物料收货或完工后先进入质检库存并生成检验批；在“质量管理”中创建检验计划会自动启用检验。</div>
            <div className="form-row">
              <Field label="物料组（可空，继承组时界）"><Select value={form.itemGroupId} onChange={(e) => setForm({ ...form, itemGroupId: e.target.value })} options={itemGroups.map((group) => [group.id, `${group.code} · ${group.name} · 时界 ${group.timeFenceDays ?? group.time_fence_days ?? 0} 天`])} empty="不归属物料组" /></Field>
              <Field label="预测冲减窗口（天，0=按运行默认）"><input type="number" min="0" max="365" value={form.forecastConsumptionDays} onChange={(e) => setForm({ ...form, forecastConsumptionDays: e.target.value })} /></Field>
            </div>
          </>}
          <button className="button primary" type="submit">创建资料 <span>→</span></button>
        </form>
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>{labels[type]}清单</h3><p>{rows.length} 条记录</p></div></div>
        <MasterTable type={type} rows={rows} dicts={dicts} data={data} />
      </section>
    </div>
  </>;
}

function MasterTable({ type, rows, dicts, data }) {
  if (!rows.length) return <Empty />;
  return <div className="table-wrap"><table>
    <thead><tr>
      {type === 'items' ? <><th>编码</th><th>物料名称</th><th>类型</th><th>单位</th><th>参考成本</th><th>采购</th><th>提前期</th><th>安全库存</th><th>检验</th></>
        : type === 'boms' ? <><th>BOM 编码</th><th>产出物料</th><th>组件数</th></>
        : type === 'customers' ? <><th>编码</th><th>名称</th><th>信用额度</th><th>账期</th></>
        : type === 'suppliers' ? <><th>编码</th><th>名称</th><th>账期</th></>
        : <><th>编码</th><th>名称</th><th>状态</th></>}
    </tr></thead>
    <tbody>{rows.map((row) => <tr key={row.id}>
      {type === 'items' ? <>
        <td className="code">{row.code}</td><td>{row.name}</td><td>{dicts.itemType?.[row.item_type] ?? row.item_type}</td><td>{row.unit}</td>
        <td>{money(Number(row.standard_cost_cents) / 100)}</td><td>{row.procurement_type === 'MAKE' ? '自制' : '外购'}</td>
        <td>{Number(row.lead_time_days ?? 0)} 天</td><td>{quantity(row.safety_stock)}</td><td>{Number(row.inspection_required) ? '需检验' : '免检'}</td>
      </> : type === 'boms' ? <>
        <td className="code">{row.code}</td><td>{row.output_item_code} · {row.output_item_name}</td><td>{row.component_count}</td>
      </> : type === 'customers' ? <>
        <td className="code">{row.code}</td><td>{row.name}</td><td>{Number(row.credit_limit_cents) > 0 ? money(Number(row.credit_limit_cents) / 100) : '不限额'}</td><td>{Number(row.payment_days ?? 30)} 天</td>
      </> : type === 'suppliers' ? <>
        <td className="code">{row.code}</td><td>{row.name}</td><td>{Number(row.payment_days ?? 30)} 天</td>
      </> : <>
        <td className="code">{row.code}</td><td>{row.name}</td><td><Status value={row.active_flag ? 'OPEN' : 'CANCELLED'} dicts={dicts} /></td>
      </>}
    </tr>)}</tbody>
  </table></div>;
}

function Field({ label, children }) { return <label className="field"><span>{label}</span>{children}</label>; }
function Select({ value, onChange, options, empty = '请选择' }) { return <select required value={value} onChange={onChange}><option value="">{empty}</option>{options.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>; }

function OrderPage({ kind, title, data, dicts, run }) {
  const isPurchase = kind === 'purchase';
  const [partyId, setPartyId] = useState('');
  const [itemId, setItemId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [qty, setQty] = useState('1');
  const [price, setPrice] = useState('0');
  const [requestedDate, setRequestedDate] = useState('');
  const [confirmedDate, setConfirmedDate] = useState('');
  const [currencyCode, setCurrencyCode] = useState('');
  const [exchangeRate, setExchangeRate] = useState('');
  const [invoiceTaxCode, setInvoiceTaxCode] = useState('');
  const rows = data[kind] ?? [];
  const partyItems = isPurchase ? (data.suppliers ?? []) : (data.customers ?? []);
  const itemItems = (data.items ?? []).filter((item) => isPurchase || item.item_type !== 'RAW');
  const submit = (event) => {
    event.preventDefault();
    const line = { itemId: Number(itemId), quantity: Number(qty) };
    if (isPurchase || price !== '') line.unitPrice = Number(price);
    if (!isPurchase) {
      if (requestedDate) line.requestedDate = requestedDate;
      if (confirmedDate) line.confirmedDate = confirmedDate;
    }
    const body = { [isPurchase ? 'supplierId' : 'customerId']: Number(partyId), warehouseId: Number(warehouseId), lines: [line] };
    if (currencyCode) { body.currencyCode = currencyCode; if (exchangeRate) body.exchangeRate = Number(exchangeRate); }
    run(() => api(`/orders/${kind}`, { method: 'POST', body }), `${title}已创建`);
  };
  const issueInvoice = async (row) => {
    if (isPurchase || !invoiceTaxCode) { await run(() => api(`/orders/${kind}/${row.id}/invoice`, { method: 'POST' }), isPurchase ? '采购发票已过账' : '销售发票已过账'); return; }
    await run(async () => {
      const detail = await api(`/orders/sales/${row.id}/lines`);
      const lines = (detail.lines ?? []).map((line) => ({ lineId: line.id, quantity: Math.max(0, Number(line.ordered_quantity) - Number(line.invoiced_quantity ?? 0)), taxCode: invoiceTaxCode })).filter((line) => line.quantity > 0.0001);
      await api(`/orders/sales/${row.id}/invoice`, { method: 'POST', body: lines.length ? { lines } : {} });
    }, '销售发票已过账');
  };
  return <>
    <SectionTitle title={title} description={isPurchase ? '订单、分批收货、发票校验与应付入账' : '订单、交货计划、分批交货、发票开具与收入成本分录'}>
      <span className="counter-chip">{rows.filter((row) => row.status !== 'COMPLETED').length} 笔待处理</span>
    </SectionTitle>
    <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>新建{title}</h3><p>按单行订单创建，可多次分批执行</p></div></div>
        <form className="form-stack" onSubmit={submit}>
          <Field label={isPurchase ? '供应商' : '客户'}>
            <Select value={partyId} onChange={(e) => setPartyId(e.target.value)} options={partyItems.map((row) => [row.id, `${row.code} · ${row.name}`])} />
          </Field>
          <Field label="物料">
            <Select value={itemId} onChange={(e) => setItemId(e.target.value)} options={itemItems.map((row) => [row.id, `${row.code} · ${row.name}`])} />
          </Field>
          <Field label="收发仓库">
            <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} options={(data.warehouses ?? []).map((row) => [row.id, `${row.code} · ${row.name}`])} />
          </Field>
          <div className="form-row">
            <Field label="数量"><input type="number" min="0.001" step="0.001" required value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
            <Field label={isPurchase ? '采购单价（元）' : '销售单价（元，留空取价格条件）'}><input type="number" min="0" step="0.01" required={isPurchase} value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
          </div>
          {!isPurchase && <div className="form-row">
            <Field label="客户要求交货日（可选）"><input type="date" value={requestedDate} onChange={(e) => setRequestedDate(e.target.value)} /></Field>
            <Field label="确认交货日（可选）"><input type="date" value={confirmedDate} onChange={(e) => setConfirmedDate(e.target.value)} /></Field>
          </div>}
          <div className="form-row">
            <Field label="外币币种（可选，留空 CNY）"><input maxLength="3" placeholder="CNY" value={currencyCode} onChange={(e) => setCurrencyCode(e.target.value.toUpperCase())} /></Field>
            <Field label="汇率（可选，自动取汇率表）"><input type="number" min="0.000001" step="0.000001" value={exchangeRate} onChange={(e) => setExchangeRate(e.target.value)} /></Field>
          </div>
          <div className="info-note"><span>ⓘ</span>{isPurchase ? '收货形成库存和暂估应付；发票只能匹配已收货数量。' : '销售单价留空时自动匹配客户专属/通用价格条件；下单按 ATP 确认可承诺数量，超出客户信用额度会冻结订单，需在“履约与回款”中放行。'}</div>
          <button className="button primary" type="submit">创建订单 <span>→</span></button>
        </form>
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>订单执行</h3><p>{rows.length} 笔订单 · 最近创建的订单排在前面</p></div></div>
        {!isPurchase && <div className="form-row" style={{ marginBottom: 10 }}><input placeholder="开票税码（可选，如 VAT13 / VAT9，按行开票）" maxLength="32" value={invoiceTaxCode} onChange={(e) => setInvoiceTaxCode(e.target.value.toUpperCase())} /><span className="muted">外币订单开票按开票日汇率折算本位币；留空沿用订单税码</span></div>}
        {rows.length ? <div className="table-wrap"><table>
          <thead><tr><th>订单编号</th><th>{isPurchase ? '供应商' : '客户'}</th><th>仓库</th><th>数量</th>{!isPurchase && <th>交货日期</th>}<th>状态</th>{!isPurchase && <th>信用</th>}<th>操作</th></tr></thead>
          <tbody>{rows.map((row) => <tr key={row.id}>
            <td className="code">{row.order_no}</td>
            <td>{isPurchase ? row.supplier_name : row.customer_name}</td>
            <td>{row.warehouse_name}</td>
            <td>{quantity(row.order_quantity)}</td>
            {!isPurchase && <td>{row.delivery_date ?? '—'}</td>}
            <td><Status value={row.status} dicts={dicts} /></td>
            {!isPurchase && <td>{row.credit_status === 'HOLD' ? <span className="status-pill status-cancelled">{creditStatusLabels.HOLD}</span> : row.credit_status === 'RELEASED' ? <span className="status-pill status-partial">{creditStatusLabels.RELEASED}</span> : <span className="status-pill status-completed">{creditStatusLabels[row.credit_status ?? 'OK']}</span>}{row.credit_reason && <small className="cell-sub">{row.credit_reason}</small>}</td>}
            <td>
              {!isPurchase && row.credit_status === 'HOLD' && <button className="table-action" onClick={() => { const reason = window.prompt('请输入信用放行原因', '信用主管特批'); if (reason === null) return; run(() => api(`/orders/sales/${row.id}/release-credit`, { method: 'POST', body: { reason } }), '信用冻结已放行，可继续交货'); }}>信用放行 →</button>}
              <button className="table-action" onClick={() => run(() => api(`/orders/${kind}/${row.id}/${isPurchase ? 'receive' : 'deliver'}`, { method: 'POST' }), isPurchase ? '收货入库完成' : '销售交货完成')}>{isPurchase ? '收货' : '交货'} →</button>
              <button className="table-action" onClick={() => issueInvoice(row)}>{isPurchase ? '发票' : '开票'} →</button>
            </td>
          </tr>)}</tbody>
        </table></div> : <Empty text="暂无订单" />}
      </section>
    </div>
  </>;
}

function ProductionPage({ data, dicts, run }) {
  const [itemId, setItemId] = useState(''); const [warehouseId, setWarehouseId] = useState(''); const [qty, setQty] = useState('1');
  const rows = data.production ?? [];
  const finished = (data.items ?? []).filter((item) => item.item_type !== 'RAW');
  return <><SectionTitle title="生产订单" description="BOM 领料、工序报工吸收人工/制造费用、标准成本完工与差异分析"><span className="counter-chip">{rows.filter((row) => row.status !== 'COMPLETED').length} 笔在制</span></SectionTitle><div className="workspace-grid"><section className="panel form-panel"><div className="panel-head"><div><h3>新建生产订单</h3><p>计划成本按 BOM 与已配置工艺路线估算</p></div></div><form className="form-stack" onSubmit={(event) => { event.preventDefault(); run(() => api('/orders/production', { method: 'POST', body: { outputItemId: Number(itemId), warehouseId: Number(warehouseId), quantity: Number(qty) } }), '生产订单已创建'); }}><Field label="产出物料"><Select value={itemId} onChange={(e) => setItemId(e.target.value)} options={finished.map((row) => [row.id, `${row.code} · ${row.name}`])} /></Field><Field label="领料/完工仓库"><Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} options={(data.warehouses ?? []).map((row) => [row.id, `${row.code} · ${row.name}`])} /></Field><Field label="计划数量"><input type="number" min="0.001" step="0.001" required value={qty} onChange={(e) => setQty(e.target.value)} /></Field><div className="info-note"><span>ⓘ</span>订单成本归集到生产订单；报工从工作中心费率计算人工与制造费用。</div><button className="button primary">创建生产单 <span>→</span></button></form></section><section className="panel table-panel"><div className="panel-head"><div><h3>生产执行</h3><p>{rows.length} 笔生产订单</p></div></div>{rows.length ? <div className="table-wrap"><table><thead><tr><th>订单编号</th><th>产出物料</th><th>仓库</th><th>计划数量</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td className="code">{row.order_no}</td><td>{row.item_name}</td><td>{row.warehouse_name}</td><td>{quantity(row.planned_quantity)}</td><td><Status value={row.status} dicts={dicts} /></td><td>{row.status === 'OPEN' ? <button className="table-action" onClick={() => run(() => api(`/orders/production/${row.id}/issue`, { method: 'POST' }), '领料完成，材料成本已记账')}>按 BOM 领料 →</button> : row.status === 'IN_PROGRESS' ? <><button className="table-action" onClick={async () => { try { const routes = await api(`/finance/work-centers?itemId=${row.output_item_id}`); if (!routes.length) { window.alert('该产品还没有配置工艺路线和工作中心。'); return; } const laborMinutes = Number(window.prompt('本次报工人工分钟数', String(Math.round(Number(row.planned_quantity) * Number(routes[0].standard_minutes_per_unit))))); if (!laborMinutes) return; await run(() => api(`/orders/production/${row.id}/confirm`, { method:'POST', body:{ routingId:routes[0].id, quantity:Number(row.planned_quantity), laborMinutes } }), '工序报工已记账'); } catch (error) { window.alert(error.message); } }}>工序报工 →</button><button className="table-action" onClick={() => run(() => api(`/orders/production/${row.id}/complete`, { method: 'POST' }), '完工入库完成，成本已归集')}>完工入库 →</button></> : <span className="muted">已完成</span>}</td></tr>)}</tbody></table></div> : <Empty text="暂无生产订单" />}</section></div></>;
}

function InventoryPage({ data, dicts, run }) {
  const [itemId, setItemId] = useState(''); const [warehouseId, setWarehouseId] = useState(''); const [direction, setDirection] = useState('IN'); const [qty, setQty] = useState('1'); const [cost, setCost] = useState('0'); const [reason, setReason] = useState('盘点调整');
  const rows = data.inventory ?? [];
  return <>
    <SectionTitle title="库存管理" description="区分可用、质检中与冻结库存，查看移动平均成本与库存价值" />
    <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>库存盘点调整</h3><p>调整会同步更新库存并记账</p></div></div>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); run(async () => { await api('/inventory/adjustments', { method: 'POST', body: { itemId: Number(itemId), warehouseId: Number(warehouseId), direction, quantity: Number(qty), unitCost: Number(cost), reason } }); }, '库存调整已过账'); }}>
          <Field label="物料"><Select value={itemId} onChange={(e) => setItemId(e.target.value)} options={(data.items ?? []).map((row) => [row.id, `${row.code} · ${row.name}`])} /></Field>
          <Field label="仓库"><Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} options={(data.warehouses ?? []).map((row) => [row.id, `${row.code} · ${row.name}`])} /></Field>
          <Field label="调整方向"><select value={direction} onChange={(e) => setDirection(e.target.value)}><option value="IN">盘盈入库</option><option value="OUT">盘亏出库</option></select></Field>
          <div className="form-row">
            <Field label="数量"><input type="number" min="0.001" step="0.001" required value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
            <Field label={direction === 'IN' ? '单位成本（元）' : '单位成本（按移动平均）'}><input type="number" min="0" step="0.01" required disabled={direction === 'OUT'} value={cost} onChange={(e) => setCost(e.target.value)} /></Field>
          </div>
          <Field label="调整原因"><input required minLength="3" maxLength="200" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <button className="button primary">确认调整并记账 <span>→</span></button>
        </form>
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>库存余额</h3><p>{rows.length} 个物料仓库组合 · 仅可用库存可被销售发货占用</p></div></div>
        {rows.length ? <div className="table-wrap"><table>
          <thead><tr><th>物料</th><th>类型</th><th>仓库</th><th>可用数量</th><th>质检中</th><th>冻结</th><th>平均成本</th><th>库存价值</th></tr></thead>
          <tbody>{rows.map((row) => <tr key={`${row.item_id}-${row.warehouse_id}`}>
            <td><span className="code">{row.item_code}</span><small className="cell-sub">{row.item_name}</small></td>
            <td>{row.procurement_type === 'MAKE' ? '自制' : '外购'}</td><td>{row.warehouse_name}</td>
            <td>{quantity(row.quantity)}</td>
            <td>{Number(row.quality_quantity) > 0 ? <span className="status-pill status-partial">{quantity(row.quality_quantity)}</span> : quantity(0)}</td>
            <td>{Number(row.blocked_quantity) > 0 ? <span className="status-pill status-cancelled">{quantity(row.blocked_quantity)}</span> : quantity(0)}</td>
            <td>{money(Number(row.average_cost_cents) / 100)}</td>
            <td className="strong">{money(Number(row.stock_value_cents) / 100)}</td>
          </tr>)}</tbody>
        </table></div> : <Empty />}
      </section>
    </div>
  </>;
}

function FinancePage({ data, run }) {
  const period = data.dashboard?.period?.period_code ?? new Date().toISOString().slice(0,7);
  const [finance, setFinance] = useState({ accounts: [], tb: null, costs: null, subledger: [], centers: [], runs: [] });
  const [account, setAccount] = useState(''); const [ledger, setLedger] = useState([]); const [summary, setSummary] = useState('月度费用结转');
  const load = async () => { const [accounts,tb,costs,subledger,centers,runs] = await Promise.all([api(`/finance/accounts?period=${period}`),api(`/finance/trial-balance?period=${period}`),api(`/finance/cost-analysis?period=${period}`),api('/finance/subledger?status=OPEN'),api('/finance/cost-centers'),api('/finance/period-close/runs')]); setFinance({accounts,tb,costs,subledger,centers,runs}); };
  useEffect(() => { load().catch(()=>{}); }, [period]);
  const closeRun = async () => { await api(`/finance/period-close/${period}/run`, {method:'POST'}); await load(); };
  return <><SectionTitle title="FI / CO 财务工作台" description="凭证过账、总账归集、往来清账、生产成本分析与月末结账" /><div className="metric-grid"><Metric label="本期借方" value={money((finance.tb?.debitCents ?? 0)/100)} detail="已过账凭证" icon="借" tone="blue"/><Metric label="本期贷方" value={money((finance.tb?.creditCents ?? 0)/100)} detail={finance.tb?.balanced ? '试算平衡' : '检查凭证与总账'} icon="贷" tone="green"/><Metric label="生产实际成本" value={money((finance.costs?.summary?.actual ?? 0)/100)} detail={`在制 ${money((finance.costs?.summary?.wip ?? 0)/100)}`} icon="产" tone="amber"/><Metric label="生产差异" value={money((finance.costs?.summary?.variance ?? 0)/100)} detail="实际投入减标准入库" icon="差" tone="violet"/></div>
  <div className="dashboard-columns"><section className="panel table-panel"><div className="panel-head"><div><h3>总账科目余额</h3><p>{period} 借贷发生额与期末余额</p></div></div><div className="table-wrap"><table><thead><tr><th>科目</th><th>名称</th><th>借方</th><th>贷方</th><th>期末余额</th></tr></thead><tbody>{finance.accounts.map(a=><tr key={a.account_code} onClick={()=>{setAccount(a.account_code);api(`/finance/ledger/${a.account_code}?period=${period}`).then(setLedger)}}><td className="code">{a.account_code}</td><td>{a.account_name}</td><td>{money(a.debit_cents/100)}</td><td>{money(a.credit_cents/100)}</td><td className="strong">{money(a.closing_balance_cents/100)}</td></tr>)}</tbody></table></div>{account && <><h3 className="section-heading">{account} 明细账</h3><div className="table-wrap"><table><thead><tr><th>日期</th><th>凭证</th><th>摘要</th><th>借方</th><th>贷方</th></tr></thead><tbody>{ledger.map(x=><tr key={x.line_id}><td>{String(x.voucher_date).slice(0,10)}</td><td>{x.voucher_no}</td><td>{x.summary}</td><td>{money(x.debit_cents/100)}</td><td>{money(x.credit_cents/100)}</td></tr>)}</tbody></table></div></>}</section>
  <section className="panel form-panel"><div className="panel-head"><div><h3>月末结账</h3><p>成本分摊 → 在制品计提 → 生产差异结算 → 试算检查</p></div></div><div className="info-note">当前期间：{period}。月结会依据实际已过账业务运行，成功后再执行关账。</div><div className="form-stack"><button className="button primary" onClick={()=>run(closeRun,'月结运行成功，检查全部通过')}>运行月结流程 →</button><button className="button" onClick={()=>run(()=>api(`/finance/period-close/${period}/close`,{method:'POST'}),'会计期间已关闭')}>检查并关闭期间</button><button className="button" onClick={()=>run(()=>api('/finance/period-close/open-next',{method:'POST'}),'已开启下一会计期间')}>开启下一期间</button></div><h3 className="section-heading">最近月结运行</h3>{finance.runs.slice(0,4).map(r=><div className="quick-action" key={r.id}><span className="quick-icon">✓</span><span><b>{r.run_no} · {r.period_code}</b><small>{r.status} · {r.steps?.length ?? 0} 个步骤</small></span></div>)}</section></div>
  <div className="dashboard-columns"><section className="panel table-panel"><div className="panel-head"><div><h3>生产订单成本分析</h3><p>计划成本、实际耗用、在制余额与结算差异</p></div></div><div className="table-wrap"><table><thead><tr><th>生产订单</th><th>产品</th><th>计划成本</th><th>实际投入</th><th>在制</th><th>差异</th></tr></thead><tbody>{(finance.costs?.orders ?? []).map(o=><tr key={o.id}><td>{o.order_no}</td><td>{o.item_code} · {o.item_name}</td><td>{money((o.planned_material_cents+o.planned_labor_cents+o.planned_overhead_cents)/100)}</td><td>{money((o.actual_material_cents+o.actual_labor_cents+o.actual_overhead_cents)/100)}</td><td>{money(o.wip_capitalized_cents/100)}</td><td>{money(o.variance_cents/100)}</td></tr>)}</tbody></table></div></section><section className="panel table-panel"><div className="panel-head"><div><h3>未清往来项目</h3><p>按未清金额进行全额收款/付款核销</p></div></div><div className="table-wrap"><table><thead><tr><th>类型</th><th>往来单位</th><th>到期日</th><th>未清金额</th><th>操作</th></tr></thead><tbody>{finance.subledger.map(x=><tr key={x.id}><td>{x.party_type==='CUSTOMER'?'应收':'应付'}</td><td>{x.party_name}</td><td>{x.due_date}</td><td>{money(x.open_amount_cents/100)}</td><td><button className="table-action" onClick={()=>run(()=>api('/finance/cash-documents',{method:'POST',body:{direction:x.party_type==='CUSTOMER'?'RECEIPT':'PAYMENT',partyType:x.party_type,partyId:x.party_id,bankAccountCode:'1002',items:[{subledgerItemId:x.id,amount:Number(x.open_amount_cents)/100}]}}),x.party_type==='CUSTOMER'?'收款已过账并完成核销':'付款已过账并完成核销')}>立即核销 →</button></td></tr>)}</tbody></table></div><p className="muted">成本中心：{finance.centers.map(c=>`${c.cost_center_code} ${c.cost_center_name}`).join(' · ')}</p></section></div></>;
}
function VoucherPage({ data, dicts }) { return <><SectionTitle title="财务凭证" description="业务执行即时生成凭证，可按来源单据追溯" /><section className="panel table-panel"><div className="panel-head"><div><h3>凭证列表</h3><p>共显示最近 50 张凭证</p></div><span className="live-badge"><i /> 自动记账</span></div><VoucherTable rows={data.vouchers ?? []} dicts={dicts} /></section></>; }
function VoucherTable({ rows, dicts, compact = false }) { return rows.length ? <div className="table-wrap"><table><thead><tr><th>凭证编号</th><th>日期</th><th>摘要</th>{!compact && <th>来源事件</th>}<th>金额</th><th>状态</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td className="code">{row.voucher_no}</td><td>{String(row.voucher_date).slice(0, 10)}</td><td>{row.summary}</td>{!compact && <td><span className="event-chip">{row.event_type}</span><small className="cell-sub">{row.source_type} · {row.source_id}</small></td>}<td className="strong">{money(row.amount ?? Number(row.debit_cents ?? 0) / 100)}</td><td><Status value={row.status} dicts={dicts} /></td></tr>)}</tbody></table></div> : <Empty text="暂无凭证" />; }


function QualityPage({ run }) {
  const [plans, setPlans] = useState([]);
  const [lots, setLots] = useState([]);
  const [ncs, setNcs] = useState([]);
  const [capas, setCapas] = useState([]);
  const [items, setItems] = useState([]);
  const [detail, setDetail] = useState(null);
  const [values, setValues] = useState({});
  const [ncrForm, setNcrForm] = useState(null);
  const newCharacteristic = () => ({ code: '', name: '', lowerLimit: '', upperLimit: '', unit: '', sampleSize: '1', acceptNumber: '0' });
  const [planForm, setPlanForm] = useState({ planCode: '', planName: '', itemId: '', effectiveFrom: addDaysText(0), samplingPlan: 'FIXED', samplePercent: '0', reviewRequired: false, characteristics: [{ code: 'CH-1', name: '', lowerLimit: '', upperLimit: '', unit: '', sampleSize: '1', acceptNumber: '0' }] });
  const load = async () => {
    const [planData, lotData, ncData, capaData, itemData] = await Promise.all([
      api('/quality/inspection-plans'), api('/quality/inspection-lots'), api('/quality/nonconformances'), api('/quality/capas'), api('/masters/items'),
    ]);
    setPlans(planData); setLots(lotData); setNcs(ncData); setCapas(capaData); setItems(itemData);
  };
  useEffect(() => { load().catch(() => {}); }, []);
  const openLot = async (id) => {
    const data = await api(`/quality/inspection-lots/${id}`);
    setDetail(data);
    setValues(Object.fromEntries(data.characteristics.flatMap((characteristic) => characteristic.samples.map((sample) => [
      `${characteristic.id}:${sample.sample_no}`,
      sample.latestResult ? Number(sample.latestResult.measured_value) : '',
    ]))));
  };
  const availableItems = items;
  const updateCharacteristic = (index, field, value) => setPlanForm((current) => ({
    ...current,
    characteristics: current.characteristics.map((row, rowIndex) => rowIndex === index ? { ...row, [field]: value } : row),
  }));
  const submitPlan = (event) => {
    event.preventDefault();
    const characteristics = planForm.characteristics.map((characteristic) => ({
      code: characteristic.code, name: characteristic.name,
      lowerLimit: characteristic.lowerLimit === '' ? null : Number(characteristic.lowerLimit),
      upperLimit: characteristic.upperLimit === '' ? null : Number(characteristic.upperLimit),
      unit: characteristic.unit || undefined, sampleSize: Number(characteristic.sampleSize || 1),
      acceptNumber: Number(characteristic.acceptNumber || 0),
    }));
    const body = {
      planCode: planForm.planCode, planName: planForm.planName, itemId: Number(planForm.itemId), characteristics,
      samplingPlan: planForm.samplingPlan, reviewRequired: Boolean(planForm.reviewRequired),
    };
    if (planForm.effectiveFrom) body.effectiveFrom = planForm.effectiveFrom;
    if (planForm.samplingPlan === 'PERCENT') body.samplePercent = Number(planForm.samplePercent);
    run(async () => {
      await api('/quality/inspection-plans', { method: 'POST', body });
      await load();
      setPlanForm({ planCode: '', planName: '', itemId: '', effectiveFrom: addDaysText(0), samplingPlan: 'FIXED', samplePercent: '0', reviewRequired: false, characteristics: [newCharacteristic()] });
    }, '检验计划已创建（同物料新计划自动生成新版本）');
  };
  const reviewResults = () => {
    const reviewer = window.prompt('请输入复核人', '质量主管');
    if (!reviewer) return;
    const remark = window.prompt('复核意见（可留空）', '') ?? '';
    run(async () => {
      await api(`/quality/inspection-lots/${detail.id}/review`, { method: 'POST', body: { reviewer, remark: remark || undefined } });
      await load(); await openLot(detail.id);
    }, '检验结果复核已完成');
  };
  const recordResult = (characteristicId, sampleNo) => {
    const valueKey = `${characteristicId}:${sampleNo}`;
    if (values[valueKey] === '' || values[valueKey] === undefined) { window.alert('请先输入测量值'); return; }
    const measuredValue = Number(values[valueKey]);
    run(async () => {
      await api(`/quality/inspection-lots/${detail.id}/results`, { method: 'POST', body: { characteristicId: Number(characteristicId), sampleNo: Number(sampleNo), measuredValue } });
      await load(); await openLot(detail.id);
    }, `样本 ${sampleNo} 检验结果已录入`);
  };
  const decide = (decision) => {
    const defaultReason = decision === 'ACCEPT' ? '检验合格放行' : decision === 'REJECT' ? '检验不合格，隔离冻结' : '检验不合格，报废处理';
    const reason = window.prompt('请输入使用决策原因', defaultReason);
    if (reason === null) return;
    run(async () => {
      await api(`/quality/inspection-lots/${detail.id}/decision`, { method: 'POST', body: { decision, reason } });
      await load(); await openLot(detail.id);
    }, decision === 'ACCEPT' ? '已接受放行：质检库存转为可用库存' : decision === 'REJECT' ? '已拒收：库存转入冻结并生成不合格报告' : '已报废：库存减少并生成报废凭证');
  };
  const compactBody = (record) => Object.fromEntries(Object.entries(record).filter(([, value]) => value !== '' && value !== undefined && value !== null));
  const saveNcr = (event) => {
    event.preventDefault();
    run(async () => {
      await api(`/quality/nonconformances/${ncrForm.id}/update`, { method: 'POST', body: compactBody({ containment: ncrForm.containment, rootCause: ncrForm.rootCause, correctiveAction: ncrForm.correctiveAction, preventiveAction: ncrForm.preventiveAction, owner: ncrForm.owner, dueDate: ncrForm.dueDate }) });
      await load();
    }, '不合格报告处理进展已保存');
  };
  const verifyNcr = (ncrId) => {
    const effective = window.confirm('措施效果是否有效？\n确定 = 验证有效；取消 = 验证无效并退回措施制定');
    const verificationResult = window.prompt('请输入验证结论', effective ? '连续三批检验合格，问题未再发生' : '问题仍重复发生，需重新分析');
    if (verificationResult === null) return;
    run(async () => { await api(`/quality/nonconformances/${ncrId}/verify`, { method: 'POST', body: { effective, verificationResult } }); await load(); }, effective ? '效果验证通过' : '验证未通过，已退回措施制定');
  };
  const closeNcr = (ncrId) => {
    const note = window.prompt('关闭说明（可留空）', '');
    if (note === null) return;
    run(async () => { await api(`/quality/nonconformances/${ncrId}/close`, { method: 'POST', body: note ? { note } : {} }); await load(); }, '不合格报告已关闭');
  };
  const createCapa = (ncrId, ncrNo) => {
    const title = window.prompt('CAPA 标题', `针对 ${ncrNo} 的纠正措施`);
    if (!title) return;
    const capaType = window.prompt('CAPA 类型（CORRECTIVE 纠正 / PREVENTIVE 预防）', 'CORRECTIVE');
    if (!capaType) return;
    const owner = window.prompt('负责人', '质量经理');
    if (owner === null) return;
    const dueDate = window.prompt('计划完成日期（YYYY-MM-DD）', addDaysText(7));
    if (dueDate === null) return;
    run(async () => {
      await api('/quality/capas', { method: 'POST', body: compactBody({ ncrId: Number(ncrId), capaType, title, owner, dueDate }) });
      await load();
    }, 'CAPA 已创建');
  };
  const addCapaAction = (capaId) => {
    const description = window.prompt('行动项描述', '更新作业指导书并培训操作人员');
    if (!description) return;
    const responsible = window.prompt('责任人', '质量工程师');
    if (responsible === null) return;
    run(async () => { await api(`/quality/capas/${capaId}/actions`, { method: 'POST', body: compactBody({ description, responsible }) }); await load(); }, '行动项已添加');
  };
  const completeCapaAction = (actionId) => {
    const evidence = window.prompt('完成证据', '记录已归档并现场验证');
    if (!evidence) return;
    run(async () => { await api(`/quality/capa-actions/${actionId}/complete`, { method: 'POST', body: { evidence } }); await load(); }, '行动项已完成');
  };
  const verifyCapa = (capaId) => {
    const effectivenessCheck = window.prompt('有效性验证结论', '连续三批验证有效');
    if (!effectivenessCheck) return;
    run(async () => { await api(`/quality/capas/${capaId}/verify`, { method: 'POST', body: { effectivenessCheck } }); await load(); }, 'CAPA 有效性已验证');
  };
  const closeCapa = (capaId) => {
    const note = window.prompt('关闭说明（可留空）', '');
    if (note === null) return;
    run(async () => { await api(`/quality/capas/${capaId}/close`, { method: 'POST', body: note ? { note } : {} }); await load(); }, 'CAPA 已关闭');
  };
  const pendingLots = lots.filter((lot) => ['RESULTS_PENDING', 'UD_PENDING'].includes(lot.status)).length;
  const udPending = lots.filter((lot) => lot.status === 'UD_PENDING').length;
  const openNcs = ncs.filter((ncr) => ncr.status !== 'CLOSED').length;
  const overdueCapas = capas.filter((capa) => capa.overdue).length;
  const sourceText = (lot) => lot.source_type === 'PURCHASE_RECEIPT_LINE' ? `采购收货 ${lot.receipt_no ?? ''}` : lot.source_type === 'PRODUCTION_ORDER' ? `生产完工 ${lot.production_order_no ?? ''}` : lot.source_type;
  const limitText = (characteristic) => `${characteristic.lower_limit === null ? '—' : Number(characteristic.lower_limit)} ~ ${characteristic.upper_limit === null ? '—' : Number(characteristic.upper_limit)}`;

  return <>
    <SectionTitle title="质量管理" description="检验计划、收货/完工检验批、结果录入、使用决策与不合格隔离" />
    <div className="metric-grid">
      <Metric label="待处理检验批" value={pendingLots} detail={`其中 ${udPending} 个待使用决策`} icon="检" tone="blue" />
      <Metric label="已接受批次" value={lots.filter((lot) => lot.status === 'ACCEPTED').length} detail="质检库存已转可用" icon="✓" tone="green" />
      <Metric label="冻结 / 报废批次" value={lots.filter((lot) => ['REJECTED', 'SCRAPPED'].includes(lot.status)).length} detail="拒收隔离或报废" icon="!" tone="amber" />
      <Metric label="未关闭不合格报告" value={openNcs} detail={`共 ${ncs.length} 条 · CAPA 逾期 ${overdueCapas}`} icon="N" tone="violet" />
    </div>
    <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>新建检验计划</h3><p>为物料配置检验特性与上下限，自动启用收货/完工检验</p></div></div>
        <form className="form-stack" onSubmit={submitPlan}>
          <div className="form-row">
            <Field label="计划编码"><input required maxLength="32" value={planForm.planCode} onChange={(e) => setPlanForm({ ...planForm, planCode: e.target.value })} placeholder="例如 IP-FG1001" /></Field>
            <Field label="计划名称"><input required maxLength="128" value={planForm.planName} onChange={(e) => setPlanForm({ ...planForm, planName: e.target.value })} placeholder="例如 成品出厂检验" /></Field>
          </div>
          <Field label="适用物料"><Select value={planForm.itemId} onChange={(e) => setPlanForm({ ...planForm, itemId: e.target.value })} options={availableItems.map((item) => [item.id, `${item.code} · ${item.name}`])} /></Field>
          <div className="form-row">
            <Field label="生效日期（同物料新版本）"><input type="date" value={planForm.effectiveFrom} onChange={(e) => setPlanForm({ ...planForm, effectiveFrom: e.target.value })} /></Field>
            <Field label="抽样方案"><select value={planForm.samplingPlan} onChange={(e) => setPlanForm({ ...planForm, samplingPlan: e.target.value })}><option value="FIXED">固定样本量</option><option value="PERCENT">按批次比例抽样</option></select></Field>
          </div>
          <div className="form-row">
            {planForm.samplingPlan === 'PERCENT' && <Field label="抽样比例（%）"><input type="number" min="0.01" max="100" step="0.01" value={planForm.samplePercent} onChange={(e) => setPlanForm({ ...planForm, samplePercent: e.target.value })} /></Field>}
            <Field label="结果复核要求"><select value={planForm.reviewRequired ? '1' : '0'} onChange={(e) => setPlanForm({ ...planForm, reviewRequired: e.target.value === '1' })}><option value="0">无需复核</option><option value="1">决策前需结果复核</option></select></Field>
          </div>
          <div className="info-note"><span>ⓘ</span>同一物料再次创建计划会生成新版本；新版本生效日不得早于当前版本，晚于当前版本生效时旧版本自动在前一天失效。比例抽样按批次数量计算样本量（向上取整，至少 1 个且不超过批次数量）。</div>
          {planForm.characteristics.map((characteristic, index) => <div key={index} className="info-note" style={{ display: 'block' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <b>检验特性 {index + 1}</b>
              {planForm.characteristics.length > 1 && <button type="button" className="table-action" onClick={() => setPlanForm({ ...planForm, characteristics: planForm.characteristics.filter((_, rowIndex) => rowIndex !== index) })}>移除</button>}
            </div>
            <div className="form-row">
              <Field label="特性编码"><input required maxLength="32" value={characteristic.code} onChange={(e) => updateCharacteristic(index, 'code', e.target.value)} placeholder="例如 DIM" /></Field>
              <Field label="特性名称"><input required maxLength="128" value={characteristic.name} onChange={(e) => updateCharacteristic(index, 'name', e.target.value)} placeholder="例如 外观尺寸" /></Field>
            </div>
            <div className="form-row">
              <Field label="下限（可留空）"><input type="number" step="0.0001" value={characteristic.lowerLimit} onChange={(e) => updateCharacteristic(index, 'lowerLimit', e.target.value)} /></Field>
              <Field label="上限（可留空）"><input type="number" step="0.0001" value={characteristic.upperLimit} onChange={(e) => updateCharacteristic(index, 'upperLimit', e.target.value)} /></Field>
            </div>
            <div className="form-row">
              <Field label="单位"><input maxLength="16" value={characteristic.unit} onChange={(e) => updateCharacteristic(index, 'unit', e.target.value)} placeholder="mm / MPa" /></Field>
              <Field label="样本量（固定抽样）"><input type="number" min="1" step="1" value={characteristic.sampleSize} onChange={(e) => updateCharacteristic(index, 'sampleSize', e.target.value)} /></Field>
            </div>
            <div className="form-row">
              <Field label="接收数 Ac（允许不合格样本数）"><input type="number" min="0" step="1" value={characteristic.acceptNumber} onChange={(e) => updateCharacteristic(index, 'acceptNumber', e.target.value)} /></Field>
            </div>
          </div>)}
          <button type="button" className="button" onClick={() => setPlanForm({ ...planForm, characteristics: [...planForm.characteristics, newCharacteristic()] })}>＋ 添加检验特性</button>
          <button className="button primary" type="submit">创建检验计划 <span>→</span></button>
        </form>
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>检验批</h3><p>{lots.length} 个检验批 · 点击“录入 / 查看”处理结果与使用决策</p></div></div>
        {lots.length ? <div className="table-wrap"><table>
          <thead><tr><th>检验批号</th><th>物料</th><th>来源</th><th>数量</th><th>进度</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>{lots.map((lot) => <tr key={lot.id}>
            <td className="code">{lot.lot_no}</td>
            <td>{lot.item_code}<small className="cell-sub">{lot.item_name}</small></td>
            <td>{sourceText(lot)}</td>
            <td>{quantity(lot.quantity)}</td>
            <td>{Number(lot.recorded_count)}/{Number(lot.required_sample_count ?? lot.characteristic_count)} 样本{Number(lot.fail_count) > 0 ? <span className="status-pill status-cancelled" style={{ marginLeft: 6 }}>{Number(lot.fail_count)} 个样本不合格</span> : null}</td>
            <td><span className={`status-pill status-${String(lot.status).toLowerCase()}`}>{qualityStatusLabels[lot.status] ?? lot.status}</span></td>
            <td><button className="table-action" onClick={() => openLot(lot.id)}>录入 / 查看 →</button></td>
          </tr>)}</tbody>
        </table></div> : <Empty text="暂无检验批" />}
      </section>
    </div>
    {detail && <section className="panel table-panel" style={{ marginTop: 18 }}>
      <div className="panel-head">
        <div><h3>检验批 {detail.lot_no} · {detail.item_code} {detail.item_name}</h3>
          <p>来源：{sourceText(detail)} · 数量 {quantity(detail.quantity)} · 检验计划 {detail.plan_code} v{detail.plan_version ?? 1} · 抽样 {detail.sampling_plan === 'PERCENT' ? `比例 ${Number(detail.sample_percent)}%` : '固定样本'} · 样本进度 {Number(detail.recorded_sample_count)}/{Number(detail.required_sample_count)}{Number(detail.failed_sample_count) > 0 ? ` · ${Number(detail.failed_sample_count)} 个样本不合格` : ''} · 复核：{Number(detail.results_reviewed) ? `已复核（${detail.reviewed_by ?? ''}）` : Number(detail.review_required) ? '需结果复核' : '无需复核'} · 状态：{qualityStatusLabels[detail.status] ?? detail.status}</p></div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {Number(detail.review_required) && !Number(detail.results_reviewed) && ['RESULTS_PENDING', 'UD_PENDING'].includes(detail.status) && <button className="button" onClick={reviewResults}>提交结果复核 →</button>}
          <span className={`status-pill status-${String(detail.status).toLowerCase()}`}>{qualityStatusLabels[detail.status] ?? detail.status}</span>
        </div>
      </div>
      <div className="table-wrap"><table>
        <thead><tr><th>特性</th><th>规格范围</th><th>样本</th><th>最新结果</th><th>判定</th><th>录入测量值</th></tr></thead>
        <tbody>{detail.characteristics.flatMap((characteristic) => {
          const editable = ['RESULTS_PENDING', 'UD_PENDING'].includes(detail.status);
          return characteristic.samples.map((sample, sampleIndex) => {
            const valueKey = `${characteristic.id}:${sample.sample_no}`;
            const latest = sample.latestResult;
            const characteristicBadge = characteristic.resultStatus === 'PASS' ? '合格' : characteristic.resultStatus === 'FAIL' ? '不合格' : characteristic.resultStatus === 'PARTIAL' ? '部分录入' : '未录入';
            return <tr key={valueKey}>
              {sampleIndex === 0 && <>
                <td rowSpan={characteristic.samples.length}><b>{characteristic.characteristic_code}</b> · {characteristic.characteristic_name}{characteristic.unit ? `（${characteristic.unit}）` : ''}<small className="cell-sub">{characteristicBadge}（样本量 {characteristic.sample_size} · Ac {characteristic.accept_number}）</small></td>
                <td rowSpan={characteristic.samples.length}>{limitText(characteristic)}</td>
              </>}
              <td>样本 {sample.sample_no}</td>
              <td>{latest ? `${Number(latest.measured_value)}` : '未录入'}{sample.history.length > 1 ? <small className="cell-sub">含 {sample.history.length} 次记录</small> : null}</td>
              <td>{latest ? <span className={`status-pill ${latest.result_status === 'PASS' ? 'status-completed' : 'status-cancelled'}`}>{latest.result_status === 'PASS' ? '合格' : '不合格'}</span> : '—'}</td>
              <td>{editable ? <div style={{ display: 'flex', gap: 6 }}>
                <input type="number" step="0.0001" style={{ width: 96 }} value={values[valueKey] ?? ''} onChange={(e) => setValues({ ...values, [valueKey]: e.target.value })} />
                <button className="table-action" onClick={() => recordResult(characteristic.id, sample.sample_no)}>保存结果</button>
              </div> : '—'}</td>
            </tr>;
          });
        })}</tbody>
      </table></div>
      {['RESULTS_PENDING', 'UD_PENDING'].includes(detail.status) && <div className="form-stack" style={{ marginTop: 14 }}>
        <div className="info-note"><span>ⓘ</span>每个特性必须录入全部样本（按样本编号保存，可对单一样本复测并保留历史）后才会进入“待使用决策”。任一样本最新结果不合格时禁止接受；接受→转为可用库存，拒收→转入冻结并生成不合格报告，报废→减少库存并生成报废凭证。</div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button className="button primary" onClick={() => decide('ACCEPT')}>接受放行 →</button>
          <button className="button" onClick={() => decide('REJECT')}>拒收并冻结 →</button>
          <button className="button" onClick={() => decide('SCRAP')}>报废并记账 →</button>
        </div>
      </div>}
      {detail.nonconformances?.length > 0 && <div style={{ marginTop: 14 }}>
        <h3 className="section-heading">不合格记录</h3>
        <div className="table-wrap"><table><thead><tr><th>报告编号</th><th>严重度</th><th>描述</th><th>数量</th><th>状态</th></tr></thead>
          <tbody>{detail.nonconformances.map((ncr) => <tr key={ncr.id}><td className="code">{ncr.ncr_no}</td><td>{ncr.severity}</td><td>{ncr.description}</td><td>{quantity(ncr.quantity)}</td><td>{ncr.status}</td></tr>)}</tbody>
        </table></div>
      </div>}
    </section>}
    <div className="dashboard-columns" style={{ marginTop: 18 }}>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>检验计划</h3><p>{plans.length} 个计划版本 · 按生效日期选择当前版本</p></div></div>
        {plans.length ? <div className="table-wrap"><table><thead><tr><th>计划编码 / 版本</th><th>物料</th><th>抽样与有效期</th><th>检验特性</th><th>状态</th></tr></thead>
          <tbody>{plans.map((plan) => <tr key={plan.id}>
            <td className="code">{plan.plan_code}<small className="cell-sub">{plan.plan_name} · v{plan.version}</small></td>
            <td>{plan.item_code} · {plan.item_name}</td>
            <td>{plan.sampling_plan === 'PERCENT' ? `比例抽样 ${Number(plan.sample_percent)}%` : '固定样本'}{Number(plan.review_required) ? ' · 需结果复核' : ''}<small className="cell-sub">{plan.effective_from ?? '—'} ~ {plan.effective_to ?? '长期有效'}</small></td>
            <td>{plan.characteristics.map((characteristic) => `${characteristic.characteristic_name} [${limitText(characteristic)}] 样本${characteristic.sample_size} Ac${characteristic.accept_number}`).join('；')}</td>
            <td>{plan.is_current ? <span className="status-pill status-completed">当前生效</span> : <span className="status-pill status-cancelled">历史 / 未生效</span>}</td>
          </tr>)}</tbody>
        </table></div> : <Empty text="暂无检验计划" />}
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>不合格报告</h3><p>拒收与报废自动生成，处置方式含退货、返工、报废</p></div></div>
        {ncs.length ? <div className="table-wrap"><table><thead><tr><th>报告编号</th><th>检验批 / 物料</th><th>供应商</th><th>严重度 / 处置</th><th>数量</th><th>状态</th><th>CAPA</th><th>操作</th></tr></thead>
          <tbody>{ncs.map((ncr) => <tr key={ncr.id}>
            <td className="code">{ncr.ncr_no}</td>
            <td>{ncr.lot_no}<small className="cell-sub">{ncr.item_code} · {ncr.item_name}</small></td>
            <td>{ncr.supplier_name ?? '—'}</td>
            <td>{ncr.severity}<small className="cell-sub">{ncr.disposition === 'RETURN_SUPPLIER' ? '退货供应商' : ncr.disposition === 'REWORK' ? '返工' : ncr.disposition === 'SCRAP' ? '报废' : ncr.disposition ?? '—'}</small></td>
            <td>{quantity(ncr.quantity)}</td>
            <td><span className={`status-pill status-${String(ncr.status).toLowerCase()}`}>{ncrStatusLabels[ncr.status] ?? ncr.status}</span></td>
            <td>{Number(ncr.capa_count ?? 0)}</td>
            <td><button className="table-action" onClick={() => setNcrForm({
              id: ncr.id, ncrNo: ncr.ncr_no, status: ncr.status, containment: ncr.containment ?? '', rootCause: ncr.root_cause ?? '',
              correctiveAction: ncr.corrective_action ?? '', preventiveAction: ncr.preventive_action ?? '',
              owner: ncr.owner ?? '', dueDate: ncr.due_date ? String(ncr.due_date).slice(0, 10) : '',
            })}>处理 / 查看 →</button></td>
          </tr>)}</tbody>
        </table></div> : <Empty text="暂无不合格报告" />}
      </section>
    </div>
    {ncrForm && <section className="panel form-panel" style={{ marginTop: 18 }}>
      <div className="panel-head">
        <div><h3>不合格处理 {ncrForm.ncrNo}</h3><p>遏制 → 根因分析 → 纠正 / 预防措施 → 效果验证 → 关闭；验证通过前不能关闭</p></div>
        <button type="button" className="table-action" onClick={() => setNcrForm(null)}>收起</button>
      </div>
      <form className="form-stack" onSubmit={saveNcr}>
        <Field label="遏制措施"><input value={ncrForm.containment} onChange={(e) => setNcrForm({ ...ncrForm, containment: e.target.value })} placeholder="隔离库存、标识并通知供应商" /></Field>
        <Field label="根因分析"><input value={ncrForm.rootCause} onChange={(e) => setNcrForm({ ...ncrForm, rootCause: e.target.value })} placeholder="人机料法环测分析结论" /></Field>
        <div className="form-row">
          <Field label="纠正措施"><input value={ncrForm.correctiveAction} onChange={(e) => setNcrForm({ ...ncrForm, correctiveAction: e.target.value })} /></Field>
          <Field label="预防措施"><input value={ncrForm.preventiveAction} onChange={(e) => setNcrForm({ ...ncrForm, preventiveAction: e.target.value })} /></Field>
        </div>
        <div className="form-row">
          <Field label="责任人"><input value={ncrForm.owner} onChange={(e) => setNcrForm({ ...ncrForm, owner: e.target.value })} /></Field>
          <Field label="计划完成日期"><input type="date" value={ncrForm.dueDate} onChange={(e) => setNcrForm({ ...ncrForm, dueDate: e.target.value })} /></Field>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button className="button primary" type="submit" disabled={ncrForm.status === 'CLOSED'}>保存处理进展 →</button>
          <button className="button" type="button" onClick={() => verifyNcr(ncrForm.id)}>效果验证</button>
          <button className="button" type="button" onClick={() => closeNcr(ncrForm.id)}>关闭不合格报告</button>
          <button className="button" type="button" onClick={() => createCapa(ncrForm.id, ncrForm.ncrNo)}>创建 CAPA</button>
        </div>
      </form>
    </section>}
    <section className="panel table-panel" style={{ marginTop: 18 }}>
      <div className="panel-head"><div><h3>纠正与预防措施（CAPA）</h3><p>{capas.length} 个 CAPA · 逾期 {overdueCapas} 个 · 行动项全部完成并验证有效后才能关闭</p></div></div>
      {capas.length ? <div className="table-wrap"><table>
        <thead><tr><th>CAPA 编号</th><th>类型</th><th>标题</th><th>关联 NCR</th><th>负责人 / 期限</th><th>行动项</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>{capas.map((capa) => <tr key={capa.id}>
          <td className="code">{capa.capa_no}</td>
          <td>{capa.capa_type === 'PREVENTIVE' ? '预防' : capa.capa_type === 'CORRECTIVE' ? '纠正' : capa.capa_type}</td>
          <td>{capa.title}<small className="cell-sub">{capa.effectiveness_check ?? ''}</small></td>
          <td>{capa.ncr_no ?? '—'}</td>
          <td>{capa.owner ?? '—'}<small className="cell-sub">{capa.due_date ? String(capa.due_date).slice(0, 10) : '无期限'}{capa.overdue ? ' · 已逾期' : ''}</small></td>
          <td>{Number(capa.completed_action_count)}/{Number(capa.action_count)} 完成
            {(capa.actions ?? []).map((action) => <div key={action.id} style={{ marginTop: 4 }}>
              {action.status === 'DONE' ? '✓' : '○'} {action.action_description}
              {action.status === 'DONE' ? <small className="cell-sub">证据：{action.evidence}</small> : !['VERIFIED', 'CLOSED'].includes(capa.status) && <button className="table-action" onClick={() => completeCapaAction(action.id)}>完成</button>}
            </div>)}
          </td>
          <td><span className={`status-pill ${capa.status === 'CLOSED' ? 'status-completed' : capa.status === 'VERIFIED' ? 'status-partial' : 'status-open'}`}>{capaStatusLabels[capa.status] ?? capa.status}</span></td>
          <td>
            {!['VERIFIED', 'CLOSED'].includes(capa.status) && <button className="table-action" onClick={() => addCapaAction(capa.id)}>添加行动项</button>}
            {capa.status !== 'CLOSED' && <button className="table-action" onClick={() => verifyCapa(capa.id)}>验证有效性</button>}
            {capa.status === 'VERIFIED' && <button className="table-action" onClick={() => closeCapa(capa.id)}>关闭</button>}
          </td>
        </tr>)}</tbody>
      </table></div> : <Empty text="暂无 CAPA" />}
    </section>
  </>;
}

function MrpPage({ run }) {
  const [runs, setRuns] = useState([]);
  const [pirs, setPirs] = useState([]);
  const [items, setItems] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [detail, setDetail] = useState(null);
  const [runForm, setRunForm] = useState({ horizonDays: '30', warehouseId: '' });
  const [pirForm, setPirForm] = useState({ itemId: '', warehouseId: '', quantity: '10', requirementDate: addDaysText(7), remark: '' });
  const loadRuns = async () => { const data = await api('/mrp/runs'); setRuns(data); return data; };
  const loadLookups = async () => {
    const [pirData, itemData, warehouseData] = await Promise.all([api('/mrp/pirs'), api('/masters/items'), api('/masters/warehouses')]);
    setPirs(pirData); setItems(itemData); setWarehouses(warehouseData);
  };
  const loadRunDetail = async (id) => { const data = await api(`/mrp/runs/${id}`); setDetail(data); };
  useEffect(() => {
    (async () => {
      const runData = await loadRuns();
      await loadLookups();
      if (runData.length) await loadRunDetail(runData[0].id);
    })().catch(() => {});
  }, []);
  const startRun = (event) => {
    event.preventDefault();
    const body = { horizonDays: Number(runForm.horizonDays) };
    if (runForm.warehouseId) body.warehouseId = Number(runForm.warehouseId);
    run(async () => {
      const result = await api('/mrp/runs', { method: 'POST', body });
      await loadRuns(); await loadRunDetail(result.id);
    }, 'MRP 运行完成，建议与例外已发布');
  };
  const createPir = (event) => {
    event.preventDefault();
    run(async () => {
      await api('/mrp/pirs', { method: 'POST', body: { itemId: Number(pirForm.itemId), warehouseId: Number(pirForm.warehouseId), quantity: Number(pirForm.quantity), requirementDate: pirForm.requirementDate, remark: pirForm.remark || undefined } });
      await loadLookups();
    }, '计划独立需求已创建');
  };
  const cancelPir = (id) => run(async () => { await api(`/mrp/pirs/${id}/cancel`, { method: 'POST' }); await loadLookups(); }, '计划独立需求已取消');
  const proposalAction = (id, action, message) => run(async () => {
    await api(`/mrp/proposals/${id}/${action}`, { method: 'POST' });
    await loadRuns(); await loadLookups(); await loadRunDetail(detail.id);
  }, message);
  const summary = detail?.summary ?? runs[0]?.summary ?? {};
  const exceptions = summary.exceptions ?? {};
  const proposals = detail?.proposals ?? [];
  const visibleTraces = (detail?.traces ?? []).filter((trace) => Number(trace.demand) > 0 || Number(trace.supply) > 0 || Number(trace.shortage) > 0 || Number(trace.planned_receipt) > 0).slice(0, 150);
  return <>
    <SectionTitle title="计划 / MRP" description="时段净需求计算、BOM 逐层展开、批量策略与提前期倒排、计划员确认与转单">
      <span className="counter-chip">{runs.length} 次运行</span>
    </SectionTitle>
    <div className="metric-grid">
      <Metric label="当前运行建议" value={summary.proposalCount ?? 0} detail={`采购申请 ${summary.purchaseProposalCount ?? 0} · 生产建议 ${summary.plannedOrderCount ?? 0}${Number(summary.infeasibleProposalCount) > 0 ? ` · 不可行 ${summary.infeasibleProposalCount}` : ''}`} icon="计" tone="blue" />
      <Metric label="例外消息" value={summary.exceptionCount ?? 0} detail={Object.keys(exceptions).length ? Object.entries(exceptions).map(([key, value]) => `${mrpExceptionLabels[key] ?? key} ${value}`).join(' · ') : '无例外'} icon="!" tone="amber" />
      <Metric label="开放独立需求" value={pirs.filter((pir) => pir.status === 'OPEN').length} detail={`共 ${pirs.length} 条 PIR`} icon="需" tone="green" />
      <Metric label="计划覆盖天数" value={detail?.horizon_start ? `${detail.horizon_start} ~ ${detail.horizon_end}` : '—'} detail={`算法版本 ${detail?.algorithm_version ?? 'MRP-1.0'}`} icon="期" tone="violet" />
    </div>
    <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>运行 MRP</h3><p>读取销售订单、PIR、库存、在途采购/生产、已确认建议与 BOM</p></div></div>
        <form className="form-stack" onSubmit={startRun}>
          <div className="form-row">
            <Field label="计划期天数"><input type="number" min="1" max="365" step="1" required value={runForm.horizonDays} onChange={(e) => setRunForm({ ...runForm, horizonDays: e.target.value })} /></Field>
            <Field label="仓库范围"><select value={runForm.warehouseId} onChange={(e) => setRunForm({ ...runForm, warehouseId: e.target.value })}><option value="">全部仓库</option>{warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} · {warehouse.name}</option>)}</select></Field>
          </div>
          <div className="info-note"><span>ⓘ</span>MRP 只生成建议，不直接写库存或凭证；采购建议转采购申请→采购订单，生产建议转生产订单，后续仍按正常流程执行与过账。</div>
          <button className="button primary" type="submit">运行 MRP <span>→</span></button>
        </form>
        <h3 className="section-heading">新建计划独立需求（PIR）</h3>
        <form className="form-stack" onSubmit={createPir}>
          <div className="form-row">
            <Field label="物料"><Select value={pirForm.itemId} onChange={(e) => setPirForm({ ...pirForm, itemId: e.target.value })} options={items.map((item) => [item.id, `${item.code} · ${item.name}`])} /></Field>
            <Field label="需求仓库"><Select value={pirForm.warehouseId} onChange={(e) => setPirForm({ ...pirForm, warehouseId: e.target.value })} options={warehouses.map((warehouse) => [warehouse.id, `${warehouse.code} · ${warehouse.name}`])} /></Field>
          </div>
          <div className="form-row">
            <Field label="需求数量"><input type="number" min="0.001" step="0.001" required value={pirForm.quantity} onChange={(e) => setPirForm({ ...pirForm, quantity: e.target.value })} /></Field>
            <Field label="需求日期"><input type="date" required value={pirForm.requirementDate} onChange={(e) => setPirForm({ ...pirForm, requirementDate: e.target.value })} /></Field>
          </div>
          <Field label="备注"><input maxLength="200" value={pirForm.remark} onChange={(e) => setPirForm({ ...pirForm, remark: e.target.value })} placeholder="例如 月度销售预测" /></Field>
          <button className="button" type="submit">创建独立需求</button>
        </form>
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>运行历史</h3><p>每次运行保存输入哈希、算法版本、建议和按日时间桶轨迹</p></div></div>
        {runs.length ? <div className="table-wrap"><table>
          <thead><tr><th>运行编号</th><th>计划期</th><th>建议数</th><th>例外</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>{runs.map((item) => <tr key={item.id}>
            <td className="code">{item.run_no}<small className="cell-sub">{String(item.input_hash).slice(0, 12)}…</small></td>
            <td>{item.horizon_start} ~ {item.horizon_end}</td>
            <td>{item.summary?.proposalCount ?? 0}</td>
            <td>{item.summary?.exceptionCount ?? 0}</td>
            <td><Status value={item.status === 'COMPLETED' ? 'COMPLETED' : item.status} dicts={{}} /></td>
            <td><button className="table-action" onClick={() => loadRunDetail(item.id)}>查看 →</button></td>
          </tr>)}</tbody>
        </table></div> : <Empty text="尚未运行 MRP" />}
        <h3 className="section-heading">计划独立需求</h3>
        {pirs.length ? <div className="table-wrap"><table>
          <thead><tr><th>物料</th><th>仓库</th><th>数量</th><th>需求日期</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>{pirs.map((pir) => <tr key={pir.id}>
            <td>{pir.item_code} · {pir.item_name}</td><td>{pir.warehouse_code}</td><td>{quantity(pir.quantity)}</td><td>{pir.requirement_date}</td>
            <td>{pir.status === 'OPEN' ? '开放' : '已取消'}</td>
            <td>{pir.status === 'OPEN' ? <button className="table-action" onClick={() => cancelPir(pir.id)}>取消 →</button> : '—'}</td>
          </tr>)}</tbody>
        </table></div> : <Empty text="暂无独立需求" />}
      </section>
    </div>
    <section className="panel table-panel" style={{ marginTop: 18 }}>
      <div className="panel-head">
        <div><h3>MRP 运行详情</h3><p>{detail ? `${detail.run_no} · ${detail.horizon_start} ~ ${detail.horizon_end} · ${detail.summary?.itemCount ?? 0} 个物料仓库范围 · 输入哈希 ${String(detail.input_hash).slice(0, 16)}…` : '选择一次运行查看建议与净算轨迹'}</p></div>
        {detail && <span className="live-badge"><i /> {detail.status}</span>}
      </div>
      {detail ? <>
        <div className="table-wrap"><table>
          <thead><tr><th>建议类型</th><th>物料</th><th>数量</th><th>下达日期</th><th>到货日期</th><th>状态</th><th>例外</th><th>说明</th><th>操作</th></tr></thead>
          <tbody>{proposals.map((proposal) => <tr key={proposal.id}>
            <td>{mrpTypeLabels[proposal.proposal_type] ?? proposal.proposal_type}</td>
            <td>{proposal.item_code}<small className="cell-sub">{proposal.item_name} · {proposal.warehouse_code}</small></td>
            <td className="strong">{quantity(proposal.quantity)} {proposal.unit}</td>
            <td>{proposal.release_date}</td><td>{proposal.receipt_date}</td>
            <td><span className={`status-pill status-${String(proposal.status).toLowerCase()}`}>{mrpStatusLabels[proposal.status] ?? proposal.status}</span>{Number(proposal.feasible_flag) === 0 && <span className="status-pill status-cancelled" style={{ marginLeft: 6 }} title="下达日早于计划期起始日，未计入预计可用量">不可行</span>}</td>
            <td>{proposal.exception_code ? <span className="event-chip">{mrpExceptionLabels[proposal.exception_code] ?? proposal.exception_code}</span> : '—'}</td>
            <td>{proposal.reason}</td>
            <td>
              {Number(proposal.feasible_flag) === 0 ? <span className="muted">不可行，需调整日期后重跑</span> : <>
                {proposal.status === 'PROPOSED' && <button className="table-action" onClick={() => proposalAction(proposal.id, 'firm', '建议已确认冻结，后续运行将作为供应')}>确认</button>}
                {proposal.status === 'FIRMED' && <button className="table-action" onClick={() => proposalAction(proposal.id, 'unfirm', '已取消确认')}>取消确认</button>}
                {['PROPOSED', 'FIRMED'].includes(proposal.status) && <button className="table-action" onClick={() => proposalAction(proposal.id, 'convert', proposal.proposal_type === 'PURCHASE_REQUISITION' ? '建议已转为采购申请' : '建议已转为生产订单')}>转单 →</button>}
                {proposal.status === 'CONVERTED' && <span className="muted">已转 {mrpTypeLabels[proposal.converted_document_type] ?? proposal.converted_document_type} #{proposal.converted_document_id}</span>}
                {['OBSOLETE', 'CANCELLED'].includes(proposal.status) && <span className="muted">—</span>}
              </>}
            </td>
          </tr>)}</tbody>
        </table></div>
        {proposals.length === 0 && <Empty text="本次运行未产生建议" />}
        <h3 className="section-heading">时段净需求轨迹（非零时间桶）</h3>
        {visibleTraces.length ? <div className="table-wrap"><table>
          <thead><tr><th>物料</th><th>日期</th><th>毛需求</th><th>计划供应</th><th>扣需求前可用</th><th>计划入库</th><th>预计可用</th><th>净缺口</th></tr></thead>
          <tbody>{visibleTraces.map((trace) => <tr key={trace.id}>
            <td>{trace.item_code} · {trace.item_name}</td><td>{trace.bucket_date}</td>
            <td>{quantity(trace.demand)}</td><td>{quantity(trace.supply)}</td><td>{quantity(trace.available_before)}</td>
            <td>{Number(trace.planned_receipt) > 0 ? <b>{quantity(trace.planned_receipt)}</b> : quantity(0)}</td>
            <td>{quantity(trace.projected_available)}</td>
            <td>{Number(trace.shortage) > 0 ? <span className="status-pill status-cancelled">{quantity(trace.shortage)}</span> : quantity(0)}</td>
          </tr>)}</tbody>
        </table></div> : <Empty text="暂无轨迹" />}
        <p className="muted">输入元素快照共 {detail.elements?.length ?? 0} 条（含质检/冻结等排除原因，可通过运行详情 API 查看）；非零时间桶显示前 {visibleTraces.length} 条。</p>
      </> : <Empty text="选择运行查看详情" />}
    </section>
  </>;
}

function ProcurementPage({ run }) {
  const [requisitions, setRequisitions] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [items, setItems] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [supplierId, setSupplierId] = useState('');
  const [convertQty, setConvertQty] = useState('');
  const [form, setForm] = useState({ itemId: '', warehouseId: '', quantity: '1', requiredDate: addDaysText(3), estimatedPrice: '' });
  const load = async () => {
    const [reqData, supplierData, itemData, warehouseData] = await Promise.all([
      api('/procurement/requisitions'), api('/masters/suppliers'), api('/masters/items'), api('/masters/warehouses'),
    ]);
    setRequisitions(reqData); setSuppliers(supplierData); setItems(itemData); setWarehouses(warehouseData);
    setSupplierId((current) => current || (supplierData[0] ? String(supplierData[0].id) : ''));
  };
  useEffect(() => { load().catch(() => {}); }, []);
  const create = (event) => {
    event.preventDefault();
    const body = { itemId: Number(form.itemId), warehouseId: Number(form.warehouseId), quantity: Number(form.quantity), requiredDate: form.requiredDate };
    if (form.estimatedPrice !== '') body.estimatedPrice = Number(form.estimatedPrice);
    run(async () => { await api('/procurement/requisitions', { method: 'POST', body }); await load(); }, '采购申请已创建');
  };
  const convert = (id) => {
    if (!supplierId) { window.alert('请先选择转单供应商'); return; }
    const body = { supplierId: Number(supplierId) };
    if (convertQty !== '') body.quantity = Number(convertQty);
    run(async () => { await api(`/procurement/requisitions/${id}/convert`, { method: 'POST', body }); await load(); }, '采购申请已转为采购订单，请到采购订单页面收货与开票');
  };
  const approve = (id) => run(async () => { await api(`/procurement/requisitions/${id}/approve`, { method: 'POST', body: { approvedBy: '采购主管' } }); await load(); }, '采购申请已审批通过');
  const reject = (id) => {
    const reason = window.prompt('请输入驳回原因', '预算不足或需求不明确');
    if (reason === null) return;
    run(async () => { await api(`/procurement/requisitions/${id}/reject`, { method: 'POST', body: { reason } }); await load(); }, '采购申请已驳回并取消');
  };
  return <>
    <SectionTitle title="采购申请" description="MRP 采购建议与手工请购统一管理，审批通过后可整单或分批转为采购订单">
      <span className="counter-chip">{requisitions.filter((requisition) => requisition.approval_status === 'PENDING' && requisition.status !== 'CANCELLED').length} 笔待审批</span>
    </SectionTitle>
    <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>新建采购申请</h3><p>手工请购需填写需求日期与估算单价</p></div></div>
        <form className="form-stack" onSubmit={create}>
          <Field label="物料"><Select value={form.itemId} onChange={(e) => setForm({ ...form, itemId: e.target.value })} options={items.map((item) => [item.id, `${item.code} · ${item.name}`])} /></Field>
          <Field label="收货仓库"><Select value={form.warehouseId} onChange={(e) => setForm({ ...form, warehouseId: e.target.value })} options={warehouses.map((warehouse) => [warehouse.id, `${warehouse.code} · ${warehouse.name}`])} /></Field>
          <div className="form-row">
            <Field label="申请数量"><input type="number" min="0.001" step="0.001" required value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} /></Field>
            <Field label="需求日期"><input type="date" required value={form.requiredDate} onChange={(e) => setForm({ ...form, requiredDate: e.target.value })} /></Field>
          </div>
          <Field label="估算单价（元，可留空取物料标准成本）"><input type="number" min="0" step="0.01" value={form.estimatedPrice} onChange={(e) => setForm({ ...form, estimatedPrice: e.target.value })} /></Field>
          <div className="info-note"><span>ⓘ</span>MRP 运行产生的采购建议转单后会自动生成本页申请，并保留计划运行与建议来源引用。</div>
          <button className="button primary" type="submit">创建采购申请 <span>→</span></button>
        </form>
      </section>
      <section className="panel table-panel">
        <div className="panel-head">
          <div><h3>采购申请列表</h3><p>{requisitions.length} 笔申请 · 转单时使用上方选择的默认供应商</p></div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="muted">转单供应商</span>
            <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              {suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.code} · {supplier.name}</option>)}
            </select>
            <input type="number" min="0.001" step="0.001" style={{ width: 92 }} value={convertQty} onChange={(e) => setConvertQty(e.target.value)} placeholder="转单数量" title="留空表示转剩余全部数量" />
          </div>
        </div>
        {requisitions.length ? <div className="table-wrap"><table>
          <thead><tr><th>申请编号</th><th>物料</th><th>仓库</th><th>数量 / 剩余</th><th>估算单价</th><th>需求日期</th><th>来源</th><th>审批</th><th>状态</th><th>已转采购单</th><th>操作</th></tr></thead>
          <tbody>{requisitions.map((requisition) => <tr key={requisition.id}>
            <td className="code">{requisition.pr_no}</td>
            <td>{requisition.item_code}<small className="cell-sub">{requisition.item_name}</small></td>
            <td>{requisition.warehouse_code}</td>
            <td>{quantity(requisition.quantity)} {requisition.unit}<small className="cell-sub">剩余 {quantity(requisition.remaining_quantity)} · 已转 {Number(requisition.conversion_count)} 次</small></td>
            <td>{money(Number(requisition.estimated_price_cents) / 100)}</td>
            <td>{requisition.required_date}</td>
            <td>{requisition.source_type === 'MRP' ? `MRP ${requisition.source_run_no ?? ''}` : '手工申请'}</td>
            <td><span className={`status-pill ${requisition.approval_status === 'APPROVED' ? 'status-completed' : requisition.approval_status === 'REJECTED' ? 'status-cancelled' : 'status-partial'}`}>{approvalStatusLabels[requisition.approval_status] ?? requisition.approval_status}</span>{requisition.reject_reason && <small className="cell-sub">{requisition.reject_reason}</small>}</td>
            <td><span className={`status-pill status-${String(requisition.status).toLowerCase()}`}>{requisitionStatusLabels[requisition.status] ?? requisition.status}</span></td>
            <td>{requisition.converted_po_no ?? '—'}</td>
            <td>
              {requisition.approval_status === 'PENDING' && requisition.status !== 'CANCELLED' && <>
                <button className="table-action" onClick={() => approve(requisition.id)}>审批通过 →</button>
                <button className="table-action" onClick={() => reject(requisition.id)}>驳回</button>
              </>}
              {requisition.approval_status === 'APPROVED' && ['OPEN', 'PARTIAL'].includes(requisition.status) && <button className="table-action" onClick={() => convert(requisition.id)}>转采购订单 →</button>}
              {requisition.status === 'CONVERTED' && <span className="muted">已全部转换</span>}
            </td>
          </tr>)}</tbody>
        </table></div> : <Empty text="暂无采购申请" />}
      </section>
    </div>
  </>;
}


function PurchasingPage({ run }) {
  const [invoices, setInvoices] = useState([]);
  const [holds, setHolds] = useState([]);
  const [rfqs, setRfqs] = useState([]);
  const [contracts, setContracts] = useState([]);
  const [orders, setOrders] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [items, setItems] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [poLines, setPoLines] = useState([]);
  const [invoiceForm, setInvoiceForm] = useState({ purchaseOrderId: '', supplierInvoiceNo: '', invoiceDate: addDaysText(0), taxRate: '13', taxCode: '', unitPriceOverride: '' });
  const [lineTaxCodes, setLineTaxCodes] = useState({});
  const [rfqForm, setRfqForm] = useState({ itemId: '', warehouseId: '', quantity: '10', requiredDate: addDaysText(7), remark: '' });
  const [quoteForm, setQuoteForm] = useState({ rfqId: '', supplierId: '', unitPrice: '', leadTimeDays: '7' });
  const [contractForm, setContractForm] = useState({ supplierId: '', startDate: addDaysText(0), endDate: addDaysText(90), itemId: '', unitPrice: '', maxQuantity: '100', remark: '' });
  const [callForm, setCallForm] = useState({ contractId: '', warehouseId: '', quantity: '1' });
  const load = async () => {
    const [inv, hold, rfq, ctr, po, sup, item, wh] = await Promise.all([
      api('/purchasing/invoices'), api('/purchasing/invoice-holds'), api('/purchasing/rfqs'), api('/purchasing/contracts'),
      api('/orders/purchase'), api('/masters/suppliers'), api('/masters/items'), api('/masters/warehouses'),
    ]);
    setInvoices(inv); setHolds(hold); setRfqs(rfq); setContracts(ctr); setOrders(po); setSuppliers(sup); setItems(item); setWarehouses(wh);
    setQuoteForm((current) => ({ ...current, rfqId: current.rfqId || (rfq.find((r) => r.status === 'OPEN')?.id ?? ''), supplierId: current.supplierId || (sup[0] ? String(sup[0].id) : '') }));
    setCallForm((current) => ({ ...current, contractId: current.contractId || (ctr.find((c) => c.status === 'ACTIVE')?.id ?? ''), warehouseId: current.warehouseId || (wh[0] ? String(wh[0].id) : '') }));
    setInvoiceForm((current) => ({ ...current, purchaseOrderId: current.purchaseOrderId || (po[0] ? String(po[0].id) : '') }));
  };
  useEffect(() => { load().catch(() => {}); }, []);
  const loadPoLines = async (orderId) => {
    if (!orderId) { setPoLines([]); return; }
    const data = await api(`/orders/purchase/${orderId}/lines`);
    setPoLines(data.lines ?? []);
  };
  useEffect(() => { loadPoLines(invoiceForm.purchaseOrderId).catch(() => setPoLines([])); }, [invoiceForm.purchaseOrderId]);
  const submitInvoice = (event) => {
    event.preventDefault();
    if (!invoiceForm.purchaseOrderId) { window.alert('请选择采购订单'); return; }
    const body = { purchaseOrderId: Number(invoiceForm.purchaseOrderId), taxRate: Number(invoiceForm.taxRate || 0) };
    if (invoiceForm.taxCode.trim()) body.taxCode = invoiceForm.taxCode.trim().toUpperCase();
    if (invoiceForm.supplierInvoiceNo.trim()) body.supplierInvoiceNo = invoiceForm.supplierInvoiceNo.trim();
    if (invoiceForm.invoiceDate) body.invoiceDate = invoiceForm.invoiceDate;
    const hasLineTax = Object.values(lineTaxCodes).some((code) => String(code ?? '').trim() !== '');
    if (invoiceForm.unitPriceOverride !== '' || hasLineTax) {
      const targetLines = poLines.filter((line) => Number(line.invoicable_quantity) > 0);
      if (!targetLines.length) { window.alert('该订单没有已收货未开票数量'); return; }
      body.lines = targetLines.map((line) => {
        const entry = { lineId: Number(line.id), quantity: Number(line.invoicable_quantity) };
        if (invoiceForm.unitPriceOverride !== '') entry.unitPrice = Number(invoiceForm.unitPriceOverride);
        const lineTax = String(lineTaxCodes[line.id] ?? '').trim().toUpperCase();
        if (lineTax) entry.taxCode = lineTax;
        return entry;
      });
    }
    run(async () => {
      await api('/purchasing/invoices', { method: 'POST', body });
      await load(); await loadPoLines(invoiceForm.purchaseOrderId);
      setInvoiceForm((current) => ({ ...current, supplierInvoiceNo: '', unitPriceOverride: '' }));
    }, '采购发票已提交：容差内直接过账，超容差进入冻结队列');
  };
  const approveHold = (holdId) => run(async () => { await api(`/purchasing/invoice-holds/${holdId}/approve`, { method: 'POST', body: { approvedBy: '采购总监', note: '超容差价格审批通过' } }); await load(); }, '冻结发票已批准并正式过账');
  const rejectHold = (holdId) => {
    const reason = window.prompt('请输入驳回原因', '价格超容差且未获批准，退回供应商重开');
    if (reason === null) return;
    run(async () => { await api(`/purchasing/invoice-holds/${holdId}/reject`, { method: 'POST', body: { reason } }); await load(); }, '冻结发票已驳回');
  };
  const submitRfq = (event) => {
    event.preventDefault();
    run(async () => { await api('/purchasing/rfqs', { method: 'POST', body: { itemId: Number(rfqForm.itemId), warehouseId: Number(rfqForm.warehouseId), quantity: Number(rfqForm.quantity), requiredDate: rfqForm.requiredDate, remark: rfqForm.remark || undefined } }); await load(); }, '询价单已创建');
  };
  const submitQuote = (event) => {
    event.preventDefault();
    if (!quoteForm.rfqId) { window.alert('请先选择询价单'); return; }
    run(async () => { await api(`/purchasing/rfqs/${quoteForm.rfqId}/quotes`, { method: 'POST', body: { supplierId: Number(quoteForm.supplierId), unitPrice: Number(quoteForm.unitPrice), leadTimeDays: Number(quoteForm.leadTimeDays || 0) } }); await load(); }, '供应商报价已登记');
  };
  const award = (rfqId, quoteId, createOrder) => run(async () => { await api(`/purchasing/rfqs/${rfqId}/award`, { method: 'POST', body: { quoteId: Number(quoteId), createOrder, reason: createOrder ? '价格与交期综合最优，直接生成采购订单' : '选定中标供应商' } }); await load(); }, createOrder ? '报价已授标并生成采购订单' : '报价已授标');
  const submitContract = (event) => {
    event.preventDefault();
    run(async () => { await api('/purchasing/contracts', { method: 'POST', body: { supplierId: Number(contractForm.supplierId), startDate: contractForm.startDate, endDate: contractForm.endDate, remark: contractForm.remark || undefined, lines: [{ itemId: Number(contractForm.itemId), unitPrice: Number(contractForm.unitPrice), maxQuantity: Number(contractForm.maxQuantity) }] } }); await load(); }, '采购合同已创建');
  };
  const callContract = (event) => {
    event.preventDefault();
    const contract = contracts.find((item) => Number(item.id) === Number(callForm.contractId));
    const line = contract?.lines?.find((item) => Number(item.remaining_quantity) > 0);
    if (!contract || !line) { window.alert('请选择存在剩余可调用数量的合同'); return; }
    run(async () => { await api(`/purchasing/contracts/${contract.id}/orders`, { method: 'POST', body: { warehouseId: Number(callForm.warehouseId), lines: [{ contractLineId: Number(line.id), quantity: Number(callForm.quantity) }] } }); await load(); }, '已按合同生成采购订单并扣减合同可用量');
  };
  const frozenCount = holds.filter((hold) => hold.status === 'FROZEN').length;
  const openRfqCount = rfqs.filter((rfq) => rfq.status === 'OPEN').length;
  const activeContracts = contracts.filter((contract) => contract.status === 'ACTIVE').length;
  return <>
    <SectionTitle title="采购协同" description="三单匹配发票与容差冻结审批、询报价授标、采购合同调用与订单生成" />
    <div className="metric-grid">
      <Metric label="已过账采购发票" value={invoices.length} detail={`冻结待审批 ${frozenCount} 张`} icon="票" tone="blue" />
      <Metric label="冻结待审批发票" value={frozenCount} detail="超容差需主管审批" icon="冻" tone="amber" />
      <Metric label="开放询价单" value={openRfqCount} detail={`共 ${rfqs.length} 张询价单`} icon="询" tone="green" />
      <Metric label="生效采购合同" value={activeContracts} detail={`共 ${contracts.length} 份合同`} icon="约" tone="violet" />
    </div>
    <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>采购发票（三单匹配）</h3><p>按已收货未开票数量开票；超容差自动冻结待审批</p></div></div>
        <form className="form-stack" onSubmit={submitInvoice}>
          <Field label="采购订单"><Select value={invoiceForm.purchaseOrderId} onChange={(e) => setInvoiceForm({ ...invoiceForm, purchaseOrderId: e.target.value })} options={orders.map((order) => [order.id, `${order.order_no} · ${order.supplier_name} · ${order.status}`])} /></Field>
          {poLines.length > 0 && <div className="info-note" style={{ display: 'block' }}>
            {poLines.map((line) => <div key={line.id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span>{line.item_code} · {line.item_name}：已收 {quantity(line.received_quantity)}，可开票 {quantity(line.invoicable_quantity)}，订单单价 {money(Number(line.unit_price_cents) / 100)}</span>
              <input style={{ width: 130 }} placeholder="行税码（可空）" maxLength="32" value={lineTaxCodes[line.id] ?? ''} onChange={(e) => setLineTaxCodes({ ...lineTaxCodes, [line.id]: e.target.value.toUpperCase() })} />
            </div>)}
          </div>}
          <div className="form-row">
            <Field label="供应商发票号（留空自动生成）"><input maxLength="64" value={invoiceForm.supplierInvoiceNo} onChange={(e) => setInvoiceForm({ ...invoiceForm, supplierInvoiceNo: e.target.value })} placeholder="例如 SINV-20260001" /></Field>
            <Field label="发票日期"><input type="date" value={invoiceForm.invoiceDate} onChange={(e) => setInvoiceForm({ ...invoiceForm, invoiceDate: e.target.value })} /></Field>
          </div>
          <div className="form-row">
            <Field label="税率（%）"><input type="number" min="0" max="100" step="0.01" value={invoiceForm.taxRate} onChange={(e) => setInvoiceForm({ ...invoiceForm, taxRate: e.target.value })} /></Field>
            <Field label="默认税码（可空，如 INPUT13）"><input maxLength="32" value={invoiceForm.taxCode} onChange={(e) => setInvoiceForm({ ...invoiceForm, taxCode: e.target.value.toUpperCase() })} /></Field>
            <Field label="覆盖单价（元，留空按订单价）"><input type="number" min="0" step="0.01" value={invoiceForm.unitPriceOverride} onChange={(e) => setInvoiceForm({ ...invoiceForm, unitPriceOverride: e.target.value })} /></Field>
          </div>
          <div className="info-note"><span>ⓘ</span>默认容差 2%（可用请求参数 tolerancePercent 覆盖）。超容差发票不生成凭证与应付，进入冻结队列；批准后按冻结数据正式过账，驳回后可重新提交。</div>
          <button className="button primary" type="submit">提交采购发票 <span>→</span></button>
        </form>
        <h3 className="section-heading">冻结 / 已处理发票队列</h3>
        {holds.length ? <div className="table-wrap"><table>
          <thead><tr><th>冻结号</th><th>供应商 / 发票号</th><th>金额 / 价差</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>{holds.map((hold) => <tr key={hold.id}>
            <td className="code">{hold.hold_no}<small className="cell-sub">{hold.order_no}</small></td>
            <td>{hold.supplier_name}<small className="cell-sub">{hold.supplier_invoice_no}</small></td>
            <td>{money(Number(hold.amount_cents) / 100)}<small className="cell-sub">价差 {money(Number(hold.price_variance_cents) / 100)}</small></td>
            <td><span className={`status-pill ${hold.status === 'FROZEN' ? 'status-partial' : hold.status === 'APPROVED' ? 'status-completed' : 'status-cancelled'}`}>{holdStatusLabels[hold.status] ?? hold.status}</span><small className="cell-sub">{hold.freeze_reason}</small></td>
            <td>{hold.status === 'FROZEN' ? <><button className="table-action" onClick={() => approveHold(hold.id)}>批准过账 →</button><button className="table-action" onClick={() => rejectHold(hold.id)}>驳回</button></> : <span className="muted">已处理</span>}</td>
          </tr>)}</tbody>
        </table></div> : <p className="muted">暂无冻结发票</p>}
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>已过账采购发票</h3><p>{invoices.length} 张发票 · 含税额、价差与凭证</p></div></div>
        {invoices.length ? <div className="table-wrap"><table>
          <thead><tr><th>发票号</th><th>供应商</th><th>采购订单</th><th>日期</th><th>小计 / 税额 / 价差</th><th>价税合计</th><th>凭证</th></tr></thead>
          <tbody>{invoices.map((invoice) => <tr key={invoice.id}>
            <td className="code">{invoice.invoice_no}<small className="cell-sub">{invoice.supplier_invoice_no}</small></td>
            <td>{invoice.supplier_name}</td><td>{invoice.order_no}</td><td>{String(invoice.invoice_date).slice(0, 10)}</td>
            <td>{money(Number(invoice.subtotal_cents) / 100)}<small className="cell-sub">税 {money(Number(invoice.tax_amount_cents) / 100)} · 价差 {money(Number(invoice.price_variance_cents) / 100)}</small></td>
            <td className="strong">{money(Number(invoice.amount_cents) / 100)}</td><td className="code">{invoice.voucher_no}</td>
          </tr>)}</tbody>
        </table></div> : <Empty text="暂无采购发票" />}
      </section>
    </div>
    <div className="dashboard-columns" style={{ marginTop: 18 }}>
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>询报价 RFQ</h3><p>询价 → 多供应商报价 → 授标并可直接生成采购订单</p></div></div>
        <form className="form-stack" onSubmit={submitRfq}>
          <div className="form-row">
            <Field label="物料"><Select value={rfqForm.itemId} onChange={(e) => setRfqForm({ ...rfqForm, itemId: e.target.value })} options={items.map((item) => [item.id, `${item.code} · ${item.name}`])} /></Field>
            <Field label="仓库"><Select value={rfqForm.warehouseId} onChange={(e) => setRfqForm({ ...rfqForm, warehouseId: e.target.value })} options={warehouses.map((warehouse) => [warehouse.id, `${warehouse.code} · ${warehouse.name}`])} /></Field>
          </div>
          <div className="form-row">
            <Field label="数量"><input type="number" min="0.001" step="0.001" required value={rfqForm.quantity} onChange={(e) => setRfqForm({ ...rfqForm, quantity: e.target.value })} /></Field>
            <Field label="需求日期"><input type="date" required value={rfqForm.requiredDate} onChange={(e) => setRfqForm({ ...rfqForm, requiredDate: e.target.value })} /></Field>
          </div>
          <Field label="备注"><input maxLength="200" value={rfqForm.remark} onChange={(e) => setRfqForm({ ...rfqForm, remark: e.target.value })} /></Field>
          <button className="button" type="submit">创建询价单</button>
        </form>
        <h3 className="section-heading">登记供应商报价</h3>
        <form className="form-stack" onSubmit={submitQuote}>
          <Field label="询价单"><Select value={quoteForm.rfqId} onChange={(e) => setQuoteForm({ ...quoteForm, rfqId: e.target.value })} options={rfqs.filter((rfq) => rfq.status === 'OPEN').map((rfq) => [rfq.id, `${rfq.rfq_no} · ${rfq.item_name} × ${quantity(rfq.quantity)}`])} /></Field>
          <div className="form-row">
            <Field label="供应商"><Select value={quoteForm.supplierId} onChange={(e) => setQuoteForm({ ...quoteForm, supplierId: e.target.value })} options={suppliers.map((supplier) => [supplier.id, `${supplier.code} · ${supplier.name}`])} /></Field>
            <Field label="报价单价（元）"><input type="number" min="0" step="0.01" required value={quoteForm.unitPrice} onChange={(e) => setQuoteForm({ ...quoteForm, unitPrice: e.target.value })} /></Field>
          </div>
          <div className="form-row">
            <Field label="交期（天）"><input type="number" min="0" step="1" value={quoteForm.leadTimeDays} onChange={(e) => setQuoteForm({ ...quoteForm, leadTimeDays: e.target.value })} /></Field>
          </div>
          <button className="button" type="submit">登记报价</button>
        </form>
        <h3 className="section-heading">询价单与报价</h3>
        {rfqs.length ? <div className="table-wrap"><table>
          <thead><tr><th>询价单</th><th>物料 / 数量</th><th>需求日</th><th>状态</th><th>报价</th></tr></thead>
          <tbody>{rfqs.map((rfq) => <tr key={rfq.id}>
            <td className="code">{rfq.rfq_no}<small className="cell-sub">{rfq.remark ?? ''}</small></td>
            <td>{rfq.item_code} · {rfq.item_name}<small className="cell-sub">{quantity(rfq.quantity)} {rfq.unit} · {rfq.warehouse_name}</small></td>
            <td>{String(rfq.required_date).slice(0, 10)}</td>
            <td><span className={`status-pill ${rfq.status === 'OPEN' ? 'status-partial' : 'status-completed'}`}>{rfq.status === 'OPEN' ? '询价中' : '已授标'}</span>{rfq.purchase_order_id && <small className="cell-sub">已生成 PO #{rfq.purchase_order_id}</small>}</td>
            <td>{(rfq.quotes ?? []).length ? (rfq.quotes ?? []).map((quote) => <div key={quote.id} style={{ marginBottom: 4 }}>
              {quote.supplier_name} · {money(Number(quote.unit_price_cents) / 100)} · {Number(quote.lead_time_days)} 天 <span className={`status-pill ${quote.status === 'AWARDED' ? 'status-completed' : quote.status === 'REJECTED' ? 'status-cancelled' : 'status-open'}`}>{quoteStatusLabels[quote.status] ?? quote.status}</span>
              {rfq.status === 'OPEN' && quote.status === 'SUBMITTED' && <><button className="table-action" onClick={() => award(rfq.id, quote.id, true)}>授标并下单 →</button><button className="table-action" onClick={() => award(rfq.id, quote.id, false)}>仅授标</button></>}
            </div>) : <span className="muted">暂无报价</span>}</td>
          </tr>)}</tbody>
        </table></div> : <p className="muted">暂无询价单</p>}
      </section>
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>采购合同与调用</h3><p>合同有效期内按剩余可调用数量生成采购订单</p></div></div>
        <form className="form-stack" onSubmit={submitContract}>
          <div className="form-row">
            <Field label="供应商"><Select value={contractForm.supplierId} onChange={(e) => setContractForm({ ...contractForm, supplierId: e.target.value })} options={suppliers.map((supplier) => [supplier.id, `${supplier.code} · ${supplier.name}`])} /></Field>
            <Field label="物料"><Select value={contractForm.itemId} onChange={(e) => setContractForm({ ...contractForm, itemId: e.target.value })} options={items.map((item) => [item.id, `${item.code} · ${item.name}`])} /></Field>
          </div>
          <div className="form-row">
            <Field label="生效日期"><input type="date" required value={contractForm.startDate} onChange={(e) => setContractForm({ ...contractForm, startDate: e.target.value })} /></Field>
            <Field label="失效日期"><input type="date" required value={contractForm.endDate} onChange={(e) => setContractForm({ ...contractForm, endDate: e.target.value })} /></Field>
          </div>
          <div className="form-row">
            <Field label="合同单价（元）"><input type="number" min="0" step="0.01" required value={contractForm.unitPrice} onChange={(e) => setContractForm({ ...contractForm, unitPrice: e.target.value })} /></Field>
            <Field label="最大可调用数量"><input type="number" min="0.001" step="0.001" required value={contractForm.maxQuantity} onChange={(e) => setContractForm({ ...contractForm, maxQuantity: e.target.value })} /></Field>
          </div>
          <Field label="备注"><input maxLength="200" value={contractForm.remark} onChange={(e) => setContractForm({ ...contractForm, remark: e.target.value })} /></Field>
          <button className="button" type="submit">创建采购合同</button>
        </form>
        <h3 className="section-heading">按合同下单</h3>
        <form className="form-stack" onSubmit={callContract}>
          <Field label="采购合同"><Select value={callForm.contractId} onChange={(e) => setCallForm({ ...callForm, contractId: e.target.value })} options={contracts.map((contract) => [contract.id, `${contract.contract_no} · ${contract.supplier_name} · ${contract.status}`])} /></Field>
          <div className="form-row">
            <Field label="收货仓库"><Select value={callForm.warehouseId} onChange={(e) => setCallForm({ ...callForm, warehouseId: e.target.value })} options={warehouses.map((warehouse) => [warehouse.id, `${warehouse.code} · ${warehouse.name}`])} /></Field>
            <Field label="调用数量"><input type="number" min="0.001" step="0.001" required value={callForm.quantity} onChange={(e) => setCallForm({ ...callForm, quantity: e.target.value })} /></Field>
          </div>
          <button className="button" type="submit">生成采购订单 →</button>
        </form>
        <h3 className="section-heading">合同清单</h3>
        {contracts.length ? <div className="table-wrap"><table>
          <thead><tr><th>合同号</th><th>供应商</th><th>有效期</th><th>金额 / 状态</th><th>合同行剩余</th></tr></thead>
          <tbody>{contracts.map((contract) => <tr key={contract.id}>
            <td className="code">{contract.contract_no}</td><td>{contract.supplier_name}</td>
            <td>{String(contract.start_date).slice(0, 10)} ~ {String(contract.end_date).slice(0, 10)}</td>
            <td>{money(Number(contract.total_amount_cents) / 100)}<small className="cell-sub">已调用 {money(Number(contract.called_amount_cents) / 100)} · {contract.status === 'ACTIVE' ? '生效' : contract.status === 'EXHAUSTED' ? '已执行完' : contract.status}</small></td>
            <td>{(contract.lines ?? []).map((line) => <div key={line.id}>{line.item_code}：{quantity(line.called_quantity)} / {quantity(line.max_quantity)}（剩 {quantity(line.remaining_quantity)}）</div>)}</td>
          </tr>)}</tbody>
        </table></div> : <p className="muted">暂无采购合同</p>}
      </section>
    </div>
  </>;
}

function SalesOpsPage({ run }) {
  const [orders, setOrders] = useState([]);
  const [items, setItems] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [priceConditions, setPriceConditions] = useState([]);
  const [returns, setReturns] = useState([]);
  const [memos, setMemos] = useState([]);
  const [atp, setAtp] = useState(null);
  const [atpForm, setAtpForm] = useState({ itemId: '', warehouseId: '', date: addDaysText(0), horizonDays: '14' });
  const [creditCustomerId, setCreditCustomerId] = useState('');
  const [credit, setCredit] = useState(null);
  const [orderLines, setOrderLines] = useState([]);
  const [returnForm, setReturnForm] = useState({ salesOrderId: '', lineId: '', quantity: '1', reason: '客户退货' });
  const [priceForm, setPriceForm] = useState({ itemId: '', customerId: '', minQuantity: '0', unitPrice: '', validFrom: addDaysText(0), validTo: addDaysText(30), remark: '' });
  const load = async () => {
    const [orderData, itemData, warehouseData, customerData, conditionData, returnData, memoData] = await Promise.all([
      api('/orders/sales'), api('/masters/items'), api('/masters/warehouses'), api('/masters/customers'),
      api('/sales/price-conditions'), api('/sales/returns'), api('/sales/credit-memos'),
    ]);
    setOrders(orderData); setItems(itemData); setWarehouses(warehouseData); setCustomers(customerData);
    setPriceConditions(conditionData); setReturns(returnData); setMemos(memoData);
    setAtpForm((current) => ({ ...current, itemId: current.itemId || (itemData[0] ? String(itemData[0].id) : ''), warehouseId: current.warehouseId || (warehouseData[0] ? String(warehouseData[0].id) : '') }));
    setCreditCustomerId((current) => current || (customerData[0] ? String(customerData[0].id) : ''));
    setPriceForm((current) => ({ ...current, itemId: current.itemId || (itemData[0] ? String(itemData[0].id) : '') }));
    setReturnForm((current) => ({ ...current, salesOrderId: current.salesOrderId || (orderData[0] ? String(orderData[0].id) : '') }));
  };
  useEffect(() => { load().catch(() => {}); }, []);
  const loadOrderLines = async (orderId) => {
    if (!orderId) { setOrderLines([]); return; }
    const data = await api(`/orders/sales/${orderId}/lines`);
    const lines = data.lines ?? [];
    setOrderLines(lines);
    const first = lines.find((line) => Number(line.returnable_quantity) > 0);
    setReturnForm((current) => ({ ...current, salesOrderId: String(orderId), lineId: first ? String(first.id) : '' }));
  };
  useEffect(() => { loadOrderLines(returnForm.salesOrderId).catch(() => setOrderLines([])); }, [returnForm.salesOrderId]);
  const queryAtp = (event) => {
    event.preventDefault();
    const query = new URLSearchParams({ itemId: atpForm.itemId, warehouseId: atpForm.warehouseId, date: atpForm.date, horizonDays: atpForm.horizonDays });
    run(async () => { setAtp(await api(`/sales/atp?${query.toString()}`)); }, 'ATP 查询完成');
  };
  const loadCredit = async (customerId) => {
    if (!customerId) { setCredit(null); return; }
    setCredit(await api(`/sales/credit/${customerId}`));
  };
  useEffect(() => { loadCredit(creditCustomerId).catch(() => setCredit(null)); }, [creditCustomerId]);
  const releaseCredit = (orderId) => {
    const reason = window.prompt('请输入信用放行原因', '信用主管特批放行');
    if (reason === null) return;
    run(async () => { await api(`/orders/sales/${orderId}/release-credit`, { method: 'POST', body: { reason, approvedBy: '信用主管' } }); await load(); await loadCredit(creditCustomerId); }, '信用冻结订单已放行');
  };
  const submitPrice = (event) => {
    event.preventDefault();
    const body = { itemId: Number(priceForm.itemId), minQuantity: Number(priceForm.minQuantity || 0), unitPrice: Number(priceForm.unitPrice) };
    if (priceForm.customerId) body.customerId = Number(priceForm.customerId);
    if (priceForm.validFrom) body.validFrom = priceForm.validFrom;
    if (priceForm.validTo) body.validTo = priceForm.validTo;
    if (priceForm.remark) body.remark = priceForm.remark;
    run(async () => { await api('/sales/price-conditions', { method: 'POST', body }); await load(); }, '销售价格条件已创建');
  };
  const submitReturn = (event) => {
    event.preventDefault();
    if (!returnForm.lineId) { window.alert('请选择存在可退数量的订单行'); return; }
    run(async () => {
      await api('/sales/returns', { method: 'POST', body: { salesOrderId: Number(returnForm.salesOrderId), lines: [{ lineId: Number(returnForm.lineId), quantity: Number(returnForm.quantity) }], reason: returnForm.reason } });
      await load(); await loadOrderLines(returnForm.salesOrderId);
    }, '销售退货已过账，库存与成本已冲回');
  };
  const createMemo = (returnId) => run(async () => { await api(`/sales/returns/${returnId}/credit-memo`, { method: 'POST', body: {} }); await load(); }, '销售贷项单已开具并核销应收');
  const holdOrders = orders.filter((order) => order.credit_status === 'HOLD');
  const unappliedCents = memos.reduce((sum, memo) => sum + Number(memo.unapplied_amount_cents ?? 0), 0);
  const selectedReturnLines = orderLines.filter((line) => Number(line.returnable_quantity) > 0);
  return <>
    <SectionTitle title="履约与回款" description="ATP 可承诺量查询、信用额度冻结与放行、销售价格条件、退货与贷项单核销应收" />
    <div className="metric-grid">
      <Metric label="当前 ATP" value={atp ? quantity(atp.atp) : '—'} detail={atp ? `${atp.item.code} @ ${atp.warehouse.name} · ${atp.date}` : '选择物料与仓库查询'} icon="承" tone="blue" />
      <Metric label="信用冻结订单" value={holdOrders.length} detail="需信用主管放行才能交货" icon="信" tone="amber" />
      <Metric label="退货单" value={returns.length} detail={`贷项单 ${memos.length} 张`} icon="退" tone="green" />
      <Metric label="未核销贷项余额" value={money(unappliedCents / 100)} detail="无应收可抵时保留待后续核销" icon="贷" tone="violet" />
    </div>
    <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>ATP 可承诺量查询</h3><p>现存 + 截至该日采购未收/生产未完工 − 截至该日销售未发</p></div></div>
        <form className="form-stack" onSubmit={queryAtp}>
          <div className="form-row">
            <Field label="物料"><Select value={atpForm.itemId} onChange={(e) => setAtpForm({ ...atpForm, itemId: e.target.value })} options={items.map((item) => [item.id, `${item.code} · ${item.name}`])} /></Field>
            <Field label="仓库"><Select value={atpForm.warehouseId} onChange={(e) => setAtpForm({ ...atpForm, warehouseId: e.target.value })} options={warehouses.map((warehouse) => [warehouse.id, `${warehouse.code} · ${warehouse.name}`])} /></Field>
          </div>
          <div className="form-row">
            <Field label="起始日期"><input type="date" value={atpForm.date} onChange={(e) => setAtpForm({ ...atpForm, date: e.target.value })} /></Field>
            <Field label="查询天数"><input type="number" min="1" max="90" step="1" value={atpForm.horizonDays} onChange={(e) => setAtpForm({ ...atpForm, horizonDays: e.target.value })} /></Field>
          </div>
          <button className="button primary" type="submit">查询 ATP <span>→</span></button>
        </form>
        {atp && <>
          <div className="info-note" style={{ display: 'block' }}>物料 {atp.item.code} · {atp.item.name}：现存 {quantity(atp.onHand)}，供应 {quantity(atp.supplyBefore)}，需求 {quantity(atp.demandBefore)}，<b>ATP {quantity(atp.atp)}</b></div>
          <div className="table-wrap"><table><thead><tr><th>日期</th><th>现存</th><th>累计供应</th><th>累计需求</th><th>ATP</th></tr></thead>
            <tbody>{atp.byDate.slice(0, 14).map((point) => <tr key={point.date}><td>{point.date}</td><td>{quantity(point.onHand)}</td><td>{quantity(point.supplyBefore)}</td><td>{quantity(point.demandBefore)}</td><td className={Number(point.atp) < 0 ? 'strong' : ''}>{quantity(point.atp)}</td></tr>)}</tbody>
          </table></div>
        </>}
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>信用额度与冻结放行</h3><p>敞口 = 未清应收 + 未发销售订单金额；超出额度自动冻结</p></div></div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
          <span className="muted">客户</span>
          <select value={creditCustomerId} onChange={(e) => setCreditCustomerId(e.target.value)}>
            {customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.code} · {customer.name}</option>)}
          </select>
        </div>
        {credit && <div className="metric-grid">
          <Metric label="信用额度" value={credit.limited ? money(credit.creditLimitCents / 100) : '不限额'} detail={`账期 ${credit.paymentDays} 天`} icon="额" tone="blue" />
          <Metric label="未清应收" value={money(credit.openArCents / 100)} detail="AR 未清项目" icon="应" tone="amber" />
          <Metric label="订单占用" value={money(credit.orderExposureCents / 100)} detail="未发销售订单金额" icon="占" tone="green" />
          <Metric label="可用额度" value={credit.limited ? money(credit.availableCents / 100) : '∞'} detail={`总敞口 ${money(credit.totalExposureCents / 100)}`} icon="余" tone="violet" />
        </div>}
        <h3 className="section-heading">信用冻结订单</h3>
        {holdOrders.length ? <div className="table-wrap"><table>
          <thead><tr><th>订单号</th><th>客户</th><th>冻结原因</th><th>操作</th></tr></thead>
          <tbody>{holdOrders.map((order) => <tr key={order.id}>
            <td className="code">{order.order_no}</td><td>{order.customer_name}</td><td>{order.credit_reason}</td>
            <td><button className="table-action" onClick={() => releaseCredit(order.id)}>信用放行 →</button></td>
          </tr>)}</tbody>
        </table></div> : <p className="muted">暂无信用冻结订单</p>}
      </section>
    </div>
    <div className="dashboard-columns" style={{ marginTop: 18 }}>
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>销售价格条件</h3><p>客户专属优先于通用价；同优先级取数量门槛最高者</p></div></div>
        <form className="form-stack" onSubmit={submitPrice}>
          <div className="form-row">
            <Field label="物料"><Select value={priceForm.itemId} onChange={(e) => setPriceForm({ ...priceForm, itemId: e.target.value })} options={items.map((item) => [item.id, `${item.code} · ${item.name}`])} /></Field>
            <Field label="客户（留空=通用价）"><select value={priceForm.customerId} onChange={(e) => setPriceForm({ ...priceForm, customerId: e.target.value })}><option value="">通用价格</option>{customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.code} · {customer.name}</option>)}</select></Field>
          </div>
          <div className="form-row">
            <Field label="数量门槛"><input type="number" min="0" step="0.001" value={priceForm.minQuantity} onChange={(e) => setPriceForm({ ...priceForm, minQuantity: e.target.value })} /></Field>
            <Field label="单价（元）"><input type="number" min="0" step="0.01" required value={priceForm.unitPrice} onChange={(e) => setPriceForm({ ...priceForm, unitPrice: e.target.value })} /></Field>
          </div>
          <div className="form-row">
            <Field label="生效日期"><input type="date" value={priceForm.validFrom} onChange={(e) => setPriceForm({ ...priceForm, validFrom: e.target.value })} /></Field>
            <Field label="失效日期"><input type="date" value={priceForm.validTo} onChange={(e) => setPriceForm({ ...priceForm, validTo: e.target.value })} /></Field>
          </div>
          <button className="button" type="submit">创建价格条件</button>
        </form>
        {priceConditions.length ? <div className="table-wrap" style={{ marginTop: 12 }}><table>
          <thead><tr><th>物料</th><th>客户</th><th>门槛数量</th><th>单价</th><th>有效期</th></tr></thead>
          <tbody>{priceConditions.map((condition) => <tr key={condition.id}>
            <td>{condition.item_code} · {condition.item_name}</td><td>{condition.customer_name ?? '通用'}</td>
            <td>{quantity(condition.min_quantity)}</td><td>{money(Number(condition.unit_price_cents) / 100)}</td>
            <td>{String(condition.valid_from ?? '—').slice(0, 10)} ~ {String(condition.valid_to ?? '长期').slice(0, 10)}</td>
          </tr>)}</tbody>
        </table></div> : <p className="muted">暂无价格条件</p>}
      </section>
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>销售退货与贷项单</h3><p>退货按交付成本冲回库存与成本；贷项单按到期日顺序核销客户应收</p></div></div>
        <form className="form-stack" onSubmit={submitReturn}>
          <Field label="销售订单"><Select value={returnForm.salesOrderId} onChange={(e) => setReturnForm({ ...returnForm, salesOrderId: e.target.value })} options={orders.map((order) => [order.id, `${order.order_no} · ${order.customer_name} · ${order.status}`])} /></Field>
          <Field label="退货订单行"><Select value={returnForm.lineId} onChange={(e) => setReturnForm({ ...returnForm, lineId: e.target.value })} options={selectedReturnLines.map((line) => [line.id, `${line.item_code} · 已发 ${quantity(line.shipped_quantity)} · 可退 ${quantity(line.returnable_quantity)} · 单价 ${money(Number(line.unit_price_cents) / 100)}`])} /></Field>
          <div className="form-row">
            <Field label="退货数量"><input type="number" min="0.001" step="0.001" required value={returnForm.quantity} onChange={(e) => setReturnForm({ ...returnForm, quantity: e.target.value })} /></Field>
            <Field label="退货原因"><input required minLength="2" maxLength="255" value={returnForm.reason} onChange={(e) => setReturnForm({ ...returnForm, reason: e.target.value })} /></Field>
          </div>
          <div className="info-note"><span>ⓘ</span>启用检验的物料退货时先进入质检库存并生成退货检验批，需在“质量管理”中检验放行后才能再次销售。</div>
          <button className="button primary" type="submit">登记销售退货 <span>→</span></button>
        </form>
        <h3 className="section-heading">退货记录</h3>
        {returns.length ? <div className="table-wrap"><table>
          <thead><tr><th>退货单号</th><th>客户 / 订单</th><th>金额</th><th>成本</th><th>明细</th><th>操作</th></tr></thead>
          <tbody>{returns.map((salesReturn) => <tr key={salesReturn.id}>
            <td className="code">{salesReturn.return_no}<small className="cell-sub">{String(salesReturn.return_date).slice(0, 10)} · {salesReturn.reason}</small></td>
            <td>{salesReturn.customer_name}<small className="cell-sub">{salesReturn.order_no}</small></td>
            <td>{money(Number(salesReturn.total_value_cents) / 100)}</td>
            <td>{money(Number(salesReturn.cost_value_cents) / 100)}</td>
            <td>{(salesReturn.lines ?? []).map((line) => <div key={line.id}>{line.item_code} × {quantity(line.returned_quantity)}</div>)}</td>
            <td>{memos.some((memo) => Number(memo.return_id) === Number(salesReturn.id)) ? <span className="muted">已开贷项单</span> : <button className="table-action" onClick={() => createMemo(salesReturn.id)}>开具贷项单 →</button>}</td>
          </tr>)}</tbody>
        </table></div> : <p className="muted">暂无退货记录</p>}
        <h3 className="section-heading">贷项单</h3>
        {memos.length ? <div className="table-wrap"><table>
          <thead><tr><th>贷项单号</th><th>客户 / 退货单</th><th>金额</th><th>已核销 / 未核销</th><th>状态</th><th>凭证</th></tr></thead>
          <tbody>{memos.map((memo) => <tr key={memo.id}>
            <td className="code">{memo.memo_no}<small className="cell-sub">{String(memo.memo_date).slice(0, 10)}</small></td>
            <td>{memo.customer_name}<small className="cell-sub">{memo.return_no}</small></td>
            <td>{money(Number(memo.amount_cents) / 100)}</td>
            <td>{money(Number(memo.applied_amount_cents) / 100)} / {money(Number(memo.unapplied_amount_cents) / 100)}</td>
            <td><span className={`status-pill ${memo.status === 'APPLIED' ? 'status-completed' : memo.status === 'PARTIAL' ? 'status-partial' : 'status-open'}`}>{memoStatusLabels[memo.status] ?? memo.status}</span></td>
            <td className="code">{memo.voucher_no}</td>
          </tr>)}</tbody>
        </table></div> : <p className="muted">暂无贷项单</p>}
      </section>
    </div>
  </>;
}

function WarehousePage({ data, run }) {
  const [state, setState] = useState({ locations: [], tasks: [], waves: [], transfers: [], cycleCounts: [], serials: [], batches: [] });
  const [loadError, setLoadError] = useState('');
  const [locationForm, setLocationForm] = useState({ warehouseId: '', code: '', name: '', locationType: 'STORAGE' });
  const [putawayForm, setPutawayForm] = useState({ warehouseId: '', itemId: '', locationId: '', quantity: '1', batchNo: '', expiryDate: '' });
  const [pickForm, setPickForm] = useState({ warehouseId: '', itemId: '', quantity: '1', strategy: 'FEFO' });
  const [transferForm, setTransferForm] = useState({ itemId: '', quantity: '1', fromWarehouseId: '', toWarehouseId: '', batchNo: '' });
  const [countForm, setCountForm] = useState({ warehouseId: '', itemId: '' });
  const [serialForm, setSerialForm] = useState({ itemId: '', warehouseId: '', serialNo: '' });
  const [counted, setCounted] = useState({});
  const [selectedTasks, setSelectedTasks] = useState([]);
  const load = async () => {
    try {
      const [locations, tasks, waves, transfers, cycleCounts, serials, batches] = await Promise.all([
        api('/warehouse/locations'), api('/warehouse/tasks'), api('/warehouse/waves'), api('/warehouse/transfers'),
        api('/warehouse/cycle-counts'), api('/warehouse/serials'), api('/warehouse/batches'),
      ]);
      setState({ locations, tasks, waves, transfers, cycleCounts, serials, batches });
      setLoadError('');
    } catch (cause) { setLoadError(cause.message); }
  };
  useEffect(() => { load(); }, []);
  const submit = async (action, message) => { await run(action, message); await load(); };
  const itemOptions = (data.items ?? []).map((row) => [row.id, `${row.code} · ${row.name}`]);
  const warehouseOptions = (data.warehouses ?? []).map((row) => [row.id, `${row.code} · ${row.name}`]);
  const toggleTask = (id, checked) => setSelectedTasks(checked ? [...selectedTasks, id] : selectedTasks.filter((entry) => entry !== id));
  return <>
    <SectionTitle title="仓储执行" description="库位、上架 / 拣货任务、波次、两步调拨、循环盘点与序列号批次追溯" />
    {loadError && <div className="alert error">{loadError}</div>}
    <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>库位与上架</h3><p>上架形成批次库存，可选择 FEFO / FIFO 策略拣货</p></div></div>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/warehouse/locations', { method: 'POST', body: { warehouseId: Number(locationForm.warehouseId), code: locationForm.code, name: locationForm.name, locationType: locationForm.locationType || undefined } }), '库位已创建'); }}>
          <Field label="仓库"><Select value={locationForm.warehouseId} onChange={(e) => setLocationForm({ ...locationForm, warehouseId: e.target.value })} options={warehouseOptions} /></Field>
          <div className="form-row">
            <Field label="库位编码"><input required value={locationForm.code} onChange={(e) => setLocationForm({ ...locationForm, code: e.target.value })} /></Field>
            <Field label="库位名称"><input required value={locationForm.name} onChange={(e) => setLocationForm({ ...locationForm, name: e.target.value })} /></Field>
          </div>
          <Field label="库位类型"><Select value={locationForm.locationType} onChange={(e) => setLocationForm({ ...locationForm, locationType: e.target.value })} options={[['STORAGE', '存储'], ['RECEIVING', '收货'], ['SHIPPING', '发运'], ['QUARANTINE', '隔离']]} empty="存储" /></Field>
          <button className="button primary">创建库位 <span>→</span></button>
        </form>
        <h3 className="section-heading">上架任务</h3>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/warehouse/tasks/putaway', { method: 'POST', body: { warehouseId: Number(putawayForm.warehouseId), itemId: Number(putawayForm.itemId), quantity: Number(putawayForm.quantity), locationId: putawayForm.locationId ? Number(putawayForm.locationId) : undefined, batchNo: putawayForm.batchNo || undefined, expiryDate: putawayForm.expiryDate || undefined } }), '上架任务已创建'); }}>
          <Field label="仓库"><Select value={putawayForm.warehouseId} onChange={(e) => setPutawayForm({ ...putawayForm, warehouseId: e.target.value })} options={warehouseOptions} /></Field>
          <Field label="物料"><Select value={putawayForm.itemId} onChange={(e) => setPutawayForm({ ...putawayForm, itemId: e.target.value })} options={itemOptions} /></Field>
          <Field label="目标库位"><Select value={putawayForm.locationId} onChange={(e) => setPutawayForm({ ...putawayForm, locationId: e.target.value })} options={state.locations.filter((row) => !putawayForm.warehouseId || Number(row.warehouse_id) === Number(putawayForm.warehouseId)).map((row) => [row.id, `${row.code} · ${row.name}`])} empty="不指定" /></Field>
          <div className="form-row">
            <Field label="数量"><input type="number" min="0.001" step="0.001" required value={putawayForm.quantity} onChange={(e) => setPutawayForm({ ...putawayForm, quantity: e.target.value })} /></Field>
            <Field label="批次号"><input value={putawayForm.batchNo} onChange={(e) => setPutawayForm({ ...putawayForm, batchNo: e.target.value })} /></Field>
            <Field label="失效日期"><input type="date" value={putawayForm.expiryDate} onChange={(e) => setPutawayForm({ ...putawayForm, expiryDate: e.target.value })} /></Field>
          </div>
          <button className="button">创建上架任务</button>
        </form>
        <h3 className="section-heading">拣货任务</h3>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/warehouse/tasks/pick', { method: 'POST', body: { warehouseId: Number(pickForm.warehouseId), itemId: Number(pickForm.itemId), quantity: Number(pickForm.quantity), strategy: pickForm.strategy } }), '拣货任务已按批次分配'); }}>
          <div className="form-row">
            <Field label="仓库"><Select value={pickForm.warehouseId} onChange={(e) => setPickForm({ ...pickForm, warehouseId: e.target.value })} options={warehouseOptions} /></Field>
            <Field label="物料"><Select value={pickForm.itemId} onChange={(e) => setPickForm({ ...pickForm, itemId: e.target.value })} options={itemOptions} /></Field>
          </div>
          <div className="form-row">
            <Field label="数量"><input type="number" min="0.001" step="0.001" required value={pickForm.quantity} onChange={(e) => setPickForm({ ...pickForm, quantity: e.target.value })} /></Field>
            <Field label="策略"><Select value={pickForm.strategy} onChange={(e) => setPickForm({ ...pickForm, strategy: e.target.value })} options={[['FEFO', 'FEFO 先到期先出'], ['FIFO', 'FIFO 先入先出']]} empty="FEFO" /></Field>
          </div>
          <button className="button">生成拣货任务</button>
        </form>
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>仓储任务</h3><p>{state.tasks.length} 条任务；勾选 OPEN 拣货任务可组波次</p></div><button className="text-button" onClick={() => submit(() => api('/warehouse/waves', { method: 'POST', body: { taskIds: selectedTasks.map(Number) } }), '波次已创建')}>创建波次 →</button></div>
        <div className="table-wrap"><table><thead><tr><th /> <th>任务号</th><th>类型</th><th>物料</th><th>数量</th><th>批次 / 库位</th><th>状态</th><th>操作</th></tr></thead><tbody>
          {state.tasks.map((task) => <tr key={task.id}>
            <td>{task.status === 'OPEN' && task.task_type === 'PICK' ? <input type="checkbox" checked={selectedTasks.includes(task.id)} onChange={(e) => toggleTask(task.id, e.target.checked)} /> : null}</td>
            <td className="code">{task.task_no}</td><td>{task.task_type}</td>
            <td>{task.item_code} · {task.item_name}</td><td>{quantity(task.quantity)}</td>
            <td>{task.batch_no ?? '—'}<small className="cell-sub">{task.to_location_code ?? task.from_location_code ?? '—'}</small></td>
            <td><span className="status-pill">{task.status}</span></td>
            <td>{task.status === 'OPEN' ? <button className="table-action" onClick={() => submit(() => api(`/warehouse/tasks/${task.id}/complete`, { method: 'POST', body: {} }), '任务已完成')}>完成 →</button> : <span className="muted">已处理</span>}</td>
          </tr>)}
        </tbody></table></div>
        <h3 className="section-heading">波次</h3>
        {state.waves.length ? <div className="table-wrap"><table><thead><tr><th>波次号</th><th>状态</th><th>任务进度</th><th>操作</th></tr></thead><tbody>
          {state.waves.map((wave) => <tr key={wave.id}>
            <td className="code">{wave.wave_no}</td><td><span className="status-pill">{wave.status}</span></td>
            <td>{wave.completed_task_count ?? 0} / {wave.task_count ?? 0}</td>
            <td>{wave.status === 'OPEN' ? <button className="table-action" onClick={() => submit(() => api(`/warehouse/waves/${wave.id}/release`, { method: 'POST' }), '波次已释放')}>释放 →</button> : <span className="muted">—</span>}</td>
          </tr>)}
        </tbody></table></div> : <p className="muted">暂无波次</p>}
      </section>
    </div>
    <div className="workspace-grid" style={{ marginTop: 18 }}>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>两步调拨</h3><p>调出仓发货、调入仓收货，分别过账估值凭证</p></div></div>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/warehouse/transfers', { method: 'POST', body: { itemId: Number(transferForm.itemId), quantity: Number(transferForm.quantity), fromWarehouseId: Number(transferForm.fromWarehouseId), toWarehouseId: Number(transferForm.toWarehouseId), batchNo: transferForm.batchNo || undefined } }), '调拨单已创建'); }}>
          <Field label="物料"><Select value={transferForm.itemId} onChange={(e) => setTransferForm({ ...transferForm, itemId: e.target.value })} options={itemOptions} /></Field>
          <div className="form-row">
            <Field label="调出仓库"><Select value={transferForm.fromWarehouseId} onChange={(e) => setTransferForm({ ...transferForm, fromWarehouseId: e.target.value })} options={warehouseOptions} /></Field>
            <Field label="调入仓库"><Select value={transferForm.toWarehouseId} onChange={(e) => setTransferForm({ ...transferForm, toWarehouseId: e.target.value })} options={warehouseOptions} /></Field>
          </div>
          <div className="form-row">
            <Field label="数量"><input type="number" min="0.001" step="0.001" required value={transferForm.quantity} onChange={(e) => setTransferForm({ ...transferForm, quantity: e.target.value })} /></Field>
            <Field label="批次号"><input value={transferForm.batchNo} onChange={(e) => setTransferForm({ ...transferForm, batchNo: e.target.value })} /></Field>
          </div>
          <button className="button">创建调拨单</button>
        </form>
        {state.transfers.length ? <div className="table-wrap" style={{ marginTop: 12 }}><table><thead><tr><th>调拨单</th><th>物料</th><th>数量</th><th>状态</th><th>操作</th></tr></thead><tbody>
          {state.transfers.map((transfer) => <tr key={transfer.id}>
            <td className="code">{transfer.transfer_no}</td><td>{transfer.item_code} · {transfer.item_name}</td><td>{quantity(transfer.quantity)}</td>
            <td><span className="status-pill">{transfer.status}</span></td>
            <td>{transfer.status === 'CREATED' ? <button className="table-action" onClick={() => submit(() => api(`/warehouse/transfers/${transfer.id}/ship`, { method: 'POST' }), '调拨已发货')}>发货 →</button> : transfer.status === 'IN_TRANSIT' ? <button className="table-action" onClick={() => submit(() => api(`/warehouse/transfers/${transfer.id}/receive`, { method: 'POST' }), '调拨已收货')}>收货 →</button> : <span className="muted">已完成</span>}</td>
          </tr>)}
        </tbody></table></div> : <p className="muted">暂无调拨单</p>}
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>循环盘点</h3><p>记录实盘数、过账差异并调整库存</p></div></div>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/warehouse/cycle-counts', { method: 'POST', body: { warehouseId: Number(countForm.warehouseId), itemId: Number(countForm.itemId) } }), '盘点单已创建'); }}>
          <div className="form-row">
            <Field label="仓库"><Select value={countForm.warehouseId} onChange={(e) => setCountForm({ ...countForm, warehouseId: e.target.value })} options={warehouseOptions} /></Field>
            <Field label="物料"><Select value={countForm.itemId} onChange={(e) => setCountForm({ ...countForm, itemId: e.target.value })} options={itemOptions} /></Field>
          </div>
          <button className="button">创建盘点单</button>
        </form>
        {state.cycleCounts.length ? <div className="table-wrap" style={{ marginTop: 12 }}><table><thead><tr><th>盘点单</th><th>物料</th><th>账面</th><th>实盘</th><th>状态</th><th>操作</th></tr></thead><tbody>
          {state.cycleCounts.map((count) => <tr key={count.id}>
            <td className="code">{count.count_no}</td><td>{count.item_code} · {count.item_name}</td><td>{quantity(count.system_quantity)}</td>
            <td>{count.counted_quantity === null || count.counted_quantity === undefined ? <input style={{ width: 80 }} type="number" min="0" step="0.001" value={counted[count.id] ?? ''} onChange={(e) => setCounted({ ...counted, [count.id]: e.target.value })} /> : quantity(count.counted_quantity)}</td>
            <td><span className="status-pill">{count.status}</span></td>
            <td>{count.status === 'OPEN' ? <button className="table-action" onClick={() => submit(() => api(`/warehouse/cycle-counts/${count.id}/record`, { method: 'POST', body: { countedQuantity: Number(counted[count.id] ?? count.system_quantity) } }), '盘点结果已记录')}>记录 →</button> : count.status === 'COUNTED' ? <button className="table-action" onClick={() => submit(() => api(`/warehouse/cycle-counts/${count.id}/post`, { method: 'POST' }), '盘点差异已过账')}>过账 →</button> : <span className="muted">已过账</span>}</td>
          </tr>)}
        </tbody></table></div> : <p className="muted">暂无盘点单</p>}
      </section>
    </div>
    <div className="workspace-grid" style={{ marginTop: 18 }}>
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>序列号</h3><p>序列号在物料内唯一，并跟踪库存生命周期</p></div></div>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/warehouse/serials', { method: 'POST', body: { itemId: Number(serialForm.itemId), warehouseId: Number(serialForm.warehouseId), serialNo: serialForm.serialNo } }), '序列号已登记'); }}>
          <Field label="物料"><Select value={serialForm.itemId} onChange={(e) => setSerialForm({ ...serialForm, itemId: e.target.value })} options={itemOptions} /></Field>
          <div className="form-row">
            <Field label="仓库"><Select value={serialForm.warehouseId} onChange={(e) => setSerialForm({ ...serialForm, warehouseId: e.target.value })} options={warehouseOptions} /></Field>
            <Field label="序列号"><input required value={serialForm.serialNo} onChange={(e) => setSerialForm({ ...serialForm, serialNo: e.target.value })} /></Field>
          </div>
          <button className="button">登记序列号</button>
        </form>
        {state.serials.length ? <div className="table-wrap" style={{ marginTop: 12 }}><table><thead><tr><th>序列号</th><th>物料</th><th>状态</th><th>操作</th></tr></thead><tbody>
          {state.serials.map((serial) => <tr key={serial.id}>
            <td className="code">{serial.serial_no}</td><td>{serial.item_code} · {serial.item_name}</td><td><span className="status-pill">{serial.status}</span></td>
            <td>{serial.status === 'IN_STOCK' ? <button className="table-action" onClick={() => submit(() => api(`/warehouse/serials/${serial.id}/status`, { method: 'POST', body: { status: 'SHIPPED' } }), '序列号已出库')}>标记出库 →</button> : <span className="muted">—</span>}</td>
          </tr>)}
        </tbody></table></div> : <p className="muted">暂无序列号</p>}
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>批次库存</h3><p>按物料 / 仓库查看批次与效期</p></div></div>
        {state.batches.length ? <div className="table-wrap"><table><thead><tr><th>物料</th><th>仓库</th><th>批次</th><th>效期</th><th>库位</th><th>数量</th></tr></thead><tbody>
          {state.batches.map((batch) => <tr key={batch.id}>
            <td>{batch.item_code} · {batch.item_name}</td><td>{batch.warehouse_code ?? batch.warehouse_id}</td><td className="code">{batch.batch_no || '—'}</td>
            <td>{batch.expiry_date ? String(batch.expiry_date).slice(0, 10) : '—'}</td><td>{batch.location_id ?? '—'}</td><td>{quantity(batch.quantity)}</td>
          </tr>)}
        </tbody></table></div> : <p className="muted">暂无批次库存</p>}
      </section>
    </div>
  </>;
}

function ShopFloorPage({ data, run }) {
  const [orderId, setOrderId] = useState('');
  const [operations, setOperations] = useState([]);
  const [scraps, setScraps] = useState([]);
  const [capacity, setCapacity] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [confirmForm, setConfirmForm] = useState({ quantity: '', laborMinutes: '', shiftCode: 'DAY' });
  const [materialForm, setMaterialForm] = useState({ itemId: '', quantity: '1' });
  const [backflushForm, setBackflushForm] = useState({ quantity: '1' });
  const [scrapForm, setScrapForm] = useState({ itemId: '', quantity: '1', reason: '生产报废' });
  const orders = data.production ?? [];
  const load = async (targetId = orderId) => {
    try {
      const [capacityLoad] = await Promise.all([api('/production/capacity?days=14')]);
      setCapacity(capacityLoad);
      if (targetId) {
        const [ops, scrapRows] = await Promise.all([api(`/production/orders/${targetId}/operations`), api(`/production/orders/${targetId}/scraps`)]);
        setOperations(ops);
        setScraps(scrapRows);
      } else { setOperations([]); setScraps([]); }
      setLoadError('');
    } catch (cause) { setLoadError(cause.message); }
  };
  useEffect(() => { load(); }, []);
  const submit = async (action, message) => { await run(action, message); await load(); };
  const selectOrder = async (value) => { setOrderId(value); await load(value); };
  const itemOptions = (data.items ?? []).map((row) => [row.id, `${row.code} · ${row.name}`]);
  return <>
    <SectionTitle title="生产现场控制" description="工序顺序约束、分批领退料、工序报工、反冲、报废与外协基础" />
    {loadError && <div className="alert error">{loadError}</div>}
    <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>生产订单与领退料</h3><p>按 BOM 需求分批领料，退料不能超过净领用量</p></div></div>
        <Field label="选择生产订单"><Select value={orderId} onChange={(e) => selectOrder(e.target.value)} options={orders.map((order) => [order.id, `${order.order_no} · ${order.item_name ?? order.output_item_id} · ${order.status}`])} /></Field>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api(`/production/orders/${orderId}/material-issue`, { method: 'POST', body: { lines: [{ itemId: Number(materialForm.itemId), quantity: Number(materialForm.quantity) }] } }), '生产领料已记账'); }}>
          <div className="form-row">
            <Field label="领料物料"><Select value={materialForm.itemId} onChange={(e) => setMaterialForm({ ...materialForm, itemId: e.target.value })} options={itemOptions} /></Field>
            <Field label="领料数量"><input type="number" min="0.001" step="0.001" required value={materialForm.quantity} onChange={(e) => setMaterialForm({ ...materialForm, quantity: e.target.value })} /></Field>
          </div>
          <button className="button primary" disabled={!orderId}>生产领料 <span>→</span></button>
        </form>
        <div className="form-row">
          <button className="button" disabled={!orderId} onClick={() => submit(() => api(`/production/orders/${orderId}/material-return`, { method: 'POST', body: { lines: [{ itemId: Number(materialForm.itemId), quantity: Number(materialForm.quantity) }] } }), '生产退料已记账')}>退料</button>
          <button className="button" disabled={!orderId} onClick={() => submit(() => api(`/production/orders/${orderId}/backflush`, { method: 'POST', body: { quantity: Number(backflushForm.quantity) } }), '反冲领料已完成')}>按产出反冲</button>
        </div>
        <div className="form-stack">
          <Field label="反冲本次产出数量"><input type="number" min="0.001" step="0.001" value={backflushForm.quantity} onChange={(e) => setBackflushForm({ quantity: e.target.value })} /></Field>
        </div>
        <h3 className="section-heading">生产报废</h3>
        <div className="form-stack">
          <Field label="报废物料"><Select value={scrapForm.itemId} onChange={(e) => setScrapForm({ ...scrapForm, itemId: e.target.value })} options={itemOptions} /></Field>
          <div className="form-row">
            <Field label="数量"><input type="number" min="0.001" step="0.001" value={scrapForm.quantity} onChange={(e) => setScrapForm({ ...scrapForm, quantity: e.target.value })} /></Field>
            <Field label="原因"><input value={scrapForm.reason} onChange={(e) => setScrapForm({ ...scrapForm, reason: e.target.value })} /></Field>
          </div>
          <button className="button" disabled={!orderId} onClick={() => submit(() => api(`/production/orders/${orderId}/scrap`, { method: 'POST', body: { itemId: Number(scrapForm.itemId), quantity: Number(scrapForm.quantity), reason: scrapForm.reason } }), '生产报废已过账')}>登记报废</button>
        </div>
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>工序执行</h3><p>前道工序未完成时不能报工后道工序；检验工序需质检判定</p></div></div>
        {operations.length ? <div className="table-wrap"><table><thead><tr><th>序</th><th>工序</th><th>工作中心</th><th>计划</th><th>已确认</th><th>已完工</th><th>状态</th><th>锁定</th><th>报工</th></tr></thead><tbody>
          {operations.map((operation) => <tr key={operation.id}>
            <td>{operation.sequence_no}</td><td>{operation.operation_code} · {operation.operation_name}</td><td>{operation.work_center_code ?? operation.work_center_id}</td>
            <td>{quantity(operation.planned_quantity)}</td><td>{quantity(operation.confirmed_quantity)}</td><td>{quantity(operation.completed_quantity)}</td>
            <td><span className="status-pill">{operation.status}</span></td>
            <td>{operation.scheduled_start_date ? <button className="table-action" onClick={() => submit(() => api(`/production/operations/${operation.id}/lock`, { method: 'POST', body: { locked: !Number(operation.schedule_locked) } }), Number(operation.schedule_locked) ? '工序已解锁' : '工序已锁定')}>{Number(operation.schedule_locked) ? '已锁定' : '锁定'}</button> : <span className="muted">未排程</span>}</td>
            <td>{['PENDING', 'IN_PROGRESS', 'REWORK'].includes(operation.status) ? <div className="form-row">
              <input style={{ width: 70 }} type="number" min="0.001" step="0.001" placeholder="数量" value={confirmForm.quantity} onChange={(e) => setConfirmForm({ ...confirmForm, quantity: e.target.value })} />
              <button className="table-action" onClick={() => submit(() => api(`/production/operations/${operation.id}/confirm`, { method: 'POST', body: { quantity: Number(confirmForm.quantity), laborMinutes: confirmForm.laborMinutes ? Number(confirmForm.laborMinutes) : undefined, shiftCode: confirmForm.shiftCode || undefined } }), '工序报工已记账')}>报工 →</button>
            </div> : <span className="muted">—</span>}</td>
          </tr>)}
        </tbody></table></div> : <Empty text="请选择生产订单查看工序" />}
        <div className="form-row" style={{ marginTop: 12 }}>
          <input style={{ width: 90 }} type="number" min="1" placeholder="工时分钟" value={confirmForm.laborMinutes} onChange={(e) => setConfirmForm({ ...confirmForm, laborMinutes: e.target.value })} />
          <input style={{ width: 90 }} placeholder="班次 DAY/NIGHT" value={confirmForm.shiftCode} onChange={(e) => setConfirmForm({ ...confirmForm, shiftCode: e.target.value })} />
        </div>
        <h3 className="section-heading">报废记录</h3>
        {scraps.length ? <div className="table-wrap"><table><thead><tr><th>物料</th><th>数量</th><th>原因</th><th>成本</th><th>日期</th></tr></thead><tbody>
          {scraps.map((scrap) => <tr key={scrap.id}><td>{scrap.item_code ?? scrap.item_id}</td><td>{quantity(scrap.quantity)}</td><td>{scrap.reason}</td><td>{money(Number(scrap.cost_cents ?? 0) / 100)}</td><td>{String(scrap.scrap_date).slice(0, 10)}</td></tr>)}
        </tbody></table></div> : <p className="muted">暂无报废</p>}
      </section>
    </div>
    <section className="panel table-panel" style={{ marginTop: 18 }}>
      <div className="panel-head"><div><h3>粗能力负荷检查</h3><p>未完工工序剩余工时对比工作中心日历产能（未来 {capacity?.workdays ?? 0} 个工作日）</p></div></div>
      {capacity?.centers?.length ? <div className="table-wrap"><table><thead><tr><th>工作中心</th><th>日产能(分钟)</th><th>期间产能</th><th>负荷</th><th>利用率</th><th>超载</th></tr></thead><tbody>
        {capacity.centers.map((center) => <tr key={center.workCenterId}>
          <td>{center.workCenterCode} · {center.workCenterName}</td><td>{center.dailyCapacityMinutes}</td><td>{center.capacityMinutes}</td><td>{center.loadMinutes}</td>
          <td>{center.utilizationPercent === null ? '—' : `${center.utilizationPercent}%`}</td><td>{center.overloaded ? <span className="status-pill status-cancelled">超载</span> : <span className="status-pill status-completed">正常</span>}</td>
        </tr>)}
      </tbody></table></div> : <p className="muted">暂无工作中心</p>}
    </section>
  </>;
}

function MrpDeepPage({ data, run }) {
  const [calendar, setCalendar] = useState([]);
  const [forecasts, setForecasts] = useState([]);
  const [runs, setRuns] = useState([]);
  const [comparison, setComparison] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [calendarForm, setCalendarForm] = useState({ date: addDaysText(1), isWorkday: false, capacityMinutes: '0', remark: '' });
  const [forecastForm, setForecastForm] = useState({ itemId: '', warehouseId: '', forecastDate: addDaysText(7), quantity: '10', forecastVersion: '', remark: '' });
  const [runForm, setRunForm] = useState({ horizonDays: '30', warehouseId: '', startDate: addDaysText(0), timeFenceDays: '0', forecastConsumptionDays: '7', forecastConsumptionStrategy: 'NEAREST', forecastVersion: '', finiteCapacity: false, autoFirmDays: '0', levelCapacity: false, simulate: false });
  const [compareForm, setCompareForm] = useState({ baseRunId: '', compareRunId: '' });
  const load = async () => {
    try {
      const [calendarRows, forecastRows, runRows] = await Promise.all([api('/mrp/calendar'), api('/mrp/forecasts'), api('/mrp/runs')]);
      setCalendar(calendarRows); setForecasts(forecastRows); setRuns(runRows); setLoadError('');
    } catch (cause) { setLoadError(cause.message); }
  };
  useEffect(() => { load(); }, []);
  const submit = async (action, message) => { await run(action, message); await load(); };
  const itemOptions = (data.items ?? []).map((row) => [row.id, `${row.code} · ${row.name}`]);
  const warehouseOptions = (data.warehouses ?? []).map((row) => [row.id, `${row.code} · ${row.name}`]);
  const compare = async () => {
    try { setComparison(await api(`/mrp/runs/compare?baseRunId=${compareForm.baseRunId}&compareRunId=${compareForm.compareRunId}`)); setLoadError(''); }
    catch (cause) { setLoadError(cause.message); }
  };
  return <>
    <SectionTitle title="计划策略与模拟" description="工厂日历、需求预测冲减、时界冻结、模拟运行与方案对比" />
    {loadError && <div className="alert error">{loadError}</div>}
    <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>工厂日历</h3><p>非工作日会在提前期回推时自动跳过</p></div></div>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/mrp/calendar', { method: 'POST', body: { date: calendarForm.date, isWorkday: calendarForm.isWorkday, capacityMinutes: Number(calendarForm.capacityMinutes || 0), remark: calendarForm.remark || undefined } }), '工厂日历已更新'); }}>
          <div className="form-row">
            <Field label="日期"><input type="date" required value={calendarForm.date} onChange={(e) => setCalendarForm({ ...calendarForm, date: e.target.value })} /></Field>
            <Field label="产能分钟"><input type="number" min="0" max="1440" value={calendarForm.capacityMinutes} onChange={(e) => setCalendarForm({ ...calendarForm, capacityMinutes: e.target.value })} /></Field>
          </div>
          <Field label="是否工作日"><Select value={calendarForm.isWorkday ? 'true' : 'false'} onChange={(e) => setCalendarForm({ ...calendarForm, isWorkday: e.target.value === 'true' })} options={[['true', '工作日'], ['false', '非工作日']]} empty="非工作日" /></Field>
          <Field label="备注"><input value={calendarForm.remark} onChange={(e) => setCalendarForm({ ...calendarForm, remark: e.target.value })} /></Field>
          <button className="button">保存日历</button>
        </form>
        {calendar.length ? <div className="table-wrap" style={{ marginTop: 12 }}><table><thead><tr><th>日期</th><th>工作日</th><th>产能</th><th>备注</th></tr></thead><tbody>
          {calendar.map((row) => <tr key={row.calendar_date ?? row.id}><td>{String(row.calendar_date).slice(0, 10)}</td><td>{Number(row.is_workday) === 1 ? '是' : '否'}</td><td>{row.capacity_minutes ?? 0}</td><td>{row.remark ?? '—'}</td></tr>)}
        </tbody></table></div> : <p className="muted">暂无特殊日历</p>}
      </section>
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>需求预测</h3><p>销售订单在冲减窗口内优先消耗预测，剩余预测进入 MRP</p></div></div>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/mrp/forecasts', { method: 'POST', body: { itemId: Number(forecastForm.itemId), warehouseId: Number(forecastForm.warehouseId), forecastDate: forecastForm.forecastDate, quantity: Number(forecastForm.quantity), forecastVersion: forecastForm.forecastVersion || undefined, remark: forecastForm.remark || undefined } }), '需求预测已创建'); }}>
          <div className="form-row">
            <Field label="物料"><Select value={forecastForm.itemId} onChange={(e) => setForecastForm({ ...forecastForm, itemId: e.target.value })} options={itemOptions} /></Field>
            <Field label="仓库"><Select value={forecastForm.warehouseId} onChange={(e) => setForecastForm({ ...forecastForm, warehouseId: e.target.value })} options={warehouseOptions} /></Field>
          </div>
          <div className="form-row">
            <Field label="预测日期"><input type="date" required value={forecastForm.forecastDate} onChange={(e) => setForecastForm({ ...forecastForm, forecastDate: e.target.value })} /></Field>
            <Field label="数量"><input type="number" min="0.001" step="0.001" required value={forecastForm.quantity} onChange={(e) => setForecastForm({ ...forecastForm, quantity: e.target.value })} /></Field>
          </div>
          <Field label="预测版本（可空，如 ROLLING）"><input placeholder="ROLLING" value={forecastForm.forecastVersion} onChange={(e) => setForecastForm({ ...forecastForm, forecastVersion: e.target.value.toUpperCase() })} /></Field>
          <Field label="备注"><input value={forecastForm.remark} onChange={(e) => setForecastForm({ ...forecastForm, remark: e.target.value })} /></Field>
          <button className="button primary">创建预测 <span>→</span></button>
        </form>
        {forecasts.length ? <div className="table-wrap" style={{ marginTop: 12 }}><table><thead><tr><th>物料</th><th>预测日</th><th>数量</th><th>版本</th><th>状态</th><th>操作</th></tr></thead><tbody>
          {forecasts.map((forecast) => <tr key={forecast.id}><td>{forecast.item_code} · {forecast.item_name}</td><td>{String(forecast.forecast_date).slice(0, 10)}</td><td>{quantity(forecast.quantity)}</td><td>{forecast.forecast_version ?? '—'}</td><td><span className="status-pill">{forecast.status}</span></td><td>{forecast.status === 'OPEN' ? <button className="table-action" onClick={() => submit(() => api(`/mrp/forecasts/${forecast.id}/cancel`, { method: 'POST' }), '预测已取消')}>取消 →</button> : <span className="muted">—</span>}</td></tr>)}
        </tbody></table></div> : <p className="muted">暂无预测</p>}
      </section>
    </div>
    <div className="workspace-grid" style={{ marginTop: 18 }}>
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>运行 MRP</h3><p>可设置时界冻结与模拟运行（不落库）</p></div></div>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/mrp/runs', { method: 'POST', body: { horizonDays: Number(runForm.horizonDays), warehouseId: runForm.warehouseId ? Number(runForm.warehouseId) : undefined, startDate: runForm.startDate || undefined, timeFenceDays: Number(runForm.timeFenceDays || 0), forecastConsumptionDays: Number(runForm.forecastConsumptionDays || 0), forecastConsumptionStrategy: runForm.forecastConsumptionStrategy, forecastVersion: runForm.forecastVersion || undefined, finiteCapacity: Boolean(runForm.finiteCapacity), autoFirmDays: Number(runForm.autoFirmDays || 0), levelCapacity: Boolean(runForm.levelCapacity), simulate: Boolean(runForm.simulate) } }), runForm.simulate ? '模拟 MRP 已完成（未落库）' : 'MRP 运行完成'); }}>
          <div className="form-row">
            <Field label="计划期天数"><input type="number" min="1" max="180" value={runForm.horizonDays} onChange={(e) => setRunForm({ ...runForm, horizonDays: e.target.value })} /></Field>
            <Field label="起始日期"><input type="date" value={runForm.startDate} onChange={(e) => setRunForm({ ...runForm, startDate: e.target.value })} /></Field>
          </div>
          <Field label="限定仓库（可空）"><Select value={runForm.warehouseId} onChange={(e) => setRunForm({ ...runForm, warehouseId: e.target.value })} options={warehouseOptions} empty="全部仓库" /></Field>
          <div className="form-row">
            <Field label="自动确认天数（接收日在该天数内自动 FIRM）"><input type="number" min="0" max="60" value={runForm.autoFirmDays} onChange={(e) => setRunForm({ ...runForm, autoFirmDays: e.target.value })} /></Field>
          </div>
          <div className="form-row">
            <Field label="时界天数"><input type="number" min="0" max="60" value={runForm.timeFenceDays} onChange={(e) => setRunForm({ ...runForm, timeFenceDays: e.target.value })} /></Field>
            <Field label="预测冲减窗口"><input type="number" min="0" max="60" value={runForm.forecastConsumptionDays} onChange={(e) => setRunForm({ ...runForm, forecastConsumptionDays: e.target.value })} /></Field>
          </div>
          <div className="form-row">
            <Field label="预测消耗策略"><Select value={runForm.forecastConsumptionStrategy} onChange={(e) => setRunForm({ ...runForm, forecastConsumptionStrategy: e.target.value })} options={[['NEAREST', '就近消耗 NEAREST'], ['FORWARD', '向前消耗 FORWARD'], ['BACKWARD', '向后消耗 BACKWARD']]} empty="就近消耗" /></Field>
            <Field label="预测版本（可空，按版本运行）"><input placeholder="ROLLING" value={runForm.forecastVersion} onChange={(e) => setRunForm({ ...runForm, forecastVersion: e.target.value.toUpperCase() })} /></Field>
          </div>
          <label className="field"><span>有限产能（按工作中心日产能顺延计划生产订单）</span><input type="checkbox" checked={runForm.finiteCapacity} onChange={(e) => setRunForm({ ...runForm, finiteCapacity: e.target.checked })} /></label>
          <label className="field"><span>能力均衡（有限产能下按剩余产能最大工作日分配）</span><input type="checkbox" checked={runForm.levelCapacity} onChange={(e) => setRunForm({ ...runForm, levelCapacity: e.target.checked })} /></label>
          <label className="field"><span>模拟运行（不写入数据库）</span><input type="checkbox" checked={runForm.simulate} onChange={(e) => setRunForm({ ...runForm, simulate: e.target.checked })} /></label>
          <button className="button primary">运行 MRP <span>→</span></button>
        </form>
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>方案对比</h3><p>比较两个 MRP 运行的提案差异</p></div></div>
        <div className="form-row">
          <Select value={compareForm.baseRunId} onChange={(e) => setCompareForm({ ...compareForm, baseRunId: e.target.value })} options={runs.map((row) => [row.id, `${row.run_no ?? row.id} · ${String(row.start_date).slice(0, 10)}`])} empty="基准运行" />
          <Select value={compareForm.compareRunId} onChange={(e) => setCompareForm({ ...compareForm, compareRunId: e.target.value })} options={runs.map((row) => [row.id, `${row.run_no ?? row.id} · ${String(row.start_date).slice(0, 10)}`])} empty="对比运行" />
          <button className="button" disabled={!compareForm.baseRunId || !compareForm.compareRunId} onClick={compare}>对比</button>
        </div>
        {comparison && <div className="info-note" style={{ marginTop: 12 }}>基准 {comparison.summary.baseProposalCount} 条 / 对比 {comparison.summary.compareProposalCount} 条 · 新增 {comparison.summary.added} · 移除 {comparison.summary.removed} · 变更 {comparison.summary.changed} · 净数量差异 {comparison.summary.netQuantityDelta}</div>}
        {comparison?.changes?.length ? <div className="table-wrap" style={{ marginTop: 12 }}><table><thead><tr><th>变更</th><th>物料</th><th>基准数量</th><th>对比数量</th><th>差异</th></tr></thead><tbody>
          {comparison.changes.map((change, index) => <tr key={`${change.itemId}-${index}`}><td>{change.changeType}</td><td>{change.itemCode ?? change.itemId}</td><td>{quantity(change.baseQuantity)}</td><td>{quantity(change.compareQuantity)}</td><td>{quantity(change.delta)}</td></tr>)}
        </tbody></table></div> : null}
        <h3 className="section-heading">最近运行</h3>
        {runs.length ? <div className="table-wrap"><table><thead><tr><th>运行</th><th>起始日</th><th>时界</th><th>有限产能</th><th>提案</th><th>状态</th></tr></thead><tbody>
          {runs.slice(0, 10).map((row) => <tr key={row.id}><td className="code">{row.run_no ?? row.id}</td><td>{String(row.start_date).slice(0, 10)}</td><td>{row.time_fence_days ?? 0}</td><td>{Number(row.finite_capacity) === 1 ? '是' : '否'}</td><td>{row.proposal_count ?? '—'}</td><td><span className="status-pill">{row.status}</span></td></tr>)}
        </tbody></table></div> : <p className="muted">暂无 MRP 运行</p>}
      </section>
    </div>
  </>;
}

function FinanceDeepPage({ data, run }) {
  const [tab, setTab] = useState('currency');
  const [loadError, setLoadError] = useState('');
  const [currencies, setCurrencies] = useState([]);
  const [rates, setRates] = useState([]);
  const [taxCodes, setTaxCodes] = useState([]);
  const [proposals, setProposals] = useState([]);
  const [statements, setStatements] = useState([]);
  const [assets, setAssets] = useState([]);
  const [reports, setReports] = useState(null);
  const [convertForm, setConvertForm] = useState({ amount: '100', from: 'USD', to: 'CNY', date: addDaysText(0) });
  const [convertResult, setConvertResult] = useState(null);
  const [rateForm, setRateForm] = useState({ fromCurrency: 'USD', toCurrency: 'CNY', rate: '7.2', effectiveDate: addDaysText(0) });
  const [taxForm, setTaxForm] = useState({ taxCodeCode: 'VAT13', amount: '100', taxInclusive: false });
  const [taxResult, setTaxResult] = useState(null);
  const [taxSummary, setTaxSummary] = useState(null);
  const [proposalForm, setProposalForm] = useState({ supplierId: '', includeNotDueDays: '30', bankAccountCode: '1002' });
  const [statementForm, setStatementForm] = useState({ statementNo: '', bankAccountCode: '1002', statementDate: addDaysText(0), amount: '100', direction: 'CREDIT', counterpartyName: '' });
  const [assetForm, setAssetForm] = useState({ name: '', acquisitionDate: addDaysText(0), acquisitionCost: '1200', residualValue: '0', usefulLifeMonths: '12' });
  const [periodForm, setPeriodForm] = useState({ period: addDaysText(0).slice(0, 7), ledgerId: '1' });
  const [adjustForm, setAdjustForm] = useState({ reason: '期末审计调整', debitAccount: '6602', creditAccount: '1602', amount: '50', ledgerId: '1' });
  const [settleForm, setSettleForm] = useState({ partyType: 'CUSTOMER', partyId: '' });
  const load = async () => {
    try {
      const [currencyRows, rateRows, taxRows, proposalRows, statementRows, assetRows] = await Promise.all([
        api('/finance/currencies'), api('/finance/exchange-rates'), api('/finance/tax-codes'), api('/finance/payment-proposals'),
        api('/finance/bank-statements'), api('/finance/fixed-assets'),
      ]);
      setCurrencies(currencyRows); setRates(rateRows); setTaxCodes(taxRows); setProposals(proposalRows);
      setStatements(statementRows); setAssets(assetRows); setLoadError('');
    } catch (cause) { setLoadError(cause.message); }
  };
  useEffect(() => { load(); }, []);
  const submit = async (action, message) => { await run(action, message); await load(); };
  const loadReport = async (period = periodForm.period, ledgerId = periodForm.ledgerId) => {
    try { setReports(await api(`/finance/reports/statutory?period=${period}&ledgerId=${ledgerId}`)); setLoadError(''); }
    catch (cause) { setLoadError(cause.message); }
  };
  const supplierOptions = (data.suppliers ?? []).map((row) => [row.id, `${row.code} · ${row.name}`]);
  const tabs = [['currency', '币种与汇率'], ['tax', '税码与税务'], ['payment', '付款建议'], ['bank', '银行对账'], ['assets', '固定资产'], ['reports', '法定报表'], ['adjust', '期间调整 / 自动核销']];
  return <>
    <SectionTitle title="资金、税务与固定资产" description="外币与汇率、税务处理、付款建议、银行对账、固定资产和期间调整"><span className="counter-chip">{data.dashboard?.period?.period_code ?? '—'}</span></SectionTitle>
    {loadError && <div className="alert error">{loadError}</div>}
    <div className="form-row" style={{ marginBottom: 14 }}>{tabs.map(([key, label]) => <button key={key} className={`button ${tab === key ? 'primary' : ''}`} onClick={() => setTab(key)}>{label}</button>)}</div>
    {tab === 'currency' && <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>币种与汇率</h3><p>支持直接、反向与经本位币的交叉汇率</p></div></div>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/finance/exchange-rates', { method: 'POST', body: { fromCurrency: rateForm.fromCurrency, toCurrency: rateForm.toCurrency, rate: Number(rateForm.rate), effectiveDate: rateForm.effectiveDate } }), '汇率已保存'); }}>
          <div className="form-row">
            <Field label="来源币种"><input maxLength="3" required value={rateForm.fromCurrency} onChange={(e) => setRateForm({ ...rateForm, fromCurrency: e.target.value.toUpperCase() })} /></Field>
            <Field label="目标币种"><input maxLength="3" required value={rateForm.toCurrency} onChange={(e) => setRateForm({ ...rateForm, toCurrency: e.target.value.toUpperCase() })} /></Field>
          </div>
          <div className="form-row">
            <Field label="汇率"><input type="number" min="0.000001" step="0.000001" required value={rateForm.rate} onChange={(e) => setRateForm({ ...rateForm, rate: e.target.value })} /></Field>
            <Field label="生效日期"><input type="date" required value={rateForm.effectiveDate} onChange={(e) => setRateForm({ ...rateForm, effectiveDate: e.target.value })} /></Field>
          </div>
          <button className="button primary">保存汇率</button>
        </form>
        <h3 className="section-heading">币种折算</h3>
        <div className="form-row">
          <input style={{ width: 90 }} type="number" value={convertForm.amount} onChange={(e) => setConvertForm({ ...convertForm, amount: e.target.value })} />
          <input style={{ width: 64 }} maxLength="3" value={convertForm.from} onChange={(e) => setConvertForm({ ...convertForm, from: e.target.value.toUpperCase() })} />
          <input style={{ width: 64 }} maxLength="3" value={convertForm.to} onChange={(e) => setConvertForm({ ...convertForm, to: e.target.value.toUpperCase() })} />
          <button className="button" onClick={async () => { try { setConvertResult(await api(`/finance/currency/convert?amount=${convertForm.amount}&from=${convertForm.from}&to=${convertForm.to}&date=${convertForm.date}`)); setLoadError(''); } catch (cause) { setLoadError(cause.message); } }}>折算</button>
        </div>
        {convertResult && <div className="info-note" style={{ marginTop: 10 }}>汇率 {convertResult.rate} · 折算结果 {money(convertResult.convertedCents / 100)}</div>}
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>已配置汇率</h3><p>{currencies.length} 个币种 · {rates.length} 条汇率</p></div></div>
        <div className="table-wrap"><table><thead><tr><th>币种</th><th>名称</th><th>符号</th><th>本位币</th></tr></thead><tbody>
          {currencies.map((currency) => <tr key={currency.code}><td className="code">{currency.code}</td><td>{currency.name}</td><td>{currency.symbol ?? '—'}</td><td>{Number(currency.is_base) === 1 ? '是' : '否'}</td></tr>)}
        </tbody></table></div>
        <h3 className="section-heading">汇率</h3>
        <div className="table-wrap"><table><thead><tr><th>来源</th><th>目标</th><th>汇率</th><th>生效日</th></tr></thead><tbody>
          {rates.map((rate) => <tr key={rate.id}><td>{rate.from_currency}</td><td>{rate.to_currency}</td><td>{rate.rate}</td><td>{String(rate.effective_date).slice(0, 10)}</td></tr>)}
        </tbody></table></div>
      </section>
    </div>}
    {tab === 'tax' && <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>税码与税额计算</h3><p>销项税按含税/不含税金额计算</p></div></div>
        <div className="form-stack">
          <Field label="税码"><Select value={taxForm.taxCodeCode} onChange={(e) => setTaxForm({ ...taxForm, taxCodeCode: e.target.value })} options={taxCodes.map((code) => [code.code, `${code.code} · ${code.name} · ${code.rate_percent}%`])} /></Field>
          <Field label="金额"><input type="number" min="0" step="0.01" value={taxForm.amount} onChange={(e) => setTaxForm({ ...taxForm, amount: e.target.value })} /></Field>
          <label className="field"><span>金额含税</span><input type="checkbox" checked={taxForm.taxInclusive} onChange={(e) => setTaxForm({ ...taxForm, taxInclusive: e.target.checked })} /></label>
          <div className="form-row">
            <button className="button primary" onClick={async () => { try { setTaxResult(await api('/finance/tax/calculate', { method: 'POST', body: { taxCodeCode: taxForm.taxCodeCode, amount: Number(taxForm.amount), taxInclusive: taxForm.taxInclusive } })); setLoadError(''); } catch (cause) { setLoadError(cause.message); } }}>计算税额</button>
            <button className="button" onClick={async () => { try { setTaxSummary(await api(`/finance/tax-summary?period=${addDaysText(0).slice(0, 7)}`)); setLoadError(''); } catch (cause) { setLoadError(cause.message); } }}>查看期间税汇总</button>
          </div>
        </div>
        {taxResult && <div className="info-note" style={{ marginTop: 10 }}>不含税 {money(taxResult.subtotalCents / 100)} · 税额 {money(taxResult.taxCents / 100)} · 价税合计 {money(taxResult.totalCents / 100)}</div>}
        {taxSummary && <div className="info-note" style={{ marginTop: 10 }}>销项税 {money(taxSummary.outputTaxCents / 100)} · 进项税 {money(taxSummary.inputTaxCents / 100)} · 应纳增值税 {money(taxSummary.netTaxPayableCents / 100)}</div>}
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>税码</h3><p>{taxCodes.length} 个税码</p></div></div>
        <div className="table-wrap"><table><thead><tr><th>税码</th><th>名称</th><th>类型</th><th>税率</th><th>科目</th></tr></thead><tbody>
          {taxCodes.map((code) => <tr key={code.id}><td className="code">{code.code}</td><td>{code.name}</td><td>{code.tax_type}</td><td>{code.rate_percent}%</td><td>{code.tax_account_code ?? '—'}</td></tr>)}
        </tbody></table></div>
      </section>
    </div>}
    {tab === 'payment' && <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>付款建议</h3><p>按供应商未清应付生成，自动计算现金折扣，提交审批后由另一人审批执行</p></div></div>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/finance/payment-proposals', { method: 'POST', body: { supplierId: Number(proposalForm.supplierId), includeNotDueDays: Number(proposalForm.includeNotDueDays), bankAccountCode: proposalForm.bankAccountCode || undefined } }), '付款建议已生成'); }}>
          <Field label="供应商"><Select value={proposalForm.supplierId} onChange={(e) => setProposalForm({ ...proposalForm, supplierId: e.target.value })} options={supplierOptions} /></Field>
          <Field label="包含未来到期天数"><input type="number" min="0" max="365" value={proposalForm.includeNotDueDays} onChange={(e) => setProposalForm({ ...proposalForm, includeNotDueDays: e.target.value })} /></Field>
          <button className="button primary">生成付款建议</button>
        </form>
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>付款建议列表</h3><p>{proposals.length} 条</p></div><button className="text-button" onClick={() => submit(async () => {}, '已刷新')}>刷新</button></div>
        <div className="table-wrap"><table><thead><tr><th>建议号</th><th>供应商</th><th>应付</th><th>折扣</th><th>实付</th><th>状态</th><th>操作</th></tr></thead><tbody>
          {proposals.map((proposal) => <tr key={proposal.id}>
            <td className="code">{proposal.proposal_no}</td><td>{proposal.supplier_name ?? proposal.supplier_id}</td>
            <td>{money(Number(proposal.total_amount_cents) / 100)}</td><td>{money(Number(proposal.discount_amount_cents) / 100)}</td><td>{money(Number(proposal.net_amount_cents) / 100)}</td>
            <td><span className="status-pill">{proposal.status}</span></td>
            <td>
              {proposal.status === 'DRAFT' && <button className="table-action" onClick={() => submit(() => api(`/finance/payment-proposals/${proposal.id}/submit`, { method: 'POST' }), '付款建议已提交审批（制单人与审批人需不同）')}>提交审批 →</button>}
              {proposal.status === 'SUBMITTED' && <span className="muted">待平台治理中审批</span>}
              {proposal.status === 'APPROVED' && <button className="table-action" onClick={() => submit(() => api(`/finance/payment-proposals/${proposal.id}/execute`, { method: 'POST', body: {} }), '付款已执行并生成银行文件')}>执行付款 →</button>}
              {['DRAFT', 'SUBMITTED', 'APPROVED'].includes(proposal.status) && <button className="table-action" onClick={() => submit(() => api(`/finance/payment-proposals/${proposal.id}/cancel`, { method: 'POST' }), '付款建议已取消')}>取消</button>}
            </td>
          </tr>)}
        </tbody></table></div>
      </section>
    </div>}
    {tab === 'bank' && <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>导入银行流水</h3><p>导入后可按方向/金额/科目自动匹配现金单据</p></div></div>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/finance/bank-statements', { method: 'POST', body: { statementNo: statementForm.statementNo || undefined, bankAccountCode: statementForm.bankAccountCode, statementDate: statementForm.statementDate, lines: [{ lineNo: 1, amount: Number(statementForm.amount), direction: statementForm.direction, counterpartyName: statementForm.counterpartyName || undefined }] } }), '银行对账单已导入'); }}>
          <div className="form-row">
            <Field label="对账单号（可空）"><input value={statementForm.statementNo} onChange={(e) => setStatementForm({ ...statementForm, statementNo: e.target.value })} /></Field>
            <Field label="银行科目"><input value={statementForm.bankAccountCode} onChange={(e) => setStatementForm({ ...statementForm, bankAccountCode: e.target.value })} /></Field>
          </div>
          <div className="form-row">
            <Field label="金额"><input type="number" min="0.01" step="0.01" required value={statementForm.amount} onChange={(e) => setStatementForm({ ...statementForm, amount: e.target.value })} /></Field>
            <Field label="方向"><Select value={statementForm.direction} onChange={(e) => setStatementForm({ ...statementForm, direction: e.target.value })} options={[['CREDIT', '收入 CREDIT'], ['DEBIT', '支出 DEBIT']]} empty="收入" /></Field>
          </div>
          <Field label="对方户名"><input value={statementForm.counterpartyName} onChange={(e) => setStatementForm({ ...statementForm, counterpartyName: e.target.value })} /></Field>
          <button className="button primary">导入对账单</button>
        </form>
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>银行对账单</h3><p>{statements.length} 份</p></div></div>
        {statements.length ? <div className="table-wrap"><table><thead><tr><th>对账单号</th><th>银行科目</th><th>日期</th><th>明细</th><th>已匹配</th><th>状态</th><th>操作</th></tr></thead><tbody>
          {statements.map((statement) => <tr key={statement.id}>
            <td className="code">{statement.statement_no}</td><td>{statement.bank_account_code}</td><td>{String(statement.statement_date).slice(0, 10)}</td>
            <td>{statement.line_count ?? '—'}</td><td>{statement.matched_count ?? 0}</td><td><span className="status-pill">{statement.status}</span></td>
            <td><button className="table-action" onClick={() => submit(() => api(`/finance/bank-statements/${statement.id}/auto-match`, { method: 'POST' }), '银行流水自动匹配完成')}>自动匹配 →</button></td>
          </tr>)}
        </tbody></table></div> : <p className="muted">暂无对账单</p>}
      </section>
    </div>}
    {tab === 'assets' && <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>固定资产</h3><p>按直线法计提月度折旧</p></div></div>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/finance/fixed-assets', { method: 'POST', body: { name: assetForm.name, acquisitionDate: assetForm.acquisitionDate, acquisitionCost: Number(assetForm.acquisitionCost), residualValue: Number(assetForm.residualValue), usefulLifeMonths: Number(assetForm.usefulLifeMonths) } }), '固定资产卡片已创建'); }}>
          <Field label="资产名称"><input required value={assetForm.name} onChange={(e) => setAssetForm({ ...assetForm, name: e.target.value })} /></Field>
          <div className="form-row">
            <Field label="购置日期"><input type="date" required value={assetForm.acquisitionDate} onChange={(e) => setAssetForm({ ...assetForm, acquisitionDate: e.target.value })} /></Field>
            <Field label="购置原值"><input type="number" min="0.01" step="0.01" required value={assetForm.acquisitionCost} onChange={(e) => setAssetForm({ ...assetForm, acquisitionCost: e.target.value })} /></Field>
          </div>
          <div className="form-row">
            <Field label="残值"><input type="number" min="0" step="0.01" value={assetForm.residualValue} onChange={(e) => setAssetForm({ ...assetForm, residualValue: e.target.value })} /></Field>
            <Field label="使用月数"><input type="number" min="1" max="600" required value={assetForm.usefulLifeMonths} onChange={(e) => setAssetForm({ ...assetForm, usefulLifeMonths: e.target.value })} /></Field>
          </div>
          <button className="button primary">创建资产</button>
        </form>
        <div className="form-stack" style={{ marginTop: 12 }}>
          <button className="button" onClick={() => submit(() => api('/finance/depreciation/run', { method: 'POST', body: { periodCode: addDaysText(0).slice(0, 7) } }), '当期折旧已计提')}>运行当期折旧 →</button>
        </div>
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>资产卡片</h3><p>{assets.length} 项</p></div></div>
        {assets.length ? <div className="table-wrap"><table><thead><tr><th>资产编号</th><th>名称</th><th>原值</th><th>累计折旧</th><th>月折旧</th><th>状态</th><th>操作</th></tr></thead><tbody>
          {assets.map((asset) => <tr key={asset.id}>
            <td className="code">{asset.asset_no}</td><td>{asset.name}</td><td>{money(Number(asset.acquisition_cost_cents) / 100)}</td>
            <td>{money(Number(asset.accumulated_depreciation_cents) / 100)}</td><td>{money(Number(asset.monthly_depreciation_cents ?? 0) / 100)}</td>
            <td><span className="status-pill">{asset.status}</span></td>
            <td>{asset.status === 'ACTIVE' ? <button className="table-action" onClick={() => submit(() => api(`/finance/fixed-assets/${asset.id}/dispose`, { method: 'POST', body: {} }), '资产已处置')}>处置 →</button> : <span className="muted">—</span>}</td>
          </tr>)}
        </tbody></table></div> : <p className="muted">暂无固定资产</p>}
      </section>
    </div>}
    {tab === 'reports' && <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>法定报表</h3><p>按账簿隔离查询资产负债表、利润表与试算平衡表</p></div></div>
        <div className="form-row">
          <input type="month" value={periodForm.period} onChange={(e) => setPeriodForm({ ...periodForm, period: e.target.value })} />
          <input style={{ width: 80 }} type="number" min="1" value={periodForm.ledgerId} onChange={(e) => setPeriodForm({ ...periodForm, ledgerId: e.target.value })} placeholder="账簿ID" />
          <button className="button primary" onClick={() => loadReport()}>查询报表</button>
        </div>
        {reports && <div className="form-stack" style={{ marginTop: 12 }}>
          <div className="info-note">资产负债表平衡：{reports.balanceSheet?.balanced ? '是' : '否'} · 资产合计 {money((reports.balanceSheet?.assets?.totalCents ?? 0) / 100)} · 试算平衡：{reports.trialBalance?.balanced ? '是' : '否'} · 净利润 {money((reports.incomeStatement?.netIncomeCents ?? 0) / 100)}</div>
        </div>}
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>报表数据</h3><p>当前查询账簿：{periodForm.ledgerId}</p></div></div>
        {reports ? <div className="table-wrap"><table><thead><tr><th>科目</th><th>名称</th><th>借方</th><th>贷方</th><th>余额</th></tr></thead><tbody>
          {(reports.trialBalance?.accounts ?? []).map((account) => <tr key={account.account_code}><td className="code">{account.account_code}</td><td>{account.account_name}</td><td>{money(Number(account.debit_cents) / 100)}</td><td>{money(Number(account.credit_cents) / 100)}</td><td>{money(Number(account.balance_cents ?? 0) / 100)}</td></tr>)}
        </tbody></table></div> : <Empty text="请输入期间与账簿查询报表" />}
      </section>
    </div>}
    {tab === 'adjust' && <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>期间调整凭证</h3><p>按手工分录录入并归属指定账簿</p></div></div>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/finance/period-adjustments', { method: 'POST', body: { reason: adjustForm.reason, voucherDate: addDaysText(0), ledgerId: Number(adjustForm.ledgerId || 1), lines: [{ accountCode: adjustForm.debitAccount, debit: Number(adjustForm.amount) }, { accountCode: adjustForm.creditAccount, credit: Number(adjustForm.amount) }] } }), '期间调整凭证已过账'); }}>
          <Field label="调整原因"><input required value={adjustForm.reason} onChange={(e) => setAdjustForm({ ...adjustForm, reason: e.target.value })} /></Field>
          <div className="form-row">
            <Field label="借方科目"><input required value={adjustForm.debitAccount} onChange={(e) => setAdjustForm({ ...adjustForm, debitAccount: e.target.value })} /></Field>
            <Field label="贷方科目"><input required value={adjustForm.creditAccount} onChange={(e) => setAdjustForm({ ...adjustForm, creditAccount: e.target.value })} /></Field>
          </div>
          <div className="form-row">
            <Field label="金额"><input type="number" min="0.01" step="0.01" required value={adjustForm.amount} onChange={(e) => setAdjustForm({ ...adjustForm, amount: e.target.value })} /></Field>
            <Field label="账簿ID"><input type="number" min="1" value={adjustForm.ledgerId} onChange={(e) => setAdjustForm({ ...adjustForm, ledgerId: e.target.value })} /></Field>
          </div>
          <button className="button primary">过账调整凭证</button>
        </form>
      </section>
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>往来自动核销</h3><p>按最早到期未清项自动核销</p></div></div>
        <div className="form-stack">
          <Field label="往来类型"><Select value={settleForm.partyType} onChange={(e) => setSettleForm({ ...settleForm, partyType: e.target.value })} options={[['CUSTOMER', '客户'], ['SUPPLIER', '供应商']]} empty="客户" /></Field>
          <Field label="往来单位ID"><input type="number" min="1" required value={settleForm.partyId} onChange={(e) => setSettleForm({ ...settleForm, partyId: e.target.value })} /></Field>
          <button className="button" onClick={() => submit(() => api('/finance/auto-settle', { method: 'POST', body: { partyType: settleForm.partyType, partyId: Number(settleForm.partyId) } }), '往来自动核销完成')}>执行自动核销 →</button>
        </div>
      </section>
    </div>}
  </>;
}

function PlatformPage({ run }) {
  const [tab, setTab] = useState('access');
  const [loadError, setLoadError] = useState('');
  const [roles, setRoles] = useState([]);
  const [users, setUsers] = useState([]);
  const [approvals, setApprovals] = useState([]);
  const [policies, setPolicies] = useState([]);
  const [approvalDetail, setApprovalDetail] = useState(null);
  const [policyForm, setPolicyForm] = useState({ requestType: 'GENERIC', minAmountCents: '0', maxAmountCents: '', stepNo: '1', requiredRoleCode: '' });
  const [companies, setCompanies] = useState([]);
  const [orgUnits, setOrgUnits] = useState([]);
  const [ledgers, setLedgers] = useState([]);
  const [versions, setVersions] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [roleForm, setRoleForm] = useState({ code: '', name: '', permissions: 'warehouse:read,report:read' });
  const [userForm, setUserForm] = useState({ username: '', displayName: '', roleCode: '', apiToken: '', companyId: '', dataScope: 'ALL', orgUnitId: '' });
  const [companyForm, setCompanyForm] = useState({ code: '', name: '', baseCurrencyCode: 'CNY' });
  const [orgForm, setOrgForm] = useState({ companyId: '', code: '', name: '', orgType: 'DEPARTMENT' });
  const [ledgerForm, setLedgerForm] = useState({ code: '', name: '', companyId: '1', currencyCode: 'CNY', ledgerType: 'SECONDARY' });
  const [versionForm, setVersionForm] = useState({ entityType: 'ITEM', entityId: '', validFrom: addDaysText(0) });
  const [decisionForm, setDecisionForm] = useState({ checker: '', note: '' });
  const load = async () => {
    try {
      const [roleRows, userRows, approvalRows, companyRows, orgRows, ledgerRows, versionRows, auditRows, policyRows] = await Promise.all([
        api('/platform/roles'), api('/platform/users'), api('/platform/approvals'), api('/platform/companies'),
        api('/platform/org-units'), api('/platform/ledgers'), api('/platform/master-versions'), api('/audit/logs?limit=50'), api('/platform/approval-policies'),
      ]);
      setRoles(roleRows); setUsers(userRows); setApprovals(approvalRows); setCompanies(companyRows); setOrgUnits(orgRows);
      setLedgers(ledgerRows); setVersions(versionRows); setAuditLogs(auditRows); setPolicies(policyRows); setLoadError('');
    } catch (cause) { setLoadError(cause.message); }
  };
  useEffect(() => { load(); }, []);
  const submit = async (action, message) => { await run(action, message); await load(); };
  const tabs = [['access', '角色与用户'], ['approval', '审批流'], ['org', '公司 / 组织 / 账簿'], ['versions', '主数据版本'], ['audit', '审计日志']];
  return <>
    <SectionTitle title="平台治理" description="角色权限、用户与 API Token、审批流 maker-checker、公司组织账簿主数据、版本与审计日志" />
    {loadError && <div className="alert error">{loadError}</div>}
    <div className="form-row" style={{ marginBottom: 14 }}>{tabs.map(([key, label]) => <button key={key} className={`button ${tab === key ? 'primary' : ''}`} onClick={() => setTab(key)}>{label}</button>)}</div>
    {tab === 'access' && <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>角色与用户</h3><p>在右上角输入用户 API Token 即可以该用户身份调用；留空为系统管理员</p></div></div>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/platform/roles', { method: 'POST', body: { code: roleForm.code, name: roleForm.name, permissions: roleForm.permissions.split(',').map((permission) => permission.trim()).filter(Boolean) } }), '角色已创建'); }}>
          <div className="form-row">
            <Field label="角色编码"><input required value={roleForm.code} onChange={(e) => setRoleForm({ ...roleForm, code: e.target.value })} /></Field>
            <Field label="角色名称"><input required value={roleForm.name} onChange={(e) => setRoleForm({ ...roleForm, name: e.target.value })} /></Field>
          </div>
          <Field label="权限点（逗号分隔，支持 * 与 前缀:*）"><input value={roleForm.permissions} onChange={(e) => setRoleForm({ ...roleForm, permissions: e.target.value })} /></Field>
          <button className="button primary">创建角色</button>
        </form>
        <h3 className="section-heading">用户</h3>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/platform/users', { method: 'POST', body: { username: userForm.username, displayName: userForm.displayName || undefined, roleCode: userForm.roleCode, apiToken: userForm.apiToken || undefined, companyId: userForm.companyId ? Number(userForm.companyId) : undefined, dataScope: userForm.dataScope, orgUnitId: userForm.dataScope === 'ORG' && userForm.orgUnitId ? Number(userForm.orgUnitId) : undefined } }), '用户已创建'); }}>
          <div className="form-row">
            <Field label="用户名"><input required value={userForm.username} onChange={(e) => setUserForm({ ...userForm, username: e.target.value })} /></Field>
            <Field label="显示名"><input value={userForm.displayName} onChange={(e) => setUserForm({ ...userForm, displayName: e.target.value })} /></Field>
          </div>
          <Field label="角色"><Select value={userForm.roleCode} onChange={(e) => setUserForm({ ...userForm, roleCode: e.target.value })} options={roles.map((role) => [role.code, `${role.code} · ${role.name}`])} /></Field>
          <div className="form-row">
            <Field label="所属公司（可空，全局）"><Select value={userForm.companyId} onChange={(e) => setUserForm({ ...userForm, companyId: e.target.value })} options={companies.map((company) => [company.id, `${company.code} · ${company.name}`])} empty="全局（不限公司）" /></Field>
            <Field label="数据范围"><Select value={userForm.dataScope} onChange={(e) => setUserForm({ ...userForm, dataScope: e.target.value })} options={[['ALL', '全部数据 ALL'], ['COMPANY', '仅本公司 COMPANY'], ['ORG', '仅本组织 ORG']]} empty="全部数据" /></Field>
          </div>
          {userForm.dataScope === 'ORG' && <Field label="所属组织单元（ORG 必填）"><Select value={userForm.orgUnitId} onChange={(e) => setUserForm({ ...userForm, orgUnitId: e.target.value })} options={orgUnits.map((unit) => [unit.id, `${unit.code} · ${unit.name} · ${unit.company_name ?? unit.company_id}`])} empty="选择组织单元" /></Field>}
          <Field label="API Token（可空，自动生成）"><input value={userForm.apiToken} onChange={(e) => setUserForm({ ...userForm, apiToken: e.target.value })} /></Field>
          <button className="button">创建用户</button>
        </form>
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>角色</h3><p>{roles.length} 个角色</p></div></div>
        <div className="table-wrap"><table><thead><tr><th>编码</th><th>名称</th><th>权限</th></tr></thead><tbody>
          {roles.map((role) => <tr key={role.code}><td className="code">{role.code}</td><td>{role.name}</td><td>{role.permissions.join(', ')}</td></tr>)}
        </tbody></table></div>
        <h3 className="section-heading">用户</h3>
        <div className="table-wrap"><table><thead><tr><th>用户名</th><th>显示名</th><th>角色</th><th>公司 / 数据范围</th><th>状态</th><th>操作</th></tr></thead><tbody>
          {users.map((user) => <tr key={user.id}>
            <td className="code">{user.username}</td><td>{user.display_name}</td><td>{user.role_code}</td><td>{user.company_name ?? '—'}<small className="cell-sub">{user.data_scope ?? 'ALL'}</small></td><td>{Number(user.active_flag) === 1 ? '启用' : '停用'}</td>
            <td>{Number(user.active_flag) === 1 && user.username !== 'admin' ? <button className="table-action" onClick={() => submit(() => api(`/platform/users/${user.id}/deactivate`, { method: 'POST' }), '用户已停用')}>停用 →</button> : <span className="muted">—</span>}</td>
          </tr>)}
        </tbody></table></div>
      </section>
    </div>}
    {tab === 'approval' && <div className="workspace-grid">
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>审批列表</h3><p>制单人不能审批自己提交的请求（maker-checker）</p></div></div>
        <div className="form-stack">
          <div className="form-row">
            <Field label="审批人 checker"><input value={decisionForm.checker} onChange={(e) => setDecisionForm({ ...decisionForm, checker: e.target.value })} /></Field>
            <Field label="审批意见"><input value={decisionForm.note} onChange={(e) => setDecisionForm({ ...decisionForm, note: e.target.value })} /></Field>
          </div>
        </div>
        <div className="table-wrap"><table><thead><tr><th>请求</th><th>类型</th><th>金额</th><th>制单人</th><th>状态</th><th>操作</th></tr></thead><tbody>
          {approvals.map((approval) => <tr key={approval.id}>
            <td>{approval.title}<small className="cell-sub">{approval.reference_type} #{approval.reference_id}</small></td><td>{approval.request_type}</td>
            <td>{money(Number(approval.amount_cents) / 100)}</td><td>{approval.maker}</td><td><span className="status-pill">{approval.status}</span></td>
            <td>{approval.status === 'PENDING' ? <div className="form-row">
              <button className="table-action" onClick={() => submit(() => api(`/platform/approvals/${approval.id}/decision`, { method: 'POST', body: { decision: 'APPROVE', checker: decisionForm.checker || undefined, note: decisionForm.note || undefined } }), '审批已通过')}>通过 →</button>
              <button className="table-action" onClick={() => submit(() => api(`/platform/approvals/${approval.id}/decision`, { method: 'POST', body: { decision: 'REJECT', checker: decisionForm.checker || undefined, note: decisionForm.note || undefined } }), '审批已驳回')}>驳回</button>
            </div> : <span className="muted">{approval.checker ?? '—'}</span>}<button className="table-action" onClick={async () => { try { setApprovalDetail(await api(`/platform/approvals/${approval.id}`)); setLoadError(''); } catch (cause) { setLoadError(cause.message); } }}>步骤 →</button></td>
          </tr>)}
        </tbody></table></div>
      </section>
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>发起通用审批</h3><p>用于验证 maker-checker 规则</p></div></div>
        <div className="form-stack">
          <button className="button" onClick={() => submit(() => api('/platform/approvals', { method: 'POST', body: { requestType: 'GENERIC', referenceType: 'MANUAL', referenceId: Date.now() % 100000, title: '手工审批请求', amountCents: 10000, maker: 'ui-maker' } }), '审批请求已发起')}>发起测试审批 <span>→</span></button>
        </div>
      </section>
      <div className="workspace-grid" style={{ marginTop: 18 }}>
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>多级审批矩阵</h3><p>按单据类型与金额区间匹配步骤，依次校验步骤角色；审批人角色不符会被拒绝</p></div></div>
          <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/platform/approval-policies', { method: 'POST', body: { requestType: policyForm.requestType, minAmountCents: Number(policyForm.minAmountCents || 0), maxAmountCents: policyForm.maxAmountCents === '' ? null : Number(policyForm.maxAmountCents), stepNo: Number(policyForm.stepNo || 1), requiredRoleCode: policyForm.requiredRoleCode } }), '审批策略步骤已保存'); }}>
            <div className="form-row">
              <Field label="单据类型（如 PURCHASE_ORDER / GENERIC）"><input required maxLength="32" value={policyForm.requestType} onChange={(e) => setPolicyForm({ ...policyForm, requestType: e.target.value.toUpperCase() })} /></Field>
              <Field label="步骤序号"><input type="number" min="1" max="20" value={policyForm.stepNo} onChange={(e) => setPolicyForm({ ...policyForm, stepNo: e.target.value })} /></Field>
            </div>
            <div className="form-row">
              <Field label="最小金额（分）"><input type="number" min="0" value={policyForm.minAmountCents} onChange={(e) => setPolicyForm({ ...policyForm, minAmountCents: e.target.value })} /></Field>
              <Field label="最大金额（分，留空为不限）"><input type="number" min="0" value={policyForm.maxAmountCents} onChange={(e) => setPolicyForm({ ...policyForm, maxAmountCents: e.target.value })} /></Field>
            </div>
            <Field label="要求角色"><Select value={policyForm.requiredRoleCode} onChange={(e) => setPolicyForm({ ...policyForm, requiredRoleCode: e.target.value })} options={roles.map((role) => [role.code, `${role.code} · ${role.name}`])} empty="选择审批角色" /></Field>
            <button className="button primary">添加审批步骤</button>
          </form>
        </section>
        <section className="panel table-panel">
          <div className="panel-head"><div><h3>审批策略</h3><p>{policies.length} 个步骤 · 无匹配策略的审批请求单步通过</p></div></div>
          {policies.length ? <div className="table-wrap"><table><thead><tr><th>单据类型</th><th>步骤</th><th>金额区间（分）</th><th>要求角色</th></tr></thead><tbody>
            {policies.map((policy) => <tr key={policy.id}><td className="code">{policy.request_type}</td><td>{policy.step_no}</td><td>{Number(policy.min_amount_cents ?? 0)} ~ {policy.max_amount_cents === null || policy.max_amount_cents === undefined ? '不限' : Number(policy.max_amount_cents)}</td><td>{policy.required_role_code}</td></tr>)}
          </tbody></table></div> : <p className="muted">暂无审批策略</p>}
          {approvalDetail && <div style={{ marginTop: 12 }}>
            <h3 className="section-heading">审批步骤 · {approvalDetail.title}</h3>
            <div className="info-note">当前步骤 {approvalDetail.currentStep ?? 0} / 共 {approvalDetail.totalSteps ?? 0} 步 · 状态 {approvalDetail.status} · 金额 {money(Number(approvalDetail.amount_cents ?? 0) / 100)}</div>
            {(approvalDetail.steps ?? []).length ? <div className="table-wrap" style={{ marginTop: 10 }}><table><thead><tr><th>步骤</th><th>要求角色</th><th>状态</th><th>审批人</th><th>意见</th></tr></thead><tbody>
              {approvalDetail.steps.map((step) => <tr key={step.id ?? step.step_no}><td>{step.step_no}</td><td>{step.required_role_code}</td><td><span className="status-pill">{step.status}</span></td><td>{step.approver ?? '—'}</td><td>{step.note ?? '—'}</td></tr>)}
            </tbody></table></div> : <p className="muted" style={{ marginTop: 8 }}>该请求未匹配审批策略，按单步审批处理</p>}
          </div>}
        </section>
      </div>
    </div>}
    {tab === 'org' && <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>公司 / 组织 / 账簿</h3><p>账簿按公司归属，支撑多账簿报表隔离</p></div></div>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/platform/companies', { method: 'POST', body: { code: companyForm.code, name: companyForm.name, baseCurrencyCode: companyForm.baseCurrencyCode || undefined } }), '公司已创建'); }}>
          <div className="form-row">
            <Field label="公司编码"><input required value={companyForm.code} onChange={(e) => setCompanyForm({ ...companyForm, code: e.target.value })} /></Field>
            <Field label="公司名称"><input required value={companyForm.name} onChange={(e) => setCompanyForm({ ...companyForm, name: e.target.value })} /></Field>
          </div>
          <button className="button primary">创建公司</button>
        </form>
        <h3 className="section-heading">组织单元</h3>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/platform/org-units', { method: 'POST', body: { companyId: Number(orgForm.companyId), code: orgForm.code, name: orgForm.name, orgType: orgForm.orgType || undefined } }), '组织单元已创建'); }}>
          <div className="form-row">
            <Field label="公司"><Select value={orgForm.companyId} onChange={(e) => setOrgForm({ ...orgForm, companyId: e.target.value })} options={companies.map((company) => [company.id, `${company.code} · ${company.name}`])} /></Field>
            <Field label="编码"><input required value={orgForm.code} onChange={(e) => setOrgForm({ ...orgForm, code: e.target.value })} /></Field>
          </div>
          <div className="form-row">
            <Field label="名称"><input required value={orgForm.name} onChange={(e) => setOrgForm({ ...orgForm, name: e.target.value })} /></Field>
            <Field label="类型"><input value={orgForm.orgType} onChange={(e) => setOrgForm({ ...orgForm, orgType: e.target.value })} /></Field>
          </div>
          <button className="button">创建组织</button>
        </form>
        <h3 className="section-heading">账簿</h3>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/platform/ledgers', { method: 'POST', body: { code: ledgerForm.code, name: ledgerForm.name, companyId: Number(ledgerForm.companyId), currencyCode: ledgerForm.currencyCode || undefined, ledgerType: ledgerForm.ledgerType } }), '账簿已创建'); }}>
          <div className="form-row">
            <Field label="账簿编码"><input required value={ledgerForm.code} onChange={(e) => setLedgerForm({ ...ledgerForm, code: e.target.value })} /></Field>
            <Field label="账簿名称"><input required value={ledgerForm.name} onChange={(e) => setLedgerForm({ ...ledgerForm, name: e.target.value })} /></Field>
          </div>
          <div className="form-row">
            <Field label="公司"><Select value={ledgerForm.companyId} onChange={(e) => setLedgerForm({ ...ledgerForm, companyId: e.target.value })} options={companies.map((company) => [company.id, `${company.code} · ${company.name}`])} /></Field>
            <Field label="类型"><Select value={ledgerForm.ledgerType} onChange={(e) => setLedgerForm({ ...ledgerForm, ledgerType: e.target.value })} options={[['PRIMARY', '主账簿'], ['SECONDARY', '辅助账簿']]} empty="辅助账簿" /></Field>
          </div>
          <button className="button">创建账簿</button>
        </form>
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>主数据</h3><p>公司 {companies.length} · 组织 {orgUnits.length} · 账簿 {ledgers.length}</p></div></div>
        <div className="table-wrap"><table><thead><tr><th>公司</th><th>名称</th><th>本位币</th></tr></thead><tbody>
          {companies.map((company) => <tr key={company.id}><td className="code">{company.code}</td><td>{company.name}</td><td>{company.base_currency_code}</td></tr>)}
        </tbody></table></div>
        <h3 className="section-heading">组织架构</h3>
        <div className="table-wrap"><table><thead><tr><th>编码</th><th>名称</th><th>公司</th><th>上级</th><th>类型</th></tr></thead><tbody>
          {orgUnits.map((unit) => <tr key={unit.id}><td className="code">{unit.code}</td><td>{unit.name}</td><td>{unit.company_name}</td><td>{unit.parent_name ?? '—'}</td><td>{unit.org_type}</td></tr>)}
        </tbody></table></div>
        <h3 className="section-heading">账簿</h3>
        <div className="table-wrap"><table><thead><tr><th>编码</th><th>名称</th><th>公司</th><th>币种</th><th>类型</th></tr></thead><tbody>
          {ledgers.map((ledger) => <tr key={ledger.id}><td className="code">{ledger.code}</td><td>{ledger.name}</td><td>{ledger.company_name ?? ledger.company_id}</td><td>{ledger.currency_code}</td><td>{ledger.ledger_type}</td></tr>)}
        </tbody></table></div>
      </section>
    </div>}
    {tab === 'versions' && <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>主数据版本</h3><p>记录快照与生效期间，可按日期解析生效版本</p></div></div>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/platform/master-versions', { method: 'POST', body: { entityType: versionForm.entityType, entityId: Number(versionForm.entityId), validFrom: versionForm.validFrom || undefined } }), '主数据版本已记录'); }}>
          <Field label="实体类型"><Select value={versionForm.entityType} onChange={(e) => setVersionForm({ ...versionForm, entityType: e.target.value })} options={[['ITEM', '物料'], ['CUSTOMER', '客户'], ['SUPPLIER', '供应商'], ['WAREHOUSE', '仓库'], ['BOM', 'BOM']]} empty="物料" /></Field>
          <div className="form-row">
            <Field label="记录 ID"><input type="number" min="1" required value={versionForm.entityId} onChange={(e) => setVersionForm({ ...versionForm, entityId: e.target.value })} /></Field>
            <Field label="生效日期"><input type="date" value={versionForm.validFrom} onChange={(e) => setVersionForm({ ...versionForm, validFrom: e.target.value })} /></Field>
          </div>
          <button className="button primary">记录版本</button>
        </form>
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>版本列表</h3><p>{versions.length} 条</p></div></div>
        <div className="table-wrap"><table><thead><tr><th>实体</th><th>ID</th><th>版本</th><th>生效期</th><th>创建人</th></tr></thead><tbody>
          {versions.map((version) => <tr key={version.id}><td>{version.entity_type}</td><td>{version.entity_id}</td><td>v{version.version_no}</td><td>{version.valid_from ? String(version.valid_from).slice(0, 10) : '—'} ~ {version.valid_to ? String(version.valid_to).slice(0, 10) : '长期'}</td><td>{version.created_by ?? '—'}</td></tr>)}
        </tbody></table></div>
      </section>
    </div>}
    {tab === 'audit' && <section className="panel table-panel">
      <div className="panel-head"><div><h3>审计日志</h3><p>写操作记录操作人、请求路径与请求详情（API Token 已脱敏）</p></div><button className="text-button" onClick={load}>刷新</button></div>
      <div className="table-wrap"><table><thead><tr><th>时间</th><th>操作人</th><th>方法</th><th>路径</th><th>动作</th><th>状态码</th><th>详情</th></tr></thead><tbody>
        {auditLogs.map((log) => <tr key={log.id}><td>{String(log.created_at).slice(0, 19)}</td><td>{log.actor}</td><td>{log.method}</td><td className="code">{log.path}</td><td>{log.action ?? '—'}</td><td>{log.status_code ?? '—'}</td><td><small>{log.detail_json ?? '—'}</small></td></tr>)}
      </tbody></table></div>
    </section>}
  </>;
}


function FinanceAdvancedPage({ data, run }) {
  const [tab, setTab] = useState('reports');
  const [loadError, setLoadError] = useState('');
  const [period, setPeriod] = useState(addDaysText(0).slice(0, 7));
  const [ledgerId, setLedgerId] = useState('');
  const [ledgers, setLedgers] = useState([]);
  const [cashFlow, setCashFlow] = useState(null);
  const [equity, setEquity] = useState(null);
  const [taxReturn, setTaxReturn] = useState(null);
  const [fxRuns, setFxRuns] = useState([]);
  const [fxResult, setFxResult] = useState(null);
  const [fxPeriod, setFxPeriod] = useState(addDaysText(0).slice(0, 7));
  const [rules, setRules] = useState([]);
  const [ruleForm, setRuleForm] = useState({ sourceLedgerId: '1', targetLedgerId: '', eventType: '*', sourceAccountCode: '2202', targetAccountCode: '2202', multiplierBp: '10000' });
  const load = async () => {
    try {
      const [ledgerRows, fxRows, ruleRows] = await Promise.all([api('/platform/ledgers'), api('/finance/fx-revaluations'), api('/finance/ledger-rules')]);
      setLedgers(ledgerRows); setFxRuns(fxRows); setRules(ruleRows); setLoadError('');
    } catch (cause) { setLoadError(cause.message); }
  };
  useEffect(() => { load(); }, []);
  const submit = async (action, message) => { await run(action, message); await load(); };
  const loadReports = async () => {
    try {
      const ledgerQuery = ledgerId ? `&ledgerId=${ledgerId}` : '';
      const [cash, eq, tax] = await Promise.all([
        api(`/finance/reports/cash-flow?period=${period}${ledgerQuery}`),
        api(`/finance/reports/equity?period=${period}${ledgerQuery}`),
        api(`/finance/tax/return?period=${period}`),
      ]);
      setCashFlow(cash); setEquity(eq); setTaxReturn(tax); setLoadError('');
    } catch (cause) { setLoadError(cause.message); }
  };
  const renderFlowSection = (label, section) => <div className="form-stack" style={{ marginTop: 10 }}>
    <b>{label}</b>
    {section?.items?.length ? <div className="table-wrap"><table><thead><tr><th>对方科目</th><th>名称</th><th>现金流量</th></tr></thead><tbody>
      {section.items.map((item) => <tr key={item.accountCode}><td className="code">{item.accountCode}</td><td>{item.accountName}</td><td>{money(item.amountCents / 100)}</td></tr>)}
    </tbody></table></div> : <p className="muted">无发生额</p>}
    <span className="muted">小计：{money((section?.totalCents ?? 0) / 100)}</span>
  </div>;
  const tabs = [['reports', '现金流量 / 权益 / 纳税申报'], ['fx', '外币期末重估'], ['ledger', '平行账簿规则']];
  return <>
    <SectionTitle title="财务报表与多账簿" description="现金流量表、所有者权益变动、纳税申报汇总、外币重估与平行账簿"><span className="counter-chip">{data.dashboard?.period?.period_code ?? '—'}</span></SectionTitle>
    {loadError && <div className="alert error">{loadError}</div>}
    <div className="form-row" style={{ marginBottom: 14 }}>{tabs.map(([key, label]) => <button key={key} className={`button ${tab === key ? 'primary' : ''}`} onClick={() => setTab(key)}>{label}</button>)}</div>
    {tab === 'reports' && <>
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>法定报表与纳税申报</h3><p>按期间查询现金流量表（直接法）、所有者权益变动表与增值税申报汇总</p></div></div>
        <div className="form-row">
          <input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} />
          <Select value={ledgerId} onChange={(e) => setLedgerId(e.target.value)} options={ledgers.map((ledger) => [ledger.id, `${ledger.code} · ${ledger.name}`])} empty="全部账簿" />
          <button className="button primary" onClick={loadReports}>查询报表</button>
        </div>
      </section>
      {cashFlow && <div className="workspace-grid" style={{ marginTop: 18 }}>
        <section className="panel table-panel">
          <div className="panel-head"><div><h3>现金流量表</h3><p>{cashFlow.from} ~ {cashFlow.to} · 期初现金 {money(cashFlow.openingCashCents / 100)} · 期末现金 {money(cashFlow.closingCashCents / 100)}</p></div><span className="counter-chip">现金净变动 {money(cashFlow.netChangeCents / 100)} · {cashFlow.reconciles ? '期初期末衔接一致' : '衔接不一致'}</span></div>
          {renderFlowSection('一、经营活动现金流量', cashFlow.operating)}
          {renderFlowSection('二、投资活动现金流量', cashFlow.investing)}
          {renderFlowSection('三、筹资活动现金流量', cashFlow.financing)}
        </section>
        <section className="panel table-panel">
          <div className="panel-head"><div><h3>所有者权益变动表</h3><p>{equity.from} ~ {equity.to} · 按权益科目展示期初、本期变动与期末</p></div></div>
          <div className="table-wrap"><table><thead><tr><th>科目</th><th>名称</th><th>期初</th><th>本期变动</th><th>期末</th></tr></thead><tbody>
            {(equity.accounts ?? []).map((account) => <tr key={account.accountCode}><td className="code">{account.accountCode}</td><td>{account.accountName}</td><td>{money(account.openingCents / 100)}</td><td>{money(account.changeCents / 100)}</td><td>{money(account.closingCents / 100)}</td></tr>)}
            <tr><td colSpan={2} className="strong">合计</td><td className="strong">{money((equity.totals?.openingCents ?? 0) / 100)}</td><td className="strong">{money((equity.totals?.changeCents ?? 0) / 100)}</td><td className="strong">{money((equity.totals?.closingCents ?? 0) / 100)}</td></tr>
          </tbody></table></div>
          <div className="info-note" style={{ marginTop: 10 }}>本期净利润 {money((equity.totals?.netIncomeCents ?? 0) / 100)} · 含本期损益的权益合计 {money((equity.totals?.closingWithNetIncomeCents ?? 0) / 100)}</div>
          <h3 className="section-heading">增值税申报汇总</h3>
          <p className="muted">{taxReturn.from} ~ {taxReturn.to} · 销项按行税码/税率汇总，进项按采购发票税率汇总</p>
          <b>销项税额</b>
          {taxReturn.output?.byRate?.length ? <div className="table-wrap"><table><thead><tr><th>税码</th><th>税率</th><th>不含税销售额</th><th>销项税额</th></tr></thead><tbody>
            {taxReturn.output.byRate.map((row, index) => <tr key={`out-${index}`}><td>{row.taxCode ?? '—'}</td><td>{row.ratePercent}%</td><td>{money(row.taxableCents / 100)}</td><td>{money(row.taxCents / 100)}</td></tr>)}
            <tr><td colSpan={2} className="strong">合计</td><td>{money(taxReturn.output.totalTaxableCents / 100)}</td><td>{money(taxReturn.output.totalTaxCents / 100)}</td></tr>
          </tbody></table></div> : <p className="muted">本期无销项税额</p>}
          <b>进项税额</b>
          {taxReturn.input?.byRate?.length ? <div className="table-wrap" style={{ marginTop: 6 }}><table><thead><tr><th>税率</th><th>采购金额</th><th>进项税额</th></tr></thead><tbody>
            {taxReturn.input.byRate.map((row, index) => <tr key={`in-${index}`}><td>{row.ratePercent}%</td><td>{money(row.taxableCents / 100)}</td><td>{money(row.taxCents / 100)}</td></tr>)}
            <tr><td className="strong">合计</td><td>{money(taxReturn.input.totalTaxableCents / 100)}</td><td>{money(taxReturn.input.totalTaxCents / 100)}</td></tr>
          </tbody></table></div> : <p className="muted">本期无进项税额</p>}
          <div className="info-note" style={{ marginTop: 10 }}>进项税额转出 {money(taxReturn.reversedInputTaxCents / 100)} · 本期应纳增值税 {money(taxReturn.netTaxPayableCents / 100)}</div>
        </section>
      </div>}
    </>}
    {tab === 'fx' && <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>期末外币重估</h3><p>按期末汇率重估未清外币应收 / 应付，差额过账至 6604 汇兑损益</p></div></div>
        <div className="form-stack">
          <Field label="重估期间"><input type="month" value={fxPeriod} onChange={(e) => setFxPeriod(e.target.value)} /></Field>
          <button className="button primary" onClick={() => run(async () => { setFxResult(await api('/finance/fx-revaluations', { method: 'POST', body: { periodCode: fxPeriod } })); setFxRuns(await api('/finance/fx-revaluations')); }, '外币期末重估已完成')}>执行汇兑重估 <span>→</span></button>
        </div>
        {fxResult && <div className="info-note" style={{ marginTop: 12 }}>期间 {fxResult.periodCode} · 基准日 {fxResult.date} · 汇兑净损益 {money((fxResult.totalNetDiffCents ?? 0) / 100)} · 凭证 {fxResult.voucherNo ?? '未生成'} · 重估币种 {fxResult.currencies?.length ?? 0} 个{fxResult.currencies?.map((entry) => `；${entry.currencyCode} 期末汇率 ${entry.closingRate}，应收差额 ${money(entry.receivableDiffCents / 100)}，应付差额 ${money(entry.payableDiffCents / 100)}`).join('')}</div>}
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>重估记录</h3><p>{fxRuns.length} 条 · 同一期间同一币种只允许重估一次</p></div></div>
        {fxRuns.length ? <div className="table-wrap"><table><thead><tr><th>运行号</th><th>期间</th><th>币种</th><th>期末汇率</th><th>应收差额</th><th>应付差额</th><th>净差额</th><th>凭证</th></tr></thead><tbody>
          {fxRuns.map((row) => <tr key={row.id}><td className="code">{row.run_no}</td><td>{row.period_code}</td><td>{row.currency_code}</td><td>{row.closing_rate}</td><td>{money(Number(row.receivable_diff_cents) / 100)}</td><td>{money(Number(row.payable_diff_cents) / 100)}</td><td>{money(Number(row.net_diff_cents) / 100)}</td><td className="code">{row.voucher_no ?? '—'}</td></tr>)}
        </tbody></table></div> : <p className="muted">暂无重估记录</p>}
      </section>
    </div>}
    {tab === 'ledger' && <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>平行账簿折算规则</h3><p>主账簿凭证按科目映射自动镜像到目标账簿，折算比例以基点表示（10000 = 100%）</p></div></div>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/finance/ledger-rules', { method: 'POST', body: { sourceLedgerId: Number(ruleForm.sourceLedgerId), targetLedgerId: Number(ruleForm.targetLedgerId), eventType: ruleForm.eventType || '*', sourceAccountCode: ruleForm.sourceAccountCode, targetAccountCode: ruleForm.targetAccountCode, multiplierBp: Number(ruleForm.multiplierBp || 10000) } }), '平行账簿规则已创建'); }}>
          <div className="form-row">
            <Field label="源账簿"><Select value={ruleForm.sourceLedgerId} onChange={(e) => setRuleForm({ ...ruleForm, sourceLedgerId: e.target.value })} options={ledgers.map((ledger) => [ledger.id, `${ledger.code} · ${ledger.name}`])} empty="选择源账簿" /></Field>
            <Field label="目标账簿"><Select value={ruleForm.targetLedgerId} onChange={(e) => setRuleForm({ ...ruleForm, targetLedgerId: e.target.value })} options={ledgers.map((ledger) => [ledger.id, `${ledger.code} · ${ledger.name}`])} empty="选择目标账簿" /></Field>
          </div>
          <div className="form-row">
            <Field label="事件类型（* 为全部）"><input value={ruleForm.eventType} onChange={(e) => setRuleForm({ ...ruleForm, eventType: e.target.value.toUpperCase() })} /></Field>
            <Field label="折算比例（基点）"><input type="number" min="0" max="100000" value={ruleForm.multiplierBp} onChange={(e) => setRuleForm({ ...ruleForm, multiplierBp: e.target.value })} /></Field>
          </div>
          <div className="form-row">
            <Field label="源科目"><input required maxLength="16" value={ruleForm.sourceAccountCode} onChange={(e) => setRuleForm({ ...ruleForm, sourceAccountCode: e.target.value })} /></Field>
            <Field label="目标科目"><input required maxLength="16" value={ruleForm.targetAccountCode} onChange={(e) => setRuleForm({ ...ruleForm, targetAccountCode: e.target.value })} /></Field>
          </div>
          <button className="button primary">创建映射规则</button>
        </form>
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>规则列表</h3><p>{rules.length} 条 · 规则不平衡时会阻止源凭证过账</p></div></div>
        {rules.length ? <div className="table-wrap"><table><thead><tr><th>源账簿 → 目标账簿</th><th>事件类型</th><th>科目映射</th><th>折算比例</th><th>状态</th></tr></thead><tbody>
          {rules.map((rule) => <tr key={rule.id}><td>{rule.source_ledger_code} → {rule.target_ledger_code}</td><td><span className="event-chip">{rule.event_type}</span></td><td className="code">{rule.source_account_code} → {rule.target_account_code}</td><td>{Number(rule.multiplier_bp) / 100}%</td><td>{Number(rule.active_flag) === 1 ? '启用' : '停用'}</td></tr>)}
        </tbody></table></div> : <p className="muted">暂无平行账簿规则</p>}
      </section>
    </div>}
  </>;
}

function OperationsAdvancedPage({ data, run, initialTab = 'production', singleTab = false }) {
  const [tab, setTab] = useState(initialTab);
  const [loadError, setLoadError] = useState('');
  const [subOrders, setSubOrders] = useState([]);
  const [scheduleResult, setScheduleResult] = useState(null);
  const [packages, setPackages] = useState([]);
  const [sources, setSources] = useState([]);
  const [returns, setReturns] = useState([]);
  const [reversals, setReversals] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [scheduleForm, setScheduleForm] = useState({ startDate: addDaysText(0), horizonDays: '14' });
  const [subForm, setSubForm] = useState({ supplierId: '', itemId: '', warehouseId: '', quantity: '5', feeUnitPrice: '10' });
  const [receiveForm, setReceiveForm] = useState({});
  const [packForm, setPackForm] = useState({ salesOrderId: '' });
  const [sourceForm, setSourceForm] = useState({ itemId: '', warehouseId: '', sourceWarehouseId: '', priority: '1', transportLeadTimeDays: '1' });
  const [returnForm, setReturnForm] = useState({ supplierId: '', warehouseId: '', itemId: '', quantity: '1', purchaseInvoiceId: '', replacement: true, stockStatus: 'UNRESTRICTED', reason: '来料质量问题退货' });
  const load = async () => {
    try {
      const [subRows, packRows, sourceRows, returnRows, reversalRows, invoiceRows] = await Promise.all([
        tab === 'production' ? api('/production/subcontract-orders') : Promise.resolve([]),
        tab === 'packing' ? api('/warehouse/packages') : Promise.resolve([]),
        tab === 'sources' ? api('/mrp/item-sources') : Promise.resolve([]),
        tab === 'returns' ? api('/quality/supplier-returns') : Promise.resolve([]),
        tab === 'returns' ? api('/quality/purchase-invoice-reversals') : Promise.resolve([]),
        tab === 'returns' ? api('/purchasing/invoices') : Promise.resolve([]),
      ]);
      setSubOrders(subRows); setPackages(packRows); setSources(sourceRows); setReturns(returnRows); setReversals(reversalRows); setInvoices(invoiceRows); setLoadError('');
    } catch (cause) { setLoadError(cause.message); }
  };
  useEffect(() => { load(); }, [tab]);
  const submit = async (action, message) => { await run(action, message); await load(); };
  const reverseReturn = (record) => {
    if (!record.purchase_invoice_id) { setLoadError('红冲需要退供应商单关联采购发票，请重新登记退货并选择关联发票'); return; }
    const lines = record.lines ?? [];
    if (!lines.length) { setLoadError('退供应商单没有明细，无法红冲'); return; }
    const redInvoiceNo = window.prompt('红字发票号（留空自动生成 PR-*）', '');
    if (redInvoiceNo === null) return;
    let requestedLines;
    if (lines.length === 1) {
      const remaining = Number(lines[0].quantity) - Number(lines[0].reversed_quantity ?? 0);
      const input = window.prompt(`本次红冲数量（剩余可红冲 ${remaining}，留空整单红冲）`, '');
      if (input === null) return;
      if (String(input).trim() !== '') {
        const qty = Number(input);
        if (!(qty > 0)) { setLoadError('红冲数量必须大于 0'); return; }
        requestedLines = [{ supplierReturnLineId: Number(lines[0].id), quantity: qty }];
      }
    } else {
      const input = window.prompt('按行输入本次红冲数量（逗号分隔，顺序对应明细；留空整单红冲）', '');
      if (input === null) return;
      if (String(input).trim() !== '') {
        const quantities = String(input).split(/[,，]/).map((value) => Number(value.trim()));
        if (quantities.length !== lines.length || quantities.some((qty) => !(qty >= 0))) { setLoadError(`需要输入 ${lines.length} 个非负数量`); return; }
        const chosen = lines.map((line, index) => ({ supplierReturnLineId: Number(line.id), quantity: quantities[index] })).filter((entry) => entry.quantity > 0);
        if (!chosen.length) { setLoadError('至少需要一行红冲数量大于 0'); return; }
        requestedLines = chosen;
      }
    }
    const body = { ...(redInvoiceNo.trim() ? { redInvoiceNo: redInvoiceNo.trim() } : {}), ...(requestedLines ? { lines: requestedLines } : {}) };
    submit(() => api(`/quality/supplier-returns/${record.id}/reverse`, { method: 'POST', body }), requestedLines ? '退供应商部分红冲已生成红字发票' : '退供应商红字发票已生成，进项税额已转出');
  };
  const itemOptions = (data.items ?? []).map((row) => [row.id, `${row.code} · ${row.name}`]);
  const supplierOptions = (data.suppliers ?? []).map((row) => [row.id, `${row.code} · ${row.name}`]);
  const warehouseOptions = (data.warehouses ?? []).map((row) => [row.id, `${row.code} · ${row.name}`]);
  const salesOrders = (data.sales ?? []).filter((order) => ['OPEN', 'PARTIAL'].includes(order.status));
  const tabs = [['production', '生产排程与外协'], ['packing', '包装发运'], ['sources', '多来源调拨'], ['returns', '退供应商与红冲']];
  return <>
    <SectionTitle title={{ production: '生产排程与委外', packing: '包装与发运', sources: '多来源调拨', returns: '退供应商与采购红冲' }[tab] ?? '生产与供应链执行'} description="按业务模块进入工序排程、包装发运、调拨来源或供应商退货处理" />
    {loadError && <div className="alert error">{loadError}</div>}
    {!singleTab && <div className="form-row" style={{ marginBottom: 14 }}>{tabs.map(([key, label]) => <button key={key} className={`button ${tab === key ? 'primary' : ''}`} onClick={() => setTab(key)}>{label}</button>)}</div>}
    {tab === 'production' && <>
      <div className="workspace-grid">
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>工序有限产能排程</h3><p>按交期顺序前推排程，占用工作中心日产能并跳过非工作日，结果写回工序排程日期</p></div></div>
          <form className="form-stack" onSubmit={(event) => { event.preventDefault(); run(async () => { setScheduleResult(await api('/production/schedule', { method: 'POST', body: { startDate: scheduleForm.startDate, horizonDays: Number(scheduleForm.horizonDays || 14) } })); }, '工序排程已完成'); }}>
            <div className="form-row">
              <Field label="排程起始日"><input type="date" required value={scheduleForm.startDate} onChange={(e) => setScheduleForm({ ...scheduleForm, startDate: e.target.value })} /></Field>
              <Field label="排程天数"><input type="number" min="1" max="365" value={scheduleForm.horizonDays} onChange={(e) => setScheduleForm({ ...scheduleForm, horizonDays: e.target.value })} /></Field>
            </div>
            <button className="button primary">运行有限产能排程 <span>→</span></button>
          </form>
          {scheduleResult && <div className="info-note" style={{ marginTop: 12 }}>区间 {scheduleResult.startDate} ~ {scheduleResult.horizonEnd} · 排程订单 {scheduleResult.scheduledOrderCount} 笔 · 延期 {scheduleResult.lateOrderCount} 笔</div>}
          {scheduleResult?.orders?.length ? <div className="table-wrap" style={{ marginTop: 12 }}><table><thead><tr><th>生产订单</th><th>开工</th><th>完工</th><th>交期</th><th>延期</th><th>工序排程</th></tr></thead><tbody>
            {scheduleResult.orders.map((order) => <tr key={order.orderId}>
              <td className="code">{order.orderNo}</td><td>{order.orderStartDate ?? '—'}</td><td>{order.orderEndDate ?? '—'}</td><td>{order.dueDate ?? '—'}</td>
              <td>{order.late ? <span className="status-pill status-cancelled">延期</span> : <span className="status-pill status-completed">按期</span>}</td>
              <td>{order.operations.map((op) => `${op.operationCode} ${op.scheduledStartDate ?? '—'}~${op.scheduledEndDate ?? '—'}（${op.minutes} 分钟）`).join('；')}</td>
            </tr>)}
          </tbody></table></div> : null}
        </section>
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>新建外协订单</h3><p>按外协成品 BOM 生成组件需求；发料转入 1408，收货按材料成本 + 加工费入库并确认应付</p></div></div>
          <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/production/subcontract-orders', { method: 'POST', body: { supplierId: Number(subForm.supplierId), itemId: Number(subForm.itemId), warehouseId: Number(subForm.warehouseId), quantity: Number(subForm.quantity), feeUnitPrice: Number(subForm.feeUnitPrice) } }), '外协订单已创建'); }}>
            <div className="form-row">
              <Field label="外协供应商"><Select value={subForm.supplierId} onChange={(e) => setSubForm({ ...subForm, supplierId: e.target.value })} options={supplierOptions} /></Field>
              <Field label="外协成品"><Select value={subForm.itemId} onChange={(e) => setSubForm({ ...subForm, itemId: e.target.value })} options={itemOptions} /></Field>
            </div>
            <div className="form-row">
              <Field label="收发仓库"><Select value={subForm.warehouseId} onChange={(e) => setSubForm({ ...subForm, warehouseId: e.target.value })} options={warehouseOptions} /></Field>
              <Field label="数量"><input type="number" min="0.001" step="0.001" required value={subForm.quantity} onChange={(e) => setSubForm({ ...subForm, quantity: e.target.value })} /></Field>
              <Field label="加工费单价（元）"><input type="number" min="0" step="0.01" required value={subForm.feeUnitPrice} onChange={(e) => setSubForm({ ...subForm, feeUnitPrice: e.target.value })} /></Field>
            </div>
            <button className="button primary">创建外协订单</button>
          </form>
        </section>
      </div>
      <section className="panel table-panel" style={{ marginTop: 18 }}>
        <div className="panel-head"><div><h3>外协订单</h3><p>{subOrders.length} 笔 · 组件未全部发料不能收货，超收会被拒绝</p></div></div>
        {subOrders.length ? <div className="table-wrap"><table><thead><tr><th>外协单号</th><th>供应商 / 成品</th><th>数量</th><th>已收</th><th>加工费单价</th><th>状态</th><th>组件发料</th><th>收货记录</th><th>操作</th></tr></thead><tbody>
          {subOrders.map((order) => <tr key={order.id}>
            <td className="code">{order.order_no}</td>
            <td>{order.supplier_name}<small className="cell-sub">{order.item_code} · {order.item_name} @ {order.warehouse_code}</small></td>
            <td>{quantity(order.quantity)}</td><td>{quantity(order.received_quantity)}</td><td>{money(Number(order.fee_unit_cents ?? 0) / 100)}</td>
            <td><span className="status-pill">{order.status}</span></td>
            <td>{(order.components ?? []).map((component) => `${component.item_code} 已发 ${quantity(component.issued_quantity)}/${quantity(component.required_quantity)}`).join('；') || '—'}</td>
            <td>{(order.receipts ?? []).map((receipt) => `${receipt.receipt_no} × ${quantity(receipt.quantity)} ${receipt.voucher_no ?? ''}`).join('；') || '—'}</td>
            <td>{['OPEN', 'PARTIAL'].includes(order.status) ? <div className="form-row">
              <button className="table-action" onClick={() => submit(() => api(`/production/subcontract-orders/${order.id}/issue-materials`, { method: 'POST' }), '外协组件已发料并转入在制')}>发料 →</button>
              <input style={{ width: 70 }} type="number" min="0.001" step="0.001" placeholder="收货数" value={receiveForm[order.id] ?? ''} onChange={(e) => setReceiveForm({ ...receiveForm, [order.id]: e.target.value })} />
              <button className="table-action" onClick={() => submit(() => api(`/production/subcontract-orders/${order.id}/receive`, { method: 'POST', body: { quantity: Number(receiveForm[order.id]) } }), '外协收货已入库并确认应付')}>收货 →</button>
            </div> : <span className="muted">已关闭</span>}</td>
          </tr>)}
        </tbody></table></div> : <p className="muted">暂无外协订单</p>}
      </section>
    </>}
    {tab === 'packing' && <>
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>包装工作站</h3><p>把未发货订单数量装入包装单，包装单可整单发运（出库、结转成本、冲减 ATP 预留）</p></div></div>
        <div className="form-row">
          <Select value={packForm.salesOrderId} onChange={(e) => setPackForm({ ...packForm, salesOrderId: e.target.value })} options={salesOrders.map((order) => [order.id, `${order.order_no} · ${order.status} · 交期 ${order.delivery_date ?? '未定'}`])} empty="选择待包装销售订单" />
          <button className="button primary" disabled={!packForm.salesOrderId} onClick={() => submit(() => api('/warehouse/packages', { method: 'POST', body: { salesOrderId: Number(packForm.salesOrderId) } }), '已按剩余未发数量生成包装单')}>包装剩余数量 →</button>
        </div>
        <div className="info-note" style={{ marginTop: 10 }}>采购收货与销售下单会自动生成上架 / 拣货任务（来源分别为采购收货行与销售订单行），可在「仓储执行」的任务列表中完成。</div>
      </section>
      <section className="panel table-panel" style={{ marginTop: 18 }}>
        <div className="panel-head"><div><h3>包装单</h3><p>{packages.length} 张</p></div></div>
        {packages.length ? <div className="table-wrap"><table><thead><tr><th>包装单号</th><th>销售订单</th><th>仓库</th><th>状态</th><th>明细</th><th>发运单</th><th>操作</th></tr></thead><tbody>
          {packages.map((pkg) => <tr key={pkg.id}>
            <td className="code">{pkg.package_no}</td><td className="code">{pkg.order_no}</td><td>{pkg.warehouse_code}</td>
            <td><span className="status-pill">{pkg.status}</span></td>
            <td>{(pkg.lines ?? []).map((line) => `${line.item_code} × ${quantity(line.quantity)}`).join('；') || '—'}</td>
            <td className="code">{pkg.delivery_no ?? '—'}</td>
            <td>{pkg.status === 'PACKED' ? <button className="table-action" onClick={() => submit(() => api(`/warehouse/packages/${pkg.id}/ship`, { method: 'POST' }), '包装单已发运')}>发运 →</button> : <span className="muted">已发运</span>}</td>
          </tr>)}
        </tbody></table></div> : <p className="muted">暂无包装单</p>}
      </section>
    </>}
    {tab === 'sources' && <div className="workspace-grid">
      <section className="panel form-panel">
        <div className="panel-head"><div><h3>多来源调拨配置</h3><p>MRP 按优先级（1 最高）选择来源仓库，并将运输提前期按工作日顺延调拨下达</p></div></div>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/mrp/item-sources', { method: 'POST', body: { itemId: Number(sourceForm.itemId), warehouseId: Number(sourceForm.warehouseId), sourceWarehouseId: Number(sourceForm.sourceWarehouseId), priority: Number(sourceForm.priority || 1), transportLeadTimeDays: Number(sourceForm.transportLeadTimeDays || 0) } }), '物料来源已配置'); }}>
          <Field label="物料"><Select value={sourceForm.itemId} onChange={(e) => setSourceForm({ ...sourceForm, itemId: e.target.value })} options={itemOptions} /></Field>
          <div className="form-row">
            <Field label="需求仓库"><Select value={sourceForm.warehouseId} onChange={(e) => setSourceForm({ ...sourceForm, warehouseId: e.target.value })} options={warehouseOptions} /></Field>
            <Field label="来源仓库"><Select value={sourceForm.sourceWarehouseId} onChange={(e) => setSourceForm({ ...sourceForm, sourceWarehouseId: e.target.value })} options={warehouseOptions} /></Field>
          </div>
          <div className="form-row">
            <Field label="优先级（1 最高）"><input type="number" min="1" max="999" value={sourceForm.priority} onChange={(e) => setSourceForm({ ...sourceForm, priority: e.target.value })} /></Field>
            <Field label="运输提前期（工作日）"><input type="number" min="0" max="365" value={sourceForm.transportLeadTimeDays} onChange={(e) => setSourceForm({ ...sourceForm, transportLeadTimeDays: e.target.value })} /></Field>
          </div>
          <button className="button primary">保存来源配置</button>
        </form>
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>物料来源</h3><p>{sources.length} 条 · 未配置来源时按单仓采购 / 生产建议运行</p></div></div>
        {sources.length ? <div className="table-wrap"><table><thead><tr><th>物料</th><th>需求仓库</th><th>来源仓库</th><th>优先级</th><th>运输提前期</th></tr></thead><tbody>
          {sources.map((source) => <tr key={source.id}><td>{source.item_code} · {source.item_name}</td><td>{source.warehouse_code}</td><td>{source.source_warehouse_code}</td><td>{source.priority}</td><td>{source.transport_lead_time_days} 天</td></tr>)}
        </tbody></table></div> : <p className="muted">暂无来源配置</p>}
      </section>
    </div>}
    {tab === 'returns' && <>
      <div className="workspace-grid">
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>退供应商（可换货）</h3><p>按库存平均成本冲减库存与应付；勾选换货自动生成同价补货采购订单</p></div></div>
          <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/quality/supplier-returns', { method: 'POST', body: { supplierId: Number(returnForm.supplierId), warehouseId: Number(returnForm.warehouseId), purchaseInvoiceId: returnForm.purchaseInvoiceId ? Number(returnForm.purchaseInvoiceId) : undefined, replacement: Boolean(returnForm.replacement), stockStatus: returnForm.stockStatus, reason: returnForm.reason, lines: [{ itemId: Number(returnForm.itemId), quantity: Number(returnForm.quantity) }] } }), '退供应商单已过账'); }}>
            <div className="form-row">
              <Field label="供应商"><Select value={returnForm.supplierId} onChange={(e) => setReturnForm({ ...returnForm, supplierId: e.target.value })} options={supplierOptions} /></Field>
              <Field label="仓库"><Select value={returnForm.warehouseId} onChange={(e) => setReturnForm({ ...returnForm, warehouseId: e.target.value })} options={warehouseOptions} /></Field>
            </div>
            <div className="form-row">
              <Field label="退回物料"><Select value={returnForm.itemId} onChange={(e) => setReturnForm({ ...returnForm, itemId: e.target.value })} options={itemOptions} /></Field>
              <Field label="数量"><input type="number" min="0.001" step="0.001" required value={returnForm.quantity} onChange={(e) => setReturnForm({ ...returnForm, quantity: e.target.value })} /></Field>
            </div>
            <div className="form-row">
              <Field label="库存状态"><Select value={returnForm.stockStatus} onChange={(e) => setReturnForm({ ...returnForm, stockStatus: e.target.value })} options={[['UNRESTRICTED', '可用库存'], ['QUALITY', '质检中'], ['BLOCKED', '冻结库存']]} empty="可用库存" /></Field>
              <Field label="关联采购发票（红冲用，可空）"><Select value={returnForm.purchaseInvoiceId} onChange={(e) => setReturnForm({ ...returnForm, purchaseInvoiceId: e.target.value })} options={invoices.map((invoice) => [invoice.id, `${invoice.invoice_no} · ${invoice.supplier_name ?? invoice.supplier_id}`])} empty="不关联发票" /></Field>
            </div>
            <Field label="退回原因"><input required minLength="2" maxLength="255" value={returnForm.reason} onChange={(e) => setReturnForm({ ...returnForm, reason: e.target.value })} /></Field>
            <label className="field"><span>换货补货（自动生成补货采购订单）</span><input type="checkbox" checked={returnForm.replacement} onChange={(e) => setReturnForm({ ...returnForm, replacement: e.target.checked })} /></label>
            <button className="button primary">登记退供应商 <span>→</span></button>
          </form>
        </section>
        <section className="panel table-panel">
          <div className="panel-head"><div><h3>退供应商单</h3><p>{returns.length} 笔</p></div></div>
          {returns.length ? <div className="table-wrap"><table><thead><tr><th>退货单号</th><th>供应商 / 仓库</th><th>金额</th><th>明细</th><th>关联发票 / 补货单</th><th>操作</th></tr></thead><tbody>
            {returns.map((record) => <tr key={record.id}>
              <td className="code">{record.return_no}</td><td>{record.supplier_name}<small className="cell-sub">{record.warehouse_code}</small></td>
              <td>{money(Number(record.total_cost_cents) / 100)}</td>
              <td>{(record.lines ?? []).map((line) => `${line.item_code} × ${quantity(line.quantity)}`).join('；') || '—'}</td>
              <td>{record.purchase_invoice_id ? `发票 #${record.purchase_invoice_id}` : '—'}{record.replacement_order_id ? <small className="cell-sub">补货采购单 #{record.replacement_order_id}</small> : null}</td>
              <td><button className="table-action" onClick={() => reverseReturn(record)}>红冲（可部分 / 进项转出）→</button></td>
            </tr>)}
          </tbody></table></div> : <p className="muted">暂无退供应商记录</p>}
        </section>
      </div>
      <section className="panel table-panel" style={{ marginTop: 18 }}>
        <div className="panel-head"><div><h3>采购发票红冲记录</h3><p>{reversals.length} 条 · 红字发票冲减应付、库存商品与进项税额转出</p></div></div>
        {reversals.length ? <div className="table-wrap"><table><thead><tr><th>红字发票号</th><th>供应商红字发票号</th><th>原采购发票</th><th>退供应商单</th><th>不含税</th><th>税额</th><th>价税合计</th><th>凭证</th></tr></thead><tbody>
          {reversals.map((row) => <tr key={row.id}><td className="code">{row.reversal_no}</td><td className="code">{row.red_invoice_no ?? '—'}</td><td className="code">{row.invoice_no}</td><td className="code">{row.return_no}</td><td>{money(Number(row.subtotal_cents) / 100)}</td><td>{money(Number(row.tax_cents) / 100)}</td><td>{money(Number(row.amount_cents) / 100)}</td><td className="code">{row.voucher_no ?? '—'}</td></tr>)}
        </tbody></table></div> : <p className="muted">暂无红冲记录</p>}
      </section>
    </>}
  </>;
}

function Deepening3Page({ data, run, initialTab = 'finance', singleTab = false }) {
  const [tab, setTab] = useState(initialTab);
  const [loadError, setLoadError] = useState('');
  const today = addDaysText(0);
  const monthStart = `${today.slice(0, 7)}-01`;
  const monthEnd = `${today.slice(0, 7)}-28`;
  // ---- finance ----
  const [assets, setAssets] = useState([]);
  const [companies, setCompanies] = useState([]);
  const [period, setPeriod] = useState(today.slice(0, 7));
  const [taxResult, setTaxResult] = useState(null);
  const [reserveForm, setReserveForm] = useState({ period: today.slice(0, 7), usdRate: '7.8' });
  const [reserveResult, setReserveResult] = useState(null);
  const [indirect, setIndirect] = useState(null);
  const [consolidationForm, setConsolidationForm] = useState({ period: today.slice(0, 7), companyIds: '1', receivables: '', payables: '', revenue: '', expense: '' });
  const [consolidation, setConsolidation] = useState(null);
  const [supplierPerf, setSupplierPerf] = useState(null);
  // ---- ops ----
  const [shipments, setShipments] = useState([]);
  const [subOrders, setSubOrders] = useState([]);
  const [operationOrderId, setOperationOrderId] = useState('');
  const [operations, setOperations] = useState([]);
  const [returnQty, setReturnQty] = useState({});
  // ---- mrp ----
  const [groups, setGroups] = useState([]);
  const [groupForm, setGroupForm] = useState({ code: '', name: '', timeFenceDays: '0' });
  const [accuracy, setAccuracy] = useState(null);
  const [accuracyRange, setAccuracyRange] = useState({ from: monthStart, to: addDaysText(30) });
  const [whatIfForm, setWhatIfForm] = useState({ horizonDays: '10', startDate: today, warehouseId: '', finiteCapacity: true, levelCapacity: false, autoFirmDays: '3' });
  const [whatIfResult, setWhatIfResult] = useState(null);
  // ---- platform ----
  const [roles, setRoles] = useState([]);
  const [policies, setPolicies] = useState([]);
  const [delegations, setDelegations] = useState([]);
  const [escalateResult, setEscalateResult] = useState(null);
  const [policyForm, setPolicyForm] = useState({ requestType: 'PURCHASE_ORDER', stepNo: '1', requiredRoleCode: '', approvalMode: 'SINGLE', parallelGroup: '1', minAmountCents: '0', maxAmountCents: '', conditionJson: '', escalateAfterHours: '', escalateRoleCode: '' });
  const [delegationForm, setDelegationForm] = useState({ delegatorUsername: '', delegateUsername: '', startDate: today, endDate: addDaysText(7) });

  const loadFinance = async () => {
    try {
      const [assetRows, companyRows] = await Promise.all([api('/finance/fixed-assets'), api('/platform/companies')]);
      setAssets(assetRows); setCompanies(companyRows); setLoadError('');
    } catch (cause) { setLoadError(cause.message); }
  };
  const loadOps = async () => {
    try {
      const [shipmentRows, subRows] = await Promise.all([api('/warehouse/shipments'), api('/production/subcontract-orders')]);
      setShipments(shipmentRows); setSubOrders(subRows); setLoadError('');
    } catch (cause) { setLoadError(cause.message); }
  };
  const loadOperations = async (orderId = operationOrderId) => {
    if (!orderId) { setOperations([]); return; }
    try { setOperations(await api(`/production/orders/${orderId}/operations`)); setLoadError(''); }
    catch (cause) { setLoadError(cause.message); }
  };
  const loadMrp = async () => {
    try { setGroups(await api('/mrp/item-groups')); setLoadError(''); }
    catch (cause) { setLoadError(cause.message); }
  };
  const loadPlatform = async () => {
    try {
      const [roleRows, policyRows, delegationRows] = await Promise.all([api('/platform/roles'), api('/platform/approval-policies'), api('/platform/approval-delegations')]);
      setRoles(roleRows); setPolicies(policyRows); setDelegations(delegationRows); setLoadError('');
    } catch (cause) { setLoadError(cause.message); }
  };
  useEffect(() => {
    if (tab === 'finance') loadFinance();
    else if (tab === 'ops') loadOps();
    else if (tab === 'mrp') loadMrp();
    else if (tab === 'platform') loadPlatform();
  }, [tab]);
  const submit = async (action, message, reload) => {
    await run(action, message);
    if (reload) await reload();
  };
  const itemOptions = (data.items ?? []).map((row) => [row.id, `${row.code} · ${row.name}`]);
  const warehouseOptions = (data.warehouses ?? []).map((row) => [row.id, `${row.code} · ${row.name}`]);

  const revalueAsset = (asset) => {
    const input = window.prompt(`请输入 ${asset.asset_no} 的新原值（元）`, String(Number(asset.acquisition_cost_cents) / 100));
    if (input === null) return;
    const revaluedCost = Number(input);
    if (!(revaluedCost > 0)) { setLoadError('新原值必须大于 0'); return; }
    submit(() => api(`/finance/fixed-assets/${asset.id}/revalue`, { method: 'POST', body: { revaluedCost, revaluationDate: today } }), '固定资产重估已过账', loadFinance);
  };
  const impairAsset = (asset) => {
    const input = window.prompt(`请输入 ${asset.asset_no} 的减值金额（元）`, '');
    if (input === null) return;
    const impairmentAmount = Number(input);
    if (!(impairmentAmount > 0)) { setLoadError('减值金额必须大于 0'); return; }
    submit(() => api(`/finance/fixed-assets/${asset.id}/impair`, { method: 'POST', body: { impairmentAmount, impairmentDate: today } }), '固定资产减值已过账', loadFinance);
  };
  const loadIndirect = async () => {
    try { setIndirect(await api(`/finance/reports/cash-flow-indirect?period=${period}`)); setLoadError(''); }
    catch (cause) { setLoadError(cause.message); }
  };
  const loadConsolidation = async () => {
    try {
      const params = new URLSearchParams({ period: consolidationForm.period, companyIds: consolidationForm.companyIds });
      if (consolidationForm.receivables) params.set('eliminateReceivables', consolidationForm.receivables);
      if (consolidationForm.payables) params.set('eliminatePayables', consolidationForm.payables);
      if (consolidationForm.revenue) params.set('eliminateRevenue', consolidationForm.revenue);
      if (consolidationForm.expense) params.set('eliminateExpense', consolidationForm.expense);
      setConsolidation(await api(`/finance/reports/consolidation?${params.toString()}`)); setLoadError('');
    } catch (cause) { setLoadError(cause.message); }
  };
  const loadSupplierPerf = async () => {
    try { setSupplierPerf(await api(`/quality/supplier-performance?from=${monthStart}&to=${monthEnd}`)); setLoadError(''); }
    catch (cause) { setLoadError(cause.message); }
  };
  const loadAccuracy = async () => {
    try { setAccuracy(await api(`/mrp/forecast-accuracy?from=${accuracyRange.from}&to=${accuracyRange.to}`)); setLoadError(''); }
    catch (cause) { setLoadError(cause.message); }
  };
  const runWhatIf = async () => {
    try {
      const base = { horizonDays: Number(whatIfForm.horizonDays || 10), startDate: whatIfForm.startDate, ...(whatIfForm.warehouseId ? { warehouseId: Number(whatIfForm.warehouseId) } : {}) };
      const overrides = { finiteCapacity: Boolean(whatIfForm.finiteCapacity), levelCapacity: Boolean(whatIfForm.levelCapacity), autoFirmDays: Number(whatIfForm.autoFirmDays || 0) };
      const result = await api('/mrp/what-if', { method: 'POST', body: { base, scenarios: [{ name: '基线', overrides: {} }, { name: '情景 A', overrides }] } });
      setWhatIfResult(result); setLoadError('');
    } catch (cause) { setLoadError(cause.message); }
  };
  const submitPolicy = (event) => {
    event.preventDefault();
    let condition;
    if (policyForm.conditionJson.trim()) {
      try { condition = JSON.parse(policyForm.conditionJson); }
      catch { setLoadError('审批条件不是合法的 JSON'); return; }
    }
    const body = {
      requestType: policyForm.requestType, stepNo: Number(policyForm.stepNo || 1), requiredRoleCode: policyForm.requiredRoleCode,
      minAmountCents: Number(policyForm.minAmountCents || 0), maxAmountCents: policyForm.maxAmountCents === '' ? null : Number(policyForm.maxAmountCents),
      approvalMode: policyForm.approvalMode,
      ...(policyForm.approvalMode !== 'SINGLE' ? { parallelGroup: Number(policyForm.parallelGroup || 1) } : {}),
      ...(condition ? { condition } : {}),
      ...(policyForm.escalateAfterHours !== '' ? { escalateAfterHours: Number(policyForm.escalateAfterHours) } : {}),
      ...(policyForm.escalateRoleCode ? { escalateRoleCode: policyForm.escalateRoleCode } : {}),
    };
    submit(() => api('/platform/approval-policies', { method: 'POST', body }), '审批策略步骤已保存', loadPlatform);
  };
  const submitDelegation = (event) => {
    event.preventDefault();
    submit(() => api('/platform/approval-delegations', { method: 'POST', body: delegationForm }), '审批委托已创建', loadPlatform);
  };
  const tabs = [['finance', '财务与资产'], ['ops', '发运 / 排程 / 外协'], ['mrp', 'MRP 组与模拟'], ['platform', '审批与数据范围']];
  return <>
    <SectionTitle title={{ finance: '资产估值与税费处理', ops: '排程、发运与外协结算', mrp: 'MRP 计划模拟', platform: '审批策略与组织范围' }[tab] ?? '企业综合业务进阶'} description="按财务、生产运营、计划和平台治理分类查看进阶能力" />
    {loadError && <div className="alert error">{loadError}<button onClick={() => setLoadError('')}>×</button></div>}
    {!singleTab && <div className="form-row" style={{ marginBottom: 14 }}>{tabs.map(([key, label]) => <button key={key} className={`button ${tab === key ? 'primary' : ''}`} onClick={() => setTab(key)}>{label}</button>)}</div>}

    {tab === 'finance' && <>
      <div className="workspace-grid">
        <section className="panel table-panel">
          <div className="panel-head"><div><h3>固定资产重估 / 减值</h3><p>重估公允价值计入资本公积 4001；减值计入 6701 并冲减 1603，后续按新基数折旧</p></div></div>
          {assets.length ? <div className="table-wrap"><table><thead><tr><th>资产编号</th><th>名称</th><th>原值</th><th>重估后原值</th><th>累计折旧</th><th>减值</th><th>状态</th><th>操作</th></tr></thead><tbody>
            {assets.map((asset) => <tr key={asset.id}>
              <td className="code">{asset.asset_no}</td><td>{asset.name}</td><td>{money(Number(asset.acquisition_cost_cents) / 100)}</td>
              <td>{asset.revalued_cost_cents === null || asset.revalued_cost_cents === undefined ? '—' : money(Number(asset.revalued_cost_cents) / 100)}</td>
              <td>{money(Number(asset.accumulated_depreciation_cents) / 100)}</td><td>{asset.impairment_cents ? money(Number(asset.impairment_cents) / 100) : '—'}</td>
              <td><span className="status-pill">{asset.status}</span></td>
              <td>{asset.status === 'ACTIVE' ? <div className="form-row"><button className="table-action" onClick={() => revalueAsset(asset)}>重估</button><button className="table-action" onClick={() => impairAsset(asset)}>减值</button></div> : <span className="muted">—</span>}</td>
            </tr>)}
          </tbody></table></div> : <p className="muted">暂无固定资产</p>}
        </section>
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>附加税 / 所得税计提与折算差额</h3><p>按期间增值税为基础计提附加税（6403/2224），盈利按税率计提所得税（6801/2225），重复执行幂等</p></div></div>
          <div className="form-stack">
            <Field label="会计期间"><input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} /></Field>
            <div className="form-row">
              <button className="button primary" onClick={() => submit(async () => { setTaxResult(await api('/finance/taxes/accrue', { method: 'POST', body: { periodCode: period, incomeTaxRate: 25, surtaxRates: { city: 7, education: 3, localEducation: 2 } } })); }, '税费已计提（幂等）')}>计提附加税与所得税 →</button>
              <button className="button" onClick={() => submit(async () => { setReserveResult(await api('/finance/translation-reserve', { method: 'POST', body: { periodCode: reserveForm.period, rates: { USD: Number(reserveForm.usdRate || 7.8) } } })); }, '外币折算差额已过账至资本公积')}>计提外币折算差额</button>
            </div>
            <Field label="折算期间"><input type="month" value={reserveForm.period} onChange={(e) => setReserveForm({ ...reserveForm, period: e.target.value })} /></Field>
            <Field label="USD 期末汇率"><input type="number" min="0.000001" step="0.0001" value={reserveForm.usdRate} onChange={(e) => setReserveForm({ ...reserveForm, usdRate: e.target.value })} /></Field>
          </div>
          {taxResult && <div className="info-note" style={{ marginTop: 10 }}>附加税 {money((taxResult.surtax?.totalCents ?? 0) / 100)}（凭证 {taxResult.surtaxVoucherNo ?? '—'}）· 所得税 {money((taxResult.incomeTax?.incomeTaxCents ?? 0) / 100)}（凭证 {taxResult.incomeTaxVoucherNo ?? '—'}）</div>}
          {reserveResult && <div className="info-note" style={{ marginTop: 10 }}>基准日 {reserveResult.date} · 折算差额 {money((reserveResult.totalDifferenceCents ?? 0) / 100)} · 凭证 {reserveResult.voucherNo ?? '未生成（差额为 0）'}</div>}
        </section>
      </div>
      <div className="workspace-grid" style={{ marginTop: 18 }}>
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>间接法现金流量与合并报表</h3><p>间接法从净利润调节营运资本变动，与直接法经营现金流勾稽；合并报表按公司汇总并抵消内部交易</p></div></div>
          <div className="form-stack">
            <div className="form-row">
              <Field label="期间"><input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} /></Field>
              <button className="button" onClick={loadIndirect}>查询间接法现金流</button>
            </div>
            {indirect && <div className="info-note">方法 {indirect.method} · 经营现金流 {money(Number(indirect.operatingCashFlowCents ?? indirect.operating?.totalCents ?? 0) / 100)} · 直接法 {money(Number(indirect.directOperatingCashFlowCents ?? 0) / 100)} · 勾稽 {indirect.reconciles ? '一致' : '不一致'}</div>}
            <h3 className="section-heading">合并报表</h3>
            <div className="form-row">
              <Field label="期间"><input type="month" value={consolidationForm.period} onChange={(e) => setConsolidationForm({ ...consolidationForm, period: e.target.value })} /></Field>
              <Field label="合并公司 ID（逗号分隔）"><input value={consolidationForm.companyIds} onChange={(e) => setConsolidationForm({ ...consolidationForm, companyIds: e.target.value })} /></Field>
            </div>
            <div className="form-row">
              <Field label="抵消内部应收（元）"><input type="number" min="0" step="0.01" value={consolidationForm.receivables} onChange={(e) => setConsolidationForm({ ...consolidationForm, receivables: e.target.value })} /></Field>
              <Field label="抵消内部应付（元）"><input type="number" min="0" step="0.01" value={consolidationForm.payables} onChange={(e) => setConsolidationForm({ ...consolidationForm, payables: e.target.value })} /></Field>
            </div>
            <div className="form-row">
              <Field label="抵消内部收入（元）"><input type="number" min="0" step="0.01" value={consolidationForm.revenue} onChange={(e) => setConsolidationForm({ ...consolidationForm, revenue: e.target.value })} /></Field>
              <Field label="抵消内部费用（元）"><input type="number" min="0" step="0.01" value={consolidationForm.expense} onChange={(e) => setConsolidationForm({ ...consolidationForm, expense: e.target.value })} /></Field>
            </div>
            <button className="button primary" onClick={loadConsolidation}>生成合并报表 →</button>
          </div>
          {consolidation && <div className="info-note" style={{ marginTop: 10 }}>合并范围 {consolidation.companyCount} 家公司 · 收入 {money(Number(consolidation.consolidated?.revenueCents ?? 0) / 100)} · 费用 {money(Number(consolidation.consolidated?.expenseCents ?? 0) / 100)} · 净利润 {money(Number(consolidation.consolidated?.netIncomeCents ?? 0) / 100)} · 资产 {money(Number(consolidation.consolidated?.totalAssetsCents ?? 0) / 100)} · 负债 {money(Number(consolidation.consolidated?.totalLiabilitiesCents ?? 0) / 100)} · 权益 {money(Number(consolidation.consolidated?.totalEquityCents ?? 0) / 100)}</div>}
        </section>
        <section className="panel table-panel">
          <div className="panel-head"><div><h3>供应商绩效</h3><p>按收货、退货、红冲次数与质量表现综合评级</p></div><button className="text-button" onClick={loadSupplierPerf}>查询本月 →</button></div>
          {supplierPerf ? <div className="table-wrap"><table><thead><tr><th>供应商</th><th>收货次数</th><th>退货次数</th><th>红冲次数</th><th>合格率</th><th>评级</th></tr></thead><tbody>
            {(supplierPerf.suppliers ?? []).map((entry) => <tr key={entry.supplierId}>
              <td>{entry.supplierName ?? entry.supplierId}</td><td>{entry.receiptCount ?? 0}</td><td>{entry.returnCount ?? 0}</td>
              <td>{entry.reversalCount ?? 0}</td><td>{entry.qualityRatePercent === null || entry.qualityRatePercent === undefined ? '—' : `${entry.qualityRatePercent}%`}</td><td><span className="status-pill">{entry.grade}</span></td>
            </tr>)}
          </tbody></table></div> : <Empty text="点击查询本月供应商绩效" />}
        </section>
      </div>
    </>}

    {tab === 'ops' && <>
      <div className="workspace-grid">
        <section className="panel table-panel">
          <div className="panel-head"><div><h3>发运与物流跟踪</h3><p>包装单发运生成运输单，可标记送达（仅运输中可操作）</p></div><button className="text-button" onClick={loadOps}>刷新</button></div>
          {shipments.length ? <div className="table-wrap"><table><thead><tr><th>运输单号</th><th>包装单 / 销售订单</th><th>承运商</th><th>运单号</th><th>状态</th><th>操作</th></tr></thead><tbody>
            {shipments.map((shipment) => <tr key={shipment.id}>
              <td className="code">{shipment.shipment_no ?? shipment.shipmentNo}</td><td>{shipment.package_no}<small className="cell-sub">{shipment.order_no}</small></td>
              <td>{shipment.carrier ?? '—'}</td><td className="code">{shipment.tracking_no ?? '—'}</td>
              <td><span className="status-pill">{shipment.status}</span></td>
              <td>{shipment.status === 'SHIPPED' ? <button className="table-action" onClick={() => submit(() => api(`/warehouse/shipments/${shipment.id}/deliver`, { method: 'POST' }), '运输单已标记送达', loadOps)}>标记送达 →</button> : <span className="muted">—</span>}</td>
            </tr>)}
          </tbody></table></div> : <p className="muted">暂无运输单</p>}
        </section>
        <section className="panel table-panel">
          <div className="panel-head"><div><h3>生产工序锁定</h3><p>锁定工序后有限产能排程不再重排；需先完成排程</p></div></div>
          <div className="form-row" style={{ marginBottom: 10 }}>
            <select value={operationOrderId} onChange={(e) => { setOperationOrderId(e.target.value); loadOperations(e.target.value); }}>
              <option value="">选择生产订单</option>
              {(data.production ?? []).map((order) => <option key={order.id} value={order.id}>{order.order_no ?? order.id} · {order.status}</option>)}
            </select>
            <button className="button" onClick={() => loadOperations()}>刷新工序</button>
          </div>
          {operations.length ? <div className="table-wrap"><table><thead><tr><th>序</th><th>工序</th><th>排程起止</th><th>锁定</th><th>操作</th></tr></thead><tbody>
            {operations.map((operation) => <tr key={operation.id}>
              <td>{operation.sequence_no}</td><td>{operation.operation_code} · {operation.operation_name}</td>
              <td>{operation.scheduled_start_date ? `${String(operation.scheduled_start_date).slice(0, 10)} ~ ${String(operation.scheduled_end_date ?? operation.scheduled_start_date).slice(0, 10)}` : '—'}</td>
              <td>{Number(operation.schedule_locked) ? '已锁定' : '未锁定'}</td>
              <td>{operation.scheduled_start_date ? <button className="table-action" onClick={() => submit(() => api(`/production/operations/${operation.id}/lock`, { method: 'POST', body: { locked: !Number(operation.schedule_locked) } }), Number(operation.schedule_locked) ? '工序已解锁' : '工序已锁定', () => loadOperations())}>{Number(operation.schedule_locked) ? '解锁' : '锁定'} →</button> : <span className="muted">未排程</span>}</td>
            </tr>)}
          </tbody></table></div> : <p className="muted">请选择生产订单查看工序（若未排程请先在生产排程页运行排程）</p>}
        </section>
      </div>
      <section className="panel table-panel" style={{ marginTop: 18 }}>
        <div className="panel-head"><div><h3>外协退料 / 关闭 / 差异结算</h3><p>退料借记 1408 贷记 1405 并冲减已发成本；短关后结算已发成本与入库材料成本差异计入 5101</p></div><button className="text-button" onClick={loadOps}>刷新</button></div>
        {subOrders.length ? <div className="table-wrap"><table><thead><tr><th>外协单号</th><th>供应商 / 成品</th><th>数量 / 已收</th><th>状态</th><th>组件已发</th><th>检验批</th><th>退料 / 差异</th><th>操作</th></tr></thead><tbody>
          {subOrders.map((order) => {
            const component = (order.components ?? []).find((entry) => Number(entry.issued_quantity ?? 0) > Number(entry.returned_quantity ?? 0)) ?? (order.components ?? [])[0];
            const canReturn = ['OPEN', 'PARTIAL'].includes(order.status) && component;
            return <tr key={order.id}>
              <td className="code">{order.order_no}</td>
              <td>{order.supplier_name}<small className="cell-sub">{order.item_code} · {order.item_name}</small></td>
              <td>{quantity(order.quantity)} / {quantity(order.received_quantity)}</td>
              <td><span className="status-pill">{order.status}</span>{Number(order.short_closed) ? <small className="cell-sub">短关</small> : null}</td>
              <td>{(order.components ?? []).map((entry) => `${entry.item_code} 已发 ${quantity(entry.issued_quantity)} 退 ${quantity(entry.returned_quantity ?? 0)}`).join('；') || '—'}</td>
              <td>{(order.receipts ?? []).map((receipt) => receipt.inspection_lot_no ?? '免检').join('；') || '—'}</td>
              <td>{order.settled_flag ? money(Number(order.settled_variance_cents ?? 0) / 100) : '—'}<small className="cell-sub">{(order.returns ?? []).map((entry) => `${entry.return_no} ${quantity(entry.quantity)}`).join('；')}</small></td>
              <td>
                {canReturn && <div className="form-row">
                  <input style={{ width: 66 }} type="number" min="0.001" step="0.001" placeholder="退料数" value={returnQty[order.id] ?? ''} onChange={(e) => setReturnQty({ ...returnQty, [order.id]: e.target.value })} />
                  <button className="table-action" onClick={() => submit(() => api(`/production/subcontract-orders/${order.id}/return`, { method: 'POST', body: { lines: [{ itemId: Number(component.item_id), quantity: Number(returnQty[order.id] || 1) }] } }), '外协组件已退回并冲减成本', loadOps)}>退料 →</button>
                </div>}
                {['OPEN', 'PARTIAL'].includes(order.status) && <button className="table-action" onClick={() => submit(() => api(`/production/subcontract-orders/${order.id}/close`, { method: 'POST' }), '外协订单已短关', loadOps)}>关闭 →</button>}
                {order.status === 'CLOSED' && !Number(order.settled_flag) && <button className="table-action" onClick={() => submit(() => api(`/production/subcontract-orders/${order.id}/settle`, { method: 'POST' }), '外协差异已结算', loadOps)}>结算差异 →</button>}
                {order.status === 'CLOSED' && Number(order.settled_flag) ? <span className="muted">已结算</span> : null}
              </td>
            </tr>;
          })}
        </tbody></table></div> : <p className="muted">暂无外协订单</p>}
      </section>
    </>}

    {tab === 'mrp' && <>
      <div className="workspace-grid">
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>物料组时界</h3><p>物料级时界优先于物料组时界，物料组优先于运行级时界</p></div></div>
          <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit(() => api('/mrp/item-groups', { method: 'POST', body: { code: groupForm.code, name: groupForm.name, timeFenceDays: Number(groupForm.timeFenceDays || 0) } }), '物料组已创建', loadMrp); }}>
            <div className="form-row">
              <Field label="编码"><input required value={groupForm.code} onChange={(e) => setGroupForm({ ...groupForm, code: e.target.value.toUpperCase() })} /></Field>
              <Field label="名称"><input required value={groupForm.name} onChange={(e) => setGroupForm({ ...groupForm, name: e.target.value })} /></Field>
              <Field label="时界天数"><input type="number" min="0" max="365" value={groupForm.timeFenceDays} onChange={(e) => setGroupForm({ ...groupForm, timeFenceDays: e.target.value })} /></Field>
            </div>
            <button className="button primary">创建物料组</button>
          </form>
          <h3 className="section-heading">物料组列表</h3>
          {groups.length ? <div className="table-wrap"><table><thead><tr><th>编码</th><th>名称</th><th>时界天数</th><th>物料数</th></tr></thead><tbody>
            {groups.map((group) => <tr key={group.id}><td className="code">{group.code}</td><td>{group.name}</td><td>{group.timeFenceDays ?? group.time_fence_days ?? 0}</td><td>{group.item_count ?? 0}</td></tr>)}
          </tbody></table></div> : <p className="muted">暂无物料组</p>}
        </section>
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>预测准确度</h3><p>按物料与月度对比预测总量与实际销售订单量，计算 MAPE 与准确率</p></div></div>
          <div className="form-row">
            <Field label="开始日期"><input type="date" value={accuracyRange.from} onChange={(e) => setAccuracyRange({ ...accuracyRange, from: e.target.value })} /></Field>
            <Field label="结束日期"><input type="date" value={accuracyRange.to} onChange={(e) => setAccuracyRange({ ...accuracyRange, to: e.target.value })} /></Field>
            <button className="button primary" onClick={loadAccuracy}>分析 →</button>
          </div>
          {accuracy && <>
            <div className="info-note" style={{ marginTop: 10 }}>期间 {accuracy.from} ~ {accuracy.to} · 物料 {accuracy.itemCount} 个 · 预测 {quantity(accuracy.overall?.forecastTotal)} / 实际 {quantity(accuracy.overall?.actualTotal)} · MAPE {accuracy.overall?.mapePercent}% · 准确率 {accuracy.overall?.accuracyPercent}%</div>
            {accuracy.items?.length ? <div className="table-wrap" style={{ marginTop: 10 }}><table><thead><tr><th>物料</th><th>预测</th><th>实际</th><th>绝对误差</th><th>偏差</th><th>MAPE</th><th>准确率</th></tr></thead><tbody>
              {accuracy.items.map((row) => <tr key={row.itemId}><td>{row.itemCode} · {row.itemName}</td><td>{quantity(row.forecastTotal)}</td><td>{quantity(row.actualTotal)}</td><td>{quantity(row.absoluteErrorTotal)}</td><td>{row.biasPercent === null ? '—' : `${row.biasPercent}%`}</td><td>{row.mapePercent}%</td><td>{row.accuracyPercent}%</td></tr>)}
            </tbody></table></div> : <p className="muted">该期间无预测或销售数据</p>}
          </>}
        </section>
      </div>
      <section className="panel form-panel" style={{ marginTop: 18 }}>
        <div className="panel-head"><div><h3>多情景 What-if 模拟</h3><p>所有情景均以 simulate 模式运行，不写入 MRP 运行与提案</p></div></div>
        <div className="form-row">
          <Field label="计划期天数"><input type="number" min="1" max="180" value={whatIfForm.horizonDays} onChange={(e) => setWhatIfForm({ ...whatIfForm, horizonDays: e.target.value })} /></Field>
          <Field label="起始日期"><input type="date" value={whatIfForm.startDate} onChange={(e) => setWhatIfForm({ ...whatIfForm, startDate: e.target.value })} /></Field>
          <Field label="仓库（可空）"><select value={whatIfForm.warehouseId} onChange={(e) => setWhatIfForm({ ...whatIfForm, warehouseId: e.target.value })}><option value="">全部仓库</option>{warehouseOptions.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></Field>
          <Field label="情景 A 自动确认天数"><input type="number" min="0" max="60" value={whatIfForm.autoFirmDays} onChange={(e) => setWhatIfForm({ ...whatIfForm, autoFirmDays: e.target.value })} /></Field>
        </div>
        <div className="form-row">
          <label className="field"><span>情景 A 有限产能</span><input type="checkbox" checked={whatIfForm.finiteCapacity} onChange={(e) => setWhatIfForm({ ...whatIfForm, finiteCapacity: e.target.checked })} /></label>
          <label className="field"><span>情景 A 能力均衡</span><input type="checkbox" checked={whatIfForm.levelCapacity} onChange={(e) => setWhatIfForm({ ...whatIfForm, levelCapacity: e.target.checked })} /></label>
          <button className="button primary" onClick={runWhatIf}>运行 What-if 情景 →</button>
        </div>
        {whatIfResult && <>
          <div className="info-note" style={{ marginTop: 10 }}>模拟情景 {whatIfResult.scenarioCount} 个（未落库）</div>
          <div className="table-wrap" style={{ marginTop: 10 }}><table><thead><tr><th>情景</th><th>区间</th><th>提案数</th><th>采购</th><th>计划生产</th><th>调拨</th><th>不可行</th><th>例外</th><th>产能顺延</th><th>自动确认</th><th>能力均衡</th></tr></thead><tbody>
            {whatIfResult.scenarios.map((scenario) => <tr key={scenario.name}><td>{scenario.name}</td><td>{scenario.horizonStart} ~ {scenario.horizonEnd}</td><td>{scenario.proposalCount}</td><td>{scenario.purchaseProposalCount}</td><td>{scenario.plannedOrderCount}</td><td>{scenario.stockTransferProposalCount}</td><td>{scenario.infeasibleProposalCount}</td><td>{scenario.exceptionCount}</td><td>{scenario.capacityDelayedCount}</td><td>{scenario.summary?.autoFirmedCount ?? 0}</td><td>{scenario.summary?.leveledProposalCount ?? 0}</td></tr>)}
          </tbody></table></div>
        </>}
      </section>
    </>}

    {tab === 'platform' && <>
      <div className="workspace-grid">
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>审批矩阵（并行 / 条件 / 升级）</h3><p>AND 会签需全部通过，OR 或签任一通过；条件支持 JSON 表达式，超时升级到指定角色</p></div></div>
          <form className="form-stack" onSubmit={submitPolicy}>
            <div className="form-row">
              <Field label="单据类型"><input required value={policyForm.requestType} onChange={(e) => setPolicyForm({ ...policyForm, requestType: e.target.value.toUpperCase() })} /></Field>
              <Field label="步骤序号"><input type="number" min="1" max="20" value={policyForm.stepNo} onChange={(e) => setPolicyForm({ ...policyForm, stepNo: e.target.value })} /></Field>
            </div>
            <div className="form-row">
              <Field label="要求角色"><Select value={policyForm.requiredRoleCode} onChange={(e) => setPolicyForm({ ...policyForm, requiredRoleCode: e.target.value })} options={roles.map((role) => [role.code, `${role.code} · ${role.name}`])} empty="选择审批角色" /></Field>
              <Field label="审批模式"><select value={policyForm.approvalMode} onChange={(e) => setPolicyForm({ ...policyForm, approvalMode: e.target.value })}><option value="SINGLE">单人 SINGLE</option><option value="AND">会签 AND</option><option value="OR">或签 OR</option></select></Field>
              <Field label="并行组"><input type="number" min="1" value={policyForm.parallelGroup} onChange={(e) => setPolicyForm({ ...policyForm, parallelGroup: e.target.value })} /></Field>
            </div>
            <div className="form-row">
              <Field label="最小金额（分）"><input type="number" min="0" value={policyForm.minAmountCents} onChange={(e) => setPolicyForm({ ...policyForm, minAmountCents: e.target.value })} /></Field>
              <Field label="最大金额（分，留空不限）"><input type="number" min="0" value={policyForm.maxAmountCents} onChange={(e) => setPolicyForm({ ...policyForm, maxAmountCents: e.target.value })} /></Field>
            </div>
            <Field label="条件 JSON（可空，如 {&quot;any&quot;:[{&quot;department&quot;:&quot;IT&quot;},{&quot;amountCents&quot;:{&quot;gte&quot;:500000}}]}）"><input value={policyForm.conditionJson} onChange={(e) => setPolicyForm({ ...policyForm, conditionJson: e.target.value })} /></Field>
            <div className="form-row">
              <Field label="超时升级小时（可空）"><input type="number" min="0" value={policyForm.escalateAfterHours} onChange={(e) => setPolicyForm({ ...policyForm, escalateAfterHours: e.target.value })} /></Field>
              <Field label="升级角色（可空）"><select value={policyForm.escalateRoleCode} onChange={(e) => setPolicyForm({ ...policyForm, escalateRoleCode: e.target.value })}><option value="">不升级</option>{roles.map((role) => <option key={role.code} value={role.code}>{role.code} · {role.name}</option>)}</select></Field>
            </div>
            <button className="button primary">保存审批步骤</button>
          </form>
          <h3 className="section-heading">审批策略</h3>
          {policies.length ? <div className="table-wrap"><table><thead><tr><th>类型</th><th>步骤</th><th>角色</th><th>模式 / 组</th><th>金额区间</th><th>条件</th><th>升级</th></tr></thead><tbody>
            {policies.map((policy) => <tr key={policy.id}>
              <td className="code">{policy.request_type}</td><td>{policy.step_no}</td><td>{policy.required_role_code}</td>
              <td>{policy.approval_mode ?? 'SINGLE'}{policy.parallel_group ? ` / ${policy.parallel_group}` : ''}</td>
              <td>{Number(policy.min_amount_cents ?? 0)} ~ {policy.max_amount_cents === null || policy.max_amount_cents === undefined ? '不限' : Number(policy.max_amount_cents)}</td>
              <td><small>{policy.condition_json ?? '—'}</small></td>
              <td>{policy.escalate_after_hours === null || policy.escalate_after_hours === undefined ? '—' : `${policy.escalate_after_hours} 小时 → ${policy.escalate_role_code ?? '—'}`}</td>
            </tr>)}
          </tbody></table></div> : <p className="muted">暂无审批策略</p>}
        </section>
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>审批委托与超时升级</h3><p>委托期间被委托人可代为审批；升级扫描将超时步骤转交升级角色</p></div></div>
          <form className="form-stack" onSubmit={submitDelegation}>
            <div className="form-row">
              <Field label="委托人用户名"><input required value={delegationForm.delegatorUsername} onChange={(e) => setDelegationForm({ ...delegationForm, delegatorUsername: e.target.value })} /></Field>
              <Field label="被委托人用户名"><input required value={delegationForm.delegateUsername} onChange={(e) => setDelegationForm({ ...delegationForm, delegateUsername: e.target.value })} /></Field>
            </div>
            <div className="form-row">
              <Field label="开始日期"><input type="date" required value={delegationForm.startDate} onChange={(e) => setDelegationForm({ ...delegationForm, startDate: e.target.value })} /></Field>
              <Field label="结束日期"><input type="date" required value={delegationForm.endDate} onChange={(e) => setDelegationForm({ ...delegationForm, endDate: e.target.value })} /></Field>
            </div>
            <button className="button primary">创建审批委托</button>
          </form>
          <div className="form-row" style={{ marginTop: 12 }}>
            <button className="button" onClick={() => submit(async () => { setEscalateResult(await api('/platform/approvals/escalate', { method: 'POST', body: {} })); }, '超时审批升级扫描已完成', loadPlatform)}>扫描并升级超时审批 →</button>
          </div>
          {escalateResult && <div className="info-note" style={{ marginTop: 10 }}>扫描时间 {escalateResult.asOf ?? '—'} · 升级 {escalateResult.escalatedCount ?? 0} 条{(escalateResult.escalated ?? []).map((entry) => `；请求 #${entry.requestId ?? entry.request_id} ${entry.fromRole ?? ''} → ${entry.toRole ?? ''}`).join('')}</div>}
          <h3 className="section-heading">委托列表</h3>
          {delegations.length ? <div className="table-wrap"><table><thead><tr><th>委托人</th><th>被委托人</th><th>期间</th><th>状态</th></tr></thead><tbody>
            {delegations.map((entry) => <tr key={entry.id}><td>{entry.delegator_username}</td><td>{entry.delegate_username}</td><td>{String(entry.start_date).slice(0, 10)} ~ {String(entry.end_date).slice(0, 10)}</td><td>{Number(entry.active_flag) ? '生效' : '失效'}</td></tr>)}
          </tbody></table></div> : <p className="muted">暂无审批委托</p>}
        </section>
      </div>
    </>}
  </>;
}

const demoTokens = [
  ['adm-token-v060', '管理员 ADMIN', '全部权限'],
  ['acc-token-v060', '会计 ACCOUNTANT', '财务 / 报表 / 平台只读'],
  ['wh-token-v060', '仓库 WAREHOUSE', '仓储 / 库存 / 报表只读'],
  ['pln-token-v060', '计划 PLANNER', 'MRP / 生产 / 仓储只读'],
  ['aud-token-v060', '审计 AUDITOR', '报表 / 平台只读 / 审计'],
];

function LoginPage({ onLogin }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const submit = (event) => {
    event.preventDefault();
    const next = value.trim();
    if (!next) { setError('请输入 API Token 后登录'); return; }
    onLogin(next);
  };
  return <div className="login-shell">
    <div className="login-card">
      <div className="brand login-brand"><span className="brand-mark">E</span><span>ERP agent<small>业财一体化工作台</small></span></div>
      <h2>登录工作台</h2>
      <p>输入 API Token 进入系统。令牌保存在本机浏览器中，可随时退出登录切换身份。</p>
      <form className="login-form" onSubmit={submit}>
        <Field label="API Token"><input autoFocus value={value} placeholder="例如 adm-token-v060" onChange={(event) => { setValue(event.target.value); setError(''); }} /></Field>
        {error && <div className="alert error">{error}</div>}
        <button className="button primary" type="submit">登录 →</button>
      </form>
      <div className="login-demo">
        <span>演示令牌（点击快速填入）</span>
        <div className="login-demo-list">
          {demoTokens.map(([token, role, scope]) => <button key={token} type="button" className="login-demo-item" onClick={() => { setValue(token); setError(''); }}>
            <b>{role}</b><code>{token}</code><small>{scope}</small>
          </button>)}
        </div>
      </div>
    </div>
  </div>;
}

function Deepening4Page({ data, run, initialTab = 'warehouse', singleTab = false }) {
  const [tab, setTab] = useState(initialTab);
  const [loadError, setLoadError] = useState('');
  const today = addDaysText(0);
  const monthStart = `${today.slice(0, 7)}-01`;
  const monthEnd = `${today.slice(0, 7)}-28`;
  const itemOptions = (data.items ?? []).map((row) => [row.id, `${row.code} · ${row.name}`]);
  const warehouseOptions = (data.warehouses ?? []).map((row) => [row.id, `${row.code} · ${row.name}`]);
  const supplierOptions = (data.suppliers ?? []).map((row) => [row.id, `${row.code} · ${row.name}`]);
  const submit = async (action, message, reload) => { await run(action, message); if (reload) await reload(); };

  // ---- warehouse ----
  const [loadPlans, setLoadPlans] = useState([]);
  const [planForm, setPlanForm] = useState({ carrier: '', vehicleNo: '', departureDate: today, shipmentIds: '' });
  const [consolidateForm, setConsolidateForm] = useState({ packageIds: '', carrier: '', trackingNo: '' });
  const [consolidateResult, setConsolidateResult] = useState(null);
  const [shipments, setShipments] = useState([]);
  const [trackingId, setTrackingId] = useState('');
  const [tracking, setTracking] = useState(null);
  const [trackingForm, setTrackingForm] = useState({ status: 'IN_TRANSIT', location: '', description: '' });
  // ---- production ----
  const [matrices, setMatrices] = useState([]);
  const [workCenters, setWorkCenters] = useState([]);
  const [matrixForm, setMatrixForm] = useState({ workCenterId: '', fromGroup: '', toGroup: '', setupMinutes: '30' });
  const [tiers, setTiers] = useState([]);
  const [tierForm, setTierForm] = useState({ supplierId: '', itemId: '', minQuantity: '10', unitPrice: '' });
  // ---- finance ----
  const [exposurePeriod, setExposurePeriod] = useState(today.slice(0, 7));
  const [exposure, setExposure] = useState(null);
  const [translationForm, setTranslationForm] = useState({ periodCode: today.slice(0, 7), closingRate: '7.2', averageRate: '7', historicalRate: '7.1', post: false });
  const [translation, setTranslation] = useState(null);
  const [assets, setAssets] = useState([]);
  // ---- platform ----
  const [fieldPolicies, setFieldPolicies] = useState([]);
  const [fieldPolicyForm, setFieldPolicyForm] = useState({ entityType: 'customers', fieldName: '', inputField: '', readPermission: '', writePermission: '' });
  const [auditVerify, setAuditVerify] = useState(null);
  const [archives, setArchives] = useState([]);
  const [archiveBeforeId, setArchiveBeforeId] = useState('');
  // ---- quality ----
  const [claims, setClaims] = useState([]);
  const [claimForm, setClaimForm] = useState({ supplierId: '', claimType: 'QUALITY', amountCents: '', reason: '' });
  const [voidForm, setVoidForm] = useState({ reversalId: '', reason: '' });
  const [voidResult, setVoidResult] = useState(null);
  const [perfRange, setPerfRange] = useState({ from: monthStart, to: monthEnd, autoSuspend: false });
  const [perfResult, setPerfResult] = useState(null);
  // ---- mrp ----
  const [accuracyRange, setAccuracyRange] = useState({ from: monthStart, to: addDaysText(30) });
  const [accuracy, setAccuracy] = useState(null);
  const [whatIfForm, setWhatIfForm] = useState({ horizonDays: '10', startDate: today, warehouseId: '', timeFenceDays: '0' });
  const [whatIfResult, setWhatIfResult] = useState(null);

  const loadWarehouse = async () => {
    try {
      const [planRows, shipmentRows] = await Promise.all([api('/warehouse/load-plans'), api('/warehouse/shipments')]);
      setLoadPlans(planRows); setShipments(shipmentRows); setLoadError('');
    } catch (cause) { setLoadError(cause.message); }
  };
  const loadProduction = async () => {
    try {
      const [matrixRows, tierRows, centerRows] = await Promise.all([api('/production/setup-matrices'), api('/production/subcontract-price-tiers'), api('/finance/work-centers')]);
      setMatrices(matrixRows); setTiers(tierRows); setWorkCenters(centerRows); setLoadError('');
    } catch (cause) { setLoadError(cause.message); }
  };
  const loadFinance = async () => {
    try { setAssets(await api('/finance/fixed-assets')); setLoadError(''); }
    catch (cause) { setLoadError(cause.message); }
  };
  const loadPlatform = async () => {
    try {
      const [policyRows, archiveRows] = await Promise.all([api('/platform/field-permission-policies'), api('/audit/archives')]);
      setFieldPolicies(policyRows); setArchives(archiveRows); setLoadError('');
    } catch (cause) { setLoadError(cause.message); }
  };
  const loadQuality = async () => {
    try { setClaims(await api('/quality/supplier-claims')); setLoadError(''); }
    catch (cause) { setLoadError(cause.message); }
  };
  useEffect(() => {
    if (tab === 'warehouse') loadWarehouse();
    else if (tab === 'production') loadProduction();
    else if (tab === 'finance') loadFinance();
    else if (tab === 'platform') loadPlatform();
    else if (tab === 'quality') loadQuality();
    else if (tab === 'mrp') loadAccuracy();
  }, [tab]);

  const createPlan = async () => {
    const shipmentIds = planForm.shipmentIds.split(',').map((entry) => Number(entry.trim())).filter((entry) => entry > 0);
    await submit(() => api('/warehouse/load-plans', { method: 'POST', body: { carrier: planForm.carrier || undefined, vehicleNo: planForm.vehicleNo || undefined, departureDate: planForm.departureDate, ...(shipmentIds.length ? { shipmentIds } : {}) } }), '装车计划已创建', loadWarehouse);
  };
  const loadTracking = async (shipmentId = trackingId) => {
    if (!shipmentId) { setTracking(null); return; }
    try { setTracking(await api(`/warehouse/shipments/${shipmentId}/tracking`)); setLoadError(''); }
    catch (cause) { setTracking(null); setLoadError(cause.message); }
  };
  const addTracking = async () => {
    await submit(() => api(`/warehouse/shipments/${trackingId}/tracking`, { method: 'POST', body: { status: trackingForm.status, location: trackingForm.location || undefined, description: trackingForm.description || undefined } }), '物流轨迹事件已登记', () => loadTracking());
  };
  const consolidate = async () => {
    const packageIds = consolidateForm.packageIds.split(',').map((entry) => Number(entry.trim())).filter((entry) => entry > 0);
    try {
      setConsolidateResult(await api('/warehouse/packages/consolidate', { method: 'POST', body: { packageIds, carrier: consolidateForm.carrier || undefined, trackingNo: consolidateForm.trackingNo || undefined } }));
      setLoadError('');
    } catch (cause) { setConsolidateResult(null); setLoadError(cause.message); }
  };
  const loadExposure = async () => {
    try { setExposure(await api(`/finance/fx-exposure?period=${exposurePeriod}`)); setLoadError(''); }
    catch (cause) { setExposure(null); setLoadError(cause.message); }
  };
  const runTranslation = async () => {
    try {
      setTranslation(await api('/finance/translation-statements', { method: 'POST', body: {
        periodCode: translationForm.periodCode, closingRate: Number(translationForm.closingRate),
        averageRate: translationForm.averageRate ? Number(translationForm.averageRate) : undefined,
        historicalRate: translationForm.historicalRate ? Number(translationForm.historicalRate) : undefined,
        post: translationForm.post,
      } }));
      setLoadError('');
    } catch (cause) { setTranslation(null); setLoadError(cause.message); }
  };
  const reverseImpairment = (asset) => {
    const input = window.prompt(`请输入 ${asset.asset_no} 的减值转回金额（元）`, '');
    if (input === null) return;
    const reversalAmount = Number(input);
    if (!(reversalAmount > 0)) { setLoadError('减值转回金额必须大于 0'); return; }
    submit(() => api(`/finance/fixed-assets/${asset.id}/reverse-impairment`, { method: 'POST', body: { reversalAmount, reversalDate: today } }), '固定资产减值已转回', loadFinance);
  };
  const verifyAudit = async () => {
    try { setAuditVerify(await api('/audit/verify')); setLoadError(''); }
    catch (cause) { setAuditVerify(null); setLoadError(cause.message); }
  };
  const archiveAudit = async () => {
    const beforeId = Number(archiveBeforeId);
    if (!(beforeId > 0)) { setLoadError('归档截止日志 ID 必须大于零'); return; }
    await submit(() => api('/audit/archives', { method: 'POST', body: { beforeId } }), '审计日志已归档封存', loadPlatform);
  };
  const evaluatePerformance = async () => {
    try {
      setPerfResult(await api('/quality/supplier-performance/evaluate', { method: 'POST', body: { from: perfRange.from, to: perfRange.to, autoSuspend: perfRange.autoSuspend } }));
      setLoadError('');
    } catch (cause) { setPerfResult(null); setLoadError(cause.message); }
  };
  const loadAccuracy = async () => {
    try { setAccuracy(await api(`/mrp/forecast-accuracy?from=${accuracyRange.from}&to=${accuracyRange.to}`)); setLoadError(''); }
    catch (cause) { setAccuracy(null); setLoadError(cause.message); }
  };
  const runWhatIf = async () => {
    try {
      const base = { horizonDays: Number(whatIfForm.horizonDays || 10), startDate: whatIfForm.startDate, ...(whatIfForm.warehouseId ? { warehouseId: Number(whatIfForm.warehouseId) } : {}) };
      const scenarios = [
        { name: '基线', overrides: {} },
        { name: '时界冻结', overrides: { timeFenceDays: Number(whatIfForm.timeFenceDays || 0) } },
        { name: '短周期', overrides: { horizonDays: Math.max(1, Math.floor(Number(whatIfForm.horizonDays || 10) / 2)) } },
      ];
      setWhatIfResult(await api('/mrp/what-if', { method: 'POST', body: { base, scenarios } }));
      setLoadError('');
    } catch (cause) { setWhatIfResult(null); setLoadError(cause.message); }
  };

  return <>
    <SectionTitle title={{ warehouse: '装车计划与物流跟踪', production: '换型与委外计价', finance: '外币折算与合并报表', platform: '字段权限与审计治理', quality: '供应商质量与索赔', mrp: '运输计划与预测分析' }[tab] ?? '运营进阶能力'} description="按仓储、生产、财务、平台、质量和计划职责组织的进阶功能">
      <span className="counter-chip">边界补齐 · 迁移 V010</span>
    </SectionTitle>
    {loadError && <div className="alert error">{loadError}<button onClick={() => setLoadError('')}>×</button></div>}
    {!singleTab && <div className="tabs">
      {[['warehouse', '仓储物流'], ['production', '换型与委外计价'], ['finance', '外币折算与合并'], ['platform', '字段权限与审计'], ['quality', '供应商质量与索赔'], ['mrp', '运输计划与预测分析']].map(([key, label]) => <button key={key} className={tab === key ? 'selected' : ''} onClick={() => setTab(key)}>{label}</button>)}
    </div>}

    {tab === 'warehouse' && <>
      <div className="workspace-grid">
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>新建装车计划</h3><p>将运输中的运输单编入装车计划，发车后可结算运费</p></div></div>
          <div className="form-stack">
            <div className="form-row">
              <Field label="承运商"><input value={planForm.carrier} onChange={(e) => setPlanForm({ ...planForm, carrier: e.target.value })} /></Field>
              <Field label="车牌号"><input value={planForm.vehicleNo} onChange={(e) => setPlanForm({ ...planForm, vehicleNo: e.target.value })} /></Field>
            </div>
            <Field label="发车日期"><input type="date" value={planForm.departureDate} onChange={(e) => setPlanForm({ ...planForm, departureDate: e.target.value })} /></Field>
            <Field label="运输单 ID（逗号分隔，可空）"><input value={planForm.shipmentIds} onChange={(e) => setPlanForm({ ...planForm, shipmentIds: e.target.value })} /></Field>
            <button className="button primary" onClick={createPlan}>创建装车计划 →</button>
          </div>
        </section>
        <section className="panel table-panel">
          <div className="panel-head"><div><h3>装车计划与运费结算</h3><p>发车生成在途轨迹事件；运费结算 借 6601 / 贷 2202</p></div><button className="text-button" onClick={loadWarehouse}>刷新</button></div>
          {loadPlans.length ? <div className="table-wrap"><table><thead><tr><th>计划号</th><th>承运商 / 车牌</th><th>发车日</th><th>状态</th><th>运输单</th><th>运费</th><th>操作</th></tr></thead><tbody>
            {loadPlans.map((plan) => <tr key={plan.id}>
              <td className="code">{plan.plan_no}</td><td>{plan.carrier ?? '—'}<small className="cell-sub">{plan.vehicle_no ?? ''}</small></td>
              <td>{String(plan.departure_date ?? '').slice(0, 10)}</td><td><span className="status-pill">{plan.status}</span></td>
              <td>{(plan.shipments ?? []).map((shipment) => shipment.shipment_no).join('、') || '—'}</td>
              <td>{Number(plan.settled_flag) ? money(Number(plan.freight_cost_cents ?? 0) / 100) : '—'}<small className="cell-sub">{plan.voucher_no ?? ''}</small></td>
              <td>
                {plan.status === 'OPEN' && <button className="table-action" onClick={() => submit(() => api(`/warehouse/load-plans/${plan.id}/dispatch`, { method: 'POST', body: {} }), '装车计划已发车', loadWarehouse)}>发车 →</button>}
                {plan.status === 'DISPATCHED' && !Number(plan.settled_flag) && <button className="table-action" onClick={() => { const cost = window.prompt('请输入运费（元）', '300'); if (cost === null) return; submit(() => api(`/warehouse/load-plans/${plan.id}/settle`, { method: 'POST', body: { freightCost: Number(cost) } }), '运费已结算并生成凭证', loadWarehouse); }}>结算运费 →</button>}
                {plan.status === 'DISPATCHED' && Number(plan.settled_flag) ? <span className="muted">已结算</span> : null}
              </td>
            </tr>)}
          </tbody></table></div> : <Empty text="暂无装车计划" />}
        </section>
      </div>
      <div className="workspace-grid" style={{ marginTop: 18 }}>
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>多包裹合单发运</h3><p>同一销售订单下多个已打包包裹合并发运，生成合单运输单</p></div></div>
          <div className="form-stack">
            <Field label="包装单 ID（逗号分隔，至少两个）"><input value={consolidateForm.packageIds} onChange={(e) => setConsolidateForm({ ...consolidateForm, packageIds: e.target.value })} placeholder="例如 1,2" /></Field>
            <div className="form-row">
              <Field label="承运商"><input value={consolidateForm.carrier} onChange={(e) => setConsolidateForm({ ...consolidateForm, carrier: e.target.value })} /></Field>
              <Field label="运单号"><input value={consolidateForm.trackingNo} onChange={(e) => setConsolidateForm({ ...consolidateForm, trackingNo: e.target.value })} /></Field>
            </div>
            <button className="button primary" onClick={consolidate}>合单发运 →</button>
            {consolidateResult && <div className="info-note">运输单 {consolidateResult.shipmentNo ?? '—'} · 包裹 {consolidateResult.packageCount ?? 0} 个 · 承运商 {consolidateResult.carrier ?? '—'}</div>}
          </div>
        </section>
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>物流轨迹</h3><p>按运输单追加轨迹事件；DELIVERED 自动签收关单</p></div></div>
          <div className="form-stack">
            <div className="form-row">
              <Field label="运输单"><Select value={trackingId} onChange={(e) => { setTrackingId(e.target.value); loadTracking(e.target.value); }} options={shipments.map((shipment) => [shipment.id, `${shipment.shipment_no} · ${shipment.status}`])} empty="选择运输单" /></Field>
              <Field label="事件状态"><select value={trackingForm.status} onChange={(e) => setTrackingForm({ ...trackingForm, status: e.target.value })}><option value="PICKED_UP">已揽收</option><option value="IN_TRANSIT">运输中</option><option value="OUT_FOR_DELIVERY">派送中</option><option value="DELIVERED">已签收</option><option value="EXCEPTION">异常</option></select></Field>
            </div>
            <div className="form-row">
              <Field label="位置"><input value={trackingForm.location} onChange={(e) => setTrackingForm({ ...trackingForm, location: e.target.value })} /></Field>
              <Field label="说明"><input value={trackingForm.description} onChange={(e) => setTrackingForm({ ...trackingForm, description: e.target.value })} /></Field>
            </div>
            <button className="button primary" disabled={!trackingId} onClick={addTracking}>登记轨迹事件 →</button>
            {tracking && <div className="info-note">运输单 {tracking.shipment?.shipment_no} · 当前状态 {tracking.shipment?.status} · 轨迹 {tracking.events?.length ?? 0} 条：{(tracking.events ?? []).map((event) => `${String(event.event_time ?? '').slice(0, 16)} ${event.status}${event.location ? `@${event.location}` : ''}`).join('；') || '—'}</div>}
          </div>
        </section>
      </div>
    </>}

    {tab === 'production' && <>
      <div className="workspace-grid">
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>换型矩阵</h3><p>按物料 setup_group 记录工作中心换型分钟数，排程时计入换型时间</p></div></div>
          <div className="form-stack">
            <Field label="工作中心"><Select value={matrixForm.workCenterId} onChange={(e) => setMatrixForm({ ...matrixForm, workCenterId: e.target.value })} options={workCenters.map((center) => [center.id, `${center.work_center_code ?? center.code ?? center.id} · ${center.work_center_name ?? center.name ?? ''}`])} empty="选择工作中心" /></Field>
            <div className="form-row">
              <Field label="原组"><input value={matrixForm.fromGroup} onChange={(e) => setMatrixForm({ ...matrixForm, fromGroup: e.target.value.toUpperCase() })} /></Field>
              <Field label="目标组"><input value={matrixForm.toGroup} onChange={(e) => setMatrixForm({ ...matrixForm, toGroup: e.target.value.toUpperCase() })} /></Field>
            </div>
            <Field label="换型分钟"><input type="number" min="0" step="1" value={matrixForm.setupMinutes} onChange={(e) => setMatrixForm({ ...matrixForm, setupMinutes: e.target.value })} /></Field>
            <button className="button primary" onClick={() => submit(() => api('/production/setup-matrices', { method: 'POST', body: { workCenterId: Number(matrixForm.workCenterId), fromGroup: matrixForm.fromGroup, toGroup: matrixForm.toGroup, setupMinutes: Number(matrixForm.setupMinutes) } }), '换型矩阵已保存', loadProduction)}>保存换型矩阵 →</button>
          </div>
        </section>
        <section className="panel table-panel">
          <div className="panel-head"><div><h3>换型矩阵列表</h3><p>工作中心内从原组切换到目标组的换型时间</p></div><button className="text-button" onClick={loadProduction}>刷新</button></div>
          {matrices.length ? <div className="table-wrap"><table><thead><tr><th>工作中心</th><th>原组</th><th>目标组</th><th>换型分钟</th></tr></thead><tbody>
            {matrices.map((matrix) => <tr key={matrix.id}><td>{matrix.workCenterCode} · {matrix.workCenterName}</td><td>{matrix.fromGroup}</td><td>{matrix.toGroup}</td><td>{matrix.setupMinutes}</td></tr>)}
          </tbody></table></div> : <Empty text="暂无换型矩阵" />}
        </section>
      </div>
      <div className="workspace-grid" style={{ marginTop: 18 }}>
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>委外阶梯价</h3><p>按供应商 + 物料 + 最小数量维护阶梯单价（元）</p></div></div>
          <div className="form-stack">
            <Field label="供应商"><Select value={tierForm.supplierId} onChange={(e) => setTierForm({ ...tierForm, supplierId: e.target.value })} options={supplierOptions} empty="选择供应商" /></Field>
            <Field label="物料"><Select value={tierForm.itemId} onChange={(e) => setTierForm({ ...tierForm, itemId: e.target.value })} options={itemOptions} empty="选择物料" /></Field>
            <div className="form-row">
              <Field label="最小数量"><input type="number" min="0.001" step="0.001" value={tierForm.minQuantity} onChange={(e) => setTierForm({ ...tierForm, minQuantity: e.target.value })} /></Field>
              <Field label="单价（元）"><input type="number" min="0" step="0.01" value={tierForm.unitPrice} onChange={(e) => setTierForm({ ...tierForm, unitPrice: e.target.value })} /></Field>
            </div>
            <button className="button primary" onClick={() => submit(() => api('/production/subcontract-price-tiers', { method: 'POST', body: { supplierId: Number(tierForm.supplierId), itemId: Number(tierForm.itemId), minQuantity: Number(tierForm.minQuantity), unitPrice: Number(tierForm.unitPrice) } }), '委外阶梯价已保存', loadProduction)}>保存阶梯价 →</button>
          </div>
        </section>
        <section className="panel table-panel">
          <div className="panel-head"><div><h3>阶梯价列表</h3><p>委外订单结算按数量匹配适用阶梯价</p></div><button className="text-button" onClick={loadProduction}>刷新</button></div>
          {tiers.length ? <div className="table-wrap"><table><thead><tr><th>供应商</th><th>物料</th><th>最小数量</th><th>阶梯单价</th><th>状态</th></tr></thead><tbody>
            {tiers.map((tier) => <tr key={tier.id}><td>{tier.supplierCode} · {tier.supplierName}</td><td>{tier.itemCode} · {tier.itemName}</td><td>{quantity(tier.minQuantity)}</td><td>{money(Number(tier.unitPriceCents) / 100)}</td><td>{Number(tier.activeFlag) ? '启用' : '停用'}</td></tr>)}
          </tbody></table></div> : <Empty text="暂无委外阶梯价" />}
        </section>
      </div>
    </>}

    {tab === 'finance' && <>
      <div className="workspace-grid">
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>外币敞口分析</h3><p>区分货币性 / 非货币性项目；非货币性项目不按期末汇率重估</p></div></div>
          <div className="form-stack">
            <Field label="期间"><input type="month" value={exposurePeriod} onChange={(e) => setExposurePeriod(e.target.value)} /></Field>
            <button className="button primary" onClick={loadExposure}>查询外币敞口 →</button>
            {exposure && <div className="info-note">货币性项目 {exposure.monetary?.accounts?.length ?? 0} 个 / 合计 {money(Number(exposure.monetary?.totalCents ?? 0) / 100)} · 非货币性项目 {exposure.nonMonetary?.accounts?.length ?? 0} 个（不重估）· 未结外币往来 {exposure.openFxItems?.length ?? 0} 项</div>}
          </div>
        </section>
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>外币报表折算</h3><p>资产负债按期末汇率、权益按历史汇率、损益按平均汇率；可过账折算差额至 4001</p></div></div>
          <div className="form-stack">
            <div className="form-row">
              <Field label="期间"><input type="month" value={translationForm.periodCode} onChange={(e) => setTranslationForm({ ...translationForm, periodCode: e.target.value })} /></Field>
              <Field label="期末汇率"><input type="number" min="0.0001" step="0.0001" value={translationForm.closingRate} onChange={(e) => setTranslationForm({ ...translationForm, closingRate: e.target.value })} /></Field>
            </div>
            <div className="form-row">
              <Field label="平均汇率"><input type="number" min="0.0001" step="0.0001" value={translationForm.averageRate} onChange={(e) => setTranslationForm({ ...translationForm, averageRate: e.target.value })} /></Field>
              <Field label="历史汇率"><input type="number" min="0.0001" step="0.0001" value={translationForm.historicalRate} onChange={(e) => setTranslationForm({ ...translationForm, historicalRate: e.target.value })} /></Field>
            </div>
            <label className="field"><span>同时过账折算差额</span><input type="checkbox" checked={translationForm.post} onChange={(e) => setTranslationForm({ ...translationForm, post: e.target.checked })} /></label>
            <button className="button primary" onClick={runTranslation}>折算报表 →</button>
            {translation && <div className="info-note">资产 {money(Number(translation.assetsTranslatedCents ?? 0) / 100)} · 负债 {money(Number(translation.liabilitiesTranslatedCents ?? 0) / 100)} · 权益 {money(Number(translation.equityTranslatedCents ?? 0) / 100)} · 净利润 {money(Number(translation.netIncomeTranslatedCents ?? 0) / 100)} · 折算差额 {money(Number(translation.translationDifferenceCents ?? 0) / 100)}{translation.voucherNo ? ` · 凭证 ${translation.voucherNo}` : ''}</div>}
          </div>
        </section>
      </div>
      <section className="panel table-panel" style={{ marginTop: 18 }}>
        <div className="panel-head"><div><h3>固定资产减值转回</h3><p>已计提减值的资产可在减值金额内转回，借记 1603 / 贷记 6701</p></div><button className="text-button" onClick={loadFinance}>刷新</button></div>
        {assets.length ? <div className="table-wrap"><table><thead><tr><th>资产编号</th><th>名称</th><th>原值</th><th>累计折旧</th><th>减值准备</th><th>状态</th><th>操作</th></tr></thead><tbody>
          {assets.map((asset) => <tr key={asset.id}>
            <td className="code">{asset.asset_no}</td><td>{asset.name}</td>
            <td>{money(Number(asset.acquisition_cost_cents) / 100)}</td>
            <td>{money(Number(asset.accumulated_depreciation_cents) / 100)}</td>
            <td>{Number(asset.impairment_cents) ? money(Number(asset.impairment_cents) / 100) : '—'}</td>
            <td><span className="status-pill">{asset.status}</span></td>
            <td>{asset.status === 'ACTIVE' && Number(asset.impairment_cents) > 0 ? <button className="table-action" onClick={() => reverseImpairment(asset)}>减值转回 →</button> : <span className="muted">—</span>}</td>
          </tr>)}
        </tbody></table></div> : <p className="muted">暂无固定资产</p>}
      </section>
    </>}

    {tab === 'platform' && <>
      <div className="workspace-grid">
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>字段级权限策略</h3><p>控制敏感字段读取脱敏与写入拦截；权限点支持 field:* 通配</p></div></div>
          <div className="form-stack">
            <div className="form-row">
              <Field label="实体类型"><input value={fieldPolicyForm.entityType} onChange={(e) => setFieldPolicyForm({ ...fieldPolicyForm, entityType: e.target.value.toLowerCase() })} /></Field>
              <Field label="字段列名"><input value={fieldPolicyForm.fieldName} onChange={(e) => setFieldPolicyForm({ ...fieldPolicyForm, fieldName: e.target.value })} placeholder="credit_limit_cents" /></Field>
            </div>
            <div className="form-row">
              <Field label="输入字段名（可空）"><input value={fieldPolicyForm.inputField} onChange={(e) => setFieldPolicyForm({ ...fieldPolicyForm, inputField: e.target.value })} placeholder="creditLimit" /></Field>
              <Field label="读权限点（可空）"><input value={fieldPolicyForm.readPermission} onChange={(e) => setFieldPolicyForm({ ...fieldPolicyForm, readPermission: e.target.value })} placeholder="field:customers.creditLimit" /></Field>
            </div>
            <Field label="写权限点（可空）"><input value={fieldPolicyForm.writePermission} onChange={(e) => setFieldPolicyForm({ ...fieldPolicyForm, writePermission: e.target.value })} /></Field>
            <button className="button primary" onClick={() => submit(() => api('/platform/field-permission-policies', { method: 'POST', body: {
              entityType: fieldPolicyForm.entityType, fieldName: fieldPolicyForm.fieldName,
              inputField: fieldPolicyForm.inputField || undefined, readPermission: fieldPolicyForm.readPermission || undefined,
              writePermission: fieldPolicyForm.writePermission || undefined,
            } }), '字段权限策略已保存', loadPlatform)}>保存字段策略 →</button>
          </div>
        </section>
        <section className="panel table-panel">
          <div className="panel-head"><div><h3>字段权限策略列表</h3><p>未授权用户读取时字段置空并返回 maskedFields，写入时返回 403</p></div><button className="text-button" onClick={loadPlatform}>刷新</button></div>
          {fieldPolicies.length ? <div className="table-wrap"><table><thead><tr><th>实体</th><th>字段</th><th>输入字段</th><th>读权限</th><th>写权限</th><th>状态</th></tr></thead><tbody>
            {fieldPolicies.map((policy) => <tr key={policy.id}><td>{policy.entityType}</td><td className="code">{policy.fieldName}</td><td>{policy.inputField ?? '—'}</td><td><small>{policy.readPermission}</small></td><td><small>{policy.writePermission}</small></td><td>{Number(policy.activeFlag) ? '启用' : '停用'}</td></tr>)}
          </tbody></table></div> : <Empty text="暂无字段权限策略" />}
        </section>
      </div>
      <div className="workspace-grid" style={{ marginTop: 18 }}>
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>审计日志防篡改链</h3><p>逐条校验 prev_hash / entry_hash；归档封存区间首尾哈希，原日志保留</p></div></div>
          <div className="form-stack">
            <div className="form-row">
              <button className="button" onClick={verifyAudit}>校验审计哈希链 →</button>
              <button className="button" onClick={loadPlatform}>刷新归档</button>
            </div>
            {auditVerify && <div className={`info-note`}>校验结果：{auditVerify.valid ? '通过' : `失败（${auditVerify.reason}，断裂于 #${auditVerify.brokenAt}）`} · 已校验 {auditVerify.checkedCount ?? 0} 条 · 范围 #{auditVerify.firstId ?? '—'} ~ #{auditVerify.lastId ?? '—'}</div>}
            <Field label="归档截止日志 ID（不含）"><input type="number" min="1" value={archiveBeforeId} onChange={(e) => setArchiveBeforeId(e.target.value)} /></Field>
            <button className="button primary" onClick={archiveAudit}>归档封存审计日志 →</button>
          </div>
        </section>
        <section className="panel table-panel">
          <div className="panel-head"><div><h3>审计归档记录</h3><p>每次归档记录区间、条数与首尾哈希，用于后续取证校验</p></div></div>
          {archives.length ? <div className="table-wrap"><table><thead><tr><th>归档号</th><th>日志区间</th><th>条数</th><th>首哈希</th><th>尾哈希</th><th>归档人 / 时间</th></tr></thead><tbody>
            {archives.map((archive) => <tr key={archive.id}>
              <td className="code">{archive.archive_no}</td><td>#{archive.from_id} ~ #{archive.to_id}</td><td>{archive.entry_count}</td>
              <td><small>{String(archive.first_hash ?? '').slice(0, 12)}…</small></td><td><small>{String(archive.last_hash ?? '').slice(0, 12)}…</small></td>
              <td>{archive.created_by}<small className="cell-sub">{String(archive.created_at ?? '').slice(0, 19)}</small></td>
            </tr>)}
          </tbody></table></div> : <Empty text="暂无审计归档" />}
        </section>
      </div>
    </>}

    {tab === 'quality' && <>
      <div className="workspace-grid">
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>供应商索赔单</h3><p>质量 / 延迟 / 价格索赔；批准后借记 2203 应付账款、贷记 6601 销售费用</p></div></div>
          <div className="form-stack">
            <Field label="供应商"><Select value={claimForm.supplierId} onChange={(e) => setClaimForm({ ...claimForm, supplierId: e.target.value })} options={supplierOptions} empty="选择供应商" /></Field>
            <div className="form-row">
              <Field label="索赔类型"><select value={claimForm.claimType} onChange={(e) => setClaimForm({ ...claimForm, claimType: e.target.value })}><option value="QUALITY">质量 QUALITY</option><option value="DELAY">延迟 DELAY</option><option value="PRICE">价格 PRICE</option><option value="OTHER">其他 OTHER</option></select></Field>
              <Field label="索赔金额（分）"><input type="number" min="1" step="1" value={claimForm.amountCents} onChange={(e) => setClaimForm({ ...claimForm, amountCents: e.target.value })} /></Field>
            </div>
            <Field label="索赔原因"><input value={claimForm.reason} onChange={(e) => setClaimForm({ ...claimForm, reason: e.target.value })} /></Field>
            <button className="button primary" onClick={() => submit(() => api('/quality/supplier-claims', { method: 'POST', body: { supplierId: Number(claimForm.supplierId), claimType: claimForm.claimType, amountCents: Number(claimForm.amountCents), reason: claimForm.reason } }), '索赔单已创建', loadQuality)}>创建索赔单 →</button>
          </div>
        </section>
        <section className="panel table-panel">
          <div className="panel-head"><div><h3>索赔单处理</h3><p>OPEN 状态可批准或驳回；批准生成会计凭证</p></div><button className="text-button" onClick={loadQuality}>刷新</button></div>
          {claims.length ? <div className="table-wrap"><table><thead><tr><th>索赔单号</th><th>供应商</th><th>类型</th><th>金额</th><th>原因</th><th>状态</th><th>凭证</th><th>操作</th></tr></thead><tbody>
            {claims.map((claim) => <tr key={claim.id}>
              <td className="code">{claim.claim_no}</td><td>{claim.supplier_name ?? claim.supplier_code}</td><td>{claim.claim_type}</td>
              <td>{money(Number(claim.amount_cents) / 100)}</td><td>{claim.reason}</td><td><span className="status-pill">{claim.status}</span></td>
              <td className="code">{claim.voucher_no ?? '—'}</td>
              <td>{claim.status === 'OPEN' ? <div className="form-row"><button className="table-action" onClick={() => submit(() => api(`/quality/supplier-claims/${claim.id}/decision`, { method: 'POST', body: { decision: 'APPROVE' } }), '索赔单已批准并生成凭证', loadQuality)}>批准 →</button><button className="table-action" onClick={() => submit(() => api(`/quality/supplier-claims/${claim.id}/decision`, { method: 'POST', body: { decision: 'REJECT' } }), '索赔单已驳回', loadQuality)}>驳回 →</button></div> : <span className="muted">—</span>}</td>
            </tr>)}
          </tbody></table></div> : <Empty text="暂无索赔单" />}
        </section>
      </div>
      <div className="workspace-grid" style={{ marginTop: 18 }}>
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>红字发票作废</h3><p>作废已过账红冲：反向凭证、恢复退货行可红冲数量并重新打开应付明细</p></div></div>
          <div className="form-stack">
            <Field label="红冲记录 ID"><input type="number" min="1" value={voidForm.reversalId} onChange={(e) => setVoidForm({ ...voidForm, reversalId: e.target.value })} /></Field>
            <Field label="作废原因"><input value={voidForm.reason} onChange={(e) => setVoidForm({ ...voidForm, reason: e.target.value })} /></Field>
            <button className="button primary" onClick={async () => { try { const result = await api(`/quality/purchase-invoice-reversals/${Number(voidForm.reversalId)}/void`, { method: 'POST', body: { reason: voidForm.reason || undefined } }); setVoidResult(result); setLoadError(''); } catch (cause) { setVoidResult(null); setLoadError(cause.message); } }}>作废红字发票 →</button>
            {voidResult && <div className="info-note">红冲 {voidResult.reversalNo} 已作废 · 恢复数量 {quantity(voidResult.restoredQuantity)} · 作废凭证 {voidResult.voidVoucherNo}</div>}
          </div>
        </section>
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>供应商绩效与准入联动</h3><p>批准索赔扣分；未决索赔或 D 级暂停合作，可自动停用供应商</p></div></div>
          <div className="form-stack">
            <div className="form-row">
              <Field label="开始日期"><input type="date" value={perfRange.from} onChange={(e) => setPerfRange({ ...perfRange, from: e.target.value })} /></Field>
              <Field label="结束日期"><input type="date" value={perfRange.to} onChange={(e) => setPerfRange({ ...perfRange, to: e.target.value })} /></Field>
            </div>
            <label className="field"><span>自动暂停不合格供应商</span><input type="checkbox" checked={perfRange.autoSuspend} onChange={(e) => setPerfRange({ ...perfRange, autoSuspend: e.target.checked })} /></label>
            <button className="button primary" onClick={evaluatePerformance}>评估供应商绩效 →</button>
            {perfResult && <div className="info-note">供应商 {perfResult.supplierCount} 家 · 自动暂停 {perfResult.suspendedCount ?? 0} 家{(perfResult.suspendedSuppliers ?? []).map((entry) => `：${entry.supplierCode}`).join('')}</div>}
          </div>
        </section>
      </div>
      {perfResult && <section className="panel table-panel" style={{ marginTop: 18 }}>
        <div className="panel-head"><div><h3>绩效评估结果</h3><p>分数、等级与准入状态（QUALIFIED / REVIEW / SUSPENDED）</p></div></div>
        <div className="table-wrap"><table><thead><tr><th>供应商</th><th>收货 / 退货</th><th>索赔（未决 / 批准）</th><th>分数</th><th>等级</th><th>准入状态</th><th>建议</th></tr></thead><tbody>
          {(perfResult.suppliers ?? []).map((entry) => <tr key={entry.supplierId}>
            <td>{entry.supplierCode} · {entry.supplierName}</td><td>{entry.receiptCount} / {entry.returnCount}</td>
            <td>{entry.openClaimCount} / {entry.approvedClaimCount}</td><td>{entry.score}</td><td><span className="status-pill">{entry.grade}</span></td>
            <td><span className="status-pill">{entry.admissionStatus}</span></td><td>{entry.recommendation}</td>
          </tr>)}
        </tbody></table></div>
      </section>}
    </>}

    {tab === 'mrp' && <>
      <div className="workspace-grid">
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>预测版本对比与分组织分析</h3><p>按 forecast_version 对比同一实际销量，并按销售订单组织统计实际需求</p></div></div>
          <div className="form-stack">
            <div className="form-row">
              <Field label="开始日期"><input type="date" value={accuracyRange.from} onChange={(e) => setAccuracyRange({ ...accuracyRange, from: e.target.value })} /></Field>
              <Field label="结束日期"><input type="date" value={accuracyRange.to} onChange={(e) => setAccuracyRange({ ...accuracyRange, to: e.target.value })} /></Field>
            </div>
            <button className="button primary" onClick={loadAccuracy}>分析预测版本 →</button>
            {accuracy && <>
              <div className="info-note">整体 MAPE {accuracy.overall?.mapePercent}% · 准确率 {accuracy.overall?.accuracyPercent}%</div>
              {(accuracy.byVersion ?? []).length > 0 && <div className="table-wrap"><table><thead><tr><th>预测版本</th><th>物料数</th><th>预测</th><th>实际</th><th>偏差</th><th>MAPE</th><th>准确率</th></tr></thead><tbody>
                {accuracy.byVersion.map((entry) => <tr key={entry.forecastVersion}><td className="code">{entry.forecastVersion}</td><td>{entry.itemCount}</td><td>{quantity(entry.forecastTotal)}</td><td>{quantity(entry.actualTotal)}</td><td>{entry.biasPercent === null ? '—' : `${entry.biasPercent}%`}</td><td>{entry.mapePercent}%</td><td>{entry.accuracyPercent}%</td></tr>)}
              </tbody></table></div>}
              {(accuracy.byOrgUnit ?? []).length > 0 && <div className="table-wrap"><table><thead><tr><th>组织</th><th>订单数</th><th>实际数量</th></tr></thead><tbody>
                {accuracy.byOrgUnit.map((entry) => <tr key={`${entry.orgUnitId ?? 'none'}`}><td>{entry.orgUnitCode ? `${entry.orgUnitCode} · ${entry.orgUnitName}` : entry.orgUnitName}</td><td>{entry.orderCount}</td><td>{quantity(entry.actualQuantity)}</td></tr>)}
              </tbody></table></div>}
            </>}
          </div>
        </section>
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>What-if 差异明细与敏感性</h3><p>对比基线与情景的提案增减、数量差异，并按覆盖参数汇总敏感性</p></div></div>
          <div className="form-stack">
            <div className="form-row">
              <Field label="计划期天数"><input type="number" min="1" max="180" value={whatIfForm.horizonDays} onChange={(e) => setWhatIfForm({ ...whatIfForm, horizonDays: e.target.value })} /></Field>
              <Field label="起始日期"><input type="date" value={whatIfForm.startDate} onChange={(e) => setWhatIfForm({ ...whatIfForm, startDate: e.target.value })} /></Field>
            </div>
            <div className="form-row">
              <Field label="仓库（可空）"><Select value={whatIfForm.warehouseId} onChange={(e) => setWhatIfForm({ ...whatIfForm, warehouseId: e.target.value })} options={warehouseOptions} empty="全部仓库" /></Field>
              <Field label="时界天数（情景）"><input type="number" min="0" max="60" value={whatIfForm.timeFenceDays} onChange={(e) => setWhatIfForm({ ...whatIfForm, timeFenceDays: e.target.value })} /></Field>
            </div>
            <button className="button primary" onClick={runWhatIf}>运行 What-if 对比 →</button>
          </div>
        </section>
      </div>
      {whatIfResult && <>
        <section className="panel table-panel" style={{ marginTop: 18 }}>
          <div className="panel-head"><div><h3>情景差异</h3><p>基线提案 {whatIfResult.baseline?.proposalCount ?? 0} 条 · 计划数量 {quantity(whatIfResult.baseline?.totalPlannedQuantity)}（模拟运行，不落库）</p></div></div>
          <div className="table-wrap"><table><thead><tr><th>情景</th><th>提案数</th><th>提案差异</th><th>计划数量</th><th>数量差异</th><th>新增</th><th>移除</th><th>变更</th><th>例外</th></tr></thead><tbody>
            {whatIfResult.scenarios.map((scenario) => <tr key={scenario.name}>
              <td>{scenario.name}</td><td>{scenario.proposalCount}</td><td>{scenario.deltas?.proposalCount ?? 0}</td>
              <td>{quantity(scenario.totalPlannedQuantity)}</td><td>{quantity(scenario.deltas?.totalPlannedQuantity ?? 0)}</td>
              <td>{(scenario.differenceDetails?.added ?? []).length}</td><td>{(scenario.differenceDetails?.removed ?? []).length}</td>
              <td>{(scenario.differenceDetails?.changed ?? []).length}</td><td>{scenario.summary?.exceptionCount ?? 0}</td>
            </tr>)}
          </tbody></table></div>
        </section>
        <section className="panel table-panel" style={{ marginTop: 18 }}>
          <div className="panel-head"><div><h3>参数敏感性</h3><p>按情景覆盖参数聚合提案数与计划数量的平均 / 最大影响</p></div></div>
          <div className="table-wrap"><table><thead><tr><th>参数</th><th>情景数</th><th>取值</th><th>提案总差异</th><th>数量总差异</th><th>平均提案差异</th><th>平均数量差异</th><th>最大绝对数量差异</th></tr></thead><tbody>
            {(whatIfResult.sensitivity ?? []).map((entry) => <tr key={entry.parameter}>
              <td className="code">{entry.parameter}</td><td>{entry.scenarioCount}</td><td>{JSON.stringify(entry.values)}</td>
              <td>{entry.totalProposalDelta}</td><td>{quantity(entry.totalQuantityDelta)}</td>
              <td>{entry.averageProposalDelta}</td><td>{quantity(entry.averageQuantityDelta)}</td><td>{quantity(entry.maxAbsQuantityDelta)}</td>
            </tr>)}
          </tbody></table></div>
        </section>
      </>}
    </>}
  </>;
}

const workOrderStatusLabel = { RELEASE_PENDING: '待下达', RELEASED: '已下达', IN_PROGRESS: '执行中', PAUSED: '已暂停', QUALITY_HOLD: '待质检', PENDING_SETTLE: '完工待结算', CLOSED: '已结案', CANCELLED: '已取消', REJECTED: '已拒绝', SHORT_CLOSED: '已短关' };
const workOrderActionLabel = { release: '下达', reject: '拒绝', cancel: '取消', start: '开始执行', pause: '暂停', resume: '恢复执行', hold: '质量暂停', resolve: '质量恢复', settle: '转待结算', short_close: '短关', close: '结案' };
const workOrderStatusTone = { RELEASE_PENDING: 'amber', RELEASED: 'blue', IN_PROGRESS: 'blue', PAUSED: 'amber', QUALITY_HOLD: 'amber', PENDING_SETTLE: 'blue', CLOSED: 'green' };

function WorkOrderPage({ run, initialTab = 'workbench' }) {
  const [tab, setTab] = useState(initialTab);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [bench, setBench] = useState(null);
  const [orders, setOrders] = useState([]);
  const [filters, setFilters] = useState({ workOrderNo: '', status: '', ownerName: '', plannedDateFrom: '', plannedDateTo: '' });
  const [detail, setDetail] = useState(null);
  const [selectedId, setSelectedId] = useState('');
  const [productionOrders, setProductionOrders] = useState([]);
  const [createForm, setCreateForm] = useState({ productionOrderId: '', ownerName: '', plannedStartDate: '', plannedEndDate: '' });
  const [readiness, setReadiness] = useState(null);
  const [reportForm, setReportForm] = useState({ qualifiedQuantity: '', scrapQuantity: '0', reworkQuantity: '0', wipQuantity: '0', laborMinutes: '', machineMinutes: '', downtimeCode: '', downtimeMinutes: '', idempotencyKey: '' });
  const [issueForm, setIssueForm] = useState({ itemId: '', quantity: '' });
  const [receiptForm, setReceiptForm] = useState({ quantity: '' });
  const [inspectionForm, setInspectionForm] = useState({ quantity: '', lotId: '' });
  const [dispositionForm, setDispositionForm] = useState({ dispositionType: 'SCRAP', quantity: '', reason: '', holdWorkOrder: false });

  const guard = async (action, successMessage, reload) => {
    setError('');
    try {
      const result = await action();
      if (successMessage) setMessage(successMessage);
      if (reload) await reload();
      return result;
    } catch (cause) {
      setError(cause.message);
      return null;
    }
  };

  const loadBench = async () => { try { setBench(await api('/work-orders/workbench')); setError(''); } catch (cause) { setError(cause.message); } };
  const loadOrders = async (currentFilters = filters) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(currentFilters)) if (value) params.set(key, value);
    try { setOrders(await api(`/work-orders?${params.toString()}`)); setError(''); } catch (cause) { setError(cause.message); }
  };
  const loadDetail = async (id = selectedId) => {
    if (!id) return;
    try {
      const loaded = await api(`/work-orders/${id}`);
      setDetail(loaded);
      setSelectedId(id);
      setError('');
    } catch (cause) { setError(cause.message); }
  };
  const loadProductionOrders = async () => {
    try {
      const open = await api('/orders/production');
      setProductionOrders(open ?? []);
    } catch { setProductionOrders([]); }
  };
  useEffect(() => {
    if (tab === 'workbench') loadBench();
    else if (tab === 'ledger') loadOrders();
    else if (['exec', 'dispatch', 'quality', 'close'].includes(tab)) { loadOrders({ status: 'RELEASED,IN_PROGRESS,PAUSED,QUALITY_HOLD,PENDING_SETTLE' }); loadProductionOrders(); }
  }, [tab]);
  const refreshAll = async () => {
    await loadDetail(selectedId);
    if (tab === 'workbench') await loadBench();
    if (tab === 'ledger') await loadOrders();
    else await loadOrders({ status: 'RELEASED,IN_PROGRESS,PAUSED,QUALITY_HOLD,PENDING_SETTLE' });
  };

  const createWorkOrder = () => guard(async () => {
    const body = { productionOrderId: Number(createForm.productionOrderId) };
    if (createForm.ownerName) body.ownerName = createForm.ownerName;
    if (createForm.plannedStartDate) body.plannedStartDate = createForm.plannedStartDate;
    if (createForm.plannedEndDate) body.plannedEndDate = createForm.plannedEndDate;
    const created = await api('/work-orders', { method: 'POST', body });
    setSelectedId(created.id);
    await loadDetail(created.id);
    return created;
  }, '工单已生成（待下达）', async () => { await loadOrders(); await loadBench(); });

  const checkReadiness = () => guard(async () => {
    const result = await api(`/work-orders/${selectedId}/readiness`);
    setReadiness(result);
    return result;
  }, null, null);

  const releaseWorkOrder = (force) => {
    let reason = '';
    if (force) {
      reason = window.prompt('强制下达需要填写理由（客户急单、缺料外购补足等）', '');
      if (!reason || reason.trim().length < 2) return;
    }
    return guard(() => api(`/work-orders/${selectedId}/release`, { method: 'POST', body: force ? { force: true, reason } : {} }), force ? '已强制下达（理由已记录）' : '工单已下达', refreshAll);
  };
  const transition = (action, needReason = false) => {
    let reason = '';
    if (needReason) {
      reason = window.prompt(`请输入${workOrderActionLabel[action]}原因`, '');
      if (!reason || reason.trim().length < 2) return;
    }
    return guard(() => api(`/work-orders/${selectedId}/actions`, { method: 'POST', body: { action, ...(reason ? { reason } : {}) } }), `工单已${workOrderActionLabel[action]}`, refreshAll);
  };
  const dispatchOp = (operationId) => guard(() => api(`/work-orders/${selectedId}/operations/${operationId}/dispatch`, { method: 'POST', body: {} }), '工序已派工', refreshAll);
  const opAction = (operationId, action) => guard(() => api(`/work-orders/${selectedId}/operations/${operationId}/${action}`, { method: 'POST', body: {} }), `工序已${action === 'start' ? '开始' : action === 'pause' ? '暂停' : '恢复'}`, refreshAll);
  const reportOp = (operationId) => guard(() => api(`/work-orders/${selectedId}/operations/${operationId}/report`, {
    method: 'POST',
    body: {
      qualifiedQuantity: Number(reportForm.qualifiedQuantity || 0), scrapQuantity: Number(reportForm.scrapQuantity || 0),
      reworkQuantity: Number(reportForm.reworkQuantity || 0), wipQuantity: Number(reportForm.wipQuantity || 0),
      ...(reportForm.laborMinutes ? { laborMinutes: Number(reportForm.laborMinutes) } : {}),
      ...(reportForm.machineMinutes ? { machineMinutes: Number(reportForm.machineMinutes) } : {}),
      ...(reportForm.downtimeCode ? { downtimeCode: reportForm.downtimeCode, downtimeMinutes: Number(reportForm.downtimeMinutes || 0) } : {}),
      ...(reportForm.idempotencyKey ? { idempotencyKey: reportForm.idempotencyKey } : {}),
    },
  }), '报工成功，数量与成本已勾稽', refreshAll);
  const issueMaterial = () => guard(() => api(`/work-orders/${selectedId}/material-issue`, { method: 'POST', body: { lines: [{ itemId: Number(issueForm.itemId), quantity: Number(issueForm.quantity) }] } }), '领料成功并已入账', refreshAll);
  const returnMaterial = () => guard(() => api(`/work-orders/${selectedId}/material-return`, { method: 'POST', body: { lines: [{ itemId: Number(issueForm.itemId), quantity: Number(issueForm.quantity) }] } }), '退料成功并已入账', refreshAll);
  const createReceipt = () => guard(() => api(`/work-orders/${selectedId}/receipts`, { method: 'POST', body: { quantity: Number(receiptForm.quantity) } }), '完工入库成功', refreshAll);
  const createInspection = () => guard(() => api(`/work-orders/${selectedId}/inspections`, { method: 'POST', body: { quantity: Number(inspectionForm.quantity) } }), '检验批已创建', refreshAll);
  const decideDisposition = () => guard(() => api(`/work-orders/${selectedId}/dispositions`, {
    method: 'POST',
    body: { dispositionType: dispositionForm.dispositionType, quantity: Number(dispositionForm.quantity), reason: dispositionForm.reason, ...(inspectionForm.lotId ? { lotId: Number(inspectionForm.lotId) } : {}), ...(dispositionForm.holdWorkOrder ? { holdWorkOrder: true } : {}) },
  }), '质量处置已记录', refreshAll);
  const closeWorkOrder = () => guard(() => api(`/work-orders/${selectedId}/close`, { method: 'POST', body: {} }), '工单已结案，成本与差异已结转', refreshAll);

  const statusPill = (status) => <span className={`status-pill status-${workOrderStatusTone[status] ?? 'amber'}`}>{workOrderStatusLabel[status] ?? status}</span>;
  const detailStatus = detail?.status;
  const nextActions = detail?.nextActions ?? [];
  const itemOptions = (productionOrders ?? []).map((row) => [row.id ?? row, `${row.order_no ?? row} · ${row.item_name ?? ''}`]);

  return <>
    <SectionTitle title={{ workbench: '工单工作台', ledger: '工单台账', exec: '工单执行', dispatch: '工序派工', quality: '工单质量与处置', close: '工单成本与结案' }[tab] ?? '工单管理'} description="以工单为中心的现场执行：来源生产订单 → 齐套下达 → 派工报工 → 质量处置 → 完工结案，状态与数量全程勾稽">
      <span className="counter-chip">工单管理 · 迁移 V011</span>
    </SectionTitle>
    {error && <div className="alert error">{error}<button onClick={() => setError('')}>×</button></div>}
    {message && <div className="alert success">{message}<button onClick={() => setMessage('')}>×</button></div>}
    <div className="tabs">
      {[['workbench', '工单工作台'], ['ledger', '工单台账'], ['exec', '工单执行'], ['dispatch', '工序派工'], ['quality', '工单质量与处置'], ['close', '工单成本与结案']].map(([key, label]) => <button key={key} className={tab === key ? 'selected' : ''} onClick={() => setTab(key)}>{label}</button>)}
    </div>

    {(tab === 'workbench') && <>
      <div className="metric-grid">
        {['RELEASE_PENDING', 'RELEASED', 'IN_PROGRESS', 'PENDING_SETTLE'].map((status) => (
          <Metric key={status} label={workOrderStatusLabel[status]} value={bench?.counts?.[status] ?? 0} detail="按工单状态统计" icon="⚙" tone={workOrderStatusTone[status] ?? 'blue'} />
        ))}
      </div>
      <div className="workspace-grid" style={{ marginTop: 18 }}>
        <section className="panel table-panel">
          <div className="panel-head"><div><h3>待下达工单</h3><p>从生产订单生成；下达前系统执行齐套检查</p></div><button className="text-button" onClick={loadBench}>刷新</button></div>
          {bench?.pendingRelease?.length ? <div className="table-wrap"><table><thead><tr><th>工单号</th><th>物料</th><th>计划量</th><th>计划开始</th><th>来源订单</th><th>操作</th></tr></thead><tbody>
            {bench.pendingRelease.map((row) => <tr key={row.id}>
              <td className="code">{row.workOrderNo}</td><td>{row.itemCode}<small className="cell-sub">{row.itemName}</small></td>
              <td>{quantity(row.plannedQuantity)}</td><td>{row.plannedStartDate ?? '—'}</td><td>{row.productionOrderNo ?? '—'}</td>
              <td><button className="table-action" onClick={async () => { await loadDetail(row.id); setTab('ledger'); }}>查看 →</button></td>
            </tr>)}
          </tbody></table></div> : <Empty text="暂无待下达工单" />}
        </section>
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>从生产订单生成工单</h3><p>固化 BOM 与工艺路线版本快照；同一订单不允许重复生成</p></div></div>
          <div className="form-stack">
            <Field label="生产订单"><select value={createForm.productionOrderId} onChange={(e) => setCreateForm({ ...createForm, productionOrderId: e.target.value })}>
              <option value="">请选择生产订单</option>
              {itemOptions.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select></Field>
            <Field label="负责人"><input value={createForm.ownerName} onChange={(e) => setCreateForm({ ...createForm, ownerName: e.target.value })} /></Field>
            <div className="form-row">
              <Field label="计划开始"><input type="date" value={createForm.plannedStartDate} onChange={(e) => setCreateForm({ ...createForm, plannedStartDate: e.target.value })} /></Field>
              <Field label="计划结束"><input type="date" value={createForm.plannedEndDate} onChange={(e) => setCreateForm({ ...createForm, plannedEndDate: e.target.value })} /></Field>
            </div>
            <button className="button primary" onClick={createWorkOrder} disabled={!createForm.productionOrderId}>生成工单 →</button>
          </div>
        </section>
      </div>
      <div className="workspace-grid" style={{ marginTop: 18 }}>
        <section className="panel table-panel">
          <div className="panel-head"><div><h3>缺料预警</h3><p>下达前齐套不足的物料与缺口</p></div></div>
          {bench?.materialShortages?.length ? <div className="table-wrap"><table><thead><tr><th>工单号</th><th>物料</th><th>需求</th><th>已领</th><th>缺口</th></tr></thead><tbody>
            {bench.materialShortages.map((row, index) => <tr key={`${row.workOrderId}-${index}`}>
              <td className="code">{row.workOrderNo}</td><td>{row.itemCode}</td><td>{quantity(row.requiredQuantity)}</td><td>{quantity(row.netIssuedQuantity)}</td><td>{quantity(row.shortfallQuantity)}</td>
            </tr>)}
          </tbody></table></div> : <Empty text="当前无缺料工单" />}
        </section>
        <section className="panel table-panel">
          <div className="panel-head"><div><h3>待质检 / 待结算</h3><p>检验批待决策与完工待结算工单</p></div></div>
          <div className="table-wrap"><table><thead><tr><th>类型</th><th>工单号 / 检验批</th><th>数量</th><th>状态</th><th>操作</th></tr></thead><tbody>
            {(bench?.pendingQuality ?? []).map((row) => <tr key={`q-${row.lotId}`}>
              <td>检验批</td><td className="code">{row.workOrderNo}<small className="cell-sub">{row.lotNo}</small></td><td>{quantity(row.quantity)}</td><td>{row.status}</td>
              <td><button className="table-action" onClick={async () => { await loadDetail(row.workOrderId); setTab('quality'); }}>处置 →</button></td>
            </tr>)}
            {(bench?.pendingClose ?? []).map((row) => <tr key={`c-${row.id}`}>
              <td>待结算</td><td className="code">{row.workOrderNo}</td><td>{quantity(row.plannedQuantity)}</td><td>{statusPill('PENDING_SETTLE')}</td>
              <td><button className="table-action" onClick={async () => { await loadDetail(row.id); setTab('close'); }}>结案 →</button></td>
            </tr>)}
            {!(bench?.pendingQuality ?? []).length && !(bench?.pendingClose ?? []).length ? <tr><td colSpan="5"><Empty text="暂无待质检或待结算任务" /></td></tr> : null}
          </tbody></table></div>
        </section>
      </div>
    </>}

    {tab === 'ledger' && <>
      <div className="workspace-grid">
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>工单台账筛选</h3><p>按工单号、状态、负责人与计划日期筛选</p></div></div>
          <div className="form-stack">
            <div className="form-row">
              <Field label="工单号"><input value={filters.workOrderNo} onChange={(e) => setFilters({ ...filters, workOrderNo: e.target.value })} /></Field>
              <Field label="负责人"><input value={filters.ownerName} onChange={(e) => setFilters({ ...filters, ownerName: e.target.value })} /></Field>
            </div>
            <div className="form-row">
              <Field label="状态"><select value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}>
                <option value="">全部</option>
                {Object.entries(workOrderStatusLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select></Field>
              <Field label="计划开始（起）"><input type="date" value={filters.plannedDateFrom} onChange={(e) => setFilters({ ...filters, plannedDateFrom: e.target.value })} /></Field>
            </div>
            <div className="form-row">
              <Field label="计划开始（止）"><input type="date" value={filters.plannedDateTo} onChange={(e) => setFilters({ ...filters, plannedDateTo: e.target.value })} /></Field>
              <div className="form-row" style={{ alignSelf: 'end' }}>
                <button className="button primary" onClick={() => loadOrders()}>查询 →</button>
              </div>
            </div>
          </div>
        </section>
        <section className="panel table-panel">
          <div className="panel-head"><div><h3>工单台账</h3><p>计划量、已报工、合格、废品、待执行工序、欠料与成本状态</p></div><button className="text-button" onClick={() => loadOrders()}>刷新</button></div>
          {orders.length ? <div className="table-wrap"><table><thead><tr><th>工单号</th><th>状态</th><th>物料</th><th>计划量</th><th>已报工</th><th>合格</th><th>废品</th><th>待执行工序</th><th>欠料</th><th>成本</th><th>操作</th></tr></thead><tbody>
            {orders.map((row) => <tr key={row.id} style={{ cursor: 'pointer' }} onClick={async () => { await loadDetail(row.id); }}>
              <td className="code">{row.workOrderNo}</td>
              <td>{statusPill(row.status)}</td>
              <td>{row.itemCode}<small className="cell-sub">{row.itemName}</small></td>
              <td>{quantity(row.plannedQuantity)}</td><td>{quantity(row.reportedQuantity)}</td><td>{quantity(row.qualifiedQuantity)}</td><td>{quantity(row.scrapQuantity)}</td>
              <td>{row.pendingOperation ? `${row.pendingOperation.operationCode}` : '—'}</td>
              <td>{row.materialShortage ? '⚠ 缺料' : '齐套'}</td>
              <td>{row.costStatus === 'CLOSED' ? '已结案' : '在制'}</td>
              <td><button className="table-action" onClick={async (event) => { event.stopPropagation(); await loadDetail(row.id); }}>详情 →</button></td>
            </tr>)}
          </tbody></table></div> : <Empty text="暂无工单" />}
        </section>
      </div>
      {detail && <div className="workspace-grid" style={{ marginTop: 18 }}>
        <section className="panel" style={{ gridColumn: '1 / -1' }}>
          <div className="panel-head"><div><h3>工单详情 · {detail.workOrderNo}</h3><p>来源 {detail.productionOrder?.orderNo ?? detail.parentWorkOrder?.workOrderNo ?? '手工'} · 计划版本 {detail.planVersion} · 快照固化 BOM 与工艺路线</p></div><span>{statusPill(detailStatus)}</span></div>
          <div className="metric-grid" style={{ margin: '12px 0' }}>
            <Metric label="计划数量" value={quantity(detail.plannedQuantity)} detail={detail.item?.code ?? ''} icon="▦" tone="blue" />
            <Metric label="合格产出" value={quantity(detail.output.outputQuantity)} detail={`已入库 ${quantity(detail.output.receivedQuantity)}`} icon="✓" tone="green" />
            <Metric label="报废 / 返工" value={`${quantity(detail.output.scrapDispositionQuantity)} / ${quantity(detail.output.reworkDispositionQuantity)}`} detail="处置数量" icon="⚠" tone="amber" />
            <Metric label="在制成本" value={money(detail.costs.wipCents / 100)} detail={`差异 ${money(detail.costs.varianceCents / 100)}`} icon="▧" tone="violet" />
          </div>
          <p className="muted">下一步可执行动作：{nextActions.length ? nextActions.map((action) => `${workOrderActionLabel[action.action] ?? action.action}${action.reasonRequired ? '（需原因）' : ''}`).join(' / ') : '无（终态）'}</p>
          {detail.readiness && !detail.readiness.ready && <div className="alert error">下达检查未通过：{detail.readiness.blockers.map((blocker) => `${blocker.code} ${blocker.message}`).join('；')}</div>}
          {readiness && readiness.blockers && readiness.blockers.length > 0 && <div className="alert error">齐套检查（{readiness.checkedAt?.slice(0, 19)}）：{readiness.blockers.map((blocker) => `${blocker.code} ${blocker.message}${blocker.expectedAvailableDate ? `（预计可用 ${blocker.expectedAvailableDate}）` : ''}`).join('；')}</div>}
          {readiness && readiness.ready && <div className="alert success">齐套检查通过（{readiness.checkedAt?.slice(0, 19)}）</div>}
          <div className="table-wrap"><table><thead><tr><th>工序</th><th>工作中心</th><th>机台 / 责任人</th><th>状态</th><th>计划分钟</th><th>报工投入</th><th>合格</th><th>废品</th><th>返工</th></tr></thead><tbody>
            {detail.operations.map((op) => <tr key={op.id}>
              <td>{op.sequenceNo} · {op.operationCode}<small className="cell-sub">{op.operationName}</small></td>
              <td>{op.workCenterCode}</td><td>{op.machineNo ?? '—'} / {op.assignee ?? '—'}</td><td><span className="status-pill">{op.status}</span></td>
              <td>{op.plannedMinutes}</td><td>{quantity(op.reportedInput)}</td><td>{quantity(op.reportedQualified)}</td><td>{quantity(op.reportedScrap)}</td><td>{quantity(op.reportedRework)}</td>
            </tr>)}
            {!detail.operations.length && <tr><td colSpan="9"><Empty text="尚未下达，下达后按工艺路线快照生成工序任务" /></td></tr>}
          </tbody></table></div>
        </section>
      </div>}
    </>}

    {tab === 'exec' && <>
      <div className="workspace-grid">
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>选择工单</h3><p>工单执行与报工</p></div></div>
          <div className="form-stack">
            <Field label="工单"><select value={selectedId} onChange={(e) => loadDetail(e.target.value)}>
              <option value="">请选择工单</option>
              {orders.map((row) => <option key={row.id} value={row.id}>{row.workOrderNo} · {workOrderStatusLabel[row.status] ?? row.status}</option>)}
            </select></Field>
            {detail && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {nextActions.map((action) => <button key={action.action} className="button" onClick={() => transition(action.action, action.reasonRequired)}>{workOrderActionLabel[action.action]}</button>)}
              <button className="button" onClick={checkReadiness}>齐套检查</button>
            </div>}
          </div>
        </section>
        {detail && <section className="panel table-panel">
          <div className="panel-head"><div><h3>工序报工</h3><p>合格 + 废品 + 返工 + 在制 = 投入；末道工序按合格量反冲领料</p></div></div>
          <div className="form-stack">
            {detail.operations.filter((op) => op.status !== 'COMPLETED').map((op) => <div key={op.id} className="form-stack" style={{ borderTop: '1px solid var(--line, #ddd)', paddingTop: 10 }}>
              <p><b>工序 {op.sequenceNo} · {op.operationCode}</b>（{op.status}）</p>
              <div className="form-row">
                <Field label="合格数量"><input value={reportForm.qualifiedQuantity} onChange={(e) => setReportForm({ ...reportForm, qualifiedQuantity: e.target.value })} /></Field>
                <Field label="废品"><input value={reportForm.scrapQuantity} onChange={(e) => setReportForm({ ...reportForm, scrapQuantity: e.target.value })} /></Field>
                <Field label="返工"><input value={reportForm.reworkQuantity} onChange={(e) => setReportForm({ ...reportForm, reworkQuantity: e.target.value })} /></Field>
                <Field label="在制"><input value={reportForm.wipQuantity} onChange={(e) => setReportForm({ ...reportForm, wipQuantity: e.target.value })} /></Field>
              </div>
              <div className="form-row">
                <Field label="人工分钟"><input value={reportForm.laborMinutes} onChange={(e) => setReportForm({ ...reportForm, laborMinutes: e.target.value })} placeholder="默认按工艺" /></Field>
                <Field label="设备分钟"><input value={reportForm.machineMinutes} onChange={(e) => setReportForm({ ...reportForm, machineMinutes: e.target.value })} /></Field>
                <Field label="停机原因"><input value={reportForm.downtimeCode} onChange={(e) => setReportForm({ ...reportForm, downtimeCode: e.target.value })} placeholder="MACHINE_DOWN" /></Field>
                <Field label="停机分钟"><input value={reportForm.downtimeMinutes} onChange={(e) => setReportForm({ ...reportForm, downtimeMinutes: e.target.value })} /></Field>
              </div>
              <Field label="幂等键（防重复提交）"><input value={reportForm.idempotencyKey} onChange={(e) => setReportForm({ ...reportForm, idempotencyKey: e.target.value })} placeholder="可选" /></Field>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button className="table-action" onClick={() => opAction(op.id, 'start')}>开始</button>
                <button className="table-action" onClick={() => opAction(op.id, 'pause')}>暂停</button>
                <button className="table-action" onClick={() => opAction(op.id, 'resume')}>恢复</button>
                <button className="button primary" onClick={() => reportOp(op.id)} disabled={!reportForm.qualifiedQuantity}>报工 →</button>
              </div>
            </div>)}
            {!detail.operations.filter((op) => op.status !== 'COMPLETED').length && <Empty text="全部工序已完成" />}
          </div>
        </section>}
      </div>
      {detail && <div className="workspace-grid" style={{ marginTop: 18 }}>
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>领料 / 退料</h3><p>按工单物料需求逐行领补退</p></div></div>
          <div className="form-stack">
            <Field label="物料 ID"><input value={issueForm.itemId} onChange={(e) => setIssueForm({ ...issueForm, itemId: e.target.value })} placeholder={detail.components[0] ? String(detail.components[0].itemId) : ''} /></Field>
            <Field label="数量"><input value={issueForm.quantity} onChange={(e) => setIssueForm({ ...issueForm, quantity: e.target.value })} /></Field>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="button primary" onClick={issueMaterial}>领料 →</button>
              <button className="button" onClick={returnMaterial}>退料 →</button>
            </div>
            <div className="table-wrap"><table><thead><tr><th>物料</th><th>需求</th><th>已领</th><th>已退</th><th>缺口</th></tr></thead><tbody>
              {detail.components.map((component) => <tr key={component.id}>
                <td>{component.itemCode}</td><td>{quantity(component.requiredQuantity)}</td><td>{quantity(component.issuedQuantity)}</td><td>{quantity(component.returnedQuantity)}</td>
                <td>{component.shortageQuantity > 0 ? `⚠ ${quantity(component.shortageQuantity)}` : '齐套'}</td>
              </tr>)}
            </tbody></table></div>
          </div>
        </section>
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>完工入库</h3><p>支持部分完工；入库数量与合格产出勾稽（检验物料入质检库存）</p></div></div>
          <div className="form-stack">
            <Field label={`本次入库数量（剩余可入库 ${quantity(detail.output.receivableQuantity)}）`}><input value={receiptForm.quantity} onChange={(e) => setReceiptForm({ ...receiptForm, quantity: e.target.value })} /></Field>
            <button className="button primary" onClick={createReceipt} disabled={!(Number(receiptForm.quantity) > 0)}>完工入库 →</button>
            <div className="table-wrap"><table><thead><tr><th>入库单号</th><th>数量</th><th>库存状态</th><th>金额</th></tr></thead><tbody>
              {detail.receipts.map((receipt) => <tr key={receipt.id}><td className="code">{receipt.receiptNo}</td><td>{quantity(receipt.quantity)}</td><td>{receipt.stockStatus}</td><td>{money(receipt.amountCents / 100)}</td></tr>)}
              {!detail.receipts.length && <tr><td colSpan="4"><Empty text="暂无完工入库记录" /></td></tr>}
            </tbody></table></div>
          </div>
        </section>
      </div>}
    </>}

    {tab === 'dispatch' && <>
      <div className="workspace-grid">
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>选择工单</h3><p>按工艺路线派工到机台、班次与责任人</p></div></div>
          <div className="form-stack">
            <Field label="工单"><select value={selectedId} onChange={(e) => loadDetail(e.target.value)}>
              <option value="">请选择工单</option>
              {orders.map((row) => <option key={row.id} value={row.id}>{row.workOrderNo} · {workOrderStatusLabel[row.status] ?? row.status}</option>)}
            </select></Field>
          </div>
        </section>
        {detail && <section className="panel table-panel">
          <div className="panel-head"><div><h3>工序派工</h3><p>前道未完成不能派工后道；并行工序需配置并行组</p></div><button className="text-button" onClick={refreshAll}>刷新</button></div>
          <div className="table-wrap"><table><thead><tr><th>工序</th><th>工作中心</th><th>机台</th><th>责任人</th><th>状态</th><th>操作</th></tr></thead><tbody>
            {detail.operations.map((op) => <tr key={op.id}>
              <td>{op.sequenceNo} · {op.operationCode}</td><td>{op.workCenterCode}</td><td>{op.machineNo ?? '—'}</td><td>{op.assignee ?? '—'}</td><td><span className="status-pill">{op.status}</span></td>
              <td>{['PENDING', 'READY'].includes(op.status) ? <button className="table-action" onClick={() => dispatchOp(op.id)}>派工 →</button> : <span className="muted">—</span>}</td>
            </tr>)}
          </tbody></table></div>
        </section>}
      </div>
    </>}

    {tab === 'quality' && <>
      <div className="workspace-grid">
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>选择工单</h3><p>工单质量与处置</p></div></div>
          <div className="form-stack">
            <Field label="工单"><select value={selectedId} onChange={(e) => loadDetail(e.target.value)}>
              <option value="">请选择工单</option>
              {orders.map((row) => <option key={row.id} value={row.id}>{row.workOrderNo} · {workOrderStatusLabel[row.status] ?? row.status}</option>)}
            </select></Field>
          </div>
        </section>
        {detail && <section className="panel form-panel">
          <div className="panel-head"><div><h3>创建检验批</h3><p>工序或完工时创建检验批（检验物料完工后入质检库存）</p></div></div>
          <div className="form-stack">
            <Field label="检验数量"><input value={inspectionForm.quantity} onChange={(e) => setInspectionForm({ ...inspectionForm, quantity: e.target.value })} /></Field>
            <button className="button primary" onClick={createInspection} disabled={!(Number(inspectionForm.quantity) > 0)}>创建检验批 →</button>
            <p className="muted">现有检验批：{detail.inspectionLots.map((lot) => `${lot.lotNo}（${lot.status}）`).join('、') || '无'}</p>
          </div>
        </section>}
      </div>
      {detail && <div className="workspace-grid" style={{ marginTop: 18 }}>
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>质量处置</h3><p>返工生成子工单；报废影响成本；让步计入可入库；退回指定工序</p></div></div>
          <div className="form-stack">
            <div className="form-row">
              <Field label="处置类型"><select value={dispositionForm.dispositionType} onChange={(e) => setDispositionForm({ ...dispositionForm, dispositionType: e.target.value })}>
                <option value="REWORK">返工</option><option value="SCRAP">报废</option><option value="CONCESSION">让步接收</option><option value="RETURN">退回工序</option>
              </select></Field>
              <Field label="数量"><input value={dispositionForm.quantity} onChange={(e) => setDispositionForm({ ...dispositionForm, quantity: e.target.value })} /></Field>
            </div>
            <Field label="处置原因（必填）"><input value={dispositionForm.reason} onChange={(e) => setDispositionForm({ ...dispositionForm, reason: e.target.value })} /></Field>
            <div className="form-row">
              <Field label="关联检验批 ID（可选）"><input value={inspectionForm.lotId} onChange={(e) => setInspectionForm({ ...inspectionForm, lotId: e.target.value })} /></Field>
              <Field label="是否暂停工单"><select value={dispositionForm.holdWorkOrder ? '1' : '0'} onChange={(e) => setDispositionForm({ ...dispositionForm, holdWorkOrder: e.target.value === '1' })}>
                <option value="0">否</option><option value="1">是（置为待质检）</option>
              </select></Field>
            </div>
            <button className="button primary" onClick={decideDisposition}>提交处置 →</button>
          </div>
        </section>
        <section className="panel table-panel">
          <div className="panel-head"><div><h3>处置历史</h3><p>每条处置可追溯到工单与检验批</p></div><button className="text-button" onClick={refreshAll}>刷新</button></div>
          {detail.dispositions.length ? <div className="table-wrap"><table><thead><tr><th>类型</th><th>数量</th><th>原因</th><th>检验批</th><th>返工工单</th><th>处置人</th></tr></thead><tbody>
            {detail.dispositions.map((row) => <tr key={row.id}>
              <td>{row.dispositionType}</td><td>{quantity(row.quantity)}</td><td>{row.reason}</td><td>{row.lotNo ?? '—'}</td><td>{row.reworkWorkOrderNo ?? '—'}</td><td>{row.decidedBy ?? '—'}</td>
            </tr>)}
          </tbody></table></div> : <Empty text="暂无质量处置" />}
        </section>
      </div>}
    </>}

    {tab === 'close' && <>
      <div className="workspace-grid">
        <section className="panel form-panel">
          <div className="panel-head"><div><h3>选择工单</h3><p>结案前系统列出全部阻塞项</p></div></div>
          <div className="form-stack">
            <Field label="工单"><select value={selectedId} onChange={(e) => loadDetail(e.target.value)}>
              <option value="">请选择工单</option>
              {orders.map((row) => <option key={row.id} value={row.id}>{row.workOrderNo} · {workOrderStatusLabel[row.status] ?? row.status}</option>)}
            </select></Field>
            {detail && <button className="button primary" onClick={closeWorkOrder}>结案并结转差异 →</button>}
            {detail && <div className="alert info">完工待结算工单才可结案；未完成工序、未清材料、未处理数量差异会作为阻塞项返回。</div>}
          </div>
        </section>
        {detail && <section className="panel table-panel">
          <div className="panel-head"><div><h3>成本归集与勾稽</h3><p>材料 / 人工 / 制造费用 / 返工 / 报废分项与在制、差异</p></div><button className="text-button" onClick={refreshAll}>刷新</button></div>
          <div className="metric-grid" style={{ margin: '12px 0' }}>
            <Metric label="材料" value={money(detail.costs.materialCents / 100)} detail="领料 − 退料" icon="▤" tone="blue" />
            <Metric label="人工 / 制费" value={money((detail.costs.laborCents + detail.costs.overheadCents) / 100)} detail="报工按工作中心费率" icon="▧" tone="violet" />
            <Metric label="完工入库" value={money(detail.costs.receiptValueCents / 100)} detail={`合格入库 ${quantity(detail.output.receivedQuantity)}`} icon="✓" tone="green" />
            <Metric label="在制 / 差异" value={money(detail.costs.wipCents / 100)} detail={`差异 ${money(detail.costs.varianceCents / 100)}`} icon="⚠" tone="amber" />
          </div>
          <div className="table-wrap"><table><thead><tr><th>结案检查项</th><th>结果</th></tr></thead><tbody>
            <tr><td>未完成工序</td><td>{detail.operations.filter((op) => op.status !== 'COMPLETED').map((op) => op.operationCode).join('、') || '无'}</td></tr>
            <tr><td>未完成检验批</td><td>{detail.inspectionLots.filter((lot) => ['RESULTS_PENDING', 'UD_PENDING'].includes(lot.status)).map((lot) => lot.lotNo).join('、') || '无'}</td></tr>
            <tr><td>未清材料</td><td>{detail.components.filter((component) => component.shortageQuantity > 0).map((component) => `${component.itemCode} 缺 ${quantity(component.shortageQuantity)}`).join('、') || '无'}</td></tr>
            <tr><td>数量差异</td><td>{quantity(detail.plannedQuantity)} − 入库 {quantity(detail.output.receivedQuantity)} − 报废 {quantity(detail.output.scrapDispositionQuantity)} − 退回 {quantity(detail.output.returnDispositionQuantity)} − 返工 {quantity(detail.output.reworkDispositionQuantity)} = {quantity(Math.max(0, detail.plannedQuantity - detail.output.receivedQuantity - detail.output.scrapDispositionQuantity - detail.output.returnDispositionQuantity - detail.output.reworkDispositionQuantity))}</td></tr>
            <tr><td>结案状态</td><td>{detail.costs.closeStatus === 'CLOSED' ? `已结案（${detail.costs.closeDate ?? ''}）` : '在制'}</td></tr>
          </tbody></table></div>
        </section>}
      </div>
    </>}
  </>;
}

createRoot(document.getElementById('root')).render(<App />);
