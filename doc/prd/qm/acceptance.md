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
