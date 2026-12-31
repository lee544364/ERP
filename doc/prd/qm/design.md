# 质量管理（QM）设计说明

## 分层与模块

```text
React“质量管理”页
  ├─ 检验计划（主数据 + 特性）
  ├─ 检验批列表 / 详情（结果录入、使用决策）
  └─ 不合格报告列表
        ↓ REST API + Zod 校验
quality.js
  ├─ evaluateMeasurement：上下限判定
  ├─ createInspectionLot(tx)：收货/完工事务内建检验批
  ├─ recordInspectionResult / decideInspectionLot
  └─ NCR 与 QUALITY_SCRAP 过账（复用 postJournal）
        ↓ 同一事务
inventory.js（三状态库存 + 状态转换事务）
operations.js（收货/完工触发检验）
tables.js → V003__quality_mrp_extension.sql
```

## 数据模型（V003 新增）

| 表 | 说明 |
| --- | --- |
| `inspection_plans` | 检验计划：`plan_code`、`plan_name`、`item_id`、`active_flag` |
| `inspection_plan_characteristics` | 检验特性：`characteristic_code`、`characteristic_name`、`lower_limit`、`upper_limit`、`unit`、`sample_size` |
| `inspection_lots` | 检验批：`lot_no`、`plan_id`、`item_id`、`warehouse_id`、`source_type/source_id`、`quantity`、`status`、`decision`、`decision_reason`、`decided_at` |
| `inspection_results` | 结果历史：`lot_id`、`characteristic_id`、`sample_no`（V004，默认 1）、`measured_value`、`lower_limit/upper_limit`（快照）、`result_status`、`recorded_at` |
| `quality_nonconformances` | 不合格报告：`ncr_no`、`lot_id`、`item_id`、`severity`、`description`、`quantity`、`status` |

既有表扩展：

- `items.inspection_required`：是否启用检验（由检验计划创建置 1）。
- `inventory_balances.quality_quantity` / `blocked_quantity`：质检与冻结数量。
- `inventory_transactions.stock_status`：事务所属库存状态。

## 库存三状态模型

| 状态 | 字段 | 用途 |
| --- | --- | --- |
| 可用 | `quantity` | 发货、领料、盘亏等可用量计算 |
| 质检 | `quality_quantity` | 收货/完工待检，不可用 |
| 冻结 | `blocked_quantity` | 拒收隔离，不可用 |

`applyInventory` 接收 `stockStatus` 参数决定增减列，总数量 `total = quantity + quality + blocked` 与平均成本逻辑保持一致；`transferStockStatus` 在同一事务中写入两条状态相反的事务，仅移动数量不改变持有总量。

## 样本规则

- 样本明细：每个检验特性需要 `sample_size` 个样本（编号 1..`sample_size`），结果记录在 `inspection_results.sample_no`；同一（特性，样本）可多次录入，最新记录生效并保留历史。
- 样本完成条件：`sampleProgress` 统计每个特性的全部样本是否均有结果；仅当全部特性全部样本齐全时 `recordInspectionResult` 将检验批从 `RESULTS_PENDING` 置为 `UD_PENDING`；`decideInspectionLot` 再次校验完整性。
- 汇总判定：单样本按上下限判定；特性结果 = 全部样本最新结果中任一个 FAIL 则 FAIL，全部 PASS 才 PASS（样本未齐为 PARTIAL/PENDING）；批次任一 FAIL 样本即禁止 ACCEPT。
- 详情接口 `getInspectionLot` 的 `characteristics[].samples[]` 返回每个样本的 `latestResult` 与历史，`resultStatus` 为 PENDING/PARTIAL/PASS/FAIL；列表返回 `recorded_count`（已录样本数）、`required_sample_count`（所需样本总数）、`fail_count`（最新失败样本数）。
- API 录入请求新增可选 `sampleNo`（默认 1，正整数且不超过 `sample_size`）。

## 检验批状态机

```text
收货/完工触发 → RESULTS_PENDING
   └─ 全部特性有结果 → UD_PENDING
          ├─ ACCEPT（无 FAIL）→ ACCEPTED
          ├─ REJECT → REJECTED（+NCR，库存转冻结）
          └─ SCRAP → SCRAPPED（+NCR，扣减库存并过账）
```

## 会计处理

新增科目 `5303 质量报废损失`（费用类、借方正常）；新增事件 `QUALITY_SCRAP` 映射：借 5303 / 贷 1405 库存商品；新增凭证类型 `QS 质量报废`。报废金额 = 报废数量 × 物料当前移动加权平均成本（分）。

## API 契约

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/quality/inspection-plans` | 检验计划（含特性） |
| POST | `/api/quality/inspection-plans` | 创建检验计划并启用物料检验 |
| GET | `/api/quality/inspection-lots?status=` | 检验批列表（含进度统计、来源单号） |
| GET | `/api/quality/inspection-lots/:id` | 检验批详情（特性、最新结果、历史、NCR） |
| POST | `/api/quality/inspection-lots/:id/results` | 录入特性测量值 |
| POST | `/api/quality/inspection-lots/:id/decision` | 使用决策 `ACCEPT/REJECT/SCRAP` |
| GET | `/api/quality/nonconformances` | 不合格报告列表 |

业务错误码：`INSPECTION_PLAN_MISSING`、`INSPECTION_PLAN_EXISTS`、`INSPECTION_LOT_NOT_FOUND`、`INSPECTION_RESULTS_INCOMPLETE`、`QUALITY_INSPECTION_FAILED`、`LOT_ALREADY_DECIDED`、`CHARACTERISTIC_NOT_FOUND`、`INVALID_MEASUREMENT`、`INVALID_SAMPLE_NO`、`ITEM_NOT_FOUND`。

## 前端

“质量管理”页面：指标卡（待处理检验批、已接受批次、冻结/报废批次、未关闭 NCR）；新建检验计划动态特性表单；检验批列表及详情面板（范围展示、测量值录入、接受/拒收/报废按钮、不合格记录）；底部检验计划与不合格报告两个并列列表。
