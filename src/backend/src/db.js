import 'dotenv/config';
import { DatabaseSync } from 'node:sqlite';
import mysql from 'mysql2/promise';
import { mkdir, readFile } from 'node:fs/promises';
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

async function executeScript(path) {
  const sql = await readFile(path, 'utf8');
  const statements = sql.split(';').map((statement) => statement.trim()).filter(Boolean);
  for (const statement of statements) await db.query(statement);
}

export async function initializeDatabase() {
  let initialized = false;
  try {
    const result = await db.query('SELECT version FROM schema_migrations LIMIT 1');
    initialized = result.rows.length > 0;
  } catch (error) {
    const missingTable = client === 'sqlite'
      ? String(error.message).includes('no such table')
      : error.code === 'ER_NO_SUCH_TABLE';
    if (!missingTable) throw error;
  }
  if (!initialized) await executeScript(join(projectRoot, 'src/database', client, 'init.sql'));
  const seeded = await db.query('SELECT COUNT(*) AS count FROM items');
  if (Number(seeded.rows[0]?.count ?? 0) === 0) await executeScript(join(projectRoot, 'src/database', client, 'seed-demo.sql'));
}

export async function closeDatabase() {
  if (sqliteConnection) sqliteConnection.close();
  if (mysqlPool) await mysqlPool.end();
}
