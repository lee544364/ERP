# v0.4.0 评审问题处理与版本归属（14 项）

> 评审建议逐项对应处理结论。代码修复项均附带自动化测试；范围外能力不做“已完成”声明，明确归属版本。
>
> 后续记录：v0.5.1（2026-12-31）已按新一轮评审修复 10 项问题并完成 MySQL 8.0 实机集成测试，详见第五、六、七节；v0.6.0（2026-12-31）已落地第六节路线项 #6/#10/#11/#12/#13 与各边界项（实现范围与未实现边界见第八节），第四节 v0.5.0 交付范围保持不变。

## 一、本次 v0.4.1 已修复（1–5、14）

| # | 问题 | 处理结论 |
| --- | --- | --- |
| 1 | MRP 把无法按时到货的建议计入预计可用 | **已修复**。MRP 建议新增 `feasible_flag`；下达日早于计划期起始日的建议标记为不可行（`feasible_flag=0`），保留未满足缺口：`planned_receipt` 不计入、`projected_available` 不为该建议增加供应、不展开 BOM 组件需求，例外码 `RELEASE_DATE_BEFORE_HORIZON`。同一不可行缺口在后续时间桶不重复产生建议；当出现可行下达日时自动重新计划并覆盖积压缺口。不可行建议禁止 `firm` 与 `convert`（409 `PROPOSAL_INFEASIBLE`）。 |
| 2 | 销售需求取订单日期 | **已修复**。`sales_order_lines` 新增 `requested_date`（客户要求交货日）和 `confirmed_date`（确认交货日），销售订单接口按行接收并校验“确认日不得早于要求日”。MRP 需求日期优先级：**确认交货日 → 要求交货日 → 订单日期**（`COALESCE(confirmed_date, requested_date, order_date)`），输入哈希与元素快照同步使用该日期。前端销售订单可录入两个日期并在列表显示交货日期。 |
| 3 | 固定批量算法边界与优先级 | **已修复**。批量优先级明确为：**固定批量 > 最小订货量 > 订货批量倍数 > 最大批量**。固定批量不再当作最小值取 `max(需求, 固定)`，而是按固定批量拆单（需求 250、固定 100 → 3 张 100）。最大批量始终限制每张建议数量；倍数与最大量冲突时最大量优先，且物料主数据校验拒绝“倍数大于最大批量”及“最小量大于最大批量”。新增多组组合边界单测。 |
| 4 | Firm 自制计划订单未展开组件需求 | **已修复**。已确认（FIRMED）的计划生产订单建议在下一轮 MRP 中除作为成品供应外，还按其 BOM 生成下层组件相关需求（元素类型 `DEPENDENT_DEMAND`，来源 `MRP_FIRM_PROPOSAL`，组件日期取建议下达日并截断到计划期起始日），组件缺口可被正常识别并产生建议。 |
| 5 | 检验 `sampleSize` 未执行 | **已修复**。`inspection_results` 新增 `sample_no`。检验结果按“特性 × 样本编号”分别录入并保留历史；`recordInspectionResult` 校验样本编号范围（`INVALID_SAMPLE_NO`）。**完成条件**：每个特性的 1..`sample_size` 全部样本均有结果才进入 `UD_PENDING` 并可决策，样本不足返回 `INSPECTION_RESULTS_INCOMPLETE`。**汇总判定**：单样本按上下限判定 PASS/FAIL；特性取全部样本最新结果判定（任一样本 FAIL 即特性 FAIL）；批次存在任一 FAIL 样本时禁止 `ACCEPT`（`QUALITY_INSPECTION_FAILED`），可复测单一样本更新结果，或执行 `REJECT/SCRAP`。列表/详情返回样本进度与失败样本数，前端按样本逐行录入。 |
| 14 | MySQL 兼容性未实机验证 | **补充测试入口与验收项**。新增 `src/backend/test/mysql.integration.test.js`（默认跳过，`npm run test:mysql` 启用）覆盖迁移版本、主数据、收货质检、样本决策、销售交期、MRP 运行与试算平衡。当前环境未安装 MySQL 8.0 / Docker，**实机执行仍为未验证**，列为补充验收项，需在具备 MySQL 8.0 的环境按下方命令执行并记录结果。（**v0.5.1 已在本机 MySQL 8.0.33 实机执行通过，见第七节**） |

### MySQL 集成测试运行方式

```powershell
# 先创建仅用于测试的空数据库，例如 erp_agent_test（名称必须包含 test）
$env:RUN_MYSQL_INTEGRATION = "1"
$env:DB_NAME = "erp_agent_test"
$env:DB_HOST = "127.0.0.1"
$env:DB_PORT = "3306"
$env:DB_USER = "root"
$env:DB_PASSWORD = "<password>"
npm run test:mysql
```

## 二、明确不进入本次补充、归入后续版本（6–13）

以下 8 项均属于完整 ERP PRD 的目标能力而非当前版本缺陷，逐项给出归属与理由：

| # | 能力 | 归属 | 决策说明 |
| --- | --- | --- | --- |
| 6 | 仓储执行（库位、上架/拣货任务、波次、包装发运、两步转储、批次/序列号、FEFO/FIFO、循环盘点） | **v0.6.0 仓储执行** | 需要先引入库位/库存状态扩展（含批次/序列号维度）与任务执行模型，涉及库存主数据结构与全部出入库调用链，属于独立版本主题；本次仅修复现有仓库汇总库存的判定与检验样本问题，不在补丁版本中半落地。 |
| 7 | QM 深化（工序检验、检验计划版本/有效期、抽样方案、部分结果审批、返工/退供应商、CAPA、NCR 关闭/根因/措施/验证） | **v0.5.0 履约与质量闭环** | 本次已实现样本级检验与判定；NCR 关闭/根因/措施/验证、检验计划版本有效期、抽样方案进入 v0.5.0；工序检验、返工/退供应商处置依赖生产现场与退货流程，随 v0.6.0 现场控制和 v0.5.0 退货/贷项一并设计。 |
| 8 | 真实采购发票（供应商发票号/日期/单价/金额/税额、重复校验、数量/价格容差、冻结、价差分录）、PR 审批/拆分转单、询报价、合同 | **v0.5.0 采购与应付闭环** | 需扩展采购发票模型与暂估/价差过账规则（含税额与容差策略）并联动应付开放项目；作为 v0.5.0 首要交付项，本次不改动现有发票模拟逻辑，避免引入不完整的三单匹配。 |
| 9 | 销售履约与回款（请求/承诺交货计划、ATP、信用检查、定价条件、拣配、退货/贷项、开票与收入分离、回款差额/未分配收款/退款） | **v0.5.0 销售与应收闭环** | 本次已补行级要求/确认交货日并驱动 MRP；ATP、信用、退货/贷项与未分配收款/退款作为 v0.5.0 主题，与 v0.6.0 拣配发运衔接；收入确认时点维持当前开票口径并在 v0.5.0 明确边界。 |
| 10 | 生产部分执行与现场控制（分批领退料、反冲、工序先后约束、多工序/班次/能力排程、报废返工、外协、完工质检不合格处置） | **v0.6.0 生产现场控制** | 依赖工序/工作中心排程模型、在制批次与现场事务，属于独立大版本；本次保持整单领料/完工，仅通过质检批次支持完工待检。 |
| 11 | FI/CO 与资金深化（税务、多币种、多账簿、应付价差、付款建议/审批/银行文件、流水匹配、固定资产、期间调整、法定报表） | **v0.7.0 财务与资金深化** | 属于财务域完整化，需要组织/账簿与税务引擎先行（见 #12）；与 #8 的价差分录在 v0.5.0 先落应付价差，其余归 v0.7.0。 |
| 12 | 平台治理与主数据（公司/法人/账簿隔离、角色与数据权限、审批、maker-checker、审计、组织层级、主数据版本/有效期） | **v0.7.0 平台治理** | 跨全部模块的基础能力，需要统一数据范围与审批框架；主数据版本/有效期先在 v0.5.0 随检验计划版本与后续物料/供应商主数据试点，完整组织与权限体系进入 v0.7.0。 |
| 13 | MRP 深化（预测与需求冲减、工厂日历、工作日提前期、调拨供应、能力计划、冻结/计划时界、方案对比） | **v0.6.0 计划深化（产能/调拨）与 v0.7.0（多组织/方案）** | 工厂日历/工作日提前期、调拨供应、能力计划依赖日历与多工厂模型，随 v0.6.0；预测冲减、计划时界与计划方案对比随 v0.7.0 与平台治理、财务深化协同。purchase requisition 审批与拆分转单在 v0.5.0 处理（见 #8）。 |

## 三、验收口径补充

- 以上“已修复”项均有对应自动化测试（`src/backend/test/mrp.test.js`、`quality.test.js`、`migration.test.js`），并更新了 `doc/prd/qm`、`doc/prd/mrp` 的 PRD、验收标准与设计说明。
- MySQL 8.0 实机集成测试作为补充验收项，未通过前不宣称 MySQL 已验证。
- 6–13 项列入路线图，不视为 v0.4.1 的缺陷修复范围；各版本启动时另行输出该版本 PRD、设计、验收与测试。

## 四、v0.5.0 已交付范围（#7 部分、#8、#9）

v0.5.0 按上述归属交付“履约与质量闭环”，详见 `doc/prd/v0.5.0/prd.md` 与 `doc/history/CHANGELOG.md`：

- **#8 采购与应付闭环（已交付）**：采购申请审批/驳回与分批转单；采购发票三单匹配（供应商发票号/日期/单价/税额、重复校验、数量与价格容差、冻结队列审批/驳回、价差科目 2204/2221/2202/2203）；询报价 RFQ/报价/授标；采购合同有效期与调用上限。
- **#9 销售与应收闭环（已交付）**：ATP 按日计算与订单行承诺状态；客户信用额度/账期与冻结放行；销售价格条件；销售退货与成本冲回；贷项单及应收核销；回款折让、未分配收付款（2205/1123）、后续核销与退款（`CASH_APPLICATION`/`CASH_REFUND`）。
- **#7 质量闭环部分（已交付）**：检验计划版本与有效期、FIXED/PERCENT 抽样与 Ac 判定、结果复核；NCR 遏制/根因/纠正/预防/验证/关闭；CAPA 行动项与逾期。工序检验、返工/退供应商处置单仍随 v0.6.0 交付。
- **未交付（维持原归属）**：仓储执行与拣配发运（#6）、生产现场与工序检验（#10）、税务/多币种/付款建议等财务深化（#11）、平台治理（#12）、MRP 预测与计划深化（#13）；MySQL 8.0 实机集成测试仍为补充验收项。（其中 MySQL 实机测试已在 v0.5.1 完成，见第七节；其余路线项仍未实现。）

## 五、v0.5.1 评审 10 项修复（2026-12-31）

> 本节编号 1–10 为 v0.5.0 评审提出的新一轮问题，与前四节 v0.4.0 评审编号无关。所有修复均在 SQLite 默认库与 MySQL 8.0 实机测试中验证；代码位置列到文件与函数/符号。

| # | 问题 | 修复结论与代码位置 | 自动化测试与结果 |
| --- | --- | --- | --- |
| 1 | ATP 不得把质检、冻结等受限库存计入 | **已修复**。`src/backend/src/sales.js` `atpAtDate` 仅汇总 `inventory_balances.quantity`（可用库存），明确不把 `quality_quantity`（质检）与 `blocked_quantity`（冻结）计入现存量；`getAtp` 按日序列继承同一口径。 | `src/backend/test/review-fixes.test.js`：`#1 ATP only counts unrestricted stock and excludes quality and blocked inventory`（收货待检入 QUALITY → ATP=0；接受放行 → ATP=10；再次待检与拒收入 BLOCKED 后 ATP 仍为 10）通过。 |
| 2 | 客户信用敞口需包含已发货但尚未开票金额 | **已修复**。`src/backend/src/sales.js` `getCustomerCredit` 新增 `shippedUninvoicedCents = Σ((shipped_quantity − 已开票数量) × unit_price_cents)`（订单非 CANCELLED），`totalExposureCents = openArCents + orderExposureCents + shippedUninvoicedCents`；发货后至开票前敞口不下降，开票后转入 `openArCents`。校验实现位于 `operations.js` `createSalesOrder`（含订单金额）。 | `review-fixes.test.js`：`#2 credit exposure keeps shipped-but-uninvoiced orders until invoiced`（发货后 `shippedUninvoicedCents=8000`、新单 3000 触发 HOLD；开票后 `openArCents=8000` 且总敞口仍 11000；额度恰好用满允许、超 1 分 HOLD）通过；`mysql.integration.test.js` 同口径验证通过。 |
| 3 | 收付款创建及未分配款后续核销拒绝请求内重复往来明细，返回明确业务错误 | **已修复**。`src/backend/src/finance.js` `createCashDocument` 与 `applyUnappliedCash` 在进入金额处理前校验 `items` 内 `subledgerItemId` 唯一，重复返回 400 `DUPLICATE_SUBLEDGER_ITEM`（提示合并一行或分单）；单行金额仍校验 `amount(+discount) ≤ 未清金额`、顺序校验累计核销不超过 `unapplied_amount_cents`（`UNAPPLIED_AMOUNT_INSUFFICIENT`）。 | `review-fixes.test.js`：`#3 cash documents reject duplicate subledger lines and enforce aggregate amount limits`（重复行且合计恰好等于未清、重复行且合计超未清、未分配后续核销重复行、多明细合计超未分配、恰好等于边界成功）通过；MySQL 集成测试覆盖重复行 `DUPLICATE_SUBLEDGER_ITEM`。 |
| 4 | 多次部分退款状态计算错误，缺退款与原单结构化关联 | **已修复**。`V006` 为 `cash_documents` 增加 `refunded_amount_cents`、`refund_of_id`（索引 `idx_cash_documents_refund_of`）；`src/backend/src/finance.js` `refundUnappliedCash` 以累计退款 `refundedTotal = 原累计 + 本次` 计算，`remaining = unapplied − 本次`；状态：`remaining === 0 ? (refundedTotal >= amount_cents ? 'REFUNDED' : 'APPLIED') : 原状态`；退款单 `direction='REFUND'`、`refund_of_id=原单id`、单号 `RFD-`；原单更新采用条件更新 `WHERE id=? AND unapplied_amount_cents=?`，并发冲突返回 409 `UNAPPLIED_AMOUNT_INSUFFICIENT`；返回 `refundDocumentId/refundDocumentNo/refundOfId/originalCashDocumentNo/refundedTotalCents/remainingUnappliedCents/originalStatus`。 | `review-fixes.test.js`：`#4 partial refunds accumulate and derive status from cumulative refunds and refundable balance`（100 元分 30/30/40 三次退清，前两次保持 `POSTED`、第三次 `REFUNDED`；第 2 次后超额退 71 被拒；退清后再退被拒；3 张退款单 `refund_of_id` 指向原单；混合单（核销 30+未分配 70）退 70 后状态 `APPLIED`）通过；`#8d` 并并发退款验证通过；MySQL 集成测试并并发与关联校验通过。 |
| 5 | 销售退货贷项单优先核销原销售发票；不足/已清时允许显式选择其他应收或保留未核销余额，并完整记录分配关系 | **已修复**。`V006` 为 `credit_memo_allocations` 增加 `sales_invoice_id`、`allocation_source`（默认 `ORIGINAL_INVOICE`，索引 `idx_credit_memo_allocations_memo`）；`src/backend/src/sales.js` `createSalesCreditMemo` 重写分配逻辑：① 按同一客户/同一订单且包含退货订单行的未清应收（按到期日、行锁 `FOR UPDATE`）优先核销并记录 `ORIGINAL_INVOICE`；② 再按请求 `allocations[{subledgerItemId, amount?}]` 显式核销，逐项校验（重复 `DUPLICATE_ALLOCATION_ITEM`、超出可分配余额 `CREDIT_MEMO_ALLOCATION_EXCEEDS`、非本客户/已清账/不存在 `SUBLEDGER_ITEM_NOT_OPEN`、金额非正 `INVALID_ALLOCATION_AMOUNT`、超出未清 `ALLOCATION_EXCEEDS_OPEN`），记录 `USER_SELECTED` 与实际 `sales_invoice_id`；③ 剩余保留未核销余额；状态 OPEN/PARTIAL/APPLIED；`listCreditMemos` 返回分配明细（含 `invoice_no` 与 `allocation_source`）；`validation.js` 校验 `creditMemo.allocations`。 | `review-fixes.test.js`：`#5 credit memo settles the original invoice first and records explicit allocations for the rest`（原发票先行核销 5000，剩余 3000 显式分配其他发票并记录 `sales_invoice_id/invoice_no`；6 类错误分配回滚且原单未动；原发票已清后的退货未指定分配 → `OPEN` 4000 不挪用其他应收；部分显式分配 1500 → `PARTIAL` 留 500）通过；MySQL 集成测试验证原发票优先分配与记录通过。 |
| 6 | 检验批按实际业务日期选用有效检验计划，收货/完工/退货传入业务日期 | **已修复**。`V006` 为 `inspection_lots` 增加 `business_date`；`src/backend/src/quality.js` `createInspectionLot(tx, {..., date})` 写 `business_date` 并以该日期调用 `findEffectivePlan`（缺失计划报 409 `INSPECTION_PLAN_MISSING` 并含业务日期）；`operations.js` `receivePurchaseOrder(orderId, lines, {date})`（缺省今日、非法 400 `INVALID_RECEIPT_DATE`）与 `completeProductionOrder(orderId, {date})`（非法 400 `INVALID_COMPLETION_DATE`）；`sales.js` `createSalesReturn({..., returnDate})`（非法 400 `INVALID_RETURN_DATE`）写入 `sales_returns.return_date` 并传入检验批；`validation.js` 增加 `execution.date`、`productionComplete`、`salesReturn.returnDate`；`server.js` 透传收货日期与完工日期。 | `review-fixes.test.js`：`#6a goods receipt uses its business date...`、`#6b production completion uses its business date...`、`#6c sales return uses its business date...`（切换日前业务日选 v1、切换日后选 v2、`business_date` 落库、非法日期 400 且不落单/不改状态、早于所有计划 409 并回滚）通过；MySQL 集成测试检验 `DATE_FORMAT(business_date)` 与计划版本一致。 |
| 7 | 同一销售订单重复物料行应按物料/仓库/需求日期合并或顺序扣减 ATP | **已修复**。`src/backend/src/operations.js` `createSalesOrder` 维护订单内 `pendingDemand`，对同物料且前置行需求日期 ≤ 当前行需求日期的数量累计后从 `atp.atp` 扣除，`confirmedQuantity = max(0, min(quantity, available))` 再判定 FULL/PARTIAL/NONE，避免同一库存被重复确认。 | `review-fixes.test.js`：`#7 duplicate item lines in one sales order consume ATP sequentially`（库存 10，两行各 6 → 第一行 FULL 6、第二行 PARTIAL 4；三行各 5 → FULL 5 / FULL 5 / NONE 0；查询订单后 ATP=-2、需求 12）通过。 |
| 8 | 采购发票提交/审批、RFQ 授标、合同调用和现金核销并发保护 | **已修复**。`src/backend/src/db.js` 新增 `lockClause()`：MySQL 使用 `SELECT ... FOR UPDATE` 行锁，SQLite 依赖 `BEGIN IMMEDIATE` 写事务串行队列；`V006` 在 `purchase_invoices(supplier_id, supplier_invoice_no)` 增加唯一索引兜底。`purchasing.js`：`createPurchaseInvoice` 锁采购订单、供应商、重复票号查询（含冻结队列）；`approvePurchaseInvoiceHold/rejectPurchaseInvoiceHold` 锁冻结行并条件更新 `WHERE status='FROZEN'`（冲突 409 `INVOICE_HOLD_NOT_FROZEN`，审批先锁订单/供应商复核可开票量与票号）；`awardQuote` 锁 RFQ 行并条件抢占 `UPDATE ... WHERE status='OPEN'`（冲突 409 `RFQ_NOT_OPEN`）；`createPurchaseOrderFromContract` 锁合同头与行，调用行条件更新 `called_quantity + ? <= max_quantity + ?`（冲突 409 `CONTRACT_QUANTITY_EXCEEDED`），合同头条件更新状态。`finance.js`：`createCashDocument` 锁往来明细、`applyUnappliedCash` 锁收付款单与往来明细、`refundUnappliedCash` 锁原单并条件更新未分配余额。 | SQLite `review-fixes.test.js`：`#8a concurrent duplicate purchase invoice submission posts only once`、`#8b concurrent invoice hold decisions post or reject at most once`（并发审批两次、并发驳回两次、审批 vs 驳回竞态均仅一次生效且账/单一致）、`#8c concurrent RFQ award and contract call-offs cannot duplicate orders or exceed limits`、`#8d concurrent cash clearing, unapplied application and refunds never double-clear` 全部通过。MySQL 8.0 实机：`mysql.integration.test.js` 用 `Promise.allSettled` 并发重复发票、并发审批冻结发票、并发 RFQ 授标、并发合同调用、并发现金收款、并发退款，全部验证“仅一次成功、冲突返回 409/400 业务错误、无重复过账”，测试 1/1 通过。 |
| 9 | 采购发票税率、价差容差、日期与销售价格条件数值/日期边界校验 | **已修复**。新增 `src/backend/src/bounds.js`：`isIsoDate`（真实日历日期校验）、`assertIsoDate`、`assertNumberInRange`（非数值/越界 400）。`purchasing.js`：`createPurchaseInvoice` 校验 `supplierInvoiceNo` 类型/≤64 (`INVALID_SUPPLIER_INVOICE_NO`)、`invoiceDate` 有效日期 (`INVALID_INVOICE_DATE`)、`taxRate` 0–100 (`INVALID_TAX_RATE`)、`tolerancePercent` 0–100 (`INVALID_TOLERANCE_PERCENT`)、发票单价 ≥0 (`INVALID_UNIT_PRICE`)，均在入库/过账前抛 400；`createContract` 起止日期、期间顺序与合同单价；`createRfq`/`addQuote` 日期。`sales.js`：`createSalesPriceCondition` 生效/失效日期、失效早于生效（`INVALID_PRICE_PERIOD`）、单价 0–1,000,000 (`INVALID_UNIT_PRICE`)、最小数量 ≥0 (`INVALID_MIN_QUANTITY`)。`finance.js`：交易/退款日期有效日期 (`INVALID_TRANSACTION_DATE`)。`validation.js`：全局 `date` schema 使用真实日历校验，新增 `productionComplete`、`execution.date`、`salesReturn.returnDate`、`creditMemo.allocations`；HTTP 路由经 `parse` 统一返回 400 `VALIDATION_ERROR`。 | `review-fixes.test.js`：`#9 numeric and date boundary validation rejects illegal values before persistence`（直接调用函数绕过 zod：税率 -1/100.01/NaN/字符串、容差 -1/101、日期 2026-02-30/2026-13-01、票号非文本/65 字符、负/NaN 单价、价格条件非法日期/倒置期间/负单价/负数量、RFQ/报价/合同日期与合同单价/期间、收付款/核销/退款非法日期均返回 400 且失败后发票/冻结/价格条件/合同/资金单据计数不变；边界合法值税率 100、容差 0 可过账、价格条件单价 0 与生效=失效日可保存；zod schema 对同类非法值抛 400 `VALIDATION_ERROR` 并按字段定位）通过；MySQL 集成测试验证非法税率 400 `INVALID_TAX_RATE` 未入库。 |
| 10 | 执行 MySQL 8.0 集成测试并记录真实结果；默认跳过不能作为已验证依据 | **已完成实机验证**。`src/backend/src/db.js` MySQL 连接池增加 `dateStrings: true`，使 MySQL DATE/DATETIME 以字符串返回、与 SQLite 一致（修复 MRP 时间桶日期比较在 MySQL 上失败的问题）；`src/backend/test/mysql.integration.test.js` 扩展为校验 V001–V006 迁移、V006 新增 5 列与唯一索引、收货检验批 `business_date`、采购发票边界校验、并发重复发票/并发审批冻结发票/并发 RFQ 授标/并发合同调用/并发现金收款/并发退款、信用敞口、贷项单原发票优先分配、重复往来明细与退款关联，并检查试算平衡。 | 真实环境执行结果见第七节：`npm run test:mysql` 在 MySQL 8.0.33 上 **1/1 通过（0 失败，0 跳过）**，耗时约 6.1s；另验证真实 MySQL 从 V001 升级至 V006 成功。默认 `npm test` 中该文件仍按设计跳过（1 skipped），不作为已验证依据。 |

## 六、v0.5.1 时点仍未实现/未解决项（路线项，不得标记完成）

> 本节记录 2026-12-31 v0.5.1 时点的路线项状态；v0.6.0 的落地范围与仍未完整实现项见第八节。

以下能力在本轮评审（v0.5.1）中**未实现**，维持原路线归属，不宣称已完成：

- **#6 仓储执行**：库位、上架/拣货任务、波次、包装发运、两步转储、批次/序列号、FEFO/FIFO、循环盘点 —— 仍为 **v0.6.0** 路线项。
- **#10 生产现场控制**：分批领退料/反冲、工序先后约束、多工序/班次/能力排程、报废返工、外协、完工质检不合格处置 —— 仍为 **v0.6.0** 路线项（当前仅支持整单领料/完工与完工待检）。
- **#11 财务与资金深化**：税务引擎、多币种、多账簿、付款建议/审批/银行文件、流水匹配、固定资产、期间调整、法定报表 —— 仍为 **v0.7.0** 路线项。
- **#12 平台治理**：公司/法人/账簿隔离、角色与数据权限、审批流、maker-checker、审计、组织层级、主数据版本/有效期全局化 —— 仍为 **v0.7.0** 路线项。
- **#13 MRP 深化**：预测与需求冲减、工厂日历、工作日提前期、调拨供应、能力计划、冻结/计划时界、方案对比 —— 仍为 **v0.6.0 / v0.7.0** 路线项。
- **其他明确边界**：工序检验、退货返工/退供应商处置单、预收/预付按订单自动核销与现金折扣自动计算、多币种/多账簿、审批流/权限审计与法定报表；ATP 为汇总可用量（同单重复行顺序扣减，尚未做跨订单逐单预留）；信用检查不含外部征信与担保。

## 七、MySQL 8.0 实机集成测试环境与真实结果（2026-12-31）

- **数据库**：本机已安装并运行 **MySQL 8.0.33**（Windows 服务 `mysqld.exe`，监听 `127.0.0.1:3306` / `33060`；安装目录 `E:\mysql\mysql\server`，数据目录 `E:\mysql\mysql\server\data`；本机无 Docker）。
- **测试库**：新建专用空库 `erp_agent_test`（名称包含 `test`，仅用于集成测试）；另建 `erp_agent_upgrade_test` 用于升级路径验证。连接账号为本地 root，口令通过环境变量 `DB_PASSWORD` 注入，不写入仓库/文档。
- **执行命令**（PowerShell / Git Bash 等价）：

```bash
RUN_MYSQL_INTEGRATION=1 DB_CLIENT=mysql DB_HOST=127.0.0.1 DB_PORT=3306 \
DB_NAME=erp_agent_test DB_USER=root DB_PASSWORD=<本地测试口令> npm run test:mysql
```

- **真实结果**：`MySQL 8.0 schema migration, core ERP flows, review fixes and concurrency` **ok**；`# tests 1 / # pass 1 / # fail 0 / # skipped 0`，测试耗时 6061ms（npm 总耗时 6329ms）。覆盖内容：V001–V006 迁移与版本记录；V006 5 个新列与 `uniq_purchase_invoices_supplier_invoice` 唯一索引；收货检验批 `business_date` 与计划版本；质检接受放行；MRP 时间桶使用确认交货日；非法税率 400 未入库；并发重复采购发票仅 1 张成功（另一 409 `DUPLICATE_SUPPLIER_INVOICE`）；并发审批冻结发票仅 1 次过账（另一 409 `INVOICE_HOLD_NOT_FROZEN`）；并发 RFQ 授标仅生成 1 张采购订单（另一 409 `RFQ_NOT_OPEN`）；并发合同调用不超过合同上限（另一 409 `CONTRACT_QUANTITY_EXCEEDED`）；已发货未开票敞口与 HOLD；贷项单原发票优先分配；重复往来明细 400；并发现金收款仅一次清账；并发退款仅一次扣减未分配余额且生成 1 张 `refund_of_id` 关联退款单；试算平衡。
- **MySQL 升级路径验证**：在 `erp_agent_upgrade_test` 导入 `src/database/mysql/migrations/V001__init.sql` 与 `seed-demo.sql`、写入 `schema_migrations` V001 后执行 `initializeDatabase()`，结果 `schema_migrations = V001,V002,V003,V004,V005,V006`，V006 新增列计数 5、唯一索引存在、原种子数据保留（`items=2`、`vouchers=1`）。注：用 mysql CLI 导入 UTF-8 SQL 需加 `--default-character-set=utf8mb4`；应用内连接池已配置 `charset: 'utf8mb4'`。
- **SQLite 回归**：`npm test` 共 57 项测试，**56 通过、1 跳过（MySQL 集成测试）、0 失败**；其中新增 `review-fixes.test.js` 14 项、既有 42 项全部回归通过，`migration.test.js` 断言 V001→V006 及 V006 列/唯一索引。

## 八、v0.6.0 落地情况（2026-12-31）：仓储执行、生产现场、财务深化、平台治理、MRP 深化

> 本节逐项对应第六节路线项与边界项，按**实际已实现并有测试覆盖**与**仍未完整实现**分别列出。完整需求、接口、验收标准见 `doc/prd/v0.6.0/prd.md`。注意：下文“已实现”仅指所列范围，不等同于完整 ERP 目标能力的全部实现。

### 8.1 已实现并验证（自动化测试覆盖）

| 主题 | 已实现范围 | 代码位置 | 自动化测试 |
| --- | --- | --- | --- |
| #6 仓储执行 | 库位；上架/拣货/仓内移库任务；FEFO/FIFO 批次分配；波次创建与释放；跨仓两步调拨（发货/收货并过账估值凭证）；循环盘点差异调整与凭证；批次库存查询；序列号唯一与生命周期 | `src/backend/src/warehouse.js`；`src/backend/src/operations.js`（发货消耗批次）；`src/backend/src/server.js` `/api/warehouse/*` | `warehouse.test.js`（4 项）通过；MySQL 集成测试覆盖库位/上架/FEFO 拣货/盘点/序列号 |
| #10 生产现场控制 | 工艺路线生成工序；工序先后约束与累计报工；班次记录；按 BOM 分批领退料；反冲；生产报废；工序检验（生成检验批、挂起、拒收返工、接受完工）；粗能力负荷检查 | `src/backend/src/production.js`；`src/backend/src/quality.js`（`PRODUCTION_OPERATION` 分支）；`src/backend/src/operations.js`（完工校验工序完成/检验） | `production.test.js`（4 项）通过；MySQL 集成测试覆盖工序顺序/领料/报工/完工/产能负荷 |
| #11 财务与资金深化 | 币种/汇率（直接/反向/交叉）/折算/币种敞口；税码与含税/不含税计算、销售发票销项税（2222）与税汇总；付款建议（现金折扣、maker-checker、银行 CSV 文件、审批后执行）；银行对账单导入、手工/自动匹配与对账状态；固定资产及月度折旧/处置；期间调整；法定报表（资产负债表/利润表/试算平衡）与账簿隔离；自动核销（未分配款自动核销/往来自动结算）；现金折扣自动计算 | `src/backend/src/finance-deep.js`；`src/backend/src/finance.js`（`autoDiscount`/`discountPercentFor`）；`src/backend/src/operations.js`（销项税/应收含税）；`src/backend/src/accounting.js`（凭证写账簿/公司） | `finance-deep.test.js`（7 项）通过；MySQL 集成测试覆盖折算/税额/付款建议/银行流水匹配/折旧/期间调整/多账簿/法定报表 |
| #12 平台治理 | 角色与权限点（含通配）；用户/API Token 认证与停用；API 鉴权/403 权限校验/写操作审计（Token 脱敏）；审批请求与 maker-checker，付款建议状态联动；公司/组织/账簿主数据及账簿隔离；主数据版本快照与按日期解析 | `src/backend/src/platform.js`；`src/backend/src/server.js`（鉴权/权限/审计中间件与 `/api/platform/*`、`/api/audit/logs`） | `platform.test.js`（5 项）、`server-rbac.test.js`（1 项）通过；MySQL 集成测试覆盖角色/Token/审批/审计/主数据版本 |
| #13 MRP 深化 | 工厂日历（非工作日跳过并记录调整）；需求预测与销售订单冲减（剩余预测驱动需求）；调拨供应建议与转调拨单；时界冻结（`INSIDE_TIME_FENCE`）；模拟运行不落库；运行方案对比 | `src/backend/src/mrp.js`；`src/backend/src/server.js` `/api/mrp/*` | `mrp-v060.test.js`（4 项）通过；MySQL 集成测试覆盖日历/模拟/对比 |
| 边界项：工序检验 | 工艺路线 `inspection_required` 工序报工生成工序检验批 | `src/backend/src/production.js`、`quality.js` | `production.test.js` 工序检验用例通过 |
| 边界项：退供应商处置单 | 供应商退货单（仅拒收检验批可退、累计退量不超拒收批次、库存状态扣减、PURCHASE_RETURN 凭证、列表查询） | `src/backend/src/purchasing.js`（`createSupplierReturn/listSupplierReturns`）；`/api/quality/supplier-returns` | `supplier-return.test.js`（2 项）通过 |
| 边界项：自动核销与现金折扣自动计算 | 未分配收款自动核销、往来自动结算、收付款按折扣期自动计算现金折扣 | `src/backend/src/finance-deep.js`（`autoApplyUnappliedCash/autoSettleParty`）；`finance.js`（`autoDiscount`） | `finance-deep.test.js` 自动核销与现金折扣用例通过 |
| 边界项：多币种/多账簿 | 币种/汇率/折算/敞口；凭证 `ledger_id/company_id`；账簿主数据与账簿级报表隔离 | `finance-deep.js`、`accounting.js`、`platform.js` | `finance-deep.test.js`、`platform.test.js` 及 MySQL 集成测试通过 |
| 边界项：审批流/权限审计 | 通用审批（maker-checker）、API 权限校验、写操作审计日志与脱敏 | `platform.js`、`server.js` | `platform.test.js`、`server-rbac.test.js` 通过 |
| 边界项：法定报表 | 资产负债表、利润表、账簿试算平衡、法定报表汇总接口 | `finance-deep.js` | `finance-deep.test.js` 通过 |
| 边界项：跨订单 ATP 逐单预留 | 销售订单行记录 `atp_reservations`；ATP 查询展示 `reserved/reservationCount`；交付按行消耗预留；预留查询接口 | `src/backend/src/operations.js`、`sales.js` | `atp-reservations.test.js` 通过；MySQL 集成测试覆盖 |

### 8.2 数据与测试结果

- **数据库**：V007 追加 31 张表 + 21 个既有表新增列 + 索引（含 `uniq_master_data_versions` 唯一索引）+ 5 个科目（`1601/1602/2222/6602/6403`）+ 凭证类型 `DP/AD` + 种子（公司/账簿/币种/税率/角色/用户）；`init.sql`、`seed-config.sql` 同步更新；V001–V006 未改写。
- **SQLite 全量**：`npm test` 共 **85 项：84 通过、1 跳过（MySQL 集成测试按设计跳过）、0 失败**；新增测试文件：`warehouse.test.js`（4）、`production.test.js`（4）、`mrp-v060.test.js`（4）、`atp-reservations.test.js`（1）、`finance-deep.test.js`（7）、`platform.test.js`（5）、`server-rbac.test.js`（1）、`supplier-return.test.js`（2），`migration.test.js` 更新为 V001–V007 断言。
- **MySQL 8.0 实机**：本机 MySQL 8.0.33，重建 `erp_agent_test` 后执行 `npm run test:mysql`，`mysql.integration.test.js` **1/1 通过（0 失败，0 跳过）**，约 8.1s；覆盖 V001–V007 迁移、V007 表/列/唯一索引/种子、v0.4.x/v0.5.x 回归与 v0.6.0 全部主要流程。另在 `erp_agent_upgrade_test` 验证真实 MySQL 从 v0.5.1（V001–V006，72 张表）升级至 V007：迁移版本 V001–V007、总表数 72 → 103、新增列 21、种子数据到位。
- **构建**：`npm run build` 通过。

### 8.3 仍未完整实现（保留声明）

第六节路线项在 v0.6.0 已按上表落地**所列范围**，但以下子能力仍**未实现或仅部分实现**，不得对外声明为完整交付：

- **仓储执行**：独立包装发运工作站、由采购收货/销售订单自动生成上架/拣货任务、波次内任务排序/拣货策略优化、独立在途库存科目。
- **生产现场控制**：多工序/班次/能力**自动排程求解**（当前为工序顺序约束 + 班次记录 + 粗能力负荷检查）；**外协**（委外发料/收货/结算）；独立返工工单与返工成本归集；完工质检不合格的专门返工/让步接收/报废处置流程（当前拒收阻止完工并生成 NCR）；并行/重叠工序与工序转移批量。
- **财务与资金深化**：**外币业务单据与账簿折算/汇兑损益自动过账**（当前为币种/汇率/折算/敞口）；**平行账簿自动派生规则**（当前为凭证簿记归属与账簿级报表隔离）；多税行/多税率完整税务引擎、税码有效期与纳税申报；银行直连与余额调节表；固定资产重估/转移/减值；现金流量表/权益变动表/合并报表。
- **平台治理**：按公司/法人的**全量数据域隔离**（当前为凭证/账簿归属与账簿报表隔离、主数据关系校验，业务单据与主数据未按公司隔离）；字段级/数据级权限；按单据类型/金额的多级可配置审批矩阵；审批路由与组织层级联动；业务交易强制引用主数据版本快照。
- **MRP 深化**：有限产能排程（CRP）与能力约束自动排程；多来源仓优先级、运输提前期与调拨批量；预测消耗策略配置与多版本预测；按物料/物料组差异化时界与自动 firm/重排队列；多情景 what-if 方案管理。
- **退供应商处置**：与采购发票红冲、换货补货、供应商绩效的完整闭环。
- **其他**：前端无登录页（通过 Token 输入模拟身份）；审计日志同步写入、仅写操作、无归档/防篡改链；无备份/高可用/多租户。

## 九、v0.7.0 落地情况（2026-12-31）：v0.6.0 边界项逐项推进

> 本节逐项对应 v0.6.0 `doc/prd/v0.6.0/prd.md` 第 6 节边界项，按**实际已实现并有测试覆盖**与**仍未完整实现**分别列出。完整需求、接口、数据模型与验收标准见 `doc/prd/v0.7.0/prd.md`。

### 9.1 已实现并验证（自动化测试覆盖）

| 边界项（v0.6.0 §6） | 已实现范围 | 代码位置 | 自动化测试 |
| --- | --- | --- | --- |
| 仓储：自动任务、包装发运 | 采购收货自动生成 PUTAWAY 任务（来源收货行）、销售下单自动生成 PICK 任务（来源订单行）；独立包装工作站（按剩余数量/指定行包装、超包/重复/状态校验）与整单发运（原子抢占、调用交付、失败回滚包装状态、写回 `delivery_no`） | `src/backend/src/operations.js`、`src/backend/src/packing.js`；路由 `/api/warehouse/packages*` | `production-v070.test.js`（自动任务、包装发运用例）；MySQL 集成测试覆盖 |
| 生产：有限产能排程、外协 | 工序有限产能前推排程（工作中心日产能/工厂日历，跳过非工作日，写回工序排程日期与延期统计）；外协订单按 BOM 生成组件需求，委外发料过账 1408/1405，收货按材料成本 + 加工费入库并确认应付与 SC 未清项，分次收货 PARTIAL→CLOSED | `src/backend/src/production-advanced.js`；路由 `/api/production/schedule`、`/api/production/subcontract-orders*` | `production-v070.test.js`（排程、外协用例）；MySQL 集成测试覆盖 |
| 财务：外币业务单据与汇兑重估 | 采购/销售订单与发票支持币种/汇率/外币金额，发票本位币折算入账，往来未清项记录汇率；期末 `runFxRevaluation` 按期末汇率重估应收/应付，差额过账 6604 汇兑损益并更新未清项，期间+币种唯一 | `src/backend/src/finance-advanced.js`、`operations.js`、`accounting.js`；路由 `/api/finance/fx-revaluations` | `finance-v070.test.js`（外币+重估用例）；MySQL 集成测试覆盖 |
| 财务：平行账簿自动规则 | 科目映射 + 事件类型 + 比例（基点）规则；源凭证过账同事务生成目标账簿镜像凭证（`source_voucher_id`），仅镜像匹配科目，不平衡 409 回滚源业务；账簿试算隔离不重复 | `src/backend/src/finance-advanced.js`、`accounting.js`；路由 `/api/finance/ledger-rules` | `finance-v070.test.js`（平行账簿用例）；MySQL 集成测试覆盖 |
| 财务：税码有效期、多税行、纳税申报 | 税码 `effectiveFrom/effectiveTo` 校验与有效期检查；销售开票行级税码与多税率（行税额落库、凭证 1122/6001/2222）；`getTaxReturn` 销项按税码/税率、进项按发票税率、进项转出与应纳税额汇总 | `src/backend/src/finance-deep.js`、`operations.js`、`finance-advanced.js`；路由 `/api/finance/tax/return` | `finance-v070.test.js`（税码/多税率/申报用例）、`supplier-return-v070.test.js`（进项转出）；MySQL 集成测试覆盖 |
| 财务：现金流量表、所有者权益变动表 | 直接法现金流量表（经营/投资/筹资按对方科目归集、期初期末衔接校验、账簿隔离）；权益变动表（权益科目期初/变动/期末、净利润与含损益权益合计） | `src/backend/src/finance-advanced.js`；路由 `/api/finance/reports/cash-flow|equity` | `finance-v070.test.js`（报表用例）；MySQL 集成测试覆盖 |
| 平台：公司数据域 | `app_users.company_id/data_scope`，认证返回范围；公司范围用户创建采购/销售订单强制归属本公司，订单列表按公司过滤；用户管理校验与列表展示 | `src/backend/src/platform.js`、`server.js`；路由 `/api/platform/users`、`/api/orders/*` | `platform-v070.test.js`（数据域用例）、`server-v070.test.js`（HTTP 隔离）；MySQL 集成测试覆盖 |
| 平台：多级审批矩阵 | 策略按单据类型 + 金额区间分档配置步骤与要求角色（唯一约束）；审批按步骤推进/驳回取消后续步骤，步骤角色校验 403、maker-checker 409、非待审批 409；无策略单步通过；步骤明细查询 | `src/backend/src/platform.js`、`validation.js`、`server.js`；路由 `/api/platform/approval-policies`、`/api/platform/approvals*` | `platform-v070.test.js`（审批矩阵用例）、`server-v070.test.js`；MySQL 集成测试覆盖 |
| MRP：有限产能、多来源、预测策略/版本、物料时界 | `runMrp` 有限产能按工作中心日产能顺延计划生产订单（`CAPACITY_DELAYED`）；`item_sources` 多来源优先级与运输提前期（工作日回推）；预测消耗 `NEAREST/FORWARD/BACKWARD` 与预测版本过滤（`mrp_runs` 落库）；物料 `time_fence_days` 覆盖运行级时界；路由透传新参数 | `src/backend/src/mrp.js`、`validation.js`、`server.js`；路由 `/api/mrp/item-sources`、`/api/mrp/runs`、`/api/mrp/forecasts` | `mrp-v070.test.js`（4 项）、`server-v070.test.js`（路由参数透传）；MySQL 集成测试覆盖 |
| 退供应商换货与采购发票红冲 | 退供应商可选关联采购发票并自动生成换货补货采购订单；红冲生成红字发票与 借 2203 / 贷 1405 / 贷 2223 进项税额转出凭证，减少原发票未清应付，计入申报进项转出；重复/超额/未关联发票等错误分支 | `src/backend/src/purchasing.js`；路由 `/api/quality/supplier-returns/:id/reverse`、`/api/quality/purchase-invoice-reversals` | `supplier-return-v070.test.js`；MySQL 集成测试覆盖 |

### 9.2 数据与测试结果

- **数据库**：V008 追加 11 张表 + 34 个既有表新增列 + 8 个索引（含 `uniq_approval_policies_type_step`、`uniq_fx_revaluations_period` 唯一索引）+ 科目 `6604/2223` + 凭证类型 `FX/SU/RE/SF` + `SUBCONTRACT_ISSUE` 映射种子；`init.sql`、`seed-config.sql` 同步；V001–V007 未改写；`db.js` 迁移白名单加入 `V008`。
- **SQLite 全量**：`npm test` 共 **100 项：99 通过、1 跳过（MySQL 集成测试按设计跳过）、0 失败**；新增测试文件：`finance-v070.test.js`（3）、`production-v070.test.js`（4）、`platform-v070.test.js`（2）、`supplier-return-v070.test.js`（1）、`mrp-v070.test.js`（4）、`server-v070.test.js`（1）；`migration.test.js` 更新为 V001–V008 断言并校验 V008 表/列/索引/种子；`mrp-v060.test.js` 断言 `MRP-1.2`。
- **MySQL 8.0 实机**：本机 MySQL 8.0.33，重建 `erp_agent_test` 后执行 `npm run test:mysql`，`mysql.integration.test.js` **1/1 通过（0 失败，0 跳过）**，约 13.6s（前次约 12.0s）；覆盖 V001–V008 迁移、V008 11 表/34 列/8 索引（含两个唯一索引）/种子、v0.4.x–v0.6.x 回归及 v0.7.0 全部主要流程。
- **升级验证**：`erp_agent_upgrade_test` 模拟 v0.6.0 库（V001–V007、103 表、科目 19，含自定义仓库），执行 `initializeDatabase()` 后升级为 V001–V008、**表 103 → 114**、V008 新表 11、新列 34（缺失 `[]`）、科目 19 → 32、凭证类型 4、映射 2、账簿 2，自定义仓库与演示物料保留（未重复种 demo）。
- **构建**：`npm run build` 通过（`dist/assets/index-*.js` 约 451 kB，gzip 约 117 kB）。

### 9.3 仍未完整实现（保留声明）

- **仓储**：波次排序/拣货路径优化未实现；包装发运无物流单/装车计划。
- **生产**：有限产能排程为启发式前推（无求解器、换型、并行资源与自动重排）；外协无退货/质检/损耗结算/价格条件；MRP 有限产能为简单顺延，未与工序排程联动。
- **财务**：外币未覆盖库存/固定资产/报表折算与折算差额；平行账簿无准则差异规则引擎与合并抵消；采购发票仍整单税率（无行级多税率）；纳税申报无申报表格式/附加税/所得税；现金流量表仅直接法，无间接法调节表；固定资产无重估/减值。
- **平台**：公司数据域仅覆盖订单列表过滤与新建归属，未覆盖主数据/库存/凭证/往来/报表的全面隔离及组织单元范围；审批矩阵为顺序步骤，无并行会签/条件分支/委托/超时升级，且尚未强制接入采购/销售单据；无字段级权限。
- **MRP**：有限产能按工作中心顺序分配，无优先级优化/能力均衡；多来源无批量约束与多级调拨链；预测无按物料差异化区间与准确度分析；时界无物料组级与自动 firm 队列。
- **退供应商**：换货以同价补货采购订单表示，无换货收货核销跟踪；红冲为整单金额比例，无按行部分红冲与红字发票号管理；无供应商绩效。
- **其他**：前端无登录页（Token 输入模拟）；审计同步写入、无归档/防篡改；无备份/高可用/多租户。

---

## 十、v0.8.0 逐项落地 v0.7.0 §6 边界（2026-12-31）

### 10.1 逐项落地结论

| 边界项（v0.7.0 §6） | 已实现范围 | 代码位置 | 自动化测试 |
| --- | --- | --- | --- |
| 仓储：波次排序、上架自动库位、运输单/物流跟踪 | 波次按库位编码/有效期/批次写 `pick_sequence`，释放与列表按序；上架未指定库位自动选同仓启用 `STORAGE` 库位并做容量校验；包装发运生成 `shipments`（`SHP-*`、承运商、运单号），支持标记送达与状态校验 | `src/backend/src/warehouse.js`、`packing.js`；路由 `/api/warehouse/shipments*` | `v080-workflow.test.js`（3 项）、`v080-server.test.js`；MySQL 集成测试覆盖 |
| 生产：换型/并行机/锁定工序、外协质检/退料/短关/结算 | 排程读取 `setup_minutes`、`parallel_machines`，跳过 `schedule_locked` 工序并提供锁定/解锁；外协收货对需检物料生成检验批入质检库存；外协退料（借 1405 / 贷 1408）、短关与差异结算（借 5101 / 贷 1408） | `src/backend/src/production-advanced.js`；路由 `/api/production/operations/:id/lock`、`/api/production/subcontract-orders/:id/return|close|settle` | `v080-workflow.test.js`、`v080-server.test.js`；MySQL 集成测试覆盖 |
| 财务：重估/减值、公司账簿路由、附加税/所得税、折算差额、间接法现金流、合并报表 | 固资重估（借 1601 / 贷 4001，减少先冲储备超出计 6701）、减值（借 6701 / 贷 1603）与折旧基数调整；`postJournal` 按公司路由 PRIMARY 账簿，`createCompany` 自动建 PRIMARY；`getTaxReturn` 增加附加税与所得税，`accruePeriodTaxes` 幂等计提（6403/2224、6801/2225）；`postTranslationReserve` 折算差额入 4001；`getCashFlowIndirect` 与直接法勾稽；`getConsolidationReport` 公司汇总 + 参数化内部交易抵消 | `src/backend/src/finance-deep.js`、`finance-advanced.js`、`accounting.js`、`platform.js`；路由 `/api/finance/fixed-assets/:id/revalue|impair`、`/api/finance/taxes/accrue`、`/api/finance/translation-reserve`、`/api/finance/reports/cash-flow-indirect|consolidation` | `v080-finance.test.js`（3 项）、`v080-server.test.js`；MySQL 集成测试覆盖 |
| 平台：公司/组织数据域、并行审批/条件/委托/升级、订单接入审批矩阵、字段级权限 | 主数据与库存/订单按公司归属过滤，`ORG` 数据域继承公司并拦截越权 403 `DATA_SCOPE_VIOLATION`；审批策略并行组（AND 会签/OR 或签）、条件 JSON、委托代理、超时升级；采购/销售订单创建按策略置 `approval_status` 并拦截未审批收货/交付；客户信用额度与供应商税码字段按权限点掩码 | `src/backend/src/platform.js`、`operations.js`、`server.js`；路由 `/api/platform/approval-delegations`、`/api/platform/approvals/escalate` | `v080-platform.test.js`（3 项）、`v080-server.test.js`；MySQL 集成测试覆盖 |
| MRP：物料组时界、按物料预测窗口、调拨批量/来源可用量/多级调拨链、自动 firm、能力均衡、准确度、what-if | `item_groups` 与物料组时界优先级（物料 > 组 > 运行）；`items.forecast_consumption_days` 按物料覆盖消耗窗口；`min_transfer_quantity/transfer_multiple` 取整与计划外来源仓可用量截断；`STOCK_TRANSFER_DEMAND` 递归多级调拨；`autoFirmDays`、`levelCapacity`；`getForecastAccuracy`（MAPE/准确率）；`runWhatIfScenarios`（≤10 情景 simulate） | `src/backend/src/mrp.js`、`validation.js`、`server.js`；路由 `/api/mrp/item-groups`、`/api/mrp/forecast-accuracy`、`/api/mrp/what-if` | `v080-mrp.test.js`（3 项）、`v080-server.test.js`；MySQL 集成测试覆盖 |
| 退供应商：采购行级多税率、部分红冲/红字发票号、换货核销、供应商绩效 | 采购发票行级 `taxCode` 校验税种类型与有效期并落库行税率/税额；部分红冲按退供应商明细行与发票原行税率计算，写 `purchase_invoice_reversal_lines`、`red_invoice_no`、`reversal_date`；换货收货累计 `replacement_status/replacement_received_quantity`；`getSupplierPerformance` 期间评分与评级 | `src/backend/src/purchasing.js`、`operations.js`；路由 `/api/quality/supplier-performance`、`/api/quality/supplier-returns/:id/reverse` | `v080-purchasing.test.js`（2 项）、`v080-server.test.js`；MySQL 集成测试覆盖 |

### 10.2 数据与测试结果

- **数据库**：V009 追加 5 张新表（`item_groups/approval_delegations/purchase_invoice_reversal_lines/subcontract_returns/shipments`）+ 42 个既有表新增列 + 8 个索引 + 科目 `1603/2224/2225/4001/6701/6801` + 凭证类型 `CR/SV/IM/RV/ST/IT` + 映射 `SUBCONTRACT_RETURN/SUBCONTRACT_SETTLEMENT/ASSET_IMPAIRMENT` + 物料组种子；`init.sql`/`seed-config.sql` 同步；V001–V008 未改写；`db.js` 迁移白名单加入 `V009`；`generate.js` 修复 `schemaFor` 合并 `columnAdditions`。
- **SQLite 全量**：`npm test` 共 **116 项：115 通过、1 跳过（MySQL 集成测试按设计跳过）、0 失败**；新增测试文件：`v080-workflow.test.js`（3）、`v080-purchasing.test.js`（2）、`v080-finance.test.js`（3）、`v080-platform.test.js`（3）、`v080-mrp.test.js`（3）、`v080-server.test.js`（2）；`migration.test.js` 扩展 V001–V009 断言。
- **MySQL 8.0 实机**：本机 MySQL 8.0.33，重建 `erp_agent_test` 后执行 `npm run test:mysql`，`mysql.integration.test.js` **1/1 通过（0 失败，0 跳过）**，约 9.8s；覆盖 V001–V009 迁移、V009 5 表/42 列/8 索引/种子、v0.4.x–v0.7.x 回归及 v0.8.0 全部主要流程。
- **升级验证**：`erp_agent_upgrade_test` 导入 v0.7.0 发布版 `init.sql`（V001–V008、114 表、科目 32，含自定义物料 `RM-UPG9`），执行 `initializeDatabase()` 后升级为 V001–V009、**表 114 → 119**（+5 新表）、科目 32 → **38**（+6）、凭证类型 6、映射 3、物料组 2、8 个索引到位，自定义物料保留且 `company_id` 默认 1。
- **构建**：`npm run build` 通过（`dist/assets/index-*.js` 约 488 kB，gzip 约 125 kB）。

### 10.3 仍未完整实现（保留声明）

- **仓储**：波次排序为确定性排序而非路径最优/分区策略；上架自动库位仅取首个启用 `STORAGE` 库位，无容量均衡/物料-库位策略；运输单无装车计划、运费结算、多包裹合单与物流轨迹接口。
- **生产**：换型时间为固定值、并行机按台数线性放大产能，无换型矩阵与任务级并行机分配；能力均衡为贪心分配而非优化求解；外协无委外价格条件与损耗定额。
- **财务**：附加税/所得税仅汇总数据与计提凭证，无完整法定申报表/纳税调整/递延所得税；外币折算差额仅未清往来入 4001，无外币报表折算与合并折算差额；合并报表为同币种项目汇总 + 参数化内部交易抵消，无跨账簿合并、权益抵消、未实现内部损益抵消与少数股东权益；固资无重估增值折旧追溯与减值转回；间接法现金流营运资本按科目类型近似。
- **平台**：`ORG` 数据域仅记录组织并继承公司，无单据级组织过滤与层级汇总；字段级权限仅覆盖 2 个字段读取掩码；审批条件为 `all/any` + 基础比较运算（无脚本/公式引擎）；订单审批仅覆盖采购/销售订单收货/交付拦截，无状态回写与生产/委外订单接入。
- **MRP**：调拨批量仅最小量与倍数取整，无运输能力约束与在途分桶；多级调拨无优先级冲突消解与跨链合并；自动 firm 为阈值批量置位，无计划队列自动重排；能力均衡无优先级权重与工序级联动；准确度无版本对比与组织维度；what-if 无情景差异明细与敏感性分析。
- **退供应商**：部分红冲无税额尾差手工调整与红字发票作废流转；换货以补货订单收货累计状态表示，无逐行核销与超换货拦截；供应商绩效无索赔单与授标/准入联动。
- **其他**：前端无登录页（Token 输入模拟）；审计同步写入、无归档/防篡改；无备份/高可用/多租户。

## 十一、v0.8.1 逐项落地 v0.8.0 §6 边界（2026-12-31）

### 11.1 逐项落地结论

| 边界项（v0.8.0 §6） | 已实现范围 | 代码位置 | 自动化测试 |
| --- | --- | --- | --- |
| 仓储：波次路径/分区策略、上架容量均衡/物料-库位策略、合单/轨迹/装车计划/运费结算 | 波次 `LOCATION/ZONE/SERPENTINE` 策略、`zoneCode` 校验与 `route`；库位 `zone_code/pick_order/capacity` 与容量校验；上架 `BALANCED/FIXED/EMPTY` 策略；多包裹合单 `SHP-*` 与 `shipment_packages`；轨迹事件 `PICKED_UP/IN_TRANSIT/OUT_FOR_DELIVERY/DELIVERED/EXCEPTION`；装车计划 `LP-*` 创建/分配/发车/运费结算（借 6601 / 贷 2202） | `src/backend/src/warehouse.js`、`packing.js`；路由 `/api/warehouse/packages/consolidate`、`/api/warehouse/shipments/:id/tracking`、`/api/warehouse/load-plans*` | `v081-workflow.test.js`（2 项）、`v081-server.test.js`；MySQL 集成测试覆盖 |
| 生产：换型矩阵、并行机任务级分配、委外阶梯价与损耗定额 | `setup_matrices` 按机台上一任务组→当前组查表（同组 0 换型、缺省回退路线 `setup_minutes`）；并行机逐机台试排取最早完工并写回 `production_operations.machine_no`；`subcontract_price_tiers` 按数量匹配最高阶梯价；`loss_rate_percent` 计算组件 `loss_quantity` | `src/backend/src/production-advanced.js`、`validation.js`；路由 `/api/production/setup-matrices`、`/api/production/subcontract-price-tiers` | `v081-production.test.js`（2 项）、`v081-server.test.js`；MySQL 集成测试覆盖 |
| 财务：法定申报表/纳税调整/递延所得税、外币货币性/非货币性/报表折算、合并跨账簿/权益/未实现损益/NCI、重估追溯折旧/减值转回、EQC 细分 | `getTaxReturn` 输出 `statutoryReturns`（增值税/附加税/所得税）与 `taxAdjustments`（永久性差异/研发加计扣除/弥补亏损），`accruePeriodTaxes` 按 `deferredTaxCents` 计提 2226/1811；`getFxExposure` 区分货币性/非货币性；`translateStatements` 三率折算与差额过账；`getConsolidationReport` 支持 `ledgerIds`、`unrealizedProfitCents/equityInvestmentCents`、`ownership_percent` 少数股东权益；`revalueFixedAsset` 追溯折旧；`reverseFixedAssetImpairment` 借 1603 / 贷 6701；`getCashFlowIndirect` `cashEquivalents` 细分 | `src/backend/src/finance-advanced.js`、`finance-deep.js`；路由 `/api/finance/fx-exposure`、`/api/finance/translation-statements`、`/api/finance/fixed-assets/:id/reverse-impairment`、`/api/finance/tax/return`、`/api/finance/reports/consolidation` | `v081-finance.test.js`（4 项）、`v081-server.test.js`；MySQL 集成测试覆盖 |
| 平台：`ORG` 单据级过滤与层级汇总、可配置字段权限策略/写限制、审批公式引擎、审批回写与生产订单接入、审计链/归档 | 订单 `org_unit_id` 与 `resolveOrgScope`（组织+下级）过滤、`getOrgHierarchySummary` `direct/rollup/totals`；`field_permission_policies` 驱动读取掩码与写入拦截 403；审批公式 `expr`（`&&/||/!/and/or/not`、比较/算术、`contains/in/len` 白名单）；`decideApprovalRequest` 回写采购/销售/生产订单 `approval_status`，驳回置 `CANCELLED`；`writeAuditLog` SHA-256 链、`verifyAuditChain`、`archiveAuditLogs` 区间归档 | `src/backend/src/platform.js`、`operations.js`、`server.js`；路由 `/api/platform/field-permission-policies`、`/api/platform/org-summary`、`/api/audit/verify`、`/api/audit/archives` | `v081-platform.test.js`（4 项）、`v081-server.test.js`；MySQL 集成测试覆盖 |
| MRP：调拨在途/每日上限分桶、优先级冲突消解、自动 firm 队列重排、能力均衡优先级权重、预测版本对比与分组织、what-if 差异明细与敏感性 | `item_sources.transfer_transit_days/max_transfer_per_day` 与按日拆桶（`transferSplitCount`/`inTransitTransferCount`）；多来源顺序扣减与回退（`transferPriorityConflictCount`）；自动 firm 后按收料日/下达日重排 `queue_seq`（`refirmedCount`）；`capacityPriorityWeight` + `itemPriorities` 加权分配；`getForecastAccuracy` `byVersion/byOrgUnit`；`runMrp({scopeOrgUnitIds})`；what-if `deltas/differenceDetails/sensitivity` | `src/backend/src/mrp.js`、`server.js`；路由 `/api/mrp/runs`、`/api/mrp/forecast-accuracy`、`/api/mrp/what-if` | `v081-mrp.test.js`（3 项）、`v081-server.test.js`；MySQL 集成测试覆盖 |
| 退供应商：税额尾差手工调整、红字发票作废流转、换货逐行核销与超换货拦截、索赔单与绩效/准入联动 | `reverseSupplierReturnInvoice` 支持 `taxAdjustmentCents` 并落库；`voidPurchaseInvoiceReversal` 反向凭证 借 1405+2223 / 贷 2203、`status='VOIDED'`、恢复 `reversed_quantity` 与子账；`receivePurchaseOrder` 按退货行累计 `replaced_quantity`、超换货 409 `REPLACEMENT_OVER_RETURN`；`supplier_claims` 创建/审批（借 2203 / 贷 6601）/驳回，`getSupplierPerformance` 计入索赔扣分与 `admissionStatus`/`autoSuspend` | `src/backend/src/purchasing.js`、`operations.js`；路由 `/api/quality/purchase-invoice-reversals/:id/void`、`/api/quality/supplier-claims*`、`/api/quality/supplier-performance/evaluate` | `v081-purchasing.test.js`（3 项）、`v081-server.test.js`；MySQL 集成测试覆盖 |
| 其他：前端登录页、审计归档/防篡改链 | 前端 `LoginPage`（令牌登录/演示令牌/退出登录）与「深化 IV（v0.8.1）」页面；审计哈希链与 `audit_archives` 归档 | `src/frontend/src/main.jsx`、`styles.css`；`platform.js` | `v081-server.test.js`、`v081-platform.test.js`；`npm run build` 通过 |

### 11.2 数据与测试结果

- **数据库**：V010 追加 8 张新表（`setup_matrices/subcontract_price_tiers/load_plans/shipment_packages/shipment_tracking_events/field_permission_policies/audit_archives/supplier_claims`）+ 31 个既有表新增列 + 11 个索引（含 `uniq_setup_matrices/uniq_subcontract_price_tiers/uniq_shipment_packages`）+ 科目 `6601/1811/2226` + 凭证类型 `LF/DT` + 字段权限策略 4 条；`init.sql`/`seed-config.sql` 同步；V001–V009 未改写；`db.js` 迁移白名单加入 `V010`。
- **SQLite 全量**：`npm test` 共 **136 项：135 通过、1 跳过（MySQL 集成测试按设计跳过）、0 失败**；新增测试文件：`v081-workflow.test.js`（2）、`v081-production.test.js`（2）、`v081-finance.test.js`（4）、`v081-platform.test.js`（4）、`v081-mrp.test.js`（3）、`v081-purchasing.test.js`（3）、`v081-server.test.js`（2）；`migration.test.js` 扩展 V001–V010 断言；`v080-platform.test.js` 掩码调用补 `await`。
- **MySQL 8.0 实机**：本机 MySQL 8.0.33，重建 `erp_agent_test` 后执行 `npm run test:mysql`，`mysql.integration.test.js` **1/1 通过（0 失败，0 跳过）**，约 8.6s；覆盖 V001–V010 迁移、V010 8 表/31 列/11 索引/种子、v0.4.x–v0.8.0 回归及 v0.8.1 全部主要流程，最终试算平衡。
- **升级验证**：`erp_agent_upgrade_test` 导入 v0.8.0 发布版 `init.sql`（V001–V009、119 表、科目 38，含自定义数据），执行 `initializeDatabase()` 后升级为 V001–V010、**表 119 → 127**（+8 新表）、科目 38 → **41**（+3）、凭证类型 2、字段权限策略 4、11 个索引到位，自定义数据保留；SQLite 临时库 V009（120 表）→ V010（128 表）同样通过。
- **构建**：`npm run build` 通过（`dist/assets/index-*.js` 约 529 kB，gzip 约 134 kB）。

### 11.3 仍未完整实现（保留声明）

- **仓储**：波次为 `LOCATION/ZONE/SERPENTINE` 确定性排序（非路径最优求解，无行走距离矩阵）；上架为 `BALANCED/FIXED/EMPTY` 启发式（容量 0 视为不限）；装车计划无车辆体积/重量校验、多段运输与运费分摊。
- **生产**：换型矩阵仅按机台上一任务组顺序相关（无颜色/清洗二级属性与跨工作中心换型）；并行机为逐工序最早完工贪心（非全局优化）；委外阶梯价按数量匹配单阶梯（无协议价/有效期/币种），损耗为统一损耗率。
- **财务**：法定申报表为结构化 JSON（非税局标准报文）；递延所得税按传入 `deferredTaxCents` 计提（未按暂时性差异明细自动计算）；外币报表折算为简化三率法（未按科目/币种细分，未分摊折算差额至少数股东权益）；合并报表为 `ledgerIds` 汇总 + 参数化抵消（未自动识别内部交易/逐笔对账/递延税抵消）；重估追溯按已使用月数比例（未重述以前年度折旧费用）；减值转回上限为已计提减值与可折旧成本；间接法营运资本按科目类型近似。
- **平台**：`ORG` 过滤覆盖采购/销售/生产订单与 MRP 销售需求（库存/凭证/报表未按组织过滤）；字段权限覆盖主数据读取掩码与写入拦截（未覆盖全部实体与导出/报表字段）；审批公式为受限表达式语言（无脚本执行/扩展函数）；审批回写不自动触发下达/释放等业务动作；审计链为应用层 SHA-256 链（非外部 WORM/签名），归档保留源日志。
- **MRP**：调拨仅每日上限分桶（无车辆/运力总量与拼载）；多级调拨冲突为顺序扣减回退（非全局优化/跨链合并）；自动 firm 队列重排仅按日期排序；能力均衡权重为贪心排序；预测版本对比为同口径 MAPE 汇总；分组织分析仅按销售订单 `org_unit_id`；what-if 差异按聚合键比较（各 100 条上限）、敏感性为覆盖参数简单平均。
- **退供应商**：税额尾差为单次手工调整（±1000 元内）；红字作废为反向凭证 + 恢复数量/子账（无跨期作废与重新开具）；换货按物料累计核销（无批次级）；索赔为单级审批，准入联动为状态标记与自动停用（未与授标/询报价自动拦截）。
- **其他**：前端登录为本地令牌（`localStorage`，无会话过期/刷新令牌）；无备份/高可用/多租户。

## 十二、v0.8.3 工单管理（2026-12-31）

按《工单管理迭代需求》在生产管理下新增独立"工单管理"菜单（工作台/台账/执行/派工/质量/成本结案），生产订单负责制造需求、BOM 与成本对象，工单负责现场可执行任务、工序状态与实际产出；默认与生产订单一一映射（来源 `PRODUCTION_ORDER`），支持批次拆分父子工单与返工子工单（来源 `REWORK`）。

| 迭代 | 落地范围 | 代码位置 | 自动化测试 |
| --- | --- | --- | --- |
| 一：工作台与台账 | 从生产订单生成工单（BOM/工艺路线版本快照固化、重复生成 409）、按批次拆分父子工单；台账按工单号/物料/生产订单/工作中心/计划日期/负责人/状态筛选并显示计划量、已报工、合格、废品、待执行工序、欠料与成本状态；详情含来源、工序、物料需求、检验批、执行记录、状态日志与成本；工作台聚合待下达/缺料/待报工/待质检/待结算 | `src/backend/src/work-order.js`、`server.js`；前端 `WorkOrderPage` | `v082-workorder-ledger.test.js`（3） |
| 二：齐套与下达 | 齐套检查（快照有效/数量日期/物料缺口与预计可用日期/工作中心产能/上游审批/检验计划）；未通过 409 返回阻塞项；强制下达需理由并记录审计（force_flag + check_result）；下达按快照生成工序任务 | `work-order.js` | `v082-workorder-release.test.js`（3） |
| 三：派工与报工 | 工序派工（前道约束）；开始/暂停/恢复；报工数量勾稽（合格+废品+返工+在制=投入）、超计划 409、幂等键防重复扣料记账、人工/制费按工作中心费率凭证（借 5002 / 贷 5201+6201）、停机留痕、末道工序反冲领料（缺料 409）；领料/退料越界拦截；部分报工分批完成 | `work-order.js` | `v082-workorder-execution.test.js`（6） |
| 四：质量与处置 | 检验批创建（来源 WORK_ORDER）；返工生成子工单、报废计成本并扣减可入库、让步计入可入库、退回指定工序；原因/类型/检验批归属校验；质量暂停阻塞报工 | `work-order.js`、`quality.js` | `v082-workorder-quality.test.js`（3） |
| 五：入库与结案 | 部分完工入库（可入库量勾稽、检验物料入质检库存、借 1405 / 贷 5002）；结案阻塞项（未完工序/未完检验批/未清材料/数量差异）；成本分项归集与差异结转（借 5002 / 贷 5101 或反向，凭证类型 WV）；结案后禁止报工/领退料/入库/处置 | `work-order.js` | `v082-workorder-close.test.js`（3） |
| 菜单/权限/页面 | 生产管理下 6 个工单菜单（工作台/台账/执行/派工/质量/成本结案）+"生产计划与订单"更名；权限细分 production:write/release/execute/quality/close（路由层 + 服务端双重校验）；全站去除"深化"版本化命名；状态机动作由服务端返回 | `server.js`、`main.jsx` | `v082-workorder-server.test.js`（1，HTTP RBAC 与全流程） |

**数据与测试**：V011 迁移 9 张新表 + 10 索引（2 唯一）+ 凭证类型 WV；`db.js` 白名单加入 V011；V001–V010 未改写。SQLite `npm test` 共 **155 项：154 通过、1 跳过、0 失败**；MySQL 8.0.33 实机 `npm run test:mysql` **1/1 通过（约 9.3s）**，含工单全流程（生成→齐套下达→派工→幂等报工反冲→入库→结案）与 V011 结构断言，最终试算平衡。前端 `npm run build` 通过。

**保留边界**：并行工序仅保留字段与同组校验（无配置入口与有限产能联动）；工单检验批为记录型（不驱动库存状态转移）；结案差异按总额结转（不分项）；外协成本字段预留未联动；无冲销/重开流程；预计可用日期按提前期推算、产能按日历近似；工单未接入 ORG 过滤与审批流；详见 `doc/prd/v0.8.3/prd.md` §6。
