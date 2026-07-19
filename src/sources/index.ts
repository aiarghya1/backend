import type { Source } from '../core/types.js';
import { config } from '../config.js';
import { log } from '../core/logger.js';
import { createHubspotSource } from './hubspot.js';
import { createStripeSource } from './stripe.js';
import { createGoogleCalendarSource } from './googleCalendar.js';
import { createInvoicesSource } from './invoices.js';

/**
 * Build the full source set. Each source independently decides whether to use
 * its real API (credentials present) or seeded mock data, so the pipeline runs
 * end-to-end with any mix of configured/unconfigured sources.
 */
export function getSources(): Source[] {
  const sources = [
    createHubspotSource(),
    createStripeSource(),
    createGoogleCalendarSource(),
    createInvoicesSource(),
  ];

  log.info('sources.built', {
    hubspot: config.hubspot.token && !config.forceMocks ? 'real' : 'mock',
    stripe: config.stripe.secretKey && !config.forceMocks ? 'real' : 'mock',
    google_calendar: config.google.accessToken && !config.forceMocks ? 'real' : 'mock',
    invoices: 'mock',
  });

  return sources;
}
