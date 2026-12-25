# Personal Favourite Four

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/features.md)

Part of the **Personal Collections** roadmap section.

## Objective

Build a personal shelf with four prominent posters selected and ordered by the owner.

## Before implementation

Start from the latest main. Inspect existing poster cards, item pickers, library visibility and the Club Favourites flow for reusable pieces. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Keep selection manual. Confirm how partially filled shelves and unavailable or deleted selections should display. Keep personal selections independent of the member’s Club Favourite and any derived rating ranks.

## Verification and handoff

Verify selection, replacement, ordering, missing artwork, unavailable items and visibility in owner and permitted visitor views on desktop and mobile.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.
