# Tier Lists library

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/architecture.md)

Part of the **Other scheduled updates** roadmap section.

## Objective

Plan a distinct Tier Lists library with custom boards and movable poster cards.

## Before implementation

Start from the latest main. Read the existing library model, shelf ordering and drag-and-drop behavior. Identify where the new library type needs explicit compatibility handling. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Confirm board ownership and visibility, item sourcing, duplicates, tier naming, colours and ordering. Specify keyboard and touch alternatives to dragging. Resolve how boards handle unavailable items and revisions.

## Verification and handoff

Test tier creation, renaming and ordering, adding and moving posters, permission failures and reload recovery. Verify existing library types and mobile layout.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.
