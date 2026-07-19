/**
 * Central runtime configuration. Reads process.env once and freezes it.
 * Nothing else in the codebase should read process.env directly.
 */

function bool(v: string | undefined, dflt = false): boolean {
  if (v === undefined) return dflt;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

export const config = Object.freeze({
  port: Number(process.env.PORT ?? 3000),

  /** When set, use real Postgres (Supabase/Render). Otherwise embedded PGlite. */
  databaseUrl: process.env.DATABASE_URL || undefined,

  /** Shared secret for the sync trigger + webhook auth. */
  apiKey: process.env.API_KEY || 'dev-key',

  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY || undefined,
  },
  hubspot: {
    token: process.env.HUBSPOT_TOKEN || undefined,
  },
  google: {
    accessToken: process.env.GOOGLE_ACCESS_TOKEN || undefined,
    calendarId: process.env.GOOGLE_CALENDAR_ID || 'primary',
  },

  /** Force mock adapters even if credentials are present (used by tests). */
  forceMocks: bool(process.env.FORCE_MOCKS),
});

export type Config = typeof config;
