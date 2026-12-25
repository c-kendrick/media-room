# Wrapped-only exclusions

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/constraints.md)

Part of the **Independent feature updates** roadmap section.

## Objective

Resolve the product policy for excluding an activity record from Wrapped while retaining its ordinary activity history.

## Before implementation

Start from the latest main. Read the deployed owner-only Activity Management contract and the annual Wrapped data and archive boundaries. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Get approval for who can exclude or restore a record, whether the choice is year-specific, and how it affects live statistics and challenges. Define how the UI explains the difference between exclusion and deleting an activity. Preserve sealed archives.

## Verification and handoff

Once policy is approved, verify owner and peer access, exclusion and restoration, retry behavior, live statistics and challenge results under the agreed policy, and an unchanged sealed archive.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.
