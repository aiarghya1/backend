/**
 * Seed the database by running a full sync from all (mock or real) sources.
 * Equivalent to `npm run sync` but named for the "first fill" step of the
 * quickstart. Safe to re-run — idempotent writes mean no duplicates.
 */
import { getDb } from '../db/client.js';
import { migrate } from '../db/migrate.js';
import { getSources } from '../sources/index.js';
import { runSync } from '../sync/pipeline.js';
import { log } from '../core/logger.js';

const db = await getDb();
await migrate(db);
const results = await runSync(db, getSources());
const totalRows = results.reduce((s, r) => s + r.upserted + r.unchanged, 0);
log.info('seed.done', { sources: results.length, totalRows });
await db.close();
