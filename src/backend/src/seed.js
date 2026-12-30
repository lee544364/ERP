import { closeDatabase, initializeDatabase } from './db.js';

try {
  await initializeDatabase();
  console.log('Database initialized with idempotent MVP demo data.');
} finally {
  await closeDatabase();
}
