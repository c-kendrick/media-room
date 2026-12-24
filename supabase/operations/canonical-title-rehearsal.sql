-- Run with psql on a disposable migrated database as its database operator.
-- Example: psql -X -v ON_ERROR_STOP=1 -v isolated_rehearsal=true -f supabase/operations/canonical-title-rehearsal.sql
-- Only aggregate results leave the transaction. Both passes roll back.
\set ON_ERROR_STOP on
\set VERBOSITY terse
\if :{?isolated_rehearsal}
\else
  \set isolated_rehearsal false
\endif
\if :isolated_rehearsal
\else
  do $$ begin raise exception 'Explicit confirmation of an isolated rehearsal database is required'; end $$;
\endif

\if :{?phase4}
\else
  \set phase4 false
\endif

begin;
set local lock_timeout = '5s';
set local statement_timeout = '10min';
set local timezone = 'UTC';
select pg_advisory_xact_lock(244, 1);

create temporary table rehearsal_sources (
  relation regclass primary key, is_legacy boolean not null, captured boolean not null default false
);
insert into rehearsal_sources (relation, is_legacy)
select name::regclass, not starts_with(name, 'media_catalogue.')
from unnest(array[
  'public.profiles', 'public.collections', 'public.libraries', 'public.shelves',
  'public.media_items', 'public.shelf_media_items', 'public.shelf_collaborations',
  'public.clubs', 'public.club_memberships', 'public.club_invitations', 'public.club_favourites',
  'public.friendships', 'public.friend_requests', 'public.collection_share_links',
  'public.media_interest', 'public.media_reactions', 'public.media_social_reaction_sources',
  'public.media_activity_events', 'public.media_activity_destinations', 'public.watchlist_requests',
  'public.seasonal_media_metadata', 'public.home_shelf_overrides', 'public.home_feature_flags',
  'public.home_feature_audit', 'public.wrapped_shelf_sources',
  'wrapped_history.cutover', 'wrapped_history.state_rows', 'wrapped_history.journal', 'wrapped_history.edition_payloads',
  'media_catalogue.media_titles', 'media_catalogue.title_identities', 'media_catalogue.user_media_titles',
  'media_catalogue.reviewed_links', 'media_catalogue.item_map', 'media_catalogue.reconciliation_conflicts'
]) source(name);

create temporary table rehearsal_before (relation regclass not null, row_data jsonb not null);
create index on rehearsal_before (relation);

create function pg_temp.rehearsal_snapshot(legacy boolean)
returns void language plpgsql as $$
declare
  source regclass;
begin
  for source in select relation from pg_temp.rehearsal_sources where is_legacy = legacy order by relation::text loop
    execute format('lock table %s in share mode', source);
  end loop;
  for source in select relation from pg_temp.rehearsal_sources where is_legacy = legacy loop
    execute format('insert into pg_temp.rehearsal_before select $1, to_jsonb(r) from %s r', source) using source;
  end loop;
  update pg_temp.rehearsal_sources set captured = true where is_legacy = legacy;
end;
$$;

create function pg_temp.rehearsal_assert_unchanged()
returns void language plpgsql as $$
declare
  source regclass;
  changed boolean;
begin
  for source in select relation from pg_temp.rehearsal_sources where captured loop
    execute format($query$
      with before_rows as (select row_data from pg_temp.rehearsal_before where relation = $1),
           after_rows as (select to_jsonb(r) as row_data from %s r)
      select exists (
        (select * from before_rows except all select * from after_rows)
        union all (select * from after_rows except all select * from before_rows)
      )
    $query$, source) into changed using source;
    if changed then
      raise exception 'Rehearsal changed rows in %', source;
    end if;
  end loop;
end;
$$;

select pg_temp.rehearsal_snapshot(true);

\if :phase4
do $$
begin
  if not exists (select from public.home_feature_flags where id = 'canonical_titles'
      and not live and not permanently_live and requires is null)
    or not exists (select from public.home_feature_flags where id = 'canonical_identity'
      and not live and not permanently_live and requires = 'canonical_titles')
    or exists (select from media_catalogue.user_media_titles where managed_by_app) then
    raise exception 'Phase 4 requires both disabled flags, correct dependency and no app-managed versions';
  end if;
end;
$$;
insert into rehearsal_sources (relation, is_legacy)
select c.oid, false from pg_class c
where c.relnamespace = 'media_catalogue'::regnamespace and c.relkind in ('r', 'p')
on conflict do nothing;
\endif

do $$
begin
  if exists (
    select from public.shelf_media_items p
    left join public.shelves s on s.id = p.shelf_id
    left join public.media_items m on m.id = p.media_item_id
    where s.id is null or m.id is null
  ) or exists (
    select from public.media_items m
    left join public.libraries l on (l.id, l.collection_id) = (m.library_id, m.collection_id)
    left join public.collections c on c.id = m.collection_id
    where l.id is null or c.id is null
  ) or exists (
    select from public.shelves s
    left join public.libraries l on (l.id, l.collection_id) = (s.library_id, s.collection_id)
    where l.id is null
  ) then
    raise exception 'Rehearsal blocked by missing legacy item, shelf, library or collection';
  end if;
end;
$$;

select media_catalogue.reconcile_legacy() as first_pass;
select pg_temp.rehearsal_assert_unchanged();

do $$
begin
  if exists (
    select from media_catalogue.legacy_evidence e
    left join media_catalogue.item_map m on m.item_id = e.item_id
    left join media_catalogue.media_titles t on t.id = m.title_id
    where (m.user_id, t.media_type, m.legacy_evidence, m.legacy_details, m.legacy_star_rating)
      is distinct from (e.user_id, e.media_type, e.identity_evidence, e.details, e.star_rating)
  ) or exists (
    select from media_catalogue.item_map m
    left join public.media_items legacy on legacy.id = m.item_id
    where legacy.id is null
  ) or exists (
    select from media_catalogue.reconciliation_conflicts where kind = 'source_drift'
  ) then
    raise exception 'Migration ledger is missing or stale. Review evidence and rebuild from an unpopulated rehearsal ledger';
  end if;
end;
$$;

-- The full bidirectional comparison includes every membership key, position
-- and creation time, and every legacy field including Bin rows and history.
\if :phase4
create temporary table consumer_first as
select media_catalogue.reconcile_consumer_identities() as counts;
select counts from consumer_first;
select pg_temp.rehearsal_assert_unchanged();
\endif
select pg_temp.rehearsal_snapshot(false);
set local timezone = 'Australia/Sydney';
-- Normalize display timezone for the exact full-row comparison afterwards.
do $$
declare
  result jsonb := media_catalogue.reconcile_legacy();
begin
  if result is distinct from '{"new_links":0,"new_conflicts":0}'::jsonb then
    raise exception 'An unchanged rehearsal rerun made new changes';
  end if;
end;
$$;
set local timezone = 'UTC';
\if :phase4
do $$
declare
  result jsonb := media_catalogue.reconcile_consumer_identities();
  ambiguous bigint := (select (counts->>'ambiguous_reactions')::bigint from consumer_first);
begin
  if ambiguous is null or result is distinct from jsonb_build_object(
    'seeded_reactions', 0, 'seeded_requests', 0, 'seeded_favourites', 0,
    'seeded_seasonal_metadata', 0, 'seeded_seasonal_overrides', 0,
    'seeded_activity_links', 0, 'ambiguous_reactions', ambiguous
  ) then
    raise exception 'Consumer reconciliation rerun changed counts or returned an unexpected shape';
  end if;
end;
$$;
\endif
select pg_temp.rehearsal_assert_unchanged();

select
  count(*) filter (where t.provisional_item_id is not null) as provisional_links,
  count(*) filter (where t.provisional_item_id is null) as reviewed_links
from media_catalogue.item_map m join media_catalogue.media_titles t on t.id = m.title_id;
select kind, count(*) from media_catalogue.reconciliation_conflicts group by kind order by kind;
rollback;
