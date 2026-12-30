# ERP agent MVP

**当前版本：v0.2.0（本地演示）**

ERP agent 是一个本地演示用业财一体化 MVP，覆盖基本主数据、采购收货、销售发货、BOM 生产、库存管理与自动财务记账。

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

## MVP 范围

- **主数据**：物料、客户、供应商、仓库、BOM。
- **采购**：创建订单并全量收货入库，生成库存/暂估应付凭证。
- **销售**：创建订单并全量发货，同时生成销售成本和应收/收入凭证。
- **生产**：按 BOM 全量领料、全量完工入库，按移动加权平均材料成本核算。
- **库存**：余额、平均成本、价值和盘盈/盘亏调整。
- **财务**：自动凭证、借贷平衡、来源事件查询。

本地演示不包含用户登录，不应暴露到公网。MVP 使用单法人、单账簿、人民币、整单执行，不包含部分收发货、退货、发票税额、收付款和复杂生产成本分摊。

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

产品需求、验收标准和接口设计见 [`doc/prd/mvp`](doc/prd/mvp)。
