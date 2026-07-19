/**
 * Raised when an incremental cursor is no longer valid (e.g. HTTP 410 Gone,
 * expired sync token, "cursor too old"). The pipeline catches this, clears the
 * stored cursor, and does a full backfill instead of losing data or crashing.
 */
export class StaleCursorError extends Error {
  constructor(
    public readonly source: string,
    message: string,
  ) {
    super(message);
    this.name = 'StaleCursorError';
  }
}

/**
 * Raised when a source is unreachable or returns garbage. The pipeline records
 * the failure for that one source and moves on — the other sources still land.
 */
export class SourceUnavailableError extends Error {
  constructor(
    public readonly source: string,
    message: string,
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'SourceUnavailableError';
  }
}
