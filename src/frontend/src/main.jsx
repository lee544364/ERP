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
  ['production', '生产订单'], ['inventory', '库存'], ['vouchers', '财务凭证'],
];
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
        {page === 'inventory' && <InventoryPage data={data} dicts={dicts} run={run} />}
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
  const [form, setForm] = useState({ code: '', name: '', itemType: 'RAW', unit: '件', standardCost: '0', outputItemId: '', componentItemId: '', quantityPerUnit: '1' });
  const rows = data[type] ?? [];
  const create = (event) => {
    event.preventDefault();
    let body;
    if (type === 'items') body = { code: form.code, name: form.name, itemType: form.itemType, unit: form.unit, standardCost: Number(form.standardCost) };
    else if (type === 'boms') body = { code: form.code, outputItemId: Number(form.outputItemId), lines: [{ itemId: Number(form.componentItemId), quantityPerUnit: Number(form.quantityPerUnit) }] };
    else body = { code: form.code, name: form.name };
    run(() => api(`/masters/${type}`, { method: 'POST', body }), '主数据已创建');
  };
  return <><SectionTitle title="主数据" description="维护订单、库存和生产所需的基础资料" /><div className="tabs">{[['items', '物料'], ['customers', '客户'], ['suppliers', '供应商'], ['warehouses', '仓库'], ['boms', 'BOM']].map(([key, label]) => <button className={type === key ? 'selected' : ''} key={key} onClick={() => setType(key)}>{label}<span>{data[key]?.length ?? 0}</span></button>)}</div><div className="workspace-grid"><section className="panel form-panel"><div className="panel-head"><div><h3>新增{({ items: '物料', customers: '客户', suppliers: '供应商', warehouses: '仓库', boms: 'BOM' })[type]}</h3><p>编码需唯一，创建后可用于订单</p></div></div><form className="form-stack" onSubmit={create}><Field label="编码"><input required maxLength="32" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder={type === 'items' ? '例如 FG-1001' : '例如 CUS-001'} /></Field>{type === 'boms' ? <><Field label="产出物料"><Select value={form.outputItemId} onChange={(e) => setForm({ ...form, outputItemId: e.target.value })} options={(data.items ?? []).filter((i) => i.item_type !== 'RAW').map((i) => [i.id, `${i.code} · ${i.name}`])} /></Field><Field label="组件物料"><Select value={form.componentItemId} onChange={(e) => setForm({ ...form, componentItemId: e.target.value })} options={(data.items ?? []).map((i) => [i.id, `${i.code} · ${i.name}`])} /></Field><Field label="单位用量"><input type="number" min="0.001" step="0.001" required value={form.quantityPerUnit} onChange={(e) => setForm({ ...form, quantityPerUnit: e.target.value })} /></Field></> : <Field label={type === 'items' ? '物料名称' : '名称'}><input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>}{type === 'items' && <><Field label="物料类型"><select value={form.itemType} onChange={(e) => setForm({ ...form, itemType: e.target.value })}>{Object.entries(dicts.itemType ?? {}).map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></Field><Field label="计量单位"><input required value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} /></Field><Field label="标准成本（元）"><input type="number" min="0" step="0.01" value={form.standardCost} onChange={(e) => setForm({ ...form, standardCost: e.target.value })} /></Field></>}<button className="button primary" type="submit">创建资料 <span>→</span></button></form></section><section className="panel table-panel"><div className="panel-head"><div><h3>{({ items: '物料清单', customers: '客户清单', suppliers: '供应商清单', warehouses: '仓库清单', boms: 'BOM 清单' })[type]}</h3><p>{rows.length} 条记录</p></div></div><MasterTable type={type} rows={rows} dicts={dicts} data={data} /></section></div></>;
}

function MasterTable({ type, rows, dicts, data }) {
  if (!rows.length) return <Empty />;
  return <div className="table-wrap"><table><thead><tr>{type === 'items' ? <><th>编码</th><th>物料名称</th><th>类型</th><th>单位</th><th>参考成本</th></> : type === 'boms' ? <><th>BOM 编码</th><th>产出物料</th><th>组件数</th></> : <><th>编码</th><th>名称</th><th>状态</th></>}</tr></thead><tbody>{rows.map((row) => <tr key={row.id}>{type === 'items' ? <><td className="code">{row.code}</td><td>{row.name}</td><td>{dicts.itemType?.[row.item_type] ?? row.item_type}</td><td>{row.unit}</td><td>{money(Number(row.standard_cost_cents) / 100)}</td></> : type === 'boms' ? <><td className="code">{row.code}</td><td>{row.output_item_code} · {row.output_item_name}</td><td>{row.component_count}</td></> : <><td className="code">{row.code}</td><td>{row.name}</td><td><Status value={row.active_flag ? 'OPEN' : 'CANCELLED'} dicts={dicts} /></td></>}</tr>)}</tbody></table></div>;
}

function Field({ label, children }) { return <label className="field"><span>{label}</span>{children}</label>; }
function Select({ value, onChange, options, empty = '请选择' }) { return <select required value={value} onChange={onChange}><option value="">{empty}</option>{options.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>; }

function OrderPage({ kind, title, data, dicts, run }) {
  const [partyId, setPartyId] = useState('');
  const [itemId, setItemId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [qty, setQty] = useState('1');
  const [price, setPrice] = useState('0');
  const isPurchase = kind === 'purchase';
  const rows = data[kind] ?? [];
  const partyItems = isPurchase ? (data.suppliers ?? []) : (data.customers ?? []);
  const itemItems = isPurchase ? (data.items ?? []) : (data.items ?? []).filter((item) => item.item_type !== 'RAW');
  const submit = (event) => {
    event.preventDefault();
    const body = { [isPurchase ? 'supplierId' : 'customerId']: Number(partyId), warehouseId: Number(warehouseId), lines: [{ itemId: Number(itemId), quantity: Number(qty), unitPrice: Number(price) }] };
    run(() => api(`/orders/${kind}`, { method: 'POST', body }), `${title}已创建`);
  };
  return <><SectionTitle title={title} description={isPurchase ? '从订单到收货入库，自动形成库存与暂估应付' : '从订单到发货，自动结转成本并确认应收收入'}><span className="counter-chip">{rows.filter((row) => row.status !== 'COMPLETED').length} 笔待处理</span></SectionTitle><div className="workspace-grid"><section className="panel form-panel"><div className="panel-head"><div><h3>新建{title}</h3><p>演示版按单行订单创建</p></div></div><form className="form-stack" onSubmit={submit}><Field label={isPurchase ? '供应商' : '客户'}><Select value={partyId} onChange={(e) => setPartyId(e.target.value)} options={partyItems.map((row) => [row.id, `${row.code} · ${row.name}`])} /></Field><Field label="物料"><Select value={itemId} onChange={(e) => setItemId(e.target.value)} options={itemItems.map((row) => [row.id, `${row.code} · ${row.name}`])} /></Field><Field label="收发仓库"><Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} options={(data.warehouses ?? []).map((row) => [row.id, `${row.code} · ${row.name}`])} /></Field><div className="form-row"><Field label="数量"><input type="number" min="0.001" step="0.001" required value={qty} onChange={(e) => setQty(e.target.value)} /></Field><Field label={isPurchase ? '采购单价（元）' : '销售单价（元）'}><input type="number" min="0" step="0.01" required value={price} onChange={(e) => setPrice(e.target.value)} /></Field></div><div className="info-note"><span>ⓘ</span>{isPurchase ? '收货时全量入库，按采购价格更新移动平均成本。' : '发货时全量出库，并同步生成成本和应收收入凭证。'}</div><button className="button primary" type="submit">创建订单 <span>→</span></button></form></section><section className="panel table-panel"><div className="panel-head"><div><h3>订单执行</h3><p>{rows.length} 笔订单 · 最近创建的订单排在前面</p></div></div>{rows.length ? <div className="table-wrap"><table><thead><tr><th>订单编号</th><th>{isPurchase ? '供应商' : '客户'}</th><th>仓库</th><th>数量</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td className="code">{row.order_no}</td><td>{isPurchase ? row.supplier_name : row.customer_name}</td><td>{row.warehouse_name}</td><td>{quantity(row.order_quantity)}</td><td><Status value={row.status} dicts={dicts} /></td><td>{row.status !== 'COMPLETED' ? <button className="table-action" onClick={() => run(() => api(`/orders/${kind}/${row.id}/${isPurchase ? 'receive' : 'ship'}`, { method: 'POST' }), isPurchase ? '收货完成，凭证已生成' : '发货开票完成，凭证已生成')}>{isPurchase ? '收货入库' : '发货开票'} →</button> : <span className="muted">已执行</span>}</td></tr>)}</tbody></table></div> : <Empty text="暂无订单" />}</section></div></>;
}

function ProductionPage({ data, dicts, run }) {
  const [itemId, setItemId] = useState(''); const [warehouseId, setWarehouseId] = useState(''); const [qty, setQty] = useState('1');
  const rows = data.production ?? [];
  const finished = (data.items ?? []).filter((item) => item.item_type !== 'RAW');
  return <><SectionTitle title="生产订单" description="按有效 BOM 全量领料，完工后将材料成本转入产成品库存"><span className="counter-chip">{rows.filter((row) => row.status !== 'COMPLETED').length} 笔在制</span></SectionTitle><div className="workspace-grid"><section className="panel form-panel"><div className="panel-head"><div><h3>新建生产订单</h3><p>需先为产成品配置 BOM</p></div></div><form className="form-stack" onSubmit={(event) => { event.preventDefault(); run(() => api('/orders/production', { method: 'POST', body: { outputItemId: Number(itemId), warehouseId: Number(warehouseId), quantity: Number(qty) } }), '生产订单已创建'); }}><Field label="产出物料"><Select value={itemId} onChange={(e) => setItemId(e.target.value)} options={finished.map((row) => [row.id, `${row.code} · ${row.name}`])} /></Field><Field label="领料/完工仓库"><Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} options={(data.warehouses ?? []).map((row) => [row.id, `${row.code} · ${row.name}`])} /></Field><Field label="计划数量"><input type="number" min="0.001" step="0.001" required value={qty} onChange={(e) => setQty(e.target.value)} /></Field><div className="info-note"><span>ⓘ</span>领料按 BOM 单位用量计算；当前只支持整单领料和整单完工。</div><button className="button primary">创建生产单 <span>→</span></button></form></section><section className="panel table-panel"><div className="panel-head"><div><h3>生产执行</h3><p>{rows.length} 笔生产订单</p></div></div>{rows.length ? <div className="table-wrap"><table><thead><tr><th>订单编号</th><th>产出物料</th><th>仓库</th><th>计划数量</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td className="code">{row.order_no}</td><td>{row.item_name}</td><td>{row.warehouse_name}</td><td>{quantity(row.planned_quantity)}</td><td><Status value={row.status} dicts={dicts} /></td><td>{row.status === 'OPEN' ? <button className="table-action" onClick={() => run(() => api(`/orders/production/${row.id}/issue`, { method: 'POST' }), '领料完成，成本已记账')}>按 BOM 领料 →</button> : row.status === 'IN_PROGRESS' ? <button className="table-action" onClick={() => run(() => api(`/orders/production/${row.id}/complete`, { method: 'POST' }), '完工入库完成，凭证已生成')}>完工入库 →</button> : <span className="muted">已完成</span>}</td></tr>)}</tbody></table></div> : <Empty text="暂无生产订单" />}</section></div></>;
}

function InventoryPage({ data, dicts, run }) {
  const [itemId, setItemId] = useState(''); const [warehouseId, setWarehouseId] = useState(''); const [direction, setDirection] = useState('IN'); const [qty, setQty] = useState('1'); const [cost, setCost] = useState('0'); const [reason, setReason] = useState('盘点调整');
  const rows = data.inventory ?? [];
  return <><SectionTitle title="库存管理" description="查看库存数量、移动平均成本与库存价值" /><div className="workspace-grid"><section className="panel form-panel"><div className="panel-head"><div><h3>库存盘点调整</h3><p>调整会同步更新库存并记账</p></div></div><form className="form-stack" onSubmit={(event) => { event.preventDefault(); run(() => api('/inventory/adjustments', { method: 'POST', body: { itemId: Number(itemId), warehouseId: Number(warehouseId), direction, quantity: Number(qty), unitCost: Number(cost), reason } }), '库存调整已过账'); }}><Field label="物料"><Select value={itemId} onChange={(e) => setItemId(e.target.value)} options={(data.items ?? []).map((row) => [row.id, `${row.code} · ${row.name}`])} /></Field><Field label="仓库"><Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} options={(data.warehouses ?? []).map((row) => [row.id, `${row.code} · ${row.name}`])} /></Field><Field label="调整方向"><select value={direction} onChange={(e) => setDirection(e.target.value)}><option value="IN">盘盈入库</option><option value="OUT">盘亏出库</option></select></Field><div className="form-row"><Field label="数量"><input type="number" min="0.001" step="0.001" required value={qty} onChange={(e) => setQty(e.target.value)} /></Field><Field label={direction === "IN" ? "单位成本（元）" : "单位成本（按移动平均）"}><input type="number" min="0" step="0.01" required disabled={direction === "OUT"} value={cost} onChange={(e) => setCost(e.target.value)} /></Field></div><Field label="调整原因"><input required minLength="3" maxLength="200" value={reason} onChange={(e) => setReason(e.target.value)} /></Field><button className="button primary">确认调整并记账 <span>→</span></button></form></section><section className="panel table-panel"><div className="panel-head"><div><h3>库存余额</h3><p>{rows.length} 个物料仓库组合</p></div></div>{rows.length ? <div className="table-wrap"><table><thead><tr><th>物料</th><th>类型</th><th>仓库</th><th>可用数量</th><th>平均成本</th><th>库存价值</th></tr></thead><tbody>{rows.map((row) => <tr key={`${row.item_id}-${row.warehouse_id}`}><td><span className="code">{row.item_code}</span><small className="cell-sub">{row.item_name}</small></td><td>{dicts.itemType?.[row.item_type] ?? row.item_type}</td><td>{row.warehouse_name}</td><td>{quantity(row.quantity)}</td><td>{money(Number(row.average_cost_cents) / 100)}</td><td className="strong">{money(Number(row.stock_value_cents) / 100)}</td></tr>)}</tbody></table></div> : <Empty />}</section></div></>;
}

function VoucherPage({ data, dicts }) { return <><SectionTitle title="财务凭证" description="业务执行即时生成凭证，可按来源单据追溯" /><section className="panel table-panel"><div className="panel-head"><div><h3>凭证列表</h3><p>共显示最近 50 张凭证</p></div><span className="live-badge"><i /> 自动记账</span></div><VoucherTable rows={data.vouchers ?? []} dicts={dicts} /></section></>; }
function VoucherTable({ rows, dicts, compact = false }) { return rows.length ? <div className="table-wrap"><table><thead><tr><th>凭证编号</th><th>日期</th><th>摘要</th>{!compact && <th>来源事件</th>}<th>金额</th><th>状态</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td className="code">{row.voucher_no}</td><td>{String(row.voucher_date).slice(0, 10)}</td><td>{row.summary}</td>{!compact && <td><span className="event-chip">{row.event_type}</span><small className="cell-sub">{row.source_type} · {row.source_id}</small></td>}<td className="strong">{money(row.amount ?? Number(row.debit_cents ?? 0) / 100)}</td><td><Status value={row.status} dicts={dicts} /></td></tr>)}</tbody></table></div> : <Empty text="暂无凭证" />; }

createRoot(document.getElementById('root')).render(<App />);
