# Merged enrichment optimization rollout

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/features.md)

Part of the **Technical backlog** roadmap section.

## Objective

Verify and complete the hosted rollout of the merged bulk enrichment optimization when approved.

## Before implementation

Start from the latest main. Read PR #276 and compare its source with the currently deployed enrich-details function. Deploy work is needed only if the change is still pending. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Confirm the exact revision and project before seeking deployment approval. The merged change limits candidate work and RAWG requests; verify current release requirements from the diff.

## Verification and handoff

After an approved deployment, verify the active revision, authentication behavior and, where permitted, an authorised bulk enrichment check without exposing private data.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.
