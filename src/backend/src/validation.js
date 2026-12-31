import { z } from 'zod';
import { fail } from './errors.js';

const positiveQuantity = z.number().finite().positive().max(1_000_000);
const nonNegativeNumber = z.number().finite().min(0).max(1_000_000_000);
const positiveId = z.number().int().positive();
const code = z.string().trim().min(2).max(32).regex(/^[A-Za-z0-9_-]+$/);
const name = z.string().trim().min(1).max(128);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const inspectionPlanSchema = z.object({
  planCode: code,
  planName: name,
  itemId: positiveId,
  characteristics: z.array(z.object({
    code: z.string().trim().min(1).max(32).regex(/^[A-Za-z0-9_-]+$/),
    name,
    lowerLimit: z.number().finite().nullable().optional(),
    upperLimit: z.number().finite().nullable().optional(),
    unit: z.string().trim().max(16).optional(),
    sampleSize: z.number().int().positive().max(1000).optional(),
  })).min(1).max(50),
}).superRefine((value, context) => {
  const codes = new Set();
  for (const [index, characteristic] of value.characteristics.entries()) {
    if (codes.has(characteristic.code)) context.addIssue({ code: 'custom', message: '检验特性编码不能重复', path: ['characteristics', index, 'code'] });
    codes.add(characteristic.code);
    const hasLower = characteristic.lowerLimit !== null && characteristic.lowerLimit !== undefined;
    const hasUpper = characteristic.upperLimit !== null && characteristic.upperLimit !== undefined;
    if (!hasLower && !hasUpper) context.addIssue({ code: 'custom', message: '检验特性至少需要填写下限或上限之一', path: ['characteristics', index] });
    if (hasLower && hasUpper && characteristic.lowerLimit > characteristic.upperLimit) context.addIssue({ code: 'custom', message: '检验特性下限不能大于上限', path: ['characteristics', index] });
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
  itemId: positiveId, quantity: positiveQuantity, unitPrice: z.number().finite().min(0).max(1_000_000),
  requestedDate: date.optional(), confirmedDate: date.optional(),
}).refine((line) => !line.requestedDate || !line.confirmedDate || line.confirmedDate >= line.requestedDate, { message: '承诺交货日不能早于请求交货日', path: ['confirmedDate'] });

export const masterSchemas = {
  item: itemSchema,
  customer: z.object({ code, name }),
  supplier: z.object({ code, name }),
  warehouse: z.object({ code, name }),
  bom: z.object({ code, outputItemId: positiveId, lines: z.array(z.object({ itemId: positiveId, quantityPerUnit: positiveQuantity })).min(1).max(100) }),
};

export const orderSchemas = {
  purchase: z.object({ supplierId: positiveId, warehouseId: positiveId, orderDate: date.optional(), expectedDate: date.optional(), lines: z.array(z.object({ itemId: positiveId, quantity: positiveQuantity, unitPrice: z.number().finite().min(0).max(1_000_000) })).min(1).max(200) }),
  sales: z.object({ customerId: positiveId, warehouseId: positiveId, orderDate: date.optional(), lines: z.array(salesLineSchema).min(1).max(200) }),
  production: z.object({ outputItemId: positiveId, warehouseId: positiveId, quantity: positiveQuantity, orderDate: date.optional(), dueDate: date.optional() }),
  execution: z.object({ lines: z.array(z.object({ lineId: positiveId, quantity: positiveQuantity })).min(1).max(200) }).optional(),
  confirmation: z.object({ routingId: positiveId, quantity: positiveQuantity, laborMinutes: z.number().finite().positive().max(1_000_000), confirmationDate: date.optional() }),
  manualVoucher: z.object({ summary: z.string().trim().min(3).max(200), voucherDate: date.optional(), lines: z.array(z.object({ accountCode: code, debit: z.number().finite().min(0), credit: z.number().finite().min(0), costCenterId: positiveId.optional(), internalOrderId: positiveId.optional() })).min(2).max(100) }),
  cashDocument: z.object({ direction: z.enum(['RECEIPT','PAYMENT']), partyType: z.enum(['CUSTOMER','SUPPLIER']), partyId: positiveId, bankAccountCode: code, transactionDate: date.optional(), items: z.array(z.object({ subledgerItemId: positiveId, amount: z.number().finite().positive() })).min(1).max(100) }),
  costCenter: z.object({ code, name, parentId: positiveId.optional(), managerName: name.optional(), validFrom: date.optional() }),
  workCenter: z.object({ code, name, costCenterId: positiveId, laborRate: z.number().finite().min(0), overheadRate: z.number().finite().min(0) }),
  internalOrder: z.object({ code, name, orderType: z.string().trim().min(2).max(32), costCenterId: positiveId, budget: z.number().finite().min(0), receiverType: z.enum(['COST_CENTER']).optional(), receiverId: positiveId.optional(), validFrom: date.optional() }),
  adjustment: z.object({ itemId: positiveId, warehouseId: positiveId, direction: z.enum(['IN', 'OUT']), quantity: positiveQuantity, unitCost: z.number().finite().min(0).max(1_000_000), reason: z.string().trim().min(3).max(200) }),
  inspectionPlan: inspectionPlanSchema,
  inspectionResult: z.object({ characteristicId: positiveId, sampleNo: z.number().int().positive().max(1000).optional(), measuredValue: z.number().finite(), remark: z.string().trim().max(200).optional() }),
  inspectionDecision: z.object({ decision: z.enum(['ACCEPT', 'REJECT', 'SCRAP']), reason: z.string().trim().min(2).max(200).optional() }),
  mrpRun: z.object({ horizonDays: z.number().int().min(1).max(365).optional(), warehouseId: positiveId.optional(), startDate: date.optional() }),
  plannedIndependentRequirement: z.object({ itemId: positiveId, warehouseId: positiveId, quantity: positiveQuantity, requirementDate: date, remark: z.string().trim().max(200).optional() }),
  purchaseRequisition: z.object({ itemId: positiveId, warehouseId: positiveId, quantity: positiveQuantity, requiredDate: date.optional(), estimatedPrice: z.number().finite().min(0).max(1_000_000).optional() }),
  requisitionConvert: z.object({ supplierId: positiveId, unitPrice: z.number().finite().min(0).max(1_000_000).optional() }),
};

export function parse(schema, input) {
  const result = schema.safeParse(input);
  if (!result.success) fail(400, 'VALIDATION_ERROR', '输入内容不符合要求', result.error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })));
  return result.data;
}

export const toCents = (amount) => Math.round(amount * 100);
