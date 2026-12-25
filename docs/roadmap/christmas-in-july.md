# Christmas in July

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/features.md)

Part of the **Christmas in July** roadmap section.

## Objective

Show a weeklong mid-July seasonal shelf with coordinated Christmas decorations.

## Before implementation

Start from the latest main. Inspect seasonal metadata, theme activation and December Christmas behavior. Confirm the proposed July 12–18 inclusive Australia/Sydney dates. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Mandatory [Update 5 visual and screenshot standard](global-seasonal-themes.md) applies to 5E, including three-state comparison, unchanged layout and separate administrator publication gating.

Prioritise Australian Christmas films within Christmas content. Get a decision on including Australian non-Christmas films. Coordinate shelf and decoration activation and evaluate the optional Australian winter presentation against the existing design.

## Verification and handoff

Test both Sydney boundaries, schedule collisions, desktop and mobile, and TV where the surface is shared. Check that the December event follows its own schedule.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.

## Proposed shelf selection order (pending Kit confirmation)
Use existing club catalogue and seasonal matching: Australian Christmas film/TV first, other Christmas film/TV second, optionally Australian non-Christmas film/TV third (explicit decision still required). Deduplicate and preserve visibility, personal ratings and canonical identity. Do not import unrelated titles or invent metadata. July 12–18 remains proposed.
