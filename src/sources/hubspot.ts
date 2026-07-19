import type { FetchResult, NormalizedRecord, Source } from '../core/types.js';
import { config } from '../config.js';
import { httpJson } from './http.js';
import { throwIfDown, throwIfStale, wantsGarbage } from './faults.js';
import { mockHubspotContacts, type HubspotContact } from './mockData.js';

const NAME = 'hubspot';

/** HubSpot contact (native shape) -> normalized record. */
export function normalizeHubspotContact(c: HubspotContact): NormalizedRecord {
  if (!c || !c.id || !c.properties) {
    throw new Error(`hubspot: malformed contact ${JSON.stringify(c)?.slice(0, 120)}`);
  }
  const p = c.properties;
  return {
    source: NAME,
    recordType: 'contact',
    sourceId: c.id,
    occurredAt: c.updatedAt ?? p.lastmodifieddate ?? null,
    data: {
      firstName: p.firstname ?? null,
      lastName: p.lastname ?? null,
      email: p.email ?? null,
      lifecycleStage: p.lifecyclestage ?? null,
      createdAt: p.createdate ?? null,
      updatedAt: p.lastmodifieddate ?? null,
    },
  };
}

async function fetchAllReal(sinceIso: string | null): Promise<HubspotContact[]> {
  // HubSpot Search API: filter by lastmodifieddate for incremental pulls.
  const token = config.hubspot.token!;
  const filters = sinceIso
    ? [{ propertyName: 'lastmodifieddate', operator: 'GTE', value: `${new Date(sinceIso).getTime()}` }]
    : [];
  const body = {
    filterGroups: filters.length ? [{ filters }] : [],
    properties: ['firstname', 'lastname', 'email', 'lifecyclestage', 'createdate', 'lastmodifieddate'],
    sorts: [{ propertyName: 'lastmodifieddate', direction: 'ASCENDING' }],
    limit: 100,
  };
  const res = await httpJson<{ results: HubspotContact[] }>(
    NAME,
    'https://api.hubapi.com/crm/v3/objects/contacts/search',
    { method: 'POST', headers: { authorization: `Bearer ${token}` }, body, staleStatuses: [410] },
  );
  return res.results ?? [];
}

/** Turn a set of native contacts into a FetchResult (incremental filter + cursor). */
function toResult(contacts: HubspotContact[], sinceIso: string | null): FetchResult {
  const filtered = sinceIso
    ? contacts.filter((c) => new Date(c.updatedAt).getTime() > new Date(sinceIso).getTime())
    : contacts;
  const records = filtered.map(normalizeHubspotContact);
  const nextCursor = maxUpdated(contacts) ?? sinceIso;
  return { records, nextCursor };
}

function maxUpdated(contacts: HubspotContact[]): string | null {
  let max: number | null = null;
  for (const c of contacts) {
    const t = new Date(c.updatedAt).getTime();
    if (max === null || t > max) max = t;
  }
  return max === null ? null : new Date(max).toISOString();
}

export function createHubspotSource(): Source {
  const useReal = !!config.hubspot.token && !config.forceMocks;

  return {
    name: NAME,
    recordType: 'contact',

    async fetchIncremental(cursor: string): Promise<FetchResult> {
      throwIfDown(NAME);
      throwIfStale(NAME);
      const contacts = useReal ? await fetchAllReal(cursor) : injectGarbage(mockHubspotContacts());
      return toResult(contacts, cursor);
    },

    async fetchFull(): Promise<FetchResult> {
      throwIfDown(NAME);
      const contacts = useReal ? await fetchAllReal(null) : injectGarbage(mockHubspotContacts());
      return toResult(contacts, null);
    },
  };
}

/**
 * In garbage mode, append a malformed record carrying a fresh timestamp so it
 * survives the incremental filter and reaches the normalizer, which rejects it.
 */
function injectGarbage(contacts: HubspotContact[]): HubspotContact[] {
  if (!wantsGarbage(NAME)) return contacts;
  // @ts-expect-error deliberately malformed to exercise the failure path
  const bad: HubspotContact = { id: null, properties: null, updatedAt: new Date().toISOString() };
  return [...contacts, bad];
}
