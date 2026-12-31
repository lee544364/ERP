import 'dotenv/config';
import { DatabaseSync } from 'node:sqlite';
import mysql from 'mysql2/promise';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const projectRoot = resolve(backendRoot, '../..');
const client = process.env.DB_CLIENT ?? 'sqlite';
if (!['sqlite', 'mysql'].includes(client)) throw new Error('DB_CLIENT must be sqlite or mysql');

let sqliteConnection;
let mysqlPool;
const databasePath = resolve(projectRoot, process.env.DB_FILE ?? './data/mdm.db');
if (client === 'sqlite') {
  await mkdir(dirname(databasePath), { recursive: true });
  sqliteConnection = new DatabaseSync(databasePath, { enableForeignKeyConstraints: true });
  sqliteConnection.exec('PRAGMA foreign_keys = ON');
} else {
  mysqlPool = mysql.createPool({
    host: process.env.DB_HOST ?? 'localhost',
    port: Number(process.env.DB_PORT ?? 3306),
    database: process.env.DB_NAME ?? 'erp_agent',
    user: process.env.DB_USER ?? 'root',
    password: process.env.DB_PASSWORD ?? '',
    charset: 'utf8mb4',
    timezone: 'Z',
    // Return DATE/DATETIME as strings so MySQL behaves like SQLite text values across the app.
    dateStrings: true,
    waitForConnections: true,
    connectionLimit: 10,
  });
}

let sqliteTransactionTail = Promise.resolve();

async function queryOn(connection, sql, parameters = []) {
  if (client === 'sqlite') {
    const statement = connection.prepare(sql);
    const operation = sql.trimStart().split(/\s+/, 1)[0].toUpperCase();
    if (['SELECT', 'PRAGMA', 'WITH', 'EXPLAIN'].includes(operation)) {
      const rows = statement.all(...parameters);
      return { rows, insertId: null, affectedRows: rows.length };
    }
    const result = statement.run(...parameters);
    return { rows: [], insertId: Number(result.lastInsertRowid), affectedRows: Number(result.changes) };
  }
  const [result] = await connection.execute(sql, parameters);
  if (Array.isArray(result)) return { rows: result, insertId: null, affectedRows: result.length };
  return { rows: [], insertId: Number(result.insertId ?? 0), affectedRows: Number(result.affectedRows ?? 0) };
}

export const db = {
  async query(sql, parameters = []) {
    if (client === 'sqlite') {
      await sqliteTransactionTail;
      return queryOn(sqliteConnection, sql, parameters);
    }
    return queryOn(mysqlPool, sql, parameters);
  },
  async transaction(work) {
    if (client === 'sqlite') {
      const previous = sqliteTransactionTail;
      let release;
      sqliteTransactionTail = new Promise((resolveLock) => { release = resolveLock; });
      await previous;
      sqliteConnection.exec('BEGIN IMMEDIATE');
      const tx = { query: (sql, parameters = []) => queryOn(sqliteConnection, sql, parameters) };
      try {
        const value = await work(tx);
        sqliteConnection.exec('COMMIT');
        return value;
      } catch (error) {
        sqliteConnection.exec('ROLLBACK');
        throw error;
      } finally {
        release();
      }
    }
    const connection = await mysqlPool.getConnection();
    try {
      await connection.beginTransaction();
      const tx = { query: (sql, parameters = []) => queryOn(connection, sql, parameters) };
      const value = await work(tx);
      await connection.commit();
      return value;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  },
};

export const dbClient = client;
// MySQL uses InnoDB row locks (`FOR UPDATE`) to serialize conflicting business attempts;
// SQLite already serializes write transactions through `BEGIN IMMEDIATE` and its queue.
export const lockClause = () => (client === 'mysql' ? ' FOR UPDATE' : '');

async function executeScript(path, executor = db) {
  const sql = await readFile(path, 'utf8');
  const statements = sql.split(';').map((statement) => statement.trim()).filter(Boolean);
  for (const statement of statements) await executor.query(statement);
}

async function applyPendingMigrations() {
  const migrationDirectory = join(projectRoot, 'src/database', client, 'migrations');
  const migrations = (await readdir(migrationDirectory)).filter((name) => /^V\d+__.*\.sql$/.test(name)).sort();
  const applied = await db.query('SELECT version FROM schema_migrations');
  const appliedVersions = new Set(applied.rows.map((row) => row.version));
  for (const fileName of migrations) {
    const version = fileName.match(/^V\d+/)[0];
    if (appliedVersions.has(version)) continue;
    await executeScript(join(migrationDirectory, fileName));
    if (!['V001', 'V002', 'V003', 'V004', 'V005', 'V006', 'V007', 'V008', 'V009', 'V010', 'V011'].includes(version)) {
      await db.query('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [version, new Date().toISOString().slice(0, 19).replace('T', ' ')]);
    }
  }
}

async function seedCurrentConfiguration() {
  await executeScript(join(projectRoot, 'src/database', client, 'seed-config.sql'));
}

async function backfillAccountingLedger() {
  const existing = await db.query('SELECT COUNT(*) AS count FROM account_period_balances');
  if (Number(existing.rows[0]?.count ?? 0) > 0) return;
  const lines = await db.query(`SELECT vl.account_code, v.voucher_date, SUM(vl.debit_cents) AS debit_cents, SUM(vl.credit_cents) AS credit_cents
    FROM voucher_lines vl JOIN vouchers v ON v.id=vl.voucher_id WHERE v.status='POSTED' GROUP BY vl.account_code, v.voucher_date`);
  for (const row of lines.rows) {
    const period = String(row.voucher_date).slice(0, 7);
    const debit = Number(row.debit_cents ?? 0);
    const credit = Number(row.credit_cents ?? 0);
    const normal = await db.query('SELECT normal_balance FROM gl_accounts WHERE account_code=?', [row.account_code]);
    const closing = (normal.rows[0]?.normal_balance === 'CREDIT' ? credit - debit : debit - credit);
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    await db.query('INSERT INTO account_period_balances (account_code, period_code, debit_cents, credit_cents, closing_balance_cents, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [row.account_code, period, debit, credit, closing, now, now]);
  }
}

async function backfillProductionCosts() {
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
  await db.query(`INSERT INTO production_order_costs (production_order_id, actual_material_cents, receipt_value_cents, settlement_status, updated_at)
    SELECT p.id, p.issued_cost_cents, CASE WHEN p.status='COMPLETED' THEN ROUND(i.standard_cost_cents*p.completed_quantity) ELSE 0 END,
    CASE WHEN p.status='COMPLETED' THEN 'OPEN' ELSE 'OPEN' END, ? FROM production_orders p JOIN items i ON i.id=p.output_item_id
    WHERE NOT EXISTS (SELECT 1 FROM production_order_costs c WHERE c.production_order_id=p.id)`, [now]);
}

export async function initializeDatabase() {
  let initialized = false;
  try {
    await db.query('SELECT version FROM schema_migrations LIMIT 1');
    initialized = true;
  } catch (error) {
    const missingTable = client === 'sqlite'
      ? String(error.message).includes('no such table')
      : error.code === 'ER_NO_SUCH_TABLE';
    if (!missingTable) throw error;
  }
  if (!initialized) await executeScript(join(projectRoot, 'src/database', client, 'init.sql'));
  else await applyPendingMigrations();
  await seedCurrentConfiguration();
  const seeded = await db.query('SELECT COUNT(*) AS count FROM items');
  if (Number(seeded.rows[0]?.count ?? 0) === 0) await executeScript(join(projectRoot, 'src/database', client, 'seed-demo.sql'));
  await backfillProductionCosts();
  await backfillAccountingLedger();
}

export async function closeDatabase() {
  if (sqliteConnection) sqliteConnection.close();
  if (mysqlPool) await mysqlPool.end();
}
