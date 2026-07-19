import { createHash } from 'node:crypto';

/**
 * Stable content hash of a record's normalized payload. Used to skip no-op
 * updates and to make webhook re-delivery a true no-op.
 *
 * Keys are sorted recursively so that `{a:1,b:2}` and `{b:2,a:1}` hash the
 * same — JSON key order must never change the hash.
 */
export function contentHash(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}
