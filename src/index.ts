import { config } from './config.js';
import { log } from './core/logger.js';
import { getDb } from './db/client.js';
import { migrate } from './db/migrate.js';
import { buildServer } from './http/server.js';

async function main(): Promise<void> {
  const db = await getDb();
  await migrate(db); // idempotent; keeps prod schema in sync on boot
  const app = buildServer(db);
  app.listen(config.port, () => {
    log.info('server.listening', { port: config.port, db: db.kind });
  });
}

main().catch((err) => {
  log.error('server.fatal', { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
