# Update 5 — Global seasonal themes

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/constraints.md)

Part of the **Other scheduled updates** roadmap section.

## Objective

All six installments are implemented and merged; hosted feature registrations verified on 26 December 2026. New Year's is fully published; the other five were unpublished at verification. Hosted visual/device checks are not independently verified. No further implementation or registration work is planned for Update 5.

Merged installments: [5A #289](https://github.com/c-kendrick/media-room/pull/289), [5B #296](https://github.com/c-kendrick/media-room/pull/296), [5C #298](https://github.com/c-kendrick/media-room/pull/298), [5D #300](https://github.com/c-kendrick/media-room/pull/300), [5E #301](https://github.com/c-kendrick/media-room/pull/301), [5F #302](https://github.com/c-kendrick/media-room/pull/302). Future interactive enhancements belong to [Update 12](interactive-seasonal-themes.md).

## Historical implementation guidance (retain for future changes)

Start from the latest main. Inventory existing theme hooks, seasonal shelves and current calendar definitions. Verify the April Fools shelf window of Apr 1–7 and consult the Christmas in July brief. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Sequence themes by actual dates and agree theme windows and priority. Account for variable Easter dates and use Sydney boundaries. Coordinate decorative assets with existing seasonal shelves and navigation.

## Mandatory visual standard for every installment

**Decorate existing architecture; never introduce new architecture solely for decoration.** December Christmas is the benchmark for decoration density, integration and visual richness; the approved New Year's revision in #289 is a second implementation reference. Inspect both actual themes before designing. Use distinct holiday-specific motifs, with existing logo, toolbar edge/central ornament, header, sidebar foot and background as appropriate. No new banners, sections, cards or reserved layout space solely for decoration; preserve existing content positions, navigation, controls, walnut/ivory aesthetic and legibility. Avoid overly pale ornaments; noninteractive layers must not intercept input. Respect reduced motion, performance, mobile and applicable TV. Christmas in July may reuse Christmas artwork. These constraints do not prohibit separately approved functional seasonal shelves.

Each installment must register in administrator Features, default unpublished/admin-preview-only, support preview outside its calendar window, and preserve manual Publish/Fully Publish controls, Sydney boundaries and overlap/restoration behavior. Never publish automatically.

## Verification and handoff

For each installment capture actual browser screenshots in three matching states: no seasonal theme, proposed theme enabled, and December Christmas enabled. Each state requires desktop 1440×900, mobile 390×844 and full-page desktop, with identical fictional fixture content, viewport and initial scroll position. Include close-ups where useful. Compare layout dimensions and positions against the undecorated baseline; compare decoration density and integration against Christmas. Inspect screenshots before submission and fix inadequate designs. Commit PNGs under docs/previews/update-5<letter>/ (explicitly authorized for these reviews) and link directly in the draft PR and final handoff. No mockups, secrets or production flag changes. Keep draft unmerged pending Kit's visual approval.


Verify on/off boundaries, overlaps, contrast, reduced motion, and desktop, mobile and applicable TV layouts.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.

## Follow-up event requirements
Completed in #296: New Year's shelf and theme aligned to Dec 28 through Jan 1 inclusive, Sydney time (exclusive end Jan 2 midnight). PR reports boundary tests passed; hosted browser verification pending. Minor/incidental shelves remain shelf-only, with no global theme. April Fools 5D covers decorations and existing shelf only; pranks belong to [Update 8](doomscroll.md). All April Fools seasonal elements (shelf, decorations, pranks) recur Apr 1–7 inclusive Sydney, ending Apr 8 midnight. Implemented in #300: during Easter overlap, April Fools decorations take priority, both eligible shelves remain, and any still-eligible theme is restored on exit. Classify April Fools and Christmas in July as major seasonal events. Discuss specific April Fools pranks with Kit during Update 8.
