# Unified Enrich action

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/features.md)

Part of the **Collection management** roadmap section.

## Objective

Combine Enrich Details and Enrich Poster behind one item-level action.

## Before implementation

Start from the latest main. Trace current provider lookup, exact identity selection, caching, batch enrichment, manual edit and confirmation flows. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Present proposed changes for review and preserve the ability to accept or reject individual changes. Respect provider identity, canonical defaults and personal overrides. Reuse compatible requests and keep manual controls and partial provider failures recoverable.

## Verification and handoff

Test Books, Video Games, Film and TV with both providers succeeding and either failing. Verify selective acceptance, no unrelated overwrites, retry and provider request counts.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.
