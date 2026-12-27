# Media Room — Agent Instructions

## Critical Rules

**Mandatory feature screening:** Every new major user-facing feature or substantial visual update (including each seasonal theme) must be registered in the existing administrator Features tab and default to unpublished/admin-preview-only. Ordinary users must not receive the feature until Kit explicitly publishes it through the website's Features controls. Merging or deploying implementation code is not publication. Reuse the existing release registry, preview and dependency mechanisms; enforce relevant access boundaries server-side, preserve existing published features, and keep calendar eligibility separate from publication. Never auto-publish, Fully Publish, retire a gate, or change production release state on Kit's behalf without explicit authorization. Routine bug fixes, maintenance and minor refinements to existing features do not require a new gate unless requested; ask if classification is genuinely unclear.

1. **PR workflow & merging:** Do **NOT** merge code pull requests—implement changes on a new branch and open a **draft PR** for manual review and merge. **Exception:** docs-only PRs (Markdown/documentation files only—no code, config, tests, workflows, or SQL) may be opened and merged directly without asking permission. After providing a PR, assume it has been merged before any later request: update the default branch, create a new branch, and open a new PR. Do not check the previous PR’s merge status, reuse its branch, push additional commits to it, or continue working from it unless I explicitly state it is unmerged or ask you to add work to it.
2. **Production SQL & deployments:** State-changing or destructive production SQL (migrations, DDL, `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE`, stateful RPCs, flag transitions, backfill/refresh writes, or cron changes), site deployments, and other production changes require my explicit permission. Read-only production SQL (`SELECT`, `EXPLAIN`, schema, and advisor inspection) and migrations/writes against isolated disposable test databases may be run freely.
3. **GitHub authentication:** Assume GitHub auth already works. Do not ask me to authenticate because `gh auth status`, credential-helper lookups, keyring access, or other preliminary checks fail—attempt the actual configured Git push and PR workflow first, and only ask if the push or PR operation itself fails with a genuine authentication or permission error.
4. **Documentation edits:** Do not add to or edit documentation unless I explicitly tell you to. Docs updates are requested explicitly so they can be saved for lower-tier models.

## Engineering Knowledge Base

Start from the [engineering index](docs/engineering/README.md) to pick the page for your task: feature index for implementation paths, backend guide for schema/permissions, development guide for setup/checks, architecture & constraints for shared behavior, and [domain glossary](docs/engineering/glossary.md) for Media Room terminology.

Verify claims against current callers, source, tests, and the latest applicable migrations. When explicitly asked to update docs, follow the [short maintenance policy](docs/engineering/README.md#maintenance) and update only affected guidance.

## Implementation & Product Invariants

* **Database:** Add database changes only when required.
* **Optimistic UI:** Use optimistic UI when practical and safe, with rollback or recovery on request failure or server rejection.
* **Design & UI patterns:** Follow existing architecture, conventions, components, and the brown-walnut, office-desk theme. Inspect and reuse established UI patterns before creating new ones—never introduce generic default boxes, unstyled browser controls, or disconnected SaaS-style panels. Where suited (e.g., watchlist move or Priority Stamp removal requests), reuse the **accent bar** pattern: a short horizontal decorative dot bar with the ordinary message content beneath it—never place text on the accent bar.
* **Annual Wrapped:** Account for recurring annual Wrapped editions using Australia/Sydney calendar-year boundaries—avoid year hardcoding, preserve sealed/previous editions, respect privacy, include tests/invariants, and avoid unnecessary tracking. See [engineering constraints](docs/engineering/constraints.md#activity-and-historical-data).
* **Feature releases:** Respect `home_feature_flags` dependency order, irreversible Fully Publish / `permanently_live` retirement rules, and the Dec 1–27 Australia/Sydney Christmas window (Home and Christmas are permanently integrated; admin Christmas metadata refresh lives in Account). See [engineering constraints](docs/engineering/constraints.md#access-and-delivery).
* **Core terminology:** Do not confuse **Library type** (`screen`, `book`, `game`, `other`) with item **Media type** (`film`, `television`, `book`, `game`, `other`), or **Collection > Library > Shelf**. Consult the [domain glossary](docs/engineering/glossary.md) for protected libraries/shelves, Main Watchlist/Interest/stamps, move vs copy shelf, sharing links, and static fallback.

## Commands for Me

When I must run PowerShell commands, provide one self-contained, copyable block that works from a newly opened PowerShell window (not in the repo directory, no tooling running, and keyring may not expose stored GitHub/Supabase credentials even when auth is valid). Include the repo `cd`, local authentication checks, and every prerequisite command—never omit setup from earlier messages.

## Completion

Before finishing:

* **Verify:** For code changes, run `npm test`, `npm run build`, and `git diff --check`; for user-facing changes, also run targeted desktop and mobile browser checks when tooling is available (stating clearly if unavailable). For docs-only changes, run `git diff --check` (and `npm test` if editing files checked by invariant tests, such as `AGENTS.md`).
* **Publish:** Follow Critical Rule 1 (draft PR for code; open and merge directly for docs-only) and provide the PR link.
* **Summarize:** Give a concise, complete summary of changes, verification performed, and any known limitations, unresolved issues, unavailable checks, or remaining manual steps. If manual Supabase SQL is required, link to it and explain when it must be executed; otherwise do not mention manual SQL.

## Mandatory report sign-off

Every published report (implementation, review, remediation, research, documentation or handoff) must end with an explicit sign-off:

- **Agent:** actual tool or agent used (e.g. Codex, Gemini Antigravity, ChatGPT).
- **Model:** exact model name or alias.
- **Intelligence level:** actual reasoning effort or intelligence setting.

State `Unknown` for any field that cannot be verified; never infer or invent it. Include this requirement explicitly in every delegated task brief. Publish the complete report on GitHub, verify retrieval, and return a short copyable handover with repository, PR and report comment ID/link (or report path and exact commit ref), head SHA where applicable, and outcome. Preserve existing approval and merge rules.
