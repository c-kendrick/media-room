# International streaming availability

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/features.md)

Part of the **International streaming** roadmap section.

## Objective

Add country selection to Where to Watch.

## Before implementation

Start from the latest main. Trace the current provider region, availability labels, cache keys and account preferences. Inventory the provider’s supported regions. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Confirm whether and how to save the country per account. Australia as the existing default and temporary preview without changing the saved setting are proposals to confirm. Use provider region codes and include the requested region in cached results and request deduplication.

## Verification and handoff

Switch between supported countries with different results. Check empty and unsupported regions, offline errors, cross-device preference behavior if approved, and independent cache results.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.
