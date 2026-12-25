# Update 8 — April Fools Update

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/features.md)

Part of the **Other scheduled updates** roadmap section.

## Objective

Launch permanent Doomscroll single-item media discovery on Apr 1 alongside annually recurring April Fools pranks. Coordinate with Update 5D decorations and shelf. All seasonal April Fools elements recur Apr 1–7 inclusive Sydney, ending Apr 8 midnight. Doomscroll remains available after the event.

## Before implementation

Start from the latest main. Review the existing Pick an item control and discovery, search, visibility and navigation behavior. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Confirm the item pool, eligibility, entry and exit, gestures and controls, repetition, and whether any state persists. Reuse existing media cards or item details where they fit. Establish how the feature behaves once the pool is exhausted.

Agree exact harmless, reversible pranks with Kit before implementation. No actual data changes, fake security/payment alerts, blocked controls or persistent effects. Register major features in administrator Features, unpublished by default; keep permanent Doomscroll availability separate from recurring prank eligibility and test preview/restoration and calendar boundaries.

## Verification and handoff

Validate a proposed interaction on mobile and desktop, including keyboard alternatives, empty pools and inaccessible items. Cover TV if the agreed entry point is available there.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.
