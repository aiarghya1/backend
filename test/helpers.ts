import { newMemoryDb, type Db } from '../src/db/client.js';
import { migrate } from '../src/db/migrate.js';
import type { NormalizedRecord } from '../src/core/types.js';

/** A fresh, migrated, in-memory database for each test. */
export async function freshDb(): Promise<Db> {
  const db = await newMemoryDb();
  await migrate(db);
  return db;
}

/** Build a payment NormalizedRecord for revenue tests. */
export function payment(
  id: string,
  amountMinor: number,
  rawStatus: string,
  occurredAt: string,
  source = 'stripe',
): NormalizedRecord {
  return {
    source,
    recordType: 'payment',
    sourceId: id,
    occurredAt,
    data: { amount: amountMinor, status: rawStatus },
    transaction: { amountMinor, currency: 'usd', rawStatus, customer: 'cus_test' },
  };
}
