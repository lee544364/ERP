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
  serialTracked: z.boolean().optional(),
  sourceWarehouseId: positiveId.optional(),
  itemGroupId: positiveId.optional(),
  forecastConsumptionDays: z.number().int().min(0).max(365).optional(),
  setupGroup: z.string().trim().max(32).optional(),
  companyId: positiveId.optional(),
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
  customer: z.object({
    code, name, creditLimit: nonNegativeNumber.optional(), paymentDays: z.number().int().min(0).max(365).optional(),
    taxCodeId: positiveId.optional(), discountPercent: z.number().finite().min(0).max(100).optional(), discountDays: z.number().int().min(0).max(365).optional(),
    companyId: positiveId.optional(),
  }),
  supplier: z.object({
    code, name, paymentDays: z.number().int().min(0).max(365).optional(),
    taxCodeId: positiveId.optional(), discountPercent: z.number().finite().min(0).max(100).optional(), discountDays: z.number().int().min(0).max(365).optional(),
    companyId: positiveId.optional(),
  }),
  warehouse: z.object({ code, name, companyId: positiveId.optional() }),
  bom: z.object({ code, outputItemId: positiveId, companyId: positiveId.optional(), lines: z.array(z.object({ itemId: positiveId, quantityPerUnit: positiveQuantity })).min(1).max(100) }),
};

export const orderSchemas = {
  purchase: z.object({ supplierId: positiveId, warehouseId: positiveId, orderDate: date.optional(), expectedDate: date.optional(), currencyCode: z.string().trim().regex(/^[A-Za-z]{3}$/).optional(), exchangeRate: z.number().finite().positive().optional(), companyId: positiveId.optional(), orgUnitId: positiveId.optional(), lines: z.array(z.object({ itemId: positiveId, quantity: positiveQuantity, unitPrice: z.number().finite().min(0).max(1_000_000) })).min(1).max(200) }),
  sales: z.object({ customerId: positiveId, warehouseId: positiveId, orderDate: date.optional(), currencyCode: z.string().trim().regex(/^[A-Za-z]{3}$/).optional(), exchangeRate: z.number().finite().positive().optional(), companyId: positiveId.optional(), orgUnitId: positiveId.optional(), lines: z.array(salesLineSchema).min(1).max(200) }),
  production: z.object({ outputItemId: positiveId, warehouseId: positiveId, quantity: positiveQuantity, orderDate: date.optional(), dueDate: date.optional(), companyId: positiveId.optional(), orgUnitId: positiveId.optional() }),
  execution: z.object({ lines: z.array(z.object({ lineId: positiveId, quantity: positiveQuantity, taxCode: z.string().trim().min(2).max(32).optional() })).min(1).max(200).optional(), date: date.optional() }).optional(),
  productionComplete: z.object({ date: date.optional() }).optional(),
  confirmation: z.object({ routingId: positiveId, quantity: positiveQuantity, laborMinutes: z.number().finite().positive().max(1_000_000), confirmationDate: date.optional() }),
  manualVoucher: z.object({ summary: z.string().trim().min(3).max(200), voucherDate: date.optional(), ledgerId: positiveId.optional(), lines: z.array(z.object({ accountCode: code, debit: z.number().finite().min(0), credit: z.number().finite().min(0), costCenterId: positiveId.optional(), internalOrderId: positiveId.optional() })).min(2).max(100) }),
  cashDocument: z.object({
    direction: z.enum(['RECEIPT','PAYMENT']), partyType: z.enum(['CUSTOMER','SUPPLIER']), partyId: positiveId, bankAccountCode: code,
    transactionDate: date.optional(), remark: z.string().trim().max(255).optional(),
    autoDiscount: z.boolean().optional(),
    items: z.array(z.object({ subledgerItemId: positiveId, amount: z.number().finite().positive().optional(), discount: z.number().finite().min(0).optional() })).max(100).optional(),
    unappliedAmount: nonNegativeNumber.optional(),
  }).superRefine((value, context) => {
    const items = value.items ?? [];
    const allocated = items.reduce((sum, item) => sum + (item.amount ?? 0), 0);
    if (items.some((item) => item.amount === undefined && !value.autoDiscount)) context.addIssue({ code: 'custom', message: '核销明细必须填写核销金额', path: ['items'] });
    if (value.autoDiscount && !items.length) context.addIssue({ code: 'custom', message: '自动现金折扣必须填写核销明细', path: ['items'] });
    if (!value.autoDiscount && allocated + (value.unappliedAmount ?? 0) <= 0) context.addIssue({ code: 'custom', message: '收付款必须填写核销明细或未分配金额', path: ['items'] });
    if (value.autoDiscount && value.unappliedAmount && allocated <= 0) context.addIssue({ code: 'custom', message: '自动现金折扣必须填写核销明细', path: ['items'] });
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
  mrpRun: z.object({
    horizonDays: z.number().int().min(1).max(365).optional(), warehouseId: positiveId.optional(), startDate: date.optional(),
    timeFenceDays: z.number().int().min(0).max(365).optional(), forecastConsumptionDays: z.number().int().min(0).max(365).optional(), simulate: z.boolean().optional(),
    forecastConsumptionStrategy: z.enum(['NEAREST', 'FORWARD', 'BACKWARD']).optional(), forecastVersion: z.string().trim().min(1).max(32).optional(), finiteCapacity: z.boolean().optional(),
    autoFirmDays: z.number().int().min(0).max(365).optional(), levelCapacity: z.boolean().optional(),
    capacityPriorityWeight: z.number().finite().min(0).max(100).optional(), itemPriorities: z.any().optional(), scopeOrgUnitIds: z.array(positiveId).max(200).optional(),
  }),
  plannedIndependentRequirement: z.object({ itemId: positiveId, warehouseId: positiveId, quantity: positiveQuantity, requirementDate: date, remark: z.string().trim().max(200).optional() }),
  purchaseRequisition: z.object({ itemId: positiveId, warehouseId: positiveId, quantity: positiveQuantity, requiredDate: date.optional(), estimatedPrice: z.number().finite().min(0).max(1_000_000).optional() }),
  requisitionConvert: z.object({ supplierId: positiveId, unitPrice: z.number().finite().min(0).max(1_000_000).optional(), quantity: positiveQuantity.optional() }),
  requisitionApprove: z.object({ approvedBy: approver.optional() }).optional(),
  requisitionReject: z.object({ reason: reasonText.optional() }).optional(),
  purchaseInvoice: z.object({
    purchaseOrderId: positiveId,
    lines: z.array(z.object({ lineId: positiveId, quantity: positiveQuantity, unitPrice: z.number().finite().min(0).max(1_000_000).optional(), taxCode: z.string().trim().min(2).max(32).optional() })).max(200).optional(),
    supplierInvoiceNo: z.string().trim().min(1).max(64).optional(),
    invoiceDate: date.optional(),
    taxRate: z.number().finite().min(0).max(100).optional(),
    taxCode: z.string().trim().min(2).max(32).optional(),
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

  // ---- v0.6.0 warehouse execution ----
  location: z.object({ warehouseId: positiveId, code, name, locationType: z.enum(['STORAGE', 'RECEIVING', 'SHIPPING', 'QUARANTINE']).optional(), zoneCode: optionalText(16), pickOrder: z.number().int().min(0).max(100000).optional(), capacity: nonNegativeNumber.optional() }),
  putawayTask: z.object({ warehouseId: positiveId, itemId: positiveId, quantity: positiveQuantity, locationId: positiveId.optional(), fromLocationId: positiveId.optional(), batchNo: optionalText(64), expiryDate: date.optional(), sourceType: optionalText(32), sourceId: positiveId.optional() }),
  pickTask: z.object({ warehouseId: positiveId, itemId: positiveId, quantity: positiveQuantity, strategy: z.enum(['FEFO', 'FIFO']).optional(), batchNo: optionalText(64), sourceType: optionalText(32), sourceId: positiveId.optional() }),
  waveCreate: z.object({ taskIds: z.array(positiveId).min(1).max(200), remark: optionalText(200), strategy: z.enum(['LOCATION', 'ZONE', 'SERPENTINE']).optional(), zoneCode: optionalText(16) }),
  taskComplete: z.object({ locationId: positiveId.optional(), toLocationId: positiveId.optional(), batchNo: optionalText(64), expiryDate: date.optional(), stockStatus: z.enum(['UNRESTRICTED', 'QUALITY', 'BLOCKED']).optional(), putawayStrategy: z.enum(['BALANCED', 'FIXED', 'EMPTY']).optional() }).optional(),
  internalTransfer: z.object({ warehouseId: positiveId, itemId: positiveId, quantity: positiveQuantity, fromLocationId: positiveId.optional(), toLocationId: positiveId, batchNo: z.string().trim().min(1).max(64), expiryDate: date.optional() }),
  stockTransfer: z.object({ itemId: positiveId, quantity: positiveQuantity, fromWarehouseId: positiveId, toWarehouseId: positiveId, fromLocationId: positiveId.optional(), toLocationId: positiveId.optional(), batchNo: optionalText(64), expiryDate: date.optional(), expectedDate: date.optional(), remark: optionalText(200) }),
  cycleCount: z.object({ warehouseId: positiveId, itemId: positiveId, locationId: positiveId.optional(), batchNo: optionalText(64) }),
  cycleCountRecord: z.object({ countedQuantity: nonNegativeNumber }),
  serial: z.object({ itemId: positiveId, warehouseId: positiveId, serialNo: z.string().trim().min(1).max(64), batchNo: optionalText(64) }),
  serialStatus: z.object({ status: z.enum(['IN_STOCK', 'SHIPPED', 'RETURNED', 'SCRAPPED']) }),

  // ---- v0.6.0 production shop floor ----
  operationConfirm: z.object({ quantity: positiveQuantity, laborMinutes: z.number().finite().positive().max(1_000_000).optional(), confirmationDate: date.optional(), shiftCode: z.string().trim().min(1).max(16).optional() }),
  materialIssue: z.object({ lines: z.array(z.object({ itemId: positiveId, quantity: positiveQuantity })).min(1).max(100), issueDate: date.optional() }),
  materialReturn: z.object({ lines: z.array(z.object({ itemId: positiveId, quantity: positiveQuantity })).min(1).max(100), returnDate: date.optional() }),
  backflush: z.object({ quantity: positiveQuantity, date: date.optional() }),
  productionScrap: z.object({ itemId: positiveId, quantity: positiveQuantity, reason: z.string().trim().min(2).max(255), operationId: positiveId.optional(), date: date.optional() }),
  supplierReturn: z.object({ supplierId: positiveId, warehouseId: positiveId, inspectionLotId: positiveId.optional(), purchaseInvoiceId: positiveId.optional(), replacement: z.boolean().optional(), reason: z.string().trim().min(2).max(255), returnDate: date.optional(), stockStatus: z.enum(['BLOCKED', 'QUALITY', 'UNRESTRICTED']).optional(), lines: z.array(z.object({ itemId: positiveId, quantity: positiveQuantity, batchNo: optionalText(64) })).min(1).max(100) }),

  // ---- v0.6.0 MRP deepening ----
  workCalendar: z.object({ date, isWorkday: z.boolean().optional(), capacityMinutes: z.number().int().min(0).max(1440).optional(), remark: optionalText(200) }),
  demandForecast: z.object({ itemId: positiveId, warehouseId: positiveId, forecastDate: date, quantity: positiveQuantity, forecastVersion: optionalText(32), remark: optionalText(200) }),

  // ---- v0.6.0 finance deepening ----
  currency: z.object({ code: z.string().trim().regex(/^[A-Za-z]{3}$/), name, symbol: optionalText(8), decimalPlaces: z.number().int().min(0).max(4).optional(), isBase: z.boolean().optional() }),
  exchangeRate: z.object({ fromCurrency: z.string().trim().regex(/^[A-Za-z]{3}$/), toCurrency: z.string().trim().regex(/^[A-Za-z]{3}$/), rate: z.number().finite().positive(), effectiveDate: date.optional() }),
  taxCode: z.object({ code, name, taxType: z.enum(['OUTPUT', 'INPUT']).optional(), ratePercent: z.number().finite().min(0).max(100), taxAccountCode: optionalText(16), effectiveFrom: date.optional(), effectiveTo: date.optional() }),
  taxCalculation: z.object({ taxCodeCode: optionalText(32), taxCodeId: positiveId.optional(), amount: nonNegativeNumber, taxInclusive: z.boolean().optional() }).refine((value) => value.taxCodeCode || value.taxCodeId, { message: '必须指定税码编码或税码编号', path: ['taxCodeCode'] }),
  paymentProposal: z.object({ supplierId: positiveId, proposalDate: date.optional(), includeNotDueDays: z.number().int().min(0).max(365).optional(), bankAccountCode: optionalText(32), currencyCode: z.string().trim().regex(/^[A-Za-z]{3}$/).optional(), remark: optionalText(200) }),
  paymentProposalExecute: z.object({ bankAccountCode: optionalText(32), transactionDate: date.optional(), executedBy: optionalText(64) }).optional(),
  bankStatement: z.object({
    statementNo: optionalText(32), bankAccountCode: code, statementDate: date.optional(), openingBalance: z.number().finite().optional(), closingBalance: z.number().finite().optional(), remark: optionalText(200),
    lines: z.array(z.object({ lineNo: z.number().int().positive().optional(), transactionDate: date.optional(), amount: z.number().finite().positive(), direction: z.enum(['CREDIT', 'DEBIT']), counterpartyName: optionalText(128), memo: optionalText(255) })).min(1).max(500),
  }),
  fixedAsset: z.object({ assetNo: optionalText(32), name, category: optionalText(32), companyId: positiveId.optional(), acquisitionDate: date, acquisitionCost: z.number().finite().positive(), residualValue: nonNegativeNumber.optional(), usefulLifeMonths: z.number().int().min(1).max(600) }),
  periodAdjustment: z.object({
    summary: optionalText(200), reason: reasonText, voucherDate: date.optional(), ledgerId: positiveId.optional(),
    lines: z.array(z.object({ accountCode: code, debit: z.number().finite().min(0).optional(), credit: z.number().finite().min(0).optional() })).min(2).max(100),
  }),
  autoSettle: z.object({ partyType: z.enum(['CUSTOMER', 'SUPPLIER']), partyId: positiveId }),

  // ---- v0.6.0 platform governance ----
  approvalSubmit: z.object({ requestType: z.string().trim().min(2).max(32), referenceType: z.string().trim().min(2).max(32), referenceId: positiveId, title: z.string().trim().min(2).max(255), amountCents: z.number().int().min(0).optional(), payload: z.any().optional(), maker: optionalText(64) }),
  approvalDecision: z.object({ decision: z.enum(['APPROVE', 'REJECT']), checker: optionalText(64), note: optionalText(255) }),
  role: z.object({ code: z.string().trim().regex(/^[A-Za-z0-9_-]{2,32}$/), name, permissions: z.array(z.string().trim().min(1).max(64)).min(1).max(100) }),
  user: z.object({ username: z.string().trim().regex(/^[A-Za-z0-9_.-]{2,64}$/), displayName: optionalText(64), roleCode: z.string().trim().min(2).max(32), apiToken: optionalText(128), companyId: positiveId.optional(), orgUnitId: positiveId.optional(), dataScope: z.enum(['ALL', 'COMPANY', 'ORG']).optional() }),
  company: z.object({ code, name, taxNo: optionalText(64), baseCurrencyCode: z.string().trim().regex(/^[A-Za-z]{3}$/).optional() }),
  orgUnit: z.object({ companyId: positiveId, code, name, parentId: positiveId.optional(), orgType: optionalText(16) }),
  ledger: z.object({ code, name, companyId: positiveId, currencyCode: z.string().trim().regex(/^[A-Za-z]{3}$/).optional(), ledgerType: z.enum(['PRIMARY', 'SECONDARY']).optional() }),
  masterVersion: z.object({ entityType: z.enum(['ITEM', 'CUSTOMER', 'SUPPLIER', 'WAREHOUSE', 'BOM']), entityId: positiveId, validFrom: date.optional(), validTo: date.optional(), createdBy: optionalText(64) }),

  // ---- v0.7.0 deepening ----
  itemSource: z.object({ itemId: positiveId, warehouseId: positiveId, sourceWarehouseId: positiveId, priority: z.number().int().min(1).max(999).optional(), transportLeadTimeDays: z.number().int().min(0).max(365).optional(), minTransferQuantity: nonNegativeNumber.optional(), transferMultiple: nonNegativeNumber.optional(), transferTransitDays: z.number().int().min(0).max(365).optional(), maxTransferPerDay: nonNegativeNumber.optional() }),
  ledgerRule: z.object({ sourceLedgerId: positiveId, targetLedgerId: positiveId, eventType: optionalText(32), sourceAccountCode: code, targetAccountCode: code, multiplierBp: z.number().int().min(0).max(100000).optional() }),
  fxRevaluation: z.object({ periodCode: optionalText(16), date: date.optional(), rates: z.record(z.string(), z.number().finite().positive()).optional() }).optional(),
  approvalPolicy: z.object({
    requestType: z.string().trim().min(2).max(32), minAmountCents: z.number().int().min(0).optional(), maxAmountCents: z.number().int().min(0).nullable().optional(),
    stepNo: z.number().int().min(1).max(20).optional(), requiredRoleCode: z.string().trim().min(2).max(32),
    approvalMode: z.enum(['SINGLE', 'AND', 'OR']).optional(), parallelGroup: z.number().int().min(1).optional(),
    condition: z.any().optional(), conditionJson: z.string().optional(),
    escalateAfterHours: z.number().int().min(0).max(10000).optional(), escalateRoleCode: optionalText(32),
  }),
  approvalDelegation: z.object({ delegatorUsername: z.string().trim().min(1).max(64), delegateUsername: z.string().trim().min(1).max(64), startDate: date, endDate: date }),
  approvalEscalate: z.object({ requestId: positiveId.optional(), asOf: z.string().trim().min(10).max(32).optional() }).optional(),
  subcontractOrder: z.object({ supplierId: positiveId, itemId: positiveId, warehouseId: positiveId, quantity: positiveQuantity, feeUnitPrice: z.number().finite().min(0).max(1_000_000).optional(), lossRatePercent: z.number().finite().min(0).max(100).optional(), orderDate: date.optional(), dueDate: date.optional() }),
  subcontractPriceTier: z.object({ supplierId: positiveId, itemId: positiveId, minQuantity: positiveQuantity, unitPrice: nonNegativeNumber.optional(), unitPriceCents: z.number().int().min(0).optional(), activeFlag: z.boolean().optional() }).refine((value) => value.unitPrice !== undefined || value.unitPriceCents !== undefined, { message: '必须填写阶梯单价', path: ['unitPrice'] }),
  setupMatrix: z.object({ workCenterId: positiveId, fromGroup: z.string().trim().min(1).max(32), toGroup: z.string().trim().min(1).max(32), setupMinutes: nonNegativeNumber, activeFlag: z.boolean().optional() }),
  subcontractReceive: z.object({ quantity: positiveQuantity, receiptDate: date.optional() }),
  subcontractReturn: z.object({ lines: z.array(z.object({ itemId: positiveId, quantity: positiveQuantity })).min(1).max(100), returnDate: date.optional(), remark: optionalText(255) }),
  productionSchedule: z.object({ startDate: date.optional(), horizonDays: z.number().int().min(1).max(365).optional() }).optional(),
  packOrder: z.object({ salesOrderId: positiveId, lines: z.array(z.object({ lineId: positiveId, quantity: positiveQuantity })).min(1).max(200).optional() }),
  supplierReturnReversal: z.object({
    purchaseInvoiceId: positiveId.optional(), reversalDate: date.optional(), redInvoiceNo: optionalText(64),
    taxAdjustmentCents: z.number().int().min(-100000).max(100000).optional(),
    lines: z.array(z.object({ supplierReturnLineId: positiveId.optional(), lineId: positiveId.optional(), itemId: positiveId.optional(), quantity: positiveQuantity })).min(1).max(100).optional(),
  }).optional(),
  // ---- v0.8.1 deepening IV ----
  consolidatePackages: z.object({ packageIds: z.array(positiveId).min(2).max(100), carrier: optionalText(64), trackingNo: optionalText(64), location: optionalText(128) }),
  trackingEvent: z.object({ status: z.enum(['PICKED_UP', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'EXCEPTION']), location: optionalText(128), description: optionalText(255), eventTime: z.string().trim().min(10).max(32).optional() }),
  loadPlan: z.object({ carrier: optionalText(64), vehicleNo: optionalText(32), departureDate: date.optional(), shipmentIds: z.array(positiveId).max(200).optional() }),
  loadPlanShipments: z.object({ shipmentIds: z.array(positiveId).min(1).max(200) }),
  loadPlanSettle: z.object({ freightCost: nonNegativeNumber, date: date.optional(), remark: optionalText(255) }),
  assetImpairmentReversal: z.object({ reversalAmount: z.number().finite().positive().optional(), reversalDate: date.optional() }).optional(),
  translateStatements: z.object({
    periodCode: optionalText(16), companyId: positiveId.optional(), ledgerId: positiveId.optional(), date: date.optional(),
    closingRate: z.number().finite().positive(), averageRate: z.number().finite().positive().optional(), historicalRate: z.number().finite().positive().optional(), post: z.boolean().optional(),
  }),
  fieldPermissionPolicy: z.object({
    entityType: z.string().trim().min(1).max(32), fieldName: z.string().trim().min(1).max(64), inputField: optionalText(64),
    readPermission: optionalText(128), writePermission: optionalText(128), activeFlag: z.boolean().optional(),
  }),
  auditArchive: z.object({ beforeId: positiveId, createdBy: optionalText(64) }),
  supplierClaim: z.object({
    supplierId: positiveId, returnId: positiveId.optional(), inspectionLotId: positiveId.optional(),
    claimType: z.enum(['QUALITY', 'DELAY', 'PRICE', 'OTHER']).optional(),
    amount: z.number().finite().positive().max(1_000_000_000).optional(), amountCents: z.number().int().positive().max(1_000_000_000_000).optional(),
    reason: z.string().trim().min(2).max(255),
  }).refine((value) => value.amount !== undefined || value.amountCents !== undefined, { message: '必须填写索赔金额', path: ['amount'] }),
  supplierClaimDecision: z.object({ decision: z.enum(['APPROVE', 'REJECT']).optional(), approvedBy: optionalText(64), approvedDate: date.optional() }).optional(),
  // ---- v0.8.2 work order management ----
  workOrderCreate: z.object({
    productionOrderId: positiveId,
    plannedQuantity: positiveQuantity.optional(),
    plannedStartDate: date.optional(), plannedEndDate: date.optional(), dueDate: date.optional(),
    priority: z.number().int().min(1).max(9).optional(),
    ownerName: z.string().trim().max(64).optional(),
    backflushItemIds: z.array(positiveId).max(50).optional(),
  }),
  workOrderSplit: z.object({ quantity: positiveQuantity }),
  workOrderRelease: z.object({ force: z.boolean().optional(), reason: z.string().trim().max(255).optional() }).optional(),
  workOrderAction: z.object({
    action: z.enum(['release', 'reject', 'cancel', 'start', 'pause', 'resume', 'hold', 'resolve', 'settle', 'short_close', 'close']),
    reason: z.string().trim().max(255).optional(),
  }),
  workOrderDispatch: z.object({ machineNo: z.number().int().min(1).max(9999).optional(), shiftCode: z.string().trim().max(16).optional(), assignee: z.string().trim().max(64).optional() }).optional(),
  workOrderReport: z.object({
    inputQuantity: nonNegativeNumber.optional(),
    qualifiedQuantity: nonNegativeNumber.optional(), scrapQuantity: nonNegativeNumber.optional(),
    reworkQuantity: nonNegativeNumber.optional(), wipQuantity: nonNegativeNumber.optional(),
    laborMinutes: nonNegativeNumber.optional(), machineMinutes: nonNegativeNumber.optional(),
    downtimeCode: z.string().trim().max(24).optional(), downtimeMinutes: nonNegativeNumber.optional(),
    note: z.string().trim().max(255).optional(), idempotencyKey: z.string().trim().min(4).max(64).optional(),
    reportDate: date.optional(),
  }),
  workOrderMaterialIssue: z.object({ lines: z.array(z.object({ itemId: positiveId, quantity: positiveQuantity })).min(1).max(50), issueDate: date.optional() }),
  workOrderMaterialReturn: z.object({ lines: z.array(z.object({ itemId: positiveId, quantity: positiveQuantity })).min(1).max(50), returnDate: date.optional() }),
  workOrderInspection: z.object({ quantity: positiveQuantity, operationId: positiveId.optional(), date: date.optional() }),
  workOrderDisposition: z.object({
    dispositionType: z.enum(['REWORK', 'SCRAP', 'CONCESSION', 'RETURN']),
    quantity: positiveQuantity,
    reason: z.string().trim().min(2).max(255),
    lotId: positiveId.optional(), operationId: positiveId.optional(), holdWorkOrder: z.boolean().optional(),
  }),
  workOrderReceipt: z.object({ quantity: positiveQuantity, receiptDate: date.optional() }),
  // ---- v0.8.0 deepening III ----
  itemGroup: z.object({ code, name, timeFenceDays: z.number().int().min(0).max(365).optional() }),
  operationLock: z.object({ locked: z.boolean().optional() }).optional(),
  assetRevaluation: z.object({ revaluedCost: z.number().finite().positive(), revaluationDate: date.optional(), reason: optionalText(255) }),
  assetImpairment: z.object({ impairmentAmount: z.number().finite().positive(), impairmentDate: date.optional(), reason: optionalText(255) }),
  taxAccrual: z.object({
    periodCode: optionalText(16), date: date.optional(), incomeTaxRate: z.number().finite().min(0).max(100).optional(),
    surtaxRates: z.object({ city: z.number().finite().min(0).max(100).optional(), education: z.number().finite().min(0).max(100).optional(), localEducation: z.number().finite().min(0).max(100).optional() }).optional(),
    taxAdjustments: z.object({ permanentDifferencesCents: z.number().int().optional(), researchSuperDeductionCents: z.number().int().min(0).optional(), lossCarryforwardCents: z.number().int().min(0).optional() }).optional(),
    deferredTaxCents: z.number().int().optional(),
  }).optional(),
  translationReserve: z.object({ periodCode: optionalText(16), date: date.optional(), companyId: positiveId.optional(), rates: z.record(z.string(), z.number().finite().positive()).optional() }).optional(),
  consignmentQuery: z.any().optional(),
  whatIf: z.object({ base: z.any().optional(), scenarios: z.array(z.object({ name: z.string().trim().min(1).max(64).optional(), overrides: z.any().optional() })).min(1).max(10) }),
  shipmentDelivery: z.any().optional(),
  supplierReturnReceiptQuery: z.any().optional(),
};

export function parse(schema, input) {
  const result = schema.safeParse(input);
  if (!result.success) fail(400, 'VALIDATION_ERROR', '输入内容不符合要求', result.error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })));
  return result.data;
}

export const toCents = (amount) => Math.round(amount * 100);
