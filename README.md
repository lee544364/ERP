# ERP agent MVP

**当前版本：v0.8.3（待验收）**

ERP agent 是一个本地演示用业财一体化 ERP，覆盖主数据、采购与采购协同（发票三单匹配、行级进项税、部分红冲与红字发票号/作废、税额尾差调整、询报价、合同、退供应商换货逐行核销、索赔单与供应商绩效准入）、销售履约与回款（ATP、逐单预留、信用、价格条件、退货与贷项、外币订单、包装发运、多包裹合单、物流轨迹、装车计划与运费结算）、仓储执行（库位/分区/容量/任务/波次路径策略/调拨/盘点/批次序列号、自动上架拣货任务、上架容量均衡与固定库位策略、包装工作站与运输单）、生产与现场控制（工序/领退料/反冲/工序检验/能力负荷、换型矩阵/并行机任务级分配/锁定工序排程、委外发料/质检/退料/短关/结算/阶梯价/损耗定额）、质量管理（QM 计划版本/抽样/NCR/CAPA）、MRP 计划与深化（工厂日历/预测冲减与策略/多版本对比/时界/物料组时界/有限产能/多来源与调拨批量/在途与每日上限分桶/多级调拨链/自动 firm 队列重排/能力均衡优先级权重/预测准确度与分组织分析/多情景 what-if 差异与敏感性）、库存管理、财务管理进阶（币种汇率/外币单据与汇兑重估/折算差额/货币性与非货币性项目/外币报表折算/税务与纳税申报/法定申报表与纳税调整/递延所得税/付款建议/银行对账/固定资产重估追溯与减值转回/法定报表与直接法·间接法现金流量表 EQC 细分/所有者权益变动表/平行账簿规则/合并报表跨账簿·权益·未实现损益·少数股东权益/公司账簿路由）与平台治理（RBAC/审批矩阵并行会签·或签·公式条件·委托·超时升级/审批回写订单/审计哈希链与归档/公司·组织数据域与组织层级汇总/可配置字段级权限/组织账簿/主数据版本）。

## 快速启动

需要 Node.js 24 或更高的 LTS 版本和 npm。默认使用 SQLite，首次启动会创建 `data/mdm.db` 并写入演示主数据，无需配置数据库账号。

在项目根目录分别启动 API 和前端：

```powershell
npm install --prefix src/backend
npm install --prefix src/frontend
npm run db:generate
npm run dev:backend
```

再开一个终端：

```powershell
npm run dev:frontend
```

打开 `http://127.0.0.1:5173`。API 健康检查为 `http://127.0.0.1:3001/api/health`。

构建前端后可只启动后端，由后端在 `http://127.0.0.1:3001` 同时提供 API 与页面：

```powershell
npm run build
npm start --prefix src/backend
```

## 功能范围（v0.8.3）

- **主数据**：物料（含采购类型、提前期、安全库存、批量策略与检验标识）、客户（信用额度、付款账期）、供应商（付款账期）、仓库、BOM（重复组件与循环校验）。
- **采购与应付闭环**：
  - 采购申请（PR）审批/驳回与整单或分批转采购订单，记录转单历史与累计转单数量。
  - 采购订单分批收货；启用检验的物料先入质检库存。
  - **采购发票三单匹配**：供应商发票号/日期/含税税率/单价与金额，按已收货未开票数量校验，校验收货价值与发票价差；同供应商发票号重复校验（含冻结队列）；超出容差（默认 2%，`PURCHASE_PRICE_TOLERANCE_PERCENT`）生成冻结记录，需审批后正式过账或驳回；过账分录：借 2202 应付暂估 + 借/贷 2204 采购价格差异 + 借 2221 进项税额 / 贷 2203 应付账款；应付到期日按供应商账期生成。税率 0–100、容差 0–100、真实日期、发票号长度与单价在入库/过账前校验（非法值 400）；发票提交/冻结审批、RFQ 授标、合同调用在 MySQL 使用行锁（`FOR UPDATE`）+ 条件更新、在 SQLite 使用写事务串行，并发重复请求不会重复过账或超量调用。
  - **询报价（RFQ）**：询价单、多供应商报价（同供应商去重）、授标（中标/落标）并可直接生成采购订单。
  - **采购合同**：合同行最大数量/已调用数量、有效期与状态（ACTIVE/EXHAUSTED），按合同调用生成采购订单并校验生效日、失效日与剩余量。
- **销售与应收闭环**：
  - 销售订单行支持要求/确认交货日；下单时按物料+仓库+日期计算 **ATP**，记录订单行 `atp_status`（FULL/PARTIAL/NONE）与确认可承诺数量；提供 ATP 按日查询。ATP 仅统计**可用库存**（待检 `quality_quantity`、冻结 `blocked_quantity` 不计入）；同订单重复物料行按物料/需求日期顺序扣减 ATP，不重复确认库存。
  - **信用检查**：客户信用额度（0 为不限额）；敞口 = 未清应收 + 未发销售订单金额 + **已发货未开票金额**（发货后至开票前敞口不下降）；超额度订单置 `HOLD` 并冻结交货，信用主管可放行（RELEASED）。
  - **销售价格条件**：客户专属优先、数量门槛降序、有效期匹配；下单未填单价时自动取价，无有效条件返回 `PRICE_NOT_FOUND`；数值/日期边界在创建时校验。
  - **销售退货**：按已发未退数量校验，支持 `returnDate` 业务日期，按交付加权平均成本（无则标准成本）冲回库存与成本（借 1405 库存商品 / 贷 5001 主营业务成本）；启用检验的退货先入质检库存并生成退货检验批，检验批按业务日期选择有效计划版本并记录 `business_date`。
  - **贷项单**：按退货金额生成（借 6001 主营业务收入 / 贷 1122 应收账款），**优先核销原销售发票**；原发票不足或已清时可按 `allocations` 显式核销其他未清应收（记录 `sales_invoice_id` 与 `allocation_source`：`ORIGINAL_INVOICE`/`USER_SELECTED`），无应收可抵部分保留为未核销余额。
  - **回款折让、未分配收付款与退款**：收付款支持核销折让（收款借 6603 财务费用-现金折扣 / 贷 1122）、未分配金额（收款贷 2205 预收账款、付款借 1123 预付账款）；请求内重复往来明细返回 400 `DUPLICATE_SUBLEDGER_ITEM`；未分配余额可后续核销往来明细（`CASH_APPLICATION`）或多次部分退款/退回（生成 `RFD-` 与 `direction=REFUND` 单据、`refund_of_id` 关联原单，累计退款决定 `REFUNDED`/`APPLIED`，`CASH_REFUND` 凭证）。
- **质量管理闭环（v0.5.0 扩展）**：检验计划版本（同物料新版本、生效日期顺序、旧版本自动失效）、按**业务日期**（收货/完工/退货日期）选生效计划并记录检验批 `business_date`、抽样方案（FIXED / PERCENT 比例抽样）、接收数 Ac（允许不合格样本数）、结果复核要求、NCR 全流程（遏制 → 根因分析 → 纠正/预防措施 → 效果验证 → 关闭，含供应商与处置方式）、CAPA 与行动项（逾期提示、行动项全部完成并验证有效后才能关闭）。
- **生产与现场控制**：按 BOM 分批领料/退料、按工艺路线生成工序并校验先后顺序、工序报工（数量/工时/班次，人工与制造费用归集）、反冲、生产报废、工序检验（挂起/拒收返工/接受完工）、粗能力负荷检查；完工入库（启用检验的产出先入质检库存）、生产订单成本对象。
- **MRP 与深化**：计划独立需求（PIR）、按日时间分桶净算、BOM 逐层展开、提前期倒排（按工厂日历跳过非工作日）、批量策略（固定 > 最小 > 倍数 > 最大）、例外消息、firm/unfirm、不可行建议不计入供应并保留缺口、建议转采购申请/生产订单/两步调拨、输入快照哈希与时间桶轨迹；工厂日历、需求预测与销售订单冲减、时界冻结（`INSIDE_TIME_FENCE`）、模拟运行不落库、运行方案对比。
- **仓储执行**：库位；上架/拣货/仓内移库任务；FEFO/FIFO 批次分配；波次创建/释放；跨仓两步调拨（发货/收货并过账估值凭证）；循环盘点差异调整；批次库存与序列号生命周期。
- **财务管理进阶**：币种/汇率（直接/反向/交叉）/折算/敞口；税码与含税/不含税计算、销售发票销项税与税汇总；付款建议（现金折扣、maker-checker 审批、银行付款 CSV、执行付款）；银行对账单导入与手工/自动匹配；固定资产直线法折旧与处置；期间调整；法定报表（资产负债表/利润表/试算平衡）与账簿隔离；未分配收款自动核销、往来自动结算、收付款现金折扣自动计算。
- **平台治理**：角色与权限点（通配/前缀通配）、用户与 API Token 认证、403 权限校验、写操作审计（Token 脱敏）；审批请求与 maker-checker（联动付款建议）；公司/组织/账簿主数据与账簿级报表隔离；主数据版本快照与按日期解析；`/api/audit/logs` 审计查询。
- **ATP 逐单预留**：销售订单行按 ATP 确认量写入 `atp_reservations`，ATP 查询展示 `reserved/reservationCount`，交付按行消耗预留。
- **库存**：可用/质检/冻结三状态余额、平均成本、价值和盘盈/盘亏调整。
- **财务**：自动凭证（凭证记录账簿/公司归属）、总账期间余额、科目明细与试算平衡、往来清账、成本中心与月结。
- **v0.7.0 新增能力**：
  - **仓储**：采购收货自动生成上架任务、销售下单自动生成拣货任务；独立包装工作站（按未发数量/指定行生成包装单 `PKG-*`）与整单发运（`DLV-*`、库存扣减与成本结转）。
  - **生产**：工序级有限产能排程（`POST /api/production/schedule`，工作中心日产能 + 工厂日历跳过非工作日 + 延期统计）；外协（委外订单按 BOM 生成组件需求、发料 1408/1405、收货按材料成本 + 加工费入库并确认应付）。
  - **财务**：采购/销售订单与发票支持外币币种/汇率/外币金额，期末汇兑重估过账 6604 汇兑损益；平行账簿科目映射规则自动镜像目标账簿凭证（不平衡回滚）；税码有效期、行级多税率销售开票、纳税申报汇总；现金流量表（直接法、期初期末衔接）与所有者权益变动表。
  - **平台**：用户 `companyId/dataScope` 公司数据域（公司范围用户订单列表过滤与新建归属）；按单据类型 + 金额区间的多级审批矩阵（步骤角色校验、步骤推进/驳回、无策略单步通过）。
  - **MRP**：多来源调拨配置（优先级、运输提前期工作日回推）；预测消耗策略（NEAREST/FORWARD/BACKWARD）与多版本预测；物料级时界；有限产能 MRP 按工作中心日产能顺延计划生产订单并标记 `CAPACITY_DELAYED`。
  - **退供应商**：退供应商可选关联采购发票并自动生成换货补货采购订单；采购发票红冲（红字发票 `PR-*`，借 2203 / 贷 1405 / 贷 2223 进项税额转出，减少未清应付，计入申报进项转出）。
- **v0.8.0 新增能力**：
  - **仓储**：波次创建按库位编码/有效期/批次写 `pick_sequence` 并按序释放；上架任务未指定库位自动选同仓启用 `STORAGE` 库位；包装发运生成运输单 `SHP-*`（承运商/运单号）并支持标记送达（`GET /api/warehouse/shipments`、`POST /api/warehouse/shipments/:id/deliver`）。
  - **生产**：有限产能排程支持换型时间（`setup_minutes`）、并行机（`parallel_machines`）与锁定工序（`schedule_locked`，`POST /api/production/operations/:id/lock`）；外协收货对需检物料生成检验批入质检库存；外协组件退料（借 1405 / 贷 1408）、短关与差异结算（借 5101 / 贷 1408，`POST /api/production/subcontract-orders/:id/return|close|settle`）。
  - **财务**：固定资产重估（借 1601 / 贷 4001）与减值（借 6701 / 贷 1603）及折旧基数调整；公司账簿自动路由（`createCompany` 自动建 PRIMARY 账簿）与公司范围主数据/库存/报表；附加税与所得税申报及幂等计提（6403/2224、6801/2225）；外币折算差额（4001）；间接法现金流量表（与直接法勾稽）；合并报表（公司汇总 + 内部交易抵消）。
  - **平台**：主数据按公司归属过滤；`ORG` 数据范围（继承组织公司、越权 403）；字段级权限掩码（客户信用额度、供应商税码）；审批并行会签/或签、条件 JSON、委托代理、超时升级；采购/销售订单接入审批矩阵并拦截未审批收货/交付。
  - **MRP**：物料组时界（物料 > 组 > 运行）、按物料预测消耗窗口、调拨最小发运量/发运倍数与计划外来源仓可用量截断、多级调拨链、自动 firm、能力均衡、预测准确度（MAPE/准确率）、多情景 what-if 模拟。
  - **退供应商与采购**：采购发票行级进项税码（税种类型与有效期校验、行税率/税额落库）；按行部分红冲与红字发票号管理（按原发票行税率计算）；换货收货状态累计（`replacement_status`）；供应商绩效评分与评级。
- **v0.8.1 新增能力**：
  - **仓储**：波次排序策略 `LOCATION/ZONE/SERPENTINE` 与 `zoneCode` 限定（返回拣货路径 `route`）；库位 `zone_code/pick_order/capacity` 与容量校验；上架策略 `BALANCED/FIXED/EMPTY`（容量均衡/固定库位/空库位）；多包裹合单（`POST /api/warehouse/packages/consolidate`，`SHP-*` + `shipment_packages`）；物流轨迹（`GET/POST /api/warehouse/shipments/:id/tracking`，`PICKED_UP/IN_TRANSIT/OUT_FOR_DELIVERY/DELIVERED/EXCEPTION`）；装车计划 `LP-*`（`GET/POST /api/warehouse/load-plans`、`/:id/shipments|dispatch|settle`，运费结算 借 6601 / 贷 2202）。
  - **生产**：换型矩阵 `setup_matrices`（`GET/POST /api/production/setup-matrices`，机台上一任务组→当前组，同组 0 换型）；并行机任务级分配写回 `production_operations.machine_no`；委外阶梯价 `subcontract_price_tiers`（`GET/POST /api/production/subcontract-price-tiers`，按数量匹配最高阶梯）；委外损耗定额 `loss_rate_percent` 与组件 `loss_quantity`。
  - **财务**：法定申报表结构（`statutoryReturns.vatReturn/surtaxReturn/incomeTaxReturn`）与纳税调整（永久性差异/研发加计扣除/弥补亏损，`GET /api/finance/tax/return?taxAdjustments=<JSON>`）；递延所得税计提（DTL 2226 / DTA 1811，`deferredTaxCents`）；外币敞口货币性/非货币性区分（`GET /api/finance/fx-exposure`）；外币报表折算与折算差额（`POST /api/finance/translation-statements`，三率法 + 可过账 4001）；合并报表跨账簿 `ledgerIds`/权益抵消/未实现内部损益抵消/少数股东权益；固定资产重估追溯折旧与减值转回（`POST /api/finance/fixed-assets/:id/reverse-impairment`）；间接法现金流 EQC 细分（现金 vs 现金等价物）。
  - **平台**：`ORG` 单据级组织过滤（采购/销售/生产订单、MRP 销售需求）与组织层级汇总（`GET /api/platform/org-summary`）；可配置字段权限策略（`GET/POST /api/platform/field-permission-policies`，读取掩码 + 写入 403 `FIELD_PERMISSION_DENIED`，种子 4 条）；审批无脚本公式引擎（`{expr}`，`&&/||/!/and/or/not`、比较/算术、`contains/in/len` 白名单）；审批结果回写订单 `approval_status`（驳回取消订单）并接入生产订单；审计哈希链（`GET /api/audit/verify`）与区间归档（`GET/POST /api/audit/archives`，`AA-*`）。
  - **MRP**：调拨在途天数 `transfer_transit_days` 与每日上限 `max_transfer_per_day` 按日分桶；多来源优先级冲突回退；自动 firm 后队列按日期重排 `queue_seq`；能力均衡优先级权重（`capacityPriorityWeight` + `itemPriorities`）；预测版本对比 `byVersion` 与分组织 `byOrgUnit`；组织范围需求 `scopeOrgUnitIds`；what-if 差异明细 `differenceDetails` 与敏感性 `sensitivity`。
  - **退供应商与采购**：红冲税额尾差手工调整（`taxAdjustmentCents`）；红字发票作废（`POST /api/quality/purchase-invoice-reversals/:id/void`，反向凭证并恢复退货行与子账）；换货逐行核销 `replaced_quantity` 与超换货拦截 409 `REPLACEMENT_OVER_RETURN`；供应商索赔单（`GET/POST /api/quality/supplier-claims`、`/:id/decision`，批准 借 2203 / 贷 6601）与绩效/准入联动（`admissionStatus`、`POST /api/quality/supplier-performance/evaluate` 自动停用）。
  - **前端**：新增令牌登录；侧边栏按工作台、基础资料、采购、销售、生产、质量、仓储、计划、财务和平台治理分组。原跨模块深化页可从各业务分组直接进入对应功能；财务菜单采用“总账、成本与月结”“资金、税务与固定资产”“财务报表与多账簿”“外币折算与合并报表”等职责名称。

- **v0.8.3 新增能力（工单管理）**：
  - **菜单**：生产管理下新增"工单工作台 / 工单台账 / 工单执行 / 工序派工 / 工单质量与处置 / 工单成本与结案"，"生产订单"更名为"生产计划与订单"；工单负责现场可执行任务、工序状态与实际产出，生产订单负责制造需求、BOM 与成本对象，工单默认与生产订单一一映射（支持批次拆分父子工单与返工子工单）。
  - **状态机与权限**：待下达→已下达→执行中→暂停/待质检→完工待结算→已结案，取消/拒绝/短关为独立状态且必须填写原因；状态转换服务端强制并写入状态日志；权限细分 `production:write/release/execute/quality/close` 双重校验。
  - **台账与工作台**：按工单号/物料/生产订单/工作中心/计划日期/负责人/状态筛选；生成工单时固化 BOM/工艺路线版本快照，重复生成 409；批次拆分保留父子关系；工作台聚合待下达、缺料预警、待报工、待质检、待结算。
  - **齐套与下达**：物料缺口与预计可用日期、工作中心产能、上游审批、检验计划检查；未通过 409 返回阻塞项；强制下达需理由并审计。
  - **执行与报工**：派工前道约束；报工数量勾稽（合格+废品+返工+在制=投入）、超计划拦截、幂等键防重复扣料记账；人工/制费凭证（借 5002 / 贷 5201+6201）；末道工序反冲领料（缺料 409）；领料/退料越界拦截；部分完工入库（检验物料入质检库存，借 1405 / 贷 5002）。
  - **质量与结案**：检验批与返工（生成子工单）/报废/让步接收/退回处置；结案前列出阻塞项（未完工序/未完检验批/未清材料/数量差异），结案归集五类成本并结转差异（凭证类型 `WV`，以 5002 清零为准），结案后工单不可再操作。

前端提供登录页：输入 API Token 登录（`Authorization: Bearer`），顶栏可退出登录切换身份；演示令牌（`adm-token-v060`、`acc-token-v060`、`wh-token-v060`、`pln-token-v060`、`aud-token-v060`）仅用于本地测试，**不应暴露到公网**。v0.8.3 已实现工单管理（迭代一至五）。此外仍未实现波次/上架全局优化、换型矩阵跨工作中心与并行机优化排程、税局标准申报报文/递延税自动计算/折算汇率细分/合并自动抵消、`ORG` 全量单据与报表过滤、字段权限全实体覆盖、审批脚本执行、调拨运力总量与拼载、what-if 多因素交互分析、索赔多级审批与授标自动拦截、工单并行工序配置入口与批次级追溯/结案差异分项结转/冲销重开流程、备份/高可用/多租户等，详见 `doc/prd/v0.8.1/prd.md` 与 `doc/prd/v0.8.3/prd.md` 第 6 节。

## 数据库

SQLite 是本地默认数据源。要连接 MySQL 8.0，复制 `.env.example` 为 `.env` 并填写 MySQL 参数，再设置 `DB_CLIENT=mysql`。业务逻辑使用统一数据库接口；两套初始化和迁移脚本由 `src/database/schema` 生成：

```powershell
npm run db:generate
```

## 验证

```powershell
npm test
npm run build
```

当前 SQLite 全量测试结果（v0.8.3，2026-12-31）：`npm test` **155 项：154 通过、1 跳过（MySQL 集成测试默认跳过）、0 失败**。

MySQL 8.0 集成测试（可选，需要事先准备名称包含 `test` 的空测试库，并配置 `DB_HOST/DB_NAME/DB_USER/DB_PASSWORD`）：

```powershell
$env:RUN_MYSQL_INTEGRATION = "1"
$env:DB_CLIENT = "mysql"
$env:DB_HOST = "127.0.0.1"
$env:DB_PORT = "3306"
$env:DB_NAME = "erp_agent_test"
$env:DB_USER = "root"
$env:DB_PASSWORD = "<本地测试口令>"
npm run test:mysql
```

**实机验证结果（v0.8.3，2026-12-31）**：已在本机 **MySQL 8.0.33** 上对专用测试库 `erp_agent_test`（重建为空库）执行，`mysql.integration.test.js` **1/1 通过（0 失败，0 跳过）**，约 9.3s；覆盖 V001–V011 迁移、V011 的 9 张工单表/10 个索引/凭证类型 `WV` 断言、既有 v0.4.x–v0.8.2 回归，以及 v0.8.3 工单管理全流程（生成→齐套下达→派工→幂等报工反冲→完工入库→结案，材料成本 30×400 分勾稽，最终试算平衡）。默认 `npm test` 中该测试仍按设计自动跳过（1 skipped），不能作为已验证依据。SQLite 全量测试 155 项（154 通过 / 1 跳过 / 0 失败）；工单权限细分与全流程由 `v082-workorder-*.test.js`（16 项）与真实 HTTP 测试 `v082-workorder-server.test.js` 验证。详细结果见 [`doc/prd/v0.8.3/prd.md`](doc/prd/v0.8.3/prd.md) 第 5 节与 [`doc/prd/erp-complete/review-response.md`](doc/prd/erp-complete/review-response.md) 第十二节。

产品需求、验收标准和接口设计见 [`doc/prd/v0.8.3`](doc/prd/v0.8.3)、[`doc/prd/v0.8.1`](doc/prd/v0.8.1)、[`doc/prd/v0.8.0`](doc/prd/v0.8.0)、[`doc/prd/v0.7.0`](doc/prd/v0.7.0)、[`doc/prd/v0.6.0`](doc/prd/v0.6.0)、[`doc/prd/mvp`](doc/prd/mvp)、[`doc/prd/fi-co`](doc/prd/fi-co)、[`doc/prd/qm`](doc/prd/qm)、[`doc/prd/mrp`](doc/prd/mrp)、[`doc/prd/procurement`](doc/prd/procurement) 与 [`doc/prd/v0.5.0`](doc/prd/v0.5.0)。v0.4.0 评审 14 项问题的修复范围与后续版本归属见 [`doc/prd/erp-complete/review-response.md`](doc/prd/erp-complete/review-response.md)。

## 业财一体化知识图谱

详见[ERP 业财一体化知识图谱与运行机制](doc/jpfx/ERP业财一体化知识图谱.html)：包含 FI 自动记账、CO 成本归集、应收应付与清账、采购付款、销售回款、生产订单、MRP 净算与 BOM 展开、月结对账。该图谱说明 MRP 等目标能力和当前 MVP 实际范围的区别。

面向完整 ERP 开发的[详细 PRD](doc/prd/erp-complete/prd.md)和[整体产品架构设计](doc/prd/erp-complete/architecture.md)进一步定义各模块功能逻辑、状态、接口、数据所有权、账务/库存影响、异常和验收条件；文档区分目标范围与 v0.4.0 当前实现。
