-- Operator read-only preflight after the reaction visibility migration is installed.
-- Review individual claims in a controlled database session. Share aggregate counts only.
begin read only;
with evidence as materialized (
  select l.*, count(*) over (partition by l.user_id, l.kind, l.title_id) as legacy_claims
  from media_catalogue.verified_legacy_reaction_links() l
), comparison as (
  select r.kind, r.state, case
    when e.title_id is null and exists (
      select 1 from media_catalogue.title_reactions keyed
      where (keyed.user_id, keyed.kind, keyed.legacy_work_key) = (r.user_id, r.kind, r.work_key)
    ) then 'existing_key_without_verified_evidence'
    when e.title_id is null and s.media_item_id is not null then 'source_requires_review'
    when e.title_id is null then 'source_less_requires_review'
    when e.legacy_claims > 1 then 'multiple_legacy_claims_require_review'
    when tr.title_id is null and e.explicit_source then 'eligible_source_backed'
    when tr.title_id is null then 'eligible_source_less'
    when tr.state <> r.state then 'existing_state_differs'
    when e.explicit_source and tr.source_media_item_id is distinct from e.source_item_id then 'existing_source_differs'
    else 'already_linked'
  end as outcome
  from public.media_reactions r
  left join public.media_social_reaction_sources s using (user_id, kind, work_key)
  left join evidence e using (user_id, kind, work_key)
  left join media_catalogue.title_reactions tr
    on (tr.user_id, tr.kind, tr.title_id) = (r.user_id, r.kind, e.title_id)
)
select kind, state, outcome, count(*) from comparison group by kind, state, outcome
order by kind, state, outcome;
rollback;
