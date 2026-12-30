import { z } from 'zod';
import { fail } from './errors.js';

const positiveQuantity = z.number().finite().positive().max(1_000_000);
const positiveId = z.number().int().positive();
const code = z.string().trim().min(2).max(32).regex(/^[A-Za-z0-9_-]+$/);
const name = z.string().trim().min(1).max(128);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const masterSchemas = {
  item: z.object({ code, name, itemType: z.enum(['RAW', 'FINISHED', 'SEMI']), unit: z.string().trim().min(1).max(16), standardCost: z.number().finite().min(0).max(1_000_000) }),
  customer: z.object({ code, name }),
  supplier: z.object({ code, name }),
  warehouse: z.object({ code, name }),
  bom: z.object({ code, outputItemId: positiveId, lines: z.array(z.object({ itemId: positiveId, quantityPerUnit: positiveQuantity })).min(1).max(100) }),
};

export const orderSchemas = {
  purchase: z.object({ supplierId: positiveId, warehouseId: positiveId, orderDate: date.optional(), lines: z.array(z.object({ itemId: positiveId, quantity: positiveQuantity, unitPrice: z.number().finite().min(0).max(1_000_000) })).min(1).max(200) }),
  sales: z.object({ customerId: positiveId, warehouseId: positiveId, orderDate: date.optional(), lines: z.array(z.object({ itemId: positiveId, quantity: positiveQuantity, unitPrice: z.number().finite().min(0).max(1_000_000) })).min(1).max(200) }),
  production: z.object({ outputItemId: positiveId, warehouseId: positiveId, quantity: positiveQuantity, orderDate: date.optional() }),
  execution: z.object({ lines: z.array(z.object({ lineId: positiveId, quantity: positiveQuantity })).min(1).max(200) }).optional(),
  confirmation: z.object({ routingId: positiveId, quantity: positiveQuantity, laborMinutes: z.number().finite().positive().max(1_000_000), confirmationDate: date.optional() }),
  manualVoucher: z.object({ summary: z.string().trim().min(3).max(200), voucherDate: date.optional(), lines: z.array(z.object({ accountCode: code, debit: z.number().finite().min(0), credit: z.number().finite().min(0), costCenterId: positiveId.optional(), internalOrderId: positiveId.optional() })).min(2).max(100) }),
  cashDocument: z.object({ direction: z.enum(['RECEIPT','PAYMENT']), partyType: z.enum(['CUSTOMER','SUPPLIER']), partyId: positiveId, bankAccountCode: code, transactionDate: date.optional(), items: z.array(z.object({ subledgerItemId: positiveId, amount: z.number().finite().positive() })).min(1).max(100) }),
  costCenter: z.object({ code, name, parentId: positiveId.optional(), managerName: name.optional(), validFrom: date.optional() }),
  workCenter: z.object({ code, name, costCenterId: positiveId, laborRate: z.number().finite().min(0), overheadRate: z.number().finite().min(0) }),
  internalOrder: z.object({ code, name, orderType: z.string().trim().min(2).max(32), costCenterId: positiveId, budget: z.number().finite().min(0), receiverType: z.enum(['COST_CENTER']).optional(), receiverId: positiveId.optional(), validFrom: date.optional() }),
  adjustment: z.object({ itemId: positiveId, warehouseId: positiveId, direction: z.enum(['IN', 'OUT']), quantity: positiveQuantity, unitCost: z.number().finite().min(0).max(1_000_000), reason: z.string().trim().min(3).max(200) }),
};

export function parse(schema, input) {
  const result = schema.safeParse(input);
  if (!result.success) fail(400, 'VALIDATION_ERROR', '输入内容不符合要求', result.error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })));
  return result.data;
}

export const toCents = (amount) => Math.round(amount * 100);
