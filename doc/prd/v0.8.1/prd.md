# ERP agent v0.8.1 —— 仓储分区/上架策略/合单/装车运费、生产换型矩阵/任务级并行机/委外阶梯价与损耗、财务申报表/递延税/外币折算/合并 NCI/减值转回/EQC、平台 ORG 单据过滤/字段权限策略/审批公式/生产订单回写/审计链、MRP 在途分桶/冲突消解/队列重排/优先级权重/版本对比/what-if 明细、采购索赔与红字作废

> 版本：v0.8.1（2026-12-31）
> 依据：`doc/prd/v0.8.0/prd.md` 第 6 节“边界与未实现”逐项清单、`doc/prd/erp-complete/{prd.md,architecture.md,review-response.md}`
> 原则：只声明本版本已实现并经自动化测试覆盖的能力；未完整实现的部分在“边界与未实现”中明确列出，不按已完成计。

## 1. 目标与范围

v0.8.1 逐项落地 `doc/prd/v0.8.0/prd.md` 第 6 节列为“边界/未实现”的条目。保持模块化单体架构与双数据库方言（SQLite `node:sqlite` / MySQL 8.0 `mysql2/promise`），数据库结构唯一真源仍为 `src/database/schema/tables.js` → `src/database/generate.js`。新增迁移 `V010`，不改写 V001–V009。

### 1.1 仓储执行（落地 v0.8.0 §6.1）
- **波次路径/分区策略**：`warehouse.js` `createWave` 支持 `strategy`：`LOCATION`（按库位编码 → 有效期 → 批次号，默认）、`ZONE`（先按库区 `zone_code` 分组，再按 `pick_order` → 库位编码）、`SERPENTINE`（相邻库区之间 `pick_order` 方向交替，形成 S 形拣货路径）；非法策略 400 `INVALID_WAVE_STRATEGY`；可传 `zoneCode` 限定库区（跨区任务 400 `WAVE_ZONE_MISMATCH`）；波次记录 `strategy` 并在返回中给出 `route[]`（`taskId/locationCode/zoneCode/pickOrder`）。
- **库位分区与容量**：`warehouse_locations` 增加 `zone_code`、`pick_order`、`capacity`（`createLocation` 支持写入）；上架时执行容量校验 `assertLocationCapacity`（容量 > 0 时已占用数量 + 上架数量超容量 409 `LOCATION_CAPACITY_EXCEEDED`）。
- **上架容量均衡 / 物料-库位策略**：`completeWarehouseTask` 对 `PUTAWAY` 任务未指定目标库位时按 `putawayStrategy` 自动选位：`BALANCED`（默认，剩余容量最大的有限容量库位优先，其次按编码）、`FIXED`（优先已存放同一物料的库位，固定库位策略）、`EMPTY`（优先空库位，其次按编码）；非法策略 400 `INVALID_PUTAWAY_STRATEGY`；无可用容量 409 `LOCATION_CAPACITY_EXCEEDED`；容量为 0 的库位视为不限容量，仅在没有有限容量库位可用时回退。
- **多包裹合单**：`packing.js` `consolidatePackages({packageIds, carrier?, trackingNo?, location?})` 至少 2 个包装单（400 `CONSOLIDATION_REQUIRES_MULTIPLE_PACKAGES`）、同销售订单（400 `CONSOLIDATION_ORDER_MISMATCH`）、均为 `PACKED`（409 `PACKAGE_NOT_PACKED`），逐单调用发运核心并在失败时回滚已发运包装单；生成合并运输单 `SHP-*` 与 `shipment_packages` 关联、写入首个 `PICKED_UP` 轨迹事件；返回 `shipmentId/shipmentNo/packageIds/packageCount/deliveryNos/orderNo/orderStatus`。
- **物流轨迹接口**：`addShipmentTrackingEvent(shipmentId, {status, location?, description?, eventTime?})` 状态枚举 `PICKED_UP/IN_TRANSIT/OUT_FOR_DELIVERY/DELIVERED/EXCEPTION`（非法 400 `INVALID_TRACKING_STATUS`）；`DELIVERED` 将 `SHIPPED/EXCEPTION` 运输单置 `DELIVERED` 并写 `delivered_at`；`EXCEPTION` 将 `SHIPPED` 置 `EXCEPTION`；`listShipmentTracking(shipmentId)` 返回 `{shipment, events}`；`markShipmentDelivered` 同步写入 `DELIVERED` 轨迹事件。
- **装车计划**：`createLoadPlan({carrier?, vehicleNo?, departureDate?, shipmentIds?})` 生成 `LP-*`（`OPEN`），可同时分配运输单；`addShipmentsToLoadPlan(planId, shipmentIds)` / `assignShipmentsToPlan` 校验计划存在（404 `LOAD_PLAN_NOT_FOUND`）、计划待发车（409 `LOAD_PLAN_NOT_OPEN`）、运输单存在（404 `SHIPMENT_NOT_FOUND`）、在途 `SHIPPED`（409 `SHIPMENT_NOT_IN_TRANSIT`）、未加入其他计划（409 `SHIPMENT_ALREADY_PLANNED`）；`dispatchLoadPlan` 校验非空（409 `LOAD_PLAN_EMPTY`）后置 `DISPATCHED` 并为每张运输单写入 `IN_TRANSIT` 轨迹事件。
- **运费结算**：`settleLoadPlanFreight(planId, {freightCost, date?, remark?})` 仅对已发车且未结算计划执行（409 `LOAD_PLAN_NOT_DISPATCHED`/`LOAD_PLAN_FREIGHT_SETTLED`，非法金额 400 `INVALID_FREIGHT_COST`，非法日期 400 `INVALID_SETTLE_DATE`）；金额 > 0 时过账 借 6601 销售费用 / 贷 2202 应付暂估（`eventType='FREIGHT_SETTLEMENT'`、`sourceType='LOAD_PLAN'`、`sourceId=plan.id` 幂等）；写 `load_plans.freight_cost_cents/settled_flag/settled_at/voucher_id` 与关联运输单 `freight_cost_cents/freight_settled_flag`；`listLoadPlans` 支持 `status` 过滤并附带运输单明细与凭证号。

### 1.2 生产（落地 v0.8.0 §6.2）
- **换型矩阵**：新增 `setup_matrices` 与 `createSetupMatrix/listSetupMatrix`（`POST/GET /api/production/setup-matrices`，同工作中心 + 源组 + 目标组唯一 `uniq_setup_matrices`）；`items.setup_group` 作为物料换型组；排程 `scheduleProductionOperations` 读取启用矩阵：同一机台上一任务组与当前组相同时换型时间为 0，不同时取矩阵值，缺省回退工艺路线 `setup_minutes`。
- **并行机任务级分配**：排程对每个工序在 1..`parallel_machines` 机台上分别试排（结合各机台上一任务组计算换型时间），选择完工最早（并列取机号小）的机台，写回 `production_operations.machine_no` 与 `scheduled_minutes`（含换型），返回 `machineNo/setupMinutes/parallelMachines`；锁定工序保留原 `machine_no` 并更新该机台换型组状态。
- **委外阶梯价**：新增 `subcontract_price_tiers` 与 `createSubcontractPriceTier/listSubcontractPriceTiers`（`POST/GET /api/production/subcontract-price-tiers`，同供应商 + 物料 + 起始数量唯一 `uniq_subcontract_price_tiers`，单价支持 `unitPrice`（元）或 `unitPriceCents`（分），非法 400 `INVALID_UNIT_PRICE`/`INVALID_MIN_QUANTITY`）；`createSubcontractOrder` 未显式传 `feeUnitPrice` 时按数量匹配 `min_quantity <= quantity` 的最高阶梯价，返回 `feeUnitCents/priceTierApplied/priceTierMinQuantity`。
- **委外损耗定额**：`subcontract_orders.loss_rate_percent`（0–100，非法 400 `INVALID_LOSS_RATE`）；按 BOM 组件需求计算 `loss_quantity = required_quantity × loss_rate_percent / 100` 并落库 `subcontract_order_components.loss_quantity`，订单返回 `components[].lossQuantity`。

### 1.3 财务（落地 v0.8.0 §6.3）
- **完整法定申报表 / 纳税调整 / 递延所得税**：`finance-advanced.js` `getTaxReturn({periodCode, surtaxRates, incomeTaxRate, taxAdjustments})` 新增 `statutoryReturns`（`vatReturn` 增值税申报、`surtaxReturn` 附加税申报、`incomeTaxReturn` 所得税申报）；`taxAdjustments` 支持 `permanentDifferencesCents`（纳税调整净额）、`researchSuperDeductionCents`（研发加计扣除，负数 400 `INVALID_TAX_ADJUSTMENT`）、`lossCarryforwardCents`（弥补以前年度亏损，负数 400 `INVALID_TAX_ADJUSTMENT`）；`incomeTax` 返回 `taxableIncomeCents/permanentDifferencesCents/researchSuperDeductionCents/lossCarryforwardCents/effectiveRatePercent`；`accruePeriodTaxes` 支持 `deferredTaxCents`（正数 = 应纳税暂时性差异，借 6801 所得税费用 / 贷 2226 递延所得税负债；负数 = 可抵扣暂时性差异，借 1811 递延所得税资产 / 贷 6801），`sourceId=period*10+4` 幂等，`eventType='DEFERRED_TAX_ACCRUAL'`；路由 `GET /api/finance/tax/return?taxAdjustments=<JSON>`（非法 JSON 400 `INVALID_TAX_ADJUSTMENT`）。
- **外币货币性 / 非货币性项目区分**：`getFxExposure({periodCode})`（`GET /api/finance/fx-exposure`）按 `MONETARY_ACCOUNT_CODES`（1001/1002/1012/1121/1122/1123/2201/2202/2203/2211/2221/2222/2223/2224/2225/2226/2241/2501/2502）将资产负债表项目分为 `monetary`（期末汇率重估）与 `nonMonetary`（历史成本，`restatedAtClosingRate=false`），并汇总未清外币往来 `openFxItems`。
- **外币报表折算与折算差额**：`translateStatements({periodCode, companyId?, ledgerId?, closingRate, averageRate?, historicalRate?, date?, post?})`（`POST /api/finance/translation-statements`，`closingRate` 必须 > 0，非法 400 `INVALID_TRANSLATION_RATE`）：资产/负债按期末汇率、权益按历史汇率、收入/费用按平均汇率折算；`translationDifferenceCents = 资产折算 − 负债折算 − 权益折算 − 净利润折算`；`post:true` 且差额非 0 时过账（正差 借 1122 / 贷 4001，负差 借 4001 / 贷 2203，`eventType='TRANSLATION_RESERVE'`、`sourceType='FX_TRANSLATION'`），返回折算明细与 `voucherId/voucherNo`。
- **合并报表跨账簿 / 权益 / 未实现内部损益抵消 / 少数股东权益**：`getConsolidationReport({periodCode, companyIds?, ledgerIds?, eliminations})`（`GET /api/finance/reports/consolidation` 支持 `ledgerIds`、`eliminateUnrealizedProfit`、`eliminateEquityInvestment`、`minorityInterest`）：`ledgerIds` 过滤/汇总公司账簿；`companies.ownership_percent`（0–100，越界 400 `INVALID_OWNERSHIP`）计算 `nonControllingInterestEquityCents` 与 `parentEquityCents`；抵消项新增 `unrealizedProfitCents`（未实现内部损益，抵减合并利润与资产）、`equityInvestmentCents`（权益抵消，减少资产与权益）、`minorityInterestCents`（覆盖计算值）；返回 `nonControllingInterestInIncomeCents` 与 `nonControllingInterestCents`。
- **固定资产重估增值折旧追溯与减值转回**：`revalueFixedAsset` 记录 `revaluation_date` 与 `accumulated_at_revaluation_cents`，按已使用月数重述累计折旧（`restatedAccumulatedCents`），返回 `retrospectiveAdjustmentCents` 与重估后月折旧 `monthlyDepreciationAfterCents`；`reverseFixedAssetImpairment(id, {reversalAmount?, reversalDate?})`（`POST /api/finance/fixed-assets/:id/reverse-impairment`）按已计提减值准备与可折旧成本上限转回，过账 借 1603 固定资产减值准备 / 贷 6701 资产减值损失（`eventType='ASSET_IMPAIRMENT_REVERSAL'`）；无减值 409 `NO_IMPAIRMENT_TO_REVERSE`、超已计提 409 `IMPAIRMENT_REVERSAL_EXCEEDS_IMPAIRMENT`、超可折旧成本 409 `IMPAIRMENT_REVERSAL_EXCEEDS_CARRYING`、非正数 400 `INVALID_REVERSAL_AMOUNT`。
- **间接法现金流 EQC 细分**：`getCashFlowIndirect` 增加 `cashEquivalents`：`cashOnHandCents`（1001 库存现金 / 1002 银行存款）、`cashEquivalentsCents`（1012 等其他现金等价物）、`totalCents` 与 `accounts[]` 期末余额明细。

### 1.4 平台治理（落地 v0.8.0 §6.4）
- **`ORG` 单据级组织过滤与层级汇总**：`purchase_orders/sales_orders/production_orders` 增加 `org_unit_id`（创建时写入）；`platform.js` `resolveOrgScope(user)` 返回组织本身及全部下级 `orgUnitIds`；`GET /api/orders/:type` 对 `ORG` 用户按 `o.org_unit_id IN (...)` 过滤（无可用组织时 `1=0`）；`getOrgHierarchySummary({companyId})`（`GET /api/platform/org-summary`）按组织输出 `direct` 与包含下级的 `rollup`（采购/销售订单数与金额、生产订单数与数量）及 `totals`；`ORG` 用户请求 `org-summary` 时按 `resolveOrgScope` 裁剪可见组织并重算 `totals`。
- **可配置字段级权限策略与写操作限制**：新增 `field_permission_policies` 与 `createFieldPermissionPolicy/listFieldPermissionPolicies`（`GET/POST /api/platform/field-permission-policies`，按 `entityType + fieldName` 唯一更新）；`maskSensitiveFields(user, entity, records)` 按策略掩码读取字段并记录 `maskedFields`；`assertFieldWritePermissions(user, entity, input)` 在写入携带受控字段（`inputField` 或 `fieldName`）且缺少 `write_permission` 时 403 `FIELD_PERMISSION_DENIED`；种子策略 4 条：`customers.credit_limit_cents`（`creditLimit`）、`customers.discount_percent`（`discountPercent`）、`suppliers.tax_code_id`（`taxCodeId`）、`suppliers.payment_days`（`paymentDays`）；系统用户与 `field:*` 通配权限豁免。
- **审批条件无脚本公式引擎**：`parseApprovalExpr` 递归下降解析器支持 `&&/||/!/and/or/not`、比较 `== != > >= < <=`、算术 `+ - * /`、括号、字面量（数字/字符串/布尔/null）与上下文变量（支持 `a.b` 路径），函数白名单 `and/or/not/contains/in/len`（未知函数创建策略时 400 `INVALID_APPROVAL_CONDITION`）；`condition_json` 支持 `{expr: '...'}`（公式条件，可与其他字段条件组合）与既有 `all/any` + 比较运算对象；`evaluateCondition` 对公式求值。
- **审批结果驱动订单状态回写与生产订单接入**：`operations.js` `applyOrderApproval` 对采购/销售/生产订单匹配审批策略并置 `approval_status='PENDING'`；`decideApprovalRequest` 在 `PURCHASE_ORDER`/`SALES_ORDER`/`PRODUCTION_ORDER` 审批通过时回写 `approval_status='APPROVED'`，驳回时回写 `REJECTED` 并将仍为 `OPEN` 的订单置 `CANCELLED`；生产订单未通过/已驳回时拦截开工与完工（409 `ORDER_APPROVAL_PENDING`/`ORDER_APPROVAL_REJECTED`）。
- **审计归档与防篡改链**：`audit_logs` 增加 `prev_hash/entry_hash`；`writeAuditLog` 在事务内读取上一条 `entry_hash`（首条为 64 个 `0`）并按规范字段计算 SHA-256 链；`verifyAuditChain({fromId?, toId?})`（`GET /api/audit/verify`）返回 `{valid, checkedCount, brokenAt, reason, firstId, lastId}`（`PREV_HASH_MISMATCH`/`ENTRY_HASH_MISMATCH`，旧无哈希日志跳过）；`archiveAuditLogs({beforeId, createdBy?})`（`POST /api/audit/archives`）校验区间链完整（409 `AUDIT_CHAIN_BROKEN`）、无日志 409 `NO_AUDIT_LOGS_TO_ARCHIVE`、非法边界 400 `INVALID_ARCHIVE_BOUNDARY`，生成 `AA-*` 归档记录（`from_id/to_id/entry_count/first_hash/last_hash`），保留源日志；`listAuditArchives`（`GET /api/audit/archives`）；`/api/audit` 读需 `audit:read`、写需 `platform:write`。

### 1.5 MRP 深化（落地 v0.8.0 §6.5）
- **调拨运输能力 / 在途分桶**：`item_sources` 增加 `transfer_transit_days`（在途天数，非负，非法 400 `INVALID_TRANSIT_DAYS`）与 `max_transfer_per_day`（每日最大调拨量，非负，非法 400 `INVALID_MAX_TRANSFER_PER_DAY`）；`runMrp` 下达日按 `transport_lead_time_days + transfer_transit_days` 回推；单次调拨量超过 `max_transfer_per_day` 时按日拆分为多桶（`receipt_date = 需求日 + dayOffset`，后续批次计入对应日期供给桶），统计 `transferSplitCount`、`inTransitTransferCount`。
- **多级调拨优先级冲突消解**：按优先级顺序尝试来源仓，逐仓扣减未预留库存（`transferReserved`），不足时回退下一来源仓或本仓采购/生产；冲突/回退计数 `transferPriorityConflictCount`；建议带 `priority`（`itemPriorities` 映射，0–100 权重）。
- **自动 firm 计划队列重排**：`autoFirmDays > 0` 时可行建议按收料日窗口自动置 `FIRMED`，随后对 `status='FIRMED'` 且 `receipt_date <= firmUntil` 的建议按 `receipt_date, release_date, id` 重排 `queue_seq = 1..n`，统计 `autoFirmedCount`、`refirmedCount`（模拟运行同步按序编号）。
- **能力均衡优先级权重**：`runMrp({levelCapacity, capacityPriorityWeight, itemPriorities})` 在有限产能基础上按 `priority × capacityPriorityWeight` 降序优先分配工时（`priorityWeightedCount` 统计加权提案数）。
- **预测版本对比与分组织分析**：`getForecastAccuracy({from, to})` 增加 `byVersion`（各 `forecast_version` 对同一实际销量的 `forecastTotal/actualTotal/biasPercent/mapePercent/accuracyPercent`，按 MAPE 升序）与 `byOrgUnit`（按销售订单 `org_unit_id` 汇总 `orderCount/actualQuantity`）。
- **组织范围需求**：`runMrp({scopeOrgUnitIds})` 仅将指定组织单元的销售订单需求纳入净算（`o.org_unit_id IN (...)`）。
- **what-if 差异明细与敏感性分析**：`runWhatIfScenarios` 返回 `baseline{summary, proposalCount, totalPlannedQuantity}`，每个情景增加 `deltas`（各指标差值 + `totalPlannedQuantity`）、`differenceDetails{added, removed, changed}`（按物料/仓库/类型/收料日/来源仓聚合，最多各 100 条，`changed` 含 `baseQuantity/delta`），顶层 `sensitivity[]` 按覆盖参数聚合 `scenarioCount/values/totalProposalDelta/totalQuantityDelta/maxAbsQuantityDelta/averageProposalDelta/averageQuantityDelta` 并按影响降序。

### 1.6 退供应商与采购（落地 v0.8.0 §6.6）
- **税额尾差手工调整**：`reverseSupplierReturnInvoice` 支持 `taxAdjustmentCents`（|调整| > 100000 400 `INVALID_TAX_ADJUSTMENT`，调整后税额为负 409 `INVALID_TAX_ADJUSTMENT`）；返回 `computedTaxCents/taxAdjustmentCents/taxCents/amountCents`，写 `purchase_invoice_reversals.tax_adjustment_cents`，凭证行 2223 按调整后税额入账。
- **红字发票作废流转**：`voidPurchaseInvoiceReversal(reversalId, {voidDate?, reason?})`（`POST /api/quality/purchase-invoice-reversals/:id/void`）对已过账红字发票过账反向凭证（借 1405 + 借 2223 / 贷 2203，`eventType='PURCHASE_RETURN_TAX_VOID'`），置 `status='VOIDED'`、`voided_at/void_voucher_id/void_reason`，恢复 `supplier_return_lines.reversed_quantity` 与供应商子账 `open_amount_cents`（状态 `OPEN`），返回 `restoredQuantity/subledgerOpenCents/voidVoucherNo`；不存在 404 `REVERSAL_NOT_FOUND`、已作废 409 `REVERSAL_ALREADY_VOIDED`、未过账 409 `REVERSAL_NOT_POSTED`、非法日期 400 `INVALID_VOID_DATE`。
- **换货逐行核销与超换货拦截**：`receivePurchaseOrder` 对换货补货采购订单按退货明细行累计 `supplier_return_lines.replaced_quantity`，收货数量超过该物料退货数量 409 `REPLACEMENT_OVER_RETURN`；返回 `replacementStatus`（`RECEIVED/PARTIAL/PENDING`）与 `replacementLines[]`。
- **索赔单与绩效/准入联动**：新增 `supplier_claims` 与 `createSupplierClaim/listSupplierClaims/decideSupplierClaim`（`GET/POST /api/quality/supplier-claims`、`POST /api/quality/supplier-claims/:id/decision`）：`claimType` 枚举 `QUALITY/DELAY/PRICE/OTHER`（400 `INVALID_CLAIM_TYPE`）、金额 > 0（400 `INVALID_CLAIM_AMOUNT`）、原因必填（400 `CLAIM_REASON_REQUIRED`）、关联退货/检验批校验（`CLAIM_RETURN_SUPPLIER_MISMATCH`/`INSPECTION_LOT_NOT_FOUND`）；批准过账 借 2203 应付账款 / 贷 6601 销售费用（`eventType='SUPPLIER_CLAIM'`，`sourceId=claim.id` 幂等），驳回无凭证（`CLAIM_NOT_OPEN`/`INVALID_CLAIM_DECISION`）；`getSupplierPerformance` 增加 `claimCount/openClaimCount/approvedClaimCount/claimAmountCents`、`claimPenalty = min(10, 批准×3 + 未决×2)`、`admissionStatus`（D 级或有未决索赔 `SUSPENDED`；有已批准索赔 `REVIEW`；否则 `QUALIFIED`）、`recommendation`；`autoSuspend`（`GET /api/quality/supplier-performance?autoSuspend=true`、`POST /api/quality/supplier-performance/evaluate` 默认 `true`）将 `SUSPENDED` 且启用的供应商置停用，返回 `suspendedSuppliers/autoSuspendApplied/suspendedCount`。

## 2. 数据模型（V010）

- 迁移文件：`src/database/{sqlite,mysql}/migrations/V010__boundary_v081.sql`；`db.js` 迁移白名单加入 `V010`。
- 新增 8 张表：`setup_matrices`、`subcontract_price_tiers`、`load_plans`、`shipment_packages`、`shipment_tracking_events`、`field_permission_policies`、`audit_archives`、`supplier_claims`（`supplier_claims` 建表即含 `created_by/voucher_id` 列）。
- 既有表新增 31 列：`warehouse_locations.zone_code/pick_order/capacity`；`warehouse_waves.strategy`；`items.setup_group`；`subcontract_orders.loss_rate_percent`；`subcontract_order_components.loss_quantity`；`companies.ownership_percent`；`purchase_orders/sales_orders/production_orders.org_unit_id`；`production_orders.approval_status`；`production_operations.machine_no`；`item_sources.transfer_transit_days/max_transfer_per_day`；`purchase_invoice_reversals.status/tax_adjustment_cents/voided_at/void_voucher_id/void_reason/updated_at`；`supplier_return_lines.replaced_quantity`；`shipments.load_plan_id/freight_cost_cents/freight_settled_flag`；`audit_logs.prev_hash/entry_hash`；`fixed_assets.revaluation_date/accumulated_at_revaluation_cents`；`mrp_proposals.priority/queue_seq`。
- 索引（11 个，含 3 个唯一索引）：`uniq_setup_matrices(work_center_id, from_group, to_group)`、`uniq_subcontract_price_tiers(supplier_id, item_id, min_quantity)`、`uniq_shipment_packages(shipment_id, package_id)`、`idx_load_plans_status`、`idx_shipment_tracking_events_shipment`、`idx_field_permission_policies_entity`、`idx_audit_archives_range`、`idx_supplier_claims_supplier`、`idx_purchase_orders_org`、`idx_sales_orders_org`、`idx_production_orders_org`。
- 种子：科目 `6601 销售费用`（EXPENSE/DEBIT）、`1811 递延所得税资产`（ASSET/DEBIT）、`2226 递延所得税负债`（LIABILITY/CREDIT）；凭证类型 `LF 运费结算 FREIGHT_SETTLEMENT`、`DT 递延所得税 DEFERRED_TAX_ACCRUAL`；字段权限策略 4 条（`customers.credit_limit_cents`、`customers.discount_percent`、`suppliers.tax_code_id`、`suppliers.payment_days`）。

## 3. 后端模块与接口

| 模块 | 主要导出 / 路由 |
| --- | --- |
| `src/backend/src/warehouse.js` | `createLocation` 分区/容量；`createWave` 策略 `LOCATION/ZONE/SERPENTINE` 与 `zoneCode` 校验、`route`；`completeWarehouseTask` 上架 `BALANCED/FIXED/EMPTY` 与容量校验 |
| `src/backend/src/packing.js` | `consolidatePackages`、`addShipmentTrackingEvent/listShipmentTracking`、`createLoadPlan/addShipmentsToLoadPlan/dispatchLoadPlan/settleLoadPlanFreight/listLoadPlans` |
| `src/backend/src/production-advanced.js` | `createSetupMatrix/listSetupMatrices`；排程换型矩阵 + 机台级分配 `machine_no`；`createSubcontractPriceTier/listSubcontractPriceTiers`；`createSubcontractOrder` 阶梯价与损耗 `loss_quantity` |
| `src/backend/src/finance-advanced.js` | `getTaxReturn` 纳税调整/法定申报表；`accruePeriodTaxes` 递延税；`getFxExposure` 货币性/非货币性；`translateStatements` 折算差额；`getConsolidationReport` 跨账簿/权益/未实现损益/NCI；`getCashFlowIndirect` EQC 细分 |
| `src/backend/src/finance-deep.js` | `revalueFixedAsset` 重估追溯折旧；`reverseFixedAssetImpairment` 减值转回 |
| `src/backend/src/platform.js` | `resolveOrgScope/getOrgHierarchySummary`；`createFieldPermissionPolicy/listFieldPermissionPolicies/maskSensitiveFields/assertFieldWritePermissions`；`parseApprovalExpr` 公式引擎与函数白名单；`decideApprovalRequest` 生产订单回写；`writeAuditLog/verifyAuditChain/archiveAuditLogs/listAuditArchives` 哈希链与归档 |
| `src/backend/src/mrp.js` | `runMrp` 在途天数/每日调拨上限分桶/优先级冲突消解/自动 firm 队列重排/能力均衡优先级权重/组织范围需求；`getForecastAccuracy` 版本对比与分组织；`runWhatIfScenarios` 差异明细与敏感性 |
| `src/backend/src/purchasing.js` | `reverseSupplierReturnInvoice` 税额尾差；`voidPurchaseInvoiceReversal` 红字作废；`createSupplierClaim/listSupplierClaims/decideSupplierClaim`；`getSupplierPerformance` 索赔与准入/自动停用 |
| `src/backend/src/operations.js` | `createMaster('items')` 写 `setup_group`；订单 `org_unit_id`；`applyOrderApproval` 覆盖生产订单；`receivePurchaseOrder` 换货逐行核销与超换货拦截 |
| `src/backend/src/server.js` | `POST /api/warehouse/packages/consolidate`、`GET/POST /api/warehouse/shipments/:id/tracking`、`GET/POST /api/warehouse/load-plans`、`POST /api/warehouse/load-plans/:id/shipments|dispatch|settle`、`GET/POST /api/production/setup-matrices`、`GET/POST /api/production/subcontract-price-tiers`、`GET /api/finance/fx-exposure`、`POST /api/finance/translation-statements`、`POST /api/finance/fixed-assets/:id/reverse-impairment`、`GET/POST /api/platform/field-permission-policies`、`GET /api/platform/org-summary`、`GET /api/audit/verify`、`GET/POST /api/audit/archives`、`POST /api/quality/purchase-invoice-reversals/:id/void`、`GET/POST /api/quality/supplier-claims`、`POST /api/quality/supplier-claims/:id/decision`、`POST /api/quality/supplier-performance/evaluate`；既有路由增强：`GET /api/orders/:type` 组织范围过滤、`POST /api/mrp/runs` 透传 `capacityPriorityWeight/itemPriorities/scopeOrgUnitIds`、`GET /api/finance/tax/return` 支持 `taxAdjustments`、`GET /api/finance/reports/consolidation` 支持 `ledgerIds/eliminateUnrealizedProfit/eliminateEquityInvestment/minorityInterest`、`GET /api/quality/supplier-performance` 支持 `autoSuspend` |

API 错误结构保持 `{ code, message, details }`；校验错误 400 `VALIDATION_ERROR`；权限映射沿用既有鉴权/权限/审计中间件（`/api/audit` 读 `audit:read`、写 `platform:write`；`/api/platform/*` 走 `platform:read/platform:write`；`/api/finance/*` 走 `finance:read/finance:write`；`/api/quality/*` 走 `quality:read/quality:write`；`/api/warehouse/*` 走 `warehouse:read/warehouse:write`；`/api/production/*` 走 `production:read/production:write`；`/api/mrp/*` 走 `mrp:read/mrp:write`）。

## 4. 前端

 `src/frontend/src/main.jsx` 与 `styles.css`：
- **登录页**：新增 `LoginPage`（未登录时全屏渲染），输入 API Token 登录并写入 `localStorage['erp_api_token']`；提供 5 个演示令牌快速填入（`adm-token-v060`、`acc-token-v060`、`wh-token-v060`、`pln-token-v060`、`aud-token-v060`）；顶栏改为显示当前登录令牌（截断）、刷新与「退出登录」按钮，退出清除令牌与本地数据并回到登录页；`token` 变化自动刷新数据。
- **深化 IV 功能入口**：侧边栏不再提供含义宽泛的“深化 IV”总入口；仓储物流、生产换型/委外、外币折算/合并、字段权限/审计、供应商质量/索赔、MRP 运输/预测分别从对应业务域菜单直接进入 `Deepening4Page` 的目标页签。

## 5. 验收标准与自动化测试结果

### 5.1 SQLite 全量回归
- 命令：`npm test`（`node --test --test-concurrency=4`，默认 SQLite）。
- 结果：**136 项测试：135 通过、1 跳过（MySQL 集成测试按设计默认跳过）、0 失败**，耗时约 68s。
- v0.8.1 新增测试文件与用例（7 个文件、20 项）：
  - `v081-workflow.test.js`（2 项）：① 库位分区/拣货顺序/容量、上架 `BALANCED/FIXED/EMPTY` 策略与容量拦截（`LOCATION_CAPACITY_EXCEEDED`、非法策略 400）；② 多包裹合单（异单/非 PACKED 校验）、物流轨迹状态流转（`DELIVERED` 关单、`EXCEPTION` 置异常）、装车计划创建/分配/发车/运费结算（借 6601 / 贷 2202、重复结算 409、未发车结算 409）。
  - `v081-production.test.js`（2 项）：① 换型矩阵按机台上组切换（同组 0 换型、不同组取矩阵）、并行机任务级分配写 `machine_no` 与含换型工时；② 委外阶梯价按数量匹配最高阶梯、损耗定额生成 `loss_quantity` 与发料数量校验。
  - `v081-finance.test.js`（4 项）：① 纳税调整（永久性差异/研发加计扣除/弥补亏损）、法定申报表结构与递延所得税计提（DTL 2226 / DTA 1811、幂等）；② 外币敞口货币性/非货币性区分、报表折算三率与差额、过账（1122/4001）、合并报表 `ownership_percent` 少数股东权益、权益/未实现内部损益抵消与 `ledgerIds` 过滤（`INVALID_OWNERSHIP`）；③ 固定资产重估追溯折旧（`retrospectiveAdjustmentCents/monthlyDepreciationAfterCents`）与减值转回（超已计提 409、超账面 409）；④ 间接法现金流 EQC 细分（1002 现金 vs 1012 现金等价物）。
  - `v081-platform.test.js`（4 项）：① 可配置字段权限策略（自定义策略掩码读取、`maskedFields`、写拦截 403 `FIELD_PERMISSION_DENIED`）；② `ORG` 订单过滤范围、组织层级汇总 `direct/rollup/totals`、审批公式条件（`expr`、非法函数 400 `INVALID_APPROVAL_CONDITION`、无脚本求值）；③ 生产订单审批回写（通过放行、驳回置 `CANCELLED` 并拦截执行）；④ 审计哈希链（`prev_hash/entry_hash` 链接、篡改检测 `ENTRY_HASH_MISMATCH`、归档 `AA-*` 与区间哈希、链断裂 409 `AUDIT_CHAIN_BROKEN`）。
  - `v081-mrp.test.js`（3 项）：① 调拨在途天数回推、每日调拨上限按日分桶（`transferSplitCount`、后续批次供给入对应日桶）与多来源优先级冲突回退（`transferPriorityConflictCount`）；② 自动 firm 队列重排（`queue_seq` 按收料日递增）与能力均衡优先级权重（高优先级先占产能）；③ 预测准确度版本对比（`byVersion`）、分组织分析（`byOrgUnit`）、组织范围需求（`scopeOrgUnitIds`）与 what-if 差异明细/敏感性（`differenceDetails.added/removed/changed`、`sensitivity[]`）。
  - `v081-purchasing.test.js`（3 项）：① 税额尾差手工调整（`computedTaxCents/taxAdjustmentCents/taxCents`）与红字发票作废（反向凭证、`reversed_quantity` 恢复、子账重开、重复作废 409）；② 换货收货逐行核销（`replaced_quantity`、`replacementStatus`）与超换货拦截 409 `REPLACEMENT_OVER_RETURN`；③ 供应商索赔创建/批准（借 2203 / 贷 6601）、驳回、绩效扣分与准入状态（`REVIEW`/`SUSPENDED`）、`autoSuspend` 自动停用。
  - `v081-server.test.js`（2 项）：真实启动 HTTP 服务（独立临时 DB）——① 治理路由：字段权限策略（读写拦截）、`ORG` 订单过滤与组织汇总裁剪、审计链校验/归档及 RBAC（`AUDITOR` 可读不可写）；② 运营路由：装车计划/轨迹/合单、换型矩阵、委外阶梯价、财务（敞口/折算/减值转回/纳税调整/合并参数）、索赔与审批、what-if 差异与敏感性。
- 既有测试更新：`migration.test.js` 版本断言扩展至 `V001–V010`，校验 V010 8 张新表、17 张表 31 个列、11 个索引（3 个唯一索引）、3 个科目、2 个凭证类型与 4 条字段权限策略；`v080-platform.test.js` 掩码调用补 `await`（`maskSensitiveFields` 改为异步）。

### 5.2 MySQL 8.0 实机集成测试
- 环境：本机 MySQL **8.0.33**（`127.0.0.1:3306`），专用测试库 `erp_agent_test`（重建为空库后执行）。
- 命令：`RUN_MYSQL_INTEGRATION=1 DB_CLIENT=mysql DB_HOST=127.0.0.1 DB_PORT=3306 DB_NAME=erp_agent_test DB_USER=root DB_PASSWORD=<本地口令> npm run test:mysql`
- 结果：`MySQL 8.0 schema migration, core ERP flows, review fixes and concurrency` **1/1 通过（0 失败，0 跳过）**，实测耗时约 8.6s。
- 覆盖范围：V001–V010 迁移；V010 8 张新表、31 列、11 个索引、科目 `6601/1811/2226`、凭证类型 `LF/DT`、字段权限策略 `>= 4`；既有 v0.4.x–v0.8.0 全量回归；v0.8.1 流程：换型矩阵与阶梯价、装车计划/发车/轨迹/运费结算（6601/2202）、外币敞口/报表折算/减值转回、税额尾差红冲与作废、索赔创建/批准（2203/6601）、字段权限脱敏与写拦截、`ORG` 组织/汇总/`resolveOrgScope`、审批公式策略、审计链/归档、MRP 调拨分桶/自动 firm 队列/what-if 差异与敏感性；最终试算平衡 `balanced === true`。

### 5.3 MySQL 升级验证（真实 V009 → V010）
- 在 `erp_agent_upgrade_test` 导入 v0.8.0 发布版 `init.sql`（V001–V009，119 张表、9 条迁移、38 个科目）并写入自定义数据（物料/客户/供应商/库位）。
- 升级前：`schema_migrations=V001..V009`，总表数 **119**，科目 **38**。
- 升级后：`schema_migrations=V001..V010`，总表数 **127**（119 + 8 新表），新表 8 个，V010 新增列 31、索引 11，科目 38 → **41**（+3：`6601/1811/2226`），凭证类型 2 个（`LF/DT`），字段权限策略 4 条；自定义数据（物料/客户/供应商/库位）全部保留；旧审计日志无哈希，`verifyAuditChain` 跳过不误报。

### 5.4 SQLite 升级验证（真实 V009 → V010）
- 临时 SQLite 文件导入 v0.8.0 发布版 `init.sql`（120 张表、9 条迁移、38 个科目）并插入自定义物料/客户。
- 升级后：表 120 → **128**（+8 新表），新表 8 个，`warehouse_locations` 3 列、`items.setup_group`、`mrp_proposals.priority/queue_seq` 等 31 列到位，V010 索引 11 个，科目 38 → 41（+3），凭证类型 2、字段权限策略 4，自定义物料/客户保留。

### 5.5 构建与最终结果
- `npm run build` 通过（Vite 7.3.8，产物 `dist/assets/index-*.js` 约 529 kB，gzip 约 134 kB；`dist/assets/index-*.css` 约 12.7 kB）。
- 全量 `npm test` 实测输出：`tests 136`、`pass 135`、`fail 0`、`skipped 1`（MySQL 集成默认跳过）。

## 6. 边界与未实现（不得标记为已完成）

以下内容在本版本中**未完整实现**或仅为部分实现，保持为后续版本或明确边界：

1. **仓储**：波次策略为 `LOCATION/ZONE/SERPENTINE` 确定性排序（非数学最优路径求解，未考虑拣货员实时位置/行走距离矩阵）；上架策略为 `BALANCED/FIXED/EMPTY` 启发式（非全局库位优化，容量为 0 的库位视为不限容量）；装车计划仅记录承运商/车牌/发车日期并支持发车与运费结算，**未实现**车辆装载体积/重量校验、多段运输与运费分摊到订单行。
2. **生产**：换型矩阵按“机台上一任务组 → 当前组”查表（同一机台顺序相关），未覆盖颜色/清洗等二级属性与跨工作中心换型；并行机分配为逐工序最早完工贪心（非全局优化排程）；委外阶梯价按数量匹配单一阶梯（未支持供应商协议价/有效期/币种），损耗定额为统一损耗率（未按组件分别定额或按损耗数量退料）。
3. **财务**：法定申报表为结构化 JSON 汇总（`statutoryReturns.vatReturn/surtaxReturn/incomeTaxReturn`），**未实现**税局标准报文格式与申报表附表；递延所得税按传入 `deferredTaxCents` 计提（未按暂时性差异明细自动计算、未区分税率变动）；外币报表折算采用“资产负债期末率、权益历史率、损益平均率”的简化三率法（未按科目/币种细分汇率，未生成合并折算差额分摊至少数股东权益）；合并报表按 `ledgerIds` 汇总同公司账簿并支持参数化抵消（未实现内部交易自动识别、逐笔对账与递延税抵消）；固定资产重估追溯折旧按已使用月数比例重述累计折旧（未重述以前年度折旧费用与留存收益）；减值转回上限为已计提减值与可折旧成本，未按可收回金额评估模型；间接法现金流营运资本仍按科目类型近似归集，EQC 细分为现金（1001/1002）与现金等价物（1012 等）两类。
4. **平台**：`ORG` 单据级过滤覆盖采购/销售/生产订单与 MRP 销售需求范围（库存/凭证/报表未按组织过滤）；字段权限策略覆盖主数据读取掩码与写入拦截（未覆盖全部实体与列表导出/报表字段）；审批公式引擎为受限表达式语言（`and/or/not/contains/in/len`、比较与算术，无变量函数扩展/无脚本执行），公式错误在创建策略时校验；审批回写覆盖采购/销售/生产订单的 `approval_status` 与驳回取消，**未实现**审批通过自动下达/释放冻结等业务动作；审计链为应用层 SHA-256 链（非外部 WORM 存储/签名），归档记录源日志保留（未做冷数据物理迁移）。
5. **MRP**：调拨运输能力仅 `max_transfer_per_day` 每日上限分桶（无车辆数/运力总量约束、无多物料拼载）；多级调拨优先级冲突为顺序扣减与回退（非全局优化/跨链合并）；自动 firm 队列重排仅按收料日/下达日排序 `queue_seq`（未做产能/齐套约束下的队列优化与例外维护）；能力均衡优先级权重为按权重排序的贪心分配（未与工序级排程联动）；预测版本对比为同口径 MAPE 汇总（未做版本切换审计/发布流程），分组织分析仅按销售订单 `org_unit_id` 汇总实际需求；what-if 差异明细按聚合键比较（最多各 100 条），敏感性按覆盖参数简单平均（非统计回归/多因素交互）。
6. **退供应商与采购**：税额尾差为单次手工调整（±1000 元内），未做多轮调整与审批；红字发票作废为反向凭证 + 恢复数量/子账（未做跨期作废与重新开具流程）；换货逐行核销按物料累计（同物料多退货行按顺序核销），未做批次级核销；索赔单为单级审批（APPROVE/REJECT），绩效与准入联动为 `SUSPENDED/REVIEW/QUALIFIED` 与自动停用（未实现与授标/询报价的自动拦截联动）。
7. **其他**：前端已提供登录页与按业务域组织的菜单，但仍为本地演示工作台（令牌保存在 `localStorage`，无会话过期/刷新令牌）；无备份/高可用与多租户隔离；`seed-dashboard` 等演示数据与种子 Token 仅用于本地演示与测试，不得暴露到公网。

## 7. 版本与发布

- 版本号 0.8.0 → **0.8.1**（`package.json`、`src/backend/package.json`、`src/frontend/package.json`）。
- 迁移版本追加 `V010`，不改写 V001–V009；`init.sql`/`seed-config.sql` 同步包含 V010 结构、索引、科目、凭证类型与字段权限策略种子。
- 发布提交打标签 `v0.8.1` 并推送远端 `master` 与标签。

## 8. 菜单分组可用性优化（工作区增补）

- 侧边栏按工作台、基础资料、采购、销售、生产、质量、仓储、计划、财务等业务域分组，并支持展开/折叠。
- 原“深化 II/III/IV”跨模块页签提供模块直达入口；导航选择后直接打开对应页签，避免用户先猜功能归属再在混合页中查找。
- 首页对各模块数据采用容错加载，某个无权限数据源不再阻断其他可访问模块；跨域深化页只加载当前选中的业务页签数据。
- 财务入口使用职责名称：总账、成本与月结；资金、税务与固定资产；财务报表与多账簿；外币折算与合并报表。
- 验收：所有可访问模块都有唯一导航项；点击入口后页面标题与打开页签一致；刷新当前模块入口可用；窄视口下侧边栏可滚动到全部分组。
