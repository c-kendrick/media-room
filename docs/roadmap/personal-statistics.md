# Personal Statistics shelf

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/constraints.md)

Part of the **Personal Collections** roadmap section.

## Objective

Build a configurable shelf of compact, live statistics in the style of Wrapped.

## Before implementation

Start from the latest main. Inventory existing statistics and their sources. Identify which can be computed from authorised catalogue state and Media Activity. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Agree on the supported metrics, period choices, eligibility and whether visitors can see each metric. Explain empty or incomplete periods in the UI. Reflect activity corrections using existing data and Sydney calendar boundaries for year-based views.

## Verification and handoff

Exercise zero and partial data, custom libraries, boundary dates, private items, and corrected or deleted activity. Compare figures against known fixtures.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.
