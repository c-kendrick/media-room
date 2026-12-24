# ADR: Canonical titles and personal versions

**Status (24 December 2026)** — Live on production (`sswmltwdflqqspsokyrb`) under [master #244](https://github.com/c-kendrick/media-room/issues/244) and [rollout #248](https://github.com/c-kendrick/media-room/issues/248). Both `canonical_titles` and `canonical_identity` (`requires = 'canonical_titles'`) are published and remain reversible (`permanently_live = false`) during soak. Wrapped 2026 was sealed early on 2026-12-24 at 19:56:01 AEDT ([archive evidence](https://github.com/c-kendrick/media-room/issues/248#issuecomment-8027321867)), and **Wrapped Archive** now opens from the signed-in Account menu.

See [canonical-title-dependencies.md](canonical-title-dependencies.md) for the live consumer & contract inventory.

## Phase history & migrations

| Phase | Tracking | Migration | Summary |
| --- | --- | --- | --- |
| 1. Foundation | [#244](https://github.com/c-kendrick/media-room/issues/244), PRs [#245](https://github.com/c-kendrick/media-room/pull/245), [#249](https://github.com/c-kendrick/media-room/pull/249) | [20261219010000](../../supabase/migrations/20261219010000_canonical_title_foundation.sql) | Private `media_catalogue` work, personal version, and legacy mapping schema (no backfill, zero `public.media_items` changes). |
| 2. Application | [#246](https://github.com/c-kendrick/media-room/issues/246), PR [#250](https://github.com/c-kendrick/media-room/pull/250) | [20261220010000](../../supabase/migrations/20261220010000_canonical_title_app_integration.sql) | `canonical_titles` flag, owner overrides, `version_history`, `title_revisions`, `effective_media_json`, catalogue-first Add Item search, import options, and enrichment Edge Function wiring. |
| 3. Identity | [#247](https://github.com/c-kendrick/media-room/issues/247), PR [#251](https://github.com/c-kendrick/media-room/pull/251) | [20261221010000](../../supabase/migrations/20261221010000_canonical_title_identity_consumers.sql) | `canonical_identity` flag, 8 private consumer tables, `reconcile_consumer_identities()`, dual-writes across stars/Social/Main Watchlist/requests/favourites/seasonal/activity/backups, and rollback recovery. |
| 4. Provisional fallback & relink | [#248](https://github.com/c-kendrick/media-room/issues/248), PR [#255](https://github.com/c-kendrick/media-room/pull/255) | [20261224010000](../../supabase/migrations/20261224010000_canonical_title_provisional_and_relink.sql) | Verified-only `canonical_title_id` emission, provisional legacy fallback in `load_media_social` and `apply_canonical_star_rating`, `'relink'` audit history, 4 covering FK indexes, and `refresh-shelf-matches` TMDB backfill/relink. |

## Model and authority

| Layer | Data and authority |
| --- | --- |
| Work (`media_catalogue.media_titles`, `title_identities`) | Stable UUID, `media_type`, and reviewed defaults (`title`, `year`, `creator`, `director`, `description`, `poster_url`, `genres`, `runtime`, `alternate_titles`). `title_identities` uniquely claims a typed provider work ID (`tmdb`, `imdb`, `open_library_work`). Provisional entries have `provisional_item_id` set and no canonical defaults. |
| Personal version (`media_catalogue.user_media_titles`) | Keyed by `(user_id, title_id)` across all libraries. `metadata_overrides` distinguishes a missing key (inherit) from an explicit JSON null/empty value. Personal `star_rating` and `rating_status` (`unrated`, `consistent`, `conflict`) sync across canonical siblings for verified titles, and across matching `(collection_id, type, year, legacy_work_key)` provisional copies for provisional titles. |
| Entry & placement (`public.media_items`, `shelf_media_items`) | Preserves entry ID, home library, shelf memberships/positions, `notes` (per-entry, viewed across members via Social), `owned`, `format`, `platforms`, `logged_on`, contributor metadata, and Bin state. `item_map` links entries to `media_titles` without foreign keys back from `public.media_items`. |
| History & social (`media_catalogue.*`, `public.*`) | Dual-writes compatibility mirrors (`media_reactions`, `media_social_reaction_sources`, `media_interest`, `media_items.star_rating`, `seasonal_media_metadata`, `home_shelf_overrides`) while `canonical_identity` is live. `wrapped_history.*` and the 12 journaled tables remain untouched. |

## Security & isolation invariants

- **Private schema:** All 17 `media_catalogue` tables have RLS enabled with zero policies and zero grants to `anon`, `authenticated`, `service_role`, or `PUBLIC`. All `media_catalogue.*` functions are `SECURITY INVOKER` with zero external grants.
- **Verified-only IDs & shares:** `media_catalogue.effective_media_json` never emits `canonical_title_id` on sanitized shares (`sanitized_collection_library_snapshot`) or for provisional items. `notes` remains per-entry on shares as confirmed by Kit.
- **Service-role-only provider RPCs:** `ensure_provider_canonical_title`, `relink_provider_provisional_items`, and `sync_seasonal_title_metadata` are executable only by `service_role`.
- **Provisional matching boundary:** Verified titles only merge with the same verified `title_id` in `load_media_social`. Provisional/unmapped entries fall back to `public.media_social_match_rank` (which requires matching non-null `year` for films/TV/games, keeping yearless entries isolated).

## Relink & TMDB backfill

- `media_catalogue.reconcile_legacy()` is blocked once `canonical_titles` is live or any `managed_by_app` row exists.
- To promote legacy provisional Film & TV items into verified canonical titles, `refresh-shelf-matches` fetches `credits` alongside shelf metadata, calls `ensure_provider_canonical_title`, calls `relink_provider_provisional_items` (staging `reviewed_links` and running `media_catalogue.relink_reviewed_provisional_items`), and calls `sync_seasonal_title_metadata`.
- `relink_reviewed_provisional_items` preserves `managed_by_app` versions, records `metadata_disagreement` / `rating_disagreement` conflicts for private review, logs `version_history(action = 'relink')`, migrates `title_reactions`, `title_favourites`, `watchlist_request_titles`, and `activity_event_titles`, and removes orphaned provisional titles without touching `public.media_items` or `wrapped_history`.

## Verification, rollback & retirement

- **SQL & JS suites:**
  - `npm test` (`tests/project-invariants.test.mjs`) and `npm run build` (web + TV)
  - Isolated SQL fixtures (disposable DB): `tests/canonical-title-database.sql`, `tests/canonical-title-app-database.sql`, `tests/canonical-title-consumers-database.sql`, `tests/canonical-title-provisional-relink.sql`, `supabase/operations/canonical-title-rehearsal.sql`, and pgTAP (`supabase test db`).
- **Rollback order:** Disable `canonical_identity` first (`public.set_feature_release('canonical_identity', 'disabled')`), then `canonical_titles` if needed. Dual-write mirrors remain intact. Before reactivating after any rollback, verify mirrors and run `media_catalogue.reconcile_consumer_identities()` twice (confirming zero second-pass seeds).
- **Safe retirement criteria:** Do not mark `canonical_titles` or `canonical_identity` as `permanently_live = true` (or remove dual-write compatibility mirrors / v1 replay helpers) until live web/mobile/TV device smoke checks pass, zero legacy-only write traffic remains, and Kit explicitly approves permanentization.
