> **Historical handover — superseded.** Retained for context and existing links. Use the [current canonical reference](canonical-title-foundation.md), [dependency inventory](canonical-title-dependencies.md), and [roadmap](../ROADMAP.md) for remaining work. Do not execute this historical prompt as a new task.

# Historical Gemini handoff for the canonical titles rollout

> This handoff records the work before PR #260. See the [assessment results](canonical-title-assessment-results.md) and [rollout issue](https://github.com/c-kendrick/media-room/issues/248) for current work.

Work in `c-kendrick/media-room`. Read [AGENTS.md](../../AGENTS.md), the [canonical titles ADR](canonical-title-foundation.md), the [dependency inventory](canonical-title-dependencies.md), and [issue #248](https://github.com/c-kendrick/media-room/issues/248). Use this branch as a reference. Start a fresh implementation branch from current `origin/main` and open a new draft PR for Kit to review and merge manually.

## Current state

- [#257](https://github.com/c-kendrick/media-room/pull/257) merged at `6d0cc99`. The relink hardening migration is already applied, and `refresh-shelf-matches` v4 and `refresh-christmas-metadata` v3 are live. [#258](https://github.com/c-kendrick/media-room/pull/258) merged at `504b941`. The issue comment describing #258 as awaiting merge is stale.
- The club refresh completed with 501 work-key checkpoints and 464 new relinks, with zero new binned relinks. Production had 535 verified and 1,399 provisional mappings. The 58 open metadata conflicts retained their per-entry values, and there were no open rating conflicts. Keep legitimately provisional entries and conflicts intact.
- Wrapped 2026 has five archived payloads and 117/117 journal entries applied. Its recorded digest was unchanged. It was sealed manually, and no corresponding cron job was found. Track annual automated Wrapped scheduling separately from this follow-up.

## Follow-up to implement

1. **Report missing canonical RPCs accurately.** In [the Shelf Matches batch worker](../../supabase/functions/_shared/refresh-shelf-matches-core.js), `PGRST202` is treated as a compatibility success. An isolated test with missing relink and seasonal RPCs returned `checked: 1`, `failed: 0`, and saved the checkpoint. On a canonical rollout, failures in required registration, relink, or seasonal sync must be visible and leave that row retryable. Apply the same reasoning to [Christmas Metadata](../../supabase/functions/refresh-christmas-metadata/index.ts) and preserve any intentional legacy-only compatibility explicitly. Test the missing-RPC cases and partial success without duplicate audit or consumer rows.
2. **Resume after closing Account.** [HomeFeaturesDialog](../../src/HomeFeaturesDialog.jsx) keeps the refresh start in a component ref. Closing the dialog loses it and starts a fresh pass on reopen. Preserve resume state at an appropriate scope for the signed-in admin and club. Test close/reopen, account and club switching, and the handling of a completed run. Keep progress tied to successful checkpoints.
3. **Attribute future provider relinks.** The [hardening migration](../../supabase/migrations/20261224020000_canonical_title_relink_refresh_hardening.sql) authenticates the actor at the provider RPC boundary but writes `NULL` to `version_history.actor_id`. Use a forward migration if needed. Record the verified initiating admin on new provider-driven relinks and preserve the semantics of manual and system actions. Leave historical audit rows intact. Keep the RPC service-role-only and preserve its authorization, candidate scope, and evidence requirements.

## Verification and handoff

- Run `npm test`, `npm run build`, `git diff --check`, and the relevant SQL and retry tests against a disposable database. Verify the exact fixtures and report any environment prerequisites or unavailable checks.
- Exercise authenticated desktop, mobile, TV, and physical Android TV WebView where available. Check canonical reads and rating sync, Film & TV Add Item search, and Account → Wrapped Archive → Back and focus restoration. Use isolated data for write tests. Record which devices or credentials were unavailable.
- Check for legacy-only write traffic using read-only evidence where available, and report the coverage or evidence gap. The prior rollout review corroborated aggregate counts and current invariants. It did not establish an exact before/after comparison of all placements and activity snapshots against an immediate pre-refresh backup.
- Update the relevant engineering docs and #248 with the draft PR, exact verification results, the merged status of #258, and remaining gates. Leave annual Wrapped scheduling as a separate open item. In the handoff to Kit, lead with what is done and list only the decisions or device checks Kit still needs to make.

**Production boundary:** Keep both canonical flags published and reversible. Production Supabase access is read-only for this pass. Kit must separately approve any migration, deployment, refresh, cron change, or flag change. There is no evidence that the completed 501-key refresh needs to be repeated. Fully Publish only after the release gates are met and Kit explicitly approves, with `canonical_titles` before `canonical_identity`.
