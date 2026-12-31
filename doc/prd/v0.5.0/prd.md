# v0.5.0 采购与应付、销售与应收、质量闭环（履约与质量闭环）

## 目标

在 v0.4.x 的业财一体化骨架上，把评审 #8（采购与应付）、#9（销售与应收）与 #7 部分（质量闭环）一次性交付为可执行的业务闭环：采购从请购审批、询报价、合同调用、订单收货到三单匹配发票与应付过账；销售从 ATP 承诺、信用控制、价格条件到交货、退货、贷项单核销应收；质量从计划版本/抽样方案到 NCR 与 CAPA 全流程。所有业务动作在同一数据库事务内同步更新库存/往来/凭证。

## 范围

### 采购与应付

- **采购申请审批与分批转单**：新建 PR 为 `approval_status=PENDING`；审批通过后才可转采购订单；驳回后申请取消且不可重审；转单支持 `quantity` 部分转单，记录 `purchase_requisition_conversions`，累计 `converted_quantity`，状态 `OPEN → PARTIAL → CONVERTED`。
- **采购发票（三单匹配）**：
  - 入参：`purchaseOrderId`、可选 `lines[{lineId, quantity, unitPrice?}]`、`supplierInvoiceNo?`、`invoiceDate?`、`taxRate?`、`tolerancePercent?`。
  - 发票数量 ≤ 已收货未开票数量（`INVOICE_OVER_RECEIPT`）；无指定行时自动取全部可开票数量；无可开票数量返回 `NOTHING_TO_INVOICE`。
  - 同供应商 + 供应商发票号重复校验：已过账或仍在冻结队列中均拒绝（`DUPLICATE_SUPPLIER_INVOICE`），校验发生在数量校验之前；冻结被驳回后同票号可重新提交。
  - 价差 = 发票行小计（发票数量 × 发票单价/订单单价）− 收货价值（发票数量 × 订单单价）；默认容差 `PURCHASE_PRICE_TOLERANCE_PERCENT=2`（可按请求覆盖）。
  - 容差内直接过账：写 `purchase_invoices`（`subtotal_cents/tax_rate/tax_amount_cents/price_variance_cents`）、`purchase_invoice_lines`、`subledger_items`（`KR` 应付，到期日 = 发票日 + 供应商 `payment_days`）。
  - 过账分录：借 2202 应付暂估（收货价值）+ 借/贷 2204 采购价格差异（价差）+ 借 2221 应交税费-进项税额（`subtotal × taxRate%`）/ 贷 2203 应付账款（价税合计）。
  - 超容差：不生成发票与凭证，写 `purchase_invoice_holds`（`FROZEN`，保存 `lines_json`、`freeze_reason`、金额/价差），返回 `status=FROZEN, holdId`；`invoicePurchaseOrder` 包装遇冻结返回 409 `INVOICE_PRICE_VARIANCE`。
  - 冻结审批：`approvePurchaseInvoiceHold` 复用冻结数据并复核可开票数量后正式过账，置 `APPROVED` 并记录 `invoice_id`；`rejectPurchaseInvoiceHold` 置 `REJECTED`；已处理不可重复操作。
- **询报价（RFQ）**：`purchase_rfqs` + `purchase_quotes`；报价仅 OPEN 询价单可提交、同供应商不可重复（`QUOTE_EXISTS`）；授标后中标报价 `AWARDED`、其余 `REJECTED`，可选 `createOrder` 自动生成采购订单并回写 `purchase_order_id`。
- **采购合同**：`purchase_contracts` + `purchase_contract_lines`（`max_quantity`/`called_quantity`）；调用时校验合同状态、生效日/失效日、剩余可调用数量（`CONTRACT_QUANTITY_EXCEEDED` 返回剩余量，`CONTRACT_EXPIRED`，`CONTRACT_NOT_EFFECTIVE`，`CONTRACT_EXHAUSTED`）；生成采购订单并回写 `contract_id`，累计已调用金额；全部合同行调用完毕合同置 `EXHAUSTED`。

### 销售与应收

- **ATP**：`atpAtDate` = 现存数量 + 截至该日未完成采购在途＋未完工生产 − 截至该日未发销售订单需求（日期取 `COALESCE(confirmed_date, requested_date, order_date)`）；`getAtp` 返回按日序列。销售下单逐行记录 `atp_status`（FULL/PARTIAL/NONE）与 `atp_confirmed_quantity`，不阻止下单但提示可承诺量。
- **信用检查**：客户 `credit_limit_cents`（0 不限额）、`payment_days`；敞口 = 客户 AR 未清金额 + OPEN/PARTIAL 销售订单未发数量 × 单价。下单时（敞口 + 订单金额）超额度 → `credit_status=HOLD` 并记录原因；HOLD 订单交货返回 409 `CREDIT_HOLD`；`releaseCreditHold` 置 `RELEASED`（记录放行原因/批准人与放行时间，幂等）。`getCustomerCredit` 返回额度、未清应收、订单占用、总敞口与可用额度；销售发票到期日使用客户账期。
- **销售价格条件**：`sales_price_conditions`（`customer_id` 为空表示通用价、`min_quantity`、有效期）；匹配优先级：客户专属 > 通用，同优先级数量门槛降序，再按最新记录；下单未填 `unitPrice` 时取条件价（`price_source=CONDITION`），无可用条件返回 409 `PRICE_NOT_FOUND`；手填单价为 `MANUAL`。
- **销售退货**：`sales_returns` + `sales_return_lines`；可退数量 = 已发 − 已退（`RETURN_OVER_SHIPPED` 返回可退数量），同订单行单次不可重复；成本取该订单行交付加权平均成本（无交付记录时取标准成本），库存回增；过账成本冲回凭证：借 1405 库存商品 / 贷 5001 主营业务成本（`SALES_RETURN_COST`）；累计 `sales_order_lines.returned_quantity`。物料启用检验时退货入库计入质检库存并生成检验批（来源 `SALES_RETURN_LINE`，`listInspectionLots/getInspectionLot` 返回 `return_no`）；未配置有效检验计划时整笔退货回滚并返回 `INSPECTION_PLAN_MISSING`。
- **销售贷项单**：每张退货单最多一张贷项单（`CREDIT_MEMO_EXISTS`）；凭证借 6001 主营业务收入 / 贷 1122 应收账款（`SALES_CREDIT_MEMO`）；按到期日顺序核销该客户 OPEN/PARTIAL 应收（写 `credit_memo_allocations`，更新未清金额与状态 CLEARED/PARTIAL），无可抵应收部分保留为未核销余额（`unapplied_amount_cents`），状态 OPEN/PARTIAL/APPLIED。
- **回款折让、未分配收付款与退款（资金收付扩展）**：
  - 核销明细 `items[{subledgerItemId, amount, discount?}]` 支持**回款折让**：`amount + discount ≤ 未清金额`（`CLEARING_AMOUNT_INVALID`），单据金额按实收 `amount` 计；收款分录增借 6603 财务费用-现金折扣 / 贷 1122；付款分录增借 2203 / 贷 6603；`subledger_clearings.discount_cents` 留痕。
  - **未分配收付款**：单据可只填 `unappliedAmount` 或 `items + unappliedAmount`（合计须大于 0），收款未核销部分贷 2205 预收账款、付款未核销部分借 1123 预付账款，写入 `cash_documents.unapplied_amount_cents` 与 `remark`；`listUnappliedCash` 返回未分配余额 > 0 的收付款单。
  - **后续核销**：`applyUnappliedCash` 从未分配余额中核销往来明细（收款：借 2205 / 贷 1122；付款：借 2203 / 贷 1123），凭证类型 `CASH_APPLICATION`（`RA`）；同一收付款单对同一往来明细不可重复核销（`CASH_ALREADY_APPLIED_TO_ITEM`）；余额不足返回 `CASH_AMOUNT_INVALID`；余额归零单据状态置 `APPLIED`。
  - **退款**：`refundUnappliedCash` 按未分配余额退款/退回（`REFUND_AMOUNT_INVALID`、`UNAPPLIED_AMOUNT_INSUFFICIENT`、`CASH_DOCUMENT_NOT_REFUNDABLE`）；收款退款 借 2205 / 贷 银行存款，付款退回 借 银行存款 / 贷 1123；凭证类型 `CASH_REFUND`（`RF`）；生成 `direction=REFUND` 的 `cash_documents` 记录（单号前缀 `RFD`），冲减原单未分配余额；余额归零且原单已全额退清时原单状态置 `REFUNDED`。

### 质量闭环（评审 #7 的 v0.5.0 范围）

- **检验计划版本与有效期**：同物料新建计划自动生成递增 `version`；新版本 `effective_from` 不得早于当前最新版本生效日（`INSPECTION_PLAN_EFFECTIVE_OVERLAP`）；新版本生效日晚于旧版本时旧版本 `effective_to = 新版本生效日 - 1`；同编码冲突 `INSPECTION_PLAN_CODE_EXISTS`；收货/完工/退货按业务日期取生效计划（`effective_from` 降序、`version` 降序）；计划列表返回 `is_current`。
- **抽样方案与 Ac**：`sampling_plan=FIXED` 使用特性 `sample_size`；`PERCENT` 使用 `sample_percent`，样本量 = `ceil(批次数量 × 比例%)`，至少 1 且不超过批次数量（向下取整）；特性 `accept_number` 为允许不合格样本数；样本录齐后，失败样本数 > Ac 即该特性判定 FAIL；存在 FAIL 特性时 `ACCEPT` 返回 `QUALITY_INSPECTION_FAILED`。
- **结果复核**：计划 `review_required=1` 时，使用决策前须由复核人提交 `reviewInspectionResults`（记录复核人/时间/意见），否则返回 `RESULT_REVIEW_REQUIRED`。
- **NCR 流程**：拒收生成 NCR 时写入 `supplier_id`（采购来源从收货追溯到采购订单供应商）、`disposition`（采购来源 `RETURN_SUPPLIER`、其他 `REWORK`；报废 `SCRAP`）与严重度；状态机 `OPEN → CONTAINED → ROOT_CAUSE_ANALYZED → ACTION_PLANNED → VERIFIED → CLOSED`；`updateNonconformance` 按遏制/根因/纠正预防措施自动推进状态，已验证后修改内容会重置为 `ACTION_PLANNED` 并清空验证结论（无变化保持 VERIFIED）；`verifyNonconformance` 要求遏制、根因、纠正措施齐全（`NCR_INCOMPLETE`），`effective=false` 退回措施制定；`closeNonconformance` 仅允许 VERIFIED（`NCR_NOT_VERIFIED`）；关闭后禁止修改/验证/重复关闭（`NCR_ALREADY_CLOSED`）。
- **CAPA**：`quality_capas`（可关联 NCR、类型、标题、根因、负责人、期限、状态 OPEN/IN_PROGRESS/VERIFIED/CLOSED、有效性验证结论与时间）与 `quality_capa_actions`（描述、责任人、期限、状态 OPEN/DONE、完成证据与时间）；`verifyCapa` 要求至少一条行动项（`CAPA_NO_ACTIONS`）且全部完成（`CAPA_ACTIONS_INCOMPLETE` 返回待完成数）；`closeCapa` 仅允许 VERIFIED（`CAPA_NOT_VERIFIED`）；已验证/关闭后不可新增行动项或完成行动项（`CAPA_NOT_EDITABLE`）；列表返回 `overdue`、行动项完成统计与明细。

## 关键会计科目与凭证类型（V005 配置种子）

- 新增科目：`2204 采购价格差异`（EXPENSE/借方）、`2205 预收账款`（LIABILITY）、`1123 预付账款`（ASSET）、`2221 应交税费-进项税额`（ASSET）、`6603 财务费用-现金折扣`（EXPENSE）。
- 新增凭证类型：`DG 销售贷项/退货`（SALES_CREDIT_MEMO）、`RA 收付款核销`（CASH_APPLICATION）、`RF 收付款退款`（CASH_REFUND）、`RT 销售退货成本`（SALES_RETURN_COST）。

## 主要接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/procurement/requisitions/:id/approve` | 审批采购申请（`approvedBy?`） |
| POST | `/api/procurement/requisitions/:id/reject` | 驳回采购申请（`reason?`） |
| POST | `/api/procurement/requisitions/:id/convert` | 转采购订单（`supplierId, unitPrice?, quantity?`） |
| GET/POST | `/api/purchasing/invoices` | 查询/创建采购发票（POST 超容差返回 `code=FROZEN`） |
| GET | `/api/purchasing/invoice-holds?status=` | 冻结队列 |
| POST | `/api/purchasing/invoice-holds/:id/approve\|reject` | 冻结发票审批/驳回 |
| GET | `/api/orders/purchase/:id/lines` | 采购订单行、可收货/可开票数量 |
| GET/POST | `/api/purchasing/rfqs`，POST `/api/purchasing/rfqs/:id/quotes\|award` | 询价、报价、授标 |
| GET/POST | `/api/purchasing/contracts`，POST `/api/purchasing/contracts/:id/orders` | 合同与合同调用下单 |
| GET | `/api/sales/atp?itemId=&warehouseId=&date=&horizonDays=` | ATP 按日查询 |
| GET | `/api/sales/credit/:customerId` | 客户信用敞口 |
| POST | `/api/orders/sales/:id/release-credit` | 信用冻结放行（`reason?, approvedBy?`） |
| GET | `/api/orders/sales/:id/lines` | 销售订单行、可开票/可退数量 |
| GET/POST | `/api/sales/price-conditions` | 销售价格条件 |
| GET/POST | `/api/sales/returns`，POST `/api/sales/returns/:id/credit-memo`，GET `/api/sales/credit-memos` | 退货、贷项单 |
| POST | `/api/quality/inspection-lots/:id/review` | 检验结果复核（`reviewer, remark?`） |
| POST | `/api/quality/nonconformances/:id/update\|verify\|close` | NCR 处理、效果验证、关闭 |
| GET/POST | `/api/quality/capas`，POST `/api/quality/capas/:id/actions\|verify\|close`，POST `/api/quality/capa-actions/:id/complete` | CAPA 与行动项 |
| POST | `/api/finance/cash-documents` | 收款/付款（支持 `items[].discount` 回款折让、`unappliedAmount` 未分配金额、`remark`） |
| GET | `/api/finance/unapplied-cash` | 存在未分配余额的收付款单 |
| POST | `/api/finance/cash-documents/:id/apply` | 使用未分配余额核销往来明细（`items[], transactionDate?`） |
| POST | `/api/finance/cash-documents/:id/refund` | 未分配余额退款/退回（`amount, transactionDate?, remark?`） |

## 数据库与迁移

- 追加 `V005__order_fulfillment_and_quality_closure.sql`（SQLite/MySQL 双套，由 `src/database/schema/tables.js` 生成）：13 张新表 + 旧表新增列（客户信用/账期、供应商账期、采购订单合同、采购发票税与价差、销售订单信用、销售订单行退货/ATP/价格来源、收款单据未核销与备注、核销折扣、采购申请转单/审批、检验计划版本/有效期/抽样/复核、特性接收数、检验批复核、NCR 供应商/处置/流程字段）与索引；不改写 V001–V004。
- 种子配置追加 5 个科目与 4 个凭证类型；旧库升级后 `purchase_requisitions.approval_status` 默认 `APPROVED` 以兼容存量。

## 验收标准

- 采购申请：新建为 PENDING，未审批转单被拒；审批幂等；驳回后取消且不可审批；部分转单生成多条转换记录与 `PARTIAL` 状态，超剩余量被拒，全量转单后 `CONVERTED` 且不可重复转单。
- 采购发票：容差内发票正确计算小计/税额/价差并过账 2202/2204/2221/2203；应付到期日按供应商账期；重复票号被拒；超数量、无可开票数量被拒；超容差返回冻结且不生成发票/凭证，冻结期内重复票号被拒；批准冻结合账并标记 APPROVED，重复审批/驳回被拒；驳回后可同票号重新提交；`invoicePurchaseOrder` 遇冻结返回 `INVOICE_PRICE_VARIANCE`。
- RFQ：同供应商重复报价被拒；授标更新所有报价状态并可生成正确单价/数量/交期采购订单；已授标询价单不可再报价或授标。
- 合同：按合同下单校验生效日/失效日/剩余量；累计调用与金额正确；耗尽后 `EXHAUSTED` 不可再调用；起止日期与重复物料被校验。
- 销售：ATP 按现存+在途+在产−未发需求计算并随订单增加下降；订单行记录 ATP 状态/确认量；无价格条件时返回 `PRICE_NOT_FOUND`，客户专属与数量门槛优先级正确，手填单价标记 MANUAL；超信用额度订单 HOLD 且不可交货，放行后可交货且幂等，新增订单继续受敞口约束，未清应收按客户账期到期。
- 退货与贷项：退货按交付成本冲回库存与成本凭证；可退数量与重复行校验；贷项单金额正确并优先核销未清应收，重复开具被拒；应收清零后新贷项单保留未核销余额（OPEN）；退货启用检验物料生成质检库存和来源为 `SALES_RETURN_LINE` 的检验批并可放行；缺少有效检验计划时整笔回滚。
- 资金收付：收款带 `discount` 时借 6603 财务费用-现金折扣、贷 1122，应付明细按核销额+折让清零，单据金额按实收计；`discount` 与核销额之和超过未清金额被拒；收款未分配部分贷 2205 预收账款，后续 `apply` 借 2205 / 贷 1122 并生成 `CASH_APPLICATION` 凭证，余额归零单据置 `APPLIED`；同一单对同一往来明细重复核销被拒（`CASH_ALREADY_APPLIED_TO_ITEM`）；退款生成 `direction=REFUND` 的 `RFD-` 单据与 `CASH_REFUND` 凭证（借 2205 / 贷 银行），部分退款后余额保留、全额退款后原单 `REFUNDED`；付款未分配部分借 1123 预付账款，退回时借 银行 / 贷 1123；未分配列表只返回余额大于 0 的收付款单；所有凭证试算平衡。
- 质量：检验计划版本递增、早于当前版本生效日被拒、新旧版本有效期衔接与按日选生效计划正确、编码冲突被拒；PERCENT 抽样按批量计算、Ac 允许范围内不合格样本不阻断接受、超过 Ac 阻断接受、样本不足阻断决策与复核；review_required 计划未复核不能决策；NCR 状态机逐级推进、验证无效退回、验证后修改重置、关闭前必须验证、关闭后锁定；CAPA 无行动项不可验证、行动项未完成不可验证、违反完成/验证/关闭锁定均被拒；逾期标记正确。
- 迁移：V001 数据库可升级到 V005，保留原有数据与凭证，V005 新表/新列/科目/凭证类型存在。
- 前端：“采购协同”“履约与回款”页面及增强后的采购申请、销售订单、质量管理、主数据页面可完成上述操作；`npm run build` 通过。
- 接口冒烟：通过 HTTP 完成 RFQ→授标生成 PO→收货→开票→CAPA 行动项完成与验证→价格条件下销售下单等流程。

## 边界与后续版本

- 未包含：仓储执行（库位、波次、拣配、批次/序列号）、工序检验、退货返工/退供应商处置单、预收/预付按订单自动核销与现金折扣自动计算（当前由用户手工指定核销明细、折让金额与未分配金额）、多币种/多账簿、税务引擎、审批流/权限审计与法定报表；ATP 为汇总可用量而非逐单分配；信用检查不包含外部征信与担保。
- 以上能力按 `doc/prd/erp-complete/review-response.md` 的路线归属 v0.6.0 / v0.7.0。
- MySQL 8.0 实机集成测试仍为补充验收项（当前环境无 MySQL/Docker）。
