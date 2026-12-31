# FI/CO 扩展产品需求

## 目标

在现有单组织、单账簿、人民币 MVP 上建立可追溯的业财闭环，用于剖析 SAP FI/CO 的核心逻辑：子模块事件触发总账凭证，凭证行带成本对象，总账余额按期间自动归集，生产订单承接实际投入并在月末计算在制与差异。

## 范围

- FI：科目表、凭证类型元数据、自动凭证、手工凭证、总账期间余额、科目明细账、试算平衡、应收/应付开放项目、收款/付款和部分/全额清账。
- CO：成本中心、内部订单、工作中心/工艺路线、生产订单计划与实际成本、制造费用分摊、在制品计算、生产订单差异结算。
- 采购：分批收货，库存与暂估应付同步记账；供应商发票数量不得超过已收货未开票数量；发票形成应付开放项目。
- 销售：分批交货，交货时结转存货成本；销售发票不得超过已交付未开票数量；开票形成应收开放项目。
- 生产：BOM 领料、工序报工、人工/制造费用计入生产订单、标准成本完工入库、月结计算剩余 WIP 和已完工订单差异。
- 月结：按期间顺序执行成本中心分摊、WIP 调整、生产差异结算、凭证/事件/试算检查；全部通过后允许关账并开启下一期间。

## 关键规则

1. 单据过账、凭证、子账项目、总账期间余额和库存变更在同一数据库事务内提交或回滚。
2. 过账日期必须落在开放期间；凭证借贷相等；科目必须启用且已配置。
3. 总账归集以已过账凭证行作为唯一来源；期间余额保存借贷发生额与按科目正常余额方向计算的期末余额。
4. 采购发票对收货数量做三单匹配的数量控制；当前单价沿用采购订单，暂估与发票差额策略尚未开放。
5. 销售收入在开票时确认，销售成本在交货时确认。当前不含税，不模拟增值税税额。
6. 生产订单实际材料来自领料移动平均成本；人工和制造费用来自报工分钟数乘工作中心费率；完工库存按物料标准成本计价，差额月结结算。
7. WIP = 生产订单累计材料、人工、制造费用实际投入 − 已入库产成品价值，最低为零。
8. 成本中心分摊按配置的基点比例分配本期已过账费用；每个发送方分摊比例必须合计 100%。

## 不在本版本范围

多公司/多账簿、多币种、税务引擎、信用控制、质量检验、批次/序列号、审批流、反记账、锁定并发、SAP 主数据复制，以及法定会计报表。该版本是教学和本地演示实现，不宣称与 SAP 产品行为完全等同。

## v0.6.0 扩展（2026-12-31）

- 新增财务深化：币种/汇率（直接/反向/交叉）与折算/敞口；税码与含税/不含税计算、销售发票销项税（2222）与税汇总；付款建议（现金折扣、maker-checker、银行 CSV、审批后执行）；银行对账单导入与手工/自动匹配；固定资产与直线法月折旧（6602/1602）、处置；期间调整凭证；法定报表（资产负债表/利润表/试算平衡）与账簿隔离；未分配收款自动核销与往来自动结算；收付款现金折扣自动计算。
- 边界：外币业务单据/账簿折算与汇兑损益、平行账簿自动记账规则、多税行完整税务引擎与纳税申报、现金流量表/权益变动表/合并报表、固定资产重估/减值等未实现。详见 `doc/prd/v0.6.0/prd.md` §1.3、§6。

## v0.7.0 扩展（2026-12-31）

- **外币业务与汇兑重估**：采购/销售订单与发票支持币种/汇率/外币金额，发票本位币折算入账，往来未清项记录汇率；`runFxRevaluation` 按期末汇率重估未清外币应收/应付，差额过账 6604 汇兑损益并更新未清项，期间+币种唯一（`uniq_fx_revaluations_period`）；`listFxRevaluations` 查询。
- **平行账簿自动规则**：`createLedgerRule/listLedgerRules`（源→目标账簿、事件类型、科目映射、比例基点）；源凭证过账同事务镜像生成目标账簿凭证（`source_voucher_id`），仅镜像匹配科目，不平衡 409 `LEDGER_RULE_UNBALANCED` 回滚。
- **税码有效期与多税行**：税码 `effectiveFrom/effectiveTo` 校验与有效期检查（409 `TAX_CODE_NOT_EFFECTIVE`、400 `TAX_TYPE_MISMATCH`）；销售开票行级税码（`invoiceSalesOrder(orderId, [{lineId, quantity, taxCode}])`）支持多税率行税额与凭证；`getTaxReturn` 汇总销项（按行税码/税率）、进项（按采购发票税率）、进项转出与应纳税额。
- **报表**：`getCashFlowStatement`（直接法，经营/投资/筹资按对方科目归集，期初期末衔接校验，账簿隔离）；`getEquityStatement`（权益科目期初/变动/期末、净利润与含损益权益合计）。测试：`finance-v070.test.js`（3 项）、`supplier-return-v070.test.js` 通过；MySQL 集成测试覆盖。
- 仍未实现：外币库存/固定资产/报表折算与折算差额、平行账簿准则差异规则引擎与合并抵消、采购发票行级多税率、纳税申报表格式/附加税/所得税、现金流量表间接法、固定资产重估/减值、合并报表。详见 `doc/prd/v0.7.0/prd.md` §6。

## v0.8.0 扩展（2026-12-31）

- **固定资产重估与减值**：`revalueFixedAsset`（增值 借 1601 / 贷 4001，减少先冲 4001 储备超出计 6701）、`impairFixedAsset`（借 6701 / 贷 1603，超账面 409），折旧基数按 `revalued_cost_cents - impairment_cents` 在剩余年限计提；路由 `POST /api/finance/fixed-assets/:id/revalue|impair`。
- **公司账簿路由**：`postJournal` 按 `companyId` 路由 PRIMARY 账簿；`createCompany` 自动建 PRIMARY 账簿；主数据/库存/订单/报表按公司归属过滤。
- **附加税与所得税**：`getTaxReturn` 增加 `surtax`（默认 7/3/2%）与 `incomeTax`（默认 25%）；`accruePeriodTaxes` 幂等计提 借 6403 / 贷 2224 与 借 6801 / 贷 2225。
- **外币折算差额与间接法现金流**：`postTranslationReserve` 将未清外币往来折算净差额过账 4001（幂等）；`getCashFlowIndirect` 从净利润调节营运资本变动并与直接法勾稽（`reconciles`）。
- **合并报表**：`getConsolidationReport` 按公司汇总并支持内部应收/应付/收入/费用参数化抵消。
- 测试：`v080-finance.test.js`（3 项）、`v080-server.test.js` 通过；MySQL 集成测试覆盖。仍未实现：完整法定申报表/纳税调整/递延所得税、外币报表折算与合并折算差额、跨账簿/权益/未实现内部损益抵消与少数股东权益、重估增值折旧追溯与减值转回、间接法 EQC 细分。详见 `doc/prd/v0.8.0/prd.md` §6。

## v0.8.1 扩展（2026-12-31）

- **法定申报表与纳税调整**：`getTaxReturn` 新增 `statutoryReturns`（`vatReturn` 增值税申报、`surtaxReturn` 附加税申报、`incomeTaxReturn` 所得税申报）；`taxAdjustments` 支持 `permanentDifferencesCents`（纳税调整净额）、`researchSuperDeductionCents`（研发加计扣除）、`lossCarryforwardCents`（弥补以前年度亏损），非法 400 `INVALID_TAX_ADJUSTMENT`；`incomeTax` 返回 `taxableIncomeCents/effectiveRatePercent` 等；路由 `GET /api/finance/tax/return?taxAdjustments=<JSON>`。
- **递延所得税**：`accruePeriodTaxes({deferredTaxCents})`——正数（应纳税暂时性差异）借 6801 / 贷 2226 递延所得税负债，负数（可抵扣暂时性差异）借 1811 递延所得税资产 / 贷 6801，`eventType='DEFERRED_TAX_ACCRUAL'`、`sourceId=period*10+4` 幂等。
- **外币货币性/非货币性区分**：`getFxExposure`（`GET /api/finance/fx-exposure`）按 `MONETARY_ACCOUNT_CODES` 划分 `monetary`（期末汇率重估）与 `nonMonetary`（历史成本，`restatedAtClosingRate=false`）并汇总未清外币往来 `openFxItems`。
- **外币报表折算**：`translateStatements`（`POST /api/finance/translation-statements`）资产/负债按 `closingRate`、权益按 `historicalRate`、收入/费用按 `averageRate` 折算，差额 `translationDifferenceCents` 可 `post:true` 过账（正差 借 1122 / 贷 4001，负差 借 4001 / 贷 2203，`TRANSLATION_RESERVE`）；非法汇率 400 `INVALID_TRANSLATION_RATE`。
- **合并报表扩展**：`getConsolidationReport` 支持 `ledgerIds` 跨账簿汇总、`companies.ownership_percent` 计算少数股东权益（`nonControllingInterestEquityCents/parentEquityCents/nonControllingInterestCents`，越界 400 `INVALID_OWNERSHIP`）、抵消 `unrealizedProfitCents`（未实现内部损益）与 `equityInvestmentCents`（权益抵消），路由支持 `ledgerIds/eliminateUnrealizedProfit/eliminateEquityInvestment/minorityInterest`。
- **固定资产**：`revalueFixedAsset` 记录 `revaluation_date/accumulated_at_revaluation_cents` 并返回追溯折旧调整 `retrospectiveAdjustmentCents` 与重估后月折旧 `monthlyDepreciationAfterCents`；`reverseFixedAssetImpairment`（`POST /api/finance/fixed-assets/:id/reverse-impairment`）借 1603 / 贷 6701 转回减值，上限为已计提减值与可折旧成本（`NO_IMPAIRMENT_TO_REVERSE`/`IMPAIRMENT_REVERSAL_EXCEEDS_IMPAIRMENT`/`IMPAIRMENT_REVERSAL_EXCEEDS_CARRYING`）。
- **间接法现金流 EQC 细分**：`getCashFlowIndirect` 返回 `cashEquivalents{cashOnHandCents, cashEquivalentsCents, totalCents, accounts[]}`（1001/1002 为现金，其余现金科目为现金等价物）。
- 测试：`v081-finance.test.js`（4 项）、`v081-server.test.js` 通过；MySQL 集成测试覆盖。仍未实现：税局标准申报报文、按暂时性差异明细自动计算递延税、按科目/币种细分折算汇率与折算差额分摊至少数股东权益、内部交易自动识别与逐笔对账抵消、重估追溯重述以前年度折旧费用。详见 `doc/prd/v0.8.1/prd.md` §6。
