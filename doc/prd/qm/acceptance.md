# 质量管理（QM）验收标准

- 创建检验计划：包含合法特性上下限的计划创建成功，物料 `inspection_required` 置为 1；重复为同一物料创建计划被拒绝；特性编码重复、上下限全空或下限大于上限被校验拒绝。
- 采购收货：启用检验的物料收货后，库存 `quantity` 不增加、`quality_quantity` 增加，生成检验批和借贷平衡的暂估凭证；未启用检验的物料仍直接进入可用库存。
- 生产完工：启用检验的产出物料完工后计入质检库存并生成检验批；未完工/未领料等既有校验保持生效。
- 库存隔离：质检库存与冻结库存不可用于销售发货和生产领料，接口返回业务错误而不是负数库存。
- 结果录入：对 `RESULTS_PENDING` / `UD_PENDING` 检验批可按特性与样本编号录入测量值；重复录入同一（特性，样本）保留历史并以最新结果判定；样本编号超出 1..`sample_size` 被拒绝（`INVALID_SAMPLE_NO`）。
- 样本完整性：样本量为 3 的特性只录入 1–2 个样本时检验批保持 `RESULTS_PENDING`，决策返回 `INSPECTION_RESULTS_INCOMPLETE`；全部 3 个样本录入后自动变为 `UD_PENDING`，列表与详情返回 `recorded_sample_count/required_sample_count`。
- 汇总判定与部分失败：3 个样本中 2 个合格、1 个不合格时，特性判定为不合格、`failed_sample_count=1`，接受返回 `QUALITY_INSPECTION_FAILED`；复测失败样本合格后 `failed_sample_count=0`，可接受放行；拒收/报废在样本齐全且存在失败样本时仍可执行。
- 决策拦截：结果未全部录入时决策返回 `INSPECTION_RESULTS_INCOMPLETE`；存在 `FAIL` 样本时 `ACCEPT` 返回 `QUALITY_INSPECTION_FAILED`。
- 接受放行：`ACCEPT` 后质检库存等量转为可用库存，总数量和平均成本不变，检验批变为 `ACCEPTED`，后续可正常发货。
- 拒收隔离：`REJECT` 后库存从质检转为冻结，生成 `MAJOR` 不合格报告，检验批变为 `REJECTED`，产生两笔方向相反的状态事务。
- 报废记账：`SCRAP` 后质检库存扣减，生成 `QUALITY_SCRAP` 凭证，借方 5303 质量报废损失、贷方 1405 库存商品，金额等于报废数量乘以移动平均成本且借贷平衡；生成 `CRITICAL` 不合格报告；检验批变为 `SCRAPPED`。
- 重复决策：已决策检验批再次决策返回 `LOT_ALREADY_DECIDED`，不产生二次库存或凭证影响。
- 迁移与界面：V001/V002 数据库可升级至 V003，新增质量表与 `QUALITY_SCRAP` 映射可用；前端“质量管理”页面可创建计划、录入结果、执行决策并查看不合格报告；后端测试与前端构建通过。

## v0.5.0 扩展验收（质量闭环）

- 计划版本：同物料新计划生成递增版本；新版本生效日早于当前版本被拒（`INSPECTION_PLAN_EFFECTIVE_OVERLAP`）；新版本生效日晚于旧版本时旧版本 `effective_to` 自动设为前一天；同生效日新版本允许并成为当前生效计划；按日期查询生效计划返回正确版本；计划编码重复被拒。
- 抽样与接收数：PERCENT 计划按批次数量计算样本量（批次 10、比例 20% → 2 个样本，忽略特性固定样本量）；样本编号越界被拒；样本未录齐不能决策或复核；Ac=1 时 1 个不合格样本仍判定通过且可接受；存在 1 个不合格样本时 Ac=0 特性阻断接受并返回 `QUALITY_INSPECTION_FAILED`。
- 结果复核：`review_required=1` 的计划在样本齐全后直接 `ACCEPT` 返回 `RESULT_REVIEW_REQUIRED`，完成复核后可接受放行。
- 拒收与 NCR：拒收生成 NCR 并记录供应商（来自采购订单）、`RETURN_SUPPLIER` 处置与 MAJOR 严重度；列表返回供应商信息。
- NCR 状态机：逐级保存遏制/根因/措施推进状态；资料不全验证返回 `NCR_INCOMPLETE`；验证无效退回 `ACTION_PLANNED`，验证有效置 `VERIFIED`；验证后修改内容重置并清空验证结论，无修改保持 VERIFIED；未验证关闭返回 `NCR_NOT_VERIFIED`；关闭后修改/验证/再次关闭返回 `NCR_ALREADY_CLOSED`。
- CAPA：无行动项验证返回 `CAPA_NO_ACTIONS`；部分完成验证返回 `CAPA_ACTIONS_INCOMPLETE` 并提示剩余数量；全部完成后可验证有效性（`VERIFIED`），再关闭（`CLOSED`）；已验证/关闭后新增行动项或完成行动项被拒；逾期 CAPA 标记 `overdue=true`，关闭后为 false；列表返回行动项统计与明细。
- 退货检验：启用检验的物料退货数量进入质检库存并生成 `SALES_RETURN_LINE` 检验批（含 `return_no`）；检验放行后转为可用库存；缺少有效计划时整笔退货回滚，库存、销售退货单与订单行退货数量均不变化。
- 迁移与界面：V001 升级至 V005 后新表、新列、科目与凭证类型存在；前端质量管理页可维护计划版本/抽样/复核、提交结果复核、处理 NCR 与 CAPA，后端测试与前端构建通过。

## v0.5.1 评审修复验收（QM 相关）

- 检验批业务日期：收货/完工/退货分别在检验计划版本切换日前后的业务日期执行，检验批 `business_date` 与所选计划版本与业务日期一致（切换日前业务日选旧版本、切换日及之后选新版本）；收货/完工/退货日期非法（如 `2026-02-30`、`2026-13-01`）返回 400 `INVALID_RECEIPT_DATE` / `INVALID_COMPLETION_DATE` / `INVALID_RETURN_DATE` 且不产生业务单据、检验批或库存变化；业务日期早于所有计划 409 `INSPECTION_PLAN_MISSING` 并回滚收货/退货。
- ATP 库存隔离：待检（`quality_quantity`）与拒收冻结（`blocked_quantity`）库存不计入 ATP，接受放行转为可用库存后才计入；相关用例见 `src/backend/test/review-fixes.test.js` 的 `#1`、`#6a/#6b/#6c`。
- 迁移：`V006__review_fixes.sql` 增加 `inspection_lots.business_date`；SQLite 与 MySQL 实机升级（V001→V006）均验证通过。
