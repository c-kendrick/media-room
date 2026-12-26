# Christmas in July

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/features.md)

Completed Update 5E, merged [#301](https://github.com/c-kendrick/media-room/pull/301). Hosted `christmas_in_july` registration verified unpublished on Dec 26. One combined shelf and coordinated reused Christmas artwork are implemented with a shared release gate; December Christmas retains its own schedule. Hosted visual/device checks not independently verified. Future interactions belong to [Update 12](interactive-seasonal-themes.md).

## Objective

Show a weeklong mid-July seasonal shelf with coordinated Christmas decorations.

## Historical implementation guidance

Start from the latest main. Inspect seasonal metadata, theme activation and December Christmas behavior. Use confirmed July 12–18 inclusive Australia/Sydney dates. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Mandatory [Update 5 visual and screenshot standard](global-seasonal-themes.md) applies to 5E, including three-state comparison, unchanged layout and separate administrator publication gating.

Use one combined shelf, prioritising Australian Christmas films/TV, then other Christmas films/TV, then Australian non-Christmas films/TV. Coordinate shelf and decoration activation and evaluate the optional Australian winter presentation against the existing design.

## Verification and handoff

Test both Sydney boundaries, schedule collisions, desktop and mobile, and TV where the surface is shared. Check that the December event follows its own schedule.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.

## Confirmed shelf selection and dates
Use existing club catalogue and seasonal matching: Australian Christmas film/TV first, other Christmas film/TV second, Australian non-Christmas film/TV third. Deduplicate and preserve visibility, personal ratings and canonical identity. Do not import unrelated titles or invent metadata. July 12–18 inclusive Sydney is confirmed. Use exactly one shelf, not three; its subtitle explains all three criteria (e.g. Australian Christmas stories, Christmas favourites and Australian cinema).
