> **Historical handover — superseded.** Retained for context and existing links. Use the [current canonical reference](canonical-title-foundation.md), [dependency inventory](canonical-title-dependencies.md), and [roadmap](../ROADMAP.md) for remaining work. Do not execute this historical prompt as a new task.

# Historical Gemini handoff for the canonical titles assessment

This handoff records the pre-implementation assignment. See the [current rollout status](canonical-title-foundation.md) and [assessment results](canonical-title-assessment-results.md).

Work in `c-kendrick/media-room`. Read [AGENTS.md](../../AGENTS.md), the [canonical titles ADR](canonical-title-foundation.md), the [dependency inventory](canonical-title-dependencies.md), [assessment #261](https://github.com/c-kendrick/media-room/issues/261), and [rollout #248](https://github.com/c-kendrick/media-room/issues/248). This handoff branch is a reference. Start implementation from current `origin/main` in a fresh branch.

Deliver two updates. Finish and hand off the **primary update** first in its own draft PR. Start the **secondary update** on a separate branch and keep its changes out of the primary PR. If it depends on the primary PR while that PR is still open, stack the secondary draft on it and document that dependency. Kit merges manually.

Production Supabase access is read-only. Use disposable databases and synthetic data for tests, changes, and reconciliation rehearsals. Keep `canonical_titles` and `canonical_identity` published and reversible. Get separate approval from Kit before applying a production migration, running reconciliation or a refresh, deploying an Edge Function, changing cron or flags, or permanently publishing either flag. Preserve sealed Wrapped history and existing item, placement, and activity identifiers. Use forward migrations for changes to deployed SQL.

## Primary update

### 1. Enforce visibility and access at the server boundary

- Review `load_collection_library` and `load_club_main_watchlist_context`. The selected-library branch of `load_collection_library` can include binned rows before viewer authorization is applied. Keep the Bin available only to viewers authorized to manage it. Preserve permitted active-item visibility and intended reaction and interest visibility.
- Review the reported watchlist request scope and enrichment account-status findings in #261. Scope requests and counts to the caller's authorized club and participation. Ensure all applicable enrichment routes enforce active-account and item-access checks before provider calls or writes.
- Verify with synthetic owner, authorized member, outsider, inactive account, and anonymous fixtures where applicable. Assert intended positive behavior as well as rejection and data minimization. Keep public reporting focused on the fix and its verified access contract.

### 2. Restore reaction parity across Item Social and Main Watchlist

- Reproduce the reported missing Priority Stamp with a synthetic equivalent. The reported 56-row difference between legacy and canonical reaction tables is a triage signal. Compare identity mappings, state, and visibility per reaction and per surface before classifying rows as missing.
- Fix the visibility-safe fallback and reconciliation for verified works where the reaction can be linked unambiguously. Respect the reacting user's authorized sources and existing state. Keep ambiguous cases reviewable and preserve legacy mirrors. Reject name-only guesses for homonyms and automatic reassignment of binned sources without sufficient evidence.
- Test source-backed and source-less reactions, cross-collection reactions on visible works, two verified titles with the same legacy key, binned and inaccessible entries, active and removal-requested state, idempotent reconciliation, and parity across Item Social, collection reads, and Main Watchlist. Review the like queue and legacy fallback paths where they affect this parity. Provide a read-only production preflight and a separately reviewable reconciliation plan if live data repair is needed.

### 3. Fix the confirmed UI and test regressions

- Stabilize Home request arguments under canonical identity admin preview. The inline `scopeKey` in [App.jsx](../../src/App.jsx) changes reference across renders while [use-home-section.js](../../src/use-home-section.js) depends on its identity. Verify that preview renders usable data, makes a bounded number of requests, and responds correctly to an actual scope change.
- Restore the canonical-default import path. Send descriptive overrides only for edits the user actually made. Test untouched defaults, explicitly edited defaults, and source snapshots, preserving existing personal versions as intended.
- Make the consumer SQL test independent of the wall clock. Exercise Christmas behavior with an explicit simulated Sydney date or controlled test clock and assert outside-season behavior separately. Keep the real December 1–27 rule intact. The calendar issue is a fixture failure outside the season.

### Primary verification and handoff

Run `npm test`, `npm run build`, `git diff --check`, and the affected SQL suites on an isolated migrated database. Use behavioral fixtures for access, reactions, and preview requests. Record what passed and any unavailable checks. Open the primary draft PR with the three outcomes, remaining live checks, and any deployment or reconciliation approval needed. Link the draft and results from #261 and update #248 if the permanentization gates change.

## Secondary update

Re-read the current [#261 assessment](https://github.com/c-kendrick/media-room/issues/261) after the primary changes. Compare every remaining actionable finding against current code and evidence. Fix confirmed findings in a separate draft update. Record deferred, unconfirmed, or separately scoped items with reasons and tracking so nothing silently drops out.

- **Remaining correctness and reliability.** Prioritize preserving untouched sibling metadata and contributed entries, rating-conflict resolution and newly created rating propagation, IndexedDB detail/cache consistency, accurate dependency copy, the TMDB 404 retry behavior, enrichment overwrite protection, browser storage fallback and clock skew, and remaining SQL correctness and concurrency findings. Keep ambiguous co-director or provider matches reviewable. Add focused fixtures for each behavior changed.
- **Measured performance.** Baseline representative calls on isolated data. Start with the slowest Home, Christmas, effective-details, Main Watchlist, and Social reads. Measure elapsed time and buffers before and after changes, and prove output and authorization parity. Add indexes based on plans and measurements. Treat the audit's 10–50× figure as an estimate. Review related Edge Function call amplification and frontend work after the SQL baseline.
- **Tests and docs.** Address confirmed CI gaps for isolated SQL, canonical-live fixtures, Edge checks, and relevant UI behavior. Check which JavaScript suites already run through `npm test` before adding duplicate jobs. Bring rollout docs and Wrapped links up to date, and mark the older Gemini handoff as historical.
- **Separate roadmap.** Track catalogue expansion for Books and Games, annual Wrapped scheduling, and compatibility retirement independently. Preserve the 2026 archive and its replay helpers. Leave compatibility paths available while unresolved identities or older clients still depend on them.

Report exactly what was fixed, what was measured, and what is still open. Keep the live signed-in desktop, mobile, TV, and Android TV WebView checks and the legacy-write soak visible in #248. Do not treat either draft PR or a green local run as approval to permanently publish.
