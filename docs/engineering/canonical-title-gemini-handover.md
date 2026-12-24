# Gemini handover for the canonical titles rollout

**Status (24 December 2026):** Rolled out to production (`sswmltwdflqqspsokyrb`), tracked on [issue #248](https://github.com/c-kendrick/media-room/issues/248). Both `canonical_titles` and `canonical_identity` remain reversible (`permanently_live = false`) during soak. See the [phase guide](canonical-title-phases.md) and [foundation and release procedure](canonical-title-foundation.md) for current invariants.

## Completed rollout steps

- **Wrapped 2026 Archive** confirmed by Kit and sealed early on 2026-12-24 at 19:56:01 AEDT (`117/117` journal entries, digest `d719584a…d6ed`, `media-room-wrapped-2026` cron unscheduled). Moved **Wrapped Archive** from Home to the signed-in Account menu (`#251`), with the archive header button updated to `← Back`. [Archive seal](https://github.com/c-kendrick/media-room/issues/248#issuecomment-8027321867)
- **Migrations 69, 70, and 71 applied** to `sswmltwdflqqspsokyrb`, PRs `#250` and `#251` merged to `main`, GitHub Pages deployed, initial legacy/consumer reconciliation executed, and the four Edge Functions deployed. [Rollout log](https://github.com/c-kendrick/media-room/issues/248#issuecomment-8030443588)
- **`notes` visibility confirmed by Kit:** `notes` stays per-person/per-entry on shares and effective reads (other members' notes are viewed via Social).

## Post-rollout fix (24 December 2026)

Live audit after initial activation found that all 1,934 legacy items started as provisional shadow titles (`reconcile_legacy()` ran before verified titles were registered), causing strict provisional isolation to hide peer Social entries on 128 shared club titles and split same-owner duplicate star ratings across 66 title pairs.

- **`canonical_identity` paused** immediately while applying the long-term fix (`supabase/migrations/20261224010000_canonical_title_provisional_and_relink.sql`):
  1. Verified canonical titles keep strict canonical identity; provisional/unmapped items fall back to `media_social_match_rank` in `load_media_social` (keeping yearless entries isolated) and legacy work-key syncing in `apply_canonical_star_rating`.
  2. `media_catalogue.effective_media_json` emits `canonical_title_id` only for verified canonical titles (removing dead `Edit canonical defaults` controls on provisional items).
  3. Audited operator helper `media_catalogue.relink_reviewed_provisional_items` and `service_role`-only `public.relink_provider_provisional_items` relink provisional Film & TV items into verified canonical titles with `version_history(action = 'relink')` and full consumer migration.
  4. `refresh-shelf-matches` fetches `credits` in the same TMDB call, registers authoritative canonical defaults via `ensure_provider_canonical_title`, relinks matching provisional items via `relink_provider_provisional_items`, and populates `seasonal_title_metadata`.
  5. Added the 4 missing covering indexes on `media_catalogue` foreign keys.
  6. Updated `WrappedRoom.jsx` archive exit label to `Back` and restricted `AddMediaDialog` title search to `section === 'screen'` until non-screen catalogue providers exist.

## Remaining actions

- Kit reviews and merges the provisional fallback & relink draft PR to `main`.
- Kit runs **Account → Shelf Matches → Refresh Shelf Matches** to backfill verified TMDB canonical titles, relink existing Film & TV items, and populate `seasonal_title_metadata`.
- Complete desktop, mobile, TV, and Android TV WebView smoke checks against the live site before separately approving permanentization (`permanently_live = true`).
