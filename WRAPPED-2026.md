# Wrapped 2026 · The Founding Year

The 2026 edition was sealed manually with 117 of 117 journal entries applied and five archived payloads. See [rollout evidence](https://github.com/c-kendrick/media-room/issues/248#issuecomment-8051548965) and [annual scheduling #267](https://github.com/c-kendrick/media-room/issues/267).

## Historical rollout before midnight in Sydney

The following records the original pre-cutoff procedure.

Deploy the capture and recording migrations before **1 January 2027 at 00:00 Australia/Sydney**, which is **31 December 2026 at 13:00 UTC**. This includes installing and verifying the Cron job. The database captures the cutoff independently of GitHub Pages and the frontend release flags.

1. Enable PostgreSQL commit tracking and allow the database to restart. Run `show track_commit_timestamp;` in the Supabase SQL Editor and confirm it returns `on`. Keep it enabled until the capture is verified. [Supabase PostgreSQL configuration](https://supabase.com/docs/guides/database/custom-postgres-config)
2. Apply outstanding migrations in sequence. The existing Wrapped release ends at `20261217030000`. This change adds [shelf refinements](supabase/migrations/20261217040000_wrapped_shelf_refinements.sql), [year-end preservation](supabase/migrations/20261217050000_wrapped_annual_preservation.sql) and [activity history](supabase/migrations/20261217060000_media_activity.sql). Use the linked CLI workflow so the migration ledger records their versions.
3. In Supabase Dashboard, open **Integrations → Cron** and enable the extension. In the SQL Editor, use the full [Cron installation SQL](supabase/operations/wrapped-2026-schedule.sql). It creates the named minutely job and immediately checks the capture. The superseding schedule with that same name is safe to run again. [Supabase Cron installation](https://supabase.com/docs/guides/cron/install)
4. Wait for a scheduled run and execute the [read-only readiness query](supabase/operations/wrapped-2026-verify.sql). Before midnight, expect an active Cron job with a recent successful run, commit tracking on, a baseline timestamp, a pending boundary capture and activity not yet started. The boundary columns should show midnight Sydney and 13:00 UTC. Review any failed job in the Cron run history before continuing.
5. Merge the reviewed frontend only after the database migrations and scheduling checks. A merge to `main` triggers the GitHub Pages deployment. **Account → Features** exposes separate administrator-device previews for **Wrapped Archive** and **Media Activity**. Both features start disabled. Previewing either feature leaves its publication state unchanged. The archive lists completed editions. The activity drawer shows the recording start date before logging opens. Database recording is independent of both frontend flags.

After reviewing the draft and before merging, run this from a fresh PowerShell window. This checks out the reviewed migration files, verifies Supabase access and shows the pending migrations before applying them. Approve the database restart and check the migration list when prompted.

```powershell
$mediaRoomProjectRef = 'sswmltwdflqqspsokyrb'
$mediaRoomRollout = Join-Path $env:TEMP ('media-room-rollout-' + [guid]::NewGuid().ToString('N'))
git clone --branch main https://github.com/c-kendrick/media-room.git $mediaRoomRollout
if ($LASTEXITCODE -ne 0) { throw 'Git checkout failed. Verify repository access and retry.' }
Set-Location -LiteralPath $mediaRoomRollout
if (-not (Test-Path -LiteralPath 'supabase/migrations/20261217060000_media_activity.sql')) {
    git fetch origin codex/wrapped-preservation-activity
    if ($LASTEXITCODE -ne 0) { throw 'Could not fetch the reviewed update branch.' }
    git switch --detach FETCH_HEAD
    if ($LASTEXITCODE -ne 0) { throw 'Could not check out the reviewed update.' }
}
git log -1 --oneline
npx --yes supabase@latest projects list
if ($LASTEXITCODE -ne 0) {
    npx --yes supabase@latest login
    if ($LASTEXITCODE -ne 0) { throw 'Supabase sign-in failed.' }
}
npx --yes supabase@latest postgres-config update --experimental "--remote=$mediaRoomProjectRef" --config track_commit_timestamp=true
if ($LASTEXITCODE -ne 0) { throw 'Commit tracking was not enabled.' }
npx --yes supabase@latest link --project-ref $mediaRoomProjectRef
if ($LASTEXITCODE -ne 0) { throw 'Project link failed.' }
npx --yes supabase@latest migration list --linked
if ($LASTEXITCODE -ne 0) { throw 'Migration status check failed.' }
npx --yes supabase@latest db push --linked --dry-run
if ($LASTEXITCODE -ne 0) { throw 'Migration dry run failed.' }
if ((Read-Host 'Type APPLY to run the displayed migrations') -cne 'APPLY') { return }
npx --yes supabase@latest db push --linked
if ($LASTEXITCODE -ne 0) { throw 'Migration apply failed.' }
```

## How preservation works

Until the cutoff, every opening reads one consistent live input and uses it throughout that presentation. Migration `20261217050000` installs a projected baseline and transactional row journal for the tables Wrapped reads. PostgreSQL commit timestamps place every journaled change on the correct side of midnight, including transactions still open at the cutoff. Cron pins those timestamps during December so normal transaction metadata cleanup cannot erase the historical classification. Keep the job active and investigate failures promptly during December.

At the cutoff, the worker waits for writers already using the journal, replays only committed pre-boundary revisions, then writes the sealed year-end state, the club and personal payloads, and one audit record in the same transaction. The audit records the original snapshot ID, the boundary, the count of included and excluded changes, the last included commit and a SHA-256 digest of the preserved input. The first session after midnight may show a preservation message while this transaction completes. Its next request uses the archive.

The archive stores the version 1 reporting input, including scoped member data, title identities and metadata, shelf sources, ratings, reactions and work matches. The version 1 model, programme, and Yearbook render that input into the saved metric definitions, charts, coverage, personalities, awards, commentary and drill-down shelves. Keep the version 1 implementation and its identity and watch-demand semantics for replay. Introduce a new presentation version when changing historical calculations or presentation content in a later edition. Poster links are preserved as metadata and remain subject to the artwork host’s availability and export permissions.

The archive validates current account, club and collection access. A club edition omits private shelf content at capture. Personal editions expose only the opening member’s private contribution. If current membership or privacy now restricts an input to that member’s archived collective statistics, replay fails closed for that member. Ordinary deletions, rating changes and reactions leave captured editions intact.

## Monitoring and recovery

After the cutoff, use the same [read-only readiness query](supabase/operations/wrapped-2026-verify.sql). Expect a recorded boundary, a digest, a last included commit earlier than the boundary when the journal contains pre-boundary changes, and saved club and personal editions. Open Wrapped 2026 and the administrator preview of Wrapped Archive. Check that the chapter navigation, temporary shelves and Yearbook replay the sealed edition. On a disposable review deployment, log a viewing and confirm its occurrence date and recording time appear separately when they differ.

The 2026 edition was sealed manually. Find the archive and replay evidence and the remaining canonical release gates in [issue #248](https://github.com/c-kendrick/media-room/issues/248). Track future annual scheduling in [issue #267](https://github.com/c-kendrick/media-room/issues/267).

A transient database failure rolls back the capture and the next minute retries it. To retry immediately, run `select wrapped_history.advance_2026();` as the database administrator. The function returns `armed`, `busy` or `finalized`. If it reports missing commit timestamps, investigate database configuration and retained backups before taking further action. Preserve the baseline and journal. A query of the current catalogue cannot reconstruct a missing December capture. If the baseline migration was skipped until after the cutoff, it rejects late installation of the 2026 capture.

After verifying the digest and replay, the administrator may retire the year-specific job with `select cron.unschedule('media-room-wrapped-2026');`. The archive and 2027 recording do not depend on that job. Keep the capture tables and their archive in the database’s normal backups.

For a proven historical rating error, a database administrator can append a corrected revision using `wrapped_history.correct_2026_rating(club_id, archived_item_id, corrected_rating, reason)`. Use the exact archived item UUID and include the evidence reference in the reason. Use SQL `null` to correct a rating to unrated. The operation updates all applicable audiences for the club together, records the operator and reason and retains the original revision. A change to the statistical method should be reviewed against the frozen input and shipped as a versioned historical correction.

## Shelf sources and statistics

Wrapped uses UUID-based classifications. The refinement migration locates the named additional shelves only when their owner and shelf match uniquely. Existing classifications take precedence. Eddie’s existing Switch, Switch 2 and PS5 ownership shelves gain a platform label when the original mapping remains intact. The game story reports declared platform collections and deduplicated total ownership. Reading Now, Currently Playing, curated favourites and recommendations contribute to existing chapters and Behind the Numbers. Ownership does not establish consumption. Missing annual logs stay unknown.

Once available, administrators can correct classifications in **Configuration**. The sample uses fictional people and titles. Its independently generated ratings cover the 0.5–5 range. Sample playback never writes to the catalogue.

## Activity history

From midnight in Sydney on 1 January 2027, database mutations record collection additions, removals, restorations and copies, ownership and tracked edition changes, personal star ratings, Loves, explicit Priority Stamps, Watchlist participation and membership, shelves and libraries. The database groups a synchronized rating update across matching copies into one rating action. A mirrored Club Watchlist and automatically derived Virtual Stamps do not create personal activity.

The owner’s media drawer records watched and rewatched films or TV series, books started, finished and reread, and games started, played, completed and replayed. It retains the entered Sydney date and the database recording time. The single title history is also the Watched, Reading or Playing representation. Members can optionally add the item to a suitable recognised shelf or remove it from a selected personal Watchlist. Existing memberships, ownership, reactions, ratings and Date Logged are preserved. Ordinary shelf movements do not create consumption events. Dates before 2027 can be logged as genuine historical occurrences without modifying archived Wrapped 2026.

Use the Sydney local year of `recorded_at` for new logging activity and `occurred_on` for actual engagement. The preserved 2026 inputs establish the catalogue baseline for later growth statistics. Future editions must pair each metric’s stable ID and unit with its scope and coverage before comparing years.

## Verification

Run `npm test`, `npm run build` and `git diff --check`. Apply migrations to disposable Supabase Postgres with `track_commit_timestamp=on`. Run [existing Wrapped checks](tests/wrapped-database.sql) and [activity checks](tests/media-activity-database.sql) first. Then run [the preservation checks](tests/wrapped-preservation-database.sql) as the disposable database’s local superuser. The last script commits synthetic fixtures, cuts over at a controlled clock and uses `dblink` to verify a concurrent transaction across the cutoff and a failed worker retry. It permanently advances that disposable database’s simulated Wrapped state.
