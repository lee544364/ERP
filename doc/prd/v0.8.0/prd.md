# ERP agent v0.8.0 —— 仓储波次与发运跟踪、排程换型/并行机/锁定与外协结算、财务税费/折算/合并/重估减值、平台组织数据域/并行审批/字段权限、MRP 物料组/调拨批量/what-if

> 版本：v0.8.0（2026-12-31）
> 依据：`doc/prd/v0.7.0/prd.md` 第 6 节“边界与未实现”逐项清单、`doc/prd/erp-complete/{prd.md,architecture.md,review-response.md}`
> 原则：只声明本版本已实现并经自动化测试覆盖的能力；未完整实现的部分在“边界与未实现”中明确列出，不按已完成计。

## 1. 目标与范围

v0.8.0 逐项落地 `doc/prd/v0.7.0/prd.md` 第 6 节列为“边界/未实现”的条目。保持模块化单体架构与双数据库方言（SQLite `node:sqlite` / MySQL 8.0 `mysql2/promise`），数据库结构唯一真源仍为 `src/database/schema/tables.js` → `src/database/generate.js`。新增迁移 `V009`，不改写 V001–V008。

### 1.1 仓储执行（落地 v0.7.0 §6.1）
- **波次拣货顺序优化**：`warehouse.js` `createWave` 生成波次时按库位编码 → 有效期（`expiry_date`）→ 批次号排序，写回 `warehouse_tasks.pick_sequence`；`releaseWave` 按 `pick_sequence` 顺序返回 `pickSequence` 与 `tasks`；`listWaves` 的波次任务按 `pick_sequence` 排序。
- **上架自动建议库位**：`completeWarehouseTask` 对 `PUTAWAY` 任务未指定目标库位时，自动选取同仓库 `STORAGE` 类型且启用中的首个库位作为上架库位（仍执行容量校验 `assertPutawayCapacity`），任务记录实际库位。
- **包装发运运输单与物流跟踪**：`packing.js` `shipPackage` 在发运成功时生成 `shipments` 记录（`shipment_no` `SHP-*`、承运商 `carrier`、运单号 `tracking_no`、状态 `SHIPPED`），返回值增加 `shipmentId/shipmentNo/carrier/trackingNo/shipmentStatus`；`markShipmentDelivered` 将运输中运输单标记 `DELIVERED` 并写 `delivered_at`（不存在 404 `SHIPMENT_NOT_FOUND`、非运输中 409 `SHIPMENT_NOT_IN_TRANSIT`）；`listShipments({packageId,status})` 关联包装单与销售订单号。

### 1.2 生产（落地 v0.7.0 §6.2）
- **排程换型时间 / 并行机 / 锁定工序**：`production-advanced.js` 有限产能排程读取工艺路线 `setup_minutes`（换型时间，按工序一次性占用工作中心产能）、`parallel_machines`（并行机台数，日产能 = 工作中心日产能 × 并行机数，回退 1），并跳过 `production_operations.schedule_locked=1` 的已锁定工序（不重排，返回 `lockedOperationCount`）；新增 `lockProductionOperation(operationId, locked)` 锁定/解锁（不存在 404 `OPERATION_NOT_FOUND`、未排程 409 `OPERATION_NOT_SCHEDULED`）。
- **外协质检**：`receiveSubcontractOrder` 对启用检验的成品生成检验批（来源 `SUBCONTRACT_RECEIPT`）并入 `QUALITY` 库存，收货记录写 `inspection_lot_id`，返回 `inspectionLotId/inspectionLotNo`；`listSubcontractOrders` 返回收货检验批号。
- **外协退料**：`returnSubcontractComponents(orderId, {lines, returnDate?, remark?})` 生成 `subcontract_returns`（`SRT-*`），凭证借 1405 库存商品 / 贷 1408 在制（`SUBCONTRACT_RETURN` 映射），累加组件 `returned_quantity` 并冲减 `issued_cost_cents`；超已发数量 409 `RETURN_OVER_ISSUED`、非法明细 400 `INVALID_RETURN_LINES`。
- **外协短关与差异结算**：`closeSubcontractOrder` 置 `short_closed=1` 并关闭订单；`settleSubcontractOrder` 仅在已关闭且未结算时执行（未关闭 409 `ORDER_NOT_CLOSED`、已结算 409 `ORDER_ALREADY_SETTLED`），按“已发材料成本 − 已入库材料成本”计算差异，正差借 5101 生产成本 / 贷 1408 在制（负差反向），写 `settled_flag/settled_variance_cents`（`SUBCONTRACT_SETTLEMENT` 映射）。

### 1.3 财务（落地 v0.7.0 §6.3）
- **固定资产重估与减值**：`finance-deep.js` `revalueFixedAsset(id,{revaluedCost,revaluationDate?,reason?})`——公允价值增加时借 1601 固定资产 / 贷 4001 资本公积（重估储备 `revaluation_reserve_cents`），减少时先冲减 4001 储备、超出部分借 6701 营业外支出；`impairFixedAsset(id,{impairmentAmount,impairmentDate?,reason?})`——借 6701 / 贷 1603 资产减值准备（`impairment_cents`），超过账面可收回金额 409 `IMPAIRMENT_OVER_CARRYING`；折旧基数按 `revalued_cost_cents`（优先）扣除 `impairment_cents` 后的可折旧金额在剩余年限内直线计提，月折旧不超过剩余应折旧额；错误 `ASSET_NOT_FOUND`/`ASSET_DISPOSED`/`INVALID_REVALUATION_DATE`/`INVALID_REVALUED_COST`/`REVALUATION_NO_CHANGE`。新增 `ASSET_IMPAIRMENT` 映射（借 6701 / 贷 1603）。
- **公司账簿路由**：`postJournal` 支持按 `companyId` 自动路由到该公司 `PRIMARY` 账簿（无 PRIMARY 回退首个启用账簿），凭证写入 `company_id`；`platform.createCompany` 自动为新建公司创建 PRIMARY 账簿（编码 `${code}-PRI`，返回 `ledgerId`）；主数据（物料/客户/供应商/仓库/BOM）与库存、订单、报表按 `company_id` 归属与过滤；`getLedgerTrialBalance/getBalanceSheet/getIncomeStatement/getStatutoryReports` 返回 `companyId`；`GET /api/finance/reports/cash-flow-indirect|consolidation` 支持 `companyId`（按数据域强制）。
- **附加税与所得税申报及计提**：`getTaxReturn` 增加 `surtax`（以当期应纳增值税为计税基础，默认城市维护建设税 7%、教育费附加 3%、地方教育附加 2%，可按请求覆盖 `surtaxRates`；非法税率 400 `INVALID_SURTAX_RATE`）与 `incomeTax`（按利润总额 × 税率，默认 25%，`incomeTaxRate` 越界 400 `INVALID_INCOME_TAX_RATE`）；`accruePeriodTaxes({periodCode,surtaxRates,incomeTaxRate,date})` 生成附加税凭证 借 6403 税金及附加 / 贷 2224 应交税费-附加税、所得税凭证 借 6801 所得税费用 / 贷 2225 应交税费-企业所得税，按 `sourceType='PERIOD_TAX_ACCRUAL'` + `sourceId=period*10+1/2` 幂等（重复执行返回同一凭证）。
- **外币报表折算差额**：`postTranslationReserve({periodCode,date?,rates,companyId?})` 对未清外币往来按期末汇率与账面本位币余额计算折算差额，净差额借/贷 4001 其他综合收益（资本公积-外币报表折算差额），`sourceType='FX_TRANSLATION'`、`sourceId=period*10+3` 幂等，返回 `{currencies,totalDifferenceCents,voucherId,voucherNo,date}`；无差额不生成凭证。
- **现金流量表间接法**：`getCashFlowIndirect({periodCode,ledgerId?,companyId?})` 从净利润出发，调整非现金损益与营运资本变动（按科目类型 `ASSET/LIABILITY` 归集、排除现金与非经营科目、排除含权益行的凭证），输出 `method:'INDIRECT'`、经营/投资/筹资分段、`operatingCashFlowCents`、`directOperatingCashFlowCents` 与 `reconciles`（与直接法经营现金流勾稽）。
- **合并报表**：`getConsolidationReport({periodCode,companyIds,eliminations})` 按公司汇总资产负债表与利润表项目，支持参数化内部交易抵消（内部应收/应付、内部收入/费用，金额单位分），返回 `companyCount/companies[]/eliminations/consolidated{revenueCents,expenseCents,netIncomeCents,totalAssetsCents,totalLiabilitiesCents,totalEquityCents}`；非法抵消金额 400 `INVALID_ELIMINATION`、公司不存在 404 `COMPANY_NOT_FOUND`。

### 1.4 平台治理（落地 v0.7.0 §6.4）
- **公司/组织数据域扩展**：`items/customers/suppliers/warehouses/bills_of_material` 增加 `company_id`（默认 1），`listMasters` 支持按公司过滤、`createMaster` 写入并校验公司存在（`COMPANY_NOT_FOUND`）；库存与订单按公司域过滤；`app_users` 增加 `org_unit_id`，`createUser` 支持 `dataScope='ORG'`（必须带 `orgUnitId`，校验 `ORG_UNIT_REQUIRED`/`ORG_UNIT_NOT_FOUND`/`ORG_COMPANY_MISMATCH`，自动继承组织所属公司）；`resolveDataScope` 对 `COMPANY/ORG` 用户访问他公司返回 403 `DATA_SCOPE_VIOLATION`。
- **审批并行会签 / 或签 / 条件分支**：`approval_policies` 增加 `parallel_group`、`approval_mode`（`SINGLE`/`AND` 会签/`OR` 或签）、`condition_json`、`escalate_after_hours`、`escalate_role_code`；`approval_steps` 增加 `parallel_group/approval_mode/delegated_from/escalated_flag`；条件求值 `evaluateCondition` 支持 `all/any` 逻辑组合与 `eq/ne/gt/gte/lt/lte/in/contains` 运算及标量相等；`submitApprovalRequest` 按条件与金额匹配策略并生成并行步骤，`decideApprovalRequest` 按 AND（全部通过）/OR（任一通过）/SINGLE 推进。
- **委托代理与超时升级**：`createApprovalDelegation/listApprovalDelegations`（委托人、被委托人、起止日期、生效标记）；`escalateOverdueApprovals({requestId?,asOf?})` 扫描超过 `escalate_after_hours` 的待审批步骤，转交升级角色（`escalated_flag=1`）并返回 `escalatedCount/escalated[]/asOf`。
- **采购/销售订单接入审批矩阵**：`operations.js` `applyOrderApproval` 在创建采购/销售订单时按 `PURCHASE_ORDER`/`SALES_ORDER` 请求类型匹配审批策略，写入订单 `approval_status`（`PENDING` 等）；`receivePurchaseOrder`/`deliverSalesOrder` 拦截未通过或已驳回审批的订单（409 `ORDER_APPROVAL_PENDING`/`ORDER_APPROVAL_REJECTED`）。
- **字段级权限**：`platform.js` `maskSensitiveFields` 按权限点掩码敏感字段——客户 `credit_limit_cents` 需 `field:customers.creditLimit`、供应商 `tax_code_id` 需 `field:suppliers.taxCode`；无权限时字段置 `null` 并记录 `maskedFields`，主数据读取路由统一应用。

### 1.5 MRP 深化（落地 v0.7.0 §6.5）
- **物料组时界**：新增 `item_groups`（编码唯一、名称、时界天数）与 `createItemGroup/listItemGroups`（`ITEM_GROUP_EXISTS` 409、`INVALID_TIME_FENCE` 400）；`items.item_group_id` 关联物料组；`runMrp` 时界优先级为 **物料级 `time_fence_days` > 物料组时界 > 运行级 `timeFenceDays`**。
- **预测冲减区间按物料差异化**：`items.forecast_consumption_days`（0 表示沿用运行级 `forecastConsumptionDays`）按物料覆盖预测消耗窗口；`createMaster('items', ...)` 支持写入 `itemGroupId/forecastConsumptionDays`。
- **调拨批量与来源仓可用量约束**：`item_sources` 增加 `min_transfer_quantity`（最小发运量）与 `transfer_multiple`（发运倍数），`createItemSource` 校验并落库；`runMrp` 对调拨建议按最小量与倍数取整，并对**不在计划范围内**的来源仓按可用库存截断（不足回退本仓采购/生产），计划范围内的来源仓由来源仓自身净算补货。
- **多级调拨链**：来源仓的 `STOCK_TRANSFER_DEMAND` 需求参与来源仓净算，来源仓短缺可继续按 `item_sources` 向其上游来源仓生成 `STOCK_TRANSFER`，形成多级调拨链。
- **自动 firm**：`runMrp({autoFirmDays})` 对 `receipt_date` 在指定天数内且可行的提案自动置 `FIRMED`（模拟运行仅统计 `autoFirmedCount`）。
- **能力均衡**：`runMrp({levelCapacity:true})` 在有限产能基础上按 horizon 内剩余产能最大的工作日分配计划生产订单工时（`allocateMinutes`），统计 `leveledProposalCount`。
- **预测准确度分析**：`getForecastAccuracy({from,to})` 按物料与月度对比预测总量与实际销售订单量，返回 `items[]`（`forecastTotal/actualTotal/absoluteErrorTotal/biasPercent/mapePercent/accuracyPercent`）与 `overall{forecastTotal,actualTotal,mapePercent,accuracyPercent}`；非法日期区间 400 `INVALID_ACCURACY_RANGE`。
- **多情景 what-if**：`runWhatIfScenarios({base,scenarios})` 支持最多 10 个情景（`SCENARIOS_REQUIRED`/`TOO_MANY_SCENARIOS`），所有情景以 simulate 模式运行（不落库），返回 `{simulated:true,scenarioCount,base,scenarios[]}`，每个情景含 `overrides/summary/proposalCount/purchaseProposalCount/plannedOrderCount/stockTransferProposalCount/infeasibleProposalCount/exceptionCount/capacityDelayedCount`。

### 1.6 退供应商与采购发票（落地 v0.7.0 §6.6）
- **采购发票行级多税率与进项税码**：`createPurchaseInvoice` / `computeInvoiceDraft` 支持行级 `taxCode`（进项税码），校验税码存在、类型为 `INPUT`（`TAX_TYPE_MISMATCH` 400）与有效期（`TAX_CODE_NOT_EFFECTIVE` 409）；`purchase_invoice_lines` 落库 `tax_code_id/tax_rate/tax_amount_cents/subtotal_cents`，不同行可适用不同进项税率，汇总写入发票头；税码为空时回退请求/订单税率。
- **部分红冲与红字发票号**：`reverseSupplierReturnInvoice(returnId,{purchaseInvoiceId?,reversalDate?,redInvoiceNo?,lines?})` 支持按退供应商明细行部分红冲（`lines[].supplierReturnLineId|lineId|itemId` + `quantity`），累计 `supplier_return_lines.reversed_quantity` 并校验不得超过退货行数量（409 `REVERSAL_OVER_RETURN_LINE`、行不存在 400 `RETURN_LINE_NOT_FOUND`、缺少行标识 400 `RETURN_LINE_REQUIRED`）；按原发票行税率计算红冲税额（多税率发票按物料匹配原行税率）；生成 `purchase_invoice_reversal_lines` 明细与红字发票号 `red_invoice_no`（未提供自动生成 `PR-*`）、`reversal_date`；全额红冲后再次红冲 409 `SUPPLIER_RETURN_ALREADY_REVERSED`。
- **换货收货核销状态**：`supplier_returns` 增加 `replacement_status`（`NONE/PENDING/PARTIAL/RECEIVED`）与 `replacement_received_quantity`；换货补货采购订单收货时按收货数量累计并更新状态（`receivePurchaseOrder` 返回 `replacementStatus`）；`listSupplierReturns` 返回换货状态与已收数量。
- **供应商绩效**：`getSupplierPerformance({from,to})` 汇总期间收货次数与金额、退货次数与金额、发票冻结次数、质量不合格退回次数、发票次数与价差发票数、红冲次数与金额，计算 0–100 分与评级（`grade`），返回 `suppliers[]` 与期间；非法日期 400 `INVALID_PERFORMANCE_RANGE`。

## 2. 数据模型（V009）

- 迁移文件：`src/database/{sqlite,mysql}/migrations/V009__deepening_v080.sql`；`db.js` 迁移白名单加入 `V009`。
- 生成器修复：`src/database/generate.js` 新增 `tableBodyWithAdditions(name, definition, client, version)`，`schemaFor` 生成 `CREATE TABLE` 时合并所有 `<= version` 的 `columnAdditions`（已存在列跳过，新列插在 `UNIQUE/FOREIGN KEY/PRIMARY KEY` 约束之前），使 `init.sql` 空库初始化即包含 V009 列；每次生成后还原已发布的 V007/V008 迁移与 `seed-demo.sql/seed-dict.sql`，保留生成的 `init.sql`、`seed-config.sql` 与新建的 V009 迁移。
- 新增 5 张表：`item_groups`、`approval_delegations`、`purchase_invoice_reversal_lines`、`subcontract_returns`、`shipments`。
- 既有表新增 42 列：`warehouse_tasks.pick_sequence`；`items.item_group_id/forecast_consumption_days/company_id`；`customers/suppliers/warehouses/bills_of_material.company_id`；`product_routings.setup_minutes/parallel_machines`；`production_operations.schedule_locked`；`subcontract_orders.settled_flag/settled_variance_cents/short_closed`；`subcontract_order_components.returned_quantity`；`subcontract_receipts.inspection_lot_id`；`purchase_invoice_lines.tax_code_id/tax_rate/tax_amount_cents/subtotal_cents`；`purchase_invoice_reversals.reversal_date/red_invoice_no`；`supplier_return_lines.reversed_quantity`；`supplier_returns.replacement_status/replacement_received_quantity`；`approval_policies.parallel_group/approval_mode/condition_json/escalate_after_hours/escalate_role_code`；`approval_steps.parallel_group/approval_mode/delegated_from/escalated_flag`；`app_users.org_unit_id`；`item_sources.min_transfer_quantity/transfer_multiple`；`purchase_orders/sales_orders.approval_status`；`fixed_assets.impairment_cents/revaluation_reserve_cents/revalued_cost_cents`。
- 索引（8 个）：`idx_approval_delegations_delegate`、`idx_purchase_invoice_reversal_lines_reversal`、`idx_subcontract_returns_order`、`idx_shipments_package`、`idx_vouchers_company_date`、`idx_items_company`、`idx_purchase_orders_company`、`idx_sales_orders_company`。
- 种子：科目 `1603 资产减值准备`（ASSET/CREDIT）、`2224 应交税费-附加税`（LIABILITY/CREDIT）、`2225 应交税费-企业所得税`（LIABILITY/CREDIT）、`4001 资本公积/其他综合收益`（EQUITY/CREDIT）、`6701 营业外支出/资产减值损失`（EXPENSE/DEBIT）、`6801 所得税费用`（EXPENSE/DEBIT）；凭证类型 `CR`（资本公积/重估）、`SV`（附加税计提）、`IM`（资产减值）、`RV`（重估）、`ST`（外协结算）、`IT`（所得税计提）；映射 `SUBCONTRACT_RETURN`（借 1405 / 贷 1408）、`SUBCONTRACT_SETTLEMENT`（借 5101 / 贷 1408）、`ASSET_IMPAIRMENT`（借 6701 / 贷 1603）；物料组种子 `GRP-STD`、`GRP-FAST`。

## 3. 后端模块与接口

| 模块 | 主要导出 / 路由 |
| --- | --- |
| `src/backend/src/warehouse.js` | `createWave/releaseWave/listWaves` 波次 `pick_sequence` 排序；`completeWarehouseTask` 上架自动库位 |
| `src/backend/src/packing.js` | `shipPackage` 生成运输单；`markShipmentDelivered/listShipments` |
| `src/backend/src/production-advanced.js` | 排程换型/并行机/锁定与 `lockProductionOperation`；`receiveSubcontractOrder` 检验批；`returnSubcontractComponents/closeSubcontractOrder/settleSubcontractOrder` |
| `src/backend/src/finance-deep.js` | `revalueFixedAsset/impairFixedAsset`；折旧基数扣减减值；报表返回 `companyId` |
| `src/backend/src/finance-advanced.js` | `getCashFlowIndirect/getTaxReturn`（附加税/所得税）、`accruePeriodTaxes/postTranslationReserve/getConsolidationReport` |
| `src/backend/src/platform.js` | `createUser` ORG 数据域、`resolveDataScope`、`maskSensitiveFields`、审批条件/并行/委托 `createApprovalDelegation/listApprovalDelegations/escalateOverdueApprovals`、`createCompany` 自动建 PRIMARY 账簿 |
| `src/backend/src/mrp.js` | `createItemGroup/listItemGroups/getForecastAccuracy/runWhatIfScenarios`；`runMrp` 物料组时界、按物料预测窗口、调拨批量与来源可用量、多级调拨链、自动 firm、能力均衡 |
| `src/backend/src/purchasing.js` | 采购发票行级进项税与税码校验；部分红冲与红字发票号；换货收货状态；`getSupplierPerformance` |
| `src/backend/src/operations.js` | `applyOrderApproval` 订单接入审批矩阵；主数据公司归属与物料组/预测窗口；换货收货状态 |
| `src/backend/src/accounting.js` | `postJournal` 按公司路由 PRIMARY 账簿 |
| `src/backend/src/server.js` | `GET /api/warehouse/shipments`、`POST /api/warehouse/shipments/:id/deliver`、`POST /api/production/operations/:id/lock`、`POST /api/production/subcontract-orders/:id/return|close|settle`、`GET /api/quality/supplier-performance`、`POST /api/finance/fixed-assets/:id/revalue|impair`、`POST /api/finance/taxes/accrue`、`POST /api/finance/translation-reserve`、`GET /api/finance/reports/consolidation`、`GET /api/finance/reports/cash-flow-indirect`、`GET/POST /api/platform/approval-delegations`、`POST /api/platform/approvals/escalate`、`GET/POST /api/mrp/item-groups`、`GET /api/mrp/forecast-accuracy`、`POST /api/mrp/what-if` |

API 错误结构保持 `{ code, message, details }`；校验错误 400 `VALIDATION_ERROR`；权限映射沿用既有鉴权/权限/审计中间件（如 `/api/quality/supplier-performance` 需 `quality:read`、`/api/mrp/item-groups` 写操作需 `mrp:write`、`/api/platform/approval-delegations` 走 `platform:read/platform:write`、`/api/platform/approvals/escalate` 需 `finance:approve`）。

## 4. 前端

`src/frontend/src/main.jsx` 新增「深化 III（v0.8）」页面（`Deepening3Page`）并增量增强既有页面：
- **财务与资产**页签：固定资产重估/减值操作与重估后原值/减值列；附加税/所得税计提与外币折算差额计提；间接法现金流量查询（方法/经营现金流/直接法/勾稽）；合并报表（合并公司、内部应收/应付/收入/费用抵消与合并汇总）；供应商绩效查询。
- **发运 / 排程 / 外协**页签：运输单列表与标记送达；生产订单工序排程与锁定/解锁；外协订单退料/短关/差异结算与检验批展示。
- **MRP 组与模拟**页签：物料组创建与列表；预测准确度区间分析与明细；多情景 what-if 模拟结果对比。
- **审批与数据范围**页签：审批策略并行组/模式/条件 JSON/超时升级维护；审批委托创建与列表；超时升级扫描。
- **采购协同**：采购发票增加默认税码与逐行税码输入；退供应商红冲支持红字发票号与按行部分红冲数量，红冲记录展示供应商红字发票号。
- **主数据/平台**：物料表单增加物料组与预测消耗天数；用户创建支持 `ORG` 数据范围与组织单元；MRP 运行参数增加自动 firm 天数与能力均衡。

## 5. 验收标准与自动化测试结果

### 5.1 SQLite 全量回归
- 命令：`npm test`（`node --test --test-concurrency=4`，默认 SQLite）。
- 结果：**116 项测试：115 通过、1 跳过（MySQL 集成测试按设计默认跳过）、0 失败**。
- v0.8.0 新增测试文件与用例（6 个文件、16 项）：
  - `v080-workflow.test.js`（3 项）：① 波次按库位/有效期/批次写 `pick_sequence` 并顺序释放、上架未指定库位自动选 STORAGE 库位、包装发运生成运输单与送达状态流转（非运输中 409）；② 排程换型时间、并行机台数日产能与锁定工序不重排（`lockedOperationCount`、锁定/解锁错误分支）；③ 外协收货生成检验批入质检库存、组件退料 借 1405 / 贷 1408 并冲减已发成本、短关与差异结算 借 5101 / 贷 1408（超退、未关闭、重复结算错误分支）。
  - `v080-purchasing.test.js`（2 项）：① 采购发票行级多税率进项税、税码类型（INPUT）与有效期校验、行税额与凭证；② 退供应商按行部分红冲、多税率原行税率匹配、红字发票号、换货收货状态（PENDING→PARTIAL/RECEIVED）与供应商绩效。
  - `v080-finance.test.js`（3 项）：① 固定资产重估（借 1601 / 贷 4001）、减值（借 6701 / 贷 1603）与按重估/减值后基数折旧；② 公司账簿路由、公司范围报表/主数据/库存隔离与 `ledgerId`；③ 附加税/所得税申报、幂等计提（6403/2224、6801/2225）、外币折算差额（4001）与间接法现金流勾稽（`reconciles`）。
  - `v080-platform.test.js`（3 项）：① ORG 数据域用户、公司强制与字段级掩码（`maskedFields`）；② 审批并行 AND/OR 组、条件分支、委托代理与超时升级；③ 采购/销售订单接入审批矩阵并拦截收货/交付。
  - `v080-mrp.test.js`（3 项）：① 物料组时界优先级（物料 > 组 > 运行）与按物料预测消耗窗口；② 调拨最小发运量/倍数、来源仓可用量截断、多级调拨链与自动 firm；③ 能力均衡、预测准确度（MAPE/准确率）与多情景 what-if。
  - `v080-server.test.js`（2 项）：真实启动 HTTP 服务（独立临时 DB）——① 运营路由：运输单、工序锁定、外协退料/关闭/结算、供应商绩效、固资重估/减值、税费计提、折算差额、间接法现金流、合并报表、MRP 物料组/准确度/what-if；② 治理路由：ORG 数据域与公司越权 403 `DATA_SCOPE_VIOLATION`、字段掩码、权限 403（如 AUDITOR 写物料组）、审批委托与升级、订单审批矩阵。
- 既有测试更新：`migration.test.js` 版本断言扩展至 `V001–V009`，校验 V009 5 张新表、21 张表列清单、8 个索引、6 个科目、6 个凭证类型、3 个映射事件类型与物料组种子（`>= 2`）。

### 5.2 MySQL 8.0 实机集成测试
- 环境：本机 MySQL **8.0.33**（`127.0.0.1:3306`），专用测试库 `erp_agent_test`（重建为空库后执行）。
- 命令：`RUN_MYSQL_INTEGRATION=1 DB_CLIENT=mysql DB_HOST=127.0.0.1 DB_PORT=3306 DB_NAME=erp_agent_test DB_USER=root DB_PASSWORD=<本地口令> npm run test:mysql`
- 结果：`MySQL 8.0 schema migration, core ERP flows, review fixes and concurrency` **1/1 通过（0 失败，0 跳过）**，实测耗时约 9.8s。
- 覆盖范围：V001–V009 迁移；V009 5 张新表、42 列、8 个索引、科目 `1603/2224/4001/6701/2225/6801`、凭证类型 `CR/SV/IM/RV/ST/IT`、映射 `SUBCONTRACT_RETURN/SUBCONTRACT_SETTLEMENT/ASSET_IMPAIRMENT` 与物料组种子；原有 v0.4.x–v0.7.x 全量回归；v0.8.0 流程：波次排序与运输单、排程锁定与外协退料/短关/结算、采购发票行级多税率与部分红冲/红字发票号/换货状态、固资重估减值、公司账簿与合并报表、附加税/所得税申报与幂等计提、外币折算差额、间接法现金流勾稽、并行审批/委托/升级与订单审批、ORG 数据域与字段掩码、MRP 物料组时界/按物料预测窗口/调拨批量/多级调拨链/自动 firm/能力均衡/预测准确度/what-if。

### 5.3 MySQL 升级验证（真实 V008 → V009）
- 在 `erp_agent_upgrade_test` 导入 v0.7.0 发布版 `init.sql`（V001–V008 结构）并插入自定义物料 `RM-UPG9`。
- 升级前：`schema_migrations=V001..V008`，总表数 **114**，科目 **32**，物料 3（含自定义）。
- 升级后：`schema_migrations=V001..V009`，总表数 **119**（114 + 5 新表），科目 32 → **38**（+6：`1603/2224/2225/4001/6701/6801`），V009 新增列与 8 个索引全部到位，凭证类型 6 个、映射 3 条、物料组 2 个；自定义物料 `RM-UPG9` 保留且 `company_id` 默认 1。

### 5.4 构建与最终结果
- `npm run build` 通过（Vite 7.3.8，产物 `dist/assets/index-*.js` 约 488 kB，gzip 约 125 kB）。
- 全量 `npm test` 实测输出：`1..116`、`tests 116`、`pass 115`、`fail 0`、`skipped 1`（MySQL 集成默认跳过）。

## 6. 边界与未实现（不得标记为已完成）

> **v0.8.1 落地更新（2026-12-31）**：本节列出的边界项已由 v0.8.1（迁移 `V010`）逐项落地，包括：波次 `ZONE/SERPENTINE` 分区策略、上架 `BALANCED/FIXED/EMPTY` 策略与库位容量、多包裹合单/物流轨迹/装车计划/运费结算；换型矩阵与任务级并行机分配、委外阶梯价与损耗定额；法定申报表/纳税调整/递延所得税、外币货币性/非货币性区分与报表折算差额、合并跨账簿/权益/未实现内部损益抵消/少数股东权益、固资重估追溯折旧与减值转回、间接法 EQC 细分；`ORG` 单据级组织过滤与层级汇总、可配置字段权限策略与写限制、审批无脚本公式引擎、审批结果回写与生产订单接入、审计哈希链与归档；调拨在途天数/每日调拨上限分桶、多来源优先级冲突消解、自动 firm 队列重排、能力均衡优先级权重、预测版本对比与分组织分析、what-if 差异明细与敏感性分析；税额尾差手工调整与红字发票作废、换货逐行核销与超换货拦截、供应商索赔单与绩效/准入联动；前端登录页。逐项落地说明、验收结果与仍保留的未完成边界见 `doc/prd/v0.8.1/prd.md`（原文以下内容保留）。

以下内容在本版本中**未完整实现**或仅为部分实现，保持为后续版本或明确边界：

1. **仓储**：波次排序为按库位编码/有效期/批次号的确定性排序（非路径最优/分区波次策略）；上架自动库位仅取同仓首个启用的 `STORAGE` 库位（无容量均衡/物料-库位策略/混放规则）；运输单仅记录承运商与运单号并可标记送达，**未实现**装车计划、运费结算、多包裹合单与物流轨迹接口。
2. **生产**：排程换型时间按工序固定值一次性计入、并行机按台数线性放大日产能，**未实现**换型矩阵（物料/颜色顺序相关换型）、并行机任务级分配与人工干预重排；能力均衡仅为 horizon 内剩余产能最大工作日的贪心分配，非优化求解器；外协已覆盖质检、退料、短关与差异结算，**未实现**委外价格条件（阶梯价/协议价）与委外损耗定额。
3. **财务**：附加税/所得税申报仅输出汇总数据与计提凭证，**未实现**完整法定申报表格式（纳税调整明细、亏损弥补、递延所得税）；外币折算差额仅针对未清外币往来计算并计入 4001，**未实现**外币货币性项目/非货币性项目区分、外币报表折算与合并报表折算差额；合并报表为同币种公司报表项目汇总 + 参数化内部交易抵消，**未实现**跨账簿合并、权益抵消、未实现内部损益抵消与少数股东权益；固定资产重估为单项资产公允价值调整，**未实现**重估增值折旧追溯调整与减值转回；间接法现金流营运资本按科目类型近似（排除现金/非经营/EQUITY 行），**未实现**现金等价物明细与 EQC 细分。
4. **平台**：数据范围 `ORG` 仅记录用户所属组织并继承组织公司，**未实现**业务单据按组织单元级过滤与组织层级汇总；字段级权限仅覆盖客户 `credit_limit_cents` 与供应商 `tax_code_id` 两个字段的读取掩码，**未实现**可配置字段策略、写操作限制与全实体覆盖；审批并行会签/或签按 `parallel_group` 同组步骤判断，条件表达式支持 `all/any` 与基础比较运算（无脚本/公式引擎）；订单审批接入覆盖采购/销售订单的收货/交付拦截，**未实现**审批结果自动驱动订单状态回写与生产订单/委外订单接入。
5. **MRP**：调拨批量为最小发运量与倍数取整，来源仓可用量约束仅对计划外来源仓按库存截断（计划内来源仓由自身净算），**未实现**运输能力/车辆约束与调拨在途时间分桶；多级调拨链支持递归上游来源，**未实现**调拨优先级冲突消解与跨链合并；自动 firm 为按收料日阈值批量置 `FIRMED`，**未实现**计划队列自动重排与 firm 例外维护；能力均衡为启发式工作日选择，**未实现**优先级权重与工序级联动；预测准确度为按物料月度 MAPE/偏差汇总，**未实现**预测版本对比与分组织维度分析；what-if 为情景参数（有限产能/能力均衡/自动 firm 等）逐个模拟对比，**未实现**情景间差异明细与敏感性分析。
6. **退供应商**：部分红冲按退供应商明细行数量与发票原行税率计算，支持红字发票号与红冲明细行，**未实现**按税额尾差手工调整与红字发票开具/作废状态流转；换货收货以补货采购订单收货数量累计 `replacement_status/replacement_received_quantity` 表示，**未实现**与原退货单的逐行核销与超换货数量拦截；供应商绩效为期间统计评分与评级，**未实现**索赔单、绩效与授标/供应商准入联动。
7. **其他**：前端页面仍为本地演示工作台，无登录页（右上角 Token 输入模拟身份）；审计日志同步写库仅记录写操作，无归档/防篡改链；无备份、高可用与多租户；`seed-dashboard` 等演示数据与种子 Token 仅用于本地演示与测试，不得暴露到公网。

## 7. 版本与发布

- 版本号 0.7.0 → **0.8.0**（`package.json`、`src/backend/package.json`、`src/frontend/package.json`）。
- 迁移版本追加 `V009`，不改写 V001–V008；`init.sql`/`seed-config.sql` 同步包含 V009 结构、索引、科目、凭证类型、映射与物料组种子。
- 发布提交打标签 `v0.8.0` 并推送远端 `master` 与标签。
