# Canonical titles across all four phases

**Release on hold.** [Master #244](https://github.com/c-kendrick/media-room/issues/244) governs scope. [Rollout #248](https://github.com/c-kendrick/media-room/issues/248) records release decisions. A green isolated test does not authorize production changes.

| Phase | Review history | What must be true before advancing |
| --- | --- | --- |
| 1. Foundation | [#245](https://github.com/c-kendrick/media-room/pull/245) and [#249](https://github.com/c-kendrick/media-room/pull/249) merged | A disposable rehearsal preserves every legacy record and every placement. |
| 2. Application | [#246](https://github.com/c-kendrick/media-room/issues/246), draft [#250](https://github.com/c-kendrick/media-room/pull/250) | Personal edits, enrichment, imports and sharing respect ownership and visibility. |
| 3. Identity | [#247](https://github.com/c-kendrick/media-room/issues/247), draft [#251](https://github.com/c-kendrick/media-room/pull/251) (includes preflight & reaction fix) | Every consumer passes old and new client checks, including rollback writes. |
| 4. Release | [#248](https://github.com/c-kendrick/media-room/issues/248), rehearsal checks in [#251](https://github.com/c-kendrick/media-room/pull/251) | Complete archival, review, staging, recovery and approval gates before any production work. |

The consolidated [#251](https://github.com/c-kendrick/media-room/pull/251) branch includes the **unreleased migration 71** rollback-reaction correction formerly in draft `#253` (and the preflight checks from `#252`). Rebuild disposable fixtures that ran an earlier revision of migration 71. If an environment already applied that version, stop and plan a separately reviewed forward migration. Never replay or rewrite an applied migration.

## 1. Establish identity without changing existing entries

[Migration 69](../../supabase/migrations/20261219010000_canonical_title_foundation.sql) installs the private catalogue without a backfill. One title identifies a work, one user version holds that person's preferences, and multiple entries can point to that version. Each entry keeps its ID, library, shelf positions, dates, notes, ownership and bin state. A localized title can represent the same film. A remake with the same name may be a separate work.

On a disposable clone, register typed, verified works and stage reviewed links against current evidence. Keep uncertain entries provisional. Review conflicting IDs, metadata and ratings privately. Compare full rows in both directions, including membership creation times, activity snapshots and Wrapped history. Stop on drift, missing records, orphans or changed positions. See the [design and rehearsal procedure](canonical-title-foundation.md#rehearsal-and-recovery).

## 2. Apply personal versions safely

[Migration 70](../../supabase/migrations/20261220010000_canonical_title_app_integration.sql) introduces the disabled `canonical_titles` flag. Verify catalogue search, provider fallback, manual entry, retry-safe placement and bulk imports. Edit a synthetic owner's title in one library and check sibling copies, another owner's version and collaborator-only edits. Check inheritance, intentional blanks and restoring defaults. Enrichment must preserve deliberate overrides and rate limits.

Import a visible work as defaults and as a descriptive snapshot. Verify explicit keep or replace behavior for an existing version. Confirm that private notes, ownership, stars, dates and reactions never transfer. Test anonymous and secure shares for private data and identity leakage.

## 3. Verify consumers and rollback writes

[Migration 71](../../supabase/migrations/20261221010000_canonical_title_identity_consumers.sql) adds disabled `canonical_identity`, dependent on `canonical_titles`. Use the [consumer inventory](canonical-title-dependencies.md) to compare stars, Social, Main Watchlist and Interest, requests, favourites and Club Activity, seasonal metadata and overrides, activity history and backups. Test duplicate entries, unrelated provisional works, access boundaries and surviving copies. Preserve the distinction between occurrence and recording time.

### Why a removed Like used to return

During rollback, a legacy unlike deleted the reaction and its source pointer. The seeding job visits surviving rows, so it could report zero seeds while an obsolete canonical Like remained. The revised RPC checks the existing mirror before deletion, locks matching rows and updates the private reaction in the same transaction. Batch Likes use the same RPC. Priority Stamp requests mirror pending, keep and clear transitions.

Matching requires the same user, kind, legacy key and source-resolved identity. Direct removal also checks the selected item's identity. No private row is inferred from title text alone. An absent source leaves the private reaction unchanged. Treat missing or conflicting evidence and pre-fix divergence as review items before reactivation. No historical deletion is reconstructed. The helper is private, invoker-only and covered by the catalogue privilege audit.

## 4. Collect release evidence

Run the [isolated checks and ordered rollout](canonical-title-foundation.md#phase-4-verification-and-release-hold). The [consumer fixture](../../tests/canonical-title-consumers-database.sql) now runs recovery unconditionally. It covers missing evidence, a mirrored unlike, batch retry, re-add, unrelated rows, stamp removal and both request responses. It rolls back synthetic changes. The [operator rehearsal](../../supabase/operations/canonical-title-rehearsal.sql) separately checks exact protected rows and repeatability.

| Evidence | Current status |
| --- | --- |
| PostgreSQL 17.12, commit tracking, 71 migrations, minimal Auth stubs | Ten SQL suites, expanded synthetic rehearsal, 28 Social and 21 enrichment pgTAP assertions passed locally. [home_update.test.sql](../../supabase/tests/home_update.test.sql) updated for permanently live Home/Christmas flags (SQL re-run pending). |
| Full isolated Supabase | **Next stage.** Run updated `home_update.test.sql`, repeat pgTAP, and run GoTrue, PostgREST, authenticated UI and four Edge Functions with synthetic providers. Verify non-admin preview denial and service-only RPCs. |
| Rollback recovery | Reaction/Priority Stamp rollback fix is in `#251`. **Next stage:** also fix rollback drift for `set_media_star_rating` and `set_club_favourite` in unreleased migration 71 and add recovery tests in [canonical-title-consumers-database.sql](../../tests/canonical-title-consumers-database.sql). |
| Wrapped 2026 | **Sealed early** on 2026-12-24 19:56:01 AEDT (`08:56:01 UTC`, digest `d719584a…d6ed`, `117/117` journal entries, 1 club + 4 personal editions, cron unscheduled). See [evidence on #248](https://github.com/c-kendrick/media-room/issues/248#issuecomment-8027321867). Confirm archived replay in the app. |
| Recovery and authorization | Pending next-stage fixes/checks above, independent review, authorized backup, proven restore, fresh staging with recent activity, exact comparisons, private conflict decisions and Kit's recorded go-live approval. |

Keep evidence linked to the tested commit, environment, time and reviewer. Publish only synthetic examples and non-sensitive status. Preserve all 12 journaled tables, legacy replay helpers, historical payloads and the existing media item schema. Require RLS, no private policies or external grants, invoker-only private functions and no catalogue foreign keys to media items or activity events.

**Next stage (before approval/rollout):** Fix star-rating and Club Favourite rollback drift in unreleased migration 71 on `#251`, add recovery assertions, run full isolated Supabase smoke checks (including updated `home_update.test.sql`), and record results on `#248`. Keep PRs `#250` and `#251` in draft — do not merge, deploy, apply production migrations, or flip production flags until Kit approves.

After approval follow the [ordered rollout](canonical-title-foundation.md#required-order). Main pushes deploy Pages. Complete legacy reconciliation before managed writes, then reconcile consumers twice. Verify desktop, mobile, TV and available Android TV previews before staged activation. Publish titles before identity. Disable identity before titles on rollback. Compare mirrors and repeat recovery checks before reactivation. Keep both releases reversible through soak and require separate retirement approval.
