# Deployment and service-worker cache reliability

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/development.md)

Part of the **Technical backlog** roadmap section.

## Objective

Diagnose stale app shells or navigation bundles after a website deployment.

## Before implementation

Start from the latest main. Inspect current deployment assets, service-worker registration, caches and version transitions. Reproduce the issue across two consecutive builds where possible. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Keep artwork caching and the expected offline experience. Ensure old entry points can recover after publishing a new bundle without requiring a manual hard refresh. Assess TV and installed app behavior where they use the same worker.

## Verification and handoff

Test upgrade from the preceding release, cold loads, offline-to-online recovery, artwork cache hits and a failed asset fetch.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.
