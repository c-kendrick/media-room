# Media Room — Product roadmap and Gemini handover
As of 25 December 2026. Product planning handover, not authorization to implement or deploy everything. Read AGENTS.md and the engineering index first. Confirm current source and hosted state before implementation; do not redo merged work.

## Completed or implemented
- Update 1: Home redesign, Christmas shelf and decorations (Dec 1–27 Sydney), administrator Features controls.
- Update 2: Wrapped 2026, four chapters (Your Year, The Club's Year, Behind the Numbers, The Yearbook), read-only real-shelf presentation, no autoplay, Home entry, archive and cutoff preservation. Verify annual automation and actual cutoff separately.
- Update 3A: 36 seasonal shelves, 52 weekly Cinema Spotlights, metadata classification and refresh, collection attribution, viewer-specific ratings (#239). Seasonal shelves are distinct from global themes.
- Update 6: Club Activity, Club Favourites, sticky Home navigation, Return to Top. Existing Club Favourites is distinct from the proposed personal Favourite Four.
- Media Activity, per-user/per-category logging destinations, explicit Log Item, optional dates, chronological sorting with same-date manual ordering. Verify any outstanding same-date regression before changing.
- Add Item: Film & TV title search, provider identity, manual entry and enrichment, optimistic saving/recovery and Enter search (#238, #240). Direct additions to designated logging shelves record watched/reading_finished/played, suppress redundant addition events while retaining unrelated shelf/rating/ownership events (#241). Hosted permission fix #242 replaces custom settings with private transaction-scoped context. Corrected migration applied successfully via Supabase integration; authenticated RPC access, anonymous denial, private schema protection, RLS and unchanged recording start verified. #241/#242 merged. Live consumption test not independently performed.
- Canonical catalogue: #245/#250/#251 foundation, app integration and identity consumers; #255/#257/#260/#265/#269/#270 follow-up fixes; #271 latest rollout documentation. Shared verified title identity, provisional fallback, personal overrides shared across user's copies, import canonical defaults or source user's metadata, ratings/social identity, reconciliation and performance. Do not merge ambiguous titles or overwrite personal metadata. Read canonical-title-foundation.md, canonical-title-dependencies.md and latest rollout documentation for exact hosted state. Remaining device/soak checks, metadata conflict review as appropriate, irreversible feature publication only after explicit approval. No assumption that merged equals fully published.
- Engineering knowledge base and concise AGENTS.md (#243/#264).

## Next milestone — New Year's Eve Update (target Dec 31)
Personal Collections & 2027 Tracking. Six shelf types coexist and can be reordered in personal libraries. Redesign Create Shelf to make selecting/configuring these types intuitive; use existing walnut/ivory visual language, responsive layouts and existing components.
1. Normal Shelf: existing curated behavior; optional unchecked annual logging designation for the relevant year and media category. Preserve existing shelves and logging preferences; define migration/expiry semantics without deleting historical shelves or dates. Multiple libraries of same type must be handled correctly.
2. Favourite Four: four manually chosen prominent posters; personal shelf, not Club Favourites; no automatic highest-rated substitution.
3. Featured Item: one prominent item with text beside it; choose own review, official description, custom text or none. Multiple individually named/reorderable instances proposed.
4. Personal Activity: own chronological feed, similar to Club Activity, respecting visibility and permissions.
5. Personal Statistics: configurable miniature live Wrapped-style statistics.
6. Media Challenge: automatic progress from Media Activity (e.g. 20 books in 2027), annual/time-limited/indefinite; optional specific curated shelf scope proposed. Define counting, dates, repeat consumption and correction behavior. Allow configuration before Sydney midnight for 2027 challenges.
Manual curation matters; do not introduce generic automatically highest-rated shelves. Preserve meaningful historical selections, activity and milestones for future Wrapped without excessive tracking. Stage separate implementation PRs if appropriate; exact UI and data contracts require investigation and review.

## Rollover — Jan 1 2027 Sydney
Verify Wrapped 2026 cutoff at 2026-12-31 13:00 UTC / 2027-01-01 00:00 Sydney, sealed payloads/digests, replay and archive access; consult current runbook rather than assuming prior baseline state. Ensure 2027 activity/challenges continue, no reset of recording start or history. Complete recurring annual generation/publication/archive scheduling (pg_cron outstanding per prior rollout docs; verify current status). Preserve previous editions; no year-specific hardcoding. Optional admin preview/presentation adjustments. Do not perform production SQL, flag changes or cron changes without explicit permission.

## New requests from Kit — Dec 25
### Personal Activity and Wrapped editing (suggested early January, or alongside NYE if feasible)
- Greater controls to delete from Personal Activity and remove logged stuff from Wrapped.
- Small pencil icon at top right to enter edit mode for personal activity.
- Proposed controls: correct activity type/date, delete individual records, exclude incorrect logs from Wrapped. Distinguish activity deletion/exclusion from deleting media or membership; no accidental collection mutation.
- Define whether exclusion affects only Wrapped or also challenges/statistics; preserve audit/privacy and consistency, permissions, confirmation/recovery and deduplication. Do not silently rewrite sealed editions. Any archived-edition correction policy needs explicit product approval; proposed default is preserve sealed archives. User has requested controls, not a specific storage implementation.

### Collection management (suggested January; Create Shelf redesign belongs with NYE)
- Change how a new shelf is created to support the new shelf types.
- Unify Enrich Details and Enrich Poster into one Enrich button. Preserve manual edits, existing provider identity, canonical defaults vs personal overrides, and ability to accept/reject proposed changes; do not overwrite unrelated fields. Reuse provider request/caching where possible; avoid redundant requests. Investigate existing behavior first.
- When an item is logged in a designated logging shelf and already exists in the user's Watchlist, prompt whether to remove it from Watchlist. Cover explicit Log Item and direct Add Item logging; canonical verified identity with safe provisional matching; never remove another user's copy or unrelated memberships. Avoid duplicate consumption, accidental removal, or repeated prompts on retry. Declining leaves Watchlist unchanged. Preserve existing origin-removal behavior and permissions.

### International streaming (suggested January–February)
- Add other-country support for Where to Watch streaming availability.
- Proposed per-account saved country preference (Australia default for existing users) plus temporary country viewing without changing default. Confirm UX and defaults with Kit. Ensure provider region codes, cache keys, request deduplication, accurate availability labels, and graceful unsupported regions. Do not confuse streaming country with timezone, locale, or account location.

### Christmas in July (part of Update 3B)
- User requests a weeklong seasonal shelf centred around mid-July, prioritising Australian and/or Christmas movies, with Christmas decorations for the same week.
- Proposed annual dates July 12–18 inclusive, Australia/Sydney; not yet confirmed. Prioritize Australian Christmas films within Christmas content; whether to include non-Christmas Australian films is open. Optional Australian winter Christmas visual variation, not mandatory.
- Reuse seasonal metadata and matching infrastructure, distinct from December Christmas schedule. Ensure no overlap/priority regressions, correct Sydney boundaries, theme and shelf activation/deactivation together, and desktop/mobile/TV compatibility where applicable.

## Other scheduled updates
- Update 3B global seasonal themes: New Year's, Valentine's Day, Easter, Halloween, April Fools; prioritize by actual calendar dates (Halloween later in year), Christmas in July as above. Existing seasonal shelves are already implemented; global visual themes remain separate. April Fools shelf window Apr 1–7; verify current calendar definitions.
- Apr 1: Doomscroll, single-item media discovery experience; details TBD.
- Before Apr 25: Birthday Update, club birthday celebrations and Member's Choice.
- TBD: Tier Lists, separate library type, not shelf type; custom tier boards, editable tier names/colors, drag-and-drop posters. Further design TBD.
- Dec 2027: Wrapped 2027, full-year statistics, challenges, milestones, annual comparisons and club awards, subject to actual data and approved design.

## Technical backlog
- Finish canonical rollout device checks (authenticated desktop/mobile, TV and Android TV WebView), soak and conflict review, then explicit permanent-publication approval.
- Automatic database backups via GitHub Actions after Kit returns; verify existing backups and restore strategy, never assume backup success.
- Deployment/service-worker cache reliability: stale shell/navigation bundles, preserve artwork caching, avoid manual hard refresh; no confirmed fix.
- Add Item search latency: partially addressed by catalogue-first lookup and backend optimizations; measure remaining latency before changes.
- Annual Wrapped scheduling and cutoff verification as above.
- Review latest source for any completed backlog items before opening implementation work.

## Working agreement
Kit is travelling and using a phone; keep handoff prompts short, link SQL rather than asking to paste huge scripts. Supabase integration can apply approved exact migrations directly; no production changes without explicit approval. Use fresh main and new draft code PRs per AGENTS.md; do not merge code PRs, deploy, change flags or run state-changing production SQL without explicit permission. Docs-only exception as stated in AGENTS.md. Use established UI, safe optimistic updates, privacy/ownership, canonical identity and Sydney annual boundaries. Mandatory checks and targeted desktop/mobile browser checks per AGENTS.md; disclose unavailable device checks. Avoid unnecessary subagents or broad unrelated refactors. Do not implement entire roadmap in one PR; agree next scope with Kit. Dates/groupings and proposed design details above are planning suggestions unless explicitly confirmed. No code or production changes authorized by this handover.
