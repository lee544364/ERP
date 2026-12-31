# ERP agent MVP

**当前版本：v0.5.1（待验收）**

ERP agent 是一个本地演示用业财一体化 ERP，覆盖主数据、采购与采购协同（发票三单匹配、询报价、合同）、销售履约与回款（ATP、信用、价格条件、退货与贷项）、生产、质量管理（QM 计划版本/抽样/NCR/CAPA）、MRP 计划、库存管理与自动财务记账（FI/CO 与月结）。

## 快速启动

需要 Node.js 24 或更高的 LTS 版本和 npm。默认使用 SQLite，首次启动会创建 `data/mdm.db` 并写入演示主数据，无需配置数据库账号。

在项目根目录分别启动 API 和前端：

```powershell
npm install --prefix src/backend
npm install --prefix src/frontend
npm run db:generate
npm run dev:backend
```

再开一个终端：

```powershell
npm run dev:frontend
```

打开 `http://127.0.0.1:5173`。API 健康检查为 `http://127.0.0.1:3001/api/health`。

构建前端后可只启动后端，由后端在 `http://127.0.0.1:3001` 同时提供 API 与页面：

```powershell
npm run build
npm start --prefix src/backend
```

## 功能范围（v0.5.0）

- **主数据**：物料（含采购类型、提前期、安全库存、批量策略与检验标识）、客户（信用额度、付款账期）、供应商（付款账期）、仓库、BOM（重复组件与循环校验）。
- **采购与应付闭环**：
  - 采购申请（PR）审批/驳回与整单或分批转采购订单，记录转单历史与累计转单数量。
  - 采购订单分批收货；启用检验的物料先入质检库存。
  - **采购发票三单匹配**：供应商发票号/日期/含税税率/单价与金额，按已收货未开票数量校验，校验收货价值与发票价差；同供应商发票号重复校验（含冻结队列）；超出容差（默认 2%，`PURCHASE_PRICE_TOLERANCE_PERCENT`）生成冻结记录，需审批后正式过账或驳回；过账分录：借 2202 应付暂估 + 借/贷 2204 采购价格差异 + 借 2221 进项税额 / 贷 2203 应付账款；应付到期日按供应商账期生成。税率 0–100、容差 0–100、真实日期、发票号长度与单价在入库/过账前校验（非法值 400）；发票提交/冻结审批、RFQ 授标、合同调用在 MySQL 使用行锁（`FOR UPDATE`）+ 条件更新、在 SQLite 使用写事务串行，并发重复请求不会重复过账或超量调用。
  - **询报价（RFQ）**：询价单、多供应商报价（同供应商去重）、授标（中标/落标）并可直接生成采购订单。
  - **采购合同**：合同行最大数量/已调用数量、有效期与状态（ACTIVE/EXHAUSTED），按合同调用生成采购订单并校验生效日、失效日与剩余量。
- **销售与应收闭环**：
  - 销售订单行支持要求/确认交货日；下单时按物料+仓库+日期计算 **ATP**，记录订单行 `atp_status`（FULL/PARTIAL/NONE）与确认可承诺数量；提供 ATP 按日查询。ATP 仅统计**可用库存**（待检 `quality_quantity`、冻结 `blocked_quantity` 不计入）；同订单重复物料行按物料/需求日期顺序扣减 ATP，不重复确认库存。
  - **信用检查**：客户信用额度（0 为不限额）；敞口 = 未清应收 + 未发销售订单金额 + **已发货未开票金额**（发货后至开票前敞口不下降）；超额度订单置 `HOLD` 并冻结交货，信用主管可放行（RELEASED）。
  - **销售价格条件**：客户专属优先、数量门槛降序、有效期匹配；下单未填单价时自动取价，无有效条件返回 `PRICE_NOT_FOUND`；数值/日期边界在创建时校验。
  - **销售退货**：按已发未退数量校验，支持 `returnDate` 业务日期，按交付加权平均成本（无则标准成本）冲回库存与成本（借 1405 库存商品 / 贷 5001 主营业务成本）；启用检验的退货先入质检库存并生成退货检验批，检验批按业务日期选择有效计划版本并记录 `business_date`。
  - **贷项单**：按退货金额生成（借 6001 主营业务收入 / 贷 1122 应收账款），**优先核销原销售发票**；原发票不足或已清时可按 `allocations` 显式核销其他未清应收（记录 `sales_invoice_id` 与 `allocation_source`：`ORIGINAL_INVOICE`/`USER_SELECTED`），无应收可抵部分保留为未核销余额。
  - **回款折让、未分配收付款与退款**：收付款支持核销折让（收款借 6603 财务费用-现金折扣 / 贷 1122）、未分配金额（收款贷 2205 预收账款、付款借 1123 预付账款）；请求内重复往来明细返回 400 `DUPLICATE_SUBLEDGER_ITEM`；未分配余额可后续核销往来明细（`CASH_APPLICATION`）或多次部分退款/退回（生成 `RFD-` 与 `direction=REFUND` 单据、`refund_of_id` 关联原单，累计退款决定 `REFUNDED`/`APPLIED`，`CASH_REFUND` 凭证）。
- **质量管理闭环（v0.5.0 扩展）**：检验计划版本（同物料新版本、生效日期顺序、旧版本自动失效）、按**业务日期**（收货/完工/退货日期）选生效计划并记录检验批 `business_date`、抽样方案（FIXED / PERCENT 比例抽样）、接收数 Ac（允许不合格样本数）、结果复核要求、NCR 全流程（遏制 → 根因分析 → 纠正/预防措施 → 效果验证 → 关闭，含供应商与处置方式）、CAPA 与行动项（逾期提示、行动项全部完成并验证有效后才能关闭）。
- **生产**：按 BOM 领料、工序报工、完工入库（启用检验的产出先入质检库存）、生产订单成本对象。
- **MRP**：计划独立需求（PIR）、按日时间分桶净算、BOM 逐层展开、提前期倒排、批量策略（固定 > 最小 > 倍数 > 最大）、例外消息、firm/unfirm（已确认计划生产订单继续展开组件需求）、不可行建议不计入供应并保留缺口、建议转采购申请或生产订单、输入快照哈希与时间桶轨迹。
- **库存**：可用/质检/冻结三状态余额、平均成本、价值和盘盈/盘亏调整。
- **财务**：自动凭证、总账期间余额、科目明细与试算平衡、往来清账、成本中心与月结。

本地演示不包含用户登录，不应暴露到公网。系统使用单法人、单账簿、人民币；多币种、多账簿、固定资产、工资、批次/序列号仓储、审批流与法定报表未覆盖。

## 数据库

SQLite 是本地默认数据源。要连接 MySQL 8.0，复制 `.env.example` 为 `.env` 并填写 MySQL 参数，再设置 `DB_CLIENT=mysql`。业务逻辑使用统一数据库接口；两套初始化和迁移脚本由 `src/database/schema` 生成：

```powershell
npm run db:generate
```

## 验证

```powershell
npm test
npm run build
```

MySQL 8.0 集成测试（可选，需要事先准备名称包含 `test` 的空测试库，并配置 `DB_HOST/DB_NAME/DB_USER/DB_PASSWORD`）：

```powershell
$env:RUN_MYSQL_INTEGRATION = "1"
$env:DB_CLIENT = "mysql"
$env:DB_HOST = "127.0.0.1"
$env:DB_PORT = "3306"
$env:DB_NAME = "erp_agent_test"
$env:DB_USER = "root"
$env:DB_PASSWORD = "<本地测试口令>"
npm run test:mysql
```

**实机验证结果（v0.5.1，2026-12-31）**：已在本机 **MySQL 8.0.33** 上对专用测试库 `erp_agent_test` 执行，`mysql.integration.test.js` **1/1 通过（0 失败，0 跳过）**，覆盖 V001–V006 迁移与 V006 列/唯一索引、收货质检业务日期、MRP 时间桶、边界校验、并发重复采购发票/冻结审批/RFQ 授标/合同调用/现金核销/退款、信用敞口、贷项单原发票优先分配与退款关联；另验证真实 MySQL 从 V001 升级至 V006（保留种子数据）。详细环境与结果见 [`doc/prd/erp-complete/review-response.md`](doc/prd/erp-complete/review-response.md) 第七节。默认 `npm test` 中该测试仍按设计自动跳过（1 skipped），不能作为已验证依据。

产品需求、验收标准和接口设计见 [`doc/prd/mvp`](doc/prd/mvp)、[`doc/prd/fi-co`](doc/prd/fi-co)、[`doc/prd/qm`](doc/prd/qm)、[`doc/prd/mrp`](doc/prd/mrp)、[`doc/prd/procurement`](doc/prd/procurement) 与 [`doc/prd/v0.5.0`](doc/prd/v0.5.0)。v0.4.0 评审 14 项问题的修复范围与后续版本归属见 [`doc/prd/erp-complete/review-response.md`](doc/prd/erp-complete/review-response.md)。

## 业财一体化知识图谱

详见[ERP 业财一体化知识图谱与运行机制](doc/jpfx/ERP业财一体化知识图谱.html)：包含 FI 自动记账、CO 成本归集、应收应付与清账、采购付款、销售回款、生产订单、MRP 净算与 BOM 展开、月结对账。该图谱说明 MRP 等目标能力和当前 MVP 实际范围的区别。

面向完整 ERP 开发的[详细 PRD](doc/prd/erp-complete/prd.md)和[整体产品架构设计](doc/prd/erp-complete/architecture.md)进一步定义各模块功能逻辑、状态、接口、数据所有权、账务/库存影响、异常和验收条件；文档区分目标范围与 v0.4.0 当前实现。
