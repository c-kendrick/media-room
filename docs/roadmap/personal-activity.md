# Personal Activity shelf

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/backend.md)

Part of the **Personal Collections** roadmap section.

## Objective

Show the owner’s chronological activity in a personal library using the existing Activity Management controls.

## Before implementation

Start from the latest main. Trace Club Activity, date sorting, event visibility, pagination, and the owner-only edit and delete operations. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Define the intended activity types and whether the shelf can be shown to visitors. Reuse the signed-in owner’s edit and delete rules, including for administrators, and preserve the distinction between occurrence date and recording timestamp.

## Verification and handoff

Verify dated and undated events, pagination, privacy, owner edits, replay protection after deletion, and visibility after an item is moved or binned. Keep Club Activity working independently.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.
