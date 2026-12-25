# Create Shelf for Personal Collections

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/features.md)

Part of the **Personal Collections** roadmap section.

## Objective

Redesign Create Shelf so owners can choose and configure the six shelf types in a compatible personal library.

## Before implementation

Start from the latest main. Trace the existing create, edit, reorder, move, copy and Bin flows. Identify which options belong to the library and which belong to the shelf. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Keep existing shelves editable and ordered. Show only fields relevant to the chosen shelf type and follow the existing walnut and ivory design. Coordinate the shared shelf contract with the six individual briefs. Confirm which types can be copied, moved, shared or duplicated before implementing those operations.

## Verification and handoff

Create and reorder multiple shelf types at desktop and mobile widths. Verify existing normal shelves, custom terminology, invalid configuration, keyboard use, and recovery after a failed save.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.
