import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { Db } from './client.js';
import { getDb } from './client.js';
import { log } from '../core/logger.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Apply the schema. Idempotent — safe to call on every boot. */
export async function migrate(db: Db): Promise<void> {
  const sql = readFileSync(join(__dirname, 'schema.sql'), 'utf8');
  await db.exec(sql);
  log.info('db.migrated', { kind: db.kind });
}

// Allow `npm run migrate` as a standalone entrypoint.
if (import.meta.url === `file://${process.argv[1]}`) {
  const db = await getDb();
  await migrate(db);
  await db.close();
}
