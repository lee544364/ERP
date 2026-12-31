# 质量管理（QM）产品需求

## 目标

在 v0.3.0 业财一体化基础上补齐 SAP QM 的核心骨架：以检验计划定义物料检验特性与规格上下限；采购收货与生产完工自动触发检验批，货物先进入质检库存；检验员按特性录入测量值，系统逐项判定合格/不合格；使用决策（接受 / 拒收 / 报废）驱动库存状态转换、不合格报告和报废记账。

## 范围

- **检验计划**：每个物料最多一个有效检验计划；检验计划包含多个检验特性（编码、名称、下限、上限、单位、样本量），至少一个上下限且下限不大于上限。创建计划后物料自动启用 `inspection_required`。
- **检验批**：采购收货或生产完工时，若物料已启用检验，则入库数量计入 `quality_quantity`（质检库存），并生成检验批（单号 `IL-`），初始状态 `RESULTS_PENDING`；响应中返回检验批列表供前端提示。
- **检验结果**：按“检验特性 × 样本编号（1..sample_size）”录入测量值，支持对单一样本多次录入/复测并保留历史。单样本判定为测量值落在上下限内 `PASS`，否则 `FAIL`。**完成条件**：每个特性的全部样本均有结果后检验批才由 `RESULTS_PENDING` 变为 `UD_PENDING`；**汇总判定**：特性取全部样本最新结果判定（任一样本 FAIL 即特性 FAIL），检验批存在任一 FAIL 样本时禁止接受。
- **使用决策**：
  - `ACCEPT`：仅当全部特性全部样本的最新结果均无 `FAIL`；将质检库存转为可用库存（`QUALITY → UNRESTRICTED`），检验批 `ACCEPTED`。
  - `REJECT`：质检库存转为冻结库存（`QUALITY → BLOCKED`），检验批 `REJECTED`，生成严重度 `MAJOR` 的不合格报告（NCR）。
  - `SCRAP`：从质检库存扣减数量，按物料移动加权平均成本计入报废损失，过账 `QUALITY_SCRAP` 凭证（借 5303 质量报废损失 / 贷 1405 库存商品），检验批 `SCRAPPED`，生成严重度 `CRITICAL` 的不合格报告。
- **不合格报告**：记录检验批、物料、严重度、描述、数量与状态（`OPEN`）。当前版本仅记录与展示，不包含纠正措施、索赔或关闭流程。
- **前端页面**：新增“质量管理”页：指标卡、新建检验计划表单、检验批列表、检验批详情（特性范围、结果录入、使用决策按钮、不合格记录）、检验计划与不合格报告列表。

## 关键规则

1. 库存三状态：可用数量 `quantity`、质检数量 `quality_quantity`、冻结数量 `blocked_quantity`，三者之和为该物料仓库总库存；总数量与移动加权平均成本不因状态转换变化。
2. 只有可用库存可被销售发货、生产领料或盘亏使用；质检库存和冻结库存在相关校验中视为不可用并返回业务错误。
3. 状态转换仅写入两笔方向相反的 `inventory_transactions`（如 `QUALITY_RELEASE` 质检转可用、`QUALITY_REJECT` 质检转冻结），分录各自带 `stock_status`，不改变库存总数量；报废则实际扣减库存数量。
4. 质检入库、状态转换、结果判定、使用决策与凭证在同一数据库事务内完成，任一步失败整体回滚。
5. 只有 `RESULTS_PENDING` / `UD_PENDING` 的检验批可以录入结果；样本编号超出 1..`sample_size` 返回 `INVALID_SAMPLE_NO`；已决策的检验批再次决策返回 `LOT_ALREADY_DECIDED`。
6. 任一特性的任一必需样本未录入时，决策返回 `INSPECTION_RESULTS_INCOMPLETE`；完成全部样本后状态自动变为 `UD_PENDING`。
7. 存在任一 `FAIL` 样本时执行 `ACCEPT` 返回 `QUALITY_INSPECTION_FAILED`；可复测该样本更新结果后再决策，或执行拒收/报废。
8. 报废凭证沿用过账引擎，校验会计期间开放、借贷平衡，并按移动平均成本金额记账。
9. 仍不在本版本范围：抽样方案/AQL 自动判定（样本量目前由检验计划手工指定并强制执行数量要求）、部分检验结果审批、工序检验、NCR 关闭与 CAPA。

## 不在本版本范围

抽样方案与 AQL、检验工具/量具、检验成本、多次收货分批次检验、库存转质检、质量证书、供应商质量评分、客户投诉/8D、纠正预防措施（CAPA）、检验批合并/拆分、UD 自动决策与审批流。

## v0.5.0 扩展（质量闭环）

> 以下内容由 v0.5.0 交付并覆盖上文“仅记录”“不在本版本范围”的限制；完整规则、接口与验收见 [`doc/prd/v0.5.0/prd.md`](../v0.5.0/prd.md)。

- **计划版本**：同一物料可维护多个检验计划版本，新版本自动递增 `version`；新版本生效日不得早于当前最新版本（`INSPECTION_PLAN_EFFECTIVE_OVERLAP`）；新版本晚于旧版本生效时旧版本自动在前一天失效；收货/完工/退货按业务日期取生效计划（`effective_from`、`version` 降序）；计划编码全局唯一（`INSPECTION_PLAN_CODE_EXISTS`）。
- **抽样方案与 Ac**：`FIXED` 使用特性 `sample_size`；`PERCENT` 按批次数量 × `sample_percent` 向上取整（至少 1 且不超过批次数量）；特性 `accept_number` 为允许不合格样本数，失败样本数超过 Ac 才判定特性不合格。
- **结果复核**：`review_required=1` 的计划须先调用结果复核（`reviewer`、`remark`），否则使用决策返回 `RESULT_REVIEW_REQUIRED`。
- **NCR 流程**：状态 `OPEN → CONTAINED → ROOT_CAUSE_ANALYZED → ACTION_PLANNED → VERIFIED → CLOSED`；拒收写入供应商与处置方式（采购来源 `RETURN_SUPPLIER`、其他 `REWORK`，报废 `SCRAP`）；`verifyNonconformance` 校验信息完整（`NCR_INCOMPLETE`），`effective=false` 退回措施制定；仅 VERIFIED 可关闭（`NCR_NOT_VERIFIED`）；关闭后不可修改/验证/重复关闭（`NCR_ALREADY_CLOSED`）。
- **CAPA**：`quality_capas` / `quality_capa_actions`；行动项全部完成且至少一条后才可验证有效性（`CAPA_NO_ACTIONS`、`CAPA_ACTIONS_INCOMPLETE`）；仅 VERIFIED 可关闭（`CAPA_NOT_VERIFIED`）；已验证/关闭后锁定（`CAPA_NOT_EDITABLE`）；列表返回逾期与行动项统计。
- **退货检验**：启用检验的物料发生销售退货时，退货数量进入质检库存并生成来源 `SALES_RETURN_LINE` 的检验批；无有效检验计划则整笔退货回滚（`INSPECTION_PLAN_MISSING`）。
- **检验批业务日期（v0.5.1）**：`createInspectionLot(tx, {..., date})` 必须接收实际业务日期并写入 `inspection_lots.business_date`，按该日期调用 `findEffectivePlan` 选择有效计划；采购收货（`receivePurchaseOrder(orderId, lines, {date})`，非法日期 400 `INVALID_RECEIPT_DATE`）、生产完工（`completeProductionOrder(orderId, {date})`，非法日期 400 `INVALID_COMPLETION_DATE`）、销售退货（`createSalesReturn({returnDate})`，非法日期 400 `INVALID_RETURN_DATE`）均传入各自业务日期，而非记录录入当日；计划版本切换日前后按业务日期落到对应版本，业务日期早于所有版本时 409 `INSPECTION_PLAN_MISSING` 并整笔回滚（消息包含业务日期）。
- **质检/冻结库存不参与 ATP（v0.5.1）**：ATP 仅统计可用库存 `quantity`，`quality_quantity`（待检）与 `blocked_quantity`（冻结）不计入可承诺量。

## v0.6.0 扩展（2026-12-31）

- **工序检验**：工艺路线 `inspection_required=1` 的工序报工生成 `PRODUCTION_OPERATION` 检验批并挂起（`INSPECTION_PENDING`）；接受后按累计确认量/计划量更新工序完成状态，拒收/报废回退确认量、置 `REWORK` 并生成 NCR（详见 `doc/prd/v0.6.0/prd.md` §1.2）。
- **退供应商处置单**：拒收检验批可创建供应商退货单（`supplier_returns/supplier_return_lines`），校验拒收状态、仓库一致、累计退量不超过拒收批次，按状态扣减库存并过账 `PURCHASE_RETURN` 凭证（`supplier-return.test.js` 2 项通过）。
- 未实现：完工质检不合格的专门返工/让步接收/报废处置流程、退供应商与发票红冲/换货闭环、供应商绩效评分。

## v0.7.0 扩展（2026-12-31）

- **退供应商换货与红冲**：`createSupplierReturn` 支持 `purchaseInvoiceId`（校验发票存在与供应商一致）与 `replacement`（自动生成同价补货采购订单）；`reverseSupplierReturnInvoice` 对已过账退供应商单生成红字发票（`purchase_invoice_reversals`、`PR-*`）并过账 借 2203 / 贷 1405 / 贷 2223（进项税额转出），同步减少原发票未清应付；重复红冲 409 `SUPPLIER_RETURN_ALREADY_REVERSED`、累计超额 409 `REVERSAL_OVER_INVOICE`、未关联发票 400 `PURCHASE_INVOICE_REQUIRED`；`listPurchaseInvoiceReversals` 查询红冲记录；红冲税额进入纳税申报 `reversedInputTaxCents`。测试：`supplier-return-v070.test.js` 通过；MySQL 集成测试覆盖。
- **未实现**：换货收货核销跟踪、按行/按税额明细部分红冲、红字发票号管理、供应商绩效评分、委外质检。

## v0.8.0 扩展（2026-12-31）

- **采购发票行级进项税**：`createPurchaseInvoice` 行级 `taxCode` 校验税码类型（INPUT）与有效期，落库 `purchase_invoice_lines.tax_code_id/tax_rate/tax_amount_cents/subtotal_cents`，支持不同行不同进项税率。
- **部分红冲与红字发票号**：`reverseSupplierReturnInvoice` 支持 `lines` 按退供应商明细行部分红冲（累计 `reversed_quantity`、超退 409 `REVERSAL_OVER_RETURN_LINE`），按原发票行税率计算红冲税额，写 `purchase_invoice_reversal_lines` 与 `red_invoice_no`/`reversal_date`。
- **换货核销与供应商绩效**：`supplier_returns.replacement_status/replacement_received_quantity` 随补货订单收货累计更新；`getSupplierPerformance` 汇总收货/退货/冻结/不合格/红冲计算评分与评级，路由 `GET /api/quality/supplier-performance`（需 `quality:read`）。
- **外协质检**：外协收货对需检物料生成 `SUBCONTRACT_RECEIPT` 检验批并入质检库存。
- 测试：`v080-purchasing.test.js`（2 项）、`v080-workflow.test.js`（外协检验批）、`v080-server.test.js` 通过；MySQL 集成测试覆盖。仍未实现：红字发票作废流转与税额尾差手工调整、换货逐行核销与超换货拦截、索赔单与授标联动。详见 `doc/prd/v0.8.0/prd.md` §6。

## v0.8.1 扩展（2026-12-31）

- **税额尾差手工调整**：`reverseSupplierReturnInvoice` 支持 `taxAdjustmentCents`（|调整| > 100000 400 `INVALID_TAX_ADJUSTMENT`，调整后税额为负 409 `INVALID_TAX_ADJUSTMENT`），返回 `computedTaxCents/taxAdjustmentCents/taxCents`，落库 `purchase_invoice_reversals.tax_adjustment_cents`，凭证 2223 按调整后税额入账。
- **红字发票作废流转**：`voidPurchaseInvoiceReversal(reversalId, {voidDate?, reason?})`（`POST /api/quality/purchase-invoice-reversals/:id/void`）过账反向凭证 借 1405 + 借 2223 / 贷 2203（`PURCHASE_RETURN_TAX_VOID`），置 `status='VOIDED'` 并记录 `voided_at/void_voucher_id/void_reason`，恢复 `supplier_return_lines.reversed_quantity` 与供应商子账未清金额；错误 `REVERSAL_NOT_FOUND`/`REVERSAL_ALREADY_VOIDED`/`REVERSAL_NOT_POSTED`/`INVALID_VOID_DATE`。
- **换货逐行核销与超换货拦截**：`receivePurchaseOrder` 对换货补货订单按退货明细行累计 `supplier_return_lines.replaced_quantity`，超退数量 409 `REPLACEMENT_OVER_RETURN`，返回 `replacementStatus`（`RECEIVED/PARTIAL/PENDING`）与 `replacementLines[]`。
- **供应商索赔单**：`supplier_claims` 与 `createSupplierClaim/listSupplierClaims/decideSupplierClaim`（`GET/POST /api/quality/supplier-claims`、`POST /api/quality/supplier-claims/:id/decision`）；类型 `QUALITY/DELAY/PRICE/OTHER`，批准过账 借 2203 / 贷 6601（`SUPPLIER_CLAIM`，幂等），驳回无凭证；错误 `SUPPLIER_NOT_FOUND`/`INVALID_CLAIM_AMOUNT`/`CLAIM_REASON_REQUIRED`/`INVALID_CLAIM_TYPE`/`CLAIM_RETURN_SUPPLIER_MISMATCH`/`INSPECTION_LOT_NOT_FOUND`/`CLAIM_NOT_OPEN`/`INVALID_CLAIM_DECISION`。
- **绩效与准入联动**：`getSupplierPerformance` 增加 `claimCount/openClaimCount/approvedClaimCount/claimAmountCents` 与 `claimPenalty = min(10, 批准×3 + 未决×2)`；`admissionStatus`（D 级或存在未决索赔 `SUSPENDED`；有已批准索赔 `REVIEW`；否则 `QUALIFIED`）与 `recommendation`；`autoSuspend`（`GET /api/quality/supplier-performance?autoSuspend=true`、`POST /api/quality/supplier-performance/evaluate` 默认 `true`）自动停用 `SUSPENDED` 供应商并返回 `suspendedSuppliers/autoSuspendApplied/suspendedCount`。
- 测试：`v081-purchasing.test.js`（3 项）、`v081-server.test.js` 通过；MySQL 集成测试覆盖。仍未实现：税额尾差多轮调整与审批、跨期红字作废与重新开具、批次级换货核销、索赔多级审批与授标自动拦截。详见 `doc/prd/v0.8.1/prd.md` §6。
