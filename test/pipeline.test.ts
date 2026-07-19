import { describe, it, expect } from 'vitest';
import { freshDb } from './helpers.js';
import type { FetchResult, Source } from '../src/core/types.js';
import { runSync } from '../src/sync/pipeline.js';
import { StaleCursorError, SourceUnavailableError } from '../src/sync/errors.js';

/** A controllable fake source for pipeline behaviour tests. */
function fakeSource(name: string, opts: {
  incremental?: () => Promise<FetchResult>;
  full?: () => Promise<FetchResult>;
} = {}): Source {
  const ok = async (): Promise<FetchResult> => ({
    records: [
      {
        source: name,
        recordType: 'contact',
        sourceId: `${name}_1`,
        occurredAt: '2026-01-01T00:00:00Z',
        data: { hello: name },
      },
    ],
    nextCursor: '2026-01-01T00:00:00Z',
  });
  return {
    name,
    recordType: 'contact',
    fetchIncremental: opts.incremental ?? ok,
    fetchFull: opts.full ?? ok,
  };
}

describe('pipeline resilience', () => {
  it('one source failing does not stop the others', async () => {
    const db = await freshDb();
    const sources = [
      fakeSource('good_a'),
      fakeSource('down', {
        full: async () => {
          throw new SourceUnavailableError('down', 'boom');
        },
      }),
      fakeSource('good_b'),
    ];

    const results = await runSync(db, sources);
    const byName = Object.fromEntries(results.map((r) => [r.source, r]));

    expect(byName.good_a!.status).toBe('success');
    expect(byName.good_b!.status).toBe('success');
    expect(byName.down!.status).toBe('failed');
    // The two healthy sources still landed their rows.
    const rows = await db.query<{ n: string }>('SELECT COUNT(*) AS n FROM sync_records');
    expect(Number(rows.rows[0]!.n)).toBe(2);
  });

  it('a hung source is timed out, not allowed to wedge the run', async () => {
    process.env.SOURCE_TIMEOUT_MS = '50';
    const db = await freshDb();
    const results = await runSync(db, [
      fakeSource('slow', { full: () => new Promise<FetchResult>(() => {}) }), // never resolves
      fakeSource('fast'),
    ]);
    const byName = Object.fromEntries(results.map((r) => [r.source, r]));
    expect(byName.slow!.status).toBe('failed');
    expect(byName.slow!.error).toMatch(/timed out/);
    expect(byName.fast!.status).toBe('success');
    delete process.env.SOURCE_TIMEOUT_MS;
  });
});

describe('stale cursor fallback', () => {
  it('falls back to a full backfill when the incremental cursor is stale', async () => {
    const db = await freshDb();
    let fullCalled = false;

    const src = fakeSource('crm', {
      incremental: async () => {
        throw new StaleCursorError('crm', '410 gone');
      },
      full: async () => {
        fullCalled = true;
        return {
          records: [
            { source: 'crm', recordType: 'contact', sourceId: 'a', occurredAt: '2026-01-01T00:00:00Z', data: {} },
            { source: 'crm', recordType: 'contact', sourceId: 'b', occurredAt: '2026-01-02T00:00:00Z', data: {} },
          ],
          nextCursor: '2026-01-02T00:00:00Z',
        };
      },
    });

    // Seed a cursor so the first attempt is incremental.
    await db.query(`INSERT INTO sync_cursors (source, cursor) VALUES ('crm', 'old-cursor')`);

    const [result] = await runSync(db, [src]);
    expect(fullCalled).toBe(true);
    expect(result!.status).toBe('success');
    expect(result!.mode).toBe('full');
    expect(result!.fellBack).toBe(true);
    expect(result!.upserted).toBe(2);
  });
});
