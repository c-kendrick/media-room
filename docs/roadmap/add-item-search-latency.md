# Add Item search latency

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/features.md)

Part of the **Technical backlog** roadmap section.

## Objective

Measure remaining Add Item latency before choosing changes.

## Before implementation

Start from the latest main. Trace catalogue-first lookup, external fallback and exact provider selection on the supported media types. Record baseline request counts and representative fast and slow timings. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Use evidence to isolate the slow path. Preserve exact identity, keyboard submission, manual entry and error recovery. Make only changes supported by the measurements.

## Verification and handoff

Compare repeated and cold lookups before and after any change. Include a miss, an ambiguous candidate and a simulated provider timeout at desktop and mobile widths.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.
