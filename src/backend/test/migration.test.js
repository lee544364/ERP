import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const temporaryDirectory = await mkdtemp(join(tmpdir(), 'erp-agent-migration-'));
process.env.DB_FILE = join(temporaryDirectory, 'upgrade.db');
const { db, initializeDatabase, closeDatabase } = await import('../src/db.js');

async function runSqlFile(path) {
  const sql = await readFile(resolve(path), 'utf8');
  for (const statement of sql.split(';').map((part) => part.trim()).filter(Boolean)) await db.query(statement);
}

test('V001 database upgrades to V002 without losing transactions and seeds FI/CO masters', async () => {
  try {
    await runSqlFile('../database/sqlite/migrations/V001__init.sql');
    await runSqlFile('../database/sqlite/seed-demo.sql');
    await db.query("INSERT INTO schema_migrations (version, applied_at) VALUES ('V001', '2026-12-30 00:00:00')");
    await initializeDatabase();

    const migrations = await db.query('SELECT version FROM schema_migrations ORDER BY version');
    assert.deepEqual(migrations.rows.map((row) => row.version), ['V001', 'V002']);
    const accounts = await db.query('SELECT COUNT(*) AS count FROM gl_accounts');
    assert.ok(Number(accounts.rows[0].count) >= 18);
    const balance = await db.query("SELECT debit_cents, credit_cents FROM account_period_balances WHERE account_code='1405' AND period_code='2026-12'");
    assert.equal(Number(balance.rows[0].debit_cents), 40000);
    assert.equal(Number(balance.rows[0].credit_cents), 0);
    const stock = await db.query('SELECT quantity FROM inventory_balances WHERE item_id=1 AND warehouse_id=1');
    assert.equal(Number(stock.rows[0].quantity), 50);
  } finally {
    await closeDatabase();
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

