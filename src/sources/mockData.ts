/**
 * Deterministic seed data in each source's NATIVE shape (not yet normalized).
 * These are the exact shapes the real HubSpot / Stripe / Google APIs return,
 * so the same normalizers handle both real and mock data.
 *
 * Data is anchored to a base date so a fresh checkout always has recent,
 * range-queryable records for the metrics endpoints.
 */

const DAY = 86_400_000;
// Anchor to midnight UTC today (NOT Date.now()) so seed data is STABLE across
// runs within a day. Stable timestamps => re-running a sync is a true no-op,
// which is what makes the idempotency guarantee demonstrable. Still recent, so
// the records fall inside the metrics endpoints' default "last 90 days" range.
const BASE = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`).getTime();

function daysAgo(n: number): Date {
  return new Date(BASE - n * DAY);
}

// --- HubSpot contacts (CRM) ------------------------------------------------
// Real shape: { id, properties: {...}, updatedAt }
export interface HubspotContact {
  id: string;
  properties: {
    firstname: string;
    lastname: string;
    email: string;
    lifecyclestage: string;
    createdate: string;
    lastmodifieddate: string;
  };
  updatedAt: string;
}

export function mockHubspotContacts(): HubspotContact[] {
  const people = [
    ['Ada', 'Lovelace', 'ada@example.com', 'customer'],
    ['Alan', 'Turing', 'alan@example.com', 'lead'],
    ['Grace', 'Hopper', 'grace@example.com', 'customer'],
    ['Katherine', 'Johnson', 'katherine@example.com', 'opportunity'],
  ];
  return people.map(([firstname, lastname, email, stage], i) => {
    const created = daysAgo(40 - i * 3).toISOString();
    const modified = daysAgo(5 - (i % 3)).toISOString();
    return {
      id: `contact_${i + 1}`,
      properties: {
        firstname: firstname!,
        lastname: lastname!,
        email: email!,
        lifecyclestage: stage!,
        createdate: created,
        lastmodifieddate: modified,
      },
      updatedAt: modified,
    };
  });
}

// --- Stripe charges (payments) ---------------------------------------------
// Real shape: { id, amount(cents), currency, status, created(unix secs), customer, refunded }
export interface StripeCharge {
  id: string;
  amount: number;
  currency: string;
  status: string; // succeeded | pending | failed
  created: number; // unix seconds
  customer: string | null;
  refunded: boolean;
}

export function mockStripeCharges(): StripeCharge[] {
  // A realistic spread of outcomes. Note the deliberately unexpected
  // "disputed" status at the end — it must NOT count as collected.
  const rows: Array<[number, string, number, boolean]> = [
    // amountCents, status, daysAgo, refunded
    [4200, 'succeeded', 30, false],
    [9900, 'succeeded', 24, false],
    [1500, 'pending', 20, false],
    [7300, 'succeeded', 18, false],
    [5000, 'failed', 15, false],
    [12000, 'succeeded', 12, false],
    [3300, 'succeeded', 9, true], // succeeded then refunded -> refunded
    [6600, 'succeeded', 4, false],
    [8800, 'disputed', 2, false], // <-- unknown vocab; allow-list keeps it out
  ];
  return rows.map(([amount, status, ago, refunded], i) => ({
    id: `ch_${1000 + i}`,
    amount,
    currency: 'usd',
    status,
    created: Math.floor(daysAgo(ago).getTime() / 1000),
    customer: `cus_${100 + (i % 4)}`,
    refunded,
  }));
}

// --- Google Calendar events ------------------------------------------------
// Real shape: { id, summary, status, start:{dateTime}, end:{dateTime}, updated, attendees }
export interface GoogleEvent {
  id: string;
  summary: string;
  status: string;
  start: { dateTime: string };
  end: { dateTime: string };
  updated: string;
  attendees?: Array<{ email: string }>;
}

export function mockGoogleEvents(): GoogleEvent[] {
  const titles = ['Onboarding call', 'Quarterly review', 'Demo', 'Support sync', 'Renewal chat'];
  return titles.map((summary, i) => {
    const start = daysAgo(20 - i * 3);
    const end = new Date(start.getTime() + 30 * 60_000);
    return {
      id: `evt_${i + 1}`,
      summary,
      status: i === 2 ? 'cancelled' : 'confirmed',
      start: { dateTime: start.toISOString() },
      end: { dateTime: end.toISOString() },
      updated: daysAgo(3 - (i % 2)).toISOString(),
      attendees: [{ email: 'ada@example.com' }],
    };
  });
}

// --- Invoices (a 2nd finance source, different status vocabulary) ----------
// Deliberately different field names AND status words from Stripe, to prove
// the metrics allow-list unifies vocabularies rather than hard-coding one.
export interface RawInvoice {
  invoice_id: string;
  total_cents: number;
  currency_code: string;
  state: string; // paid | completed | open | void | uncollectible | refunded
  issued_at: string;
  client: string;
}

export function mockInvoices(): RawInvoice[] {
  const rows: Array<[number, string, number]> = [
    [25000, 'paid', 28],
    [18000, 'completed', 21], // "completed" also means collected
    [9000, 'open', 14], // pending
    [40000, 'paid', 10],
    [12000, 'void', 6], // voided
    [7000, 'uncollectible', 3], // failed
  ];
  return rows.map(([total, state, ago], i) => ({
    invoice_id: `inv_${2000 + i}`,
    total_cents: total,
    currency_code: 'USD',
    state,
    issued_at: daysAgo(ago).toISOString(),
    client: `client_${i + 1}`,
  }));
}
