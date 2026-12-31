# ERP 整体产品架构与技术设计说明书

> 用途：定义 ERP agent 的目标逻辑架构、模块边界、核心数据、交易一致性、过账、MRP、权限、运行和交付约定，为模块开发和跨模型协作提供统一技术基线。
>
> 文档版本：1.0 · 适用 PRD：[ERP 整体产品需求与功能详细说明书](prd.md) · 当前代码基线：v0.3.0 · 目标：可分阶段演进的完整 ERP

## 1. 架构决策摘要

| 决策 | 约定 | 原因 |
| --- | --- | --- |
| 应用形态 | 先做模块化单体（Modular Monolith），明确领域边界、数据库所有权与应用服务；达到部署/团队规模后再拆服务 | 初期保证库存、FI、子账和订单同库强一致，避免无必要分布式复杂度 |
| 领域边界 | MDM、销售 SD、采购 PUR、库存 IM、仓储 WM、质量 QM、生产 PP、计划 MRP、FI、CO、现金 BANK、工作流 IAM、分析 BI | 区分主数据、业务事实、财务事实和计划建议；禁止一个通用 CRUD 模块承载所有领域规则 |
| 财务过账 | 业务正式过账动作通过统一 Posting Engine 形成不可变凭证；映射规则版本化 | 防止各模块各自手写分录造成口径不一致 |
| 子账/总账 | AR/AP/资产/库存子账由对应领域维护；总账从会计分录行归集；统驭科目原则上不允许无来源手工过账 | 保持子账控制与总账对账可执行 |
| 一致性 | 同库写操作在本地事务内提交；跨系统/长作业通过 Outbox/Inbox、幂等键和可重试消费者 | 事务提交不依赖网络调用成功 |
| MRP | 可复现、带输入快照的计划作业；计划建议不直接影响 FI/库存实际账 | 计划需求与实际过账不能混淆 |
| 存储 | 关系型数据库保存交易事实；大文件存对象存储；读模型/数据仓库可后续引入 | 订单、明细、财务和引用需要事务及关系约束 |
| API | REST/JSON，资源和命令明确；写请求幂等、错误码稳定、审计 requestId | 便于 React、外部接口和其他代码模型实现 |
| 当前实现 | Node.js / Express / React / SQLite 演示；MySQL 目标。业务服务通过统一 DB 接口执行参数化 SQL | 延续仓库现有技术，不另造不兼容平台 |

## 2. 系统上下文和目标部署

### 2.1 系统上下文图

```mermaid
flowchart LR
  U[销售/采购/仓库/质量/生产/财务用户] --> WEB[React ERP Web]
  WEB --> API[API Gateway / BFF]
  API --> APP[模块化 ERP 应用服务]
  APP --> DB[(MySQL 主库 / SQLite 开发库)]
  APP --> OUT[Transactional Outbox]
  OUT --> WORKER[异步任务 / 事件消费者]
  WORKER --> BANK[银行/支付接口]
  WORKER --> TAX[税务/电子发票接口]
  WORKER --> EDI[供应商/客户 EDI]
  APP --> FILE[对象存储：附件、报表、签收凭证]
  DB --> BI[报表读模型 / 数据仓库]
  IAM[身份认证/企业目录] --> API
  MON[监控/审计/告警] --- API
  MON --- WORKER
```

### 2.2 环境

- **开发/本地演示**：Node LTS、SQLite、前端 Vite。SQLite 适用于本机开发/轻量演示，不作为多用户高并发承诺。
- **集成/生产候选**：Node LTS 服务、MySQL 8.0 HA/备份、对象存储、任务队列、日志/监控、反向代理/HTTPS、密钥服务。
- **环境分层**：local → CI test → integration → UAT → production；配置、账套、数据及凭证序列隔离。
- **配置边界**：数据库密码、签名 key、邮件/银行 token 进入密钥存储/环境配置，不写进代码、SQL 种子或日志。
- 部署时先跑兼容性检查、数据库迁移 dry-run、备份校验和连接检查；迁移通过后滚动部署应用。若迁移不支持向后兼容，采用 expand-migrate-contract 分步发布。

## 3. 模块边界与数据所有权

| Context | 拥有的核心对象 | 可消费事件/数据 | 不得做的事 |
| --- | --- | --- | --- |
| Platform / IAM | 租户、公司、用户、角色、权限、审批、编号、期间和审计 | 所有模块命令/审计事件 | 不直接执行采购/会计业务规则 |
| MDM | 物料、BP、组织、科目、价格条件、BOM、路线、费率、检验计划 | 变更审批、有效期事件 | 不改写历史交易快照 |
| SD | 报价、销售订单、交货需求、发票请求、退货授权 | 库存可承诺、信用、价格、交货/发票状态 | 不直接修改库存余额或总账净值 |
| PUR | PR、RFQ/报价、合同、PO、收货要求、供应商发票校验 | MRP 建议、库存收货结果、质量结果、付款状态 | 不绕过质量库存状态或 AP 过账服务 |
| IM | 库存余额/价值、预留、库存事务、批次/序列号 | 仓储任务、采购收货、生产领料/完工、质量 UD | 不只更新 balance 而漏库存事务/财务事件 |
| WM | 仓库、库位、收货上架/拣货/包装/转储任务 | 订单需求、库存可用状态、质量冻结 | 不以任务完成代替财务过账确认 |
| QM | 检验批、结果、UD、不合格/CAPA | 采购/生产/退货来源对象 | 不直接更改财务价值，应发领域命令产生库存动作 |
| PP | MPS、生产计划、生产订单、预留、工序、报工、完工 | BOM/路线、库存/质量、成本估算、MRP | 不把计划成本和实际凭证混为一个记录 |
| MRP | 计划运行快照、需求/供应元素、建议、例外、firming | SD/PIR、库存、PUR/PP 供应、MDM 参数 | 不自动制造已经发生的库存和总账凭证 |
| FI | 会计事件、凭证、科目期间余额、统驭科目规则、税/币种 | 过账命令和子账记账请求 | 不手工覆盖来源子账金额以“强行对平” |
| AR | 客户发票项目、收款分配、清账、账龄/催收 | 销售 billing、银行收款 | 不直接把所有收款都记为收入 |
| AP | 供应商发票项目、付款建议、支付、清账 | 采购 invoice、银行付款 | 不对未审核发票自动支付 |
| CO | 成本对象、活动、计划/实际、分摊、WIP、差异、结算 | FI 成本行、PP 报工/订单、预算 | 不把统计/计划数冒充已过账实际数 |
| BANK/TREASURY | 银行流水、付款批次、对账、现金预测 | AR/AP 清账建议、银行接口 | 不仅依据“已发文件”标记资金已到账 |
| BI/Reporting | 报表定义、只读投影、快照/刷新时间 | 业务/财务事件、维度 | 不作为交易主数据或可写账本 |

### 3.1 模块服务 API 内部约束

- 模块拥有写模型；跨模块禁止直接写对方表。模块之间调用应用服务命令/查询，或订阅稳定领域事件。
- 查询可在单体内共享只读 query service；写操作必须由对象所有者的 command handler 执行。
- 领域事件表达已经提交的事实（`GoodsReceiptPosted`）；命令表达待执行意图（`PostGoodsReceipt`）。不得将“建议已创建”命名成“收货已发生”。
- 数据库外键用于同一模块核心关系；跨模块逻辑关系使用受控 ID + 应用校验和对账作业，避免物理外键阻碍分库演进。

## 4. 逻辑分层和代码组织

```text
src/
├── backend/
│   ├── src/platform/        # auth, authorization, audit, idempotency, sequence, config
│   ├── src/shared/          # money, quantity, date, errors, transaction, pagination
│   ├── src/modules/mdm/
│   ├── src/modules/sales/
│   ├── src/modules/procurement/
│   ├── src/modules/inventory/
│   ├── src/modules/warehouse/
│   ├── src/modules/quality/
│   ├── src/modules/production/
│   ├── src/modules/mrp/
│   ├── src/modules/finance/
│   ├── src/modules/controlling/
│   ├── src/modules/banking/
│   ├── src/http/            # routers, middleware, request/response DTO
│   └── test/
├── frontend/
│   ├── src/app/             # router, session, navigation, API client
│   ├── src/shared/          # form controls, table, money, permission-aware actions
│   └── src/features/<module>/
└── database/
    ├── schema/              # 唯一结构真源/生成规则
    ├── sqlite/migrations/   # 每版本与 MySQL 对齐
    └── mysql/migrations/
```

若要保持当前扁平代码兼容，先在现有 `operations.js`、`finance.js` 中用明确的服务边界和文件拆分逐步迁移；一次只能改变一个模块边界，并保留 API 行为测试。禁止直接把上表目录作为一次全仓库重构前提。

### 4.1 请求处理层

1. HTTP 层负责认证、速率限制、请求解析、schema 校验、权限过滤、领域服务调用和统一响应。
2. Application 层负责用例编排、事务边界、幂等键、审批/过账协调及输出 DTO。
3. Domain 层负责不依赖 Express/数据库的金额、数量、状态迁移、MRP、科目规则和成本计算。
4. Persistence 层负责仓储、事务、锁、索引和 SQL 方言适配；领域模块不能拼接用户输入 SQL。
5. Outbound adapter 负责银行、税务、物流、电子发票、邮件、对象存储等外部系统。

## 5. 交易事实、账本与核心数据模型

### 5.1 数据分域

| 数据类 | 示例 | 写入源 | 可否原位修改 |
| --- | --- | --- | --- |
| 主数据 | Material、BP、Account、Warehouse、BOM、Rate | MDM 维护/审批 | 可按权限变更，留变更历史和有效期 |
| 业务单据 | PO、SO、生产订单、收货、交货、发票 | 所属业务模块 | 草稿可改；已过账通过新单据/冲销修正 |
| 数量事务 | InventoryMovement、WarehouseTask、QualityDecision | IM/WM/QM/PP/PUR/SD 命令 | append-only；反向事务链接原事务 |
| 财务事务 | AccountingEvent、Journal、JournalLine | Posting Engine | 已过账不可修改，冲销形成新事实 |
| 子账事务 | ARItem、APItem、ClearingAllocation | AR/AP | 清账新增分配，不覆盖历史关系 |
| 计划数据 | MRP run、planning element、proposal | MRP | 每次运行新版本快照；建议状态可 firm/取消 |
| 分析投影 | aging snapshot、dashboard aggregate | 事件消费者/批作业 | 可重建，需带 as-of/refresh 信息 |

### 5.2 建议核心关系

```mermaid
erDiagram
  COMPANY ||--o{ LEDGER : owns
  COMPANY ||--o{ PLANT : operates
  MATERIAL ||--o{ BOM_ITEM : component
  BOM_HEADER ||--|{ BOM_ITEM : contains
  SALES_ORDER ||--|{ SALES_ORDER_LINE : has
  SALES_ORDER_LINE ||--o{ DELIVERY_LINE : fulfilled_by
  SALES_ORDER_LINE ||--o{ CUSTOMER_INVOICE_LINE : billed_by
  PURCHASE_ORDER ||--|{ PURCHASE_ORDER_LINE : has
  PURCHASE_ORDER_LINE ||--o{ GOODS_RECEIPT_LINE : received_by
  PURCHASE_ORDER_LINE ||--o{ SUPPLIER_INVOICE_LINE : invoiced_by
  PRODUCTION_ORDER ||--o{ MATERIAL_ISSUE : consumes
  PRODUCTION_ORDER ||--o{ OPERATION_CONFIRMATION : confirms
  PRODUCTION_ORDER ||--o{ PRODUCTION_RECEIPT : produces
  BUSINESS_DOCUMENT ||--o{ ACCOUNTING_EVENT : triggers
  ACCOUNTING_EVENT ||--|| JOURNAL : posts
  JOURNAL ||--|{ JOURNAL_LINE : contains
  JOURNAL_LINE ||--o{ LINE_DIMENSION : assigned
  BUSINESS_PARTNER ||--o{ OPEN_ITEM : owns
  OPEN_ITEM ||--o{ CLEARING_ALLOCATION : settled_by
  CASH_DOCUMENT ||--|{ CLEARING_ALLOCATION : allocates
  MRP_RUN ||--o{ MRP_PROPOSAL : proposes
  MRP_PROPOSAL }o--o{ DEMAND_ELEMENT : covers
```

### 5.3 关键表建议（逻辑字段）

所有交易表至少有 `id`, `tenant_id`（适用时）, `company_id`, `status`, `created_at`, `created_by`, `updated_at`, `row_version`; 过账对象还要有 `posted_at`, `posted_by`, `posting_date`, `ledger_id`, `currency_code`。

| 对象 | 核心逻辑字段 |
| --- | --- |
| `business_document` | document_type, number, company/organization, document_date, status, version, source/reference |
| `document_line` | line_no, material/service, quantity/unit, price/currency, plant/location, tax, account assignment, fulfilled/billed quantities |
| `inventory_movement` | movement_type, material, from/to location/status, batch/serial, quantity/base_quantity, valuation_price, value, source line, reversal reference |
| `accounting_event` | event_type, source type/id/line, amount, currencies, posting date, idempotency key, rule version, posting status |
| `journal` | journal number/type, company/ledger, dates, currencies, summary, reversal relationship, source event, status |
| `journal_line` | account, debit/credit transaction/base amounts, tax, partner, material, plant, cost object, profit segment, source reference |
| `open_item` | partner, document, original amount, cleared amount, open amount, baseline/due date, payment term, dunning/payment block |
| `clearing_allocation` | cash/payment document, open item, amount, currency, discount/difference reason, clearing journal |
| `mrp_run` | run number, scope, cutoff/horizon, algorithm version, input snapshot/hash, status, started/completed, user |
| `mrp_element` | material/plant, element type, quantity, date, firm flag, source document, inclusion reason |
| `mrp_proposal` | proposal type, material/plant, qty/unit, release/receipt date, covered demand references, firm/conversion status, exception codes |
| `cost_object_posting` | cost object type/id, cost element, source journal line, actual/plan amount, activity quantity, period, settlement status |

### 5.4 约束与索引

- 唯一：每公司/类型/编号唯一；源系统和外部 ID 组合唯一；供应商发票重复键受公司/伙伴/发票号策略控制。
- 检索索引：company + postingDate + account；partner + status + dueDate；material + plant + location + stockStatus；sourceDocument + line；MRP run + material/plant/date。
- 物理删除只允许无引用草稿或临时投影；交易事实通过状态或反向对象注销。
- 事务金额字段 precision/scale 明确；输入输出同时保存交易币、本位币和 currency code；分录金额合计按本位币校验。
- 并发修改使用乐观锁 `row_version` 或明确行锁，库存扣减在事务中验证最新可用数。

## 6. 自动过账引擎和 FI/CO 事务设计

### 6.1 规则对象

规则版本包含：company/ledger/plant 范围、event type、material valuation class/material group、partner account group、movement type、tax code、account assignment、借贷规则、金额公式、舍入方法、有效日期、优先级、审批状态和测试用例。规则命中必须唯一；多条同优先级匹配或没有匹配均报配置错误。

### 6.2 过账算法

```text
post(command, actor, idempotencyKey):
  require authorize(actor, command.action, command.company, command.object)
  if priorResult(idempotencyKey): return priorResult
  begin transaction
    lock/verify source document version and expected status
    validate source data, master data, quantity and posting period
    resolve accounting rules with version and explain selected rules
    derive journal lines, tax lines, currencies and CO dimensions
    validate debit == credit for each required ledger/currency
    apply domain writes (stock movement / open item / source status)
    persist AccountingEvent + Journal + JournalLines + Dimensions
    update period balance projection in the same transaction
    persist audit and idempotency result
    enqueue Outbox event in the same transaction
  commit
  return document status + journal number + posting explanation
on any error: rollback all writes; return stable code + requestId
```

### 6.3 科目确定优先级

建议实现为可配置 decision table，不在各模块里散落硬编码科目号。规则上下文一般包含：法人账簿、业务事件/移动类型、物料估价类、存货/费用属性、伙伴统驭类别、税码、工厂/库存地点、成本对象、币种和日期。规则输出包括账户、方向、金额基数、分配对象和文本。

### 6.4 子账与总账

- 过账发票同事务生成 AR/AP open item 和对应统驭科目凭证行。
- 付款/收款同事务生成现金凭证、清账分配和项目未清金额变化。
- 月结核对按公司/账簿/期间/币种汇总 open item 净额与控制科目余额，提供差异组成。
- 管理员调整统驭科目需特殊权限、调整类型、审批和自动 reconciliation exception；默认禁止。

### 6.5 异步事件和 Outbox

- Outbox 在业务事务内写入 `event_id`, `type`, `aggregate_id`, `payload_version`, `payload`, `created_at`, `publish_status`, `attempts`, `next_attempt_at`。
- Worker 轮询/订阅并以 `event_id + consumer_name` Inbox 去重；消费者处理失败指数退避，超过上限进入死信和人工工作队列。
- 事件按 aggregate 顺序处理；消费者必须处理重复和乱序保护，不依赖“恰好一次”消息保证。
- 不用异步事件延迟用户必须即时看到的库存防负、订单状态或核心凭证结果；Outbox 用于外部通知、分析投影和跨上下文解耦。

## 7. MRP 架构和运行算法

### 7.1 组件

- `Planning Scope Resolver`：公司/工厂/MRP 区域/物料控制器范围和时间区间。
- `Element Collector`：读取需求、库存和计划供应元素并解释包含/排除原因。
- `Time Phased Netting Engine`：按物料-工厂和日期 bucket 计算 projected available。
- `Lot Sizer`：按量化策略将短缺转成订单建议数量。
- `BOM Exploder`：选择有效生产版本并生成组件相关需求、损耗和时间偏置。
- `Scheduler`：外购倒排交期，自制按路线/日历/资源计算建议开始/完工。
- `Exception Analyzer`：提前、延迟、缺 BOM、能力不足、重复供应、冻结、库存过剩。
- `Proposal Service`：创建版本化建议、firm/unfirm、转换为 PR/计划订单/调拨。
- `Run Repository`：保存输入快照、参数、算法版本、建议和日志；支持比较和回放。

### 7.2 运行过程伪代码

```text
runMRP(scope, horizon, mode):
  snapshot = collectDemandSupplyAndMasterData(scope, horizon)
  assert all required planning parameters are valid
  begin new run(status=RUNNING, snapshotHash, algorithmVersion)
  for each materialPlant in dependencyOrder(snapshot.BOM):
    elements = sortByDateAndConfiguredPriority(snapshot.elements)
    projected = openingPlanningStock(materialPlant)
    for bucket in calendarBuckets(horizon):
      availableBeforeDemand = projected + firmReceipts(bucket)
      demand = plannedRequirements(bucket, consumeRules)
      shortage = max(0, demand + safetyTarget(bucket) - availableBeforeDemand)
      proposal = none
      if shortage > 0:
        qty = lotSizer(shortage, materialLotPolicy)
        proposal = chooseProcurementTypeAndSchedule(qty, bucket.requirementDate)
        saveProposal(run, proposal, coveredDemandIds, reasons)
        if proposal.type == IN_HOUSE:
          componentNeeds = explodeValidBOM(proposal.qty, proposal.receiptDate)
          enqueue componentNeeds in lower-level planning buckets
      plannedReceipt = proposal.receiptQtyIfDueInBucket if proposal else 0
      projected = availableBeforeDemand + plannedReceipt - demand
      saveBucketTrace(projected, allIncludedAndExcludedElements)
  evaluateCapacityAndExceptions()
  atomically mark run COMPLETED and publish proposals
  return run summary
```

实现要求：处理 BOM 层级/循环、日期偏置、单位换算、固定供应/人工 firm、建议冻结区、替代料、多工厂转储、负库存策略、重复需求、数量容差和并发运行锁。转换建议时重新核验当前供需和主数据版本。MRP 不写库存余额、会计事件或正式凭证。

## 8. API 契约和端点设计

### 8.1 外部路由分组建议

| 域 | 示例资源/命令 | 说明 |
| --- | --- | --- |
| MDM | `/api/v1/materials`, `/business-partners`, `/accounts`, `/warehouses`, `/boms`, `/routings` | CRUD 草稿、审批、生效与变更版本 |
| Sales | `/sales/orders`, `/deliveries`, `/billing-documents`, `/returns`, `/credit-releases` | 创建、确认、释放、交货、开票、取消/贷项 |
| Procurement | `/purchase-requisitions`, `/purchase-orders`, `/goods-receipts`, `/supplier-invoices`, `/payment-proposals` | PR/PO/GR/IR 与审批 |
| Warehouse | `/warehouse-tasks`, `/stock-transfers`, `/counts`, `/batches`, `/serials` | 仓库操作任务和库存事务 |
| Quality | `/inspection-lots`, `/results`, `/usage-decisions`, `/nonconformances`, `/capas` | 检验、放行、拒收、改善 |
| Production | `/production-orders`, `/reservations`, `/confirmations`, `/receipts`, `/settlements` | 订单执行、活动和结算 |
| MRP | `/mrp/runs`, `/mrp/runs/{id}`, `/mrp/proposals`, `/mrp/proposals/{id}/firm`, `/convert` | 计划运行和建议处理 |
| FI | `/journals`, `/journal-rules`, `/trial-balance`, `/general-ledger`, `/periods`, `/period-close` | 凭证、规则、报表与期间 |
| AR/AP/Bank | `/ar/open-items`, `/ap/open-items`, `/cash-documents`, `/clearings`, `/bank-statements`, `/reconciliation` | 子账、收付、清账与银行 |
| CO | `/cost-centers`, `/internal-orders`, `/activity-types`, `/allocations`, `/wip`, `/variances`, `/settlements` | 成本对象、分配和结算 |

### 8.2 命令与查询分开

- GET 查询支持过滤、排序、分页和字段投影，不执行隐藏写入。
- POST 建资源或执行动作；PATCH 只编辑可编辑草稿和允许变更字段；已过账对象不提供通用 PATCH/DELETE。
- 过账使用显式命令：`POST /goods-receipts/{id}/post`、`POST /journals/{id}/reverse`、`POST /production-orders/{id}/release`。
- 长时间任务（MRP、付款运行、月结、批量导入）返回 `202 + jobId`；客户端用任务资源查看进度/日志/错误。

### 8.3 写入 DTO 示例：采购收货

```json
{
  "postingDate": "2026-12-30",
  "warehouseId": "WH-01",
  "lines": [
    {"purchaseOrderLineId":"POL-1001","receivedQty":"12.000","uom":"EA","batch":"LOT-A1","destinationBin":"RCV-01"}
  ],
  "idempotencyKey":"client-generated-uuid"
}
```

响应应返回收货号、已过账状态、每行剩余数量、检验批/上架任务引用、物料凭证号、会计凭证号和阻塞/警告信息。实际 DTO 不能接受任意账户号作为客户端过账科目，除受控手工日记账接口。

### 8.4 错误分类

稳定 `error.code` 建议：`VALIDATION_ERROR`, `NOT_FOUND`, `DUPLICATE_REQUEST`, `INVALID_STATE`, `PERIOD_CLOSED`, `INSUFFICIENT_STOCK`, `OVER_RECEIPT`, `OVER_DELIVERY`, `MATCH_TOLERANCE_EXCEEDED`, `ACCOUNT_MAPPING_MISSING`, `JOURNAL_NOT_BALANCED`, `QUALITY_BLOCKED`, `CREDIT_BLOCKED`, `VERSION_CONFLICT`, `PERMISSION_DENIED`, `INTEGRATION_UNAVAILABLE`。`details` 仅列用户可以修复的字段和来源 ID，不暴露 SQL/堆栈/敏感数据。

## 9. 前端产品结构与交互契约

- 全局：租户/公司/账簿/期间切换、全局搜索、通知、任务、用户/角色和帮助。
- 主导航：总览、主数据、销售、采购、仓储、质量、计划/MRP、生产、财务 FI、成本 CO、报表、系统管理。
- 每模块统一列表/筛选/保存视图/导出/创建/详情；列表行显示状态、负责人、日期、组织和异常提示。
- 单据详情统一布局：头信息、行项、状态时间轴、审批历史、来源/后续单据、库存/财务影响、附件、审计历史。
- 金额展示支持原币/本位币切换，库存数量显示单位和状态；用明显标签区分计划、预计、已确认和实际过账。
- 过账/冲销/关账/付款操作显示将产生的业务与财务影响预览、权限、审批状态和不可逆提示。
- 表单校验与服务端 schema 一致；客户端即时校验是辅助，不作为安全控制。
- 移动端优先支持审批、收货/拣货/扫码、质量结果和查看；大批量 MRP/成本关闭适合桌面工作台。

## 10. 安全、并发、作业和可观察性

### 10.1 并发和锁

- 库存出库事务对库存键（company/plant/location/material/batch/status）做短事务锁/版本核验；锁定后重算可用量。
- 单据用行版本避免丢失更新；审批基于审批时版本，版本变化使审批失效。
- MRP 同范围互斥/增量范围锁；生产订单结算与月结有运行锁；支付批次锁住即将支付项目。
- 不在数据库事务内等待用户操作、银行 HTTP、长时间 MRP 或大型文件处理。

### 10.2 定时和后台作业

工作队列至少支持：Outbox 发布、MRP、波次、付款建议、银行导入/对账、EDI、发票交换、折旧、成本估价、WIP/差异、期间对账、通知、报表导出和数据归档。每个作业需要 job ID、发起人、输入摘要、状态、开始/结束、重试次数、进度、错误列表和取消策略。

### 10.3 日志和指标

- 结构化日志含 timestamp、level、service、environment、requestId、correlationId、tenant/company、actor ID、business object ID、event/job ID。
- 不记录完整敏感信息；错误栈仅内部受控日志；API 对外返回稳定错误。
- 监控 API 95/99 分位、失败率、锁等待、库存冲突、账务映射失败、Outbox backlog、MRP duration、队列失败、对账差异、未结期间任务。
- 审计用户操作与程序日志分开保留；法律/公司定义留存周期和不可篡改存储。

## 11. 迁移、兼容性和数据生命周期

- schema 真源唯一；SQLite/MySQL migration 版本一致；已发布 migration 不改写，新增 migration 只追加。
- 迁移前预检：当前版本、行数/关键余额摘要、未完成作业、外键/重复数据、备份和回滚方案。
- 迁移采用可重入步骤或显式版本表；每步有 checksum、开始/完成状态、耗时、错误和人工恢复说明。
- 历史主数据要保留有效期/版本；历史订单/凭证保存引用快照或在交易行直接保存关键值，不能依赖当前主数据还原。
- 归档规则按公司、业务类型、法规留存期限设计；保留关键引用链和审计凭证；归档/脱敏不损坏财务合计和追溯。

## 12. 测试策略与 Definition of Done

每个模块至少提供：

1. 领域单元测试：金额/数量、状态机、期间、税/币、MRP 算法、成本分摊和批量规则边界。
2. 数据库集成测试：事务回滚、唯一键、并发库存、防重复、外键、迁移、SQLite/MySQL 方言执行。
3. API 测试：角色/权限、请求校验、幂等、错误码、分页、乐观锁和租户隔离。
4. 端到端测试：正常/分批/取消/退货/异常流程及财务分录、库存、子账、成本对象最终状态。
5. 回归数据：主数据、BOM、期间、科目规则、订单、发票和银行流水都必须可重复清理/初始化。

完成定义：PRD 验收条件通过；迁移兼容旧数据；日志和审计齐全；权限验证通过；接口文档/PRD/CHANGELOG 更新；前端适配关键屏幕；无敏感数据泄漏；部署、备份/恢复和回滚说明可执行。未经实际执行不得声明测试或 MySQL 兼容通过。

## 13. 推荐分支与开发模型协作方式

给其他模型/开发者的任务应按一个明确领域和一条完整纵向流程切分，例如“采购分批收货 → 库存/质量 → 自动凭证 → AP 开放项”，不要同时要求修改所有模块。

每个任务 prompt 应包含：

1. 引用本 PRD 的功能段落和验收条件；明确现状/目标。
2. 允许修改的目录、禁止修改的迁移/依赖/其他模块。
3. 请求/响应 DTO、状态迁移、错误代码、会计分录和库存影响。
4. 需要新增的表/索引/迁移版本，避免模型改写已发布 migration。
5. 必须增加的单元/API/DB/端到端测试数据与预期结果。
6. 需要运行的验证命令，输出实际结果；不许假报通过。
7. 交付文件列表、差异摘要、风险、未完成项和变更历史。

开发模型不得因 PRD 未定义细节而自行硬编码会计科目/税务/信用政策；先将其设计为审批后的策略参数或将缺失问题列为 blocker。不得直接把“待开发能力”描述成已完成。

## 附录 A · 技术基线和版本差异

- 当前仓库：Node.js API、React/Vite、SQLite 本地演示、MySQL 目标、Zod 请求校验、schema 生成 SQLite/MySQL 双套 SQL。
- 当前工作流代码集中在 `src/backend/src/operations.js`, `finance.js`, `accounting.js`, `inventory.js`；新增模块应逐步拆分，保持既有 `/api` 兼容或给出明确版本迁移。
- SAP 名词用于概念参照，不要求复刻 SAP 物理表、事务代码或特定 S/4HANA 版本行为；实际功能受版本、部署模式、激活内容和配置影响。
- 高风险/当地政策：会计期间、收入确认、税、资产、实际成本、批次追踪与银行支付，需要实施组织正式决策和测试。

## 附录 B · v0.6.0 模块与数据扩展（2026-12-31）

- **模块拆分**：新增 `src/backend/src/warehouse.js`（仓储执行）、`production.js`（现场控制/能力负荷）、`finance-deep.js`（币种汇率、税务、付款建议、银行对账、固定资产、法定报表、期间调整、自动核销）、`platform.js`（RBAC、审批、审计、公司/组织/账簿、主数据版本）；`mrp.js` 扩展工厂日历、需求预测、时界、模拟、方案对比；`sales.js`/`operations.js`/`quality.js`/`purchasing.js`/`finance.js`/`accounting.js`/`validation.js`/`server.js` 增量扩展，保持既有 `/api` 路径兼容。
- **认证与审计中间件**：`server.js` 统一鉴权（`X-API-Key` 或 `Authorization: Bearer`，无 Token 为系统管理员）、权限校验（403 `PERMISSION_DENIED`）与写操作审计（Token 脱敏）。角色权限点按 API 路由前缀映射（`warehouse:*`、`production:*`、`quality:*`、`mrp:*`、`purchasing:*`、`sales:*`、`inventory:*`、`finance:*`、`audit:read`、`report:read`、`platform:read`、`master:write`）。
- **V007 迁移**：31 张新表 + 21 个既有表新增列 + 索引 + 科目/凭证类型/种子；双数据库方言（SQLite/MySQL）同步；`db.js` 迁移白名单加入 `V007`。`accounting.js` `postJournal` 写入 `ledger_id/company_id`（默认 1），`ensureOpenPeriod` 在非开放期间返回 409 `PERIOD_CLOSED`。
- **前端**：`main.jsx` 新增 5 个工作台页面（仓储执行、生产现场、MRP 深化、财务深化、平台治理）与顶部 API Token 输入；`api()` 自动附加 `Authorization: Bearer`。
- **未实现边界**：与 `doc/prd/v0.6.0/prd.md` 第 6 节一致（自动排程求解/外协、外币业务单据与账簿折算、平行账簿自动规则、完整税务引擎与申报、业务单据公司级数据域隔离、有限产能排程、多来源调拨、退供应商发票红冲/换货闭环等）。

## 附录 C · v0.7.0 模块与数据扩展（2026-12-31）

- **新增模块**：`finance-advanced.js`（平行账簿规则镜像、外币期末重估、现金流量表/权益变动表/纳税申报汇总）、`production-advanced.js`（工序有限产能前推排程、外协订单/发料/收货）、`packing.js`（包装工作站与整单发运）；`mrp.js` 扩展多来源 `item_sources`、预测消耗策略与版本、物料级时界、有限产能顺延；`platform.js` 扩展公司数据域与多级审批矩阵；`purchasing.js` 扩展退供应商关联发票/换货与红字发票红冲；`operations.js`/`accounting.js`/`finance-deep.js`/`validation.js`/`server.js` 增量扩展，保持既有 `/api` 路径兼容。
- **V008 迁移**：11 张新表（`item_sources/approval_policies/approval_steps/ledger_rules/subcontract_orders/subcontract_order_components/subcontract_receipts/fx_revaluations/purchase_invoice_reversals/packages/package_lines`）+ 34 个既有表新增列 + 8 个索引（2 个唯一索引）+ 种子科目 `6604/2223` 与凭证类型 `FX/SU/SF/RE`、`SUBCONTRACT_ISSUE` 映射；双数据库方言同步；`db.js` 迁移白名单加入 `V008`。
- **前端**：`main.jsx` 新增“财务深化 II”（`FinanceAdvancedPage`）与“业财深化 II”（`OperationsAdvancedPage`）页面；增强销售订单（外币/开票税码）、MRP 深化（预测版本/消耗策略/有限产能）、平台治理（用户数据域、审批策略与步骤）；`mrpTypeLabels/mrpExceptionLabels` 补充 `STOCK_TRANSFER/INSIDE_TIME_FENCE/CAPACITY_DELAYED`。
- **未实现边界**：与 `doc/prd/v0.7.0/prd.md` 第 6 节一致（波次排序优化、CRP 优化求解、外协退货质检、外币库存/报表折算、采购多税率、并行会签、全量公司隔离、按行部分红冲等）。

## 附录 D · v0.8.0 模块与数据扩展（2026-12-31）

- **模块扩展**：`warehouse.js` 波次 `pick_sequence` 排序与上架自动库位；`packing.js` 运输单生成/送达/列表；`production-advanced.js` 换型时间/并行机/锁定工序、外协收货检验批、组件退料、短关与差异结算；`finance-deep.js` 固定资产重估/减值与折旧基数调整；`finance-advanced.js` 附加税/所得税申报与幂等计提、外币折算差额、间接法现金流量表、合并报表；`platform.js` `ORG` 数据域、字段级权限掩码、审批并行组/条件/委托/超时升级、`createCompany` 自动建 PRIMARY 账簿；`mrp.js` 物料组时界、按物料预测窗口、调拨批量与来源可用量、多级调拨链、自动 firm、能力均衡、预测准确度、多情景 what-if；`purchasing.js` 采购行级进项税与税码校验、部分红冲/红字发票号、换货收货状态、供应商绩效；`operations.js` 订单审批矩阵接入与主数据公司归属；`accounting.js` 按公司路由 PRIMARY 账簿。
- **V009 迁移**：5 张新表（`item_groups/approval_delegations/purchase_invoice_reversal_lines/subcontract_returns/shipments`）+ 42 个既有表新增列 + 8 个索引 + 种子科目 `1603/2224/2225/4001/6701/6801` 与凭证类型 `CR/SV/IM/RV/ST/IT`、映射 `SUBCONTRACT_RETURN/SUBCONTRACT_SETTLEMENT/ASSET_IMPAIRMENT`、物料组 `GRP-STD/GRP-FAST`；双数据库方言同步；`db.js` 迁移白名单加入 `V009`；`generate.js` 修复 `schemaFor` 合并 `columnAdditions` 进 `CREATE TABLE`。
- **前端**：`main.jsx` 新增「深化 III（v0.8）」（`Deepening3Page`：财务与资产 / 发运·排程·外协 / MRP 组与模拟 / 审批与数据范围）；采购发票增加行税码与默认税码，退供应商红冲支持红字发票号与按行部分红冲；物料表单增加物料组与预测消耗天数，用户支持 `ORG` 数据范围，MRP 运行增加自动 firm 与能力均衡参数。
- **未实现边界**：与 `doc/prd/v0.8.0/prd.md` 第 6 节一致（波次路径最优、换型矩阵与任务级并行机、能力均衡优化、完整法定申报表、外币报表折算与合并折算差额、跨账簿/权益/未实现内部损益抵消、`ORG` 单据级过滤、可配置字段权限、调拨运输能力约束、what-if 敏感性分析等）。

## 附录 E · v0.8.1 模块与数据扩展（2026-12-31）

- **模块扩展**：`warehouse.js` 波次 `LOCATION/ZONE/SERPENTINE` 策略与 `zoneCode` 校验、库位 `zone_code/pick_order/capacity` 与上架 `BALANCED/FIXED/EMPTY` 策略；`packing.js` 多包裹合单 `consolidatePackages`、轨迹事件 `addShipmentTrackingEvent/listShipmentTracking`、装车计划 `createLoadPlan/addShipmentsToLoadPlan/dispatchLoadPlan/settleLoadPlanFreight/listLoadPlans`；`production-advanced.js` 换型矩阵 `createSetupMatrix/listSetupMatrices`、机台级分配 `machine_no`、`createSubcontractPriceTier/listSubcontractPriceTiers`、损耗 `loss_quantity`；`finance-advanced.js` 法定申报表/纳税调整/递延税、`getFxExposure` 货币性/非货币性、`translateStatements`、合并 `ledgerIds`/权益/未实现损益/NCI、间接法 `cashEquivalents`；`finance-deep.js` 重估追溯折旧、`reverseFixedAssetImpairment`；`platform.js` `resolveOrgScope/getOrgHierarchySummary`、`field_permission_policies` 掩码与写限制、`parseApprovalExpr` 公式引擎与函数白名单、生产订单审批回写、审计 SHA-256 链与 `audit_archives`；`mrp.js` 在途/每日上限分桶、优先级冲突消解、自动 firm 队列重排、能力均衡优先级权重、预测版本/分组织、what-if 差异与敏感性；`purchasing.js` 税额尾差、`voidPurchaseInvoiceReversal`、`supplier_claims`、绩效准入与自动停用；`operations.js` 换货逐行核销与生产订单审批接入；`validation.js` 新增 v0.8.1 校验 schema；`server.js` 新增 v0.8.1 路由并增强既有路由参数与权限（`/api/audit` 读 `audit:read`/写 `platform:write`）。
- **V010 迁移**：8 张新表（`setup_matrices/subcontract_price_tiers/load_plans/shipment_packages/shipment_tracking_events/field_permission_policies/audit_archives/supplier_claims`）+ 31 个既有表新增列 + 11 个索引（3 个唯一索引）+ 种子科目 `6601/1811/2226` 与凭证类型 `LF/DT`、字段权限策略 4 条；双数据库方言同步；`db.js` 迁移白名单加入 `V010`。
- **前端**：`main.jsx` 新增 `LoginPage`（未登录全屏登录、演示令牌快速填入、顶栏退出登录）与「深化 IV（v0.8.1）」（`Deepening4Page`：仓储物流 / 生产深化 / 财务深化 IV / 平台治理 IV / 退供应商与索赔 / MRP 深化 IV）；`styles.css` 追加登录页样式。
- **未实现边界**：与 `doc/prd/v0.8.1/prd.md` 第 6 节一致（波次/上架非全局优化、换型矩阵仅顺序相关、法定申报表非标准报文、递延税按传入金额、折算三率简化、合并参数化抵消、重估追溯按比例、`ORG` 过滤范围有限、审批公式受限、审计链应用层、调拨仅每日上限、what-if 敏感性简单平均、索赔单级审批、无备份/高可用/多租户等）。
