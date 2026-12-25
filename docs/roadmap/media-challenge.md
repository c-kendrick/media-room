# Media Challenge shelf

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/backend.md)

Part of the **Personal Collections** roadmap section.

## Objective

Track progress towards a user-defined goal from Media Activity, such as reading 20 books in a year.

## Before implementation

Start from the latest main. Inspect consumption types, canonical identity, occurrence dates and owner corrections before choosing counting rules. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Confirm counting of repeat consumption, starts versus completions, unknown dates and scope by category. Support the proposed annual, time-limited and indefinite periods after their semantics are agreed. Treat scope to a curated shelf as an open choice, including how membership changes affect progress.

## Verification and handoff

Test interval boundaries in Sydney, repeat events, distinct canonical works, corrections and deletions, and the transition through a goal threshold. Verify that private activity stays within its agreed audience.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.
