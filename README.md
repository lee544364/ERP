# ERP agent MVP

**当前版本：v0.4.1（待验收）**

ERP agent 是一个本地演示用业财一体化 ERP，覆盖主数据、采购与采购申请、销售、生产、质量管理（QM）、MRP 计划、库存管理与自动财务记账（FI/CO 与月结）。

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

## 功能范围（v0.4.1）

- **主数据**：物料（含采购类型、提前期、安全库存、批量策略与检验标识）、客户、供应商、仓库、BOM（重复组件与循环校验）。
- **采购**：采购订单、分批收货（启用检验的物料先入质检库存）、供应商发票与应付开放项目。
- **采购申请**：手工请购与 MRP 建议来源，整单转采购订单。
- **销售**：分批交货（仅可用库存可发货）、订单行要求/确认交货日、销售发票与应收开放项目。
- **生产**：按 BOM 领料、工序报工、完工入库（启用检验的产出先入质检库存）、生产订单成本对象。
- **质量管理**：检验计划与特性、收货/完工检验批、按样本编号录入测量值与复测、样本齐全后使用决策（接受→可用 / 拒收→冻结+NCR / 报废→扣减库存并过账 5303/1405）、不合格报告。
- **MRP**：计划独立需求（PIR）、按日时间分桶净算、BOM 逐层展开、提前期倒排、批量策略（固定 > 最小 > 倍数 > 最大）、例外消息、firm/unfirm（已确认计划生产订单继续展开组件需求）、不可行建议不计入供应并保留缺口、建议转采购申请或生产订单、输入快照哈希与时间桶轨迹。
- **库存**：可用/质检/冻结三状态余额、平均成本、价值和盘盈/盘亏调整。
- **财务**：自动凭证、总账期间余额、科目明细与试算平衡、往来清账、成本中心与月结。

本地演示不包含用户登录，不应暴露到公网。系统使用单法人、单账簿、人民币；税务、信用控制、批次/序列号、审批流与法定报表未覆盖。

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
npm run test:mysql
```

本次环境未安装 MySQL，MySQL 实机执行结果待补充验收；未启用时该测试自动跳过。

产品需求、验收标准和接口设计见 [`doc/prd/mvp`](doc/prd/mvp)、[`doc/prd/fi-co`](doc/prd/fi-co)、[`doc/prd/qm`](doc/prd/qm)、[`doc/prd/mrp`](doc/prd/mrp) 与 [`doc/prd/procurement`](doc/prd/procurement)。v0.4.0 评审 14 项问题的修复范围与后续版本归属见 [`doc/prd/erp-complete/review-response.md`](doc/prd/erp-complete/review-response.md)。

## 业财一体化知识图谱

详见[ERP 业财一体化知识图谱与运行机制](doc/jpfx/ERP业财一体化知识图谱.html)：包含 FI 自动记账、CO 成本归集、应收应付与清账、采购付款、销售回款、生产订单、MRP 净算与 BOM 展开、月结对账。该图谱说明 MRP 等目标能力和当前 MVP 实际范围的区别。

面向完整 ERP 开发的[详细 PRD](doc/prd/erp-complete/prd.md)和[整体产品架构设计](doc/prd/erp-complete/architecture.md)进一步定义各模块功能逻辑、状态、接口、数据所有权、账务/库存影响、异常和验收条件；文档区分目标范围与 v0.4.0 当前实现。
