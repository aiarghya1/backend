import type { FetchResult, NormalizedRecord, Source } from '../core/types.js';
import { config } from '../config.js';
import { httpJson } from './http.js';
import { throwIfDown, throwIfStale, wantsGarbage } from './faults.js';
import { mockGoogleEvents, type GoogleEvent } from './mockData.js';

const NAME = 'google_calendar';

/** Google Calendar event (native shape) -> normalized record. */
export function normalizeGoogleEvent(e: GoogleEvent): NormalizedRecord {
  if (!e || !e.id || !e.start) {
    throw new Error(`google_calendar: malformed event ${JSON.stringify(e)?.slice(0, 120)}`);
  }
  return {
    source: NAME,
    recordType: 'event',
    sourceId: e.id,
    occurredAt: e.start.dateTime ?? null,
    data: {
      title: e.summary ?? null,
      status: e.status ?? null,
      startsAt: e.start?.dateTime ?? null,
      endsAt: e.end?.dateTime ?? null,
      updatedAt: e.updated ?? null,
      attendees: (e.attendees ?? []).map((a) => a.email),
    },
  };
}

async function fetchReal(syncToken: string | null): Promise<{ items: GoogleEvent[]; nextSyncToken: string | null }> {
  // Google Calendar uses opaque syncTokens; a stale one returns HTTP 410,
  // which httpJson maps to StaleCursorError -> full backfill.
  const token = config.google.accessToken!;
  const calId = encodeURIComponent(config.google.calendarId);
  const params = new URLSearchParams({ singleEvents: 'true', maxResults: '250' });
  if (syncToken) params.set('syncToken', syncToken);
  else params.set('timeMin', new Date(Date.now() - 90 * 86_400_000).toISOString());

  const res = await httpJson<{ items?: GoogleEvent[]; nextSyncToken?: string }>(
    NAME,
    `https://www.googleapis.com/calendar/v3/calendars/${calId}/events?${params.toString()}`,
    { headers: { authorization: `Bearer ${token}` }, staleStatuses: [410] },
  );
  return { items: res.items ?? [], nextSyncToken: res.nextSyncToken ?? null };
}

function toResult(events: GoogleEvent[], sinceIso: string | null, nextToken: string | null): FetchResult {
  const filtered = sinceIso
    ? events.filter((e) => new Date(e.updated).getTime() > new Date(sinceIso).getTime())
    : events;
  const records = filtered.map(normalizeGoogleEvent);
  const cursor = nextToken ?? maxUpdated(events) ?? sinceIso;
  return { records, nextCursor: cursor };
}

function maxUpdated(events: GoogleEvent[]): string | null {
  let max: number | null = null;
  for (const e of events) {
    const t = new Date(e.updated).getTime();
    if (max === null || t > max) max = t;
  }
  return max === null ? null : new Date(max).toISOString();
}

export function createGoogleCalendarSource(): Source {
  const useReal = !!config.google.accessToken && !config.forceMocks;

  return {
    name: NAME,
    recordType: 'event',

    async fetchIncremental(cursor: string): Promise<FetchResult> {
      throwIfDown(NAME);
      throwIfStale(NAME);
      if (useReal) {
        const { items, nextSyncToken } = await fetchReal(cursor);
        return toResult(items, cursor, nextSyncToken);
      }
      return toResult(injectGarbage(mockGoogleEvents()), cursor, null);
    },

    async fetchFull(): Promise<FetchResult> {
      throwIfDown(NAME);
      if (useReal) {
        const { items, nextSyncToken } = await fetchReal(null);
        return toResult(items, null, nextSyncToken);
      }
      return toResult(injectGarbage(mockGoogleEvents()), null, null);
    },
  };
}

function injectGarbage(events: GoogleEvent[]): GoogleEvent[] {
  if (!wantsGarbage(NAME)) return events;
  // Fresh `updated` so it passes the incremental filter and hits the normalizer.
  // @ts-expect-error deliberately malformed to exercise the failure path
  const bad: GoogleEvent = { id: null, start: null, updated: new Date().toISOString() };
  return [...events, bad];
}
