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

test('V001 database upgrades to latest schema without losing transactions and seeds FI/CO, QM, MRP and review fixes', async () => {
  try {
    await runSqlFile('../database/sqlite/migrations/V001__init.sql');
    await runSqlFile('../database/sqlite/seed-demo.sql');
    await db.query("INSERT INTO schema_migrations (version, applied_at) VALUES ('V001', '2026-12-30 00:00:00')");
    await initializeDatabase();

    const migrations = await db.query('SELECT version FROM schema_migrations ORDER BY version');
    assert.deepEqual(migrations.rows.map((row) => row.version), ['V001', 'V002', 'V003', 'V004']);
    const accounts = await db.query('SELECT COUNT(*) AS count FROM gl_accounts');
    assert.ok(Number(accounts.rows[0].count) >= 19);
    const balance = await db.query("SELECT debit_cents, credit_cents FROM account_period_balances WHERE account_code='1405' AND period_code='2026-12'");
    assert.equal(Number(balance.rows[0].debit_cents), 40000);
    assert.equal(Number(balance.rows[0].credit_cents), 0);
    const stock = await db.query('SELECT quantity, quality_quantity, blocked_quantity FROM inventory_balances WHERE item_id=1 AND warehouse_id=1');
    assert.equal(Number(stock.rows[0].quantity), 50);
    assert.equal(Number(stock.rows[0].quality_quantity), 0);
    assert.equal(Number(stock.rows[0].blocked_quantity), 0);
    const item = await db.query("SELECT procurement_type, lead_time_days, inspection_required FROM items WHERE code='FG-UNIT'");
    assert.equal(item.rows[0].procurement_type, 'MAKE');
    assert.equal(Number(item.rows[0].lead_time_days), 1);
    const tables = await db.query("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('inspection_lots','mrp_runs','mrp_proposals','purchase_requisitions') ORDER BY name");
    assert.equal(tables.rows.length, 4);
    const scrapMapping = await db.query("SELECT COUNT(*) AS count FROM account_mappings WHERE event_type='QUALITY_SCRAP'");
    assert.equal(Number(scrapMapping.rows[0].count), 2);
    const salesColumns = (await db.query('PRAGMA table_info(sales_order_lines)')).rows.map((row) => row.name);
    assert.ok(salesColumns.includes('requested_date'));
    assert.ok(salesColumns.includes('confirmed_date'));
    const resultColumns = (await db.query('PRAGMA table_info(inspection_results)')).rows.map((row) => row.name);
    assert.ok(resultColumns.includes('sample_no'));
    const proposalColumns = (await db.query('PRAGMA table_info(mrp_proposals)')).rows.map((row) => row.name);
    assert.ok(proposalColumns.includes('feasible_flag'));
  } finally {
    await closeDatabase();
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});
