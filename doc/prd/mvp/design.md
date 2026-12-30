# ERP agent MVP 技术设计

## 运行结构

- Node.js 24 LTS 运行后端 API；React 19 + Vite 提供浏览器界面。
- SQLite 由 Node 内置 `node:sqlite` 访问；MySQL 8.0 由 `mysql2` 访问。两者通过 `src/backend/src/db.js` 暴露统一 `query/transaction` 接口，业务服务不判断方言。
- 表结构真源在 `src/database/schema/tables.js`，字典真源在 `dict-seed.js`。`node src/database/generate.js` 生成 SQLite/MySQL init、迁移、字典和演示 SQL。
- 默认地址：前端 `http://127.0.0.1:5173`，API `http://127.0.0.1:3001`。

## API

| 方法 | 路由 | 用途 |
|---|---|---|
| GET | `/api/health` | 服务/数据库健康检查 |
| GET/POST | `/api/masters/:name` | 查询/新增 items、customers、suppliers、warehouses、boms |
| GET/POST | `/api/orders/purchase` | 查询/创建采购订单 |
| POST | `/api/orders/purchase/:id/receive` | 采购订单全量收货 |
| GET/POST | `/api/orders/sales` | 查询/创建销售订单 |
| POST | `/api/orders/sales/:id/ship` | 销售订单全量发货并确认收入 |
| GET/POST | `/api/orders/production` | 查询/创建生产订单 |
| POST | `/api/orders/production/:id/issue` | BOM 全量领料 |
| POST | `/api/orders/production/:id/complete` | 全量完工入库 |
| GET/POST | `/api/inventory`、`/api/inventory/adjustments` | 查库存/盘盈盘亏 |
| GET | `/api/vouchers`、`/api/vouchers/:id` | 凭证列表与分录 |
| GET | `/api/dashboard` | 首页经营摘要 |

响应格式为 `{ code, data }`；错误为 `{ code, message, details }`。

## 状态与事务

- 采购/销售订单：`OPEN → COMPLETED`；该 MVP 每次执行整单剩余数量。
- 生产订单：`OPEN → IN_PROGRESS → COMPLETED`。
- 每个业务动作在同一事务内更新业务单据、库存余额/流水、会计事件、凭证和凭证行。
- 过账前检查会计期间和规则映射；订单状态与事件唯一约束防重复；出库前检查余额。
- 库存成本为移动加权平均；会计金额整数分，数量精度三位小数。

## 数据核心

字典、物料、客商、仓库、BOM、订单头/行、库存余额/流水、会计期间、科目映射、会计事件、凭证头/行均定义在 schema 中。凭证行保存来源类型/ID及物料、仓库维度，支持正向/反向追溯。

## 本地发布

1. 复制 `.env.example` 为 `.env`（默认 SQLite，无需数据库密码）。
2. 安装 backend/frontend 的 npm 依赖。
3. 生成 SQL：`npm run db:generate`。
4. 启动 API：`npm run dev:backend`。
5. 启动 UI：`npm run dev:frontend`。
6. 在本机打开 `http://127.0.0.1:5173`。
