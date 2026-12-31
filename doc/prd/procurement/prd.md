# 采购申请（PR）产品需求

## 目标

为 MRP 采购建议提供落地的申请单载体，同时支持手工请购。采购申请经采购员选择供应商后整单转为采购订单，进入既有的收货、发票、应付与付款流程，形成“MRP 建议 → 采购申请 → 采购订单 → 收货（检验）→ 发票 → 应付 → 付款”的完整采购闭环。

## 范围

- **手工采购申请**：物料、收货仓库、数量、需求日期（默认当天+3 天由前端给出，可修改）、估算单价（可留空取物料标准成本）。单号 `PR-`，初始状态 `OPEN`。
- **MRP 自动申请**：MRP 采购建议转单时在同一事务内创建，来源标记 `MRP`，保存 `source_run_id`、`source_proposal_id`，需求日期取建议到货日，估算单价取物料标准成本。
- **列表查询**：返回申请编号、物料、仓库、数量、估算单价、需求日期、来源（含运行编号）、状态、已转采购订单编号。
- **转采购订单**：指定供应商与可选单价（默认估算单价/物料标准成本），生成 1 行明细的采购订单，`expected_date = required_date`；采购申请置 `CONVERTED` 并记录 `converted_po_id`。
- **前端页面**：新增“采购申请”页：新建申请表单、申请列表、转单供应商下拉选择、转单与状态展示。

## 关键规则

1. 采购申请不直接影响库存或凭证，只是需求单据。
2. 只有 `OPEN` 状态可转单；`CONVERTED` 再次转单返回 409 `REQUISITION_ALREADY_CONVERTED` 并带既有订单标识；`CANCELLED` 返回 `REQUISITION_CANCELLED`。
3. 转单校验供应商与物料、仓库有效；物料停用或仓库无效时拒绝。
4. 转单与更新申请状态在同一事务内完成，失败整笔回滚。
5. MRP 建议转换具有幂等性：建议已转换时直接返回原采购申请，不重复创建。

## 验收标准

- 手工创建采购申请成功并显示在列表，`status=OPEN`，来源为手工申请。
- MRP 采购建议转单后生成采购申请、建议状态为 `CONVERTED`，申请列表显示来源运行编号。
- 采购申请转单后生成采购订单，订单明细数量、单价、预期到货日与申请一致，申请状态 `CONVERTED` 且显示已转订单号。
- 已转换申请再次转单返回冲突错误，不产生第二张采购订单。
- 选择无效供应商/停用物料时返回业务错误并回滚。
- 前端页面可完成手工申请与转单；后端测试与构建通过。

## 设计要点

- 服务实现：`src/backend/src/procurement.js`（`createRequisitionInTx`、`createPurchaseRequisition`、`listRequisitions`、`convertRequisitionToPurchaseOrder`）。
- 数据表：`purchase_requisitions`（见 `doc/prd/mrp/design.md`）。
- API：`GET/POST /api/procurement/requisitions`、`POST /api/procurement/requisitions/:id/convert`。
- 校验：`purchaseRequisition`（`itemId`、`warehouseId`、`quantity`、可选 `requiredDate`、可选 `estimatedPrice`）、`requisitionConvert`（`supplierId`、可选 `unitPrice`）。
