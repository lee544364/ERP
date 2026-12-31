# 变更历史汇总

> 按 `agent.md` §12 维护。每次功能/交付必须追加记录。

---

## 2026-12-31 | v0.8.3 | 工单管理：工单台账与状态机、齐套下达、工序派工与现场报工、质量处置与返工、完工入库与成本结案

- **菜单与页面**：生产管理下新增"工单工作台 / 工单台账 / 工单执行 / 工序派工 / 工单质量与处置 / 工单成本与结案"六个入口，"生产订单"更名为"生产计划与订单"；工单与生产订单职责划分明确（订单=制造需求/BOM/成本对象，工单=现场执行/工序状态/实际产出），详情页展示来源生产订单、父子工单与快照版本；全站去除"深化/深化 II"等版本化命名（改为计划策略与模拟、换型与委外计价、字段权限与审计、运输计划与预测分析等业务名称）。
- **状态机与权限**：待下达→已下达→执行中→暂停/待质检→完工待结算→已结案；取消、拒绝、短关为独立状态且必须填写原因；状态转换由服务端 `TRANSITIONS` 强制（非法转换 409 并返回允许动作），全部转换写入状态日志；权限细分 `production:write/release/execute/quality/close`，路由层与模块内双重校验（`assertWorkOrderPermission`）。
- **迭代一（台账与工作台）**：`createWorkOrderFromProductionOrder` 固化 BOM/工艺路线版本快照（后续主数据变更不改写已下达工单），同一生产订单不可重复生成（409 `WORK_ORDER_ALREADY_EXISTS`，取消/拒绝后可重建）；`splitWorkOrder` 按批次拆分保留父子关系；台账按工单号/物料/生产订单/工作中心/计划日期/负责人/状态筛选并显示计划量、已报工、合格、废品、待执行工序、欠料与成本状态；工作台聚合待下达、缺料预警、待报工、待质检、待结算。
- **迭代二（齐套与下达）**：`workOrderReadiness` 检查 BOM/工艺快照、数量与日期、物料齐套（缺口与预计可用日期）、工作中心产能、上游审批、检验计划；未通过 409 `WORK_ORDER_NOT_READY` 返回阻塞项；强制下达必须填写理由并留审计（`force_flag`+`check_result`）；下达按快照生成工序任务。
- **迭代三（派工与报工）**：工序派工（前道未完成 409 `OPERATION_PREDECESSOR_INCOMPLETE`）；开始/暂停/恢复；报工数量勾稽（合格+废品+返工+在制=投入，400 `REPORT_QUANTITY_MISMATCH`）、超计划 409 `REPORT_OVER_PLAN`、幂等键唯一索引防重复扣料记账（返回 `duplicate:true`）；人工/制费按工作中心费率凭证（借 5002 / 贷 5201+6201）；停机原因与时长留痕；末道工序按累计合格量反冲领料（缺料 409 `INSUFFICIENT_STOCK`）；领料/退料越界拦截；部分报工分批完成，工序累计达标自动完结。
- **迭代四（质量与处置）**：`createWorkOrderInspection` 创建检验批（来源 WORK_ORDER）；`decideWorkOrderDisposition` 支持返工（生成子工单，BOM 按比例缩放）、报废（计入 `scrap_cents` 并扣减可入库量）、让步接收（计入可入库量）、退回（指定工序）；原因必填、类型与检验批归属校验；`holdWorkOrder` 置待质检并阻塞报工。
- **迭代五（入库与结案）**：`createWorkOrderReceipt` 支持部分完工入库（可入库量=末道合格−报废−退回+让步−已入库，超量 409），检验物料入质检库存，完工入库借 1405 / 贷 5002；`settleWorkOrder` 结案前列出阻塞项（未完工序/未完检验批/未清材料/数量差异），结案归集材料/人工/制费/返工/报废成本并结转差异（凭证类型 `WV`，以 5002 清零为准），结案后禁止报工/领退料/入库/处置/重复结案。
- **数据**：`V011__work_order_v082.sql`（SQLite/MySQL 双套）：9 张新表 `work_orders/work_order_operations/work_order_components/work_order_reports/work_order_issues/work_order_status_logs/work_order_dispositions/work_order_receipts/work_order_costs` + 10 个索引（`uniq_wo_reports_idem`/`uniq_wo_costs_wo`）+ 凭证类型 `WV 工单结转差异`；`db.js` 白名单加入 V011；V001–V010 未改写。
- **测试结果**：
  - SQLite：`npm test` 共 **155 项：154 通过、1 跳过（MySQL 集成默认跳过）、0 失败**。新增 `v082-workorder-ledger.test.js`（3）、`v082-workorder-release.test.js`（3）、`v082-workorder-execution.test.js`（6）、`v082-workorder-quality.test.js`（3）、`v082-workorder-close.test.js`（3）、`v082-workorder-server.test.js`（1，真实 HTTP 权限分离与全流程）；`migration.test.js` 扩展 V011 断言。
  - MySQL 8.0.33 实机：重建 `erp_agent_test` 后 `npm run test:mysql` **1/1 通过（约 9.3s）**，覆盖 V001–V011 迁移、V011 9 表/10 索引/凭证类型断言、工单全流程（生成→齐套下达→派工→幂等报工反冲→完工入库→结案，材料成本 30×400 分勾稽）及历史回归，最终试算平衡。
  - 前端 `npm run build` 通过。
- **文档**：新增 `doc/prd/v0.8.3/prd.md`（含第 6 节未实现边界）；`review-response.md` 追加第十二节；`doc/prd/mrp/prd.md` 追加工单扩展；`README.md` 更新。

---

## 2026-12-31 | v0.8.2 | 按业务域重组菜单与财务命名

- 侧边栏改为按基础资料、采购、销售、生产、质量、仓储、计划、财务和平台治理分组，支持展开/折叠。
- 将原跨模块深化页的功能拆成导航直达入口；点击后直接进入对应页签，页面标题按实际功能显示。
- 将“财务深化”相关菜单改成职责名称：资金、税务与固定资产；财务报表与多账簿；资产估值与税费处理；外币折算与合并报表。
- 首页采用模块数据容错加载；跨域进阶页仅加载当前业务页签的数据，避免无关权限拒绝阻断其他模块。
- 构建通过。全量测试中非 HTTP 用例通过；4 个 HTTP 子进程测试未能连接其已报告监听成功的本地健康检查地址，需进一步排查本机回环请求与健康检查配置后重跑。
- 本轮静态检查确认 v0.8.1 已包含 ATP 可用库存过滤、信用敞口连续计算、收付款重复行校验/累计退款、原销售发票优先抵扣、按业务日期选质检计划、订单内 ATP 顺序扣减和并发保护等回归修复。

## 2026-12-31 | v0.8.1 | 仓储分区/上架策略/合单/装车运费、生产换型矩阵/任务级并行机/委外阶梯价与损耗、财务申报表/递延税/外币折算/合并 NCI/减值转回/EQC、平台 ORG 单据过滤/字段权限策略/审批公式/生产订单回写/审计链、MRP 在途分桶/冲突消解/队列重排/优先级权重/版本对比/what-if 明细、采购索赔与红字作废、前端登录页

- **变更摘要**（逐项落地 `doc/prd/v0.8.0/prd.md` 第 6 节边界条目）：
  - **仓储**：`createWave` 支持 `strategy`（`LOCATION`/`ZONE`/`SERPENTINE`）与 `zoneCode` 限定，返回 `route[]`；库位新增 `zone_code/pick_order/capacity` 与容量校验 `LOCATION_CAPACITY_EXCEEDED`；上架未指定库位按 `putawayStrategy`（`BALANCED`/`FIXED`/`EMPTY`）自动选位；`packing.js` 新增多包裹合单 `consolidatePackages`（`SHP-*`、`shipment_packages`、失败回滚）、物流轨迹 `addShipmentTrackingEvent/listShipmentTracking`（`PICKED_UP/IN_TRANSIT/OUT_FOR_DELIVERY/DELIVERED/EXCEPTION`）、装车计划 `createLoadPlan/addShipmentsToLoadPlan/dispatchLoadPlan/settleLoadPlanFreight/listLoadPlans`（`LP-*`，运费结算 借 6601 / 贷 2202）。
  - **生产**：新增换型矩阵 `setup_matrices` 与 `createSetupMatrix/listSetupMatrices`（机台上一任务组→当前组，同组 0 换型）；排程对并行机逐机台试排取最早完工并写回 `production_operations.machine_no`；新增委外阶梯价 `subcontract_price_tiers` 与 `createSubcontractPriceTier/listSubcontractPriceTiers`，`createSubcontractOrder` 未传加工单价时按数量匹配最高阶梯；新增委外损耗 `loss_rate_percent` 与组件 `loss_quantity`。
  - **财务**：`getTaxReturn` 输出 `statutoryReturns`（增值税/附加税/所得税申报）并支持 `taxAdjustments`（永久性差异/研发加计扣除/弥补亏损）；`accruePeriodTaxes` 支持 `deferredTaxCents` 计提递延所得税（DTL 2226 / DTA 1811，`DEFERRED_TAX_ACCRUAL` 幂等）；新增 `getFxExposure` 区分货币性/非货币性项目；新增 `translateStatements` 三率折算与差额过账（`TRANSLATION_RESERVE`）；`getConsolidationReport` 支持 `ledgerIds`、`unrealizedProfitCents`、`equityInvestmentCents`、`ownership_percent` 少数股东权益；`revalueFixedAsset` 返回追溯折旧调整与重估后月折旧；新增 `reverseFixedAssetImpairment`（借 1603 / 贷 6701）；`getCashFlowIndirect` 增加 `cashEquivalents`（1001/1002 现金 vs 1012 等现金等价物）。
  - **平台**：`resolveOrgScope`（组织+下级）与 `getOrgHierarchySummary`（`direct/rollup/totals`），订单 `org_unit_id` 与 `GET /api/orders/:type` 组织范围过滤；`field_permission_policies` 可配置字段权限策略（`createFieldPermissionPolicy/listFieldPermissionPolicies`，读取掩码 + 写入 403 `FIELD_PERMISSION_DENIED`，种子 4 条）；审批条件公式引擎 `parseApprovalExpr`（`&&/||/!/and/or/not`、比较/算术、`contains/in/len` 白名单，非法 400 `INVALID_APPROVAL_CONDITION`）与 `{expr}` 条件；`decideApprovalRequest` 回写采购/销售/生产订单 `approval_status`，驳回置 `CANCELLED`，生产订单接入审批并拦截执行；审计 `writeAuditLog` SHA-256 哈希链（`prev_hash/entry_hash`）、`verifyAuditChain`、`archiveAuditLogs`（`AA-*`、`audit_archives`、区间校验 `AUDIT_CHAIN_BROKEN`）。
  - **MRP**：`item_sources` 增加 `transfer_transit_days/max_transfer_per_day`，调拨在途回推与每日上限按日分桶（`transferSplitCount/inTransitTransferCount`）；多来源顺序扣减与回退（`transferPriorityConflictCount`）；自动 firm 后按收料/下达日重排 `queue_seq`（`refirmedCount`）；`capacityPriorityWeight` + `itemPriorities` 能力均衡加权（`priorityWeightedCount`）；`getForecastAccuracy` 增加 `byVersion/byOrgUnit`；`runMrp({scopeOrgUnitIds})` 组织范围需求；`runWhatIfScenarios` 返回 `baseline`、`deltas`、`differenceDetails{added,removed,changed}` 与 `sensitivity[]`。
  - **退供应商与采购**：`reverseSupplierReturnInvoice` 支持 `taxAdjustmentCents` 税额尾差调整并落库；新增 `voidPurchaseInvoiceReversal` 红字发票作废（反向凭证 借 1405+2223 / 贷 2203、恢复 `reversed_quantity` 与子账、`status='VOIDED'`）；`receivePurchaseOrder` 换货按退货行累计 `replaced_quantity` 并拦截超换货 409 `REPLACEMENT_OVER_RETURN`；新增 `supplier_claims` 与 `createSupplierClaim/listSupplierClaims/decideSupplierClaim`（批准 借 2203 / 贷 6601）；`getSupplierPerformance` 计入索赔扣分、`admissionStatus/recommendation` 与 `autoSuspend` 自动停用。
- **架构及数据**：追加 `V010__boundary_v081.sql`（SQLite/MySQL 双套，由 `schema/tables.js` 与生成器产出，不改写 V001–V009）：8 张新表（`setup_matrices/subcontract_price_tiers/load_plans/shipment_packages/shipment_tracking_events/field_permission_policies/audit_archives/supplier_claims`）+ 31 个既有表新增列 + 11 个索引（含 `uniq_setup_matrices/uniq_subcontract_price_tiers/uniq_shipment_packages`）+ 科目 `6601/1811/2226` + 凭证类型 `LF/DT` + 字段权限策略 4 条；`init.sql`/`seed-config.sql` 同步；`db.js` 迁移白名单加入 `V010`。
  - 前端：新增登录页 `LoginPage`（未登录全屏、令牌登录写入 `localStorage['erp_api_token']`、演示令牌快速填入、顶栏「退出登录」）；新增「深化 IV（v0.8.1）」页面（`Deepening4Page`：仓储物流 / 生产深化 / 财务深化 IV / 平台治理 IV / 退供应商与索赔 / MRP 深化 IV）；`styles.css` 追加登录页样式。
- **文档**：新增 `doc/prd/v0.8.1/prd.md`；`doc/prd/v0.8.0/prd.md` 第 6 节添加 v0.8.1 落地更新说明（原文保留）；`review-response.md` 追加第十一节；`doc/prd/erp-complete/{prd,architecture}.md`、`doc/prd/{qm,fi-co,mrp}/prd.md` 追加 v0.8.1 范围与边界；`README.md` 更新版本、功能与测试结果。
- **测试结果**：
  - SQLite：`npm test` 共 **136 项：135 通过、1 跳过（MySQL 集成测试默认跳过）、0 失败**。新增：`v081-workflow.test.js`（2）、`v081-production.test.js`（2）、`v081-finance.test.js`（4）、`v081-platform.test.js`（4）、`v081-mrp.test.js`（3）、`v081-purchasing.test.js`（3）、`v081-server.test.js`（2，真实 HTTP 服务治理/运营路由与 RBAC）；`migration.test.js` 扩展 V001–V010 及 V010 8 表/31 列/11 索引/种子断言；`v080-platform.test.js` 掩码调用补 `await`。
  - MySQL 8.0 实机：本机 MySQL 8.0.33，重建 `erp_agent_test` 后执行 `npm run test:mysql`，`mysql.integration.test.js` **1/1 通过（0 失败，0 跳过）**，约 8.6s；覆盖 V001–V010 迁移、V010 8 表/31 列/11 索引/种子、v0.4.x–v0.8.0 回归及 v0.8.1 全部主要流程。另在 `erp_agent_upgrade_test` 验证真实 MySQL 从 v0.8.0（V001–V009，119 表、科目 38，含自定义数据）升级至 V010：表 119 → 127（+8 新表）、科目 38 → 41（+3）、凭证类型 2、字段权限策略 4、11 个索引到位，自定义数据保留；SQLite 临时库 V009（120 表）→ V010（128 表）同样通过。
  - 构建：`npm run build` 通过（`dist/assets/index-*.js` 约 529 kB，gzip 约 134 kB）。
- **发布方式**：版本号 0.8.1，提交附 `v0.8.1` 标签并推送 `origin/master` 与标签。
- **未实现/边界**：波次/上架为启发式非全局优化；换型矩阵仅按机台上一任务组、并行机为最早完工贪心；法定申报表为结构化 JSON 非税局标准报文、递延所得税按传入金额计提、外币报表折算为简化三率法、合并抵消为参数化、重估追溯按已使用月数比例、间接法营运资本近似；`ORG` 过滤未覆盖库存/凭证/报表、字段权限未覆盖全部实体、审批公式为受限表达式语言、审计链为应用层哈希且归档保留源日志；调拨仅每日上限分桶、自动 firm 队列仅按日期排序、what-if 敏感性为简单平均；索赔为单级审批、准入联动未与授标自动拦截；前端登录为本地令牌、无备份/高可用/多租户。详见 `doc/prd/v0.8.1/prd.md` 第 6 节与 `review-response.md` 11.3。

## 2026-12-31 | v0.8.0 | 仓储波次与发运跟踪、排程换型/并行机/锁定与外协结算、财务税费/折算/合并/重估减值、平台组织数据域/并行审批/字段权限、MRP 物料组/调拨批量/what-if

- **变更摘要**（逐项落地 `doc/prd/v0.7.0/prd.md` 第 6 节边界条目）：
  - **仓储**：波次创建按库位编码/有效期/批次排序写 `warehouse_tasks.pick_sequence`，释放与列表按序返回；上架任务未指定库位自动选同仓启用 `STORAGE` 库位并校验容量；包装发运生成 `shipments`（`SHP-*`、承运商、运单号），新增标记送达（404/409 校验）与运输单列表。
  - **生产**：排程读取工艺路线 `setup_minutes`（换型时间）与 `parallel_machines`（并行机日产能），跳过 `schedule_locked` 锁定工序并提供 `lockProductionOperation`；外协收货对需检物料生成 `SUBCONTRACT_RECEIPT` 检验批入质检库存；新增外协组件退料 `SRT-*`（借 1405 / 贷 1408，冲减已发成本）、短关 `closeSubcontractOrder` 与差异结算 `settleSubcontractOrder`（借 5101 / 贷 1408 或反向）。
  - **财务**：固定资产重估 `revalueFixedAsset`（增值 借 1601 / 贷 4001，减少先冲储备超出计 6701）与减值 `impairFixedAsset`（借 6701 / 贷 1603），折旧基数按重估原值扣减减值在剩余年限计提；`postJournal` 按公司路由 PRIMARY 账簿、`createCompany` 自动建 PRIMARY 账簿，主数据/库存/订单/报表按公司归属过滤；`getTaxReturn` 增加附加税（默认 7/3/2%）与所得税（默认 25%），`accruePeriodTaxes` 幂等计提（6403/2224、6801/2225）；`postTranslationReserve` 折算净差额入 4001（幂等）；`getCashFlowIndirect` 间接法调节表并与直接法勾稽；`getConsolidationReport` 合并报表汇总与参数化内部交易抵消。
  - **平台**：主数据（物料/客户/供应商/仓库/BOM）增加 `company_id` 并按公司过滤；`app_users.org_unit_id` 与 `dataScope='ORG'`（继承组织公司，越权 403 `DATA_SCOPE_VIOLATION`）；字段级权限掩码（客户信用额度 `field:customers.creditLimit`、供应商税码 `field:suppliers.taxCode`）；审批并行会签/或签（`parallel_group`、`approval_mode`）、条件 JSON（`all/any` + 比较运算）、委托代理 `createApprovalDelegation/listApprovalDelegations`、超时升级 `escalateOverdueApprovals`；采购/销售订单接入审批矩阵（`approval_status`，收货/交付拦截 `ORDER_APPROVAL_PENDING/REJECTED`）。
  - **MRP**：`item_groups` 物料组时界（优先级 物料 > 组 > 运行）；`items.forecast_consumption_days` 按物料预测消耗窗口；`item_sources` 最小发运量/发运倍数与计划外来源仓可用量截断；`STOCK_TRANSFER_DEMAND` 递归多级调拨链；`autoFirmDays` 自动 firm 与 `levelCapacity` 能力均衡；`getForecastAccuracy`（按物料月度 MAPE/准确率）；`runWhatIfScenarios`（≤10 情景 simulate 对比）。
  - **退供应商与采购发票**：采购发票行级进项税码（税种类型与有效期校验、行税率/税额落库）；部分红冲按退供应商明细行与原发票行税率计算并写 `purchase_invoice_reversal_lines`、`red_invoice_no`、`reversal_date`；换货收货累计 `replacement_status/replacement_received_quantity`；新增供应商绩效 `getSupplierPerformance`。
- **架构及数据**：追加 `V009__deepening_v080.sql`（SQLite/MySQL 双套，由 `schema/tables.js` 与生成器产出，不改写 V001–V008）：5 张新表（`item_groups/approval_delegations/purchase_invoice_reversal_lines/subcontract_returns/shipments`）+ 42 个既有表新增列 + 8 个索引 + 科目 `1603/2224/2225/4001/6701/6801` + 凭证类型 `CR/SV/IM/RV/ST/IT` + 映射 `SUBCONTRACT_RETURN/SUBCONTRACT_SETTLEMENT/ASSET_IMPAIRMENT` + 物料组种子 `GRP-STD/GRP-FAST`；`init.sql`/`seed-config.sql` 同步；`db.js` 迁移白名单加入 `V009`。修复 `generate.js`：`schemaFor` 生成 `CREATE TABLE` 时合并所有 `<= version` 的 `columnAdditions`（`tableBodyWithAdditions`），空库初始化即包含 V009 列。
  - 前端：新增「深化 III（v0.8）」页面（财务与资产 / 发运·排程·外协 / MRP 组与模拟 / 审批与数据范围）；采购发票增加行税码与默认税码，退供应商红冲支持红字发票号与按行部分红冲；物料表单增加物料组与预测消耗天数，用户支持 `ORG` 数据范围，MRP 运行增加自动 firm 与能力均衡参数。
- **文档**：新增 `doc/prd/v0.8.0/prd.md`；`doc/prd/v0.7.0/prd.md` 第 6 节添加 v0.8.0 落地更新说明（原文保留）；`review-response.md` 追加第十节；`doc/prd/erp-complete/{prd,architecture}.md`、`doc/prd/{qm,fi-co,mrp}/prd.md` 追加 v0.8.0 范围与边界；`README.md` 更新版本、功能与测试结果。
- **测试结果**：
  - SQLite：`npm test` 共 **116 项：115 通过、1 跳过（MySQL 集成测试默认跳过）、0 失败**。新增：`v080-workflow.test.js`（3）、`v080-purchasing.test.js`（2）、`v080-finance.test.js`（3）、`v080-platform.test.js`（3）、`v080-mrp.test.js`（3）、`v080-server.test.js`（2，真实 HTTP 服务运营/治理路由与权限/数据域/掩码）；`migration.test.js` 扩展 V001–V009 及 V009 表/列/索引/种子断言。
  - MySQL 8.0 实机：本机 MySQL 8.0.33，重建 `erp_agent_test` 后执行 `npm run test:mysql`，`mysql.integration.test.js` **1/1 通过（0 失败，0 跳过）**，约 9.8s；覆盖 V001–V009 迁移、V009 5 表/42 列/8 索引/种子、v0.4.x–v0.7.x 回归及 v0.8.0 全部主要流程。另在 `erp_agent_upgrade_test` 验证真实 MySQL 从 v0.7.0（V001–V008，114 表、科目 32，含自定义物料）升级至 V009：版本 V001–V009、表 114 → 119（+5 新表）、科目 32 → 38（+6）、凭证类型 6、映射 3、物料组 2、8 个索引到位，自定义物料保留且 `company_id` 默认 1。
  - 构建：`npm run build` 通过（`dist/assets/index-*.js` 约 488 kB，gzip 约 125 kB）。
- **发布方式**：版本号 0.8.0，提交附 `v0.8.0` 标签并推送 `origin/master` 与标签。
- **未实现/边界**：波次排序为确定性排序而非路径最优、上架自动库位仅取首个启用 `STORAGE` 库位、无装车计划/运费结算/物流轨迹接口；换型时间为固定值且无换型矩阵与任务级并行机分配、能力均衡为贪心、无委外价格条件与损耗定额；附加税/所得税无完整法定申报表/纳税调整/递延所得税、外币折算差额仅未清往来入 4001、合并报表无跨账簿/权益/未实现内部损益抵消与少数股东权益、固资无重估增值折旧追溯与减值转回、间接法营运资本按科目类型近似；`ORG` 数据域无单据级组织过滤、字段级权限仅 2 字段读取掩码、审批条件无脚本/公式引擎、订单审批仅覆盖采购/销售订单收货/交付拦截；调拨无运输能力约束与在途分桶、多级调拨无优先级冲突消解、自动 firm 无计划队列自动重排、what-if 无差异明细与敏感性分析；部分红冲无税额尾差手工调整与红字发票作废流转、换货无逐行核销与超换货拦截、供应商绩效无索赔单与授标联动；前端无登录页、审计同步写库无归档/防篡改、无备份/高可用/多租户。详见 `doc/prd/v0.8.0/prd.md` 第 6 节与 `review-response.md` 10.3。

## 2026-12-31 | v0.7.0 | 仓储自动任务与包装发运、有限产能排程与外协、外币与平行账簿、审批矩阵与公司数据域、MRP 有限产能与多来源

- **变更摘要**（逐项落地 `doc/prd/v0.6.0/prd.md` 第 6 节边界条目）：
  - **仓储**：采购收货自动生成上架（PUTAWAY）任务（来源 `PURCHASE_RECEIPT_LINE`）、销售下单自动生成拣货（PICK）任务（来源 `SALES_ORDER_LINE`）；新增 `packing.js` 独立包装工作站——按剩余未发数量/指定行生成包装单 `PKG-*`，整单发运 `shipPackage` 原子抢占并调用销售交付、失败回滚包装状态、写回 `delivery_no`。
  - **生产**：新增 `production-advanced.js`——工序级有限产能前推排程 `scheduleProductionOperations`（按交期排序、工作中心日产能与工厂日历跳过非工作日、写回工序 `scheduled_start_date/scheduled_end_date/scheduled_minutes`、统计延期）；外协 `createSubcontractOrder/issueSubcontractMaterials/receiveSubcontractOrder`（按 BOM 生成组件需求、发料过账 借 1408 / 贷 1405、收货按材料成本 + 加工费入库 借 1405 / 贷 1408 / 贷 2203 并生成 `SC` 未清项、分次收货 PARTIAL→CLOSED、超收/未发料/重复发料校验）。
  - **财务**：新增 `finance-advanced.js`——外币业务单据（订单/发票币种、汇率、外币金额与本位币折算、往来汇率）与期末汇兑重估 `runFxRevaluation`（差额过账 6604 汇兑损益、更新未清项、期间+币种唯一）；平行账簿规则 `createLedgerRule/listLedgerRules` 与 `postJournal` 镜像生成目标账簿凭证（`source_voucher_id`、仅镜像匹配科目、不平衡 409 回滚）；税码有效期与行级多税率销售开票（`invoiceSalesOrder` 行 `tax_code_id/tax_rate/tax_amount_cents`）、纳税申报汇总 `getTaxReturn`（销项按税率/税码、进项、进项转出、应纳税额）、现金流量表 `getCashFlowStatement`（直接法、期初期末衔接、账簿隔离）、所有者权益变动表 `getEquityStatement`。
  - **平台**：`app_users.company_id/data_scope` 公司数据域（认证暴露范围；公司范围用户创建采购/销售订单强制归属本公司，订单列表按公司过滤）；多级审批矩阵 `approval_policies/approval_steps`（按单据类型 + 金额区间分步、角色校验 403、maker-checker、步骤推进/驳回取消后续步骤、无策略单步通过、步骤明细查询）。
  - **MRP**：`item_sources` 多来源调拨（优先级 + 运输提前期工作日回推，生成 `STOCK_TRANSFER` 与来源仓 `STOCK_TRANSFER_DEMAND`）；预测消耗策略 `NEAREST/FORWARD/BACKWARD` 与多版本预测（`demand_forecasts.forecast_version`、`mrp_runs.forecast_consumption_strategy/forecast_version`）；物料级时界 `items.time_fence_days`；有限产能 MRP `runMrp({finiteCapacity:true})` 按工作中心日产能顺延计划生产订单并标记 `CAPACITY_DELAYED`、`mrp_runs.finite_capacity`；`POST /api/mrp/runs` 与 `GET /api/mrp/forecasts` 透传/过滤新参数。
  - **退供应商**：`createSupplierReturn` 支持 `purchaseInvoiceId`（供应商一致校验）与 `replacement`（自动生成同价补货采购订单）；`reverseSupplierReturnInvoice` 红字发票 `PR-*`（借 2203 / 贷 1405 / 贷 2223 进项税额转出，`PURCHASE_RETURN_TAX`）、减少原发票未清应付、重复/超额/未关联发票校验、计入纳税申报进项转出。
- **架构及数据**：追加 `V008__deepening_v070.sql`（SQLite/MySQL 双套，由 `schema/tables.js` 与生成器产出，不改写 V001–V007）：11 张新表（`item_sources/approval_policies/approval_steps/ledger_rules/subcontract_orders/subcontract_order_components/subcontract_receipts/fx_revaluations/purchase_invoice_reversals/packages/package_lines`）+ 34 个既有表新增列 + 8 个索引（`uniq_approval_policies_type_step`、`uniq_fx_revaluations_period` 唯一索引）+ 科目 `6604/2223` + 凭证类型 `FX/SU/SF/RE` + `SUBCONTRACT_ISSUE` 映射种子；`init.sql`/`seed-config.sql` 同步；`db.js` 迁移白名单加入 `V008`。
  - 前端：新增「财务深化 II」「业财深化 II」页面；销售订单增加外币与开票税码；MRP 深化增加预测版本/消耗策略/有限产能参数与运行标记；平台治理增加用户数据域与审批策略/步骤明细；`mrpTypeLabels/mrpExceptionLabels` 补充 `STOCK_TRANSFER/INSIDE_TIME_FENCE/CAPACITY_DELAYED`。
- **文档**：新增 `doc/prd/v0.7.0/prd.md`；`doc/prd/v0.6.0/prd.md` 第 6 节添加 v0.7.0 落地更新说明（原文保留）；`review-response.md` 追加第九节；`doc/prd/erp-complete/{prd,architecture}.md`、`doc/prd/{qm,fi-co,mrp}/prd.md` 追加 v0.7.0 范围与边界；`README.md` 更新版本、功能与测试结果。
- **测试结果**：
  - SQLite：`npm test` 共 **100 项：99 通过、1 跳过（MySQL 集成测试默认跳过）、0 失败**。新增：`finance-v070.test.js`（3）、`production-v070.test.js`（4）、`platform-v070.test.js`（2）、`supplier-return-v070.test.js`（1）、`mrp-v070.test.js`（4）、`server-v070.test.js`（1，真实 HTTP 服务数据域/新路由/参数透传/权限）；`migration.test.js` 扩展 V001–V008 及 V008 表/列/索引/种子断言；`mrp-v060.test.js` 算法版本断言更新为 `MRP-1.2`；`src/backend/package.json` 测试脚本改为 `node --test --test-concurrency=4` 避免并行高负载下 HTTP 服务启动超时。
  - MySQL 8.0 实机：本机 MySQL 8.0.33，重建 `erp_agent_test` 后执行 `npm run test:mysql`，`mysql.integration.test.js` **1/1 通过（0 失败，0 跳过）**，约 13.6s（前次约 12.0s）；覆盖 V001–V008 迁移、V008 11 表/34 列/8 索引（含两个唯一索引）/种子、v0.4.x–v0.6.x 回归及 v0.7.0 全部主要流程。另在 `erp_agent_upgrade_test` 验证真实 MySQL 从 v0.6.0（V001–V007，103 表、科目 19）升级至 V008：版本 V001–V008、表 103 → 114、新表 11、新列 34（缺失 `[]`）、科目 19 → 32、凭证类型 4、映射 2、账簿 2，自定义仓库与演示数据保留。
  - 构建：`npm run build` 通过（`dist/assets/index-*.js` 约 451 kB，gzip 约 117 kB）。
- **发布方式**：版本号 0.7.0，提交附 `v0.7.0` 标签并推送 `origin/master` 与标签。
- **未实现/边界**：波次排序优化；有限产能排程为启发式前推（无优化求解器/换型/并行资源/自动重排）、MRP 有限产能为简单顺延；外协无退货/质检/损耗结算；外币未覆盖库存/固定资产/报表折算与折算差额；平行账簿无准则差异规则引擎与合并抵消；采购发票仍整单单一税率；纳税申报无申报表格式/附加税/所得税；现金流量表仅直接法；固定资产无重估/减值；公司数据域仅覆盖订单列表与新建归属、未全量隔离主数据/库存/凭证/往来/报表；审批矩阵为顺序步骤、无并行会签/条件分支且未强制接入业务单据；退供应商红冲为整单金额比例、换货以补货采购订单表示、无按行部分红冲与供应商绩效；前端无登录页、审计同步写库无归档/防篡改。详见 `doc/prd/v0.7.0/prd.md` 第 6 节与 `review-response.md` 9.3。

## 2026-12-31 | v0.6.0 | 仓储执行、生产现场、财务深化、平台治理与 MRP 深化

- **变更摘要**：
  - **#6 仓储执行**：新增 `warehouse.js`。库位、上架/拣货/仓内移库任务、FEFO/FIFO 批次分配、波次创建/释放/完成、跨仓两步调拨（发货/收货并过账 `STOCK_TRANSFER_OUT/IN` 估值凭证）、循环盘点差异调整与凭证、批次库存查询、序列号唯一与生命周期。销售交付按 FEFO 消耗批次。
  - **#10 生产现场控制**：新增 `production.js`。生产订单按工艺路线生成工序；工序先后约束、累计报工不超计划、班次记录与人工/制造费用归集；分批领退料（BOM 需求量校验）、反冲、生产报废（`PRODUCTION_SCRAP`）；工序检验（`PRODUCTION_OPERATION` 检验批挂起、接受完工、拒收置 `REWORK` 并生成 NCR）；粗能力负荷检查（工作中心日产能 × 工厂日历工作日）。
  - **#11 财务与资金深化**：新增 `finance-deep.js`。币种/汇率（直接/反向/交叉）/折算/币种敞口；税码、含税/不含税税额计算、销售发票销项税（`sales_invoices` 税额字段 + 借 1122 / 贷 6001 / 贷 2222）与税汇总；付款建议（现金折扣、maker-checker 审批、银行付款 CSV、审批后执行）；银行对账单导入、手工/自动匹配与对账状态；固定资产直线法月折旧（`DEPRECIATION` 借 6602 / 贷 1602）与处置；期间调整凭证；法定报表（资产负债表/利润表/账簿试算平衡）按账簿隔离；未分配收款自动核销与往来结算；`createCashDocument` 支持 `autoDiscount` 自动现金折扣清账。
  - **#12 平台治理**：新增 `platform.js`。角色权限点（通配/前缀通配）、用户与 API Token 认证（`X-API-Key`/`Bearer`，无 Token 兼容系统管理员）、403 权限校验（含 `requiredPermission`）、写操作审计日志（Token 脱敏 `"***"`）；通用审批请求与 maker-checker，付款建议审批状态联动；公司/组织/账簿主数据与账簿级报表隔离；主数据版本快照与按日期解析。
  - **#13 MRP 深化**：`mrp.js` 新增工厂日历（跳过非工作日并记录 `calendarAdjustedCount`）、需求预测与销售订单冲减、调拨供应建议（`source_warehouse_id`）与转两步调拨、时界冻结（`INSIDE_TIME_FENCE`）、模拟运行不落库、运行方案对比 `compareMrpRuns`。
  - **边界项**：跨订单 ATP 逐单预留（`atp_reservations`，ATP 查询展示 `reserved/reservationCount`，交付按行消耗）；工序检验；退供应商处置单（`supplier_returns/supplier_return_lines`，拒收批次退货、库存扣减与 `PURCHASE_RETURN` 凭证）；自动核销与现金折扣自动计算；多币种/多账簿基础；审批流/权限审计；法定报表。
- **架构及数据**：追加 `V007__warehouse_shopfloor_mrp.sql`（SQLite/MySQL 双套，由 `schema/tables.js` 与生成器产出，不改写 V001–V006）：31 张新表 + 21 个既有表新增列 + 索引（含 `uniq_master_data_versions` 唯一索引）；新增科目 `1601/1602/2222/6602/6403`、凭证类型 `DP/AD`、公司/账簿/币种汇率/税码/角色/示例用户种子；`init.sql`/`seed-config.sql` 同步；`db.js` 迁移白名单加入 `V007`。
  - 新增前端 5 个页面：仓储执行、生产现场、MRP 深化、财务深化、平台治理，顶部新增 API Token 输入（`localStorage` 保存并随请求发送 Bearer Token）。
- **文档**：新增 `doc/prd/v0.6.0/prd.md`（范围、V007 数据模型、接口、验收标准与自动化测试结果、未实现边界）；`review-response.md` 追加第八节（逐项落地与未完整实现声明）；`doc/prd/erp-complete/prd.md`、`architecture.md`、`doc/prd/qm/prd.md`、`doc/prd/fi-co/prd.md`、`doc/prd/mrp/prd.md` 追加 v0.6.0 范围与边界；`README.md` 更新版本、功能、Token 与 MySQL 结果。
- **测试结果**：
  - SQLite：`npm test` 共 **85 项：84 通过、1 跳过（MySQL 集成测试按设计跳过）、0 失败**。新增：`warehouse.test.js`（4）、`production.test.js`（4）、`mrp-v060.test.js`（4）、`atp-reservations.test.js`（1）、`finance-deep.test.js`（7）、`platform.test.js`（5）、`server-rbac.test.js`（1，真实 HTTP 服务鉴权/权限/审计/审批）、`supplier-return.test.js`（2）；`migration.test.js` 扩展 V001–V007 及 V007 表/列/索引/种子断言。
  - MySQL 8.0 实机：本机 MySQL 8.0.33，重建 `erp_agent_test` 后执行 `npm run test:mysql`，`mysql.integration.test.js` **1/1 通过（0 失败，0 跳过）**，约 8.1s；覆盖 V001–V007 迁移、V007 31 表/21 列/唯一索引/种子、v0.4.x/v0.5.x 回归及 v0.6.0 全部主要流程。另在 `erp_agent_upgrade_test` 验证真实 MySQL 从 v0.5.1（V001–V006，72 表）升级至 V007：版本 V001–V007、总表 72 → 103、新增列 21、种子数据到位。
  - 构建：`npm run build` 通过（`dist/assets/index-*.js` 约 412 kB，gzip 约 109 kB）。
- **发布方式**：版本号 0.6.0，提交附 `v0.6.0` 标签并推送 `origin/master` 与标签。
- **未实现/边界**：多工序/班次/能力**自动排程求解**、**外协**、独立返工工单/返工成本、完工质检不合格专门处置；外币业务单据与账簿折算/汇兑损益、平行账簿自动规则、完整多税率税务引擎/纳税申报、银行直连、固定资产重估/减值、现金流量表/权益变动表/合并报表；公司/法人全量业务数据域隔离、字段级权限、可配置多级审批矩阵、业务交易强制引用主数据版本；有限产能排程（CRP）、多来源调拨/运输提前期、预测消耗策略配置、物料级时界、多情景方案；退供应商与发票红冲/换货闭环；前端无登录页、审计同步写库无归档/防篡改。详见 `doc/prd/v0.6.0/prd.md` 第 6 节与 `review-response.md` 8.3。

## 2026-12-31 | v0.5.1 | v0.5.0 评审 10 项修复与 MySQL 8.0 实机集成验证

- **变更摘要**：
  - **#1 ATP 库存范围**：`sales.js` `atpAtDate` 仅统计可用库存 `quantity`，质检 `quality_quantity` 与冻结 `blocked_quantity` 不计入可承诺量；`getAtp` 同口径。
  - **#2 信用敞口连续**：`sales.js` `getCustomerCredit` 新增已发货未开票敞口 `shippedUninvoicedCents = Σ((shipped_quantity − 已开票数量) × unit_price_cents)`，总敞口 = 未清应收 + 未发订单占用 + 已发未开票；发货后至开票前敞口不下降。
  - **#3 重复往来明细**：`finance.js` `createCashDocument` / `applyUnappliedCash` 在金额处理前拒绝请求内重复 `subledgerItemId`，返回 400 `DUPLICATE_SUBLEDGER_ITEM`；保留未清金额与未分配余额的顺序累计边界校验。
  - **#4 多次部分退款**：`V006` 增加 `cash_documents.refunded_amount_cents` / `refund_of_id`；`refundUnappliedCash` 按累计退款与剩余未分配余额计算状态（退清且累计退款 ≥ 原单金额 → `REFUNDED`，仅退清未分配部分 → `APPLIED`，未退清保持原状态），原单采用 `WHERE id=? AND unapplied_amount_cents=?` 条件更新防并发；退款单 `direction=REFUND`、单号 `RFD-` 并关联原单；返回累计退款与退款单信息。
  - **#5 贷项单分配**：`V006` 增加 `credit_memo_allocations.sales_invoice_id` / `allocation_source`；`createSalesCreditMemo` 优先核销原销售发票（同客户/同订单/含退货订单行、按到期日，`ORIGINAL_INVOICE`），原发票不足或已清时按 `allocations` 显式核销其他未清应收（`USER_SELECTED`，逐项校验 `DUPLICATE_ALLOCATION_ITEM`/`CREDIT_MEMO_ALLOCATION_EXCEEDS`/`SUBLEDGER_ITEM_NOT_OPEN`/`INVALID_ALLOCATION_AMOUNT`/`ALLOCATION_EXCEEDS_OPEN`），剩余保留未核销余额；`listCreditMemos` 返回分配明细及发票号。
  - **#6 检验批业务日期**：`V006` 增加 `inspection_lots.business_date`；`quality.js` `createInspectionLot` 按传入业务日期选择有效计划并落库；收货（`receivePurchaseOrder(..., {date})`，`INVALID_RECEIPT_DATE`）、完工（`completeProductionOrder(..., {date})`，`INVALID_COMPLETION_DATE`）、销售退货（`createSalesReturn({returnDate})`，`INVALID_RETURN_DATE`）均传入业务日期；非法日期 400，无有效计划 409 `INSPECTION_PLAN_MISSING` 并回滚；`validation.js`/`server.js` 同步透传与校验。
  - **#7 同订单重复物料行 ATP**：`operations.js` `createSalesOrder` 以订单内 `pendingDemand` 对同物料且需求日期不晚于当前行的前置行累计扣减后再计算确认量与 `atp_status`，避免重复确认同一库存。
  - **#8 并发保护**：`db.js` 新增 `lockClause()`（MySQL `FOR UPDATE`，SQLite `BEGIN IMMEDIATE` 队列）；采购发票提交锁订单/供应商/查重（并新增唯一索引 `uniq_purchase_invoices_supplier_invoice`）、冻结审批/驳回锁行 + 条件更新（`INVOICE_HOLD_NOT_FROZEN`）、RFQ 授标锁行 + 条件抢占（`RFQ_NOT_OPEN`）、合同调用锁头/行 + 条件更新数量上限（`CONTRACT_QUANTITY_EXCEEDED`）、收付款/后续核销/退款锁往来明细或单据 + 条件更新，确保重复并发请求不重复过账、不超额调用、不重复清账或退款。
  - **#9 边界校验**：新增 `src/backend/src/bounds.js`（真实日历日期 `isIsoDate`/`assertIsoDate`、数值范围 `assertNumberInRange`）；采购发票税率/容差/日期/发票号/单价、RFQ/报价/合同日期、合同期间/单价、销售价格条件日期/期间/单价/最小数量、收付款/核销/退款交易日期均在入库前返回稳定 4xx；`validation.js` 日期 schema 使用真实日历校验并补齐 `execution.date`、`productionComplete`、`salesReturn.returnDate`、`creditMemo.allocations`。
  - **#10 MySQL 8.0 实机集成测试**：`db.js` MySQL 连接池启用 `dateStrings: true`（日期以字符串返回，与 SQLite 行为一致，修复 MRP 时间桶比较）；扩展 `mysql.integration.test.js` 覆盖 V001–V006、V006 列/唯一索引、业务日期、边界校验、并发保护与新增业务规则；在本机 MySQL 8.0.33 专用测试库实机执行通过。
- **架构及数据**：追加 `V006__review_fixes.sql`（SQLite/MySQL 双套，`tables.js` 与生成器产出，仅追加不改写 V001–V005）：5 个新列 + 3 个索引（1 个唯一索引）；`db.js` 迁移白名单增至 V001–V006；同步更新 `init.sql` 使空库包含 V006 结构与索引。
- **文档**：`review-response.md` 追加第五至七节（逐项修复结论、代码位置、测试名称与结果、仍未实现路线项、MySQL 实机环境与真实结果，并补充 v0.4.0 #14 的完成说明）；`doc/prd/v0.5.0/prd.md` 更新 ATP/信用敞口/贷项单分配/退款/检验批业务日期/边界校验/V006/验收标准与边界；`doc/prd/qm/prd.md`、`acceptance.md` 增加业务日期与 ATP 隔离；`README.md` 更新版本、功能说明与 MySQL 验证结果。
- **测试结果**：
  - SQLite：`npm test` 共 **57 项：56 通过、1 跳过（MySQL 集成测试默认跳过）、0 失败**；新增 `review-fixes.test.js` 14 项（`#1`、`#2`、`#3`、`#4`、`#5`、`#6a/#6b/#6c`、`#7`、`#8a/#8b/#8c/#8d`、`#9`，覆盖负向、边界与并发/重复提交）；更新 `migration.test.js` 断言 V001–V006 版本与 V006 列/唯一索引；既有 42 项回归通过。
  - MySQL 8.0 实机：本机 MySQL 8.0.33（127.0.0.1:3306），专用测试库 `erp_agent_test`，`npm run test:mysql` **1/1 通过（0 失败，0 跳过）**，约 6.1s；另在 `erp_agent_upgrade_test` 验证真实 MySQL 从 V001 升级至 V006 成功（原种子数据保留）；详见 `review-response.md` 第七节。
  - 构建：`npm run build` 通过（`dist/assets/index-fd2J8UnI.js` 338.93 kB，gzip 95.97 kB）。
- **发布方式**：版本号 0.5.1，提交附 `v0.5.1` 标签并推送 `origin/master` 与标签。
- **未解决/边界**：仓储执行（评审旧 #6）、生产现场控制（旧 #10）、财务与资金深化（旧 #11）、平台治理（旧 #12）、MRP 深化（旧 #13）仍为路线项、未实现，不标记完成；其余 v0.5.0 边界（工序检验、退供应商处置单、自动核销/折扣计算、多币种/多账簿、审批流/权限审计、法定报表）保持不变。

## 2026-12-31 | v0.5.0 | 采购与应付、销售与应收、质量闭环（履约与质量闭环）

- **变更摘要**：
  - **采购与应付（评审 #8）**：采购申请（PR）审批/驳回（`approval_status`）与分批转单（`purchase_requisition_conversions`、`PARTIAL/CONVERTED`）；真实采购发票三单匹配（供应商发票号/日期/单价/数量/税率、同供应商票号重复校验含冻结队列、可开票数量校验、默认 2% 价格容差、超容差写冻结队列 `purchase_invoice_holds` 并由审批/驳回处理、过账分录 借 2202 应付暂估 + 借/贷 2204 采购价格差异 + 借 2221 进项税额 / 贷 2203 应付账款、应付到期日按供应商 `payment_days`）；询报价 RFQ/报价/授标（可自动生成采购订单）；采购合同（最大数量/已调用数量、生效日/失效日、`CONTRACT_*` 校验、`EXHAUSTED`）。
  - **销售与应收（评审 #9）**：ATP 按日查询（现存 + 采购未收 + 生产未完工 − 销售未发）与订单行 `atp_status/atp_confirmed_quantity`；客户信用额度/账期，超额度订单 `credit_status=HOLD`，HOLD 交货返回 409 `CREDIT_HOLD`，`releaseCreditHold` 放行；销售价格条件（客户专属优先、数量门槛降序、有效期，无价返回 `PRICE_NOT_FOUND`）；销售退货（可退数量、按交付加权平均成本或标准成本冲回库存与成本凭证，启用检验的退货入质检库存并生成 `SALES_RETURN_LINE` 检验批，缺计划整笔回滚）；销售贷项单（借 6001 / 贷 1122，核销未清应收，余额未核销保留 `unapplied_amount_cents`）；资金收付扩展：核销折让（借 6603 财务费用-现金折扣）、未分配收付款（收款贷 2205 预收账款 / 付款借 1123 预付账款）、后续核销（`CASH_APPLICATION`，同单同明细不可重复核销）、退款（`CASH_REFUND`，生成 `direction=REFUND` 的 `RFD-` 单据，全额退清原单置 `REFUNDED`）。
  - **质量闭环（评审 #7 部分）**：检验计划版本与有效期（同物料递增 `version`、`effective_from` 不得早于当前版本、旧版本 `effective_to` 衔接、按业务日期取生效计划）；抽样方案 FIXED/PERCENT 与接收数 Ac（失败样本数 > Ac 即特性 FAIL，`QUALITY_INSPECTION_FAILED`）；结果复核（`review_required` 需 `reviewInspectionResults`）；NCR 状态机（OPEN → CONTAINED → ROOT_CAUSE_ANALYZED → ACTION_PLANNED → VERIFIED → CLOSED，验证无效退回、验证后修改重置、关闭后锁定）；CAPA 与行动项（无行动项/未完成不可验证、逾期标记、验证/关闭锁定）。
- **架构及数据**：追加 V005（`V005__order_fulfillment_and_quality_closure.sql`，SQLite/MySQL 双套，由 `schema/tables.js` 与生成器产出），不改写 V001–V004：新增 13 张表（采购发票/发票行/发票冻结、询价单/报价、采购合同/合同行、销售退货/退货行、贷项单/贷项分摊、价格条件、NCR/CAPA 等）与旧表新列（客户信用/账期、供应商账期、采购订单合同、采购发票税额/价差/冻结、销售订单信用、销售订单行 ATP/价格来源/退货、收款单未核销/备注、核销折扣、PR 审批/转单、检验计划版本/抽样/复核、特性接收数、NCR 流程字段）；种子配置新增科目 `2204 采购价格差异`、`2205 预收账款`、`1123 预付账款`、`2221 应交税费-进项税额`、`6603 财务费用-现金折扣` 与凭证类型 `DG/RA/RF/RT`。`db.js` 迁移白名单增至 V001–V005。
  - 新增后端模块 `purchasing.js`、`sales.js`，重写 `procurement.js`、`quality.js`，扩展 `operations.js`（抽取 `createPurchaseOrderInTx`、销售订单行/ATP/信用/价格、发票 `listSalesOrderLines`）、`finance.js`（折扣/未分配/核销/退款）、`validation.js`、`server.js`（新增 REST 路由）。
  - 前端新增“采购协同”“履约与回款”页面，增强“采购申请”“销售订单”“质量管理”“主数据”页面（信用放行、检验计划版本/抽样/复核、NCR 处理/验证/关闭、CAPA、RFQ/合同/发票/退货等）。
- **文档**：新增 `doc/prd/v0.5.0/prd.md`；更新 `README.md` 功能范围与文档链接；`doc/prd/qm/prd.md`、`acceptance.md` 追加 v0.5.0 质量闭环扩展；`review-response.md` 追加 v0.5.0 已交付范围与未交付归属。
- **测试结果**：`npm test` 共 43 项测试，42 通过、1 跳过（MySQL 集成测试，默认跳过）、0 失败；新增 `purchasing.test.js`（5 项：PR 审批/驳回/分批转单、发票三单匹配与价差/税/应付到期日/重复票号、冻结审批/驳回/重新提交、RFQ 授标生成 PO、合同调用上限/有效期/耗尽）、`sales.test.js`（3 项：ATP/价格条件、信用 HOLD/放行/交货拦截、退货成本冲回/贷项单核销 AR）、`quality-workflow.test.js`（7 项：计划版本/有效期、抽样与 Ac、结果复核、NCR 状态机、CAPA、退货检验批、缺计划回滚）、`finance-cash.test.js`（3 项：现金折扣/部分清账/试算平衡、未分配收款/核销/退款、预付款与退回）；调整 `migration.test.js`（V005 表/列/科目/凭证类型断言）、`mrp.test.js`（PR 审批后转单）、`operations.test.js`（`invoicePurchaseOrder` 改从 `purchasing.js` 导入）、`quality.test.js`。`npm run build` 通过（338.93 kB JS，gzip 95.97 kB）；本地启动后端 `/api/health`、采购/销售/质量/资金新接口 HTTP 冒烟通过。MySQL 8.0 实机未验证（环境无 MySQL/Docker），维持补充验收项。
- **发布方式**：本地演示环境更新；版本号 0.5.0，提交附 `v0.5.0` 标签并推送 `origin/master` 与标签。
- **边界**：不含仓储执行/拣配发运、工序检验、返工/退供应商处置单、税务引擎、多币种/多账簿、审批流/权限审计、法定报表；预收/预付按订单自动核销与现金折扣自动计算未实现（由用户指定明细、折让金额与未分配金额）；ATP 为汇总可用量而非逐单分配；信用不含外部征信与担保。其余按 `review-response.md` 归属 v0.6.0/v0.7.0。

## 2026-12-31 | 文档增补 | 财务零基础业财知识图谱

- 面向财务基础薄弱的产品经理扩展离线 HTML：补充会计等式、借贷方向、科目与总账/子账关系、科目示例和勾稽控制。
- 增加采购收货到付款、销售出库开票回款、预付费用摊销、分次收款、库存盘亏、凭证冲销、生产成本及差异等分步案例；解释成本中心分摊和库存→WIP→产成品→销售成本流转。
- 更新文档版本及 MRP/QM 实现边界说明，使其对应 v0.4.0 演示能力。
- 验证：检查 HTML 章节锚点、案例结构、版本文字和页面脚本；未运行应用测试（本次为文档变更）。

## 2026-12-31 | v0.4.1 | v0.4.0 评审修复：MRP 可行性/批量/firm 展开、销售交期、检验样本与 MySQL 测试入口

- **变更摘要**：
  - **MRP 可行性（评审 #1）**：新增 `mrp_proposals.feasible_flag`；下达日早于计划期起始日的建议标为不可行，不计入 `planned_receipt`/`projected_available`、不展开 BOM，保留未满足缺口与 `RELEASE_DATE_BEFORE_HORIZON` 例外；同一不可行缺口不逐日重复，可行日自动覆盖积压；不可行建议禁止 `firm`/`convert`（`PROPOSAL_INFEASIBLE`），前端提示不可行。
  - **销售交期（评审 #2）**：`sales_order_lines` 新增 `requested_date`/`confirmed_date`，销售订单接口按行校验（确认日不得早于请求日）；MRP 需求日期取 `COALESCE(confirmed_date, requested_date, order_date)`；销售订单页支持录入两日期并显示交货日期列。
  - **批量策略（评审 #3）**：明确优先级 固定批量 > 最小订货量 > 倍数 > 最大批量；固定批量按固定数量拆单（250/固定100 → 3×100），最大量始终限制每张建议，倍数与最大量冲突时最大量优先；主数据校验拒绝倍数>最大量、最小量>最大量；补齐组合边界单测与界面说明。
  - **Firm 计划生产订单组件展开（评审 #4）**：已确认的 `PLANNED_ORDER` 建议在后续 MRP 中既作成品供应，又按 BOM 展开组件相关需求（`DEPENDENT_DEMAND` / `MRP_FIRM_PROPOSAL`），并补测试。
  - **检验样本管理（评审 #5）**：`inspection_results` 新增 `sample_no`；按特性×样本录入/复测并保留历史；全部样本齐全才进入 `UD_PENDING` 并可决策（否则 `INSPECTION_RESULTS_INCOMPLETE`），任一样本最新结果 FAIL 即归属特性/批次不合格并禁止接受；前端按样本逐行录入并显示样本进度。
  - **MySQL 测试入口（评审 #14）**：新增 `src/backend/test/mysql.integration.test.js`（默认跳过）与 `npm run test:mysql`，覆盖迁移、质检样本、销售交期、MRP 与试算平衡；当前环境无 MySQL/Docker，实机执行仍标记为未验证的补充验收项。
  - **范围决策（评审 #6–#13）**：新增 `doc/prd/erp-complete/review-response.md`，逐项给出归属版本（v0.5.0 履约与质量闭环：QM 深化/NCR 关闭 CAPA/真实采购发票三单匹配/销售 ATP 信用退货贷项；v0.6.0 仓储执行与生产现场、计划深化；v0.7.0 财务资金深化、平台治理、MRP 预测时界）；未宣称这些能力已完成。
- **架构及数据**：追加 V004（`sales_order_lines.requested_date/confirmed_date`、`inspection_results.sample_no`、`mrp_proposals.feasible_flag`），不改写 V001–V003；生成器开始仅输出 V004 迁移并保留历史迁移不变；更新 Vite 前端质量管理/MRP/销售订单页面。
- **测试结果**：后端 SQLite 测试 24 项通过（新增批量边界/主数据校验、不可行缺口、销售交期、firm 组件展开、多样本检验及迁移列校验），MySQL 集成测试默认跳过；Vite 生产构建通过。MySQL 8.0 实机未验证。
- **发布方式**：本地演示环境更新；版本号 0.4.1，提交附 `v0.4.1` 标签。
- **边界**：同 v0.4.0；评审 #6–#13 为后续版本路线项，不在本补丁版本内。

## 2026-12-31 | v0.4.0 | 质量管理（QM）与 MRP 计划闭环（本地演示）

- **变更摘要**：
  - **QM**：新增检验计划与检验特性（上下限/样本量）、收货与生产完工自动触发检验批、质检库存与冻结库存三状态模型、检验结果录入与合格/不合格判定、使用决策（接受放行 → 可用；拒收 → 冻结并生成不合格报告；报废 → 扣减库存、生成 NCR 并过账 `QUALITY_SCRAP` 借 5303 质量报废损失 / 贷 1405 库存商品）、不合格报告查询与前端“质量管理”页。
  - **MRP**：新增计划独立需求（PIR）、按日时间分桶净需求计算、BOM 逐层展开与循环检测、提前期倒排、批量策略（固定/最小/倍数/最大）、例外消息（`BOM_MISSING`/`BOM_COMPONENT_INACTIVE`/`RELEASE_DATE_BEFORE_HORIZON`/`LOT_SPLIT`）、firm/unfirm、输入快照 SHA-256 哈希、不可变运行记录、建议失效（旧 `PROPOSED` 置 `OBSOLETE`）、时间桶轨迹与元素快照、前端“计划 / MRP”页。
  - **采购申请**：新增手工请购与 MRP 采购建议转单（幂等），整单转采购订单（`expected_date=required_date`），前端“采购申请”页。
  - 打通 MRP 建议 → 采购申请 → 采购订单 与 MRP 建议 → 生产订单 的闭环；库存查询/界面展示可用、质检中、冻结数量与价值。
- **架构及数据**：追加 V003（`schema/tables.js` + 生成器），不改写 V001/V002；`columnAdditions` 描述旧表 ALTER；新增质量、MRP、采购申请相关表与索引，新增科目 `5303`、`QUALITY_SCRAP` 映射与凭证类型 `QS`；补全物料采购/MRP/检验默认值（`FG-UNIT` 设为自制、`RM-ALU` 提前期 2 天）。Vite 前端新增质量管理、计划/MRP、采购申请导航与页面，物料/库存页面适配新字段；构建产物 `dist` 由后端在 `http://127.0.0.1:3001` 静态托管。
- **文档**：新增 `doc/prd/qm`、`doc/prd/mrp`、`doc/prd/procurement` 的 PRD/验收/设计说明；更新 README 功能范围、启动方式与文档链接。
- **测试结果**：后端 19 项 SQLite 集成测试通过（含迁移 V001→V003 兼容、库存三状态与隔离、收货/完工检验、拒绝接受与报废记账、MRP 时段净算/BOM 展开/批量/安全库存/例外/firm 保护/转单幂等与闭环）；Vite 生产构建通过；启动后端验证 `/api/health`、根路径前端页面 HTTP 200 及质量/MRP/采购申请接口返回正常，本地演示库已升级至 V003。MySQL 实际运行未验证（环境未提供 MySQL 服务）。
- **发布方式**：更新本地演示环境（SQLite + 构建后的前端由后端托管）；本提交附 `v0.4.0` Git 标签并推送远端 `origin/master`（按用户指令发布上线并推送 Git）。
- **边界**：单组织/账簿/人民币、免税；抽样方案/AQL、质量成本、批次序列号、CAPA、产能计划、预测消耗、审批流、权限审计与法定报表未覆盖；MRP 安全库存为物料级、未指定仓库时仅首个启用仓库补货。

## 2026-12-30 | v0.3.0 | FI/CO 业财与月结扩展（本地演示）

- **变更摘要**：扩展为可追溯的 FI/CO 工作流：自动凭证与总账期间余额、科目明细/试算、应收应付开放项目和清账；采购分批收货/发票匹配，销售分批交货/开票；工作中心与生产报工成本、生产订单成本分析、成本中心分摊、WIP 和生产差异月结。
- **架构及数据**：追加 V002，不改写 V001；现有 SQLite 数据库升级保留业务记录，并为历史凭证回填总账期间余额、历史生产订单补建成本对象。新增 FI/CO PRD、逻辑架构及验收文档。
- **测试结果**：后端 9 项 SQLite 集成测试通过（含迁移兼容、采购发票收货数量控制、客户收款清账、月结试算）；Vite 生产构建通过。MySQL 实际运行未验证（环境未提供 MySQL 服务）。
- **发布方式**：更新本地演示环境；本提交拟附 `v0.3.0` Git 标签，不推送远端。
- **边界**：单组织/账簿/人民币、免税；当前应付差额、税务、冲销与重开期间、SAP 完整活动分配和正式法定报表未覆盖。
- **知识图谱补充**：新增独立离线 HTML，详解 FI/CO 架构、自动凭证、成本归集、应收应付、采购/销售、生产、MRP 运行和月结勾稽；包含交互对象图、示例分录、SAP 官方概念参考及 MVP 能力边界；本轮补上手机端纵向关系图、横向导航和表格卡片展示。
- **完整 ERP 规格**：新增整体详细 PRD 与产品/技术架构说明，覆盖 FI/CO、主数据、采购、销售、仓储、质量、生产、MRP、银行资金、权限审计和报表；每个领域说明业务规则、状态、过账/库存影响、异常、接口、非功能要求和验收条件，并附供其他开发模型执行的分阶段协作约束。

## 2026-12-30 | 待确认（未发布）| 竞品分析：业财一体化实现机制

- **变更摘要**：按标准开发流程 §4 步骤 0 完成联网竞品分析。检索 SAP S/4HANA、Oracle EBS R12、金蝶云星空/苍穹、用友 NC Cloud/BIP 四家官方技术文档与案例，产出详尽竞品报告，重点拆解"业务发生 → 财务凭证"的具体实现：科目确定机制、过账时点、子账/总账集成、事务一致性、成本对象与多维盈利分析、追溯与对账，并给出对 ERP agent 的架构建议与验收口径。
- **影响文件/目录**：
  - 竞品报告：`\doc\jpfx\业财一体化竞品分析报告.md`、`\doc\jpfx\业财一体化竞品分析报告_wb.html`（带左侧导航的单文件 HTML）
  - 变更历史：`\doc\history\CHANGELOG.md`（本文件）
- **数据库变更**：无。
- **字典变更**：无。
- **测试结果**：不适用（本次为资料分析与文档交付，无代码、无接口、无数据库脚本）。
- **待确认事项**：
  1. 是否采纳"事务内同步记账 + 规则外置 + 单一事实来源"混合架构；
  2. 组织架构深度（单组织/多账簿/多利润中心）；
  3. 会计准则与币种范围；
  4. 成本核算深度（标准成本、实际成本差异、月结还原）；
  5. 智能体是否允许触发过账写操作。
- **备注**：未执行 Git 提交；未产生版本号（按 §10.2 仅在提交时分配版本）。

## 2026-12-30 | 待确认（未发布）| 竞品分析校核与产品框架补充

- **变更摘要**：复核 SAP S/4HANA、Oracle EBS R12 与金蝶自动凭证关键机制，修正将产品简单划分为事务内/事务外、将 ACDOCA 描述为所有会计数据唯一物理表、将 Oracle SLA 一概描述为默认非实时等过度概括；补充版本/配置差异和校核边界。新增 ERP agent 产品框架，覆盖能力地图、逻辑架构、采购/销售/生产闭环、会计事件与规则、关键页面、逻辑对象、分阶段路线和验收指标。
- **影响文件/目录**：
  - `doc/jpfx/业财一体化竞品分析报告.md`、`doc/jpfx/业财一体化竞品分析报告_wb.html`
  - `doc/jpfx/ERP agent产品框架设计方案.md`
  - `doc/history/CHANGELOG.md`
- **数据库变更**：无。
- **字典变更**：无。
- **测试结果**：不适用（文档校核与方案设计；未执行代码测试）。
- **待确认事项**：行业优先级、成本与收入确认政策、组织/账簿/币种范围、审核过账权限，以及 Agent 可执行写操作的边界。
- **备注**：未执行 Git 提交；未产生版本号（按 `agent.md` §10.2 仅在提交时分配版本）。



## 2026-12-30 | v0.2.0 | ERP agent MVP（本地演示）

- **变更摘要**：新增 React/Vite 业务工作台和 Node.js API；覆盖物料/客户/供应商/仓库/BOM 主数据、采购订单收货、销售订单发货并确认收入、生产订单领料/完工、库存盘盈盘亏、凭证与业财追溯。业务库存和凭证在同一数据库事务中提交，使用移动加权平均成本与整单执行流程。
- **影响文件/目录**：`src/backend`、`src/frontend`、`src/database`、`doc/prd/mvp`、`README.md`、`.env.example`、`.gitignore`、根/后端/前端 `package.json` 与锁文件、`scripts/version-bump.js`。
- **数据库变更**：新增 MVP 核心表与 SQLite/MySQL 初始化、V001 迁移、字典和演示数据；本地默认 SQLite。
- **字典变更**：新增物料类型、单据状态、会计事件状态和库存事件类型。
- **测试结果**：后端 6 项 SQLite 业务集成测试通过（采购、销售、生产、缺货回滚、映射缺失回滚、盘亏移动平均成本）；React/Vite `npm run build` 通过；SQLite 空库初始化与演示种子通过。MySQL 8.0 实际执行未验证（本环境未检测到 MySQL/Docker 服务）。本地后台服务验证通过：API health 返回 ok、dashboard 与主数据接口返回正常、React 首页 HTTP 200。
- **待确认事项**：MVP 按单用户本地演示、单法人/单账簿/人民币、整单收发货设计；无登录权限，不应部署到公网。后续需按正式财务政策复核销售确认时点、暂估和成本方法。
- **备注**：用户已授权 Git 提交及本地演示发布；未推送远端。
