import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

const api = async (path, options = {}) => {
  const response = await fetch(`/api${path}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers ?? {}) },
    ...options,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.message ?? '请求失败');
  return result.data;
};

const navItems = [
  ['dashboard', '总览'], ['masters', '主数据'], ['purchase', '采购订单'], ['purchasing', '采购协同'],
  ['sales', '销售订单'], ['salesops', '履约与回款'], ['production', '生产订单'], ['quality', '质量管理'],
  ['mrp', '计划 / MRP'], ['procurement', '采购申请'], ['inventory', '库存'], ['finance', 'FI / CO 月结'], ['vouchers', '财务凭证'],
];
const qualityStatusLabels = { RESULTS_PENDING: '待录入结果', UD_PENDING: '待使用决策', ACCEPTED: '已接受', REJECTED: '已拒收', SCRAPPED: '已报废' };
const creditStatusLabels = { OK: '正常', HOLD: '信用冻结', RELEASED: '已放行' };
const approvalStatusLabels = { PENDING: '待审批', APPROVED: '已审批', REJECTED: '已驳回' };
const holdStatusLabels = { FROZEN: '冻结待审批', APPROVED: '已批准过账', REJECTED: '已驳回' };
const ncrStatusLabels = { OPEN: '待遏制', CONTAINED: '已遏制', ROOT_CAUSE_ANALYZED: '已完成根因分析', ACTION_PLANNED: '已制定措施', VERIFIED: '已验证', CLOSED: '已关闭' };
const capaStatusLabels = { OPEN: '待开始', IN_PROGRESS: '进行中', VERIFIED: '已验证', CLOSED: '已关闭' };
const quoteStatusLabels = { SUBMITTED: '已报价', AWARDED: '已中标', REJECTED: '未中标' };
const memoStatusLabels = { OPEN: '未核销', PARTIAL: '部分核销', APPLIED: '已核销' };
const mrpStatusLabels = { PROPOSED: '建议', FIRMED: '已确认', CONVERTED: '已转换', CANCELLED: '已取消', OBSOLETE: '已失效' };
const mrpTypeLabels = { PURCHASE_REQUISITION: '采购申请', PLANNED_ORDER: '计划生产订单' };
const mrpExceptionLabels = { BOM_MISSING: '缺少 BOM', RELEASE_DATE_BEFORE_HORIZON: '下达日早于计划期', LOT_SPLIT: '批量拆分', BOM_COMPONENT_INACTIVE: '组件已停用' };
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

  const refresh = async () => {
    setLoading(true);
    setError('');
    try {
      const [dashboard, items, customers, suppliers, warehouses, boms, purchase, sales, production, inventory, vouchers, status, itemTypes] = await Promise.all([
        api('/dashboard'), api('/masters/items'), api('/masters/customers'), api('/masters/suppliers'), api('/masters/warehouses'), api('/masters/boms'),
        api('/orders/purchase'), api('/orders/sales'), api('/orders/production'), api('/inventory'), api('/vouchers'), api('/dictionaries/document_status'), api('/dictionaries/item_type'),
      ]);
      setData({ dashboard, items, customers, suppliers, warehouses, boms, purchase, sales, production, inventory, vouchers });
      setDicts({ status: Object.fromEntries(status.map((item) => [item.code, item.name])), itemType: Object.fromEntries(itemTypes.map((item) => [item.code, item.name])) });
    } catch (cause) {
      setError(cause.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { refresh(); }, []);
  const currentLabel = useMemo(() => navItems.find(([key]) => key === page)?.[1] ?? '总览', [page]);

  const run = async (action, success) => {
    setError(''); setNotice('');
    try { await action(); setNotice(success); await refresh(); }
    catch (cause) { setError(cause.message); }
  };

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark">E</span><span>ERP agent<small>业财一体化工作台</small></span></div>
      <div className="nav-label">工作空间</div>
      <nav>{navItems.map(([key, label]) => <button key={key} className={`nav-link ${page === key ? 'active' : ''}`} onClick={() => setPage(key)}><span className="nav-dot">{label.slice(0, 1)}</span>{label}</button>)}</nav>
      <div className="sidebar-foot"><span className="status-led" />本地演示环境</div>
    </aside>
    <main className="main-area">
      <header className="topbar"><div><span className="eyebrow">ERP AGENT / MVP</span><h1>{currentLabel}</h1></div><div className="top-actions"><span className="period-chip">{data.dashboard?.period?.period_code ?? '期间未开放'} · {dicts.status?.[data.dashboard?.period?.status] ?? ''}</span><button className="icon-button" onClick={refresh} aria-label="刷新">↻</button><div className="avatar">财</div></div></header>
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
    creditLimit: '0', paymentDays: '30',
  };
  const [form, setForm] = useState(emptyForm);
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
    run(() => api(`/orders/${kind}`, { method: 'POST', body }), `${title}已创建`);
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
          <div className="info-note"><span>ⓘ</span>{isPurchase ? '收货形成库存和暂估应付；发票只能匹配已收货数量。' : '销售单价留空时自动匹配客户专属/通用价格条件；下单按 ATP 确认可承诺数量，超出客户信用额度会冻结订单，需在“履约与回款”中放行。'}</div>
          <button className="button primary" type="submit">创建订单 <span>→</span></button>
        </form>
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>订单执行</h3><p>{rows.length} 笔订单 · 最近创建的订单排在前面</p></div></div>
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
              <button className="table-action" onClick={() => run(() => api(`/orders/${kind}/${row.id}/invoice`, { method: 'POST' }), isPurchase ? '采购发票已过账' : '销售发票已过账')}>{isPurchase ? '发票' : '开票'} →</button>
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
  const [invoiceForm, setInvoiceForm] = useState({ purchaseOrderId: '', supplierInvoiceNo: '', invoiceDate: addDaysText(0), taxRate: '13', unitPriceOverride: '' });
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
    if (invoiceForm.supplierInvoiceNo.trim()) body.supplierInvoiceNo = invoiceForm.supplierInvoiceNo.trim();
    if (invoiceForm.invoiceDate) body.invoiceDate = invoiceForm.invoiceDate;
    if (invoiceForm.unitPriceOverride !== '') {
      const targetLines = poLines.filter((line) => Number(line.invoicable_quantity) > 0);
      if (!targetLines.length) { window.alert('该订单没有已收货未开票数量'); return; }
      body.lines = targetLines.map((line) => ({ lineId: Number(line.id), quantity: Number(line.invoicable_quantity), unitPrice: Number(invoiceForm.unitPriceOverride) }));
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
            {poLines.map((line) => <div key={line.id}>{line.item_code} · {line.item_name}：已收 {quantity(line.received_quantity)}，可开票 {quantity(line.invoicable_quantity)}，订单单价 {money(Number(line.unit_price_cents) / 100)}</div>)}
          </div>}
          <div className="form-row">
            <Field label="供应商发票号（留空自动生成）"><input maxLength="64" value={invoiceForm.supplierInvoiceNo} onChange={(e) => setInvoiceForm({ ...invoiceForm, supplierInvoiceNo: e.target.value })} placeholder="例如 SINV-20260001" /></Field>
            <Field label="发票日期"><input type="date" value={invoiceForm.invoiceDate} onChange={(e) => setInvoiceForm({ ...invoiceForm, invoiceDate: e.target.value })} /></Field>
          </div>
          <div className="form-row">
            <Field label="税率（%）"><input type="number" min="0" max="100" step="0.01" value={invoiceForm.taxRate} onChange={(e) => setInvoiceForm({ ...invoiceForm, taxRate: e.target.value })} /></Field>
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

createRoot(document.getElementById('root')).render(<App />);
