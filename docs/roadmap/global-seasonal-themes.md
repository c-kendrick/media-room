# Update 3B global seasonal themes

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/constraints.md)

Part of the **Other scheduled updates** roadmap section.

## Objective

Plan global New Year’s, Valentine’s Day, Easter, Halloween and April Fools visual themes.

## Before implementation

Start from the latest main. Inventory existing theme hooks, seasonal shelves and current calendar definitions. Verify the April Fools shelf window of Apr 1–7 and consult the Christmas in July brief. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Sequence themes by actual dates and agree theme windows and priority. Account for variable Easter dates and use Sydney boundaries. Coordinate decorative assets with existing seasonal shelves and navigation.

## Verification and handoff

Verify on/off boundaries, overlaps, contrast, reduced motion, and desktop, mobile and applicable TV layouts.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.
