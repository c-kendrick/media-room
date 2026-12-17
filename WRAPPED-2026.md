# Wrapped 2026 · The Founding Year

## Review and rollout

Apply the following migrations in order through the normal Supabase migration workflow before deploying the frontend. If applying manually in the Supabase SQL Editor, execute each complete file in order as a database administrator.

1. [Feature releases and preferences](supabase/migrations/20261217010000_feature_releases_and_preferences.sql)
2. [Shelf placement and dates](supabase/migrations/20261217020000_shelf_placement_and_dates.sql)
3. [Wrapped 2026 shelf configuration and data access](supabase/migrations/20261217030000_wrapped_2026.sql)

The first migration fully publishes Home, the Christmas shelf and Christmas decorations. Christmas follows the Sydney calendar from 1 through 27 December. **Account → Christmas matches** retains the metadata refresh control.

All four new features start disabled. In **Account → Features**, use **Preview on this device** for an administrator session. Enable Account Settings before its two shelf preferences. Publish when ready for members to use the feature. Published features can be disabled. Fully Publish is permanent, audited and removes the controls from Features. Fully publish Account Settings before fully publishing either dependent preference.

**Account → Features → Open Sample Wrapped** is available to an active administrator regardless of the real Wrapped release state. It uses the same presentations, yearbook and comparisons. The club, Admin, the other participants and all media and activity are fictional. Each opening generates a fresh edition and the data stays fixed for that run.

## Sources and statistical coverage

The migration seeds the confirmed shelf UUIDs for Kit’s Film Log (2023–2026) and books, Eddie’s film viewing (2022–2026) and games, Ben’s viewing (2024–2026 and year unknown), and Jacob’s book and game ownership. The seed also identifies the confirmed favourites, current activities and queues alongside those annual shelves. Main Watchlist inclusions are resolved dynamically. Existing shelves with “private” in their names are excluded from collective Wrapped and retained for the owner’s personal view. The configuration tool can also persist an exclusion for renamed or differently named shelves. The Yearbook uses club-visible data for each member edition.

From the Wrapped landing page, administrators can open **Configuration** to inspect or correct shelf classifications. A missing source remains missing. Use the unclassified shelf filter to add a source after confirming its meaning. Ratings and reactions come from personal ratings and active reaction records. Release year, item creation year and a source shelf’s viewing year describe distinct facts. Film durations use available runtimes and disclose coverage. Show and game runtimes do not stand in for complete engagement.

Start Wrapped begins a single sequence through Your Year, the Club’s Year, Behind the Numbers and the Yearbook. Use the chapter selector to revisit a presentation chapter or start the club’s Premiere Night, and Auto play to advance hands-free. The browser requests the scoped statistical input only when Wrapped opens. Each opening creates one in-memory edition shared by the experiences. The same database permission checks and catalogue identity rules apply to the inputs. Opening Wrapped never writes to the catalogue. Exported PNGs use browser-permitted poster artwork and retain the figures if a poster host rejects the image export request.

## Phase 2B · Annual preservation

Deploy preservation before the boundary at **2027-01-01 00:00 Australia/Sydney**, which is **2026-12-31 13:00 UTC**. Until Phase 2B launches, this release serves a live edition and cannot reproduce the year-end state after later changes.

- Establish a server-side capture point at the Sydney boundary. Capture a consistent database snapshot with a demonstrable cutoff. Serialize the cutover with affected mutable catalogue, configuration and social writes, or use a durable change stream with a verified boundary position.
- Schedule and monitor the job independently of any browser. Make capture idempotent, record the boundary and capture metadata, detect failures and retry from a preserved boundary input. A delayed live query alone cannot recover exact year-end data.
- Store a versioned annual payload that preserves displayed figures, title references, awards, coverage, narratives and presentation metadata. The Phase 2A model uses stable metric IDs, explicit units, member eligibility, title lists, and a schema version. Serialize sets as arrays and document transforms at the storage boundary.
- Authorize replay using current club and collection access. Store private individual results separately from club-visible results. Demonstrate that account deactivation, membership changes and privacy changes cannot expose archived details.
- Add a Home archive route and replay the stored payload. Distinguish founding-year viewing histories from future Wrapped-to-Wrapped comparisons. Provide a deliberate, audited correction workflow for proven historical errors.

## Verification

Run `npm test`, `npm run build` and `git diff --check`. To check the database paths, run [the transactional integration checks](tests/wrapped-database.sql) against a disposable Supabase database after applying the migrations. The script creates synthetic accounts and shelves and rolls its writes back.
