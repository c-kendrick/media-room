# Update 6 — Notes & Reviews

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md)

**Status:** Merged [#306](https://github.com/c-kendrick/media-room/pull/306); production migration applied and verified 29 December 2026. Feature registration `notes_reviews` remains unpublished at verification (`live=false`, `permanently_live=false`). Signed-in production preview/save and live deployment not independently verified. [Implementation report](https://github.com/c-kendrick/media-room/pull/306#issuecomment-8173711967). The requirements below are retained as the implemented scope and regression reference, not instructions to repeat implementation. Major feature release remains controlled by Kit.

## Confirmed user experience
- Add a dedicated button beside Social and Log in the item drawer: **Add a note** when empty, **Notes** when a note exists.
- Open a dedicated notes screen with heading **Notes** and textbox placeholder **Notes, thoughts & reviews**. Do not rename the feature to Reviews.
- Use the same underlying notes as Edit Item; existing notes appear in the dedicated editor and edits from either surface remain synchronized. Preserve existing canonical/personal ownership semantics and existing notes.
- Provide **This note contains spoilers** while adding or editing a note. Persist the spoiler designation with the note, not the reveal state. Hide designated text until the reader explicitly clicks/taps to reveal it. Refreshing the page resets reveal state to hidden; do not persist reveal preferences.
- Apply protection everywhere the note appears, including Social, Club Activity and future Featured Item shelves. Avoid accidental exposure in previews or snippets; spoiler hiding is not a substitute for authorization.
- Adding a note generates a Club Activity entry. Avoid duplicate entries for typo corrections or ordinary edits; define safe idempotent behavior and test both editing entry points. Respect existing note visibility, club membership and ownership permissions.
- Support films, television, books and games equally. Reuse established walnut/ivory components, responsive layouts and safe optimistic updates. Inspect existing notes storage, canonical overrides and activity contracts before implementing; add database changes only if necessary.

## Verification and handover
Follow ALL AGENTS.md rules, including verification, publication and reporting. Test existing notes preservation, both editor paths, spoiler designation and reveal/reset, all note display surfaces, ownership/visibility, activity creation and duplicate prevention, and feature gating. Capture actual browser screenshots on desktop (1440×900) and mobile (390×844) using fictional data: item drawer, empty editor, existing note editor, hidden spoiler, revealed spoiler, corresponding Club Activity entry. Commit screenshots under docs/previews/update-6-notes/ and link directly in the draft PR and report so Kit can inspect them. No mockups or production data. Leave draft unmerged and feature unpublished. Publish full report in the PR, verify retrieval, end with actual agent, exact model and intelligence/reasoning level (Unknown if unverifiable). Return a short standalone copyable retrieval pointer with repo, PR/report comment link or ID, head SHA and verdict.
