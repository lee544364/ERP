import { z } from 'zod';
import { fail } from './errors.js';
import { isIsoDate } from './bounds.js';

const positiveQuantity = z.number().finite().positive().max(1_000_000);
const nonNegativeNumber = z.number().finite().min(0).max(1_000_000_000);
const positiveId = z.number().int().positive();
const code = z.string().trim().min(2).max(32).regex(/^[A-Za-z0-9_-]+$/);
const name = z.string().trim().min(1).max(128);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isIsoDate, { message: '日期无效，需为 YYYY-MM-DD 格式的有效日期' });

const inspectionPlanSchema = z.object({
  planCode: code,
  planName: name,
  itemId: positiveId,
  effectiveFrom: date.optional(),
  effectiveTo: date.optional(),
  samplingPlan: z.enum(['FIXED', 'PERCENT']).optional(),
  samplePercent: z.number().finite().min(0).max(100).optional(),
  reviewRequired: z.boolean().optional(),
  characteristics: z.array(z.object({
    code: z.string().trim().min(1).max(32).regex(/^[A-Za-z0-9_-]+$/),
    name,
    lowerLimit: z.number().finite().nullable().optional(),
    upperLimit: z.number().finite().nullable().optional(),
    unit: z.string().trim().max(16).optional(),
    sampleSize: z.number().int().positive().max(1000).optional(),
    acceptNumber: z.number().int().min(0).max(1000).optional(),
  })).min(1).max(50),
}).superRefine((value, context) => {
  const codes = new Set();
  if (value.samplingPlan === 'PERCENT' && !(value.samplePercent > 0)) context.addIssue({ code: 'custom', message: '百分比抽样方案必须填写大于零的抽样比例', path: ['samplePercent'] });
  if (value.effectiveFrom && value.effectiveTo && value.effectiveTo < value.effectiveFrom) context.addIssue({ code: 'custom', message: '检验计划失效日期不能早于生效日期', path: ['effectiveTo'] });
  for (const [index, characteristic] of value.characteristics.entries()) {
    if (codes.has(characteristic.code)) context.addIssue({ code: 'custom', message: '检验特性编码不能重复', path: ['characteristics', index, 'code'] });
    codes.add(characteristic.code);
    const hasLower = characteristic.lowerLimit !== null && characteristic.lowerLimit !== undefined;
    const hasUpper = characteristic.upperLimit !== null && characteristic.upperLimit !== undefined;
    if (!hasLower && !hasUpper) context.addIssue({ code: 'custom', message: '检验特性至少需要填写下限或上限之一', path: ['characteristics', index] });
    if (hasLower && hasUpper && characteristic.lowerLimit > characteristic.upperLimit) context.addIssue({ code: 'custom', message: '检验特性下限不能大于上限', path: ['characteristics', index] });
    if (characteristic.acceptNumber !== undefined && characteristic.sampleSize !== undefined && characteristic.acceptNumber >= characteristic.sampleSize) context.addIssue({ code: 'custom', message: '接收数 Ac 必须小于抽样数量', path: ['characteristics', index, 'acceptNumber'] });
  }
});

const itemSchema = z.object({
  code, name, itemType: z.enum(['RAW', 'FINISHED', 'SEMI']),
  unit: z.string().trim().min(1).max(16),
  standardCost: z.number().finite().min(0).max(1_000_000),
  procurementType: z.enum(['PURCHASE', 'MAKE']).optional(),
  leadTimeDays: z.number().int().min(0).max(365).optional(),
  safetyStock: nonNegativeNumber.optional(),
  minOrderQty: nonNegativeNumber.optional(),
  orderMultiple: nonNegativeNumber.optional(),
  fixedOrderQty: nonNegativeNumber.optional(),
  maxOrderQty: nonNegativeNumber.optional(),
  inspectionRequired: z.boolean().optional(),
}).superRefine((value, context) => {
  const max = value.maxOrderQty ?? 0;
  const multiple = value.orderMultiple ?? 0;
  const minimum = value.minOrderQty ?? 0;
  if (max > 0 && multiple > 0 && multiple > max) context.addIssue({ code: 'custom', message: '订货批量倍数不能大于最大批量', path: ['orderMultiple'] });
  if (max > 0 && minimum > max) context.addIssue({ code: 'custom', message: '最小订货量不能大于最大批量', path: ['minOrderQty'] });
});

const salesLineSchema = z.object({
  itemId: positiveId, quantity: positiveQuantity, unitPrice: z.number().finite().min(0).max(1_000_000).optional(),
  requestedDate: date.optional(), confirmedDate: date.optional(),
}).refine((line) => !line.requestedDate || !line.confirmedDate || line.confirmedDate >= line.requestedDate, { message: '承诺交货日不能早于请求交货日', path: ['confirmedDate'] });

const approver = z.string().trim().min(1).max(64);
const reasonText = z.string().trim().min(2).max(255);
const optionalText = (max = 255) => z.string().trim().max(max).optional();

export const masterSchemas = {
  item: itemSchema,
  customer: z.object({ code, name, creditLimit: nonNegativeNumber.optional(), paymentDays: z.number().int().min(0).max(365).optional() }),
  supplier: z.object({ code, name, paymentDays: z.number().int().min(0).max(365).optional() }),
  warehouse: z.object({ code, name }),
  bom: z.object({ code, outputItemId: positiveId, lines: z.array(z.object({ itemId: positiveId, quantityPerUnit: positiveQuantity })).min(1).max(100) }),
};

export const orderSchemas = {
  purchase: z.object({ supplierId: positiveId, warehouseId: positiveId, orderDate: date.optional(), expectedDate: date.optional(), lines: z.array(z.object({ itemId: positiveId, quantity: positiveQuantity, unitPrice: z.number().finite().min(0).max(1_000_000) })).min(1).max(200) }),
  sales: z.object({ customerId: positiveId, warehouseId: positiveId, orderDate: date.optional(), lines: z.array(salesLineSchema).min(1).max(200) }),
  production: z.object({ outputItemId: positiveId, warehouseId: positiveId, quantity: positiveQuantity, orderDate: date.optional(), dueDate: date.optional() }),
  execution: z.object({ lines: z.array(z.object({ lineId: positiveId, quantity: positiveQuantity })).min(1).max(200).optional(), date: date.optional() }).optional(),
  productionComplete: z.object({ date: date.optional() }).optional(),
  confirmation: z.object({ routingId: positiveId, quantity: positiveQuantity, laborMinutes: z.number().finite().positive().max(1_000_000), confirmationDate: date.optional() }),
  manualVoucher: z.object({ summary: z.string().trim().min(3).max(200), voucherDate: date.optional(), lines: z.array(z.object({ accountCode: code, debit: z.number().finite().min(0), credit: z.number().finite().min(0), costCenterId: positiveId.optional(), internalOrderId: positiveId.optional() })).min(2).max(100) }),
  cashDocument: z.object({
    direction: z.enum(['RECEIPT','PAYMENT']), partyType: z.enum(['CUSTOMER','SUPPLIER']), partyId: positiveId, bankAccountCode: code,
    transactionDate: date.optional(), remark: z.string().trim().max(255).optional(),
    items: z.array(z.object({ subledgerItemId: positiveId, amount: z.number().finite().positive(), discount: z.number().finite().min(0).optional() })).max(100).optional(),
    unappliedAmount: nonNegativeNumber.optional(),
  }).superRefine((value, context) => {
    const allocated = (value.items ?? []).reduce((sum, item) => sum + item.amount, 0);
    if (allocated + (value.unappliedAmount ?? 0) <= 0) context.addIssue({ code: 'custom', message: '收付款必须填写核销明细或未分配金额', path: ['items'] });
  }),
  cashApplication: z.object({ transactionDate: date.optional(), items: z.array(z.object({ subledgerItemId: positiveId, amount: z.number().finite().positive() })).min(1).max(100) }),
  cashRefund: z.object({ amount: z.number().finite().positive(), transactionDate: date.optional(), remark: z.string().trim().max(255).optional() }),
  costCenter: z.object({ code, name, parentId: positiveId.optional(), managerName: name.optional(), validFrom: date.optional() }),
  workCenter: z.object({ code, name, costCenterId: positiveId, laborRate: z.number().finite().min(0), overheadRate: z.number().finite().min(0) }),
  internalOrder: z.object({ code, name, orderType: z.string().trim().min(2).max(32), costCenterId: positiveId, budget: z.number().finite().min(0), receiverType: z.enum(['COST_CENTER']).optional(), receiverId: positiveId.optional(), validFrom: date.optional() }),
  adjustment: z.object({ itemId: positiveId, warehouseId: positiveId, direction: z.enum(['IN', 'OUT']), quantity: positiveQuantity, unitCost: z.number().finite().min(0).max(1_000_000), reason: z.string().trim().min(3).max(200) }),
  inspectionPlan: inspectionPlanSchema,
  inspectionResult: z.object({ characteristicId: positiveId, sampleNo: z.number().int().positive().max(1000).optional(), measuredValue: z.number().finite(), remark: z.string().trim().max(200).optional() }),
  inspectionDecision: z.object({ decision: z.enum(['ACCEPT', 'REJECT', 'SCRAP']), reason: z.string().trim().min(2).max(200).optional() }),
  inspectionReview: z.object({ reviewer: z.string().trim().min(1).max(64), remark: z.string().trim().max(200).optional() }),
  mrpRun: z.object({ horizonDays: z.number().int().min(1).max(365).optional(), warehouseId: positiveId.optional(), startDate: date.optional() }),
  plannedIndependentRequirement: z.object({ itemId: positiveId, warehouseId: positiveId, quantity: positiveQuantity, requirementDate: date, remark: z.string().trim().max(200).optional() }),
  purchaseRequisition: z.object({ itemId: positiveId, warehouseId: positiveId, quantity: positiveQuantity, requiredDate: date.optional(), estimatedPrice: z.number().finite().min(0).max(1_000_000).optional() }),
  requisitionConvert: z.object({ supplierId: positiveId, unitPrice: z.number().finite().min(0).max(1_000_000).optional(), quantity: positiveQuantity.optional() }),
  requisitionApprove: z.object({ approvedBy: approver.optional() }).optional(),
  requisitionReject: z.object({ reason: reasonText.optional() }).optional(),
  purchaseInvoice: z.object({
    purchaseOrderId: positiveId,
    lines: z.array(z.object({ lineId: positiveId, quantity: positiveQuantity, unitPrice: z.number().finite().min(0).max(1_000_000).optional() })).max(200).optional(),
    supplierInvoiceNo: z.string().trim().min(1).max(64).optional(),
    invoiceDate: date.optional(),
    taxRate: z.number().finite().min(0).max(100).optional(),
    tolerancePercent: z.number().finite().min(0).max(100).optional(),
  }),
  invoiceHoldDecision: z.object({ note: z.string().trim().min(1).max(255).optional(), approvedBy: approver.optional(), reason: z.string().trim().min(1).max(255).optional() }).optional(),
  rfq: z.object({ itemId: positiveId, warehouseId: positiveId, quantity: positiveQuantity, requiredDate: date.optional(), remark: optionalText(200) }),
  quote: z.object({
    supplierId: positiveId,
    unitPrice: z.number().finite().min(0).max(1_000_000),
    leadTimeDays: z.number().int().min(0).max(365).optional(),
    minOrderQty: nonNegativeNumber.optional(),
    taxRate: z.number().finite().min(0).max(100).optional(),
    validUntil: date.optional(),
    remark: optionalText(200),
  }),
  award: z.object({ quoteId: positiveId, reason: optionalText(255), createOrder: z.boolean().optional() }),
  contract: z.object({
    supplierId: positiveId, startDate: date, endDate: date, remark: optionalText(200),
    lines: z.array(z.object({ itemId: positiveId, unitPrice: z.number().finite().min(0).max(1_000_000), maxQuantity: positiveQuantity })).min(1).max(100),
  }).refine((value) => value.endDate >= value.startDate, { message: '合同结束日期不能早于开始日期', path: ['endDate'] }),
  contractOrder: z.object({
    warehouseId: positiveId, expectedDate: date.optional(),
    lines: z.array(z.object({ contractLineId: positiveId, quantity: positiveQuantity })).min(1).max(100),
  }),
  creditRelease: z.object({ reason: optionalText(255), approvedBy: approver.optional() }).optional(),
  priceCondition: z.object({
    itemId: positiveId, customerId: positiveId.optional(), minQuantity: nonNegativeNumber.optional(),
    unitPrice: z.number().finite().min(0).max(1_000_000), validFrom: date.optional(), validTo: date.optional(), remark: optionalText(200),
  }).refine((value) => !value.validFrom || !value.validTo || value.validTo >= value.validFrom, { message: '价格条件失效日期不能早于生效日期', path: ['validTo'] }),
  salesReturn: z.object({
    salesOrderId: positiveId,
    lines: z.array(z.object({ lineId: positiveId, quantity: positiveQuantity })).min(1).max(200),
    reason: reasonText,
    returnDate: date.optional(),
  }),
  creditMemo: z.object({
    memoDate: date.optional(), reason: optionalText(255),
    allocations: z.array(z.object({ subledgerItemId: positiveId, amount: z.number().finite().positive().max(1_000_000_000).optional() })).max(100).optional(),
  }).optional(),
  ncrUpdate: z.object({
    containment: optionalText(255), rootCause: optionalText(255), correctiveAction: optionalText(255),
    preventiveAction: optionalText(255), owner: optionalText(64), dueDate: date.optional(),
  }),
  ncrVerify: z.object({ effective: z.boolean().optional(), verificationResult: z.string().trim().min(2).max(255) }),
  ncrClose: z.object({ note: optionalText(255) }).optional(),
  capa: z.object({
    ncrId: positiveId.optional(), capaType: z.string().trim().min(2).max(32), title: z.string().trim().min(2).max(128),
    description: optionalText(500), rootCause: optionalText(255), owner: optionalText(64), dueDate: date.optional(),
    actions: z.array(z.object({ description: z.string().trim().min(2).max(255), responsible: optionalText(64), dueDate: date.optional() })).max(50).optional(),
  }),
  capaAction: z.object({ description: z.string().trim().min(2).max(255), responsible: optionalText(64), dueDate: date.optional() }),
  capaActionDone: z.object({ evidence: z.string().trim().min(2).max(255) }),
  capaVerify: z.object({ effectivenessCheck: z.string().trim().min(2).max(255) }),
  capaClose: z.object({ note: optionalText(255) }).optional(),
};

export function parse(schema, input) {
  const result = schema.safeParse(input);
  if (!result.success) fail(400, 'VALIDATION_ERROR', '输入内容不符合要求', result.error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })));
  return result.data;
}

export const toCents = (amount) => Math.round(amount * 100);
