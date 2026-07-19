# AI usage

I used **Claude Code (Opus 4.8)** as a pair-programmer to build this. Below is an honest account
of how the work was directed and reviewed, per the assignment's request.

## How I directed it

- **I made the architecture calls**, and the AI implemented them:
  - Node + TypeScript, Express, `pg` for Postgres.
  - **PGlite for local/tests, `pg`/Supabase for prod** behind one `Db` interface — so the project
    runs and is fully testable with zero external accounts, while running identical SQL in prod.
  - Mock sources behind the *same* `Source` interface as the real adapters, sharing the exact
    normalizers, so failure/idempotency logic is exercised deterministically.
  - **Allow-list, not exclusion-list**, enforced in `statusMap.ts` and again by a DB `CHECK`.
  - The **drift guard** as the concrete answer to "catch a second computation": a test that scans
    the source tree and fails if `SUM(amount_minor)` or the `'collected'` literal appears outside
    their single canonical files.

## How I reviewed the output

Rather than trust the code by reading it, I had it verified by running it:

- `npm run typecheck` + `npm run build` clean; the **compiled** `dist` build was smoke-tested
  (boot → migrate → sync → correct `/metrics/revenue/summary`).
- The four failure modes were each triggered and observed, not just asserted in prose:
  - stale cursor → automatic full backfill (`FAULT_HUBSPOT=stale`),
  - one source down + one garbage → other two still land (`FAULT_STRIPE=down FAULT_GOOGLE_CALENDAR=garbage`),
  - a sync re-run producing zero new rows (idempotency),
  - a webhook fired twice returning `duplicate`.
- The revenue allow-list was checked against hand-computed expected totals (the `disputed` charge
  correctly excluded), and summary vs. breakdown agreement checked across 40 random ranges.
- The drift guard was validated by **planting** a second `SUM(amount_minor)` and confirming the
  suite goes red, then removing it.

A couple of bugs the review caught and fixed mid-build: multi-statement schema needed PGlite's
`.exec()` (not `.query()`); a module-level timeout constant had to be read dynamically so tests
could override it; `schema.sql` had to be copied into `dist/` at build time; and mock timestamps
had to be anchored to midnight (not `Date.now()`) so idempotency was actually demonstrable.

## Conversation history

<!-- Paste your Claude conversation share link here before submitting. -->
Claude conversation share link: _<add link here>_
