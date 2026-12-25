# Canonical rollout device checks and soak

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/canonical-title-foundation.md)

Part of the **Technical backlog** roadmap section.

## Objective

Complete rollout verification before seeking explicit approval for permanent publication.

## Before implementation

Start from the latest main. Read the canonical foundation, dependency inventory and assessment results. Verify current state for both Canonical Titles and Canonical Identity. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Exercise authenticated desktop, mobile, TV and Android TV WebView. Observe the write soak, check provisional and verified identities, and review metadata conflicts as appropriate. Record the current reversible state and evidence for the approval decision.

## Verification and handoff

Verify ordinary saves, retries, imports and reads across devices, provisional fallback, administrator preview where relevant, and separation of users’ personal metadata.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.
