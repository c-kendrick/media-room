# Sydney rollover and recurring Wrapped scheduling

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/backend.md)

Part of the **Rollover** roadmap section.

## Objective

Verify the Jan 1, 2027 Sydney rollover and define a recurring generation, publication and archival workflow.

## Before implementation

Start from the latest main. Check hosted recording, scheduler and archive state first. The roadmap records Wrapped 2026 as already sealed and activity as already active. Read the Wrapped runbook and inspect scheduler jobs before proposing changes. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Observe post-midnight behavior where possible. Design year-aware generation, publication and archival with safe reruns and recovery after partial failure. Keep the existing recording start, previous editions and sealed archives intact. Treat preview or presentation changes as optional.

## Verification and handoff

Test Sydney boundaries, repeat jobs, partial failures, privacy, archive access and previous-year preservation. Document any approved operator steps separately.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.
