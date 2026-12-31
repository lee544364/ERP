# MRP 计划产品需求

## 目标

在 v0.3.0 业财一体化与 QM 基础上补齐制造资源计划（MRP）核心：以时间分桶净需求计算为主干，整合销售未发货需求、计划独立需求（PIR）、开放生产订单组件需求与可用库存、在途采购、未完工生产订单、已确认建议等供应，按 BOM 逐层展开产生组件相关需求，按提前期倒排建议下达日期，输出可确认、可转单的采购建议与计划生产订单，形成“建议 → 采购申请 → 采购订单”和“建议 → 生产订单”的闭环。

## 范围

- **计划独立需求（PIR）**：按物料、仓库、数量、需求日期创建与取消；状态 `OPEN` / `CANCELLED`；作为 MRP 独立需求来源。
- **MRP 运行**：指定计划期天数（默认 30 天，1–365）、可选仓库范围与开始日期（默认当天）。每次运行生成不可变运行记录（编号 `MRP-`），保存输入快照 SHA-256 哈希、算法版本 `MRP-1.0`、计划期、状态与汇总摘要。
- **输入元素**：每类需求/供应/排除项写入 `mrp_elements` 快照，记录数量、日期、来源与是否纳入（如质检库存、冻结库存列入快照但不参与净算）。销售需求日期取行级 **确认交货日 → 请求交货日 → 订单日期**（销售订单行支持 `requested_date`、`confirmed_date`）。
- **净需求计算**：按仓库 × 物料逐日推进；每日可用量 = 上日预计可用 + 当日计划供应；净缺口 = max(0, 当日需求 + 安全库存 − 当日可用)；存在缺口时按批量策略计算计划入库并回写预计可用。逐日轨迹写入 `mrp_bucket_traces`。
- **批量策略**：优先级为 **固定批量 > 最小订货量 > 订货批量倍数 > 最大批量**。固定批量按固定数量拆单（需求 250、固定 100 → 3 张 100），忽略最小/倍数/最大；否则总量先取 `max(缺口, 最小订货量)` 再按倍数向上取整；最大批量限制每张建议数量，倍数与最大量冲突时最大量优先（兼容时每张取不超过最大量的最大倍数）。物料主数据校验拒绝倍数大于最大量、最小量大于最大量。相关物料字段：`procurement_type`、`lead_time_days`、`safety_stock`、`min_order_qty`、`order_multiple`、`fixed_order_qty`、`max_order_qty`。
- **BOM 展开**：自制物料（`MAKE`）产生计划生产订单建议，并按 BOM 用量生成下层组件相关需求，在同一运行内由低层级继续净算；支持拓扑分层与循环检测，存在 BOM 循环时拒绝运行。已确认冻结（`FIRMED`）的计划生产订单建议在后续运行中仍作为成品供应，并继续按 BOM 展开组件相关需求。
- **提前期倒排与可行性**：建议下达日 = 需求日 − 物料提前期；下达日早于计划期起始日时建议标记 `feasible_flag=0` 及例外 `RELEASE_DATE_BEFORE_HORIZON`。**不可行建议不计入预计可用量**（`planned_receipt=0`、`projected_available` 保留缺口，不展开组件需求），同一不可行缺口在后续日期不重复生成，当到达可行下达日时自动按完整缺口重新计划；不可行建议禁止 `firm` 与 `convert`。
- **例外消息**：`BOM_MISSING`（计划生产订单缺 BOM）、`BOM_COMPONENT_INACTIVE`（BOM 组件停用/不存在）、`RELEASE_DATE_BEFORE_HORIZON`、`LOT_SPLIT`（批量拆分），以及元素级原因 `QUALITY_STOCK_EXCLUDED`、`BLOCKED_STOCK_EXCLUDED`、`PAST_DUE_CLAMPED_TO_HORIZON`、`COMPONENT_DATE_CLAMPED_TO_HORIZON`。
- **建议生命周期**：`PROPOSED`（新建议）→ `FIRMED`（计划员确认冻结，下次运行作为供应参与）→ `CONVERTED`（转单）；取消确认回到 `PROPOSED`；上次运行的未确认建议在新运行完成后置为 `OBSOLETE`；已确认与已转换建议保留。建议保存可行性标记 `feasible_flag`（1 可行 / 0 不可行）。
- **转单**：
  - 采购建议（`PURCHASE_REQUISITION`）转换为采购申请（`PR-`），记录来源运行/建议引用；重复转换幂等返回已转换单据。
  - 计划生产订单建议（`PLANNED_ORDER`）转换为生产订单，带完工日期（= 建议到货日）与数量。
- **前端页面**：新增“计划 / MRP”页：指标卡、运行 MRP 表单、新建 PIR 表单、运行历史、PIR 列表、运行详情（建议表含确认/取消确认/转单操作、非零时间桶轨迹）。
- **采购申请页面**：新增“采购申请”页，支持手工请购、查看 MRP 来源、选择供应商后整单转采购订单。

## 关键规则

1. MRP 只生成建议，不直接写库存、不直接过账或创建订单；只有计划员确认转单后才生成下游单据。
1a. 不可行（下达日早于计划期）的建议只是例外记录：不计入供应、不可确认/转单，待日期推进到可行时重新计划并生成可行建议。
2. 只有可用库存参与净算；质检库存与冻结库存不参与，但在元素快照中留痕（`included_flag=0` 与排除原因）。
3. 所有日期早于计划期起始日的需求/供应统一截断到起始日（`PAST_DUE_CLAMPED_TO_HORIZON`），晚于计划期末的需求/供应本次忽略。
4. 开放生产订单（`OPEN`/`IN_PROGRESS`）未完工数量作为产出物供应；未领料数量 × BOM 用量作为组件相关需求，防止重复计划。
5. 采购订单未收货数量按 `expected_date`（缺省订单日期）作为供应；生产订单未完工数量按 `due_date`（缺省订单日期）作为供应。
6. 安全库存按物料级配置，作为需求附加项（需求 + 安全库存 − 可用）；未指定仓库且物料无其他活动时，仅首个启用仓库补货，避免跨仓库重复。
7. 计划员确认（firm）的建议在下次运行中按到货日作为供应；已确认的计划生产订单建议同时按 BOM 展开组件相关需求，避免只锁成品而漏算原料；同一运行内新建议默认 `PROPOSED`。
8. 转换操作幂等：建议或采购申请已转换时再次请求返回既有单据标识而不重复创建。
9. 所有 MRP 写入在单一数据库事务中完成；BOM 循环、仓库/物料不存在等错误整笔回滚。

## 不在本版本范围

产能计划（CRP）与工作中心负荷、多级计划策略（MTO/MTS/计划边际码）、预测消耗、再订货点与安全库存动态计算、批次/Lot size 的成本优化、计划模拟/多方案对比、计划员批量确认、供应商货源清单与配额、收货日历与运输提前期、跨工厂调拨计划、与 APS 排程集成。

## v0.6.0 扩展（2026-12-31）

- 工厂日历（非工作日跳过并记录 `calendarAdjustedCount`）；需求预测与销售订单窗口冲减（剩余预测进入计划）；调拨供应建议（`source_warehouse_id` 来源仓）与转两步调拨单；时界冻结（`INSIDE_TIME_FENCE`）；模拟运行不落库；运行方案对比。
- 边界：能力计划仅为粗能力负荷查询（`getCapacityLoad`），无有限产能排程求解；调拨供应为单来源仓，无多来源优先级/运输提前期；预测消耗策略固定按窗口就近冲减；时界为期间级而非物料级。详见 `doc/prd/v0.6.0/prd.md` §1.5、§6。

## v0.7.0 扩展（2026-12-31）

- **有限产能顺延（CRP）**：`runMrp({ finiteCapacity: true })` 对计划生产订单按工作中心路由单件工时 × 数量与工作中心日产能（`daily_capacity_minutes`，默认 480）顺延 `release_date/receipt_date`，标记 `CAPACITY_DELAYED` 例外与 `capacityDelayedCount`，`mrp_runs.finite_capacity` 落库；另提供工序级前推排程 `scheduleProductionOperations`（`production-advanced.js`）写回工序排程日期并统计延期订单。
- **多来源调拨与运输提前期**：`item_sources`（物料/需求仓库/来源仓库/优先级/运输提前期工作日，重复 409 `ITEM_SOURCE_EXISTS`）；MRP 按优先级（1 最高）选来源仓生成 `STOCK_TRANSFER` 建议，下达日按运输提前期工作日回推，来源仓产生 `STOCK_TRANSFER_DEMAND`；无来源配置时回退单仓采购/生产。
- **预测消耗策略与多版本预测**：`runMrp` 支持 `forecastConsumptionStrategy`（`NEAREST/FORWARD/BACKWARD`，非法 400）与 `forecastVersion`（仅消耗指定版本预测），`mrp_runs` 落库 `forecast_consumption_strategy/forecast_version`；`createDemandForecast` 支持 `forecastVersion`（默认 `BASELINE`），`listDemandForecasts` 支持按状态与版本过滤。
- **物料级时界**：`items.time_fence_days`（>0 覆盖运行级 `timeFenceDays`），时界内冻结计 `INSIDE_TIME_FENCE`，时界外再形成提案。
- 测试：`mrp-v070.test.js`（4 项）、`server-v070.test.js`（路由参数透传）通过；MySQL 集成测试覆盖。仍未实现：CRP 优化求解/能力均衡、调拨批量与多级调拨链、按物料差异化预测冲减窗口与准确度分析、物料组时界与自动 firm 队列。详见 `doc/prd/v0.7.0/prd.md` §6。

## v0.8.0 扩展（2026-12-31）

- **物料组时界**：`item_groups`（`createItemGroup/listItemGroups`，`POST/GET /api/mrp/item-groups`）；`runMrp` 时界优先级 物料级 > 物料组 > 运行级。
- **按物料预测消耗窗口**：`items.forecast_consumption_days` 按物料覆盖运行级消耗窗口。
- **调拨批量、来源可用量约束与多级调拨链**：`item_sources.min_transfer_quantity/transfer_multiple` 取整；计划外来源仓按可用库存截断，不足回退本仓；`STOCK_TRANSFER_DEMAND` 递归生成上游调拨。
- **自动 firm 与能力均衡**：`runMrp({autoFirmDays, levelCapacity})` 阈值内可行提案自动 `FIRMED`（`autoFirmedCount`）、按 horizon 剩余产能最大工作日分配工时（`leveledProposalCount`）。
- **预测准确度与 what-if**：`getForecastAccuracy` 按物料月度 MAPE/偏差/准确率；`runWhatIfScenarios`（≤10 情景 simulate 对比，`POST /api/mrp/what-if`）。
- 测试：`v080-mrp.test.js`（3 项）、`v080-server.test.js` 通过；MySQL 集成测试覆盖。仍未实现：调拨运输能力约束与在途分桶、多级调拨优先级冲突消解、计划队列自动重排、能力均衡优先级权重与工序级联动、预测版本对比、what-if 差异明细与敏感性分析。详见 `doc/prd/v0.8.0/prd.md` §6。

## v0.8.1 扩展（2026-12-31）

- **调拨在途与运输能力**：`item_sources` 增加 `transfer_transit_days`（在途天数）与 `max_transfer_per_day`（每日最大调拨量），非法 400 `INVALID_TRANSIT_DAYS`/`INVALID_MAX_TRANSFER_PER_DAY`；`runMrp` 下达日按 `transport_lead_time_days + transfer_transit_days` 回推；超过每日上限的调拨按日拆分多桶（后续批次计入对应日期供给桶），统计 `transferSplitCount/inTransitTransferCount`。
- **多来源优先级冲突消解**：按优先级顺序扣减各来源仓未预留库存，不足回退下一来源或本仓采购/生产，统计 `transferPriorityConflictCount`；建议记录 `priority`（`itemPriorities`）。
- **自动 firm 队列重排**：`autoFirmDays` 自动置 `FIRMED` 后，按 `receipt_date, release_date, id` 重排 `queue_seq=1..n`，统计 `autoFirmedCount/refirmedCount`。
- **能力均衡优先级权重**：`runMrp({levelCapacity, capacityPriorityWeight, itemPriorities})` 按 `priority × capacityPriorityWeight` 降序分配工时，统计 `priorityWeightedCount`。
- **预测版本对比与分组织分析**：`getForecastAccuracy` 增加 `byVersion`（各预测版本对同一实际销量的 MAPE/偏差/准确率，按 MAPE 升序）与 `byOrgUnit`（按销售订单 `org_unit_id` 的订单数与实际需求）。
- **组织范围需求**：`runMrp({scopeOrgUnitIds})` 仅纳入指定组织单元的销售订单需求。
- **what-if 差异明细与敏感性**：`runWhatIfScenarios` 返回 `baseline`、每个情景 `deltas` 与 `differenceDetails{added, removed, changed}`（按物料/仓库/类型/收料日/来源仓聚合，各最多 100 条），顶层 `sensitivity[]` 按覆盖参数聚合 `scenarioCount/values/totalProposalDelta/totalQuantityDelta/maxAbsQuantityDelta/averageProposalDelta/averageQuantityDelta`。
- 测试：`v081-mrp.test.js`（3 项）、`v081-server.test.js` 通过；MySQL 集成测试覆盖。仍未实现：车辆/运力总量与拼载约束、多级调拨全局优化与跨链合并、自动 firm 队列产能/齐套约束优化、能力均衡与工序级排程联动、预测版本切换审计与发布流程、what-if 多因素交互/回归敏感性。详见 `doc/prd/v0.8.1/prd.md` §6。

## v0.8.3 扩展（2026-12-31）

- **工单管理**（生产执行）：在生产管理下新增工单菜单与完整状态机（待下达→已下达→执行中→暂停/待质检→完工待结算→已结案，取消/拒绝/短关独立状态且需原因）。工单从生产订单生成（BOM/工艺路线版本快照固化，重复生成 409），支持批次拆分父子工单与返工子工单；齐套检查（物料缺口与预计可用日期、工作中心产能、上游审批、检验计划）通过才可下达，强制下达需理由并审计；工序派工带前道约束；报工数量勾稽（合格+废品+返工+在制=投入）、超计划拦截、幂等键防重、人工/制费凭证与末道工序反冲领料；检验批与返工/报废/让步/退回处置；部分完工入库与结案阻塞项检查、差异结转（凭证类型 WV）。详见 `doc/prd/v0.8.3/prd.md`。
- 测试：`v082-workorder-*.test.js`（共 16 项）与 `v082-workorder-server.test.js` 通过；MySQL 集成测试覆盖工单全流程。仍未实现：并行工序配置入口与有限产能排程联动、批次级追溯、结案差异分项结转、工单级 ORG 过滤与审批接入。
