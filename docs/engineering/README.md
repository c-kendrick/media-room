# Media Room engineering knowledge base

Use the page that matches the task.

| If you need to… | Start here |
| --- | --- |
| Adopt the AI project coordinator role | [Coordinator's Handbook](coordinator-handbook.md) |
| Plan upcoming product work | [Living roadmap](../ROADMAP.md) |
| Trace a request or find which layer owns a behavior | [Architecture and repository map](architecture.md) |
| Find the UI, service or data contract for a particular feature | [Feature index](features.md) |
| Change schema, visibility, RPCs, jobs or Edge Functions | [Database and backend](backend.md) |
| Set up a workspace or choose checks for web, database or TV work | [Development and verification](development.md) |
| Check invariants before changing shared behavior | [Engineering constraints](constraints.md) |
| Check shared Media Room terminology (libraries, watchlists, stamps, sharing) | [Domain glossary](glossary.md) |
| Work on canonical titles, personal versions, or legacy identity migration | [Canonical titles ADR & rollout reference](canonical-title-foundation.md) and [dependency inventory](canonical-title-dependencies.md) |

Follow the actual entry point to its caller, service and database contract. Check migrations in timestamp order for later function definitions, overloads, policies and grants. Read relevant tests alongside the implementation. The checked-in code establishes expected behavior. Hosted migration, schedule, feature release and APK state require separate verification when they matter.

The parent [docs directory](../) contains release notes and operating procedures. For example, the [data workflow](../DATA-WORKFLOW.md) describes the original static export, the [Home Update](../HOME-UPDATE.md) describes the original preview rollout, and the [Wrapped 2026 runbook](../../WRAPPED-2026.md) covers its specific cutover. Use the current source for behavior that has changed since those documents were written.

## Historical material and operating procedures

See the [documentation directory guide](../README.md) for historical release notes, completed handovers and runbooks. Completed handovers are retained at their original paths to preserve inbound links, but are not current implementation instructions. Canonical assessment results remain supporting evidence, not a second rollout status page.

## Maintenance

For substantial changes, inspect the diff for changes to entry points, data contracts, permissions, cross-platform behavior, tooling or engineering constraints. Update only the affected passages, fix moved references and record significant architectural decisions with their rationale when the repository establishes it. Routine styling, trivial fixes and unrelated work usually need no update. A lower-tier model is appropriate for focused maintenance when it can check the diff and sources. Give it the relevant pages and files, and review any claims about migrations, permissions or historical data.

Maintain one authoritative page per topic. Keep product plans in `docs/ROADMAP.md`, current technical contracts in the relevant engineering page, and dated verification evidence clearly labelled as historical. When a handover is completed, incorporate enduring decisions into the current reference, mark the handover superseded, and remove it from active reading paths. Do not create a new handover for routine documentation updates. Keep links stable or provide a short redirect. Do not change AGENTS.md as part of routine maintenance.
