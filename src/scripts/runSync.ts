/**
 * CLI entrypoint for a sync pass — the same code the POST /sync endpoint runs.
 *
 *   npm run sync                 # normal run
 *   FAULT_STRIPE=down npm run sync
 *   FAULT_HUBSPOT=stale npm run sync
 */
import { getDb } from '../db/client.js';
import { migrate } from '../db/migrate.js';
import { getSources } from '../sources/index.js';
import { runSync } from '../sync/pipeline.js';

const db = await getDb();
await migrate(db);
const results = await runSync(db, getSources());
// eslint-disable-next-line no-console
console.table(
  results.map((r) => ({
    source: r.source,
    status: r.status,
    mode: r.mode,
    fellBack: r.fellBack,
    fetched: r.fetched,
    upserted: r.upserted,
    unchanged: r.unchanged,
    error: r.error ?? '',
  })),
);
await db.close();
