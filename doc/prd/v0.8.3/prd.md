# PRD v0.8.3 — 工单管理（生产执行以工单为中心）

> 版本：v0.8.3（迁移 V011）
> 日期：2026-12-31
> 上游需求：《工单管理迭代需求》迭代一至五 + 菜单/权限/页面要求
> 定位：在生产管理下新增独立"工单管理"菜单，把现场可执行任务、工序状态与实际产出从生产订单中分离——**生产订单负责制造需求、BOM 和成本对象；工单负责现场可执行任务、工序状态和实际产出**。工单默认与生产订单一一映射（来源 `PRODUCTION_ORDER`），并支持按批次拆分（父子工单）与返工子工单（来源 `REWORK`），映射关系在数据模型（`work_orders.production_order_id / parent_work_order_id / source_type`）与界面（详情页来源与父子关系）中明确展示。

## 1. 菜单与页面

生产管理下的工单菜单（不与采购/销售订单混排）：

- **生产计划与订单**（原"生产订单"更名）：制造需求、BOM、成本对象与审批。
- **工单工作台**：待下达、缺料预警、待报工、待质检、待结算任务与下一步操作入口；从生产订单生成工单。
- **工单台账**：按工单号、物料、生产订单、工作中心（工序所在）、计划日期、负责人、状态筛选；显示计划量、已报工量、合格量、废品量、待执行工序、欠料状态和成本状态；点击行进入详情。
- **工单执行**：工序开始/暂停/恢复/报工（数量勾稽 + 幂等键）、领料/退料、完工入库（部分完工）、工单状态动作（下达/暂停/质量暂停/短关/取消等）。
- **工序派工**：按工艺路线把工序派到机台与责任人；前道未完成不能派工后道。
- **工单质量与处置**：创建检验批；返工/报废/让步接收/退回处置，处置人与原因留痕。
- **工单成本与结案**：成本分项归集、结案阻塞项清单、结案差异结转。

页面均使用统一业务名称，不再出现"深化/深化 II"等版本化命名（本轮已将残留的"MRP 深化""生产深化""平台治理 IV""MRP 深化 IV""企业管理深化""业财深化 II"全部改为业务名称）。页面显示工单当前状态、下一步可执行动作（由服务端状态机返回，不依赖前端按钮）、齐套阻塞原因与关联来源单据。

## 2. 工单状态机（服务端强制）

```
RELEASE_PENDING（待下达）→ RELEASED（已下达）→ IN_PROGRESS（执行中）→ PAUSED（暂停）/ QUALITY_HOLD（待质检）→ PENDING_SETTLE（完工待结算）→ CLOSED（已结案）
终态独立状态与原因：CANCELLED（取消，需原因）、REJECTED（拒绝，需原因）、SHORT_CLOSED（短关，需原因）
```

转换规则在 `work-order.js` 的 `TRANSITIONS` 中定义，`transitionWorkOrder` 服务端校验（非法转换 409 `WORK_ORDER_INVALID_TRANSITION` 并返回当前允许动作），每次转换写入 `work_order_status_logs`（动作、操作者、原因、检查结果、强制标志）。取消/拒绝/短关必须填写原因（400 `ACTION_REASON_REQUIRED`）。

各状态下可执行动作与权限（服务端 `assertWorkOrderPermission` 强制，`requiredPermissionFor` 路由层再拦截）：

| 动作 | 权限 |
| --- | --- |
| 查看 | `production:read` |
| 生成 / 拆分工单 | `production:write` |
| 下达（含强制下达） | `production:release` |
| 派工、开始/暂停/恢复、报工、领退料、完工入库、状态动作 | `production:execute` |
| 检验批、质量处置 | `production:quality` |
| 结案 | `production:close` |

## 3. 迭代落地

### 迭代一：工单工作台与工单台账

- `createWorkOrderFromProductionOrder(productionOrderId, { plannedQuantity?, ownerName?, plannedStartDate?, plannedEndDate?, backflushItemIds? })`：从生产订单生成工单，生成时固化 BOM 与工艺路线版本快照（`bom_snapshot/routing_snapshot`，含物料、需求数量、工序、工时），后续主数据变更不改写已下达工单；同一生产订单存在未取消工单时 409 `WORK_ORDER_ALREADY_EXISTS`（取消/拒绝后可重新生成）。
- `splitWorkOrder(id, { quantity })`：按批次拆分，保留父子关系（`parent_work_order_id`），拆分数量必须小于计划量（409 `SPLIT_OVER_QUANTITY`）。
- `listWorkOrders(filters)`：支持工单号（模糊）、物料、生产订单、工作中心、计划日期区间、负责人、状态（逗号分隔多值）；返回计划量、已报工量、合格量、废品量、返工量、已入库量、待执行工序、欠料计数与成本状态。
- `getWorkOrderDetail(id)`：来源生产订单/父工单、子工单、物料与数量、工序（含派工与报工汇总）、物料需求快照、检验批、处置、报工记录、领退料记录、状态日志、成本汇总、齐套检查结果、下一步动作。
- `getWorkOrderWorkbench()`：状态计数、待下达、待报工（有 READY/IN_PROGRESS/PAUSED 工序）、缺料预警（物料级缺口）、待质检（`WORK_ORDER` 检验批 RESULTS_PENDING/UD_PENDING）、待结算清单。

### 迭代二：工单生成、齐套检查与下达

- `workOrderReadiness(id)` 齐套检查项：BOM/工艺路线快照有效；数量、日期区间合法；物料齐套（逐物料给出缺口数量与预计可用日期，按物料采购提前期推算）；工作中心存在且启用、产能在计划范围内（超出给出需要/可用分钟）；来源生产订单审批通过（PENDING/REJECTED 拦截）；检验要求物料存在有效检验计划。
- `releaseWorkOrder(id, { force?, reason? })`：齐套通过才可下达；未通过 409 `WORK_ORDER_NOT_READY` 并返回 `blockers`；强制下达必须填写理由（400 `RELEASE_REASON_REQUIRED`），记录操作者、时间与检查结果（`work_order_status_logs.force_flag=1` + `check_result`）。下达时按快照生成 `work_order_operations`（工序号、工作中心、计划分钟、是否检验）。

### 迭代三：工序派工与现场执行

- `dispatchOperation(opId, { machineNo?, shiftCode?, assignee? })`：仅 PENDING/READY 可派工；前道工序未完成 409 `OPERATION_PREDECESSOR_INCOMPLETE`。
- `changeOperationStatus(opId, start|pause|resume)`：非法转换 409 `OPERATION_INVALID_TRANSITION`；首次开始/报工把工单从 RELEASED 推进到 IN_PROGRESS。
- `reportOperation(opId, { inputQuantity?, qualifiedQuantity, scrapQuantity?, reworkQuantity?, wipQuantity?, laborMinutes?, machineMinutes?, downtimeCode?, downtimeMinutes?, note?, idempotencyKey?, reportDate? })`：
  - 数量规则：`合格 + 废品 + 返工 + 在制 = 投入`（400 `REPORT_QUANTITY_MISMATCH`）；数量非负（400 `INVALID_QUANTITY`）。
  - 超量拦截：累计（合格+废品+返工+在制）超过工单计划量 409 `REPORT_OVER_PLAN`；已完成工序 409 `OPERATION_ALREADY_COMPLETED`；未派工 409 `OPERATION_NOT_DISPATCHED`。
  - 幂等：`idempotencyKey` 唯一索引；重复提交返回原报工结果（`duplicate:true`），不重复扣料、不重复记账。
  - 成本：人工 = 人工分钟 × 工作中心费率、制费 = 设备分钟 × 费率，凭证 借 5002 / 贷 5201 + 6201（`PRODUCTION_ACTIVITY`，维度含 WORK_ORDER 与 COST_CENTER）；停机原因与时长留痕。
  - 反冲领料：末道工序按累计合格量驱动 BOM 反冲（`backflush_item_ids`），库存不足 409 `INSUFFICIENT_STOCK`（事务回滚）。
- 领料/退料：`issueWorkOrderMaterial / returnWorkOrderMaterial`，净领料不得超过工单需求（409 `ISSUE_OVER_REQUIRED`）、退料不得超过已领未退（409 `RETURN_OVER_ISSUED`）、物料必须在工单需求中（400 `ITEM_NOT_IN_WORK_ORDER`）；领料凭证 借 5002 / 贷 1405（`PRODUCTION_ISSUE`），退料反向（`PRODUCTION_RETURN`）。
- 部分报工/分批完成：工序累计达标自动 COMPLETED，未达标保持 IN_PROGRESS 可继续报工。

### 迭代四：工单质量、返工和异常处理

- `createWorkOrderInspection(id, { quantity, operationId? })`：按物料有效检验计划创建检验批（来源 `WORK_ORDER`），不合格不得当作合格完工入库（入库可用量不含待检/不合格数量）。
- `decideWorkOrderDisposition(id, { dispositionType, quantity, reason, lotId?, operationId?, holdWorkOrder? })`：
  - `REWORK` 返工：生成子工单（来源 `REWORK`，父工单关联，BOM 快照按比例缩放），可重新下达/报工/检验；处置历史保留。
  - `SCRAP` 报废：按标准成本计入 `work_order_costs.scrap_cents`，从可入库量中扣减，不产生库存入库。
  - `CONCESSION` 让步接收：经批准的数量计入可入库量。
  - `RETURN` 退回：必须指定退回工序（400 `DISPOSITION_OPERATION_REQUIRED`），数量从可入库量扣减。
  - 原因必填（400 `DISPOSITION_REASON_REQUIRED`）、类型校验（400 `INVALID_DISPOSITION_TYPE`）、检验批归属校验（400 `LOT_NOT_IN_WORK_ORDER`）；`holdWorkOrder` 将工单置为 QUALITY_HOLD（报工被 409 `WORK_ORDER_QUALITY_HOLD` 拦截），`resolve` 恢复。

### 迭代五：完工入库、成本归集与工单结案

- `createWorkOrderReceipt(id, { quantity })`：允许部分完工入库（剩余数量留在执行中）；可入库量 = 末道工序累计合格 − 报废处置 − 退回处置 + 让步 − 已入库，超量 409 `RECEIPT_OVER_OUTPUT`；检验要求物料按质检库存入库；完工入库凭证 借 1405 / 贷 5002（`PRODUCTION_RECEIPT`，标准成本计价）；全部入库且工序完成时转入 PENDING_SETTLE。
- `settleWorkOrder(id)` 结案检查（409 `WORK_ORDER_CLOSE_BLOCKED` 返回阻塞项清单）：未完成工序（`OPERATIONS_INCOMPLETE`）、未完成检验批（`QUALITY_TASKS_OPEN`）、未清材料（净领料 < BOM 需求，逐物料缺口，`MATERIAL_SHORTFALL`）、未处理数量差异（计划 − 入库 − 报废 − 退回 − 返工 > 0，`QUANTITY_VARIANCE`）。
- 结案成本：材料（领退料净额）、人工/制造费用（报工费率）、返工（返工子工单成本）、报废（处置数量 × 标准成本）；`wip_cents`、`variance_cents`（以 5002 清零为准：差异 > 0 借 5002 / 贷 5101 冲回贷差，< 0 借 5101 / 贷 5002，凭证类型 `WV` `WORK_ORDER_VARIANCE`）；结案后状态 CLOSED，禁止报工/领退料/入库/检验/处置/重复结案（409 `WORK_ORDER_NOT_EXECUTABLE` / `WORK_ORDER_INVALID_STATUS`），修改需走冲销/重开（当前版本未提供自动冲销，见 §6）。

## 4. 数据模型（V011）

9 张新表：`work_orders`（含 `source_type/parent_work_order_id/bom_snapshot/routing_snapshot/release_force_flag/release_reason/short_close_reason/cancel_reason`）、`work_order_operations`（机台/班次/责任人/并行组/检验标记）、`work_order_components`、`work_order_reports`（`idempotency_key` 唯一）、`work_order_issues`、`work_order_status_logs`、`work_order_dispositions`、`work_order_receipts`、`work_order_costs`。
10 个索引（含唯一 `uniq_wo_reports_idem`、`uniq_wo_costs_wo`）；凭证类型 `WV 工单结转差异`；`db.js` 迁移白名单加入 `V011`；V001–V010 未改写。

## 5. 接口与测试

- 路由（`/api/work-orders*`，全部经 `requiredPermissionFor` 细分权限 + 模块内 `assertWorkOrderPermission` 二次校验）：`GET /api/work-orders/workbench`、`GET/POST /api/work-orders`、`GET /api/work-orders/:id`、`GET /api/work-orders/:id/readiness`、`POST /api/work-orders/:id/split|release|actions|material-issue|material-return|inspections|dispositions|receipts|close`、`GET /api/work-orders/:id/dispositions`、`POST /api/work-orders/:id/operations/:opId/dispatch|start|pause|resume|report`。
- 自动化测试（SQLite `npm test` 共 **155 项：154 通过、1 跳过（MySQL 集成默认跳过）、0 失败**）：
  - `v082-workorder-ledger.test.js`（3）：快照与来源追溯、重复生成拦截、台账筛选、状态机（拒绝/取消/短关需原因、暂停/恢复/质量暂停）、工作台聚合、父子拆分。
  - `v082-workorder-release.test.js`（3）：缺料/审批/质检计划/产能/日期阻塞项与预计可用日期、强制下达理由与审计、正常下达生成工序。
  - `v082-workorder-execution.test.js`（6）：派工顺序约束、开始/暂停/恢复、数量勾稽与超量拦截、幂等报工（不重复扣料/记账）、缺料反冲拦截、领退料越界拦截。
  - `v082-workorder-quality.test.js`（3）：检验批创建、四类处置与原因/类型/检验批校验、报废成本、返工子工单、让步入库、质量暂停阻塞报工。
  - `v082-workorder-close.test.js`（3）：部分完工路径、结案阻塞项清单、结案成本与 5002 科目按工单维度结平、结案后不可变性。
  - `v082-workorder-server.test.js`（1）：真实 HTTP 服务上权限分离（执行/质检/结案角色分别 403/放行）、全流程、幂等、工作台、结案后不可操作。
  - `migration.test.js`：V011 9 表/10 索引（2 唯一）/关键字段/凭证类型 WV 断言。
- MySQL 8.0 实机（本机 8.0.33，重建 `erp_agent_test`）：`npm run test:mysql` **1/1 通过（约 9.3s）**，含 V001–V011 迁移、V011 结构与种子断言、工单全流程（生成→齐套下达→派工→幂等报工反冲→完工入库→结案，材料成本 30×400 分勾稽）及全部历史回归，最终试算平衡。

## 6. 明确未实现边界（不得按已完成计）

- **排程与并行**：工序并行仅保留 `parallel_group` 数据字段与"同组可并行"校验，前端暂无并行组配置入口；无有限产能排程联动、无跨工作中心换型矩阵联动（沿用 v0.8.1 换型矩阵，仅作用于生产订单排程）。
- **报工**：多人/多设备同时报工以行级锁 + 乐观锁防并发覆盖，无班次级汇总视图；停机原因为编码 + 时长留痕，无停机原因字典与 OEE 分析；返工报工计入返工子工单成本，父工单返工成本为汇总值。
- **质量**：工单检验批为记录型（不驱动库存状态转移，质检库存在完工入库时落地）；检验结果录入/使用决策复用既有 QM 流程（来源 `PRODUCTION_OPERATION`/完工入库），未在工单页面内嵌结果录入；无批次/序列号级追溯。
- **成本**：结案差异按总成本与标准入库值差额结转（凭证类型 WV），未按材料/人工/制费分项结转差异；外协成本字段预留（`subcontract_cents`）但未与委外订单自动联动；无冲销/重开工单流程（结案后修改需手工反向）。
- **齐套与产能**：预计可用日期按物料提前期推算；产能检查为工作中心日历容量 × 到期天数近似，未接入班次/设备级排产。
- **其他**：工单暂未接入 `ORG` 单据级组织过滤与审批流（生产订单审批仍在上游拦截）；`SHORT_CLOSED` 不自动生成差异处置；多租户/备份/高可用仍未实现。
