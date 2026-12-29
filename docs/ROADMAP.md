# Media Room — Product roadmap

**Mandatory feature screening:** Every new major user-facing feature or substantial visual update (including each seasonal theme) must be registered in the existing administrator Features tab and default to unpublished/admin-preview-only. Ordinary users must not receive the feature until Kit explicitly publishes it through the website's Features controls. Merging or deploying implementation code is not publication. Reuse the existing release registry, preview and dependency mechanisms; enforce relevant access boundaries server-side, preserve existing published features, and keep calendar eligibility separate from publication. Never auto-publish, Fully Publish, retire a gate, or change production release state on Kit's behalf without explicit authorization. Routine bug fixes, maintenance and minor refinements to existing features do not require a new gate unless requested; ask if classification is genuinely unclear.

As of 29 December 2026. Living product plan, not authorization to implement or deploy everything. Read [AGENTS.md](../AGENTS.md) and the [engineering index](engineering/README.md) first. Confirm current source and hosted state before implementation; do not redo merged work.

## Numbered release plan

Numbers follow the intended first release of each update; seasonal installments span the year and may interleave with later updates. Dates are planning targets, not commitments. Completed updates 1–4 retain their scope; old Update 6 is now Update 4. Standalone completed improvements remain recorded below.

| Update | Scope | Target | Status |
| --- | --- | --- | --- |
| 1 | Home Redesign | 2026 | Complete |
| 2 | Wrapped 2026 | 2026 | Complete |
| 3 | Seasonal Shelves & Cinema Spotlights (formerly 3A) | 2026 | Complete |
| 4 | Club Activity & Favourites (formerly 6) | 2026 | Complete |
| 5 | Global Seasonal Themes | 2027, installments below | Complete (implementation) |
| 6 | Notes & Reviews | 2026 | Complete (implementation; unpublished at verification) |
| 7 | Media Utilities: International Streaming, Unified Enrichment | January–February | Planned |
| 8 | Personal Collections & 2027 Tracking | After Kit returns home | Planned |
| 9 | April Fools Update: Doomscroll & Pranks | April 1 | Planned |
| 10 | Birthday Update & Member's Choice | Before April 25 | Planned |
| 11 | Tier Lists | Unscheduled; provisional before year-end | Planned |
| 12 | Wrapped 2027 | December 2027 | Planned |
| 13 | Interactive Seasonal Themes | Unscheduled | Planned |

Update 5 installments (each independently releasable; all follow the mandatory [seasonal visual and screenshot standard](roadmap/global-seasonal-themes.md)):
- 5A — New Year's theme (Dec 28–Jan 1 Sydney): merged [#289](https://github.com/c-kendrick/media-room/pull/289); hosted flag verified fully published on Dec 26.
- 5B — Valentine's Day theme (Feb 11–17 Sydney): merged [#296](https://github.com/c-kendrick/media-room/pull/296); hosted flag migration verified unpublished.
- 5C — Easter theme (Easter Sunday −7/+6 days inclusive Sydney): merged [#298](https://github.com/c-kendrick/media-room/pull/298); hosted flag migration verified unpublished.
- 5D — April Fools theme (April 1–7 inclusive Sydney): merged [#300](https://github.com/c-kendrick/media-room/pull/300); hosted flag verified unpublished. Decorations and existing shelf; initial pranks belong to Update 9.
- 5E — Christmas in July (July 12–18 inclusive Sydney): merged [#301](https://github.com/c-kendrick/media-room/pull/301); hosted flag verified unpublished.
- 5F — Halloween theme (October 1–31 inclusive Sydney): merged [#302](https://github.com/c-kendrick/media-room/pull/302); hosted flag migration verified unpublished.

All six installments are implemented and merged; hosted feature registrations verified on 26 December 2026. New Year's is fully published; the other five were unpublished at verification. Hosted visual/device checks are not independently verified. No further implementation or registration work is planned for Update 5.

Easter precedes April Fools in 2027; recurring holiday dates can vary. Engineering work is a parallel backlog, not a numbered product release. Wrapped-only exclusions remain an unapproved scope decision, to be considered alongside Update 8 or 12 rather than silently implemented.

## Completed or implemented
- Update 6: Notes & Reviews implemented and migrated; see status below.
- Shelf subtitle refinement [#308](https://github.com/c-kendrick/media-room/pull/308): 89 shelves audited, 41 subtitles improved; definitions/tests only, no SQL. Home for Christmas retained its existing subtitle for mobile compatibility. Live rendering not independently verified.
- Update 5: all six recurring global seasonal themes implemented; publication remains independently controlled in Features. See the installment list above.
- Update 1: Home redesign, Christmas shelf and decorations (Dec 1–27 Sydney), administrator Features controls.
- Update 2: Wrapped 2026, four chapters (Your Year, The Club's Year, Behind the Numbers, The Yearbook), read-only real-shelf presentation, no autoplay, Home entry, archive and cutoff preservation. Verify annual automation and actual cutoff separately.
- Update 3 (formerly 3A): 36 seasonal shelves, 52 weekly Cinema Spotlights, metadata classification and refresh, collection attribution, viewer-specific ratings (#239). Seasonal shelves are distinct from global themes.
- Update 4 (formerly 6): Club Activity, Club Favourites, sticky Home navigation, Return to Top. Existing Club Favourites is distinct from the proposed personal Favourite Four.
- Media Activity, per-user/per-category logging destinations, explicit Log Item, optional dates, chronological sorting with same-date manual ordering. Verify any outstanding same-date regression before changing.
- Add Item: Film & TV title search, provider identity, manual entry and enrichment, optimistic saving/recovery and Enter search (#238, #240). Direct additions to designated logging shelves record watched/reading_finished/played, suppress redundant addition events while retaining unrelated shelf/rating/ownership events (#241). Hosted permission fix #242 replaces custom settings with private transaction-scoped context. Corrected migration applied successfully via Supabase integration; authenticated RPC access, anonymous denial, private schema protection, RLS and unchanged recording start verified. #241/#242 merged. Live consumption test not independently performed.
- Canonical catalogue: #245/#250/#251 foundation, app integration and identity consumers; #255/#257/#260/#265/#269/#270 follow-up fixes; #271 latest rollout documentation. Shared verified title identity, provisional fallback, personal overrides shared across user's copies, import canonical defaults or source user's metadata, ratings/social identity, reconciliation and performance. Do not merge ambiguous titles or overwrite personal metadata. Read [canonical title foundation](engineering/canonical-title-foundation.md) and [dependency inventory](engineering/canonical-title-dependencies.md) for exact hosted state. Remaining device/soak checks, metadata conflict review as appropriate, irreversible feature publication only after explicit approval. No assumption that merged equals fully published.
- Books and Games canonical coverage implemented and documented as deployed (#274, #275, #277): Open Library work and exact RAWG record identities, catalogue-first search and personal versions. Signed-in production smoke checks remain outstanding; #276 enrichment optimization is merged but its Edge deployment was pending in #277.
- Watchlist/Wishlist removal after successful logging implemented and merged ([#281](https://github.com/c-kendrick/media-room/pull/281)); Kit reports completion. Hosted migration/deployment not independently verified. See [feature index](engineering/features.md) for behavior and [backend guide](engineering/backend.md) for the contract.
- Standalone Activity Management implemented and merged ([#284](https://github.com/c-kendrick/media-room/pull/284)); Kit reports completion. Edit/delete own Club Activity, including date/type corrections, with owner-only server checks and deleted-request replay protection. Hosted rollout not independently verified. Future Personal Activity shelves reuse these controls.
- Club Watchlist reaction performance fix merged ([#285](https://github.com/c-kendrick/media-room/pull/285)); production timing and signed-in Club load require verification.
- Engineering knowledge base and concise AGENTS.md (#243/#264).

## Update 8 — Personal Collections — after Kit returns home
Personal Collections & 2027 Tracking. Six shelf types coexist and can be reordered in personal libraries. [Redesign Create Shelf](roadmap/create-shelf.md) to make selecting/configuring these types intuitive; use existing walnut/ivory visual language, responsive layouts and existing components.
1. [Normal Shelf](roadmap/normal-shelf.md): existing curated behavior; optional unchecked annual logging designation for the relevant year and media category. Preserve existing shelves and logging preferences; define migration/expiry semantics without deleting historical shelves or dates. Multiple libraries of same type must be handled correctly.
2. [Favourite Four](roadmap/favourite-four.md): four manually chosen prominent posters; personal shelf, not Club Favourites; no automatic highest-rated substitution.
3. [Featured Item](roadmap/featured-item.md): one prominent item with text beside it; choose own review, official description, custom text or none. Multiple individually named/reorderable instances proposed.
4. [Personal Activity](roadmap/personal-activity.md): own chronological feed, similar to Club Activity, respecting visibility and permissions. Reuse standalone Activity Management; the shelf is not a prerequisite for editing activity.
5. [Personal Statistics](roadmap/personal-statistics.md): configurable miniature live Wrapped-style statistics.
6. [Media Challenge](roadmap/media-challenge.md): automatic progress from Media Activity (e.g. 20 books in 2027), annual/time-limited/indefinite; optional specific curated shelf scope proposed. Define counting, dates, repeat consumption and correction behavior. Allow configuration for the relevant calendar year.
Manual curation matters; do not introduce generic automatically highest-rated shelves. Preserve meaningful historical selections, activity and milestones for future Wrapped without excessive tracking. Stage separate implementation PRs if appropriate; exact UI and data contracts require investigation and review.

## Rollover — Jan 1 2027 Sydney
Wrapped 2026 was sealed early on Dec 24 (see [canonical title foundation](engineering/canonical-title-foundation.md)); archival is complete. Production activity recording is already active with starts_at = -infinity, and the recording function has no 2026-only restriction. No new activation is needed for 2027; observe actual post-midnight behavior when possible. Preserve recording start and history. Personal Collections can wait until Kit returns home. Complete [recurring annual generation, publication and archive scheduling](roadmap/wrapped-rollover.md) (pg_cron outstanding per prior rollout docs; verify current status). Preserve previous editions; no year-specific hardcoding. Optional admin preview/presentation adjustments. Do not perform production SQL, flag changes or cron changes without explicit permission.

## Update 6 — Notes & Reviews (implemented)
- [Confirmed Notes & Reviews brief](roadmap/notes-reviews.md): dedicated item-drawer notes editor, shared existing notes, persistent spoiler designation with temporary reveal, Club Activity integration, duplicate prevention, all four media categories and desktop/mobile screenshot review. Implementation complete; Merged [#306](https://github.com/c-kendrick/media-room/pull/306); production migration applied and verified 29 December 2026. Feature registration `notes_reviews` remains unpublished at verification (`live=false`, `permanently_live=false`). Signed-in production preview/save and live deployment not independently verified. [Implementation report](https://github.com/c-kendrick/media-room/pull/306#issuecomment-8173711967).

## Independent feature updates
### Wrapped-only exclusions (separate decision)
- Owner-only Club Activity editing/deletion is implemented independently of Personal Collections. Remaining [Wrapped-only exclusion policy](roadmap/wrapped-exclusions.md) requires product approval: define effects on challenges/statistics, preserve sealed archives, and distinguish exclusion from activity or media deletion.

### Update 7 — Media Utilities: Unified Enrichment (suggested January; Create Shelf redesign belongs with Update 8)
- [Redesign Create Shelf](roadmap/create-shelf.md) to support the new shelf types.
- [Unify Enrich Details and Enrich Poster](roadmap/unified-enrichment.md) into one Enrich button. Preserve manual edits, existing provider identity, canonical defaults vs personal overrides, and ability to accept/reject proposed changes; do not overwrite unrelated fields. Reuse provider request/caching where possible; avoid redundant requests. Investigate existing behavior first.


### Update 7 — Media Utilities: International streaming (suggested January–February)
- [Add other-country support](roadmap/international-streaming.md) for Where to Watch streaming availability.
- Proposed per-account saved country preference (Australia default for existing users) plus temporary country viewing without changing default. Confirm UX and defaults with Kit. Ensure provider region codes, cache keys, request deduplication, accurate availability labels, and graceful unsupported regions. Do not confuse streaming country with timezone, locale, or account location.

### Completed Update 5E — Christmas in July
- The [Christmas in July brief](roadmap/christmas-in-july.md) covers the requested weeklong seasonal shelf centred around mid-July, prioritising Australian and/or Christmas movies, with Christmas decorations for the same week.
- Confirmed annual dates July 12–18 inclusive, Australia/Sydney. One combined shelf with a subtitle explaining Australian Christmas, other Christmas, and Australian non-Christmas film/TV, in that priority order. Optional Australian winter Christmas visual variation, not mandatory.
- Reuse seasonal metadata and matching infrastructure, distinct from December Christmas schedule. Ensure no overlap/priority regressions, correct Sydney boundaries, theme and shelf activation/deactivation together, and desktop/mobile/TV compatibility where applicable.

## Other scheduled updates
- [Update 5 global seasonal themes](roadmap/global-seasonal-themes.md): New Year's, Valentine's Day, Easter, Halloween, April Fools; prioritize by actual calendar dates (Halloween later in year), Christmas in July as above. Existing seasonal shelves are already implemented; global visual themes remain separate. All six installments are implemented; the shared visual standard remains the reference for future enhancements. April Fools shelf window Apr 1–7; verify current calendar definitions.
- Apr 1: [Update 9 — April Fools Update](roadmap/doomscroll.md), permanent Doomscroll single-item discovery and annually recurring harmless pranks (Apr 1–7 inclusive Sydney); exact pranks pending approval.
- Before Apr 25: [Birthday Update](roadmap/birthday-update.md), club birthday celebrations and Member's Choice.
- TBD: [Tier Lists](roadmap/tier-lists.md), separate library type, not shelf type; custom tier boards, editable tier names/colors, drag-and-drop posters. Further design TBD.
- Dec 2027: [Wrapped 2027](roadmap/wrapped-2027.md), full-year statistics, challenges, milestones, annual comparisons and club awards, subject to actual data and approved design.

- TBD: [Update 13 — Interactive Seasonal Themes](roadmap/interactive-seasonal-themes.md), recurring interactive enhancements across the existing seasonal themes, especially expanded April Fools pranks. Initial Update 9 pranks remain in scope; exact interactions and release date TBD.

## Technical backlog
- Finish [canonical rollout device checks](roadmap/canonical-rollout.md) (authenticated desktop/mobile, TV and Android TV WebView), soak and conflict review, then explicit permanent-publication approval.
- [Automatic database backups via GitHub Actions](roadmap/automatic-backups.md) after Kit returns; verify existing backups and restore strategy, never assume backup success.
- [Deployment and service-worker cache reliability](roadmap/deployment-cache-reliability.md): stale shell/navigation bundles, preserve artwork caching, avoid manual hard refresh; no confirmed fix.
- [Add Item search latency](roadmap/add-item-search-latency.md): partially addressed by catalogue-first lookup and backend optimizations; measure remaining latency before changes.
- [Annual Wrapped scheduling](roadmap/wrapped-rollover.md) remains outstanding; 2026 archive is already sealed.
- [Deploy the merged #276 enrichment optimization](roadmap/enrichment-optimization-rollout.md) if still pending; verify hosted state first.
- Review latest source for any completed backlog items before opening implementation work.

## Working agreement
Kit is travelling and using a phone; keep handoff prompts short, link SQL rather than asking to paste huge scripts. Supabase integration can apply approved exact migrations directly; no production changes without explicit approval. Use fresh main and new draft code PRs per AGENTS.md; do not merge code PRs, deploy, change flags or run state-changing production SQL without explicit permission. Docs-only exception as stated in AGENTS.md. Use established UI, safe optimistic updates, privacy/ownership, canonical identity and Sydney annual boundaries. Mandatory checks and targeted desktop/mobile browser checks per AGENTS.md; disclose unavailable device checks. Avoid unnecessary subagents or broad unrelated refactors. Do not implement entire roadmap in one PR; agree next scope with Kit. Dates/groupings and proposed design details above are planning suggestions unless explicitly confirmed. No code or production changes authorized by this handover.

## Seasonal follow-ups
Completed in #296: aligned New Year's shelf and theme to Dec 28–Jan 1 inclusive Sydney. Existing incidental shelves remain shelf-only, no sitewide theming. Update 5D covers decorations and shelf; Update 9 covers playful reversible April Fools pranks, exact ideas pending approval. All April Fools seasonal elements recur Apr 1–7 inclusive Sydney; Doomscroll remains permanent after launch; 5E includes catalogue-based Christmas in July shelf, confirmed single-shelf selection priorities and dates in its brief. See [shared seasonal guide](roadmap/global-seasonal-themes.md) and [July brief](roadmap/christmas-in-july.md).
