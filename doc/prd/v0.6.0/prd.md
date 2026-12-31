# ERP agent v0.6.0 —— 仓储执行、生产现场、财务深化、平台治理与 MRP 深化

> 版本：v0.6.0（2026-12-31）
> 依据：`doc/prd/erp-complete/prd.md`、`architecture.md` 与 `doc/prd/erp-complete/review-response.md` 第六节路线项
> 原则：只声明本版本已实现并经自动化测试覆盖的能力；未完整实现的部分在“边界与未实现”中明确列出，不按已完成计。

## 1. 目标与范围

v0.6.0 一次性交付此前路线图中的 5 个主题（评审 #6、#10、#11、#12、#13）及其边界项。实现保持模块化单体架构：`db.query` / `db.transaction` 双数据库方言（SQLite `node:sqlite`、MySQL 8.0 `mysql2/promise`），数据库结构唯一真源 `src/database/schema/tables.js` → `src/database/generate.js` 生成双套 SQL；所有新增能力提供后端 HTTP 路由、Zod 校验与前端工作台页面。

### 1.1 仓储执行（评审 #6，边界项“批次/序列号”）
- 库位 `warehouse_locations`：按仓库维护存储/收货/发运/隔离库位，编码仓库内唯一。
- 任务 `warehouse_tasks`：上架（PUTAWAY）、拣货（PICK）、仓内移库（TRANSFER）任务；上架生成批次库存 `inventory_batches`，上架量不得超过可用库存；拣货按策略（`FEFO` / `FIFO`）从批次自动分配并扣减库存与批次数量。
- 波次 `warehouse_waves`：将多个 OPEN 拣货任务组成波次，释放后逐个完成，全部完成自动置 `COMPLETED`；非拣货任务入波返回 400 `INVALID_WAVE_TASK_TYPE`，已入波任务返回 409 `TASK_ALREADY_WAVED`。
- 两步调拨 `stock_transfers`：跨仓调拨支持 `CREATED → IN_TRANSIT → RECEIVED`；发货扣减调出仓库存并过账 `STOCK_TRANSFER_OUT`，收货增加调入仓库存并更新平均成本并过账 `STOCK_TRANSFER_IN`；同仓调拨 400 `INVALID_TRANSFER_WAREHOUSE`。
- 循环盘点 `cycle_counts`：创建时记录账面量，录入实盘量计算差异，过账生成 `ADJUSTMENT_IN` / `ADJUSTMENT_OUT` 凭证并调整库存；无差异过账不生成凭证；已过账不可重复录入/过账。
- 序列号 `stock_serials`：按物料全局唯一，状态 `IN_STOCK/SHIPPED/RETURNED/SCRAPPED`，注册与状态更新校验唯一性与枚举。

### 1.2 生产现场控制（评审 #10，边界项“工序检验”）
- 生产订单按产品工艺路线（`product_routings`）自动生成工序 `production_operations`（`ensureProductionOperations`），工序按 `sequence_no` 排序。
- 工序报工 `confirmOperation`：校验前置工序已完成（`OPERATION_SEQUENCE_VIOLATION`）、累计确认量不超过计划（`CONFIRMATION_OVER_PLAN`）、已完工不可再报（`OPERATION_ALREADY_COMPLETED`）；按工作中心人工/制造费率与报工工时（`laborMinutes`）归集人工与制造费用并过账；记录 `shift_code` 班次。
- 工序检验：工艺路线 `inspection_required=1` 的工序报工时生成 `PRODUCTION_OPERATION` 检验批并置 `INSPECTION_PENDING`，待检验期间禁止继续报工或完工（`OPERATION_INSPECTION_PENDING`）；质检接受后工序置 `COMPLETED` 并按计划/累计确认更新完成量；拒收/报废回退确认量、置 `REWORK` 并生成 NCR，可重新报工。
- 分批领退料 `production_material_issues`：按 BOM 需求量校验累计领料（`ISSUE_OVER_REQUIRED`），支持分批领料与退料（`RETURN_OVER_ISSUED`），重复物料行 400 `DUPLICATE_ISSUE_ITEM`，非 BOM 组件 400 `ITEM_NOT_IN_BOM`。
- 反冲 `backflushProductionOrder`：按产出数量 × BOM 单耗自动领料并过账，累计反冲不超过计划（`BACKFLUSH_OVER_PLAN`）。
- 生产报废 `production_scraps`：按物料与数量报废并过账 `PRODUCTION_SCRAP`（借 5303 / 贷 1405），超库存 409 `INSUFFICIENT_STOCK`，可关联工序（`OPERATION_NOT_FOUND`）。
- 粗能力负荷 `getCapacityLoad`：按工作中心日产能（`daily_capacity_minutes`，默认 480）与工厂日历工作日计算期间产能、未完工工序剩余工时负荷、利用率与超载标记。

### 1.3 财务与资金深化（评审 #11，边界项“多币种/多账簿/自动核销/现金折扣自动计算”）
- 币种与汇率 `currencies/exchange_rates`：币种主数据、直接汇率、反向汇率与经本位币的交叉汇率（保留 6 位小数）、币种折算 `convertCurrency`、未清往来按币种敞口 `getCurrencyExposure`。
- 税码与税额：`tax_codes`（销项 `OUTPUT` / 进项 `INPUT`、税率 0–100、税科目）；`calculateTax` 支持含税/不含税计算；销售发票按客户税码计算销项税并写入 `sales_invoices.subtotal_cents/tax_rate/tax_amount_cents/tax_code_id`，凭证三行 借 1122 应收（含税）/ 贷 6001 收入（不含税）/ 贷 2222 销项税额；`getTaxSummary` 按期间汇总销项、进项与应纳增值税。主数据客户/供应商税码校验存在性（`TAX_CODE_NOT_FOUND`）。
- 付款建议 `payment_proposals/payment_proposal_lines`：按供应商在到期窗口内未清应付生成，自动计算现金折扣（`discount_percent` / `discount_days`，折扣截止日 = 到期日 − (账期 − 折扣天数)）；支持提交审批（`submitPaymentProposal` 生成审批请求）、取消、导出银行付款 CSV 文件（`PAY-*.csv`）、执行付款（仅 `APPROVED` 可执行，制单人与审批人相同触发 `MAKER_CHECKER_VIOLATION`），执行后生成现金付款单、核销应付并过账；`DRAFT` 等状态错误返回对应 409。
- 银行流水 `bank_statements/bank_statement_lines`：导入对账单（校验明细非空、方向 CREDIT/DEBIT、金额为正、对账单号唯一）；手工匹配校验金额一致、方向一致、单据未被匹配；自动匹配按同方向/同科目/同金额匹配未使用的现金单据；按未匹配数量维护 `IMPORTED/PARTIAL/RECONCILED` 状态。
- 固定资产 `fixed_assets`：创建资产卡片（直线法月折旧额计算）、按月运行折旧（`DEPRECIATION` 凭证 借 6602 / 贷 1602，已计提月份不重复）、处置（幂等）、列表查询。
- 期间调整 `createPeriodAdjustment`：校验原因、借贷平衡、科目存在、账簿存在，生成 `PERIOD_ADJUSTMENT` 凭证并可归属指定账簿。
- 法定报表：`getBalanceSheet`（资产 = 负债 + 权益，含当期净损益结转）、`getIncomeStatement`、`getLedgerTrialBalance`、`getStatutoryReports`，均按 `ledger_id` 隔离；账簿/期间不存在返回 404。
- 自动核销与现金折扣自动计算：`autoApplyUnappliedCash` 将未分配收款按最早到期顺序核销同客户未清项；`autoSettleParty` 自动核销往来单位未清项；`createCashDocument` 支持 `autoDiscount`，在折扣期内按客户/供应商折扣政策自动计算现金折扣并清账，过期不享受折扣。

### 1.4 平台治理（评审 #12，边界项“审批流/权限审计”）
- 角色与用户 `roles/app_users`：角色权限点（支持 `*` 通配与前缀通配 `前缀:*`）；用户创建/停用（不能停用内置 admin）；API Token 认证（`X-API-Key` 或 `Authorization: Bearer`），无 Token 沿用系统管理员 `SYSTEM_USER` 以保持既有调用兼容；无效 Token 401 `AUTHENTICATION_FAILED`；缺权限 403 `PERMISSION_DENIED` 并返回 `details.requiredPermission`；停用用户认证失败。
- 审批流 `approval_requests`：通用审批提交/查询/决策；`checker === maker` 返回 409 `MAKER_CHECKER_VIOLATION`；`PAYMENT_PROPOSAL` 审批结果联动付款建议状态（APPROVED/REJECTED），待审批期间取消付款建议联动取消审批请求。
- 审计日志 `audit_logs`：服务端写操作写入审计（操作人、角色、方法、路径、动作、状态码、请求详情，Token 字段脱敏为 `"***"`），提供按操作人/方法/路径前缀/实体过滤的查询接口。
- 公司与组织 `companies/org_units/ledgers`：公司、组织单元（上下级必须同公司）、账簿（主账簿/辅助账簿、币种校验）；凭证记录 `ledger_id/company_id`；`getLedgerTrialBalance` / 法定报表按账簿隔离。
- 主数据版本 `master_data_versions`：按 `entity_type/entity_id` 递增版本号保存快照与生效期间，`resolveMasterVersion` 按日期解析生效版本；`(entity_type, entity_id, version_no)` 唯一索引。

### 1.5 MRP 深化（评审 #13，边界项“跨订单 ATP 逐单预留”）
- 工厂日历 `work_calendar`：按日设置工作日/非工作日与产能；提前期回推按工作日跳过非工作日并记录 `calendarAdjustedCount`，响应含原因说明；`setWorkCalendarDay` / `listWorkCalendar`。
- 需求预测 `demand_forecasts`：按物料/仓库/预测日维护预测；MRP 在 `forecastConsumptionDays` 窗口内按就近日期优先用销售订单需求冲减预测，仅剩余预测进入净需求，运行汇总返回 `forecastConsumedQuantity/forecastRemainingQuantity/forecastDemandCount`，元素记录 `FORECAST_CONSUMPTION` 与 `DEMAND_FORECAST`。
- 调拨供应：物料 `source_warehouse_id` 指向来源仓时，需求仓短缺生成 `STOCK_TRANSFER` 建议（`source_warehouse_id`），可转换为两步调拨单；需求仓处理顺序按仓库 id 降序，来源仓产生 `STOCK_TRANSFER_DEMAND` 依赖需求。
- 时界冻结 `timeFenceDays`：下达日落在时界内（`releaseDate ≤ horizonStart + timeFenceDays − 1`）的短缺冻结并计 `INSIDE_TIME_FENCE` 例外，不发建议；后续日期下达日移出时界后释放并生成建议；`mrp_runs.time_fence_days` 落库。
- 模拟运行 `simulate: true`：不写入 `mrp_runs` 与 `mrp_proposals`，返回 `status: 'SIMULATED'`、`simulated: true`、`id: null`，提案使用负数临时 id。
- 方案对比 `compareMrpRuns`：比较两个运行的提案（包含已失效提案），返回 `summary`（`baseProposalCount/compareProposalCount/added/removed/changed/unchanged/netQuantityDelta`）与 `changes`（`CHANGE_TYPE/ITEM`）。
- 跨订单 ATP 逐单预留 `atp_reservations`：销售订单行按 ATP 确认量记录一条 `ACTIVE` 预留（`demand_date` 取行需求日期）；ATP 查询返回 `reserved/reservationCount`（不重复扣减未发需求）；发货按行递减预留，归零按 `CONSUMED` 记录；提供 `listAtpReservations` 查询。

### 1.6 退供应商处置单（边界项）
- `supplier_returns/supplier_return_lines`：针对拒收/隔离库存按供应商退货，校验来源仓库库存并扣减，过账退货凭证/应付冲减，提供列表查询。

## 2. 数据模型（V007）

- 迁移文件：`src/database/{sqlite,mysql}/migrations/V007__warehouse_shopfloor_mrp.sql`；`db.js` 迁移白名单加入 `V007`。
- 新增 31 张表：`warehouse_locations`、`warehouse_waves`、`warehouse_tasks`、`inventory_batches`、`stock_transfers`、`cycle_counts`、`stock_serials`、`production_operations`、`production_material_issues`、`production_scraps`、`work_calendar`、`demand_forecasts`、`atp_reservations`、`supplier_returns`、`supplier_return_lines`、`companies`、`org_units`、`ledgers`、`currencies`、`exchange_rates`、`tax_codes`、`payment_proposals`、`payment_proposal_lines`、`bank_statements`、`bank_statement_lines`、`fixed_assets`、`app_users`、`roles`、`approval_requests`、`audit_logs`、`master_data_versions`。
- 既有表新增 21 列：`items.serial_tracked/source_warehouse_id`、`work_centers.daily_capacity_minutes`、`product_routings.inspection_required`、`production_confirmations.operation_id/shift_code`、`production_orders.backflushed_quantity`、`mrp_runs.time_fence_days`、`mrp_proposals.source_warehouse_id`、`vouchers.ledger_id/company_id`、`customers.tax_code_id/discount_percent/discount_days`、`suppliers.tax_code_id/discount_percent/discount_days`、`sales_invoices.subtotal_cents/tax_rate/tax_amount_cents/tax_code_id`。
- 索引：`uniq_master_data_versions(entity_type, entity_id, version_no)` 唯一索引、`idx_exchange_rates_pair`、`idx_payment_proposals_status`、`idx_payment_proposal_lines_proposal`、`idx_bank_statement_lines_statement`、`idx_approval_requests_status`、`idx_audit_logs_created` 等。
- 种子：科目 `1601 固定资产`、`1602 累计折旧`、`2222 应交税费-销项税额`、`6602 折旧费用`、`6403 税金及附加`；凭证类型 `DP/AD`；公司 `C001`、账簿 `PRIMARY/TAX`、币种 `CNY/USD/EUR` 与示例汇率、税码 `VAT13/VAT9/INPUT13/INPUT9`、角色 `ADMIN/ACCOUNTANT/WAREHOUSE/PLANNER/AUDITOR`、示例用户（带开发环境 Token，仅用于本地演示与测试）。

## 3. 后端模块与接口

| 模块 | 主要导出 |
| --- | --- |
| `src/backend/src/warehouse.js` | `createLocation/listLocations/createPutawayTask/getWarehouseTask/listWarehouseTasks/createPickTask/createWave/releaseWave/listWaves/completeWarehouseTask/createInternalTransferTask/createStockTransfer/shipStockTransfer/receiveStockTransfer/listStockTransfers/createCycleCount/recordCycleCount/postCycleCount/listCycleCounts/registerSerial/updateSerialStatus/listSerials/listInventoryBatches/consumeInventoryBatches` |
| `src/backend/src/production.js` | `ensureProductionOperations/listProductionOperations/confirmOperation/issueProductionMaterials/returnProductionMaterials/backflushProductionOrder/reportProductionScrap/listProductionScraps/getCapacityLoad` |
| `src/backend/src/finance-deep.js` | 币种汇率、税码税额、付款建议、银行流水、固定资产、法定报表、期间调整、自动核销与自动结算 |
| `src/backend/src/platform.js` | `authenticateToken/hasPermission/listRoles/createRole/listUsers/createUser/deactivateUser/writeAuditLog/listAuditLogs/submitApprovalRequest/decideApprovalRequest/listApprovalRequests/getApprovalRequest/createCompany/listCompanies/createOrgUnit/listOrgUnits/createLedger/listLedgers/recordMasterVersion/listMasterVersions/resolveMasterVersion` |
| `src/backend/src/mrp.js` | 既有 MRP 导出 + `setWorkCalendarDay/listWorkCalendar/createDemandForecast/listDemandForecasts/cancelDemandForecast/compareMrpRuns`；`runMrp` 新增 `timeFenceDays/forecastConsumptionDays/simulate` |
| `src/backend/src/sales.js` | `atpAtDate`/`getAtp` 返回预留信息；新增 `listAtpReservations` |
| `src/backend/src/purchasing.js` | 新增 `createSupplierReturn/listSupplierReturns` |
| `src/backend/src/operations.js` | 销售订单写 ATP 预留；销售发票销项税；生产订单生成工序并校验工序完成/检验；交付消耗批次与预留 |
| `src/backend/src/finance.js` | `createManualVoucher` 支持 `ledgerId`；`createCashDocument` 支持 `autoDiscount` 与自动现金折扣 |
| `src/backend/src/quality.js` | 工序检验批（`PRODUCTION_OPERATION`）接受/拒收分支 |
| `src/backend/src/server.js` | 鉴权、权限与审计中间件；约 100 个 v0.6.0 REST 路由（`/api/warehouse/*`、`/api/production/*`、`/api/quality/supplier-returns`、`/api/mrp/calendar|forecasts|runs/compare`、`/api/sales/atp-reservations`、`/api/finance/*`、`/api/platform/*`、`/api/audit/logs`） |

API 错误结构保持 `{ code, message, details }`；校验错误 400 `VALIDATION_ERROR`；权限不足 403 `PERMISSION_DENIED`；认证失败 401 `AUTHENTICATION_FAILED`；未知路由 404 `ROUTE_NOT_FOUND`。

## 4. 前端

`src/frontend/src/main.jsx` 新增导航与页面：
- **仓储执行**：库位、上架/拣货任务、波次创建与释放、两步调拨、循环盘点、序列号与批次库存。
- **生产现场**：选择生产订单查看工序并报工（数量/工时/班次）、分批领退料、反冲、报废、粗能力负荷表。
- **MRP 深化**：工厂日历、需求预测、运行参数（时界/预测冲减/模拟）、方案对比。
- **财务深化**：币种与汇率/折算、税码与税额计算/税汇总、付款建议（提交/执行/取消）、银行对账单导入与自动匹配、固定资产与折旧、法定报表、期间调整与自动核销。
- **平台治理**：角色/用户（含 Token 输入，存 `localStorage` 并随请求 `Authorization: Bearer` 发送）、审批决策、公司/组织/账簿、主数据版本、审计日志。

## 5. 验收标准与自动化测试结果

### 5.1 SQLite 全量回归
- 命令：`npm test`（`node --test`，默认 SQLite）。
- 结果：**85 项测试：84 通过、1 跳过（MySQL 集成测试按设计默认跳过）、0 失败**。
- v0.6.0 新增测试文件与用例：
  - `warehouse.test.js`（4 项）：库位/上架/FEFO-FIFO 拣货/波次/仓内移库；跨仓两步调拨与估值凭证；循环盘点差异过账与防重复；序列号唯一与生命周期。
  - `production.test.js`（4 项）：工艺路线工序顺序/分批领退料/完工前置；工序检验挂起-拒收返工-接受完工；反冲与生产报废；粗能力负荷与工厂日历工作日。
  - `mrp-v060.test.js`（4 项）：工厂日历跳过非工作日；需求预测冲减与剩余需求计划；调拨供应建议与转单；时界冻结、模拟不落库、运行对比。
  - `atp-reservations.test.js`（1 项）：逐单 ATP 预留记录、ATP 查询展示与交付消耗。
  - `finance-deep.test.js`（7 项）：币种/汇率（直接、反向、交叉）与折算；税码/税额/销项税过账/税汇总；付款建议折扣+maker-checker+银行文件+执行；现金折扣自动清账；银行流水导入/手工匹配规则/自动匹配/对账状态；固定资产折旧/期间调整/法定报表/多账簿隔离；自动核销与往来结算。
  - `platform.test.js`（5 项）：RBAC 角色/API Token 认证/用户生命周期；审批 maker-checker 与决策记录；审计日志；公司/组织/账簿校验；主数据版本快照与生效日期解析。
  - `server-rbac.test.js`（1 项）：真实启动 HTTP 服务，校验无 Token 兼容、无效/Bearer Token、403 `PERMISSION_DENIED`（含 `requiredPermission`）、201/409/404、审计脱敏 `"apiToken":"***"` 与 403 写入审计、审批 maker-checker、校验错误 400、汇率接口。
  - `supplier-return.test.js`（2 项）：拒收检验批退供应商（库存扣减、PURCHASE_RETURN 凭证平衡、列表与明细）、累计退供应商数量校验、待检批次/无库存/非法日期/供应商不存在等错误分支。
  - `migration.test.js`：版本断言扩展至 `V001–V007`，校验 V007 31 张表、新增列、索引（含唯一索引）、新科目/凭证类型与种子。

### 5.2 MySQL 8.0 实机集成测试
- 环境：本机 MySQL **8.0.33**（`127.0.0.1:3306`），专用测试库 `erp_agent_test`（重建为空库后执行），另建 `erp_agent_upgrade_test` 验证升级。
- 命令：`RUN_MYSQL_INTEGRATION=1 DB_CLIENT=mysql DB_HOST=127.0.0.1 DB_PORT=3306 DB_NAME=erp_agent_test DB_USER=root DB_PASSWORD=<本地口令> npm run test:mysql`
- 结果：`MySQL 8.0 schema migration, core ERP flows, review fixes and concurrency` **1/1 通过（0 失败，0 跳过）**，耗时约 8.1s（空库全量初始化 V001–V007 并执行全部流程）。
- 覆盖范围：V001–V007 迁移；V007 31 张表、21 列、`uniq_master_data_versions` 唯一索引、种子（公司/账簿/币种/角色/用户）；原有 v0.4.x/v0.5.x 并发与业务规则回归；v0.6.0 流程：ATP 逐单预留与 ATP 查询、库位/上架/FEFO 拣货/盘点/序列号、生产工序顺序与报工/领料/完工、产能负荷、币种折算、税码含税计算与销项税发票、付款建议（折扣、maker-checker、执行）、银行流水自动匹配、固定资产折旧、期间调整、多账簿试算隔离、法定报表平衡、RBAC/审批/审计/主数据版本、MRP 日历/模拟/对比、试算平衡。
- 升级验证：在 `erp_agent_upgrade_test` 导入 `V001__init.sql` 与 `V002–V006` 迁移（模拟 v0.5.1 数据库：72 张表、`schema_migrations=V001–V006`），执行 `initializeDatabase()` 后：`schema_migrations=V001–V007`，总表数 **72 → 103**（+31），V007 新增列 **21**，种子 `companies=1, ledgers=2, currencies=3, roles=5, users=5, 新科目=5`。

### 5.3 构建
- `npm run build` 通过（Vite 7.3.8，产物 `dist/assets/index-*.js` 约 412 kB，gzip 约 109 kB）。

## 6. 边界与未实现（不得标记为已完成）

> **v0.7.0 落地更新**：本节所列条目中的以下部分已在 v0.7.0 实现并经自动化测试覆盖——仓储上架/拣货任务由采购收货与销售下单自动生成、独立包装发运工作站；工序级有限产能排程与外协（委外订单、发料、收货与加工费应付）；外币业务单据与期末汇兑重估、平行账簿自动折算规则、税码有效期、行级多税率开票与纳税申报汇总、现金流量表、所有者权益变动表；公司级数据域（订单列表过滤与新建归属）与多级可配置审批矩阵（顺序步骤、角色校验）；MRP 有限产能顺延、多来源调拨（优先级与运输提前期）、预测消耗策略（FORWARD/BACKWARD/NEAREST）、多版本预测、物料级时界；退供应商换货补货与采购发票红冲（进项转出）。**仍未实现**：波次排序优化；外币库存/固定资产/报表折算与外币报表折算差额；公司级全量主数据/库存/凭证隔离、审批并行会签与字段级权限；CRP 优化求解器、调拨批量策略；按行部分红冲等。完整边界见 `doc/prd/v0.7.0/prd.md` 第 6 节。以下原文保留为 v0.6.0 时点的边界记录。

以下内容在本版本中**未完整实现**，保持为后续版本或明确边界：

1. **仓储执行**：未实现独立的仓储包装/发运工作站（销售发货仍通过销售交付流程出库，拣货任务与销售出库为独立手工/接口动作）；上架/拣货任务尚未由采购收货/销售订单自动生成；波次仅聚合拣货任务，不含波次内任务排序/分配策略优化；库存调拨运输在途仅以单据状态表示，未启用独立在途库存科目。
2. **生产现场控制**：多工序/班次/能力排程**未实现完整求解器**，当前为工序顺序约束、班次记录与粗能力负荷检查（`getCapacityLoad`）；**外协**（委外订单、委外发料/收货/结算）未实现；返工仅支持工序拒检置 `REWORK` 后重新报工，未提供独立返工工单、返工成本归集或返工报废处置；完工质检不合格仅按质检拒收阻止完工入库并生成 NCR，未提供完工不合格的专门返工/让步接收/报废处置流程；并行/重叠工序、工序转移批量未实现。
3. **财务与资金深化**：**多币种仅覆盖币种/汇率/折算/敞口与报表币种展示**，业务单据与凭证仍以本位币（CNY）记账，未实现外币业务单据、外币总账/账簿折算与汇兑损益自动过账；**多账簿仅实现凭证 `ledger_id` 归属、账簿主数据与账簿级报表隔离**，未实现平行账簿自动记账规则/多会计准则派生；税码仅支持票级单一税率与销项/进项汇总，未实现多税行拆分、税码有效期/多税率引擎、纳税申报表与发票合规接口；付款建议仅生成 CSV 银行文件并执行现金付款，未对接银企直连/回执；银行流水仅支持导入与金额/方向/科目匹配，未实现部分匹配/规则引擎/余额调节表；固定资产未实现重估、转移、拆分、减值与处置损益自动计算；法定报表提供资产负债表、利润表、试算平衡表，未实现现金流量表、所有者权益变动表及附注/合并报表；凭证仍以单币种记账。
4. **平台治理**：**公司/法人隔离范围有限**，当前为凭证/账簿归属与账簿级报表隔离、公司/组织/账簿主数据关系校验，未实现按公司/法人对业务单据、主数据、库存、往来与余额的全量数据域隔离（Row-level data scope）；角色权限点提供 API 级校验，但未实现字段级/数据级权限与审批阈值配置；审批流为通用审批请求 + 付款建议联动，未实现按单据类型/金额的多级可配置审批矩阵；组织层级仅维护主数据关系，未用于审批路由/数据范围；主数据版本仅保存快照与按日期解析（支持 ITEM/CUSTOMER/SUPPLIER/WAREHOUSE/BOM），业务交易未强制引用版本化快照。
5. **MRP 深化**：能力计划仅提供粗能力负荷查询（负荷 vs 期间产能），**未实现有限产能排程求解（CRP）**与工作中心能力约束下的自动排程/调整；调拨供应仅按物料 `source_warehouse_id` 单来源仓建模，未实现多来源优先级、运输提前期与调拨批量策略；预测冲减为按窗口内就近日期冲减，未实现预测消耗策略配置（向前/向后/先到期）与多版本预测；时界冻结为期间级冻结，未实现按物料/物料组差异化时界，未实现自动 firm/重新排程队列；方案对比仅比较同一仓库范围两次运行，未实现多方案情景（what-if）管理。
6. **退供应商处置**：已实现基于供应商退货单的退货与库存/凭证处理，未实现与采购发票红冲、换货/补货及供应商绩效评分的完整闭环。
7. **其他**：前端页面为本地演示工作台，不包含用户登录页（通过右上角 Token 输入模拟用户身份）；审计日志写入为同步写库并仅记录写操作，未实现异步审计、日志归档与防篡改链；无数据库备份/高可用/多租户能力。

## 7. 版本与发布

- 版本号 0.5.1 → **0.6.0**（`package.json`、`src/backend/package.json`、`src/frontend/package.json`）。
- 迁移版本追加 `V007`，不改写 V001–V006；`init.sql`/`seed-config.sql` 同步包含 V007 结构、索引、科目、凭证类型与种子数据。
- 发布提交打标签 `v0.6.0` 并推送远端 `master` 与标签。
