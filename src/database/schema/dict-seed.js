export const dictionaries = {
  item_type: [['RAW', '原材料'], ['FINISHED', '产成品'], ['SEMI', '半成品']],
  document_status: [['DRAFT', '草稿'], ['OPEN', '执行中'], ['PARTIAL', '部分完成'], ['IN_PROGRESS', '生产中'], ['COMPLETED', '已完成'], ['CANCELLED', '已取消']],
  accounting_event_status: [['POSTED', '已记账'], ['REVERSED', '已冲销']],
  inventory_event_type: [['PURCHASE_RECEIPT', '采购入库'], ['SALES_SHIPMENT', '销售出库'], ['PRODUCTION_ISSUE', '生产领料'], ['PRODUCTION_RECEIPT', '生产入库'], ['ADJUSTMENT_IN', '盘盈入库'], ['ADJUSTMENT_OUT', '盘亏出库'], ['QUALITY_RELEASE', '质检放行'], ['QUALITY_REJECT', '质检拒收冻结'], ['QUALITY_SCRAP', '质检报废']],
  quality_lot_status: [['RESULTS_PENDING', '待录入结果'], ['UD_PENDING', '待使用决策'], ['ACCEPTED', '已接受'], ['REJECTED', '已拒收'], ['SCRAPPED', '已报废']],
  mrp_proposal_type: [['PURCHASE_REQUISITION', '采购申请'], ['PLANNED_ORDER', '计划生产订单']],
  mrp_proposal_status: [['PROPOSED', '建议'], ['FIRMED', '已确认'], ['CONVERTED', '已转换'], ['CANCELLED', '已取消'], ['OBSOLETE', '已失效']],
  procurement_type: [['PURCHASE', '外购'], ['MAKE', '自制']],
};
