# Featured Item shelf

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/features.md)

Part of the **Personal Collections** roadmap section.

## Objective

Build a shelf for one prominent item with optional text beside it.

## Before implementation

Start from the latest main. Inspect item pickers and the existing review, description and personal override fields. Check which text a visitor may see. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Support the owner’s review, official description, custom text or no text. Confirm the default text source and whether copied shelves retain custom text. Treat independently named and reorderable instances as the proposal to confirm.

## Verification and handoff

Verify each text source, long text and missing artwork at narrow widths. Check multiple instances, private review visibility, reordered shelves and a featured item that becomes unavailable.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.


## Notes and spoilers dependency
Reuse the shared notes and spoiler protection introduced in [Update 6 — Notes & Reviews](notes-reviews.md). When displaying a user's note/review, preserve visibility and hide spoiler-designated text until explicitly revealed; refresh resets reveal state. Official descriptions and custom text are distinct from shared notes.
