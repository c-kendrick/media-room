# Canonical title assessment results

The merged [primary update](https://github.com/c-kendrick/media-room/pull/265) covers access, reaction, import, Home preview, and Christmas fixtures. The [secondary update](https://github.com/c-kendrick/media-room/pull/269) reached main through [#270](https://github.com/c-kendrick/media-room/pull/270). See the [rollout status](canonical-title-foundation.md) for production versions and reconciliation evidence. The production release gates and approvals are tracked in [#248](https://github.com/c-kendrick/media-room/issues/248). [#261](https://github.com/c-kendrick/media-room/issues/261) remains the assessment and follow-up tracker.

## Read measurements

The figures below are medians of five warm `EXPLAIN (ANALYZE, BUFFERS)` executions on disposable PostgreSQL with 1,806 synthetic media entries across two club-member collections and an outsider. The baseline used the primary draft. Tests used canonical-live flags, an active administrator and a club member, with a simulated Sydney December 25 for the admin Christmas preview. Shared reads from disk were zero in both runs.

| Admin call | Before, ms | After, ms | Shared hits before | Shared hits after |
| --- | ---: | ---: | ---: | ---: |
| Effective section details | 1,054.6 | 88.7 | 211,917 | 13,927 |
| Home shelf catalogue | 392.1 | 260.2 | 65,371 | 27,919 |
| Main Watchlist | 373.3 | 245.7 | 47,059 | 28,580 |
| Christmas shelf | 275.8 | 225.7 | 46,146 | 27,899 |
| Collection library | 185.8 | 182.3 | 28,617 | 25,089 |
| Item Social | 136.9 | 58.4 | 8,874 | 8,872 |

Member medians changed from 1,035.1 to 87.2 ms for details, 396.1 to 241.9 ms for Home, 363.4 to 244.2 ms for Main Watchlist, 210.2 to 187.6 ms for library, and 137.1 to 62.6 ms for Social. JSON payloads matched for both roles, with Home’s unordered aggregate compared by item ID. An outsider received `42501` from Home in both revisions. Legacy and canonical-live pgTAP and the canonical consumer fixtures exercise the authorization and visibility contracts.

The `item_map(title_id)` lookup changed from a bitmap scan on `item_map_by_version` with four index searches and 12 shared hits to a bitmap scan on `item_map_title_id_idx` with one search and three hits. Single-call timings for that lookup were too small to establish a latency improvement. The study used synthetic warm data and does not establish production speedups.

## Assessment disposition

| Findings | Result or remaining work |
| --- | --- |
| P0-1, SQL-H1, SQL-M6, EF-H3, FE-C1, FE-C2, FE-H4, TEST-C1 | Covered by the primary update. The approved reconciliation linked 21 Likes. Keep ambiguous claims and state mismatches reviewable. |
| SQL-H2, SQL-H3, SQL-M1, SQL-M8, FE-M9 | Measured the six reads above. Materialized section projections, precomputed seasonal and watchlist inputs, narrowed Social candidates, indexed title lookups and added the outer rating-year filter. The client indexes interest rows. Further set-based reads, favourites and share projections, additional indexes, repeated watch grouping, TV requests, and search render profiling remain in #261. |
| SQL-H4, SQL-M2, SQL-M3 | Fixed duplicate unrated backup conflicts, bounded canonical runtime to the storage range, rejected null genre entries, and made search wildcards literal before hydrating ranked results. Preserve all conflicting backup entry values, match binned shelves by intent, and review bulk activity capture separately in #261. |
| SQL-H5, TEST-H3 | Owner edits and blank-only enrichment lock shared title state before item rows. Registration retry and rollback tests pass. A wider lock-order review and two-session coverage across direct legacy writes, relink, bulk retry, and concurrent refresh remain in #261. |
| SQL-H6, SQL-M7 | Clearing Priority Stamps writes one linked activity event. Save and create projections include the canonical-live rating and return rating-affected IDs when creation updates siblings. Collaborative create projections, trigger order for all adds and bulk placement, and event parity for unseeded legacy toggles remain in #261. |
| P1-1, P2-1, SQL-M4, SQL-M5 | Restricted reordered names to comparable full-name director lists. Kept competing provider matches reviewable, narrowed the relink comparison by year, excluded missing items from metadata comparison, and retained disagreements when relinking into an unrated version. Review stale explicit evidence and orphan creation separately. Retain audit-referenced provisional titles. |
| EF-H1, EF-H2, EF-H4, EF-M3, EF-M4, EF-M5, EF-L1–L4 | Confirmed TMDB misses checkpoint without registration. Transients remain retryable. Repeated provider details and successful registrations share work within a batch. Enrichment filters types before lookup, applies provider timeouts, fails closed on effective-read errors, and saves blank fields atomically. Manual poster URLs require HTTPS. Classification failures identify affected work inside the batch result. Composite writes, full batch pagination, further deduplication, shared helper consolidation, and the remaining response/input cleanup stay in #261. |
| EF-M1, EF-M2 | Canonical seasonal sync at title selection, provider identity persistence during enrichment, and Christmas refresh no-op/reporting parity remain in #261. Preserve the Christmas compatibility route pending live caller review. |
| FE-H1–H3, FE-H5–H7, FE-M2–M3, FE-M8 | Scope metadata confirmations to edited fields and server-reported siblings, preserve contributed entries, allow confirming the current conflict rating, isolate canonical reactions by ID, propagate affected creation ratings, and derive dependency names. Correct IndexedDB detail flags and scoped invalidation, storage errors, refresh cursor loops, clock skew, and rating pending keys. Automatic token renewal during a long refresh remains in #261. |
| FE-M4–M6 | Early import edits merge against inspection defaults. Relevant collection RPC errors surface instead of falling back to direct REST. Add Item passes the Priority Watch preview flag. Import inspection failure UX, title-clear behavior, additional preview callers, and the wider fallback review remain in #261. |
| FE-M7, FE-M10, FE-L1–L4, SQL-L1–L3 | Dialog ergonomics, frontend year alignment, artwork sizing, further bundle work, lookup-cache limits, low-priority SQL write context cost, and catalogue activity pagination remain in #261. These require separate interaction, query, or retention evidence. |
| TEST-H1–H2, TEST-M1 | Pull request CI covers the matching SQL and pgTAP modes, Edge checks and mocked authorization, JS suites, and Chromium preview/cache behavior. Broader behavioral replacements for source assertions and additional write races remain in #261. |
| FE-M1, catalogue expansion, annual Wrapped, permanent compatibility retirement | Separately tracked in [#266](https://github.com/c-kendrick/media-room/issues/266), [#267](https://github.com/c-kendrick/media-room/issues/267), and [#268](https://github.com/c-kendrick/media-room/issues/268). |

Keep signed-in device checks and the legacy-write soak visible in [#248](https://github.com/c-kendrick/media-room/issues/248). The 2026 archive and replay helpers remain available.
