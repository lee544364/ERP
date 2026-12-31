# MRP 计划设计说明

## 分层与模块

```text
React “计划 / MRP”页、“采购申请”页
        ↓ REST API + Zod 校验
mrp.js
  ├─ addDays / computeLotChunks（纯函数，可单测）
  ├─ highestLevels（BOM 拓扑分层 + 循环检测）
  ├─ PIR 创建 / 列表 / 取消
  ├─ runMrp：快照 → 输入哈希 → 按日净算 → BOM 展开 → 建议/轨迹/元素落库
  └─ firm / unfirm / convert（调用 production.js 事务内建单）
procurement.js
  ├─ createRequisitionInTx（MRP 转单与手工请购共用）
  └─ convertRequisitionToPurchaseOrder（PR → PO）
        ↓ 同一事务
SQLite（演示）/ MySQL（目标）：mrp_runs / mrp_elements / mrp_proposals / mrp_bucket_traces / purchase_requisitions / planned_independent_requirements
```

## 数据模型（V003 新增）

| 表 | 说明 |
| --- | --- |
| `planned_independent_requirements` | 计划独立需求：`item_id`、`warehouse_id`、`quantity`、`requirement_date`、`status`、`remark` |
| `mrp_runs` | 运行记录：`run_no`、`horizon_start/end`、`warehouse_id`、`algorithm_version`、`input_hash`、`status`、`summary_json`、`started_at/completed_at` |
| `mrp_elements` | 输入元素快照：`element_type`、`direction`、`quantity`、`due_date`、`source_type/source_id`、`included_flag`、`reason` |
| `mrp_proposals` | 建议：`proposal_type`、`item_id`、`warehouse_id`、`quantity`、`unit`、`release_date`、`receipt_date`、`status`、`feasible_flag`（V004，默认 1；0 表示下达日早于计划期、不计入供应）、`exception_code`、`reason`、`covered_json`、`converted_document_type/id` |
| `mrp_bucket_traces` | 日时间桶轨迹：`bucket_date`、`demand`、`supply`、`available_before`、`planned_receipt`、`projected_available`、`shortage` |
| `purchase_requisitions` | 采购申请：`pr_no`、`item_id`、`warehouse_id`、`quantity`、`estimated_price_cents`、`required_date`、`status`、`source_type`（`MANUAL`/`MRP`）、`source_run_id`、`source_proposal_id`、`converted_po_id` |

既有表扩展：`items`（`procurement_type`、`lead_time_days`、`safety_stock`、`min_order_qty`、`order_multiple`、`fixed_order_qty`、`max_order_qty`）、`purchase_orders.expected_date`、`production_orders.due_date`、`sales_order_lines.requested_date`/`confirmed_date`（V004，MRP 需求日期 = `COALESCE(confirmed_date, requested_date, order_date)`）、`mrp_proposals.feasible_flag`（V004）。

## 净算算法（MRP-1.0）

1. **收集快照**：启用物料、有效 BOM、库存余额、开放销售行（未发货，需求日期取确认/请求/订单日期）、PIR、开放采购行（未收货）、开放生产订单（未完工作为供应，未领料×BOM 作为组件需求）、已确认建议（成品供应，另有已确认的计划生产订单建议按 BOM 展开组件相关需求），计算 SHA-256 `input_hash`（包含销售需求日期与 firm 建议的下达日/类型）。
2. **元素登记**：每项需求/供应写入 `mrp_elements`；质检、冻结、过期日期统一记录原因；仅计划期内的元素进入时间桶。
3. **层级排序**：按 BOM 层级自上而下处理物料，上层计划生产订单的组件需求在下层处理时生效。
4. **逐日推进**（对每个仓库 × 物料）：
   - `availableBefore = projected + supply`
   - `shortage = max(0, demand + safety − availableBefore)`（按时间桶记录真实缺口）
   - 缺口 > 0 时按批量策略得 chunks，逐条生成建议（采购或计划生产订单），倒排 `release_date = date − lead_time_days`；
   - **不可行处理**：`release_date < horizonStart` 时建议 `feasible_flag=0`、例外 `RELEASE_DATE_BEFORE_HORIZON`，不计入 `planned_receipt`、不改变 `projected_available`、不展开 BOM；用 `infeasibleCoverage` 记账本周期已报告的不可行缺口，后续不可行日期不重复生成，到达可行日期时清空记录并按完整缺口重新计划；
   - 可行计划生产订单按 BOM 生成组件相关需求（日期取下达日）；
   - `projected = availableBefore + 可行 plannedReceipt − demand`；
   - 写入 `mrp_bucket_traces`（`shortage` 为真实缺口，`planned_receipt` 仅含可行建议）。
5. **收尾**：旧运行 `PROPOSED` 建议置 `OBSOLETE`，更新运行汇总与完成时间。

## 批量策略（`computeLotChunks`）

优先级：固定批量 > 最小订货量 > 订货批量倍数 > 最大批量。

| 规则 | 行为 |
| --- | --- |
| `fixed_order_qty > 0` | 覆盖其他规则：张数 = ceil(缺口 / 固定量)，每张 = 固定量（需求 250、固定 100 → 100/100/100） |
| 否则，最小量/倍数 | 总量 = `max(缺口, min_order_qty)`；若有 `order_multiple`，总量向上取整到倍数 |
| 最大量 `max_order_qty > 0` | 每张建议 ≤ 最大量；若倍数 ≤ 最大量，每张取 `floor(最大量 / 倍数) × 倍数`，余量按倍数补齐；若倍数 > 最大量（主数据校验已拒绝），兜底按最大量拆分，每张仍 ≤ 最大量 |

## 建议状态机

```text
PROPOSED ──firm──> FIRMED ──convert──> CONVERTED
   ↑                  │
   └────unfirm────────┘
PROPOSED ──新运行完成──> OBSOLETE
```

## API 契约

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/mrp/runs` | 运行 MRP（`horizonDays`、可选 `warehouseId`、`startDate`） |
| GET | `/api/mrp/runs` | 最近 50 次运行 |
| GET | `/api/mrp/runs/:id` | 运行详情：建议、元素快照、时间桶轨迹 |
| GET | `/api/mrp/proposals?runId=&status=` | 建议列表 |
| POST | `/api/mrp/proposals/:id/firm` | 确认冻结 |
| POST | `/api/mrp/proposals/:id/unfirm` | 取消确认 |
| POST | `/api/mrp/proposals/:id/convert` | 建议转单（采购申请 / 生产订单） |
| GET/POST | `/api/mrp/pirs` | PIR 列表 / 创建 |
| POST | `/api/mrp/pirs/:id/cancel` | 取消 PIR |
| GET/POST | `/api/procurement/requisitions` | 采购申请列表 / 手工创建 |
| POST | `/api/procurement/requisitions/:id/convert` | 采购申请转采购订单 |

业务错误码：MRP 为 `BOM_CYCLE`、`PIR_NOT_FOUND`、`PIR_NOT_OPEN`、`MRP_RUN_NOT_FOUND`、`MRP_PROPOSAL_NOT_FOUND`、`PROPOSAL_NOT_FIRMABLE`、`PROPOSAL_NOT_UNFIRMABLE`、`PROPOSAL_NOT_CONVERTIBLE`、`PROPOSAL_TYPE_INVALID`、`PROPOSAL_INFEASIBLE`、`ITEM_NOT_FOUND`、`ITEM_INACTIVE`、`WAREHOUSE_NOT_FOUND`；采购申请为 `REQUISITION_NOT_FOUND`、`REQUISITION_ALREADY_CONVERTED`、`REQUISITION_CANCELLED`、`SUPPLIER_NOT_FOUND`、`ITEM_NOT_FOUND`、`ITEM_INACTIVE`、`WAREHOUSE_NOT_FOUND`。

## 字典扩展

`mrp_proposal_type`（`PURCHASE_REQUISITION`/`PLANNED_ORDER`）、`mrp_proposal_status`（`PROPOSED`/`FIRMED`/`CONVERTED`/`CANCELLED`/`OBSOLETE`）、`procurement_type`（`PURCHASE`/`MAKE`）、`quality_lot_status`。
