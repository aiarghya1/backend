import { StaleCursorError, SourceUnavailableError } from '../sync/errors.js';

/**
 * Deterministic fault injection for demos and tests. Set an env var to make a
 * source misbehave on its NEXT fetch, so the pipeline's failure handling is
 * observable without needing a real outage:
 *
 *   FAULT_<SOURCE>=stale    -> incremental fetch throws StaleCursorError (410-style)
 *   FAULT_<SOURCE>=down     -> any fetch throws SourceUnavailableError
 *   FAULT_<SOURCE>=garbage  -> fetch returns malformed data (normalizer will reject)
 *
 * e.g. FAULT_HUBSPOT=stale, FAULT_STRIPE=down, FAULT_GOOGLE_CALENDAR=garbage
 */
export type FaultKind = 'stale' | 'down' | 'garbage';

export function currentFault(source: string): FaultKind | undefined {
  const raw = process.env[`FAULT_${source.toUpperCase()}`];
  if (raw === 'stale' || raw === 'down' || raw === 'garbage') return raw;
  return undefined;
}

export function throwIfDown(source: string): void {
  if (currentFault(source) === 'down') {
    throw new SourceUnavailableError(source, `injected outage (FAULT_${source.toUpperCase()}=down)`);
  }
}

export function throwIfStale(source: string): void {
  if (currentFault(source) === 'stale') {
    throw new StaleCursorError(source, `injected stale cursor (FAULT_${source.toUpperCase()}=stale)`);
  }
}

export function wantsGarbage(source: string): boolean {
  return currentFault(source) === 'garbage';
}
