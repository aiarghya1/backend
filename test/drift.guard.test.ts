import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Structural guard against a SECOND, divergent way of computing the same metric.
 *
 * The assignment asks: "if someone later adds a second, slightly different way
 * of computing this number somewhere else, something would actually catch it."
 * This is that something. It fails the build if:
 *
 *   1. `SUM(amount_minor)` appears anywhere in src/ except revenue.ts — i.e.
 *      a second revenue summation has been introduced.
 *   2. The literal 'collected' status appears in any .ts under src/ except the
 *      canonical statusMap.ts — i.e. someone hard-coded the collected status
 *      instead of going through the single allow-list.
 */

const SRC = join(import.meta.dirname, '..', 'src');

/** Strip // line and block comments so the guard scans CODE, not prose. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...tsFiles(full));
    else if (entry.endsWith('.ts')) out.push(full);
  }
  return out;
}

const files = tsFiles(SRC);

describe('metric drift guard', () => {
  it('there is exactly ONE revenue summation, and it lives in revenue.ts', () => {
    const offenders = files.filter(
      (f) => /SUM\(\s*amount_minor\s*\)/i.test(stripComments(readFileSync(f, 'utf8'))) && !f.endsWith('metrics/revenue.ts'),
    );
    expect(
      offenders,
      `A second SUM(amount_minor) was added outside metrics/revenue.ts. ` +
        `Route all "collected revenue" through collectedRevenue():\n${offenders.join('\n')}`,
    ).toEqual([]);
  });

  it("the literal 'collected' status is defined only in statusMap.ts", () => {
    const offenders = files.filter(
      (f) => /['"]collected['"]/.test(stripComments(readFileSync(f, 'utf8'))) && !f.endsWith('metrics/statusMap.ts'),
    );
    expect(
      offenders,
      `The 'collected' status literal leaked outside statusMap.ts. ` +
        `Classify via toCanonicalStatus()/isCollected() instead:\n${offenders.join('\n')}`,
    ).toEqual([]);
  });
});
