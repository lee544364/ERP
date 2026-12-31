# ERP agent v0.7.0 —— 仓储自动任务与包装发运、有限产能排程与外协、外币与平行账簿、审批矩阵与公司数据域、MRP 有限产能与多来源

> 版本：v0.7.0（2026-12-31）
> 依据：`doc/prd/erp-complete/prd.md`、`architecture.md`、`doc/prd/erp-complete/review-response.md` 第六节路线项与 `doc/prd/v0.6.0/prd.md` 第 6 节“边界与未实现”
> 原则：只声明本版本已实现并经自动化测试覆盖的能力；未完整实现的部分在“边界与未实现”中明确列出，不按已完成计。

## 1. 目标与范围

v0.7.0 逐项落地 v0.6.0 第 6 节列为“未实现/边界”的条目，保持模块化单体架构与双数据库方言（SQLite `node:sqlite` / MySQL 8.0 `mysql2/promise`），数据库结构唯一真源仍为 `src/database/schema/tables.js` → `src/database/generate.js`。新增迁移 `V008`，不改写 V001–V007。

### 1.1 仓储执行（落地 v0.6.0 边界）
- 上架 / 拣货任务自动生成：采购收货（`receivePurchaseOrder`）按收货行生成 `PUTAWAY` 任务（`source_type='PURCHASE_RECEIPT_LINE'`，来源为收货行 id，`created_by='system'`）；销售订单创建（`createSalesOrder`）按订单行生成 `PICK` 任务（`source_type='SALES_ORDER_LINE'`，来源为订单行 id），数量为订单行数量。
- 独立包装发运工作站 `packing.js`：`packSalesOrder(orderId, lines?)` 把未发货未包装数量（或指定行数量）装入包装单 `packages/package_lines`（`PKG-*`），校验订单状态（`ORDER_NOT_EXECUTABLE`）、行存在（`SALES_LINE_NOT_FOUND`）、重复行（`DUPLICATE_ORDER_LINE`）、数量为正（`INVALID_QUANTITY`）与可包装上限（`PACK_OVER_ORDER`）；`shipPackage(packageId)` 校验 `PACKED` 状态（`PACKAGE_NOT_PACKED`）、以 `UPDATE ... WHERE status='PACKED'` 原子抢占后调用销售交付流程，失败回滚包装状态为 `PACKED`，成功写回 `status='SHIPPED'`、`delivery_no`（`DLV-*`）、`shipped_at`；`listPackages` 返回包装单及明细。
- 波次排序优化**未实现**（见第 6 节）。

### 1.2 生产（落地 v0.6.0 边界）
- 工序有限产能排程 `production-advanced.js` `scheduleProductionOperations({startDate,horizonDays})`：对 `OPEN/IN_PROGRESS` 生产订单未完工工序，按生产订单交期（无交期排最后）→ 下单日 → id 排序，按工序顺序前推分配；工作中心日产能取工作中心 `daily_capacity_minutes`（默认 480）与工厂日历当日 `capacity_minutes`，跳过非工作日；结果写回 `production_operations.scheduled_start_date/scheduled_end_date/scheduled_minutes`；返回 `scheduledOrderCount`、`lateOrderCount` 与逐订单工序排程明细；非法起始日期 400 `INVALID_START_DATE`。
- 外协（委外）：
  - 外协订单 `createSubcontractOrder`：校验供应商/仓库/物料（400）、外协成品必须有有效 BOM（409 `BOM_NOT_FOUND`），按 BOM 单耗生成 `subcontract_order_components` 组件需求（`required_quantity = 数量 × 单耗`），单号 `SCO-*`，状态 `OPEN`。
  - 委外发料 `issueSubcontractMaterials`：对未发足的组件按需求仓库可用库存发料，不足 409 `INSUFFICIENT_STOCK`，按移动平均成本扣减库存并过账 `SUBCONTRACT_ISSUE`（借 1408 在制 / 贷 1405 库存商品），记录组件 `issued_quantity/issued_cost_cents`；全部已发 409 `SUBCONTRACT_NOTHING_TO_ISSUE`。
  - 委外收货 `receiveSubcontractOrder`：组件未全部发料 409 `SUBCONTRACT_MATERIAL_NOT_ISSUED`；超收 409 `SUBCONTRACT_OVER_RECEIPT`；按发料成本比例分摊材料成本 + 加工费（`fee_unit_cents × 数量`）确定入库单位成本并入成品库存（`SUBCONTRACT_RECEIPT`），凭证 借 1405 / 贷 1408（材料成本）/ 贷 2203（加工费），加工费生成供应商未清项（单据类型 `SC`），按累计收货置 `PARTIAL/CLOSED`，已关闭订单 409 `ORDER_NOT_EXECUTABLE`。
  - `listSubcontractOrders` 返回订单 + 组件 + 收货记录。

### 1.3 财务（落地 v0.6.0 边界）
- 外币业务单据与账簿折算：
  - 采购订单/销售订单支持 `currencyCode/exchangeRate/companyId`（`resolveCurrencyRate`：缺省按单据日期取汇率表，本位币为 1，无汇率 400 `EXCHANGE_RATE_NOT_FOUND`）；订单、发票、往来未清项记录币种与汇率（`subledger_items.exchange_rate`）；发票 `amount_cents` 为按汇率折算的本位币金额，`foreign_amount_cents` 为外币金额（以分表示）；凭证书写本位币。
  - 汇兑重估 `runFxRevaluation`：按期间期末（或指定日期、`rates` 覆盖汇率）对未清外币应收/应付重估，差额过账 6604 汇兑损益（借/贷 1122 应收或 2203 应付），并更新未清项本位币余额与汇率；返回 `currencies[]`（期末汇率、应收差额、应付差额、净差额、项目数）、`totalNetDiffCents`、`voucherNo`；同一期间同一币种重复重估 409 `FX_REVALUATION_EXISTS`（唯一索引 `uniq_fx_revaluations_period`）；日期非法 400 `INVALID_REVALUATION_DATE`，期间不存在 404 `PERIOD_NOT_FOUND`；`listFxRevaluations` 支持按期间查询。
- 平行账簿自动规则 `createLedgerRule/listLedgerRules`：定义源账簿→目标账簿、事件类型（`*` 为全部）、源科目→目标科目、折算比例（基点，默认 10000 = 100%）；源凭证过账后在同一事务内按规则生成镜像凭证（`vouchers.source_voucher_id` 指向源凭证），仅镜像匹配规则的科目行，目标账簿凭证必须借贷平衡，否则 409 `LEDGER_RULE_UNBALANCED` 并回滚源业务；重复规则 409 `LEDGER_RULE_EXISTS`；同账簿 400 `LEDGER_RULE_SAME_LEDGER`；账簿/科目不存在 400；比例越界 400 `INVALID_MULTIPLIER`。
- 税码有效期与多税行：`createTaxCode` 支持 `effectiveFrom/effectiveTo`（日期真实性与先后校验 `INVALID_TAX_PERIOD`/`INVALID_EFFECTIVE_FROM`）；`loadEffectiveTaxCode` 与 `calculateTax` 校验税码有效性与税种类型（`TAX_CODE_NOT_EFFECTIVE` 409、`TAX_TYPE_MISMATCH` 400）；销售开票支持行级税码 `invoiceSalesOrder(orderId, [{lineId, quantity, taxCode}])`：行级 `tax_code_id/tax_rate/tax_amount_cents` 落库，不同行可适用不同税率，汇总写入发票头，凭证 借 1122 / 贷 6001 / 贷 2222；无效税码 409 整笔回滚。
- 纳税申报汇总 `getTaxReturn`：销项按行税码/税率汇总（`output.byRate[]`，税码为空时按发票头税率兜底）、进项按采购发票税率汇总（`input.byRate[]`）、`reversedInputTaxCents`（退供应商红冲税额）、`netTaxPayableCents = 销项 − 进项 + 进项转出`。
- 现金流量表 `getCashFlowStatement`：直接法，按含现金科目（1001/1002/1012）凭证的对方科目归集经营（默认）/投资（1601/1602/1603/1611）/筹资（权益类或 2001/2501/2502），返回三段 `items/totalCents`、`netChangeCents`、`openingCashCents/closingCashCents` 与 `reconciles`（期初 + 净变动 = 期末）；支持 `ledgerId` 隔离。
- 所有者权益变动表 `getEquityStatement`：按权益类科目展示期初、本期变动、期末与合计，并给出本期净利润与含损益权益合计；支持 `ledgerId`。

### 1.4 平台治理（落地 v0.6.0 边界）
- 公司数据域：`app_users` 增加 `company_id/data_scope`（`ALL`/`COMPANY`）；`createUser` 校验 `COMPANY` 必须带公司（400 `COMPANY_REQUIRED`）、数据范围枚举（`INVALID_DATA_SCOPE`）、公司存在（`COMPANY_NOT_FOUND`）、角色存在（`ROLE_NOT_FOUND`）、用户名唯一（409 `USER_EXISTS`）；认证（`authenticateToken`）返回 `dataScope/companyId/roleCode/permissions`；公司范围用户创建采购/销售订单强制归属本公司（忽略请求 `companyId`），订单列表（采购/销售/生产）按 `company_id` 过滤；列表接口返回 `data_scope/company_id/company_name`。
- 多级可配置审批矩阵：`approval_policies`（单据类型、最小/最大金额区间、步骤序号、要求角色；`(request_type, step_no)` 唯一，重复 409 `APPROVAL_POLICY_EXISTS`；金额区间倒挂 400 `INVALID_AMOUNT_RANGE`；步骤序号非法 400 `INVALID_STEP_NO`）；`submitApprovalRequest` 按请求类型与金额匹配策略步骤生成 `approval_steps`（`PENDING`/`WAITING`），返回 `currentStep/totalSteps/steps`；无匹配策略时 `totalSteps=0`，单步审批直接生效；`decideApprovalRequest` 校验步骤角色（403 `APPROVAL_ROLE_MISMATCH`）、maker-checker（409 `MAKER_CHECKER_VIOLATION`）、非待审批（409 `APPROVAL_NOT_PENDING`），按步骤推进（下一步 `PENDING`、其余 `WAITING`），驳回时后续步骤置 `CANCELLED`，最终 `APPROVED/REJECTED`；`getApprovalRequest` 返回步骤明细（`approver/note/status`）。

### 1.5 MRP 深化（落地 v0.6.0 边界）
- 多来源调拨与运输提前期：`item_sources`（物料、需求仓库、来源仓库、优先级、运输提前期工作日；唯一约束/重复 409 `ITEM_SOURCE_EXISTS`）；MRP 对需求仓短缺按优先级（1 最高）取来源仓生成 `STOCK_TRANSFER` 建议（`release_date` 按运输提前期工作日回推、`receipt_date` 为需求日），来源仓生成 `STOCK_TRANSFER_DEMAND` 依赖需求；无来源配置时回退单仓采购/生产建议。
- 预测消耗策略与多版本预测：`createDemandForecast` 支持 `forecastVersion`（默认 `BASELINE`，非法编码 400 `INVALID_FORECAST_VERSION`）；`runMrp` 支持 `forecastConsumptionStrategy`（`NEAREST/FORWARD/BACKWARD`，非法 400 `INVALID_CONSUMPTION_STRATEGY`）与 `forecastVersion`（仅消耗指定版本预测）；`mrp_runs` 落库 `forecast_consumption_strategy/forecast_version`；`listDemandForecasts` 支持按状态与版本过滤。
- 物料级时界：`items.time_fence_days`（>0 时覆盖运行级 `timeFenceDays`），时界内需求冻结计 `INSIDE_TIME_FENCE`，时界外再形成提案。
- 有限产能 MRP（CRP）：`runMrp({ finiteCapacity: true })` 对计划生产订单按工作中心路由工时（`standard_minutes_per_unit × 数量`）与工作中心日产能（`daily_capacity_minutes`，回退 480）顺延 `release_date/receipt_date`，标记例外 `CAPACITY_DELAYED`、汇总 `capacityDelayedCount`，`mrp_runs.finite_capacity` 落库。
- 路由参数接线：`POST /api/mrp/runs` 透传 `forecastConsumptionStrategy/forecastVersion/finiteCapacity`；`GET /api/mrp/forecasts` 支持 `forecastVersion` 过滤。

### 1.6 退供应商换货与采购发票红冲（落地 v0.6.0 边界）
- 退供应商 `createSupplierReturn` 支持 `purchaseInvoiceId`（校验存在 404 `PURCHASE_INVOICE_NOT_FOUND`、供应商一致 400 `INVOICE_SUPPLIER_MISMATCH`）与 `replacement: true`（按退货数量与库存成本价自动生成补货采购订单 `PO-*`，返回 `replacementOrderId/replacementOrderNo`），落库 `supplier_returns.purchase_invoice_id/replacement_order_id`。
- 采购发票红冲 `reverseSupplierReturnInvoice(returnId, {purchaseInvoiceId?, reversalDate?})`：仅 `POSTED` 退供应商单可红冲（409 `SUPPLIER_RETURN_NOT_POSTED`），重复红冲 409 `SUPPLIER_RETURN_ALREADY_REVERSED`，必须关联采购发票（400 `PURCHASE_INVOICE_REQUIRED`），累计红冲金额不得超过发票金额（409 `REVERSAL_OVER_INVOICE`）；生成红字发票 `PR-*`（`purchase_invoice_reversals`）与凭证 借 2203 应付 / 贷 1405 库存商品 / 贷 2223 应交税费-进项税额转出（`PURCHASE_RETURN_TAX`），按红冲金额减少原发票未清应付并更新往来状态，返回 `subledgerOpenCents`；`listPurchaseInvoiceReversals` 返回红字发票、原发票号、退货单号与凭证号；红冲税额计入 `getTaxReturn.reversedInputTaxCents`。

## 2. 数据模型（V008）

- 迁移文件：`src/database/{sqlite,mysql}/migrations/V008__deepening_v070.sql`；`db.js` 迁移白名单加入 `V008`。
- 新增 11 张表：`item_sources`、`approval_policies`、`approval_steps`、`ledger_rules`、`subcontract_orders`、`subcontract_order_components`、`subcontract_receipts`、`fx_revaluations`、`purchase_invoice_reversals`、`packages`、`package_lines`。
- 既有表新增 34 列：`items.time_fence_days/tax_code_id`；`purchase_orders.currency_code/exchange_rate/company_id`；`sales_orders.currency_code/exchange_rate/company_id`；`production_orders.company_id`；`vouchers.source_voucher_id`；`purchase_invoices.currency_code/exchange_rate/foreign_amount_cents`；`sales_invoices.currency_code/exchange_rate/foreign_amount_cents`；`sales_invoice_lines.tax_code_id/tax_rate/tax_amount_cents`；`subledger_items.exchange_rate`；`mrp_runs.forecast_consumption_strategy/finite_capacity`；`production_operations.scheduled_start_date/scheduled_end_date/scheduled_minutes`；`approval_requests.current_step/total_steps`；`app_users.company_id/data_scope`；`supplier_returns.purchase_invoice_id/replacement_order_id`；`tax_codes.effective_from/effective_to`；`demand_forecasts.forecast_version`。
- 索引（8 个）：`idx_item_sources_item`、`idx_approval_steps_request`、`idx_ledger_rules_source`、`idx_subcontract_orders_status`、`idx_packages_order`、`idx_purchase_invoice_reversals_invoice` 与唯一索引 `uniq_approval_policies_type_step(request_type, step_no)`、`uniq_fx_revaluations_period(period_code, currency_code)`。
- 种子：科目 `6604 汇兑损益`（EXPENSE/DEBIT）、`2223 应交税费-进项税额转出`（LIABILITY/CREDIT）；映射 `SUBCONTRACT_ISSUE`（借 1408 / 贷 1405）；凭证类型 `FX`（汇兑重估 `FX_REVALUATION`）、`SU`（外协发料 `SUBCONTRACT_ISSUE`）、`SF`（外协收货 `SUBCONTRACT_RECEIPT`）、`RE`（退供应商进项转出 `PURCHASE_RETURN_TAX`）。

## 3. 后端模块与接口

| 模块 | 主要导出 / 路由 |
| --- | --- |
| `src/backend/src/finance-advanced.js`（新） | `createLedgerRule/listLedgerRules/runFxRevaluation/listFxRevaluations/getCashFlowStatement/getEquityStatement/getTaxReturn` |
| `src/backend/src/production-advanced.js`（新） | `scheduleProductionOperations/createSubcontractOrder/listSubcontractOrders/issueSubcontractMaterials/receiveSubcontractOrder` |
| `src/backend/src/packing.js`（新） | `packSalesOrder/shipPackage/listPackages` |
| `src/backend/src/accounting.js` | 外币折算与平行账簿镜像：`postJournal` 按 `ledger_rules` 生成目标账簿凭证（`source_voucher_id`，不平衡 409 `LEDGER_RULE_UNBALANCED`） |
| `src/backend/src/operations.js` | 采购/销售订单外币字段与公司归属；销售开票行级税码与多税率；采购收货自动上架任务、销售下单自动拣货任务 |
| `src/backend/src/purchasing.js` | `createSupplierReturn` 扩展（关联发票/换货补货单）；新增 `reverseSupplierReturnInvoice/listPurchaseInvoiceReversals` |
| `src/backend/src/mrp.js` | `createItemSource/listItemSources`；`runMrp` 扩展 `forecastConsumptionStrategy/forecastVersion/finiteCapacity`、物料级时界、多来源运输提前期与 `CAPACITY_DELAYED` 有限产能顺延；`createDemandForecast/listDemandForecasts` 预测版本 |
| `src/backend/src/finance-deep.js` | `createTaxCode` 有效期字段；`loadEffectiveTaxCode` 有效期/税种校验 |
| `src/backend/src/platform.js` | `createUser/listUsers/authenticateToken` 公司数据域；`createApprovalPolicy/listApprovalPolicies`；`submitApprovalRequest/decideApprovalRequest/getApprovalRequest` 多级步骤 |
| `src/backend/src/server.js` | v0.7.0 路由：`GET /api/finance/reports/cash-flow|equity`、`GET /api/finance/tax/return`、`GET/POST /api/finance/fx-revaluations`、`GET/POST /api/finance/ledger-rules`、`GET/POST /api/platform/approval-policies`、`POST /api/production/schedule`、`GET/POST /api/production/subcontract-orders`、`POST .../issue-materials|receive`、`GET/POST /api/warehouse/packages`、`POST /api/warehouse/packages/:id/ship`、`POST /api/quality/supplier-returns/:id/reverse`、`GET /api/quality/purchase-invoice-reversals`、`GET/POST /api/mrp/item-sources`；`POST /api/mrp/runs` 与 `GET /api/mrp/forecasts` 透传新参数 |

API 错误结构保持 `{ code, message, details }`；校验错误 400 `VALIDATION_ERROR`；权限映射新增路由沿用既有鉴权/权限/审计中间件（如 `/api/platform/approvals*` 读取需 `platform:read`，写操作需 `finance:approve` 等）。

## 4. 前端

`src/frontend/src/main.jsx` 新增导航与页面，并对既有页面做增量增强：
- **财务深化 II**（`FinanceAdvancedPage`）：三页签——现金流量表（经营/投资/筹资明细、期初期末衔接校验）+ 所有者权益变动表 + 增值税申报汇总（销项/进项按税率、进项转出、应纳税额）；外币期末重估（期间、执行、币种明细与历史记录）；平行账簿规则（新建映射、比例基点与列表）。
- **业财深化 II**（`OperationsAdvancedPage`）：四页签——生产排程与外协（有限产能排程结果与工序日期、外协订单创建/发料/收货）；包装发运（按剩余未发数量生成包装单、整单发运）；多来源调拨（来源仓库、优先级、运输提前期配置与列表）；退供应商与红冲（登记退货可选关联发票与换货、红冲与红字发票记录）。
- **销售订单**（`OrderPage`）：外币币种/汇率输入；开票可按行税码（输入税码后按未开票数量逐行开票）。
- **MRP 深化**（`MrpDeepPage`）：预测版本录入与列表；运行参数新增预测消耗策略、预测版本、有限产能；运行列表显示有限产能标记；异常标签补充 `STOCK_TRANSFER/INSIDE_TIME_FENCE/CAPACITY_DELAYED`。
- **平台治理**（`PlatformPage`）：用户创建增加所属公司与数据范围（列表展示公司/数据范围）；审批页签增加多级审批策略维护、审批步骤明细查看（当前步骤/总步骤/步骤状态/审批人/意见）。

## 5. 验收标准与自动化测试结果

### 5.1 SQLite 全量回归
- 命令：`npm test`（`node --test --test-concurrency=4`，默认 SQLite）。
- 结果：**100 项测试：99 通过、1 跳过（MySQL 集成测试按设计默认跳过）、0 失败**（见第 5.4 节最终复跑输出）。
- v0.7.0 新增测试文件与用例（共 6 个文件、15 项）：
  - `finance-v070.test.js`（3 项）：① 外币销售/采购订单与发票折算、汇率 7.0→7.5 后 `runFxRevaluation` 生成 借 1122 / 贷 2203 / 贷 6604 凭证、未清项重估与重复/非法日期/期间错误分支；② 平行账簿规则镜像凭证（源凭证→目标账簿凭证 `source_voucher_id`、分录与账簿试算平衡隔离、规则错误分支、比例不平衡 409 回滚）；③ 税码有效期校验、行级多税率销售发票（VAT13/VAT9 行税额与凭证）、`getTaxReturn` 汇总、现金流量表与权益变动表校验（含账簿隔离与 404 分支）。
  - `production-v070.test.js`（4 项）：① 有限产能排程写回工序日期并跳过非工作日（OP10/OP20 各 300 分钟、非工作日顺延、非法起始日）；② 外协发料（借 1408 / 贷 1405）、收货（材料成本 + 加工费入库、应付未清项、分次收货 PARTIAL→CLOSED、超收/未发料/重复发料错误分支）；③ 采购收货自动 PUTAWAY 任务、销售下单自动 PICK 任务（来源类型与来源 id）；④ 包装工作站分批包装与整单发运（超包 409、重复发运、部分/全部发运与库存扣减）。
  - `platform-v070.test.js`（2 项）：① 用户公司数据域创建、Token 认证暴露范围、默认 `ALL` 与错误分支；② 审批策略创建与多级审批（金额区间分档、角色不匹配 403、maker-checker 409、步骤推进与驳回取消后续步骤、无策略单步通过）。
  - `supplier-return-v070.test.js`（1 项）：退供应商关联发票与换货补货采购单、发票红冲（借 2203 / 贷 1405 / 贷 2223）、往来未清减少、超发票金额 409、重复红冲、金额为零/未关联发票/不存在等错误分支与纳税申报进项转出。
  - `mrp-v070.test.js`（4 项）：① 多来源优先级与运输提前期（来源仓选择、调拨下达日回推、来源仓采购申请）；② 预测消耗策略 FORWARD/BACKWARD/NEAREST 与预测版本过滤（`mrp_runs` 落库）；③ 物料级时界覆盖运行级时界（`timeFenceSkippedCount/INSIDE_TIME_FENCE` 与后续提案）；④ 有限产能 MRP 依据工作中心产能顺延计划生产订单（`capacityDelayedCount/CAPACITY_DELAYED`、`mrp_runs.finite_capacity`）。
  - `server-v070.test.js`（1 项）：真实启动 HTTP 服务（独立临时 DB），验证公司数据域用户创建/登录/订单归属与列表隔离、v0.7.0 新路由冒烟（财务报表/纳税申报/汇兑重估/账簿规则/审批策略与多级审批/生产排程/外协列表/包装/红冲 404/来源配置/`POST /api/mrp/runs` 策略与有限产能参数透传/非法策略 400）、权限 403。
- 既有测试更新：`migration.test.js`（版本断言扩展至 `V001–V008`，校验 V008 11 张表、16 张既有表 34 列、8 个索引含 2 个唯一索引、科目/凭证类型/映射种子）；`mrp-v060.test.js`（算法版本 `MRP-1.2`）；`server-rbac.test.js` 与 `server-v070.test.js` 的服务器等待轮询上限调至 160×250ms。

### 5.2 MySQL 8.0 实机集成测试
- 环境：本机 MySQL **8.0.33**（`127.0.0.1:3306`），专用测试库 `erp_agent_test`（重建为空库后执行）。
- 命令：`RUN_MYSQL_INTEGRATION=1 DB_CLIENT=mysql DB_HOST=127.0.0.1 DB_PORT=3306 DB_NAME=erp_agent_test DB_USER=root DB_PASSWORD=<本地口令> npm run test:mysql`
- 结果：`MySQL 8.0 schema migration, core ERP flows, review fixes and concurrency` **1/1 通过（0 失败，0 跳过）**，实测耗时约 13.6s（前次约 12.0s）。
- 覆盖范围：V001–V008 迁移；V008 11 张表（`information_schema.TABLES` 精确比对）、34 列（`(TABLE_NAME, COLUMN_NAME)` 集合精确比对）、8 个索引（含两个唯一索引）、种子（科目 6604/2223、凭证类型 FX/SU/RE/SF、`SUBCONTRACT_ISSUE` 映射）；原有 v0.4.x–v0.6.x 全量回归；v0.7.0 流程：外币销售/采购与汇兑重估（7.0→7.5、差额与凭证、重复 409）、平行账簿规则镜像与试算平衡、税码未来生效 409、多税率行开票、审批策略多级审批与角色校验、公司范围用户认证与订单归属、收货/下单自动任务与包装发运、外协发料/收货与 SC 未清项、工序有限产能排程、退供应商换货与红冲（凭证平衡、重复 409）及纳税申报进项转出、多来源调拨（优先级与运输提前期）、预测消耗策略与版本过滤、物料级时界、有限产能 MRP 顺延、现金流量表与权益变动表校验。

### 5.3 MySQL 升级验证（真实 V007 → V008）
- 在 `erp_agent_upgrade_test` 依次执行 `V001__init.sql`、`seed-demo.sql` 并标记 V001，再执行 `V002–V007` 迁移模拟 v0.6.0 数据库，插入自定义仓库 `W-UPG-001`；随后执行 `initializeDatabase()`。
- 升级前：`schema_migrations=V001..V007`，总表数 **103**，科目 19，物料 2。
- 升级后：`schema_migrations=V001..V008`，总表数 **114**（103 + 11 新表，含 `schema_migrations`），科目 32（+13：V008 新增科目与种子科目），V008 新表 11 张、34 列全部存在（缺失列 `[]`），凭证类型 4 个、映射 2 条、账簿 2，自定义仓库 `W-UPG-001` 与演示物料 `items=2` 保留（未重复种 demo），用户 5。

### 5.4 构建与最终结果
- `npm run build` 通过（Vite 7.3.8，产物 `dist/assets/index-*.js` 约 451 kB，gzip 约 117 kB）。
- 全量 `npm test` 实测输出：`1..100`、`tests 100`、`pass 99`、`fail 0`、`skipped 1`（MySQL 集成默认跳过），耗时约 52s。

## 6. 边界与未实现（不得标记为已完成）

> **v0.8.0 落地更新**：本节列出的边界条目已在 v0.8.0（迁移 `V009`）逐项补充落地——波次 `pick_sequence` 排序与上架自动库位、包装发运运输单/送达跟踪；排程换型时间/并行机/锁定工序、外协质检/退料/短关/差异结算；固定资产重估与减值、公司账簿路由与公司范围主数据/库存/报表、附加税与所得税申报及幂等计提、外币折算差额、间接法现金流量表、合并报表；组织数据域（`ORG`）、字段级权限掩码、审批并行会签/或签/条件分支/委托代理/超时升级、采购销售订单接入审批矩阵；MRP 物料组时界、按物料预测消耗窗口、调拨批量与来源仓可用量约束、多级调拨链、自动 firm、能力均衡、预测准确度分析与多情景 what-if；采购发票行级多税率与进项税码校验、按行部分红冲与红字发票号、换货收货核销状态与供应商绩效。逐项范围、代码位置、测试与**仍未完整实现的边界**见 `doc/prd/v0.8.0/prd.md`（原文保留如下）。

以下内容在本版本中**未完整实现**或仅为部分实现，保持为后续版本或明确边界：

1. **仓储执行**：波次排序优化未实现（波次仍仅聚合 OPEN 拣货任务，无波次内拣货顺序/路径优化）；上架/拣货任务自动生成覆盖采购收货与销售下单两类来源，但未按仓库策略/波次规则自动分配库位与批次（上架目标库位仍需手工选择，拣货仍按 FEFO/FIFO 分配）；包装发运不生成运输单/物流跟踪与装车计划；库存调拨在途仍以单据状态表示。
2. **生产**：有限产能排程为**工序级前推有限产能分配**（`scheduleProductionOperations`），非优化求解器（无有限前向/后向混合排程、无换型/并行机/多资源约束、无自动重排与锁定）；MRP 有限产能仅对计划生产订单按工作中心路由日产能做简单顺延，未与工序排程联动反馈；外协仅覆盖订单、组件发料、收货与加工费应付，未实现委外退货、委外质检、组件损耗/差异结算与委外价格条件。
3. **财务**：外币仅覆盖业务单据（采购/销售订单与发票）、往来未清项与期末汇兑重估，**未实现**外币库存/固定资产/现金流量的外币折算与外币报表折算差额；平行账簿规则为科目映射 + 比例折算 + 事件类型过滤，未实现多会计准则差异规则引擎（如折旧/收入准则差异表）与跨账簿合并抵消；税码有效期在 `calculateTax` 与销售行级税码开票时生效，采购发票仍为**整单单一税率**（无采购行级多税率与进项税码有效期强制校验）；纳税申报汇总为增值税销项/进项/进项转出计算，未实现申报表格式、附加税与所得税申报；现金流量表为按对方科目归集的直接法，未实现间接法调节表与现金等价物明细；固定资产仍未实现重估/减值。
4. **平台治理**：公司数据域目前覆盖销售/采购/生产订单的列表过滤与新建归属，**未覆盖**主数据（物料/客户/供应商/仓库/BOM）、库存、凭证/往来与报表的全面按公司隔离，也未实现按组织单元的数据范围；审批矩阵为按请求类型与金额匹配的**顺序步骤**（步骤角色校验），未实现并行会签/或签、条件分支、委托代理、超时升级与组织层级路由；审批策略仅作用于通用审批请求，采购/销售等单据尚未强制接入多级审批矩阵；字段级权限未实现。
5. **MRP**：有限产能顺延按工作中心日产能顺序分配，未实现多订单优先级优化/能力均衡（CRP 仅为启发式前推）；多来源调拨支持优先级与运输提前期，但未实现调拨批量/最小发运量、来源仓产能/库存可用量约束与多级调拨链；预测消耗策略与多版本预测已实现，未实现预测冲减区间按物料差异化与预测准确度分析；物料级时界已实现，未实现按物料组时界与自动 firm/重排计划队列；多情景 what-if 仍仅支持运行对比。
6. **退供应商**：换货补货以自动生成同价采购订单表示，未实现换货收货与原退货单的核销跟踪；红冲按退供应商单整单关联发票金额比例计算，未实现按行/按税额明细的部分红冲与红字发票发票号管理；未实现供应商绩效评分与索赔。
7. **其他**：前端页面仍为本地演示工作台，无登录页（右上角 Token 输入模拟身份）；审计日志同步写库仅记录写操作，无归档/防篡改链；无备份、高可用与多租户；`seed-dashboard` 等演示数据与种子 Token 仅用于本地演示与测试，不得暴露到公网。

## 7. 版本与发布

- 版本号 0.6.0 → **0.7.0**（`package.json`、`src/backend/package.json`、`src/frontend/package.json`）。
- 迁移版本追加 `V008`，不改写 V001–V007；`init.sql`/`seed-config.sql` 同步包含 V008 结构、索引、科目、凭证类型与种子。
- 发布提交打标签 `v0.7.0` 并推送远端 `master` 与标签。
