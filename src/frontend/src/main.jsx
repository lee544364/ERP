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
  ['dashboard', '总览'], ['masters', '主数据'], ['purchase', '采购订单'], ['sales', '销售订单'],
  ['production', '生产订单'], ['quality', '质量管理'], ['mrp', '计划 / MRP'], ['procurement', '采购申请'],
  ['inventory', '库存'], ['finance', 'FI / CO 月结'], ['vouchers', '财务凭证'],
];
const qualityStatusLabels = { RESULTS_PENDING: '待录入结果', UD_PENDING: '待使用决策', ACCEPTED: '已接受', REJECTED: '已拒收', SCRAPPED: '已报废' };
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
        {page === 'sales' && <OrderPage kind="sales" title="销售订单" data={data} dicts={dicts} run={run} />}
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
    } else body = { code: form.code, name: form.name };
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
        : <><th>编码</th><th>名称</th><th>状态</th></>}
    </tr></thead>
    <tbody>{rows.map((row) => <tr key={row.id}>
      {type === 'items' ? <>
        <td className="code">{row.code}</td><td>{row.name}</td><td>{dicts.itemType?.[row.item_type] ?? row.item_type}</td><td>{row.unit}</td>
        <td>{money(Number(row.standard_cost_cents) / 100)}</td><td>{row.procurement_type === 'MAKE' ? '自制' : '外购'}</td>
        <td>{Number(row.lead_time_days ?? 0)} 天</td><td>{quantity(row.safety_stock)}</td><td>{Number(row.inspection_required) ? '需检验' : '免检'}</td>
      </> : type === 'boms' ? <>
        <td className="code">{row.code}</td><td>{row.output_item_code} · {row.output_item_name}</td><td>{row.component_count}</td>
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
    const line = { itemId: Number(itemId), quantity: Number(qty), unitPrice: Number(price) };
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
            <Field label={isPurchase ? '采购单价（元）' : '销售单价（元）'}><input type="number" min="0" step="0.01" required value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
          </div>
          {!isPurchase && <div className="form-row">
            <Field label="客户要求交货日（可选）"><input type="date" value={requestedDate} onChange={(e) => setRequestedDate(e.target.value)} /></Field>
            <Field label="确认交货日（可选）"><input type="date" value={confirmedDate} onChange={(e) => setConfirmedDate(e.target.value)} /></Field>
          </div>}
          <div className="info-note"><span>ⓘ</span>{isPurchase ? '收货形成库存和暂估应付；发票只能匹配已收货数量。' : 'MRP 按确认交货日、要求交货日、订单日的顺序确定需求日期；交货结转销售成本，发票按已交付数量确认收入与应收。'}</div>
          <button className="button primary" type="submit">创建订单 <span>→</span></button>
        </form>
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>订单执行</h3><p>{rows.length} 笔订单 · 最近创建的订单排在前面</p></div></div>
        {rows.length ? <div className="table-wrap"><table>
          <thead><tr><th>订单编号</th><th>{isPurchase ? '供应商' : '客户'}</th><th>仓库</th><th>数量</th>{!isPurchase && <th>交货日期</th>}<th>状态</th><th>操作</th></tr></thead>
          <tbody>{rows.map((row) => <tr key={row.id}>
            <td className="code">{row.order_no}</td>
            <td>{isPurchase ? row.supplier_name : row.customer_name}</td>
            <td>{row.warehouse_name}</td>
            <td>{quantity(row.order_quantity)}</td>
            {!isPurchase && <td>{row.delivery_date ?? '—'}</td>}
            <td><Status value={row.status} dicts={dicts} /></td>
            <td>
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
  const [items, setItems] = useState([]);
  const [detail, setDetail] = useState(null);
  const [values, setValues] = useState({});
  const newCharacteristic = () => ({ code: '', name: '', lowerLimit: '', upperLimit: '', unit: '', sampleSize: '1' });
  const [planForm, setPlanForm] = useState({ planCode: '', planName: '', itemId: '', characteristics: [{ code: 'CH-1', name: '', lowerLimit: '', upperLimit: '', unit: '', sampleSize: '1' }] });
  const load = async () => {
    const [planData, lotData, ncData, itemData] = await Promise.all([
      api('/quality/inspection-plans'), api('/quality/inspection-lots'), api('/quality/nonconformances'), api('/masters/items'),
    ]);
    setPlans(planData); setLots(lotData); setNcs(ncData); setItems(itemData);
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
  const plannedItemIds = new Set(plans.map((plan) => Number(plan.item_id)));
  const availableItems = items.filter((item) => !plannedItemIds.has(Number(item.id)));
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
    }));
    run(async () => {
      await api('/quality/inspection-plans', { method: 'POST', body: { planCode: planForm.planCode, planName: planForm.planName, itemId: Number(planForm.itemId), characteristics } });
      await load();
      setPlanForm({ planCode: '', planName: '', itemId: '', characteristics: [newCharacteristic()] });
    }, '检验计划已创建，物料已启用检验');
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
  const pendingLots = lots.filter((lot) => ['RESULTS_PENDING', 'UD_PENDING'].includes(lot.status)).length;
  const udPending = lots.filter((lot) => lot.status === 'UD_PENDING').length;
  const openNcs = ncs.filter((ncr) => ncr.status === 'OPEN').length;
  const sourceText = (lot) => lot.source_type === 'PURCHASE_RECEIPT_LINE' ? `采购收货 ${lot.receipt_no ?? ''}` : lot.source_type === 'PRODUCTION_ORDER' ? `生产完工 ${lot.production_order_no ?? ''}` : lot.source_type;
  const limitText = (characteristic) => `${characteristic.lower_limit === null ? '—' : Number(characteristic.lower_limit)} ~ ${characteristic.upper_limit === null ? '—' : Number(characteristic.upper_limit)}`;

  return <>
    <SectionTitle title="质量管理" description="检验计划、收货/完工检验批、结果录入、使用决策与不合格隔离" />
    <div className="metric-grid">
      <Metric label="待处理检验批" value={pendingLots} detail={`其中 ${udPending} 个待使用决策`} icon="检" tone="blue" />
      <Metric label="已接受批次" value={lots.filter((lot) => lot.status === 'ACCEPTED').length} detail="质检库存已转可用" icon="✓" tone="green" />
      <Metric label="冻结 / 报废批次" value={lots.filter((lot) => ['REJECTED', 'SCRAPPED'].includes(lot.status)).length} detail="拒收隔离或报废" icon="!" tone="amber" />
      <Metric label="未关闭不合格报告" value={openNcs} detail={`共 ${ncs.length} 条记录`} icon="N" tone="violet" />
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
              <Field label="样本量"><input type="number" min="1" step="1" value={characteristic.sampleSize} onChange={(e) => updateCharacteristic(index, 'sampleSize', e.target.value)} /></Field>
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
          <p>来源：{sourceText(detail)} · 数量 {quantity(detail.quantity)} · 检验计划 {detail.plan_code} · 样本进度 {Number(detail.recorded_sample_count)}/{Number(detail.required_sample_count)}{Number(detail.failed_sample_count) > 0 ? ` · ${Number(detail.failed_sample_count)} 个样本不合格` : ''} · 状态：{qualityStatusLabels[detail.status] ?? detail.status}</p></div>
        <span className={`status-pill status-${String(detail.status).toLowerCase()}`}>{qualityStatusLabels[detail.status] ?? detail.status}</span>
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
                <td rowSpan={characteristic.samples.length}><b>{characteristic.characteristic_code}</b> · {characteristic.characteristic_name}{characteristic.unit ? `（${characteristic.unit}）` : ''}<small className="cell-sub">{characteristicBadge}（样本量 {characteristic.sample_size}）</small></td>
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
        <div className="panel-head"><div><h3>检验计划</h3><p>{plans.length} 个有效检验计划</p></div></div>
        {plans.length ? <div className="table-wrap"><table><thead><tr><th>计划编码</th><th>物料</th><th>检验特性</th></tr></thead>
          <tbody>{plans.map((plan) => <tr key={plan.id}><td className="code">{plan.plan_code}<small className="cell-sub">{plan.plan_name}</small></td><td>{plan.item_code} · {plan.item_name}</td>
            <td>{plan.characteristics.map((characteristic) => `${characteristic.characteristic_name} [${limitText(characteristic)}]`).join('；')}</td></tr>)}</tbody>
        </table></div> : <Empty text="暂无检验计划" />}
      </section>
      <section className="panel table-panel">
        <div className="panel-head"><div><h3>不合格报告</h3><p>拒收与报废自动生成</p></div></div>
        {ncs.length ? <div className="table-wrap"><table><thead><tr><th>报告编号</th><th>检验批</th><th>物料</th><th>严重度</th><th>数量</th><th>状态</th></tr></thead>
          <tbody>{ncs.map((ncr) => <tr key={ncr.id}><td className="code">{ncr.ncr_no}</td><td>{ncr.lot_no}</td><td>{ncr.item_code} · {ncr.item_name}</td><td>{ncr.severity}</td><td>{quantity(ncr.quantity)}</td><td>{ncr.status === 'OPEN' ? '处理中' : '已关闭'}</td></tr>)}</tbody>
        </table></div> : <Empty text="暂无不合格报告" />}
      </section>
    </div>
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
    run(async () => { await api(`/procurement/requisitions/${id}/convert`, { method: 'POST', body: { supplierId: Number(supplierId) } }); await load(); }, '采购申请已转为采购订单，请到采购订单页面收货与开票');
  };
  return <>
    <SectionTitle title="采购申请" description="MRP 采购建议与手工请购统一管理，整单转为采购订单后进入收货、发票和应付流程">
      <span className="counter-chip">{requisitions.filter((requisition) => requisition.status === 'OPEN').length} 笔待转单</span>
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
          </div>
        </div>
        {requisitions.length ? <div className="table-wrap"><table>
          <thead><tr><th>申请编号</th><th>物料</th><th>仓库</th><th>数量</th><th>估算单价</th><th>需求日期</th><th>来源</th><th>状态</th><th>已转采购单</th><th>操作</th></tr></thead>
          <tbody>{requisitions.map((requisition) => <tr key={requisition.id}>
            <td className="code">{requisition.pr_no}</td>
            <td>{requisition.item_code}<small className="cell-sub">{requisition.item_name}</small></td>
            <td>{requisition.warehouse_code}</td>
            <td>{quantity(requisition.quantity)} {requisition.unit}</td>
            <td>{money(Number(requisition.estimated_price_cents) / 100)}</td>
            <td>{requisition.required_date}</td>
            <td>{requisition.source_type === 'MRP' ? `MRP ${requisition.source_run_no ?? ''}` : '手工申请'}</td>
            <td><span className={`status-pill status-${String(requisition.status).toLowerCase()}`}>{requisitionStatusLabels[requisition.status] ?? requisition.status}</span></td>
            <td>{requisition.converted_po_no ?? '—'}</td>
            <td>{requisition.status === 'OPEN' ? <button className="table-action" onClick={() => convert(requisition.id)}>转采购订单 →</button> : '—'}</td>
          </tr>)}</tbody>
        </table></div> : <Empty text="暂无采购申请" />}
      </section>
    </div>
  </>;
}


createRoot(document.getElementById('root')).render(<App />);
