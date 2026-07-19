import { StaleCursorError, SourceUnavailableError } from '../sync/errors.js';

interface HttpOpts {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  /** HTTP statuses that mean "cursor is stale" for this source (default 410). */
  staleStatuses?: number[];
}

/**
 * Fetch JSON with source-aware error mapping:
 *   - configured "stale" statuses (410 by default) -> StaleCursorError
 *     (so the pipeline falls back to a full backfill)
 *   - any other network/HTTP failure -> SourceUnavailableError
 *     (so the pipeline isolates this source and keeps the others going)
 */
export async function httpJson<T>(source: string, url: string, opts: HttpOpts = {}): Promise<T> {
  const stale = opts.staleStatuses ?? [410];
  let res: Response;
  try {
    res = await fetch(url, {
      method: opts.method ?? 'GET',
      headers: {
        'content-type': 'application/json',
        ...opts.headers,
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  } catch (err) {
    throw new SourceUnavailableError(source, `network error calling ${url}`, err);
  }

  if (stale.includes(res.status)) {
    throw new StaleCursorError(source, `${source} rejected cursor with HTTP ${res.status}`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new SourceUnavailableError(source, `HTTP ${res.status} from ${url}: ${text.slice(0, 200)}`);
  }
  return (await res.json()) as T;
}
