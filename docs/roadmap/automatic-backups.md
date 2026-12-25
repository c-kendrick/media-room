# Automatic database backups

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/backend.md)

Part of the **Technical backlog** roadmap section.

## Objective

Plan GitHub Actions database backups after Kit returns.

## Before implementation

Start from the latest main. Inventory any existing hosted and external backups, retention and last verified restore. Confirm backup destination, credentials and access model before scheduling. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Define cadence, retention, failure reporting and restoration. Keep database contents and credentials out of logs and public artefacts. Validate a restore in an isolated database before relying on the schedule.

## Verification and handoff

Run a controlled backup and restore, check schema and representative data, and exercise expired credentials or missing output. Record the actual recovery steps and remaining gaps.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.
