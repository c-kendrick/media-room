# Birthday Update and Member’s Choice

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/features.md)

Part of the **Other scheduled updates** roadmap section.

## Objective

Design club birthday celebrations and Member’s Choice for the proposed release before Apr 25.

## Before implementation

Start from the latest main. Inspect current member settings, Club visibility, Club Favourites and seasonal presentation. Confirm whether an appropriate birthday preference already exists. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Agree on consent, visibility, who selects Member’s Choice, and what happens when birthdays overlap or a member has no selection. Set a timezone and display window with Kit before scheduling.

## Verification and handoff

Verify missing or private birthdays, opt-out, simultaneous birthdays, Sydney boundary behavior if chosen, and Club membership access.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.
